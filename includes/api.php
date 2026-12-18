<?php
// shared start of every api/*.php endpoint
require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/functions.php';

header('Content-Type: application/json');

function requireMethod(string $method): void {
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== $method) {
        jsonResponse(['success' => false, 'message' => 'Method not allowed'], 405);
    }
}

function readJsonInput(bool $requireAction = false): array {
    $input = json_decode(file_get_contents('php://input'), true);
    if (!is_array($input) || ($requireAction && !isset($input['action']))) {
        jsonResponse(['success' => false, 'message' => 'Missing action parameter'], 400);
    }
    return $input;
}
