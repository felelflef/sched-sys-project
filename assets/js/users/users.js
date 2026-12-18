function renderUserTable() {
  const tbody = document.getElementById('userTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  const isAdmin = CURRENT_USER && CURRENT_USER.role === 'admin';

  const addAccBtn = document.getElementById('btnAddAccount');
  if (addAccBtn) {
    addAccBtn.style.display = isAdmin ? 'inline-flex' : 'none';
  }
  const importBtn = document.getElementById('btnImportFaculty');
  if (importBtn) {
    importBtn.style.display = isAdmin ? 'inline-flex' : 'none';
  }
  const backupCard = document.getElementById('backupRecoveryCard');
  if (backupCard) {
    backupCard.style.display = isAdmin && !IS_STANDALONE ? '' : 'none';
  }

  const search = (document.getElementById('userSearchInput')?.value || '').trim().toLowerCase();
  const roleFilter = document.getElementById('userRoleFilter')?.value || 'all';
  const statusFilter = document.getElementById('userStatusFilter')?.value || 'all';
  const facByEmail = new Map(FACULTY.filter(f => f.email).map(f => [f.email.toLowerCase(), f]));

  const filtered = USERS.filter(u => {
    const matchingFac = facByEmail.get((u.email || '').toLowerCase());
    const empStatus = u.employmentType || (matchingFac ? matchingFac.status : 'Full-time');
    if (roleFilter !== 'all' && u.role !== roleFilter) return false;
    if (statusFilter !== 'all' && empStatus !== statusFilter) return false;
    if (search) {
      const hay = `${u.name || ''} ${u.email || ''} ${u.roleLabel || ''} ${matchingFac?.dept || ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:28px 16px; color:var(--text-secondary);">${USERS.length ? 'No accounts match your search or filters.' : 'No accounts found.'}</td></tr>`;
  } else {
    filtered.forEach(u => {
      const tr = document.createElement('tr');
      const roleBadgeClass = u.role === 'admin' ? 'role-admin' : u.role === 'program-head' ? 'role-program-head' : 'role-faculty';
      const isSelf = CURRENT_USER && (u.email.toLowerCase() === CURRENT_USER.email.toLowerCase());
      const matchingFac = facByEmail.get((u.email || '').toLowerCase());
      const empStatus = u.employmentType || (matchingFac ? matchingFac.status : 'Full-time');
      const empBadgeStyle = empStatus === 'Part-time'
        ? 'background:#fef3c7; color:#b45309; border:1px solid #fde68a;'
        : 'background:#DEF7EC; color:#03543F; border:1px solid #bbf7d0;';

      let actionCellHtml = '';
      if (isSelf) {
        actionCellHtml = '<span style="font-size:0.857rem; color:var(--text-secondary);">(Current User)</span>';
      } else if (isAdmin) {
        actionCellHtml = `
          <div style="display:inline-flex; gap:4px; align-items:center;">
            <button class="btn btn-outline btn-sm" onclick="window.openEditUserModal(${jsArg(u.email)})">Edit</button>
            <button class="btn btn-outline btn-sm" onclick="window.openResetPasswordModal(${jsArg(u.email)})">Reset Password</button>
            <button class="btn btn-danger btn-sm" onclick="window.promptDeleteUser(${jsArg(u.email)})">Delete</button>
          </div>
        `;
      } else {
        actionCellHtml = '<span style="font-size:0.857rem; color:var(--text-secondary);">—</span>';
      }

      tr.innerHTML = `
        <td style="font-weight:600;">${escapeHtml(u.name)}</td>
        <td>${escapeHtml(u.email)}</td>
        <td><span class="role-badge ${roleBadgeClass}">${escapeHtml(u.roleLabel)}</span></td>
        <td><span class="badge" style="${empBadgeStyle} font-size:0.857rem; font-weight:700;">${escapeHtml(empStatus)}</span></td>
        <td style="text-align:right;">
          ${actionCellHtml}
        </td>
      `;
      tbody.appendChild(tr);
    });
  }

  const countHint = document.getElementById('userFilterCount');
  if (countHint) {
    countHint.textContent = (search || roleFilter !== 'all' || statusFilter !== 'all')
      ? `Showing ${filtered.length} of ${USERS.length} accounts`
      : `${USERS.length} account${USERS.length === 1 ? '' : 's'}`;
  }
  const activeCount = document.getElementById('activeUsersCount');
  if (activeCount) activeCount.textContent = USERS.length;
}

window.downloadDatabaseBackup = async function() {
  if (!CURRENT_USER || CURRENT_USER.role !== 'admin') {
    alert('Access denied: Only Academic Head / Admin can download backups.');
    return;
  }
  const btn = document.getElementById('btnDownloadBackup');
  const hint = document.getElementById('backupStatusHint');
  const prevText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Exporting…'; }
  try {
    const res = await fetch('api/backup.php?action=download', { headers: { Accept: 'application/json' } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.success || !body.data) {
      throw new Error(body.error || body.message || 'Could not download backup.');
    }
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    const filename = `sti-schedule-backup-${stamp}.json`;
    const json = JSON.stringify(body.data, null, 2);
    if (typeof downloadTextFile === 'function') {
      downloadTextFile(filename, json, 'application/json;charset=utf-8');
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      a.download = filename;
      a.click();
    }
    const c = body.data.counts || {};
    if (hint) hint.textContent = `Saved ${filename} (${c.schedules || 0} classes, ${c.users || 0} users, ${c.subject_catalog || 0} catalog subjects, ${c.academic_sections || 0} sections).`;
    alert(`Backup downloaded: ${filename}`);
  } catch (e) {
    alert(e.message || 'Could not download the database backup.');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = prevText; }
  }
};

window.restoreDatabaseBackup = async function(input) {
  const file = input && input.files && input.files[0];
  if (input) input.value = '';
  if (!file) return;
  if (!CURRENT_USER || CURRENT_USER.role !== 'admin') {
    alert('Access denied: Only Academic Head / Admin can restore backups.');
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch (e) {
    alert('Could not read this file as valid JSON.');
    return;
  }
  if (!parsed || parsed.format !== 'sti-schedule-backup' || Number(parsed.version) !== 1 || !parsed.tables) {
    alert('This file is not a valid STI Scheduling System backup (.json).');
    return;
  }
  const t = parsed.tables;
  const exportedAt = parsed.exported_at ? new Date(parsed.exported_at).toLocaleString() : 'unknown date';
  const summary = [
    `File: ${file.name} (exported ${exportedAt})`,
    `Contains: ${(t.school_years || []).length} school years, ${(t.school_terms || []).length} terms, ${(t.users || []).length} users, ${(t.classrooms || []).length} rooms, ${(t.subject_catalog || []).length} catalog subjects, ${(t.academic_sections || []).length} sections, ${(t.schedules || []).length} scheduled classes.`,
    '',
    'Restoring replaces ALL current scheduling data with this backup. If any error happens, the restore rolls back and nothing is changed.'
  ].join('\n');
  const ok = await askConfirm(summary, {
    title: 'Restore database from this backup?',
    confirmLabel: 'Restore Backup',
    danger: true
  });
  if (!ok) return;

  const btn = document.getElementById('btnRestoreBackup');
  const hint = document.getElementById('backupStatusHint');
  const prevText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Restoring…'; }
  try {
    const res = await fetch('api/backup.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ action: 'restore', backup: parsed })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.success) {
      throw new Error(body.error || body.message || 'Restore failed.');
    }
    if (hint) hint.textContent = `Restored backup from ${file.name} (${body.data?.schedules ?? 0} classes, ${body.data?.users ?? 0} users).`;
    alert('Database restored successfully. Reloading latest data…');
    if (typeof loadServerState === 'function') await loadServerState();
  } catch (e) {
    alert(e.message || 'Restore failed and nothing was changed.');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = prevText; }
  }
};

function showAddUserError(msg) {
  const err = document.getElementById('addUserError');
  if (err) {
    err.textContent = msg;
    err.style.display = 'block';
  } else {
    alert(msg);
  }
}

window.openAddUserModal = function() {
  if (!CURRENT_USER || CURRENT_USER.role !== 'admin') {
    alert('Access denied: Only system administrators can provision accounts.');
    return;
  }
  const err = document.getElementById('addUserError');
  if (err) {
    err.textContent = '';
    err.style.display = 'none';
  }
  fillDepartmentSelect(document.getElementById('newUserDept'));
  document.getElementById('newUserName').value = '';
  document.getElementById('newUserEmail').value = '';
  document.getElementById('newUserSendTo').value = '';
  document.getElementById('newUserPassword').value = '';
  document.getElementById('newUserRole').value = 'faculty';
  document.getElementById('newUserLevel').value = 'tertiary';
  const statusEl = document.getElementById('newUserStatus');
  if (statusEl) statusEl.value = 'Full-time';
  updateNewUserRoleFields();
  const sendBox = document.getElementById('newUserSendEmail');
  const sendNote = document.getElementById('newUserSendEmailNote');
  sendBox.checked = false;
  sendBox.disabled = true;
  sendNote.textContent = IS_STANDALONE ? 'Not available in demo mode.' : 'Checking whether email is set up…';
  updateNewUserPasswordField();
  checkMailReady().then(ready => {
    sendBox.disabled = !ready;
    sendBox.checked = ready;
    sendNote.textContent = ready
      ? 'A temporary password is made and emailed; they choose their own when they first sign in.'
      : (IS_STANDALONE ? 'Not available in demo mode.' : 'Email is not set up on this server yet (MAIL_ settings in .env), so type a password instead.');
    updateNewUserPasswordField();
  });
  document.getElementById('addUserModal').style.display = 'flex';
};

let mailReady = null;
async function checkMailReady() {
  if (IS_STANDALONE) return false;
  if (mailReady !== null) return mailReady;
  try {
    const res = await fetch('api/users.php?action=mail_status', { headers: { 'Accept': 'application/json' } });
    const data = await res.json();
    mailReady = !!(data.success && data.data && data.data.configured);
  } catch (e) {
    return false;
  }
  return mailReady;
}

window.updateNewUserPasswordField = function() {
  const emailing = document.getElementById('newUserSendEmail').checked;
  document.getElementById('newUserPasswordGroup').style.display = emailing ? 'none' : '';
  document.getElementById('newUserSendToGroup').style.display = emailing ? '' : 'none';
};

window.updateNewUserRoleFields = function() {
  const role = document.getElementById('newUserRole').value;
  const isAdmin = role === 'admin';
  document.getElementById('newUserStatusGroup').style.display = isAdmin ? 'none' : '';
  document.getElementById('newUserDeptGroup').style.display = isAdmin ? 'none' : '';
  document.getElementById('newUserLevelGroup').style.display = isAdmin ? 'none' : '';
  document.getElementById('newUserRoleHint').textContent = {
    admin: 'Can manage accounts, rooms, faculty, subjects and schedules.',
    'program-head': 'Can manage rooms, faculty, subjects and schedules, but not user accounts. Also gets a faculty profile for teaching.',
    faculty: 'Can view schedules and download their timetable. Also gets a faculty profile for teaching.'
  }[role];
};

window.closeAddUserModal = function() {
  const err = document.getElementById('addUserError');
  if (err) err.style.display = 'none';
  document.getElementById('addUserModal').style.display = 'none';
};

let addUserSaving = false;

window.submitAddUser = async function() {
  const errDiv = document.getElementById('addUserError');
  if (errDiv) errDiv.style.display = 'none';

  const name = document.getElementById('newUserName').value.trim();
  let email = document.getElementById('newUserEmail').value.trim().toLowerCase();
  let password = document.getElementById('newUserPassword').value.trim();
  const chosenRole = document.getElementById('newUserRole').value;
  const role = ['admin', 'program-head'].includes(chosenRole) ? chosenRole : 'faculty';
  const dept = document.getElementById('newUserDept').value || DEPARTMENTS[0];

  if (!name) {
    showAddUserError('Please enter the full name.');
    return;
  }
  const nameProblem = INPUT_RULES.fullName(name);
  if (nameProblem) {
    showAddUserError(nameProblem);
    return;
  }
  if (!email) {
    showAddUserError('Please enter an institutional email address.');
    return;
  }

  if (!email.includes('@')) {
    email = `${email}@sti.edu`;
  } else if (!email.endsWith('@sti.edu')) {
    showAddUserError('Only @sti.edu institutional email addresses are permitted.');
    return;
  }
  if (!/^[a-z0-9._-]+@sti\.edu$/.test(email)) {
    showAddUserError('Email can only use letters, numbers, dots, hyphens and underscores before @sti.edu.');
    return;
  }

  const sendEmail = !IS_STANDALONE && document.getElementById('newUserSendEmail').checked;
  const sendTo = sendEmail ? document.getElementById('newUserSendTo').value.trim().toLowerCase() : '';
  if (sendTo && (sendTo.length > 100 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(sendTo))) {
    showAddUserError('The "send to" email address doesn\'t look right. Check it, or leave it blank to use the @sti.edu email.');
    return;
  }
  if (sendEmail) {
    password = '';
  } else if (!password && IS_STANDALONE) {
    password = 'password';
  } else if (INPUT_RULES.password(password)) {
    showAddUserError(INPUT_RULES.password(password));
    return;
  }

  if (USERS.some(u => u.email.toLowerCase() === email.toLowerCase())) {
    showAddUserError(`An account with email ${email} already exists.`);
    return;
  }

  const roleLabels = {
    'admin': roleName('admin'),
    'program-head': `${roleName('program-head')} – ${dept}`,
    'faculty': `${roleName('faculty')} – ${dept}`
  };

  const parts = name.split(' ');
  const firstName = parts[0];
  const lastName = parts.slice(1).join(' ') || parts[0];

  if (!IS_STANDALONE) {
    if (addUserSaving) return;
    addUserSaving = true;
    let data;
    try {
      const res = await fetch('api/users.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        quietFailure: true,
        body: JSON.stringify({
          action: 'add',
          first_name: firstName,
          last_name: lastName,
          email: email,
          password: password,
          send_email: sendEmail,
          send_to: sendTo,
          role: role,
          subject_role: dept,
          teaching_level: document.getElementById('newUserLevel').value
        })
      });
      data = await res.json();
    } catch (err) {
      showAddUserError('Could not reach the server, so the account was not created.');
      return;
    } finally {
      addUserSaving = false;
    }
    if (!data.success) {
      showAddUserError(data.message || 'The account could not be created.');
      return;
    }
    if (sendEmail) {
      addUserEmailNotice = data.email_sent
        ? `Account created. The sign-in details were emailed to ${data.email_sent_to || sendTo || email}. ${name} signs in with ${email} and chooses their own password at the first sign-in.`
        : `Account created, but the sign-in email could not be sent:\n${data.email_error || 'no reason given'}\n\n`
          + `Give ${name} this temporary password another way. It is shown only once:\n\n${data.temporary_password}\n\nThey choose their own password at the first sign-in.`;
    }
  }

  const status = role === 'admin' ? 'Full-time' : (document.getElementById('newUserStatus')?.value || 'Full-time');

  USERS.push({
    name,
    email,
    role,
    roleLabel: roleLabels[role] || role,
    lastActive: 'Just now',
    status: 'Online',
    employmentType: status
  });

  const initials = nameInitials(name);
  VALID_USERS[email] = IS_STANDALONE ? { name, role, initials, password } : { name, role, initials };

  if (role === 'faculty' || role === 'program-head') {
    if (!FACULTY.some(f => f.email.toLowerCase() === email.toLowerCase())) {
      const colors = ['#25447A', '#2E7D5B', '#6C3483', '#C27A1A', '#2980B9', '#C0392B'];
      FACULTY.push({
        name,
        email,
        dept: dept || DEPARTMENTS[0],
        status: status,
        maxLoad: defaultLoadUnits(status).max,
        minLoad: defaultLoadUnits(status).min,
        teachingLevel: document.getElementById('newUserLevel').value,
        certificates: [],
        bg: colors[Math.floor(Math.random() * colors.length)]
      });
      saveFacultyAvailability(FACULTY[FACULTY.length - 1]);
      renderFacultyCards();
    }
  }

  closeAddUserModal();
  renderUserTable();
  if (addUserEmailNotice) {
    const notice = addUserEmailNotice;
    addUserEmailNotice = null;
    alert(notice);
  }
};
let addUserEmailNotice = null;

window.openEditUserModal = function(email) {
  if (!CURRENT_USER || CURRENT_USER.role !== 'admin') {
    alert('Access Denied: Only system administrators are authorized to edit accounts.');
    return;
  }
  const user = USERS.find(u => u.email.toLowerCase() === email.toLowerCase());
  if (!user) return;

  const targetEmailInput = document.getElementById('editUserTargetEmail');
  if (targetEmailInput) targetEmailInput.value = user.email;

  const emailDisplay = document.getElementById('editUserEmailDisplay');
  if (emailDisplay) emailDisplay.textContent = `${user.email} · Role: ${user.roleLabel}`;

  const nameInput = document.getElementById('editUserNameInput');
  if (nameInput) nameInput.value = user.name;

  const roleGroup = document.getElementById('editUserRoleGroup');
  const roleSelect = document.getElementById('editUserRoleSelect');
  const canChangeRole = user.role !== 'admin' && user.email.toLowerCase() !== 'admin@sti.edu';
  if (roleGroup) roleGroup.style.display = canChangeRole ? '' : 'none';
  if (roleSelect && canChangeRole) roleSelect.value = user.role === 'program-head' ? 'program-head' : 'faculty';

  const modal = document.getElementById('editUserModal');
  if (modal) modal.style.display = 'flex';
};

window.closeEditUserModal = function() {
  const modal = document.getElementById('editUserModal');
  if (modal) modal.style.display = 'none';
};

function saveUserName(email, name, extra = {}) {
  const nameParts = name.split(' ');
  if (IS_STANDALONE) return Promise.resolve({ ok: true });
  return fetch('api/users.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'edit_user',
      email: email,
      first_name: nameParts[0],
      last_name: nameParts.slice(1).join(' ') || nameParts[0],
      ...extra
    })
  }).catch(() => null);
}

