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

    $db->beginTransaction();
    $db->exec("LOCK TABLE classrooms IN SHARE ROW EXCLUSIVE MODE");
    $checkStmt = $db->prepare("SELECT room_id FROM classrooms WHERE UPPER(room_name_number) = UPPER(?)");
    $checkStmt->execute([$room_name_number]);
    if ($checkStmt->fetch()) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'A room with this name or number already exists'], 409);
    }

    $stmt = $db->prepare("INSERT INTO classrooms (room_name_number, room_type, capacity, floor_level, current_status) VALUES (?, ?, ?, ?, 'Vacant')");
    $stmt->execute([$room_name_number, $room_type, $capacity, $floor_level]);

    $roomId = $db->lastInsertId();
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Room added successfully', 'room_id' => $roomId]);

} elseif ($action === 'edit') {
    [$room_id, $room_name_number, $room_type, $floor_level, $capacity] = readRoomFields($input, true);

    $db->beginTransaction();
    $db->exec("LOCK TABLE classrooms IN SHARE ROW EXCLUSIVE MODE");
    $checkStmt = $db->prepare("SELECT room_name_number, room_type, capacity FROM classrooms WHERE room_id = ?");
    $checkStmt->execute([$room_id]);
    $oldRoom = $checkStmt->fetch();
    if (!$oldRoom) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'Room not found'], 404);
    }
    $oldName = $oldRoom['room_name_number'];
    $dupStmt = $db->prepare("SELECT room_id FROM classrooms WHERE UPPER(room_name_number) = UPPER(?) AND room_id != ?");
    $dupStmt->execute([$room_name_number, $room_id]);
    if ($dupStmt->fetch()) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'Another room already uses this name or number'], 409);
    }

    $tooBig = $db->prepare("SELECT s.section_name, s.subject_code, a.student_count FROM schedules s
        JOIN school_terms t ON s.term_id = t.term_id
        JOIN academic_sections a ON a.term_id = s.term_id AND UPPER(a.section_code) = UPPER(s.section_name)
        WHERE s.room_id = ? AND a.student_count > ? AND " . CURRENT_TERMS_SQL . " LIMIT 1");
    $tooBig->execute([$room_id, $capacity]);
    if ($class = $tooBig->fetch()) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => "{$class['section_name']} ({$class['student_count']} students) has {$class['subject_code']} in this room, which would seat only {$capacity}. Move that class first. No changes were made."], 409);
    }

    if ($oldName !== $room_name_number) {
        require_once __DIR__ . '/../includes/schedules/helpers.php';
        $db->query("SELECT term_id FROM school_terms ORDER BY term_id FOR UPDATE")->fetchAll();
        $findTourism = $db->prepare("SELECT COUNT(*) FROM classrooms WHERE room_id <> ? AND LOWER(room_name_number) LIKE '%tourism%'");
        $findTourism->execute([$room_id]);
        $hasOtherTourismRoom = (int)$findTourism->fetchColumn() > 0;
        $hadTourismRoom = $hasOtherTourismRoom || stripos($oldName, 'tourism') !== false;
        $hasTourismRoom = $hasOtherTourismRoom || stripos($room_name_number, 'tourism') !== false;
        $newRoom = ['room_name_number' => $room_name_number, 'room_type' => $room_type, 'capacity' => $capacity];
        $assigned = $db->prepare("SELECT a.section_code, a.program, a.student_count, t.subject_code, t.subject_type,
                t.units, t.lecture_hours, t.lab_hours
            FROM schedules s JOIN academic_sections a ON a.term_id = s.term_id AND UPPER(a.section_code) = UPPER(s.section_name)
            JOIN term_subjects t ON t.term_id = a.term_id AND t.program = a.program
                AND t.year_level = a.year_level AND UPPER(t.subject_code) = UPPER(s.subject_code)
            WHERE s.room_id = ?");
        $assigned->execute([$room_id]);
        foreach ($assigned->fetchAll() as $class) {
            $problem = scheduleRoomProblem($newRoom, $class, $class, $hasTourismRoom);
            if ($problem !== null && scheduleRoomProblem($oldRoom, $class, $class, $hadTourismRoom) === null) {
                $db->rollBack();
                jsonResponse(['success' => false, 'message' => $problem . ' Move the affected classes before changing this room.'], 409);
            }
        }
    }

    $stmt = $db->prepare("UPDATE classrooms SET room_name_number = ?, room_type = ?, capacity = ?, floor_level = ? WHERE room_id = ?");
    $stmt->execute([$room_name_number, $room_type, $capacity, $floor_level, $room_id]);
    if ($oldName !== $room_name_number) {
        $db->prepare("UPDATE academic_sections SET home_room = ? WHERE home_room = ?")->execute([$room_name_number, $oldName]);
        $db->prepare("UPDATE schedule_publications SET published_version = published_version + 1
            WHERE term_id IN (SELECT term_id FROM schedules WHERE room_id = ?)
            AND published_version = (SELECT schedule_version FROM school_terms WHERE school_terms.term_id = schedule_publications.term_id)")
            ->execute([$room_id]);
        $db->prepare("UPDATE school_terms SET schedule_version = schedule_version + 1
            WHERE term_id IN (SELECT term_id FROM schedules WHERE room_id = ?)")->execute([$room_id]);
        $updatePublication = $db->prepare("UPDATE schedule_publications SET schedule_json = ? WHERE term_id = ?");
        foreach ($db->query("SELECT term_id, schedule_json FROM schedule_publications")->fetchAll() as $publication) {
            $rows = json_decode($publication['schedule_json'], true, 512, JSON_THROW_ON_ERROR);
            $changed = false;
            foreach ($rows as &$row) {
                if ((int)$row['room_id'] === $room_id) {
                    $row['room_name_number'] = $room_name_number;
                    $changed = true;
                }
            }
            unset($row);
            if ($changed) $updatePublication->execute([json_encode($rows, JSON_THROW_ON_ERROR), $publication['term_id']]);
        }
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
