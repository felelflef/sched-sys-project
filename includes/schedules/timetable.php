<?php
// api/schedules.php actions: saving a term's timetable (generate and every edit) and restoring the previous one.
// included by api/schedules.php, which has already checked the login and set $db, $input and $action.

// ─── 5. BULK BASELINE PERSISTENCE ───
if ($action === 'generate_baseline' || $action === 'bulk_save_schedules') {
    $schedules = is_array($input['schedules'] ?? null) ? $input['schedules'] : [];
    $term_id = (int)($input['term_id'] ?? 0);
    if (!$term_id) {
        jsonResponse(['success' => false, 'message' => 'term_id is required to save schedules'], 400);
    }
    // only an edit save may empty a term, for example after deleting its last class
    if (empty($schedules) && $action !== 'bulk_save_schedules') {
        jsonResponse(['success' => false, 'message' => 'No schedules provided for baseline save'], 400);
    }

    // qualifications apply once the shared data has been published
    $rows = resolveScheduleRows($db, $schedules, $term_id, isStatePublished($db) ? loadQualifications($db) : null);

    // AI drafts must have no clashes at all; manual edits may still save with a warning
    if (!empty($input['strict'])) {
        foreach ($rows as $i => $a) {
            foreach (array_slice($rows, $i + 1) as $b) {
                if ($a[6] === $b[6] && $a[7] < $b[8] && $a[8] > $b[7] && ($a[1] === $b[1] || $a[2] === $b[2] || $a[5] === $b[5])) {
                    jsonResponse(['success' => false, 'message' => "This draft has a clash on {$a[6]} at {$a[7]}. No changes were made."], 409);
                }
            }
        }
    }

    $db->beginTransaction();
    try {
        $newVersion = lockScheduleVersion($db, $term_id, $input['expected_version'] ?? null);
        // safety net: an edit changes a few classes, so an edit save that would wipe out most of a term is refused
        // (replacing a whole term is done by generate, which can be undone)
        if ($action === 'bulk_save_schedules') {
            $countExisting = $db->prepare("SELECT COUNT(*) FROM schedules WHERE term_id = ?");
            $countExisting->execute([$term_id]);
            $existing = (int)$countExisting->fetchColumn();
            if ($existing - count($rows) > 10 && count($rows) < $existing / 2) {
                $db->rollBack();
                jsonResponse(['success' => false, 'message' => 'This change would remove ' . ($existing - count($rows)) . ' classes at once, so it was stopped and nothing was changed. Reload the page and try again.'], 409);
            }
        }
        // checked inside the lock, against the rows actually saved now
        requireNoNewClashesOrOverloads($db, $rows, $term_id);
        // a full regenerate can be undone; ordinary edits don't replace the undo copy
        if ($action !== 'bulk_save_schedules') {
            saveScheduleSnapshot($db, $term_id);
        } else {
            // the log says which classes changed; a save that changed nothing isn't logged
            setActivitySummary(describeScheduleChanges($db, $term_id, $rows));
        }
        // replace this term only. NULL rows are old records saved before terms were tracked.
        $del = $db->prepare("DELETE FROM schedules WHERE term_id = ? OR term_id IS NULL");
        $del->execute([$term_id]);
        insertScheduleRows($db, $rows);
        bumpScheduleVersion($db, $term_id);
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'Baseline schedules successfully persisted to database', 'count' => count($schedules), 'schedule_version' => $newVersion]);
    } catch (Exception $e) {
        $db->rollBack();
        error_log('schedules.php baseline: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'Failed to save the schedule. No changes were made.'], 500);
    }
}

