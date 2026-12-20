<?php
require_once __DIR__ . '/../includes/gemini.php';
require_once __DIR__ . '/../includes/api.php';

requireMethod('POST');
requireLogin();
requireCSRF();
$sessionUserId = (int)($_SESSION['user_id'] ?? 0);
$sessionRole = (string)($_SESSION['role'] ?? '');
session_write_close();

$input = [];
$raw = file_get_contents('php://input');
if (!empty($raw)) {
    $input = json_decode($raw, true) ?: [];
}

$apiKey = defined('GEMINI_API_KEY') ? trim((string)GEMINI_API_KEY) : trim((string)getenv('GEMINI_API_KEY'));
if ($apiKey === '' || $apiKey === 'your_gemini_api_key_here') {
    jsonResponse([
        'success' => false,
        'code' => 'KEY_REQUIRED',
        'error' => 'Gemini API key is not configured. Please configure GEMINI_API_KEY in your server environment.'
    ], 400);
}

$action = (string)($input['action'] ?? 'full_audit');
$userQuestion = trim((string)($input['question'] ?? ''));
requireFieldLengths(['Question' => [$userQuestion, 1000]]);

$db = getDB();
$aiLimitKey = hash('sha256', 'ai-assist|' . $sessionUserId);
$aiLockSeconds = attemptLockSeconds($db, $aiLimitKey, 15);
if ($aiLockSeconds > 0) {
    jsonResponse(['success' => false, 'error' => 'Too many AI requests. Please wait ' . ceil($aiLockSeconds / 60) . ' minute(s) and try again.'], 429);
}
recordFailedAttempt($db, $aiLimitKey);

$schedText = "";
$roomsText = "";