function syncRenamedUser(email, oldName, newName) {
  const lower = email.toLowerCase();
  const user = USERS.find(u => u.email.toLowerCase() === lower);
  if (user) user.name = newName;
  if (typeof FACULTY !== 'undefined') {
    const fac = FACULTY.find(f => f.email && f.email.toLowerCase() === lower);
    if (fac) fac.name = newName;
  }
  if (VALID_USERS[lower]) {
    VALID_USERS[lower].name = newName;
    VALID_USERS[lower].initials = nameInitials(newName);
  }
  if (oldName && oldName !== newName && typeof MASTER_SCHEDULE_DATA !== 'undefined' && Array.isArray(MASTER_SCHEDULE_DATA)) {
    MASTER_SCHEDULE_DATA.forEach(c => {
      if (c.instructor === oldName) c.instructor = newName;
    });
  }
  if (CURRENT_USER && CURRENT_USER.email.toLowerCase() === lower) {
    CURRENT_USER.name = newName;
    CURRENT_USER.initials = nameInitials(newName);
    const sidebarName = document.querySelector('.sidebar-footer .user-name');
    if (sidebarName) sidebarName.textContent = newName;
    const sidebarAvatar = document.querySelector('.sidebar-footer .avatar');
    if (sidebarAvatar) sidebarAvatar.textContent = CURRENT_USER.initials;
  }
}

