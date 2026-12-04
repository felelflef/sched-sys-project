<?php
// shared by api/schedules.php and its action files in includes/schedules/: checking and saving timetable rows,
// clash and load checks, certificates, availability, and term and section checks.

// validates schedule items and converts them to insert rows.
// runs before any delete, so a bad item stops the save with nothing changed.
function resolveScheduleRows(PDO $db, array $items, int $termId, ?array $qualifications = null): array {
    $roomStmt = $db->prepare("SELECT room_id FROM classrooms WHERE room_name_number = ? LIMIT 1");
    $facultyStmt = $db->prepare("SELECT user_id FROM users WHERE CONCAT(first_name, ' ', last_name) = ? LIMIT 1");
    $facultyByEmail = $db->prepare("SELECT user_id FROM users WHERE email = ? AND role IN ('faculty', 'program-head') LIMIT 1");
    $validDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    $availability = loadAvailability($db);
    $rows = [];
    // which levels each teacher may teach, and each term's level
    $teachingLevels = [];
    try {
        foreach ($db->query("SELECT user_id, teaching_level FROM users")->fetchAll() as $row) {
            $teachingLevels[(int)$row['user_id']] = $row['teaching_level'] ?: 'tertiary';
        }
    } catch (\Throwable $e) {
        // before the column exists, every teacher counts as college
    }
    $termLevels = [];

    foreach ($items as $item) {
        $roomName = (string)($item['room'] ?? '');
        $roomId = (int)($item['room_id'] ?? 0);
        if (!$roomId && $roomName !== '') {
            $roomStmt->execute([$roomName]);
            $roomId = (int)$roomStmt->fetchColumn();
        }
        if (!$roomId) {
            jsonResponse(['success' => false, 'message' => "Room '{$roomName}' was not found in the database. No changes were made."], 400);
        }

        $instructor = (string)($item['instructor'] ?? '');
        $facultyId = (int)($item['faculty_id'] ?? 0);
        // the account email never changes, unlike a display name; the name is only a fallback for older pages
        $facultyEmail = trim((string)($item['faculty_email'] ?? ''));
        if (!$facultyId && $facultyEmail !== '') {
            $facultyByEmail->execute([$facultyEmail]);
            $facultyId = (int)$facultyByEmail->fetchColumn();
        }
        if (!$facultyId && $instructor !== '') {
            $facultyStmt->execute([$instructor]);
            $facultyId = (int)$facultyStmt->fetchColumn();
        }
        if (!$facultyId) {
            jsonResponse(['success' => false, 'message' => "Faculty '{$instructor}' has no user account in the database. No changes were made."], 400);
        }

        $subCode = trim((string)($item['subject_code'] ?? ($item['subjectCode'] ?? '')));
        $subCat = (string)($item['subject_category'] ?? ($item['program'] ?? 'IT'));
        $secName = trim((string)($item['section_name'] ?? ($item['section'] ?? '')));
        $day = (string)($item['day_of_week'] ?? ($item['day'] ?? ''));
        $start = (string)($item['start_time'] ?? ($item['startTime'] ?? ''));
        $end = (string)($item['end_time'] ?? ($item['endTime'] ?? ''));

        if (strlen($start) === 5) $start .= ':00';
        if (strlen($end) === 5) $end .= ':00';

        $validTimes = isValidClassTime($start, $end);
        // a class outside the school day is named, so it can be moved (such as one placed until 8:30 PM before)
        if ($validTimes === false && $subCode !== '' && $secName !== '' && preg_match('/^\d\d:\d\d:\d\d$/', $start) && preg_match('/^\d\d:\d\d:\d\d$/', $end)
            && ($start < SCHOOL_DAY_START || $end > SCHOOL_DAY_END)) {
            $time = fn(string $t) => date('g:i A', strtotime("1970-01-01 {$t}"));
            jsonResponse(['success' => false, 'message' => "{$secName} {$subCode} on {$day} runs {$time($start)} to {$time($end)}, outside the school day ({$time(SCHOOL_DAY_START)} to {$time(SCHOOL_DAY_END)}). Move it inside those hours first. No changes were made."], 400);
        }
        if ($subCode === '' || $secName === '' || !in_array($day, $validDays, true) || !$validTimes) {
            jsonResponse(['success' => false, 'message' => "Class '{$subCode}' for section '{$secName}' has invalid details. No changes were made."], 400);
        }

        requireFieldLengths(['Subject code' => [$subCode, 20], 'Section code' => [$secName, 20], 'Subject category' => [$subCat, 50]]);

        if ($qualifications !== null && empty($qualifications[$facultyId][strtoupper($subCode)])) {
            jsonResponse(['success' => false, 'message' => "{$instructor} has no FCC certificate covering {$subCode}'s subject area. No changes were made."], 400);
        }

        if (isset($availability[$facultyId]) && !isWithinAvailability($availability[$facultyId], $day, $start, $end)) {
            jsonResponse(['success' => false, 'message' => "{$instructor} is not available for {$subCode} on {$day} at that time. No changes were made."], 400);
        }

        $rowTermId = $termId ?: (int)($item['termId'] ?? 0);
        if ($rowTermId) {
            $termLevels[$rowTermId] ??= termSchoolLevel($db, $rowTermId);
            $teaches = $teachingLevels[$facultyId] ?? 'tertiary';
            if ($teaches !== 'mixed' && $teaches !== $termLevels[$rowTermId]) {
                $levelName = $termLevels[$rowTermId] === 'shs' ? 'Senior High School' : 'college';
                jsonResponse(['success' => false, 'message' => "{$instructor} isn't set to teach {$levelName} classes, so they can't teach {$subCode} for {$secName}. Change their teaching level in Faculty Profiles. No changes were made."], 400);
            }
        }
        $rows[] = [$rowTermId ?: null, $roomId, $facultyId, $subCode, $subCat, $secName, $day, $start, $end, empty($item['aiPlaced']) ? 0 : 1, empty($item['locked']) ? 0 : 1];
    }
    return $rows;
}

