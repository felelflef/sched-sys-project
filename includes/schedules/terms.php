<?php
// api/schedules.php actions: school years, terms, and each term's subjects.
// included by api/schedules.php, which has already checked the login and set $db, $input and $action.

// ─── 1. SCHOOL YEAR ACTIONS ───
if ($action === 'save_school_year') {
    $year_id = (int)($input['year_id'] ?? 0);
    $year_code = trim($input['year_code'] ?? '');
    $is_active = !empty($input['is_active']) ? 1 : 0;

    if (!$year_code) {
        jsonResponse(['success' => false, 'message' => 'Year code is required (e.g., AY 2026-2027)'], 400);
    }

    $terms = is_array($input['terms'] ?? null) ? $input['terms'] : [];

    requireFieldLengths(['School year code' => [$year_code, 50]]);
    requireValidSchoolYear($year_code);
    // each term is college or SHS; a name is used once per level
    $seenTermNames = [];
    foreach ($terms as $i => $t) {
        $terms[$i]['termName'] = requireValidTermName($t['termName'] ?? '');
        $terms[$i]['level'] = ($t['level'] ?? '') === 'shs' ? 'shs' : 'tertiary';
        if (!isValidDate($t['startDate'] ?? null) || !isValidDate($t['endDate'] ?? null) || $t['endDate'] <= $t['startDate']) {
            jsonResponse(['success' => false, 'message' => 'Each term needs an end date after its start date.'], 400);
        }
        $key = $terms[$i]['level'] . '|' . mb_strtolower($terms[$i]['termName']);
        if (isset($seenTermNames[$key])) {
            jsonResponse(['success' => false, 'message' => "Two terms are named {$terms[$i]['termName']}. Each term needs its own name."], 400);
        }
        $seenTermNames[$key] = true;
    }

    $dupYear = $db->prepare("SELECT year_id FROM school_years WHERE year_code = ? AND year_id != ?");
    $dupYear->execute([$year_code, $year_id]);
    if ($dupYear->fetch()) {
        jsonResponse(['success' => false, 'message' => "{$year_code} already exists."], 409);
    }

    $db->beginTransaction();
    if ($is_active) {
        $db->exec("UPDATE school_years SET is_active = 0");
        $db->exec("UPDATE school_terms SET is_active = 0");
    }

    if ($year_id > 0) {
        $stmt = $db->prepare("UPDATE school_years SET year_code = ?, is_active = ? WHERE year_id = ?");
        $stmt->execute([$year_code, $is_active, $year_id]);
        $updTerm = $db->prepare("UPDATE school_terms SET start_date = ?, end_date = ?, is_active = ? WHERE year_id = ? AND term_name = ? AND level = ?");
        foreach ($terms as $t) {
            $updTerm->execute([$t['startDate'], $t['endDate'], !empty($t['isActive']) ? 1 : 0, $year_id, $t['termName'], $t['level']]);
        }
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'School year updated successfully']);
    } else {
        $stmt = $db->prepare("INSERT INTO school_years (year_code, is_active) VALUES (?, ?)");
        $stmt->execute([$year_code, $is_active]);
        $newId = (int)$db->lastInsertId();
        $insTerm = $db->prepare("INSERT INTO school_terms (year_id, term_name, level, start_date, end_date, status, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)");
        foreach ($terms as $t) {
            $insTerm->execute([$newId, $t['termName'], $t['level'], $t['startDate'], $t['endDate'], $t['status'] ?? 'draft', !empty($t['isActive']) ? 1 : 0]);
        }
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'School year created successfully', 'year_id' => $newId]);
    }
}

// make a school year the active one for everyone
if ($action === 'set_active_year') {
    $year_id = (int)($input['year_id'] ?? 0);
    if (!$year_id) jsonResponse(['success' => false, 'message' => 'year_id required'], 400);

    $db->beginTransaction();
    $db->exec("UPDATE school_years SET is_active = 0");
    $stmt = $db->prepare("UPDATE school_years SET is_active = 1 WHERE year_id = ?");
    $stmt->execute([$year_id]);
    // the year's first term becomes the working term, matching the frontend
    $db->exec("UPDATE school_terms SET is_active = 0");
    $stmt = $db->prepare("UPDATE school_terms SET is_active = 1 WHERE term_id = (SELECT term_id FROM school_terms WHERE year_id = ? ORDER BY start_date, term_id LIMIT 1)");
    $stmt->execute([$year_id]);
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Active school year updated']);
}

