<?php
// any unexpected failure still returns JSON the app can show, with details kept in the log
set_exception_handler(function (Throwable $e): void {
    error_log('Unhandled error: ' . $e->getMessage());
    // a wrong value type, such as a list where text belongs, is bad input rather than a server fault
    $badInput = $e instanceof TypeError;
    if (!headers_sent()) {
        http_response_code($badInput ? 400 : 500);
        header('Content-Type: application/json');
    }
    echo json_encode(['success' => false, 'message' => $badInput ? 'One of the values entered is not valid.' : 'A server error occurred. Please check your entry and try again.']);
});

require_once __DIR__ . '/activity.php';

// the three roles as people see them (the same names as ROLE_NAMES in assets/js/core/state.js). saved values never change.
const ROLE_NAMES = ['admin' => 'Academic Head/Admin', 'program-head' => 'Program Head/Assistant Principal', 'faculty' => 'Faculty'];
function roleName(string $role): string {
    return ROLE_NAMES[$role] ?? ROLE_NAMES['faculty'];
}

// STI's programs. college programs use years 1-4 (HRS is a 2-year program); SHS strands use grades 11-12.
const TERTIARY_PROGRAMS = ['BSCS', 'BSIT', 'BSTM', 'HRS'];
const SHS_STRANDS = ['HTCUA', 'HTTO', 'ASSH', 'B&E', 'ICT-SCPT'];
const VALID_PROGRAMS = [...TERTIARY_PROGRAMS, ...SHS_STRANDS];
// programs shorter than their level's usual years
const PROGRAM_YEARS = ['HRS' => [1, 2]];
const SCHOOL_LEVELS = ['tertiary', 'shs'];
const TEACHING_LEVELS = ['tertiary', 'shs', 'mixed'];
// the school day: classes run from 6:30 AM to 7:00 PM at the latest (the browser checks the same in schedule/rules.js)
const SCHOOL_DAY_START = '06:30:00';
const SCHOOL_DAY_END = '19:00:00';
// each section shift is 8.5 hours: AM 6:30 AM-3:00 PM, midshift 8:30 AM-5:00 PM, PM 10:30 AM-7:00 PM
const SHIFT_WINDOWS = [
    'AM' => ['06:30:00', '15:00:00'],
    'MIDSHIFT' => ['08:30:00', '17:00:00'],
    'PM' => ['10:30:00', '19:00:00'],
];

function rejectInput(string $message): void {
    jsonResponse(['success' => false, 'message' => $message], 400);
}

// letters (including accents), spaces and . ' - only, so titles like "Prof." still pass.
function requireValidName(string $label, string $value): void {
    if (!preg_match("/^\p{L}[\p{L}\p{M} .'\-]*$/u", $value)) {
        rejectInput("{$label} can only contain letters, spaces, periods, apostrophes and hyphens.");
    }
}

function requireValidCode(string $label, string $value): void {
    if (!preg_match('/^[A-Za-z0-9][A-Za-z0-9 \-]*$/', $value)) {
        rejectInput("{$label} can only contain letters, numbers, spaces and hyphens.");
    }
}

// for titles and labels, which may use ordinary punctuation but must contain a letter.
function requireValidText(string $label, string $value): void {
    if (!preg_match("/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,:;&\/()'+#\-]*$/u", $value) || !preg_match('/\p{L}/u', $value)) {
        rejectInput("{$label} must contain a letter and only ordinary punctuation.");
    }
}

function requireIntInRange(string $label, $value, int $min, int $max): int {
    $number = filter_var($value, FILTER_VALIDATE_INT, ['options' => ['min_range' => $min, 'max_range' => $max]]);
    if ($number === false) {
        rejectInput("{$label} must be a whole number from {$min} to {$max}.");
    }
    return $number;
}

function requireValidHours(string $label, $value): float {
    if (!is_numeric($value) || $value < 0 || $value > 6 || fmod((float)$value * 2, 1) != 0) {
        rejectInput("{$label} must be from 0 to 6, in steps of 0.5.");
    }
    return (float)$value;
}

function requireValidProgram($program): void {
    if (!in_array($program, VALID_PROGRAMS, true)) {
        rejectInput('Please choose a valid program.');
    }
}

// year 1-4 for college, grade 11-12 for senior high school.
function requireValidYearLevel($value): int {
    $year = filter_var($value, FILTER_VALIDATE_INT);
    if ($year === false || !in_array($year, [1, 2, 3, 4, 11, 12], true)) {
        rejectInput('Year level must be Year 1 to 4, or Grade 11 or 12.');
    }
    return $year;
}

