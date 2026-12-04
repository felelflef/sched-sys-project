// module 4 — faculty profiles: list, teaching loads, add and remove

function renderDeptFilterOptions() {
  const select = document.getElementById('facultyDeptFilter');
  if (!select) return;
  fillDepartmentSelect(select, select.value, '<option value="all">All Departments</option>');
}

// draws the faculty profiles table: department, certificates, load, availability and level of each teacher
function renderFacultyCards() {
  const tbody = document.getElementById('facultyTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  const isAdmin = canManageData();
  // give classes needs a timetable in the open term to fit the teacher into
  const termLevel = termSchoolLevel(getActiveAcademicContext().activeTerm.id);
  const hasTermTimetable = activeTermClasses().length > 0;
  const btnAddFac = document.getElementById('btnAddFaculty');
  if (btnAddFac) {
    btnAddFac.style.display = isAdmin ? 'inline-flex' : 'none';
  }
  const btnManageDepts = document.getElementById('btnManageDepts');
  if (btnManageDepts) {
    btnManageDepts.style.display = isAdmin ? 'inline-flex' : 'none';
  }
  const btnManageCerts = document.getElementById('btnManageCerts');
  if (btnManageCerts) {
    btnManageCerts.style.display = isAdmin ? 'inline-flex' : 'none';
  }
  const btnDefaultLoads = document.getElementById('btnDefaultLoads');
  if (btnDefaultLoads) btnDefaultLoads.style.display = isAdmin ? 'inline-flex' : 'none';

  const deptFilter = document.getElementById('facultyDeptFilter')?.value || 'all';
  const statusFilter = document.getElementById('facultyStatusFilter')?.value || 'all';

  const searchVal = (document.getElementById('facultySearchInput')?.value || '').trim().toLowerCase();
  const sortChoice = document.getElementById('facultySortSelect')?.value || 'az';

  const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
  const fullTime = FACULTY.filter(f => f.status !== 'Part-time').length;
  setText('statTotalFaculty', FACULTY.length);
  setText('statFullTimeFaculty', fullTime);
  setText('statPartTimeFaculty', FACULTY.length - fullTime);
  setText('statFccCertificates', FCC_CERTIFICATES.length);

  // sorted A–Z by name unless another order is picked; first added follows the list's own order
  const filtered = sortByChoice(FACULTY.filter(fac => {
    const matchDept = deptFilter === 'all' || fac.dept === deptFilter;
    const matchStatus = statusFilter === 'all' || fac.status === statusFilter;
    const matchSearch = !searchVal || fac.name.toLowerCase().includes(searchVal) || (fac.email || '').toLowerCase().includes(searchVal);
    return matchDept && matchStatus && matchSearch;
  }), sortChoice, fac => FACULTY.indexOf(fac), fac => fac.name);
  setText('facultySummaryText', filtered.length === FACULTY.length
    ? `${FACULTY.length} teachers, their subjects and their loads`
    : `Showing ${filtered.length} of ${FACULTY.length} teachers`);

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:32px 16px; color:var(--text-secondary);">No faculty members match the selected filters or search.</td></tr>';
    return;
  }

  filtered.forEach(fac => {
    const initials = fac.name.split(' ').filter(w => w.length > 1).map(w => w[0]).join('').slice(0,2);

    const safeEmailId = fac.email.replace(/[^a-zA-Z0-9]/g, '_');

    const certsHtml = facultyCertificates(fac).map(c => {
      const removeBtn = isAdmin ? `<span onclick="removeFacultyCertificate(${jsArg(fac.email)}, ${c.id}, event)" style="margin-left:5px; cursor:pointer; font-weight:800; opacity:0.6;" title="Remove ${escapeHtml(c.name)}">&times;</span>` : '';
      return `<span class="qual-tag locked" style="background:#F5F3FF; color:#6D28D9; border:1px solid #DDD6FE; font-weight:600; display:inline-flex; align-items:center;" title="${(c.subjects || []).length ? `Can teach only ${escapeHtml(c.subjects.join(', '))}` : `Can teach every ${escapeHtml(c.areas.join(', '))} subject in the catalog`}">${escapeHtml(c.name)}<span style="font-weight:500; opacity:0.75; margin-left:4px;">(${escapeHtml(certificateScopeLabel(c))})</span>${removeBtn}</span>`;
    }).join('') || `<span style="font-size:0.857rem; color:var(--danger); font-style:italic;">None: cannot be assigned any classes</span>`;

    // a qualified teacher under their minimum load can be given classes on a timetable that is already made
    const giveBtn = isAdmin && hasTermTimetable && facultyCertificates(fac).length > 0 && facultyTeachesLevel(fac, termLevel)
      && facultyLoadUnits(fac.name) < facultyMinUnits(fac) - 0.001
      ? `<button class="btn btn-outline btn-sm" style="margin-right:4px;" onclick="giveTeacherClasses(${jsArg(fac.email)})" title="Give ${escapeHtml(fac.name)} classes on this term's timetable (${formatUnits(facultyLoadUnits(fac.name))} of ${formatUnits(facultyMinUnits(fac))} minimum units)">Give Classes</button>`
      : '';
    const facultyActionBtns = isAdmin
      ? `${giveBtn}<button class="btn btn-outline btn-sm" style="margin-right:4px;" onclick="openChangeFacultyDeptModal(${jsArg(fac.email)})">Edit Profile</button>
         <button class="btn btn-danger btn-sm" onclick="promptDeleteFaculty(${jsArg(fac.email)})">Remove</button>`
      : ``;

    const level = facultyTeachingLevel(fac);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>
        <div class="faculty-cell">
          <div class="faculty-avatar" style="background:${escapeHtml(fac.bg)};">${escapeHtml(initials)}</div>
          <div>
            <div class="faculty-name">${escapeHtml(fac.name)}</div>
            <div class="faculty-email">${escapeHtml(fac.email)}</div>
          </div>
        </div>
      </td>
      <td>${escapeHtml(fac.dept)}</td>
      <td>
        ${escapeHtml(fac.status)}
        ${fac.status === 'Part-time' ? `<div class="faculty-availability">${(fac.availableDays || []).length
          ? `Available: ${escapeHtml(fac.availableDays.join(', '))} · ${escapeHtml(availabilityHoursLabel(fac.availableShifts))}`
          : 'Availability not set: can be scheduled any time'}</div>` : ''}
      </td>
      <td>
        <div class="faculty-badges">
          <span class="badge" style="${level === 'shs' ? 'background:#F3E8FF; color:#6B21A8;' : level === 'mixed' ? 'background:#FEF3C7; color:#92400E;' : 'background:#DBEAFE; color:#1E40AF;'}" title="Levels this teacher may teach">${escapeHtml(TEACHING_LEVEL_NAMES[level])}</span>
          ${fac.seasoned ? '<span class="badge" style="background:#FEF9C3; color:#854D0E;" title="Preferred when the generator hands out classes">Seasoned</span>' : ''}
        </div>
      </td>
      <td>
        <div class="faculty-certs">
          <div class="qual-tags">${certsHtml}</div>
          ${isAdmin ? `<button class="btn btn-outline btn-sm" onclick="toggleAddCertDropdown(${jsArg(fac.email)}, event)" title="Add an FCC certificate">+ Add</button>` : ''}
        </div>
        <div id="addCertContainer-${safeEmailId}" style="display:none; margin-top:6px;"></div>
      </td>
      <td style="text-align:right;">${facultyActionBtns}</td>
    `;
    tbody.appendChild(tr);
  });
}

// opens the master schedule's add a teacher, ready for this teacher
window.giveTeacherClasses = function(email) {
  const fac = FACULTY.find(f => f.email === email);
  if (!fac) return;
  switchPage('schedule');
  goToScheduleStep(7);
  openTeacherChangesModal('new', fac.name);
};

// asks before removing qualifications a teacher still teaches this term. if the user agrees,
// those classes come off the schedule with the qualification, so generate can reassign them.
// returns null if cancelled, otherwise whether classes were removed.
async function confirmClassRemoval(affected) {
  if (affected.length === 0) return { removeClasses: false };
  const teacherNames = [...new Set(affected.map(c => c.instructor))];
  const teachers = teacherNames.join(', ');
  const codes = [...new Set(affected.map(c => c.subjectCode))].join(', ');
  const count = affected.length;
  const ok = await askConfirm(`${teachers} ${teacherNames.length === 1 ? 'teaches' : 'teach'} ${count} ${codes} class${count === 1 ? '' : 'es'} this term.\n\nRemoving the qualification also takes ${count === 1 ? 'that class' : 'those classes'} off the schedule. You can then run Generate to give ${count === 1 ? 'it' : 'them'} to another qualified teacher.`, { title: 'Remove the qualification?', confirmLabel: `Remove and Unschedule ${count === 1 ? 'Class' : 'Classes'}`, danger: true });
  if (!ok) return null;
  MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => !affected.includes(c));
  return { removeClasses: true };
}

// checks a profile change against the teacher's scheduled classes.
// a lowered max load below what they already teach is refused; classes outside new availability are returned.
function facultyChangeImpact(fac, status, days, shifts, maxLoad) {
  const theirs = MASTER_SCHEDULE_DATA.filter(c => c.instructor === fac.name);
  const limited = status === 'Part-time' && days.length > 0 && shifts.length > 0;
  const broken = limited ? theirs.filter(c => !isWithinAvailability(days, shifts, c.day, c.startTime, c.endTime)) : [];
  if (maxLoad < facultyMaxUnits(fac)) {
    // each term's units plus the busiest overlapping term of each other level, as the scheduler counts them
    const unitsIn = id => facultyLoadUnits(fac.name, theirs.filter(c => c.termId === id && !broken.includes(c)));
    for (const termId of new Set(theirs.map(c => c.termId))) {
      const busiest = {};
      concurrentTermIds(termId).forEach(other => {
        const level = termSchoolLevel(other);
        busiest[level] = Math.max(busiest[level] || 0, unitsIn(other));
      });
      const otherUnits = Object.values(busiest).reduce((sum, u) => sum + u, 0);
      const units = unitsIn(termId) + otherUnits;
      if (units > maxLoad + 0.001) {
        const term = SCHOOL_TERMS.find(t => t.id === termId);
        return { refuse: `${fac.name} already teaches ${formatUnits(units)} units${term ? ` in ${term.termName}` : ''}${otherUnits > 0 ? ', counting the overlapping College or SHS term' : ''}, so the max load can't be set to ${maxLoad}. Move some of their classes to another teacher first.` };
      }
    }
  }
  return { broken };
}

