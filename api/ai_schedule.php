<?php
require_once __DIR__ . '/../includes/gemini.php';
require_once __DIR__ . '/../includes/api.php';
require_once __DIR__ . '/../includes/schedules/helpers.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    jsonResponse(['success' => false, 'message' => 'Method not allowed'], 405);
}

requireAnyRole(['admin', 'program-head']);
requireCSRF();

$apiKey = trim((string)(getenv('GEMINI_API_KEY') ?: ''));
if ($apiKey === '' || $apiKey === 'your_gemini_api_key_here') {
    jsonResponse(['success' => false, 'code' => 'KEY_REQUIRED', 'message' => 'The AI service is not configured. Set GEMINI_API_KEY on the server.'], 503);
}

session_write_close();
set_time_limit(120);

$input = json_decode(file_get_contents('php://input'), true) ?? [];
$termId = (int)($input['term_id'] ?? 0);
$sectionCodes = is_array($input['section_codes'] ?? null) ? array_slice($input['section_codes'], 0, 12) : [];
$booked = is_array($input['booked'] ?? null) ? $input['booked'] : [];
$limits = is_array($input['limits'] ?? null) ? $input['limits'] : [];
$instructions = trim((string)($input['instructions'] ?? ''));

if (!$termId || !$sectionCodes) {
    jsonResponse(['success' => false, 'message' => 'A term and at least one section are required.'], 400);
}
requireFieldLengths(['Instructions' => [$instructions, 500]]);

$db = getDB();

$aiDraftLimitKey = hash('sha256', 'ai-draft|' . ($_SESSION['user_id'] ?? '0'));
$aiDraftLockSeconds = attemptLockSeconds($db, $aiDraftLimitKey, 30);
if ($aiDraftLockSeconds > 0) {
    jsonResponse(['success' => false, 'message' => 'Too many AI draft requests. Please wait ' . ceil($aiDraftLockSeconds / 60) . ' minute(s) and try again.'], 429);
}
recordFailedAttempt($db, $aiDraftLimitKey);

$placeholders = implode(',', array_fill(0, count($sectionCodes), '?'));
$stmt = $db->prepare("SELECT section_code, program, year_level, student_count, shift, home_room FROM academic_sections WHERE term_id = ? AND section_code IN ($placeholders)");
$stmt->execute(array_merge([$termId], array_map('strval', $sectionCodes)));
$sections = $stmt->fetchAll();
if (!$sections) {
    jsonResponse(['success' => false, 'message' => 'None of those sections exist in this term.'], 400);
}

