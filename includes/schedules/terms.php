<?php

// Call inside a transaction after locking the school-year rows.
function setCurrentSchoolTerms(PDO $db, int $yearId, ?int $termId = null): array {
    $year = $db->prepare("SELECT is_active FROM school_years WHERE year_id = ?");
    $year->execute([$yearId]);
    $sameYear = (int)$year->fetchColumn() === 1;

    $terms = $db->prepare("SELECT term_id, level, is_active FROM school_terms WHERE year_id = ?
        ORDER BY COALESCE(is_active, 0) DESC, start_date, term_id");
    $terms->execute([$yearId]);
    $currentByLevel = [];
    foreach ($terms->fetchAll() as $term) {
        $id = (int)$term['term_id'];
        $level = $term['level'];
        if ($id === $termId) {
            $currentByLevel[$level] = $id;
        } elseif ($termId === null || !$sameYear || (int)$term['is_active'] === 1) {
            $currentByLevel[$level] ??= $id;
        }
    }

    $db->prepare("UPDATE school_years SET is_active = CASE WHEN year_id = ? THEN 1 ELSE 0 END")->execute([$yearId]);
    $db->exec("UPDATE school_terms SET is_active = 0 WHERE is_active = 1");
    $setTerm = $db->prepare("UPDATE school_terms SET is_active = 1 WHERE term_id = ?");
    foreach ($currentByLevel as $id) {
        $setTerm->execute([$id]);
    }
    return $currentByLevel;
}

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
    $lockedYears = $db->query("SELECT year_id, is_active FROM school_years ORDER BY year_id FOR UPDATE")->fetchAll();
    if (!$lockedYears && !$year_id) $is_active = 1;
    if ($year_id > 0) {
        if (!in_array($year_id, array_map('intval', array_column($lockedYears, 'year_id')), true)) {
            $db->rollBack();
            jsonResponse(['success' => false, 'message' => 'That school year no longer exists. Please reload and try again.'], 404);
        }
        $findTerms = $db->prepare("SELECT term_id, term_name, level FROM school_terms WHERE year_id = ?");
        $findTerms->execute([$year_id]);
        $dateChanges = [];
        foreach ($findTerms->fetchAll() as $existingTerm) {
            foreach ($terms as $t) {
                if ($existingTerm['term_name'] === $t['termName'] && $existingTerm['level'] === $t['level']) {
                    $dateChanges[(int)$existingTerm['term_id']] = [$t['startDate'], $t['endDate']];
                }
            }
        }
        requireSafeTermDates($db, $dateChanges);
    }
    if ($year_id > 0) {
        $stmt = $db->prepare("UPDATE school_years SET year_code = ? WHERE year_id = ?");
        $stmt->execute([$year_code, $year_id]);
        $updTerm = $db->prepare("UPDATE school_terms SET start_date = ?, end_date = ? WHERE year_id = ? AND term_name = ? AND level = ?");
        foreach ($terms as $t) {
            $updTerm->execute([$t['startDate'], $t['endDate'], $year_id, $t['termName'], $t['level']]);
        }
        if ($is_active) {
            setCurrentSchoolTerms($db, $year_id);
        } else {
            $db->prepare("UPDATE school_years SET is_active = 0 WHERE year_id = ?")->execute([$year_id]);
            $db->prepare("UPDATE school_terms SET is_active = 0 WHERE year_id = ? AND is_active = 1")->execute([$year_id]);
        }
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'School year updated successfully']);
    } else {
        $stmt = $db->prepare("INSERT INTO school_years (year_code, is_active) VALUES (?, ?)");
        $stmt->execute([$year_code, 0]);
        $newId = (int)$db->lastInsertId();
        $insTerm = $db->prepare("INSERT INTO school_terms (year_id, term_name, level, start_date, end_date, status, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)");
        foreach ($terms as $t) {
            $insTerm->execute([$newId, $t['termName'], $t['level'], $t['startDate'], $t['endDate'], $t['status'] ?? 'draft', 0]);
        }
        if ($is_active) setCurrentSchoolTerms($db, $newId);
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'School year created successfully', 'year_id' => $newId]);
    }
}

