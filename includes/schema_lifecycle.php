<?php
// makes sure every table exists (sql/schema_pg.sql, which also adds the subject areas and their FCC certificates once).
// api/schedules.php loads this once per SCHEMA_VERSION, with its $db connection. school years, terms, subjects,
// sections, rooms and teachers are entered in the app; nothing else is added here.
if (!isset($db) || !($db instanceof PDO)) { http_response_code(404); exit; }

try {
    ensureSchema($db);
    // once, when publishing arrives: every timetable already made is published as it is, so faculty keep seeing it
    if (!$db->query("SELECT COUNT(*) FROM app_settings WHERE setting_key = 'publications_seeded'")->fetchColumn()) {
        $db->beginTransaction();
        $terms = $db->query("SELECT DISTINCT s.term_id FROM schedules s WHERE s.term_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM schedule_publications p WHERE p.term_id = s.term_id)")->fetchAll(PDO::FETCH_COLUMN);
        foreach ($terms as $termId) {
            publishTermSchedule($db, (int)$termId, 'Published when publishing was added');
        }
        $db->exec("INSERT INTO app_settings (setting_key, setting_value) VALUES ('publications_seeded', '1') ON CONFLICT (setting_key) DO NOTHING");
        $db->commit();
    }
    $db->prepare("INSERT INTO app_settings (setting_key, setting_value) VALUES ('schema_lifecycle', ?)
        ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value")->execute([SCHEMA_VERSION]);
} catch (\Throwable $e) {
    // the app keeps running on the tables it has; the reason goes to the server log
    if ($db->inTransaction()) $db->rollBack();
    error_log('Schema setup failed: ' . $e->getMessage());
}