window.submitEditUser = async function() {
  if (!CURRENT_USER || CURRENT_USER.role !== 'admin') {
    alert('Access Denied: Only system administrators are authorized to edit accounts.');
    return;
  }
  const email = document.getElementById('editUserTargetEmail')?.value;
  const newName = document.getElementById('editUserNameInput')?.value.trim();

  if (!email || !newName) {
    alert('Please enter a valid user name.');
    return;
  }
  const editNameProblem = INPUT_RULES.fullName(newName);
  if (editNameProblem) {
    alert(editNameProblem);
    return;
  }

  const user = USERS.find(u => u.email.toLowerCase() === email.toLowerCase());
  if (!user) return;

  const roleSelect = document.getElementById('editUserRoleSelect');
  const canChangeRole = user.role !== 'admin' && user.email.toLowerCase() !== 'admin@sti.edu';
  const newRole = canChangeRole && roleSelect ? roleSelect.value : user.role;
  const extra = canChangeRole && newRole !== user.role ? { role: newRole } : {};

  const res = await saveUserName(email, newName, extra);
  if (!res || !res.ok) {
    const body = res ? await res.json().catch(() => null) : null;
    alert((body && (body.message || body.error)) || 'Could not update the user account. Please try again.');
    return;
  }

  syncRenamedUser(email, user.name, newName);
  if (canChangeRole && newRole !== user.role) {
    user.role = newRole;
    user.roleLabel = ROLE_NAMES[newRole] || newRole;
    const lower = email.toLowerCase();
    if (VALID_USERS[lower]) {
      VALID_USERS[lower].role = newRole;
      VALID_USERS[lower].roleLabel = user.roleLabel;
    }
  }

  if (typeof saveStateToStorage === 'function') saveStateToStorage();
  closeEditUserModal();
  renderUserTable();
  if (typeof renderFacultyCards === 'function') renderFacultyCards();
  if (typeof renderGrid === 'function') renderGrid();
};

