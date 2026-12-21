<?php
require_once __DIR__ . '/../includes/api.php';

requireAnyRole(['admin']);

const BACKUP_TABLES = [
    'app_settings'          => ['cols' => ['setting_key', 'setting_value'], 'seq' => null],
    'departments'           => ['cols' => ['department_name'], 'seq' => null],
    'fcc_certificates'      => ['cols' => ['cert_id', 'cert_name', 'areas_json', 'subjects_json'], 'seq' => 'cert_id'],
    'subject_catalog'       => ['cols' => ['subject_code', 'subject_title', 'department', 'it_only', 'units', 'level', 'catalog_id'], 'seq' => 'catalog_id'],
    'subject_sets'          => ['cols' => ['set_id', 'set_name', 'items_json'], 'seq' => 'set_id'],
    'program_curricula'     => ['cols' => ['version_id', 'program', 'courses'], 'seq' => null],
    'classrooms'            => ['cols' => ['room_id', 'room_name_number', 'room_type', 'capacity', 'floor_level', 'current_status'], 'seq' => 'room_id'],
    'users'                 => ['cols' => ['user_id', 'first_name', 'last_name', 'email', 'password_hash', 'role', 'subject_role', 'employment_status', 'available_days', 'available_shifts', 'max_load', 'min_load', 'teaching_level', 'seasoned', 'must_change_password', 'created_at'], 'seq' => 'user_id'],
    'faculty_certificates'  => ['cols' => ['user_id', 'cert_id'], 'seq' => null],
    'faculty_qualifications'=> ['cols' => ['user_id', 'subject_code'], 'seq' => null],
    'school_years'          => ['cols' => ['year_id', 'year_code', 'is_active', 'created_at'], 'seq' => 'year_id'],
    'school_terms'          => ['cols' => ['term_id', 'year_id', 'term_name', 'level', 'start_date', 'end_date', 'status', 'is_active', 'schedule_version', 'excluded_rooms', 'excluded_faculty'], 'seq' => 'term_id'],
    'curriculum_assignments'=> ['cols' => ['term_id', 'program', 'year_level', 'version_id', 'semester', 'choices'], 'seq' => null],
    'term_subjects'         => ['cols' => ['subject_id', 'term_id', 'subject_code', 'subject_name', 'units', 'lab_units', 'lecture_hours', 'lab_hours', 'subject_type', 'program', 'year_level', 'curriculum', 'is_included'], 'seq' => 'subject_id'],
    'academic_sections'     => ['cols' => ['section_id', 'term_id', 'section_code', 'section_name', 'program', 'year_level', 'student_count', 'adviser', 'shift', 'home_room', 'subject_teachers', 'is_included'], 'seq' => 'section_id'],
    'schedules'             => ['cols' => ['schedule_id', 'term_id', 'room_id', 'faculty_id', 'subject_code', 'subject_category', 'section_name', 'day_of_week', 'start_time', 'end_time', 'ai_generated', 'is_locked'], 'seq' => 'schedule_id'],
    'schedule_publications' => ['cols' => ['term_id', 'published_version', 'published_at', 'published_by', 'schedule_json'], 'seq' => null],
    'schedule_snapshots'    => ['cols' => ['term_id', 'saved_at', 'schedule_json'], 'seq' => null],
];

$method = $_SERVER['REQUEST_METHOD'];
$db = getDB();

if ($method === 'GET' && ($_GET['action'] ?? '') === 'download') {
    expectActivity($db, 'backup', 'download', []);
    $db->beginTransaction();
    try {
        $db->exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
        $tables = [];
        $counts = [];
        foreach (BACKUP_TABLES as $table => $meta) {
            $colList = implode(', ', $meta['cols']);
            $rows = $db->query("SELECT {$colList} FROM {$table}")->fetchAll(PDO::FETCH_ASSOC);
            $tables[$table] = $rows;
            $counts[$table] = count($rows);
        }
        $db->commit();
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
        error_log('backup.php download: ' . $e->getMessage());
        jsonResponse(['success' => false, 'error' => 'Could not export the database backup. Please try again.'], 500);
    }

    setActivitySummary('Downloaded a full database backup (' . ($counts['schedules'] ?? 0) . ' classes, ' . ($counts['users'] ?? 0) . ' users, ' . ($counts['subject_catalog'] ?? 0) . ' catalog subjects)');
    jsonResponse([
        'success' => true,
        'data' => [
            'format'      => 'sti-schedule-backup',
            'version'     => 1,
            'exported_at' => gmdate('c'),
            'exported_by' => (string)($_SESSION['email'] ?? ''),
            'counts'      => $counts,
            'tables'      => $tables,
        ],
    ]);
}