// delete a school year with its terms and everything in them (classes, snapshots, sections, subjects)
if ($action === 'delete_school_year') {
    $year_id = (int)($input['year_id'] ?? 0);
    // the year's terms and everything in them go too. databases made without the foreign key would
    // otherwise keep those terms, sections and classes after the year is gone.
    $db->beginTransaction();
    try {
        $termsOfYear = "SELECT term_id FROM school_terms WHERE year_id = ?";
        foreach (['schedules', 'schedule_snapshots', 'academic_sections', 'term_subjects'] as $table) {
            $db->prepare("DELETE FROM {$table} WHERE term_id IN ({$termsOfYear})")->execute([$year_id]);
        }
        $db->prepare("DELETE FROM school_terms WHERE year_id = ?")->execute([$year_id]);
        $db->prepare("DELETE FROM school_years WHERE year_id = ?")->execute([$year_id]);
        $db->commit();
    } catch (Throwable $e) {
        $db->rollBack();
        throw $e;
    }
    jsonResponse(['success' => true, 'message' => 'School year removed']);
}

// ─── 2. SCHOOL TERM ACTIONS ───
if ($action === 'save_term') {
    $term_id = (int)($input['term_id'] ?? 0);
    $year_id = (int)($input['year_id'] ?? 1);
    $term_name = $input['term_name'] ?? '1st Sem';
    $start_date = $input['start_date'] ?? date('Y-m-d');
    $end_date = $input['end_date'] ?? date('Y-m-d', strtotime('+4 months'));
    $status = in_array($input['status'] ?? '', ['draft', 'active', 'closed']) ? $input['status'] : 'draft';
    $is_active = !empty($input['is_active']) ? 1 : 0;
    $level = ($input['level'] ?? '') === 'shs' ? 'shs' : 'tertiary';
    $levelName = $level === 'shs' ? 'Senior High School' : 'College';

    $term_name = requireValidTermName($term_name);
    // an edit stays in the term's own year, and keeps its level unless sent
    if ($term_id > 0) {
        $own = $db->prepare("SELECT year_id, level FROM school_terms WHERE term_id = ?");
        $own->execute([$term_id]);
        $ownRow = $own->fetch();
        $year_id = $ownRow ? (int)$ownRow['year_id'] : $year_id;
        if (!isset($input['level'])) {
            $level = ($ownRow['level'] ?? '') === 'shs' ? 'shs' : 'tertiary';
            $levelName = $level === 'shs' ? 'Senior High School' : 'College';
        }
        // sections and subjects follow their term's level, so a term that has them keeps it
        if ($ownRow && ($ownRow['level'] ?: 'tertiary') !== $level) {
            $used = $db->prepare("SELECT (SELECT COUNT(*) FROM academic_sections WHERE term_id = ?) + (SELECT COUNT(*) FROM term_subjects WHERE term_id = ?)");
            $used->execute([$term_id, $term_id]);
            if ((int)$used->fetchColumn() > 0) {
                jsonResponse(['success' => false, 'message' => 'This term already has sections or subjects, so its level can\'t be changed. No changes were made.'], 409);
            }
        }
    }
    $sameName = $db->prepare("SELECT COUNT(*) FROM school_terms WHERE year_id = ? AND level = ? AND LOWER(term_name) = LOWER(?) AND term_id != ?");
    $sameName->execute([$year_id, $level, $term_name, $term_id]);
    if ((int)$sameName->fetchColumn() > 0) {
        jsonResponse(['success' => false, 'message' => "This school year already has a {$levelName} term named {$term_name}."], 409);
    }
    if (!isValidDate($start_date) || !isValidDate($end_date)) {
        jsonResponse(['success' => false, 'message' => 'Please enter valid term dates.'], 400);
    }
    if ($end_date <= $start_date) {
        jsonResponse(['success' => false, 'message' => 'The term end date must be after its start date.'], 400);
    }

    if ($term_id <= 0) {
        $findYear = $db->prepare("SELECT COUNT(*) FROM school_years WHERE year_id = ?");
        $findYear->execute([$year_id]);
        if (!(int)$findYear->fetchColumn()) {
            jsonResponse(['success' => false, 'message' => 'That school year no longer exists. Please reload and try again.'], 400);
        }
    }

    if ($term_id > 0) {
        // status and date edits don't send is_active, so only change it when provided.
        if (array_key_exists('is_active', $input)) {
            $stmt = $db->prepare("UPDATE school_terms SET term_name=?, level=?, start_date=?, end_date=?, status=?, is_active=? WHERE term_id=?");
            $stmt->execute([$term_name, $level, $start_date, $end_date, $status, $is_active, $term_id]);
        } else {
            $stmt = $db->prepare("UPDATE school_terms SET term_name=?, level=?, start_date=?, end_date=?, status=? WHERE term_id=?");
            $stmt->execute([$term_name, $level, $start_date, $end_date, $status, $term_id]);
        }
        jsonResponse(['success' => true, 'message' => 'Term updated successfully']);
    } else {
        $stmt = $db->prepare("INSERT INTO school_terms (year_id, term_name, level, start_date, end_date, status, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)");
        $stmt->execute([$year_id, $term_name, $level, $start_date, $end_date, $status, $is_active]);
        jsonResponse(['success' => true, 'message' => 'Term created successfully', 'term_id' => $db->lastInsertId()]);
    }
}

