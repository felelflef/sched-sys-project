<?php
// Source versions are immutable. Semester offerings are independent, editable copies.
if ($action === 'import_curricula') {
    $versions = $input['versions'] ?? [];
    if (!is_array($versions) || !$versions || count($versions) > 50) rejectInput('Choose up to 50 curricula.');
    $known = $db->prepare('SELECT subject_code, level FROM subject_catalog');
    $known->execute();
    $catalog = [];
    foreach ($known as $row) $catalog[strtoupper(preg_replace('/[\s-]/', '', $row['subject_code']))] = $row;
    $areas = $db->prepare('SELECT department_name FROM departments');
    $areas->execute();
    $departments = $areas->fetchAll(PDO::FETCH_COLUMN);
    $plans = $missing = [];
    foreach ($versions as $version) {
        $id = $version['id'] ?? '';
        $program = $version['program'] ?? '';
        if (!in_array($program, TERTIARY_PROGRAMS, true) || !preg_match('/^[A-Z0-9-]{1,50}$/D', $id)
            || !str_starts_with($id, $program . '-') || isset($plans[$id])) rejectInput('Check the program and curriculum IDs.');
        $courses = $version['courses'] ?? [];
        if (!$courses || !is_array($courses) || count($courses) > 1000) rejectInput("Check the course list for $id.");
        $seen = [];
        foreach ($courses as $c) {
            $code = trim($c['code'] ?? '');
            $title = trim($c['name'] ?? '');
            requireValidCode('Course code', $code);
            requireValidText('Course description', $title);
            requireFieldLengths(['Course code'=>[$code,20], 'Description'=>[$title,100]]);
            $key = strtoupper(preg_replace('/[\s-]/', '', $code));
            $track = trim($c['track'] ?? '');
            $year = requireIntInRange('Year', $c['year'] ?? null, $track ? 0 : 1, $track ? 0 : 4);
            $sem = requireIntInRange('Semester', $c['sem'] ?? null, $track ? 0 : 1, $track ? 0 : 2);
            $unique = "$year|$sem|$track|$key";
            if (isset($seen[$unique])) rejectInput("$id has a repeated entry for $code.");
            $seen[$unique] = true;
            $external = ($c['component'] ?? '') === 'OJT';
            $units = requireIntInRange('Units', $c['units'] ?? null, 1, $external ? 99 : 7);
            $course = ['code'=>$code, 'name'=>$title, 'year'=>$year, 'sem'=>$sem, 'units'=>$units, 'track'=>$track];
            foreach (['courseId','area','number','offering','component','requisite','category'] as $field) {
                $course[$field] = trim((string)($c[$field] ?? ''));
            }
            if (!$course['component'] || !$course['courseId']) rejectInput("Check the course ID and component for $code.");
            if (!$external) {
                $profile = cleanSubjectItem(array_merge($c, ['program'=>$program, 'year'=>$year ?: 1]));
                if ($profile['units'] !== $units || $profile['lecHours'] + $profile['labHours'] <= 0
                    || ($profile['labUnits'] < $units && !$profile['lecHours'])
                    || ($profile['labHours'] > 0) !== ($profile['labUnits'] > 0)) rejectInput("Review units and hours for $code.");
                $course += $profile;
            }
            if (isset($catalog[$key])) {
                if ($catalog[$key]['level'] === 'shs') rejectInput("Review the SHS-only catalog entry for $code before importing.");
                $course['code'] = $catalog[$key]['subject_code'];
            } else {
                $dept = $c['department'] ?? '';
                if (!$dept || ($departments && !in_array($dept, $departments, true))) rejectInput("Choose a teaching department for $code.");
                requireFieldLengths(['Department'=>[$dept,100]]);
                $missing[$key] = [$code,$title,$dept,$units];
                $catalog[$key] = ['subject_code'=>$code,'level'=>'tertiary'];
            }
            $plans[$id]['program'] = $program;
            $plans[$id]['courses'][] = $course;
        }
    }
    $db->beginTransaction();
    $save = $db->prepare('INSERT INTO program_curricula (version_id,program,courses) VALUES (?,?,?) ON CONFLICT DO NOTHING');
    foreach ($plans as $id => $plan) {
        $save->execute([$id,$plan['program'],json_encode($plan['courses'], JSON_THROW_ON_ERROR)]);
        if (!$save->rowCount()) {
            $db->rollBack();
            jsonResponse(['success'=>false,'error'=>"$id is already saved. Refresh and select only new versions."],409);
        }
    }
    $add = $db->prepare("INSERT INTO subject_catalog (subject_code,subject_title,department,units,level) VALUES (?,?,?,?,'tertiary') ON CONFLICT DO NOTHING");
    foreach ($missing as $values) $add->execute($values);
    $db->commit();
    expectActivity($db,'schedules','import_catalog',['mode'=>'save']);
    setActivitySummary('Imported curriculum versions ' . implode(', ', array_keys($plans)));
    jsonResponse(['success'=>true,'data'=>['versions'=>count($plans)]]);
}

