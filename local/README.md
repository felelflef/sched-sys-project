# Running the scheduling system on a school PC

One PC runs the app with **XAMPP**; everyone on the same school network opens it in a browser. XAMPP provides Apache and PHP; the database is **PostgreSQL** (XAMPP's MySQL is not used and stays stopped). The AI Assistant and the account emails need that PC to have internet; everything else works without it.

## 1. Install the programs (once)

1. **XAMPP for Windows 8.3 or newer** from apachefriends.org, into `C:\xampp` (the default). The app is checked on XAMPP 8.3 and PHP 8.5.
2. **PostgreSQL 18**: open PowerShell and run

   ```powershell
   winget install PostgreSQL.PostgreSQL.18
   ```

   The installer asks for a password for its `postgres` account. Write it down; setup asks for it once. PostgreSQL then starts by itself whenever the PC starts.

## 2. Set it up (once)

1. Right-click `setup.cmd` and choose **Run as administrator** (needed so the firewall lets other PCs in). It asks for:
   1. The `postgres` password from step 1.
   2. The Gemini API key from https://aistudio.google.com/app/apikey (leave blank to add it later in `.env`).
   3. A password for the admin account `admin@sti.edu`, twice.
   4. `SETUP`, to confirm.

   It creates an empty database `defaultdb`, the tables, the seven subject areas and the admin account, and saves the settings in `.env` in the project folder. Never share or commit `.env`: it holds the database password, the Gemini key and the email password.
2. Right-click `xampp-setup.ps1` and choose **Run with PowerShell** (as administrator if XAMPP is in a protected folder). It adds the app to XAMPP on port 8080 (or `APP_PORT` from `.env`):
   - `.env`, `config`, `includes`, `sql`, `tools`, `local` and `.git` are never served, and only this PC and the school network can open the app.
   - It turns on PHP's PostgreSQL, mbstring, openssl and curl extensions.
   - XAMPP's `httpd.conf` and `php.ini` are saved as `*.bak-sti-<date>` first, and running it again updates the same lines.
3. Open the XAMPP Control Panel and press **Start** next to **Apache**. To have the app start with Windows, open the Control Panel as administrator and tick **Svc** next to Apache.

Setup also:

- Sends backups to the school OneDrive (a folder `STI Scheduler Backups`) when the OneDrive app is signed in with a school account; otherwise to `local\backups`. Sign in to OneDrive first, or run setup again afterwards.
- Schedules a backup every day at 5:00 PM while you are signed in (Task Scheduler: "STI Scheduler Daily Backup"). If the PC is off then, it runs at the next chance.
- Offers to keep the PC awake while plugged in, since nobody can open the app while it sleeps.

## 3. Daily use

| Where | What it does |
| --- | --- |
| XAMPP Control Panel, **Start** / **Stop** next to Apache | Starts and stops the app (with **Svc** ticked it starts with Windows by itself) |
| `http://localhost:8080` | Opens the app on this PC |
| `http://<pc-name>:8080` or `http://<pc-address>:8080` | Opens it from other PCs on the school network (such as `http://desktop-av:8080` or `http://192.168.1.20:8080`) |
| `backup.cmd` | Saves a backup now, to the same folder as the daily backups (the 30 newest are kept) |

Every backup is noted in `local\run\backup-history.log` (OK or FAILED), so you can check the daily backups are happening. `backup.cmd` shows the command to restore one. Without OneDrive, copy the backups off this PC now and then (for example to a USB drive): if this PC fails, the data is only in those copies.

After changing `.env`, press **Stop** and then **Start** next to Apache so the app reads it again.

## Emailing new accounts their sign-in details (optional)

When creating an account (one at a time or from a file), the app can email the person their sign-in details with a temporary password, which they replace with their own at the first sign-in. It sends through any email account that allows SMTP: a Gmail account with an app password, the school's Microsoft 365 mail (if the school's IT allows it), or a free Brevo account. Fill in the `MAIL_` settings in `.env` (`.env.example` shows each option), then Stop and Start Apache. Leave `MAIL_HOST` blank to keep emailing off; the admin then types the password, as before.

## Moving to the school PC

The data entered on the test PC comes along through a backup.

1. On the test PC: run `backup.cmd`, then press **Stop** next to Apache in the XAMPP Control Panel.
2. Zip the whole project folder and copy it to the school PC. Keep the zip private: its `.env` holds the Gemini key, the email password and the test PC's database password.
3. On the school PC: unzip it, install XAMPP and PostgreSQL (step 1), then right-click `setup.cmd` and choose **Run as administrator**.
4. Setup notices the settings came from another PC, creates the database there (keeping the Gemini key), and offers to restore the newest backup it finds in `local\backups` or the school OneDrive backup folder. Type `Y`. Everyone signs in with the same accounts and passwords as on the test PC.
5. Run `xampp-setup.ps1` and press **Start** next to Apache (step 2).

To start fresh instead, type `N` when setup offers the backup.

## Good to know

- Give this PC a fixed address on the network (ask the school's IT), or the address people open can change. The name link (`http://<pc-name>:8080`) keeps working when the address changes, if the network allows name lookups; rename the PC (Settings > System > About > Rename this PC) for a friendlier name.
- Only this PC and devices on a private network (addresses starting 10., 172.16-31. or 192.168.) can open the app.
- Sign-ins travel over the school network without encryption (plain `http`).
- Problems: see XAMPP's logs in `C:\xampp\apache\logs` (`error.log`) and `C:\xampp\php\logs`, or press **Logs** next to Apache in the Control Panel.
