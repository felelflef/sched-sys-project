// steps 1 and 2: school years and school terms
// part of the master schedule; the schedule/*.js files load in order (see the page's script tags).

function renderSchoolYearTable() {
  const tbody = document.getElementById('schoolYearTableBody');
  if (!tbody) return;

  const activeSy = SCHOOL_YEARS.find(y => y.isActive) || SCHOOL_YEARS[0];
  const sub1 = document.getElementById('stepSub-1');
  if (sub1 && activeSy) sub1.textContent = activeSy.yearCode;

  if (SCHOOL_YEARS.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:24px; color:var(--text-secondary);">No school years configured. Click "+ Add School Year" to create one.</td></tr>`;
    return;
  }

  tbody.innerHTML = SCHOOL_YEARS.map(sy => {
    const yearTerms = SCHOOL_TERMS.filter(t => t.yearId === sy.id);
    const collegeCount = yearTerms.filter(t => schoolLevelOfTerm(t) === 'tertiary').length;
    const shsCount = yearTerms.length - collegeCount;
    const statusBadge = sy.isActive
      ? `<span class="badge" style="background:#DEF7EC; color:#03543F; font-weight:800; font-size:0.857rem;">✓ ACTIVE</span>`
      : `<span class="badge" style="background:#F3F4F6; color:#4B5563; font-weight:600; font-size:0.857rem;">Inactive</span>`;

    const activeBtn = sy.isActive
      ? `<button class="btn btn-outline btn-sm" disabled style="opacity:0.6;">Current Active</button>`
      : `<button class="btn btn-outline btn-sm" onclick="setActiveSchoolYear(${sy.id})">Set as Active</button>`;

    return `
      <tr>
        <td style="font-weight:700; color:var(--accent-primary); font-size:0.964rem;">${escapeHtml(sy.yearCode)}</td>
        <td>${statusBadge}</td>
        <td>${collegeCount} College · ${shsCount} SHS</td>
        <td style="color:var(--text-secondary);">${escapeHtml(sy.created || '2026-06-01')}</td>
        <td style="text-align:right;">
          <div style="display:inline-flex; gap:6px; align-items:center;">
            ${activeBtn}
            <button class="btn btn-outline btn-sm" onclick="openEditSchoolYearModal(${sy.id})">Edit</button>
            <button class="btn btn-danger btn-sm" onclick="deleteSchoolYear(${sy.id})">Delete</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

// sections or subjects tie a term to its level
function termHasLevelData(termId) {
  return ACADEMIC_SECTIONS.some(s => s.termId === termId) || CURRICULUM_SUBJECTS.some(s => s.termId === termId);
}

function openAddSchoolYearModal() {
  document.getElementById('syModalTitle').textContent = 'Add School Year';
  document.getElementById('syEditId').value = '';
  document.getElementById('syCodeInput').value = '';
  document.getElementById('syIsActiveInput').checked = false;
  document.getElementById('schoolYearModal').style.display = 'flex';
}

function openEditSchoolYearModal(id) {
  const sy = SCHOOL_YEARS.find(y => y.id === id);
  if (!sy) return;
  document.getElementById('syModalTitle').textContent = 'Edit School Year';
  document.getElementById('syEditId').value = sy.id;
  document.getElementById('syCodeInput').value = String(sy.yearCode).replace(/^AY\s*/i, '');
  document.getElementById('syIsActiveInput').checked = !!sy.isActive;
  document.getElementById('schoolYearModal').style.display = 'flex';
}

// the terms a new school year starts with: college 1st sem, 2nd sem and summer; SHS 1st, 2nd, 3rd term and summer.
// they can be renamed, added to or removed in step 2.
function defaultTermsFor(level, startYr, endYr) {
  const summer = { termName: 'Summer', startDate: `${endYr}-06-07`, endDate: `${endYr}-07-23` };
  return level === 'shs' ? [
    { termName: '1st Term', startDate: `${startYr}-08-16`, endDate: `${startYr}-11-14` },
    { termName: '2nd Term', startDate: `${startYr}-11-23`, endDate: `${endYr}-02-26` },
    { termName: '3rd Term', startDate: `${endYr}-03-08`, endDate: `${endYr}-05-28` },
    summer
  ] : [
    { termName: '1st Sem', startDate: `${startYr}-08-16`, endDate: `${startYr}-12-17` },
    { termName: '2nd Sem', startDate: `${endYr}-01-10`, endDate: `${endYr}-05-26` },
    { ...summer }
  ];
}
function defaultYearTerms(startYr, endYr) {
  return ['tertiary', 'shs'].flatMap(level => defaultTermsFor(level, startYr, endYr).map(d => ({ ...d, level })));
}

// years saved in this browser before terms had levels lack one level's terms. once per browser they get that
// level's standard terms, as the server does for its database; terms deleted later on purpose don't come back.
function fillSavedYearsMissingLevelTerms() {
  try {
    if (localStorage.getItem('sti_term_levels_filled')) return;
    localStorage.setItem('sti_term_levels_filled', '1');
  } catch (e) {
    return;
  }
  let nextId = Math.max(0, ...SCHOOL_TERMS.map(t => Number(t.id) || 0)) + 1;
  let added = false;
  SCHOOL_YEARS.forEach(year => {
    const { startYr, endYr } = yearSpanOf(year.yearCode);
    ['tertiary', 'shs'].forEach(level => {
      if (SCHOOL_TERMS.some(t => t.yearId === year.id && schoolLevelOfTerm(t) === level)) return;
      defaultTermsFor(level, startYr, endYr).forEach(d => {
        SCHOOL_TERMS.push({ id: nextId++, yearId: year.id, ...d, level, status: 'draft', isActive: false });
        added = true;
      });
    });
  });
  if (added) saveStateToStorage();
}

function yearSpanOf(yearCode) {
  const yearMatches = String(yearCode || '').match(/\b(20\d{2})\b/g);
  const startYr = yearMatches && yearMatches[0] ? parseInt(yearMatches[0], 10) : new Date().getFullYear();
  const endYr = yearMatches && yearMatches[1] ? parseInt(yearMatches[1], 10) : (startYr + 1);
  return { startYr, endYr };
}

function closeSchoolYearModal() {
  const modal = document.getElementById('schoolYearModal');
  if (modal) modal.style.display = 'none';
}

// program and year dropdowns list the active school year's programs or strands, and years or grades
const LEVEL_PROGRAM_SELECTS = ['programFilter', 'slotProgramSelect', 'curricSubjProgram', 'secProgramInput', 'autoGenProgram'];
const LEVEL_YEAR_SELECTS = ['yearFilter', 'curricSubjYear', 'secYearInput', 'autoGenYear'];

function fillLevelSelect(id, values, label) {
  const select = document.getElementById(id);
  if (!select) return;
  const allOption = select.querySelector('option[value="all"]');
  const current = select.value;
  select.innerHTML = (allOption ? allOption.outerHTML : '') + values.map(v => `<option value="${escapeHtml(String(v))}">${escapeHtml(label(v))}</option>`).join('');
  select.value = [...select.options].some(o => o.value === current) ? current : select.options[0].value;
}

// fills every program and year dropdown with the options of the open term's level (college or SHS)
function applySchoolLevelOptions() {
  const level = activeSchoolLevel();
  LEVEL_PROGRAM_SELECTS.forEach(id => fillLevelSelect(id, LEVEL_PROGRAMS[level], p => p));
  LEVEL_YEAR_SELECTS.forEach(id => fillLevelSelect(id, LEVEL_YEARS[level], yearLevelOptionLabel));

  // saved subject sets are shared by every year, so they list both levels
  const setProgram = document.getElementById('subjectSetProgram');
  if (setProgram && !setProgram.querySelector('optgroup')) {
    setProgram.innerHTML = Object.keys(LEVEL_PROGRAMS).map(lv => `<optgroup label="${LEVEL_NAMES[lv]}">${LEVEL_PROGRAMS[lv].map(p => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('')}</optgroup>`).join('');
  }
  const setYear = document.getElementById('subjectSetYear');
  if (setYear && !setYear.querySelector('optgroup')) {
    setYear.innerHTML = Object.keys(LEVEL_YEARS).map(lv => `<optgroup label="${LEVEL_NAMES[lv]}">${LEVEL_YEARS[lv].map(y => `<option value="${y}">${yearLevelOptionLabel(y)}</option>`).join('')}</optgroup>`).join('');
  }
}

// redraws every schedule builder view after the year, term or data changes
function refreshAllSchedulingViews() {
  if (typeof refreshEditUndoBaseline === 'function') refreshEditUndoBaseline();
  applySchoolLevelOptions();
  renderSchoolYearTable();
  renderSchoolTermTable();
  updateCurriculumTermFilter();
  renderSubjectOfferingTable();
  renderResourceValidation();
  renderSectionsTable();
  updateSectionDropdown();
  renderGrid();
  updateScheduleStats();
  syncAllSyFilters();

  if (typeof renderScheduleViewer === 'function') renderScheduleViewer();
  if (typeof renderScheduleReports === 'function') renderScheduleReports();
}

// keeps the school year dropdowns showing the active year
function syncAllSyFilters() {
  if (typeof SCHOOL_YEARS === 'undefined') return;
  const { activeSy } = getActiveAcademicContext();

  const selects = [
    document.getElementById('masterScheduleSyFilter')
  ];

  selects.forEach(sel => {
    if (!sel) return;
    sel.innerHTML = SCHOOL_YEARS.map(sy => {
      return `<option value="${sy.id}" ${activeSy && sy.id === activeSy.id ? 'selected' : ''}>${escapeHtml(sy.yearCode)}${sy.isActive ? ' (current)' : ''}</option>`;
    }).join('');
    if (activeSy) sel.value = String(activeSy.id);
  });
}

// the year field takes only numbers and a dash, such as 2026-2027; the dash is added after the first 4 digits
function formatSchoolYearInput(input) {
  const digits = input.value.replace(/\D/g, '').slice(0, 8);
  input.value = digits.length > 4 ? `${digits.slice(0, 4)}-${digits.slice(4)}` : digits;
}

// saves the school year form ("AY 2026-2027"): checks the format and that it's new, then saves it with save_school_year
async function submitSchoolYearModal() {
  const idVal = document.getElementById('syEditId').value;
  const typed = document.getElementById('syCodeInput').value.trim();
  const isActiveVal = document.getElementById('syIsActiveInput').checked;

  // saved as "AY 2026-2027"
  const codeVal = `AY ${typed}`;
  if (!typed || INPUT_RULES.schoolYear(codeVal)) {
    alert('Type the school year as numbers, like 2026-2027, with the second year right after the first.');
    return;
  }

  if (SCHOOL_YEARS.some(y => y.yearCode.toLowerCase() === codeVal.toLowerCase() && String(y.id) !== idVal)) {
    alert(`${codeVal} already exists.`);
    return;
  }

  const { startYr, endYr } = yearSpanOf(codeVal);

  // making a year active changes it for everyone, so ask first, as the year dropdown does
  const editedYear = idVal ? SCHOOL_YEARS.find(y => String(y.id) === idVal) : null;
  if (isActiveVal && SCHOOL_YEARS.length > 0 && !(editedYear && editedYear.isActive)
    && !(await askConfirm(`This makes ${codeVal} the active school year for all users, not just this view.`, { title: 'Make this the active school year?', confirmLabel: 'Make Active' }))) return;

  if (isActiveVal) {
    SCHOOL_YEARS.forEach(y => y.isActive = false);
    SCHOOL_TERMS.forEach(t => t.isActive = false);
  }

  let targetSyId;
  if (idVal) {
    targetSyId = parseInt(idVal, 10);
    const sy = SCHOOL_YEARS.find(y => y.id === targetSyId);
    if (sy) {
      sy.yearCode = codeVal;
      sy.isActive = isActiveVal;
    }
  } else {
    targetSyId = SCHOOL_YEARS.length ? Math.max(...SCHOOL_YEARS.map(y => y.id)) + 1 : 1;
    SCHOOL_YEARS.push({
      id: targetSyId,
      yearCode: codeVal,
      isActive: isActiveVal || SCHOOL_YEARS.length === 0,
      created: new Date().toISOString().split('T')[0]
    });
  }

  // a new year starts with its college and SHS terms. an edited year's standard terms move to the new dates.
  const defaults = defaultYearTerms(startYr, endYr);
  let yearTerms = SCHOOL_TERMS.filter(t => t.yearId === targetSyId);
  if (yearTerms.length === 0) {
    const baseId = Date.now();
    yearTerms = defaults.map((d, i) => ({ id: baseId + i + 1, yearId: targetSyId, ...d, status: i === 0 ? 'active' : 'draft', isActive: i === 0 && isActiveVal }));
    SCHOOL_TERMS.push(...yearTerms);
  } else {
    yearTerms.forEach(t => {
      const standard = defaults.find(d => d.level === schoolLevelOfTerm(t) && d.termName.toLowerCase() === String(t.termName).toLowerCase());
      if (standard) {
        t.startDate = standard.startDate;
        t.endDate = standard.endDate;
      }
    });
  }

  // an active year opens on its earliest term
  if (isActiveVal) {
    const firstTerm = termsOfYear(targetSyId)[0];
    SCHOOL_TERMS.forEach(t => {
      t.isActive = !!firstTerm && t.id === firstTerm.id;
    });
  }

  saveStateToStorage();
  closeSchoolYearModal();
  // step 2 shows the saved year; a new year opens step 2 right away
  termViewYearCode = codeVal;
  refreshAllSchedulingViews();
  if (!idVal) goToScheduleStep(2);

  // try API sync if connected
  postScheduleAction({ action: 'save_school_year', year_id: idVal ? targetSyId : 0, year_code: codeVal, is_active: isActiveVal,
    terms: yearTerms.map(t => ({ ...t, level: schoolLevelOfTerm(t) })) });
}

// makes a school year the current one for everyone, opening on its earliest term, and saves it
function setActiveSchoolYear(id) {
  SCHOOL_YEARS.forEach(y => y.isActive = (y.id === id));

  // the year opens on its earliest term
  const firstTerm = termsOfYear(id)[0];
  if (firstTerm) {
    SCHOOL_TERMS.forEach(t => {
      t.isActive = t.id === firstTerm.id;
    });
  }
  // the person who changed it works on the new current term too
  viewingTermId = firstTerm ? firstTerm.id : null;
  try { if (viewingTermId) localStorage.setItem('sti_viewing_term', String(viewingTermId)); else localStorage.removeItem('sti_viewing_term'); } catch (e) {}

  saveStateToStorage();
  refreshAllSchedulingViews();

  postScheduleAction({ action: 'set_active_year', year_id: id });
}

// the year dropdowns change the shared active year, so confirm before switching
async function handleActiveYearFilter(select) {
  const id = parseInt(select.value, 10);
  const target = SCHOOL_YEARS.find(y => y.id === id);
  if (!target) return syncAllSyFilters();
  // only your own view: the year's current term if it has one, otherwise its first term (step 1 changes it for everyone)
  const terms = termsOfYear(target.id);
  const term = terms.find(t => t.isActive) || terms[0];
  if (term) setViewingTerm(term.id);
  else syncAllSyFilters();
}

// deletes a school year after asking (at least one must remain)
async function deleteSchoolYear(id) {
  if (SCHOOL_YEARS.length <= 1) {
    alert('At least one school year must remain in the system.');
    return;
  }
  if (!(await askConfirm('This school year will be removed from the system.', { title: 'Delete this school year?', confirmLabel: 'Delete School Year', danger: true }))) return;
  SCHOOL_YEARS = SCHOOL_YEARS.filter(y => y.id !== id);
  if (!SCHOOL_YEARS.some(y => y.isActive)) SCHOOL_YEARS[0].isActive = true;
  saveStateToStorage();
  renderSchoolYearTable();

  postScheduleAction({ action: 'delete_school_year', year_id: id });
}

// step 2: school term management

// the school year step 2 is showing. picking one only changes the view, not the active year.
// it is kept by year code, which stays the same when a reload from the server renumbers a new year.
let termViewYearCode = null;
function termViewYear() {
  return SCHOOL_YEARS.find(y => y.yearCode === termViewYearCode) || getActiveAcademicContext().activeSy || SCHOOL_YEARS[0];
}
function changeTermViewYear(yearId) {
  const year = SCHOOL_YEARS.find(y => String(y.id) === String(yearId));
  termViewYearCode = year ? year.yearCode : null;
  renderSchoolTermTable();
}

// step 2 shows the picked year's terms as boxes, one row for college and one for SHS
function renderSchoolTermTable() {
  const container = document.getElementById('schoolTermBoxes');
  if (!container) return;

  const viewSy = termViewYear();
  const picker = document.getElementById('termYearPicker');
  if (picker) {
    picker.innerHTML = SCHOOL_YEARS.map(y => `<option value="${y.id}">${escapeHtml(y.yearCode)}${y.isActive ? ' (active)' : ''}</option>`).join('');
    if (viewSy) picker.value = String(viewSy.id);
  }

  if (!viewSy) {
    container.innerHTML = '<p class="term-empty">No school year yet. Add one in Step 1.</p>';
    return;
  }

  // a year with no terms gets the standard college and SHS terms; only the active year's first one becomes the working term
  let terms = termsOfYear(viewSy.id);
  if (terms.length === 0) {
    const { startYr, endYr } = yearSpanOf(viewSy.yearCode);
    const baseId = Date.now();
    terms = defaultYearTerms(startYr, endYr)
      .map((d, i) => ({ id: baseId + i + 1, yearId: viewSy.id, ...d, status: i === 0 && viewSy.isActive ? 'active' : 'draft', isActive: i === 0 && !!viewSy.isActive }));
    SCHOOL_TERMS.push(...terms);
    saveStateToStorage();
  }

  const { activeTerm } = getActiveAcademicContext();
  const sub2 = document.getElementById('stepSub-2');
  if (sub2 && activeTerm) sub2.textContent = activeTerm.termName;

  const statusPill = status => status === 'active' ? '<span class="badge term-status-active">Active</span>'
    : status === 'closed' ? '<span class="badge term-status-closed">Closed</span>' : '<span class="badge term-status-draft">Draft</span>';

  container.innerHTML = ['tertiary', 'shs'].map(level => {
    const boxes = terms.filter(t => schoolLevelOfTerm(t) === level).map(term => `
      <div class="term-box${term.id === activeTerm.id ? ' is-current' : ''}" ${term.id === activeTerm.id ? '' : `role="button" tabindex="0" title="Work on ${escapeHtml(term.termName)}"
        onclick="setViewingTerm(${term.id})" onkeydown="if (event.key === 'Enter') setViewingTerm(${term.id})"`}>
        <div class="term-box-head">
          <span class="term-box-name">${escapeHtml(term.termName)}</span>
          ${statusPill(term.status)}
        </div>
        <div class="term-box-dates">${escapeHtml(term.startDate || '')} – ${escapeHtml(term.endDate || '')}</div>
        <div class="term-box-current">${term.id === activeTerm.id ? '✓ You are working on this term' : 'Click to work on this term'}</div>
        ${term.isActive ? '<div class="term-box-school">School\'s current term</div>'
          : `<button type="button" class="btn btn-outline btn-sm term-box-make-current" onclick="event.stopPropagation(); setActiveSchoolTerm(${term.id})"
              title="Faculty and new sign-ins open this term">Make Current for Everyone</button>`}
        <div class="term-box-actions" onclick="event.stopPropagation()" onkeydown="event.stopPropagation()">
          <select onchange="updateTermStatusDirectly(${term.id}, this.value)" aria-label="Status of ${escapeHtml(term.termName)}">
            <option value="draft" ${term.status === 'draft' ? 'selected' : ''}>Draft</option>
            <option value="active" ${term.status === 'active' ? 'selected' : ''}>Active</option>
            <option value="closed" ${term.status === 'closed' ? 'selected' : ''}>Closed</option>
          </select>
          <button class="btn btn-outline btn-sm" onclick="openEditTermModal(${term.id})">Edit</button>
          <button class="btn btn-danger btn-sm" onclick="deleteSchoolTerm(${term.id})">Delete</button>
        </div>
      </div>`).join('');
    return `
      <div class="term-level-group">
        <div class="term-level-title">${LEVEL_NAMES[level]}</div>
        <div class="term-box-row">
          ${boxes}
          <button class="term-box term-box-add" onclick="openAddTermModal('${level}')">+ Add ${level === 'shs' ? 'SHS' : 'College'} Term</button>
        </div>
      </div>`;
  }).join('');
}

// changes a term's status (draft, open, closed) and saves it with save_term
function updateTermStatusDirectly(termId, newStatus) {
  const term = SCHOOL_TERMS.find(t => t.id === termId);
  if (term) {
    term.status = newStatus;
    saveStateToStorage();
    renderSchoolTermTable();

    postScheduleAction({ action: 'save_term', term_id: term.id, status: newStatus, term_name: term.termName, level: schoolLevelOfTerm(term), start_date: term.startDate, end_date: term.endDate });
  }
}

// makes a term the current one for everyone after asking (and its year too if needed), then saves it
async function setActiveSchoolTerm(termId) {
  const targetTerm = SCHOOL_TERMS.find(t => t.id === termId);
  if (!targetTerm) return;

  // the active term changes for everyone, so ask first, as switching the school year does
  const targetYear = SCHOOL_YEARS.find(y => y.id === targetTerm.yearId);
  const changesYear = targetYear && !targetYear.isActive;
  const termLabel = `${targetTerm.termName}${targetYear ? ` ${targetYear.yearCode}` : ''}`;
  if (!(await askConfirm(`This makes ${termLabel} the school's current term for everyone: faculty and anyone signing in will see it. To only work on a term yourself, click its box instead.${changesYear ? ` The school's current year also changes to ${targetYear.yearCode}.` : ''}`,
    { title: 'Make this the current term for everyone?', confirmLabel: 'Make Current' }))) return;

  // make sure parent year is active
  SCHOOL_YEARS.forEach(y => y.isActive = (y.id === targetTerm.yearId));
  SCHOOL_TERMS.forEach(t => t.isActive = (t.id === termId));
  viewingTermId = termId;
  try { localStorage.setItem('sti_viewing_term', String(termId)); } catch (e) {}

  saveStateToStorage();
  refreshAllSchedulingViews();

  postScheduleAction({ action: 'set_active_term', term_id: termId });
}

