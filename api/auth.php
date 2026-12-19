<?php
require_once __DIR__ . '/../includes/api.php';

function sessionUserPayload(): array {
    $first = (string)($_SESSION['first_name'] ?? '');
    $last = (string)($_SESSION['last_name'] ?? '');
    return [
        'user_id' => $_SESSION['user_id'],
        'first_name' => $first,
        'last_name' => $last,
        'name' => trim("{$first} {$last}"),
        'email' => $_SESSION['email'] ?? '',
        'role' => $_SESSION['role'] ?? '',
        'initials' => mb_strtoupper(mb_substr($first, 0, 1, 'UTF-8') . mb_substr($last, 0, 1, 'UTF-8'), 'UTF-8') ?: 'ST',
        'subject_role' => $_SESSION['subject_role'] ?? null,
        'must_change_password' => !empty($_SESSION['must_change_password'])
    ];
}

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    if (isset($_SESSION['user_id'])) {
        if (!validateActiveSession()) {
            if (session_status() !== PHP_SESSION_ACTIVE) {
                session_start();
            }
            jsonResponse([
                'success' => false,
                'logged_in' => false,
                'code' => 'SESSION_SUPERSEDED',
                'message' => 'Your account was logged in from another device/instance (e.g. phone). This session has been terminated.',
                'csrf_token' => generateCSRF()
            ]);
        }

        jsonResponse([
            'success' => true,
            'logged_in' => true,
            'session_token' => $_SESSION['session_token'] ?? null,
            'user' => sessionUserPayload(),
            'csrf_token' => generateCSRF()
        ]);
    } else {
        jsonResponse([
            'success' => true,
            'logged_in' => false,
            'csrf_token' => generateCSRF()
        ]);
    }
}

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $input = json_decode(file_get_contents('php://input'), true);
    if (!$input) {
        $input = $_POST;
    }

    $action = $input['action'] ?? 'login';

    if ($action === 'logout') {
        if (isset($_SESSION['user_id'])) {
            requireCSRF();
        }
        expectActivity(null, 'auth', 'logout');
        try {
            if (isset($_SESSION['user_id'])) {
                $db = getDB();
                $clearStmt = $db->prepare("UPDATE users SET active_session_token = NULL WHERE user_id = ? AND active_session_token = ?");
                $clearStmt->execute([$_SESSION['user_id'], $_SESSION['session_token'] ?? '']);
            }
        } catch (\Throwable $e) {
        }

        $_SESSION = [];
        if (ini_get("session.use_cookies")) {
            $params = session_get_cookie_params();
            setcookie(session_name(), '', time() - 42000,
                $params["path"], $params["domain"],
                $params["secure"], $params["httponly"]
            );
        }
        session_destroy();
        jsonResponse(['success' => true, 'message' => 'Logged out successfully']);
    }

    if ($action === 'change_password' || $action === 'admin_reset_password') {
        $db = getDB();
        $newPassword = trim($input['new_password'] ?? '');
        $problem = passwordProblem($newPassword);

        if ($action === 'change_password') {
            define('ALLOW_TEMPORARY_PASSWORD', true);
            requireLogin();
            requireCSRF();

            $attemptKey = hash('sha256', 'password-change|' . $_SESSION['user_id']);
            $lockSeconds = attemptLockSeconds($db, $attemptKey, LOGIN_ATTEMPT_LIMIT);
            if ($lockSeconds > 0) {
                jsonResponse(['success' => false, 'message' => 'Too many incorrect attempts. Try again in ' . ceil($lockSeconds / 60) . ' minute(s).'], 429);
            }

            $stmt = $db->prepare("SELECT password_hash FROM users WHERE user_id = ?");
            $stmt->execute([$_SESSION['user_id']]);
            $currentHash = (string)$stmt->fetchColumn();
            if (!password_verify(trim($input['current_password'] ?? ''), $currentHash)) {
                recordFailedAttempt($db, $attemptKey);
                jsonResponse(['success' => false, 'message' => 'Your current password is incorrect.'], 400);
            }
            if ($problem) {
                jsonResponse(['success' => false, 'message' => $problem], 400);
            }
            if (!empty($_SESSION['must_change_password']) && password_verify($newPassword, $currentHash)) {
                jsonResponse(['success' => false, 'message' => 'Choose a password different from the temporary one.'], 400);
            }

            $sessionToken = bin2hex(random_bytes(32));
            $update = $db->prepare("UPDATE users SET password_hash = ?, active_session_token = ?, must_change_password = FALSE WHERE user_id = ?");
            $update->execute([password_hash($newPassword, PASSWORD_BCRYPT), $sessionToken, $_SESSION['user_id']]);
            session_regenerate_id(true);
            $_SESSION['session_token'] = $sessionToken;
            unset($_SESSION['must_change_password']);
            clearFailedAttempts($db, $attemptKey);
            expectActivity($db, 'auth', 'change_password');
            jsonResponse(['success' => true, 'message' => 'Your password has been changed.']);
        }

        requireAnyRole(['admin']);
        requireCSRF();
        $target = trim($input['email'] ?? '');
        if (strcasecmp($target, $_SESSION['email'] ?? '') === 0) {
            jsonResponse(['success' => false, 'message' => 'Use Change Password for your own account.'], 400);
        }
        if ($problem) {
            jsonResponse(['success' => false, 'message' => $problem], 400);
        }

        $update = $db->prepare("UPDATE users SET password_hash = ?, active_session_token = ?, must_change_password = TRUE WHERE email = ?");
        $update->execute([password_hash($newPassword, PASSWORD_BCRYPT), bin2hex(random_bytes(32)), $target]);
        if ($update->rowCount() === 0) {
            jsonResponse(['success' => false, 'message' => 'User not found.'], 404);
        }
        expectActivity($db, 'auth', 'admin_reset_password', $input);
        jsonResponse(['success' => true, 'message' => 'Password reset. Share it with the user securely. They will be asked to choose their own password when they sign in.']);
    }

    $username = is_string($input['username'] ?? null) ? strtolower(trim($input['username'])) : '';
    $password = is_string($input['password'] ?? null) ? trim($input['password']) : '';

    if ($username === '' || $password === '') {
        jsonResponse(['success' => false, 'error' => 'Username and password are required'], 400);
    }
    if (!preg_match('/^[a-z0-9._-]+$/D', $username)) {
        jsonResponse(['success' => false, 'error' => 'Use the part of your school email before @sti.edu.'], 400);
    }
    $email = $username . '@sti.edu';

    try {
        $db = getDB();

        $accountKey = hash('sha256', 'login|' . $email . '|' . clientIp());
        $networkKey = hash('sha256', 'network|' . clientIp());
        $lockSeconds = max(
            attemptLockSeconds($db, $accountKey, LOGIN_ATTEMPT_LIMIT),
            attemptLockSeconds($db, $networkKey, LOGIN_IP_ATTEMPT_LIMIT)
        );
        if ($lockSeconds > 0) {
            jsonResponse(['success' => false, 'message' => 'Too many failed attempts. Try again in ' . ceil($lockSeconds / 60) . ' minute(s).'], 429);
        }

        $stmt = $db->prepare("SELECT user_id, first_name, last_name, email, password_hash, role, subject_role, must_change_password FROM users WHERE LOWER(email) = ? LIMIT 1");
        $stmt->execute([$email]);
        $user = $stmt->fetch();

        if ($user && password_verify($password, $user['password_hash'])) {
            clearFailedAttempts($db, $accountKey);

            $sessionToken = bin2hex(random_bytes(32));

            $updateTokenStmt = $db->prepare("UPDATE users SET active_session_token = ? WHERE user_id = ?");
            $updateTokenStmt->execute([$sessionToken, $user['user_id']]);

            session_regenerate_id(true);

            $_SESSION['user_id'] = $user['user_id'];
            $_SESSION['session_token'] = $sessionToken;
            $_SESSION['role'] = $user['role'];
            $_SESSION['first_name'] = $user['first_name'];
            $_SESSION['last_name'] = $user['last_name'];
            $_SESSION['email'] = $user['email'];
            $_SESSION['subject_role'] = $user['subject_role'];
            $_SESSION['must_change_password'] = !empty($user['must_change_password']);
            expectActivity($db, 'auth', 'login');

            jsonResponse([
                'success' => true,
                'message' => 'Authentication successful',
                'session_token' => $sessionToken,
                'user' => sessionUserPayload(),
                'csrf_token' => generateCSRF()
            ]);
        } else {
            recordFailedAttempt($db, $accountKey);
            recordFailedAttempt($db, $networkKey);
            jsonResponse(['success' => false, 'error' => 'Invalid username or password'], 401);
        }
    } catch (PDOException $e) {
        error_log('Login failed: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'A server error occurred. Please try again later.'], 500);
    }
}

jsonResponse(['success' => false, 'message' => 'Invalid request method'], 405);
