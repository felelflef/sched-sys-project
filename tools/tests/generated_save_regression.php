<?php
// Run with: php tools/tests/generated_save_regression.php (uses synthetic PDO responses and no database).
$cases = [
    'shs_overload_saved', 'college_overload_saved', 'manual_overload_rejected', 'generated_clash_rejected',
    'shs_exact_stretch', 'shs_full_break', 'shs_short_break', 'college_overlaps_shs_break', 'cross_term_clash_rejected',
    'mixed_load_warning', 'stale_generation_rejected', 'restore_overload',
];
if (!isset($argv[1])) {
    $passed = 0;
    foreach ($cases as $case) {
        $process = proc_open([PHP_BINARY, __FILE__, $case], [0 => ['pipe', 'r'], 1 => STDOUT, 2 => STDERR], $pipes);
        if (!is_resource($process)) throw new RuntimeException("Could not start $case");
        fclose($pipes[0]);
        if (proc_close($process) === 0) $passed++;
    }
    echo "$passed/" . count($cases) . " generated save cases passed\n";
    exit($passed === count($cases) ? 0 : 1);
}

require __DIR__ . '/../../includes/functions.php';
require __DIR__ . '/../../includes/schedules/helpers.php';

final class GeneratedSaveStatement extends PDOStatement {
    private array $rows = [];

    public function __construct(private GeneratedSaveDB $db, private string $sql) {}

    public function execute(?array $params = null): bool {
        $this->rows = $this->db->answer($this->sql, $params ?? []);
        return true;
    }

    public function fetch(int $mode = PDO::FETCH_DEFAULT, int $orientation = PDO::FETCH_ORI_NEXT, int $offset = 0): mixed {
        return array_shift($this->rows) ?? false;
    }

    public function fetchColumn(int $column = 0): mixed {
        $row = $this->fetch();
        return $row === false ? false : array_values($row)[$column];
    }

    public function fetchAll(int $mode = PDO::FETCH_DEFAULT, mixed ...$args): array {
        return $mode === PDO::FETCH_COLUMN ? array_map(fn($r) => array_values($r)[0], $this->rows) : $this->rows;
    }
}

final class GeneratedSaveDB extends PDO {
    public bool $committed = false;
    public bool $transaction = false;
    public int $inserts = 0;

    public function __construct(private string $level, private ?array $overlappingRow, private array $snapshot) {}

    public function beginTransaction(): bool { return $this->transaction = true; }
    public function commit(): bool {
        $this->transaction = false;
        return $this->committed = true;
    }
    public function rollBack(): bool {
        $this->transaction = false;
        return true;
    }
    public function inTransaction(): bool { return $this->transaction; }

    public function prepare(string $query, array $options = []): PDOStatement|false {
        return new GeneratedSaveStatement($this, $query);
    }

    public function query(string $query, ?int $fetchMode = null, mixed ...$args): PDOStatement|false {
        $statement = $this->prepare($query);
        $statement->execute();
        return $statement;
    }

    public function answer(string $sql, array $params): array {
        if (str_contains($sql, 'INSERT INTO schedules')) {
            $this->inserts++;
            return [];
        }
        if (str_starts_with($sql, 'SELECT schedule_version')) return [['schedule_version' => 7]];
        if (str_starts_with($sql, 'SELECT schedule_json FROM schedule_snapshots')) {
            return $this->snapshot ? [['schedule_json' => json_encode($this->snapshot)]] : [];
        }
        if (str_contains($sql, 'SELECT o.term_id, o.term_name')) {
            return $this->overlappingRow ? [['term_id' => 2, 'term_name' => 'Concurrent', 'level' => 'shs']] : [];
        }
        if (str_contains($sql, 'FROM schedules WHERE term_id IN')) {
            return $this->overlappingRow ? [$this->overlappingRow] : [];
        }
        if (str_starts_with($sql, 'SELECT level FROM school_terms')) return [['level' => $this->level]];
        if (str_starts_with($sql, 'SELECT term_id FROM school_terms')) return [['term_id' => 1]];
        if (str_starts_with($sql, 'SELECT room_id, room_name_number')) {
            return [['room_id' => 1, 'room_name_number' => 'LR-101', 'room_type' => 'Lecture', 'capacity' => 40]];
        }
        if (str_starts_with($sql, 'SELECT room_id FROM classrooms')) return [['room_id' => 1]];
        if (str_starts_with($sql, 'SELECT user_id, teaching_level')) return [['user_id' => 1, 'teaching_level' => 'mixed']];
        if (str_starts_with($sql, 'SELECT user_id FROM users')) return [['user_id' => 1]];
        if (str_starts_with($sql, 'SELECT user_id, CONCAT')) return [['user_id' => 1, 'name' => 'Test Teacher', 'max_load' => 3]];
        if (str_starts_with($sql, 'SELECT term_id, section_code')) {
            return [['term_id' => 1, 'section_code' => 'TEST1', 'program' => 'BSIT', 'year_level' => 1, 'student_count' => 30]];
        }
        if (str_starts_with($sql, 'SELECT term_id, subject_code')) {
            return [['term_id' => 1, 'subject_code' => 'TEST', 'program' => 'BSIT', 'year_level' => 1,
                'units' => 6, 'lecture_hours' => 4, 'lab_hours' => 0, 'subject_type' => 'lecture', 'is_included' => 1]];
        }
        if (str_starts_with($sql, 'SELECT a.term_id, UPPER(a.section_code)')) {
            return [['term_id' => 1, 'sec' => 'TEST1', 'code' => 'TEST', 'units' => 6,
                'lecture_hours' => 4, 'lab_hours' => 0, 'level' => $this->level]];
        }
        if (str_starts_with($sql, 'SELECT COUNT(*) FROM schedules')) return [['count' => 0]];
        return [];
    }
}

