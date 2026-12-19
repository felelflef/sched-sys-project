const RELOAD_AFTER_ACTIONS = new Set([
  'save_school_year', 'delete_school_year', 'save_term_subject', 'save_section',
  'auto_generate_sections', 'delete_section', 'delete_by_email',
  'delete_catalog_subject', 'save_departments', 'save_faculty_qualifications', 'add_term_subjects', 'edit_user',
  'save_term', 'delete_term', 'save_certificate', 'delete_certificate', 'save_catalog_subject'
]);
const MAX_DB_INT = 2147483647;

let publishOffered = false;
let reloadTimer = null;
let scheduleSaveTimer = null;
let scheduleSaveInFlight = 0;
const pendingScheduleSaves = new Map();

function mapServerClass(row, sections, subjects, indexes = null) {
  const termId = row.term_id ? Number(row.term_id) : undefined;
  const secKey = String(row.section_name || '').toUpperCase();
  const codeKey = String(row.subject_code || '').toUpperCase();
  const section = indexes
    ? (termId ? indexes.secByTermCode.get(`${termId}|${secKey}`) : null) || indexes.secByCode.get(secKey)
    : sections.find(s => String(s.code).toUpperCase() === secKey && (!termId || s.termId === termId));
  let subject;
  if (indexes) {
    subject = (section && termId ? indexes.subjByExact.get(`${termId}|${section.program}|${Number(section.year)}|${codeKey}`) : null)
      || (section && termId ? indexes.subjByTermProg.get(`${termId}|${section.program}|${codeKey}`) : null)
      || indexes.subjByCode.get(codeKey);
  } else {
    subject = subjects.find(s => String(s.code).toUpperCase() === codeKey && (!termId || s.termId === termId) && (!section || (s.program === section.program && Number(s.year) === Number(section.year))))
      || subjects.find(s => String(s.code).toUpperCase() === codeKey && (!termId || s.termId === termId) && (!section || s.program === section.program))
      || subjects.find(s => String(s.code).toUpperCase() === codeKey);
  }
  const part = subject && classPart({ room: row.room_name_number }, subject, section?.program || subject.program);
  const classHours = (timeToMinutes(String(row.end_time).slice(0, 5)) - timeToMinutes(String(row.start_time).slice(0, 5))) / 60;

  return {
    id: `SCH-${row.schedule_id}`,
    termId,
    section: row.section_name,
    program: section ? section.program : row.subject_category,
    year: section ? String(section.year) : '1',
    subjectCode: row.subject_code,
    subjectTitle: subject ? subject.name : row.subject_code,
    type: subject ? subject.type : 'lecture',
    units: subject ? componentLoadUnits(subject, termId || subject.termId, part, classHours * 60) : classHours,
    room: row.room_name_number,
    instructor: row.faculty_name,
    day: row.day_of_week,
    startTime: String(row.start_time).slice(0, 5),
    endTime: String(row.end_time).slice(0, 5),
    aiPlaced: Number(row.ai_generated) === 1,
    locked: Number(row.is_locked) === 1
  };
}