$stmt = $db->prepare("SELECT t.subject_code, t.subject_name, t.units, t.lecture_hours, t.lab_hours, t.subject_type, t.program, t.year_level, c.department
    FROM term_subjects t LEFT JOIN subject_catalog c ON c.subject_code = UPPER(TRIM(t.subject_code))
    WHERE t.term_id = ? AND t.is_included = 1");
$stmt->execute([$termId]);
$subjects = $stmt->fetchAll();

$rooms = $db->query("SELECT room_name_number, room_type, capacity, floor_level FROM classrooms ORDER BY floor_level, room_name_number")->fetchAll();

$neededCodes = [];
foreach ($subjects as $subject) {
    foreach ($sections as $section) {
        if ($subject['program'] === $section['program'] && (int)$subject['year_level'] === (int)$section['year_level']) {
            $neededCodes[strtoupper($subject['subject_code'])] = $subject['subject_code'];
        }
    }
}
$qualifications = loadQualifications($db);
$termLevel = termSchoolLevel($db, $termId);
$teachers = [];
foreach ($db->query("
    SELECT user_id, email, CONCAT(first_name, ' ', last_name) AS name, employment_status, available_days, available_shifts, teaching_level, seasoned, min_load
    FROM users WHERE role IN ('faculty', 'program-head')
    ORDER BY CASE WHEN employment_status = 'Full-time' THEN 0 ELSE 1 END, email
")->fetchAll() as $row) {
    $level = $row['teaching_level'] ?: 'tertiary';
    if ($level !== 'mixed' && $level !== $termLevel) {
        continue;
    }
    $codes = array_values(array_intersect_key($neededCodes, $qualifications[(int)$row['user_id']] ?? []));
    if (!$codes) {
        continue;
    }
    $isPtfl = $row['employment_status'] === 'Full-time';
    $limited = !$isPtfl && $row['available_days'] !== '' && $row['available_shifts'] !== '';
    $minLoad = $isPtfl ? max($termLevel === 'shs' ? 30 : 24, (int)($row['min_load'] ?? 24)) : (int)($row['min_load'] ?? 0);
    $teachers[$row['email']] = [
        'name' => $row['name'],
        'subjects' => $codes,
        'ptfl' => $isPtfl,
        'min_load' => $minLoad,
        'availability' => $limited ? " [only {$row['available_days']}, " . (preg_match('/^\d\d:\d\d-\d\d:\d\d$/', $row['available_shifts']) ? "hours {$row['available_shifts']}" : "shifts {$row['available_shifts']}") . "]" : '',
        'tags' => implode(', ', array_keys(array_filter(['PTFL' => $isPtfl, 'PT' => !$isPtfl, 'seasoned' => !empty($row['seasoned'])]))),
    ];
}

$teacherNames = [];
$teacherLines = [];
foreach (array_values($teachers) as $index => $teacher) {
    $id = 'T' . ($index + 1);
    $teacherNames[$id] = $teacher['name'];
    $maxUnits = (int)($limits[$teacher['name']] ?? ($teacher['ptfl'] ? 39 : 24));
    $loadSpec = $teacher['ptfl']
        ? "min {$teacher['min_load']}, max {$maxUnits} units, max 4 courses"
        : "max {$maxUnits} units";
    $tags = $teacher['tags'] !== '' ? ", {$teacher['tags']}" : '';
    $teacherLines[] = "{$id} = {$teacher['name']} ({$loadSpec}{$tags}){$teacher['availability']}: " . implode(', ', $teacher['subjects']);
}
$teacherIds = array_flip($teacherNames);

$sectionLines = [];
foreach ($sections as $section) {
    $needs = [];
    foreach ($subjects as $subject) {
        if ($subject['program'] === $section['program'] && (int)$subject['year_level'] === (int)$section['year_level']) {
            [$lec, $lab] = array_map(fn($minutes) => $minutes / 60, scheduleSubjectMinutes($subject));
            $rule = collegeLabRule($subject['program'], $subject['subject_code']);
            if ($rule) $subject['units'] = $rule['lecture'] + $rule['labUnits'];
            $parts = [];
            if ($lec > 0) $parts[] = "{$lec} hrs lecture room";
            if ($lab > 0) $parts[] = "{$lab} hrs " . scheduleLabKind($section['program'], $subject) . " lab";
            $needs[] = "{$subject['subject_code']} ({$subject['units']} units: " . implode(' + ', $parts) . ")";
        }
    }
    if ($needs) {
        $homeRoom = !empty($section['home_room']) ? ", home room {$section['home_room']}" : '';
        $sectionLines[] = "{$section['section_code']} ({$section['program']}, {$section['student_count']} students, {$section['shift']} shift{$homeRoom}): " . implode('; ', $needs);
    }
}
if (!$sectionLines) {
    jsonResponse(['success' => true, 'data' => ['classes' => []]]);
}

$roomLines = array_map(fn($r) => "{$r['room_name_number']} ({$r['room_type']}, {$r['capacity']} seats, floor {$r['floor_level']})", $rooms);

$bookedLines = [];
foreach ($booked as $b) {
    if (is_array($b)) {
        $teacherId = $teacherIds[$b['teacher'] ?? ''] ?? '?';
        $bookedLines[] = implode(' ', array_map('strval', [$b['day'] ?? '', $b['start'] ?? '', $b['end'] ?? '', $b['room'] ?? '', $teacherId]));
    }
}

$shiftHours = [];
foreach (SHIFT_WINDOWS as $shift => [$start, $end]) {
    $shiftHours[] = $shift . ' ' . substr($start, 0, 5) . '-' . substr($end, 0, 5);
}

$avoidSaturday = (bool)preg_match('/\b(no|avoid|without|exclude|skip|ban|never|don\'?t\s+use|not\s+on)\s+sat(urday)?s?\b|\bmon(day)?\s*(to|-|–|thru|through)\s*fri(day)?\b|\bweekdays?\s+only\b|\bno\s+weekends?\b/i', $instructions);
$allowedDaysText = $avoidSaturday
    ? 'Mon, Tue, Wed, Thu, Fri (NEVER schedule any class on Saturday)'
    : 'Mon, Tue, Wed, Thu, Fri, Sat';

$prompt = "Create a weekly class timetable.\n\n"
    . "SECTIONS AND REQUIRED SUBJECTS:\n" . implode("\n", $sectionLines) . "\n\n"
    . "ROOMS:\n" . implode("\n", $roomLines) . "\n\n"
    . "TEACHERS AND THE ONLY SUBJECTS EACH MAY TEACH:\n" . implode("\n", $teacherLines) . "\n\n"
    . "ALREADY BOOKED (day start end room teacher), never overlap these:\n" . ($bookedLines ? implode("\n", $bookedLines) : 'none') . "\n\n"
    . "RULES:\n"
    . "- Prioritize compact section schedules: place each section's classes back-to-back with no big idle gaps between classes on the same day.\n"
    . "- Give every subject of every section its full weekly lecture and lab hours.\n"
    . ($termLevel === 'tertiary'
        ? "- College day pairing and session split: pair meetings strictly on Mon & Thu, Tue & Fri, or Wed & Sat with the SAME instructor, room, and start/end time. Split any component with 2 or more weekly hours into 2 equal sessions (e.g., 3h GE/lecture = 2x1.5h; IT/CS lab course = 2h lec as 2x1h + 3h lab as 2x1.5h; HRS 5-unit = 2x1h lec + 2x1.5h kitchen lab; HRS 7-unit = 2x1h lec + 2x2.5h kitchen lab; BSTM 3h lab = 2x1.5h). Keep 1-hour courses (such as Euthenics) as a single 1-hour session.\n"
        : "- Give every subject of every section its full weekly lecture and lab hours, in meetings of 1 to 4 hours on different days.\n")
    . "- Use only days {$allowedDaysText} and times from 06:30 to 19:00 in 24-hour HH:MM format (start classes as early as 06:30 AM).\n"
    . "- Maximum 6 continuous class hours: neither a section nor a teacher may exceed 6 continuous hours on a day without at least a full 1-hour break.\n"
    . "- A room, teacher or section can never be in two classes at overlapping times.\n"
    . "- A teacher may only be given subjects listed for them, and must stay within their maximum units. A subject's meetings carry its units in proportion to their hours.\n"
    . "- PTFL preparation limit: a teacher marked PTFL may teach at most 4 different course codes (preparations) in total.\n"
    . "- Loading priority: prioritize PTFL teachers first—aim to load them to at least their minimum units (24 units for college) up to their maximum (39 units)—before assigning classes to PT (part-time) teachers.\n"
    . "- Shift hours: " . implode(', ', $shiftHours) . ".\n"
    . "- A teacher marked [only ...] may only teach on those days and within their listed hours or shift windows.\n"
    . "- The room must seat all the section's students. Lecture hours use Lecture rooms. Use the lab specified for each subject. CompLab always requires a computer lab. Tourism may use CompLab only if no Tourism Lab exists. A subject with both gets separate lecture and lab meetings, preferably with the same teacher.\n"
    . "- Every meeting must start and end within its section's shift hours.\n"
    . "- Keep each section in one room per room type as much as possible: use its home room when the room type fits, otherwise reuse the same room for its other classes.\n"
    . "- Fully utilize available rooms without unnecessary gaps or exceeding weekly limits; when choosing among equally available PTFL teachers, prefer seasoned teachers while keeping loads balanced.\n";

if ($instructions !== '') {
    $prompt .= "\nSCHEDULER'S PREFERENCES (follow them when they don't break a rule above):\n" . $instructions . "\n";
}

$payload = [
    'contents' => [['parts' => [['text' => $prompt]]]],
    'generationConfig' => [
        'temperature' => 0.2,
        'maxOutputTokens' => 8192,
        'responseMimeType' => 'application/json',
        'responseSchema' => [
            'type' => 'ARRAY',
            'items' => [
                'type' => 'OBJECT',
                'properties' => array_fill_keys(['section', 'subject', 'room', 'teacher', 'day', 'start', 'end'], ['type' => 'STRING']),
                'required' => ['section', 'subject', 'room', 'teacher', 'day', 'start', 'end'],
            ],
        ],
    ],
];

[$body, $status, $error] = requestGemini($payload, $apiKey, forSchedule: true);
$result = is_string($body) ? json_decode($body, true) : null;

if ($error || $status !== 200) {
    error_log('AI schedule failed: HTTP ' . $status . ' ' . $error . ' ' . ($result['error']['message'] ?? ''));
    jsonResponse(['success' => false, 'message' => 'The AI service could not create a draft right now.'], 502);
}

$candidate = $result['candidates'][0] ?? [];
$classes = json_decode($candidate['content']['parts'][0]['text'] ?? '', true);
if (!is_array($classes)) {
    error_log('AI schedule unusable response. Finish reason: ' . ($candidate['finishReason'] ?? 'unknown'));
    jsonResponse(['success' => false, 'message' => 'The AI returned an incomplete draft.'], 502);
}

$draft = [];
foreach ($classes as $class) {
    if (is_array($class)) {
        $class['teacher'] = $teacherNames[$class['teacher'] ?? ''] ?? (string)($class['teacher'] ?? '');
        $draft[] = $class;
    }
}

jsonResponse(['success' => true, 'data' => ['classes' => $draft]]);
