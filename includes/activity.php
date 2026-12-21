<?php

$GLOBALS['activity_pending'] = null;

function expectActivity(?PDO $db, string $area, string $action, array $input = []): void {
    try {
        $described = describeActivity($db, "{$area}:{$action}", $input);
    } catch (\Throwable $e) {
        error_log('activity describe: ' . $e->getMessage());
        $described = null;
    }
    if (!$described) {
        $GLOBALS['activity_pending'] = null;
        return;
    }
    $GLOBALS['activity_pending'] = [
        'category' => $described[0],
        'summary' => $described[1],
        'email' => (string)($_SESSION['email'] ?? ''),
        'name' => trim(($_SESSION['first_name'] ?? '') . ' ' . ($_SESSION['last_name'] ?? '')),
        'role' => (string)($_SESSION['role'] ?? '')
    ];
}

function setActivitySummary(string $summary): void {
    if ($GLOBALS['activity_pending']) {
        $GLOBALS['activity_pending']['summary'] = $summary;
    }
}

function recordPendingActivity(): void {
    $entry = $GLOBALS['activity_pending'];
    $GLOBALS['activity_pending'] = null;
    if (!$entry || $entry['summary'] === '' || $entry['email'] === '') {
        return;
    }
    $values = [
        mb_substr($entry['email'], 0, 100),
        mb_substr($entry['name'] !== '' ? $entry['name'] : $entry['email'], 0, 101),
        mb_substr($entry['role'], 0, 20),
        $entry['category'],
        mb_substr($entry['summary'], 0, 500)
    ];
    try {
        getDB()->prepare("INSERT INTO activity_log (user_email, user_name, user_role, category, summary) VALUES (?, ?, ?, ?, ?)")->execute($values);
    } catch (\Throwable $e) {
        error_log('activity record: ' . $e->getMessage());
    }
}

function activityRow(?PDO $db, string $sql, array $params): ?array {
    if (!$db) return null;
    try {
        $stmt = $db->prepare($sql);
        $stmt->execute($params);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return $row ?: null;
    } catch (\Throwable $e) {
        return null;
    }
}

function activityLookup(?PDO $db, string $sql, array $params): string {
    if (!$db) return '';
    try {
        $stmt = $db->prepare($sql);
        $stmt->execute($params);
        return (string)($stmt->fetchColumn() ?: '');
    } catch (\Throwable $e) {
        return '';
    }
}

function activityTerm(?PDO $db, $termId): string {
    $label = activityLookup($db, "SELECT CONCAT(t.term_name, ' ', y.year_code) FROM school_terms t JOIN school_years y ON y.year_id = t.year_id WHERE t.term_id = ?", [(int)$termId]);
    return $label !== '' ? $label : 'a term';
}

function activityPerson(?PDO $db, $email): string {
    $name = activityLookup($db, "SELECT CONCAT(first_name, ' ', last_name) FROM users WHERE email = ?", [(string)$email]);
    return $name !== '' ? "{$name} ({$email})" : (string)$email;
}

function activityYearLevel($year): string {
    $n = (int)$year;
    return $n >= 11 ? "Grade {$n}" : "Year {$n}";
}

function activityCount(int $n, string $word): string {
    return $n . ' ' . $word . ($n === 1 ? '' : (str_ends_with($word, 's') ? 'es' : 's'));
}

