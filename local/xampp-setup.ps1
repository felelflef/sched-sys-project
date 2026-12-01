# Points XAMPP (8.3 or newer) at this project, once. Afterwards the app is started and stopped with Apache's Start/Stop button
# in the XAMPP Control Panel (tick "Svc" to have it start with Windows). Run setup first: the database stays PostgreSQL
# and the settings stay in .env. XAMPP's own MySQL is not used and can stay stopped.
#
#   Right-click this file > Run with PowerShell, or in PowerShell:  .\local\xampp-setup.ps1 [-XamppRoot D:\xampp]
#
# It adds a site on APP_PORT (8080 unless .env says otherwise) with the project folder as its root, protected so that
# .env, config, includes, sql, tools, local and git are never served, and only this PC and devices on a private
# (school) network may open it. It turns on the PHP extensions the app needs. XAMPP's
# httpd.conf and php.ini are copied to *.bak-sti first; running it again updates the same lines instead of adding more.
param([string]$XamppRoot = 'C:\xampp')
. (Join-Path $PSScriptRoot 'common.ps1')

$apacheRoot = Join-Path $XamppRoot 'apache'
$phpDir = Join-Path $XamppRoot 'php'
$httpd = Join-Path $apacheRoot 'bin\httpd.exe'
$httpdConf = Join-Path $apacheRoot 'conf\httpd.conf'
$phpIni = Join-Path $phpDir 'php.ini'
$siteConf = Join-Path $apacheRoot 'conf\extra\sti-scheduler.conf'
foreach ($required in @($httpd, $httpdConf, (Join-Path $phpDir 'php.exe'), $phpIni)) {
    if (-not (Test-Path $required)) { Stop-WithMessage "XAMPP was not found at $XamppRoot ($required is missing). Install XAMPP for Windows (8.3 or newer) from apachefriends.org, or run this with -XamppRoot pointing to it." }
}

# PHP may print warnings about its own settings; they don't stop this script
$ErrorActionPreference = 'Continue'
$phpVersion = (& (Join-Path $phpDir 'php.exe') -r 'echo PHP_VERSION;' 2>$null) | Select-Object -Last 1
$ErrorActionPreference = 'Stop'
Write-Host "XAMPP at $XamppRoot with PHP $phpVersion"
# The app runs on PHP 8.3 and newer (checked on XAMPP 8.3 and PHP 8.5)
if (-not ($phpVersion -match '^(\d+)\.(\d+)' -and ([int]$Matches[1] -gt 8 -or ([int]$Matches[1] -eq 8 -and [int]$Matches[2] -ge 3)))) {
    Write-Host "  This app needs PHP 8.3 or newer; this XAMPP has PHP $phpVersion. Install XAMPP for Windows 8.3 or newer from apachefriends.org." -ForegroundColor Yellow
}

$settings = Read-DotEnv
$port = if ($settings['APP_PORT']) { [int]$settings['APP_PORT'] } else { 8080 }
$slash = { param($path) $path -replace '\\', '/' }
$app = & $slash $AppDir
$noBom = New-Object Text.UTF8Encoding $false

# Back up XAMPP's two settings files once per run
$stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
try {
    Copy-Item $httpdConf "$httpdConf.bak-sti-$stamp"
    Copy-Item $phpIni "$phpIni.bak-sti-$stamp"
} catch {
    Stop-WithMessage "Could not write inside $XamppRoot. Run PowerShell as administrator and try again."
}

