// step 7: timetable grid — drawing the week, section search, stats
// part of the master schedule; the schedule/*.js files load in order (see the page's script tags).

function updateSectionDropdown() {
  const prog = document.getElementById('programFilter')?.value || 'all';
  const yr = document.getElementById('yearFilter')?.value || 'all';
  const secSelect = document.getElementById('sectionSelect');
  if (!secSelect) return;

  const { activeTerm } = getActiveAcademicContext();
  let list = ACADEMIC_SECTIONS.filter(s => !activeTerm || s.termId === activeTerm.id);
  if (prog !== 'all') list = list.filter(s => s.program === prog);
  if (yr !== 'all') list = list.filter(s => String(s.year) === yr);

  if (list.length === 0) {
    secSelect.innerHTML = `<option value="">-- No Sections in this Term --</option>`;
    currentSelectedSection = '';
    return;
  }

  secSelect.innerHTML = list.map(s => `
    <option value="${escapeHtml(s.code)}" ${s.code === currentSelectedSection ? 'selected' : ''}>
      ${escapeHtml(s.code)} (${escapeHtml(s.name)})
    </option>
  `).join('');

  if (list.length > 0 && !list.some(s => s.code === currentSelectedSection)) {
    currentSelectedSection = list[0].code;
  }
}

// main timetable grid renderer
// step 7 shows one section, room or teacher at a time. room and teacher views also show the classes of the
// term running alongside (college with SHS), read-only, because those hold the same rooms and teachers.
let gridMode = 'section';
const gridSelection = { room: '', teacher: '' };
const GRID_MODE_LABELS = { section: 'Section', room: 'Room', teacher: 'Teacher' };

// only the open term's classes are shown. terms running alongside still hold their rooms and teachers: every
// check (generate, edits, moves, the server) keeps them from being double-booked.
function gridModeClasses() {
  if (gridMode === 'section') return activeTermClasses().filter(c => c.section === currentSelectedSection);
  const selected = gridSelection[gridMode];
  return activeTermClasses().filter(c => gridMode === 'room' ? c.room === selected : c.instructor === selected);
}

// switches the timetable between the section, room and teacher views
window.setGridMode = function(mode) {
  gridMode = mode;
  document.querySelectorAll('[data-grid-mode]').forEach(btn => {
    const on = btn.dataset.gridMode === mode;
    btn.classList.toggle('btn-primary', on);
    btn.classList.toggle('btn-outline', !on);
    btn.setAttribute('aria-pressed', String(on));
  });
  document.getElementById('gridSectionPickers').hidden = mode !== 'section';
  document.getElementById('gridOtherPicker').hidden = mode === 'section';
  renderGrid();
};
window.setGridSelection = function(value) {
  gridSelection[gridMode] = value;
  renderGrid();
};

// the line above the timetable's title. the term and school year stay off it on screen (the page subtitle and the
// school-year picker show them); PDFs add them back from data-term (sheetHeaderFor in schedule/export.js).
function setSheetSubtitle(text, activeTerm, activeSy) {
  const el = document.getElementById('sheetProgramYear');
  el.textContent = text;
  el.dataset.term = `${activeTerm.termName} ${activeSy.yearCode}`;
}