// suggested names in the term name field, by the term's level
function fillTermNameSuggestions(level) {
  const list = document.getElementById('termNameSuggestions');
  if (list) list.innerHTML = (level === 'shs' ? ['1st Term', '2nd Term', '3rd Term', 'Summer'] : ['1st Sem', '2nd Sem', 'Summer'])
    .map(name => `<option value="${name}"></option>`).join('');
}

// the level field: locked once the term has sections or subjects, which follow its level
function setTermLevelField(level, locked) {
  const select = document.getElementById('termLevelSelect');
  select.value = level;
  select.disabled = locked;
  document.getElementById('termLevelHint').textContent = locked
    ? 'This term already has sections or subjects, so its level can\'t be changed.'
    : 'College terms use programs and Years 1–4; SHS terms use strands and Grades 11–12.';
  fillTermNameSuggestions(level);
}
window.updateTermLevelField = () => fillTermNameSuggestions(document.getElementById('termLevelSelect').value);

// opens the term form filled with an existing term's details
function openEditTermModal(termId) {
  const term = SCHOOL_TERMS.find(t => t.id === termId);
  if (!term) return;
  document.getElementById('termModalTitle').textContent = 'Edit Term';
  document.getElementById('termEditId').value = term.id;
  document.getElementById('termNameInput').value = term.termName;
  document.getElementById('termStartDateInput').value = term.startDate || '2026-08-17';
  document.getElementById('termEndDateInput').value = term.endDate || '2026-12-18';
  document.getElementById('termStatusSelect').value = term.status || 'draft';
  setTermLevelField(schoolLevelOfTerm(term), termHasLevelData(term.id));
  document.getElementById('termModal').style.display = 'flex';
}

