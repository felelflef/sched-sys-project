<?php
/**
 * Sends plain-text email through an SMTP account (MAIL_* settings in .env) with PHP's own network functions, so no
 * library is needed. Used to send new accounts their sign-in details.
 *
 * Every message travels encrypted: STARTTLS (MAIL_ENCRYPTION=tls, port 587) or SSL from the start (ssl, port 465),
 * with the server's certificate checked. An unencrypted connection (none) is refused unless the mail server is on
 * this PC, which is only for testing with a local mail catcher.
 */

function mailConfigured(): bool {
    return MAIL_HOST !== '' && MAIL_FROM !== '';
}

/** The certificate authorities file PHP checks mail servers against: php.ini's openssl.cafile or curl.cainfo, or XAMPP's. */
function mailCaFile(): ?string {
    foreach ([ini_get('openssl.cafile'), ini_get('curl.cainfo'), getenv('MAIL_CA_FILE') ?: '', 'C:/xampp/apache/bin/curl-ca-bundle.crt'] as $file) {
        if (is_string($file) && $file !== '' && is_readable($file)) return $file;
    }
    return null;
}

/**
 * Opens a signed-in SMTP connection. Returns [connection, null], or [null, why it failed]. The reason is safe to
 * show: it never contains the password.
 */
function smtpOpen(): array {
    if (!mailConfigured()) return [null, 'Email is not set up yet (MAIL_HOST and MAIL_FROM in .env).'];
    $encryption = in_array(MAIL_ENCRYPTION, ['tls', 'ssl', 'none'], true) ? MAIL_ENCRYPTION : 'tls';
    $onThisPc = in_array(strtolower(MAIL_HOST), ['127.0.0.1', 'localhost', '::1'], true);
    if ($encryption === 'none' && !$onThisPc) {
        return [null, 'MAIL_ENCRYPTION=none is only allowed for a mail server on this PC. Use tls (port 587) or ssl (port 465).'];
    }
    $ssl = ['verify_peer' => true, 'verify_peer_name' => true, 'peer_name' => MAIL_HOST, 'SNI_enabled' => true];
    if ($ca = mailCaFile()) $ssl['cafile'] = $ca;
    $context = stream_context_create(['ssl' => $ssl]);
    $errno = 0;
    $errstr = '';
    $socket = @stream_socket_client(($encryption === 'ssl' ? 'ssl://' : 'tcp://') . MAIL_HOST . ':' . MAIL_PORT, $errno, $errstr, 15, STREAM_CLIENT_CONNECT, $context);
    if (!$socket) {
        return [null, 'Could not reach the mail server ' . MAIL_HOST . ':' . MAIL_PORT . ($errstr !== '' ? " ({$errstr})" : '') . '. Check MAIL_HOST, MAIL_PORT and the internet connection.'];
    }
    stream_set_timeout($socket, 20);
    $smtp = ['socket' => $socket];
    $fail = function (string $what, string $reply) use (&$smtp): array {
        smtpClose($smtp);
        return [null, "The mail server refused {$what}" . ($reply !== '' ? ': ' . mb_substr($reply, 0, 200) : '.')];
    };

    [$code, $reply] = smtpRead($smtp);
    if ($code !== 220) return $fail('the connection', $reply);
    // The name this PC gives itself, as SMTP expects (letters, digits, dots and hyphens only)
    $hello = preg_replace('/[^A-Za-z0-9.-]/', '', (string)gethostname()) ?: 'localhost';
    if ($err = smtpCommand($smtp, "EHLO {$hello}", [250])) return $fail('the greeting', $err);
    if ($encryption === 'tls') {
        if ($err = smtpCommand($smtp, 'STARTTLS', [220])) return $fail('encryption (STARTTLS)', $err);
        if (!@stream_socket_enable_crypto($socket, true, STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT | STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT)) {
            return $fail('the encrypted connection', 'its certificate could not be checked' . (mailCaFile() ? '' : ' (PHP has no certificate authorities file: set openssl.cafile in php.ini)'));
        }
        if ($err = smtpCommand($smtp, "EHLO {$hello}", [250])) return $fail('the greeting', $err);
    }
    if (MAIL_USERNAME !== '') {
        if ($err = smtpCommand($smtp, 'AUTH LOGIN', [334])) return $fail('sign-in', $err);
        if ($err = smtpCommand($smtp, base64_encode(MAIL_USERNAME), [334])) return $fail('sign-in', $err);
        if ($err = smtpCommand($smtp, base64_encode(MAIL_PASSWORD), [235])) return $fail('the username or password (MAIL_USERNAME, MAIL_PASSWORD)', $err);
    }
    return [$smtp, null];
}

/** Reads one reply, which may run over several lines ("250-..." then "250 ..."). Returns [code, text]. */
function smtpRead(array $smtp): array {
    $text = '';
    while (($line = fgets($smtp['socket'], 1024)) !== false) {
        $text .= $line;
        if (strlen($line) < 4 || $line[3] === ' ') break;
    }
    return [(int)substr($text, 0, 3), trim($text)];
}

/** Sends a command; null when the reply code is one expected, otherwise the server's reply. */
function smtpCommand(array $smtp, string $command, array $expected): ?string {
    if (@fwrite($smtp['socket'], $command . "\r\n") === false) return 'the connection was closed';
    [$code, $reply] = smtpRead($smtp);
    return in_array($code, $expected, true) ? null : ($reply !== '' ? $reply : 'no answer');
}

function smtpClose(array $smtp): void {
    if (!is_resource($smtp['socket'] ?? null)) return;
    @fwrite($smtp['socket'], "QUIT\r\n");
    @fclose($smtp['socket']);
}

