<?php
require_once __DIR__ . '/../includes/gemini.php';
require_once __DIR__ . '/../includes/api.php';

requireLogin();
requireCSRF();

$input = [];
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $raw = file_get_contents('php://input');
    if (!empty($raw)) {
        $input = json_decode($raw, true) ?: [];
    }
}

$apiKey = defined('GEMINI_API_KEY') ? trim((string)GEMINI_API_KEY) : trim((string)getenv('GEMINI_API_KEY'));
if ($apiKey === '' || $apiKey === 'your_gemini_api_key_here') {
    jsonResponse([
        'success' => false,
        'code' => 'KEY_REQUIRED',
        'error' => 'Gemini API key is not configured. Please configure GEMINI_API_KEY in your server environment.'
    ], 400);
}

$action = $input['action'] ?? ($_GET['action'] ?? 'full_audit');
$userQuestion = trim($input['question'] ?? ($_GET['question'] ?? ''));

$schedText = "";
$roomsText = "";

try {
    $db = getDB();

    $termParam = (int)($input['term_id'] ?? 0);
    if (($_SESSION['role'] ?? '') === 'faculty') {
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
        $schedText .= "Room {$sched['room_name_number']} | Day: {$sched['day_of_week']} | Time: {$sched['start_time']}-{$sched['end_time']} | Subject: {$sched['subject_code']} | Section: {$sched['section_name']} | Faculty: {$sched['first_name']} {$sched['last_name']}\n";
    }

    $stmtRooms = $db->query("SELECT room_name_number, room_type, capacity, floor_level FROM classrooms ORDER BY floor_level, room_name_number");
    $rooms = $stmtRooms->fetchAll();
    foreach ($rooms as $r) {
        $roomsText .= "Room {$r['room_name_number']} (Floor {$r['floor_level']}, Type: {$r['room_type']}, Capacity: {$r['capacity']})\n";
    }
} catch (\Throwable $dbErr) {
}

$systemGuardrail = "You are the STI College Classroom & Schedule AI Optimization Assistant for STI College Marikina.

CAMPUS ROOM DIRECTORY:
" . (!empty($roomsText) ? $roomsText : "15 Lecture Rooms (LR-101 to LR-306), 4 Computer Labs (CL-101 to CL-104), Kitchen Lab, Tourism Lab.") . "

CURRENT MASTER SCHEDULES:
" . (!empty($schedText) ? $schedText : "Schedules across BSCS, BSIT, BSTM and HRS college sections and HTCUA, HTTO, ASSH, B&E and ICT-SCPT senior high sections.") . "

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

session_write_close();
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
    jsonResponse(['success' => false, 'error' => 'Gemini API Error: ' . $errDetail], 500);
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
