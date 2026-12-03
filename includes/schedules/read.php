<?php
// api/schedules.php, GET: the school setup and timetables the app loads when it opens.
// Included by api/schedules.php, which has already checked the login and set $db and $action.

// Full lifecycle fetch
if ($action === 'get_lifecycle' || isset($_GET['lifecycle'])) {
    try {
        $years = $db->query("SELECT * FROM school_years ORDER BY created_at DESC")->fetchAll();
        $terms = $db->query("SELECT * FROM school_terms ORDER BY term_id ASC")->fetchAll();
        $subjects = $db->query("SELECT * FROM term_subjects ORDER BY year_level ASC, subject_code ASC")->fetchAll();
        $sections = $db->query("SELECT * FROM academic_sections ORDER BY year_level ASC, section_code ASC")->fetchAll();
        $rooms = $db->query("SELECT room_id, room_name_number, room_type, capacity, floor_level, current_status FROM classrooms ORDER BY floor_level, room_name_number")->fetchAll();
        $faculty = $db->query("SELECT user_id, first_name, last_name, email, role, subject_role, employment_status, available_days, available_shifts, max_load, min_load, teaching_level, seasoned FROM users WHERE role IN ('faculty', 'program-head')")->fetchAll();
        $schedules = $db->query("
                SELECT s.*, c.room_name_number, CONCAT(u.first_name, ' ', u.last_name) AS faculty_name
                FROM schedules s
                JOIN classrooms c ON s.room_id = c.room_id
                JOIN users u ON s.faculty_id = u.user_id
                ORDER BY s.day_of_week, s.start_time
            ")->fetchAll();
        $initialized = isStatePublished($db);
        $catalog = $db->query("SELECT * FROM subject_catalog ORDER BY subject_code")->fetchAll();
        $departments = $db->query("SELECT department_name FROM departments ORDER BY department_name")->fetchAll(PDO::FETCH_COLUMN);

        $snapshots = $db->query("SELECT term_id, saved_at FROM schedule_snapshots")->fetchAll();
        try {
            $certificates = loadCertificateRows($db);
            $facultyCertificates = $db->query("SELECT u.email, fc.cert_id FROM faculty_certificates fc JOIN users u ON u.user_id = fc.user_id")->fetchAll();
        } catch (Exception $e) {
            $certificates = [];
            $facultyCertificates = [];
        }
        try {
            $subjectSets = $db->query("SELECT set_id, set_name, items_json FROM subject_sets ORDER BY set_name")->fetchAll();
        } catch (Exception $e) {
            $subjectSets = []; // The table could not be created, so there are no sets
        }

        jsonResponse([
            'success' => true,
            'data' => [
                'initialized' => $initialized,
                'years' => $years,
                'terms' => $terms,
                'subjects' => $subjects,
                'sections' => $sections,
                'rooms' => $rooms,
                'faculty' => $faculty,
                'schedules' => $schedules,
                'catalog' => $catalog,
                'departments' => $departments,
                'snapshots' => $snapshots,
                'subjectSets' => $subjectSets,
                'certificates' => $certificates,
                'facultyCertificates' => $facultyCertificates,
                'defaultLoads' => loadDefaultLoads($db)
            ]
        ]);
    } catch (Exception $e) {
        error_log('schedules.php lifecycle: ' . $e->getMessage());
        jsonResponse(['success' => false, 'error' => 'A server error occurred. Please try again later.'], 500);
    }
}
