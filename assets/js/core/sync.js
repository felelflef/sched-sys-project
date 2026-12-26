const RELOAD_AFTER_ACTIONS = new Set([
  'save_school_year', 'delete_school_year', 'save_section',
  'auto_generate_sections', 'delete_section', 'delete_by_email',
  'delete_catalog_subject', 'save_departments', 'add_term_subjects', 'edit_user',
  'save_term', 'delete_term', 'save_certificate', 'delete_certificate', 'save_catalog_subject'
]);
const MAX_DB_INT = 2147483647;

let reloadTimer = null;
let scheduleSaveTimer = null;
let scheduleSaveInFlight = 0;
let subjectSave = null;
const selectionWrites = new Map();
const selectionErrors = new Map();

function showSelectionStatus() {
  const node = document.getElementById('selectionSaveStatus');
  if (!node) return;
  const termId = getActiveAcademicContext().activeTerm?.id;
  const pending = [...selectionWrites.values()].some(job => job.term.id === termId);
  const failure = [...selectionErrors.values()].find(job => job.term.id === termId);
  node.hidden = !pending && !failure;
  node.querySelector('span').textContent = failure?.message || (pending ? 'Saving room and teacher selections…' : '');
  node.querySelector('button').hidden = !failure || pending;
}

async function reloadSelections() {
  try {
    await flushTimetableWrites();
    if (!await loadServerState()) alert('Could not reload the selections. Check your connection and try again.');
  } catch (error) {
    if (!error.reported) alert(error.message);
  }
}

// Serialize each checklist independently. During a request, keep only the latest selection.
function saveResourceSelection(term, rooms, nextIds) {
  const prop = rooms ? 'excludedRooms' : 'excludedFaculty';
  const key = term.id + ':' + prop;
  const normalize = ids => [...new Set(ids.map(Number).filter(n => n > 0))].sort((a,b) => a-b);
  const owner = CURRENT_USER;
  const job = selectionWrites.get(key) || { term, saved: normalize(term[prop] || []) };
  const requested = normalize(nextIds);
  job.next = term[prop] = requested;
  selectionErrors.delete(key);
  saveRevision++;
  selectionWrites.set(key, job);
  refreshResourceSelection(term);
  displaySaveStatus();
  job.done ??= Promise.resolve().then(async () => {
    while (owner === CURRENT_USER) {
      const ids = job.next;
      const res = await fetch('api/schedules.php', {
        method: 'POST', quietFailure: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: rooms ? 'save_term_excluded_rooms' : 'save_term_excluded_faculty',
          term_id: term.id, expected_ids: job.saved,
          [rooms ? 'excluded_room_ids' : 'excluded_faculty_ids']: ids
        })
      });
      const body = await res.json();
      if (!res.ok || !body.success) throw new Error(body.error || body.message || 'Selection not saved.');
      job.saved = ids;
      if (ids === job.next) return true;
    }
    return false;
  }).catch(error => {
    if (owner === CURRENT_USER) {
      term[prop] = job.saved;
      const message = 'Could not confirm the ' + (rooms ? 'room' : 'teacher') + ' selection. ' +
        (error instanceof TypeError || error instanceof SyntaxError ? 'Check your connection and reload Step 6.' : error.message);
      selectionErrors.set(key, {term, message});
      alert(message, 'error');
    }
    return false;
  }).finally(() => {
    if (selectionWrites.get(key) === job) selectionWrites.delete(key);
    saveRevision++;
    displaySaveStatus();
    if (owner === CURRENT_USER) {
      if (selectionErrors.has(key)) refreshResourceSelection(term);
      else showSelectionStatus();
    }
  });
  return job.done.then(ok => ok && job.next === requested && owner === CURRENT_USER);
}
const pendingScheduleSaves = new Map();
const failedTimetables = new Map();
let saveOwner, lastScheduleSave = '', saveRevision = 0;

function displaySaveStatus() {
  const panel = document.getElementById('scheduleSaveState');
  if (!panel) return;
  const failed = [...failedTimetables].find(([,failure]) => failure.conflict) || failedTimetables.entries().next().value;
  const failure = failed?.[1];
  const busy = selectionWrites.size || subjectSave || scheduleSaveInFlight || pendingScheduleSaves.size;
  panel.hidden = !failure && !busy && !lastScheduleSave;
  panel.classList.toggle('save-error', !!failure);
  panel.querySelector('span').textContent = failure
    ? 'Schedule not saved. ' + (typeof termLabelFor === 'function' ? termLabelFor(failed[0]) + ' · ' : '') + failure.message
    : subjectSave ? 'Saving subjects and refreshing the timetable…' : selectionWrites.size ? 'Saving room and teacher selections…' : busy ? 'Saving schedule…' : lastScheduleSave;
  panel.querySelector('[data-retry]').hidden = !failure || !!busy || !!failure.conflict;
  panel.querySelector('[data-reload]').hidden = !failure || !!busy;
}