function describeActivity(?PDO $db, string $key, array $in): ?array {
    $text = fn($name) => trim((string)($in[$name] ?? ''));
    switch ($key) {
        case 'backup:download': return ['Accounts', 'Downloaded a full database backup'];
        case 'backup:restore': return ['Accounts', 'Restored the database from a backup'];

        case 'auth:login': return ['Sign-in', 'Signed in'];
        case 'auth:logout': return ['Sign-in', 'Signed out'];
        case 'auth:change_password': return ['Accounts', 'Changed their own password'];
        case 'auth:admin_reset_password': return ['Accounts', 'Reset the password of ' . activityPerson($db, $text('email'))];

        case 'users:add': return ['Accounts', 'Created a ' . roleName((string)($in['role'] ?? 'faculty')) . " account for {$text('first_name')} {$text('last_name')} ({$text('email')})"];
        case 'users:edit_user': return ['Accounts', 'Updated the account of ' . activityPerson($db, $text('email'))];
        case 'users:import_faculty': return ($in['mode'] ?? '') === 'save' ? ['Accounts', 'Imported or updated faculty accounts from a file'] : null;
        case 'users:delete':
        case 'users:delete_by_email':
            $email = $text('email') !== '' ? $text('email') : activityLookup($db, "SELECT email FROM users WHERE user_id = ?", [(int)($in['user_id'] ?? 0)]);
            return ['Accounts', 'Removed the account of ' . activityPerson($db, $email)];

        case 'rooms:add': return ['Resources', "Added room {$text('room_name_number')} ({$text('room_type')}, " . (int)($in['capacity'] ?? 0) . ' seats)'];
        case 'rooms:edit': return ['Resources', "Updated room {$text('room_name_number')} ({$text('room_type')}, " . (int)($in['capacity'] ?? 0) . ' seats)'];
        case 'rooms:delete':
            $room = activityLookup($db, "SELECT room_name_number FROM classrooms WHERE room_id = ?", [(int)($in['room_id'] ?? 0)]);
            return ['Resources', 'Removed room ' . ($room !== '' ? $room : '#' . (int)($in['room_id'] ?? 0))];

        case 'schedules:save_faculty_availability':
            $hasMin = isset($in['min_load']) && $in['min_load'] !== '' && $in['min_load'] !== null;
            return ['Resources', 'Updated the status, availability and max load of ' . activityPerson($db, $text('email')) . " ({$text('status')}, " . ($hasMin ? (int)$in['min_load'] . '–' : '') . (int)($in['max_load'] ?? 0) . ' units)'];
        case 'schedules:save_catalog_subject':
            $code = strtoupper($text('subject_code'));
            $orig = strtoupper($text('original_code'));
            $exists = activityLookup($db, "SELECT 1 FROM subject_catalog WHERE subject_code = ? OR (? <> '' AND subject_code = ?) LIMIT 1", [$code, $orig, $orig]) !== '';
            return ['Resources', ($exists ? 'Updated' : 'Added') . " subject {$code} – {$text('subject_title')} " . ($exists ? 'in' : 'to') . ' the Subject Catalog'];
        case 'schedules:save_certificate':
            $chosenSubjects = count((array)($in['subjects'] ?? []));
            return ['Resources', ((int)($in['cert_id'] ?? 0) > 0 ? 'Updated' : 'Created') . " the FCC certificate \"{$text('cert_name')}\" (" . implode(', ', array_map('strval', (array)($in['areas'] ?? [])))
                . ($chosenSubjects ? ', ' . activityCount($chosenSubjects, 'chosen subject') : ', all subjects') . ')'];
        case 'schedules:delete_certificate':
            $cert = activityLookup($db, "SELECT cert_name FROM fcc_certificates WHERE cert_id = ?", [(int)($in['cert_id'] ?? 0)]);
            return ['Resources', 'Deleted the FCC certificate' . ($cert !== '' ? " \"{$cert}\"" : '')];

        case 'schedules:delete_catalog_subject': return ['Resources', 'Removed subject ' . strtoupper($text('subject_code')) . ' from the Subject Catalog'];
        case 'schedules:import_catalog': return ($in['mode'] ?? '') === 'save' ? ['Resources', 'Imported subjects into the Subject Catalog from a file'] : null;
        case 'schedules:save_departments': return ['Resources', 'Updated the list of departments (' . activityCount(count((array)($in['departments'] ?? [])), 'department') . ')'];
        case 'schedules:save_subject_set':
            return ['Resources', ((int)($in['set_id'] ?? 0) > 0 ? 'Updated' : 'Created') . " the saved subject set \"{$text('set_name')}\" (" . activityCount(count((array)($in['items'] ?? [])), 'subject') . ')'];
        case 'schedules:delete_subject_set':
            $set = activityLookup($db, "SELECT set_name FROM subject_sets WHERE set_id = ?", [(int)($in['set_id'] ?? 0)]);
            return ['Resources', 'Removed the saved subject set' . ($set !== '' ? " \"{$set}\"" : '')];

        case 'schedules:save_school_year':
            return ['Setup', ((int)($in['year_id'] ?? 0) > 0 ? 'Updated' : 'Added') . " school year {$text('year_code')}"];
        case 'schedules:set_active_year':
            return ['Setup', 'Made ' . (activityLookup($db, "SELECT year_code FROM school_years WHERE year_id = ?", [(int)($in['year_id'] ?? 0)]) ?: 'a school year') . ' the active school year'];
        case 'schedules:delete_school_year':
            return ['Setup', 'Deleted school year ' . (activityLookup($db, "SELECT year_code FROM school_years WHERE year_id = ?", [(int)($in['year_id'] ?? 0)]) ?: '#' . (int)($in['year_id'] ?? 0))];
        case 'schedules:save_term':
            $year = activityLookup($db, "SELECT year_code FROM school_years WHERE year_id = ?", [(int)($in['year_id'] ?? 0)]);
            return ['Setup', ((int)($in['term_id'] ?? 0) > 0 ? 'Updated' : 'Added') . " the term {$text('term_name')}" . ($year !== '' ? " for {$year}" : '')];
        case 'schedules:set_active_term': return ['Setup', 'Made ' . activityTerm($db, $in['term_id'] ?? 0) . ' the active term'];
        case 'schedules:save_term_excluded_rooms': return ['Setup', 'Updated included rooms for ' . activityTerm($db, $in['term_id'] ?? 0)];
        case 'schedules:save_term_excluded_faculty': return ['Setup', 'Updated included teachers for ' . activityTerm($db, $in['term_id'] ?? 0)];
        case 'schedules:delete_term': return ['Setup', 'Deleted the term ' . activityTerm($db, $in['term_id'] ?? 0)];
        case 'schedules:save_term_subject':
            $where = "{$text('program')} " . activityYearLevel($in['year_level'] ?? 1);
            return ['Setup', (int)($in['subject_id'] ?? 0) > 0
                ? "Updated subject {$text('subject_code')} – {$text('subject_name')} for {$where}"
                : "Added subject {$text('subject_code')} – {$text('subject_name')} to " . activityTerm($db, $in['term_id'] ?? 0) . " for {$where}"];
        case 'schedules:toggle_term_subject':
        case 'schedules:delete_term_subject':
            $row = activityRow($db, "SELECT subject_code, program, year_level, term_id FROM term_subjects WHERE subject_id = ?", [(int)($in['subject_id'] ?? 0)]);
            $subject = $row ? "{$row['subject_code']} for {$row['program']} " . activityYearLevel($row['year_level']) : 'a subject';
            $term = activityTerm($db, $row['term_id'] ?? 0);
            if ($key === 'schedules:delete_term_subject') return ['Setup', "Removed {$subject} from {$term}"];
            $verb = !isset($in['is_included']) ? 'Changed whether' : (!empty($in['is_included']) ? 'Included' : 'Excluded');
            return ['Setup', $verb === 'Changed whether' ? "Changed whether {$subject} is included in {$term}" : "{$verb} {$subject} in {$term}"];
        case 'schedules:set_all_subjects_included':
            return ['Setup', (!empty($in['is_included']) ? 'Included ' : 'Excluded ') . activityCount(count((array)($in['subject_ids'] ?? [])), 'subject') . ' at once'];
        case 'schedules:add_term_subjects': return ['Setup', 'Loaded saved subjects into ' . activityTerm($db, $in['term_id'] ?? 0)];
        case 'schedules:save_section':
            return ['Setup', (int)($in['section_id'] ?? 0) > 0
                ? "Updated section {$text('section_code')} ({$text('program')} " . activityYearLevel($in['year_level'] ?? 1) . ', ' . (int)($in['student_count'] ?? 0) . ' students' . ($text('home_room') !== '' ? ", home room {$text('home_room')}" : '') . ')'
                : "Added section {$text('section_code')} to " . activityTerm($db, $in['term_id'] ?? 0)];
        case 'schedules:save_default_loads':
            return ['Resources', 'Set the default loads: full-time ' . (int)($in['full_min'] ?? 0) . '–' . (int)($in['full_max'] ?? 0) . ' units, part-time ' . (int)($in['part_min'] ?? 0) . '–' . (int)($in['part_max'] ?? 0) . ' units'];
        case 'schedules:save_section_plan':
            $section = activityLookup($db, "SELECT section_code FROM academic_sections WHERE section_id = ?", [(int)($in['section_id'] ?? 0)]) ?: 'a section';
            return ['Schedule', "Updated the room and instructors of section {$section}" . ($text('home_room') !== '' ? " (room {$text('home_room')})" : '')];
        case 'schedules:auto_generate_sections':
            $programs = implode(', ', array_map('strval', (array)($in['programs'] ?? [])));
            $years = implode(', ', array_map('activityYearLevel', (array)($in['years'] ?? [])));
            return ['Setup', 'Created ' . activityCount((int)($in['sections_per_group'] ?? 0), 'section') . " each for {$programs} {$years} in " . activityTerm($db, $in['term_id'] ?? 0)];
        case 'schedules:toggle_section_included':
            $row = activityRow($db, "SELECT section_code, term_id FROM academic_sections WHERE section_id = ?", [(int)($in['section_id'] ?? 0)]);
            $section = ($row['section_code'] ?? '') !== '' ? $row['section_code'] : 'a section';
            $verb = !isset($in['is_included']) ? 'Changed whether' : (!empty($in['is_included']) ? 'Included' : 'Excluded');
            $term = activityTerm($db, $row['term_id'] ?? 0);
            return ['Setup', $verb === 'Changed whether' ? "Changed whether section {$section} is included in {$term}" : "{$verb} section {$section} in {$term}"];
        case 'schedules:set_all_sections_included':
            return ['Setup', (!empty($in['is_included']) ? 'Included ' : 'Excluded ') . activityCount(count((array)($in['section_ids'] ?? [])), 'section') . ' at once'];
        case 'schedules:delete_section':
            $row = activityRow($db, "SELECT section_code, term_id FROM academic_sections WHERE section_id = ?", [(int)($in['section_id'] ?? 0)]);
            $section = ($row['section_code'] ?? '') !== '' ? $row['section_code'] : 'a section';
            return ['Setup', "Deleted section {$section} from " . activityTerm($db, $row['term_id'] ?? 0)];

        case 'schedules:generate_baseline':
            $items = (array)($in['schedules'] ?? []);
            return ['Schedule', 'Generated the schedule for ' . activityTerm($db, $in['term_id'] ?? 0) . ' (' . activityCount(count($items), 'class') . ')'];
        case 'schedules:bulk_save_schedules': return ['Schedule', 'Saved timetable changes for ' . activityTerm($db, $in['term_id'] ?? 0)];
        case 'schedules:restore_schedule': return ['Schedule', 'Undid the last generate for ' . activityTerm($db, $in['term_id'] ?? 0)];
        case 'schedules:publish_schedule': return ['Schedule', 'Published the timetable of ' . activityTerm($db, $in['term_id'] ?? 0)];
        case 'schedules:discard_unpublished': return ['Schedule', 'Discarded the unpublished changes to ' . activityTerm($db, $in['term_id'] ?? 0)];
    }
    return null;
}

