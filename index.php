<?php
// the dashboard is shown at the main address. any other unknown path returns here.
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
if ($path !== '/' && $path !== '/index.php') {
    header('Location: /');
    exit;
}

// the page is put together from views/: a line <!-- @include path --> becomes that file, indented like the line
function renderView(string $file): string {
    return preg_replace_callback('/^([ \t]*)<!-- @include ([\w\/.-]+) -->\n/m', function (array $match): string {
        return preg_replace('/^(?=.)/m', $match[1], renderView($match[2]));
    }, file_get_contents(__DIR__ . '/views/' . $file));
}

// each script and stylesheet link carries a fingerprint, so browsers fetch new files after an update
header('Cache-Control: no-cache');
echo preg_replace_callback('#(assets/(?:css|js)/[a-z_/]+\.(?:css|js))"#', function (array $match): string {
    $file = __DIR__ . '/' . $match[1];
    return $match[1] . (is_file($file) ? '?v=' . substr(md5_file($file), 0, 8) : '') . '"';
}, renderView('dashboard.html'));
