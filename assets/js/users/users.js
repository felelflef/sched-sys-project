// module 5 — user management & accounts (admin only)

function renderUserTable() {
  const tbody = document.getElementById('userTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  const isAdmin = CURRENT_USER && CURRENT_USER.role === 'admin';

  // control add account button visibility - admin only
  const addAccBtn = document.getElementById('btnAddAccount');
  if (addAccBtn) {
    addAccBtn.style.display = isAdmin ? 'inline-flex' : 'none';
  }
  const importBtn = document.getElementById('btnImportFaculty');
  if (importBtn) {
    importBtn.style.display = isAdmin ? 'inline-flex' : 'none';
  }

  USERS.forEach(u => {
    const tr = document.createElement('tr');
    const roleBadgeClass = u.role === 'admin' ? 'role-admin' : u.role === 'program-head' ? 'role-program-head' : 'role-faculty';
    const isSelf = CURRENT_USER && (u.email.toLowerCase() === CURRENT_USER.email.toLowerCase());
    const matchingFac = FACULTY.find(f => f.email && f.email.toLowerCase() === u.email.toLowerCase());
    const empStatus = u.employmentType || (matchingFac ? matchingFac.status : 'Full-time');
    const empBadgeStyle = empStatus === 'Part-time'
      ? 'background:#fef3c7; color:#b45309; border:1px solid #fde68a;'
      : 'background:#DEF7EC; color:#03543F; border:1px solid #bbf7d0;';

    let actionCellHtml = '';
    if (isSelf) {
      actionCellHtml = '<span style="font-size:0.857rem; color:var(--text-secondary);">(Current User)</span>';
    } else if (isAdmin) {
      // faculty and program heads are edited in faculty profiles; edit here is only for accounts without a teaching profile
      actionCellHtml = `
        <div style="display:inline-flex; gap:4px; align-items:center;">
          ${matchingFac ? '' : `<button class="btn btn-outline btn-sm" onclick="window.openEditUserModal(${jsArg(u.email)})">Edit</button>`}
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

  const activeCount = document.getElementById('activeUsersCount');
  if (activeCount) activeCount.textContent = USERS.length;
}

function showAddUserError(msg) {
  const err = document.getElementById('addUserError');
  if (err) {
    err.textContent = msg;
    err.style.display = 'block';
  } else {
    alert(msg);
  }
}

// opens the add account form (admin only)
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
  updateNewUserRoleFields();
  // emailing is offered once the server says it is set up; until then the admin types a password as before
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

// whether the server can email new accounts their sign-in details (MAIL_* in .env). asked once per page load.
let mailReady = null;
// asks api/users.php (mail_status) if email sending is set up, so new passwords can be emailed
async function checkMailReady() {
  if (IS_STANDALONE) return false;
  if (mailReady !== null) return mailReady;
  try {
    const res = await fetch('api/users.php?action=mail_status', { headers: { 'Accept': 'application/json' } });
    const data = await res.json();
    mailReady = !!(data.success && data.data && data.data.configured);
  } catch (e) {
    return false; // not remembered, so the next dialog asks again
  }
  return mailReady;
}

// a typed password is only needed when the sign-in details aren't emailed; the "send to" address only when they are
window.updateNewUserPasswordField = function() {
  const emailing = document.getElementById('newUserSendEmail').checked;
  document.getElementById('newUserPasswordGroup').style.display = emailing ? 'none' : '';
  document.getElementById('newUserSendToGroup').style.display = emailing ? '' : 'none';
};

// employment status and department only apply to faculty / teacher accounts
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

// creates an account through api/users.php (add): checks name, email and role; the password is emailed or shown once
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

  // automatically append @sti.edu if omitted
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

  // emailed accounts get a temporary password from the server. the blank-password default only applies to the local demo mode.
  const sendEmail = !IS_STANDALONE && document.getElementById('newUserSendEmail').checked;
  // where the email goes: any address typed in "send to", otherwise the @sti.edu sign-in email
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

  // persist to MySQL database via API
  const parts = name.split(' ');
  const firstName = parts[0];
  const lastName = parts.slice(1).join(' ') || parts[0];

  // the account is only shown once the server has actually saved it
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
    // told once the dialog has closed: the email went out, or the temporary password to pass on another way
    if (sendEmail) {
      addUserEmailNotice = data.email_sent
        ? `Account created. The sign-in details were emailed to ${data.email_sent_to || sendTo || email}. ${name} signs in with ${email} and chooses their own password at the first sign-in.`
        : `Account created, but the sign-in email could not be sent:\n${data.email_error || 'no reason given'}\n\n`
          + `Give ${name} this temporary password another way. It is shown only once:\n\n${data.temporary_password}\n\nThey choose their own password at the first sign-in.`;
    }
  }

  const status = document.getElementById('newUserStatus')?.value || 'Full-time';

  USERS.push({
    name,
    email,
    role,
    roleLabel: roleLabels[role] || role,
    lastActive: 'Just now',
    status: 'Online',
    employmentType: status
  });

  const initials = name.split(' ').filter(w => w.length > 1).map(w => w[0]).join('').slice(0, 2).toUpperCase() || 'ST';
  // only the offline demo checks passwords in the browser; online, the server holds them
  VALID_USERS[email] = IS_STANDALONE ? { name, role, initials, password } : { name, role, initials };

  // link to faculty profiles if user has an academic teaching role
  if (role === 'faculty' || role === 'program-head') {
    if (!FACULTY.some(f => f.email.toLowerCase() === email.toLowerCase() || f.name.toLowerCase() === name.toLowerCase())) {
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

// opens the edit account form (admin only)
window.openEditUserModal = function(email) {
  if (!CURRENT_USER || CURRENT_USER.role !== 'admin') {
    alert('Access Denied: Only system administrators are authorized to edit accounts.');
    return;
  }
  const user = USERS.find(u => u.email.toLowerCase() === email.toLowerCase());
  if (!user) return;

  // only accounts without a teaching profile come here (faculty and program heads are edited in faculty profiles), so a name is all there is to change
  const targetEmailInput = document.getElementById('editUserTargetEmail');
  if (targetEmailInput) targetEmailInput.value = user.email;

  const emailDisplay = document.getElementById('editUserEmailDisplay');
  if (emailDisplay) emailDisplay.textContent = `${user.email} · Role: ${user.roleLabel}`;

  const nameInput = document.getElementById('editUserNameInput');
  if (nameInput) nameInput.value = user.name;

  const modal = document.getElementById('editUserModal');
  if (modal) modal.style.display = 'flex';
};

window.closeEditUserModal = function() {
  const modal = document.getElementById('editUserModal');
  if (modal) modal.style.display = 'none';
};

// saves a person's name on their account: the first word is the first name, the rest the last name.
// extra adds other account fields to the same save.
function saveUserName(email, name, extra = {}) {
  const nameParts = name.split(' ');
  fetch('api/users.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'edit_user',
      email: email,
      first_name: nameParts[0],
      last_name: nameParts.slice(1).join(' ') || nameParts[0],
      ...extra
    })
  }).catch(() => {});
}

// saves account changes through api/users.php (edit_user): name, role and department
window.submitEditUser = function() {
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

  const oldName = user.name;

  // 1. update user in USERS
  user.name = newName;

  // 2. update VALID_USERS cache
  if (VALID_USERS[email.toLowerCase()]) {
    VALID_USERS[email.toLowerCase()].name = newName;
    VALID_USERS[email.toLowerCase()].initials = nameInitials(newName);
  }

  // 3. update MASTER_SCHEDULE_DATA if name changed
  if (oldName !== newName && typeof MASTER_SCHEDULE_DATA !== 'undefined' && Array.isArray(MASTER_SCHEDULE_DATA)) {
    MASTER_SCHEDULE_DATA.forEach(c => {
      if (c.instructor === oldName) c.instructor = newName;
    });
  }

  // 4. update CURRENT_USER if admin edited their own account
  if (CURRENT_USER && CURRENT_USER.email.toLowerCase() === email.toLowerCase()) {
    CURRENT_USER.name = newName;
    const sidebarName = document.querySelector('.sidebar-footer .user-name');
    if (sidebarName) sidebarName.textContent = newName;
  }

  // persist to MySQL via API
  saveUserName(email, newName);

  if (typeof saveStateToStorage === 'function') saveStateToStorage();
  closeEditUserModal();
  renderUserTable();
  if (typeof renderFacultyCards === 'function') renderFacultyCards();
  if (typeof renderGrid === 'function') renderGrid();
};

// required: the account signed in with a temporary password and must choose its own; closing the dialog signs out.
// knownCurrent: the temporary password just typed at sign-in, so it isn't asked for twice (kept only in the field).
let passwordChangeRequired = false;
// opens the password window for changing your own password or resetting someone else's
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

// after signing in with a temporary password nothing else can be done (the server refuses it) until a new one is saved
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

// opens the reset password window for an account (admin only)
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
  // leaving the required change signs out: the account can't be used with its temporary password
  if (passwordChangeRequired) {
    passwordChangeRequired = false;
    logoutUser();
  }
};

// saves the password window: change_password for your own, admin_reset_password for someone else's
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
    // the account can now be used: load what the sign-in held back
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

// opens the remove account window (the main admin account can't be removed)
window.promptDeleteUser = function(email) {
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

  // deleting an account also deletes its classes, so they must be reassigned first
  const classCount = MASTER_SCHEDULE_DATA.filter(c => c.instructor === user.name).length;
  if (!IS_STANDALONE && classCount > 0) {
    alert(`${user.name} still has ${classCount} scheduled class(es). Reassign them before removing this account: Master Schedule > More > Reassign or Add Faculty > Replace a Teacher.`);
    return;
  }

  document.getElementById('deleteUserTargetEmail').value = user.email;
  document.getElementById('deleteUserNameDisplay').textContent = user.name;
  document.getElementById('deleteUserEmailDisplay').textContent = `${user.email} · ${user.roleLabel}`;
  document.getElementById('deleteUserModal').style.display = 'flex';
};

window.closeDeleteUserModal = function() {
  document.getElementById('deleteUserModal').style.display = 'none';
};

// removes an account through api/users.php (delete_by_email)
window.confirmDeleteUser = function() {
  if (!CURRENT_USER || CURRENT_USER.role !== 'admin') {
    alert('Access denied: Only system administrators are authorized to remove accounts.');
    closeDeleteUserModal();
    return;
  }
  const email = document.getElementById('deleteUserTargetEmail').value;
  if (!email) return;

  const user = USERS.find(u => u.email.toLowerCase() === email.toLowerCase());
  const userName = user ? user.name : null;

  // delete from MySQL database via API
  fetch('api/users.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'delete_by_email',
      email: email
    })
  })
  .catch(() => {});

  USERS = USERS.filter(u => u.email.toLowerCase() !== email.toLowerCase());
  delete VALID_USERS[email.toLowerCase()];

  // remove corresponding faculty profile and clear any assigned schedule slots
  if (userName) {
    FACULTY = FACULTY.filter(f => f.email.toLowerCase() !== email.toLowerCase() && f.name !== userName);
    if (typeof MASTER_SCHEDULE_DATA !== 'undefined' && Array.isArray(MASTER_SCHEDULE_DATA)) {
      MASTER_SCHEDULE_DATA.forEach(c => {
        if (c.instructor === userName) c.instructor = 'TBA';
      });
    }
  }

  closeDeleteUserModal();
  renderUserTable();
  renderFacultyCards();
  renderGrid();
};
