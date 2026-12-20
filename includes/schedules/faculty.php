<?php

if ($action === 'save_faculty_qualifications') {

    $findUser = $db->prepare("SELECT user_id FROM users WHERE email = ? AND role IN ('faculty', 'program-head')");
    $findUser->execute([trim($input['email'] ?? '')]);
    $userId = (int)$findUser->fetchColumn();
    if (!$userId) {
        jsonResponse(['success' => false, 'message' => 'That teacher has no user account in the database.'], 404);
    }

    $knownCerts = array_map('intval', $db->query("SELECT cert_id FROM fcc_certificates")->fetchAll(PDO::FETCH_COLUMN));
    $certIds = array_values(array_unique(array_map('intval', is_array($input['cert_ids'] ?? null) ? $input['cert_ids'] : [])));
    if (array_diff($certIds, $knownCerts)) {
        jsonResponse(['success' => false, 'message' => 'One of those FCC certificates no longer exists. Please reload and try again.'], 400);
    }

    $held = $db->prepare("SELECT cert_id FROM faculty_certificates WHERE user_id = ?");
    $held->execute([$userId]);
    $heldIds = array_map('intval', $held->fetchAll(PDO::FETCH_COLUMN));
    if (empty($input['remove_profile']) && !array_diff($heldIds, $certIds) && !array_diff($certIds, $heldIds)) {
        setActivitySummary('');
        jsonResponse(['success' => true, 'message' => 'FCC certificates saved']);
    }

    // A qualification edit must never remove meetings, even from older clients.
    if (classesLosingQualification($db, ['userCerts' => [$userId => $certIds]])) {
        rejectInput('Reassign affected classes before removing their FCC coverage.');
    }
    $db->beginTransaction();
    $db->prepare("DELETE FROM faculty_certificates WHERE user_id = ?")->execute([$userId]);
    $insertCert = $db->prepare("INSERT INTO faculty_certificates (user_id, cert_id) VALUES (?, ?)");
    foreach ($certIds as $certId) {
        $insertCert->execute([$userId, $certId]);
    }
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'FCC certificates saved']);
}

if ($action === 'save_certificate') {
    $certId = (int)($input['cert_id'] ?? 0);
    [$name, $areas, $subjects] = cleanCertificate($db, $input);
    $db->beginTransaction();
    $dupe = $db->prepare("SELECT COUNT(*) FROM fcc_certificates WHERE cert_name = ? AND cert_id <> ?");
    $dupe->execute([$name, $certId]);
    if ((int)$dupe->fetchColumn()) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'Another certificate already has that name.'], 409);
    }
    $blocked = $certId > 0 ? classesLosingQualification($db, ['certAreas' => [$certId => $areas], 'certSubjects' => [$certId => $subjects]]) : [];
    if ($blocked) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'Teachers holding this certificate still have ' . lostClassCodes($blocked) . ' classes this term that it would no longer cover. No changes were made.'], 409);
    }
    if ($certId > 0) {
        $upd = $db->prepare("UPDATE fcc_certificates SET cert_name = ?, areas_json = ?, subjects_json = ? WHERE cert_id = ?");
        $upd->execute([$name, json_encode($areas), json_encode($subjects), $certId]);
        if (!$upd->rowCount()) {
            $db->rollBack();
            jsonResponse(['success' => false, 'message' => 'That certificate no longer exists. Please reload and try again.'], 404);
        }
    } else {
        $db->prepare("INSERT INTO fcc_certificates (cert_name, areas_json, subjects_json) VALUES (?, ?, ?)")->execute([$name, json_encode($areas), json_encode($subjects)]);
        $certId = (int)$db->lastInsertId();
    }
    $db->commit();
    jsonResponse(['success' => true, 'data' => ['cert_id' => $certId], 'message' => 'Certificate saved', 'cert_id' => $certId]);
}

if ($action === 'delete_certificate') {
    $certId = (int)($input['cert_id'] ?? 0);
    $db->beginTransaction();
    $blocked = classesLosingQualification($db, ['certAreas' => [$certId => null]]);
    if ($blocked) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'Teachers still rely on this certificate for ' . lostClassCodes($blocked) . ' classes this term. No changes were made.'], 409);
    }
    $db->prepare("DELETE FROM fcc_certificates WHERE cert_id = ?")->execute([$certId]);
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Certificate deleted']);
}

