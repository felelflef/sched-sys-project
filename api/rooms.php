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
    $rawFloor = $input['floor_level'] ?? '';
    $rawCap = $input['capacity'] ?? '';

    if (($needsId && !$room_id) || !$room_name_number || !$room_type || $rawFloor === '' || $rawCap === '') {
        jsonResponse(['success' => false, 'message' => 'All fields are required and must have valid positive values'], 400);
    }
    requireFieldLengths(['Room name' => [$room_name_number, 50]]);
    requireValidCode('Room name', $room_name_number);
    $floor_level = requireIntInRange('Floor', $rawFloor, 1, 3);
    $capacity = requireIntInRange('Capacity', $rawCap, 1, 100);

    if (!in_array($room_type, ['Lecture', 'Lab', 'Kitchen', 'Bar', 'Special', 'CompLab'])) {
        jsonResponse(['success' => false, 'message' => 'Invalid room type'], 400);
    }
    return [$room_id, $room_name_number, $room_type, $floor_level, $capacity];
}

// Call while holding the classroom lock so two saves cannot claim the same name.
function requireUniqueRoomName(PDO $db, string $name, ?int $exceptId = null): void {
    $query = "SELECT room_id FROM classrooms WHERE UPPER(room_name_number) = UPPER(?)";
    $params = [$name];
    if ($exceptId !== null) {
        $query .= " AND room_id != ?";
        $params[] = $exceptId;
    }
    $check = $db->prepare($query);
    $check->execute($params);
    if (!$check->fetch()) return;

    $db->rollBack();
    $message = $exceptId === null ? 'A room with this name or number already exists' : 'Another room already uses this name or number';
    jsonResponse(['success' => false, 'message' => $message], 409);
}

if ($action === 'add' || $action === 'edit') {
    [$room_id, $room_name_number, $room_type, $floor_level, $capacity] = readRoomFields($input, $action === 'edit');
    $db->beginTransaction();
    $db->exec("LOCK TABLE classrooms IN SHARE ROW EXCLUSIVE MODE");
}