# 1. The site: its own port, the project as its root, and the files that are never served
$libpq = Join-Path $phpDir 'libpq.dll'
$site = @"
# STI Scheduling System, written by local/xampp-setup.ps1 (run it again to update this file)
$(if (Test-Path $libpq) { "# PHP's PostgreSQL driver needs this library from XAMPP's PHP folder`nLoadFile `"$(& $slash $libpq)`"`n" })
Listen $port
<VirtualHost *:$port>
    DocumentRoot "$app"
    DirectoryIndex index.php
    <Directory "$app">
        Options -Indexes +FollowSymLinks
        # The project's .htaccess sends unknown addresses to the dashboard, as on the live site
        AllowOverride All
        # Only this PC and devices on a private (school) network
        Require local
        Require ip 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 fc00::/7 fe80::/10
    </Directory>

    # Never served: settings and passwords (.env), server-side code, database files, tools, the local scripts, git
    <FilesMatch "^\.">
        Require all denied
    </FilesMatch>
    <Directory "$app/config">
        Require all denied
    </Directory>
    <Directory "$app/includes">
        Require all denied
    </Directory>
    <Directory "$app/sql">
        Require all denied
    </Directory>
    <Directory "$app/tools">
        Require all denied
    </Directory>
    <Directory "$app/local">
        Require all denied
    </Directory>
    <Directory "$app/.git">
        Require all denied
    </Directory>
    <FilesMatch "\.(md|ps1|cmd|log|sql|template|conf|ini|dump)$">
        Require all denied
    </FilesMatch>
    <Files "Dockerfile">
        Require all denied
    </Files>
</VirtualHost>
"@
[IO.File]::WriteAllText($siteConf, $site, $noBom)
Write-Host "  Site written: $siteConf (port $port)"

# 2. XAMPP's httpd.conf includes the site once, and has the rewrite module on (the app's .htaccess needs it)
$conf = [IO.File]::ReadAllText($httpdConf)
$conf = [regex]::Replace($conf, '(?m)^\s*#\s*(LoadModule\s+rewrite_module\s)', '$1')
if ($conf -notmatch '(?m)^\s*Include\s+"?conf/extra/sti-scheduler\.conf"?') {
    $conf = $conf.TrimEnd() + "`r`n`r`n# STI Scheduling System (local/xampp-setup.ps1)`r`nInclude conf/extra/sti-scheduler.conf`r`n"
}
[IO.File]::WriteAllText($httpdConf, $conf, $noBom)
Write-Host "  httpd.conf includes the site; rewrite module on"

# 3. php.ini: the extensions the app uses (PostgreSQL, text, HTTPS and the Gemini API), and errors kept out of pages
$ini = [IO.File]::ReadAllText($phpIni)
# XAMPP's php.ini names its extensions folder; one that doesn't gets PHP's own ext folder, or no extension would load
if ($ini -notmatch '(?m)^\s*extension_dir\s*=') {
    $ini = [regex]::Replace($ini, '(?m)^\s*;\s*extension_dir\s*=\s*"ext"\s*$', '', 1)
    $ini = $ini.TrimEnd() + "`r`nextension_dir=`"$(& $slash (Join-Path $phpDir 'ext'))`"`r`n"
}
# Each extension is loaded exactly once. XAMPP's php.ini can name one twice (openssl appears as a commented
# "extension=openssl" and an active "extension=php_openssl.dll"): a line that already loads it is kept and any other
# active copy is commented out; otherwise the first commented line is switched on; otherwise a line is added.
# [ \t] (not \s) keeps each match on one line; a trailing "; comment" is allowed. php.ini has Windows line endings, so
# a line ends just before its "\r", which (?=\r?$) allows without taking it, and the line keeps its ending.
foreach ($ext in @('pdo_pgsql', 'mbstring', 'openssl', 'curl')) {
    $entry = "[ \t]*extension[ \t]*=[ \t]*`"?(php_)?$ext(\.dll)?`"?[ \t]*(;[^\r\n]*)?(?=\r?$)"
    $active = "(?m)^$entry"
    $commented = "(?m)^[ \t]*;$entry"
    $script:seen = 0
    if ([regex]::IsMatch($ini, $active)) {
        $ini = [regex]::Replace($ini, $active, { param($m) $script:seen++; if ($script:seen -eq 1) { $m.Value } else { ';' + $m.Value.TrimStart() + '   ; duplicate, switched off by xampp-setup.ps1' } })
    } elseif ([regex]::IsMatch($ini, $commented)) {
        $ini = ([regex]$commented).Replace($ini, "extension=$ext", 1)
    } else {
        $ini = $ini.TrimEnd() + "`r`nextension=$ext`r`n"
    }
}
$ini = [regex]::Replace($ini, '(?m)^[ \t]*display_errors[ \t]*=[^\r\n]*', 'display_errors=Off')
# Every line keeps Windows line endings (an earlier version of this script could leave a few without)
$ini = [regex]::Replace($ini, '(?<!\r)\n', "`r`n")
[IO.File]::WriteAllText($phpIni, $ini, $noBom)
Write-Host "  php.ini: pdo_pgsql, mbstring, openssl and curl on; display_errors off"

# 4. Check the configuration, without starting anything. Apache reports on its error stream even when all is well,
# so only its exit code counts.
$ErrorActionPreference = 'Continue'
$check = & $httpd -t 2>&1 | Out-String
$httpdExit = $LASTEXITCODE
$extCheck = & (Join-Path $phpDir 'php.exe') -c $phpIni -r "echo extension_loaded('pdo_pgsql') ? 'yes' : 'no';" 2>$null
$ErrorActionPreference = 'Stop'
if ($httpdExit -ne 0) {
    Write-Host $check
    Stop-WithMessage "XAMPP's Apache rejected the configuration (above). The originals are saved as *.bak-sti-$stamp."
}
if ($extCheck -ne 'yes') { Write-Host "  Warning: PHP could not load its PostgreSQL driver (pdo_pgsql). Check that libpq.dll is in $phpDir." -ForegroundColor Yellow }

Write-Host ""
Write-Host "Done. Next:" -ForegroundColor Green
if (Test-Port '127.0.0.1' $port) {
    Write-Host "  - Port $port is already in use. If XAMPP's Apache is running, press Stop and then Start in the Control Panel so it" -ForegroundColor Yellow
    Write-Host "    picks up these changes. Otherwise close the program using the port, or change APP_PORT in .env and run this again." -ForegroundColor Yellow
}
Write-Host "  - Open the XAMPP Control Panel and press Start next to Apache (leave MySQL stopped; the app uses PostgreSQL)."
Write-Host "  - Tick 'Svc' next to Apache (Control Panel run as administrator) to have it start with Windows."
Write-Host "  - Open http://localhost:$port on this PC, or http://$($env:COMPUTERNAME.ToLower()):$port from the school network."
