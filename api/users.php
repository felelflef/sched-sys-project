<?php
require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../includes/auth.php';
require_once __DIR__ . '/../includes/functions.php';
require_once __DIR__ . '/../includes/mailer.php';
header('Content-Type: application/json');
requireLogin();
$db = getDB();

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    requireAnyRole(['admin', 'program-head']);
    // Whether new accounts can be emailed their sign-in details (MAIL_* settings in .env)
    if (($_GET['action'] ?? '') === 'mail_status') {
        jsonResponse(['success' => true, 'data' => ['configured' => mailConfigured()]]);
    }
    try {
        $stmt = $db->query("SELECT user_id, first_name, last_name, email, role, subject_role, created_at FROM users ORDER BY user_id ASC");
        $users = $stmt->fetchAll();
        jsonResponse(['success' => true, 'data' => $users]);
    } catch (PDOException $e) {
        error_log('users.php: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'A server error occurred. Please try again later.'], 500);
    }
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    jsonResponse(['success' => false, 'message' => 'Invalid request method'], 405);
}

requireAnyRole(['admin', 'program-head']);
requireCSRF();

$input = json_decode(file_get_contents('php://input'), true);
if (!$input || !isset($input['action'])) {
    jsonResponse(['success' => false, 'message' => 'Missing action parameter'], 400);
}

$action = $input['action'];

// User Management is for the System Administrator. A Program Head may only update a teacher's
// name and department from Faculty Profiles, and never a System Administrator's account.
if (($_SESSION['role'] ?? '') !== 'admin') {
    $target = $db->prepare("SELECT role FROM users WHERE email = ?");
    $target->execute([trim((string)($input['email'] ?? ''))]);
    if ($action !== 'edit_user' || !in_array($target->fetchColumn(), ['faculty', 'program-head'], true)) {
        jsonResponse(['success' => false, 'message' => 'Only the Head/Admin can manage user accounts.'], 403);
    }
}
expectActivity($db, 'users', (string)$action, $input);

/**
 * Checks one imported faculty row and returns its cleaned values, its problems (row can't be saved) and its
 * warnings (row can be saved, but have a look). $lists holds the departments and FCC certificates by lowercase name.
 * $current is the existing account when the row's email already has one: then a blank cell keeps what the account
 * has now, and only the filled cells change it.
 */