if ($action === 'set_active_year') {
    $year_id = (int)($input['year_id'] ?? 0);
    if (!$year_id) jsonResponse(['success' => false, 'message' => 'year_id required'], 400);
    $db->beginTransaction();
    $db->query("SELECT year_id FROM school_years ORDER BY year_id FOR UPDATE")->fetchAll();
    $findYear = $db->prepare("SELECT COUNT(*) FROM school_years WHERE year_id = ?");
    $findYear->execute([$year_id]);
    if (!(int)$findYear->fetchColumn()) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'That school year no longer exists. Please reload and try again.'], 404);
    }

    $current = setCurrentSchoolTerms($db, $year_id);
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Active school year updated', 'data' => ['year_id' => $year_id, 'current_terms' => $current]]);
}

if ($action === 'delete_school_year') {
    $year_id = (int)($input['year_id'] ?? 0);
    $db->beginTransaction();
    try {
        $allYears = $db->query("SELECT year_id, is_active FROM school_years ORDER BY year_id FOR UPDATE")->fetchAll();
        $targetYear = null;
        foreach ($allYears as $year) {
            if ((int)$year['year_id'] === $year_id) $targetYear = $year;
        }
        if (!$targetYear || count($allYears) <= 1) {
            $db->rollBack();
            jsonResponse(['success' => false, 'message' => !$targetYear ? 'That school year no longer exists. Please reload and try again.' : 'At least one school year must remain in the system.'], !$targetYear ? 404 : 409);
        }
        $termsOfYear = "SELECT term_id FROM school_terms WHERE year_id = ?";
        foreach (['schedules', 'schedule_snapshots', 'academic_sections', 'term_subjects'] as $table) {
            $db->prepare("DELETE FROM {$table} WHERE term_id IN ({$termsOfYear})")->execute([$year_id]);
        }
        $db->prepare("DELETE FROM school_terms WHERE year_id = ?")->execute([$year_id]);
        $db->prepare("DELETE FROM school_years WHERE year_id = ?")->execute([$year_id]);
        if ((int)$targetYear['is_active'] === 1) {
            $replacementId = (int)array_values(array_filter($allYears, fn($y) => (int)$y['year_id'] !== $year_id))[0]['year_id'];
            setCurrentSchoolTerms($db, $replacementId);
        }
        $db->commit();
    } catch (Throwable $e) {
        $db->rollBack();
        throw $e;
    }
    jsonResponse(['success' => true, 'message' => 'School year removed']);
}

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
    if (!isValidDate($start_date) || !isValidDate($end_date)) {
        jsonResponse(['success' => false, 'message' => 'Please enter valid term dates.'], 400);
    }
    if ($end_date <= $start_date) {
        jsonResponse(['success' => false, 'message' => 'The term end date must be after its start date.'], 400);
    }

    $db->beginTransaction();
    $db->query("SELECT year_id FROM school_years ORDER BY year_id FOR UPDATE")->fetchAll();
    if ($term_id > 0) {
        $own = $db->prepare("SELECT year_id, level, is_active FROM school_terms WHERE term_id = ?");
        $own->execute([$term_id]);
        $ownRow = $own->fetch();
        if (!$ownRow) {
            $db->rollBack();
            jsonResponse(['success' => false, 'message' => 'That term no longer exists. Please reload and try again.'], 404);
        }
        $year_id = (int)$ownRow['year_id'];
        if (!isset($input['level'])) {
            $level = ($ownRow['level'] ?? '') === 'shs' ? 'shs' : 'tertiary';
            $levelName = $level === 'shs' ? 'Senior High School' : 'College';
        }
        if (($ownRow['level'] ?: 'tertiary') !== $level) {
            if ((int)$ownRow['is_active'] === 1) {
                $db->rollBack();
                jsonResponse(['success' => false, 'message' => 'Select another current term before changing this term’s school level.'], 409);
            }
            $used = $db->prepare("SELECT (SELECT COUNT(*) FROM academic_sections WHERE term_id = ?) + (SELECT COUNT(*) FROM term_subjects WHERE term_id = ?)");
            $used->execute([$term_id, $term_id]);
            if ((int)$used->fetchColumn() > 0) {
                $db->rollBack();
                jsonResponse(['success' => false, 'message' => 'This term already has sections or subjects, so its level can\'t be changed. No changes were made.'], 409);
            }
        }
    }
    $sameName = $db->prepare("SELECT COUNT(*) FROM school_terms WHERE year_id = ? AND level = ? AND LOWER(term_name) = LOWER(?) AND term_id != ?");
    $sameName->execute([$year_id, $level, $term_name, $term_id]);
    if ((int)$sameName->fetchColumn() > 0) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => "This school year already has a {$levelName} term named {$term_name}."], 409);
    }

    if ($term_id <= 0) {
        $findYear = $db->prepare("SELECT COUNT(*) FROM school_years WHERE year_id = ?");
        $findYear->execute([$year_id]);
        if (!(int)$findYear->fetchColumn()) {
            $db->rollBack();
            jsonResponse(['success' => false, 'message' => 'That school year no longer exists. Please reload and try again.'], 400);
        }
    }

    if ($term_id > 0) {
        requireSafeTermDates($db, [$term_id => [$start_date, $end_date]]);
        $stmt = $db->prepare("UPDATE school_terms SET term_name=?, level=?, start_date=?, end_date=?, status=? WHERE term_id=?");
        $stmt->execute([$term_name, $level, $start_date, $end_date, $status, $term_id]);
        if ($is_active) {
            setCurrentSchoolTerms($db, $year_id, $term_id);
        } elseif (array_key_exists('is_active', $input)) {
            $db->prepare("UPDATE school_terms SET is_active = 0 WHERE term_id = ?")->execute([$term_id]);
        }
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'Term updated successfully']);
    } else {
        $stmt = $db->prepare("INSERT INTO school_terms (year_id, term_name, level, start_date, end_date, status, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)");
        $stmt->execute([$year_id, $term_name, $level, $start_date, $end_date, $status, 0]);
        $newId = (int)$db->lastInsertId();
        if ($is_active) setCurrentSchoolTerms($db, $year_id, $newId);
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'Term created successfully', 'term_id' => $newId]);
    }
}

