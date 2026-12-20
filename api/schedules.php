<?php
require_once __DIR__ . '/../includes/api.php';
require_once __DIR__ . '/../includes/schedules/helpers.php';

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    requireAnyRole(['admin', 'program-head']);
    requireCSRF();
} else {
    requireLogin();
}

$db = getDB();

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $action = $_GET['action'] ?? '';

    require __DIR__ . '/../includes/schedules/read.php';

    jsonResponse(['success' => false, 'message' => 'Unknown request'], 400);

} elseif ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $input = json_decode(file_get_contents('php://input'), true) ?? [];
    $action = $input['action'] ?? '';
    expectActivity($db, 'schedules', (string)$action, $input);

    // each group file answers its own actions and ends the request
    foreach (['faculty', 'catalog', 'curriculum', 'terms', 'sections', 'timetable'] as $group) {
        require __DIR__ . "/../includes/schedules/{$group}.php";
    }

    jsonResponse(['success' => false, 'message' => 'Invalid action: ' . htmlspecialchars($action)], 400);
} else {
    jsonResponse(['success' => false, 'error' => 'Method not allowed'], 405);
}