// min and max load inputs (units). changing the status fills in that status's usual range.
function setLoadInputs(prefix, min, max) {
  document.getElementById(`${prefix}MinLoad`).value = min;
  document.getElementById(`${prefix}MaxLoad`).value = max;
}
// faculty profiles > default loads: the school's usual loads for full-time and part-time teachers
window.openDefaultLoadsModal = function() {
  document.getElementById('defLoadFullMin').value = DEFAULT_LOAD_UNITS['Full-time'].min;
  document.getElementById('defLoadFullMax').value = DEFAULT_LOAD_UNITS['Full-time'].max;
  document.getElementById('defLoadPartMin').value = DEFAULT_LOAD_UNITS['Part-time'].min;
  document.getElementById('defLoadPartMax').value = DEFAULT_LOAD_UNITS['Part-time'].max;
  document.getElementById('defLoadApplyExisting').checked = false;
  document.getElementById('defaultLoadsError').style.display = 'none';
  document.getElementById('defaultLoadsModal').style.display = 'flex';
};
window.closeDefaultLoadsModal = function() {
  document.getElementById('defaultLoadsModal').style.display = 'none';
};
// saves the default min and max teaching loads for full-time and part-time teachers (save_default_loads)
window.submitDefaultLoads = async function() {
  const read = id => document.getElementById(id).value;
  const errorBox = document.getElementById('defaultLoadsError');
  const showError = text => { errorBox.textContent = text; errorBox.style.display = 'block'; };
  const values = { full_min: read('defLoadFullMin'), full_max: read('defLoadFullMax'), part_min: read('defLoadPartMin'), part_max: read('defLoadPartMax') };
  const problem = INPUT_RULES.int('Full-time minimum', values.full_min, 0, 40) || INPUT_RULES.int('Full-time maximum', values.full_max, 3, 40)
    || INPUT_RULES.int('Part-time minimum', values.part_min, 0, 40) || INPUT_RULES.int('Part-time maximum', values.part_max, 3, 40);
  if (problem) return showError(problem);
  const n = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, parseInt(v, 10)]));
  if (n.full_min > n.full_max || n.part_min > n.part_max) return showError("A minimum load can't be more than its maximum.");
  const old = { 'Full-time': { ...DEFAULT_LOAD_UNITS['Full-time'] }, 'Part-time': { ...DEFAULT_LOAD_UNITS['Part-time'] } };
  if (!IS_STANDALONE) {
    const res = await fetch('api/schedules.php', { method: 'POST', headers: { 'Content-Type': 'application/json' }, quietFailure: true, body: JSON.stringify({ action: 'save_default_loads', ...n }) }).catch(() => null);
    const body = res ? await res.json().catch(() => ({})) : {};
    if (!res || !res.ok || !body.success) return showError(body.message || "Couldn't reach the server, so the default loads weren't saved.");
  }
  // who is on the old defaults is decided before the defaults change (a teacher with no minimum saved follows them)
  const onOldDefaults = FACULTY.filter(f => {
    const status = f.status === 'Part-time' ? 'Part-time' : 'Full-time';
    return facultyMinUnits(f) === old[status].min && facultyMaxUnits(f) === old[status].max;
  });
  setDefaultLoadUnits({ 'Full-time': { min: n.full_min, max: n.full_max }, 'Part-time': { min: n.part_min, max: n.part_max } });
  // teachers still on the old defaults move to the new ones; a load set by hand stays as it is
  let moved = 0;
  if (document.getElementById('defLoadApplyExisting').checked) {
    onOldDefaults.forEach(f => {
      const status = f.status === 'Part-time' ? 'Part-time' : 'Full-time';
      f.minLoad = DEFAULT_LOAD_UNITS[status].min;
      f.maxLoad = DEFAULT_LOAD_UNITS[status].max;
      saveFacultyAvailability(f);
      moved++;
    });
  }
  saveStateToStorage();
  closeDefaultLoadsModal();
  renderFacultyCards();
  alert(`Default loads saved: full-time ${n.full_min}–${n.full_max} units, part-time ${n.part_min}–${n.part_max} units.${moved ? ` ${moved} teacher${moved === 1 ? '' : 's'} on the old defaults now use them.` : ''}`);
};