/** "=?UTF-8?B?...?=" for header text that isn't plain ASCII */
function mailHeaderText(string $text): string {
    $text = str_replace(["\r", "\n"], ' ', $text);
    return preg_match('/^[\x20-\x7E]*$/', $text) ? $text : '=?UTF-8?B?' . base64_encode($text) . '?=';
}

/** Sends one message on an open connection; null when the server accepted it, otherwise why not. */
function smtpSendMessage(array $smtp, string $to, string $toName, string $subject, string $body): ?string {
    if (!filter_var($to, FILTER_VALIDATE_EMAIL) || preg_match('/[\r\n<>]/', $to)) return 'The email address is not valid.';
    if ($err = smtpCommand($smtp, 'MAIL FROM:<' . MAIL_FROM . '>', [250])) return 'The mail server refused the sender ' . MAIL_FROM . ": {$err}";
    if ($err = smtpCommand($smtp, "RCPT TO:<{$to}>", [250, 251])) {
        smtpCommand($smtp, 'RSET', [250]);
        return "The mail server refused the address {$to}: {$err}";
    }
    if ($err = smtpCommand($smtp, 'DATA', [354])) return "The mail server refused the message: {$err}";
    $domain = substr(strrchr(MAIL_FROM, '@') ?: '@localhost', 1);
    $headers = [
        'Date: ' . date('r'),
        'From: "' . str_replace('"', "'", mailHeaderText(MAIL_FROM_NAME)) . '" <' . MAIL_FROM . '>',
        'To: "' . str_replace('"', "'", mailHeaderText($toName)) . "\" <{$to}>",
        'Subject: ' . mailHeaderText($subject),
        'Message-ID: <' . bin2hex(random_bytes(12)) . "@{$domain}>",
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        // Base64 keeps every line short and never starts one with a dot, which SMTP would treat as the end
        'Content-Transfer-Encoding: base64',
    ];
    $body = str_replace(["\r\n", "\r"], "\n", $body);
    $data = implode("\r\n", $headers) . "\r\n\r\n" . rtrim(chunk_split(base64_encode(str_replace("\n", "\r\n", $body)), 76, "\r\n")) . "\r\n.";
    if ($err = smtpCommand($smtp, $data, [250])) return "The mail server refused the message: {$err}";
    return null;
}

/** Opens a connection, sends one message and closes it. Null when sent, otherwise why not. */
function sendMail(string $to, string $toName, string $subject, string $body): ?string {
    [$smtp, $error] = smtpOpen();
    if (!$smtp) return $error;
    $result = smtpSendMessage($smtp, $to, $toName, $subject, $body);
    smtpClose($smtp);
    return $result;
}

/**
 * The address to sign in at: APP_URL from .env, or the address the admin is using. "localhost" only works on this
 * PC, so it becomes this PC's network name, which other PCs on the school network can open.
 */
function appSignInUrl(): string {
    if (APP_URL !== '') return APP_URL;
    $host = (string)($_SERVER['HTTP_HOST'] ?? '');
    if (!preg_match('/^[A-Za-z0-9.\-]+(:\d{1,5})?$|^\[[0-9a-fA-F:]+\](:\d{1,5})?$/', $host)) $host = '';
    $name = strtolower(preg_replace('/:\d+$/', '', $host));
    if ($name === '' || in_array($name, ['localhost', '127.0.0.1', '[::1]'], true)) {
        $port = (int)($_SERVER['SERVER_PORT'] ?? 80);
        return 'http://' . strtolower((string)gethostname() ?: 'localhost') . ($port && $port !== 80 ? ":{$port}" : '');
    }
    $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https';
    return ($https ? 'https' : 'http') . "://{$host}";
}

/** The subject and text of a new account's email: who they are, where to sign in, and the temporary password. */
function accountEmail(array $user, string $temporaryPassword): array {
    $role = roleName((string)($user['role'] ?? 'faculty'));
    $lines = [
        "Hello {$user['first_name']},",
        '',
        'An account has been created for you on the STI Marikina Classroom Scheduling System.',
        '',
        "  Role: {$role}",
    ];
    if (!empty($user['department'])) $lines[] = "  Department: {$user['department']}";
    array_push($lines,
        '  Sign in at: ' . appSignInUrl(),
        "  Email: {$user['email']}",
        "  Temporary password: {$temporaryPassword}",
        '',
        'When you first sign in you will be asked to choose your own password; the temporary one then stops working.',
        'The sign-in link works on the school network.',
        '',
        "If you weren't expecting this email, please tell the school's Academic Head/Admin.",
        '',
        MAIL_FROM_NAME
    );
    return ['Your STI Scheduling System account', implode("\n", $lines)];
}

/** The email telling a teacher their timetable changed: their classes as published now. */
function timetableChangedEmail(string $firstName, string $termLabel, array $classes): array {
    $order = array_flip(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
    usort($classes, fn($a, $b) => ($order[$a['day_of_week']] ?? 9) <=> ($order[$b['day_of_week']] ?? 9) ?: strcmp((string)$a['start_time'], (string)$b['start_time']));
    $time = fn($t) => date('g:i A', strtotime((string)$t));
    $lines = ["Hello {$firstName},", '', "Your timetable for {$termLabel} has been updated and published.", ''];
    if ($classes) {
        $lines[] = 'Your classes now:';
        foreach ($classes as $c) {
            $lines[] = "  {$c['day_of_week']} {$time($c['start_time'])}-{$time($c['end_time'])}  {$c['subject_code']}  {$c['section_name']}  Room {$c['room_name_number']}";
        }
    } else {
        $lines[] = 'You have no classes in this term now.';
    }
    array_push($lines, '', 'See it any time at ' . appSignInUrl() . ' (Schedule Viewer).', '', MAIL_FROM_NAME);
    return ["Your {$termLabel} timetable was updated", implode("\n", $lines)];
}
