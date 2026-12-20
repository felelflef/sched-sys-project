function renderDeptFilterOptions() {
  const select = document.getElementById('facultyDeptFilter');
  if (!select) return;
  fillDepartmentSelect(select, select.value, '<option value="all">All Departments</option>');
}

function renderFacultyCards() {
  const tbody = document.getElementById('facultyTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  const isAdmin = canManageData();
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

  const fullTime = FACULTY.filter(f => f.status !== 'Part-time').length;
  setText('statTotalFaculty', FACULTY.length);
  setText('statFullTimeFaculty', fullTime);
  setText('statPartTimeFaculty', FACULTY.length - fullTime);

  const levelFilter = document.getElementById('facultyLevelFilter')?.value;
  const openUnits = Number(document.getElementById('facultyOpenUnits')?.value || 0);
  const qualification = document.getElementById('facultySubjectFilter')?.value.trim().toLowerCase();
  const courses = qualification && SUBJECTS.filter(s => (s.code+' '+s.title).toLowerCase().includes(qualification)
    && (!levelFilter || catalogFitsLevel(s,levelFilter)));
  setText('facultyLoadTerm',termLabelFor(getActiveAcademicContext().activeTerm.id)+' · Assigned units include overlapping semesters.');
  const loadFilter = document.getElementById('facultyLoadFilter')?.value || 'all';
  const totals = peakConcurrentUsage(concurrentClasses(getActiveAcademicContext().activeTerm.id),'instructor',classUnits);
  for (const c of activeTermClasses()) totals.set(c.instructor,(totals.get(c.instructor)||0)+classUnits(c));
  const workload = new Map(FACULTY.map(f=>{
    const units = totals.get(f.name)||0, max = facultyMaxUnits(f), min = facultyMinUnits(f);
    const state = units>max ? 'Over maximum' : !units ? 'Unassigned' : units===max ? 'At maximum'
      : units<min ? 'Below minimum' : 'Within load';
    return [f,{units,max,min,state}];
  }));
  const facIndex = new Map(FACULTY.map((f, i) => [f, i]));
  const filtered = sortByChoice(FACULTY.filter(fac => {
    const matchDept = deptFilter === 'all' || fac.dept === deptFilter;
    const matchStatus = statusFilter === 'all' || fac.status === statusFilter;
    const matchSearch = !searchVal || fac.name.toLowerCase().includes(searchVal) || fac.email.split('@')[0].toLowerCase().includes(searchVal);
    const {units,max,min,state} = workload.get(fac);
    if (openUnits>0 && max-units<openUnits) return false;
    if (levelFilter && !facultyTeachesLevel(fac,levelFilter)) return false;
    if (courses && !courses.some(s=>isFacultyQualified(fac,s.code) &&
        ['shs','tertiary'].some(l=>facultyTeachesLevel(fac,l) && catalogFitsLevel(s,l)))) return false;
    const matches = loadFilter==='all' || loadFilter===state ||
      (loadFilter==='Remaining capacity' && units<max) || (loadFilter==='Below minimum' && units<min) ||
      (loadFilter==='No qualifications' && !fac.certificates?.length) ||
      (loadFilter==='Limited availability' && hasLimitedTeachingHours(fac));
    return matches && matchDept && matchStatus && matchSearch;
  }), sortChoice, fac => facIndex.get(fac), fac => fac.name);
  setText('facultySummaryText', filtered.length === FACULTY.length
    ? `${FACULTY.length} faculty profiles`
    : `Showing ${filtered.length} of ${FACULTY.length} teachers`);

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:32px 16px; color:var(--text-secondary);">No faculty members match the selected filters or search.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map(fac => {
    const {units,max,min,state} = workload.get(fac);
    const initials = nameInitials(fac.name);
    const facultyActionBtns = isAdmin
      ? `<button class="btn btn-outline btn-sm" onclick="openChangeFacultyDeptModal(${jsArg(fac.email)})">Edit Profile</button>`
      : '';
    const level = facultyTeachingLevel(fac);
    return `<tr>
      <td>
        <div class="faculty-cell">
          <div class="faculty-avatar" style="background:${escapeHtml(fac.bg)};">${escapeHtml(initials)}</div>
          <div>
            <div class="faculty-name">${escapeHtml(fac.name)}</div>
            <div class="faculty-email">${escapeHtml(fac.email.split('@')[0])}</div>
          </div>
        </div>
      </td>
      <td>${escapeHtml(fac.dept)}</td>
      <td>
        ${escapeHtml(fac.status)}
        ${fac.status === 'Part-time' ? `<div class="faculty-availability">${(fac.availableDays || []).length
          ? `Available: ${escapeHtml(fac.availableDays.join(', '))} · ${escapeHtml(availabilityHoursLabel(fac.availableShifts))}`
          : 'Availability not set'}</div>` : ''}
      </td>
      <td>
        <div class="faculty-badges">
          <span class="badge" style="${level === 'shs' ? 'background:#F3E8FF; color:#6B21A8;' : level === 'mixed' ? 'background:#FEF3C7; color:#92400E;' : 'background:#DBEAFE; color:#1E40AF;'}" title="Levels this teacher may teach">${escapeHtml(TEACHING_LEVEL_NAMES[level])}</span>
          ${fac.seasoned ? '<span class="badge" style="background:#FEF9C3; color:#854D0E;" title="Preferred when the generator hands out classes">Seasoned</span>' : ''}
        </div>
      </td>
      <td data-sort="${units}">${formatUnits(units)} / ${max}<br><small>Minimum ${min}</small></td>
      <td>${formatUnits(Math.max(0,max-units))}</td>
      <td><span class="work-badge" data-state="${state}">${state}</span>
        <button type="button" class="report-jump-link" onclick="viewTeacherSheet(${jsArg(fac.name)})">Timetable</button></td>
      <td style="text-align:right;">${facultyActionBtns}</td>
    </tr>`;
  }).join('');
}