let passwordChangeRequired = false;
function showPasswordModal({ title, note, email, askCurrent, required = false, knownCurrent = '' }) {
  passwordChangeRequired = required;
  document.getElementById('passwordModalTitle').textContent = title;
  document.getElementById('passwordModalNote').textContent = note;
  document.getElementById('passwordTargetEmail').value = email;
  ['currentPasswordInput', 'newPasswordInput', 'confirmPasswordInput'].forEach(id => {
    document.getElementById(id).value = '';
  });
  document.getElementById('currentPasswordInput').value = knownCurrent;
  document.getElementById('currentPasswordGroup').style.display = askCurrent && !knownCurrent ? 'block' : 'none';
  document.getElementById('currentPasswordLabel').textContent = required ? 'Temporary Password' : 'Current Password';
  document.getElementById('passwordCancelBtn').textContent = required ? 'Sign Out' : 'Cancel';
  document.getElementById('passwordError').style.display = 'none';
  document.getElementById('passwordModal').style.display = 'flex';
}

window.requirePasswordChange = function(knownCurrent = '') {
  if (passwordChangeRequired && document.getElementById('passwordModal').style.display === 'flex') return;
  showPasswordModal({
    title: 'Choose Your Own Password',
    note: 'You signed in with a temporary password. Choose your own to continue; the temporary one then stops working.',
    email: '', askCurrent: true, required: true, knownCurrent
  });
};