if ($action === 'add') {
    requireUniqueRoomName($db, $room_name_number);
    $stmt = $db->prepare("INSERT INTO classrooms (room_name_number, room_type, capacity, floor_level, current_status) VALUES (?, ?, ?, ?, 'Vacant')");
    $stmt->execute([$room_name_number, $room_type, $capacity, $floor_level]);

    $roomId = $db->lastInsertId();
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Room added successfully', 'room_id' => $roomId]);

} elseif ($action === 'edit') {
    $checkStmt = $db->prepare("SELECT room_name_number, room_type, capacity FROM classrooms WHERE room_id = ?");
    $checkStmt->execute([$room_id]);
    $oldRoom = $checkStmt->fetch();
    if (!$oldRoom) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'Room not found'], 404);
    }
    $oldName = $oldRoom['room_name_number'];
    requireUniqueRoomName($db, $room_name_number, $room_id);

    if ($oldName !== $room_name_number || $oldRoom['room_type'] !== $room_type || $capacity < (int)$oldRoom['capacity']) {
        require_once __DIR__ . '/../includes/schedules/helpers.php';
        $db->query("SELECT term_id FROM school_terms ORDER BY term_id FOR UPDATE")->fetchAll();
        if ($capacity < (int)$oldRoom['capacity']) {
            $home = $db->prepare("SELECT section_code, student_count FROM academic_sections
                WHERE home_room = ? AND student_count > ? LIMIT 1");
            $home->execute([$oldName, $capacity]);
            if ($section = $home->fetch()) {
                $db->rollBack();
                jsonResponse(['success' => false, 'message' => "This is the home room of {$section['section_code']} ({$section['student_count']} students). Choose a larger capacity or change the home room first."], 409);
            }
        }
        $findTourism = $db->prepare("SELECT COUNT(*) FROM classrooms WHERE room_id <> ?
            AND room_type = 'Special' AND LOWER(room_name_number) LIKE '%tourism%'");
        $findTourism->execute([$room_id]);
        $hasOtherTourismRoom = (int)$findTourism->fetchColumn() > 0;
        $newRoom = ['room_name_number' => $room_name_number, 'room_type' => $room_type, 'capacity' => $capacity];
        $hadTourismRoom = $hasOtherTourismRoom || scheduleIsTourismLab($oldRoom);
        $hasTourismRoom = $hasOtherTourismRoom || scheduleIsTourismLab($newRoom);
        // A room can still be in the published timetable after a draft edit.
        $assigned = $db->prepare("WITH assigned AS (
                SELECT term_id, section_name, subject_code FROM schedules WHERE room_id = ?
                UNION
                SELECT p.term_id, m.section_name, m.subject_code FROM schedule_publications p
                CROSS JOIN LATERAL jsonb_to_recordset(p.schedule_json::jsonb)
                    AS m(room_id int, section_name text, subject_code text)
                WHERE m.room_id = ?
            )
            SELECT a.section_code, a.program, a.student_count, s.subject_code, cat.department, t.subject_type,
                t.units, t.lecture_hours, t.lab_hours
            FROM assigned s JOIN academic_sections a ON a.term_id = s.term_id AND UPPER(a.section_code) = UPPER(s.section_name)
            LEFT JOIN term_subjects t ON t.term_id = a.term_id AND t.program = a.program
                AND t.year_level = a.year_level AND UPPER(t.subject_code) = UPPER(s.subject_code)
            LEFT JOIN subject_catalog cat ON cat.subject_code = UPPER(TRIM(s.subject_code))");
        $assigned->execute([$room_id, $room_id]);
        foreach ($assigned->fetchAll() as $class) {
            $problem = scheduleRoomProblem($newRoom, $class, $class, $hasTourismRoom);
            // Do not reinterpret an assigned lecture as a lab (or the reverse).
            if (!$problem && scheduleSubjectMinutes($class)[1] > 0
                && scheduleRoomIsLab($oldRoom, $class['program'], $hadTourismRoom, $class)
                    !== scheduleRoomIsLab($newRoom, $class['program'], $hasTourismRoom, $class)) {
                $problem = "{$class['section_code']} {$class['subject_code']} would switch between lecture and lab.";
            }
            if ($problem !== null) {
                $db->rollBack();
                jsonResponse(['success' => false, 'message' => $problem . ' Move the affected classes before changing this room.'], 409);
            }
        }
        if ($hadTourismRoom !== $hasTourismRoom) {
            $otherTourism = $db->prepare("WITH assigned AS (
                    SELECT term_id, room_id, section_name, subject_code FROM schedules WHERE room_id <> ?
                    UNION
                    SELECT p.term_id, m.room_id, m.section_name, m.subject_code FROM schedule_publications p
                    CROSS JOIN LATERAL jsonb_to_recordset(p.schedule_json::jsonb)
                        AS m(room_id int, section_name text, subject_code text)
                    WHERE m.room_id <> ?
                )
                SELECT c.room_name_number, c.room_type, c.capacity, a.section_code, a.program, a.student_count,
                    s.subject_code, cat.department, t.subject_type, t.units, t.lecture_hours, t.lab_hours
                FROM assigned s
                JOIN classrooms c ON c.room_id = s.room_id
                JOIN academic_sections a ON a.term_id = s.term_id AND UPPER(a.section_code) = UPPER(s.section_name)
                LEFT JOIN term_subjects t ON t.term_id = a.term_id AND t.program = a.program
                    AND t.year_level = a.year_level AND UPPER(t.subject_code) = UPPER(s.subject_code)
                LEFT JOIN subject_catalog cat ON cat.subject_code = UPPER(TRIM(s.subject_code))
                WHERE a.program IN ('BSTM', 'HTTO')");
            $otherTourism->execute([$room_id, $room_id]);
            foreach ($otherTourism->fetchAll() as $class) {
                $otherRoom = ['room_name_number' => $class['room_name_number'], 'room_type' => $class['room_type'], 'capacity' => (int)$class['capacity']];
                $problem = scheduleRoomProblem($otherRoom, $class, $class, $hasTourismRoom);
                if (!$problem && scheduleSubjectMinutes($class)[1] > 0
                    && scheduleRoomIsLab($otherRoom, $class['program'], $hadTourismRoom, $class)
                        !== scheduleRoomIsLab($otherRoom, $class['program'], $hasTourismRoom, $class)) {
                    $problem = "{$class['section_code']} {$class['subject_code']} in {$otherRoom['room_name_number']} would switch between lecture and lab.";
                }
                if ($problem !== null) {
                    $db->rollBack();
                    jsonResponse(['success' => false, 'message' => $problem . ' Move the affected classes before changing this room.'], 409);
                }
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

    $db->beginTransaction();
    $db->exec("LOCK TABLE classrooms IN SHARE ROW EXCLUSIVE MODE");
    $db->query("SELECT term_id FROM school_terms ORDER BY term_id FOR UPDATE")->fetchAll();
    $useStmt = $db->prepare("SELECT 1 FROM schedules WHERE room_id = ?
        UNION ALL
        SELECT 1 FROM schedule_publications p
        CROSS JOIN LATERAL jsonb_to_recordset(p.schedule_json::jsonb) AS m(room_id int)
        WHERE m.room_id = ? LIMIT 1");
    $useStmt->execute([$room_id, $room_id]);
    if ($useStmt->fetchColumn() !== false) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'This room still has scheduled or published classes. Move them to another room first.'], 409);
    }

    $db->prepare("UPDATE academic_sections SET home_room = NULL WHERE home_room = (SELECT room_name_number FROM classrooms WHERE room_id = ?)")->execute([$room_id]);
    $db->prepare("DELETE FROM classrooms WHERE room_id = ?")->execute([$room_id]);
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Room removed successfully']);

} else {
    jsonResponse(['success' => false, 'message' => 'Invalid action'], 400);
}
