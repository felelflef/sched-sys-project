<?php

function renameCatalogReferences(PDO $db, string $old, string $code): void {
    $matches = fn(string $value): bool => strcasecmp($value, $old) === 0;
    $affected = "SELECT term_id FROM term_subjects WHERE UPPER(subject_code) = UPPER(?)
        UNION SELECT term_id FROM schedules WHERE UPPER(subject_code) = UPPER(?)";
    // Keep clean publications clean and invalidate stale schedule edits.
    $db->prepare("UPDATE schedule_publications SET published_version = published_version + 1
        WHERE term_id IN ({$affected})
        AND published_version = (SELECT schedule_version FROM school_terms WHERE school_terms.term_id = schedule_publications.term_id)")
        ->execute([$old, $old]);
    $db->prepare("UPDATE school_terms SET schedule_version = schedule_version + 1 WHERE term_id IN ({$affected})")
        ->execute([$old, $old]);
    $db->prepare("UPDATE term_subjects SET subject_code = ? WHERE UPPER(subject_code) = UPPER(?)")->execute([$code, $old]);
    $db->prepare("UPDATE schedules SET subject_code = ? WHERE UPPER(subject_code) = UPPER(?)")->execute([$code, $old]);

    $legacy = $db->prepare("DELETE FROM faculty_qualifications WHERE UPPER(subject_code) = UPPER(?) RETURNING user_id");
    $legacy->execute([$old]);
    $saveLegacy = $db->prepare("INSERT INTO faculty_qualifications (user_id, subject_code) VALUES (?, ?) ON CONFLICT DO NOTHING");
    foreach (array_unique($legacy->fetchAll(PDO::FETCH_COLUMN)) as $userId) {
        $saveLegacy->execute([$userId, $code]);
    }

    $updateCertificate = $db->prepare("UPDATE fcc_certificates SET subjects_json = ? WHERE cert_id = ?");
    foreach (loadCertificateRows($db) as $cert) {
        $subjects = json_decode($cert['subjects_json'], true, 512, JSON_THROW_ON_ERROR);
        $updated = array_values(array_unique(array_map(fn($item) => $matches($item) ? $code : $item, $subjects)));
        if ($updated !== $subjects) $updateCertificate->execute([json_encode($updated, JSON_THROW_ON_ERROR), $cert['cert_id']]);
    }

    $updatePlan = $db->prepare("UPDATE academic_sections SET subject_teachers = ? WHERE section_id = ?");
    foreach ($db->query("SELECT section_id, subject_teachers FROM academic_sections WHERE subject_teachers IS NOT NULL")->fetchAll() as $section) {
        $plan = json_decode($section['subject_teachers'], true, 512, JSON_THROW_ON_ERROR);
        $before = $plan;
        foreach ($before as $key => $teacher) {
            if ($key === $code || !$matches($key)) continue;
            $plan[$code] ??= $teacher;
            unset($plan[$key]);
        }
        if ($plan !== $before) $updatePlan->execute([json_encode($plan, JSON_THROW_ON_ERROR), $section['section_id']]);
    }

    $updateSet = $db->prepare("UPDATE subject_sets SET items_json = ? WHERE set_id = ?");
    foreach ($db->query("SELECT set_id, items_json FROM subject_sets")->fetchAll() as $set) {
        $items = json_decode($set['items_json'], true, 512, JSON_THROW_ON_ERROR);
        $before = $items;
        foreach ($items as &$item) {
            if ($matches($item['code'])) $item['code'] = $code;
        }
        unset($item);
        if ($items !== $before) $updateSet->execute([json_encode($items, JSON_THROW_ON_ERROR), $set['set_id']]);
    }

    foreach (['schedule_snapshots', 'schedule_publications'] as $table) {
        $save = $db->prepare("UPDATE {$table} SET schedule_json = ? WHERE term_id = ?");
        foreach ($db->query("SELECT term_id, schedule_json FROM {$table}")->fetchAll() as $saved) {
            $rows = json_decode($saved['schedule_json'], true, 512, JSON_THROW_ON_ERROR);
            $before = $rows;
            foreach ($rows as &$row) {
                if ($matches($row['subject_code'])) $row['subject_code'] = $code;
            }
            unset($row);
            if ($rows !== $before) $save->execute([json_encode($rows, JSON_THROW_ON_ERROR), $saved['term_id']]);
        }
    }
}

if ($action === 'import_catalog') {
    requireAdminRole();
    $rows = $input['rows'] ?? null;
    $mode = ($input['mode'] ?? 'check') === 'save' ? 'save' : 'check';
    if (!is_array($rows) || !$rows) {
        rejectInput('The file has no subject rows.');
    }
    if (count($rows) > 1000) {
        rejectInput('Import at most 1,000 subjects at a time.');
    }
    $departments = [];
    foreach ($db->query("SELECT department_name FROM departments")->fetchAll(PDO::FETCH_COLUMN) as $name) $departments[mb_strtolower($name)] = $name;
    $existing = [];
    $existingTitles = [];
    foreach ($db->query("SELECT subject_code, subject_title FROM subject_catalog")->fetchAll() as $s) {
        $existing[strtoupper($s['subject_code'])] = true;
        $existingTitles[mb_strtolower($s['subject_title'])] = $s['subject_code'];
    }
    $results = [];
    $seenCodes = [];
    foreach (array_values($rows) as $i => $row) {
        $row = is_array($row) ? $row : [];
        $line = (int)($row['line'] ?? $i + 2);
        $text = fn(string $key) => trim(preg_replace('/\s+/u', ' ', (string)($row[$key] ?? '')));
        $errors = [];
        $notes = [];
        $code = strtoupper($text('subject_code'));
        $title = $text('subject_title');
        $areaIn = $text('department');
        $unitsIn = $text('units');
        foreach (['Course code' => $code, 'Subject title' => $title, 'Subject area' => $areaIn, 'Units' => $unitsIn] as $label => $value) {
            if ($value === '') $errors[] = "{$label} is missing";
        }
        if ($code !== '' && (mb_strlen($code) > 20 || !preg_match('/^[A-Za-z0-9][A-Za-z0-9 \-]*$/', $code))) $errors[] = 'Course code can only have letters, numbers, spaces and hyphens (20 at most)';
        if ($title !== '' && (mb_strlen($title) > 100 || !preg_match("/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,:;&\/()'+#\-]*$/u", $title) || !preg_match('/\p{L}/u', $title))) $errors[] = 'Subject title must contain a letter and only ordinary punctuation (100 at most)';
        $area = $departments[mb_strtolower($areaIn)] ?? null;
        if ($areaIn !== '' && $area === null) $errors[] = "Subject area \"{$areaIn}\" isn't in the list";
        if ($unitsIn !== '' && (!preg_match('/^\d+$/', $unitsIn) || (int)$unitsIn < 1 || (int)$unitsIn > 6)) $errors[] = "Units must be a whole number from 1 to 6 (got \"{$unitsIn}\")";
        $levelIn = strtolower($text('level'));
        $level = match (true) {
            $levelIn === '' || in_array($levelIn, ['both', 'college and shs', 'shs and college', 'mixed'], true) => 'both',
            in_array($levelIn, ['college', 'tertiary'], true) => 'tertiary',
            in_array($levelIn, ['shs', 'senior high', 'senior high school'], true) => 'shs',
            default => null,
        };
        if ($level === null) $errors[] = 'Level must be College, SHS or Both';
        $status = $errors ? 'error' : 'ready';
        if ($code !== '' && isset($existing[$code])) {
            $status = 'duplicate';
            $errors = [];
            $notes = ['Already in the catalog, so it will be skipped'];
        } elseif ($code !== '' && isset($seenCodes[$code])) {
            $status = 'duplicate';
            $errors = [];
            $notes = ["Same course code as row {$seenCodes[$code]}, so it will be skipped"];
        } elseif ($code !== '') {
            $seenCodes[$code] = $line;
        }
        if ($status === 'ready' && isset($existingTitles[mb_strtolower($title)])) {
            $notes[] = "The catalog already has this title as {$existingTitles[mb_strtolower($title)]}: check it isn't the same subject";
        }
        $results[] = ['line' => $line, 'status' => $status, 'notes' => array_merge($errors, $notes),
            'values' => ['subject_code' => $code, 'subject_title' => $title, 'department' => $area, 'units' => (int)$unitsIn, 'level' => $level]];
    }
    $counts = ['ready' => 0, 'error' => 0, 'duplicate' => 0];
    foreach ($results as $r) $counts[$r['status']]++;

    if ($mode === 'check') {
        jsonResponse(['success' => true, 'data' => ['rows' => array_map(fn($r) => ['line' => $r['line'], 'status' => $r['status'], 'notes' => $r['notes'],
            'code' => $r['values']['subject_code'], 'title' => $r['values']['subject_title'], 'units' => $r['values']['units'] ?: null], $results), 'counts' => $counts]]);
    }
    if ($counts['ready'] === 0) {
        rejectInput('No rows are ready to import. Fix the rows marked with problems and check the file again.');
    }
    $added = 0;
    $db->beginTransaction();
    try {
        $ins = $db->prepare("INSERT INTO subject_catalog (subject_code, subject_title, department, it_only, units, level) VALUES (?, ?, ?, 0, ?, ?) ON CONFLICT (subject_code) DO NOTHING");
        foreach ($results as $r) {
            if ($r['status'] !== 'ready') continue;
            $v = $r['values'];
            $ins->execute([$v['subject_code'], $v['subject_title'], $v['department'], $v['units'], $v['level']]);
            $added += $ins->rowCount();
        }
        $db->commit();
    } catch (PDOException $e) {
        $db->rollBack();
        error_log('schedules.php import_catalog: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'The import failed and nothing was saved. Please try again.'], 500);
    }
    $skipped = count($results) - $added;
    setActivitySummary("Imported {$added} subject" . ($added === 1 ? '' : 's') . ' into the Subject Catalog from a file' . ($skipped ? " ({$skipped} rows skipped)" : ''));
    jsonResponse(['success' => true, 'data' => ['added' => $added, 'counts' => $counts]]);
}

if ($action === 'save_catalog_subject') {
    requireAdminRole();
    $code = strtoupper(trim($input['subject_code'] ?? ''));
    $original = array_key_exists('original_code', $input) ? trim($input['original_code']) : null;
    $title = trim($input['subject_title'] ?? '');
    $department = trim($input['department'] ?? '');
    if ($code === '' || $title === '' || $department === '') {
        jsonResponse(['success' => false, 'message' => 'Subject code, title and department are required.'], 400);
    }
    requireFieldLengths(['Subject code' => [$code, 20], 'Subject title' => [$title, 100], 'Department' => [$department, 100]]);
    requireValidCode('Subject code', $code);
    requireValidText('Subject title', $title);
    requireKnownDepartment($db, $department);
    requireIntInRange('Units', $input['units'] ?? 3, 1, 6);
    $db->beginTransaction();
    $db->exec("LOCK TABLE subject_catalog IN SHARE ROW EXCLUSIVE MODE");
    if ($original !== null) {
        $find = $db->prepare("SELECT subject_code FROM subject_catalog WHERE subject_code = ?");
        if ($original !== '') {
            $find->execute([$original]);
            if ($find->fetchColumn() === false) {
                $db->rollBack();
                jsonResponse(['success' => false, 'message' => 'This subject no longer exists. Reload the catalog and try again.'], 404);
            }
        }
        $duplicate = $db->prepare("SELECT subject_code FROM subject_catalog WHERE UPPER(subject_code) = ? AND subject_code <> ?");
        $duplicate->execute([$code, $original]);
        if ($duplicate->fetchColumn() !== false) {
            $db->rollBack();
            jsonResponse(['success' => false, 'message' => "Course code {$code} already exists in the catalog."], 409);
        }
    }
    $isRename = $original !== null && $original !== '' && $original !== $code;
    if ($isRename) {
        $db->query("SELECT term_id FROM school_terms ORDER BY term_id FOR UPDATE")->fetchAll();
        if (strcasecmp($original, $code) !== 0) {
            $existing = $db->prepare("SELECT 1 FROM term_subjects WHERE UPPER(subject_code) = ?
                UNION ALL SELECT 1 FROM schedules WHERE UPPER(subject_code) = ? LIMIT 1");
            $existing->execute([$code, $code]);
            if ($existing->fetchColumn() !== false) {
                $db->rollBack();
                jsonResponse(['success' => false, 'message' => "Course code {$code} is already used in a curriculum or timetable."], 409);
            }
        }
    }
    $qualificationCode = $isRename ? strtoupper($original) : $code;
    $lost = classesLosingQualification($db, ['catalogArea' => [$qualificationCode => $department]]);
    if ($lost) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => "Moving {$code} to {$department} would leave teachers who are certified for its current area unqualified for its classes. Reassign those classes first. No changes were made."], 409);
    }
    $level = in_array($input['level'] ?? '', ['tertiary', 'shs', 'both'], true) ? $input['level'] : null;
    if ($isRename) {
        $db->prepare("UPDATE subject_catalog SET subject_code = ?, subject_title = ?, department = ?, it_only = ?, units = ?,
            level = COALESCE(?, level) WHERE subject_code = ?")
            ->execute([$code, $title, $department, !empty($input['it_only']) ? 1 : 0, (int)($input['units'] ?? 3), $level, $original]);
        renameCatalogReferences($db, $original, $code);
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'Course code updated']);
    }
    $stmt = $db->prepare("
            INSERT INTO subject_catalog (subject_code, subject_title, department, it_only, units, level) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT (subject_code) DO UPDATE SET subject_title = EXCLUDED.subject_title, department = EXCLUDED.department, it_only = EXCLUDED.it_only, units = EXCLUDED.units,
                level = CASE WHEN CAST(? AS TEXT) IS NULL THEN subject_catalog.level ELSE EXCLUDED.level END
        ");
    $stmt->execute([$code, $title, $department, !empty($input['it_only']) ? 1 : 0, (int)($input['units'] ?? 3), $level ?? 'both', $level]);
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Subject saved']);
}