function applyServerState(data) {
  SCHOOL_YEARS = data.years.map(y => ({
    id: Number(y.year_id),
    yearCode: y.year_code,
    isActive: Number(y.is_active) === 1,
    created: String(y.created_at || '').slice(0, 10)
  })).sort((a, b) => a.id - b.id);

  SCHOOL_TERMS = data.terms.map(t => ({
    id: Number(t.term_id),
    yearId: Number(t.year_id),
    termName: t.term_name,
    level: t.level === 'shs' ? 'shs' : 'tertiary',
    startDate: t.start_date,
    endDate: t.end_date,
    status: t.status,
    isActive: Number(t.is_active) === 1,
    scheduleVersion: Number(t.schedule_version || 0)
  }));
  SCHEDULE_SNAPSHOTS = data.snapshots || [];
  SCHEDULE_PUBLICATIONS = data.publications || [];

  CURRICULUM_SUBJECTS = data.subjects.map(s => {
    const term = SCHOOL_TERMS.find(t => t.id === Number(s.term_id));
    return applyCollegeLab({
      id: Number(s.subject_id),
      termId: Number(s.term_id),
      termName: term ? term.termName : undefined,
      code: s.subject_code,
      name: s.subject_name,
      units: Number(s.units),
      labUnits: s.lab_units === null || s.lab_units === undefined ? null : Number(s.lab_units),
      lecHours: parseFloat(s.lecture_hours),
      labHours: parseFloat(s.lab_hours),
      type: s.subject_type,
      program: s.program,
      year: Number(s.year_level),
      curriculum: s.curriculum,
      isIncluded: Number(s.is_included) === 1
    });
  });

  ACADEMIC_SECTIONS = data.sections.map(s => ({
    id: Number(s.section_id),
    termId: Number(s.term_id),
    code: s.section_code,
    name: s.section_name,
    program: s.program,
    year: Number(s.year_level),
    studentCount: Number(s.student_count),
    shift: s.shift || 'AM',
    homeRoom: s.home_room || '',
    subjectTeachers: (() => { try { const plan = JSON.parse(s.subject_teachers || '{}'); return plan && typeof plan === 'object' ? plan : {}; } catch (e) { return {}; } })(),
    adviser: s.adviser || ''
  }));

  const previousRooms = ROOMS;
  ROOMS = data.rooms.map(r => {
    const previous = previousRooms.find(p => p.code === r.room_name_number);
    return {
      dbId: Number(r.room_id),
      code: r.room_name_number,
      floor: `${r.floor_level}F`,
      type: r.room_type,
      cap: Number(r.capacity),
      name: previous ? previous.name : r.room_name_number
    };
  });

  if (data.departments.length > 0) DEPARTMENTS = data.departments;
  if (data.catalog.length > 0) {
    SUBJECTS = data.catalog.map(s => ({
      code: s.subject_code,
      title: s.subject_title,
      dept: s.department,
      level: ['tertiary', 'shs', 'both'].includes(s.level) ? s.level : 'both',
      units: Number(s.units),
      addedOrder: Number(s.catalog_id) || undefined
    }));
  }
  if (Array.isArray(data.subjectSets)) {
    SUBJECT_SETS = data.subjectSets.map(s => {
      let items = [];
      try { items = JSON.parse(s.items_json) || []; } catch (e) {}
      return { id: Number(s.set_id), name: s.set_name, items: items.map(applyCollegeLab) };
    });
  }
  if (Array.isArray(data.certificates)) {
    FCC_CERTIFICATES = data.certificates.map(c => {
      let areas = [];
      let subjects = [];
      try { areas = JSON.parse(c.areas_json) || []; } catch (e) {}
      try { subjects = (JSON.parse(c.subjects_json || '[]') || []).map(code => String(code).toUpperCase()); } catch (e) {}
      return { id: Number(c.cert_id), name: c.cert_name, areas, subjects };
    });
  }
  if (data.defaultLoads) setDefaultLoadUnits(data.defaultLoads);
  applyServerFaculty(data);

  const secByTermCode = new Map();
  const secByCode = new Map();
  ACADEMIC_SECTIONS.forEach(s => {
    const k = String(s.code).toUpperCase();
    secByTermCode.set(`${s.termId}|${k}`, s);
    if (!secByCode.has(k)) secByCode.set(k, s);
  });
  const subjByExact = new Map();
  const subjByTermProg = new Map();
  const subjByCode = new Map();
  CURRICULUM_SUBJECTS.forEach(s => {
    const k = String(s.code).toUpperCase();
    subjByExact.set(`${s.termId}|${s.program}|${Number(s.year)}|${k}`, s);
    const tp = `${s.termId}|${s.program}|${k}`;
    if (!subjByTermProg.has(tp)) subjByTermProg.set(tp, s);
    if (!subjByCode.has(k)) subjByCode.set(k, s);
  });
  const classIndexes = { secByTermCode, secByCode, subjByExact, subjByTermProg, subjByCode };
  MASTER_SCHEDULE_DATA = data.schedules.map(row => mapServerClass(row, ACADEMIC_SECTIONS, CURRICULUM_SUBJECTS, classIndexes));

  saveStateToStorage();
  refreshAllSchedulingViews();
  updateUndoButton();
  renderRoomTable();
  renderDeptFilterOptions();
  renderSubjectDeptFilterOptions();
  renderSubjectDatalist();
  renderSubjectTable();
  renderFacultyCards();
  const certModal = document.getElementById('certModal');
  if (certModal && certModal.style.display === 'flex' && typeof renderCertList === 'function') renderCertList();
}