function applyLoadDefaults(prefix, status) {
  const range = defaultLoadUnits(status);
  setLoadInputs(prefix, range.min, range.max);
}
// reads and checks the min and max load boxes of a form
function readLoadInputs(prefix) {
  const minRaw = document.getElementById(`${prefix}MinLoad`).value;
  const maxRaw = document.getElementById(`${prefix}MaxLoad`).value;
  const problem = INPUT_RULES.int('Minimum load', minRaw, 0, 40) || INPUT_RULES.int('Maximum load', maxRaw, 3, 40);
  if (problem) return { problem };
  const min = parseInt(minRaw, 10);
  const max = parseInt(maxRaw, 10);
  if (min > max) return { problem: `The minimum load (${min} units) can't be more than the maximum (${max} units).` };
  return { min, max };
}

// classes a teacher would no longer be allowed to teach under a new teaching level
function teachingLevelBroken(fac, newLevel) {
  if (newLevel === 'mixed') return [];
  return MASTER_SCHEDULE_DATA.filter(c => c.instructor === fac.name && c.termId && termSchoolLevel(c.termId) !== newLevel);
}

function askTeachingLevelUnschedule(fac, broken, newLevel) {
  return askToUnscheduleBroken(broken, 'Change teaching level?', `As a ${TEACHING_LEVEL_NAMES[newLevel]} teacher, ${fac.name} can't keep their ${newLevel === 'shs' ? 'college' : 'Senior High School'} classes.`);
}