if ($action === 'delete_term') {
    $term_id = (int)($input['term_id'] ?? 0);
    $db->beginTransaction();
    $db->query("SELECT year_id FROM school_years ORDER BY year_id FOR UPDATE")->fetchAll();
    $find = $db->prepare("SELECT year_id, is_active FROM school_terms WHERE term_id = ?");
    $find->execute([$term_id]);
    $term = $find->fetch();
    if (!$term) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'That term no longer exists. Please reload and try again.'], 404);
    }
    if ((int)$term['is_active'] === 1) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'This is the active term. Switch to another term before deleting it. No changes were made.'], 409);
    }
    $siblings = $db->prepare("SELECT COUNT(*) FROM school_terms WHERE year_id = ?");
    $siblings->execute([(int)$term['year_id']]);
    if ((int)$siblings->fetchColumn() <= 1) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'A school year needs at least one term. No changes were made.'], 409);
    }
    $inUse = $db->prepare("SELECT (SELECT COUNT(*) FROM academic_sections WHERE term_id = ?) + (SELECT COUNT(*) FROM schedules WHERE term_id = ?)");
    $inUse->execute([$term_id, $term_id]);
    if ((int)$inUse->fetchColumn() > 0) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'This term still has sections or scheduled classes. Remove them first. No changes were made.'], 409);
    }
    $db->prepare("DELETE FROM term_subjects WHERE term_id = ?")->execute([$term_id]);
    $db->prepare("DELETE FROM schedule_snapshots WHERE term_id = ?")->execute([$term_id]);
    $db->prepare("DELETE FROM school_terms WHERE term_id = ?")->execute([$term_id]);
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Term deleted']);
}

