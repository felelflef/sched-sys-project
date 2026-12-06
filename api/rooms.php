<?php
require_once __DIR__ . '/../includes/api.php';

requireAnyRole(['admin', 'program-head']);

$db = getDB();

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    jsonResponse(['success' => false, 'message' => 'Method not allowed'], 405);
}

requireCSRF();

$input = json_decode(file_get_contents('php://input'), true);
$action = $input['action'] ?? '';
expectActivity($db, 'rooms', (string)$action, is_array($input) ? $input : []);

function readRoomFields(array $input, bool $needsId): array {
    $room_id = (int)($input['room_id'] ?? 0);
    $room_name_number = trim($input['room_name_number'] ?? '');
    $room_type = trim($input['room_type'] ?? '');
    $floor_level = (int)($input['floor_level'] ?? 0);
    $capacity = (int)($input['capacity'] ?? 0);

    if (($needsId && !$room_id) || !$room_name_number || !$room_type || $floor_level < 1 || $capacity < 1) {
        jsonResponse(['success' => false, 'message' => 'All fields are required and must have valid positive values'], 400);
    }
    requireFieldLengths(['Room name' => [$room_name_number, 50]]);
    requireValidCode('Room name', $room_name_number);
    requireIntInRange('Floor', $floor_level, 1, 3);
    requireIntInRange('Capacity', $capacity, 1, 100);

    if (!in_array($room_type, ['Lecture', 'Lab', 'Kitchen', 'Bar', 'Special', 'CompLab'])) {
        jsonResponse(['success' => false, 'message' => 'Invalid room type'], 400);
    }
    return [$room_id, $room_name_number, $room_type, $floor_level, $capacity];
}

if ($action === 'add') {
    [, $room_name_number, $room_type, $floor_level, $capacity] = readRoomFields($input, false);

    $checkStmt = $db->prepare("SELECT room_id FROM classrooms WHERE room_name_number = ?");
    $checkStmt->execute([$room_name_number]);
    if ($checkStmt->fetch()) {
        jsonResponse(['success' => false, 'message' => 'A room with this name or number already exists'], 409);
    }

    $stmt = $db->prepare("INSERT INTO classrooms (room_name_number, room_type, capacity, floor_level, current_status) VALUES (?, ?, ?, ?, 'Vacant')");
    $stmt->execute([$room_name_number, $room_type, $capacity, $floor_level]);

    jsonResponse(['success' => true, 'message' => 'Room added successfully', 'room_id' => $db->lastInsertId()]);

} elseif ($action === 'edit') {
    [$room_id, $room_name_number, $room_type, $floor_level, $capacity] = readRoomFields($input, true);

    $checkStmt = $db->prepare("SELECT room_name_number FROM classrooms WHERE room_id = ?");
    $checkStmt->execute([$room_id]);
    $oldName = $checkStmt->fetchColumn();
    if ($oldName === false) {
        jsonResponse(['success' => false, 'message' => 'Room not found'], 404);
    }

    $tooBig = $db->prepare("SELECT s.section_name, s.subject_code, a.student_count FROM schedules s
        JOIN school_terms t ON s.term_id = t.term_id
        JOIN academic_sections a ON a.term_id = s.term_id AND UPPER(a.section_code) = UPPER(s.section_name)
        WHERE s.room_id = ? AND a.student_count > ? AND " . CURRENT_TERMS_SQL . " LIMIT 1");
    $tooBig->execute([$room_id, $capacity]);
    if ($class = $tooBig->fetch()) {
        jsonResponse(['success' => false, 'message' => "{$class['section_name']} ({$class['student_count']} students) has {$class['subject_code']} in this room, which would seat only {$capacity}. Move that class first. No changes were made."], 409);
    }

    $dupStmt = $db->prepare("SELECT room_id FROM classrooms WHERE room_name_number = ? AND room_id != ?");
    $dupStmt->execute([$room_name_number, $room_id]);
    if ($dupStmt->fetch()) {
        jsonResponse(['success' => false, 'message' => 'Another room already uses this name or number'], 409);
    }

    $db->beginTransaction();
    $stmt = $db->prepare("UPDATE classrooms SET room_name_number = ?, room_type = ?, capacity = ?, floor_level = ? WHERE room_id = ?");
    $stmt->execute([$room_name_number, $room_type, $capacity, $floor_level, $room_id]);
    if ($oldName !== $room_name_number) {
        $db->prepare("UPDATE academic_sections SET home_room = ? WHERE home_room = ?")->execute([$room_name_number, $oldName]);
    }
    $db->commit();

    jsonResponse(['success' => true, 'message' => 'Room updated successfully']);

} elseif ($action === 'delete') {
    $room_id = (int)($input['room_id'] ?? 0);
    if (!$room_id) {
        jsonResponse(['success' => false, 'message' => 'Room ID is required'], 400);
    }

    $useStmt = $db->prepare("SELECT COUNT(*) FROM schedules WHERE room_id = ?");
    $useStmt->execute([$room_id]);
    if ($useStmt->fetchColumn() > 0) {
        jsonResponse(['success' => false, 'message' => 'This room still has scheduled classes. Move them to another room first.'], 409);
    }

    try {
        $db->prepare("UPDATE academic_sections SET home_room = NULL WHERE home_room = (SELECT room_name_number FROM classrooms WHERE room_id = ?)")->execute([$room_id]);
    } catch (\Throwable $e) {
    }
    $stmt = $db->prepare("DELETE FROM classrooms WHERE room_id = ?");
    $stmt->execute([$room_id]);
    jsonResponse(['success' => true, 'message' => 'Room removed successfully']);

} else {
    jsonResponse(['success' => false, 'message' => 'Invalid action'], 400);
}