function applyServerFaculty(data) {
  const colors = ['#25447A', '#2E7D5B', '#6C3483', '#C27A1A', '#2980B9', '#C0392B'];
  const facByEmail = new Map(FACULTY.filter(f => f.email).map(f => [f.email.toLowerCase(), f]));
  const userByEmail = new Map(USERS.filter(u => u.email).map(u => [u.email.toLowerCase(), u]));
  const certsByEmail = new Map();
  (data.facultyCertificates || []).forEach(c => {
    const key = c.email.toLowerCase();
    if (!certsByEmail.has(key)) certsByEmail.set(key, []);
    certsByEmail.get(key).push(Number(c.cert_id));
  });
  data.faculty.forEach((row, index) => {
    const email = row.email.toLowerCase();
    let fac = facByEmail.get(email);
    if (!fac) {
      fac = { email, status: 'Full-time', maxLoad: 39, bg: colors[index % colors.length] };
      FACULTY.push(fac);
      facByEmail.set(email, fac);
    }
    fac.name = `${row.first_name} ${row.last_name}`.trim();
    fac.dept = row.subject_role || '';
    fac.status = row.employment_status || 'Full-time';
    fac.maxLoad = Number(row.max_load) || defaultLoadUnits(fac.status).max;
    fac.minLoad = row.min_load === null || row.min_load === undefined ? null : Number(row.min_load);
    fac.teachingLevel = TEACHING_LEVEL_NAMES[row.teaching_level] ? row.teaching_level : 'tertiary';
    fac.seasoned = Number(row.seasoned) === 1;
    fac.availableDays = (row.available_days || '').split(',').filter(Boolean);
    fac.availableShifts = (row.available_shifts || '').split(',').filter(Boolean);
    const account = userByEmail.get(email);
    if (account) account.employmentType = fac.status;

    fac.certificates = certsByEmail.get(email) || [];
  });
  const onServer = new Set(data.faculty.map(row => row.email.toLowerCase()));
  FACULTY.splice(0, FACULTY.length, ...FACULTY.filter(f => f.email && onServer.has(f.email.toLowerCase())));
}

let serverReachable = true;
let serverRetryTimer = null;
let lastSavedServerData = null;
let savesSinceServerLoad = 0;

function markServerReachable(reachable) {
  if (IS_STANDALONE || reachable === serverReachable) return;
  serverReachable = reachable;
  let bar = document.getElementById('serverStatusBanner');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'serverStatusBanner';
    bar.className = 'server-status-banner';
    bar.setAttribute('role', 'alert');
    bar.textContent = "Can't reach the server. You're seeing the last saved copy, and changes can't be saved until the connection is back. Retrying…";
    document.body.prepend(bar);
  }
  bar.hidden = reachable;
  clearInterval(serverRetryTimer);
  serverRetryTimer = reachable ? null : setInterval(() => { if (CURRENT_USER) loadServerState(); }, 15000);
}

function handleSaveUnreachable() {
  markServerReachable(false);
  if (lastSavedServerData && savesSinceServerLoad === 0) {
    applyServerState(lastSavedServerData);
    return true;
  }
  return false;
}

