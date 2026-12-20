<?php
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
if ($path !== '/' && $path !== '/index.php') {
    header('Location: /');
    exit;
}

function renderView(string $file): string {
    return preg_replace_callback('/^([ \t]*)<!-- @include ([\w\/.-]+) -->\n/m', function (array $match): string {
        return preg_replace('/^(?=.)/m', $match[1], renderView($match[2]));
    }, file_get_contents(__DIR__ . '/views/' . $file));
}

header('Cache-Control: no-cache');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: strict-origin-when-cross-origin');
echo preg_replace_callback('#(assets/(?:css|js)/[a-z_/]+\.(?:css|js))"#', function (array $match): string {
    $file = __DIR__ . '/' . $match[1];
    return $match[1] . (is_file($file) ? '?v=' . filemtime($file) : '') . '"';
}, renderView('dashboard.html'));
