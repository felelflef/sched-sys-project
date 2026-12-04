// module 4 — edit faculty profile, available days and hours

const AVAILABILITY_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// part-time hours must sit inside the school day (the server checks the same) and last at least an hour
const AVAILABILITY_EARLIEST = '06:30';
const AVAILABILITY_LATEST = '19:00';

// draws the availability picker: days and one from-to time range
function renderAvailabilityPicker(prefix, status, days = [], shifts = []) {
  const option = (group, value, text, checked) =>
    `<label class="availability-option"><input type="checkbox" data-group="${prefix}-${group}" value="${value}" ${checked ? 'checked' : ''} /> ${text}</label>`;
  // saved hours open as one range; shifts saved before ranges existed (AM, midshift, PM) open as their hours
  const windows = shifts.map(availabilityWindow).filter(Boolean);
  const from = windows.length ? minutesToTime(Math.min(...windows.map(w => w[0]))) : '';
  const to = windows.length ? minutesToTime(Math.max(...windows.map(w => w[1]))) : '';
  const timeInput = (id, label, value) =>
    `<label class="form-label" for="${prefix}${id}">${label}<input type="time" id="${prefix}${id}" class="form-input" value="${value}" min="${AVAILABILITY_EARLIEST}" max="${AVAILABILITY_LATEST}" step="1800" /></label>`;
  document.getElementById(`${prefix}Availability`).innerHTML = `
    <div class="form-label">Available Days</div>
    <div class="availability-options">${AVAILABILITY_DAYS.map(d => option('day', d, d, days.includes(d))).join('')}</div>
    <div class="form-label" style="margin-top:10px;">Available Hours</div>
    <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
      ${timeInput('AvailFrom', 'From', from)}
      ${timeInput('AvailTo', 'To', to)}
    </div>
  `;
  toggleAvailabilityPicker(prefix, status);
}

window.toggleAvailabilityPicker = function(prefix, status) {
  document.getElementById(`${prefix}Availability`).style.display = status === 'Part-time' ? 'block' : 'none';
};

function readAvailabilityPicker(prefix) {
  const checked = group => [...document.querySelectorAll(`input[data-group="${prefix}-${group}"]:checked`)].map(i => i.value);
  const from = (document.getElementById(`${prefix}AvailFrom`) || {}).value || '';
  const to = (document.getElementById(`${prefix}AvailTo`) || {}).value || '';
  // saved as one range, such as "13:00-17:00"
  return { days: checked('day'), shifts: from && to ? [`${from}-${to}`] : [], from, to };
}

// returns an error message, or null if this availability can be saved for the teacher
function availabilityFormProblem(name, status, picked) {
  if (status !== 'Part-time') return null;
  if (!picked.days.length || !picked.from || !picked.to) return 'Choose at least one day and the available hours (From and To) for a part-time teacher.';
  if (picked.from < AVAILABILITY_EARLIEST || picked.to > AVAILABILITY_LATEST) return 'Available hours must be between 6:30 AM and 7:00 PM.';
  if (timeToMinutes(picked.to) - timeToMinutes(picked.from) < 60) return 'The available hours must end at least 1 hour after they start.';
  // classes outside the new availability are handled by facultyChangeImpact, which asks before unscheduling them
  return null;
}

// opens the edit faculty profile window filled with the teacher's details
window.openChangeFacultyDeptModal = function(identifier) {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can edit faculty profiles.');
    return;
  }
  const fac = FACULTY.find(f => (f.email && f.email.toLowerCase() === identifier.toLowerCase()) || (f.name && f.name.toLowerCase() === identifier.toLowerCase()));
  if (!fac) return;

  document.getElementById('changeFacultyDeptTargetEmail').value = fac.email;
  const nameInput = document.getElementById('changeFacultyNameInput');
  if (nameInput) nameInput.value = fac.name;

  const emailDisplay = document.getElementById('changeFacultyDeptEmailDisplay');
  if (emailDisplay) emailDisplay.textContent = `${fac.email} · Current Dept: ${fac.dept}`;

  fillDepartmentSelect(document.getElementById('changeFacultyDeptSelect'), fac.dept);

  const statusSelect = document.getElementById('changeFacultyStatusSelect');
  if (statusSelect) {
    statusSelect.value = fac.status || 'Full-time';
  }
  document.getElementById('changeFacultyLevelSelect').value = facultyTeachingLevel(fac);
  renderCertificatePicker('changeFacultyCertPicker', fac.certificates || []);
  document.getElementById('changeFacultySeasoned').checked = !!fac.seasoned;
  renderAvailabilityPicker('changeFaculty', fac.status || 'Full-time', fac.availableDays || [], fac.availableShifts || []);
  setLoadInputs('changeFaculty', facultyMinUnits(fac), facultyMaxUnits(fac));

  document.getElementById('changeFacultyDeptModal').style.display = 'flex';
};

window.closeChangeFacultyDeptModal = function() {
  document.getElementById('changeFacultyDeptModal').style.display = 'none';
};

