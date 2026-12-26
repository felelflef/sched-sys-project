<?php

function resolveScheduleRows(PDO $db, array $items, int $termId, ?array $qualifications = null, ?array $draft = null): array {
    $roomCache = [];
    foreach ($db->query("SELECT room_id, room_name_number FROM classrooms")->fetchAll() as $row) {
        $roomCache[(string)$row['room_name_number']] ??= (int)$row['room_id'];
    }
    $facultyNameCache = [];
    $facultyEmailCache = [];
    $teachingLevels = [];
    foreach ($db->query("SELECT user_id, teaching_level, email, TRIM(CONCAT(first_name, ' ', last_name)) AS full_name, role FROM users")->fetchAll() as $row) {
        $uid = (int)$row['user_id'];
        $teachingLevels[$uid] = ($row['teaching_level'] ?? '') ?: 'tertiary';
        $fullName = (string)($row['full_name'] ?? '');
        if ($fullName !== '') $facultyNameCache[$fullName] ??= $uid;
        if (in_array($row['role'] ?? '', ['faculty', 'program-head'], true)) {
            $email = strtolower((string)($row['email'] ?? ''));
            if ($email !== '') $facultyEmailCache[$email] ??= $uid;
        }
    }
    $validDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    $availability = loadAvailability($db);
    $rows = [];
    $termLevels = [];
    foreach ($draft['terms'] ?? [] as $term) {
        $termLevels[(int)$term['id']] = ($term['level'] ?? '') === 'shs' ? 'shs' : 'tertiary';
    }

    foreach ($items as $item) {
        $roomName = (string)($item['room'] ?? '');
        $roomId = (int)($item['room_id'] ?? 0);
        if (!$roomId && $roomName !== '') {
            $roomId = $roomCache[$roomName] ?? 0;
        }
        if (!$roomId) {
            jsonResponse(['success' => false, 'message' => "Room '{$roomName}' was not found in the database. No changes were made."], 400);
        }

        $instructor = (string)($item['instructor'] ?? '');
        $facultyId = (int)($item['faculty_id'] ?? 0);
        $facultyEmail = trim((string)($item['faculty_email'] ?? ''));
        if (!$facultyId && $facultyEmail !== '') {
            $facultyId = $facultyEmailCache[strtolower($facultyEmail)] ?? 0;
        }
        if (!$facultyId && $instructor !== '') {
            $facultyId = $facultyNameCache[$instructor] ?? 0;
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
        if ($validTimes === false && $subCode !== '' && $secName !== '' && preg_match('/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/', $start) && preg_match('/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/', $end)
            && ($start < SCHOOL_DAY_START || $end > SCHOOL_DAY_END)) {
            jsonResponse(['success' => false, 'message' => "{$secName} {$subCode} on {$day} runs " . clockLabel($start) . ' to ' . clockLabel($end) . ', outside the school day (' . clockLabel(SCHOOL_DAY_START) . ' to ' . clockLabel(SCHOOL_DAY_END) . "). Move it inside those hours first. No changes were made."], 400);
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
    requireScheduleResources($db, $rows, $draft);
    return $rows;
}

function scheduleShiftProblem(array $section, string $code, string $day, string $start, string $end): ?string {
    $shift = $section['shift'] ?? 'AM';
    if (!isset(SHIFT_WINDOWS[$shift])) return "Choose a valid shift for {$section['section_code']}.";
    [$from, $to] = SHIFT_WINDOWS[$shift];
    if ($start >= $from && $end <= $to) return null;
    return "{$section['section_code']} {$code} on {$day} runs " . clockLabel($start) . ' to ' . clockLabel($end)
        . ", outside its {$shift} shift (" . clockLabel($from) . ' to ' . clockLabel($to) . ').';
}

function scheduleIsTourismLab(array $room): bool {
    return $room['room_type'] === 'Special' && stripos($room['room_name_number'], 'tourism') !== false;
}

function scheduleRoomInventory(PDO $db): array {
    $stmt = $db->prepare("SELECT room_id, room_name_number, room_type, capacity FROM classrooms");
    $stmt->execute();
    $rooms = [];
    $hasTourismLab = false;
    foreach ($stmt as $room) {
        $rooms[(int)$room['room_id']] = $room;
        $hasTourismLab = $hasTourismLab || scheduleIsTourismLab($room);
    }
    return [$rooms, $hasTourismLab];
}

// Initial publishing validates against the submitted data before it is inserted.
function requireScheduleResources(PDO $db, array $rows, ?array $draft = null): void {
    if (!$rows) return;
    [$rooms, $hasTourismLab] = scheduleRoomInventory($db);
    $teachers = array_fill_keys($db->query("SELECT user_id FROM users WHERE role IN ('faculty', 'program-head')")->fetchAll(PDO::FETCH_COLUMN), true);
    $terms = [];
    $sections = [];
    $subjects = [];
    if ($draft === null) {
        $termRows = $db->query("SELECT term_id FROM school_terms")->fetchAll();
        $sectionRows = $db->query("SELECT term_id, section_code, program, year_level, student_count, shift FROM academic_sections")->fetchAll();
        $subjectRows = $db->query("SELECT term_id, subject_code, program, year_level, units, lecture_hours, lab_hours, subject_type, is_included FROM term_subjects")->fetchAll();
    } else {
        $termRows = array_map(fn($t) => ['term_id' => (int)$t['id']], $draft['terms'] ?? []);
        $sectionRows = array_map(fn($s) => ['term_id' => (int)$s['termId'], 'section_code' => $s['code'], 'program' => $s['program'], 'year_level' => (int)$s['year'], 'student_count' => (int)$s['studentCount'], 'shift' => $s['shift'] ?? 'AM'], $draft['sections'] ?? []);
        $areas = [];
        foreach ($draft['catalog'] ?? [] as $entry) {
            $areas[strtoupper(trim($entry['code']))] = $entry['dept'] ?? '';
        }
        $subjectRows = array_map(fn($s) => ['term_id' => (int)$s['termId'], 'subject_code' => $s['code'], 'department' => $areas[strtoupper(trim($s['code']))] ?? '', 'program' => $s['program'], 'year_level' => (int)$s['year'], 'units' => $s['units'] ?? 3, 'lecture_hours' => $s['lecHours'] ?? 3, 'lab_hours' => $s['labHours'] ?? 0, 'subject_type' => $s['type'] ?? 'lecture', 'is_included' => ($s['isIncluded'] ?? true) ? 1 : 0], $draft['subjects'] ?? []);
    }
    $catalogDepts = [];
    foreach ($db->query("SELECT subject_code, department FROM subject_catalog")->fetchAll() as $c) {
        $catalogDepts[strtoupper($c['subject_code'])] = $c['department'];
    }
    foreach ($termRows as $t) $terms[(int)$t['term_id']] = true;
    foreach ($sectionRows as $s) $sections[(int)$s['term_id'] . '|' . strtoupper($s['section_code'])] = $s;
    foreach ($subjectRows as $s) {
        if ((int)$s['is_included'] === 1) {
            $code = strtoupper($s['subject_code']);
            $s['department'] ??= $catalogDepts[$code] ?? null;
            $subjects[(int)$s['term_id'] . '|' . $s['program'] . '|' . (int)$s['year_level'] . '|' . $code] = $s;
        }
    }
    $scheduled = [];
    foreach ($rows as $r) {
        if (!isset($terms[(int)$r[0]])) rejectInput('That school term no longer exists. Please reload and try again.');
        $room = $rooms[(int)$r[1]] ?? null;
        if (!$room) rejectInput('That classroom no longer exists. Please reload and try again.');
        if (!isset($teachers[(int)$r[2]])) rejectInput('That instructor no longer has a faculty account. Please choose another.');
        $section = $sections[(int)$r[0] . '|' . strtoupper($r[5])] ?? null;
        if (!$section) rejectInput("Section {$r[5]} does not exist in this term. No changes were made.");
        $subject = $subjects[(int)$r[0] . '|' . $section['program'] . '|' . (int)$section['year_level'] . '|' . strtoupper($r[3])] ?? null;
        if (!$subject) rejectInput("{$r[3]} is not an included subject for {$r[5]} in this term. No changes were made.");
        if (!in_array($r[6], ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], true) || !isValidClassTime($r[7], $r[8])) {
            rejectInput("{$r[5]} {$r[3]} has an invalid day or class time. No changes were made.");
        }
        $problem = scheduleShiftProblem($section, $r[3], $r[6], $r[7], $r[8])
            ?? scheduleRoomProblem($room, $subject, $section, $hasTourismLab);
        if ($problem !== null) rejectInput($problem . ' No changes were made.');

        // A draft can be incomplete, but extra minutes in one part cannot cover another.
        $required = scheduleSubjectMinutes($subject);
        $part = $required[1] && scheduleRoomIsLab($room, $section['program'], $hasTourismLab, $subject) ? 1 : 0;
        $key = [(int)$r[0], strtoupper($r[5]), strtoupper($r[3]), $part];
        $bucket = json_encode($key, JSON_THROW_ON_ERROR);
        $scheduled[$bucket] = ($scheduled[$bucket] ?? 0) + strtotime($r[8]) - strtotime($r[7]);
        if ($scheduled[$bucket] > $required[$part] * 60) {
            $label = $part ? 'lab' : 'lecture';
            rejectInput("{$r[5]} {$r[3]} exceeds the required {$required[$part]} weekly {$label} minutes. No changes were made.");
        }
    }
}

function collegeLabRule(string $program, string $code): ?array {
    static $rules = null;
    if ($rules === null) {
        $rules = [];
        $rows = json_decode(file_get_contents(__DIR__ . '/../../views/college_labs.json'), true, 512, JSON_THROW_ON_ERROR);
        foreach ($rows as $row) {
            foreach ($row['codes'] as $key) $rules[$key] = $row;
        }
    }
    $rule = $rules[strtoupper(preg_replace('/[\s-]/', '', $code))] ?? null;
    return $rule && in_array($program, $rule['programs'], true) ? $rule : null;
}

// Keep required meeting lengths in sync with subjectPartMinutes in the browser.
function scheduleSubjectMinutes(array $subject): array {
    $rule = collegeLabRule($subject['program'] ?? '', $subject['subject_code'] ?? '');
    if ($rule) return [60 * $rule['lecture'], 60 * $rule['labHours']];
    $lec = (float)$subject['lecture_hours'];
    $lab = (float)$subject['lab_hours'];
    if (($subject['subject_type'] ?? '') === 'lab' && $lab == 0) {
        $lab = $lec ?: ((float)$subject['units'] ?: 3);
        $lec = 0;
    } elseif ($lec + $lab == 0) {
        $lec = (float)$subject['units'] ?: 3;
    }
    return [(int)round($lec * 60), (int)round($lab * 60)];
}

// Mirror labKindFor in state.js. Lectures are checked separately.
function scheduleLabKind(string $program, array $subject): string {
    $rule = collegeLabRule($program, $subject['subject_code'] ?? '');
    if ($rule) return $rule['room'];
    if ($program === 'BSTM' && preg_match('/^STIC\s*1003$/i', trim($subject['subject_code'] ?? ''))) return 'CompLab';
    if (preg_match('~^it\s*/\s*computing$~i', trim($subject['department'] ?? ''))) return 'CompLab';
    if (in_array($program, ['HRS', 'HTCUA'], true)) return 'Kitchen';
    if (in_array($program, ['BSTM', 'HTTO'], true)) return 'Tourism';
    return 'CompLab';
}

function scheduleRoomIsLab(array $room, string $program, bool $hasTourismLab, array $subject = []): bool {
    $name = $room['room_name_number'];
    $type = $room['room_type'];
    $kind = scheduleLabKind($program, $subject);
    if ($kind === 'Bar') {
        return $type === 'Bar' || ($type === 'Special' && preg_match('/\bbar\b/i', $name));
    }
    if ($kind === 'Kitchen') {
        return $type === 'Kitchen' || ($type === 'Special' && preg_match('/kitchen/i', $name));
    }
    if ($kind === 'Tourism') {
        return scheduleIsTourismLab($room) || ($type === 'CompLab' && !$hasTourismLab);
    }
    return $type === 'CompLab';
}

// Mirrors roomFitProblem in the browser.
function scheduleRoomProblem(array $room, array $subject, array $section, bool $hasTourismLab): ?string {
    $name = $room['room_name_number'];
    if ((int)$room['capacity'] < (int)$section['student_count']) {
        return "{$name} seats {$room['capacity']}, but {$section['section_code']} has {$section['student_count']} students.";
    }
    [$lec, $lab] = scheduleSubjectMinutes($subject + ['program' => $section['program']]);
    if ($lab > 0 && scheduleRoomIsLab($room, $section['program'], $hasTourismLab, $subject)) return null;
    if ($lec == 0) {
        $kind = scheduleLabKind($section['program'], $subject);
        $needed = match ($kind) {
            'Bar' => 'a Bar & Dining Lab',
            'Kitchen' => 'a kitchen lab',
            'Tourism' => $hasTourismLab ? 'a tourism lab' : 'a computer lab',
            default => 'a computer lab',
        };
        return "{$subject['subject_code']} requires {$needed}. Choose another room instead of {$name}.";
    }
    if ($room['room_type'] !== 'Lecture' || preg_match('/kitchen|tourism/i', $name)) {
        return "{$name} cannot be used for {$subject['subject_code']}. Choose a lecture room or a suitable lab.";
    }
    return null;
}

function timetableCheckRow(array $r): array {
    return [(int)$r['term_id'], (int)$r['room_id'], (int)$r['faculty_id'], $r['subject_code'],
        $r['subject_category'] ?? null, $r['section_name'], $r['day_of_week'], $r['start_time'], $r['end_time']];
}

// While editing, compare drafts. At publication use the schedules faculty actually see.
function concurrentTimetableRows(PDO $db, int $termId, bool $published = false): array {
    $concurrent = [];
    $findTerms = $db->prepare("SELECT o.term_id, o.term_name, o.level, o.start_date, o.end_date FROM school_terms t JOIN school_terms o ON o.term_id <> t.term_id AND o.start_date <= t.end_date AND o.end_date >= t.start_date WHERE t.term_id = ?");
    $findTerms->execute([$termId]);
    foreach ($findTerms->fetchAll() as $other) $concurrent[(int)$other['term_id']] = $other;
    $otherRows = [];
    if (!$concurrent) return [[], []];
    $params = implode(',', array_fill(0, count($concurrent), '?'));
    if ($published) {
        $findOther = $db->prepare("SELECT term_id, schedule_json FROM schedule_publications WHERE term_id IN ($params)");
        $findOther->execute(array_keys($concurrent));
        foreach ($findOther->fetchAll() as $publication) {
            foreach (json_decode($publication['schedule_json'], true, 512, JSON_THROW_ON_ERROR) as $row) {
                $row['term_id'] = $publication['term_id'];
                $otherRows[] = timetableCheckRow($row);
            }
        }
    } else {
        $findOther = $db->prepare("SELECT term_id, room_id, faculty_id, subject_code, subject_category, section_name, day_of_week, start_time, end_time FROM schedules WHERE term_id IN ($params)");
        $findOther->execute(array_keys($concurrent));
        $otherRows = array_map('timetableCheckRow', $findOther->fetchAll());
    }
    return [$concurrent, $otherRows];
}

function concurrentBookingConflict(array $a, array $b): bool {
    return $a[6] === $b[6] && $a[7] < $b[8] && $a[8] > $b[7]
        && ((int)$a[1] === (int)$b[1] || (int)$a[2] === (int)$b[2]);
}

// Look up display names only when reporting a conflict.
function bookingResource(PDO $db, bool $teacher, int $id): string {
    $find = $db->prepare($teacher
        ? "SELECT TRIM(CONCAT(first_name, ' ', last_name)) FROM users WHERE user_id = ?"
        : "SELECT room_name_number FROM classrooms WHERE room_id = ?");
    $find->execute([$id]);
    $name = trim((string)$find->fetchColumn());
    return ($teacher ? 'Teacher ' : 'Room ') . ($name !== '' ? $name : "#{$id}");
}

function crossBookingMessage(PDO $db, array $a, array $b, array $term): string {
    $sameTeacher = (int)$a[2] === (int)$b[2];
    $resource = bookingResource($db, $sameTeacher, (int)$a[$sameTeacher ? 2 : 1]);
    $level = $term['level'] === 'shs' ? 'SHS' : 'College';
    $from = clockLabel(max($a[7], $b[7]));
    $to = clockLabel(min($a[8], $b[8]));
    return "{$resource} is already booked on {$a[6]} from {$from} to {$to} for {$b[5]} {$b[3]} ({$level}, {$term['term_name']}). This overlaps {$a[5]} {$a[3]}.";
}

// Sections belong to one term. For instructors include bookings from simultaneous terms.
function dayStretches(array $rows, int $break, bool $byInstructor = false, array $external = []): array {
    $groups = [];
    foreach ([$rows, $external] as $source => $list) {
        foreach ($list as $r) {
            $key = $byInstructor ? (int)$r[2] : strtoupper($r[5]);
            $groups[$key][$r[6]][] = [strtotime($r[7]), strtotime($r[8]), $source === 0];
        }
    }
    $grouped = [];
    foreach ($groups as $key => $days) {
        foreach ($days as $day => $blocks) {
            sort($blocks);
            $stretches = [];
            $i = -1;
            foreach ($blocks as [$from, $to, $own]) {
                if ($i < 0 || $from - $stretches[$i]['end'] >= $break) {
                    $stretches[++$i] = ['start' => $from, 'end' => $to, 'firstTo' => $to, 'ownBlocks' => []];
                }
                $stretches[$i]['end'] = max($stretches[$i]['end'], $to);
                if ($own) $stretches[$i]['ownBlocks'][] = [$from, $to];
            }
            $grouped[$key][$day] = $stretches;
        }
    }
    return $grouped;
}

// Manual edits can remove or shorten meetings in an existing violation. Never allow
// a new block to join it, even if its start and end times would be unchanged.
function existingStretch(array $stretch, array $previous, int $limit): bool {
    foreach ($previous as $old) {
        if ($old['end'] - $old['start'] <= $limit || $old['start'] > $stretch['start'] || $old['end'] < $stretch['end']) continue;
        $remaining = $old['ownBlocks'];
        foreach ($stretch['ownBlocks'] as [$from, $to]) {
            foreach ($remaining as $i => [$a, $b]) {
                if ($from >= $a && $to <= $b) {
                    unset($remaining[$i]);
                    continue 2;
                }
            }
            continue 2;
        }
        return true;
    }
    return false;
}

function instructorTimingIssue(PDO $db, array $rows, array $otherRows, array $concurrent, ?array $previous): ?string {
    if (!$rows) return null;
    $limit = 360 * 60;
    $break = 60 * 60;
    // Every external term intersects the selected term. Test the sets active
    // at each start date, including both terms on a shared boundary date.
    $byTerm = [];
    foreach ($otherRows as $r) $byTerm[$r[0]][] = $r;
    $dates = [];
    foreach ($byTerm as $id => $_) $dates[$concurrent[$id]['start_date']] = true;
    foreach (array_keys($dates) ?: [null] as $date) {
        $external = [];
        foreach ($byTerm as $id => $meetings) {
            $term = $concurrent[$id];
            if ($term['start_date'] <= $date && $term['end_date'] >= $date) array_push($external, ...$meetings);
        }
        $old = $previous === null ? [] : dayStretches($previous, $break, true, $external);
        foreach (dayStretches($rows, $break, true, $external) as $id => $days) {
            foreach ($days as $day => $stretches) {
                foreach ($stretches as $s) {
                    if (!$s['ownBlocks'] || $s['end'] - $s['start'] <= $limit) continue;
                    if (existingStretch($s, $old[$id][$day] ?? [], $limit)) continue;
                    $teacher = bookingResource($db, true, $id);
                    $range = date('g:i A', $s['start']) . ' to ' . date('g:i A', $s['end']);
                    return "{$teacher} on {$day} ({$range}) would exceed 6 hours without a 1-hour break. Move a class or assign another teacher.";
                }
            }
        }
    }
    return null;
}

// A required section break may separate classes with different instructors.
// When $oldRows is provided (manual edits), unchanged or shrinking pre-existing stretches are allowed
// so users can unlock, remove, or edit unrelated classes without being deadlocked.
function timetableTimingIssue(array $rows, bool $checkSectionGaps, ?array $oldRows = null): ?string {
    $limit = 360 * 60;
    $break = 60 * 60;
    $old = $oldRows === null ? [] : dayStretches($oldRows, $break);
    $required = [];
    foreach (dayStretches($rows, $break) as $section => $days) {
        foreach ($days as $day => $stretches) {
            $prev = null;
            foreach ($stretches as $s) {
                if ($prev !== null && $s['start'] - $prev['end'] === $break
                    && $prev['end'] - $prev['start'] + $s['firstTo'] - $s['start'] > $limit) {
                    $required[$section][$day][$s['start']] = true;
                }
                if ($s['end'] - $s['start'] > $limit && !existingStretch($s, $old[$section][$day] ?? [], $limit)) {
                    $range = date('g:i A', $s['start']) . ' to ' . date('g:i A', $s['end']);
                    return "Section {$section} on {$day} ({$range}) would exceed 6 hours without a 1-hour break.";
                }
                $prev = $s;
            }
        }
    }
    if (!$checkSectionGaps) return null;
    $sections = [];
    foreach ($rows as $r) {
        $sections[strtoupper($r[5])][$r[6]][] = [strtotime($r[7]), strtotime($r[8])];
    }
    foreach ($sections as $section => $days) {
        foreach ($days as $day => $blocks) {
            sort($blocks);
            $end = null;
            foreach ($blocks as [$from, $to]) {
                if ($end !== null && $from > $end) {
                    $allowed = $from - $end === $break && isset($required[$section][$day][$from]);
                    if (!$allowed) {
                        return "{$section} on {$day} has a gap from " . date('g:i A', $end) . ' to ' . date('g:i A', $from)
                            . '. Keep SHS classes together except for a required section break.';
                    }
                }
                $end = $to;
            }
        }
    }
    return null;
}

// refuses a save that adds a room, teacher or section clash or pushes a teacher over their maximum load
// Validate complete College pairs, including retained meetings, before replacing a timetable.
function collegePairIssue(array $rows, array $subjects, array $rooms, bool $tourism): ?string {
    $partners = ['Mon'=>'Thu', 'Tue'=>'Fri', 'Wed'=>'Sat', 'Thu'=>'Mon', 'Fri'=>'Tue', 'Sat'=>'Wed'];
    $groups = [];
    $singleHours = [];
    foreach ($rows as $r) {
        $key = $r[0] . '|' . strtoupper($r[5]) . '|' . strtoupper($r[3]);
        $subject = $subjects[$key] ?? null;
        if (!$subject) return "{$r[5]} {$r[3]} is missing from the curriculum.";
        $area = trim($subject['department'] ?? '');
        $ge = preg_match('/^GE(?:DC)?[ -]?\d/i', $r[3]);
        [$lec, $lab] = scheduleSubjectMinutes($subject);
        $it = $lab && !preg_match('/^STIC[ -]?100[34]$/i', trim($r[3])) && preg_match('~^it\s*/\s*computing$~i', $area);
        if (!collegeLabRule($subject['program'], $r[3]) &&
            (($ge && ($lec !== 180 || $lab !== 0)) || ($it && ($lec !== 120 || $lab !== 180)))) {
            return "{$r[5]} {$r[3]} has incorrect meeting hours. Check the subject set.";
        }
        $isLab = $lab && isset($rooms[$r[1]]) && scheduleRoomIsLab($rooms[$r[1]], $subject['program'], $tourism, $subject);
        $total = $isLab ? $lab : $lec;
        if ($total === 60) {
            $component = $key . '|' . (int)$isLab;
            if (isset($singleHours[$component]) || strtotime($r[8]) - strtotime($r[7]) !== 3600) {
                return "{$r[5]} {$r[3]} needs one 60-minute meeting for its one-hour component.";
            }
            $singleHours[$component] = true;
            continue;
        }
        if ($total < 120 || $total > 480) continue;
        $seconds = strtotime($r[8]) - strtotime($r[7]);
        if ($total % 60 !== 0 || $seconds * 2 !== $total * 60) {
            return "{$r[5]} {$r[3]} needs two equal meetings covering the required weekly hours.";
        }
        $groups[$key . '|' . (int)$isLab][] = $r;
    }
    foreach ($groups as $group) {
        $a = $group[0];
        if (count($group) !== 2 || ($partners[$a[6]] ?? null) !== $group[1][6]
            || (string)$a[2] !== (string)$group[1][2]
            || (string)$a[1] !== (string)$group[1][1]) {
            return "{$a[5]} {$a[3]} needs equal-length meetings with the same instructor and room on Mon/Thu, Tue/Fri or Wed/Sat.";
        }
    }
    return null;
}

function subjectPrepKeyMap(PDO $db): array {
    $map = [];
    foreach ($db->query("SELECT UPPER(TRIM(subject_code)) AS code, subject_title FROM subject_catalog")->fetchAll() as $row) {
        $norm = mb_strtolower(preg_replace('/\s+/u', ' ', trim((string)$row['subject_title'])));
        if ($row['code'] !== '' && $norm !== '') $map[$row['code']] = $norm;
    }
    foreach ($db->query("SELECT UPPER(TRIM(subject_code)) AS code, subject_name FROM term_subjects")->fetchAll() as $row) {
        $norm = mb_strtolower(preg_replace('/\s+/u', ' ', trim((string)$row['subject_name'])));
        if ($row['code'] !== '' && $norm !== '' && !isset($map[$row['code']])) $map[$row['code']] = $norm;
    }
    return $map;
}

function subjectPrepKey(string $code, array $prepMap): string {
    $norm = strtoupper(trim($code));
    return $prepMap[$norm] ?? $norm;
}

function collegeFacultyIssue(array $rows, array $otherRows, array $units, array $teachers, array $prepMap = [], array $otherLoad = []): ?string {
    $codes = $added = [];
    foreach ($otherRows as $r) $codes[$r[2]][subjectPrepKey((string)$r[3], $prepMap)] = true;
    foreach ($rows as $r) {
        $codes[$r[2]][subjectPrepKey((string)$r[3], $prepMap)] = true;
        if (empty($r[10])) $added[$r[2]] = true;
    }
    foreach ($teachers as $t) {
        $id = $t['user_id'];
        if (!isset($added[$id]) || ($t['employment_status'] ?? '') !== 'Full-time') continue;
        if ((($units[$id] ?? 0) + ($otherLoad[$id] ?? 0)) > 39.001 || count($codes[$id]) > 4) {
            return "{$t['name']} exceeds the PTFL limit of 39 units or four different courses across overlapping terms.";
        }
    }
    return null;
}

function requireNoNewClashesOrOverloads(PDO $db, array $rows, int $termId, bool $allowOverload = false, bool $generated = false, ?array &$additions = null): array {
    $old = $db->prepare("SELECT term_id, room_id, faculty_id, subject_code, subject_category, section_name, day_of_week, start_time, end_time, is_locked FROM schedules WHERE term_id = ? OR term_id IS NULL");
    $old->execute([$termId]);
    $existing = $old->fetchAll();
    $oldRows = array_map('timetableCheckRow', $existing);
    $sig = fn($r) => json_encode([$r[2], $r[1], strtoupper($r[5]), $r[6], $r[7], $r[8], strtoupper($r[3])], JSON_THROW_ON_ERROR);
    if ($generated) {
        $preserveAll = $additions !== null || ($oldRows && termSchoolLevel($db, $termId) === 'shs');
        $fixed = [];
        foreach ($oldRows as $i => $row) {
            if (!$preserveAll && empty($existing[$i]['is_locked'])) continue;
            $key = $sig($row);
            $fixed[$key] = ($fixed[$key] ?? 0) + 1;
        }
        $selection = $db->prepare("SELECT excluded_rooms, excluded_faculty FROM school_terms WHERE term_id = ?");
        $selection->execute([$termId]);
        $term = $selection->fetch();
        $rooms = array_flip(json_decode($term['excluded_rooms'] ?? '[]', true) ?: []);
        $faculty = array_flip(json_decode($term['excluded_faculty'] ?? '[]', true) ?: []);
        $sections = $db->prepare("SELECT UPPER(section_code) FROM academic_sections WHERE term_id = ? AND is_included = 1 FOR SHARE");
        $sections->execute([$termId]);
        $included = array_flip($sections->fetchAll(PDO::FETCH_COLUMN));
        foreach ($rows as $row) {
            $key = $sig($row);
            if (!empty($fixed[$key])) {
                $fixed[$key]--;
                continue;
            }
            if ($additions !== null) $additions[] = $row;
            if (isset($rooms[$row[1]]) || isset($faculty[$row[2]]) || !isset($included[strtoupper($row[5])])) {
                $db->rollBack();
                jsonResponse(['success' => false, 'error' => "{$row[5]} {$row[3]} uses an excluded section, room or teacher. Review Steps 4 and 6 and generate again."], 409);
            }
        }
        if ($preserveAll && array_sum($fixed)) {
            $db->rollBack();
            $message = $additions !== null ? 'Completing missing classes must keep every existing meeting.' : 'Generation must retain existing SHS meetings.';
            jsonResponse(['success' => false, 'error' => $message . ' No changes were made.'], 409);
        }
        $retained = [];
        $locked = [];
        foreach ($oldRows as $i => $row) {
            if (!empty($existing[$i]['is_locked'])) $locked[$sig($row)] = true;
        }
        foreach ($rows as $row) {
            if (empty($row[10])) continue;
            if (!isset($locked[$sig($row)])) {
                $db->rollBack();
                jsonResponse(['success' => false, 'error' => 'The locked classes changed. Reload before generating.'], 409);
            }
            $retained[$sig($row)] = true;
        }
        foreach ($oldRows as $row) {
            if (isset($locked[$sig($row)]) && !isset($retained[$sig($row)])) {
                $db->rollBack();
                jsonResponse(['success' => false, 'error' => "{$row[5]} {$row[3]} on {$row[6]} is locked. Unlock it before moving or removing it."], 409);
            }
        }
    }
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

    [$concurrent, $otherRows] = concurrentTimetableRows($db, $termId);
    $crossClashes = function (array $list) use ($otherRows, $sig): array {
        $found = [];
        foreach ($list as $a) {
            foreach ($otherRows as $b) {
                if (concurrentBookingConflict($a, $b)) {
                    $found[$sig($a) . '#' . $sig($b)] = [$a, $b];
                }
            }
        }
        return $found;
    };
    $newCross = array_diff_key($crossClashes($rows), $crossClashes($oldRows));
    if ($newCross) {
        [$a, $b] = reset($newCross);
        $message = crossBookingMessage($db, $a, $b, $concurrent[$b[0]]);
        jsonResponse(['success' => false, 'message' => $message . ' No changes were made.'], 409);
    }

    // Allow intermediate manual edits while a section is still being assembled.
    $previous = $generated ? null : $oldRows;
    $problem = timetableTimingIssue($rows, $generated && termSchoolLevel($db, $termId) === 'shs', $previous)
        ?? instructorTimingIssue($db, $rows, $otherRows, $concurrent, $previous);
    if ($problem) {
        $db->rollBack();
        jsonResponse(['success' => false, 'error' => $problem], 409);
    }

    $subjectUnits = $collegeSubjects = [];
    $thisLevel = termSchoolLevel($db, $termId);
    $collegeGeneration = $generated && $thisLevel === 'tertiary';
    $termIds = array_merge([$termId], array_keys($concurrent));
    $find = $db->prepare("SELECT a.term_id, UPPER(a.section_code) AS sec, UPPER(t.subject_code) AS code, t.subject_code, t.subject_name, t.program, t.lab_units, t.units, t.lecture_hours, t.lab_hours, st.level, t.subject_type, c.department
        FROM academic_sections a JOIN term_subjects t ON t.term_id = a.term_id AND t.program = a.program AND t.year_level = a.year_level
        LEFT JOIN subject_catalog c ON c.subject_code = UPPER(TRIM(t.subject_code))
        LEFT JOIN school_terms st ON st.term_id = a.term_id
        WHERE a.term_id IN (" . implode(',', array_fill(0, count($termIds), '?')) . ")");
    $find->execute($termIds);
    foreach ($find->fetchAll() as $s) {
        $rule = collegeLabRule($s['program'], $s['subject_code']);
        if ($rule) {
            $s['units'] = $rule['lecture'] + $rule['labUnits'];
            $s['lab_units'] = $rule['labUnits'];
        }
        if ($collegeGeneration) $collegeSubjects[$s['term_id'] . '|' . $s['sec'] . '|' . $s['code']] = $s;
        $subjectUnits[(int)$s['term_id'] . '|' . $s['sec'] . '|' . $s['code']] = $s;
    }
    $roomMap = $db->query("SELECT room_id, room_type, room_name_number FROM classrooms")->fetchAll(PDO::FETCH_UNIQUE | PDO::FETCH_ASSOC);
    $tourism = (bool)array_filter($roomMap, 'scheduleIsTourismLab');
    $units = function (array $list, bool $validate = false) use ($subjectUnits, $termId, $roomMap, $tourism, $db): array {
        $load = [];
        foreach ($list as $r) {
            $minutes = (strtotime("1970-01-01 {$r[8]}") - strtotime("1970-01-01 {$r[7]}")) / 60;
            $s = $subjectUnits[($r[0] ?: $termId) . '|' . strtoupper($r[5]) . '|' . strtoupper($r[3])] ?? null;
            $share = $minutes / 60;
            if ($s && $s['level'] !== 'shs') {
                [$lec, $lab] = scheduleSubjectMinutes($s);
                $total = (float)$s['units'];
                $labUnits = !$lab ? 0 : (!$lec ? $total : min($total, max(0, (float)($s['lab_units'] ?? max(1, $total - round($lec / 60))))));
                $isLab = $lab && isset($roomMap[$r[1]]) && scheduleRoomIsLab($roomMap[$r[1]], $s['program'], $tourism, $s);
                $duration = $isLab ? $lab : $lec;
                $share = $duration ? ($isLab ? $labUnits : $total - $labUnits) * $minutes / $duration : 0;
            }
            if ($validate && empty($r[10]) && abs(2 * $share - round(2 * $share)) > 0.001) {
                $db->rollBack();
                jsonResponse(['success' => false, 'error' => "{$r[5]} {$r[3]} needs a meeting worth a multiple of 0.5 units."], 409);
            }
            $load[(int)$r[2]] = ($load[(int)$r[2]] ?? 0) + $share;
        }
        return $load;
    };
    $newLoad = $units($rows, $generated);
    $oldLoad = $units($oldRows);
    // At each term start, count every term still active on that date (inclusive).
    $otherLoad = $otherMinutes = $loadsByTerm = $minutesByTerm = [];
    $roomMinutes = static function (array $list): array {
        $minutes = [];
        foreach ($list as $r) {
            $minutes[$r[1]] = ($minutes[$r[1]] ?? 0) + (strtotime($r[8]) - strtotime($r[7])) / 60;
        }
        return $minutes;
    };
    foreach ($concurrent as $id => $term) {
        $list = array_filter($otherRows, fn($r) => (int)$r[0] === $id);
        $loadsByTerm[$id] = $units($list);
        $minutesByTerm[$id] = $roomMinutes($list);
    }
    foreach (array_unique(array_column($concurrent, 'start_date')) as $date) {
        $loads = $minutes = [];
        foreach ($concurrent as $id => $term) {
            if ($term['start_date'] > $date || $term['end_date'] < $date) continue;
            foreach ($loadsByTerm[$id] as $teacher => $n) $loads[$teacher] = ($loads[$teacher] ?? 0) + $n;
            foreach ($minutesByTerm[$id] as $room => $n) $minutes[$room] = ($minutes[$room] ?? 0) + $n;
        }
        foreach ($loads as $teacher => $n) $otherLoad[$teacher] = max($otherLoad[$teacher] ?? 0, $n);
        foreach ($minutes as $room => $n) $otherMinutes[$room] = max($otherMinutes[$room] ?? 0, $n);
    }
    if ($generated) {
        foreach ($roomMinutes($rows) as $room => $minutes) {
            if ($minutes + ($otherMinutes[$room] ?? 0) <= 60 * 60) continue;
            $name = $roomMap[$room]['room_name_number'] ?? $room;
            $db->rollBack();
            jsonResponse(['success' => false, 'error' => "{$name} exceeds 60 hours a week including overlapping terms."], 409);
        }
    }
    $teacherQuery = $db->prepare("SELECT user_id, TRIM(CONCAT(first_name, ' ', last_name)) AS name,
        max_load, min_load, employment_status, teaching_level, available_days, available_shifts, role,
        (SELECT COUNT(*) FROM departments d WHERE d.department_name = u.subject_role) AS department_count,
        (SELECT COUNT(*) FROM faculty_certificates fc WHERE fc.user_id = u.user_id) AS certificate_count
        FROM users u");
    $teacherQuery->execute();
    $teachers = $teacherQuery->fetchAll();
    $prepMap = subjectPrepKeyMap($db);
    if ($generated) {
        $previous = array_fill_keys(array_map($sig, $oldRows), true);
        $added = [];
        foreach ($rows as $row) {
            if (!isset($previous[$sig($row)])) $added[(int)$row[2]] = true;
        }
        foreach ($teachers as $teacher) {
            if (!isset($added[(int)$teacher['user_id']])) continue;
            $part = $teacher['employment_status'] === 'Part-time';
            $limit = (int)$teacher['max_load'];
            $floor = $part ? 3 : ($teacher['teaching_level'] === 'tertiary' ? 24 : 30);
            if (!$teacher['name'] || !in_array($teacher['role'], ['faculty','program-head'], true)
                || !$teacher['department_count'] || !$teacher['certificate_count']
                || !in_array($teacher['teaching_level'], TEACHING_LEVELS, true)
                || (!$part && $teacher['employment_status'] !== 'Full-time')
                || $limit < max($floor, (int)$teacher['min_load']) || ($part && $limit > 40)
                || ($part && (!$teacher['available_days'] || !array_filter(explode(',', (string)$teacher['available_shifts']), 'availabilityWindow')))) {
                $db->rollBack();
                jsonResponse(['success' => false, 'error' => "Complete faculty setup for {$teacher['name']} before assigning new meetings."], 409);
            }
        }
        $issue = ($collegeGeneration ? collegePairIssue($rows, $collegeSubjects, $roomMap, $tourism) : null)
            ?? collegeFacultyIssue($rows, $otherRows, $newLoad, $teachers, $prepMap, $otherLoad);
        if ($issue) {
            $db->rollBack();
            jsonResponse(['success' => false, 'error' => $issue], 409);
        }
    } elseif (!$allowOverload) {
        $oldPreps = $newPreps = [];
        foreach ($otherRows as $r) {
            $prep = subjectPrepKey((string)$r[3], $prepMap);
            $oldPreps[(int)$r[2]][$prep] = true;
            $newPreps[(int)$r[2]][$prep] = true;
        }
        foreach ($oldRows as $r) $oldPreps[(int)$r[2]][subjectPrepKey((string)$r[3], $prepMap)] = true;
        foreach ($rows as $r) $newPreps[(int)$r[2]][subjectPrepKey((string)$r[3], $prepMap)] = true;
        foreach ($teachers as $t) {
            if (($t['employment_status'] ?? '') !== 'Full-time') continue;
            $id = (int)$t['user_id'];
            $after = count($newPreps[$id] ?? []);
            if ($after > 4 && $after > count($oldPreps[$id] ?? [])) {
                if ($db->inTransaction()) $db->rollBack();
                jsonResponse(['success' => false, 'error' => "{$t['name']} exceeds the PTFL limit of four different courses across overlapping terms. No changes were made."], 409);
            }
        }
    }
    $warnings = [];
    foreach ($teachers as $t) {
        $id = (int)$t['user_id'];
        $limit = ($t['employment_status'] ?? '') === 'Full-time' ? min(39, (int)$t['max_load'] ?: 39) : ((int)($t['max_load'] ?? 0) ?: 24);
        $total = ($newLoad[$id] ?? 0) + ($otherLoad[$id] ?? 0);
        if ($total <= $limit + 0.001 || empty($newLoad[$id])) continue;
        if ($allowOverload && !$generated) {
            $warnings[] = ['teacher' => $t['name'], 'assigned' => $total, 'limit' => $limit];
        } elseif ($generated || $newLoad[$id] > ($oldLoad[$id] ?? 0) + 0.001) {
            $loadUnits = round($total, 1);
            $counting = ($otherLoad[$id] ?? 0) > 0 ? ' a week, counting their classes in overlapping terms' : '';
            jsonResponse(['success' => false, 'error' => "{$t['name']} would teach {$loadUnits} units{$counting}, over their {$limit}-unit max load. No changes were made."], 409);
        }
    }
    return $warnings;
}

function isStatePublished(PDO $db): bool {
    return (bool)$db->query("SELECT COUNT(*) FROM app_settings WHERE setting_key = 'state_published'")->fetchColumn();
}

function cleanCertificate(PDO $db, array $input): array {
    $name = preg_replace('/\s+/', ' ', trim((string)($input['cert_name'] ?? '')));
    if ($name === '') rejectInput('Please name the certificate.');
    requireFieldLengths(['Certificate name' => [$name, 60]]);
    requireValidText('Certificate name', $name);
    $areas = array_values(array_unique(array_filter(array_map(fn($a) => trim((string)$a), (array)($input['areas'] ?? [])))));
    if (!$areas) rejectInput('Choose at least one subject area for the certificate.');
    $departments = $db->prepare("SELECT department_name FROM departments");
    $departments->execute();
    $knownDepts = array_flip($departments->fetchAll(PDO::FETCH_COLUMN));
    foreach ($areas as $area) {
        if (!isset($knownDepts[$area])) rejectInput("Unknown subject area {$area}. Reload the department list.");
    }
    if (!isset($input['subjects']) || !is_array($input['subjects'])) rejectInput('Choose a certificate scope.');
    $subjects = array_values(array_unique(array_map(fn($c) => strtoupper(trim((string)$c)), $input['subjects'])));
    if (in_array('', $subjects, true)) rejectInput('Select valid catalog subject codes.');
    if ($subjects) {
        $marks = implode(',', array_fill(0, count($subjects), '?'));
        $areaStmt = $db->prepare("SELECT UPPER(subject_code) AS code, department FROM subject_catalog WHERE UPPER(subject_code) IN ($marks)");
        $areaStmt->execute($subjects);
        $catalogAreas = [];
        foreach ($areaStmt->fetchAll() as $row) $catalogAreas[$row['code']] = $row['department'];
        foreach ($subjects as $code) {
            if (!isset($catalogAreas[$code])) rejectInput("{$code} is not in the Subject Catalog.");
            if (!in_array($catalogAreas[$code], $areas, true)) rejectInput("{$code} is in {$catalogAreas[$code]}, which this certificate doesn't cover. Tick that area or untick the subject.");
        }
    }
    return [$name, $areas, $subjects];
}

function loadAvailability(PDO $db): array {
    $map = [];
    foreach ($db->query("SELECT user_id, available_days, available_shifts FROM users WHERE employment_status = 'Part-time' AND available_days <> '' AND available_shifts <> ''")->fetchAll() as $row) {
        $map[(int)$row['user_id']] = ['days' => explode(',', $row['available_days']), 'shifts' => explode(',', $row['available_shifts'])];
    }
    return $map;
}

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
    $rule = collegeLabRule($program, $code);
    if ($rule) {
        $item['units'] = $rule['lecture'] + $rule['labUnits'];
        $item['labUnits'] = $rule['labUnits'];
        $item['lecHours'] = $rule['lecture'];
        $item['labHours'] = $rule['labHours'];
        $item['type'] = 'lab';
    }
    return [
        'code' => $code,
        'name' => $name,
        'units' => $units = requireIntInRange('Units', $item['units'] ?? 3, 1, 7),
        'labUnits' => isset($item['labUnits']) && $item['labUnits'] !== '' ? min(requireIntInRange('Lab units', $item['labUnits'], 0, 7), $units) : null,
        'lecHours' => requireValidHours('Lecture hours', $item['lecHours'] ?? 0),
        'labHours' => requireValidHours('Lab hours', $item['labHours'] ?? 0),
        'type' => in_array($item['type'] ?? '', ['lecture', 'lab', 'pe', 'special'], true) ? $item['type'] : 'lecture',
        'program' => $program,
        'year' => requireValidYearLevel($item['year'] ?? 1)
    ];
}

function requireProgramFitsLevel(string $level, string $program, int $year): void {
    $isShs = $level === 'shs';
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

function requireProgramFitsTerm(PDO $db, int $termId, string $program, int $year): void {
    requireProgramFitsLevel(termSchoolLevel($db, $termId), $program, $year);
}

function requireHomeRoomFits(PDO $db, string $homeRoom, int $students, string $who): void {
    if ($homeRoom === '') {
        return;
    }
    $roomSeats = $db->prepare("SELECT capacity FROM classrooms WHERE room_name_number = ?");
    $roomSeats->execute([$homeRoom]);
    $seats = $roomSeats->fetchColumn();
    if ($seats === false) {
        rejectInput("Room {$homeRoom} no longer exists. Please pick another home room.");
    }
    if ((int)$seats < $students) {
        rejectInput("{$homeRoom} seats {$seats}, but {$who} has {$students} students. Pick a bigger home room.");
    }
}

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

// Check the proposed dates together, so editing a whole year's terms is atomic.
function requireSafeTermDates(PDO $db, array $changes): void {
    if (!$changes) return;
    $terms = [];
    foreach ($db->query("SELECT term_id, term_name, start_date, end_date FROM school_terms ORDER BY term_id FOR UPDATE")->fetchAll() as $t) {
        $terms[(int)$t['term_id']] = $t;
    }
    $changedIds = array_keys($changes);
    $marks = implode(',', array_fill(0, count($changedIds), '?'));
    $find = $db->prepare("SELECT DISTINCT a.term_id AS first_term, b.term_id AS second_term,
            a.subject_code, a.section_name, a.day_of_week, a.start_time
        FROM schedules a JOIN schedules b ON a.term_id < b.term_id
            AND a.day_of_week = b.day_of_week AND a.start_time < b.end_time AND a.end_time > b.start_time
            AND (a.room_id = b.room_id OR a.faculty_id = b.faculty_id)
        WHERE a.term_id IN ({$marks}) OR b.term_id IN ({$marks})");
    $find->execute(array_merge($changedIds, $changedIds));
    foreach ($find->fetchAll() as $c) {
        $a = $terms[(int)$c['first_term']] ?? null;
        $b = $terms[(int)$c['second_term']] ?? null;
        if (!$a || !$b) continue;
        $before = $a['start_date'] <= $b['end_date'] && $a['end_date'] >= $b['start_date'];
        [$aStart, $aEnd] = $changes[(int)$a['term_id']] ?? [$a['start_date'], $a['end_date']];
        [$bStart, $bEnd] = $changes[(int)$b['term_id']] ?? [$b['start_date'], $b['end_date']];
        if (!$before && $aStart <= $bEnd && $aEnd >= $bStart) {
            if ($db->inTransaction()) $db->rollBack();
            jsonResponse(['success' => false, 'message' => "These dates make {$a['term_name']} and {$b['term_name']} overlap, but their timetables share a room or teacher on {$c['day_of_week']} at " . substr($c['start_time'], 0, 5) . '. Move the conflicting classes first. No changes were made.'], 409);
        }
    }
}

function saveScheduleSnapshot(PDO $db, int $termId): void {
    $find = $db->prepare("SELECT room_id, faculty_id, subject_code, subject_category, section_name, day_of_week, start_time, end_time, ai_generated, is_locked FROM schedules WHERE term_id = ? OR term_id IS NULL");
    $find->execute([$termId]);
    $rows = $find->fetchAll();
    $db->prepare("INSERT INTO schedule_snapshots (term_id, saved_at, schedule_json) VALUES (?, NOW(), ?)
        ON CONFLICT (term_id) DO UPDATE SET saved_at = EXCLUDED.saved_at, schedule_json = EXCLUDED.schedule_json")->execute([$termId, json_encode($rows, JSON_THROW_ON_ERROR)]);
}

// optimistic lock: a save based on an older schedule_version is refused (409)
function lockScheduleVersion(PDO $db, int $termId, $expected): int {
    $lock = $db->prepare("SELECT schedule_version FROM school_terms WHERE term_id = ? FOR UPDATE");
    $lock->execute([$termId]);
    $version = $lock->fetchColumn();
    if ($version === false) {
        if ($db->inTransaction()) $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'That school term no longer exists. Please reload and try again.'], 400);
    }
    $current = (int)$version;
    if ($expected !== null && (int)$expected !== $current) {
        $db->rollBack();
        jsonResponse(['success' => false, 'code' => 'SCHEDULE_VERSION_CONFLICT', 'message' => 'The saved timetable changed since you opened it. Review the latest saved timetable before trying again.'], 409);
    }
    return $current + 1;
}

// Lock shared calendars in the same order before reading bookings. Waiting writers
// recheck the committed timetable in a separate statement under READ COMMITTED.
function lockTimetableForWrite(PDO $db, int $termId, $expected): int {
    $lock = $db->prepare("SELECT o.term_id, o.start_date, o.end_date, o.term_name
        FROM school_terms t JOIN school_terms o ON o.term_id = t.term_id
            OR (o.start_date <= t.end_date AND o.end_date >= t.start_date)
            OR ((o.start_date IS NULL OR o.end_date IS NULL OR o.start_date >= o.end_date)
                AND (EXISTS (SELECT 1 FROM schedules s WHERE s.term_id = o.term_id)
                  OR EXISTS (SELECT 1 FROM schedule_publications p WHERE p.term_id = o.term_id)))
        WHERE t.term_id = ? ORDER BY o.term_id FOR UPDATE OF o");
    $lock->execute([$termId]);
    foreach ($lock->fetchAll() as $term) {
        if ($term['start_date'] && $term['end_date'] && $term['start_date'] < $term['end_date']) continue;
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => "Check the start and end dates for {$term['term_name']}. A valid date range is required to check shared rooms and teachers."], 409);
    }
    return lockScheduleVersion($db, $termId, $expected);
}

// swaps a term's timetable for $rows after the version and clash checks, keeping the old one for Undo
function replaceTermSchedule(PDO $db, int $termId, array $rows, $expectedVersion): void {
    lockTimetableForWrite($db, $termId, $expectedVersion);
    requireScheduleResources($db, $rows);
    requireNoNewClashesOrOverloads($db, $rows, $termId, allowOverload: true);
    saveScheduleSnapshot($db, $termId);
    $db->prepare("DELETE FROM schedules WHERE term_id = ? OR term_id IS NULL")->execute([$termId]);
    insertScheduleRows($db, $rows);
    bumpScheduleVersion($db, $termId);
}

function bumpScheduleVersion(PDO $db, int $termId): void {
    $db->prepare("UPDATE school_terms SET schedule_version = schedule_version + 1 WHERE term_id = ?")->execute([$termId]);
}

function insertScheduleRows(PDO $db, array $rows): void {
    if (!$rows) return;
    $rowPlaceholder = '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
    foreach (array_chunk($rows, 150) as $chunk) {
        $params = [];
        foreach ($chunk as $row) {
            foreach (array_pad(array_slice($row, 0, 11), 11, 0) as $val) {
                $params[] = $val;
            }
        }
        $ins = $db->prepare(
            "INSERT INTO schedules (term_id, room_id, faculty_id, subject_code, subject_category, section_name, day_of_week, start_time, end_time, ai_generated, is_locked) VALUES "
            . implode(', ', array_fill(0, count($chunk), $rowPlaceholder))
        );
        $ins->execute($params);
    }
}

function termScheduleRows(PDO $db, int $termId): array {
    $find = $db->prepare("SELECT s.*, c.room_name_number, TRIM(CONCAT(u.first_name, ' ', u.last_name)) AS faculty_name
        FROM schedules s JOIN classrooms c ON s.room_id = c.room_id JOIN users u ON s.faculty_id = u.user_id
        WHERE s.term_id = ? ORDER BY s.day_of_week, s.start_time");
    $find->execute([$termId]);
    return $find->fetchAll();
}

function publishedScheduleRows(PDO $db, int $termId): ?array {
    $find = $db->prepare("SELECT schedule_json FROM schedule_publications WHERE term_id = ?");
    $find->execute([$termId]);
    $json = $find->fetchColumn();
    return $json === false ? null : (json_decode((string)$json, true) ?: []);
}

function timetablePublicationIssues(PDO $db, int $termId, array $rows): array {
    $find = $db->prepare("SELECT a.section_code, a.program, a.shift, a.student_count, t.subject_code, t.units, t.lecture_hours, t.lab_hours, t.subject_type, c.department
        FROM academic_sections a LEFT JOIN term_subjects t ON t.term_id = a.term_id
            AND t.program = a.program AND t.year_level = a.year_level AND t.is_included = 1
        LEFT JOIN subject_catalog c ON UPPER(c.subject_code) = UPPER(TRIM(t.subject_code))
        WHERE a.term_id = ? AND a.is_included = 1 ORDER BY a.section_code, t.subject_code");
    $find->execute([$termId]);
    $requirements = $find->fetchAll();
    if (!$requirements) return ['Add at least one section before publishing.'];

    [$rooms, $hasTourismLab] = scheduleRoomInventory($db);
    $subjects = [];
    foreach ($requirements as $subject) {
        $subjects[strtoupper($subject['section_code'])][strtoupper($subject['subject_code'] ?? '')] = $subject;
    }
    $meetings = [];
    $issues = [];
    [$concurrent, $otherRows] = concurrentTimetableRows($db, $termId, published: true);
    $timingRows = array_map('timetableCheckRow', $rows);
    foreach ($timingRows as $row) {
        foreach ($otherRows as $other) {
            if (!concurrentBookingConflict($row, $other)) continue;
            $issues[] = crossBookingMessage($db, $row, $other, $concurrent[$other[0]]);
            break;
        }
    }
    $timing = timetableTimingIssue($timingRows, termSchoolLevel($db, $termId) === 'shs');
    if ($timing) $issues[] = $timing;
    foreach ($rows as $row) {
        $section = strtoupper($row['section_name']);
        $code = strtoupper($row['subject_code']);
        $subject = $subjects[$section][$code] ?? null;
        $room = $rooms[(int)$row['room_id']] ?? null;
        if (!$subject || !$room) {
            $issues[] = "{$section} {$code} needs a valid section, subject and room.";
            continue;
        }
        $problem = scheduleShiftProblem($subject, $code, $row['day_of_week'], $row['start_time'], $row['end_time'])
            ?? scheduleRoomProblem($room, $subject, $subject, $hasTourismLab);
        if ($problem) $issues[] = $problem;
        $meetings[$section][$code][] = $row;
    }

    foreach ($requirements as $subject) {
        $section = $subject['section_code'];
        $code = $subject['subject_code'];
        if ($code === null) {
            $issues[] = "{$section} has no included curriculum subjects.";
            continue;
        }
        [$lecture, $lab] = scheduleSubjectMinutes($subject);
        $scheduled = [0, 0];
        foreach ($meetings[strtoupper($section)][strtoupper($code)] ?? [] as $row) {
            $room = $rooms[(int)$row['room_id']] ?? null;
            if ($room === null) continue;
            $part = $lab > 0 && scheduleRoomIsLab($room, $subject['program'], $hasTourismLab, $subject) ? 1 : 0;
            $scheduled[$part] += max(0, strtotime($row['end_time']) - strtotime($row['start_time']));
        }
        foreach ([$lecture, $lab] as $part => $required) {
            $difference = $required * 60 - $scheduled[$part];
            if ($difference === 0) continue;
            $minutes = (int)ceil(abs($difference) / 60);
            $label = $part === 1 ? 'lab' : ($lab > 0 ? 'lecture' : 'class');
            $reason = $difference > 0 ? "needs {$minutes} more" : "has {$minutes} extra";
            $issues[] = "{$section} {$code} {$reason} {$label} " . ($minutes === 1 ? 'minute.' : 'minutes.');
        }
    }
    return $issues;
}

// copies the current timetable into schedule_publications, which is what faculty see
function publishTermSchedule(PDO $db, int $termId, string $by, bool $force = false): array {
    $before = publishedScheduleRows($db, $termId);
    $rows = termScheduleRows($db, $termId);
    if (!$force) {
        $issues = timetablePublicationIssues($db, $termId, $rows);
        if ($issues) {
            $db->rollBack();
            jsonResponse(['success' => false, 'error' => 'Complete the timetable before publishing. ' . $issues[0], 'issues' => $issues], 409);
        }
    }
    $db->prepare("INSERT INTO schedule_publications (term_id, published_version, published_at, published_by, schedule_json)
            SELECT term_id, schedule_version, NOW(), ?, ? FROM school_terms WHERE term_id = ?
        ON CONFLICT (term_id) DO UPDATE SET published_version = EXCLUDED.published_version, published_at = EXCLUDED.published_at,
            published_by = EXCLUDED.published_by, schedule_json = EXCLUDED.schedule_json")->execute([$by, json_encode($rows), $termId]);
    return [$before, $rows];
}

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