async function loadServerState() {
  if (IS_STANDALONE || !CURRENT_USER) return;
  try {
    const res = await fetch('api/schedules.php?action=get_lifecycle', { headers: { 'Accept': 'application/json' } });
    if (res.status >= 500) markServerReachable(false);
    if (!res.ok) return;
    const body = await res.json();
    if (!body.success || !body.data) return;
    markServerReachable(true);

    if (body.data.initialized) {
      lastSavedServerData = body.data;
      savesSinceServerLoad = 0;
      applyServerState(body.data);
    } else if (canManageData() && !publishOffered) {
      publishOffered = true;
      const ok = await askConfirm('Publish the scheduling data in this browser so everyone uses it? This replaces the school years, terms, subjects, sections and schedules in the database.\n\nChoose Cancel if another browser has the correct data.', { title: 'The shared database has not been set up yet', confirmLabel: 'Publish This Data' });
      if (ok) await publishLocalState();
    }
  } catch (e) {
    console.warn('Could not load shared data:', e);
    markServerReachable(false);
  }
}

function normalizeLocalTermIds() {
  let nextId = Math.max(0, ...SCHOOL_TERMS.map(t => t.id).filter(id => id <= MAX_DB_INT)) + 1;
  SCHOOL_TERMS.filter(t => t.id > MAX_DB_INT).forEach(term => {
    const oldId = term.id;
    term.id = nextId++;
    [CURRICULUM_SUBJECTS, ACADEMIC_SECTIONS, MASTER_SCHEDULE_DATA].forEach(list => {
      list.forEach(item => { if (item.termId === oldId) item.termId = term.id; });
    });
  });
}

async function publishLocalState() {
  normalizeLocalTermIds();
  const { activeTerm } = getActiveAcademicContext();
  const yearIds = new Set(SCHOOL_YEARS.map(y => y.id));
  const terms = SCHOOL_TERMS.filter(t => yearIds.has(t.yearId));
  const termIds = new Set(terms.map(t => t.id));

  const res = await fetch('api/schedules.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'publish_state',
      years: SCHOOL_YEARS,
      terms,
      subjects: CURRICULUM_SUBJECTS.filter(s => termIds.has(s.termId)),
      sections: ACADEMIC_SECTIONS.filter(s => termIds.has(s.termId)),
      catalog: SUBJECTS,
      subject_sets: SUBJECT_SETS,
      departments: DEPARTMENTS,
      certificates: FCC_CERTIFICATES.map(c => ({ ...c, holders: FACULTY.filter(f => (f.certificates || []).includes(c.id)).map(f => f.email) })),
      schedules: withFacultyEmails(MASTER_SCHEDULE_DATA)
        .map(c => ({ ...c, termId: c.termId || activeTerm.id }))
        .filter(c => termIds.has(c.termId))
    })
  });
  if (res.ok) await loadServerState();
}

function queueServerReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    if (scheduleSaveTimer || scheduleSaveInFlight > 0) queueServerReload();
    else loadServerState();
  }, 500);
}

function handleApiWriteSaved(url, body) {
  savesSinceServerLoad++;
  markServerReachable(true);
  let action = '';
  try { action = JSON.parse(body).action || ''; } catch (e) {}
  if (RELOAD_AFTER_ACTIONS.has(action) || /rooms\.php/.test(url)) queueServerReload();
}

let scheduleSaveChain = Promise.resolve();

function withFacultyEmails(schedules) {
  return schedules.map(c => {
    const fac = FACULTY.find(f => f.name === c.instructor);
    return fac && fac.email ? { ...c, faculty_email: fac.email } : c;
  });
}

function saveTermSchedule(action, termId, schedules, extra = {}) {
  if (IS_STANDALONE) return Promise.resolve({ ok: true });
  scheduleSaveInFlight++;
  const result = scheduleSaveChain.then(async () => {
    try {
      const term = SCHOOL_TERMS.find(t => t.id === termId);
      const res = await fetch('api/schedules.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, term_id: termId, schedules: withFacultyEmails(schedules), expected_version: term ? term.scheduleVersion : undefined, ...extra })
      });
      if (res.ok) {
        const body = await res.clone().json();
        if (term && body.schedule_version !== undefined) term.scheduleVersion = body.schedule_version;
        updatePublishStatus();
        if (term && term.id === editUndoTermId && body.schedule_version !== undefined) editUndoKnownVersion = body.schedule_version;
      }
      return res;
    } finally {
      scheduleSaveInFlight = Math.max(0, scheduleSaveInFlight - 1);
    }
  });
  scheduleSaveChain = result.catch(() => {});
  return result;
}