if ($action === 'delete_catalog_subject') {
    requireAdminRole();
    $code = strtoupper(trim($input['subject_code'] ?? ''));
    $db->beginTransaction();
    $db->query("SELECT term_id FROM school_terms ORDER BY term_id FOR UPDATE")->fetchAll();
    if (classesLosingQualification($db, ['catalogArea' => [$code => null]])) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => "Some {$code} classes are taught through an FCC certificate, which only covers catalog subjects. Reassign them before removing {$code}. No changes were made."], 409);
    }
    $updateCert = $db->prepare("UPDATE fcc_certificates SET subjects_json = ? WHERE cert_id = ?");
    foreach ($db->query("SELECT cert_id, subjects_json FROM fcc_certificates")->fetchAll() as $cert) {
        $codes = json_decode((string)$cert['subjects_json'], true) ?: [];
        $kept = array_values(array_filter($codes, fn($c) => strtoupper((string)$c) !== $code));
        if (count($kept) !== count($codes)) {
            $updateCert->execute([json_encode($kept), (int)$cert['cert_id']]);
        }
    }
    $db->prepare("DELETE FROM subject_catalog WHERE subject_code = ?")->execute([$code]);
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Subject removed']);
}

if ($action === 'save_departments') {
    requireAdminRole();
    $names = array_values(array_unique(array_filter(array_map('trim', is_array($input['departments'] ?? null) ? $input['departments'] : []))));
    if (!$names) {
        jsonResponse(['success' => false, 'message' => 'At least one department must remain.'], 400);
    }
    foreach ($names as $name) {
        requireFieldLengths(['Department' => [$name, 100]]);
    }

    $existing = $db->query("SELECT department_name FROM departments")->fetchAll(PDO::FETCH_COLUMN);
    foreach (array_diff($names, $existing) as $name) {
        requireFieldLengths(['Department' => [$name, 50]]);
        requireValidText('Department', $name);
    }
    $db->beginTransaction();
    $moveSubjects = $db->prepare("UPDATE subject_catalog SET department = ? WHERE department = ?");
    $moveUsers = $db->prepare("UPDATE users SET subject_role = ? WHERE subject_role = ?");
    $remove = $db->prepare("DELETE FROM departments WHERE department_name = ?");
    $removedDepartments = array_diff($existing, $names);
    $fallbackUserDept = mb_substr($names[0], 0, 50, 'UTF-8');
    foreach ($removedDepartments as $removed) {
        $moveSubjects->execute([$names[0], $removed]);
        $moveUsers->execute([$fallbackUserDept, $removed]);
        $remove->execute([$removed]);
    }
    if ($removedDepartments) {
        $updateCert = $db->prepare("UPDATE fcc_certificates SET areas_json = ? WHERE cert_id = ?");
        foreach ($db->query("SELECT cert_id, areas_json FROM fcc_certificates")->fetchAll() as $cert) {
            $areas = json_decode((string)$cert['areas_json'], true) ?: [];
            $moved = array_values(array_unique(array_map(fn($a) => in_array($a, $removedDepartments, true) ? $names[0] : $a, $areas)));
            if ($moved !== $areas) $updateCert->execute([json_encode($moved), (int)$cert['cert_id']]);
        }
    }
    $add = $db->prepare("INSERT INTO departments (department_name) VALUES (?) ON CONFLICT DO NOTHING");
    foreach ($names as $name) {
        $add->execute([$name]);
    }
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Departments saved']);
}