// undo generate: puts back the timetable copy saved in schedule_snapshots, rechecking it against today's rooms and teachers
if ($action === 'restore_schedule') {
    $term_id = (int)($input['term_id'] ?? 0);
    $findSnapshot = $db->prepare("SELECT schedule_json FROM schedule_snapshots WHERE term_id = ?");
    $findSnapshot->execute([$term_id]);
    $saved = json_decode((string)$findSnapshot->fetchColumn(), true);
    if (!$saved) {
        jsonResponse(['success' => false, 'message' => 'There is no earlier schedule to restore for this term.'], 404);
    }

    // rooms, teachers or rules may have changed since the copy was made
    $roomIds = array_flip($db->query("SELECT room_id FROM classrooms")->fetchAll(PDO::FETCH_COLUMN));
    $userIds = array_flip($db->query("SELECT user_id FROM users")->fetchAll(PDO::FETCH_COLUMN));
    $qualifications = isStatePublished($db) ? loadQualifications($db) : null;
    $availability = loadAvailability($db);
    $rows = [];
    foreach ($saved as $r) {
        $facultyId = (int)$r['faculty_id'];
        $valid = isset($roomIds[$r['room_id']]) && isset($userIds[$r['faculty_id']])
            && ($qualifications === null || !empty($qualifications[$facultyId][strtoupper($r['subject_code'])]))
            && (!isset($availability[$facultyId]) || isWithinAvailability($availability[$facultyId], $r['day_of_week'], $r['start_time'], $r['end_time']));
        if (!$valid) {
            jsonResponse(['success' => false, 'message' => "The earlier schedule can't be restored because {$r['section_name']} {$r['subject_code']} no longer meets the current rooms, qualifications or availability."], 409);
        }
        $rows[] = [$term_id, (int)$r['room_id'], $facultyId, $r['subject_code'], $r['subject_category'], $r['section_name'], $r['day_of_week'], $r['start_time'], $r['end_time'], (int)$r['ai_generated'], (int)($r['is_locked'] ?? 0)];
    }

    $db->beginTransaction();
    try {
        lockScheduleVersion($db, $term_id, $input['expected_version'] ?? null);
        saveScheduleSnapshot($db, $term_id); // restoring can itself be undone
        $db->prepare("DELETE FROM schedules WHERE term_id = ? OR term_id IS NULL")->execute([$term_id]);
        insertScheduleRows($db, $rows);
        bumpScheduleVersion($db, $term_id);
        $db->commit();
        jsonResponse(['success' => true, 'message' => 'Previous schedule restored']);
    } catch (Exception $e) {
        $db->rollBack();
        error_log('schedules.php restore: ' . $e->getMessage());
        jsonResponse(['success' => false, 'message' => 'Could not restore the schedule. No changes were made.'], 500);
    }
}

// ─── publishing: faculty see the published copy of a term's timetable ───
if ($action === 'publish_schedule' || $action === 'discard_unpublished') {
    if (($_SESSION['role'] ?? '') !== 'admin') {
        jsonResponse(['success' => false, 'error' => 'Only the Academic Head/Admin can publish a timetable or discard its unpublished changes.'], 403);
    }
    $term_id = (int)($input['term_id'] ?? 0);
    requireTermExists($db, $term_id);
    $termLabel = activityTerm($db, $term_id);
}