async function recoverSchedule(reload) {
  if (saveOwner !== CURRENT_USER || selectionWrites.size || subjectSave || scheduleSaveInFlight || pendingScheduleSaves.size) return;
  if (reload) {
    if (!await askConfirm('Replace unsaved timetable edits with the last saved copy?', {title:'Reload timetable?', confirmLabel:'Reload', danger:true})) return;
    if (await loadServerState(true)) {
      failedTimetables.clear();
      lastScheduleSave = 'Saved timetable reloaded';
      displaySaveStatus();
    }
    return;
  }
  for (const [id, failure] of failedTimetables) pendingScheduleSaves.set(id, failure.classes);
  await flushScheduleSave().catch(() => {});
}

window.addEventListener('beforeunload', event => {
  if (subjectSave || selectionWrites.size || pendingScheduleSaves.size || scheduleSaveInFlight || failedTimetables.size) {
    event.preventDefault();
    event.returnValue = '';
  }
});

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
    locked: Number(row.is_locked) === 1
  };
}

function applyServerState(data) {
  curriculum.sync(data);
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
    scheduleVersion: Number(t.schedule_version || 0),
    excludedRooms: (() => {
      try {
        const arr = JSON.parse(t.excluded_rooms || '[]');
        return Array.isArray(arr) ? arr.map(Number).filter(n => n > 0) : [];
      } catch (e) { return []; }
    })(),
    excludedFaculty: (() => {
      try {
        const arr = JSON.parse(t.excluded_faculty || '[]');
        return Array.isArray(arr) ? arr.map(Number).filter(n => n > 0) : [];
      } catch (e) { return []; }
    })()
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
    adviser: s.adviser || '',
    isIncluded: s.is_included === undefined || s.is_included === null ? true : Number(s.is_included) === 1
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
  if (Array.isArray(data.users) && typeof applyServerUsers === 'function') applyServerUsers(data.users);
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

  refreshAllSchedulingViews();
  updateUndoButton();
  const visiblePage = document.querySelector('.module-page.active')?.id;
  if (visiblePage === 'page-rooms') renderRoomTable();
  renderDeptFilterOptions();
  renderSubjectDeptFilterOptions();
  renderSubjectDatalist();
  if (visiblePage === 'page-subjects') renderSubjectTable();
  if (visiblePage === 'page-faculty') renderFacultyCards();
  if (visiblePage === 'page-users') renderUserTable();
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
    fac.dbId = Number(row.user_id) || 0;
    fac.name = `${row.first_name} ${row.last_name}`.trim();
    fac.dept = row.subject_role || '';
    fac.status = row.employment_status || 'Full-time';
    fac.maxLoad = Number(row.max_load) || defaultLoadUnits(fac.status).max;
    fac.minLoad = row.min_load === null || row.min_load === undefined ? null : Number(row.min_load);
    fac.teachingLevel = TEACHING_LEVEL_NAMES[row.teaching_level] ? row.teaching_level : 'tertiary';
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
let schoolLoadRevealTimer = null;
let lastSavedServerData = null;
let savesSinceServerLoad = 0;

function clearSchoolLoadStatus() {
  clearTimeout(schoolLoadRevealTimer);
  schoolLoadRevealTimer = null;
  document.getElementById('schoolLoadStatus')?.remove();
}

function beginSchoolDataLoad() {
  lastSavedServerData = null;
  const shell = document.getElementById('appShell');
  shell.style.visibility = 'hidden';
  shell.inert = true;
  let status = document.getElementById('schoolLoadStatus');
  if (!status) {
    status = document.createElement('div');
    status.id = 'schoolLoadStatus';
    status.className = 'school-load-overlay';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.innerHTML = '<div class="school-load-card"><span class="school-load-spinner" aria-hidden="true"></span><span class="school-load-text"></span></div>';
    document.body.prepend(status);
  }
  const textEl = status.querySelector('.school-load-text');
  if (textEl) textEl.textContent = 'Loading saved school records…';
  clearTimeout(schoolLoadRevealTimer);
  schoolLoadRevealTimer = setTimeout(() => status.classList.add('is-visible'), 150);
}

function markServerReachable(reachable) {
  const status = document.getElementById('schoolLoadStatus');
  if (status && !reachable) {
    status.classList.add('is-visible');
    const textEl = status.querySelector('.school-load-text');
    if (textEl) textEl.textContent = 'Could not load saved school records. Retrying in 15 seconds.';
  }
  if (reachable === serverReachable) return;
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
  bar.hidden = reachable || !!status;
  clearInterval(serverRetryTimer);
  serverRetryTimer = reachable ? null : setInterval(() => { if (CURRENT_USER) loadServerState(); }, 15000);
}

function handleSaveUnreachable() {
  markServerReachable(false);
  if (lastSavedServerData && savesSinceServerLoad === 0 && !scheduleSaveInFlight && !failedTimetables.size && !pendingScheduleSaves.size) {
    applyServerState(lastSavedServerData);
    return true;
  }
  return false;
}

async function loadServerState(discardEdits = false, subjectRefresh = false) {
  if (!CURRENT_USER) return false;
  if (subjectSave && !subjectRefresh && saveOwner === CURRENT_USER) return false;
  const user = CURRENT_USER;
  if (saveOwner !== user) {
    failedTimetables.clear();
    selectionWrites.clear();
    selectionErrors.clear();
    pendingScheduleSaves.clear();
    lastScheduleSave = '';
    saveOwner = user;
    if (typeof viewerContext === 'function') {
      viewerTermId = null;
      viewerDefaultedFor = null;
    }
    if (typeof schedulePreference === 'function') {
      try {
        viewingTermId = Number(localStorage.getItem(schedulePreference('term'))) || null;
        ACTIVE_SCHEDULE_STEP = Number(localStorage.getItem(schedulePreference('step'))) || 7;
        currentSelectedSection = localStorage.getItem(schedulePreference('section')) || '';
      } catch {}
    }
    displaySaveStatus();
  }
  const revision = saveRevision;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch('api/schedules.php?action=get_lifecycle', {
      signal: controller.signal, cache: 'no-store', headers: { 'Accept': 'application/json' }
    });
    if (user !== CURRENT_USER) return false;
    if (res.status === 401) {
      clearSchoolLoadStatus();
      handleSessionTerminated('Please sign in again to load your saved records.');
      return false;
    }
    if (res.status === 403) {
      const errBody = await res.json().catch(() => null);
      if (errBody?.code === 'PASSWORD_CHANGE_REQUIRED') {
        clearSchoolLoadStatus();
        if (typeof refreshCsrfToken === 'function') await refreshCsrfToken();
        return false;
      }
    }
    if (!res.ok) throw new Error('Schedule request failed: ' + res.status);
    const body = await res.json();
    clearTimeout(timeout);
    if (user !== CURRENT_USER) return false;
    if (!body.success || !body.data) throw new Error('Missing scheduling data');
    if (body.data.csrf_token && typeof csrfToken !== 'undefined') csrfToken = body.data.csrf_token;

    if (body.data.initialized) {
      if (revision !== saveRevision || selectionWrites.size || scheduleSaveInFlight || pendingScheduleSaves.size ||
          (subjectSave && !subjectRefresh) ||
          (failedTimetables.size && discardEdits !== true)) return false;
      selectionErrors.clear();
      applyServerState(body.data);
      showSelectionStatus();
      const status = document.getElementById('schoolLoadStatus');
      const shell = document.getElementById('appShell');
      if (status || shell?.inert) {
        if (viewingTermId && !SCHOOL_TERMS.some(t=>t.id===viewingTermId)) viewingTermId=null;
        goToScheduleStep(ACTIVE_SCHEDULE_STEP || 7);
        isScheduleInitialized = true;
        renderUserTable();
        if (document.querySelector('.module-page.active')?.id === 'page-activity' && typeof loadActivityLog === 'function') loadActivityLog(true);
        if (shell) {
          shell.style.visibility = '';
          shell.inert = false;
        }
        clearSchoolLoadStatus();
      }
      lastSavedServerData = body.data;
      savesSinceServerLoad = 0;
      markServerReachable(true);
      return true;
    } else {
      markServerReachable(false);
    }
  } catch (e) {
    if (user !== CURRENT_USER) return;
    console.warn('Could not load shared data:', e);
    markServerReachable(false);
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

function queueServerReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    if (selectionWrites.size || subjectSave || scheduleSaveTimer || scheduleSaveInFlight > 0) queueServerReload();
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
  const byName = new Map();
  for (const f of FACULTY) {
    if (f.name && f.email && !byName.has(f.name)) byName.set(f.name, f.email);
  }
  return schedules.map(c => {
    if (c.faculty_email) return c;
    const email = byName.get(c.instructor);
    return email ? { ...c, faculty_email: email } : c;
  });
}

function saveTermSchedule(action, termId, schedules, extra = {}) {
  const owner = CURRENT_USER;
  if (saveOwner && owner !== saveOwner) return Promise.reject(new Error('Session changed.'));
  saveOwner = owner;
  const manual = action === 'bulk_save_schedules';
  scheduleSaveInFlight++;
  saveRevision++;
  displaySaveStatus();
  const result = scheduleSaveChain.then(async () => {
    try {
      if (owner !== CURRENT_USER) throw new Error('Session changed.');
      const term = SCHOOL_TERMS.find(t => t.id === termId);
      const res = await fetch('api/schedules.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        quietFailure: true,
        body: JSON.stringify({ action, term_id: termId, schedules: withFacultyEmails(schedules), expected_version: term ? term.scheduleVersion : undefined, ...extra })
      });
      if (owner !== CURRENT_USER) throw new Error('Session changed.');
      const body = await res.clone().json();
      if (!res.ok || body.success !== true) {
        const conflict = body.code === 'SCHEDULE_VERSION_CONFLICT';
        const message = body.error || body.message || 'Check your schedule and retry.';
        const advice = conflict ? ' Copy any unsaved changes before reloading the saved timetable.'
          : manual && res.status < 500 ? ' Correct the affected class to save again.' : '';
        throw Object.assign(new Error(message + advice), {conflict, reported: res.status === 401});
      }
      if (manual) failedTimetables.delete(termId);
      lastScheduleSave = 'Schedule saved at ' + new Date().toLocaleTimeString([], {hour:'numeric', minute:'2-digit'});
      const version = body.schedule_version ?? body.data?.schedule_version;
      if (term && version !== undefined) term.scheduleVersion = version;
      if (term && term.id === editUndoTermId && version !== undefined) editUndoKnownVersion = version;
      updatePublishStatus();
      return res;
    } catch (error) {
      if (owner === CURRENT_USER && !error.reported) {
        const message = error instanceof TypeError || error instanceof SyntaxError
          ? 'The server did not confirm the save. Check your connection and try again.' : error.message;
        if (manual) failedTimetables.set(termId, {classes:copyClasses(schedules), message, conflict:error.conflict});
        else alert(message, 'error');
        error.reported = true;
      }
      throw error;
    } finally {
      scheduleSaveInFlight = Math.max(0, scheduleSaveInFlight - 1);
      saveRevision++;
      displaySaveStatus();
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
  pendingScheduleSaves.set(openTermId, copyClasses(withFacultyEmails(
    MASTER_SCHEDULE_DATA.filter(c => !c.termId || c.termId === openTermId)
  )));
  clearTimeout(scheduleSaveTimer);
  displaySaveStatus();
  scheduleSaveTimer = setTimeout(() => { flushScheduleSave().catch(() => {}); }, 600);
}

// sends a queued timetable save now and resolves once every pending timetable save has finished
function flushScheduleSave() {
  if (subjectSave) return subjectSave.then(saved => {
    if (!saved) throw Object.assign(new Error('Subject changes could not be confirmed.'), {reported:true});
    return flushScheduleSave();
  });
  return flushTimetableWrites().then(() => {
    if (selectionErrors.size) {
      alert('Review the unsaved room or teacher selection in Step 6 before continuing.', 'warning');
      throw Object.assign(new Error('Unconfirmed selections.'), {reported:true});
    }
  });
}

function flushTimetableWrites() {
  clearTimeout(scheduleSaveTimer);
  scheduleSaveTimer = null;
  const pending = [...pendingScheduleSaves];
  pendingScheduleSaves.clear();
  for (const [termId, classes] of pending) {
    saveTermSchedule('bulk_save_schedules', termId, classes).catch(e => {
      if (!e || !e.reported) alert("Couldn't reach the server, so this schedule change wasn't saved. Check your connection and try again.");
    });
  }
  return Promise.all([scheduleSaveChain, ...[...selectionWrites.values()].map(job => job.done)]).then(() => {
    if (pendingScheduleSaves.size || scheduleSaveInFlight || selectionWrites.size) return flushTimetableWrites();
    if (failedTimetables.size) {
      displaySaveStatus();
      throw Object.assign(new Error('Resolve unsaved timetable changes first.'), {reported:true});
    }
  });
}

// Drain older edits first. The subject transaction itself removes affected meetings.
// Keep generation behind the refresh so it sees the new rows and version together.
function saveSubjectChange(body, catalogEntry = null) {
  if (subjectSave) return Promise.resolve(false);
  const owner = CURRENT_USER;
  const panels = ['page-schedule', 'manualSubjectModal'].map(id => document.getElementById(id))
    .filter(panel => panel && !panel.inert);
  panels.forEach(panel => { panel.inert = true; });
  saveRevision++;
  subjectSave = (async () => {
    await flushTimetableWrites();
    if (owner !== CURRENT_USER) return false;
    const expected_versions = Object.fromEntries(SCHOOL_TERMS.map(t => [t.id, t.scheduleVersion]));
    const catalog = catalogEntry ? await saveCatalogSubject(catalogEntry) : null;
    if (owner !== CURRENT_USER) return false;
    const res = (!catalogEntry || catalog?.ok) ? await postScheduleAction({...body, expected_versions}) : null;
    if (owner !== CURRENT_USER) return false;
    clearTimeout(reloadTimer);
    const refreshed = await loadServerState(false, true);
    if (owner !== CURRENT_USER) return false;
    lastScheduleSave = '';
    if (!refreshed) {
      alert('Could not refresh the timetable. Reload the saved data and check Select Subjects before trying again.');
      return false;
    }
    if (res?.ok) lastScheduleSave = 'Subjects and timetable saved';
    return !!res?.ok;
  })().catch(error => {
    if (owner === CURRENT_USER && failedTimetables.size) {
      alert('Subject changes paused. Resolve the unsaved timetable warning first, then try again.');
    } else if (owner === CURRENT_USER && !error?.reported) {
      alert('Could not save these subjects. Check your connection and try again.');
    }
    return false;
  }).finally(() => {
    subjectSave = null;
    panels.forEach(panel => { panel.inert = false; });
    displaySaveStatus();
  });
  displaySaveStatus();
  return subjectSave;
}

function postScheduleAction(body) {
  return fetch('api/schedules.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }).catch(e => {
    if (!e || !e.reported) alert("Couldn't reach the server, so this change wasn't saved. Check your connection and try again.");
    return null;
  });
}

function saveCertificateToServer(cert, isNew) {
  return postScheduleAction({ action: 'save_certificate', cert_id: isNew ? 0 : cert.id, cert_name: cert.name, areas: cert.areas, subjects: cert.subjects || [] });
}

function deleteCertificateFromServer(certId) {
  return postScheduleAction({ action: 'delete_certificate', cert_id: certId });
}

async function saveFacultyProfile(fac) {
  const response = await saveFacultyAvailability(fac, {
    profile_name: fac.name, subject_role: fac.dept, cert_ids: fac.certificates || []
  });
  const data = await response?.json().catch(()=>null);
  if (response?.ok && data?.success) return true;
  alert(data?.error || data?.message || 'Could not save the faculty profile. Please retry.');
  return false;
}

function saveFacultyAvailability(fac, profile = null) {
  const body = { action: 'save_faculty_availability', email: fac.email, status: fac.status, days: fac.availableDays || [], shifts: fac.availableShifts || [], max_load: facultyMaxUnits(fac), min_load: fac.minLoad ?? defaultLoadUnits(fac.status).min, teaching_level: facultyTeachingLevel(fac) };
  if (profile) return postScheduleAction({...body,...profile});
  return flushScheduleSave().then(() => postScheduleAction(body));
}

async function resourceSaveSucceeded(response) {
  if (!response) return false;
  if (response.ok) return true;
  const body = await response.json().catch(() => null);
  const message = body?.message || body?.error;
  if (message) alert(message);
  return false;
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
  const response = await postScheduleAction({ action: 'save_departments', operation, original, name });
  if (!response?.ok) return false;
  const result = await response.json().catch(() => null);
  if (!result?.success) alert(result?.error || 'Could not confirm the department change. Reload before retrying.');
  return !!result?.success;
}