// a new college or SHS term for the school year step 2 is showing, starting the day after that level's last term ends
function openAddTermModal(level = 'tertiary') {
  const activeSy = termViewYear();
  if (!activeSy) return;
  const last = termsOfYear(activeSy.id).filter(t => schoolLevelOfTerm(t) === level).slice(-1)[0];
  const start = last && last.endDate ? new Date(`${last.endDate}T00:00:00`) : new Date();
  start.setDate(start.getDate() + 1);
  const end = new Date(start);
  end.setDate(end.getDate() + 60);
  const iso = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  document.getElementById('termModalTitle').textContent = `Add Term to ${activeSy.yearCode}`;
  document.getElementById('termEditId').value = '';
  document.getElementById('termNameInput').value = '';
  document.getElementById('termStartDateInput').value = iso(start);
  document.getElementById('termEndDateInput').value = iso(end);
  document.getElementById('termStatusSelect').value = 'draft';
  setTermLevelField(level === 'shs' ? 'shs' : 'tertiary', false);
  document.getElementById('termModal').style.display = 'flex';
}

// deleting is refused for the active term, a year's last term, or a term with sections or classes
async function deleteSchoolTerm(termId) {
  const term = SCHOOL_TERMS.find(t => t.id === termId);
  if (!term) return;
  if (term.isActive) {
    alert(`${term.termName} is the active term. Switch to another term before deleting it.`);
    return;
  }
  if (SCHOOL_TERMS.filter(t => t.yearId === term.yearId).length <= 1) {
    alert('A school year needs at least one term.');
    return;
  }
  const sections = ACADEMIC_SECTIONS.filter(s => s.termId === termId).length;
  const classes = MASTER_SCHEDULE_DATA.filter(c => c.termId === termId).length;
  if (sections || classes) {
    alert(`${term.termName} still has ${sections} section${sections === 1 ? '' : 's'} and ${classes} scheduled class${classes === 1 ? '' : 'es'}. Remove them first.`);
    return;
  }
  const subjects = CURRICULUM_SUBJECTS.filter(s => s.termId === termId).length;
  if (!(await askConfirm(`${term.termName} will be removed${subjects ? `, along with the ${subjects} subject${subjects === 1 ? '' : 's'} loaded into it in Step 3` : ''}.`,
    { title: 'Delete this term?', confirmLabel: 'Delete Term', danger: true }))) return;

  SCHOOL_TERMS = SCHOOL_TERMS.filter(t => t.id !== termId);
  CURRICULUM_SUBJECTS = CURRICULUM_SUBJECTS.filter(s => s.termId !== termId);
  saveStateToStorage();
  refreshAllSchedulingViews();
  postScheduleAction({ action: 'delete_term', term_id: termId });
}