// publish: copies the live timetable into schedule_publications (what faculty see), locked so a save can't land halfway
if ($action === 'publish_schedule') {
    $by = trim(($_SESSION['first_name'] ?? '') . ' ' . ($_SESSION['last_name'] ?? ''));
    $db->beginTransaction();
    try {
        // holds the term while it is copied, so a save can't land halfway
        lockScheduleVersion($db, $term_id, $input['expected_version'] ?? null);
        [$before, $after] = publishTermSchedule($db, $term_id, $by);
        $db->commit();
    } catch (Exception $e) {
        $db->rollBack();
        error_log('schedules.php publish: ' . $e->getMessage());
        jsonResponse(['success' => false, 'error' => 'Could not publish the timetable. Nothing was changed.'], 500);
    }
    $difference = scheduleDifference($before ?? [], $after);
    $changed = $difference['teachers'];
    setActivitySummary("Published the timetable of {$termLabel} (" . activityCount(count($after), 'class') . '; '
        . ($before === null ? 'first publish' : activityCount(count($changed), 'teacher') . ' with changes') . ')');

    // each teacher whose classes changed can be told by email, with their classes as published now
    $emailed = 0;
    $emailErrors = [];
    require_once __DIR__ . '/../mailer.php';
    if (!empty($input['notify']) && $changed && mailConfigured()) {
        $marks = implode(',', array_fill(0, count($changed), '?'));
        $people = $db->prepare("SELECT user_id, first_name, last_name, email FROM users WHERE user_id IN ({$marks})");
        $people->execute(array_keys($changed));
        [$smtp, $openError] = smtpOpen();
        if (!$smtp) {
            $emailErrors[] = $openError;
        } else {
            foreach ($people->fetchAll() as $p) {
                $theirs = array_values(array_filter($after, fn($c) => (int)$c['faculty_id'] === (int)$p['user_id']));
                [$subject, $body] = timetableChangedEmail($p['first_name'], $termLabel, $theirs);
                $error = smtpSendMessage($smtp, $p['email'], trim("{$p['first_name']} {$p['last_name']}"), $subject, $body);
                if ($error === null) $emailed++; else $emailErrors[] = "{$p['email']}: {$error}";
            }
            smtpClose($smtp);
        }
    }
    jsonResponse(['success' => true, 'data' => [
        'classes' => count($after),
        'teachersChanged' => array_values(array_filter($changed)),
        'emailed' => $emailed,
        'emailErrors' => $emailErrors,
        'mailConfigured' => mailConfigured()
    ]]);
}

// puts the live timetable back to the published copy (rooms and teachers must still exist and qualify)
if ($action === 'discard_unpublished') {
    $published = publishedScheduleRows($db, $term_id);
    if ($published === null) {
        jsonResponse(['success' => false, 'error' => "{$termLabel} has never been published, so there is nothing to go back to."], 404);
    }
    $roomIds = array_flip($db->query("SELECT room_id FROM classrooms")->fetchAll(PDO::FETCH_COLUMN));
    $userIds = array_flip($db->query("SELECT user_id FROM users")->fetchAll(PDO::FETCH_COLUMN));
    $rows = [];
    foreach ($published as $r) {
        if (!isset($roomIds[$r['room_id']]) || !isset($userIds[$r['faculty_id']])) {
            jsonResponse(['success' => false, 'error' => "The published timetable can't be brought back because the room or teacher of {$r['section_name']} {$r['subject_code']} no longer exists."], 409);
        }
        $rows[] = [$term_id, (int)$r['room_id'], (int)$r['faculty_id'], $r['subject_code'], $r['subject_category'], $r['section_name'], $r['day_of_week'], $r['start_time'], $r['end_time'], (int)$r['ai_generated'], (int)($r['is_locked'] ?? 0)];
    }
    $db->beginTransaction();
    try {
        lockScheduleVersion($db, $term_id, $input['expected_version'] ?? null);
        saveScheduleSnapshot($db, $term_id); // undo last generate can bring the discarded changes back
        $db->prepare("DELETE FROM schedules WHERE term_id = ? OR term_id IS NULL")->execute([$term_id]);
        insertScheduleRows($db, $rows);
        bumpScheduleVersion($db, $term_id);
        // the live timetable matches the published one again
        $db->prepare("UPDATE schedule_publications SET published_version = (SELECT schedule_version FROM school_terms WHERE term_id = ?) WHERE term_id = ?")->execute([$term_id, $term_id]);
        $db->commit();
    } catch (Exception $e) {
        $db->rollBack();
        error_log('schedules.php discard: ' . $e->getMessage());
        jsonResponse(['success' => false, 'error' => 'Could not discard the changes. Nothing was changed.'], 500);
    }
    jsonResponse(['success' => true, 'data' => ['classes' => count($rows)]]);
}