// a term can be deleted while it has no sections or classes; its subjects go with it
if ($action === 'delete_term') {
    $term_id = (int)($input['term_id'] ?? 0);
    $find = $db->prepare("SELECT year_id, is_active FROM school_terms WHERE term_id = ?");
    $find->execute([$term_id]);
    $term = $find->fetch();
    if (!$term) {
        jsonResponse(['success' => false, 'message' => 'That term no longer exists. Please reload and try again.'], 404);
    }
    if ((int)$term['is_active'] === 1) {
        jsonResponse(['success' => false, 'message' => 'This is the active term. Switch to another term before deleting it. No changes were made.'], 409);
    }
    $siblings = $db->prepare("SELECT COUNT(*) FROM school_terms WHERE year_id = ?");
    $siblings->execute([(int)$term['year_id']]);
    if ((int)$siblings->fetchColumn() <= 1) {
        jsonResponse(['success' => false, 'message' => 'A school year needs at least one term. No changes were made.'], 409);
    }
    $inUse = $db->prepare("SELECT (SELECT COUNT(*) FROM academic_sections WHERE term_id = ?) + (SELECT COUNT(*) FROM schedules WHERE term_id = ?)");
    $inUse->execute([$term_id, $term_id]);
    if ((int)$inUse->fetchColumn() > 0) {
        jsonResponse(['success' => false, 'message' => 'This term still has sections or scheduled classes. Remove them first. No changes were made.'], 409);
    }
    $db->beginTransaction();
    $db->prepare("DELETE FROM term_subjects WHERE term_id = ?")->execute([$term_id]);
    $db->prepare("DELETE FROM schedule_snapshots WHERE term_id = ?")->execute([$term_id]);
    $db->prepare("DELETE FROM school_terms WHERE term_id = ?")->execute([$term_id]);
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Term deleted']);
}

// make a term the active one for everyone; its school year becomes active too
if ($action === 'set_active_term') {
    $term_id = (int)($input['term_id'] ?? 0);
    if (!$term_id) jsonResponse(['success' => false, 'message' => 'term_id required'], 400);

    $db->beginTransaction();
    $db->exec("UPDATE school_terms SET is_active = 0");
    $stmt = $db->prepare("UPDATE school_terms SET is_active = 1 WHERE term_id = ?");
    $stmt->execute([$term_id]);
    // the term's parent year must be the active year, matching the frontend
    $db->exec("UPDATE school_years SET is_active = 0");
    $stmt = $db->prepare("UPDATE school_years SET is_active = 1 WHERE year_id = (SELECT year_id FROM school_terms WHERE term_id = ?)");
    $stmt->execute([$term_id]);
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Active term set']);
}

