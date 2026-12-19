let viewerMode = 'section';
const viewerSelection = { section: '', teacher: '', room: '' };
const VIEWER_LABELS = { section: 'Section', teacher: 'Teacher', room: 'Room' };
let viewerDefaultedFor = null;

function viewerOptions(activeTerm, termClasses, mode = viewerMode) {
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

  const names = new Set(FACULTY.map(f => f.name));
  const loadMap = new Map();
  termClasses.forEach(c => {
    if (!c.instructor) return;
    names.add(c.instructor);
    loadMap.set(c.instructor, (loadMap.get(c.instructor) || 0) + classUnits(c));
  });
  const otherLoads = activeTerm ? peakConcurrentUsage(concurrentClasses(activeTerm.id), 'instructor', classUnits) : new Map();
  return [...names].map(name => {
    const fac = facultyByName(name);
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
    stats: [['Teaching Load', `${formatUnits(totalLoad)} of ${fac ? `${facultyMinUnits(fac)}–${facultyMaxUnits(fac)}` : '—'} Units`], ['Weekly Teaching', `${weeklyHours.toFixed(1)} hrs`], ['Department', (fac && fac.dept) || '—']]
  };
}

function renderScheduleViewer() {
  const body = document.getElementById('viewerGridBody');
  if (!body) return;
  applyTimetableColors(body);

  const { activeSy, activeTerm } = getActiveAcademicContext();
  const { currentTerms } = getSchoolCurrentContext();
  const termSelect = document.getElementById('viewerTermSelect');
  const showTermSelect = currentTerms.length > 0 && (currentTerms.length > 1 || currentTerms[0].id !== activeTerm.id);
  termSelect.hidden = !showTermSelect;
  document.getElementById('viewerTermLabel').hidden = !showTermSelect;
  if (showTermSelect) {
    const options = currentTerms.map(t => {
      const label = schoolLevelOfTerm(t) === 'shs' ? 'Current SHS' : 'Current Tertiary';
      return `<option value="${t.id}">${label} · ${escapeHtml(termLabelFor(t.id))}</option>`;
    });
    if (!currentTerms.some(t => t.id === activeTerm.id)) {
      options.unshift(`<option value="${activeTerm.id}">${escapeHtml(termLabelFor(activeTerm.id))}</option>`);
    }
    termSelect.innerHTML = options.join('');
    termSelect.value = String(activeTerm.id);
  }
  const publication = !canEditSchedule() ? termPublication(activeTerm.id) : null;
  const termLabel = `${activeTerm.termName} ${activeSy.yearCode}` + (publication ? ` • Published ${publishedAtLabel(publication)}` : '');
  const termClasses = MASTER_SCHEDULE_DATA.filter(c => !c.termId || c.termId === activeTerm.id);

  if (CURRENT_USER && CURRENT_USER.role === 'faculty' && viewerDefaultedFor !== CURRENT_USER.email) {
    const own = FACULTY.find(f => f.email && f.email.toLowerCase() === (CURRENT_USER.email || '').toLowerCase());
    if (own) {
      viewerDefaultedFor = CURRENT_USER.email;
      viewerMode = 'teacher';
      viewerSelection.teacher = own.name;
    }
  }

  document.querySelectorAll('[data-viewer-mode]').forEach(btn => {
    const isActive = btn.dataset.viewerMode === viewerMode;
    btn.classList.toggle('btn-primary', isActive);
    btn.classList.toggle('btn-outline', !isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  });

  const options = viewerOptions(activeTerm, termClasses);
  if (!options.some(o => o.value === viewerSelection[viewerMode])) {
    viewerSelection[viewerMode] = options.length ? options[0].value : '';
  }
  const selected = viewerSelection[viewerMode];

  document.getElementById('viewerSelectLabel').textContent = `${VIEWER_LABELS[viewerMode]}:`;
  const select = document.getElementById('viewerSelect');
  select.innerHTML = options.map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('');
  select.value = selected;
  select.disabled = options.length === 0;

  const classes = viewerClassesFor(selected, termClasses);

  const details = viewerSheetDetails(selected, classes, activeTerm, termLabel);
  document.getElementById('viewerSheetSubtitle').textContent = details.subtitle;
  document.getElementById('viewerSheetTitle').textContent = selected || `No ${VIEWER_LABELS[viewerMode]} Available`;
  details.stats.forEach(([label, value], index) => {
    document.getElementById(`viewerStatLabel${index + 1}`).textContent = label;
    document.getElementById(`viewerStatValue${index + 1}`).textContent = value;
  });

  body.innerHTML = classes.length
    ? timetableRowsHtml(classes, true)
    : `<tr><td colspan="7" class="viewer-empty-message">${selected
        ? `No classes scheduled for ${escapeHtml(selected)} this term.`
        : `There is no ${VIEWER_LABELS[viewerMode].toLowerCase()} to show for this term.`}</td></tr>`;

  renderTimetableHours(classes, 'viewerHrs-', 'viewerWeeklyTotal', viewerMode === 'room');
  renderViewerDayList(classes);
}

const VIEWER_DAY_NAMES = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };
function renderViewerDayList(classes) {
  const box = document.getElementById('viewerDayList');
  if (!box) return;
  const days = DAYS.map(day => {
    const list = classes.filter(c => c.day === day).sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
    if (!list.length) return '';
    return `<section class="viewer-day"><h4>${VIEWER_DAY_NAMES[day]}</h4><ul>${list.map(c => `
      <li class="viewer-day-class room-${roomKindOf(c.room)}" data-academic-year="${timetableYear(c)}" title="${escapeHtml(c.subjectCode || '')}${classPartTag(c)}">
        <div class="viewer-day-time">${formatTime12(c.startTime)} – ${formatTime12(c.endTime)} · <span class="viewer-day-kind">${ROOM_KIND_LABELS[roomKindOf(c.room)]}</span></div>
        ${classBlockHtml(c)}
      </li>`).join('')}</ul></section>`;
  }).join('');
  box.innerHTML = days || '<p class="viewer-day-empty">No classes this week.</p>';
}

function viewerClassesFor(selected, termClasses, mode = viewerMode) {
  return termClasses.filter(c => mode === 'section' ? c.section === selected : mode === 'room' ? c.room === selected : c.instructor === selected);
}

window.exportViewerBatchPdf = function(mode) {
  if (pdfExportBusy) return;
  if (!pdfToolsReady()) return alert(PDF_TOOLS_MISSING);
  const { activeSy, activeTerm } = getActiveAcademicContext();
  if (!activeTerm) return alert('Select a term to export.');
  const classes = activeTermClasses();
  const options = viewerOptions(activeTerm, classes, mode);
  const label = VIEWER_LABELS[mode] + 's';
  if (!options.length) return alert('No ' + label.toLowerCase() + ' to export.');
  const publication = !canEditSchedule() ? termPublication(activeTerm.id) : null;
  const termLabel = activeTerm.termName + ' ' + activeSy.yearCode +
    (publication ? ' - Published ' + publishedAtLabel(publication) : '');
  pdfExportBusy = true;
  try {
    const pdf = newTimetablePdf();
    options.forEach(({ value }, index) => {
      const rows = viewerClassesFor(value, classes, mode);
      const head = viewerSheetDetails(value, rows, activeTerm, termLabel, mode);
      drawTimetablePage(pdf, null, rows, mode, index === 0, { ...head, title: value });
    });
    pdf.save(exportFileName('All ' + label + ' Timetables', 'pdf'));
  } catch (error) {
    console.error('Viewer batch PDF failed', error);
    alert('Could not create the PDF. Please try again.');
  } finally {
    pdfExportBusy = false;
  }
};

window.exportViewerPdf = function() {
  const selected = viewerSelection[viewerMode];
  if (!selected) return;
  saveTimetableSheetPdf(document.querySelector('#page-viewer .schedule-viewer-sheet'), selected, viewerClassesFor(selected, activeTermClasses()), viewerMode);
};

window.setViewerMode = function(mode) {
  viewerMode = mode;
  renderScheduleViewer();
};

window.setViewerSelection = function(value) {
  viewerSelection[viewerMode] = value;
  renderScheduleViewer();
};

window.viewRoomSchedule = function(roomCode) {
  if (typeof closeClassDetailModal === 'function') closeClassDetailModal();
  viewerMode = 'room';
  viewerSelection.room = (roomCode || '').trim();
  switchPage('viewer');
};
