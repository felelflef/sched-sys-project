let viewerTermId = null;
function viewerContext() {
  const allowed = canEditSchedule() ? SCHOOL_TERMS : getSchoolCurrentContext().currentTerms;
  const activeTerm = allowed.find(t => t.id === viewerTermId);
  const activeSy = activeTerm && SCHOOL_YEARS.find(y => y.id === activeTerm.yearId);
  return activeSy ? {activeTerm,activeSy} : getActiveAcademicContext();
}
function viewerRows(term) {
  return MASTER_SCHEDULE_DATA.filter(c => c.termId === term.id || (!c.termId && term.id === getActiveAcademicContext().activeTerm.id));
}
let viewerMode = 'section';
const viewerSelection = { section: '', teacher: '', room: '' };
const VIEWER_LABELS = { section: 'Section', teacher: 'Teacher', room: 'Room' };
let viewerDefaultedFor = null;

function viewerOptions(activeTerm, termClasses, mode = viewerMode, { includeHistorical = true } = {}) {
  const byLabel = (a, b) => a.label.localeCompare(b.label);

  if (mode === 'section') {
    return ACADEMIC_SECTIONS
      .filter(s => s.termId === activeTerm.id)
      .map(s => ({ value: s.code, label: `${s.code} (${s.name})` }))
      .sort(byLabel);
  }
  if (mode === 'room') {
    return ROOMS
      .map(r => ({ value: r.code, label: `${r.code} (${r.type}, ${r.cap} seats)` }))
      .sort(byLabel);
  }

  const names = includeHistorical ? new Set(FACULTY.map(f => f.name)) : null;
  const loadMap = new Map();
  termClasses.forEach(c => {
    if (!c.instructor) return;
    names?.add(c.instructor);
    loadMap.set(c.instructor, (loadMap.get(c.instructor) || 0) + classUnits(c));
  });
  const otherLoads = activeTerm ? peakConcurrentUsage(concurrentClasses(activeTerm.id), 'instructor', classUnits) : new Map();
  const instructors = names ? [...names].map(name => facultyByName(name) || { name }) : FACULTY;
  return instructors.map(fac => {
    const name = fac.name;
    const units = (loadMap.get(name) || 0) + (otherLoads.get(name) || 0);
    const meta = fac && fac.dept ? `${fac.dept} · ${formatUnits(units)} units` : `${formatUnits(units)} units`;
    return { value: name, label: `${name} (${meta})`, units };
  }).sort((a, b) => b.units - a.units || a.value.localeCompare(b.value));
}

function viewerSheetDetails(selected, classes, activeTerm, termLabel, mode = viewerMode) {
  const totalUnits = totalSubjectUnits(classes);
  const weeklyHours = classes.reduce((sum, c) => sum + (timeToMinutes(c.endTime) - timeToMinutes(c.startTime)), 0) / 60;

  if (mode === 'section') {
    const sec = ACADEMIC_SECTIONS.find(s => s.code === selected && s.termId === activeTerm.id);
    return {
      subtitle: sec ? `${sec.program} • ${yearLevelLabel(sec.year)} (${sec.name}) • ${sec.shift || 'AM'} shift • ${termLabel}` : termLabel,
      stats: [['Total Units', String(totalUnits)], ['# of Students', String(sec ? sec.studentCount : 0)], ['Adviser', sectionAdviserName(sec) || '—']]
    };
  }
  if (mode === 'room') {
    const room = ROOMS.find(r => r.code === selected);
    return {
      subtitle: `Room Timetable • ${termLabel}`,
      stats: [['Room Type', room ? room.type : '—'], ['Capacity', room ? `${room.cap} Seats` : '—'], ['Weekly Hours', `${weeklyHours.toFixed(1)} hrs`]]
    };
  }
  const fac = FACULTY.find(f => f.name === selected);
  const totalLoad = facultyLoadUnits(selected, classes) + (activeTerm ? concurrentLoadUnits(selected, activeTerm.id) : 0);
  return {
    subtitle: `Teacher Schedule • ${termLabel}`,
    stats: [['Teaching Load', `${formatUnits(totalLoad)} of ${fac ? `${facultyMinUnits(fac,termSchoolLevel(activeTerm.id))}–${facultyMaxUnits(fac)}` : '—'} Units`], ['Weekly Teaching', `${weeklyHours.toFixed(1)} hrs`], ['Department', (fac && fac.dept) || '—']]
  };
}

