<?php

if ($action === 'save_faculty_qualifications') {
    requireAdminRole();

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

    $blocked = classesLosingQualification($db, ['userCerts' => [$userId => $certIds]]);
    if ($blocked && empty($input['remove_classes'])) {
        jsonResponse(['success' => false, 'message' => 'This teacher still has ' . lostClassCodes($blocked) . ' classes this term. Reassign them first. No changes were made.'], 409);
    }

    $db->beginTransaction();
    removeScheduleRows($db, $blocked);
    $db->prepare("DELETE FROM faculty_certificates WHERE user_id = ?")->execute([$userId]);
    $insertCert = $db->prepare("INSERT INTO faculty_certificates (user_id, cert_id) VALUES (?, ?)");
    foreach ($certIds as $certId) {
        $insertCert->execute([$userId, $certId]);
    }
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'FCC certificates saved']);
}

if ($action === 'save_certificate') {
    requireAdminRole();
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
    if ($blocked && empty($input['remove_classes'])) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'Teachers holding this certificate still have ' . lostClassCodes($blocked) . ' classes this term that it would no longer cover. No changes were made.'], 409);
    }
    removeScheduleRows($db, $blocked);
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
    jsonResponse(['success' => true, 'message' => 'Certificate saved', 'cert_id' => $certId]);
}

if ($action === 'delete_certificate') {
    requireAdminRole();
    $certId = (int)($input['cert_id'] ?? 0);
    $db->beginTransaction();
    $blocked = classesLosingQualification($db, ['certAreas' => [$certId => null]]);
    if ($blocked && empty($input['remove_classes'])) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'Teachers still rely on this certificate for ' . lostClassCodes($blocked) . ' classes this term. No changes were made.'], 409);
    }
    removeScheduleRows($db, $blocked);
    $db->prepare("DELETE FROM fcc_certificates WHERE cert_id = ?")->execute([$certId]);
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Certificate deleted']);
}

if ($action === 'save_faculty_availability') {
    requireAdminRole();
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

    $findUser = $db->prepare("SELECT user_id, max_load, teaching_level FROM users WHERE email = ? AND role IN ('faculty', 'program-head')");
    $findUser->execute([trim((string)($input['email'] ?? ''))]);
    $current = $findUser->fetch();
    $userId = (int)($current['user_id'] ?? 0);
    if (!$userId) {
        jsonResponse(['success' => false, 'message' => 'That teacher has no user account in the database.'], 404);
    }

    $maxLoad = requireIntInRange('Maximum load', $input['max_load'] ?? 30, 3, 40);
    $minLoad = isset($input['min_load']) && $input['min_load'] !== '' ? requireIntInRange('Minimum load', $input['min_load'], 0, 40) : null;
    if ($minLoad !== null && $minLoad > $maxLoad) {
        rejectInput("The minimum load ({$minLoad} units) can't be more than the maximum ({$maxLoad} units).");
    }
    $teachingLevel = in_array($input['teaching_level'] ?? '', TEACHING_LEVELS, true) ? $input['teaching_level'] : 'tertiary';

    $levelChanged = $teachingLevel !== ($current['teaching_level'] ?: 'tertiary');
    $loadLowered = $maxLoad < ((int)$current['max_load'] ?: 30);
    $problem = teacherChangeProblem($db, $userId, $days ? ['days' => $days, 'shifts' => $shifts] : null, $levelChanged ? $teachingLevel : null, $loadLowered ? $maxLoad : null);
    if ($problem !== null) {
        jsonResponse(['success' => false, 'message' => 'This teacher ' . lcfirst($problem) . ' Reassign those classes first. No changes were made.'], 409);
    }
    $seasoned = !empty($input['seasoned']) ? 1 : 0;
    $values = [$status, implode(',', $days), implode(',', $shifts), $maxLoad, $minLoad, $teachingLevel, $seasoned];
    $update = $db->prepare("UPDATE users SET employment_status = ?, available_days = ?, available_shifts = ?, max_load = ?, min_load = ?, teaching_level = ?, seasoned = ?
            WHERE user_id = ? AND (employment_status, available_days, available_shifts, max_load, min_load, teaching_level, seasoned) IS DISTINCT FROM (?, ?, ?, ?, ?, ?, ?)");
    $update->execute([...$values, $userId, ...$values]);
    if ($update->rowCount() === 0) setActivitySummary('');
    jsonResponse(['success' => true, 'message' => 'Availability saved']);
}