if ($action === 'set_active_term') {
    $term_id = (int)($input['term_id'] ?? 0);
    if (!$term_id) jsonResponse(['success' => false, 'message' => 'term_id required'], 400);
    $db->beginTransaction();
    $db->query("SELECT year_id FROM school_years ORDER BY year_id FOR UPDATE")->fetchAll();
    $find = $db->prepare("SELECT year_id FROM school_terms WHERE term_id = ? FOR UPDATE");
    $find->execute([$term_id]);
    $yearId = (int)$find->fetchColumn();
    if (!$yearId) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'That term no longer exists. Please reload and try again.'], 404);
    }
    $current = setCurrentSchoolTerms($db, $yearId, $term_id);
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Active term set', 'data' => ['year_id' => $yearId, 'current_terms' => $current]]);
}

if ($action === 'save_term_subject') {
    $subject_id = (int)($input['subject_id'] ?? 0);
    $term_id = (int)($input['term_id'] ?? 1);
    $subject_code = trim($input['subject_code'] ?? '');
    $subject_name = trim($input['subject_name'] ?? '');
    $subject_type = in_array($input['subject_type'] ?? '', ['lecture', 'lab', 'pe', 'special']) ? $input['subject_type'] : 'lecture';
    $program = trim($input['program'] ?? 'BSIT');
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
    $units = requireIntInRange('Units', $input['units'] ?? 3, 1, 7);
    $year_level = requireValidYearLevel($input['year_level'] ?? 1);
    $lecture_hours = requireValidHours('Lecture hours', $input['lecture_hours'] ?? 3.0);
    $lab_hours = requireValidHours('Lab hours', $input['lab_hours'] ?? 0.0);
    $lab_units = isset($input['lab_units']) && $input['lab_units'] !== '' ? requireIntInRange('Lab units', $input['lab_units'], 0, $units) : null;
    $rule = collegeLabRule($program, $subject_code);
    if ($rule) {
        $lecture_hours = $rule['lecture'];
        $lab_hours = $rule['labHours'];
        $lab_units = $rule['labUnits'];
        $units = $lecture_hours + $lab_units;
        $subject_type = 'lab';
    }
    if ($lab_units !== null) {
        if ($lab_units > 0 && $lab_hours <= 0) rejectInput('This subject has lab units, so give it some lab hours a week.');
        if ($lab_units === 0 && $lab_hours > 0) rejectInput('This subject has lab hours but no lab units. Set its lab units, or clear the lab hours.');
        if ($lab_units < $units && $lecture_hours <= 0) rejectInput('This subject has lecture units, so give it some lecture hours a week.');
    }
    $existingSubject = null;
    if ($subject_id <= 0) {
        requireTermExists($db, $term_id);
    } else {
        $db->beginTransaction();
        lockSubjectTimetables($db, [$subject_id], $input);
        $subjectTerm = $db->prepare("SELECT term_id, subject_code, program, year_level FROM term_subjects WHERE subject_id = ? FOR UPDATE");
        $subjectTerm->execute([$subject_id]);
        $existingSubject = $subjectTerm->fetch();
        if (!$existingSubject) {
            $db->rollBack();
            jsonResponse(['success' => false, 'message' => 'That subject no longer exists. Please reload and try again.'], 404);
        }
        $term_id = (int)$existingSubject['term_id'];
    }
    requireProgramFitsTerm($db, $term_id, $program, $year_level);
    $sameSubject = $db->prepare("SELECT COUNT(*) FROM term_subjects WHERE term_id = ? AND UPPER(subject_code) = UPPER(?) AND program = ? AND year_level = ? AND subject_id <> ?");
    $sameSubject->execute([$term_id, $subject_code, $program, $year_level, $subject_id]);
    if ((int)$sameSubject->fetchColumn()) {
        if ($db->inTransaction()) $db->rollBack();
        $yearName = $year_level >= 11 ? "Grade {$year_level}" : "Year {$year_level}";
        jsonResponse(['success' => false, 'message' => "{$subject_code} is already in this term for {$program} {$yearName}. No changes were made."], 409);
    }

    if ($subject_id > 0) {
        $stmt = $db->prepare("UPDATE term_subjects SET subject_code=?, subject_name=?, units=?, lab_units=?, lecture_hours=?, lab_hours=?, subject_type=?, program=?, year_level=?, curriculum=?, is_included=? WHERE subject_id=?");
        $stmt->execute([$subject_code, $subject_name, $units, $lab_units, $lecture_hours, $lab_hours, $subject_type, $program, $year_level, $curriculum, $is_included, $subject_id]);
        $schedChanged = false;
        if (!$is_included || $existingSubject['program'] !== $program || (int)$existingSubject['year_level'] !== $year_level) {
            $schedChanged = deleteSubjectSchedules($db, $term_id, $existingSubject['subject_code'], $existingSubject['program'], (int)$existingSubject['year_level']);
        } elseif (strcasecmp($existingSubject['subject_code'], $subject_code) !== 0 && !empty($input['unschedule']) && isset($input['expected_versions'])) {
            // Select Subjects confirms unscheduling the old code before submitting.
            $schedChanged = deleteSubjectSchedules($db, $term_id, $existingSubject['subject_code'], $program, $year_level);
        } elseif (strcasecmp($existingSubject['subject_code'], $subject_code) !== 0) {
            $renSched = $db->prepare("UPDATE schedules SET subject_code = ? WHERE term_id = ? AND UPPER(subject_code) = UPPER(?) AND UPPER(section_name) IN (SELECT UPPER(section_code) FROM academic_sections WHERE term_id = ? AND program = ? AND year_level = ?)");
            $renSched->execute([$subject_code, $term_id, $existingSubject['subject_code'], $term_id, $program, $year_level]);
            $schedChanged = $renSched->rowCount() > 0;
        } elseif (!empty($input['unschedule']) && isset($input['expected_versions'])) {
            // The same room may still fit a smaller section.
            $del = $db->prepare("DELETE FROM schedules s USING classrooms r, academic_sections a,
                json_to_recordset(CAST(? AS json)) AS affected(section text, room text)
                WHERE s.room_id = r.room_id AND r.room_name_number = affected.room
                  AND s.section_name = affected.section
                  AND s.term_id = ? AND UPPER(s.subject_code) = UPPER(?)
                  AND a.term_id = s.term_id AND a.program = ? AND a.year_level = ?
                  AND UPPER(a.section_code) = UPPER(s.section_name)");
            $del->execute([json_encode($input['unschedule']), $term_id, $existingSubject['subject_code'], $program, $year_level]);
            $schedChanged = $del->rowCount() > 0;
        }
        if ($schedChanged) bumpScheduleVersion($db, $term_id);
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'Subject updated']);
    } else {
        $stmt = $db->prepare("INSERT INTO term_subjects (term_id, subject_code, subject_name, units, lab_units, lecture_hours, lab_hours, subject_type, program, year_level, curriculum, is_included) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        $stmt->execute([$term_id, $subject_code, $subject_name, $units, $lab_units, $lecture_hours, $lab_hours, $subject_type, $program, $year_level, $curriculum, $is_included]);
        jsonResponse(['success' => true, 'message' => 'Subject added', 'subject_id' => $db->lastInsertId()]);
    }
}