const EDIT_UNDO_LIMIT = 10;
let editUndoStack = [];
let editUndoBaseline = null;
let editUndoTermId = null;
let editUndoKnownVersion = null;
let undoInProgress = false;
const copyClasses = list => list.map(c => ({ ...c }));
const currentTermSnapshot = () => ({ termId: getActiveAcademicContext().activeTerm.id, classes: copyClasses(activeTermClasses()) });

function clearEditUndo() {
  editUndoStack = [];
  editUndoTermId = getActiveAcademicContext().activeTerm.id;
  editUndoBaseline = currentTermSnapshot();
  updateUndoEditButton();
}
function refreshEditUndoBaseline() {
  const { activeTerm } = getActiveAcademicContext();
  if (!activeTerm) return;
  if (editUndoTermId !== activeTerm.id || (editUndoKnownVersion !== null && activeTerm.scheduleVersion !== editUndoKnownVersion)) editUndoStack = [];
  editUndoTermId = activeTerm.id;
  editUndoKnownVersion = activeTerm.scheduleVersion ?? null;
  editUndoBaseline = currentTermSnapshot();
  updateUndoEditButton();
}
function updateUndoEditButton() {
  const btn = document.getElementById('btnUndoEdit');
  if (!btn) return;
  btn.disabled = editUndoStack.length === 0 || !canEditSchedule();
  btn.textContent = editUndoStack.length ? `Undo edit (${editUndoStack.length})` : 'Undo edit';
}
window.undoLastEdit = function() {
  if (!editUndoStack.length || !canEditSchedule()) return;
  const { activeTerm } = getActiveAcademicContext();
  const previous = editUndoStack.pop();
  if (previous.termId !== activeTerm.id) {
    editUndoStack = [];
    updateUndoEditButton();
    alert("That change was made in another term, so it can't be undone here.");
    return;
  }
  MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => c.termId && c.termId !== activeTerm.id).concat(copyClasses(previous.classes));
  editUndoBaseline = { termId: activeTerm.id, classes: copyClasses(previous.classes) };
  undoInProgress = true;
  saveStateToStorage();
  renderGrid();
  updateScheduleStats();
  queueScheduleSave();
  updateUndoEditButton();
  alert('Your last change was undone.');
};

function queueScheduleSave() {
  const openTermId = getActiveAcademicContext().activeTerm.id;
  if (editUndoBaseline && editUndoBaseline.termId !== openTermId) {
    editUndoStack = [];
    editUndoBaseline = null;
    editUndoTermId = openTermId;
  }
  if (!undoInProgress && editUndoBaseline) {
    editUndoStack.push(editUndoBaseline);
    if (editUndoStack.length > EDIT_UNDO_LIMIT) editUndoStack.shift();
  }
  undoInProgress = false;
  editUndoBaseline = currentTermSnapshot();
  updateUndoEditButton();
  if (IS_STANDALONE) return;
  pendingScheduleSaves.set(openTermId, copyClasses(withFacultyEmails(
    MASTER_SCHEDULE_DATA.filter(c => !c.termId || c.termId === openTermId)
  )));
  clearTimeout(scheduleSaveTimer);
  scheduleSaveTimer = setTimeout(() => { flushScheduleSave(); }, 600);
}

// sends a queued timetable save now and resolves once every pending timetable save has finished
function flushScheduleSave() {
  clearTimeout(scheduleSaveTimer);
  scheduleSaveTimer = null;
  const pending = [...pendingScheduleSaves];
  pendingScheduleSaves.clear();
  for (const [termId, classes] of pending) {
    saveTermSchedule('bulk_save_schedules', termId, classes).catch(e => {
      if (!e || !e.reported) alert("Couldn't reach the server, so this schedule change wasn't saved. Check your connection and try again.");
    });
  }
  return scheduleSaveChain;
}