// saves the faculty profile: department, status, load, level, availability and certificates; asks first if classes would be lost
window.submitChangeFacultyDept = async function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can edit faculty profiles.');
    return;
  }
  const email = document.getElementById('changeFacultyDeptTargetEmail').value;
  const newDept = document.getElementById('changeFacultyDeptSelect').value;
  const nameInput = document.getElementById('changeFacultyNameInput');
  const newName = nameInput ? nameInput.value.trim() : '';

  if (!newName) {
    alert('Please enter a valid faculty name.');
    return;
  }
  const facultyNameProblem = INPUT_RULES.fullName(newName);
  if (facultyNameProblem) {
    alert(facultyNameProblem);
    return;
  }

  const fac = FACULTY.find(f => f.email && f.email.toLowerCase() === email.toLowerCase());
  if (!fac) {
    alert('Faculty profile not found.');
    return;
  }

  const pickedAvailability = readAvailabilityPicker('changeFaculty');
  const availabilityProblem = availabilityFormProblem(fac.name, document.getElementById('changeFacultyStatusSelect').value, pickedAvailability);
  if (availabilityProblem) {
    alert(availabilityProblem);
    return;
  }

  const statusSelect = document.getElementById('changeFacultyStatusSelect');
  const newStatus = statusSelect ? statusSelect.value : (fac.status || 'Full-time');
  const load = readLoadInputs('changeFaculty');
  if (load.problem) {
    alert(load.problem);
    return;
  }
  const newMaxLoad = load.max;
  const impact = facultyChangeImpact(fac, newStatus, newStatus === 'Part-time' ? pickedAvailability.days : [], newStatus === 'Part-time' ? pickedAvailability.shifts : [], newMaxLoad);
  if (impact.refuse) {
    alert(impact.refuse);
    return;
  }
  if (!(await askAvailabilityUnschedule(fac, impact.broken))) return;
  const newTeachingLevel = document.getElementById('changeFacultyLevelSelect').value;
  const levelBroken = teachingLevelBroken(fac, newTeachingLevel).filter(c => !impact.broken.includes(c));
  if (!(await askTeachingLevelUnschedule(fac, levelBroken, newTeachingLevel))) return;
  impact.broken.push(...levelBroken);

  const newCerts = readCertificatePicker('changeFacultyCertPicker');
  const qualRemoval = await confirmClassRemoval(classesLosingQualification({ fac: { email: fac.email, certificates: newCerts } }));
  if (!qualRemoval) return;
  removeClassesAndSave(impact.broken);

  const oldName = fac.name;

  // 1. update faculty profile
  fac.name = newName;
  if (newDept) fac.dept = newDept;
  fac.status = newStatus;
  fac.availableDays = newStatus === 'Part-time' ? pickedAvailability.days : [];
  fac.availableShifts = newStatus === 'Part-time' ? pickedAvailability.shifts : [];
  fac.maxLoad = newMaxLoad;
  fac.minLoad = load.min;
  fac.teachingLevel = newTeachingLevel;
  fac.seasoned = document.getElementById('changeFacultySeasoned').checked;
  fac.certificates = newCerts;
  if (typeof saveStateToStorage === 'function') saveStateToStorage();
  saveFacultyQualifications(fac, qualRemoval.removeClasses);
  saveFacultyAvailability(fac);

  // 2. update registered account in USERS list
  const user = USERS.find(u => u.email.toLowerCase() === email.toLowerCase());
  if (user) {
    user.name = newName;
    user.employmentType = newStatus;
  }

  // 3. update VALID_USERS cache
  if (VALID_USERS[email.toLowerCase()]) {
    VALID_USERS[email.toLowerCase()].name = newName;
    VALID_USERS[email.toLowerCase()].initials = nameInitials(newName);
  }

  // 4. update assigned timetable slots if name changed

  // a renamed teacher keeps their classes
  if (typeof MASTER_SCHEDULE_DATA !== 'undefined' && Array.isArray(MASTER_SCHEDULE_DATA)) {
    MASTER_SCHEDULE_DATA.forEach(c => {
      if (c.instructor === oldName) {
        c.instructor = newName;
      }
    });
    queueScheduleSave();
  }

  // 5. update CURRENT_USER if admin edited their own account
  if (CURRENT_USER && CURRENT_USER.email.toLowerCase() === email.toLowerCase()) {
    CURRENT_USER.name = newName;
    CURRENT_USER.initials = nameInitials(newName);
    const sidebarName = document.querySelector('.sidebar-footer .user-name');
    if (sidebarName) sidebarName.textContent = newName;
    const sidebarAvatar = document.querySelector('.sidebar-footer .avatar');
    if (sidebarAvatar) sidebarAvatar.textContent = CURRENT_USER.initials;
  }

  // 6. persist name and subject_role to MySQL via API
  saveUserName(email, newName, { subject_role: newDept });

  closeChangeFacultyDeptModal();
  renderFacultyCards();
  renderUserTable();
  renderGrid();
  renderDeptList();
  renderDeptFilterOptions();
};
