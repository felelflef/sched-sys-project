let curriculumFilterActiveTermId = null;

function updateCurriculumTermFilter() {
  const sel = document.getElementById('curriculumTermFilter');
  if (!sel) return;
  const { activeSy, activeTerm } = getActiveAcademicContext();
  const terms = activeSy ? termsOfYear(activeSy.id) : SCHOOL_TERMS;

  const activeTermChanged = activeTerm && activeTerm.id !== curriculumFilterActiveTermId;
  curriculumFilterActiveTermId = activeTerm ? activeTerm.id : null;
  const currentVal = activeTermChanged ? '' : sel.value;
  const termOption = t => `
    <option value="${t.id}" ${t.id === activeTerm.id ? 'selected' : ''}>
      ${escapeHtml(t.termName)}${t.id === activeTerm.id ? ' (working on)' : ''}${t.isActive ? ' (current)' : ''}
    </option>`;
  sel.innerHTML = `<option value="all">All Semesters</option>` + Object.keys(LEVEL_NAMES)
    .map(level => [level, terms.filter(t => termSchoolLevel(t.id) === level)])
    .filter(([, levelTerms]) => levelTerms.length > 0)
    .map(([level, levelTerms]) => `<optgroup label="${escapeHtml(LEVEL_NAMES[level])}">${levelTerms.map(termOption).join('')}</optgroup>`)
    .join('');

  if (currentVal && Array.from(sel.options).some(o => o.value === currentVal)) {
    sel.value = currentVal;
  } else if (activeTerm) {
    sel.value = String(activeTerm.id);
  }
}

// Both Master Schedule tables keep their search fields outside the rendered rows.
function clearBuilderSearch(id) {
  const input = document.getElementById(id);
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
}

function builderSearchMatcher(id) {
  const query = document.getElementById(id)?.value.trim().toLowerCase();
  if (!query) return null;
  const terms = query.split(/\s+/);
  return (code, ...fields) => {
    const text = [code, String(code || '').replace(/\s+/g, ''), ...fields].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  };
}

function filteredCurriculumSubjects() {
  const termFilter = document.getElementById('curriculumTermFilter')?.value || 'all';
  const progFilter = document.getElementById('curriculumProgFilter')?.value || 'all';
  const yrFilter = document.getElementById('curriculumYearFilter')?.value || 'all';

  let list = CURRICULUM_SUBJECTS.slice();

  if (termFilter !== 'all') {
    const termNum = parseInt(termFilter, 10);
    list = list.filter(s => s.termId === termNum);
  }
  if (progFilter !== 'all') {
    list = list.filter(s => s.program === progFilter);
  }
  if (yrFilter !== 'all') {
    list = list.filter(s => String(s.year) === yrFilter);
  }
  const status = document.getElementById('offeringStatus')?.value;
  if (status === 'Included' || status === 'Excluded') list = list.filter(s => !!s.isIncluded === (status === 'Included'));
  if (status === 'Without qualified teachers') list = list.filter(s => !qualifiedForOffering(s).length);
  if (status === 'Scheduled' || status === 'Unscheduled') list = list.filter(s => !!curriculumSubjectClasses(s).length === (status === 'Scheduled'));
  const matches = builderSearchMatcher('curriculumSearch');
  if (matches) list = list.filter(s => matches(s.code, s.name, s.program, subjectArea(s.code)));
  return list;
}

function fillCurriculumFilterOptions() {
  const value = document.getElementById('curriculumTermFilter')?.value;
  const levels = value && value !== 'all' ? [termSchoolLevel(parseInt(value, 10))] : Object.keys(LEVEL_PROGRAMS);
  fillLevelSelect('curriculumProgFilter', levels.flatMap(level => LEVEL_PROGRAMS[level]), p => p);
  fillLevelSelect('curriculumYearFilter', levels.flatMap(level => LEVEL_YEARS[level]), yearLevelOptionLabel);
}

