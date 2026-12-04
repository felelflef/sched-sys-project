<?php
// api/schedules.php actions: default loads, rooms & instructors, and sections.
// included by api/schedules.php, which has already checked the login and set $db, $input and $action.

// ─── 4. SECTION BUILDER ACTIONS ───
// school-wide default loads in units, used for new teachers and teachers without their own minimum or maximum
if ($action === 'save_default_loads') {
    requireAdminRole();
    $loads = [];
    foreach (['Full-time' => 'full', 'Part-time' => 'part'] as $status => $key) {
        $min = requireIntInRange("{$status} minimum load", $input["{$key}_min"] ?? null, 0, 40);
        $max = requireIntInRange("{$status} maximum load", $input["{$key}_max"] ?? null, 3, 40);
        if ($min > $max) {
            jsonResponse(['success' => false, 'message' => "The {$status} minimum load can't be more than its maximum."], 400);
        }
        $loads[$status] = ['min' => $min, 'max' => $max];
    }
    $db->prepare("INSERT INTO app_settings (setting_key, setting_value) VALUES ('default_loads', ?)
            ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value")->execute([json_encode($loads)]);
    jsonResponse(['success' => true, 'message' => 'Default loads saved']);
}

// rooms & instructors: a section's room and the instructor chosen for each of its subjects (blank = automatic)
if ($action === 'save_section_plan') {
    requireAdminRole();
    $find = $db->prepare("SELECT section_id, term_id, section_code, student_count FROM academic_sections WHERE section_id = ?");
    $find->execute([(int)($input['section_id'] ?? 0)]);
    $section = $find->fetch();
    if (!$section) {
        jsonResponse(['success' => false, 'message' => 'That section no longer exists. Please reload and try again.'], 404);
    }
    $homeRoom = trim((string)($input['home_room'] ?? ''));
    if ($homeRoom !== '') {
        $roomSeats = $db->prepare("SELECT capacity FROM classrooms WHERE room_name_number = ?");
        $roomSeats->execute([$homeRoom]);
        $seats = $roomSeats->fetchColumn();
        if ($seats === false) {
            jsonResponse(['success' => false, 'message' => "Room {$homeRoom} no longer exists. Please pick another room."], 400);
        }
        if ((int)$seats < (int)$section['student_count']) {
            jsonResponse(['success' => false, 'message' => "{$homeRoom} seats {$seats}, but {$section['section_code']} has {$section['student_count']} students. Pick a bigger room."], 400);
        }
    }
    $level = termSchoolLevel($db, (int)$section['term_id']);
    $qualifications = loadQualifications($db);
    $findTeacher = $db->prepare("SELECT user_id, CONCAT(first_name, ' ', last_name) AS name, teaching_level FROM users WHERE email = ? AND role IN ('faculty', 'program-head') LIMIT 1");
    $plan = [];
    foreach ((array)($input['subject_teachers'] ?? []) as $code => $email) {
        $code = strtoupper(trim((string)$code));
        $email = trim((string)$email);
        if ($code === '' || $email === '') continue;
        requireFieldLengths(['Subject code' => [$code, 20], 'Instructor email' => [$email, 100]]);
        $findTeacher->execute([$email]);
        $teacher = $findTeacher->fetch();
        if (!$teacher) {
            jsonResponse(['success' => false, 'message' => "The instructor chosen for {$code} no longer has a faculty account. Please choose another."], 400);
        }
        if (empty($qualifications[(int)$teacher['user_id']][$code])) {
            jsonResponse(['success' => false, 'message' => "{$teacher['name']} has no FCC certificate covering {$code}'s subject area, so they can't be chosen for it."], 400);
        }
        $teaches = $teacher['teaching_level'] ?: 'tertiary';
        if ($teaches !== 'mixed' && $teaches !== $level) {
            jsonResponse(['success' => false, 'message' => "{$teacher['name']} isn't set to teach " . ($level === 'shs' ? 'Senior High School' : 'college') . ' classes, so they can\'t be chosen for this section.'], 400);
        }
        $plan[$code] = $email;
    }
    $db->prepare("UPDATE academic_sections SET home_room = ?, subject_teachers = ? WHERE section_id = ?")
        ->execute([$homeRoom !== '' ? $homeRoom : null, $plan ? json_encode($plan) : null, (int)$section['section_id']]);
    jsonResponse(['success' => true, 'message' => 'Rooms and instructors saved']);
}

// save a section: insert or update it in academic_sections after checking its code, program, year and room
if ($action === 'save_section') {
    $section_id = (int)($input['section_id'] ?? 0);
    $term_id = (int)($input['term_id'] ?? 1);
    $section_code = trim($input['section_code'] ?? '');
    $section_name = trim($input['section_name'] ?? '');
    $program = trim($input['program'] ?? 'BSIT');
    $year_level = (int)($input['year_level'] ?? 1);
    $student_count = (int)($input['student_count'] ?? 35);
    $shift = trim($input['shift'] ?? 'AM');
    if (!in_array($shift, ['AM', 'MIDSHIFT', 'PM'])) $shift = 'AM';

    if (!$section_code || !$section_name) {
        jsonResponse(['success' => false, 'message' => 'Section code and name are required'], 400);
    }
    requireFieldLengths(['Section code' => [$section_code, 20], 'Section name' => [$section_name, 50], 'Program' => [$program, 20]]);
    requireValidCode('Section code', $section_code);
    requireValidText('Section name', $section_name);
    requireValidProgram($program);
    requireIntInRange('Student count', $student_count, 1, 60);
    requireValidYearLevel($year_level);
    if ($section_id <= 0) {
        requireTermExists($db, $term_id);
    } else {
        // an edit stays in the section's own term
        $sectionTerm = $db->prepare("SELECT term_id FROM academic_sections WHERE section_id = ?");
        $sectionTerm->execute([$section_id]);
        $term_id = (int)$sectionTerm->fetchColumn() ?: $term_id;
    }
    requireProgramFitsTerm($db, $term_id, $program, $year_level);

    // the home room must exist and seat the whole section
    $homeRoom = trim((string)($input['home_room'] ?? ''));
    if ($homeRoom !== '') {
        $roomSeats = $db->prepare("SELECT capacity FROM classrooms WHERE room_name_number = ?");
        $roomSeats->execute([$homeRoom]);
        $seats = $roomSeats->fetchColumn();
        if ($seats === false) {
            jsonResponse(['success' => false, 'message' => "Room {$homeRoom} no longer exists. Please pick another home room."], 400);
        }
        if ((int)$seats < $student_count) {
            jsonResponse(['success' => false, 'message' => "{$homeRoom} seats {$seats}, but this section has {$student_count} students. Pick a bigger home room."], 400);
        }
    }
    $homeRoom = $homeRoom !== '' ? $homeRoom : null;

    // the adviser is a teacher's account email, and they must be set to teach this term's level
    $adviser = trim((string)($input['adviser'] ?? ''));
    if ($adviser !== '') {
        $findAdviser = $db->prepare("SELECT CONCAT(first_name, ' ', last_name) AS name, teaching_level FROM users WHERE email = ? AND role IN ('faculty', 'program-head') LIMIT 1");
        $findAdviser->execute([$adviser]);
        $adviserRow = $findAdviser->fetch();
        if (!$adviserRow) {
            jsonResponse(['success' => false, 'message' => 'That adviser no longer has a faculty account. Please pick another adviser.'], 400);
        }
        $sectionLevel = termSchoolLevel($db, $term_id);
        $adviserLevel = $adviserRow['teaching_level'] ?: 'tertiary';
        if ($adviserLevel !== 'mixed' && $adviserLevel !== $sectionLevel) {
            $levelName = $sectionLevel === 'shs' ? 'Senior High School' : 'college';
            jsonResponse(['success' => false, 'message' => "{$adviserRow['name']} isn't set to teach {$levelName} classes, so they can't advise this section. Change their teaching level in Faculty Profiles or pick another adviser."], 400);
        }
    }
    $adviser = $adviser !== '' ? $adviser : null;

    $dupSection = $db->prepare("SELECT section_id FROM academic_sections WHERE section_code = ? AND term_id = ? AND section_id != ?");
    $dupSection->execute([$section_code, $term_id, $section_id]);
    if ($dupSection->fetch()) {
        jsonResponse(['success' => false, 'message' => "Section code {$section_code} already exists in this term."], 409);
    }

    if ($section_id > 0) {
        $findCode = $db->prepare("SELECT section_code FROM academic_sections WHERE section_id = ?");
        $findCode->execute([$section_id]);
        $previousCode = (string)$findCode->fetchColumn();

        $db->beginTransaction();
        $stmt = $db->prepare("UPDATE academic_sections SET section_code=?, section_name=?, program=?, year_level=?, student_count=?, adviser=?, shift=?, home_room=? WHERE section_id=?");
        $stmt->execute([$section_code, $section_name, $program, $year_level, $student_count, $adviser, $shift, $homeRoom, $section_id]);
        // classes are matched by section code, so they follow a rename
        if ($previousCode !== '' && $previousCode !== $section_code) {
            $db->prepare("UPDATE schedules SET section_name = ? WHERE section_name = ? AND term_id = ?")->execute([$section_code, $previousCode, $term_id]);
            bumpScheduleVersion($db, $term_id);
        }
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'Section updated']);
    } else {
        $stmt = $db->prepare("INSERT INTO academic_sections (term_id, section_code, section_name, program, year_level, student_count, adviser, shift, home_room) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
        $stmt->execute([$term_id, $section_code, $section_name, $program, $year_level, $student_count, $adviser, $shift, $homeRoom]);
        jsonResponse(['success' => true, 'message' => 'Section created', 'section_id' => $db->lastInsertId()]);
    }
}