function closeTermModal() {
  const modal = document.getElementById('termModal');
  if (modal) modal.style.display = 'none';
}

// saves the term form: checks the name, dates and level, then adds or updates the term and saves it with save_term
function submitTermModal() {
  const termId = parseInt(document.getElementById('termEditId').value, 10) || 0;
  const nameVal = document.getElementById('termNameInput').value.trim().replace(/\s+/g, ' ');
  const startVal = document.getElementById('termStartDateInput').value;
  const endVal = document.getElementById('termEndDateInput').value;
  const statusVal = document.getElementById('termStatusSelect').value;
  const levelVal = document.getElementById('termLevelSelect').value === 'shs' ? 'shs' : 'tertiary';
  const term = termId ? SCHOOL_TERMS.find(t => t.id === termId) : null;
  const yearId = term ? term.yearId : termViewYear().id;
  const levelName = LEVEL_NAMES[levelVal];

  if (!nameVal || nameVal.length > 30 || !/^[\p{L}\p{N}][\p{L}\p{N} .'\-]*$/u.test(nameVal)) {
    alert('Term name must be 1 to 30 letters, numbers, spaces, periods, apostrophes or hyphens.');
    return;
  }
  if (SCHOOL_TERMS.some(t => t.yearId === yearId && t.id !== termId && schoolLevelOfTerm(t) === levelVal && t.termName.toLowerCase() === nameVal.toLowerCase())) {
    alert(`This school year already has a ${levelName} term named ${nameVal}.`);
    return;
  }
  if (term && schoolLevelOfTerm(term) !== levelVal && termHasLevelData(term.id)) {
    alert('This term already has sections or subjects, so its level can\'t be changed.');
    return;
  }
  if (!startVal || !endVal || endVal <= startVal) {
    alert('The term end date must be after its start date.');
    return;
  }

  if (term) {
    term.termName = nameVal;
    term.level = levelVal;
    term.startDate = startVal;
    term.endDate = endVal;
    term.status = statusVal;
    CURRICULUM_SUBJECTS.filter(s => s.termId === term.id).forEach(s => { s.termName = nameVal; });
  } else {
    SCHOOL_TERMS.push({ id: Date.now(), yearId, termName: nameVal, level: levelVal, startDate: startVal, endDate: endVal, status: statusVal, isActive: false });
  }

  saveStateToStorage();
  closeTermModal();
  refreshAllSchedulingViews();

  // a new term gets its database ID from the reload that follows the save
  postScheduleAction({ action: 'save_term', term_id: termId, year_id: yearId, term_name: nameVal, level: levelVal, start_date: startVal, end_date: endVal, status: statusVal });
}