function facultyChangeImpact(fac, status, days, shifts, maxLoad) {
  const theirs = currentAndOverlappingClasses().filter(c => c.instructor === fac.name);
  const limited = status === 'Part-time' && days.length > 0 && shifts.length > 0;
  const broken = limited ? theirs.filter(c => !isWithinAvailability(days, shifts, c.day, c.startTime, c.endTime)) : [];
  if (maxLoad < facultyMaxUnits(fac)) {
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

function setLoadInputs(prefix, min, max) {
  document.getElementById(`${prefix}MinLoad`).value = min;
  document.getElementById(`${prefix}MaxLoad`).value = max;
}
window.openDefaultLoadsModal = function() {
  document.getElementById('defLoadFullMin').value = DEFAULT_LOAD_UNITS['Full-time'].min;
  document.getElementById('defLoadFullMax').value = DEFAULT_LOAD_UNITS['Full-time'].max;
  document.getElementById('defLoadPartMin').value = DEFAULT_LOAD_UNITS['Part-time'].min;
  document.getElementById('defLoadPartMax').value = DEFAULT_LOAD_UNITS['Part-time'].max;
  document.getElementById('defLoadApplyExisting').checked = false;
  document.getElementById('defaultLoadsError').style.display = 'none';
  document.getElementById('defaultLoadsModal').style.display = 'flex';
};
window.closeDefaultLoadsModal = () => closeModal('defaultLoadsModal');
window.submitDefaultLoads = async function() {
  const read = id => document.getElementById(id).value;
  const errorBox = document.getElementById('defaultLoadsError');
  const showError = text => { errorBox.textContent = text; errorBox.style.display = 'block'; };
  const values = { full_min: read('defLoadFullMin'), full_max: read('defLoadFullMax'), part_min: read('defLoadPartMin'), part_max: read('defLoadPartMax') };
  const problem = INPUT_RULES.int('Full-time minimum', values.full_min, 24, 39) || INPUT_RULES.int('Full-time maximum', values.full_max, 30, 39)
    || INPUT_RULES.int('Part-time minimum', values.part_min, 0, 40) || INPUT_RULES.int('Part-time maximum', values.part_max, 3, 40);
  if (problem) return showError(problem);
  const n = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, parseInt(v, 10)]));
  if (n.full_min > n.full_max || n.part_min > n.part_max) return showError("A minimum load can't be more than its maximum.");
  const old = { 'Full-time': { ...DEFAULT_LOAD_UNITS['Full-time'] }, 'Part-time': { ...DEFAULT_LOAD_UNITS['Part-time'] } };
  const res = await fetch('api/schedules.php', { method: 'POST', headers: { 'Content-Type': 'application/json' }, quietFailure: true, body: JSON.stringify({ action: 'save_default_loads', ...n }) }).catch(() => null);
  const body = res ? await res.json().catch(() => ({})) : {};
  if (!res || !res.ok || !body.success) return showError(body.message || "Couldn't reach the server, so the default loads weren't saved.");
  const onOldDefaults = FACULTY.filter(f => {
    const status = f.status === 'Part-time' ? 'Part-time' : 'Full-time';
    return (f.minLoad ?? old[status].min) === old[status].min && facultyMaxUnits(f) === old[status].max;
  });
  setDefaultLoadUnits({ 'Full-time': { min: n.full_min, max: n.full_max }, 'Part-time': { min: n.part_min, max: n.part_max } });
  let moved = 0;
  let skippedOver = 0;
  const activeTermId = getActiveAcademicContext().activeTerm?.id;
  if (document.getElementById('defLoadApplyExisting').checked) {
    for (const f of onOldDefaults) {
      const status = f.status === 'Part-time' ? 'Part-time' : 'Full-time';
      const nextMin = DEFAULT_LOAD_UNITS[status].min;
      const nextMax = DEFAULT_LOAD_UNITS[status].max;
      const currentLoad = activeTermId ? facultyLoadUnits(f.name) + concurrentLoadUnits(f.name, activeTermId) : 0;
      if (nextMax < facultyMaxUnits(f) && currentLoad > nextMax + 0.001) {
        skippedOver++;
        continue;
      }
      const res = await postScheduleAction({
        action: 'save_faculty_availability',
        email: f.email,
        status: f.status || 'Full-time',
        days: f.availableDays || [],
        shifts: f.availableShifts || [],
        max_load: nextMax,
        min_load: nextMin,
        teaching_level: facultyTeachingLevel(f),
        seasoned: f.seasoned ? 1 : 0
      });
      if (!res || !res.ok) { skippedOver++; continue; }
      f.minLoad = nextMin;
      f.maxLoad = nextMax;
      moved++;
    }
  }
  closeDefaultLoadsModal();
  renderFacultyCards();
  alert(`Default loads saved: full-time ${n.full_min}–${n.full_max} units, part-time ${n.part_min}–${n.part_max} units.${moved ? ` ${moved} teacher${moved === 1 ? '' : 's'} on the old defaults now use them.` : ''}${skippedOver ? ` ${skippedOver} teacher${skippedOver === 1 ? ' was' : 's were'} kept on their current load because their assigned classes exceed the new maximum.` : ''}`);
};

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