// a term's own name, such as "1st Sem" or "3rd Term".
function requireValidTermName($name): string {
    $name = preg_replace('/\s+/', ' ', trim((string)$name));
    if ($name === '' || mb_strlen($name) > 30 || !preg_match('/^[\p{L}\p{N}][\p{L}\p{N} .\'\-]*$/u', $name)) {
        rejectInput('Term name must be 1 to 30 letters, numbers, spaces, periods, apostrophes or hyphens.');
    }
    return $name;
}

function requireValidSchoolYear(string $code): void {
    if (!preg_match('/^AY (20\d{2})-(20\d{2})$/', $code, $m) || (int)$m[2] !== (int)$m[1] + 1) {
        rejectInput('School year must look like AY 2026-2027, and the second year must follow the first.');
    }
}

// times must be HH:MM:SS, in order, and inside the school day.
function isValidClassTime(string $start, string $end): bool {
    $format = '/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/';
    return preg_match($format, $start) && preg_match($format, $end) && $start < $end
        && $start >= SCHOOL_DAY_START && $end <= SCHOOL_DAY_END;
}

// an availability entry is a time range such as "13:00-17:00", or a shift name (AM, MIDSHIFT, PM) saved before
// ranges existed. returns [start, end] as HH:MM:SS, or null when the entry is neither.
function availabilityWindow($entry): ?array {
    if (!is_string($entry)) {
        return null;
    }
    if (isset(SHIFT_WINDOWS[$entry])) {
        return SHIFT_WINDOWS[$entry];
    }
    if (preg_match('/^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/', $entry, $m)) {
        return ["{$m[1]}:{$m[2]}:00", "{$m[3]}:{$m[4]}:00"];
    }
    return null;
}

// the school's default loads in units (faculty profiles > default loads), or the built-in ones
function loadDefaultLoads(PDO $db): array {
    $loads = ['Full-time' => ['min' => 24, 'max' => 30], 'Part-time' => ['min' => 15, 'max' => 24]];
    try {
        $find = $db->prepare("SELECT setting_value FROM app_settings WHERE setting_key = 'default_loads'");
        $find->execute();
        $saved = json_decode((string)$find->fetchColumn(), true);
        foreach (['Full-time', 'Part-time'] as $status) {
            if (isset($saved[$status]['min'], $saved[$status]['max'])) $loads[$status] = ['min' => (int)$saved[$status]['min'], 'max' => (int)$saved[$status]['max']];
        }
    } catch (\Throwable $e) {
        // before the settings table exists the built-in defaults apply
    }
    return $loads;
}

// an empty department list means the shared data isn't set up yet, so there is nothing to check against.
function requireKnownDepartment(PDO $db, string $department, array $alsoAllowed = []): void {
    if (in_array($department, $alsoAllowed, true)) {
        return;
    }
    try {
        $total = (int)$db->query("SELECT COUNT(*) FROM departments")->fetchColumn();
        $find = $db->prepare("SELECT COUNT(*) FROM departments WHERE department_name = ?");
        $find->execute([$department]);
    } catch (PDOException $e) {
        return;
    }
    if ($total > 0 && !(int)$find->fetchColumn()) {
        rejectInput('Please choose a department from the list.');
    }
}

// stops the request with a clear message if a field is too long for its column.
function requireFieldLengths(array $fields): void {
    foreach ($fields as $label => [$value, $max]) {
        if (mb_strlen((string)$value) > $max) {
            jsonResponse(['success' => false, 'message' => "{$label} must be {$max} characters or fewer."], 400);
        }
    }
}

function isValidDate($date): bool {
    if (!is_string($date)) {
        return false;
    }
    $parsed = DateTime::createFromFormat('Y-m-d', $date);
    return $parsed !== false && $parsed->format('Y-m-d') === $date;
}

// returns an error message, or null if the new password is acceptable.
function passwordProblem(string $password): ?string {
    if (strlen($password) < 8) {
        return 'Password must be at least 8 characters.';
    }
    if (strlen($password) > 72) {
        return 'Password must be 72 characters or fewer.';
    }
    if (strcasecmp($password, 'password') === 0) {
        return 'Please choose a less common password.';
    }
    if (!preg_match('/[A-Za-z]/', $password) || !preg_match('/\d/', $password)) {
        return 'Password must include at least one letter and one number.';
    }
    return null;
}

function generateCSRF(): string {
    if (empty($_SESSION['csrf_token'])) {
        $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
    }
    return $_SESSION['csrf_token'];
}

