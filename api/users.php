<?php
require_once __DIR__ . '/../includes/api.php';
$db = getDB();

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    requireAnyRole(['admin', 'program-head']);
    try {
        $stmt = $db->query("SELECT user_id, first_name, last_name, email, role, subject_role, created_at FROM users ORDER BY user_id ASC");
        $users = $stmt->fetchAll();
        jsonResponse(['success' => true, 'data' => $users]);
    } catch (PDOException $e) {
        error_log('users.php: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'A server error occurred. Please try again later.'], 500);
    }
}

requireMethod('POST');
requireAnyRole(['admin', 'program-head']);
requireCSRF();

$input = readJsonInput(true);
$action = $input['action'];

if (($_SESSION['role'] ?? '') !== 'admin') {
    $target = $db->prepare("SELECT role FROM users WHERE email = ?");
    $target->execute([trim((string)($input['email'] ?? ''))]);
    if ($action !== 'edit_user' || !in_array($target->fetchColumn(), ['faculty', 'program-head'], true)) {
        jsonResponse(['success' => false, 'message' => 'Only the Academic Head/Admin can manage user accounts.'], 403);
    }
}
expectActivity($db, 'users', (string)$action, $input);

function requireValidUserName(string $firstName, string $lastName): void {
    if (!preg_match("/^\\p{L}[\\p{L}\\p{M}0-9 .'\\x{2019}-]*$/uD", $firstName) ||
        !preg_match("/^[\\p{L}\\p{M}0-9 .'\\x{2019}-]*$/uD", $lastName)) {
        rejectInput('Start with a letter. Use letters, numbers, spaces, periods, apostrophes or hyphens.');
    }
}

function temporaryPassword(): string {
    $letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ';
    $digits = '23456789';
    do {
        $password = '';
        for ($i = 0; $i < 10; $i++) {
            $pool = $i % 3 === 2 ? $digits : $letters;
            $password .= $pool[random_int(0, strlen($pool) - 1)];
        }
    } while (passwordProblem($password) !== null);
    return $password;
}

require __DIR__ . '/../includes/users/import.php';

if ($action === 'add' || $action === 'edit_user') {
    $firstName = trim($input['first_name'] ?? '');
    $lastName = trim($input['last_name'] ?? '');
    $email = trim($input['email'] ?? '');
}