function teachingLevelBroken(fac, newLevel) {
  if (newLevel === 'mixed') return [];
  return currentAndOverlappingClasses().filter(c => c.instructor === fac.name && c.termId && termSchoolLevel(c.termId) !== newLevel);
}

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


function readFacultySettings(prefix, status, teachingLevel) {
  const load = document.getElementById('facultyCustomLoad').checked ? readLoadInputs(prefix) : defaultLoadUnits(status);
  const picked = readAvailabilityPicker(prefix);
  const hoursProblem = (picked.days.length || picked.from || picked.to) && availabilityFormProblem(status, picked);
  const floor = teachingLevel === 'tertiary' ? 24 : 30;
  const problem = load.problem || hoursProblem || (status === 'Full-time' && (load.min < 24 || load.max > 39 || load.max < floor)
    ? 'Full-time loads require at least 24 units, a maximum of 39 units and room for 30 units when teaching SHS.' : null);
  if (problem) {
    alert(problem);
    return null;
  }
  return {
    status, teachingLevel,
    minLoad: load.min,
    maxLoad: load.max,
    availableDays: status === 'Part-time' ? picked.days : [],
    availableShifts: status === 'Part-time' ? picked.shifts : [],
    certificates: readCertificatePicker(prefix + 'CertPicker'),
    seasoned: document.getElementById(prefix + 'Seasoned').checked
  };
}

// Profile edits never modify the saved timetable.
function showFacultyConflicts(meetings, reason) {
  const details = meetings.slice(0, 10).map(c =>
    [c.instructor, c.section, c.subjectCode, c.day, c.startTime + '–' + c.endTime].join(' · '));
  if (meetings.length > 10) details.push('And ' + (meetings.length - 10) + ' more meetings.');
  alert(reason + ' Reassign the affected meetings first.\n\n' + details.join('\n'));
}

function confirmFacultyChanges(fac, settings) {
  const {status, availableDays, availableShifts, teachingLevel, maxLoad} = settings;
  const impact = facultyChangeImpact(fac, status, availableDays, availableShifts, maxLoad);
  if (impact.refuse) {
    alert(impact.refuse);
    return false;
  }
  const hours = status === 'Part-time' && !availableDays.length && (fac.availableDays?.length || status !== fac.status)
    ? currentAndOverlappingClasses().filter(c => c.instructor === fac.name) : impact.broken;
  const level = teachingLevel === facultyTeachingLevel(fac) ? [] : teachingLevelBroken(fac, teachingLevel);
  const lost = classesLosingQualification({fac: {...fac, ...settings}});
  for (const [meetings, reason] of [[hours, 'Outside the proposed availability.'], [level, 'Outside the proposed teaching level.'], [lost, 'Missing FCC coverage.']]) {
    if (meetings.length) {
      showFacultyConflicts(meetings, reason);
      return false;
    }
  }
  return true;
}

function classesByTermText(classes) {
  const counts = new Map();
  classes.forEach(c => counts.set(c.termId, (counts.get(c.termId) || 0) + 1));
  const startOf = termId => (SCHOOL_TERMS.find(t => t.id === termId) || {}).startDate || '';
  const parts = [...counts].sort((a, b) => startOf(a[0]).localeCompare(startOf(b[0]))).map(([termId, n]) => `${n} in ${SCHOOL_TERMS.some(t => t.id === termId) ? termLabelFor(termId) : 'a term that no longer exists'}`);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return `${classes.length} class${classes.length === 1 ? '' : 'es'}: ${list}`;
}