// split a section: moves some students into a new section with the same program and year
if ($action === 'split_section') {
    $sec_id = (int)($input['section_id'] ?? 0);
    $split_count = (int)($input['split_student_count'] ?? 0);
    $new_code = trim($input['new_section_code'] ?? '');
    $new_name = trim($input['new_section_name'] ?? '');

    $stmt = $db->prepare("SELECT * FROM academic_sections WHERE section_id = ?");
    $stmt->execute([$sec_id]);
    $sec = $stmt->fetch();

    if (!$sec) jsonResponse(['success' => false, 'message' => 'Source section not found'], 404);
    if ($split_count <= 0 || $split_count >= $sec['student_count']) {
        jsonResponse(['success' => false, 'message' => 'Split count must be between 1 and ' . ($sec['student_count'] - 1)], 400);
    }

    if ($new_code !== '') {
        requireValidCode('Section code', $new_code);
    }
    if ($new_name !== '') {
        requireValidText('Section name', $new_name);
    }
    $splitCode = $new_code ?: $sec['section_code'] . '-B';
    requireFieldLengths(['Section code' => [$splitCode, 20], 'Section name' => [$new_name ?: $sec['section_name'] . ' (Split)', 50]]);
    $dupSection = $db->prepare("SELECT section_id FROM academic_sections WHERE section_code = ? AND term_id = ?");
    $dupSection->execute([$splitCode, $sec['term_id']]);
    if ($dupSection->fetch()) {
        jsonResponse(['success' => false, 'message' => "Section code {$splitCode} already exists in this term."], 409);
    }

    $remaining = $sec['student_count'] - $split_count;
    $db->prepare("UPDATE academic_sections SET student_count = ? WHERE section_id = ?")->execute([$remaining, $sec_id]);

    $ins = $db->prepare("INSERT INTO academic_sections (term_id, section_code, section_name, program, year_level, student_count, adviser, shift) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    $ins->execute([$sec['term_id'], $new_code ?: $sec['section_code'].'-B', $new_name ?: $sec['section_name'].' (Split)', $sec['program'], $sec['year_level'], $split_count, null, $sec['shift'] ?? 'AM']);

    jsonResponse(['success' => true, 'message' => "Section split into {$sec['section_code']} ({$remaining}) and {$new_code} ({$split_count})"]);
}

// auto-create sections for each program and year of the term
if ($action === 'auto_generate_sections') {
    $programs = is_array($input['programs'] ?? null) ? $input['programs'] : ['BSIT'];
    $years = is_array($input['years'] ?? null) ? $input['years'] : [1];
    $sec_count = (int)($input['sections_per_group'] ?? 2);
    $student_count = (int)($input['students_per_section'] ?? 35);
    $term_id = (int)($input['term_id'] ?? 1);

    if ($sec_count < 1 || $sec_count > 26 || $student_count < 1 || $student_count > 60) {
        jsonResponse(['success' => false, 'message' => 'Enter between 1 and 26 sections, with 1 to 60 students each.'], 400);
    }
    foreach ($programs as $prog) {
        requireValidProgram($prog);
    }
    requireTermExists($db, $term_id);
    // a program shorter than its level (such as 2-year HRS) gets sections only for its own years
    $offers = fn($prog, $yr) => !isset(PROGRAM_YEARS[$prog]) || in_array((int)$yr, PROGRAM_YEARS[$prog], true);
    foreach ($programs as $prog) {
        foreach ($years as $yr) {
            if (!$offers($prog, $yr)) continue;
            requireProgramFitsTerm($db, $term_id, (string)$prog, requireValidYearLevel($yr));
        }
    }

    $letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
    $created = 0;

    foreach ($programs as $prog) {
        foreach ($years as $yr) {
            if (!$offers($prog, $yr)) continue;
            for ($i = 0; $i < $sec_count; $i++) {
                $letter = $letters[$i] ?? (string)($i + 1);
                // SHS sections read like HTTO11-A; college sections keep the IT101M pattern
                $prefix = sectionCodePrefix((string)$prog);
                if ((int)$yr >= 11) {
                    $code = "{$prefix}{$yr}-{$letter}";
                } else {
                    $code = "{$prefix}{$yr}0" . ($i + 1) . "M";
                }
                $name = "{$prog} {$yr}{$letter}";

                $check = $db->prepare("SELECT section_id FROM academic_sections WHERE section_code = ? AND term_id = ?");
                $check->execute([$code, $term_id]);
                if ($check->fetch()) {
                    $upd = $db->prepare("UPDATE academic_sections SET student_count=?, section_name=? WHERE section_code=? AND term_id=?");
                    $upd->execute([$student_count, $name, $code, $term_id]);
                } else {
                    $ins = $db->prepare("INSERT INTO academic_sections (term_id, section_code, section_name, program, year_level, student_count) VALUES (?, ?, ?, ?, ?, ?)");
                    $ins->execute([$term_id, $code, $name, $prog, $yr, $student_count]);
                    $created++;
                }
            }
        }
    }
    jsonResponse(['success' => true, 'message' => "Auto-generation completed ({$created} sections created)"]);
}

// delete a section and its classes, and bump the term's schedule version
if ($action === 'delete_section') {
    $section_id = (int)($input['section_id'] ?? 0);
    $findSection = $db->prepare("SELECT section_code, term_id FROM academic_sections WHERE section_id = ?");
    $findSection->execute([$section_id]);
    $section = $findSection->fetch();
    if ($section) {
        $db->beginTransaction();
        $db->prepare("DELETE FROM schedules WHERE section_name = ? AND term_id = ?")->execute([$section['section_code'], $section['term_id']]);
        $db->prepare("DELETE FROM academic_sections WHERE section_id = ?")->execute([$section_id]);
        bumpScheduleVersion($db, (int)$section['term_id']);
        $db->commit();
    }
    jsonResponse(['success' => true, 'message' => 'Section deleted']);
}
