<?php
require_once __DIR__ . '/../includes/api.php';

requireAnyRole(['admin', 'program-head']);
requireMethod('GET');

$limit = max(1, min(200, (int)($_GET['limit'] ?? 100)));
$before = (int)($_GET['before'] ?? 0);
$category = trim((string)($_GET['category'] ?? ''));
$search = trim((string)($_GET['q'] ?? ''));

$where = [];
$params = [];
if ($before > 0) {
    $where[] = 'log_id < ?';
    $params[] = $before;
}
if (in_array($category, ['Schedule', 'Setup', 'Resources', 'Accounts', 'Sign-in'], true)) {
    $where[] = 'category = ?';
    $params[] = $category;
}
$user = trim((string)($_GET['user'] ?? ''));
if ($user !== '') {
    $where[] = '(strpos(lower(user_name), lower(?)) > 0 OR strpos(lower(user_email), lower(?)) > 0)';
    array_push($params, $user, $user);
}
$from = (string)($_GET['from'] ?? '');
$to = (string)($_GET['to'] ?? '');
foreach ([$from, $to] as $date) {
    if ($date !== '' && (!preg_match('/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/D', $date) ||
        !checkdate((int)substr($date, 5, 2), (int)substr($date, 8), (int)substr($date, 0, 4)))) {
        jsonResponse(['success'=>false, 'error'=>'Choose a valid date.'], 400);
    }
}
if ($from && $to && $from > $to) jsonResponse(['success'=>false,'error'=>'Check the date range.'],400);
if ($from) {
    $where[] = "created_at >= (CAST(? AS date)::timestamp AT TIME ZONE 'Asia/Manila')";
    $params[] = $from;
}
if ($to) {
    $where[] = "created_at < ((CAST(? AS date) + 1)::timestamp AT TIME ZONE 'Asia/Manila')";
    $params[] = $to;
}
if ($search !== '') {
    $like = '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], mb_substr($search, 0, 100)) . '%';
    $where[] = '(summary ILIKE ? OR user_name ILIKE ? OR user_email ILIKE ?)';
    array_push($params, $like, $like, $like);
}

try {
    $stmt = getDB()->prepare(
        "SELECT log_id, CAST(EXTRACT(EPOCH FROM created_at) AS BIGINT) AS at, user_email, user_name, user_role, category, summary FROM activity_log"
        . ($where ? ' WHERE ' . implode(' AND ', $where) : '')
        . " ORDER BY log_id DESC LIMIT {$limit}"
    );
    $stmt->execute($params);
    jsonResponse(['success' => true, 'data' => $stmt->fetchAll()]);
} catch (PDOException $e) {
    if (($e->errorInfo[0] ?? '') === '42P01') {
        jsonResponse(['success' => true, 'data' => []]);
    }
    error_log('activity.php: ' . $e->getMessage());
    jsonResponse(['success' => false, 'error' => 'Could not load the activity log. Please try again.'], 500);
}