if ($action === 'save_subject_set') {
    requireAdminRole();
    $setId = (int)($input['set_id'] ?? 0);
    $setName = preg_replace('/\s+/', ' ', trim((string)($input['set_name'] ?? '')));
    $items = is_array($input['items'] ?? null) ? $input['items'] : [];
    if ($setName === '') {
        jsonResponse(['success' => false, 'message' => 'Please name the subject set.'], 400);
    }
    requireFieldLengths(['Set name' => [$setName, 60]]);
    requireValidText('Set name', $setName);
    if (!$items || count($items) > 300) {
        jsonResponse(['success' => false, 'message' => 'A subject set needs from 1 to 300 subjects.'], 400);
    }
    $clean = array_map('cleanSubjectItem', $items);
    $dupe = $db->prepare("SELECT COUNT(*) FROM subject_sets WHERE set_name = ? AND set_id <> ?");
    $dupe->execute([$setName, $setId]);
    if ((int)$dupe->fetchColumn()) {
        jsonResponse(['success' => false, 'message' => 'Another subject set already has that name.'], 400);
    }
    if ($setId > 0) {
        $stmt = $db->prepare("UPDATE subject_sets SET set_name = ?, items_json = ? WHERE set_id = ?");
        $stmt->execute([$setName, json_encode($clean), $setId]);
        if (!$stmt->rowCount()) {
            $find = $db->prepare("SELECT COUNT(*) FROM subject_sets WHERE set_id = ?");
            $find->execute([$setId]);
            if (!(int)$find->fetchColumn()) {
                jsonResponse(['success' => false, 'message' => 'That subject set no longer exists. Please reload and try again.'], 404);
            }
        }
    } else {
        $db->prepare("INSERT INTO subject_sets (set_name, items_json) VALUES (?, ?)")->execute([$setName, json_encode($clean)]);
        $setId = (int)$db->lastInsertId();
    }
    jsonResponse(['success' => true, 'message' => 'Subject set saved', 'set_id' => $setId]);
}