function askAvailabilityUnschedule(fac, broken) {
  return askToUnscheduleBroken(broken, 'Change availability?', `${fac.name}'s new available days and shifts don't cover some of their classes.`);
}

// current classes (active term and terms running alongside it) whose teacher stops being qualified after a change.
// change.certs is the certificate list after the change; change.fac holds one teacher's new certificates.
function classesLosingQualification(change) {
  const certs = change.certs || FCC_CERTIFICATES;
  return currentAndOverlappingClasses().filter(c => {
    const fac = FACULTY.find(f => f.name === c.instructor);
    if (!fac || !isFacultyQualified(fac, c.subjectCode)) return false;
    const after = change.fac && (fac.email || '').toLowerCase() === change.fac.email.toLowerCase() ? { ...fac, ...change.fac } : fac;
    return !isFacultyQualified(after, c.subjectCode, certs);
  });
}

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('facultyDeptFilter')?.addEventListener('change', renderFacultyCards);
  document.getElementById('facultyStatusFilter')?.addEventListener('change', renderFacultyCards);
});

// add faculty modal functions
window.openAddFacultyModal = function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can add faculty profiles.');
    return;
  }
  const userSelect = document.getElementById('newFacUserSelect');
  if (userSelect) {
    userSelect.innerHTML = '';
    // registered accounts in user management eligible for teaching
    const registeredFacultyUsers = USERS.filter(u => u.role === 'faculty' || u.role === 'program-head');
    
    if (registeredFacultyUsers.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No registered faculty accounts found in User Management';
      userSelect.appendChild(opt);
    } else {
      registeredFacultyUsers.forEach(u => {
        const opt = document.createElement('option');
        opt.value = u.email;
        const hasProfile = FACULTY.some(f => f.email.toLowerCase() === u.email.toLowerCase());
        opt.textContent = `${u.name} (${u.email}) — ${u.roleLabel}${hasProfile ? ' [Profile Active]' : ''}`;
        userSelect.appendChild(opt);
      });
    }
  }

  fillDepartmentSelect(document.getElementById('newFacDept'));

  document.getElementById('newFacStatus').value = 'Full-time';
  document.getElementById('newFacLevel').value = 'tertiary';
  document.getElementById('newFacSeasoned').checked = false;
  renderAvailabilityPicker('newFac', 'Full-time');
  applyLoadDefaults('newFac', 'Full-time');
  renderCertificatePicker('newFacCertPicker');

  if (userSelect && userSelect.value) {
    window.handleFacultyUserDropdownChange(userSelect.value);
  }

  document.getElementById('addFacultyModal').style.display = 'flex';
};

