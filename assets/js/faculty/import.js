// faculty import (user management, admin only)
// reads faculty from an Excel or CSV file, has the server check every row (missing details, invalid values,
// duplicates) and shows the result before anything is saved. new emails become accounts with temporary passwords;
// emails that already have a faculty or program Head/Assistant principal account update it (blank cells keep what it has).

const FACULTY_IMPORT_COLUMNS = [
  // [field sent to the server, template header, other header spellings accepted]
  ['first_name', 'First Name', ['first', 'givenname']],
  ['last_name', 'Last Name', ['last', 'surname', 'familyname']],
  ['email', 'Email', ['emailaddress', 'institutionalemail']],
  ['department', 'Department', ['dept', 'subjectarea', 'area']],
  ['role', 'Role', ['accountrole']],
  ['employment_status', 'Employment Status', ['status', 'employment']],
  ['available_days', 'Available Days', ['days']],
  ['available_from', 'Available From', ['from', 'starttime']],
  ['available_to', 'Available To', ['to', 'endtime']],
  ['min_load', 'Min Load', ['minimumload', 'minload']],
  ['max_load', 'Max Load', ['maximumload', 'maxload']],
  ['teaches', 'Teaches', ['teachinglevel', 'level']],
  ['fcc_certificates', 'FCC Certificates', ['certificates', 'fcc', 'certificate']]
];
// only email is needed in every file: a file that updates existing accounts may hold just the columns it changes.
// a new account's missing name or department is reported on its row.
const FACULTY_IMPORT_REQUIRED = ['email'];
let facultyImportRows = [];
let facultyImportCreated = [];

function facultyImportHeaderKey(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// loads the spreadsheet reader (xlsx) only when a file is first imported
function loadSpreadsheetReader() {
  if (window.XLSX) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'assets/vendor/xlsx-0.20.3.full.min.js';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("The spreadsheet reader couldn't be loaded. Reload the page and try again."));
    document.head.appendChild(script);
  });
}

function setFacultyImportStep(step) {
  ['facultyImportStepFile', 'facultyImportStepCheck', 'facultyImportStepDone'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = id === step ? 'block' : 'none';
  });
}

function showFacultyImportError(message) {
  const box = document.getElementById('facultyImportError');
  if (!box) return;
  box.textContent = message || '';
  box.style.display = message ? 'block' : 'none';
}

// opens the import faculty window, empty
window.openFacultyImportModal = function() {
  if (!CURRENT_USER || CURRENT_USER.role !== 'admin') return;
  facultyImportRows = [];
  facultyImportCreated = [];
  const input = document.getElementById('facultyImportFile');
  if (input) input.value = '';
  showFacultyImportError('');
  setFacultyImportStep('facultyImportStepFile');
  document.getElementById('facultyImportModal').style.display = 'flex';
};

window.closeFacultyImportModal = function() {
  document.getElementById('facultyImportModal').style.display = 'none';
  // passwords are shown once; leaving the window drops them from the page
  facultyImportCreated = [];
};

