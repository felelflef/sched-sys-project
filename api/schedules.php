<?php
require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../includes/auth.php';
require_once __DIR__ . '/../includes/functions.php';
require_once __DIR__ . '/../includes/schedule_helpers.php';

header('Content-Type: application/json');

// Everything here needs a login. Only the System Administrator and Program Heads can make changes.
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    requireAnyRole(['admin', 'program-head']);
    requireCSRF();
} else {
    requireLogin();
}

$db = getDB();

// Ensure lifecycle tables exist. Runs once per SCHEMA_VERSION, not on every request.
if (($GLOBALS['schema_stamps']['schema_lifecycle'] ?? '') !== SCHEMA_VERSION) {
    require __DIR__ . '/../includes/schema_lifecycle.php';
}

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $action = $_GET['action'] ?? '';

    require __DIR__ . '/../includes/schedules/read.php';

    jsonResponse(['success' => false, 'message' => 'Unknown request'], 400);

} elseif ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $input = json_decode(file_get_contents('php://input'), true) ?? [];
    $action = $input['action'] ?? '';
    expectActivity($db, 'schedules', (string)$action, $input);

    // Each file holds a group of actions; the matching action answers and ends the request
    foreach (['publish', 'faculty', 'catalog', 'terms', 'sections', 'timetable'] as $group) {
        require __DIR__ . "/../includes/schedules/{$group}.php";
    }

    jsonResponse(['success' => false, 'message' => 'Invalid action: ' . htmlspecialchars($action)], 400);
} else {
    jsonResponse(['success' => false, 'error' => 'Method not allowed'], 405);
}