if ($action === 'add') {
    $password = trim($input['password'] ?? '');
    $role = $input['role'] ?? 'faculty';
    $subjectRole = trim($input['subject_role'] ?? 'IT / Computing');

    if ($firstName === '' || $lastName === '' || empty($email)) {
        jsonResponse(['success' => false, 'message' => 'First name, last name, and username are required'], 400);
    }
    requireFieldLengths(['First name' => [$firstName, 50], 'Last name' => [$lastName, 50], 'Username' => [explode('@', $email)[0], 64], 'Department' => [$subjectRole, 50]]);

    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
        jsonResponse(['success' => false, 'message' => 'Invalid username format'], 400);
    }
    if (!preg_match('/^[a-z0-9._-]+@sti\.edu$/i', $email)) {
        jsonResponse(['success' => false, 'message' => 'Use only letters, numbers, dots, hyphens or underscores in the username.'], 400);
    }
    requireValidUserName($firstName, $lastName);

    if (!in_array($role, ['admin', 'program-head', 'faculty'], true)) {
        jsonResponse(['success' => false, 'message' => 'Choose Faculty, Program Head/Assistant Principal or Academic Head/Admin.'], 400);
    }

    if ($role === 'admin') {
        $subjectRole = null;
    } else {
        if (empty($subjectRole)) {
            $subjectRole = 'IT / Computing';
        }
        requireKnownDepartment($db, $subjectRole, ['IT', 'IT / Computing']);
    }

    if ($passwordError = passwordProblem($password)) {
        jsonResponse(['success' => false, 'message' => $passwordError], 400);
    }

    $stmt = $db->prepare("SELECT user_id FROM users WHERE LOWER(email) = LOWER(?)");
    $stmt->execute([$email]);
    if ($stmt->fetch()) {
        jsonResponse(['success' => false, 'message' => 'This username is already taken'], 400);
    }

    $passwordHash = password_hash($password, PASSWORD_BCRYPT);

    try {
        $teachingLevel = in_array($input['teaching_level'] ?? '', TEACHING_LEVELS, true) ? $input['teaching_level'] : 'tertiary';
        $status = $role !== 'admin' && ($input['employment_status'] ?? '') === 'Part-time' ? 'Part-time' : 'Full-time';
        $range = loadDefaultLoads($db)[$status];
        $max = $status === 'Full-time' ? min(39, max(30, $range['max'])) : $range['max'];
        $min = $status === 'Full-time' ? min($max, max(24, $range['min'])) : $range['min'];
        $stmt = $db->prepare("INSERT INTO users (first_name, last_name, email, password_hash, role, subject_role, must_change_password, teaching_level, employment_status, min_load, max_load) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        $stmt->execute([$firstName, $lastName, $email, $passwordHash, $role, $subjectRole, 'false', $teachingLevel, $status, $min, $max]);
        $userId = $db->lastInsertId();

        $response = ['success' => true, 'message' => 'User created successfully', 'user_id' => $userId];
        jsonResponse($response);
    } catch (PDOException $e) {
        error_log('users.php: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'A server error occurred. Please try again later.'], 500);
    }
} elseif ($action === 'edit_user') {
    $subjectRole = isset($input['subject_role']) ? trim($input['subject_role']) : null;
    $newRole = isset($input['role']) ? trim((string)$input['role']) : null;

    if (empty($email) || empty($firstName)) {
        jsonResponse(['success' => false, 'message' => 'Username and first name are required'], 400);
    }
    requireFieldLengths(['First name' => [$firstName, 50], 'Last name' => [$lastName, 50], 'Department' => [$subjectRole, 50]]);
    requireValidUserName($firstName, $lastName);
    $duplicate = $db->prepare("SELECT 1 FROM users WHERE email <> ? AND LOWER(TRIM(CONCAT(first_name,' ',last_name))) = LOWER(?)");
    $duplicate->execute([$email, trim($firstName . ' ' . $lastName)]);
    if ($duplicate->fetchColumn()) rejectInput('That name is already in use. Add a distinguishing number.');

    $currentStmt = $db->prepare("SELECT user_id, first_name, last_name, role, subject_role FROM users WHERE email = ?");
    $currentStmt->execute([$email]);
    $currentUser = $currentStmt->fetch();
    if (!$currentUser) {
        jsonResponse(['success' => false, 'message' => 'User account not found'], 404);
    }
    if ($subjectRole !== null) {
        requireKnownDepartment($db, $subjectRole, [(string)$currentUser['subject_role']]);
    }
    $roleChanged = false;
    if ($newRole !== null && $newRole !== $currentUser['role']) {
        if (($_SESSION['role'] ?? '') !== 'admin') {
            jsonResponse(['success' => false, 'message' => 'Only the Academic Head/Admin can change user roles.'], 403);
        }
        if ($currentUser['role'] === 'admin' || strtolower($email) === 'admin@sti.edu') {
            jsonResponse(['success' => false, 'message' => 'Cannot change the role of an administrator account.'], 400);
        }
        if (!in_array($newRole, ['faculty', 'program-head'], true)) {
            jsonResponse(['success' => false, 'message' => 'Role can only be changed between Faculty Member and Program Head/Assistant Principal.'], 400);
        }
        $roleChanged = true;
    }

    $oldFullName = trim("{$currentUser['first_name']} {$currentUser['last_name']}");
    $newFullName = trim("{$firstName} {$lastName}");
    $nameChanged = $oldFullName !== $newFullName;
    try {
        $db->beginTransaction();
        $sets = ['first_name = ?', 'last_name = ?'];
        $params = [$firstName, $lastName];
        if ($subjectRole !== null) {
            $sets[] = 'subject_role = ?';
            $params[] = $subjectRole;
        }
        if ($roleChanged) {
            $sets[] = 'role = ?';
            $params[] = $newRole;
            $sets[] = 'active_session_token = NULL';
        }
        $params[] = $email;
        $stmt = $db->prepare("UPDATE users SET " . implode(', ', $sets) . " WHERE email = ?");
        $stmt->execute($params);
        if ($nameChanged) {
            $uid = (int)$currentUser['user_id'];
            rewriteJsonColumn($db, 'schedule_publications', 'term_id', 'schedule_json', function(array $rows) use ($uid, $newFullName) {
                foreach ($rows as &$row) {
                    if ((int)($row['faculty_id'] ?? 0) === $uid) $row['faculty_name'] = $newFullName;
                }
                unset($row);
                return $rows;
            });
        }
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'User account updated successfully']);
    } catch (PDOException $e) {
        if ($db->inTransaction()) $db->rollBack();
        error_log('users.php: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'A server error occurred. Please try again later.'], 500);
    }
} elseif ($action === 'delete' || $action === 'delete_by_email') {
    $userId = (int)($input['user_id'] ?? 0);
    $email = trim($input['email'] ?? '');
    $current = currentUser();

    if ($userId > 0 && empty($email)) {
        $lookup = $db->prepare("SELECT email FROM users WHERE user_id = ?");
        $lookup->execute([$userId]);
        $email = (string)$lookup->fetchColumn();
    }

    if ($current && (($userId > 0 && $userId === (int)$current['user_id']) || ($email !== '' && strcasecmp($email, $current['email']) === 0))) {
        jsonResponse(['success' => false, 'message' => 'Cannot delete your own account'], 400);
    }

    if (strcasecmp($email, 'admin@sti.edu') === 0) {
        jsonResponse(['success' => false, 'message' => 'Cannot delete the primary administrator account'], 400);
    }

    if ($email === '' && $userId <= 0) {
        jsonResponse(['success' => false, 'message' => 'User ID or username is required'], 400);
    }

    try {
        $db->beginTransaction();
        $db->query("SELECT term_id FROM school_terms ORDER BY term_id FOR UPDATE")->fetchAll();
        if ($email !== '') {
            $classCheck = $db->prepare("SELECT COUNT(*) FROM schedules s JOIN users u ON s.faculty_id = u.user_id WHERE u.email = ?");
            $classCheck->execute([$email]);
            $classCount = (int)$classCheck->fetchColumn();
            if ($classCount > 0) {
                $db->rollBack();
                jsonResponse(['success' => false, 'message' => "This user still has {$classCount} scheduled class(es). Reassign or remove them on the Master Schedule first."], 409);
            }
            $pubCheck = $db->prepare("SELECT COUNT(*) FROM schedule_publications p
                CROSS JOIN LATERAL jsonb_to_recordset(p.schedule_json::jsonb) AS m(faculty_id int)
                JOIN users u ON u.user_id = m.faculty_id WHERE u.email = ?");
            $pubCheck->execute([$email]);
            if ((int)$pubCheck->fetchColumn() > 0) {
                $db->rollBack();
                jsonResponse(['success' => false, 'message' => 'This user is still in a published timetable. Publish the updated timetable before removing this account.'], 409);
            }
            $db->prepare("UPDATE academic_sections SET adviser = NULL WHERE LOWER(adviser) = LOWER(?)")->execute([$email]);
            rewriteJsonColumn($db, 'academic_sections', 'section_id', 'subject_teachers', function(array $plan) use ($email) {
                $kept = array_filter($plan, fn($teacher) => strcasecmp((string)$teacher, $email) !== 0);
                return $kept ?: null;
            }, 'subject_teachers IS NOT NULL');
            $stmt = $db->prepare("DELETE FROM users WHERE email = ?");
            $stmt->execute([$email]);
        } else {
            $stmt = $db->prepare("DELETE FROM users WHERE user_id = ?");
            $stmt->execute([$userId]);
        }
        $db->commit();

        jsonResponse(['success' => true, 'message' => 'Account removed successfully']);
    } catch (PDOException $e) {
        if ($db->inTransaction()) $db->rollBack();
        error_log('users.php: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'A server error occurred. Please try again later.'], 500);
    }
} else {
    jsonResponse(['success' => false, 'message' => 'Unknown action: ' . $action], 400);
}
