<?php
if (session_status() === PHP_SESSION_NONE) {
    session_start();
}

function validateActiveSession(): bool {
    if (!isset($_SESSION['user_id'])) {
        return false;
    }

    try {
        require_once __DIR__ . '/../config/db.php';
        $db = getDB();
        $stmt = $db->prepare("SELECT active_session_token FROM users WHERE user_id = ? LIMIT 1");
        $stmt->execute([$_SESSION['user_id']]);
        $row = $stmt->fetch();

        if ($row && !empty($row['active_session_token']) && !empty($_SESSION['session_token'])
            && hash_equals($row['active_session_token'], $_SESSION['session_token'])) {
            return true;
        }
    } catch (\Throwable $e) {
        error_log('Session validation failed: ' . $e->getMessage());
        $message = "The database can't be reached right now. Please try again in a moment.";
        $payload = ['success' => false, 'code' => 'DB_UNAVAILABLE', 'error' => $message, 'message' => $message];
        if (function_exists('jsonResponse')) {
            jsonResponse($payload, 503);
        }
        http_response_code(503);
        header('Content-Type: application/json');
        echo json_encode($payload);
        exit;
    }

    $_SESSION = [];
    if (session_status() === PHP_SESSION_ACTIVE) {
        session_destroy();
    }
    return false;
}

const LOGIN_ATTEMPT_LIMIT = 5;
const LOGIN_IP_ATTEMPT_LIMIT = 30;
const LOGIN_ATTEMPT_WINDOW = 900;

// X-Forwarded-For is only trusted from a proxy on a private or local address; a direct client could set it to anything
function clientIp(): string {
    $remote = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
    $fromProxy = filter_var($remote, FILTER_VALIDATE_IP) && !filter_var($remote, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE);
    if (!$fromProxy) {
        return $remote;
    }
    $forwarded = array_map('trim', explode(',', $_SERVER['HTTP_X_FORWARDED_FOR'] ?? ''));
    return end($forwarded) ?: $remote;
}

function attemptLockSeconds(PDO $db, string $key, int $limit): int {
    $stmt = $db->prepare("SELECT attempts, window_start FROM login_attempts WHERE attempt_key = ?");
    $stmt->execute([$key]);
    $row = $stmt->fetch();
    if (!$row || (int)$row['attempts'] < $limit) {
        return 0;
    }
    return max(0, (int)$row['window_start'] + LOGIN_ATTEMPT_WINDOW - time());
}

function recordFailedAttempt(PDO $db, string $key): void {
    $now = time();
    $expired = $now - LOGIN_ATTEMPT_WINDOW;
    $stmt = $db->prepare("
        INSERT INTO login_attempts (attempt_key, attempts, window_start) VALUES (?, 1, ?)
        ON CONFLICT (attempt_key) DO UPDATE SET
            attempts = CASE WHEN login_attempts.window_start < CAST(? AS INT) THEN 1 ELSE login_attempts.attempts + 1 END,
            window_start = CASE WHEN login_attempts.window_start < CAST(? AS INT) THEN CAST(? AS INT) ELSE login_attempts.window_start END
    ");
    $stmt->execute([$key, $now, $expired, $expired, $now]);
}

function clearFailedAttempts(PDO $db, string $key): void {
    $db->prepare("DELETE FROM login_attempts WHERE attempt_key = ? OR window_start < ?")->execute([$key, time() - LOGIN_ATTEMPT_WINDOW]);
}

function requireLogin() {
    if (!isset($_SESSION['user_id'])) {
        jsonResponse(['success' => false, 'code' => 'AUTH_REQUIRED', 'message' => 'Authentication required'], 401);
    }
    if (!validateActiveSession()) {
        jsonResponse(['success' => false, 'code' => 'SESSION_SUPERSEDED', 'message' => 'Your account was logged in from another device/instance (e.g. phone). You have been logged out.'], 401);
    }
    if (!empty($_SESSION['must_change_password']) && !defined('ALLOW_TEMPORARY_PASSWORD')) {
        jsonResponse(['success' => false, 'code' => 'PASSWORD_CHANGE_REQUIRED', 'message' => 'Choose your own password first: you signed in with a temporary one.'], 403);
    }
}

function requireAnyRole(array $roles) {
    requireLogin();
    if (!in_array($_SESSION['role'] ?? '', $roles, true)) {
        jsonResponse(['success' => false, 'code' => 'FORBIDDEN', 'message' => 'Forbidden: You do not have permission to perform this action'], 403);
    }
}

function currentUser(): ?array {
    if (isset($_SESSION['user_id'])) {
        return [
            'user_id' => $_SESSION['user_id'],
            'role' => $_SESSION['role'],
            'first_name' => $_SESSION['first_name'],
            'last_name' => $_SESSION['last_name'],
            'email' => $_SESSION['email']
        ];
    }
    return null;
}