try {

    $termParam = (int)($input['term_id'] ?? 0);
    if ($sessionRole === 'faculty') {
        $published = $db->prepare("SELECT schedule_json FROM schedule_publications
            WHERE term_id = COALESCE(NULLIF(?, 0), (SELECT term_id FROM school_terms WHERE is_active = 1 LIMIT 1))");
        $published->execute([$termParam]);
        $schedules = array_map(function ($c) {
            [$first, $last] = array_pad(explode(' ', (string)($c['faculty_name'] ?? ''), 2), 2, '');
            return $c + ['first_name' => $first, 'last_name' => $last];
        }, json_decode((string)$published->fetchColumn(), true) ?: []);
    } else {
        $stmtSched = $db->prepare("
            SELECT c.room_name_number, s.day_of_week, s.start_time, s.end_time, s.subject_code, s.section_name, u.first_name, u.last_name 
            FROM schedules s 
            JOIN classrooms c ON s.room_id = c.room_id 
            JOIN users u ON s.faculty_id = u.user_id
            WHERE s.term_id = COALESCE(NULLIF(?, 0), (SELECT term_id FROM school_terms WHERE is_active = 1 LIMIT 1))
            ORDER BY s.day_of_week, s.start_time
        ");
        $stmtSched->execute([$termParam]);
        $schedules = $stmtSched->fetchAll();
    }

    foreach ($schedules as $sched) {
        $start = substr((string)$sched['start_time'], 0, 5);
        $end = substr((string)$sched['end_time'], 0, 5);
        $faculty = trim("{$sched['first_name']} {$sched['last_name']}");
        $schedText .= "{$sched['room_name_number']}|{$sched['day_of_week']} {$start}-{$end}|{$sched['subject_code']}|{$sched['section_name']}|{$faculty}\n";
    }

    $stmtRooms = $db->query("SELECT room_name_number, room_type, capacity, floor_level FROM classrooms ORDER BY floor_level, room_name_number");
    $rooms = $stmtRooms->fetchAll();
    foreach ($rooms as $r) {
        $roomsText .= "{$r['room_name_number']}|F{$r['floor_level']}|{$r['room_type']}|{$r['capacity']} seats\n";
    }
} catch (\Throwable $dbErr) {
    error_log('gemini_suggestions DB load failed: ' . $dbErr->getMessage());
}

$systemGuardrail = "You are the STI College Classroom & Schedule AI Optimization Assistant for STI College Marikina.

STI SCHEDULING POLICIES:
- Operating hours: Mon-Sat, 06:30-19:00 (12.5 hrs/day, 75 hrs/week per room; target 48-60 hrs/week).
- Prioritize compact section schedules with minimal idle gaps; max 6 continuous class hours before a 1-hour break.
- College meetings pair on Mon/Thu, Tue/Fri, or Wed/Sat with equal session lengths (GE 3h = 2x1.5h; IT/CS lab = 2h lec as 2x1h + 3h lab as 2x1.5h; 1h courses = 1x1h).
- Prioritize PTFL (Full-time) teachers (24-39 units, max 4 different courses/preparations) before assigning load to PT (Part-time) teachers.
- Evaluate Lecture Room utilization separately from Computer Laboratory utilization.

CAMPUS ROOMS (Room|Floor|Type|Capacity):
" . (!empty($roomsText) ? $roomsText : "Lecture Rooms, Computer Labs, Kitchen Lab, Bar Lab, Tourism Lab.") . "

CURRENT SCHEDULES (Room|Day Start-End|Subject|Section|Faculty):
" . (!empty($schedText) ? $schedText : "No scheduled classes loaded for this term.") . "

STRICT DOMAIN GUARDRAILS:
1. You are an expert AI dedicated EXCLUSIVELY to STI College classroom scheduling, room space utilization, faculty timetable assignments, conflict detection, and academic scheduling logistics.
2. You MUST REFUSE to answer any queries or topics unrelated to STI scheduling, room usage, timetables, faculty loads, or campus spaces (for example, general chat, coding, recipes, personal advice, weather, sports, general knowledge, etc.).
3. If an inquiry is NOT strictly about STI scheduling or classroom operations, reply ONLY with:
'I am an assistant dedicated solely to STI College classroom scheduling, room allocation, and space optimization. I cannot answer questions on unrelated topics. Please ask a question related to class schedules, room availability, faculty teaching loads, or campus space utilization.'
4. When answering on-topic questions, format your response cleanly with bold key points, bullet lists, and clear headers using markdown. Be professional, direct, and actionable.";

$userPrompt = "";
if ($action === 'underutilized') {
    $userPrompt = "Analyze the current schedule and room inventory to identify classrooms and time slots that are consistently underutilized, empty, or have low seat occupancy. Provide specific room numbers and recommendations to balance room usage across floors.";
} elseif ($action === 'peak_hours') {
    $userPrompt = "Analyze the schedule data to identify peak congestion hours across the week, bottleneck facilities (e.g. computer laboratories), and suggest time-shifting strategies to smooth out campus foot traffic.";
} elseif ($action === 'conflicts') {
    $userPrompt = "Analyze the schedule data and session logs to detect any overlapping schedules, potential phantom occupancy, or classroom capacity mismatches.";
} elseif ($action === 'custom_query' || !empty($userQuestion)) {
    $userPrompt = "User question about the STI schedule system:\n" . $userQuestion;
} else {
    $userPrompt = "Perform a comprehensive space & schedule optimization audit. Provide 3-5 high-impact, actionable recommendations regarding underutilized rooms, peak bottlenecks, room capacity efficiency, and faculty timetable distribution.";
}

$postData = [
    'system_instruction' => [
        'parts' => [
            ['text' => $systemGuardrail]
        ]
    ],
    'contents' => [
        ['parts' => [['text' => $userPrompt]]]
    ],
    'generationConfig' => [
        'temperature' => 0.3,
        'maxOutputTokens' => 2048
    ]
];

set_time_limit(120);
[$response, $httpCode, $curlError] = requestGemini($postData, $apiKey, forSchedule: false);

if ($curlError) {
    error_log('Gemini connection failed: ' . $curlError);
    jsonResponse(['success' => false, 'error' => 'Could not reach the AI service. Please try again.'], 500);
}

if ($httpCode !== 200 || !$response) {
    $errDetail = '';
    if ($response) {
        $errObj = json_decode($response, true);
        $errDetail = $errObj['error']['message'] ?? ('HTTP ' . $httpCode);
    } else {
        $errDetail = 'HTTP ' . $httpCode;
    }
    error_log('Gemini suggestions failed: ' . $errDetail);
    $isQuota = $httpCode === 429 || stripos($errDetail, 'quota') !== false || stripos($errDetail, 'ResourceExhausted') !== false;
    jsonResponse([
        'success' => false,
        'error' => $isQuota
            ? 'The AI service has reached its usage limit (quota). Please wait a moment and try again.'
            : 'The AI service could not complete this request right now. Please try again shortly.'
    ], $isQuota ? 429 : 502);
}

$responseData = json_decode($response, true);
$candidate = $responseData['candidates'][0] ?? null;
$aiText = $candidate['content']['parts'][0]['text'] ?? null;

if (!$aiText) {
    $finishReason = $candidate['finishReason'] ?? 'UNKNOWN';
    if ($finishReason === 'SAFETY') {
        $aiText = "The response was blocked by safety filters.";
    } else {
        $aiText = $responseData['promptFeedback']['blockReason'] ?? 'No insights generated. The API returned an unexpected response format.';
    }
}

jsonResponse(['success' => true, 'data' => $aiText]);