if ($action === 'load_curriculum') {
    $term = (int)($input['term_id'] ?? 0);
    $program = $input['program'] ?? '';
    $groups = $input['groups'] ?? [];
    if (!$groups || !is_array($groups) || count($groups)>4) rejectInput('Choose at least one year level.');
    $expected = $input['expected_versions'][$term] ?? null;
    if (!is_int($expected)) rejectInput('Refresh the selected semester before loading subjects.');
    $db->beginTransaction();
    lockScheduleVersion($db, $term, $expected);
    $find = $db->prepare('SELECT term_name,level FROM school_terms WHERE term_id=?');
    $find->execute([$term]);
    $target = $find->fetch();
    if ($target['level'] !== 'tertiary') rejectInput('Choose a college semester.');
    $sem = requireIntInRange('Semester', $input['semester'] ?? null, 1, 2);
    if (preg_match('/^(1|2|first|second)/i', $target['term_name'], $match)
        && $sem !== (in_array(strtolower($match[1]), ['1','first'], true) ? 1 : 2)) rejectInput('Choose the matching semester.');
    $read = $db->prepare('SELECT courses FROM program_curricula WHERE version_id=? AND program=?');
    $assign = $db->prepare('INSERT INTO curriculum_assignments (term_id,program,year_level,version_id,semester,choices)
        VALUES (?,?,?,?,?,?) ON CONFLICT (term_id,program,year_level) DO UPDATE SET version_id=EXCLUDED.version_id, semester=EXCLUDED.semester, choices=EXCLUDED.choices');
    $existing = $db->prepare("SELECT subject_id,subject_code FROM term_subjects WHERE term_id=? AND program=? AND year_level=? FOR UPDATE");
    $restore = $db->prepare('UPDATE term_subjects SET is_included=1 WHERE subject_id=? AND is_included=0');
    $insert = $db->prepare('INSERT INTO term_subjects (term_id,program,year_level,curriculum,subject_code,subject_name,units,lab_units,lecture_hours,lab_hours,subject_type,is_included)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,1)');
    $added = 0;
    foreach ($groups as $group) {
        $year = requireIntInRange('Year', $group['year'] ?? null, 1, 4);
        requireProgramFitsLevel('tertiary',$program,$year);
        $id = $group['id'] ?? '';
        $read->execute([$id,$program]);
        $courses = json_decode($read->fetchColumn() ?: '[]',true);
        $existing->execute([$term,$program,$year]);
        $offered = [];
        foreach ($existing as $row) $offered[strtoupper(preg_replace('/[\s-]/','',$row['subject_code']))] = $row['subject_id'];
        $selected = $choices = [];
        foreach ($courses as $course) {
            if ($course['year'] !== $year || $course['sem'] !== $sem) continue;
            if (preg_match('/\belective\s*\d+/i',$course['name'])) {
                $slot = $course['code'];
                $pick = $group['choices'][$slot] ?? '';
                $options = array_filter($courses, fn($c) => $c['track'] && $c['code']===$pick && $c['units']===$course['units']);
                if (!$options) rejectInput("Select a matching elective for $slot.");
                $course = reset($options);
                $choices[$slot] = $pick;
            }
            $key = strtoupper(preg_replace('/[\s-]/','',$course['code']));
            if (isset($selected[$key])) rejectInput('Choose a different course for each elective.');
            $selected[$key] = true;
            if ($course['component'] === 'OJT') continue;
            if (isset($offered[$key])) {
                if (!empty($input['restore'])) {
                    $restore->execute([$offered[$key]]);
                    $added += $restore->rowCount();
                }
                continue;
            }
            $insert->execute([$term,$program,$year,$id,$course['code'],$course['name'],$course['units'],
                $course['labUnits'],$course['lecHours'],$course['labHours'],$course['type']]);
            $added++;
        }
        if (!$selected) rejectInput('No matching courses for this semester.');
        $assign->execute([$term,$program,$year,$id,$sem,json_encode((object)$choices)]);
    }
    $db->commit();
    expectActivity($db,'schedules','add_term_subjects',['term_id'=>$term]);
    setActivitySummary("Loaded $program curriculum into " . activityTerm($db,$term) . " ($added subjects added or restored)");
    jsonResponse(['success'=>true,'data'=>['added'=>$added]]);
}