function checkImportRow(array $row, array $lists, array $defaultLoads, ?array $current = null): array {
    $text = fn(string $key) => trim(preg_replace('/\s+/u', ' ', (string)($row[$key] ?? '')));
    $keep = fn(string $key) => $current !== null && $text($key) === '';
    $errors = [];
    $warnings = [];
    $first = $keep('first_name') ? $current['first_name'] : $text('first_name');
    $last = $keep('last_name') ? $current['last_name'] : $text('last_name');
    $email = strtolower($text('email'));
    foreach (['First name' => $first, 'Last name' => $last, 'Email' => $email] as $label => $value) {
        if ($value === '') $errors[] = "{$label} is missing";
    }
    if (!$keep('first_name') && $first !== '' && (mb_strlen($first) > 50 || !preg_match("/^\p{L}[\p{L}\p{M} .'\-]*$/u", $first))) $errors[] = 'First name can only have letters, spaces, periods, apostrophes and hyphens (50 at most)';
    if (!$keep('last_name') && $last !== '' && (mb_strlen($last) > 50 || !preg_match("/^\p{L}[\p{L}\p{M} .'\-]*$/u", $last))) $errors[] = 'Last name can only have letters, spaces, periods, apostrophes and hyphens (50 at most)';
    if ($email !== '' && (mb_strlen($email) > 100 || !filter_var($email, FILTER_VALIDATE_EMAIL) || !preg_match('/^[a-z0-9._-]+@sti\.edu$/', $email))) $errors[] = 'Email must be an @sti.edu address';

    $deptIn = $text('department');
    if ($keep('department')) {
        $department = $current['subject_role'];
    } else {
        $department = $lists['departments'][mb_strtolower($deptIn)] ?? null;
        if ($deptIn === '') $errors[] = 'Department is missing';
        elseif ($department === null) $errors[] = "Department \"{$deptIn}\" isn't in the list";
    }

    $roleIn = strtolower($text('role'));
    $role = $keep('role') ? $current['role'] : match (true) {
        $roleIn === '' || in_array($roleIn, ['faculty', 'professor', 'faculty / professor', 'teacher'], true) => 'faculty',
        in_array($roleIn, ['program head', 'program-head', 'programhead', 'program head/assistant principal', 'program head / assistant principal', 'assistant principal'], true) => 'program-head',
        default => null,
    };
    if ($role === null) $errors[] = 'Role must be Faculty or Program Head/Assistant Principal';

    $statusIn = strtolower(str_replace(['-', '_'], ' ', $text('employment_status')));
    $status = $keep('employment_status') ? $current['employment_status'] : match (true) {
        $statusIn === '' || in_array($statusIn, ['full time', 'fulltime', 'ft'], true) => 'Full-time',
        in_array($statusIn, ['part time', 'parttime', 'pt'], true) => 'Part-time',
        default => null,
    };
    if ($status === null) $errors[] = 'Employment status must be Full-time or Part-time';

    // A part-time teacher whose days and hours are all left blank keeps the ones saved
    $keepHours = $current !== null && $status === 'Part-time' && $current['employment_status'] === 'Part-time'
        && $text('available_days') === '' && $text('available_from') === '' && $text('available_to') === '';

    // Available days: Mon to Sat, written short or in full, separated by commas, slashes, semicolons or spaces
    $days = [];
    foreach (preg_split('/[\s,;\/]+/', $text('available_days'), -1, PREG_SPLIT_NO_EMPTY) as $token) {
        $short = ucfirst(strtolower(substr($token, 0, 3)));
        if (in_array($short, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], true)) {
            if (!in_array($short, $days, true)) $days[] = $short;
        } else {
            $errors[] = "\"{$token}\" isn't a school day (Mon to Sat)";
        }
    }
    $days = array_values(array_intersect(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], $days));
    // Available hours: 1:00 PM, 1 PM, 13:00 or 1300
    $toTime = function (string $value): ?string {
        if (!preg_match('/^(\d{1,2})(?::?(\d{2}))?\s*([ap]\.?m\.?)?$/i', trim($value), $m)) return null;
        $h = (int)$m[1];
        $min = isset($m[2]) && $m[2] !== '' ? (int)$m[2] : 0;
        $ampm = strtolower(str_replace('.', '', $m[3] ?? ''));
        if ($ampm !== '') {
            if ($h < 1 || $h > 12) return null;
            $h = $h % 12 + ($ampm === 'pm' ? 12 : 0);
        }
        return $h <= 23 && $min <= 59 ? sprintf('%02d:%02d', $h, $min) : null;
    };
    $fromIn = $text('available_from');
    $toIn = $text('available_to');
    $from = $fromIn === '' ? null : $toTime($fromIn);
    $to = $toIn === '' ? null : $toTime($toIn);
    if ($fromIn !== '' && $from === null) $errors[] = "Available From \"{$fromIn}\" isn't a time";
    if ($toIn !== '' && $to === null) $errors[] = "Available To \"{$toIn}\" isn't a time";
    $shifts = [];
    if ($keepHours) {
        $days = array_values(array_filter(explode(',', (string)$current['available_days'])));
        $shifts = array_values(array_filter(explode(',', (string)$current['available_shifts'])));
    } elseif ($status === 'Part-time') {
        if (!$days || $fromIn === '' || $toIn === '') {
            $errors[] = 'A part-time teacher needs available days, Available From and Available To';
        } elseif ($from !== null && $to !== null) {
            $window = availabilityWindow("{$from}-{$to}");
            if ($window === null || $window[0] < SCHOOL_DAY_START || $window[1] > SCHOOL_DAY_END || strtotime("1970-01-01 {$window[1]}") - strtotime("1970-01-01 {$window[0]}") < 3600) {
                $errors[] = 'Available hours must be between 7:00 AM and 8:30 PM and at least 1 hour long';
            } else {
                $shifts = ["{$from}-{$to}"];
            }
        }
    } elseif ($status === 'Full-time' && ($days || $fromIn !== '' || $toIn !== '')) {
        $warnings[] = 'Full-time teachers are available all week, so the days and hours were ignored';
        $days = [];
    }

    // Loads in units; blank uses the school's default loads for the status. An existing account keeps its own loads
    // unless its employment status changes. Its blank minimum load (the school default) stays blank.
    $loads = $defaultLoads[$status ?? 'Full-time'];
    $max = $loads['max'];
    $min = $loads['min'];
    $sameStatus = $current !== null && $current['employment_status'] === $status;
    if ($sameStatus) {
        $max = (int)$current['max_load'];
        if ($current['min_load'] !== null) $min = (int)$current['min_load'];
    }
    $minStaysDefault = $sameStatus && $current['min_load'] === null && $text('min_load') === '';
    foreach (['max' => 'max_load', 'min' => 'min_load'] as $which => $key) {
        $value = $text($key);
        if ($value === '') continue;
        if (!preg_match('/^\d{1,2}$/', $value)) { $errors[] = ($which === 'max' ? 'Max' : 'Min') . " load \"{$value}\" isn't a whole number"; continue; }
        if ($which === 'max') $max = (int)$value; else $min = (int)$value;
    }
    if ($max < 3 || $max > 40) $errors[] = 'Max load must be 3 to 40 units';
    if ($min < 0 || $min > 40) $errors[] = 'Min load must be 0 to 40 units';
    if ($min > $max) $errors[] = "Min load ({$min}) can't be more than max load ({$max})";

    $levelIn = strtolower($text('teaches'));
    $level = $keep('teaches') ? ($current['teaching_level'] ?: 'tertiary') : match (true) {
        $levelIn === '' || in_array($levelIn, ['college', 'tertiary'], true) => 'tertiary',
        in_array($levelIn, ['shs', 'senior high', 'senior high school'], true) => 'shs',
        in_array($levelIn, ['both', 'mixed', 'college and shs', 'shs and college'], true) => 'mixed',
        default => null,
    };
    if ($level === null) $errors[] = 'Teaches must be College, SHS or Both';

    // FCC certificates: full names ("FCC - Tourism") or just the area ("Tourism"), separated by semicolons or commas
    // On an existing account, the certificates listed replace its certificates; a blank cell keeps them
    $certIds = $keep('fcc_certificates') ? $current['cert_ids'] : [];
    foreach (preg_split('/\s*[;,]\s*/', $text('fcc_certificates'), -1, PREG_SPLIT_NO_EMPTY) as $name) {
        $key = mb_strtolower($name);
        $id = $lists['certificates'][$key] ?? $lists['certificates']['fcc - ' . $key] ?? null;
        if ($id === null) $errors[] = "FCC certificate \"{$name}\" isn't in the list";
        elseif (!in_array($id, $certIds, true)) $certIds[] = $id;
    }
    sort($certIds);
    if (!$certIds && !$errors) $warnings[] = 'No FCC certificate, so the generator gives this teacher no classes until one is added';

    return [
        'values' => ['first_name' => $first, 'last_name' => $last, 'email' => $email, 'department' => $department, 'role' => $role,
            'employment_status' => $status, 'available_days' => implode(',', $days), 'available_shifts' => implode(',', $shifts),
            'max_load' => $max, 'min_load' => $minStaysDefault ? null : $min, 'teaching_level' => $level, 'cert_ids' => $certIds],
        'errors' => $errors,
        'warnings' => $warnings,
    ];
}