if ($action === 'delete_subject_set') {
    requireAdminRole();
    $db->prepare("DELETE FROM subject_sets WHERE set_id = ?")->execute([(int)($input['set_id'] ?? 0)]);
    jsonResponse(['success' => true, 'message' => 'Subject set removed']);
}

if ($action === 'add_term_subjects') {
    $termId = (int)($input['term_id'] ?? 0);
    requireTermExists($db, $termId);
    $items = is_array($input['items'] ?? null) ? $input['items'] : [];
    if (!$items || count($items) > 300) {
        jsonResponse(['success' => false, 'message' => 'Choose from 1 to 300 subjects to load.'], 400);
    }
    $clean = array_map('cleanSubjectItem', $items);
    $termLevel = termSchoolLevel($db, $termId);
    foreach ($clean as $s) {
        requireProgramFitsLevel($termLevel, $s['program'], $s['year']);
    }
    $existingStmt = $db->prepare("SELECT UPPER(subject_code) AS code, program, year_level FROM term_subjects WHERE term_id = ?");
    $existingStmt->execute([$termId]);
    $existingSet = [];
    foreach ($existingStmt->fetchAll() as $ex) {
        $existingSet[$ex['code'] . '|' . $ex['program'] . '|' . (int)$ex['year_level']] = true;
    }
    $ins = $db->prepare("INSERT INTO term_subjects (term_id, subject_code, subject_name, units, lab_units, lecture_hours, lab_hours, subject_type, program, year_level, curriculum, is_included) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2024 Revised', 1)");
    $added = 0;
    $db->beginTransaction();
    foreach ($clean as $s) {
        $key = strtoupper($s['code']) . '|' . $s['program'] . '|' . (int)$s['year'];
        if (isset($existingSet[$key])) continue;
        $ins->execute([$termId, $s['code'], $s['name'], $s['units'], $s['labUnits'], $s['lecHours'], $s['labHours'], $s['type'], $s['program'], $s['year']]);
        $existingSet[$key] = true;
        $added++;
    }
    $db->commit();
    setActivitySummary($added > 0 ? 'Loaded ' . activityCount($added, 'saved subject') . ' into ' . activityTerm($db, $termId) : '');
    jsonResponse(['success' => true, 'message' => "{$added} subject(s) added", 'added' => $added]);
}
