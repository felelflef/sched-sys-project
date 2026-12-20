<?php

if ($action === 'get_lifecycle' || isset($_GET['lifecycle'])) {
    $isFaculty = ($_SESSION['role'] ?? '') === 'faculty';
    $pubSelect = $isFaculty
        ? "SELECT term_id, published_version, published_at, published_by, schedule_json FROM schedule_publications"
        : "SELECT term_id, published_version, published_at, published_by FROM schedule_publications";
    $schedSelect = $isFaculty
        ? "'[]'::json"
        : "COALESCE((SELECT json_agg(t) FROM (
            SELECT s.*, c.room_name_number, TRIM(CONCAT(u.first_name, ' ', u.last_name)) AS faculty_name
            FROM schedules s
            JOIN classrooms c ON s.room_id = c.room_id
            JOIN users u ON s.faculty_id = u.user_id
            ORDER BY s.day_of_week, s.start_time
        ) t), '[]'::json)";

    $usersSelect = $isFaculty
        ? "'[]'::json"
        : "COALESCE((SELECT json_agg(t) FROM (SELECT user_id, first_name, last_name, email, role, subject_role, created_at FROM users ORDER BY user_id ASC) t), '[]'::json)";
    $curriculaSelect = $isFaculty
        ? "'[]'::json"
        : "COALESCE((SELECT json_agg(t) FROM (SELECT version_id, program, courses::text AS courses FROM program_curricula ORDER BY version_id DESC) t), '[]'::json)";
    $assignmentsSelect = $isFaculty
        ? "'[]'::json"
        : "COALESCE((SELECT json_agg(t) FROM (SELECT term_id, program, year_level, version_id, semester, choices::text AS choices FROM curriculum_assignments ORDER BY term_id, program, year_level) t), '[]'::json)";

    $payload = json_decode((string)$db->query("
        SELECT json_build_object(
            'initialized', EXISTS (SELECT 1 FROM app_settings WHERE setting_key = 'state_published'),
            'defaultLoadsRaw', (SELECT setting_value FROM app_settings WHERE setting_key = 'default_loads' LIMIT 1),
            'years', COALESCE((SELECT json_agg(t) FROM (SELECT * FROM school_years ORDER BY created_at DESC) t), '[]'::json),
            'terms', COALESCE((SELECT json_agg(t) FROM (SELECT * FROM school_terms ORDER BY term_id ASC) t), '[]'::json),
            'subjects', COALESCE((SELECT json_agg(t) FROM (SELECT * FROM term_subjects ORDER BY year_level ASC, subject_code ASC) t), '[]'::json),
            'sections', COALESCE((SELECT json_agg(t) FROM (SELECT * FROM academic_sections ORDER BY year_level ASC, section_code ASC) t), '[]'::json),
            'rooms', COALESCE((SELECT json_agg(t) FROM (SELECT room_id, room_name_number, room_type, capacity, floor_level, current_status FROM classrooms ORDER BY floor_level, room_name_number) t), '[]'::json),
            'faculty', COALESCE((SELECT json_agg(t) FROM (SELECT user_id, first_name, last_name, email, role, subject_role, employment_status, available_days, available_shifts, max_load, min_load, teaching_level, seasoned FROM users WHERE role IN ('faculty', 'program-head')) t), '[]'::json),
            'users', {$usersSelect},
            'schedules', {$schedSelect},
            'publications', COALESCE((SELECT json_agg(t) FROM ({$pubSelect}) t), '[]'::json),
            'catalog', COALESCE((SELECT json_agg(t) FROM (SELECT * FROM subject_catalog ORDER BY subject_code) t), '[]'::json),
            'departments', COALESCE((SELECT json_agg(department_name ORDER BY department_name) FROM departments), '[]'::json),
            'snapshots', COALESCE((SELECT json_agg(t) FROM (SELECT term_id, saved_at FROM schedule_snapshots) t), '[]'::json),
            'certificates', COALESCE((SELECT json_agg(t) FROM (SELECT cert_id, cert_name, areas_json, subjects_json FROM fcc_certificates ORDER BY cert_name) t), '[]'::json),
            'facultyCertificates', COALESCE((SELECT json_agg(t) FROM (SELECT u.email, fc.cert_id FROM faculty_certificates fc JOIN users u ON u.user_id = fc.user_id) t), '[]'::json),
            'subjectSets', COALESCE((SELECT json_agg(t) FROM (SELECT set_id, set_name, items_json FROM subject_sets ORDER BY set_name) t), '[]'::json),
            'curricula', {$curriculaSelect},
            'curriculumAssignments', {$assignmentsSelect}
        )::text
    ")->fetchColumn(), true);

    if ($isFaculty) {
        unset($payload['users'], $payload['curricula'], $payload['curriculumAssignments']);
    }

    if ($isFaculty) {
        $schedules = [];
        $publications = [];
        foreach ($payload['publications'] as $p) {
            array_push($schedules, ...(json_decode((string)($p['schedule_json'] ?? ''), true) ?: []));
            unset($p['schedule_json']);
            $publications[] = $p;
        }
        $payload['schedules'] = $schedules;
        $payload['publications'] = $publications;
    }

    $loads = ['Full-time' => ['min' => 24, 'max' => 39], 'Part-time' => ['min' => 15, 'max' => 24]];
    $savedLoads = json_decode((string)($payload['defaultLoadsRaw'] ?? ''), true);
    foreach (['Full-time', 'Part-time'] as $status) {
        if (isset($savedLoads[$status]['min'], $savedLoads[$status]['max'])) {
            $loads[$status] = ['min' => (int)$savedLoads[$status]['min'], 'max' => (int)$savedLoads[$status]['max']];
        }
    }
    unset($payload['defaultLoadsRaw']);
    $payload['defaultLoads'] = $loads;
    $payload['csrf_token'] = generateCSRF();

    jsonResponse(['success' => true, 'data' => $payload]);
}

if ($action === 'publish_preview') {
    if (!in_array($_SESSION['role'] ?? '', ['admin', 'program-head'], true)) {
        jsonResponse(['success' => false, 'error' => 'Only the Academic Head/Admin or a Program Head can see unpublished changes.'], 403);
    }
    $termId = (int)($_GET['term_id'] ?? 0);
    try {
        $db->beginTransaction();
        $db->exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
        $term = $db->prepare('SELECT schedule_version FROM school_terms WHERE term_id = ?');
        $term->execute([$termId]);
        $version = $term->fetchColumn();
        if ($version === false) {
            $db->rollBack();
            jsonResponse(['success' => false, 'error' => 'That school term no longer exists. Please reload and try again.'], 400);
        }
        $before = publishedScheduleRows($db, $termId);
        $after = termScheduleRows($db, $termId);
        $issues = timetablePublicationIssues($db, $termId, $after);
        $db->commit();
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
        error_log('schedules.php publish preview: ' . $e->getMessage());
        jsonResponse(['success' => false, 'error' => 'Could not check the timetable. Please try again.'], 500);
    }
    $difference = scheduleDifference($before ?? [], $after);
    jsonResponse(['success' => true, 'data' => [
        'term_id' => $termId,
        'schedule_version' => (int)$version,
        'neverPublished' => $before === null,
        'classes' => count($after),
        'added' => $difference['added'],
        'removed' => $difference['removed'],
        'issues' => $issues,
        'teachers' => array_values(array_filter($difference['teachers']))
    ]]);
}
