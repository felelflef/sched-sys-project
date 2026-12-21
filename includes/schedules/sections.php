<?php

if ($action === 'save_default_loads') {
    $loads = [];
    foreach (['Full-time' => 'full', 'Part-time' => 'part'] as $status => $key) {
        $full = $status === 'Full-time';
        $min = requireIntInRange("{$status} minimum load", $input["{$key}_min"] ?? null, $full ? 24 : 0, $full ? 39 : 40);
        $max = requireIntInRange("{$status} maximum load", $input["{$key}_max"] ?? null, $full ? 30 : 3, $full ? 39 : 40);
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
    $entries = [];
    $lookupEmails = [];
    foreach ((array)($input['subject_teachers'] ?? []) as $code => $email) {
        $code = strtoupper(trim((string)$code));
        $email = trim((string)$email);
        if ($code === '' || $email === '') continue;
        requireFieldLengths(['Subject code' => [$code, 20], 'Instructor email' => [$email, 100]]);
        $entries[] = [$code, $email];
        $lookupEmails[strtolower($email)] = strtolower($email);
    }
    $teachersByEmail = [];
    if ($lookupEmails) {
        $marks = implode(',', array_fill(0, count($lookupEmails), '?'));
        $findTeachers = $db->prepare("SELECT user_id, email, TRIM(CONCAT(first_name, ' ', last_name)) AS name, teaching_level FROM users WHERE LOWER(email) IN ({$marks}) AND role IN ('faculty', 'program-head')");
        $findTeachers->execute(array_values($lookupEmails));
        foreach ($findTeachers->fetchAll() as $row) {
            $teachersByEmail[strtolower((string)$row['email'])] = $row;
        }
    }
    $plan = [];
    foreach ($entries as [$code, $email]) {
        $teacher = $teachersByEmail[strtolower($email)] ?? null;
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
    $shift = trim($input['shift'] ?? 'AM');
    if (!isset(SHIFT_WINDOWS[$shift])) rejectInput('Choose AM, MIDSHIFT or PM.');

    if (!$section_code || !$section_name) {
        jsonResponse(['success' => false, 'message' => 'Section code and name are required'], 400);
    }
    requireFieldLengths(['Section code' => [$section_code, 20], 'Section name' => [$section_name, 50], 'Program' => [$program, 20]]);
    requireValidCode('Section code', $section_code);
    requireValidText('Section name', $section_name);
    requireValidProgram($program);
    $student_count = requireIntInRange('Student count', $input['student_count'] ?? 35, 1, 60);
    $year_level = requireValidYearLevel($input['year_level'] ?? 1);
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
        $findAdviser = $db->prepare("SELECT TRIM(CONCAT(first_name, ' ', last_name)) AS name, teaching_level FROM users WHERE email = ? AND role IN ('faculty', 'program-head') LIMIT 1");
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
                t.subject_code AS included_code, sc.department
            FROM schedules s JOIN classrooms r ON r.room_id = s.room_id
            LEFT JOIN term_subjects t ON t.term_id = s.term_id AND t.program = ? AND t.year_level = ?
                AND UPPER(t.subject_code) = UPPER(s.subject_code) AND t.is_included = 1
            LEFT JOIN subject_catalog sc ON UPPER(sc.subject_code) = UPPER(s.subject_code)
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
            $db->prepare("UPDATE schedules SET section_name = ? WHERE UPPER(section_name) = UPPER(?) AND term_id = ?")->execute([$section_code, $previousCode, $term_id]);
            foreach (['schedule_publications', 'schedule_snapshots'] as $jsonTable) {
                rewriteJsonColumn($db, $jsonTable, 'term_id', 'schedule_json', function(array $rows) use ($previousCode, $section_code) {
                    foreach ($rows as &$row) {
                        if (strcasecmp((string)($row['section_name'] ?? ''), $previousCode) === 0) $row['section_name'] = $section_code;
                    }
                    unset($row);
                    return $rows;
                }, "term_id = {$term_id}");
            }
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
    $termQuery = $db->prepare("SELECT term_name, level FROM school_terms WHERE term_id = ?");
    $termQuery->execute([$term_id]);
    $term = $termQuery->fetch(PDO::FETCH_ASSOC);
    $termName = trim($term['term_name']);
    $semester = preg_match('/^(2nd|second|2)\b/i', $termName) ? 2 : (preg_match('/^(1st|first|1)\b/i', $termName) ? 1 : 0);
    $college = $term['level'] !== 'shs';
    if ($college && !isset($input['sections_per_group'])) $sec_count = 3;
    $shifts = ['AM', 'MIDSHIFT', 'PM'];
    $shift = 'AM';
    $existingStmt = $db->prepare("SELECT section_id, UPPER(section_code) AS code_upper, home_room, program, year_level, shift FROM academic_sections WHERE term_id = ?");
    $existingStmt->execute([$term_id]);
    $existingMap = [];
    foreach ($existingStmt->fetchAll() as $ex) {
        $existingMap[$ex['code_upper']] = ['id' => (int)$ex['section_id'], 'home_room' => (string)($ex['home_room'] ?? '')] + $ex;
    }
    $roomCaps = [];
    foreach ($db->query("SELECT room_name_number, capacity FROM classrooms")->fetchAll() as $rm) {
        $roomCaps[$rm['room_name_number']] = (int)$rm['capacity'];
    }
    $upd = $db->prepare("UPDATE academic_sections SET student_count=?, section_name=? WHERE section_id=?");
    $ins = $db->prepare("INSERT INTO academic_sections (term_id, section_code, section_name, program, year_level, student_count, shift) VALUES (?, ?, ?, ?, ?, ?, ?)");
    $affected = [];
    $newCodes = [];
    foreach ($programs as $prog) {
        foreach ($years as $yr) {
            if (!$offers($prog, $yr)) continue;
            if ($college) {
                $prefix = sectionCodePrefix((string)$prog);
                $block = $semester ? ((int)$yr - 1) * 2 + $semester : (int)$yr;
                $groupCreated = 0;
                for ($i = 0; $i < 99 * count($shifts) && $groupCreated < $sec_count; $i++) {
                    $shift = $shifts[$i % count($shifts)];
                    $number = sprintf('%d%02d', $block, intdiv($i, count($shifts)) + 1);
                    $code = $prefix . $number . $shift[0];
                    $upper = strtoupper($code);
                    if (isset($existingMap[$upper])) continue;
                    $ins->execute([$term_id, $code, $prog . $number, $prog, $yr, $student_count, $shift]);
                    $existingMap[$upper] = ['id' => (int)$db->lastInsertId()];
                    $newCodes[] = $code;
                    $groupCreated++;
                    $created++;
                }
                if ($groupCreated < $sec_count) {
                    $db->rollBack();
                    jsonResponse(['success' => false, 'message' => "Not enough available codes for {$prog} year {$yr}."], 409);
                }
                continue;
            }
            for ($i = 0; $i < $sec_count; $i++) {
                $letter = $letters[$i] ?? (string)($i + 1);
                $prefix = sectionCodePrefix((string)$prog);
                $code = "{$prefix}{$yr}-{$letter}";
                $name = "{$prog} {$yr}{$letter}";
                $upper = strtoupper($code);

                if (isset($existingMap[$upper])) {
                    $homeRoom = $existingMap[$upper]['home_room'];
                    if ($homeRoom !== '' && isset($roomCaps[$homeRoom]) && $roomCaps[$homeRoom] < $student_count) {
                        $db->rollBack();
                        jsonResponse(['success' => false, 'message' => "{$homeRoom} seats {$roomCaps[$homeRoom]}, but {$code} would have {$student_count} students. Change its home room or reduce students per section."], 409);
                    }
                    foreach ($bySection[$upper] ?? [] as $row) $affected[$row['schedule_id']] = $row;
                    $upd->execute([$student_count, $name, $existingMap[$upper]['id']]);
                } else {
                    $ins->execute([$term_id, $code, $name, $prog, $yr, $student_count, $shift]);
                    $existingMap[$upper] = ['id' => (int)$db->lastInsertId(), 'home_room' => '', 'program' => $prog, 'year_level' => $yr, 'shift' => $shift];
                    $created++;
                }
            }
        }
    }
    if ($college && isset($input['expected_codes']) && $input['expected_codes'] !== $newCodes) {
        $db->rollBack();
        jsonResponse(['success' => false, 'message' => 'The available section codes changed. Reload and review the preview before generating.'], 409);
    }
    removeConfirmedMeetings($db, $term_id, array_values($affected), $input);
    if (!empty($input['attach_curriculum'])) {
        $incStmt = $db->prepare("UPDATE term_subjects SET is_included = 1 WHERE term_id = ? AND program = ? AND year_level = ?");
        foreach ($programs as $prog) {
            foreach ($years as $yr) {
                if (!$offers($prog, $yr)) continue;
                $incStmt->execute([$term_id, (string)$prog, (int)$yr]);
            }
        }
    }
    $changed = $affected || ($college && $created);
    if ($changed) bumpScheduleVersion($db, $term_id);
    $db->commit();
    jsonResponse(['success' => true, 'message' => "Auto-generation completed ({$created} sections created)",
        'schedule_version' => $changed ? $nextVersion : $nextVersion - 1]);
}

if ($action === 'toggle_section_included') {
    $section_id = (int)($input['section_id'] ?? 0);
    $db->beginTransaction();
    $findSection = $db->prepare("SELECT section_code, term_id, is_included FROM academic_sections WHERE section_id = ? FOR UPDATE");
    $findSection->execute([$section_id]);
    $section = $findSection->fetch();
    if (!$section) {
        $db->rollBack();
        jsonResponse(['success' => false, 'error' => 'That section no longer exists. Please reload and try again.'], 404);
    }
    $termId = (int)$section['term_id'];
    $nextIncluded = isset($input['is_included']) ? ($input['is_included'] ? 1 : 0) : (1 - (int)$section['is_included']);
    lockScheduleVersion($db, $termId, $input['expected_version'] ?? null);
    if (!$nextIncluded) {
        $locked = $db->prepare("SELECT COUNT(*) FROM schedules WHERE term_id = ? AND UPPER(section_name) = UPPER(?) AND is_locked = 1");
        $locked->execute([$termId, $section['section_code']]);
        if ((int)$locked->fetchColumn() > 0) {
            $db->rollBack();
            jsonResponse(['success' => false, 'error' => "{$section['section_code']} has locked classes. Unlock or move them before excluding this section."], 409);
        }
        $del = $db->prepare("DELETE FROM schedules WHERE term_id = ? AND UPPER(section_name) = UPPER(?)");
        $del->execute([$termId, $section['section_code']]);
        if ($del->rowCount() > 0) {
            bumpScheduleVersion($db, $termId);
        }
    }
    $db->prepare("UPDATE academic_sections SET is_included = ? WHERE section_id = ?")->execute([$nextIncluded, $section_id]);
    $db->commit();
    jsonResponse(['success' => true, 'data' => ['section_id' => $section_id, 'is_included' => $nextIncluded]]);
}

if ($action === 'set_all_sections_included') {
    $ids = array_values(array_unique(array_filter(array_map('intval', (array)($input['section_ids'] ?? [])), fn($id) => $id > 0)));
    if (!$ids) {
        jsonResponse(['success' => false, 'error' => 'No sections were selected. No changes were made.'], 400);
    }
    $marks = implode(',', array_fill(0, count($ids), '?'));
    $included = !empty($input['is_included']) ? 1 : 0;
    $db->beginTransaction();
    $find = $db->prepare("SELECT section_id, term_id, section_code FROM academic_sections WHERE section_id IN ($marks) ORDER BY term_id, section_id FOR UPDATE");
    $find->execute($ids);
    $rows = $find->fetchAll();
    if (count($rows) !== count($ids)) {
        $db->rollBack();
        jsonResponse(['success' => false, 'error' => 'A selected section no longer exists. Review the latest section list.'], 409);
    }
    $termIds = array_values(array_unique(array_map(fn($r) => (int)$r['term_id'], $rows)));
    foreach ($termIds as $tid) {
        $ver = $input['expected_versions'][$tid] ?? $input['expected_version'] ?? null;
        lockScheduleVersion($db, $tid, $ver);
    }
    if (!$included) {
        $locked = $db->prepare("SELECT DISTINCT a.section_code FROM schedules s
            JOIN academic_sections a ON a.term_id = s.term_id AND UPPER(a.section_code) = UPPER(s.section_name)
            WHERE a.section_id IN ($marks) AND s.is_locked = 1 ORDER BY a.section_code");
        $locked->execute($ids);
        $lockedCodes = $locked->fetchAll(PDO::FETCH_COLUMN);
        if ($lockedCodes) {
            $db->rollBack();
            $list = implode(', ', array_slice($lockedCodes, 0, 5)) . (count($lockedCodes) > 5 ? '…' : '');
            jsonResponse(['success' => false, 'error' => "Cannot exclude sections with locked classes ({$list}). Unlock or move them first."], 409);
        }
        $del = $db->prepare("DELETE FROM schedules s USING academic_sections a
            WHERE a.section_id IN ($marks) AND s.term_id = a.term_id AND UPPER(s.section_name) = UPPER(a.section_code)
            RETURNING s.term_id");
        $del->execute($ids);
        foreach (array_unique(array_map('intval', $del->fetchAll(PDO::FETCH_COLUMN))) as $tid) {
            bumpScheduleVersion($db, $tid);
        }
    }
    $upd = $db->prepare("UPDATE academic_sections SET is_included = ? WHERE section_id IN ($marks)");
    $upd->execute(array_merge([$included], $ids));
    $db->commit();
    jsonResponse(['success' => true, 'data' => ['section_ids' => $ids, 'is_included' => $included]]);
}

if ($action === 'delete_section') {
    $section_id = (int)($input['section_id'] ?? 0);
    $db->beginTransaction();
    $findSection = $db->prepare("SELECT section_code, term_id FROM academic_sections WHERE section_id = ? FOR UPDATE");
    $findSection->execute([$section_id]);
    $section = $findSection->fetch();
    if ($section) {
        lockScheduleVersion($db, (int)$section['term_id'], $input['expected_version'] ?? null);
        $db->prepare("DELETE FROM schedules WHERE UPPER(section_name) = UPPER(?) AND term_id = ?")->execute([$section['section_code'], $section['term_id']]);
        $db->prepare("DELETE FROM academic_sections WHERE section_id = ?")->execute([$section_id]);
        bumpScheduleVersion($db, (int)$section['term_id']);
    }
    $db->commit();
    jsonResponse(['success' => true, 'message' => 'Section deleted']);
}