function postScheduleAction(body) {
  if (IS_STANDALONE) return Promise.resolve({ ok: true });
  return fetch('api/schedules.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }).catch(e => {
    if (!e || !e.reported) alert("Couldn't reach the server, so this change wasn't saved. Check your connection and try again.");
    return null;
  });
}

function saveFacultyQualifications(fac, removeClasses = false, { removeProfile = false } = {}) {
  return postScheduleAction({ action: 'save_faculty_qualifications', email: fac.email, cert_ids: fac.certificates || [], remove_profile: removeProfile });
}

function saveCertificateToServer(cert, isNew, removeClasses = false) {
  return postScheduleAction({ action: 'save_certificate', cert_id: isNew ? 0 : cert.id, cert_name: cert.name, areas: cert.areas, subjects: cert.subjects || [], remove_classes: removeClasses });
}

function deleteCertificateFromServer(certId, removeClasses = false) {
  return postScheduleAction({ action: 'delete_certificate', cert_id: certId, remove_classes: removeClasses });
}

async function saveFacultyProfile(fac) {
  if (IS_STANDALONE) return true;
  const response = await saveFacultyAvailability(fac, {
    profile_name: fac.name, subject_role: fac.dept, cert_ids: fac.certificates || []
  });
  const data = await response?.json().catch(()=>null);
  if (response?.ok && data?.success) return true;
  alert(data?.error || data?.message || 'Could not save the faculty profile. Please retry.');
  return false;
}

function saveFacultyAvailability(fac, profile = null) {
  const body = { action: 'save_faculty_availability', email: fac.email, status: fac.status, days: fac.availableDays || [], shifts: fac.availableShifts || [], max_load: facultyMaxUnits(fac), min_load: fac.minLoad ?? defaultLoadUnits(fac.status).min, teaching_level: facultyTeachingLevel(fac), seasoned: fac.seasoned ? 1 : 0 };
  if (profile) return postScheduleAction({...body,...profile});
  return flushScheduleSave().then(() => postScheduleAction(body));
}

function saveCatalogSubject(subj, originalCode) {
  return postScheduleAction({ action: 'save_catalog_subject', original_code: originalCode, subject_code: subj.code, subject_title: subj.title, department: subj.dept, units: subj.units, level: catalogLevel(subj) });
}

function deleteCatalogSubject(code) {
  return postScheduleAction({ action: 'delete_catalog_subject', subject_code: code });
}

async function clearScheduledClassesForRemoval(affected) {
  if (!affected.length) return true;
  const termIds = [...new Set(affected.map(c => c.termId))];
  const prev = MASTER_SCHEDULE_DATA;
  MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => !affected.includes(c));
  saveStateToStorage();
  if (IS_STANDALONE) return true;
  const results = await Promise.all(termIds.map(termId =>
    saveTermSchedule('bulk_save_schedules', termId, MASTER_SCHEDULE_DATA.filter(c => c.termId === termId)).catch(() => null)));
  if (termIds.includes(getActiveAcademicContext().activeTerm.id) && typeof clearEditUndo === 'function') clearEditUndo();
  if (typeof renderGrid === 'function') renderGrid();
  if (typeof updateScheduleStats === 'function') updateScheduleStats();
  if (results.some(res => !res || !res.ok)) {
    MASTER_SCHEDULE_DATA = prev;
    await loadServerState();
    return false;
  }
  return true;
}

async function saveDepartmentsToServer(operation, original, name) {
  if (IS_STANDALONE) return true;
  const response = await postScheduleAction({ action: 'save_departments', operation, original, name });
  if (!response?.ok) return false;
  const result = await response.json().catch(() => null);
  if (!result?.success) alert(result?.error || 'Could not confirm the department change. Reload before retrying.');
  return !!result?.success;
}