// refuses a save that adds a double-booking or puts a teacher over their max load.
// problems already saved before are tolerated, so a term that has one can still be edited and fixed.
function requireNoNewClashesOrOverloads(PDO $db, array $rows, int $termId): void {
    $old = $db->prepare("SELECT term_id, room_id, faculty_id, subject_code, subject_category, section_name, day_of_week, start_time, end_time FROM schedules WHERE term_id = ? OR term_id IS NULL");
    $old->execute([$termId]);
    $oldRows = array_map(fn($r) => [null, (int)$r['room_id'], (int)$r['faculty_id'], $r['subject_code'], $r['subject_category'], $r['section_name'], $r['day_of_week'], $r['start_time'], $r['end_time']], $old->fetchAll());

    $sig = fn($r) => implode('|', [$r[2], $r[1], strtoupper($r[5]), $r[6], $r[7], $r[8], strtoupper($r[3])]);
    $clashes = function (array $list) use ($sig): array {
        $found = [];
        foreach ($list as $i => $a) {
            foreach (array_slice($list, $i + 1) as $b) {
                if ($a[6] === $b[6] && $a[7] < $b[8] && $a[8] > $b[7]
                    && ((int)$a[1] === (int)$b[1] || (int)$a[2] === (int)$b[2] || strtoupper($a[5]) === strtoupper($b[5]))) {
                    $pair = [$sig($a), $sig($b)];
                    sort($pair);
                    $found[implode('#', $pair)] = [$a, $b];
                }
            }
        }
        return $found;
    };
    $newClashes = array_diff_key($clashes($rows), $clashes($oldRows));
    if ($newClashes) {
        [$a, $b] = reset($newClashes);
        $time = substr($a[7], 0, 5);
        jsonResponse(['success' => false, 'message' => "Two classes would overlap on {$a[6]} at {$time} ({$a[3]} for {$a[5]} and {$b[3]} for {$b[5]}) in the same room, teacher or section. No changes were made."], 409);
    }

    // terms whose dates overlap this one run at the same time (such as college 1st sem and SHS 1st term):
    // a teacher or room can't be in a class of each at the same hour. clashes saved before are tolerated.
    $concurrent = [];
    try {
        $findTerms = $db->prepare("SELECT o.term_id, o.term_name, o.level FROM school_terms t JOIN school_terms o ON o.term_id <> t.term_id AND o.start_date <= t.end_date AND o.end_date >= t.start_date WHERE t.term_id = ?");
        $findTerms->execute([$termId]);
        foreach ($findTerms->fetchAll() as $other) $concurrent[(int)$other['term_id']] = $other;
    } catch (\Throwable $e) {
        // before terms have dates and levels, each term stands alone
    }
    $otherRows = [];
    if ($concurrent) {
        $findOther = $db->prepare("SELECT term_id, room_id, faculty_id, subject_code, subject_category, section_name, day_of_week, start_time, end_time FROM schedules WHERE term_id IN (" . implode(',', array_fill(0, count($concurrent), '?')) . ")");
        $findOther->execute(array_keys($concurrent));
        $otherRows = array_map(fn($r) => [(int)$r['term_id'], (int)$r['room_id'], (int)$r['faculty_id'], $r['subject_code'], $r['subject_category'], $r['section_name'], $r['day_of_week'], $r['start_time'], $r['end_time']], $findOther->fetchAll());
    }
    $crossClashes = function (array $list) use ($otherRows, $sig): array {
        $found = [];
        foreach ($list as $a) {
            foreach ($otherRows as $b) {
                if ($a[6] === $b[6] && $a[7] < $b[8] && $a[8] > $b[7] && ((int)$a[1] === (int)$b[1] || (int)$a[2] === (int)$b[2])) {
                    $found[$sig($a) . '#' . $sig($b)] = [$a, $b];
                }
            }
        }
        return $found;
    };
    $newCross = array_diff_key($crossClashes($rows), $crossClashes($oldRows));
    if ($newCross) {
        [$a, $b] = reset($newCross);
        $other = $concurrent[$b[0]];
        $levelName = ($other['level'] ?? '') === 'shs' ? 'SHS' : 'College';
        $what = (int)$a[2] === (int)$b[2] ? 'teacher' : 'room';
        jsonResponse(['success' => false, 'message' => "The {$what} of {$a[3]} for {$a[5]} is already booked on {$a[6]} at " . substr($b[7], 0, 5) . " for {$b[3]} ({$b[5]}) in {$other['term_name']} ({$levelName}), which runs at the same time. No changes were made."], 409);
    }

    // loads are in units: each class carries its share of the subject's units (all of a subject's weekly hours
    // add up to its units). SHS subjects count 1 unit per teaching hour. A class whose subject isn't found counts 1 unit per hour.
    $subjectUnits = [];
    try {
        $termIds = array_merge([$termId], array_keys($concurrent));
        $find = $db->prepare("SELECT a.term_id, UPPER(a.section_code) AS sec, UPPER(t.subject_code) AS code, t.units, t.lecture_hours, t.lab_hours, st.level
            FROM academic_sections a JOIN term_subjects t ON t.term_id = a.term_id AND t.program = a.program AND t.year_level = a.year_level
            LEFT JOIN school_terms st ON st.term_id = a.term_id
            WHERE a.term_id IN (" . implode(',', array_fill(0, count($termIds), '?')) . ")");
        $find->execute($termIds);
        foreach ($find->fetchAll() as $s) {
            $weeklyHours = (float)$s['lecture_hours'] + (float)$s['lab_hours'];
            $load = ($s['level'] ?? '') === 'shs' && $weeklyHours > 0 ? $weeklyHours : (float)$s['units'];
            $subjectUnits[(int)$s['term_id'] . '|' . $s['sec'] . '|' . $s['code']] = [$load, ($weeklyHours > 0 ? $weeklyHours : (float)$s['units']) * 60];
        }
    } catch (\Throwable $e) {
        // without curriculum data every class counts 1 unit per hour
    }
    $units = function (array $list) use ($subjectUnits, $termId): array {
        $load = [];
        foreach ($list as $r) {
            $minutes = (strtotime($r[8]) - strtotime($r[7])) / 60;
            [$subjectTotal, $subjectMinutes] = $subjectUnits[($r[0] ?: $termId) . '|' . strtoupper($r[5]) . '|' . strtoupper($r[3])] ?? [null, null];
            $share = $subjectTotal !== null && $subjectMinutes > 0 ? $subjectTotal * $minutes / $subjectMinutes : $minutes / 60;
            $load[(int)$r[2]] = ($load[(int)$r[2]] ?? 0) + $share;
        }
        return $load;
    };
    $newLoad = $units($rows);
    $oldLoad = $units($oldRows);
    // units in overlapping terms add up: the busiest overlapping term of each level counts
    $otherLoad = [];
    $busiest = [];
    foreach ($concurrent as $otherId => $other) {
        $level = ($other['level'] ?? '') === 'shs' ? 'shs' : 'tertiary';
        foreach ($units(array_filter($otherRows, fn($r) => $r[0] === $otherId)) as $facultyId => $u) {
            $busiest[$level][$facultyId] = max($busiest[$level][$facultyId] ?? 0, $u);
        }
    }
    foreach ($busiest as $loads) {
        foreach ($loads as $facultyId => $u) $otherLoad[$facultyId] = ($otherLoad[$facultyId] ?? 0) + $u;
    }
    $teachers = $db->query("SELECT user_id, CONCAT(first_name, ' ', last_name) AS name, max_load FROM users")->fetchAll();
    foreach ($teachers as $t) {
        $id = (int)$t['user_id'];
        $limit = (int)$t['max_load'] ?: 30;
        $total = ($newLoad[$id] ?? 0) + ($otherLoad[$id] ?? 0);
        if ($total > $limit + 0.001 && ($newLoad[$id] ?? 0) > ($oldLoad[$id] ?? 0) + 0.001) {
            $loadUnits = round($total, 1);
            $counting = ($otherLoad[$id] ?? 0) > 0 ? ' a week, counting their classes in overlapping terms' : '';
            jsonResponse(['success' => false, 'message' => "{$t['name']} would teach {$loadUnits} units{$counting}, over their {$limit}-unit max load. No changes were made."], 409);
        }
    }
}


function isStatePublished(PDO $db): bool {
    return (bool)$db->query("SELECT COUNT(*) FROM app_settings WHERE setting_key = 'state_published'")->fetchColumn();
}

// takes the given classes off the schedule, inside the caller's transaction.
function removeScheduleRows(PDO $db, array $rows): void {
    if (!$rows) return;
    $ids = array_map(fn($r) => (int)$r['schedule_id'], $rows);
    $db->prepare("DELETE FROM schedules WHERE schedule_id IN (" . implode(',', array_fill(0, count($ids), '?')) . ")")->execute($ids);
    // every term that lost a class reloads; rows without a term fall back to the active term
    $termIds = array_unique(array_filter(array_map(fn($r) => (int)($r['term_id'] ?? 0), $rows)));
    if (!$termIds) $termIds = $db->query("SELECT term_id FROM school_terms WHERE is_active = 1")->fetchAll(PDO::FETCH_COLUMN);
    foreach ($termIds as $changedTermId) {
        bumpScheduleVersion($db, (int)$changedTermId);
    }
}

// a certificate name, its areas (checked against the department list) and its chosen subjects: catalog subjects
// in those areas, or an empty list when it covers every subject in them.
function cleanCertificate(PDO $db, array $input): array {
    $name = preg_replace('/\s+/', ' ', trim((string)($input['cert_name'] ?? '')));
    if ($name === '') rejectInput('Please name the certificate.');
    requireFieldLengths(['Certificate name' => [$name, 60]]);
    requireValidText('Certificate name', $name);
    $areas = array_values(array_unique(array_filter(array_map(fn($a) => trim((string)$a), (array)($input['areas'] ?? [])))));
    if (!$areas) rejectInput('Choose at least one subject area for the certificate.');
    foreach ($areas as $area) requireKnownDepartment($db, $area);
    $subjects = array_values(array_unique(array_filter(array_map(fn($c) => strtoupper(trim((string)$c)), (array)($input['subjects'] ?? [])))));
    if ($subjects) {
        $areaOf = $db->prepare("SELECT department FROM subject_catalog WHERE UPPER(subject_code) = ?");
        foreach ($subjects as $code) {
            $areaOf->execute([$code]);
            $area = $areaOf->fetchColumn();
            if ($area === false) rejectInput("{$code} is not in the Subject Catalog.");
            if (!in_array($area, $areas, true)) rejectInput("{$code} is in {$area}, which this certificate doesn't cover. Tick that area or untick the subject.");
        }
    }
    return [$name, $areas, $subjects];
}

// returns [user_id] => days and shifts, only for part-time teachers who have availability set.
function loadAvailability(PDO $db): array {
    $map = [];
    foreach ($db->query("SELECT user_id, available_days, available_shifts FROM users WHERE employment_status = 'Part-time' AND available_days <> '' AND available_shifts <> ''")->fetchAll() as $row) {
        $map[(int)$row['user_id']] = ['days' => explode(',', $row['available_days']), 'shifts' => explode(',', $row['available_shifts'])];
    }
    return $map;
}


// managing scheduling data is for the system administrator and program heads
function requireAdminRole(): void {
    if (!in_array($_SESSION['role'] ?? '', ['admin', 'program-head'], true)) {
        jsonResponse(['success' => false, 'message' => 'Only the Academic Head/Admin or a Program Head/Assistant Principal can do this.'], 403);
    }
}

// checks one subject of a saved set or a set being loaded, and returns it in a fixed shape.
function cleanSubjectItem($item): array {
    $item = is_array($item) ? $item : [];
    $code = trim((string)($item['code'] ?? ''));
    $name = trim((string)($item['name'] ?? ''));
    $program = trim((string)($item['program'] ?? ''));
    if ($code === '' || $name === '') {
        rejectInput('Each subject needs a code and a name.');
    }
    requireFieldLengths(['Subject code' => [$code, 20], 'Subject name' => [$name, 100]]);
    requireValidCode('Subject code', $code);
    requireValidText('Subject name', $name);
    requireValidProgram($program);
    return [
        'code' => $code,
        'name' => $name,
        'units' => $units = requireIntInRange('Units', $item['units'] ?? 3, 1, 6),
        'labUnits' => isset($item['labUnits']) && $item['labUnits'] !== '' ? min(requireIntInRange('Lab units', $item['labUnits'], 0, 6), $units) : null,
        'lecHours' => requireValidHours('Lecture hours', $item['lecHours'] ?? 0),
        'labHours' => requireValidHours('Lab hours', $item['labHours'] ?? 0),
        'type' => in_array($item['type'] ?? '', ['lecture', 'lab', 'pe', 'special'], true) ? $item['type'] : 'lecture',
        'program' => $program,
        'year' => requireValidYearLevel($item['year'] ?? 1)
    ];
}

// a section or subject must use the programs and year levels of its term's level.
function requireProgramFitsTerm(PDO $db, int $termId, string $program, int $year): void {
    $isShs = termSchoolLevel($db, $termId) === 'shs';
    $programs = $isShs ? SHS_STRANDS : TERTIARY_PROGRAMS;
    $years = $isShs ? [11, 12] : [1, 2, 3, 4];
    if (!in_array($program, $programs, true) || !in_array($year, $years, true)) {
        rejectInput($isShs
            ? 'This is a Senior High School term, so choose a strand (' . implode(', ', SHS_STRANDS) . ') and Grade 11 or 12.'
            : 'This is a college term, so choose a college program (' . implode(', ', TERTIARY_PROGRAMS) . ') and Year 1 to 4.');
    }
    if (isset(PROGRAM_YEARS[$program]) && !in_array($year, PROGRAM_YEARS[$program], true)) {
        rejectInput("{$program} is a " . count(PROGRAM_YEARS[$program]) . '-year program, so choose Year 1 to ' . max(PROGRAM_YEARS[$program]) . '.');
    }
}

// a section code prefix: BSIT -> IT, HRS -> HRS, ICT-SCPT -> ICT-SCPT, B&E -> BE (codes allow only letters, numbers, spaces and hyphens).
function sectionCodePrefix(string $program): string {
    return str_starts_with($program, 'BS') ? substr($program, 2) : preg_replace('/[^A-Za-z0-9\-]/', '', $program);
}

function requireTermExists(PDO $db, int $termId): void {
    $find = $db->prepare("SELECT COUNT(*) FROM school_terms WHERE term_id = ?");
    $find->execute([$termId]);
    if (!(int)$find->fetchColumn()) {
        jsonResponse(['success' => false, 'message' => 'That school term no longer exists. Please reload and try again.'], 400);
    }
}

// keeps a copy of the term's schedule so the last generate can be undone.
function saveScheduleSnapshot(PDO $db, int $termId): void {
    $find = $db->prepare("SELECT room_id, faculty_id, subject_code, subject_category, section_name, day_of_week, start_time, end_time, ai_generated FROM schedules WHERE term_id = ? OR term_id IS NULL");
    $find->execute([$termId]);
    $rows = $find->fetchAll();
    if ($rows) {
        $db->prepare("INSERT INTO schedule_snapshots (term_id, saved_at, schedule_json) VALUES (?, NOW(), ?)
            ON CONFLICT (term_id) DO UPDATE SET saved_at = EXCLUDED.saved_at, schedule_json = EXCLUDED.schedule_json")->execute([$termId, json_encode($rows)]);
    }
}

// locks the term's version row. refuses the save if someone else changed the schedule first.
function lockScheduleVersion(PDO $db, int $termId, $expected): int {
    $lock = $db->prepare("SELECT schedule_version FROM school_terms WHERE term_id = ? FOR UPDATE");
    $lock->execute([$termId]);
    $current = (int)$lock->fetchColumn();
    if ($expected !== null && (int)$expected !== $current) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'Someone else changed this schedule while you were working. The latest version has been loaded, so please make your change again.'], 409);
    }
    return $current + 1;
}