function validateCSRF(): bool {
    $token = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($_POST['csrf_token'] ?? null);
    if (!$token) {
        $input = json_decode(file_get_contents('php://input'), true);
        $token = $input['csrf_token'] ?? null;
    }
    $expected = $_SESSION['csrf_token'] ?? '';
    return is_string($token) && $token !== '' && $expected !== '' && hash_equals($expected, $token);
}

function requireCSRF(): void {
    if (!validateCSRF()) {
        jsonResponse(['success' => false, 'code' => 'CSRF_INVALID', 'message' => 'Your session token is invalid. Please refresh the page and try again.'], 403);
    }
}

// sends the json answer and ends the request; a successful change is written to the activity log first
function jsonResponse(array $data, int $code = 200): never {
    // a change that succeeded goes into the activity log
    if ($code < 400 && !empty($data['success'])) {
        recordPendingActivity();
    }
    http_response_code($code);
    header('Content-Type: application/json');
    echo json_encode($data);
    exit;
}

// the FCC certificates with their areas and chosen subjects (works before the subjects_json column is added).
function loadCertificateRows(PDO $db): array {
    try {
        return $db->query("SELECT cert_id, cert_name, areas_json, subjects_json FROM fcc_certificates ORDER BY cert_name")->fetchAll();
    } catch (\Throwable $e) {
        // a database not yet upgraded has no subjects_json: every certificate covers its whole areas
        return array_map(fn($r) => $r + ['subjects_json' => '[]'], $db->query("SELECT cert_id, cert_name, areas_json FROM fcc_certificates ORDER BY cert_name")->fetchAll());
    }
}

// [user_id][SUBJECT CODE] => true for what each teacher may teach: the catalog subjects in the areas (departments)
// of their FCC certificates; a certificate with chosen subjects covers only those of them that are in its areas.
// $override tests a change before it is saved:
// 'userCerts' => [user_id => cert ids], 'certAreas' => [cert_id => areas, or null when deleted],
// 'certSubjects' => [cert_id => subject codes, empty for every subject in its areas],
// 'catalogArea' => [code => area, or null when removed]
function loadQualifications(PDO $db, array $override = []): array {
    $map = [];
    try {
        $certAreas = [];
        $certSubjects = [];
        foreach (loadCertificateRows($db) as $cert) {
            $certAreas[(int)$cert['cert_id']] = json_decode((string)$cert['areas_json'], true) ?: [];
            $certSubjects[(int)$cert['cert_id']] = array_map('strtoupper', json_decode((string)$cert['subjects_json'], true) ?: []);
        }
        foreach ($override['certAreas'] ?? [] as $certId => $areas) {
            if ($areas === null) unset($certAreas[(int)$certId]);
            else $certAreas[(int)$certId] = $areas;
        }
        foreach ($override['certSubjects'] ?? [] as $certId => $codes) {
            $certSubjects[(int)$certId] = array_map('strtoupper', (array)$codes);
        }
        $userCerts = [];
        foreach ($db->query("SELECT user_id, cert_id FROM faculty_certificates")->fetchAll() as $row) {
            $userCerts[(int)$row['user_id']][] = (int)$row['cert_id'];
        }
        foreach ($override['userCerts'] ?? [] as $userId => $ids) {
            $userCerts[(int)$userId] = array_map('intval', $ids);
        }
        $areaOfCode = [];
        foreach ($db->query("SELECT UPPER(subject_code) AS code, department FROM subject_catalog")->fetchAll() as $subject) {
            $areaOfCode[$subject['code']] = $subject['department'];
        }
        foreach ($override['catalogArea'] ?? [] as $code => $area) {
            if ($area === null) unset($areaOfCode[strtoupper($code)]);
            else $areaOfCode[strtoupper($code)] = $area;
        }
        $codesByArea = [];
        foreach ($areaOfCode as $code => $area) {
            $codesByArea[$area][] = $code;
        }
        foreach ($userCerts as $userId => $ids) {
            foreach ($ids as $certId) {
                $chosen = $certSubjects[$certId] ?? [];
                foreach ($certAreas[$certId] ?? [] as $area) {
                    foreach ($codesByArea[$area] ?? [] as $code) {
                        if (!$chosen || in_array($code, $chosen, true)) $map[$userId][$code] = true;
                    }
                }
            }
        }
    } catch (\Throwable $e) {
        // before the certificate tables exist, no one is qualified yet
    }
    return $map;
}