function renderSubjectOfferingTable(searchOnly = false) {
  if (searchOnly !== true) {
    fillCurriculumFilterOptions();
    curriculum.coverage();
    updateScheduleStats();
  }
  const tbody = document.getElementById('subjectOfferingTableBody');
  if (!tbody) return;

  const list = filteredCurriculumSubjects();
  const searching = !!document.getElementById('curriculumSearch')?.value.trim();
  for (const action of ['Include', 'Exclude']) {
    const button = document.getElementById(action.toLowerCase() + 'ListedSubjects');
    if (!button) continue;
    button.disabled = !list.length;
    button.textContent = searching || list.length !== CURRICULUM_SUBJECTS.length ? `${action} ${list.length} ${list.length === 1 ? 'Match' : 'Matches'}` : action + ' All';
  }
  const countLabel = document.getElementById('subjectOfferingCountLabel');
  const includedCount = list.filter(s => s.isIncluded).length;
  if (countLabel) {
    countLabel.textContent = `Showing ${list.length} subject${list.length === 1 ? '' : 's'} (${includedCount} included, ${list.length - includedCount} excluded)`;
  }

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="12" style="text-align:center; padding:24px; color:var(--text-secondary);">No subjects found. Try a different search or change the filters.</td></tr>`;
    return;
  }

  const typeBadges = {
    lab: ['#DEF7EC', '#03543F', 'Laboratory'],
    pe: ['#FEF3C7', '#92400E', 'PE'],
    special: ['#F3E8FF', '#6B21A8', 'Special / NSTP']
  };
  tbody.innerHTML = list.map(subj => {
    const teachers = qualifiedForOffering(subj);
    const [bg, color, fallback] = typeBadges[subj.type] || ['#DBEAFE', '#1E40AF', 'Lecture'];
    const label = collegeLabLabel(subj.program, subj.code) || fallback;
    const typeBadge = `<span class="badge" style="background:${bg}; color:${color}; font-size:0.857rem; font-weight:700;">${escapeHtml(label)}</span>`;

    return `
      <tr style="${!subj.isIncluded ? 'opacity:0.55; background:#FAFAFA;' : ''}">
        <td style="text-align:center;">
          <input type="checkbox" ${subj.isIncluded ? 'checked' : ''} onchange="toggleSubjectInclusion(${subj.id}, this.checked)" aria-label="Include ${escapeHtml(subj.code)} this term" style="width:16px; height:16px; cursor:pointer;" />
        </td>
        <td style="font-weight:700; color:var(--accent-primary); font-size:0.929rem;">${escapeHtml(subj.code)}</td>
        <td style="font-weight:600; color:var(--text-primary);">${escapeHtml(subj.name)}</td>
        <td><span class="badge" style="background:#F8FAFC; border:1px solid var(--border-subtle); color:var(--text-primary); font-size:0.857rem;">${escapeHtml(subjectArea(subj.code) || 'Not in catalog')}</span></td>
        <td data-sort="${teachers.length}">${teachers.length ? '<details><summary>' + teachers.length + ' qualified</summary>' + teachers.map(f=>escapeHtml(f.name)).join('<br>') + '</details>' : '<strong class="save-error">None</strong>'}</td>
        <td><strong>${subj.units}</strong>${subjectLabUnits(subj) > 0 ? `<div style="font-size:0.857rem; color:var(--text-secondary);">${subjectLecUnits(subj)} lec + ${subjectLabUnits(subj)} lab</div>` : ''}</td>
        <td>${typeBadge}</td>
        <td>${subj.lecHours || 0}h</td>
        <td>${subj.labHours || 0}h</td>
        <td><span class="badge" style="background:#F3F4F6; color:#374151; font-size:0.857rem;">${escapeHtml(subj.program)}</span>${isRetiredProgram(subj.program) ? '<span class="badge" style="background:#FEE2E2; color:#B91C1C; font-size:0.857rem; margin-left:4px;" title="STI no longer offers this program. Move or delete this subject.">No longer offered</span>' : ''}</td>
        <td>${yearLevelLabel(subj.year)}</td>
        <td style="text-align:right;">
          <div style="display:inline-flex; gap:6px;">
            <button class="btn btn-outline btn-sm" onclick="openEditCurriculumSubjectModal(${subj.id})">Edit</button>
            <button class="btn btn-danger btn-sm" onclick="deleteSubjectOffering(${subj.id})">Remove</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

function curriculumSubjectClasses(subj) {
  const code = (subj.code || '').toUpperCase();
  return MASTER_SCHEDULE_DATA.filter(c => {
    if (c.termId !== subj.termId || (c.subjectCode || '').toUpperCase() !== code) return false;
    const sec = ACADEMIC_SECTIONS.find(s => s.code === c.section && s.termId === subj.termId);
    return !sec || (sec.program === subj.program && Number(sec.year) === Number(subj.year));
  });
}

function scheduledClassesNote(classes) {
  return `${classes.length} scheduled class${classes.length === 1 ? '' : 'es'}`;
}

async function toggleSubjectInclusion(id, isIncluded) {
  const subj = CURRICULUM_SUBJECTS.find(s => s.id === id);
  if (subj) {
    const scheduled = isIncluded ? [] : curriculumSubjectClasses(subj);
    if (scheduled.length > 0 && !(await askConfirm(`${subj.code} has ${scheduledClassesNote(scheduled)}. Excluding it also takes ${scheduled.length === 1 ? 'that class' : 'those classes'} off the schedule.`, { title: 'Exclude this subject?', confirmLabel: 'Exclude and Unschedule', danger: true }))) {
      renderSubjectOfferingTable();
      return;
    }
    if (await saveSubjectChange({ action: 'toggle_term_subject', subject_id: id, is_included: isIncluded })) {
      return; // The refreshed server state has already rendered the table.
    }
    renderSubjectOfferingTable();
  }
}

async function toggleAllSubjectInclusion(status) {
  const listed = filteredCurriculumSubjects();
  if (listed.length === 0) return;
  const scheduled = status ? [] : [...new Set(listed.flatMap(curriculumSubjectClasses))];
  if (scheduled.length > 0 && !(await askConfirm(`The listed subjects have ${scheduledClassesNote(scheduled)}. Excluding them also takes those classes off the schedule.`, { title: `Exclude ${listed.length} subject${listed.length === 1 ? '' : 's'}?`, confirmLabel: 'Exclude and Unschedule', danger: true }))) return;
  if (await saveSubjectChange({ action: 'set_all_subjects_included', is_included: status, subject_ids: listed.map(s => s.id) })) {
    return;
  }
  renderSubjectOfferingTable();
}

let curricFormTermId = null;
function curricFormLevel() {
  return curricFormTermId ? termSchoolLevel(curricFormTermId) : activeSchoolLevel();
}
function curriculumFilterTermId() {
  const value = document.getElementById('curriculumTermFilter')?.value;
  const { activeTerm } = getActiveAcademicContext();
  return value && value !== 'all' ? parseInt(value, 10) : (activeTerm ? activeTerm.id : null);
}
function fillCurriculumFormPrograms(program) {
  const level = curricFormLevel();
  fillLevelSelect('curricSubjProgram', LEVEL_PROGRAMS[level], p => p);
  document.getElementById('curricSubjProgram').value = LEVEL_PROGRAMS[level].includes(program) ? program : LEVEL_PROGRAMS[level][0];
  refreshYearsForProgram('curricSubjProgram', 'curricSubjYear');
}

function openAddCurriculumSubjectModal() {
  applySchoolLevelOptions();
  curricFormTermId = curriculumFilterTermId();
  document.getElementById('curricSubjModalTitle').textContent = 'Add Curriculum Subject';
  document.getElementById('curricSubjEditId').value = '';
  document.getElementById('curricSubjCode').value = '';
  document.getElementById('curricSubjName').value = '';
  const startHours = defaultSubjectHours(3, 0, curricFormLevel());
  setCurriculumUnitFields(3, 0, startHours.lec, startHours.lab);
  document.getElementById('curricSubjType').value = 'lecture';
  fillCurriculumFormPrograms('');
  fillCurriculumAreaSelect('');
  populateCurriculumCatalogSelect();
  curriculumAutoFilledCode = '';
  updateCurriculumUnitsHint();
  document.getElementById('curricSubjCatalogRow').style.display = '';
  document.getElementById('manualSubjectModal').style.display = 'flex';
}

function setCurriculumUnitFields(lecUnits, labUnits, lecHrs, labHrs) {
  document.getElementById('curricSubjLecUnits').value = lecUnits;
  document.getElementById('curricSubjLabUnits').value = labUnits;
  document.getElementById('curricSubjUnits').value = lecUnits + labUnits;
  document.getElementById('curricSubjLecHrs').value = lecHrs;
  document.getElementById('curricSubjLabHrs').value = labHrs;
}

const SHS_WEEKLY_HOURS = 4.5;
function defaultSubjectHours(lecUnits, labUnits, level) {
  if (level !== 'shs') return { lec: lecUnits, lab: labUnits * LAB_HOURS_PER_UNIT };
  const lab = Math.min(labUnits * LAB_HOURS_PER_UNIT, SHS_WEEKLY_HOURS);
  return { lec: SHS_WEEKLY_HOURS - lab, lab };
}
const COLLEGE_LAB_NAMES = { Bar: 'Bar & Dining Lab', Kitchen: 'Culinary Lab', Tourism: 'Practical Lab', CompLab: 'Computer Lab' };
function collegeLabLabel(program, code) {
  const row = collegeLab(program, code);
  if (!row) return '';
  return (row.lecture ? 'Lecture + ' : '') + COLLEGE_LAB_NAMES[row.room];
}
function applyCurriculumLab() {
  const program = document.getElementById('curricSubjProgram').value;
  const code = document.getElementById('curricSubjCode').value;
  const row = collegeLab(program, code);
  if (!row) return false;
  setCurriculumUnitFields(row.lecture, row.labUnits, row.lecture, row.labHours);
  document.getElementById('curricSubjType').value = 'lab';
  updateCurriculumUnitsHint();
  return true;
}
function syncCurriculumUnitHours() {
  if (applyCurriculumLab()) return;
  const lecUnits = Math.max(parseInt(document.getElementById('curricSubjLecUnits').value, 10) || 0, 0);
  const labUnits = Math.max(parseInt(document.getElementById('curricSubjLabUnits').value, 10) || 0, 0);
  const kitchen = document.getElementById('curricSubjProgram').value === 'HRS' &&
    lecUnits === 2 && [3, 5].includes(labUnits);
  const hours = kitchen ? { lec: 2, lab: labUnits } : defaultSubjectHours(lecUnits, labUnits, curricFormLevel());
  document.getElementById('curricSubjUnits').value = lecUnits + labUnits;
  document.getElementById('curricSubjLecHrs').value = hours.lec;
  document.getElementById('curricSubjLabHrs').value = hours.lab;
  updateCurriculumUnitsHint();
}

function normalizeCourseCode(code) {
  return String(code || '').toUpperCase().replace(/\s+/g, ' ').trim();
}
function catalogSubjectForCode(code) {
  const key = normalizeCourseCode(code);
  return key ? SUBJECTS.find(s => normalizeCourseCode(s.code) === key) : null;
}

function updateCurriculumUnitsHint() {
  const hint = document.getElementById('curricSubjUnitsHint');
  if (!hint) return;
  const typed = document.getElementById('curricSubjCode').value;
  const lab = collegeLab(document.getElementById('curricSubjProgram').value, typed);
  if (lab) {
    hint.style.color = 'var(--text-secondary)';
    hint.textContent = (lab.lecture ? lab.lecture + 'h lecture + ' : '') + lab.labHours + 'h ' +
      COLLEGE_LAB_NAMES[lab.room] + ' per week';
    return;
  }
  const subj = catalogSubjectForCode(typed);
  const total = parseInt(document.getElementById('curricSubjUnits').value, 10) || 0;
  if (subj && Number(subj.units)) {
    hint.style.color = total === Number(subj.units) ? 'var(--text-secondary)' : '#B45309';
    hint.textContent = total === Number(subj.units)
      ? `Units from the Subject Catalog: ${subj.code} has ${subj.units} units.`
      : `The Subject Catalog lists ${subj.units} units for ${subj.code}; this term will use ${total}.`;
  } else {
    hint.style.color = 'var(--text-secondary)';
    const key = normalizeCourseCode(typed);
    const partOfACode = key && SUBJECTS.some(s => normalizeCourseCode(s.code).startsWith(key));
    hint.textContent = key && !partOfACode ? 'Not in the Subject Catalog yet, so enter its units.' : '';
  }
}

let curriculumAutoFilledCode = '';
function handleCurriculumCodeInput() {
  const subj = catalogSubjectForCode(document.getElementById('curricSubjCode').value);
  const adding = !document.getElementById('curricSubjEditId').value;
  if (adding && subj && curriculumAutoFilledCode !== subj.code) {
    curriculumAutoFilledCode = subj.code;
    fillCurriculumFromCatalog(subj.code);
    const sel = document.getElementById('curricSubjCatalogSelect');
    if (sel && [...sel.options].some(o => o.value === subj.code)) sel.value = subj.code;
  } else if (!subj) {
    curriculumAutoFilledCode = '';
  }
  if (!applyCurriculumLab()) updateCurriculumUnitsHint();
}

function fillCurriculumAreaSelect(code) {
  const sel = document.getElementById('curricSubjArea');
  fillDepartmentSelect(sel);
  sel.value = subjectArea(code) || DEPARTMENTS[0];
}

function populateCurriculumCatalogSelect() {
  const sel = document.getElementById('curricSubjCatalogSelect');
  if (!sel) return;
  const termId = curricFormTermId || curriculumFilterTermId();
  const level = termSchoolLevel(termId);
  const offered = new Set(CURRICULUM_SUBJECTS.filter(s => s.termId === termId).map(s => (s.code || '').toUpperCase()));
  const catalog = SUBJECTS.filter(s => catalogFitsLevel(s, level)).sort((a, b) => a.code.localeCompare(b.code));
  sel.innerHTML = '<option value="">-- Type a new subject instead --</option>' + catalog.map(s => {
    const note = offered.has(s.code.toUpperCase()) ? ' (already in this term)' : '';
    return `<option value="${escapeHtml(s.code)}">${escapeHtml(s.code)} - ${escapeHtml(s.title || s.code)}${note}</option>`;
  }).join('');
  sel.value = '';
  const list = document.getElementById('curricSubjCodeList');
  if (list) list.innerHTML = catalog.map(s => `<option value="${escapeHtml(s.code)}">${escapeHtml(s.title || s.code)} (${Number(s.units) || '?'} units)</option>`).join('');
}

function fillCurriculumFromCatalog(code) {
  if (!code) return;
  const subj = SUBJECTS.find(s => s.code === code);
  if (!subj) return;
  const previous = CURRICULUM_SUBJECTS.filter(s => (s.code || '').toUpperCase() === code.toUpperCase()).sort((a, b) => b.id - a.id)[0];
  const units = subj.units || (previous && previous.units) || 3;
  document.getElementById('curricSubjCode').value = subj.code;
  document.getElementById('curricSubjName').value = subj.title || subj.code;
  const profile = curricFormLevel() !== 'shs' && collegeProfile({ ...subj,
    program: document.getElementById('curricSubjProgram').value, labHours: previous?.labHours });
  if (profile) {
    setCurriculumUnitFields(profile.lecHours, profile.labUnits, profile.lecHours, profile.labHours);
  } else if (previous && Number(previous.units) === Number(units)) {
    setCurriculumUnitFields(subjectLecUnits(previous), subjectLabUnits(previous), previous.lecHours || 0, previous.labHours || 0);
  } else {
    const hours = defaultSubjectHours(units, 0, curricFormLevel());
    setCurriculumUnitFields(units, 0, hours.lec, hours.lab);
  }
  document.getElementById('curricSubjType').value = profile ? (profile.labHours ? 'lab' : 'lecture') : previous ? (previous.type || 'lecture') : 'lecture';
  fillCurriculumAreaSelect(subj.code);
  curriculumAutoFilledCode = subj.code;
  updateCurriculumUnitsHint();
}

function openEditCurriculumSubjectModal(id) {
  applySchoolLevelOptions();
  const subj = CURRICULUM_SUBJECTS.find(s => s.id === id);
  if (!subj) return;
  document.getElementById('curricSubjModalTitle').textContent = 'Edit Curriculum Subject';
  document.getElementById('curricSubjEditId').value = subj.id;
  document.getElementById('curricSubjCode').value = subj.code;
  document.getElementById('curricSubjName').value = subj.name;
  setCurriculumUnitFields(subjectLecUnits(subj), subjectLabUnits(subj), subj.lecHours || 0, subj.labHours || 0);
  document.getElementById('curricSubjType').value = subj.type || 'lecture';
  curricFormTermId = subj.termId;
  fillCurriculumFormPrograms(subj.program);
  document.getElementById('curricSubjYear').value = String(subj.year || 1);
  document.getElementById('curricSubjCatalogRow').style.display = 'none';
  fillCurriculumAreaSelect(subj.code);
  populateCurriculumCatalogSelect();
  updateCurriculumUnitsHint();
  document.getElementById('manualSubjectModal').style.display = 'flex';
}

function closeAddSubjectModal() { closeModal('manualSubjectModal'); }

async function submitAddSubjectModal() {
  const idVal = document.getElementById('curricSubjEditId').value;
  const code = document.getElementById('curricSubjCode').value.trim();
  const name = document.getElementById('curricSubjName').value.trim();
  const lecUnits = parseInt(document.getElementById('curricSubjLecUnits').value, 10) || 0;
  const labUnits = parseInt(document.getElementById('curricSubjLabUnits').value, 10) || 0;
  const units = lecUnits + labUnits;
  const lecHrs = parseFloat(document.getElementById('curricSubjLecHrs').value) || 0;
  const labHrs = parseFloat(document.getElementById('curricSubjLabHrs').value) || 0;
  const type = document.getElementById('curricSubjType').value;
  const program = document.getElementById('curricSubjProgram').value;
  const year = parseInt(document.getElementById('curricSubjYear').value, 10) || 1;
  const area = document.getElementById('curricSubjArea').value;
  const required = collegeLab(program, code);
  if (required && (lecUnits !== required.lecture || labUnits !== required.labUnits ||
      lecHrs !== required.lecture || labHrs !== required.labHours || type !== 'lab')) {
    applyCurriculumLab();
    return alert('The required unit and hour split for ' + code + ' has been restored. Review it before saving.');
  }

  if (!code || !name) {
    alert('Please enter both subject code and subject name.');
    return;
  }
  if (!yearsForProgram(program, curricFormLevel()).includes(year)) {
    alert(`${program} is a ${yearsForProgram(program, curricFormLevel()).length}-year program, so choose ${yearLevelLabel(yearsForProgram(program, curricFormLevel())[0])} to ${yearLevelLabel(Math.max(...yearsForProgram(program, curricFormLevel())))}.`);
    return;
  }

  const curricProblem = INPUT_RULES.code('Subject code', code) || INPUT_RULES.text('Subject name', name)
    || INPUT_RULES.int('Lecture units', document.getElementById('curricSubjLecUnits').value, 0, 7)
    || INPUT_RULES.int('Lab units', document.getElementById('curricSubjLabUnits').value, 0, 7)
    || (units < 1 || units > 7 ? 'Lecture units and lab units must add up to 1 to 7 units.' : null)
    || INPUT_RULES.hours('Lecture hours', document.getElementById('curricSubjLecHrs').value)
    || INPUT_RULES.hours('Lab hours', document.getElementById('curricSubjLabHrs').value)
    || (labUnits > 0 && labHrs === 0 ? 'This subject has lab units, so give it some lab hours a week.' : null)
    || (labUnits === 0 && labHrs > 0 ? 'This subject has lab hours but no lab units. Set its lab units, or clear the lab hours.' : null)
    || (lecUnits > 0 && lecHrs === 0 ? 'This subject has lecture units, so give it some lecture hours a week.' : null);
  if (curricProblem) {
    alert(curricProblem);
    return;
  }

  const editedSubj = idVal ? CURRICULUM_SUBJECTS.find(s => s.id === parseInt(idVal, 10)) : null;
  const termFilterVal = document.getElementById('curriculumTermFilter')?.value;
  const subjectTermId = editedSubj ? editedSubj.termId
    : (termFilterVal && termFilterVal !== 'all' ? parseInt(termFilterVal, 10) : (getActiveAcademicContext().activeTerm?.id ?? 1));
  if (CURRICULUM_SUBJECTS.some(s => s !== editedSubj && s.termId === subjectTermId && s.program === program && s.year === year && s.code.toUpperCase() === code.toUpperCase())) {
    alert(`${code} is already in this term for ${program} ${yearLevelLabel(year)}.`);
    return;
  }
  const brokenBySubject = editedSubj ? curriculumSubjectClasses(editedSubj).filter(c => {
    const sec = ACADEMIC_SECTIONS.find(s => s.code === c.section && s.termId === editedSubj.termId);
    if (!sec) return false;
    if ((c.subjectCode || '').toUpperCase() !== code.toUpperCase() || sec.program !== program || Number(sec.year) !== year) return true;
    const room = ROOMS.find(r => r.code === c.room);
    return !!(room && roomFitProblem(room, { ...editedSubj, code, type, units, labUnits, lecHours: lecHrs, labHours: labHrs }, sec));
  }) : [];
  if (!(await askToUnscheduleBroken(brokenBySubject, `Change ${editedSubj ? editedSubj.code : code}?`, `After this change, some ${editedSubj ? editedSubj.code : code} classes no longer fit their room type, program or year level.`))) return;

  const areaProblem = areaChangeProblem(code, area);
  if (areaProblem) {
    alert(areaProblem);
    return;
  }
  const existing = SUBJECTS.find(s => s.code.toUpperCase() === code.toUpperCase());
  const catalogEntry = !existing
    ? { code: code.toUpperCase(), title: name, dept: area, units, level: curricFormLevel() }
    : existing.dept !== area ? { ...existing, dept: area } : null;
  const saved = await saveSubjectChange({
    action: 'save_term_subject',
    subject_id: idVal,
    term_id: subjectTermId,
    subject_code: code,
    subject_name: name,
    units,
    lab_units: labUnits,
    lecture_hours: lecHrs,
    lab_hours: labHrs,
    subject_type: type,
    program,
    year_level: year,
    curriculum: editedSubj?.curriculum || '2024 Revised',
    is_included: editedSubj?.isIncluded === false ? 0 : 1,
    unschedule: brokenBySubject.map(({section, room}) => ({section, room}))
  }, catalogEntry);
  if (saved) closeAddSubjectModal();
}

async function deleteSubjectOffering(id) {
  const subj = CURRICULUM_SUBJECTS.find(s => s.id === id);
  const scheduled = subj ? curriculumSubjectClasses(subj) : [];
  const message = scheduled.length > 0
    ? `The subject will no longer be offered in this term, and its ${scheduledClassesNote(scheduled)} will be taken off the schedule.`
    : 'The subject will no longer be offered in this term.';
  if (!(await askConfirm(message, { title: 'Remove this subject from the term?', confirmLabel: scheduled.length > 0 ? 'Remove and Unschedule' : 'Remove Subject', danger: true }))) return;
  await saveSubjectChange({ action: 'delete_term_subject', subject_id: id });
}