window.closeAddFacultyModal = function() {
  document.getElementById('addFacultyModal').style.display = 'none';
};

// add faculty form: picking an account fills in its department
window.handleFacultyUserDropdownChange = function(email) {
  if (!email) return;
  const user = USERS.find(u => u.email.toLowerCase() === email.toLowerCase());
  if (!user) return;

  const deptSelect = document.getElementById('newFacDept');
  for (let i = 0; i < deptSelect.options.length; i++) {
    if (user.roleLabel.toLowerCase().includes(deptSelect.options[i].value.toLowerCase())) {
      deptSelect.selectedIndex = i;
      break;
    }
  }

  const existingFac = FACULTY.find(f => f.email.toLowerCase() === email.toLowerCase());
  if (existingFac) {
    if (existingFac.dept) deptSelect.value = existingFac.dept;
    if (existingFac.status) document.getElementById('newFacStatus').value = existingFac.status;
    document.getElementById('newFacLevel').value = facultyTeachingLevel(existingFac);
    document.getElementById('newFacSeasoned').checked = !!existingFac.seasoned;
    renderAvailabilityPicker('newFac', existingFac.status || 'Full-time', existingFac.availableDays || [], existingFac.availableShifts || []);
    setLoadInputs('newFac', facultyMinUnits(existingFac), facultyMaxUnits(existingFac));
    renderCertificatePicker('newFacCertPicker', existingFac.certificates || []);
  }
};