$case = $argv[1];
if (!in_array($case, $cases, true)) exit(2);
$action = match ($case) {
    'manual_overload_rejected' => 'bulk_save_schedules',
    'restore_overload' => 'restore_schedule',
    default => 'generate_baseline',
};
$level = in_array($case, ['college_overload_saved', 'college_overlaps_shs_break', 'mixed_load_warning'], true) ? 'tertiary' : 'shs';
$make = fn($start, $end, $day = 'Mon') => [
    'room_id' => 1, 'faculty_id' => 1, 'subjectCode' => 'TEST', 'section' => 'TEST1',
    'day' => $day, 'startTime' => $start, 'endTime' => $end,
];
$asDb = fn($item) => [
    'term_id' => 2, 'room_id' => 1, 'faculty_id' => 1, 'subject_code' => 'OTHER',
    'subject_category' => 'IT', 'section_name' => 'OTHER1', 'day_of_week' => $item['day'],
    'start_time' => $item['startTime'] . ':00', 'end_time' => $item['endTime'] . ':00',
    'ai_generated' => 0, 'is_locked' => 0,
];

$rows = [$make('06:30', '08:30'), $make('08:30', '10:30')];
$outside = null;
$snapshot = [];
$expected = 200;
$warning = null;
$error = '';
switch ($case) {
    case 'shs_overload_saved': $warning = 4.0; break;
    case 'college_overload_saved': $warning = 6.0; break;
    case 'manual_overload_rejected': $expected = 409; $error = 'max load'; break;
    case 'generated_clash_rejected':
        $rows[1] = $make('08:00', '10:00');
        $expected = 409; $error = 'clash'; break;
    case 'shs_exact_stretch':
        $rows[1] = $make('08:30', '11:00');
        $warning = 4.5; break;
    case 'shs_full_break':
        $rows[] = $make('11:30', '12:30');
        $warning = 5.0; break;
    case 'shs_short_break':
        $rows[] = $make('11:29', '12:29');
        $expected = 409; $error = '4.5 hours'; break;
    case 'college_overlaps_shs_break':
        $outside = $asDb($make('06:30', '11:00'));
        $rows = [$make('11:30', '12:30')];
        $expected = 409; $error = '4.5 hours'; break;
    case 'cross_term_clash_rejected':
        $outside = $asDb($make('08:00', '09:00'));
        $expected = 409; $error = 'already booked'; break;
    case 'mixed_load_warning':
        $outside = $asDb($make('06:30', '08:30', 'Tue'));
        $rows = [$make('08:30', '09:30')];
        $warning = 3.5; break;
    case 'stale_generation_rejected':
        $expected = 409; $error = 'Someone else changed'; break;
    case 'restore_overload':
        $snapshot = array_map($asDb, $rows);
        foreach ($snapshot as &$row) {
            $row['subject_code'] = 'TEST';
            $row['section_name'] = 'TEST1';
        }
        unset($row);
        break;
}
$db = new GeneratedSaveDB($level, $outside, $snapshot);
$input = ['term_id' => 1, 'schedules' => $rows, 'strict' => true, 'expected_version' => $case === 'stale_generation_rejected' ? 6 : 7];

ob_start();
register_shutdown_function(function () use ($db, $case, $expected, $rows, $warning, $error) {
    $raw = ob_get_clean();
    $body = json_decode($raw, true);
    $ok = http_response_code() === $expected && error_get_last() === null;
    if ($expected === 200) {
        $ok = $ok && $db->committed && $db->inserts === count($rows) && ($body['success'] ?? false);
        if ($warning !== null) {
            $entry = $body['data']['load_warnings'][0] ?? [];
            $ok = $ok && ($body['data']['schedule_version'] ?? 0) === 8
                && ($entry['teacher'] ?? '') === 'Test Teacher' && ($entry['limit'] ?? 0) === 3
                && abs(($entry['assigned'] ?? 0) - $warning) < 0.001;
        }
    } else {
        $ok = $ok && !$db->committed && $db->inserts === 0 && str_contains($body['error'] ?? '', $error);
    }
    echo ($ok ? 'PASS ' : 'FAIL ') . $case . ($ok ? '' : ": $raw") . PHP_EOL;
    if (!$ok) exit(1);
});

require __DIR__ . '/../../includes/schedules/timetable.php';