if ($method === 'POST') {
    requireCSRF();
    $input = json_decode(file_get_contents('php://input'), true);
    if (!is_array($input) || ($input['action'] ?? '') !== 'restore') {
        jsonResponse(['success' => false, 'error' => 'Invalid backup action.'], 400);
    }
    $backup = $input['backup'] ?? null;
    if (!is_array($backup) || ($backup['format'] ?? '') !== 'sti-schedule-backup' || (int)($backup['version'] ?? 0) !== 1 || !is_array($backup['tables'] ?? null)) {
        jsonResponse(['success' => false, 'error' => 'This file is not a valid STI Scheduling System backup (.json).'], 400);
    }
    $tablesData = $backup['tables'];
    $usersRows = $tablesData['users'] ?? [];
    if (!is_array($usersRows) || !count(array_filter($usersRows, fn($u) => is_array($u) && ($u['role'] ?? '') === 'admin'))) {
        jsonResponse(['success' => false, 'error' => 'Backup must contain at least one Admin account so you are not locked out.'], 400);
    }

    expectActivity($db, 'backup', 'restore', []);
    $currentEmail = strtolower((string)($_SESSION['email'] ?? ''));
    $currentToken = (string)($_SESSION['session_token'] ?? '');

    $db->beginTransaction();
    try {
        $truncateList = implode(', ', array_keys(BACKUP_TABLES));
        $db->exec("TRUNCATE TABLE {$truncateList} RESTART IDENTITY CASCADE");

        foreach (BACKUP_TABLES as $table => $meta) {
            $rows = $tablesData[$table] ?? [];
            if (!is_array($rows) || !$rows) continue;
            $cols = $meta['cols'];
            $colList = implode(', ', $cols);
            $rowPlaceholder = '(' . implode(', ', array_fill(0, count($cols), '?')) . ')';
            foreach (array_chunk($rows, 200) as $chunk) {
                $chunk = array_values(array_filter($chunk, 'is_array'));
                if (!$chunk) continue;
                $values = [];
                foreach ($chunk as $row) {
                    foreach ($cols as $col) {
                        $val = $row[$col] ?? null;
                        if (is_bool($val)) $val = $val ? 'true' : 'false';
                        elseif (is_array($val)) $val = json_encode($val, JSON_THROW_ON_ERROR);
                        $values[] = $val;
                    }
                }
                $stmt = $db->prepare("INSERT INTO {$table} ({$colList}) VALUES " . implode(', ', array_fill(0, count($chunk), $rowPlaceholder)));
                $stmt->execute($values);
            }
            if ($meta['seq'] !== null) {
                $seqCol = $meta['seq'];
                $db->exec("SELECT setval(pg_get_serial_sequence('{$table}', '{$seqCol}'), COALESCE((SELECT MAX({$seqCol}) FROM {$table}), 1), (SELECT MAX({$seqCol}) IS NOT NULL FROM {$table}))");
            }
        }

        // Keep the restoring admin signed in if their account exists in the restored backup.
        if ($currentEmail !== '' && $currentToken !== '') {
            $findMe = $db->prepare("SELECT user_id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1");
            $findMe->execute([$currentEmail]);
            $myId = $findMe->fetchColumn();
            if ($myId !== false) {
                $db->prepare("UPDATE users SET active_session_token = ? WHERE user_id = ?")->execute([$currentToken, (int)$myId]);
                $_SESSION['user_id'] = (int)$myId;
            }
        }

        $db->commit();
        clearSchemaStamp();
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
        error_log('backup.php restore: ' . $e->getMessage());
        jsonResponse(['success' => false, 'error' => 'Restore failed and nothing was changed. Check that the backup file is intact.'], 500);
    }

    $schedCount = count((array)($tablesData['schedules'] ?? []));
    $userCount = count($usersRows);
    $subjCount = count((array)($tablesData['subject_catalog'] ?? []));
    setActivitySummary("Restored the database from a backup ({$schedCount} classes, {$userCount} users, {$subjCount} catalog subjects)");
    jsonResponse([
        'success' => true,
        'data' => [
            'schedules' => $schedCount,
            'users'     => $userCount,
            'subjects'  => $subjCount,
        ],
    ]);
}

jsonResponse(['success' => false, 'error' => 'Method not allowed'], 405);
