const FACULTY_IMPORT_COLUMNS = [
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
const FACULTY_IMPORT_REQUIRED = ['email'];
let facultyImportRows = [];
let facultyImportCreated = [];

window.openFacultyImportModal = function() {
  if (!CURRENT_USER || CURRENT_USER.role !== 'admin') return;
  facultyImportRows = [];
  facultyImportCreated = [];
  openImportDialog('facultyImport');
};

window.closeFacultyImportModal = function() {
  document.getElementById('facultyImportModal').style.display = 'none';
  facultyImportCreated = [];
};

window.downloadFacultyImportTemplate = function() {
  const header = FACULTY_IMPORT_COLUMNS.map(c => c[1]);
  const examples = [
    ['Maria', 'Santos', 'maria.santos@sti.edu', 'General Education', 'Faculty', 'Full-time', '', '', '', '24', '30', 'Both', 'FCC - General Education'],
    ['Carlo', 'Navarro', 'carlo.navarro@sti.edu', 'Tourism', 'Faculty', 'Part-time', 'Mon, Wed, Fri', '1:00 PM', '5:00 PM', '15', '24', 'College', 'FCC - Tourism']
  ];
  downloadTextFile('faculty-import-template.csv', [header, ...examples].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
};

async function postFacultyImport(mode) {
  const sendEmail = mode === 'save' && !!document.getElementById('facultyImportSendEmail')?.checked;
  return postImport('api/users.php', { action: 'import_faculty', mode, rows: facultyImportRows, send_email: sendEmail });
}

window.handleFacultyImportFile = input => previewImportFile('facultyImport', input, async file => {
  facultyImportRows = await readImportSheet(file, FACULTY_IMPORT_COLUMNS, FACULTY_IMPORT_REQUIRED, 'faculty', 500);
  const result = await postFacultyImport('check');
  renderFacultyImportCheck(result, file.name);
});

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
  const emailRow = document.getElementById('facultyImportEmailRow');
  const emailBox = document.getElementById('facultyImportSendEmail');
  const emailNote = document.getElementById('facultyImportEmailNote');
  emailRow.style.display = c.ready > 0 ? 'flex' : 'none';
  emailBox.checked = false;
  emailBox.disabled = true;
  if (c.ready > 0) {
    emailNote.textContent = '(checking whether email is set up…)';
    checkMailReady().then(ready => {
      emailBox.disabled = !ready;
      emailBox.checked = ready;
      emailNote.textContent = ready ? '(each gets a temporary password to replace at the first sign-in)' : '(email is not set up on this server yet; download the passwords instead)';
    });
  }

  const button = document.getElementById('btnFacultyImportSave');
  const toSave = c.ready + c.update;
  button.disabled = toSave === 0;
  button.textContent = toSave === 1 ? 'Save 1 Row' : `Save ${toSave} Rows`;
}

window.saveFacultyImport = async function() {
  const button = document.getElementById('btnFacultyImportSave');
  button.disabled = true;
  showImportError('facultyImport', '');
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
    setImportStep('facultyImport', 'Done');
    if (typeof syncUsersFromDB === 'function') syncUsersFromDB();
    if (typeof loadServerState === 'function') loadServerState();
  } catch (e) {
    showImportError('facultyImport', e.message || String(e));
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
  showImportError('facultyImport', '');
  setImportStep('facultyImport', 'File');
};