/** A random temporary password that passes passwordProblem(): 10 characters with letters and digits, no look-alikes. */
function temporaryPassword(): string {
    $letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ';
    $digits = '23456789';
    do {
        $password = '';
        for ($i = 0; $i < 10; $i++) {
            $pool = $i % 3 === 2 ? $digits : $letters;
            $password .= $pool[random_int(0, strlen($pool) - 1)];
        }
    } while (passwordProblem($password) !== null);
    return $password;
}

/** 9:00 AM from 09:00:00 */
function clockLabel(string $time): string {
    return date('g:i A', strtotime("1970-01-01 {$time}"));
}

/** What an import row changes on an existing account, as "Max load: 30 → 24" lines (none when it changes nothing). */
function importChanges(array $current, array $v, array $certNames): array {
    $roleName = fn($role) => roleName($role === 'program-head' ? 'program-head' : 'faculty');
    $levelName = fn($level) => ['tertiary' => 'College', 'shs' => 'SHS', 'mixed' => 'Both'][$level] ?? (string)$level;
    $hours = function (string $days, string $shifts): string {
        if ($days === '' || $shifts === '') return 'all week';
        $windows = array_map(fn($w) => clockLabel($w[0]) . '–' . clockLabel($w[1]), array_filter(array_map('availabilityWindow', explode(',', $shifts))));
        return str_replace(',', ', ', $days) . ' ' . implode(', ', $windows);
    };
    $certs = fn(array $ids) => $ids ? implode(', ', array_map(fn($id) => $certNames[$id] ?? "certificate {$id}", $ids)) : 'none';
    $minLoad = fn($min) => $min === null ? 'school default' : (string)(int)$min;
    $pairs = [
        'Name' => [trim("{$current['first_name']} {$current['last_name']}"), trim("{$v['first_name']} {$v['last_name']}")],
        'Department' => [(string)$current['subject_role'], (string)$v['department']],
        'Role' => [$roleName($current['role']), $roleName($v['role'])],
        'Employment status' => [(string)$current['employment_status'], (string)$v['employment_status']],
        'Available' => [$hours((string)$current['available_days'], (string)$current['available_shifts']), $hours($v['available_days'], $v['available_shifts'])],
        'Max load' => [(string)(int)$current['max_load'], (string)$v['max_load']],
        'Min load' => [$minLoad($current['min_load']), $minLoad($v['min_load'])],
        'Teaches' => [$levelName($current['teaching_level'] ?: 'tertiary'), $levelName($v['teaching_level'])],
        'FCC certificates' => [$certs($current['cert_ids']), $certs($v['cert_ids'])],
    ];
    $changes = [];
    foreach ($pairs as $label => [$before, $after]) {
        $differs = $label === 'Name' ? ($current['first_name'] !== $v['first_name'] || $current['last_name'] !== $v['last_name']) : $before !== $after;
        if ($differs) $changes[] = "{$label}: {$before} → {$after}";
    }
    return $changes;
}