// draws the timetable for one room or one teacher, picked from a dropdown
function renderRoomOrTeacherGrid(tbody) {
  const { activeSy, activeTerm } = getActiveAcademicContext();
  const options = gridMode === 'room'
    ? ROOMS.map(r => ({ value: r.code, label: `${r.code} (${r.type}, ${r.cap} seats)` })).sort((a, b) => a.label.localeCompare(b.label))
    : FACULTY.map(f => ({ value: f.name, label: f.dept ? `${f.name} (${f.dept})` : f.name })).sort((a, b) => a.label.localeCompare(b.label));
  if (!options.some(o => o.value === gridSelection[gridMode])) gridSelection[gridMode] = options.length ? options[0].value : '';
  const selected = gridSelection[gridMode];
  document.getElementById('gridPickLabel').textContent = `${GRID_MODE_LABELS[gridMode]}:`;
  const pick = document.getElementById('gridPickSelect');
  pick.innerHTML = options.map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('');
  pick.value = selected;

  const classes = gridModeClasses();
  const weeklyHours = classes.reduce((sum, c) => sum + timeToMinutes(c.endTime) - timeToMinutes(c.startTime), 0) / 60;
  document.getElementById('sheetSectionTitle').textContent = selected || `No ${GRID_MODE_LABELS[gridMode]}`;
  if (gridMode === 'room') {
    const room = ROOMS.find(r => r.code === selected);
    setSheetSubtitle('Room timetable', activeTerm, activeSy);
    [['Room Type', room ? room.type : '—'], ['Capacity', room ? `${room.cap} seats` : '—'], ['Weekly Hours', `${weeklyHours.toFixed(1)} hrs`]]
      .forEach(([label, value], i) => setSheetStat(i, label, value));
  } else {
    const fac = FACULTY.find(f => f.name === selected);
    const load = fac ? facultyLoadUnits(fac.name) + concurrentLoadUnits(fac.name, activeTerm.id) : 0;
    setSheetSubtitle('Teacher timetable', activeTerm, activeSy);
    [['Teaching Load', fac ? `${formatUnits(load)} of ${facultyMinUnits(fac)}–${facultyMaxUnits(fac)} units` : '—'], ['Weekly Teaching', `${weeklyHours.toFixed(1)} hrs`], ['Department', (fac && fac.dept) || '—']]
      .forEach(([label, value], i) => setSheetStat(i, label, value));
  }
  tbody.innerHTML = timetableRowsHtml(classes, !canEditSchedule(), gridMode);
  renderTimetableHours(classes, 'hrs-', 'weeklyTotalHours');
}
// the three numbers under the timetable title
function setSheetStat(index, label, value) {
  const labels = ['sheetStatLabel1', 'sheetStatLabel2', 'sheetStatLabel3'];
  const values = ['sheetTotalUnits', 'sheetStudentsCount', 'sheetAdviser'];
  document.getElementById(labels[index]).textContent = label;
  document.getElementById(values[index]).textContent = value;
}

// draws the main timetable grid for the chosen section (or room or teacher), with each class as a block
function renderGrid() {
  const tbody = document.getElementById('sectionGridBody');
  if (!tbody) return;
  applyScheduleRole();
  queueUnassignedBannerRefresh();
  if (!canEditSchedule() && ACTIVE_SCHEDULE_STEP !== 7) {
    goToScheduleStep(7);
    return;
  }
  if (gridMode !== 'section') return renderRoomOrTeacherGrid(tbody);

  const { activeSy, activeTerm } = getActiveAcademicContext();
  let filteredClasses = [];

  // section view
  {
    if (!currentSelectedSection) {
      setSheetSubtitle('', activeTerm, activeSy);
      document.getElementById('sheetSectionTitle').textContent = 'No Section Selected';
      document.getElementById('sheetStatLabel1').textContent = 'Total Units';
      document.getElementById('sheetTotalUnits').textContent = '0';
      document.getElementById('sheetStatLabel2').textContent = '# of Students';
      document.getElementById('sheetStudentsCount').textContent = '0';
      document.getElementById('sheetStatLabel3').textContent = 'Adviser';
      document.getElementById('sheetAdviser').textContent = '—';
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:48px 16px; color:var(--text-secondary);"><div style="font-size:1.143rem; font-weight:700; color:var(--text-primary); margin-bottom:8px;">No Sections Configured for ${escapeHtml(activeTerm.termName)} ${escapeHtml(activeSy.yearCode)}</div><div>Please go to <strong>Step 4 (Create Sections)</strong> to add or generate sections for this academic period.</div></td></tr>`;
      return;
    }
    filteredClasses = MASTER_SCHEDULE_DATA.filter(c => c.section === currentSelectedSection && (!c.termId || c.termId === activeTerm.id));

    const secMeta = ACADEMIC_SECTIONS.find(s => s.code === currentSelectedSection && s.termId === activeTerm.id) || ACADEMIC_SECTIONS.find(s => s.code === currentSelectedSection) || {
      code: currentSelectedSection,
      name: currentSelectedSection,
      program: 'BSIT',
      year: 1,
      studentCount: 38,
      shift: 'AM'
    };

    const totalUnits = totalSubjectUnits(filteredClasses);

    document.getElementById('sheetSectionTitle').textContent = secMeta.code;
    setSheetSubtitle(`${secMeta.program} \u2022 ${yearLevelLabel(secMeta.year)} (${secMeta.name}) \u2022 ${secMeta.shift || 'AM'} shift`, activeTerm, activeSy);
    document.getElementById('sheetStatLabel1').textContent = 'Total Units';
    document.getElementById('sheetTotalUnits').textContent = String(totalUnits);
    document.getElementById('sheetStatLabel2').textContent = '# of Students';
    document.getElementById('sheetStudentsCount').textContent = String(secMeta.studentCount || 35);
    document.getElementById('sheetStatLabel3').textContent = 'Adviser';
    document.getElementById('sheetAdviser').textContent = sectionAdviserName(secMeta) || '—';
  }
  tbody.innerHTML = timetableRowsHtml(filteredClasses, !canEditSchedule(), 'section');
  renderTimetableHours(filteredClasses, 'hrs-', 'weeklyTotalHours');
}