function lockSubjectTimetables(PDO $db, array $ids, array $input): void {
    if (!isset($input['expected_versions'])) return; // Older clients omit versions.
    $marks = implode(',', array_fill(0, count($ids), '?'));
    $find = $db->prepare("SELECT term_id FROM term_subjects WHERE subject_id IN ($marks) ORDER BY term_id, subject_id FOR UPDATE");
    $find->execute($ids);
    $terms = $find->fetchAll(PDO::FETCH_COLUMN);
    if (count($terms) !== count($ids)) {
        $db->rollBack();
        jsonResponse(['success' => false, 'error' => 'A selected subject no longer exists. Review the latest subject list.'], 409);
    }
    foreach (array_unique($terms) as $id) {
        $version = $input['expected_versions'][$id] ?? null;
        if (!is_int($version)) {
            $db->rollBack();
            jsonResponse(['success' => false, 'error' => 'Reload the timetable before changing these subjects.'], 409);
        }
        lockScheduleVersion($db, (int)$id, $version);
    }
}

function deleteSubjectSchedules(PDO $db, int $termId, string $code, string $program, int $yearLevel): bool {
    $del = $db->prepare("DELETE FROM schedules WHERE term_id = ? AND UPPER(subject_code) = UPPER(?) AND UPPER(section_name) IN (SELECT UPPER(section_code) FROM academic_sections WHERE term_id = ? AND program = ? AND year_level = ?)");
    $del->execute([$termId, $code, $termId, $program, $yearLevel]);
    return $del->rowCount() > 0;
}

