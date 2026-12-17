<?php

if ($action === 'publish_state') {
    requireAdminRole();

    $years = is_array($input['years'] ?? null) ? $input['years'] : [];
    $terms = is_array($input['terms'] ?? null) ? $input['terms'] : [];
    $subjects = is_array($input['subjects'] ?? null) ? $input['subjects'] : [];
    $sections = is_array($input['sections'] ?? null) ? $input['sections'] : [];
    $items = is_array($input['schedules'] ?? null) ? $input['schedules'] : [];
    $catalog = is_array($input['catalog'] ?? null) ? $input['catalog'] : [];
    $departments = is_array($input['departments'] ?? null) ? $input['departments'] : [];
    $certificates = is_array($input['certificates'] ?? null) ? $input['certificates'] : [];
    $subjectSets = [];
    foreach (is_array($input['subject_sets'] ?? null) ? $input['subject_sets'] : [] as $set) {
        $setName = trim((string)($set['name'] ?? ''));
        $setItems = is_array($set['items'] ?? null) ? $set['items'] : [];
        if ($setName !== '' && mb_strlen($setName) <= 60 && $setItems) {
            $subjectSets[$setName] = array_map('cleanSubjectItem', $setItems);
        }
    }

    if (!$years || !$terms) {
        jsonResponse(['success' => false, 'message' => 'School years and terms are required.'], 400);
    }

    $rows = resolveScheduleRows($db, $items, 0, null, ['terms' => $terms, 'subjects' => $subjects, 'sections' => $sections, 'catalog' => $catalog]);

    $db->beginTransaction();
    try {
        $db->exec("LOCK TABLE app_settings IN SHARE ROW EXCLUSIVE MODE");
        if (isStatePublished($db)) {
            $db->rollBack();
            jsonResponse(['success' => false, 'message' => 'Scheduling data has already been published.'], 409);
        }
        foreach (['schedules', 'schedule_snapshots', 'academic_sections', 'term_subjects', 'school_terms', 'school_years', 'subject_catalog', 'departments'] as $table) {
            $db->exec("DELETE FROM {$table}");
        }

        $insDept = $db->prepare("INSERT INTO departments (department_name) VALUES (?) ON CONFLICT DO NOTHING");
        foreach ($departments as $d) {
            $insDept->execute([$d]);
        }

        $insCatalog = $db->prepare("INSERT INTO subject_catalog (subject_code, subject_title, department, it_only, units, level) VALUES (?, ?, ?, ?, ?, ?)");
        foreach ($catalog as $c) {
            $insCatalog->execute([strtoupper(trim($c['code'])), $c['title'], $c['dept'], !empty($c['itOnly']) ? 1 : 0, (int)($c['units'] ?? 3), in_array($c['level'] ?? '', ['tertiary', 'shs', 'both'], true) ? $c['level'] : 'both']);
        }

        $insYear = $db->prepare("INSERT INTO school_years (year_id, year_code, is_active) VALUES (?, ?, ?)");
        $currentYearId = null;
        foreach ($years as $y) {
            $isCurrent = $currentYearId === null && !empty($y['isActive']);
            if ($isCurrent) $currentYearId = (int)$y['id'];
            $insYear->execute([(int)$y['id'], $y['yearCode'], (int)$isCurrent]);
        }

        $insTerm = $db->prepare("INSERT INTO school_terms (term_id, year_id, term_name, level, start_date, end_date, status, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
        $currentLevels = [];
        foreach ($terms as $t) {
            $level = ($t['level'] ?? '') === 'shs' ? 'shs' : 'tertiary';
            $isCurrent = (int)$t['yearId'] === $currentYearId && !empty($t['isActive']) && !isset($currentLevels[$level]);
            if ($isCurrent) $currentLevels[$level] = true;
            $insTerm->execute([(int)$t['id'], (int)$t['yearId'], $t['termName'], $level, $t['startDate'], $t['endDate'], $t['status'] ?? 'draft', (int)$isCurrent]);
        }

        $insSubject = $db->prepare("INSERT INTO term_subjects (subject_id, term_id, subject_code, subject_name, units, lab_units, lecture_hours, lab_hours, subject_type, program, year_level, curriculum, is_included) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        foreach ($subjects as $s) {
            $insSubject->execute([(int)$s['id'], (int)$s['termId'], $s['code'], $s['name'], (int)($s['units'] ?? 3), isset($s['labUnits']) && $s['labUnits'] !== '' ? min(max((int)$s['labUnits'], 0), (int)($s['units'] ?? 3)) : null, (float)($s['lecHours'] ?? 3), (float)($s['labHours'] ?? 0), $s['type'] ?? 'lecture', $s['program'] ?? 'BSIT', (int)($s['year'] ?? 1), $s['curriculum'] ?? '2024 Revised', ($s['isIncluded'] ?? true) ? 1 : 0]);
        }

        $insSection = $db->prepare("INSERT INTO academic_sections (section_id, term_id, section_code, section_name, program, year_level, student_count, adviser, shift, home_room, subject_teachers) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        foreach ($sections as $s) {
            $insSection->execute([(int)$s['id'], (int)$s['termId'], $s['code'], $s['name'], $s['program'], (int)$s['year'], (int)$s['studentCount'], mb_substr(trim((string)($s['adviser'] ?? '')), 0, 100) ?: null, $s['shift'] ?? 'AM', mb_substr(trim((string)($s['homeRoom'] ?? '')), 0, 50) ?: null, !empty($s['subjectTeachers']) && is_array($s['subjectTeachers']) ? json_encode($s['subjectTeachers']) : null]);
        }

        insertScheduleRows($db, $rows);
        if ($certificates) {
            $db->exec("DELETE FROM faculty_certificates");
            $db->exec("DELETE FROM fcc_certificates");
        }
        $insCert = $db->prepare("INSERT INTO fcc_certificates (cert_id, cert_name, areas_json, subjects_json) VALUES (?, ?, ?, ?)");
        $insNewCert = $db->prepare("INSERT INTO fcc_certificates (cert_name, areas_json, subjects_json) VALUES (?, ?, ?)");
        $insHolder = $db->prepare("INSERT INTO faculty_certificates (user_id, cert_id) SELECT user_id, CAST(? AS INT) FROM users WHERE email = ? ON CONFLICT DO NOTHING");
        $seenCertNames = [];
        foreach ($certificates as $cert) {
            $certName = trim((string)($cert['name'] ?? ''));
            if ($certName === '' || mb_strlen($certName) > 60 || isset($seenCertNames[strtolower($certName)])) continue;
            $seenCertNames[strtolower($certName)] = true;
            $certAreas = json_encode(array_values(array_map('strval', (array)($cert['areas'] ?? []))));
            $certSubjects = json_encode(array_values(array_unique(array_map(fn($c) => strtoupper((string)$c), (array)($cert['subjects'] ?? [])))));
            if ((int)($cert['id'] ?? 0)) {
                $insCert->execute([(int)$cert['id'], $certName, $certAreas, $certSubjects]);
                $newCertId = (int)$cert['id'];
            } else {
                $insNewCert->execute([$certName, $certAreas, $certSubjects]);
                $newCertId = (int)$db->lastInsertId();
            }
            foreach ((array)($cert['holders'] ?? []) as $email) {
                $insHolder->execute([$newCertId, (string)$email]);
            }
        }
        $insSet = $db->prepare("INSERT INTO subject_sets (set_name, items_json) VALUES (?, ?) ON CONFLICT (set_name) DO UPDATE SET items_json = EXCLUDED.items_json");
        foreach ($subjectSets as $setName => $setItems) {
            $insSet->execute([$setName, json_encode($setItems)]);
        }
        foreach (['school_years' => 'year_id', 'school_terms' => 'term_id', 'term_subjects' => 'subject_id', 'academic_sections' => 'section_id', 'fcc_certificates' => 'cert_id'] as $table => $idColumn) {
            $db->exec("SELECT setval(pg_get_serial_sequence('{$table}', '{$idColumn}'), COALESCE(MAX({$idColumn}), 0) + 1, false) FROM {$table}");
        }
        $db->exec("INSERT INTO app_settings (setting_key, setting_value) VALUES ('state_published', '1')");
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'Scheduling data published.']);
    } catch (Exception $e) {
        $db->rollBack();
        error_log('schedules.php publish: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'Publishing failed. No changes were made.'], 500);
    }
}