// builds the timetable rows. readOnly leaves out editing, dragging and conflict notes.

// " · Lab" or " · Lecture" on a class of a subject that has both parts
function classPartTag(item) {
  const sec = ACADEMIC_SECTIONS.find(s => s.code === item.section && (!item.termId || s.termId === item.termId));
  const subj = sec && curriculumSubjectFor(sec, item.subjectCode, sec.termId);
  if (!subj || subjectParts(subj).length < 2) return '';
  return classPart(item, subj, sec.program) === 'lab' ? ' · Lab' : ' · Lecture';
}

// view ('room' or 'teacher') leaves out what the whole sheet already shows: the room on a room's own timetable, the
// teacher on a teacher's. the section always shows. without it, every line shows.
function timetableRowsHtml(filteredClasses, readOnly = false, view = '') {
  const viewedTermId = getActiveAcademicContext().activeTerm.id;
  // auto-trim used range: calculate earliest start & latest end
  let minMinutes = CLASS_DAY_START; // 6:30 AM
  let maxMinutes = CLASS_DAY_END; // 7:00 PM

  if (filteredClasses.length > 0) {
    let earliest = 24 * 60;
    let latest = 0;
    filteredClasses.forEach(c => {
      const s = timeToMinutes(c.startTime);
      const e = timeToMinutes(c.endTime);
      if (s < earliest) earliest = s;
      if (e > latest) latest = e;
    });

    // round down to closest 30 min boundary, with 30 min buffer
    minMinutes = Math.max(CLASS_DAY_START, Math.floor((earliest - 30) / 30) * 30);
    maxMinutes = Math.min(CLASS_DAY_END, Math.ceil((latest + 30) / 30) * 30);
  }

  // generate 30-min time slots within used range
  const slots = [];
  for (let m = minMinutes; m < maxMinutes; m += 30) {
    slots.push(m);
  }

  // pre-calculate merged cells layout
  const gridMatrix = {}; // key: day -> object of slotMin -> cell descriptor
  DAYS.forEach(day => {
    gridMatrix[day] = {};
  });

  filteredClasses.forEach(c => {
    const sMin = timeToMinutes(c.startTime);
    const eMin = timeToMinutes(c.endTime);
    const duration = Math.max(30, eMin - sMin);
    const rowspan = Math.round(duration / 30);

    if (gridMatrix[c.day]) {
      gridMatrix[c.day][sMin] = {
        type: 'class',
        classItem: c,
        rowspan
      };
      // mark intermediate slots as consumed
      for (let s = sMin + 30; s < eMin; s += 30) {
        gridMatrix[c.day][s] = { type: 'consumed' };
      }
    }
  });

  // check conflicts across global data (same room, instructor, or section overlap)
  function checkClassConflict(classItem) {
    const booked = findDoubleBooking(classItem);
    if (booked) return { room: 'Room double-booked', faculty: 'Faculty double-booked', section: 'Section double-booked' }[booked.clash];
    const overlappingTerm = overlappingTermClash(classItem);
    if (overlappingTerm) return overlappingTerm;

    const qualConflict = checkFacultySubjectConflict(classItem.instructor, classItem.subjectCode, classItem.section);
    if (qualConflict) return qualConflict;
    return facultyAvailabilityProblem(classItem.instructor, classItem.day, classItem.startTime, classItem.endTime);
  }

  // each block takes the colour of the room it meets in (lecture room, computer lab or specialized lab, see
  // roomKindOf), and names that room type in words, so the colour is never the only cue
  const typeLabels = { lecture: 'Lecture', lab: 'Lab', pe: 'PE', special: 'Special' };

  // render HTML rows: hour rows get a solid line and a full label, half-hour rows a lighter line
  let rowsHtml = '';
  slots.forEach(slotMin => {
    const timeStr = minutesToTime(slotMin);
    const onHour = slotMin % 60 === 0;
    rowsHtml += `<tr class="${onHour ? 'slot-hour' : 'slot-half'}">`;
    rowsHtml += `<td class="time-col-cell">${onHour ? formatTime12(timeStr) : `<span class="time-half-label">${formatTime12(timeStr).slice(0, -3)}</span>`}</td>`;

    DAYS.forEach(day => {
      const cell = gridMatrix[day][slotMin];

      if (cell && cell.type === 'consumed') {
        // skip rendering because upper merged cell spans over this
        return;
      }

      if (cell && cell.type === 'class') {
        const item = cell.classItem;
        // a class of the term running alongside is shown for reference; it is edited from its own term
        const cellReadOnly = readOnly || (item.termId && item.termId !== viewedTermId);
        const conflictReason = cellReadOnly ? null : checkClassConflict(item);
        const conflictClass = conflictReason ? 'has-conflict' : '';
        const itemType = (item.type || 'lecture').toLowerCase();
        const roomKind = roomKindOf(item.room);
        const roomKindLabel = ROOM_KIND_LABELS[roomKind];
        // beside the course code: the room type in words (lecture, lab, special lab); PE and NSTP keep their own tag
        const kindTag = ['pe', 'special'].includes(itemType) ? typeLabels[itemType] : ROOM_KIND_SHORT[roomKind];
        const startLabel = formatTime12(item.startTime);
        const endLabel = formatTime12(item.endTime);
        // "7:00 – 8:30 AM" when both ends share AM/PM, otherwise "11:30 AM – 1:00 PM"
        const timeRange = startLabel.slice(-2) === endLabel.slice(-2) ? `${startLabel.slice(0, -3)} – ${endLabel}` : `${startLabel} – ${endLabel}`;
        // room and section on one line ("CL-101 · CS201A", short enough to fit a narrow box), the teacher on the next;
        // a room's sheet leaves out the room, a teacher's the teacher
        const placeLine = [view !== 'room' ? escapeHtml(item.room) : '', `<span class="class-sec-badge">${escapeHtml(item.section)}</span>`]
          .filter(Boolean).join(' · ');

        rowsHtml += `
          <td class="class-block-cell type-${itemType} room-${roomKind} ${conflictClass}"
              rowspan="${cell.rowspan}"
              ${cellReadOnly ? '' : `draggable="true" data-class-id="${escapeHtml(item.id)}"
              ondragstart="handleClassDragStart(event, '${item.id}')"
              ondragend="clearDropTargets()"
              ondragover="handleClassDragOver(event, '${item.id}')"
              ondragleave="handleSlotDragLeave(event)"
              ondrop="handleClassDrop(event, '${item.id}')"
              onclick="showClassDetails('${item.id}')"
              tabindex="0" role="button"
              aria-label="${escapeHtml(item.subjectCode)} for ${escapeHtml(item.section)}, ${escapeHtml(item.day)} ${formatTime12(item.startTime)} to ${formatTime12(item.endTime)}, ${escapeHtml(item.room)} (${roomKindLabel.toLowerCase()}), ${escapeHtml(item.instructor)}. Press Enter for details."`}
              title="${escapeHtml(item.subjectCode)}: ${escapeHtml(item.subjectTitle || '')} (${formatTime12(item.startTime)} – ${formatTime12(item.endTime)}) · ${escapeHtml(item.room)}, ${roomKindLabel}">
            <div class="class-cell-inner">
              <div class="class-time-row">
                <span class="class-time-range">${timeRange}</span>
                ${item.aiPlaced ? '<span class="class-ai-badge" title="Placed by AI">AI</span>' : ''}
                ${item.locked ? '<span class="class-lock-badge" title="Locked: Generate keeps this class where it is">Locked</span>' : ''}
                ${cellReadOnly ? '' : `<button class="cell-quick-edit-btn" onclick="event.stopPropagation(); openEditClassScheduleModal('${item.id}')" title="Edit subject or time" aria-label="Edit ${escapeHtml(item.subjectCode)}">Edit</button>`}
              </div>
              <span class="class-subj-title">${escapeHtml(item.subjectCode)}<span class="class-type-tag"> · <span class="class-room-kind">${kindTag}</span></span></span>
              ${conflictReason ? `<span class="class-conflict-badge" title="${escapeHtml(conflictReason)}">Clash: ${escapeHtml(conflictReason)}</span>` : ''}
              ${item.subjectTitle && item.subjectTitle !== item.subjectCode ? `<span class="class-subj-name">${escapeHtml(item.subjectTitle)}</span>` : ''}
              ${placeLine ? `<span class="class-meta-line">${placeLine}</span>` : ''}
              ${view !== 'teacher' ? `<span class="class-meta-line">${escapeHtml(item.instructor)}</span>` : ''}
            </div>
          </td>
        `;
      } else if (readOnly) {
        rowsHtml += `<td class="empty-cell"></td>`;
      } else {
        // empty cell: droppable target & clickable manual schedule slot
        rowsHtml += `
          <td class="empty-cell" data-drop-day="${day}" data-drop-slot="${slotMin}"
              ondragover="handleSlotDragOver(event)"
              ondragleave="handleSlotDragLeave(event)"
              ondrop="handleSlotDrop(event, '${day}', ${slotMin})"
              onclick="openManualSlotModal('${day}', '${timeStr}')"
              title="Click to schedule class or drag & drop here (${day} ${formatTime12(timeStr)})">
          </td>
        `;
      }
    });

    rowsHtml += `</tr>`;
  });

  return rowsHtml;
}

