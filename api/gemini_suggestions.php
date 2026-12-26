<?php
require_once __DIR__ . '/../includes/gemini.php';
require_once __DIR__ . '/../includes/api.php';
require_once __DIR__ . '/../includes/schedules/helpers.php';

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
$roomSummaryText = "";
$facultySummaryText = "";
$sectionSummaryText = "";
$termHeaderText = "";

try {
    $termParam = (int)($input['term_id'] ?? 0);
    $termStmt = $db->prepare("
        SELECT t.term_id, t.term_name, t.level, t.excluded_rooms, t.excluded_faculty, y.year_code
        FROM school_terms t
        JOIN school_years y ON y.year_id = t.year_id
        WHERE t.term_id = COALESCE(NULLIF(?, 0), (SELECT term_id FROM school_terms WHERE is_active = 1 ORDER BY CASE WHEN level = 'tertiary' THEN 0 ELSE 1 END, term_id LIMIT 1))
        LIMIT 1
    ");
    $termStmt->execute([$termParam]);
    $termRow = $termStmt->fetch();
    $resolvedTermId = (int)($termRow['term_id'] ?? $termParam);
    $termLevel = (($termRow['level'] ?? 'tertiary') === 'shs') ? 'shs' : 'tertiary';
    $excludedRoomIds = array_fill_keys(array_map('intval', json_decode((string)($termRow['excluded_rooms'] ?? '[]'), true) ?: []), true);
    $excludedFacultyIds = array_fill_keys(array_map('intval', json_decode((string)($termRow['excluded_faculty'] ?? '[]'), true) ?: []), true);
    if ($termRow) {
        $levelLabel = $termLevel === 'shs' ? 'Senior High School' : 'College';
        $termHeaderText = "{$termRow['term_name']} {$termRow['year_code']} ({$levelLabel})";
    }

    if ($sessionRole === 'faculty') {
        $published = $db->prepare("SELECT schedule_json FROM schedule_publications WHERE term_id = ?");
        $published->execute([$resolvedTermId]);
        $schedules = array_map(function ($c) {
            [$first, $last] = array_pad(explode(' ', (string)($c['faculty_name'] ?? ''), 2), 2, '');
            return $c + ['first_name' => $first, 'last_name' => $last];
        }, json_decode((string)$published->fetchColumn(), true) ?: []);
    } else {
        $stmtSched = $db->prepare("
            SELECT s.room_id, s.faculty_id, c.room_name_number, c.room_type, s.day_of_week, s.start_time, s.end_time, s.subject_code, s.section_name, u.first_name, u.last_name
            FROM schedules s
            JOIN classrooms c ON s.room_id = c.room_id
            JOIN users u ON s.faculty_id = u.user_id
            WHERE s.term_id = ?
            ORDER BY s.day_of_week, s.start_time
        ");
        $stmtSched->execute([$resolvedTermId]);
        $schedules = $stmtSched->fetchAll();
    }

    foreach ($schedules as $sched) {
        $start = substr((string)$sched['start_time'], 0, 5);
        $end = substr((string)$sched['end_time'], 0, 5);
        $faculty = trim("{$sched['first_name']} {$sched['last_name']}");
        $schedText .= "{$sched['room_name_number']}|{$sched['day_of_week']} {$start}-{$end}|{$sched['subject_code']}|{$sched['section_name']}|{$faculty}\n";
    }

    $stmtRooms = $db->query("SELECT room_id, room_name_number, room_type, capacity, floor_level FROM classrooms ORDER BY floor_level, room_name_number");
    $rooms = $stmtRooms->fetchAll();
    $roomById = [];
    $excludedRoomNames = [];
    foreach ($rooms as $r) {
        $rid = (int)$r['room_id'];
        $roomById[$rid] = $r;
        if (isset($excludedRoomIds[$rid])) {
            $excludedRoomNames[] = "{$r['room_name_number']} ({$r['room_type']})";
            continue;
        }
        $roomsText .= "{$r['room_name_number']}|F{$r['floor_level']}|{$r['room_type']}|{$r['capacity']} seats\n";
    }

    // Add full load, certification, room utilization, and section completeness context for schedulers.
    if ($sessionRole !== 'faculty' && $resolvedTermId > 0) {
        $hasTourismLab = (bool)array_filter($rooms, 'scheduleIsTourismLab');

        $secStmt = $db->prepare("SELECT section_code, program, year_level, student_count, shift FROM academic_sections WHERE term_id = ? AND is_included = 1 ORDER BY section_code");
        $secStmt->execute([$resolvedTermId]);
        $sections = $secStmt->fetchAll();
        $secByCode = [];
        foreach ($sections as $sec) {
            $secByCode[strtoupper((string)$sec['section_code'])] = $sec;
        }

        $subjStmt = $db->prepare("
            SELECT t.program, t.year_level, t.subject_code, t.subject_name, t.units, t.lecture_hours, t.lab_hours, t.lab_units, t.subject_type, c.department
            FROM term_subjects t
            LEFT JOIN subject_catalog c ON c.subject_code = UPPER(TRIM(t.subject_code))
            WHERE t.term_id = ? AND t.is_included = 1
        ");
        $subjStmt->execute([$resolvedTermId]);
        $subjMap = [];
        $secReqMinutes = [];
        $secSubjReq = [];
        foreach ($subjStmt->fetchAll() as $sub) {
            $rule = collegeLabRule((string)$sub['program'], (string)$sub['subject_code']);
            if ($rule) {
                $sub['units'] = $rule['lecture'] + $rule['labUnits'];
                $sub['lab_units'] = $rule['labUnits'];
            }
            $k = $sub['program'] . '|' . (int)$sub['year_level'] . '|' . strtoupper(trim((string)$sub['subject_code']));
            $subjMap[$k] = $sub;
        }
        foreach ($sections as $sec) {
            $sCode = strtoupper((string)$sec['section_code']);
            $secReqMinutes[$sCode] = 0;
            foreach ($subjMap as $sub) {
                if ($sub['program'] === $sec['program'] && (int)$sub['year_level'] === (int)$sec['year_level']) {
                    [$lecM, $labM] = scheduleSubjectMinutes($sub);
                    $totM = $lecM + $labM;
                    $secReqMinutes[$sCode] += $totM;
                    $secSubjReq[$sCode][strtoupper(trim((string)$sub['subject_code']))] = $totM;
                }
            }
        }

        $roomMins = [];
        $secGotMins = [];
        $secSubjGot = [];
        $facUnits = [];
        $facPreps = [];
        $prepMap = subjectPrepKeyMap($db);
        $prepLabels = [];
        foreach ($db->query("SELECT subject_title FROM subject_catalog")->fetchAll(PDO::FETCH_COLUMN) as $rawTitle) {
            $clean = preg_replace('/\s+/u', ' ', trim((string)$rawTitle));
            $norm = mb_strtolower($clean);
            if ($norm !== '' && !isset($prepLabels[$norm])) $prepLabels[$norm] = $clean;
        }
        foreach ($schedules as $s) {
            $stMin = (int)substr((string)$s['start_time'], 0, 2) * 60 + (int)substr((string)$s['start_time'], 3, 2);
            $enMin = (int)substr((string)$s['end_time'], 0, 2) * 60 + (int)substr((string)$s['end_time'], 3, 2);
            $dur = max(0, $enMin - $stMin);
            $rName = (string)$s['room_name_number'];
            $roomMins[$rName] = ($roomMins[$rName] ?? 0) + $dur;

            $secKey = strtoupper((string)$s['section_name']);
            $codeKey = strtoupper(trim((string)$s['subject_code']));
            $secGotMins[$secKey] = ($secGotMins[$secKey] ?? 0) + $dur;
            $secSubjGot[$secKey][$codeKey] = ($secSubjGot[$secKey][$codeKey] ?? 0) + $dur;

            $fid = (int)$s['faculty_id'];
            $prepK = subjectPrepKey($codeKey, $prepMap);
            $facPreps[$fid][$prepK] = $prepLabels[$prepK] ?? $codeKey;
            $share = $dur / 60;
            $secMeta = $secByCode[$secKey] ?? null;
            if ($termLevel !== 'shs' && $secMeta) {
                $sub = $subjMap[$secMeta['program'] . '|' . (int)$secMeta['year_level'] . '|' . $codeKey] ?? null;
                if ($sub) {
                    [$lecM, $labM] = scheduleSubjectMinutes($sub);
                    $totU = (float)$sub['units'];
                    $labU = !$labM ? 0.0 : (!$lecM ? $totU : min($totU, max(0.0, (float)($sub['lab_units'] ?? max(1, $totU - round($lecM / 60))))));
                    $roomRow = $roomById[(int)$s['room_id']] ?? ['room_type' => $s['room_type'], 'room_name_number' => $rName];
                    $isLab = $labM > 0 && scheduleRoomIsLab($roomRow, (string)$secMeta['program'], $hasTourismLab, $sub);
                    $compMins = $isLab ? $labM : $lecM;
                    $share = $compMins > 0 ? ($isLab ? $labU : ($totU - $labU)) * $dur / $compMins : 0.0;
                }
            }
            $facUnits[$fid] = ($facUnits[$fid] ?? 0.0) + $share;
        }

        // Room utilization summary (separate Lecture vs Computer Lab vs Specialized Lab)
        $groupTotals = ['Lecture' => [0, 0], 'CompLab' => [0, 0], 'Special' => [0, 0]];
        $unusedRooms = [];
        $roomLines = [];
        foreach ($rooms as $r) {
            $rid = (int)$r['room_id'];
            $isExcluded = isset($excludedRoomIds[$rid]);
            $name = (string)$r['room_name_number'];
            $type = (string)$r['room_type'];
            $hrs = round(($roomMins[$name] ?? 0) / 60, 1);
            if ($isExcluded && $hrs <= 0) continue;
            $pct = (int)round(($hrs / 75) * 100);
            if (!$isExcluded) {
                $bucket = $type === 'CompLab' ? 'CompLab' : ($type === 'Lecture' ? 'Lecture' : 'Special');
                $groupTotals[$bucket][0]++;
                $groupTotals[$bucket][1] += $hrs;
                if ($hrs <= 0) {
                    $unusedRooms[] = "{$name} ({$type})";
                }
            }
            $status = $isExcluded
                ? 'Excluded in Step 6 (existing bookings only)'
                : ($hrs <= 0 ? 'Unused' : ($hrs < 48 ? 'Below 48h' : ($hrs <= 60 ? 'On target' : 'Over 60h')));
            $roomLines[] = "{$name}|{$type}|F{$r['floor_level']}|{$hrs}/75h ({$pct}%)|{$status}";
        }
        $catLine = [];
        foreach (['Lecture' => 'Lecture Rooms', 'CompLab' => 'Computer Labs', 'Special' => 'Specialized Labs'] as $k => $lbl) {
            [$cnt, $hrsSum] = $groupTotals[$k];
            if ($cnt > 0) {
                $avgPct = (int)round(($hrsSum / ($cnt * 75)) * 100);
                $catLine[] = "{$lbl}: {$cnt} rooms, " . round($hrsSum, 1) . "/" . ($cnt * 75) . "h ({$avgPct}%)";
            }
        }
        $roomSummaryText = implode(" | ", $catLine) . "\n"
            . "Unused included rooms (" . count($unusedRooms) . "): " . ($unusedRooms ? implode(', ', $unusedRooms) : 'None') . "\n"
            . ($excludedRoomNames ? "Excluded rooms (unchecked in Step 6, do not suggest for new classes): " . implode(', ', $excludedRoomNames) . "\n" : '')
            . implode("\n", $roomLines);

        // Faculty loads, preps, and certificates
        $certRows = $db->query("
            SELECT fc.user_id, c.cert_name
            FROM faculty_certificates fc
            JOIN fcc_certificates c ON c.cert_id = fc.cert_id
            ORDER BY c.cert_name
        ")->fetchAll();
        $certsByUser = [];
        foreach ($certRows as $cr) {
            $certsByUser[(int)$cr['user_id']][] = (string)$cr['cert_name'];
        }
        $facRows = $db->query("
            SELECT user_id, TRIM(CONCAT(first_name, ' ', last_name)) AS name, employment_status,
                   subject_role, min_load, max_load, teaching_level, available_days, available_shifts
            FROM users
            WHERE role IN ('faculty', 'program-head')
            ORDER BY CASE WHEN employment_status = 'Full-time' THEN 0 ELSE 1 END, subject_role, name
        ")->fetchAll();
        $facLines = [];
        $excludedFacNames = [];
        foreach ($facRows as $f) {
            $lvl = ($f['teaching_level'] ?: 'tertiary');
            if ($lvl !== 'mixed' && $lvl !== $termLevel) continue;
            $fid = (int)$f['user_id'];
            $isExcluded = isset($excludedFacultyIds[$fid]);
            $isPtfl = $f['employment_status'] === 'Full-time';
            $u = round($facUnits[$fid] ?? 0.0, 1);
            if ($isExcluded) {
                $excludedFacNames[] = "{$f['name']} (" . ($isPtfl ? 'PTFL' : 'PT') . ")";
                if ($u <= 0) continue;
            }
            $minL = $isPtfl ? max($termLevel === 'shs' ? 30 : 24, (int)($f['min_load'] ?? 24)) : (int)($f['min_load'] ?? 0);
            $maxL = $isPtfl ? min(39, (int)($f['max_load'] ?? 39)) : (int)($f['max_load'] ?? 24);
            $preps = count($facPreps[$fid] ?? []);
            $prepCodes = $preps ? implode(', ', array_values($facPreps[$fid])) : 'none';
            $certs = implode(', ', $certsByUser[$fid] ?? []) ?: 'No cert';
            $flag = $isExcluded
                ? 'EXCLUDED IN STEP 6'
                : ($u <= 0 ? 'IDLE' : ($isPtfl && $u < $minL - 0.01 ? 'UNDER MIN' : ($u > $maxL + 0.01 ? 'OVER MAX' : 'OK')));
            $tag = $isPtfl ? "PTFL|{$preps}/4 preps" : "PT|{$preps} preps";
            $facLines[] = "{$f['name']}|{$tag}|{$f['subject_role']}|{$u}/{$minL}-{$maxL}u ({$flag})|Courses: {$prepCodes}|Certs: {$certs}";
        }
        $facultySummaryText = ($excludedFacNames
            ? "Excluded teachers (unchecked in Step 6, do not suggest assigning new classes or flag as idle/underloaded): " . implode(', ', $excludedFacNames) . "\n"
            : '') . implode("\n", $facLines);

        // Section completeness summary
        $missingLines = [];
        $completeCount = 0;
        foreach ($sections as $sec) {
            $sCode = strtoupper((string)$sec['section_code']);
            $reqM = $secReqMinutes[$sCode] ?? 0;
            $gotM = $secGotMins[$sCode] ?? 0;
            $missingParts = [];
            foreach ($secSubjReq[$sCode] ?? [] as $subCode => $needM) {
                $haveM = $secSubjGot[$sCode][$subCode] ?? 0;
                if ($needM - $haveM > 1) {
                    $missingParts[] = $subCode . ' (' . round(($needM - $haveM) / 60, 1) . 'h)';
                }
            }
            if (!$missingParts && $reqM > 0) {
                $completeCount++;
            } else {
                $missingLines[] = "{$sec['section_code']} ({$sec['program']} Yr {$sec['year_level']}, {$sec['shift']}): "
                    . round($gotM / 60, 1) . "/" . round($reqM / 60, 1) . "h — Missing: "
                    . ($missingParts ? implode(', ', $missingParts) : 'No subjects loaded');
            }
        }
        $totalSecs = count($sections);
        $sectionSummaryText = "Complete sections: {$completeCount}/{$totalSecs}."
            . ($missingLines ? "\nIncomplete sections:\n" . implode("\n", $missingLines) : " All sections are 100% scheduled (0 missing hours).");
    }
} catch (\Throwable $dbErr) {
    error_log('gemini_suggestions DB load failed: ' . $dbErr->getMessage());
}

$extraContext = "";
if ($termHeaderText !== '') {
    $extraContext .= "\nACTIVE TERM: {$termHeaderText}\n";
}
if ($sectionSummaryText !== '') {
    $extraContext .= "\nSECTION COMPLETENESS:\n{$sectionSummaryText}\n";
}
if ($roomSummaryText !== '') {
    $extraContext .= "\nROOM UTILIZATION SUMMARY (75 operating hrs/week, target 48-60h):\n{$roomSummaryText}\n";
}
if ($facultySummaryText !== '') {
    $extraContext .= "\nFACULTY LOADS, PREPS & FCC CERTIFICATES:\n{$facultySummaryText}\n";
}

$systemGuardrail = "You are the STI College Classroom & Schedule AI Optimization Assistant for STI College Marikina.

STI SCHEDULING POLICIES:
- Operating hours: Mon-Sat, 06:30-19:00 (12.5 hrs/day, 75 hrs/week per room; target 48-60 hrs/week).
- Prioritize compact section schedules with minimal idle gaps; max 6 continuous class hours before a 1-hour break.
- College meetings pair on Mon/Thu, Tue/Fri, or Wed/Sat with equal session lengths (GE 3h = 2x1.5h; IT/CS lab = 2h lec as 2x1h + 3h lab as 2x1.5h; 1h courses = 1x1h).
- Prioritize PTFL (Full-time) teachers (24-39 units, max 4 different courses/preparations) before assigning load to PT (Part-time) teachers.
- Evaluate Lecture Room utilization separately from Computer Laboratory utilization.
- Prefer packing rooms continuously (back-to-back) and keeping surplus rooms completely unused (0h) when possible.
- Respect Step 6 term exclusions: never recommend excluded rooms or excluded teachers for new classes, and do not flag excluded teachers as idle or underloaded.
{$extraContext}
CAMPUS ROOMS (Room|Floor|Type|Capacity):
" . (!empty($roomsText) ? $roomsText : "Lecture Rooms, Computer Labs, Kitchen Lab, Bar Lab, Tourism Lab.") . "

CURRENT SCHEDULES (Room|Day Start-End|Subject|Section|Faculty):
" . (!empty($schedText) ? $schedText : "No scheduled classes loaded for this term.") . "

STRICT DOMAIN GUARDRAILS:
1. You are an expert AI dedicated EXCLUSIVELY to STI College classroom scheduling, room space utilization, faculty timetable assignments, conflict detection, and academic scheduling logistics.
2. You MUST REFUSE to answer any queries or topics unrelated to STI scheduling, room usage, timetables, faculty loads, or campus spaces (for example, general chat, coding, recipes, personal advice, weather, sports, general knowledge, etc.).
3. If an inquiry is NOT strictly about STI scheduling or classroom operations, reply ONLY with:
'I am an assistant dedicated solely to STI College classroom scheduling, room allocation, and space optimization. I cannot answer questions on unrelated topics. Please ask a question related to class schedules, room availability, faculty teaching loads, or campus space utilization.'
4. Ground every number, room name, section, and teacher strictly in the live data provided above. Do not invent rooms, courses, or teachers.
5. Format your response cleanly with bold key points, bullet lists, and clear headers using markdown. Be concise, direct, and actionable.";

$userPrompt = "";
if ($action === 'executive_summary') {
    $userPrompt = "Write a concise pre-publish executive summary for the Academic Head covering: (1) section completeness and any missing hours, (2) PTFL vs. PT teaching load status (highlight any PTFL below 24 units or at 4 preps), (3) Lecture Room vs. Computer Lab utilization and unused rooms, and (4) the top 3 concrete actions to review before publishing.";
} elseif ($action === 'faculty_loads') {
    $userPrompt = "Audit faculty teaching loads using the live data. List PTFL teachers below 24 units (noting their current prep count and FCC certificates), check if any PT teachers hold courses that underloaded PTFL teachers are certified to take within the 4-prep cap, and suggest specific, actionable load adjustments.";
} elseif ($action === 'room_usage') {
    $userPrompt = "Analyze room utilization separately for Lecture Rooms, Computer Labs, and Specialized Labs. Highlight rooms on target (48-60h), lightly-used rooms below 48h that could be packed into busier rooms to keep usage continuous, unused rooms (0h), and peak busy hours.";
} elseif ($action === 'bottlenecks') {
    $userPrompt = "Identify scheduling bottlenecks in this term: any incomplete sections or missing hours, scarce facilities (such as Computer Labs or Kitchen/Bar/Tourism labs), PTFL teachers hitting the 4-prep cap, and specific steps to resolve each bottleneck.";
} elseif ($action === 'custom_query' || !empty($userQuestion)) {
    $userPrompt = "User question about the STI schedule system:\n" . $userQuestion;
} else {
    $userPrompt = "Perform a comprehensive space & schedule optimization audit. Provide 3-5 high-impact, actionable recommendations regarding room utilization, peak bottlenecks, section completeness, and PTFL vs. PT faculty load distribution.";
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
[$response, $httpCode, $curlError] = requestGemini($postData, $apiKey);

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