/**
 * Why updating this account would break the teacher's current classes (the active term and terms running alongside
 * it), or null. These changes belong in Faculty Profiles, after the classes are reassigned.
 */
function importUpdateProblem(PDO $db, array $current, array $v): ?string {
    $userId = (int)$current['user_id'];
    $then = 'Reassign those classes first (Master Schedule > More > Reassign Faculty), or leave this change out of the file.';
    $find = $db->prepare("SELECT s.subject_code, s.day_of_week, s.start_time, s.end_time, t.level FROM schedules s JOIN school_terms t ON s.term_id = t.term_id WHERE s.faculty_id = ? AND " . CURRENT_TERMS_SQL);
    $find->execute([$userId]);
    $classes = $find->fetchAll();
    if ($classes) {
        if ($v['employment_status'] === 'Part-time' && $v['available_days'] !== '' && $v['available_shifts'] !== '') {
            $availability = ['days' => explode(',', $v['available_days']), 'shifts' => explode(',', $v['available_shifts'])];
            foreach ($classes as $c) {
                if (!isWithinAvailability($availability, $c['day_of_week'], $c['start_time'], $c['end_time'])) {
                    return "Teaches {$c['subject_code']} on {$c['day_of_week']} at " . clockLabel($c['start_time']) . ", outside the new available hours. {$then}";
                }
            }
        }
        foreach ($classes as $c) {
            $termLevel = ($c['level'] ?? '') === 'shs' ? 'shs' : 'tertiary';
            if ($v['teaching_level'] !== 'mixed' && $v['teaching_level'] !== $termLevel) {
                return "Teaches {$c['subject_code']} in a " . ($termLevel === 'shs' ? 'Senior High School' : 'College') . " term, which the new Teaches value leaves out. {$then}";
            }
        }
        $units = teacherUnitsNow($db, $userId);
        if ($units > $v['max_load'] + 0.001) {
            return 'Teaches ' . round($units, 1) . " units now, more than the new {$v['max_load']}-unit max load. {$then}";
        }
    }
    if ($v['cert_ids'] !== $current['cert_ids']) {
        $lost = array_filter(classesLosingQualification($db, ['userCerts' => [$userId => $v['cert_ids']]]), fn($r) => (int)$r['faculty_id'] === $userId);
        if ($lost) return 'Still teaches ' . lostClassCodes($lost) . " this term, which the new FCC certificates don't cover. {$then}";
    }
    return null;
}