// fills in a timetable's daily and weekly hour totals
function renderTimetableHours(filteredClasses, dayIdPrefix, totalId) {
  let weeklyTotalMins = 0;
  DAYS.forEach(day => {
    const dayClasses = filteredClasses.filter(c => c.day === day);
    const dayMins = dayClasses.reduce((sum, c) => sum + (timeToMinutes(c.endTime) - timeToMinutes(c.startTime)), 0);
    weeklyTotalMins += dayMins;
    const hrsEl = document.getElementById(`${dayIdPrefix}${day}`);
    if (hrsEl) {
      hrsEl.textContent = `${(dayMins / 60).toFixed(1)} hrs`;
    }
  });

  const totalEl = document.getElementById(totalId);
  if (totalEl) {
    totalEl.textContent = `${(weeklyTotalMins / 60).toFixed(1)} hrs / week`;
  }
}

// section search handler
function handleSectionSearch(query) {
  const q = (query || '').trim().toLowerCase();
  if (!q) return;

  const { activeTerm } = getActiveAcademicContext();
  const termSections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
  const match = termSections.find(s => s.code.toLowerCase().includes(q) || s.name.toLowerCase().includes(q));
  if (match) {
    currentSelectedSection = match.code;
    const secSelect = document.getElementById('sectionSelect');
    if (secSelect) secSelect.value = match.code;
    renderGrid();
  }
}