function activityLockedClasses(array $classes): string {
    if (count($classes) === 1) return "{$classes[0]['subject']} for {$classes[0]['section']}";
    $sections = array_unique(array_column($classes, 'section'));
    sort($sections);
    $more = count($sections) - 3;
    return activityCount(count($classes), 'class') . ' of ' . implode(', ', array_slice($sections, 0, 3)) . ($more > 0 ? ' and ' . activityCount($more, 'more section') : '');
}

function describeScheduleChanges(PDO $db, int $termId, array $rows): string {
    $find = $db->prepare("SELECT room_id, faculty_id, subject_code, section_name, day_of_week, start_time, end_time, is_locked FROM schedules WHERE term_id = ? OR term_id IS NULL");
    $find->execute([$termId]);
    $old = [];
    foreach ($find->fetchAll() as $r) {
        $c = ['room' => (int)$r['room_id'], 'faculty' => (int)$r['faculty_id'], 'subject' => $r['subject_code'], 'section' => $r['section_name'], 'day' => $r['day_of_week'], 'start' => substr($r['start_time'], 0, 5), 'end' => substr($r['end_time'], 0, 5)];
        $old[implode('|', $c)] = $c + ['locked' => (int)$r['is_locked'] === 1];
    }
    $new = [];
    foreach ($rows as $r) {
        $c = ['room' => (int)$r[1], 'faculty' => (int)$r[2], 'subject' => $r[3], 'section' => $r[5], 'day' => $r[6], 'start' => substr((string)$r[7], 0, 5), 'end' => substr((string)$r[8], 0, 5)];
        $new[implode('|', $c)] = $c + ['locked' => !empty($r[10])];
    }
    $added = array_values(array_diff_key($new, $old));
    $removed = array_values(array_diff_key($old, $new));
    $lockChanged = ['locked' => [], 'unlocked' => []];
    foreach (array_intersect_key($new, $old) as $key => $c) {
        if ($c['locked'] !== $old[$key]['locked']) $lockChanged[$c['locked'] ? 'locked' : 'unlocked'][] = $c;
    }
    $lockParts = [];
    foreach ($lockChanged as $word => $classes) {
        if ($classes) $lockParts[] = "{$word} " . activityLockedClasses($classes);
    }
    if (!$added && !$removed) {
        return $lockParts ? ucfirst(implode(' and ', $lockParts)) . ' in ' . activityTerm($db, $termId) : '';
    }
    $term = activityTerm($db, $termId);

    $rooms = [];
    foreach ($db->query("SELECT room_id, room_name_number FROM classrooms")->fetchAll() as $r) $rooms[(int)$r['room_id']] = $r['room_name_number'];
    $people = [];
    foreach ($db->query("SELECT user_id, CONCAT(first_name, ' ', last_name) AS name FROM users")->fetchAll() as $r) $people[(int)$r['user_id']] = $r['name'];
    $when = fn($c) => "{$c['day']} " . clockLabel($c['start']) . '–' . clockLabel($c['end']) . ', ' . ($rooms[$c['room']] ?? 'a room') . ', ' . ($people[$c['faculty']] ?? 'a professor');

    if (!$lockParts && count($added) === 1 && count($removed) === 1 && $added[0]['subject'] === $removed[0]['subject'] && $added[0]['section'] === $removed[0]['section']) {
        return "Changed {$added[0]['subject']} for {$added[0]['section']} in {$term}: {$when($removed[0])} → {$when($added[0])}";
    }
    $parts = $lockParts;
    foreach ($added as $c) $parts[] = "added {$c['subject']} for {$c['section']} ({$when($c)})";
    foreach ($removed as $c) $parts[] = "removed {$c['subject']} for {$c['section']} ({$when($c)})";
    $shown = array_slice($parts, 0, 3);
    $more = count($parts) - count($shown);
    return "Edited the {$term} timetable: " . implode('; ', $shown) . ($more > 0 ? "; and {$more} more change" . ($more === 1 ? '' : 's') : '');
}