// Faculty import: "check" validates every row and saves nothing; "save" checks again and saves only the ready rows,
// in one transaction. A new email creates an account with a temporary password that is returned once; an email that
// already has a Faculty or Program Head account updates it (blank cells keep what it has).
if ($action === 'import_faculty') {
    $rows = $input['rows'] ?? null;
    $mode = ($input['mode'] ?? 'check') === 'save' ? 'save' : 'check';
    if (!is_array($rows) || !$rows) {
        rejectInput('The file has no faculty rows.');
    }
    if (count($rows) > 500) {
        rejectInput('Import at most 500 faculty at a time.');
    }
    $lists = ['departments' => [], 'certificates' => []];
    $certNames = [];
    foreach ($db->query("SELECT department_name FROM departments")->fetchAll(PDO::FETCH_COLUMN) as $name) $lists['departments'][mb_strtolower($name)] = $name;
    foreach ($db->query("SELECT cert_id, cert_name FROM fcc_certificates")->fetchAll() as $cert) {
        $lists['certificates'][mb_strtolower($cert['cert_name'])] = (int)$cert['cert_id'];
        $certNames[(int)$cert['cert_id']] = $cert['cert_name'];
    }
    $existing = [];
    $existingNames = [];
    $emailOfId = [];
    foreach ($db->query("SELECT user_id, email, first_name, last_name, role, subject_role, employment_status, available_days, available_shifts, max_load, min_load, teaching_level FROM users")->fetchAll() as $u) {
        $key = strtolower($u['email']);
        $existing[$key] = $u + ['cert_ids' => []];
        $emailOfId[(int)$u['user_id']] = $key;
        $existingNames[mb_strtolower(trim($u['first_name'] . ' ' . $u['last_name']))] = $u['email'];
    }
    foreach ($db->query("SELECT user_id, cert_id FROM faculty_certificates ORDER BY cert_id")->fetchAll() as $fc) {
        if (isset($emailOfId[(int)$fc['user_id']])) $existing[$emailOfId[(int)$fc['user_id']]]['cert_ids'][] = (int)$fc['cert_id'];
    }
    $defaultLoads = loadDefaultLoads($db);

    $results = [];
    $seenEmails = [];
    $seenNames = [];
    foreach (array_values($rows) as $i => $row) {
        $row = is_array($row) ? $row : [];
        $line = (int)($row['line'] ?? $i + 2);
        $current = $existing[strtolower(trim((string)($row['email'] ?? '')))] ?? null;
        $updatable = $current !== null && in_array($current['role'], ['faculty', 'program-head'], true);
        $check = checkImportRow($row, $lists, $defaultLoads, $updatable ? $current : null);
        $v = $check['values'];
        $status = $check['errors'] ? 'error' : ($updatable ? 'update' : 'ready');
        $notes = array_merge($check['errors'], $check['warnings']);
        $changes = [];
        // A skipped row only needs the reason it is skipped
        if ($v['email'] !== '' && isset($seenEmails[$v['email']])) {
            $status = 'duplicate';
            $notes = ["Same email as row {$seenEmails[$v['email']]}, so it will be skipped"];
        } elseif ($current !== null && !$updatable) {
            $status = 'duplicate';
            $notes = ["This is a Head/Admin account, which a file can't change, so it will be skipped"];
        } elseif ($status === 'update') {
            $changes = importChanges($current, $v, $certNames);
            if (!$changes) {
                $status = 'unchanged';
                $notes = ['Already up to date, so it will be skipped'];
            } elseif ($problem = importUpdateProblem($db, $current, $v)) {
                $status = 'error';
                $notes = array_merge([$problem], $changes);
            } else {
                $notes = array_merge($changes, $check['warnings']);
            }
        }
        if ($v['email'] !== '' && !isset($seenEmails[$v['email']])) $seenEmails[$v['email']] = $line;
        $fullName = mb_strtolower(trim("{$v['first_name']} {$v['last_name']}"));
        if ($status === 'ready' && $fullName !== '') {
            if (isset($existingNames[$fullName])) $notes[] = "Same name as the existing account {$existingNames[$fullName]}: check it isn't the same person";
            elseif (isset($seenNames[$fullName])) $notes[] = "Same name as row {$seenNames[$fullName]}: check it isn't the same person";
        }
        if ($fullName !== '' && !isset($seenNames[$fullName])) $seenNames[$fullName] = $line;
        $results[] = ['line' => $line, 'status' => $status, 'notes' => $notes, 'values' => $v, 'changes' => $changes,
            'user_id' => $updatable ? (int)$current['user_id'] : null, 'old_role' => $current['role'] ?? null, 'old_certs' => $current['cert_ids'] ?? []];
    }
    $counts = ['ready' => 0, 'update' => 0, 'unchanged' => 0, 'error' => 0, 'duplicate' => 0];
    foreach ($results as $r) $counts[$r['status']]++;
    $skipped = $counts['unchanged'] + $counts['error'] + $counts['duplicate'];

    if ($mode === 'check') {
        jsonResponse(['success' => true, 'data' => ['rows' => array_map(fn($r) => ['line' => $r['line'], 'status' => $r['status'], 'notes' => $r['notes'],
            'name' => trim("{$r['values']['first_name']} {$r['values']['last_name']}"), 'email' => $r['values']['email']], $results), 'counts' => $counts]]);
    }
    if ($counts['ready'] + $counts['update'] === 0) {
        rejectInput('No rows are ready to import or update. Fix the rows marked with problems and check the file again.');
    }

    $created = [];
    $updated = [];
    $db->beginTransaction();
    try {
        // Accounts from a file start with a temporary password, which each teacher replaces at the first sign-in
        $insUser = $db->prepare("INSERT INTO users (first_name, last_name, email, password_hash, role, subject_role, employment_status, available_days, available_shifts, max_load, min_load, teaching_level, must_change_password)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE)");
        $updUser = $db->prepare("UPDATE users SET first_name = ?, last_name = ?, role = ?, subject_role = ?, employment_status = ?, available_days = ?, available_shifts = ?, max_load = ?, min_load = ?, teaching_level = ?
            WHERE user_id = ? AND role IN ('faculty', 'program-head')");
        // A new role takes effect at the next sign-in, so the teacher is signed out of any device they are using
        $signOut = $db->prepare("UPDATE users SET active_session_token = ? WHERE user_id = ?");
        $delCerts = $db->prepare("DELETE FROM faculty_certificates WHERE user_id = ?");
        $insCert = $db->prepare("INSERT INTO faculty_certificates (user_id, cert_id) VALUES (?, ?) ON CONFLICT DO NOTHING");
        foreach ($results as $r) {
            $v = $r['values'];
            if ($r['status'] === 'ready') {
                $password = temporaryPassword();
                $insUser->execute([$v['first_name'], $v['last_name'], $v['email'], password_hash($password, PASSWORD_BCRYPT), $v['role'], $v['department'],
                    $v['employment_status'], $v['available_days'], $v['available_shifts'], $v['max_load'], $v['min_load'], $v['teaching_level']]);
                $userId = (int)$db->lastInsertId();
                foreach ($v['cert_ids'] as $certId) $insCert->execute([$userId, $certId]);
                $created[] = ['name' => "{$v['first_name']} {$v['last_name']}", 'first_name' => $v['first_name'], 'email' => $v['email'], 'role' => $v['role'],
                    'department' => $v['department'], 'temporary_password' => $password];
            } elseif ($r['status'] === 'update') {
                $updUser->execute([$v['first_name'], $v['last_name'], $v['role'], $v['department'], $v['employment_status'], $v['available_days'], $v['available_shifts'],
                    $v['max_load'], $v['min_load'], $v['teaching_level'], $r['user_id']]);
                if ($r['old_role'] !== $v['role']) $signOut->execute([bin2hex(random_bytes(32)), $r['user_id']]);
                if ($v['cert_ids'] !== $r['old_certs']) {
                    $delCerts->execute([$r['user_id']]);
                    foreach ($v['cert_ids'] as $certId) $insCert->execute([$r['user_id'], $certId]);
                }
                $updated[] = ['name' => "{$v['first_name']} {$v['last_name']}", 'email' => $v['email'], 'role' => $v['role'], 'changes' => $r['changes']];
            }
        }
        $db->commit();
    } catch (PDOException $e) {
        $db->rollBack();
        error_log('users.php import: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'The import failed and nothing was saved. Please try again.'], 500);
    }
    // Each new teacher can be emailed their sign-in details, over one connection to the mail server. The accounts are
    // saved either way; the passwords stay downloadable for anyone the email didn't reach.
    $emailed = 0;
    if (!empty($input['send_email']) && $created) {
        set_time_limit(max(120, count($created) * 10));
        [$smtp, $openError] = mailConfigured() ? smtpOpen() : [null, 'Email is not set up on this server yet (MAIL_HOST and MAIL_FROM in .env).'];
        foreach ($created as &$account) {
            $mailError = $openError;
            if ($smtp) {
                [$subject, $body] = accountEmail($account, $account['temporary_password']);
                $mailError = smtpSendMessage($smtp, $account['email'], $account['name'], $subject, $body);
            }
            $account['email_sent'] = $mailError === null;
            if ($mailError !== null) {
                $account['email_error'] = $mailError;
                error_log('users.php import email to ' . $account['email'] . ': ' . $mailError);
            } else {
                $emailed++;
            }
        }
        unset($account);
        if ($smtp) smtpClose($smtp);
    }
    $plural = fn(int $n) => $n === 1 ? '' : 's';
    $done = array_filter([
        $created ? 'created ' . count($created) . ' faculty account' . $plural(count($created)) : '',
        $updated ? 'updated ' . count($updated) . ' account' . $plural(count($updated)) : '',
    ]);
    setActivitySummary(ucfirst(implode(' and ', $done)) . ' from a file' . ($skipped ? " ({$skipped} row" . $plural($skipped) . ' skipped)' : '')
        . (!empty($input['send_email']) && $created ? "; emailed the sign-in details to {$emailed} of " . count($created) : ''));
    jsonResponse(['success' => true, 'data' => ['created' => array_map(fn($a) => array_diff_key($a, ['first_name' => 0, 'department' => 0]), $created), 'updated' => $updated, 'counts' => $counts]]);
}

if ($action === 'add') {
    $firstName = trim($input['first_name'] ?? '');
    $lastName = trim($input['last_name'] ?? '');
    $email = trim($input['email'] ?? '');
    $password = trim($input['password'] ?? '');
    $role = $input['role'] ?? 'faculty';
    $subjectRole = trim($input['subject_role'] ?? 'IT / Computing');

    // Validate required fields
    if (empty($firstName) || empty($lastName) || empty($email)) {
        jsonResponse(['success' => false, 'message' => 'First name, last name, and email are required'], 400);
    }
    requireFieldLengths(['First name' => [$firstName, 50], 'Last name' => [$lastName, 50], 'Email' => [$email, 100], 'Department' => [$subjectRole, 50]]);

    // Validate email format
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
        jsonResponse(['success' => false, 'message' => 'Invalid email format'], 400);
    }
    if (!preg_match('/^[a-z0-9._-]+@sti\.edu$/i', $email)) {
        jsonResponse(['success' => false, 'message' => 'Only @sti.edu email addresses using letters, numbers, dots, hyphens or underscores are permitted.'], 400);
    }
    requireValidName('First name', $firstName);
    requireValidName('Last name', $lastName);

    // The roles: Head/Admin, Program Head/Assistant Principal and Faculty
    if (!in_array($role, ['admin', 'program-head', 'faculty'], true)) {
        jsonResponse(['success' => false, 'message' => 'Choose Faculty, Program Head/Assistant Principal or Head/Admin.'], 400);
    }

    // Program Heads and faculty belong to a department; the System Administrator doesn't
    if ($role === 'admin') {
        $subjectRole = null;
    } else {
        if (empty($subjectRole)) {
            $subjectRole = 'IT / Computing';
        }
        requireKnownDepartment($db, $subjectRole, ['IT', 'IT / Computing']);
    }

    // Emailing the sign-in details: the system makes a temporary password, which the person must replace with
    // their own at the first sign-in. Otherwise the admin chooses the password, as before.
    $sendEmail = !empty($input['send_email']);
    if ($sendEmail) {
        if (!mailConfigured()) {
            jsonResponse(['success' => false, 'message' => 'Email is not set up on this server yet (MAIL_HOST and MAIL_FROM in .env). Untick "Email the sign-in details" and enter a password instead.'], 400);
        }
        $password = temporaryPassword();
    } elseif ($passwordError = passwordProblem($password)) {
        jsonResponse(['success' => false, 'message' => $passwordError], 400);
    }

    // Check if email already exists
    $stmt = $db->prepare("SELECT user_id FROM users WHERE email = ?");
    $stmt->execute([$email]);
    if ($stmt->fetch()) {
        jsonResponse(['success' => false, 'message' => 'A user with this email already exists'], 400);
    }

    // Hash password and insert
    $passwordHash = password_hash($password, PASSWORD_BCRYPT);

    try {
        $stmt = $db->prepare("INSERT INTO users (first_name, last_name, email, password_hash, role, subject_role, must_change_password) VALUES (?, ?, ?, ?, ?, ?, ?)");
        $stmt->execute([$firstName, $lastName, $email, $passwordHash, $role, $subjectRole, $sendEmail ? 'true' : 'false']);
        $userId = $db->lastInsertId();
        $teachingLevel = in_array($input['teaching_level'] ?? '', TEACHING_LEVELS, true) ? $input['teaching_level'] : 'tertiary';
        try {
            $db->prepare("UPDATE users SET teaching_level = ? WHERE email = ?")->execute([$teachingLevel, $email]);
        } catch (\Throwable $e) {
            // Before the column exists, the teacher counts as college
        }

        $response = ['success' => true, 'message' => 'User created successfully', 'user_id' => $userId];
        if ($sendEmail) {
            // The account exists either way; when the email can't be sent, the admin is shown the temporary password
            // once, to give it to the person another way
            [$subject, $body] = accountEmail(['first_name' => $firstName, 'role' => $role, 'department' => $subjectRole, 'email' => $email], $password);
            $mailError = sendMail($email, "{$firstName} {$lastName}", $subject, $body);
            $response['email_sent'] = $mailError === null;
            if ($mailError !== null) {
                error_log('users.php email to ' . $email . ': ' . $mailError);
                $response['email_error'] = $mailError;
                $response['temporary_password'] = $password;
            }
            setActivitySummary("Created a " . roleName($role)
                . " account for {$firstName} {$lastName} ({$email})" . ($mailError === null ? ' and emailed the sign-in details' : '; the sign-in email could not be sent'));
        }
        jsonResponse($response);
    } catch (PDOException $e) {
        error_log('users.php: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'A server error occurred. Please try again later.'], 500);
    }
} elseif ($action === 'edit_user') {
    $email = trim($input['email'] ?? '');
    $firstName = trim($input['first_name'] ?? '');
    $lastName = trim($input['last_name'] ?? '');
    $subjectRole = isset($input['subject_role']) ? trim($input['subject_role']) : null;

    if (empty($email) || empty($firstName)) {
        jsonResponse(['success' => false, 'message' => 'Email and first name are required'], 400);
    }
    if (empty($lastName)) {
        $lastName = $firstName;
    }
    requireFieldLengths(['First name' => [$firstName, 50], 'Last name' => [$lastName, 50], 'Department' => [$subjectRole, 50]]);
    requireValidName('First name', $firstName);
    requireValidName('Last name', $lastName);
    if ($subjectRole !== null) {
        $current = $db->prepare("SELECT subject_role FROM users WHERE email = ?");
        $current->execute([$email]);
        requireKnownDepartment($db, $subjectRole, [(string)$current->fetchColumn()]);
    }

    try {
        if ($subjectRole !== null) {
            $stmt = $db->prepare("UPDATE users SET first_name = ?, last_name = ?, subject_role = ? WHERE email = ?");
            $stmt->execute([$firstName, $lastName, $subjectRole, $email]);
        } else {
            $stmt = $db->prepare("UPDATE users SET first_name = ?, last_name = ? WHERE email = ?");
            $stmt->execute([$firstName, $lastName, $email]);
        }
        jsonResponse(['success' => true, 'message' => 'User account updated successfully']);
    } catch (PDOException $e) {
        error_log('users.php: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'A server error occurred. Please try again later.'], 500);
    }
} elseif ($action === 'delete' || $action === 'delete_by_email') {
    $userId = (int)($input['user_id'] ?? 0);
    $email = trim($input['email'] ?? '');
    $current = currentUser();

    if ($userId > 0 && empty($email)) {
        $lookup = $db->prepare("SELECT email FROM users WHERE user_id = ?");
        $lookup->execute([$userId]);
        $email = (string)$lookup->fetchColumn();
    }

    if (strcasecmp($email, 'admin@sti.edu') === 0 || ($current && strcasecmp($email, $current['email']) === 0)) {
        jsonResponse(['success' => false, 'message' => 'Cannot delete the primary administrator account'], 400);
    }

    if ($userId > 0 && $current && $userId === (int)$current['user_id']) {
        jsonResponse(['success' => false, 'message' => 'Cannot delete your own account'], 400);
    }

    // The schedules table cascades, so deleting a teacher would silently delete their classes
    $classCheck = $db->prepare("SELECT COUNT(*) FROM schedules s JOIN users u ON s.faculty_id = u.user_id WHERE u.email = ?");
    $classCheck->execute([$email]);
    $classCount = (int)$classCheck->fetchColumn();
    if ($classCount > 0) {
        jsonResponse(['success' => false, 'message' => "This user still has {$classCount} scheduled class(es). Reassign them first (Master Schedule > More > Reassign Faculty)."], 409);
    }

    try {
        if (!empty($email)) {
            $db->prepare("UPDATE academic_sections SET adviser = NULL WHERE adviser = ?")->execute([$email]);
            $stmt = $db->prepare("DELETE FROM users WHERE email = ?");
            $stmt->execute([$email]);
        } elseif ($userId > 0) {
            $db->prepare("UPDATE academic_sections SET adviser = NULL WHERE adviser = (SELECT email FROM users WHERE user_id = ?)")->execute([$userId]);
            $stmt = $db->prepare("DELETE FROM users WHERE user_id = ?");
            $stmt->execute([$userId]);
        } else {
            jsonResponse(['success' => false, 'message' => 'User ID or Email is required'], 400);
        }

        jsonResponse(['success' => true, 'message' => 'Account removed successfully']);
    } catch (PDOException $e) {
        error_log('users.php: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'A server error occurred. Please try again later.'], 500);
    }
} else {
    jsonResponse(['success' => false, 'message' => 'Unknown action: ' . $action], 400);
}