if ($action === 'save_faculty_availability') {
    $status = $input['status'] ?? '';
    if (!in_array($status, ['Full-time', 'Part-time'], true)) {
        rejectInput('Employment status must be Full-time or Part-time.');
    }

    $sentDays = is_array($input['days'] ?? null) ? array_values(array_unique($input['days'])) : [];
    $sentShifts = is_array($input['shifts'] ?? null) ? array_values(array_unique($input['shifts'])) : [];
    $days = array_values(array_intersect(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], $sentDays));
    $shifts = array_values(array_filter($sentShifts, function ($entry) {
        $window = availabilityWindow($entry);
        return $window !== null && $window[0] >= SCHOOL_DAY_START && $window[1] <= SCHOOL_DAY_END
            && strtotime("1970-01-01 {$window[1]}") - strtotime("1970-01-01 {$window[0]}") >= 3600;
    }));
    if (count($days) !== count($sentDays) || count($shifts) !== count($sentShifts) || strlen(implode(',', $shifts)) > 30) {
        rejectInput('Please choose valid days and available hours (between 6:30 AM and 7:00 PM, at least 1 hour).');
    }
    if ($status === 'Full-time') {
        $days = [];
        $shifts = [];
    } elseif ((bool)$days !== (bool)$shifts) {
        rejectInput('Choose at least one day and the available hours.');
    }

    $findUser = $db->prepare("SELECT user_id, first_name, last_name, max_load, available_days, employment_status, teaching_level, subject_role FROM users WHERE email = ? AND role IN ('faculty', 'program-head')");
    $findUser->execute([trim((string)($input['email'] ?? ''))]);
    $current = $findUser->fetch();
    $userId = (int)($current['user_id'] ?? 0);
    if (!$userId) {
        jsonResponse(['success' => false, 'message' => 'That teacher has no user account in the database.'], 404);
    }

    $full = $status === 'Full-time';
    $maxLoad = requireIntInRange('Maximum load', $input['max_load'] ?? 39, 3, $full ? 39 : 40);
    $minLoad = isset($input['min_load']) && $input['min_load'] !== '' ? requireIntInRange('Minimum load', $input['min_load'], $full ? 24 : 0, 40) : null;
    if ($minLoad !== null && $minLoad > $maxLoad) {
        rejectInput("The minimum load ({$minLoad} units) can't be more than the maximum ({$maxLoad} units).");
    }
    $teachingLevel = in_array($input['teaching_level'] ?? '', TEACHING_LEVELS, true) ? $input['teaching_level'] : 'tertiary';
    if ($full && $maxLoad < ($teachingLevel === 'tertiary' ? 24 : 30)) {
        rejectInput('The maximum must allow at least 24 College units or 30 units for teachers covering SHS.');
    }
    $profile = array_key_exists('profile_name', $input);
    if ($profile) {
        $name = trim((string)$input['profile_name']);
        if (!preg_match("/^\\p{L}[\\p{L}\\p{M}0-9 .'\\x{2019}-]*$/uD", $name)) {
            rejectInput('Enter a valid faculty name starting with a letter.');
        }
        [$first, $last] = array_pad(preg_split('/\s+/u', $name, 2), 2, '');
        $dept = trim((string)($input['subject_role'] ?? $current['subject_role']));
        requireFieldLengths(['First name'=>[$first,50], 'Last name'=>[$last,50], 'Department'=>[$dept,50]]);
        if ($dept !== '') requireKnownDepartment($db, $dept, [(string)$current['subject_role']]);
        if (!is_array($input['cert_ids'] ?? null)) rejectInput('Missing qualifications.');
        $certIds = array_unique(array_map('intval', $input['cert_ids']));
        $known = $db->query('SELECT cert_id FROM fcc_certificates')->fetchAll(PDO::FETCH_COLUMN);
        if (array_diff($certIds, $known)) rejectInput('A selected certificate no longer exists.');
        $duplicate = $db->prepare("SELECT 1 FROM users WHERE user_id <> ? AND LOWER(TRIM(CONCAT(first_name,' ',last_name))) = LOWER(?)");
        $duplicate->execute([$userId, $name]);
        if ($duplicate->fetchColumn()) rejectInput('That name is already in use. Add a distinguishing number.');
        $lost = classesLosingQualification($db, ['userCerts' => [$userId => $certIds]]);
        if ($lost) rejectInput('Reassign ' . lostClassCodes($lost) . ' before removing FCC coverage.');
    }
    $checkHours = !$full && ($days || $current['available_days'] || $current['employment_status'] !== $status);
    $problem = teacherChangeProblem($db, $userId, $checkHours ? ['days'=>$days,'shifts'=>$shifts] : null,
        $teachingLevel !== ($current['teaching_level'] ?: 'tertiary') ? $teachingLevel : null,
        $maxLoad < ((int)$current['max_load'] ?: 39) ? $maxLoad : null);
    if ($problem !== null) rejectInput('This teacher ' . lcfirst($problem) . ' Reassign those classes first.');
    $seasoned = !empty($input['seasoned']) ? 1 : 0;
    $values = [$status, implode(',', $days), implode(',', $shifts), $maxLoad, $minLoad, $teachingLevel, $seasoned];
    $update = $db->prepare("UPDATE users SET employment_status = ?, available_days = ?, available_shifts = ?, max_load = ?, min_load = ?, teaching_level = ?, seasoned = ?
            WHERE user_id = ? AND (employment_status, available_days, available_shifts, max_load, min_load, teaching_level, seasoned) IS DISTINCT FROM (?, ?, ?, ?, ?, ?, ?)");
    if ($profile) {
        $oldFullName = trim("{$current['first_name']} {$current['last_name']}");
        $newFullName = trim("{$first} {$last}");
        $db->beginTransaction();
        try {
            $update->execute([...$values, $userId, ...$values]);
            $db->prepare('UPDATE users SET first_name=?, last_name=?, subject_role=? WHERE user_id=?')->execute([$first,$last,$dept,$userId]);
            $db->prepare('DELETE FROM faculty_certificates WHERE user_id=?')->execute([$userId]);
            $insert = $db->prepare('INSERT INTO faculty_certificates (user_id,cert_id) VALUES (?,?)');
            foreach ($certIds as $id) $insert->execute([$userId,$id]);
            if ($oldFullName !== $newFullName) {
                rewriteJsonColumn($db, 'schedule_publications', 'term_id', 'schedule_json', function(array $rows) use ($userId, $newFullName) {
                    foreach ($rows as &$row) {
                        if ((int)($row['faculty_id'] ?? 0) === $userId) $row['faculty_name'] = $newFullName;
                    }
                    unset($row);
                    return $rows;
                });
            }
            $db->commit();
        } catch (Throwable $e) {
            if ($db->inTransaction()) $db->rollBack();
            throw $e;
        }
        jsonResponse(['success'=>true,'data'=>['saved'=>true],'message'=>'Profile saved. Existing assignments kept.']);
    }
    $update->execute([...$values, $userId, ...$values]);
    if ($update->rowCount() === 0) setActivitySummary('');
    jsonResponse(['success' => true, 'message' => 'Availability saved']);
}
