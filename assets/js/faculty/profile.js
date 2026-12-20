const AVAILABILITY_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const AVAILABILITY_EARLIEST = '06:30';
const AVAILABILITY_LATEST = '19:00';

function renderAvailabilityPicker(prefix, status, days = [], shifts = []) {
  const option = (group, value, text, checked) =>
    `<label class="availability-option"><input type="checkbox" data-group="${prefix}-${group}" value="${value}" ${checked ? 'checked' : ''} /> ${text}</label>`;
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
  return { days: checked('day'), shifts: from && to ? [`${from}-${to}`] : [], from, to };
}

function availabilityFormProblem(status, picked) {
  if (status !== 'Part-time') return null;
  if (!picked.days.length || !picked.from || !picked.to) return 'Choose at least one day and the available hours (From and To) for a part-time teacher.';
  if (picked.from < AVAILABILITY_EARLIEST || picked.to > AVAILABILITY_LATEST) return 'Available hours must be between 6:30 AM and 7:00 PM.';
  if (timeToMinutes(picked.to) - timeToMinutes(picked.from) < 60) return 'The available hours must end at least 1 hour after they start.';
  return null;
}

function updateProfileLoad() {
  const status = document.getElementById('changeFacultyStatusSelect').value;
  const level = document.getElementById('changeFacultyLevelSelect').value;
  const custom = document.getElementById('facultyCustomLoad').checked;
  const fields = document.getElementById('facultyLoadFields');
  const range = defaultLoadUnits(status);
  const full = status === 'Full-time';
  const shs = full && level !== 'tertiary';
  const min = document.getElementById('changeFacultyMinLoad');
  const max = document.getElementById('changeFacultyMaxLoad');
  if (!custom && fields.dataset.custom !== 'true') setLoadInputs('changeFaculty', range.min, range.max);
  if (custom) fields.dataset.custom = 'true';
  fields.hidden = !custom;
  min.min = full ? 24 : 0;
  max.min = shs ? 30 : full ? 24 : 3;
  min.max = max.max = full ? 39 : 40;
  setText('facultyLoadSummary', (custom ? 'Custom load' : 'Default: ' + range.min + '–' + range.max + ' units')
    + (shs ? ' · SHS minimum 30 units' : ''));
}

window.openChangeFacultyDeptModal = function(identifier) {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can edit faculty profiles.');
    return;
  }
  const fac = FACULTY.find(f => (f.email && f.email.toLowerCase() === identifier.toLowerCase()) || (f.name && f.name.toLowerCase() === identifier.toLowerCase()));
  if (!fac) return;

  const term = getActiveAcademicContext().activeTerm;
  const assigned = facultyLoadUnits(fac.name) + concurrentLoadUnits(fac.name,term.id);
  setText('profileAssignedLoad',termLabelFor(term.id) + ' · ' + formatUnits(assigned) +
    ' units assigned including overlapping semesters · ' + formatUnits(Math.max(0,facultyMaxUnits(fac)-assigned)) + ' remaining');
  document.getElementById('changeFacultyDeptTargetEmail').value = fac.email;
  const nameInput = document.getElementById('changeFacultyNameInput');
  if (nameInput) nameInput.value = fac.name;

  document.getElementById('changeFacultyDeptEmailDisplay').value = fac.email.split('@')[0];
  fillDepartmentSelect(document.getElementById('changeFacultyDeptSelect'), fac.dept, '<option value="">Unassigned</option>');
  document.getElementById('facultyCertSearch').value = '';

  const statusSelect = document.getElementById('changeFacultyStatusSelect');
  if (statusSelect) {
    statusSelect.value = fac.status || 'Full-time';
  }
  document.getElementById('changeFacultyLevelSelect').value = facultyTeachingLevel(fac);
  renderCertificatePicker('changeFacultyCertPicker', fac.certificates || []);
  document.getElementById('changeFacultySeasoned').checked = !!fac.seasoned;
  renderAvailabilityPicker('changeFaculty', fac.status || 'Full-time', fac.availableDays || [], fac.availableShifts || []);
  const originalHours = readAvailabilityPicker('changeFaculty');
  const availability = document.getElementById('changeFacultyAvailability');
  availability.dataset.hours = JSON.stringify(originalHours.shifts);
  if (fac.availableShifts?.length > 1) {
    const hint = document.createElement('p');
    hint.className = 'field-hint';
    hint.textContent = 'Saved hours: ' + availabilityHoursLabel(fac.availableShifts) +
      '. Changing From or To replaces these windows with a single range.';
    availability.append(hint);
  }
  const range = defaultLoadUnits(statusSelect.value);
  const min = fac.minLoad ?? range.min;
  const max = facultyMaxUnits(fac);
  setLoadInputs('changeFaculty', min, max);
  document.getElementById('facultyCustomLoad').checked = min !== range.min || max !== range.max;
  document.getElementById('facultyLoadFields').dataset.custom = 'false';
  updateProfileLoad();
  document.querySelector('#changeFacultyDeptModal .faculty-body').scrollTop = 0;

  document.getElementById('changeFacultyDeptModal').style.display = 'flex';
};

window.closeChangeFacultyDeptModal = () => closeModal('changeFacultyDeptModal');

let facultyProfileBusy = false;
window.submitChangeFacultyDept = async function() {
  if (facultyProfileBusy) return;
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can edit faculty profiles.');
    return;
  }
  const email = document.getElementById('changeFacultyDeptTargetEmail').value;
  const newDept = document.getElementById('changeFacultyDeptSelect').value;
  const nameInput = document.getElementById('changeFacultyNameInput');
  const newName = nameInput ? nameInput.value.trim().replace(/\s+/g, ' ') : '';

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

  const newStatus = document.getElementById('changeFacultyStatusSelect').value;
  const teachingLevel = document.getElementById('changeFacultyLevelSelect').value;
  const settings = readFacultySettings('changeFaculty', newStatus, teachingLevel);
  if (!settings) return;
  if (newStatus === 'Part-time' && fac.availableShifts?.length > 1 &&
      JSON.stringify(settings.availableShifts) === document.getElementById('changeFacultyAvailability').dataset.hours) {
    settings.availableShifts = [...fac.availableShifts];
  }
  if (!confirmFacultyChanges(fac, settings)) return;

  const saveBtn = document.querySelector('#changeFacultyDeptModal .dialog-foot .btn-primary');
  facultyProfileBusy = true;
  if (saveBtn) saveBtn.disabled = true;
  try {
    if (!(await saveFacultyProfile({...fac,...settings,name:newName,dept:newDept}))) return;

    const oldName = fac.name;
    Object.assign(fac, settings, { name: newName });
    fac.dept = newDept;
    syncRenamedUser(email, oldName, newName);
    const user = USERS.find(u => u.email.toLowerCase() === email.toLowerCase());
    if (user) user.employmentType = newStatus;

    closeChangeFacultyDeptModal();
    renderFacultyCards();
    renderUserTable();
    renderGrid();
    if (typeof renderScheduleViewer === 'function') renderScheduleViewer();
    if (typeof renderScheduleReports === 'function') renderScheduleReports();
    const deptModal = document.getElementById('deptModal');
    if (deptModal && deptModal.style.display === 'flex') renderDeptList();
    renderDeptFilterOptions();
  } finally {
    facultyProfileBusy = false;
    if (saveBtn) saveBtn.disabled = false;
  }
};
