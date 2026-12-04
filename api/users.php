<?php
require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../includes/auth.php';
require_once __DIR__ . '/../includes/functions.php';
require_once __DIR__ . '/../includes/mailer.php';
header('Content-Type: application/json');
requireLogin();
$db = getDB();

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    requireAnyRole(['admin', 'program-head']);
    // whether new accounts can be emailed their sign-in details (MAIL_* settings in .env)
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

// user management is for the system administrator. A program head may only update a teacher's
// name and department from faculty profiles, and never a system administrator's account.
if (($_SESSION['role'] ?? '') !== 'admin') {
    $target = $db->prepare("SELECT role FROM users WHERE email = ?");
    $target->execute([trim((string)($input['email'] ?? ''))]);
    if ($action !== 'edit_user' || !in_array($target->fetchColumn(), ['faculty', 'program-head'], true)) {
        jsonResponse(['success' => false, 'message' => 'Only the Academic Head/Admin can manage user accounts.'], 403);
    }
}
expectActivity($db, 'users', (string)$action, $input);

// a random temporary password that passes passwordProblem(): 10 characters with letters and digits, no look-alikes.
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

// import faculty: the import_faculty action and its row checks
require __DIR__ . '/../includes/users/import.php';

// create an account: checks the fields, saves a hashed password, and emails it or returns it once
if ($action === 'add') {
    $firstName = trim($input['first_name'] ?? '');
    $lastName = trim($input['last_name'] ?? '');
    $email = trim($input['email'] ?? '');
    $password = trim($input['password'] ?? '');
    $role = $input['role'] ?? 'faculty';
    $subjectRole = trim($input['subject_role'] ?? 'IT / Computing');

    // validate required fields
    if (empty($firstName) || empty($lastName) || empty($email)) {
        jsonResponse(['success' => false, 'message' => 'First name, last name, and email are required'], 400);
    }
    requireFieldLengths(['First name' => [$firstName, 50], 'Last name' => [$lastName, 50], 'Email' => [$email, 100], 'Department' => [$subjectRole, 50]]);

    // validate email format
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
        jsonResponse(['success' => false, 'message' => 'Invalid email format'], 400);
    }
    if (!preg_match('/^[a-z0-9._-]+@sti\.edu$/i', $email)) {
        jsonResponse(['success' => false, 'message' => 'Only @sti.edu email addresses using letters, numbers, dots, hyphens or underscores are permitted.'], 400);
    }
    requireValidName('First name', $firstName);
    requireValidName('Last name', $lastName);

    // the roles: academic Head/Admin, program Head/Assistant principal and faculty
    if (!in_array($role, ['admin', 'program-head', 'faculty'], true)) {
        jsonResponse(['success' => false, 'message' => 'Choose Faculty, Program Head/Assistant Principal or Academic Head/Admin.'], 400);
    }

    // program heads and faculty belong to a department; the system administrator doesn't
    if ($role === 'admin') {
        $subjectRole = null;
    } else {
        if (empty($subjectRole)) {
            $subjectRole = 'IT / Computing';
        }
        requireKnownDepartment($db, $subjectRole, ['IT', 'IT / Computing']);
    }

    // emailing the sign-in details: the system makes a temporary password, which the person must replace with
    // their own at the first sign-in. otherwise the admin chooses the password, as before.
    $sendEmail = !empty($input['send_email']);
    // the address the email goes to: any address typed in "send to" (such as a gmail one), or the @sti.edu sign-in email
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

    // check if email already exists
    $stmt = $db->prepare("SELECT user_id FROM users WHERE email = ?");
    $stmt->execute([$email]);
    if ($stmt->fetch()) {
        jsonResponse(['success' => false, 'message' => 'A user with this email already exists'], 400);
    }

    // hash password and insert
    $passwordHash = password_hash($password, PASSWORD_BCRYPT);

    try {
        $stmt = $db->prepare("INSERT INTO users (first_name, last_name, email, password_hash, role, subject_role, must_change_password) VALUES (?, ?, ?, ?, ?, ?, ?)");
        $stmt->execute([$firstName, $lastName, $email, $passwordHash, $role, $subjectRole, $sendEmail ? 'true' : 'false']);
        $userId = $db->lastInsertId();
        $teachingLevel = in_array($input['teaching_level'] ?? '', TEACHING_LEVELS, true) ? $input['teaching_level'] : 'tertiary';
        try {
            $db->prepare("UPDATE users SET teaching_level = ? WHERE email = ?")->execute([$teachingLevel, $email]);
        } catch (\Throwable $e) {
            // before the column exists, the teacher counts as college
        }

        $response = ['success' => true, 'message' => 'User created successfully', 'user_id' => $userId];
        if ($sendEmail) {
            // the account exists either way; when the email can't be sent, the admin is shown the temporary password
            // once, to give it to the person another way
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
    // edit an account: updates name, role and department
    $email = trim($input['email'] ?? '');
    $firstName = trim($input['first_name'] ?? '');
    $lastName = trim($input['last_name'] ?? '');
    $subjectRole = isset($input['subject_role']) ? trim($input['subject_role']) : null;

    if (empty($email) || empty($firstName)) {
        jsonResponse(['success' => false, 'message' => 'Email and first name are required'], 400);
    }
    if (empty($lastName)) {
        $lastName = $firstName;
    }
    requireFieldLengths(['First name' => [$firstName, 50], 'Last name' => [$lastName, 50], 'Department' => [$subjectRole, 50]]);
    requireValidName('First name', $firstName);
    requireValidName('Last name', $lastName);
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
    // delete an account (by id or email); the main admin and your own account can't be deleted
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

    // the schedules table cascades, so deleting a teacher would silently delete their classes
    $classCheck = $db->prepare("SELECT COUNT(*) FROM schedules s JOIN users u ON s.faculty_id = u.user_id WHERE u.email = ?");
    $classCheck->execute([$email]);
    $classCount = (int)$classCheck->fetchColumn();
    if ($classCount > 0) {
        jsonResponse(['success' => false, 'message' => "This user still has {$classCount} scheduled class(es). Reassign them first (Master Schedule > More > Reassign Faculty)."], 409);
    }

    try {
        if (!empty($email)) {
            $db->prepare("UPDATE academic_sections SET adviser = NULL WHERE adviser = ?")->execute([$email]);
            $stmt = $db->prepare("DELETE FROM users WHERE email = ?");
            $stmt->execute([$email]);
        } elseif ($userId > 0) {
            $db->prepare("UPDATE academic_sections SET adviser = NULL WHERE adviser = (SELECT email FROM users WHERE user_id = ?)")->execute([$userId]);
            $stmt = $db->prepare("DELETE FROM users WHERE user_id = ?");
            $stmt->execute([$userId]);
        } else {
            jsonResponse(['success' => false, 'message' => 'User ID or Email is required'], 400);
        }

        jsonResponse(['success' => true, 'message' => 'Account removed successfully']);
    } catch (PDOException $e) {
        error_log('users.php: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'A server error occurred. Please try again later.'], 500);
    }
} else {
    jsonResponse(['success' => false, 'message' => 'Unknown action: ' . $action], 400);
}