// the active term and the terms running alongside it (their dates overlap), such as college 1st sem and SHS 1st term.
const CURRENT_TERMS_SQL = "(t.is_active = 1 OR EXISTS (SELECT 1 FROM school_terms a WHERE a.is_active = 1 AND t.start_date <= a.end_date AND t.end_date >= a.start_date))";

// current classes (active term and terms running alongside it) whose teacher would no longer be qualified after the change.
function classesLosingQualification(PDO $db, array $override): array {
    $before = loadQualifications($db);
    $after = loadQualifications($db, $override);
    $rows = $db->query("SELECT s.schedule_id, s.term_id, s.faculty_id, UPPER(s.subject_code) AS code FROM schedules s JOIN school_terms t ON s.term_id = t.term_id WHERE " . CURRENT_TERMS_SQL)->fetchAll();
    return array_values(array_filter($rows, fn($r) => !empty($before[(int)$r['faculty_id']][$r['code']]) && empty($after[(int)$r['faculty_id']][$r['code']])));
}

function lostClassCodes(array $rows): string {
    return implode(', ', array_unique(array_column($rows, 'code')));
}

// times are HH:MM:SS. available hours that touch or overlap count as one continuous window.
function isWithinAvailability(array $availability, string $day, string $start, string $end): bool {
    if (!in_array($day, $availability['days'], true)) {
        return false;
    }
    $windows = array_values(array_filter(array_map('availabilityWindow', $availability['shifts'])));
    usort($windows, fn($a, $b) => strcmp($a[0], $b[0]));
    $from = null;
    $to = null;
    foreach ($windows as [$windowStart, $windowEnd]) {
        if ($from !== null && $windowStart > $to) {
            if ($start >= $from && $end <= $to) {
                return true;
            }
            $from = null;
        }
        if ($from === null) {
            $from = $windowStart;
            $to = $windowEnd;
        } else {
            $to = max($to, $windowEnd);
        }
    }
    return $from !== null && $start >= $from && $end <= $to;
}

// a teacher's units now, the way the schedule counts them: each class carries its share of the subject's units
// (SHS: 1 unit per teaching hour), and of the current terms the busiest one of each level counts.
function teacherUnitsNow(PDO $db, int $userId): float {
    try {
        $find = $db->prepare("SELECT s.term_id, s.start_time, s.end_time, t.level, ts.units, ts.lecture_hours, ts.lab_hours
            FROM schedules s JOIN school_terms t ON s.term_id = t.term_id
            LEFT JOIN academic_sections a ON a.term_id = s.term_id AND UPPER(a.section_code) = UPPER(s.section_name)
            LEFT JOIN term_subjects ts ON ts.term_id = s.term_id AND ts.program = a.program AND ts.year_level = a.year_level AND UPPER(ts.subject_code) = UPPER(s.subject_code)
            WHERE s.faculty_id = ? AND " . CURRENT_TERMS_SQL);
        $find->execute([$userId]);
        $byTerm = [];
        $levelOf = [];
        foreach ($find->fetchAll() as $r) {
            $minutes = (strtotime($r['end_time']) - strtotime($r['start_time'])) / 60;
            $weeklyHours = (float)$r['lecture_hours'] + (float)$r['lab_hours'];
            $isShs = ($r['level'] ?? '') === 'shs';
            $total = $r['units'] === null ? null : ($isShs && $weeklyHours > 0 ? $weeklyHours : (float)$r['units']);
            $totalMinutes = ($weeklyHours > 0 ? $weeklyHours : (float)$r['units']) * 60;
            $share = $total !== null && $totalMinutes > 0 ? $total * $minutes / $totalMinutes : $minutes / 60;
            $term = (int)$r['term_id'];
            $byTerm[$term] = ($byTerm[$term] ?? 0) + $share;
            $levelOf[$term] = $isShs ? 'shs' : 'tertiary';
        }
        $busiest = [];
        foreach ($byTerm as $term => $units) {
            $busiest[$levelOf[$term]] = max($busiest[$levelOf[$term]] ?? 0, $units);
        }
        return array_sum($busiest);
    } catch (\Throwable $e) {
        error_log('teacherUnitsNow: ' . $e->getMessage());
        return 0.0;
    }
}

// 'shs' or 'tertiary', from the term itself. terms saved before levels existed are college terms.
function termSchoolLevel(PDO $db, int $termId): string {
    try {
        $find = $db->prepare("SELECT level FROM school_terms WHERE term_id = ?");
        $find->execute([$termId]);
        return $find->fetchColumn() === 'shs' ? 'shs' : 'tertiary';
    } catch (\Throwable $e) {
        return 'tertiary';
    }
}