// dynamic stats & subtitles updater
function updateScheduleStats() {
  const summary = document.getElementById('generateSummary');
  if (summary && !summary.hidden && summary.dataset.termId !== String(getActiveAcademicContext().activeTerm.id)) summary.hidden = true;
  const { activeSy, activeTerm } = getActiveAcademicContext();
  const schoolTerm = getSchoolCurrentContext().activeTerm;
  const termSections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
  const totalSections = termSections.length;
  const fullyScheduledSections = termSections.filter(isSectionFullyScheduled).length;
  const totalRooms = ROOMS.length;

  const statTotal = document.getElementById('statTotalSections');
  if (statTotal) statTotal.textContent = String(totalSections);

  const statAssigned = document.getElementById('statAssignedSections');
  if (statAssigned) statAssigned.textContent = String(fullyScheduledSections);
  updatePublishStatus();

  const headerSub = document.getElementById('headerSubtitle');
  if (headerSub && document.getElementById('page-schedule')?.classList.contains('active')) {
    headerSub.textContent = `${activeTerm.termName} ${activeSy.yearCode} · ${totalSections} sections across ${totalRooms} rooms`
      + (schoolTerm && schoolTerm.id !== activeTerm.id ? ` · You're working on this term; the school's current term is ${schoolTerm.termName}` : '');
  }

  const sub1 = document.getElementById('stepSub-1');
  if (sub1) sub1.textContent = activeSy.yearCode;

  const sub2 = document.getElementById('stepSub-2');
  if (sub2) sub2.textContent = activeTerm.termName;

  const sub3 = document.getElementById('stepSub-3');
  if (sub3 && typeof CURRICULUM_SUBJECTS !== 'undefined') {
    const inc = CURRICULUM_SUBJECTS.filter(s => s.isIncluded && s.termId === activeTerm.id).length;
    sub3.textContent = `${inc} Subjects`;
  }

  const sub4 = document.getElementById('stepSub-4');
  if (sub4) sub4.textContent = `${totalSections} Sections`;
  // rooms & teachers is optional (anything left on automatic is picked when generating): how many sections have a room set
  const sub5 = document.getElementById('stepSub-5');
  if (sub5) {
    const withRoom = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id && s.homeRoom).length;
    sub5.textContent = `Optional · ${withRoom} of ${totalSections} set`;
  }
}