window.openChangePasswordModal = function() {
  const menu = document.getElementById('userDropdownMenu');
  if (menu) menu.style.display = 'none';
  if (IS_STANDALONE) {
    alert('Passwords cannot be changed in demo mode.');
    return;
  }
  showPasswordModal({ title: 'Change Password', note: 'Choose a new password for your account.', email: '', askCurrent: true });
};

window.openResetPasswordModal = function(email) {
  if (!CURRENT_USER || CURRENT_USER.role !== 'admin') {
    alert('Access denied: Only system administrators are authorized to reset passwords.');
    return;
  }
  if (IS_STANDALONE) {
    alert('Passwords cannot be changed in demo mode.');
    return;
  }
  showPasswordModal({ title: 'Reset Password', note: `Set a new password for ${email}. They will be signed out of any device they are using.`, email, askCurrent: false });
};

window.closePasswordModal = function() {
  document.getElementById('passwordModal').style.display = 'none';
  document.getElementById('currentPasswordInput').value = '';
  if (passwordChangeRequired) {
    passwordChangeRequired = false;
    logoutUser();
  }
};

window.submitPasswordModal = async function() {
  const errorEl = document.getElementById('passwordError');
  const showError = message => {
    errorEl.textContent = message;
    errorEl.style.display = 'block';
  };
  const email = document.getElementById('passwordTargetEmail').value;
  const currentPassword = document.getElementById('currentPasswordInput').value;
  const newPassword = document.getElementById('newPasswordInput').value;

  const newPasswordProblem = INPUT_RULES.password(newPassword);
  if (newPasswordProblem) {
    showError(newPasswordProblem);
    return;
  }
  if (newPassword !== document.getElementById('confirmPasswordInput').value) {
    showError('The new passwords do not match.');
    return;
  }

  const btn = document.getElementById('passwordSubmitBtn');
  btn.disabled = true;
  try {
    const res = await fetch('api/auth.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken || '' },
      body: JSON.stringify(email
        ? { action: 'admin_reset_password', email, new_password: newPassword }
        : { action: 'change_password', current_password: currentPassword, new_password: newPassword })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      showError(data.message || 'Could not save the password. Please try again.');
      return;
    }
    const wasRequired = passwordChangeRequired;
    passwordChangeRequired = false;
    closePasswordModal();
    alert(data.message);
    if (wasRequired) {
      refreshCsrfToken();
      syncUsersFromDB();
      loadServerState();
    }
  } catch (e) {
    showError('Could not reach the server. Please try again.');
  } finally {
    btn.disabled = false;
  }
};