// ─── 3. LOAD & CURRICULUM SUBJECTS ACTIONS ───
if ($action === 'save_term_subject') {
    $subject_id = (int)($input['subject_id'] ?? 0);
    $term_id = (int)($input['term_id'] ?? 1);
    $subject_code = trim($input['subject_code'] ?? '');
    $subject_name = trim($input['subject_name'] ?? '');
    $units = (int)($input['units'] ?? 3);
    $lab_units = isset($input['lab_units']) && $input['lab_units'] !== '' ? (int)$input['lab_units'] : null;
    $lecture_hours = (float)($input['lecture_hours'] ?? 3.0);
    $lab_hours = (float)($input['lab_hours'] ?? 0.0);
    $subject_type = in_array($input['subject_type'] ?? '', ['lecture', 'lab', 'pe', 'special']) ? $input['subject_type'] : 'lecture';
    $program = trim($input['program'] ?? 'BSIT');
    $year_level = (int)($input['year_level'] ?? 1);
    $curriculum = trim($input['curriculum'] ?? '2024 Revised');
    $is_included = isset($input['is_included']) ? ($input['is_included'] ? 1 : 0) : 1;

    if (!$subject_code || !$subject_name) {
        jsonResponse(['success' => false, 'message' => 'Subject code and title are required'], 400);
    }
    requireFieldLengths(['Subject code' => [$subject_code, 20], 'Subject name' => [$subject_name, 100], 'Program' => [$program, 20], 'Curriculum' => [$curriculum, 50]]);
    requireValidCode('Subject code', $subject_code);
    requireValidText('Subject name', $subject_name);
    requireValidText('Curriculum', $curriculum);
    requireValidProgram($program);
    requireIntInRange('Units', $units, 1, 6);
    requireValidYearLevel($year_level);
    requireValidHours('Lecture hours', $lecture_hours);
    requireValidHours('Lab hours', $lab_hours);
    if ($lab_units !== null) {
        requireIntInRange('Lab units', $lab_units, 0, $units);
        if ($lab_units > 0 && $lab_hours <= 0) rejectInput('This subject has lab units, so give it some lab hours a week.');
        if ($lab_units === 0 && $lab_hours > 0) rejectInput('This subject has lab hours but no lab units. Set its lab units, or clear the lab hours.');
        if ($lab_units < $units && $lecture_hours <= 0) rejectInput('This subject has lecture units, so give it some lecture hours a week.');
    }
    if ($subject_id <= 0) {
        requireTermExists($db, $term_id);
    } else {
        $subjectTerm = $db->prepare("SELECT term_id FROM term_subjects WHERE subject_id = ?");
        $subjectTerm->execute([$subject_id]);
        $term_id = (int)$subjectTerm->fetchColumn() ?: $term_id;
    }
    requireProgramFitsTerm($db, $term_id, $program, $year_level);

    if ($subject_id > 0) {
        $stmt = $db->prepare("UPDATE term_subjects SET subject_code=?, subject_name=?, units=?, lab_units=?, lecture_hours=?, lab_hours=?, subject_type=?, program=?, year_level=?, curriculum=?, is_included=? WHERE subject_id=?");
        $stmt->execute([$subject_code, $subject_name, $units, $lab_units, $lecture_hours, $lab_hours, $subject_type, $program, $year_level, $curriculum, $is_included, $subject_id]);
        jsonResponse(['success' => true, 'message' => 'Subject updated']);
    } else {
        $stmt = $db->prepare("INSERT INTO term_subjects (term_id, subject_code, subject_name, units, lab_units, lecture_hours, lab_hours, subject_type, program, year_level, curriculum, is_included) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        $stmt->execute([$term_id, $subject_code, $subject_name, $units, $lab_units, $lecture_hours, $lab_hours, $subject_type, $program, $year_level, $curriculum, $is_included]);
        jsonResponse(['success' => true, 'message' => 'Subject added', 'subject_id' => $db->lastInsertId()]);
    }
}

// include or exclude one subject from a term
if ($action === 'toggle_term_subject') {
    $subject_id = (int)($input['subject_id'] ?? 0);
    if (isset($input['is_included'])) {
        // save the value the user sees, so a missed or repeated click can't flip it the wrong way
        $stmt = $db->prepare("UPDATE term_subjects SET is_included = ? WHERE subject_id = ?");
        $stmt->execute([$input['is_included'] ? 1 : 0, $subject_id]);
    } else {
        $stmt = $db->prepare("UPDATE term_subjects SET is_included = NOT is_included WHERE subject_id = ?");
        $stmt->execute([$subject_id]);
    }
    jsonResponse(['success' => true, 'message' => 'Subject inclusion toggled']);
}

// include or exclude every subject of a term at once
if ($action === 'set_all_subjects_included') {
    // only the subjects the user had listed, so other terms are never changed
    $ids = array_values(array_unique(array_filter(array_map('intval', (array)($input['subject_ids'] ?? [])), fn($id) => $id > 0)));
    if (!$ids) {
        jsonResponse(['success' => false, 'message' => 'No subjects were selected. No changes were made.'], 400);
    }
    $marks = implode(',', array_fill(0, count($ids), '?'));
    $stmt = $db->prepare("UPDATE term_subjects SET is_included = ? WHERE subject_id IN ($marks)");
    $stmt->execute(array_merge([!empty($input['is_included']) ? 1 : 0], $ids));
    jsonResponse(['success' => true, 'message' => 'Subject inclusion updated']);
}

// remove a subject from a term
if ($action === 'delete_term_subject') {
    $subject_id = (int)($input['subject_id'] ?? 0);
    $stmt = $db->prepare("DELETE FROM term_subjects WHERE subject_id = ?");
    $stmt->execute([$subject_id]);
    jsonResponse(['success' => true, 'message' => 'Subject removed']);
}