function bumpScheduleVersion(PDO $db, int $termId): void {
    $db->prepare("UPDATE school_terms SET schedule_version = schedule_version + 1 WHERE term_id = ?")->execute([$termId]);
}

function insertScheduleRows(PDO $db, array $rows): void {
    $ins = $db->prepare("
        INSERT INTO schedules (term_id, room_id, faculty_id, subject_code, subject_category, section_name, day_of_week, start_time, end_time, ai_generated, is_locked)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ");
    foreach ($rows as $row) {
        $ins->execute(array_pad(array_slice($row, 0, 11), 11, 0));
    }
}

// published timetables
// editors change a term's live timetable (schedules); faculty see the copy last published (schedule_publications).
// a term has unpublished changes while its schedule_version is past the published_version.

// a term's live classes as the app loads them, with room and teacher names: what gets published.
function termScheduleRows(PDO $db, int $termId): array {
    $find = $db->prepare("SELECT s.*, c.room_name_number, CONCAT(u.first_name, ' ', u.last_name) AS faculty_name
        FROM schedules s JOIN classrooms c ON s.room_id = c.room_id JOIN users u ON s.faculty_id = u.user_id
        WHERE s.term_id = ? ORDER BY s.day_of_week, s.start_time");
    $find->execute([$termId]);
    return $find->fetchAll();
}

// the classes last published for a term, or null when it was never published.
function publishedScheduleRows(PDO $db, int $termId): ?array {
    $find = $db->prepare("SELECT schedule_json FROM schedule_publications WHERE term_id = ?");
    $find->execute([$termId]);
    $json = $find->fetchColumn();
    return $json === false ? null : (json_decode((string)$json, true) ?: []);
}

// publishes a term's live timetable as it is now. returns the classes published before (null if none) and now.
function publishTermSchedule(PDO $db, int $termId, string $by): array {
    $before = publishedScheduleRows($db, $termId);
    $rows = termScheduleRows($db, $termId);
    $db->prepare("INSERT INTO schedule_publications (term_id, published_version, published_at, published_by, schedule_json)
            SELECT term_id, schedule_version, NOW(), ?, ? FROM school_terms WHERE term_id = ?
        ON CONFLICT (term_id) DO UPDATE SET published_version = EXCLUDED.published_version, published_at = EXCLUDED.published_at,
            published_by = EXCLUDED.published_by, schedule_json = EXCLUDED.schedule_json")->execute([$by, json_encode($rows), $termId]);
    return [$before, $rows];
}

// how two versions of a term's classes differ: classes added and removed, and the teachers whose classes changed
// (faculty_id => name). A class is its subject, section, day, time, room and teacher.
function scheduleDifference(array $before, array $after): array {
    $sig = fn(array $r) => implode('|', [(int)$r['faculty_id'], $r['subject_code'], $r['section_name'], $r['day_of_week'],
        substr((string)$r['start_time'], 0, 5), substr((string)$r['end_time'], 0, 5), (int)$r['room_id']]);
    $count = [];
    $names = [];
    foreach ($before as $r) { $count[$sig($r)] = ($count[$sig($r)] ?? 0) - 1; $names[(int)$r['faculty_id']] = $r['faculty_name'] ?? ''; }
    foreach ($after as $r) { $count[$sig($r)] = ($count[$sig($r)] ?? 0) + 1; $names[(int)$r['faculty_id']] = $r['faculty_name'] ?? ''; }
    $added = 0;
    $removed = 0;
    $teachers = [];
    foreach ($count as $key => $n) {
        if ($n === 0) continue;
        $n > 0 ? $added += $n : $removed -= $n;
        $id = (int)strtok($key, '|');
        $teachers[$id] = $names[$id] ?? '';
    }
    asort($teachers);
    return ['added' => $added, 'removed' => $removed, 'teachers' => $teachers];
}