function renderScheduleViewer() {
  const body = document.getElementById('viewerGridBody');
  if (!body) return;
  const { activeSy, activeTerm } = viewerContext();
  body.closest('.timetable-sheet-card').classList.toggle('by-academic-year',termSchoolLevel(activeTerm.id)==='tertiary');
  const termSelect = document.getElementById('viewerTermSelect');
  termSelect.hidden = document.getElementById('viewerTermLabel').hidden = false;
  const available = canEditSchedule() ? [...SCHOOL_TERMS] : [...getSchoolCurrentContext().currentTerms];
  if (!available.some(t=>t.id===activeTerm.id)) available.push(activeTerm);
  termSelect.innerHTML = available.map(t => '<option value="' + Number(t.id) + '">' +
    escapeHtml(termLabelFor(t.id)) + ' · ' + (schoolLevelOfTerm(t)==='shs'?'SHS':'College') + '</option>').join('');
  termSelect.value = String(activeTerm.id);
  const publication = !canEditSchedule() ? termPublication(activeTerm.id) : null;
  const termLabel = `${activeTerm.termName} ${activeSy.yearCode}` + (publication ? ` • Published ${publishedAtLabel(publication)}` : '');
  const termClasses = viewerRows(activeTerm);

  if (CURRENT_USER && CURRENT_USER.role === 'faculty' && viewerDefaultedFor !== CURRENT_USER.email) {
    const own = FACULTY.find(f => f.email && f.email.toLowerCase() === (CURRENT_USER.email || '').toLowerCase());
    if (own) {
      viewerDefaultedFor = CURRENT_USER.email;
      viewerMode = 'teacher';
      viewerSelection.teacher = own.name;
      if (!termClasses.some(c=>c.instructor===own.name)) document.getElementById('viewerOccupied').checked=false;
    }
  }

  document.querySelectorAll('[data-viewer-mode]').forEach(btn => {
    const isActive = btn.dataset.viewerMode === viewerMode;
    btn.classList.toggle('btn-primary', isActive);
    btn.classList.toggle('btn-outline', !isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  });

  const occupied = document.getElementById('viewerOccupied').checked;
  const used = new Set(termClasses.map(c => c[viewerMode === 'teacher' ? 'instructor' : viewerMode]));
  const options = viewerOptions(activeTerm, termClasses).filter(o => !occupied || used.has(o.value));
  if (!options.some(o => o.value === viewerSelection[viewerMode])) {
    viewerSelection[viewerMode] = options.length ? options[0].value : '';
  }
  const selected = viewerSelection[viewerMode];

  document.getElementById('viewerSelectLabel').textContent = `${VIEWER_LABELS[viewerMode]}:`;
  const select = document.getElementById('viewerSelect');
  select.innerHTML = options.map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('');
  select.value = selected;
  select.disabled = options.length === 0;
  updateTimetableNav(true);
  document.querySelector('#page-viewer .viewer-export-buttons .btn-primary').disabled = !selected;

  const classes = viewerClassesFor(selected, termClasses);

  const details = viewerSheetDetails(selected, classes, activeTerm, termLabel);
  document.getElementById('viewerSheetSubtitle').textContent = details.subtitle;
  document.getElementById('viewerSheetTitle').textContent = selected || `No ${VIEWER_LABELS[viewerMode]} Available`;
  details.stats.forEach(([label, value], index) => {
    document.getElementById(`viewerStatLabel${index + 1}`).textContent = label;
    document.getElementById(`viewerStatValue${index + 1}`).textContent = value;
  });

  const unpublishedForFaculty = !canEditSchedule() && !publication;
  body.innerHTML = classes.length
    ? timetableRowsHtml(classes, true, viewerMode)
    : `<tr><td colspan="7" class="viewer-empty-message">${unpublishedForFaculty
        ? 'This term\'s timetable hasn\'t been published yet. Check back once the Academic Head publishes it.'
        : selected
          ? `No classes scheduled for ${escapeHtml(selected)} this term.`
          : `There is no ${VIEWER_LABELS[viewerMode].toLowerCase()} to show for this term.`}</td></tr>`;

  renderTimetableHours(classes, 'viewerHrs-', 'viewerWeeklyTotal', viewerMode === 'room');
  renderViewerDayList(classes, unpublishedForFaculty);
}

const VIEWER_DAY_NAMES = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };
function renderViewerDayList(classes, unpublishedForFaculty = false) {
  const box = document.getElementById('viewerDayList');
  if (!box) return;
  const days = DAYS.map(day => {
    const list = classes.filter(c => c.day === day).sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
    if (!list.length) return '';
    return `<section class="viewer-day"><h4>${VIEWER_DAY_NAMES[day]}</h4><ul>${list.map(c => `
      <li class="viewer-day-class room-${roomKindOf(c.room)}" data-academic-year="${timetableYear(c)}" title="${escapeHtml(c.subjectCode || '')}${classPartTag(c)}">
        <div class="viewer-day-time">${formatTime12(c.startTime)} – ${formatTime12(c.endTime)} · <span class="viewer-day-kind">${ROOM_KIND_LABELS[roomKindOf(c.room)]}</span></div>
        ${classBlockHtml(c, viewerMode)}
      </li>`).join('')}</ul></section>`;
  }).join('');
  box.innerHTML = days || `<p class="viewer-day-empty">${unpublishedForFaculty ? 'This term\'s timetable hasn\'t been published yet.' : 'No classes this week.'}</p>`;
}

function viewerClassesFor(selected, termClasses, mode = viewerMode) {
  return termClasses.filter(c => mode === 'section' ? c.section === selected : mode === 'room' ? c.room === selected : c.instructor === selected);
}

window.exportViewerBatchPdf = mode => chooseTimetableBatch(mode,viewerContext());

window.exportViewerPdf = function() {
  const selected = viewerSelection[viewerMode];
  if (!selected) return;
  saveTimetableSheetPdf(document.querySelector('#page-viewer .schedule-viewer-sheet'), selected, viewerClassesFor(selected, viewerRows(viewerContext().activeTerm)), viewerMode, viewerContext());
};

window.setViewerMode = function(mode) {
  viewerMode = mode;
  renderScheduleViewer();
};

window.setViewerSelection = function(value) {
  viewerSelection[viewerMode] = value;
  renderScheduleViewer();
};

function viewTeacherSheet(name) {
  viewerTermId = null;
  viewerDefaultedFor = CURRENT_USER?.email;
  document.getElementById('viewerOccupied').checked = false;
  viewerSelection.teacher = name;
  viewerMode = 'teacher';
  switchPage('viewer');
}

window.viewRoomSchedule = function(roomCode) {
  if (typeof closeClassDetailModal === 'function') closeClassDetailModal();
  viewerTermId = null;
  document.getElementById('viewerOccupied').checked = false;
  viewerMode = 'room';
  viewerSelection.room = (roomCode || '').trim();
  switchPage('viewer');
};