// saves a new faculty profile: availability and load (save_faculty_availability) and certificates (save_faculty_qualifications)
window.submitAddFaculty = async function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can save faculty profiles.');
    closeAddFacultyModal();
    return;
  }
  const email = document.getElementById('newFacUserSelect')?.value;
  if (!email) {
    alert('Please select an account registered in User Management.');
    return;
  }

  const user = USERS.find(u => u.email.toLowerCase() === email.toLowerCase());
  if (!user) {
    alert('Selected user account was not found in User Management.');
    return;
  }

  const dept = document.getElementById('newFacDept').value;
  const status = document.getElementById('newFacStatus').value;
  const load = readLoadInputs('newFac');
  if (load.problem) {
    alert(load.problem);
    return;
  }
  const picked = readAvailabilityPicker('newFac');
  const availabilityProblem = availabilityFormProblem(user.name, status, picked);
  if (availabilityProblem) {
    alert(availabilityProblem);
    return;
  }
  const availableDays = status === 'Part-time' ? picked.days : [];
  const availableShifts = status === 'Part-time' ? picked.shifts : [];
  const maxLoad = load.max;
  const minLoad = load.min;
  const teachingLevel = document.getElementById('newFacLevel').value;
  const certificates = readCertificatePicker('newFacCertPicker');
  const seasoned = document.getElementById('newFacSeasoned').checked;

  const existingFacIndex = FACULTY.findIndex(f => f.email.toLowerCase() === email.toLowerCase());
  let removeClasses = false;
  if (existingFacIndex >= 0) {
    const impact = facultyChangeImpact(FACULTY[existingFacIndex], status, availableDays, availableShifts, maxLoad);
    if (impact.refuse) {
      alert(impact.refuse);
      return;
    }
    if (!(await askAvailabilityUnschedule(FACULTY[existingFacIndex], impact.broken))) return;
    const levelBroken = teachingLevelBroken(FACULTY[existingFacIndex], teachingLevel).filter(c => !impact.broken.includes(c));
    if (!(await askTeachingLevelUnschedule(FACULTY[existingFacIndex], levelBroken, teachingLevel))) return;
    impact.broken.push(...levelBroken);
    const removal = await confirmClassRemoval(classesLosingQualification({ fac: { email, certificates } }));
    if (!removal) return;
    removeClasses = removal.removeClasses;
    removeClassesAndSave(impact.broken);
  }
  const colors = ['#25447A', '#2E7D5B', '#6C3483', '#C27A1A', '#2980B9', '#C0392B'];

  if (existingFacIndex >= 0) {
    // update profile
    FACULTY[existingFacIndex].dept = dept;
    FACULTY[existingFacIndex].status = status;
    FACULTY[existingFacIndex].maxLoad = maxLoad;
    FACULTY[existingFacIndex].minLoad = minLoad;
    FACULTY[existingFacIndex].teachingLevel = teachingLevel;
    FACULTY[existingFacIndex].certificates = certificates;
    FACULTY[existingFacIndex].seasoned = seasoned;
    FACULTY[existingFacIndex].availableDays = availableDays;
    FACULTY[existingFacIndex].availableShifts = availableShifts;
  } else {
    // create profile
    FACULTY.push({
      name: user.name,
      email: user.email,
      dept,
      status,
      maxLoad,
      minLoad,
      teachingLevel,
      certificates,
      seasoned,
      availableDays,
      availableShifts,
      bg: colors[Math.floor(Math.random() * colors.length)]
    });
  }

  if (user) {
    user.employmentType = status;
  }

  if (IS_STANDALONE && VALID_USERS[user.email] && !VALID_USERS[user.email].password) {
    VALID_USERS[user.email].password = 'password';
  }

  if (typeof saveStateToStorage === 'function') saveStateToStorage();
  saveFacultyQualifications({ email: user.email, certificates }, removeClasses);
  saveFacultyAvailability({ email: user.email, status, availableDays, availableShifts, maxLoad, minLoad, teachingLevel, seasoned });
  closeAddFacultyModal();
  renderFacultyCards();
  renderUserTable();
  renderDeptFilterOptions();
  if (document.getElementById('deptModal').style.display === 'flex') {
    renderDeptList();
  }
};

