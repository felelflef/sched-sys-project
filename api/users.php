<?php
require_once __DIR__ . '/../includes/api.php';
require_once __DIR__ . '/../includes/mailer.php';
requireLogin();
$db = getDB();

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    requireAnyRole(['admin', 'program-head']);
    if (($_GET['action'] ?? '') === 'mail_status') {
        jsonResponse(['success' => true, 'data' => ['configured' => mailConfigured()]]);
    }
    try {
        $stmt = $db->query("SELECT user_id, first_name, last_name, email, role, subject_role, created_at FROM users ORDER BY user_id ASC");
        $users = $stmt->fetchAll();
        jsonResponse(['success' => true, 'data' => $users]);
    } catch (PDOException $e) {
        error_log('users.php: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'A server error occurred. Please try again later.'], 500);
    }
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    jsonResponse(['success' => false, 'message' => 'Invalid request method'], 405);
}

requireAnyRole(['admin', 'program-head']);
requireCSRF();

$input = json_decode(file_get_contents('php://input'), true);
if (!$input || !isset($input['action'])) {
    jsonResponse(['success' => false, 'message' => 'Missing action parameter'], 400);
}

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
    requireValidName('First name', $firstName);
    requireValidName('Last name', $lastName);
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

    if (empty($firstName) || empty($lastName) || empty($email)) {
        jsonResponse(['success' => false, 'message' => 'First name, last name, and email are required'], 400);
    }
    requireFieldLengths(['First name' => [$firstName, 50], 'Last name' => [$lastName, 50], 'Email' => [$email, 100], 'Department' => [$subjectRole, 50]]);

    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
        jsonResponse(['success' => false, 'message' => 'Invalid email format'], 400);
    }
    if (!preg_match('/^[a-z0-9._-]+@sti\.edu$/i', $email)) {
        jsonResponse(['success' => false, 'message' => 'Only @sti.edu email addresses using letters, numbers, dots, hyphens or underscores are permitted.'], 400);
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

    $sendEmail = !empty($input['send_email']);
    $sendTo = trim((string)($input['send_to'] ?? ''));
    if ($sendTo === '') $sendTo = $email;
    if ($sendEmail) {
        if (!mailConfigured()) {
            jsonResponse(['success' => false, 'message' => 'Email is not set up on this server yet (MAIL_HOST and MAIL_FROM in .env). Untick "Email the sign-in details" and enter a password instead.'], 400);
        }
        if (strlen($sendTo) > 100 || !filter_var($sendTo, FILTER_VALIDATE_EMAIL)) {
            jsonResponse(['success' => false, 'message' => 'The "send to" email address is not valid. Check it, or leave it blank to use the @sti.edu email.'], 400);
        }
        $password = temporaryPassword();
    } elseif ($passwordError = passwordProblem($password)) {
        jsonResponse(['success' => false, 'message' => $passwordError], 400);
    }

    $stmt = $db->prepare("SELECT user_id FROM users WHERE email = ?");
    $stmt->execute([$email]);
    if ($stmt->fetch()) {
        jsonResponse(['success' => false, 'message' => 'A user with this email already exists'], 400);
    }

    $passwordHash = password_hash($password, PASSWORD_BCRYPT);

    try {
        $stmt = $db->prepare("INSERT INTO users (first_name, last_name, email, password_hash, role, subject_role, must_change_password) VALUES (?, ?, ?, ?, ?, ?, ?)");
        $stmt->execute([$firstName, $lastName, $email, $passwordHash, $role, $subjectRole, $sendEmail ? 'true' : 'false']);
        $userId = $db->lastInsertId();
        $teachingLevel = in_array($input['teaching_level'] ?? '', TEACHING_LEVELS, true) ? $input['teaching_level'] : 'tertiary';
        try {
            $db->prepare("UPDATE users SET teaching_level = ? WHERE email = ?")->execute([$teachingLevel, $email]);
        } catch (\Throwable $e) {
        }

        $response = ['success' => true, 'message' => 'User created successfully', 'user_id' => $userId];
        if ($sendEmail) {
            [$subject, $body] = accountEmail(['first_name' => $firstName, 'role' => $role, 'department' => $subjectRole, 'email' => $email], $password);
            $mailError = sendMail($sendTo, "{$firstName} {$lastName}", $subject, $body);
            $response['email_sent'] = $mailError === null;
            $response['email_sent_to'] = $sendTo;
            if ($mailError !== null) {
                error_log('users.php email to ' . $sendTo . ': ' . $mailError);
                $response['email_error'] = $mailError;
                $response['temporary_password'] = $password;
            }
            setActivitySummary("Created a " . roleName($role)
                . " account for {$firstName} {$lastName} ({$email})" . ($mailError === null ? " and emailed the sign-in details to {$sendTo}" : "; the sign-in email to {$sendTo} could not be sent"));
        }
        jsonResponse($response);
    } catch (PDOException $e) {
        error_log('users.php: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'A server error occurred. Please try again later.'], 500);
    }
} elseif ($action === 'edit_user') {
    $subjectRole = isset($input['subject_role']) ? trim($input['subject_role']) : null;

    if (empty($email) || empty($firstName)) {
        jsonResponse(['success' => false, 'message' => 'Email and first name are required'], 400);
    }
    if (empty($lastName)) {
        $lastName = $firstName;
    }
    requireFieldLengths(['First name' => [$firstName, 50], 'Last name' => [$lastName, 50], 'Department' => [$subjectRole, 50]]);
    requireValidUserName($firstName, $lastName);
    if ($subjectRole !== null) {
        $current = $db->prepare("SELECT subject_role FROM users WHERE email = ?");
        $current->execute([$email]);
        requireKnownDepartment($db, $subjectRole, [(string)$current->fetchColumn()]);
    }

    try {
        if ($subjectRole !== null) {
            $stmt = $db->prepare("UPDATE users SET first_name = ?, last_name = ?, subject_role = ? WHERE email = ?");
            $stmt->execute([$firstName, $lastName, $subjectRole, $email]);
        } else {
            $stmt = $db->prepare("UPDATE users SET first_name = ?, last_name = ? WHERE email = ?");
            $stmt->execute([$firstName, $lastName, $email]);
        }
        jsonResponse(['success' => true, 'message' => 'User account updated successfully']);
    } catch (PDOException $e) {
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

    if (strcasecmp($email, 'admin@sti.edu') === 0 || ($current && strcasecmp($email, $current['email']) === 0)) {
        jsonResponse(['success' => false, 'message' => 'Cannot delete the primary administrator account'], 400);
    }

    if ($userId > 0 && $current && $userId === (int)$current['user_id']) {
        jsonResponse(['success' => false, 'message' => 'Cannot delete your own account'], 400);
    }

    $classCheck = $db->prepare("SELECT COUNT(*) FROM schedules s JOIN users u ON s.faculty_id = u.user_id WHERE u.email = ?");
    $classCheck->execute([$email]);
    $classCount = (int)$classCheck->fetchColumn();
    if ($classCount > 0) {
        jsonResponse(['success' => false, 'message' => "This user still has {$classCount} scheduled class(es). Reassign them first (Master Schedule > More > Reassign or Add Faculty)."], 409);
    }
    if ($email !== '') {
        $pubCheck = $db->prepare("SELECT COUNT(*) FROM schedule_publications p
            CROSS JOIN LATERAL jsonb_to_recordset(p.schedule_json::jsonb) AS m(faculty_id int)
            JOIN users u ON u.user_id = m.faculty_id WHERE u.email = ?");
        $pubCheck->execute([$email]);
        if ((int)$pubCheck->fetchColumn() > 0) {
            jsonResponse(['success' => false, 'message' => 'This user is still in a published timetable. Publish the updated timetable before removing this account.'], 409);
        }
    }

    try {
        if (!empty($email)) {
            $db->beginTransaction();
            $db->prepare("UPDATE academic_sections SET adviser = NULL WHERE adviser = ?")->execute([$email]);
            $updatePlan = $db->prepare("UPDATE academic_sections SET subject_teachers = ? WHERE section_id = ?");
            foreach ($db->query("SELECT section_id, subject_teachers FROM academic_sections WHERE subject_teachers IS NOT NULL")->fetchAll() as $section) {
                $plan = json_decode((string)$section['subject_teachers'], true) ?: [];
                $kept = array_filter($plan, fn($teacher) => strcasecmp((string)$teacher, $email) !== 0);
                if (count($kept) !== count($plan)) $updatePlan->execute([$kept ? json_encode($kept) : null, (int)$section['section_id']]);
            }
            $stmt = $db->prepare("DELETE FROM users WHERE email = ?");
            $stmt->execute([$email]);
            $db->commit();
        } elseif ($userId > 0) {
            $db->prepare("UPDATE academic_sections SET adviser = NULL WHERE adviser = (SELECT email FROM users WHERE user_id = ?)")->execute([$userId]);
            $stmt = $db->prepare("DELETE FROM users WHERE user_id = ?");
            $stmt->execute([$userId]);
        } else {
            jsonResponse(['success' => false, 'message' => 'User ID or Email is required'], 400);
        }

        jsonResponse(['success' => true, 'message' => 'Account removed successfully']);
    } catch (PDOException $e) {
        if ($db->inTransaction()) $db->rollBack();
        error_log('users.php: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'A server error occurred. Please try again later.'], 500);
    }
} else {
    jsonResponse(['success' => false, 'message' => 'Unknown action: ' . $action], 400);
}