let userDeleteBusy = false;
window.promptDeleteUser = async function(email) {
  if (userDeleteBusy) return;
  if (!CURRENT_USER || CURRENT_USER.role !== 'admin') {
    alert('Access denied: Only system administrators are authorized to remove accounts.');
    return;
  }
  if (email.toLowerCase() === 'admin@sti.edu') {
    alert('Cannot remove the primary administrator account.');
    return;
  }
  const user = USERS.find(u => u.email.toLowerCase() === email.toLowerCase());
  if (!user) return;
  const userClasses = IS_STANDALONE ? [] : MASTER_SCHEDULE_DATA.filter(c => c.instructor === user.name);
  let ok;
  if (userClasses.length > 0) {
    const count = userClasses.length;
    const termText = typeof classesByTermText === 'function' ? classesByTermText(userClasses) : `${count} scheduled class${count === 1 ? '' : 'es'}`;
    ok = await askConfirm(`${user.name} (${user.email} · ${user.roleLabel}) still teaches ${termText}.\n\nTake ${count === 1 ? 'that class' : 'those classes'} off the timetable and permanently delete this account?`,
      { title: 'Account still has scheduled classes', confirmLabel: `Take Off ${count} Class${count === 1 ? '' : 'es'} & Delete`, danger: true });
  } else {
    ok = await askConfirm(`Permanently remove ${user.name} (${user.email} · ${user.roleLabel})? This cannot be undone.`,
      { title: 'Delete User Account', confirmLabel: 'Delete Account', danger: true });
  }
  if (!ok) return;

  userDeleteBusy = true;
  try {
    if (userClasses.length > 0) {
      const cleared = await clearScheduledClassesForRemoval(userClasses);
      if (!cleared) {
        alert(`Not all of ${user.name}'s classes could be taken off the timetable, so the account was kept. Please try again.`);
        return;
      }
    }
    if (!IS_STANDALONE) {
      let res;
      try {
        await flushScheduleSave();
        res = await fetch('api/users.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'delete_by_email', email: user.email })
        });
      } catch (e) {
        if (!e || !e.reported) alert("Couldn't reach the server, so this account wasn't deleted. Check your connection and try again.");
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        if (body && (body.message || body.error)) alert(body.message || body.error);
        await loadServerState();
        return;
      }
    }

    const userName = user.name;
    const emailLower = user.email.toLowerCase();
    USERS = USERS.filter(u => u.email.toLowerCase() !== emailLower);
    delete VALID_USERS[emailLower];
    if (userName) {
      FACULTY = FACULTY.filter(f => f.email.toLowerCase() !== emailLower);
      if (typeof MASTER_SCHEDULE_DATA !== 'undefined' && Array.isArray(MASTER_SCHEDULE_DATA)) {
        MASTER_SCHEDULE_DATA.forEach(c => { if (c.instructor === userName) c.instructor = 'TBA'; });
      }
    }
    if (typeof ACADEMIC_SECTIONS !== 'undefined' && Array.isArray(ACADEMIC_SECTIONS)) {
      ACADEMIC_SECTIONS.forEach(sec => {
        if (sec.adviser && sec.adviser.toLowerCase() === emailLower) sec.adviser = '';
        if (sec.subjectTeachers && typeof sec.subjectTeachers === 'object') {
          Object.keys(sec.subjectTeachers).forEach(code => {
            if (String(sec.subjectTeachers[code] || '').toLowerCase() === emailLower) delete sec.subjectTeachers[code];
          });
        }
      });
    }
    if (typeof saveStateToStorage === 'function') saveStateToStorage();
    renderUserTable();
    renderFacultyCards();
    renderGrid();
    alert(`Account for ${user.name} deleted.`);
  } finally {
    userDeleteBusy = false;
  }
};