// opens the remove faculty window, listing the classes the teacher still has
window.promptDeleteFaculty = function(identifier) {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can remove faculty profiles.');
    return;
  }
  const fac = FACULTY.find(f => (f.email && f.email.toLowerCase() === identifier.toLowerCase()) || (f.name && f.name.toLowerCase() === identifier.toLowerCase()));
  if (!fac) return;

  document.getElementById('deleteFacultyTargetEmail').value = fac.email;
  document.getElementById('deleteFacultyNameDisplay').textContent = fac.name;
  document.getElementById('deleteFacultyEmailDisplay').textContent = `${fac.email} · ${fac.dept} (${fac.status})`;
  document.getElementById('deleteFacultyModal').style.display = 'flex';
};

window.closeDeleteFacultyModal = function() {
  document.getElementById('deleteFacultyModal').style.display = 'none';
};

// "19 classes: 9 in 1st Sem AY 2026-2027 and 10 in 2nd Sem AY 2026-2027"
function classesByTermText(classes) {
  const counts = new Map();
  classes.forEach(c => counts.set(c.termId, (counts.get(c.termId) || 0) + 1));
  const startOf = termId => (SCHOOL_TERMS.find(t => t.id === termId) || {}).startDate || '';
  const parts = [...counts].sort((a, b) => startOf(a[0]).localeCompare(startOf(b[0]))).map(([termId, n]) => `${n} in ${SCHOOL_TERMS.some(t => t.id === termId) ? termLabelFor(termId) : 'a term that no longer exists'}`);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return `${classes.length} class${classes.length === 1 ? '' : 'es'}: ${list}`;
}

// removes a faculty profile: their certificates and classes are taken off and the change is saved
window.confirmDeleteFacultyProfile = async function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can remove faculty profiles.');
    return;
  }
  const email = document.getElementById('deleteFacultyTargetEmail').value;
  const fac = FACULTY.find(f => f.email && f.email.toLowerCase() === email.toLowerCase());
  const facName = fac ? fac.name : null;
  // classes in any term count, so the message says where they are. taking them off the timetable lets
  // generate give them to other teachers; otherwise nothing changes.
  const theirClasses = IS_STANDALONE || !facName ? [] : MASTER_SCHEDULE_DATA.filter(c => c.instructor === facName);
  if (theirClasses.length) {
    closeDeleteFacultyModal();
    const count = theirClasses.length;
    const ok = await askConfirm(`${facName} still teaches ${classesByTermText(theirClasses)}.\n\nReassign ${count === 1 ? 'it' : 'them'} first, or take ${count === 1 ? 'it' : 'them'} off the timetable now and remove this profile. You can then run Generate in ${new Set(theirClasses.map(c => c.termId)).size === 1 ? 'that term' : 'each term'} to give the classes to other teachers.`,
      { title: 'This teacher still has classes', confirmLabel: `Take Off ${count} Class${count === 1 ? '' : 'es'} and Remove`, danger: true });
    if (!ok) return;
    // every affected term is saved, and all must succeed, before the certificates go: the server refuses to take
    // certificates from a teacher who still has classes
    const termIds = [...new Set(theirClasses.map(c => c.termId))];
    MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => !theirClasses.includes(c));
    saveStateToStorage();
    const results = await Promise.all(termIds.map(termId => saveTermSchedule('bulk_save_schedules', termId, MASTER_SCHEDULE_DATA.filter(c => c.termId === termId)).catch(() => null)));
    if (termIds.includes(getActiveAcademicContext().activeTerm.id)) clearEditUndo();
    renderGrid();
    updateScheduleStats();
    if (results.some(res => !res || !res.ok)) {
      await loadServerState();
      alert(`Not all of ${facName}'s classes could be taken off the timetable, so the profile was kept. Please try again.`);
      return;
    }
  }
  saveFacultyQualifications({ email, certificates: [] }, false, { removeProfile: true });
  FACULTY = FACULTY.filter(f => !f.email || f.email.toLowerCase() !== email.toLowerCase());
  if (typeof saveStateToStorage === 'function') saveStateToStorage();
  closeDeleteFacultyModal();
  renderFacultyCards();
  renderGrid();
};