// downloads text as a file (used for the import template and the new passwords list)
function downloadTextFile(name, text, type) {
  const url = URL.createObjectURL(new Blob(['﻿' + text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

window.downloadFacultyImportTemplate = function() {
  const header = FACULTY_IMPORT_COLUMNS.map(c => c[1]);
  const examples = [
    ['Maria', 'Santos', 'maria.santos@sti.edu', 'General Education', 'Faculty', 'Full-time', '', '', '', '24', '30', 'Both', 'FCC - General Education'],
    ['Carlo', 'Navarro', 'carlo.navarro@sti.edu', 'Tourism', 'Faculty', 'Part-time', 'Mon, Wed, Fri', '1:00 PM', '5:00 PM', '15', '24', 'College', 'FCC - Tourism']
  ];
  downloadTextFile('faculty-import-template.csv', [header, ...examples].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
};

// an import file must be an Excel or CSV file of at most 2 MB. returns the problem, or '' when it is fine.
function importFileProblem(file) {
  if (!/\.(xlsx|xls|csv)$/i.test(file.name)) return 'Choose an Excel (.xlsx, .xls) or CSV (.csv) file.';
  if (file.size > 2 * 1024 * 1024) return 'The file is larger than 2 MB. Split it into smaller files.';
  return '';
}

// reads the first sheet: the first non-empty row is the header, the rest are rows to import. row numbers match the sheet.
// columns lists [field, header, other header names]; noun names the rows in messages; limit is the most rows at once.
async function readImportSheet(file, columns, required, noun, limit) {
  await loadSpreadsheetReader();
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error('The file has no sheets.');
  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '', blankrows: true });
  const isBlank = row => !row || row.every(cell => String(cell).trim() === '');
  const headerIndex = grid.findIndex(row => !isBlank(row));
  if (headerIndex < 0) throw new Error('The file is empty.');

  const columnOf = {};
  grid[headerIndex].forEach((title, col) => {
    const key = facultyImportHeaderKey(title);
    const match = columns.find(([field, header, others]) => facultyImportHeaderKey(header) === key || facultyImportHeaderKey(field) === key || others.includes(key));
    if (match && columnOf[match[0]] === undefined) columnOf[match[0]] = col;
  });
  const missing = required.filter(field => columnOf[field] === undefined)
    .map(field => columns.find(c => c[0] === field)[1]);
  if (missing.length) {
    throw new Error(`The file is missing these columns: ${missing.join(', ')}. Download the template to see the expected columns.`);
  }

  const rows = [];
  for (let r = headerIndex + 1; r < grid.length; r++) {
    if (isBlank(grid[r])) continue;
    const row = { line: r + 1 };
    Object.entries(columnOf).forEach(([field, col]) => { row[field] = String(grid[r][col] ?? '').trim(); });
    rows.push(row);
  }
  if (!rows.length) throw new Error(`The file has a header row but no ${noun} rows.`);
  if (rows.length > limit) throw new Error(`The file has ${rows.length} ${noun} rows; import at most ${limit.toLocaleString('en-US')} at a time.`);
  return rows;
}

// sends an import to the server (mode "check" only reports, "save" saves). returns the server's data, or throws its message.
async function postImport(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    quietFailure: true
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) throw new Error(data.message || data.error || `The server answered ${res.status}.`);
  return data.data;
}

async function postFacultyImport(mode) {
  const sendEmail = mode === 'save' && !!document.getElementById('facultyImportSendEmail')?.checked;
  return postImport('api/users.php', { action: 'import_faculty', mode, rows: facultyImportRows, send_email: sendEmail });
}

// reads the chosen spreadsheet and asks api/users.php (import_faculty, check) which rows are new, changed or wrong
window.handleFacultyImportFile = async function(input) {
  showFacultyImportError('');
  const file = input.files && input.files[0];
  if (!file) return;
  const fileProblem = importFileProblem(file);
  if (fileProblem) {
    showFacultyImportError(fileProblem);
    input.value = '';
    return;
  }
  const label = document.getElementById('facultyImportFileLabel');
  if (label) label.textContent = `Checking ${file.name}…`;
  try {
    facultyImportRows = await readImportSheet(file, FACULTY_IMPORT_COLUMNS, FACULTY_IMPORT_REQUIRED, 'faculty', 500);
    const result = await postFacultyImport('check');
    renderFacultyImportCheck(result, file.name);
    setFacultyImportStep('facultyImportStepCheck');
  } catch (e) {
    showFacultyImportError(e.message || String(e));
  } finally {
    if (label) label.textContent = '';
    input.value = '';
  }
};

// shows the import check: each row as new, update, up to date or needs fixing
function renderFacultyImportCheck(result, fileName) {
  const c = result.counts;
  const statusBadge = {
    ready: '<span class="badge" style="background:#DEF7EC; color:#03543F;">New account</span>',
    update: '<span class="badge" style="background:#E1EFFE; color:#1E429F;">Update</span>',
    unchanged: '<span class="badge" style="background:#F3F4F6; color:#4B5563;">Up to date</span>',
    error: '<span class="badge" style="background:#FDE8E8; color:#9B1C1C;">Needs fixing</span>',
    duplicate: '<span class="badge" style="background:#FEF3C7; color:#92400E;">Skipped</span>'
  };
  const skipped = c.duplicate + c.unchanged;
  document.getElementById('facultyImportSummary').innerHTML =
    `<strong>${escapeHtml(fileName)}</strong>: ${c.ready} new account${c.ready === 1 ? '' : 's'}, ${c.update} update${c.update === 1 ? '' : 's'}, `
    + `${c.error} need${c.error === 1 ? 's' : ''} fixing, ${skipped} skipped (repeated, an Academic Head/Admin, or already up to date). `
    + (c.error ? 'Rows that need fixing are not saved; fix them in the file and choose it again, or save the other rows now.' : 'Nothing has been saved yet.');
  document.getElementById('facultyImportTableBody').innerHTML = result.rows.map(r => `
    <tr>
      <td>${r.line}</td>
      <td>${escapeHtml(r.name || '—')}</td>
      <td>${escapeHtml(r.email || '—')}</td>
      <td>${statusBadge[r.status] || escapeHtml(r.status)}</td>
      <td style="font-size:0.857rem;">${r.notes.length ? r.notes.map(n => escapeHtml(n)).join('<br>') : '—'}</td>
    </tr>`).join('');
  // new accounts can be emailed their sign-in details once the server has email set up
  const emailRow = document.getElementById('facultyImportEmailRow');
  const emailBox = document.getElementById('facultyImportSendEmail');
  const emailNote = document.getElementById('facultyImportEmailNote');
  emailRow.style.display = c.ready > 0 ? 'flex' : 'none';
  emailBox.checked = false;
  emailBox.disabled = true;
  emailNote.textContent = '(checking whether email is set up…)';
  checkMailReady().then(ready => {
    emailBox.disabled = !ready;
    emailBox.checked = ready;
    emailNote.textContent = ready ? '(each gets a temporary password to replace at the first sign-in)' : '(email is not set up on this server yet; download the passwords instead)';
  });

  const button = document.getElementById('btnFacultyImportSave');
  const toSave = c.ready + c.update;
  button.disabled = toSave === 0;
  button.textContent = toSave === 1 ? 'Save 1 Row' : `Save ${toSave} Rows`;
}

// saves the import (import_faculty, save): creates and updates the accounts and offers the new passwords as a file
window.saveFacultyImport = async function() {
  const button = document.getElementById('btnFacultyImportSave');
  button.disabled = true;
  showFacultyImportError('');
  try {
    const result = await postFacultyImport('save');
    facultyImportCreated = result.created;
    const updated = result.updated || [];
    const skipped = result.counts.error + result.counts.duplicate + (result.counts.unchanged || 0);
    const plural = n => (n === 1 ? '' : 's');
    document.getElementById('facultyImportDoneSummary').textContent =
      `Created ${result.created.length} account${plural(result.created.length)} and updated ${updated.length}`
      + `${skipped ? `; ${skipped} row${skipped === 1 ? ' was' : 's were'} skipped` : ''}. `
      + (result.created.length ? 'Download the temporary passwords now: they are shown only once. Each new teacher chooses their own password at first sign-in.' : '');
    const role = u => roleName(u.role === 'program-head' ? 'program-head' : 'faculty');
    const emailNote = u => (u.email_sent === undefined ? ''
      : u.email_sent ? '<br><small style="color:#03543F;">Emailed</small>'
      : `<br><small style="color:#9B1C1C;">Not emailed: ${escapeHtml(u.email_error || 'unknown reason')}</small>`);
    const notEmailed = result.created.filter(u => u.email_sent === false).length;
    if (result.created.some(u => u.email_sent !== undefined)) {
      document.getElementById('facultyImportDoneSummary').textContent += notEmailed
        ? ` ${notEmailed} sign-in email${plural(notEmailed)} could not be sent; give those teachers their password another way.`
        : ' Every new teacher was emailed their sign-in details.';
    }
    document.getElementById('facultyImportDoneBody').innerHTML = result.created.map(u => `
      <tr><td>${escapeHtml(u.name)}</td><td>${escapeHtml(u.email)}</td><td>${role(u)}</td><td><code>${escapeHtml(u.temporary_password)}</code>${emailNote(u)}</td></tr>`).join('')
      + updated.map(u => `
      <tr><td>${escapeHtml(u.name)}</td><td>${escapeHtml(u.email)}</td><td>${role(u)}</td><td style="font-size:0.857rem;">Updated: ${u.changes.map(ch => escapeHtml(ch)).join('<br>')}</td></tr>`).join('');
    const download = document.getElementById('btnFacultyImportPasswords');
    if (download) download.style.display = result.created.length ? '' : 'none';
    setFacultyImportStep('facultyImportStepDone');
    // the new accounts and profiles appear in user management and faculty profiles
    if (typeof syncUsersFromDB === 'function') syncUsersFromDB();
    if (typeof loadServerState === 'function') loadServerState();
  } catch (e) {
    showFacultyImportError(e.message || String(e));
    button.disabled = false;
  }
};

window.downloadFacultyImportPasswords = function() {
  if (!facultyImportCreated.length) return;
  const lines = [['Name', 'Email', 'Role', 'Temporary Password']]
    .concat(facultyImportCreated.map(u => [u.name, u.email, roleName(u.role === 'program-head' ? 'program-head' : 'faculty'), u.temporary_password]));
  downloadTextFile('faculty-temporary-passwords.csv', lines.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
};

window.backToFacultyImportFile = function() {
  showFacultyImportError('');
  setFacultyImportStep('facultyImportStepFile');
};
