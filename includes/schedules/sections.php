<?php

if ($action === 'save_default_loads') {
    requireAdminRole();
    $loads = [];
    foreach (['Full-time' => 'full', 'Part-time' => 'part'] as $status => $key) {
        $min = requireIntInRange("{$status} minimum load", $input["{$key}_min"] ?? null, 0, 40);
        $max = requireIntInRange("{$status} maximum load", $input["{$key}_max"] ?? null, 3, 40);
        if ($min > $max) {
            jsonResponse(['success' => false, 'message' => "The {$status} minimum load can't be more than its maximum."], 400);
        }
        $loads[$status] = ['min' => $min, 'max' => $max];
    }
    $db->prepare("INSERT INTO app_settings (setting_key, setting_value) VALUES ('default_loads', ?)
            ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value")->execute([json_encode($loads)]);
    jsonResponse(['success' => true, 'message' => 'Default loads saved']);
}

if ($action === 'save_section_plan') {
    requireAdminRole();
    $find = $db->prepare("SELECT section_id, term_id, section_code, student_count FROM academic_sections WHERE section_id = ?");
    $find->execute([(int)($input['section_id'] ?? 0)]);
    $section = $find->fetch();
    if (!$section) {
        jsonResponse(['success' => false, 'message' => 'That section no longer exists. Please reload and try again.'], 404);
    }
    $homeRoom = trim((string)($input['home_room'] ?? ''));
    requireHomeRoomFits($db, $homeRoom, (int)$section['student_count'], $section['section_code']);
    $level = termSchoolLevel($db, (int)$section['term_id']);
    $qualifications = loadQualifications($db);
    $findTeacher = $db->prepare("SELECT user_id, CONCAT(first_name, ' ', last_name) AS name, teaching_level FROM users WHERE email = ? AND role IN ('faculty', 'program-head') LIMIT 1");
    $plan = [];
    foreach ((array)($input['subject_teachers'] ?? []) as $code => $email) {
        $code = strtoupper(trim((string)$code));
        $email = trim((string)$email);
        if ($code === '' || $email === '') continue;
        requireFieldLengths(['Subject code' => [$code, 20], 'Instructor email' => [$email, 100]]);
        $findTeacher->execute([$email]);
        $teacher = $findTeacher->fetch();
        if (!$teacher) {
            jsonResponse(['success' => false, 'message' => "The instructor chosen for {$code} no longer has a faculty account. Please choose another."], 400);
        }
        if (empty($qualifications[(int)$teacher['user_id']][$code])) {
            jsonResponse(['success' => false, 'message' => "{$teacher['name']} has no FCC certificate covering {$code}'s subject area, so they can't be chosen for it."], 400);
        }
        $teaches = $teacher['teaching_level'] ?: 'tertiary';
        if ($teaches !== 'mixed' && $teaches !== $level) {
            jsonResponse(['success' => false, 'message' => "{$teacher['name']} isn't set to teach " . ($level === 'shs' ? 'Senior High School' : 'college') . ' classes, so they can\'t be chosen for this section.'], 400);
        }
        $plan[$code] = $email;
    }
    $db->prepare("UPDATE academic_sections SET home_room = ?, subject_teachers = ? WHERE section_id = ?")
        ->execute([$homeRoom !== '' ? $homeRoom : null, $plan ? json_encode($plan) : null, (int)$section['section_id']]);
    jsonResponse(['success' => true, 'message' => 'Rooms and instructors saved']);
}

// Section updates and any confirmed removals must succeed or fail together.
function removeConfirmedMeetings(PDO $db, int $termId, array $affected, array $input): void {
    $confirmed = $input['confirm_unschedule'] ?? 0;
    if ($confirmed !== count($affected) || ($affected && !isset($input['expected_version']))) {
        $db->rollBack();
        $reason = $affected[0]['problem'] ?? 'The affected classes changed.';
        jsonResponse(['success' => false, 'message' => $reason . ' Review the affected classes before saving.'], 409);
    }
    if (!$affected) return;
    $delete = $db->prepare("DELETE FROM schedules WHERE term_id = ? AND schedule_id = ? AND is_locked = 0");
    foreach ($affected as $row) {
        $delete->execute([$termId, $row['schedule_id']]);
        if (!$delete->rowCount()) {
            $db->rollBack();
            jsonResponse(['success' => false, 'message' => 'A class is locked or has changed. Review the timetable before saving.'], 409);
        }
    }
}

if ($action === 'save_section') {
    $section_id = (int)($input['section_id'] ?? 0);
    $term_id = (int)($input['term_id'] ?? 1);
    $section_code = trim($input['section_code'] ?? '');
    $section_name = trim($input['section_name'] ?? '');
    $program = trim($input['program'] ?? 'BSIT');
    $year_level = (int)($input['year_level'] ?? 1);
    $student_count = (int)($input['student_count'] ?? 35);
    $shift = trim($input['shift'] ?? 'AM');
    if (!isset(SHIFT_WINDOWS[$shift])) rejectInput('Choose AM, MIDSHIFT or PM.');

    if (!$section_code || !$section_name) {
        jsonResponse(['success' => false, 'message' => 'Section code and name are required'], 400);
    }
    requireFieldLengths(['Section code' => [$section_code, 20], 'Section name' => [$section_name, 50], 'Program' => [$program, 20]]);
    requireValidCode('Section code', $section_code);
    requireValidText('Section name', $section_name);
    requireValidProgram($program);
    requireIntInRange('Student count', $student_count, 1, 60);
    requireValidYearLevel($year_level);
    if ($section_id <= 0) {
        requireTermExists($db, $term_id);
    } else {
        $sectionTerm = $db->prepare("SELECT term_id FROM academic_sections WHERE section_id = ?");
        $sectionTerm->execute([$section_id]);
        $term_id = (int)$sectionTerm->fetchColumn();
        if (!$term_id) {
            jsonResponse(['success' => false, 'message' => 'That section no longer exists. Please reload and try again.'], 404);
        }
    }
    requireProgramFitsTerm($db, $term_id, $program, $year_level);

    $homeRoom = trim((string)($input['home_room'] ?? ''));
    requireHomeRoomFits($db, $homeRoom, $student_count, 'this section');
    $homeRoom = $homeRoom !== '' ? $homeRoom : null;

    $adviser = trim((string)($input['adviser'] ?? ''));
    if ($adviser !== '') {
        $findAdviser = $db->prepare("SELECT CONCAT(first_name, ' ', last_name) AS name, teaching_level FROM users WHERE email = ? AND role IN ('faculty', 'program-head') LIMIT 1");
        $findAdviser->execute([$adviser]);
        $adviserRow = $findAdviser->fetch();
        if (!$adviserRow) {
            jsonResponse(['success' => false, 'message' => 'That adviser no longer has a faculty account. Please pick another adviser.'], 400);
        }
        $sectionLevel = termSchoolLevel($db, $term_id);
        $adviserLevel = $adviserRow['teaching_level'] ?: 'tertiary';
        if ($adviserLevel !== 'mixed' && $adviserLevel !== $sectionLevel) {
            $levelName = $sectionLevel === 'shs' ? 'Senior High School' : 'college';
            jsonResponse(['success' => false, 'message' => "{$adviserRow['name']} isn't set to teach {$levelName} classes, so they can't advise this section. Change their teaching level in Faculty Profiles or pick another adviser."], 400);
        }
    }
    $adviser = $adviser !== '' ? $adviser : null;

    $dupSection = $db->prepare("SELECT section_id FROM academic_sections WHERE UPPER(section_code) = UPPER(?) AND term_id = ? AND section_id != ?");
    $dupSection->execute([$section_code, $term_id, $section_id]);
    if ($dupSection->fetch()) {
        jsonResponse(['success' => false, 'message' => "Section code {$section_code} already exists in this term."], 409);
    }

    if ($section_id > 0) {
        $db->beginTransaction();
        $nextVersion = lockScheduleVersion($db, $term_id, $input['expected_version'] ?? null);
        $findCode = $db->prepare("SELECT section_code FROM academic_sections WHERE section_id = ? FOR UPDATE");
        $findCode->execute([$section_id]);
        $previousCode = $findCode->fetchColumn();
        if ($previousCode === false) {
            $db->rollBack();
            jsonResponse(['success' => false, 'message' => 'The section no longer exists. Reload and try again.'], 409);
        }

        // Check the proposed section against its current classes, before changing any records.
        $assigned = $db->prepare("SELECT s.schedule_id, s.subject_code, s.day_of_week, s.start_time, s.end_time,
                r.room_name_number, r.room_type, r.capacity, t.subject_type, t.units, t.lecture_hours, t.lab_hours,
                t.subject_code AS included_code
            FROM schedules s JOIN classrooms r ON r.room_id = s.room_id
            LEFT JOIN term_subjects t ON t.term_id = s.term_id AND t.program = ? AND t.year_level = ?
                AND UPPER(t.subject_code) = UPPER(s.subject_code) AND t.is_included = 1
            WHERE s.term_id = ? AND UPPER(s.section_name) = UPPER(?)");
        $assigned->execute([$program, $year_level, $term_id, $previousCode]);
        $section = compact('section_code', 'shift', 'program', 'student_count');
        $hasTourism = (bool)$db->query("SELECT 1 FROM classrooms WHERE room_type = 'Special'
            AND LOWER(room_name_number) LIKE '%tourism%' LIMIT 1")->fetchColumn();
        $affected = [];
        foreach ($assigned->fetchAll() as $row) {
            $problem = scheduleShiftProblem($section, $row['subject_code'], $row['day_of_week'], $row['start_time'], $row['end_time'])
                ?? ($row['included_code'] === null ? "{$row['subject_code']} is outside this curriculum."
                    : scheduleRoomProblem($row, $row, $section, $hasTourism));
            if (!$problem) continue;
            $affected[] = ['schedule_id' => $row['schedule_id'], 'problem' => $problem];
        }
        removeConfirmedMeetings($db, $term_id, $affected, $input);
        $stmt = $db->prepare("UPDATE academic_sections SET section_code=?, section_name=?, program=?, year_level=?, student_count=?, adviser=?, shift=?, home_room=? WHERE section_id=?");
        $stmt->execute([$section_code, $section_name, $program, $year_level, $student_count, $adviser, $shift, $homeRoom, $section_id]);
        if ($previousCode !== '' && $previousCode !== $section_code) {
            $db->prepare("UPDATE schedules SET section_name = ? WHERE section_name = ? AND term_id = ?")->execute([$section_code, $previousCode, $term_id]);
        }
        $changed = $affected || $previousCode !== $section_code;
        if ($changed) bumpScheduleVersion($db, $term_id);
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'Section updated',
            'schedule_version' => $changed ? $nextVersion : $nextVersion - 1]);
    } else {
        $stmt = $db->prepare("INSERT INTO academic_sections (term_id, section_code, section_name, program, year_level, student_count, adviser, shift, home_room) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
        $stmt->execute([$term_id, $section_code, $section_name, $program, $year_level, $student_count, $adviser, $shift, $homeRoom]);
        jsonResponse(['success' => true, 'message' => 'Section created', 'section_id' => $db->lastInsertId()]);
    }
}

if ($action === 'auto_generate_sections') {
    $programs = is_array($input['programs'] ?? null) ? $input['programs'] : ['BSIT'];
    $years = is_array($input['years'] ?? null) ? $input['years'] : [1];
    $sec_count = (int)($input['sections_per_group'] ?? 2);
    $student_count = (int)($input['students_per_section'] ?? 35);
    $term_id = (int)($input['term_id'] ?? 1);

    if ($sec_count < 1 || $sec_count > 26 || $student_count < 1 || $student_count > 60) {
        jsonResponse(['success' => false, 'message' => 'Enter between 1 and 26 sections, with 1 to 60 students each.'], 400);
    }
    foreach ($programs as $prog) {
        requireValidProgram($prog);
    }
    requireTermExists($db, $term_id);
    $offers = fn($prog, $yr) => !isset(PROGRAM_YEARS[$prog]) || in_array((int)$yr, PROGRAM_YEARS[$prog], true);
    foreach ($programs as $prog) {
        foreach ($years as $yr) {
            if (!$offers($prog, $yr)) continue;
            requireProgramFitsTerm($db, $term_id, (string)$prog, requireValidYearLevel($yr));
        }
    }

    $letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
    $created = 0;
    $db->beginTransaction();
    $nextVersion = lockScheduleVersion($db, $term_id, $input['expected_version'] ?? null);
    $tooSmall = $db->prepare("SELECT s.schedule_id, s.section_name, c.room_name_number FROM schedules s
        JOIN classrooms c ON c.room_id = s.room_id WHERE s.term_id = ? AND c.capacity < ?");
    $tooSmall->execute([$term_id, $student_count]);
    $bySection = [];
    foreach ($tooSmall->fetchAll() as $row) {
        $row['problem'] = "{$row['room_name_number']} cannot seat {$student_count} students.";
        $bySection[strtoupper($row['section_name'])][] = $row;
    }
    $affected = [];
    foreach ($programs as $prog) {
        foreach ($years as $yr) {
            if (!$offers($prog, $yr)) continue;
            for ($i = 0; $i < $sec_count; $i++) {
                $letter = $letters[$i] ?? (string)($i + 1);
                $prefix = sectionCodePrefix((string)$prog);
                if ((int)$yr >= 11) {
                    $code = "{$prefix}{$yr}-{$letter}";
                } else {
                    $code = "{$prefix}{$yr}" . str_pad((string)($i + 1), 2, "0", STR_PAD_LEFT) . "A";
                }
                $name = "{$prog} {$yr}{$letter}";

                $check = $db->prepare("SELECT section_id FROM academic_sections WHERE UPPER(section_code) = UPPER(?) AND term_id = ?");
                $check->execute([$code, $term_id]);
                if ($existingId = (int)$check->fetchColumn()) {
                    foreach ($bySection[strtoupper($code)] ?? [] as $row) $affected[$row['schedule_id']] = $row;
                    $upd = $db->prepare("UPDATE academic_sections SET student_count=?, section_name=? WHERE section_id=?");
                    $upd->execute([$student_count, $name, $existingId]);
                } else {
                    $ins = $db->prepare("INSERT INTO academic_sections (term_id, section_code, section_name, program, year_level, student_count) VALUES (?, ?, ?, ?, ?, ?)");
                    $ins->execute([$term_id, $code, $name, $prog, $yr, $student_count]);
                    $created++;
                }
            }
        }
    }
    removeConfirmedMeetings($db, $term_id, array_values($affected), $input);
    if ($affected) bumpScheduleVersion($db, $term_id);
    $db->commit();
    jsonResponse(['success' => true, 'message' => "Auto-generation completed ({$created} sections created)",
        'schedule_version' => $affected ? $nextVersion : $nextVersion - 1]);
}

if ($action === 'delete_section') {
    $section_id = (int)($input['section_id'] ?? 0);
    $findSection = $db->prepare("SELECT section_code, term_id FROM academic_sections WHERE section_id = ?");
    $findSection->execute([$section_id]);
    $section = $findSection->fetch();
    if ($section) {
        $db->beginTransaction();
        $db->prepare("DELETE FROM schedules WHERE section_name = ? AND term_id = ?")->execute([$section['section_code'], $section['term_id']]);
        $db->prepare("DELETE FROM academic_sections WHERE section_id = ?")->execute([$section_id]);
        bumpScheduleVersion($db, (int)$section['term_id']);
        $db->commit();
    }
    jsonResponse(['success' => true, 'message' => 'Section deleted']);
}