if ($action === 'toggle_term_subject') {
    $subject_id = (int)($input['subject_id'] ?? 0);
    $db->beginTransaction();
    lockSubjectTimetables($db, [$subject_id], $input);
    $find = $db->prepare("SELECT term_id, subject_code, program, year_level, is_included FROM term_subjects WHERE subject_id = ? FOR UPDATE");
    $find->execute([$subject_id]);
    $subj = $find->fetch();
    if ($subj) {
        $nextIncluded = isset($input['is_included']) ? ($input['is_included'] ? 1 : 0) : (1 - (int)$subj['is_included']);
        $db->prepare("UPDATE term_subjects SET is_included = ? WHERE subject_id = ?")->execute([$nextIncluded, $subject_id]);
        if (!$nextIncluded && deleteSubjectSchedules($db, (int)$subj['term_id'], $subj['subject_code'], $subj['program'], (int)$subj['year_level'])) {
            bumpScheduleVersion($db, (int)$subj['term_id']);
        }
    }
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Subject inclusion toggled']);
}

if ($action === 'set_all_subjects_included') {
    $ids = array_values(array_unique(array_filter(array_map('intval', (array)($input['subject_ids'] ?? [])), fn($id) => $id > 0)));
    if (!$ids) {
        jsonResponse(['success' => false, 'message' => 'No subjects were selected. No changes were made.'], 400);
    }
    $marks = implode(',', array_fill(0, count($ids), '?'));
    $included = !empty($input['is_included']) ? 1 : 0;
    $db->beginTransaction();
    lockSubjectTimetables($db, $ids, $input);
    $stmt = $db->prepare("UPDATE term_subjects SET is_included = ? WHERE subject_id IN ($marks)");
    $stmt->execute(array_merge([$included], $ids));
    if (!$included) {
        $del = $db->prepare("DELETE FROM schedules s USING term_subjects t, academic_sections a
            WHERE t.subject_id IN ($marks) AND s.term_id = t.term_id AND UPPER(s.subject_code) = UPPER(t.subject_code)
            AND a.term_id = t.term_id AND a.program = t.program AND a.year_level = t.year_level AND UPPER(a.section_code) = UPPER(s.section_name)
            RETURNING s.term_id");
        $del->execute($ids);
        foreach (array_unique(array_map('intval', $del->fetchAll(PDO::FETCH_COLUMN))) as $tid) {
            bumpScheduleVersion($db, $tid);
        }
    }
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Subject inclusion updated']);
}

if ($action === 'delete_term_subject') {
    $subject_id = (int)($input['subject_id'] ?? 0);
    $db->beginTransaction();
    lockSubjectTimetables($db, [$subject_id], $input);
    $find = $db->prepare("SELECT term_id, subject_code, program, year_level FROM term_subjects WHERE subject_id = ? FOR UPDATE");
    $find->execute([$subject_id]);
    if ($subj = $find->fetch()) {
        if (deleteSubjectSchedules($db, (int)$subj['term_id'], $subj['subject_code'], $subj['program'], (int)$subj['year_level'])) {
            bumpScheduleVersion($db, (int)$subj['term_id']);
        }
        $db->prepare("DELETE FROM term_subjects WHERE subject_id = ?")->execute([$subject_id]);
    }
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Subject removed']);
}

if ($action === 'save_term_excluded_rooms' || $action === 'save_term_excluded_faculty') {
    $termId = (int)($input['term_id'] ?? 0);
    $room = $action === 'save_term_excluded_rooms';
    $column = $room ? 'excluded_rooms' : 'excluded_faculty';
    $rawIds = $input[$room ? 'excluded_room_ids' : 'excluded_faculty_ids'] ?? null;
    if (!is_array($rawIds) || !array_is_list($rawIds)) {
        jsonResponse(['success' => false, 'error' => 'Select a valid list of rooms or teachers.'], 400);
    }
    foreach ($rawIds as $id) {
        if ((!is_int($id) && !(is_string($id) && ctype_digit($id))) || (int)$id < 1) {
            jsonResponse(['success' => false, 'error' => 'Invalid resource selection.'], 400);
        }
    }
    $clean = array_values(array_unique(array_map('intval', $rawIds)));
    sort($clean);
    try {
        $db->beginTransaction();
        $lock = $db->prepare("SELECT $column FROM school_terms WHERE term_id = ? FOR UPDATE");
        $lock->execute([$termId]);
        $value = $lock->fetchColumn();
        if ($value === false) {
            $db->rollBack();
            jsonResponse(['success' => false, 'error' => 'The selected term no longer exists.'], 404);
        }
        $valid = $db->prepare($room ? "SELECT room_id FROM classrooms" : "SELECT user_id FROM users WHERE role IN ('faculty', 'program-head')");
        $valid->execute();
        $available = array_map('intval', $valid->fetchAll(PDO::FETCH_COLUMN));
        $current = array_map('intval', json_decode($value, true, 512, JSON_THROW_ON_ERROR));
        sort($current);
        if (array_diff($clean, $available, $current) || (isset($input['expected_ids']) && $current !== $input['expected_ids'] && $current !== $clean)) {
            $db->rollBack();
            jsonResponse(['success' => false, 'error' => 'Room or teacher selections changed. Reload Step 6 and review them before generating.'], 409);
        }
        $db->prepare("UPDATE school_terms SET $column = ? WHERE term_id = ?")->execute([json_encode($clean, JSON_THROW_ON_ERROR), $termId]);
        $db->commit();
    } catch (Throwable $error) {
        if ($db->inTransaction()) $db->rollBack();
        error_log('Term selection save failed: ' . $error->getMessage());
        jsonResponse(['success' => false, 'error' => 'Could not save the room or teacher selection. Please try again.'], 500);
    }
    $count = count($clean);
    setActivitySummary($count > 0
        ? 'Excluded ' . activityCount($count, $room ? 'room' : 'teacher') . ' from scheduling in ' . activityTerm($db, $termId)
        : 'Included all ' . ($room ? 'campus rooms' : 'teachers') . ' for scheduling in ' . activityTerm($db, $termId));
    jsonResponse(['success' => true, 'data' => ['term_id' => $termId, $column => $clean]]);
}
