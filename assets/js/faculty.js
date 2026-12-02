/* ═══════════════════════════════════════════════════
   MODULE 4 — FACULTY PROFILES & DEPARTMENT MANAGEMENT
   ═══════════════════════════════════════════════════ */

function renderDeptFilterOptions() {
  const select = document.getElementById('facultyDeptFilter');
  if (!select) return;
  const currentVal = select.value;
  select.innerHTML = '<option value="all">All Departments</option>';
  DEPARTMENTS.forEach(dept => {
    const opt = document.createElement('option');
    opt.value = dept;
    opt.textContent = dept;
    if (dept === currentVal) opt.selected = true;
    select.appendChild(opt);
  });
}

function renderFacultyCards() {
  const tbody = document.getElementById('facultyTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  const isAdmin = canManageData();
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

  // Sorted A–Z by name unless another order is picked; First Added follows the list's own order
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

    const facultyActionBtns = isAdmin
      ? `<button class="btn btn-outline btn-sm" style="margin-right:4px;" onclick="openChangeFacultyDeptModal(${jsArg(fac.email)})">Edit Profile</button>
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

// Asks before removing qualifications a teacher still teaches this term. If the user agrees,
// those classes come off the schedule with the qualification, so Generate can reassign them.
// Returns null if cancelled, otherwise whether classes were removed.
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

// Checks a profile change against the teacher's scheduled classes.
// A lowered max load below what they already teach is refused; classes outside new availability are returned.
function facultyChangeImpact(fac, status, days, shifts, maxLoad) {
  const theirs = MASTER_SCHEDULE_DATA.filter(c => c.instructor === fac.name);
  const limited = status === 'Part-time' && days.length > 0 && shifts.length > 0;
  const broken = limited ? theirs.filter(c => !isWithinAvailability(days, shifts, c.day, c.startTime, c.endTime)) : [];
  if (maxLoad < facultyMaxUnits(fac)) {
    // Each term's units plus the busiest overlapping term of each other level, as the scheduler counts them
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

// Min and max load inputs (units). Changing the status fills in that status's usual range.
function setLoadInputs(prefix, min, max) {
  document.getElementById(`${prefix}MinLoad`).value = min;
  document.getElementById(`${prefix}MaxLoad`).value = max;
}
// Faculty Profiles > Default Loads: the school's usual loads for full-time and part-time teachers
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
  // Who is on the old defaults is decided before the defaults change (a teacher with no minimum saved follows them)
  const onOldDefaults = FACULTY.filter(f => {
    const status = f.status === 'Part-time' ? 'Part-time' : 'Full-time';
    return facultyMinUnits(f) === old[status].min && facultyMaxUnits(f) === old[status].max;
  });
  setDefaultLoadUnits({ 'Full-time': { min: n.full_min, max: n.full_max }, 'Part-time': { min: n.part_min, max: n.part_max } });
  // Teachers still on the old defaults move to the new ones; a load set by hand stays as it is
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

// Classes a teacher would no longer be allowed to teach under a new teaching level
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

// Current classes (active term and terms running alongside it) whose teacher stops being qualified after a change.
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

function renderCertificatePicker(containerId, selected = []) {
  const box = document.getElementById(containerId);
  if (!box) return;
  box.innerHTML = FCC_CERTIFICATES.map(c =>
    `<label class="availability-option" title="Covers ${escapeHtml(certificateScopeLabel(c))}"><input type="checkbox" data-cert="${containerId}" value="${c.id}" ${selected.includes(c.id) ? 'checked' : ''} /> ${escapeHtml(c.name)}</label>`
  ).join('') || '<span style="font-size:0.857rem; color:var(--text-secondary);">No FCC certificates yet. Add them with the FCC Certificates button.</span>';
}

function readCertificatePicker(containerId) {
  return [...document.querySelectorAll(`input[data-cert="${containerId}"]:checked`)].map(i => Number(i.value));
}

// ─── FCC certificate manager ───
window.openCertModal = function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Head/Admin or a Program Head/Assistant Principal can manage FCC certificates.');
    return;
  }
  resetCertForm();
  renderCertList();
  document.getElementById('certModal').style.display = 'flex';
};

window.closeCertModal = function() {
  document.getElementById('certModal').style.display = 'none';
};

function renderCertAreaPicker(selected = []) {
  document.getElementById('certAreaPicker').innerHTML = DEPARTMENTS.map(dept =>
    `<label class="availability-option"><input type="checkbox" data-group="cert-area" value="${escapeHtml(dept)}" ${selected.includes(dept) ? 'checked' : ''} onchange="renderCertSubjectPicker()" /> ${escapeHtml(dept)}</label>`
  ).join('');
}

// The subjects ticked in "Only selected subjects" (codes in capitals); kept while areas or the search change
let certChosenSubjects = new Set();

function certFormAreas() {
  return [...document.querySelectorAll('input[data-group="cert-area"]:checked')].map(i => i.value);
}

// "Only selected subjects": a checklist of the catalog subjects in the ticked areas, grouped by area
window.renderCertSubjectPicker = function() {
  const chosenMode = document.querySelector('input[name="certScope"]:checked')?.value === 'chosen';
  const wrap = document.getElementById('certSubjectPickerWrap');
  wrap.style.display = chosenMode ? '' : 'none';
  if (!chosenMode) return;
  const areas = certFormAreas();
  const query = document.getElementById('certSubjectSearch').value.trim().toLowerCase();
  const list = document.getElementById('certSubjectPicker');
  if (areas.length === 0) {
    list.innerHTML = '<p class="cert-subject-empty">Tick a subject area above to list its subjects.</p>';
  } else {
    list.innerHTML = areas.map(area => {
      const subjects = SUBJECTS.filter(s => s.dept === area)
        .filter(s => !query || `${s.code} ${s.title || ''}`.toLowerCase().includes(query))
        .sort((a, b) => a.code.localeCompare(b.code));
      if (subjects.length === 0) return query ? '' : `<div class="cert-subject-group"><div class="cert-subject-area">${escapeHtml(area)}</div><p class="cert-subject-empty">No catalog subjects in this area yet.</p></div>`;
      return `<div class="cert-subject-group"><div class="cert-subject-area">${escapeHtml(area)}</div>${subjects.map(s => {
        const code = s.code.trim().toUpperCase();
        return `<label class="cert-subject-item"><input type="checkbox" data-group="cert-subject" value="${escapeHtml(code)}" ${certChosenSubjects.has(code) ? 'checked' : ''}
          onchange="toggleCertSubject(this.value, this.checked)" /> <strong>${escapeHtml(s.code)}</strong> <span>${escapeHtml(s.title || '')}</span></label>`;
      }).join('')}</div>`;
    }).join('') || '<p class="cert-subject-empty">No subjects match that search.</p>';
  }
  updateCertSubjectCount();
};

window.toggleCertSubject = function(code, checked) {
  if (checked) certChosenSubjects.add(code); else certChosenSubjects.delete(code);
  updateCertSubjectCount();
};

// Only subjects that are still in a ticked area count
function certChosenInAreas() {
  const areas = certFormAreas();
  return [...certChosenSubjects].filter(code => areas.includes(subjectArea(code))).sort();
}

function updateCertSubjectCount() {
  const count = certChosenInAreas().length;
  document.getElementById('certSubjectCount').textContent = `${count} subject${count === 1 ? '' : 's'} selected`;
}

function setCertScope(subjects) {
  certChosenSubjects = new Set(subjects || []);
  document.querySelector(`input[name="certScope"][value="${certChosenSubjects.size ? 'chosen' : 'all'}"]`).checked = true;
  document.getElementById('certSubjectSearch').value = '';
  renderCertSubjectPicker();
}

function resetCertForm() {
  document.getElementById('certEditId').value = '';
  document.getElementById('certNameInput').value = '';
  document.getElementById('certFormTitle').textContent = 'New certificate';
  document.getElementById('certSubmitBtn').textContent = '+ Add Certificate';
  document.getElementById('certCancelEditBtn').style.display = 'none';
  renderCertAreaPicker();
  setCertScope([]);
}

function renderCertList() {
  const box = document.getElementById('certListContainer');
  if (!box) return;
  box.innerHTML = FCC_CERTIFICATES.map(c => {
    const holders = FACULTY.filter(f => (f.certificates || []).includes(c.id)).map(f => f.name);
    const covered = SUBJECTS.filter(s => certificateCovers(c, s.code, s.dept));
    const chosen = (c.subjects || []).length > 0;
    const coverText = chosen
      ? `Covers only ${covered.length} chosen subject${covered.length === 1 ? '' : 's'} in ${c.areas.join(', ')}: ${covered.map(s => s.code).join(', ') || 'none in the catalog now'}`
      : `Covers every subject in ${c.areas.join(', ')} · ${covered.length} catalog subject${covered.length === 1 ? '' : 's'}`;
    return `<div style="display:flex; align-items:center; justify-content:space-between; padding:10px 14px; background:#F8FAFD; border:1px solid var(--border-subtle); border-radius:8px; gap:8px;">
      <div style="flex:1; min-width:0;">
        <div style="font-weight:600; font-size:0.929rem; color:var(--text-primary);">${escapeHtml(c.name)}</div>
        <div style="font-size:0.857rem; color:var(--text-secondary);">${escapeHtml(coverText)}</div>
        <div style="font-size:0.857rem; color:var(--text-secondary);">${holders.length ? `Held by ${escapeHtml(holders.join(', '))}` : 'No holders yet: give it to teachers in Edit Profile'}</div>
      </div>
      <div style="display:flex; gap:6px;">
        <button class="btn btn-outline btn-sm" onclick="editCertificate(${c.id})">Edit</button>
        <button class="btn btn-danger btn-sm" onclick="deleteCertificate(${c.id})">Delete</button>
      </div>
    </div>`;
  }).join('') || '<div style="font-size:0.857rem; color:var(--text-secondary);">No certificates yet.</div>';
}

window.editCertificate = function(id) {
  const cert = FCC_CERTIFICATES.find(c => c.id === id);
  if (!cert) return;
  document.getElementById('certEditId').value = cert.id;
  document.getElementById('certNameInput').value = cert.name;
  document.getElementById('certFormTitle').textContent = `Edit ${cert.name}`;
  document.getElementById('certSubmitBtn').textContent = 'Save Certificate';
  document.getElementById('certCancelEditBtn').style.display = '';
  renderCertAreaPicker(cert.areas);
  setCertScope(cert.subjects || []);
  document.getElementById('certNameInput').focus();
};

function refreshAfterCertificateChange() {
  saveStateToStorage();
  resetCertForm();
  renderCertList();
  renderFacultyCards();
  renderSubjectTable();
  if (typeof renderSubjectOfferingTable === 'function') renderSubjectOfferingTable();
  if (typeof renderGrid === 'function') renderGrid();
}

window.submitCertificate = async function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Head/Admin or a Program Head/Assistant Principal can manage FCC certificates.');
    return;
  }
  const id = parseInt(document.getElementById('certEditId').value, 10) || 0;
  const name = document.getElementById('certNameInput').value.trim().replace(/\s+/g, ' ');
  const areas = [...document.querySelectorAll('input[data-group="cert-area"]:checked')].map(i => i.value);
  if (!name) {
    alert('Please name the certificate, for example FCC - IT / CS.');
    return;
  }
  const nameProblem = name.length > 60 ? 'Certificate name must be 60 characters or fewer.' : INPUT_RULES.text('Certificate name', name);
  if (nameProblem) {
    alert(nameProblem);
    return;
  }
  if (areas.length === 0) {
    alert('Tick at least one subject area the certificate covers.');
    return;
  }
  const chosenMode = document.querySelector('input[name="certScope"]:checked')?.value === 'chosen';
  const subjects = chosenMode ? certChosenInAreas() : [];
  if (chosenMode && subjects.length === 0) {
    alert('Tick at least one subject, or choose "All subjects in these areas".');
    return;
  }
  if (FCC_CERTIFICATES.some(c => c.id !== id && c.name.toLowerCase() === name.toLowerCase())) {
    alert('Another certificate already has that name.');
    return;
  }
  const newId = FCC_CERTIFICATES.reduce((max, c) => Math.max(max, c.id), 0) + 1;
  const cert = { id: id || newId, name, areas, subjects };
  const updated = id ? FCC_CERTIFICATES.map(c => c.id === id ? cert : c) : [...FCC_CERTIFICATES, cert];
  const lost = id ? classesLosingQualification({ certs: updated }) : [];
  if (!(await askToUnscheduleBroken(lost, `Change ${name}?`, `${name} would no longer cover some subjects its holders teach this term.`))) return;
  MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => !lost.includes(c));
  FCC_CERTIFICATES = updated;
  saveCertificateToServer(cert, !id, lost.length > 0);
  refreshAfterCertificateChange();
};

window.deleteCertificate = async function(id) {
  if (!canManageData()) {
    alert('Access Denied: Only the Head/Admin or a Program Head/Assistant Principal can manage FCC certificates.');
    return;
  }
  const cert = FCC_CERTIFICATES.find(c => c.id === id);
  if (!cert) return;
  const remaining = FCC_CERTIFICATES.filter(c => c.id !== id);
  const lost = classesLosingQualification({ certs: remaining });
  const holders = FACULTY.filter(f => (f.certificates || []).includes(id));
  const ok = lost.length > 0
    ? await askToUnscheduleBroken(lost, `Delete ${cert.name}?`, `Teachers rely on ${cert.name} for some of their classes this term.`)
    : await askConfirm(`${cert.name} will be deleted${holders.length ? ` and taken away from ${holders.map(f => f.name).join(', ')}` : ''}.`, { title: 'Delete this certificate?', confirmLabel: 'Delete Certificate', danger: true });
  if (!ok) return;
  MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => !lost.includes(c));
  FCC_CERTIFICATES = remaining;
  holders.forEach(f => { f.certificates = f.certificates.filter(c => c !== id); });
  deleteCertificateFromServer(id, lost.length > 0);
  refreshAfterCertificateChange();
};

// Card quick actions: add or remove one FCC certificate
window.toggleAddCertDropdown = function(email, event) {
  if (event) event.stopPropagation();
  const safeId = email.replace(/[^a-zA-Z0-9]/g, '_');
  const container = document.getElementById(`addCertContainer-${safeId}`);
  if (!container) return;
  if (container.style.display === 'block') {
    container.style.display = 'none';
    return;
  }
  const fac = FACULTY.find(f => f.email && f.email.toLowerCase() === email.toLowerCase());
  if (!fac) return;
  const available = FCC_CERTIFICATES.filter(c => !(fac.certificates || []).includes(c.id));
  container.innerHTML = available.length === 0
    ? '<div style="font-size:0.857rem; color:var(--text-secondary); padding:4px;">This teacher already holds every certificate. Make new ones with the FCC Certificates button.</div>'
    : `<div style="background:#F8FAFD; border:1px solid #DDD6FE; border-radius:6px; padding:6px 8px; margin-top:4px;">
        <div id="selectAddCert-${safeId}" class="availability-options" style="margin-bottom:6px;">
          ${available.map(c => `<label class="availability-option" title="Covers ${escapeHtml(certificateScopeLabel(c))}"><input type="checkbox" value="${c.id}" /> ${escapeHtml(c.name)}</label>`).join('')}
        </div>
        <div style="display:flex; gap:6px; justify-content:flex-end;">
          <button class="btn btn-outline btn-sm" onclick="toggleAddCertDropdown(${jsArg(fac.email)})">Cancel</button>
          <button class="btn btn-primary btn-sm" onclick="confirmAddFacultyCert(${jsArg(fac.email)})">Add selected</button>
        </div>
      </div>`;
  container.style.display = 'block';
};

window.confirmAddFacultyCert = function(email) {
  const safeId = email.replace(/[^a-zA-Z0-9]/g, '_');
  const picker = document.getElementById(`selectAddCert-${safeId}`);
  const ids = picker ? [...picker.querySelectorAll('input[type="checkbox"]:checked')].map(cb => Number(cb.value)) : [];
  if (ids.length === 0) {
    alert('Tick at least one certificate to add.');
    return;
  }
  const fac = FACULTY.find(f => f.email && f.email.toLowerCase() === email.toLowerCase());
  if (!fac) return;
  fac.certificates = [...new Set([...(fac.certificates || []), ...ids])];
  if (typeof saveStateToStorage === 'function') saveStateToStorage();
  saveFacultyQualifications(fac);
  renderFacultyCards();
  if (typeof renderGrid === 'function') renderGrid();
};

window.removeFacultyCertificate = async function(email, certId, event) {
  if (event) event.stopPropagation();
  const fac = FACULTY.find(f => f.email && f.email.toLowerCase() === email.toLowerCase());
  if (!fac) return;
  const kept = (fac.certificates || []).filter(id => id !== certId);
  const removal = await confirmClassRemoval(classesLosingQualification({ fac: { email: fac.email, certificates: kept } }));
  if (!removal) return;
  fac.certificates = kept;
  if (typeof saveStateToStorage === 'function') saveStateToStorage();
  saveFacultyQualifications(fac, removal.removeClasses);
  renderFacultyCards();
  if (typeof renderGrid === 'function') renderGrid();
};

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('facultyDeptFilter')?.addEventListener('change', renderFacultyCards);
  document.getElementById('facultyStatusFilter')?.addEventListener('change', renderFacultyCards);
});

// Department Management functions
window.openDeptModal = function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Head/Admin or a Program Head/Assistant Principal can manage departments.');
    return;
  }
  renderDeptList();
  document.getElementById('newDeptInput').value = '';
  document.getElementById('deptModal').style.display = 'flex';
};

window.closeDeptModal = function() {
  document.getElementById('deptModal').style.display = 'none';
};

function renderDeptList() {
  const container = document.getElementById('deptListContainer');
  if (!container) return;
  container.innerHTML = '';
  DEPARTMENTS.forEach((dept, idx) => {
    const facultyCount = FACULTY.filter(f => f.dept === dept).length;
    const row = document.createElement('div');
    row.style.cssText = 'display:flex; align-items:center; justify-content:space-between; padding:10px 14px; background:#F8FAFD; border:1px solid var(--border-subtle); border-radius:8px; gap:8px;';
    row.innerHTML = `
      <div style="flex:1;">
        <div style="font-weight:600; font-size:0.929rem; color:var(--text-primary);">${escapeHtml(dept)}</div>
        <div style="font-size:0.857rem; color:var(--text-secondary);">${facultyCount} faculty assigned</div>
      </div>
      <div style="display:flex; gap:6px;">
        <button class="btn btn-danger btn-sm" onclick="deleteDepartment(${idx})">Delete</button>
      </div>
    `;
    container.appendChild(row);
  });
}

window.addDepartment = function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Head/Admin or a Program Head/Assistant Principal can add departments.');
    return;
  }
  const input = document.getElementById('newDeptInput');
  const name = input.value.trim();
  if (!name) {
    alert('Please enter a department name.');
    return;
  }
  const deptProblem = name.length > 50 ? 'Department must be 50 characters or fewer.' : INPUT_RULES.text('Department', name);
  if (deptProblem) {
    alert(deptProblem);
    return;
  }
  if (DEPARTMENTS.some(d => d.toLowerCase() === name.toLowerCase())) {
    alert('This department already exists.');
    return;
  }
  DEPARTMENTS.push(name);
  input.value = '';
  saveStateToStorage();
  saveDepartmentsToServer();
  renderDeptList();
  renderDeptFilterOptions();
  renderFacultyCards();
  renderSubjectDeptFilterOptions();
};

window.deleteDepartment = function(idx) {
  if (!canManageData()) {
    alert('Access Denied: Only the Head/Admin or a Program Head/Assistant Principal can remove departments.');
    return;
  }
  if (idx < 0 || idx >= DEPARTMENTS.length) return;
  if (DEPARTMENTS.length <= 1) {
    alert('At least one academic department must remain in the system.');
    return;
  }
  const target = DEPARTMENTS[idx];
  DEPARTMENTS.splice(idx, 1);
  const fallback = DEPARTMENTS[0] || 'General';
  FACULTY.forEach(f => {
    if (f.dept === target) f.dept = fallback;
  });
  SUBJECTS.forEach(s => {
    if (s.dept === target) s.dept = fallback;
  });
  FCC_CERTIFICATES.forEach(c => {
    c.areas = [...new Set(c.areas.map(a => a === target ? fallback : a))];
  });
  saveStateToStorage();
  saveDepartmentsToServer();
  renderDeptList();
  renderDeptFilterOptions();
  renderFacultyCards();
  renderSubjectDeptFilterOptions();
  renderSubjectTable();
};

const AVAILABILITY_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// Part-time hours must sit inside the school day (the server checks the same) and last at least an hour
const AVAILABILITY_EARLIEST = '07:00';
const AVAILABILITY_LATEST = '20:30';

function renderAvailabilityPicker(prefix, status, days = [], shifts = []) {
  const option = (group, value, text, checked) =>
    `<label class="availability-option"><input type="checkbox" data-group="${prefix}-${group}" value="${value}" ${checked ? 'checked' : ''} /> ${text}</label>`;
  // Saved hours open as one range; shifts saved before ranges existed (AM, Midshift, PM) open as their hours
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
  // Saved as one range, such as "13:00-17:00"
  return { days: checked('day'), shifts: from && to ? [`${from}-${to}`] : [], from, to };
}

// Returns an error message, or null if this availability can be saved for the teacher
function availabilityFormProblem(name, status, picked) {
  if (status !== 'Part-time') return null;
  if (!picked.days.length || !picked.from || !picked.to) return 'Choose at least one day and the available hours (From and To) for a part-time teacher.';
  if (picked.from < AVAILABILITY_EARLIEST || picked.to > AVAILABILITY_LATEST) return 'Available hours must be between 7:00 AM and 8:30 PM.';
  if (timeToMinutes(picked.to) - timeToMinutes(picked.from) < 60) return 'The available hours must end at least 1 hour after they start.';
  // Classes outside the new availability are handled by facultyChangeImpact, which asks before unscheduling them
  return null;
}

window.openChangeFacultyDeptModal = function(identifier) {
  if (!canManageData()) {
    alert('Access Denied: Only the Head/Admin or a Program Head/Assistant Principal can edit faculty profiles.');
    return;
  }
  const fac = FACULTY.find(f => (f.email && f.email.toLowerCase() === identifier.toLowerCase()) || (f.name && f.name.toLowerCase() === identifier.toLowerCase()));
  if (!fac) return;

  document.getElementById('changeFacultyDeptTargetEmail').value = fac.email;
  const nameInput = document.getElementById('changeFacultyNameInput');
  if (nameInput) nameInput.value = fac.name;

  const emailDisplay = document.getElementById('changeFacultyDeptEmailDisplay');
  if (emailDisplay) emailDisplay.textContent = `${fac.email} · Current Dept: ${fac.dept}`;

  const select = document.getElementById('changeFacultyDeptSelect');
  select.innerHTML = '';
  DEPARTMENTS.forEach(dept => {
    const opt = document.createElement('option');
    opt.value = dept;
    opt.textContent = dept;
    if (dept === fac.dept) opt.selected = true;
    select.appendChild(opt);
  });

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

window.submitChangeFacultyDept = async function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Head/Admin or a Program Head/Assistant Principal can edit faculty profiles.');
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

  // 1. Update faculty profile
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

  // 2. Update registered account in USERS list
  const user = USERS.find(u => u.email.toLowerCase() === email.toLowerCase());
  if (user) {
    user.name = newName;
    user.employmentType = newStatus;
  }

  // 3. Update VALID_USERS cache
  if (VALID_USERS[email.toLowerCase()]) {
    VALID_USERS[email.toLowerCase()].name = newName;
    VALID_USERS[email.toLowerCase()].initials = newName.split(' ').filter(w => w.length > 0).map(w => w[0]).join('').slice(0, 2).toUpperCase() || 'ST';
  }

  // 4. Update assigned timetable slots if name changed

  // A renamed teacher keeps their classes
  if (typeof MASTER_SCHEDULE_DATA !== 'undefined' && Array.isArray(MASTER_SCHEDULE_DATA)) {
    MASTER_SCHEDULE_DATA.forEach(c => {
      if (c.instructor === oldName) {
        c.instructor = newName;
      }
    });
    queueScheduleSave();
  }

  // 5. Update CURRENT_USER if admin edited their own account
  if (CURRENT_USER && CURRENT_USER.email.toLowerCase() === email.toLowerCase()) {
    CURRENT_USER.name = newName;
    CURRENT_USER.initials = newName.split(' ').filter(w => w.length > 0).map(w => w[0]).join('').slice(0, 2).toUpperCase() || 'ST';
    const sidebarName = document.querySelector('.sidebar-footer .user-name');
    if (sidebarName) sidebarName.textContent = newName;
    const sidebarAvatar = document.querySelector('.sidebar-footer .avatar');
    if (sidebarAvatar) sidebarAvatar.textContent = CURRENT_USER.initials;
  }

  // 6. Persist name and subject_role to MySQL via API
  const nameParts = newName.split(' ');
  const firstName = nameParts[0];
  const lastName = nameParts.slice(1).join(' ') || nameParts[0];

  fetch('api/users.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'edit_user',
      email: email,
      first_name: firstName,
      last_name: lastName,
      subject_role: newDept
    })
  }).catch(() => {});

  closeChangeFacultyDeptModal();
  renderFacultyCards();
  renderUserTable();
  renderGrid();
  renderDeptList();
  renderDeptFilterOptions();
};

// Add Faculty Modal Functions
window.openAddFacultyModal = function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Head/Admin or a Program Head/Assistant Principal can add faculty profiles.');
    return;
  }
  const userSelect = document.getElementById('newFacUserSelect');
  if (userSelect) {
    userSelect.innerHTML = '';
    // Registered accounts in User Management eligible for teaching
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

  const deptSelect = document.getElementById('newFacDept');
  deptSelect.innerHTML = '';
  DEPARTMENTS.forEach(dept => {
    const opt = document.createElement('option');
    opt.value = dept;
    opt.textContent = dept;
    deptSelect.appendChild(opt);
  });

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

window.submitAddFaculty = async function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Head/Admin or a Program Head/Assistant Principal can save faculty profiles.');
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
    // Update profile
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
    // Create profile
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

window.promptDeleteFaculty = function(identifier) {
  if (!canManageData()) {
    alert('Access Denied: Only the Head/Admin or a Program Head/Assistant Principal can remove faculty profiles.');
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

window.confirmDeleteFacultyProfile = async function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Head/Admin or a Program Head/Assistant Principal can remove faculty profiles.');
    return;
  }
  const email = document.getElementById('deleteFacultyTargetEmail').value;
  const fac = FACULTY.find(f => f.email && f.email.toLowerCase() === email.toLowerCase());
  const facName = fac ? fac.name : null;
  // Classes in any term count, so the message says where they are. Taking them off the timetable lets
  // Generate give them to other teachers; otherwise nothing changes.
  const theirClasses = IS_STANDALONE || !facName ? [] : MASTER_SCHEDULE_DATA.filter(c => c.instructor === facName);
  if (theirClasses.length) {
    closeDeleteFacultyModal();
    const count = theirClasses.length;
    const ok = await askConfirm(`${facName} still teaches ${classesByTermText(theirClasses)}.\n\nReassign ${count === 1 ? 'it' : 'them'} first, or take ${count === 1 ? 'it' : 'them'} off the timetable now and remove this profile. You can then run Generate in ${new Set(theirClasses.map(c => c.termId)).size === 1 ? 'that term' : 'each term'} to give the classes to other teachers.`,
      { title: 'This teacher still has classes', confirmLabel: `Take Off ${count} Class${count === 1 ? '' : 'es'} and Remove`, danger: true });
    if (!ok) return;
    // Every affected term is saved, and all must succeed, before the certificates go: the server refuses to take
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
