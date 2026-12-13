<?php
// Both features retry the same transient failures. Preserve their individual
// timeouts and key placement, and let each endpoint interpret the response.
function requestGemini(array $payload, string $apiKey, bool $forSchedule): array {
    $models = [getenv('GEMINI_MODEL') ?: 'gemini-flash-lite-latest', 'gemini-3.5-flash'];
    $body = json_encode($payload);
    $headers = ['Content-Type: application/json'];
    if ($forSchedule) $headers[] = 'x-goog-api-key: ' . $apiKey;

    foreach ($models as $attempt => $model) {
        $url = "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent";
        if (!$forSchedule) $url .= '?key=' . urlencode($apiKey);
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $body,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_TIMEOUT => $forSchedule ? 45 : 40,
            CURLOPT_SSL_VERIFYPEER => true,
        ]);
        if ($forSchedule || $attempt === 0) curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 10);
        if (PHP_OS_FAMILY === 'Windows') curl_setopt($ch, CURLOPT_SSL_OPTIONS, CURLSSLOPT_NATIVE_CA);
        $response = curl_exec($ch);
        $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        if (!$error && !in_array($status, [404, 429, 500, 503], true)) break;
    }
    return [$response, $status, $error];
}
