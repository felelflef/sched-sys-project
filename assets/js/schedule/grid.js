function timetableYear(c) {
  const termId = c.termId ?? getActiveAcademicContext().activeTerm.id;
  if (termSchoolLevel(termId) === 'shs') return 0;
  const year = ACADEMIC_SECTIONS.find(s => s.termId === termId && s.code === c.section)?.year ?? c.year;
  return /^[1-4]$/.test(String(year)) ? Number(year) : 0;
}

function applyTimetableColors(body) {
  body.closest('.timetable-sheet-card').classList.toggle('by-academic-year', activeSchoolLevel() === 'tertiary');
}

function updateSectionDropdown() {
  const prog = document.getElementById('programFilter')?.value || 'all';
  const yr = document.getElementById('yearFilter')?.value || 'all';
  const secSelect = document.getElementById('sectionSelect');
  if (!secSelect) return;

  const { activeTerm } = getActiveAcademicContext();
  const bookedCodes = new Set(activeTermClasses().map(c => c.section));
  let list = ACADEMIC_SECTIONS.filter(s => (!activeTerm || s.termId === activeTerm.id) && (isSectionIncluded(s) || bookedCodes.has(s.code)));
  if (prog !== 'all') list = list.filter(s => s.program === prog);
  if (yr !== 'all') list = list.filter(s => String(s.year) === yr);

  const attention = document.getElementById('gridAttention')?.checked;
  if (attention) list = list.filter(sec => sectionReview(sec).state !== 'Complete');
  const matches = builderSearchMatcher('sectionSearchInput');
  if (matches) list = list.filter(sec => matches(sec.code, sec.name, sec.program));
  if (list.length === 0) {
    const filtered = attention || matches || prog !== 'all' || yr !== 'all';
    secSelect.innerHTML = filtered
      ? '<option value="">No matching sections. Clear filters.</option>'
      : '<option value="">No sections for this term</option>';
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

let gridMode = 'section';
const gridSelection = { room: '', teacher: '' };
const GRID_MODE_LABELS = { section: 'Section', room: 'Room', teacher: 'Teacher' };

function gridModeClasses() {
  if (gridMode === 'section') return activeTermClasses().filter(c => c.section === currentSelectedSection);
  const selected = gridSelection[gridMode];
  return activeTermClasses().filter(c => gridMode === 'room' ? c.room === selected : c.instructor === selected);
}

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

function setSheetSubtitle(text, activeTerm, activeSy) {
  const el = document.getElementById('sheetProgramYear');
  el.textContent = text;
  el.dataset.term = `${activeTerm.termName} ${activeSy.yearCode}`;
}

function renderSectionUnscheduledBar(secMeta = null, filteredClasses = []) {
  const bar = document.getElementById('sectionUnscheduledBar');
  if (!bar) return;
  if (gridMode !== 'section' || !canEditSchedule() || !secMeta) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  const missing = sectionSubjectProgress(secMeta, filteredClasses).filter(p => p.scheduledMinutes < p.requiredMinutes);
  if (!missing.length) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  const totalLeft = formatUnits(missing.reduce((sum, p) => sum + (p.requiredMinutes - p.scheduledMinutes), 0) / 60);
  bar.hidden = false;
  bar.innerHTML = `<span class="section-unscheduled-title">Still to schedule (${totalLeft}h left):</span>`
    + missing.map(p => {
      const left = formatUnits((p.requiredMinutes - p.scheduledMinutes) / 60);
      return `<button type="button" class="slot-pick-chip" data-code="${escapeHtml(p.subject.code)}" data-part="${escapeHtml(p.part)}" onclick="openUnscheduledSubjectSlot(this.dataset.code, this.dataset.part)" title="Schedule ${escapeHtml(p.subject.code)} — ${escapeHtml(p.subject.name)} (${left}h remaining)">${escapeHtml(p.label)} <span class="slot-pick-hrs">${left}h</span></button>`;
    }).join('')
    + '<span class="section-unscheduled-sub">Click a subject to pre-fill an open slot</span>';
}

window.openUnscheduledSubjectSlot = function(code, part) {
  if (!canEditSchedule() || !currentSelectedSection) return;
  const { activeTerm } = getActiveAcademicContext();
  const sec = ACADEMIC_SECTIONS.find(s => s.termId === activeTerm.id && s.code === currentSelectedSection);
  if (!sec) return;
  const prog = sectionSubjectProgress(sec).find(p => p.subject.code.toUpperCase() === String(code || '').toUpperCase() && (!part || p.part === part));
  if (!prog || prog.scheduledMinutes >= prog.requiredMinutes) return;

  const remaining = prog.requiredMinutes - prog.scheduledMinutes;
  const isCollege = termSchoolLevel(activeTerm.id) !== 'shs';
  const plan = missingMeetingPlan(sec, prog);
  if (plan.problem) return alert(plan.problem, 'warning');
  const { meetings } = plan;
  const best = typeof recommendPlacements === 'function'
    ? recommendPlacements({ sec, subj: prog.subject, part: prog.part, ...plan, limit: 1 })[0]
    : null;

  if (best) {
    openManualSlotModal(best.days[0], minutesToTime(best.start), {
      section: sec.code,
      subjectCode: prog.subject.code,
      part: prog.part,
      durationMin: best.meetings[0],
      room: best.room,
      instructor: best.teacher,
      paired: isCollege && best.days.length === 2 && !best.split
    });
    return;
  }

  const duration = Math.max(30, meetings[0] || remaining);
  const [shiftFrom, shiftTo] = SHIFT_WINDOWS[sec.shift || 'AM'] || SHIFT_WINDOWS.AM;
  const secClasses = activeTermClasses().filter(c => c.section === sec.code);
  let fallbackDay = plan.onlyDays?.[0] || 'Mon';
  let fallbackStart = shiftFrom;
  outer: for (const d of plan.onlyDays || DAYS) {
    for (let s = shiftFrom; s + duration <= shiftTo; s += 30) {
      const clash = secClasses.some(c => c.day === d && s < timeToMinutes(c.endTime) && (s + duration) > timeToMinutes(c.startTime));
      if (!clash) {
        fallbackDay = d;
        fallbackStart = s;
        break outer;
      }
    }
  }
  openManualSlotModal(fallbackDay, minutesToTime(fallbackStart), {
    section: sec.code,
    subjectCode: prog.subject.code,
    part: prog.part,
    durationMin: duration, instructor: plan.onlyTeacher, room: plan.onlyRoom
  });
};

function renderRoomOrTeacherGrid(tbody) {
  renderSectionUnscheduledBar();
  const { activeSy, activeTerm } = getActiveAcademicContext();
  const options = viewerOptions(activeTerm, gridMode === 'room' ? [] : activeTermClasses(),
    gridMode, { includeHistorical: false });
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
    const details = viewerSheetDetails(selected, classes, activeTerm, '', 'room');
    setSheetSubtitle('Room timetable · selected term', activeTerm, activeSy);
    details.stats
      .forEach(([label, value], i) => setSheetStat(i, label, value));
  } else {
    const fac = FACULTY.find(f => f.name === selected);
    const load = fac ? facultyLoadUnits(fac.name) + concurrentLoadUnits(fac.name, activeTerm.id) : 0;
    setSheetSubtitle('Teacher timetable', activeTerm, activeSy);
    [['Teaching Load', fac ? `${formatUnits(load)} of ${facultyMinUnits(fac)}–${facultyMaxUnits(fac)} units` : '—'], ['Weekly Teaching', `${weeklyHours.toFixed(1)} hrs`], ['Department', (fac && fac.dept) || '—']]
      .forEach(([label, value], i) => setSheetStat(i, label, value));
  }
  tbody.innerHTML = timetableRowsHtml(classes, !canEditSchedule());
  renderTimetableHours(classes, 'hrs-', 'weeklyTotalHours', gridMode === 'room');
  if (typeof updateQuickLockButton === 'function') updateQuickLockButton();
}
function setSheetStat(index, label, value) {
  const labels = ['sheetStatLabel1', 'sheetStatLabel2', 'sheetStatLabel3'];
  const values = ['sheetTotalUnits', 'sheetStudentsCount', 'sheetAdviser'];
  document.getElementById(labels[index]).textContent = label;
  document.getElementById(values[index]).textContent = value;
}

function renderGrid() {
  const tbody = document.getElementById('sectionGridBody');
  if (!tbody) return;
  queueMicrotask(() => updateTimetableNav(false));
  applyTimetableColors(tbody);
  applyScheduleRole();
  queueUnassignedBannerRefresh();
  if (!canEditSchedule() && ACTIVE_SCHEDULE_STEP !== 7) {
    goToScheduleStep(7);
    return;
  }
  if (gridMode !== 'section') return renderRoomOrTeacherGrid(tbody);

  const { activeSy, activeTerm } = getActiveAcademicContext();
  let filteredClasses = [];

  {
    if (!currentSelectedSection) {
      renderSectionUnscheduledBar();
      setSheetSubtitle('', activeTerm, activeSy);
      document.getElementById('sheetSectionTitle').textContent = 'No Section Selected';
      document.getElementById('sheetStatLabel1').textContent = 'Total Units';
      document.getElementById('sheetTotalUnits').textContent = '0';
      document.getElementById('sheetStatLabel2').textContent = '# of Students';
      document.getElementById('sheetStudentsCount').textContent = '0';
      document.getElementById('sheetStatLabel3').textContent = 'Adviser';
      document.getElementById('sheetAdviser').textContent = '—';
      if (ACADEMIC_SECTIONS.some(s => s.termId === activeTerm.id)) {
        tbody.innerHTML = '<tr><td colspan="7">No matching sections. Clear filters to see the full list.</td></tr>';
        renderTimetableHours([], 'hrs-', 'weeklyTotalHours');
        if (typeof updateQuickLockButton === 'function') updateQuickLockButton();
        return;
      }
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:48px 16px; color:var(--text-secondary);"><div style="font-size:1.143rem; font-weight:700; color:var(--text-primary); margin-bottom:8px;">No Sections Configured for ${escapeHtml(activeTerm.termName)} ${escapeHtml(activeSy.yearCode)}</div><div>Please go to <strong>Step 4 (Sections)</strong> to add or generate sections for this academic period.</div></td></tr>`;
      if (typeof updateQuickLockButton === 'function') updateQuickLockButton();
      return;
    }
    if (canEditSchedule() && isScheduleInitialized) {
      try { localStorage.setItem(schedulePreference('section'),currentSelectedSection); } catch {}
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
    renderSectionUnscheduledBar(secMeta, filteredClasses);
  }
  tbody.innerHTML = timetableRowsHtml(filteredClasses, !canEditSchedule());
  renderTimetableHours(filteredClasses, 'hrs-', 'weeklyTotalHours');
  if (typeof updateQuickLockButton === 'function') updateQuickLockButton();
}

function classPartTag(item) {
  const sec = ACADEMIC_SECTIONS.find(s => s.code === item.section && (!item.termId || s.termId === item.termId));
  const subj = sec && curriculumSubjectFor(sec, item.subjectCode, sec.termId);
  if (!subj || subjectParts(subj).length < 2) return '';
  return classPart(item, subj, sec.program) === 'lab' ? ' · Laboratory' : ' · Lecture';
}

function classBlockHtml(item, mode = gridMode) {
  const title = item.subjectTitle?.trim();
  const code = item.subjectCode?.trim();
  const subjectLabel = title || code || 'Untitled subject';
  const section = item.section || 'No section';
  const room = item.room || 'Room pending';
  const teacher = item.instructor || 'Teacher pending';
  return `<div class="class-block-details">
    <strong class="class-subject">${escapeHtml(subjectLabel)}</strong>
    <strong class="class-room">${escapeHtml(mode === 'section' ? room : section)}</strong>
    <span class="class-professor">${escapeHtml(mode === 'teacher' ? room : teacher)}</span>
  </div>`;
}

function timetableRowsHtml(filteredClasses, readOnly = false, mode = gridMode) {
  const viewedTermId = getActiveAcademicContext().activeTerm.id;
  let minMinutes = CLASS_DAY_START;
  let maxMinutes = CLASS_DAY_END;

  if (filteredClasses.length > 0) {
    let earliest = 24 * 60;
    let latest = 0;
    filteredClasses.forEach(c => {
      const s = timeToMinutes(c.startTime);
      const e = timeToMinutes(c.endTime);
      if (s < earliest) earliest = s;
      if (e > latest) latest = e;
    });

    minMinutes = Math.max(CLASS_DAY_START, Math.floor((earliest - 30) / 30) * 30);
    maxMinutes = Math.min(CLASS_DAY_END, Math.ceil((latest + 30) / 30) * 30);
  }

  const slots = [];
  for (let m = minMinutes; m < maxMinutes; m += 30) {
    slots.push(m);
  }

  const gridMatrix = {};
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
      for (let s = sMin + 30; s < eMin; s += 30) {
        gridMatrix[c.day][s] = { type: 'consumed' };
      }
    }
  });

  function checkClassConflict(classItem) {
    const booked = findDoubleBooking(classItem);
    if (booked) return { room: 'Room double-booked', faculty: 'Faculty double-booked', section: 'Section double-booked' }[booked.clash];
    const overlappingTerm = overlappingTermClash(classItem);
    if (overlappingTerm) return overlappingTerm;

    const qualConflict = checkFacultySubjectConflict(classItem.instructor, classItem.subjectCode, classItem.section);
    if (qualConflict) return qualConflict;
    return facultyAvailabilityProblem(classItem.instructor, classItem.day, classItem.startTime, classItem.endTime);
  }

  const typeLabels = { lecture: 'Lecture', lab: 'Lab', pe: 'PE', special: 'Special' };

  let rowsHtml = '';
  slots.forEach(slotMin => {
    const timeStr = minutesToTime(slotMin);
    const onHour = slotMin % 60 === 0;
    rowsHtml += `<tr class="${onHour ? 'slot-hour' : 'slot-half'}">`;
    rowsHtml += `<td class="time-col-cell">${onHour ? formatTime12(timeStr) : `<span class="time-half-label">${formatTime12(timeStr)}</span>`}</td>`;

    DAYS.forEach(day => {
      const cell = gridMatrix[day][slotMin];

      if (cell && cell.type === 'consumed') {
        return;
      }

      if (cell && cell.type === 'class') {
        const item = cell.classItem;
        const cellReadOnly = readOnly || (item.termId && item.termId !== viewedTermId);
        const conflictReason = cellReadOnly ? null : checkClassConflict(item);
        const conflictClass = conflictReason ? 'has-conflict' : '';
        const itemType = (item.type || 'lecture').toLowerCase();
        const roomKind = roomKindOf(item.room);
        const kindTag = ['pe', 'special'].includes(itemType) ? typeLabels[itemType] : ROOM_KIND_SHORT[roomKind];
        const description = [
          item.section, item.subjectTitle, item.subjectCode, kindTag, item.day,
          `${formatTime12(item.startTime)} - ${formatTime12(item.endTime)}`, item.room, item.instructor
        ].filter(Boolean).join(', ');
        const badges = [
          !readOnly && item.locked ? '<span class="class-lock-badge" title="Generate keeps this class in place">Locked</span>' : '',
          conflictReason ? `<span class="class-conflict-badge" title="${escapeHtml(conflictReason)}">Clash: ${escapeHtml(conflictReason)}</span>` : ''
        ].join('');

        rowsHtml += `
          <td class="class-block-cell type-${escapeHtml(itemType)} room-${roomKind} ${conflictClass}" data-academic-year="${timetableYear(item)}"
              rowspan="${cell.rowspan}"
              ${cellReadOnly ? '' : `draggable="true" data-class-id="${escapeHtml(item.id)}"
              ondragstart="handleClassDragStart(event, '${item.id}')"
              ondragend="clearDropTargets()"
              ondragover="handleClassDragOver(event, '${item.id}')"
              ondragleave="handleSlotDragLeave(event)"
              ondrop="handleClassDrop(event, '${item.id}')"
              onclick="showClassDetails('${item.id}')"
              tabindex="0" role="button"
              aria-label="${escapeHtml(description)}. Press Enter for details."`}
              title="${escapeHtml(description)}">
            <div class="class-cell-inner">
              ${classBlockHtml(item, mode)}
              ${badges ? `<div class="class-status">${badges}</div>` : ''}
              ${cellReadOnly ? '' : `<button class="cell-quick-edit-btn" onclick="event.stopPropagation(); openEditClassScheduleModal('${item.id}')" title="Edit subject or time" aria-label="Edit ${escapeHtml(item.subjectCode)}">Edit</button>`}
            </div>
          </td>
        `;
      } else if (readOnly) {
        rowsHtml += `<td class="empty-cell"></td>`;
      } else {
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

function roomUsageSuffix(minutes, weekly = false) {
  // The operating window defines utilization. The weekly load cap is a separate constraint.
  const hours = weekly ? ROOM_WEEKLY_HOURS : ROOM_WINDOW_HOURS;
  return ' (' + Math.round(minutes / (60 * hours) * 100) + '%)';
}

function renderTimetableHours(filteredClasses, dayIdPrefix, totalId, room = false) {
  let weeklyTotalMins = 0;
  DAYS.forEach(day => {
    const dayClasses = filteredClasses.filter(c => c.day === day);
    const dayMins = dayClasses.reduce((sum, c) => sum + (timeToMinutes(c.endTime) - timeToMinutes(c.startTime)), 0);
    weeklyTotalMins += dayMins;
    const hrsEl = document.getElementById(`${dayIdPrefix}${day}`);
    if (hrsEl) {
      hrsEl.textContent = `${(dayMins / 60).toFixed(1)} hrs` + (room ? roomUsageSuffix(dayMins) : '');
    }
  });

  const totalEl = document.getElementById(totalId);
  if (totalEl) {
    totalEl.textContent = room
      ? `This term · ${(weeklyTotalMins / 60).toFixed(1)} / ${ROOM_WEEKLY_HOURS} hrs${roomUsageSuffix(weeklyTotalMins, true)}`
      : `${(weeklyTotalMins / 60).toFixed(1)} hrs / week`;
  }
}

function handleSectionSearch() {
  updateSectionDropdown();
  renderGrid();
}

function updateScheduleStats(fullyScheduledSections = null) {
  const summary = document.getElementById('generateSummary');
  const { activeSy, activeTerm } = getActiveAcademicContext();
  if (summary && !summary.hidden) {
    if (summary.dataset.termId !== String(activeTerm.id)) summary.hidden = true;
    else if (fullyScheduledSections === null && !LAST_GENERATE_REPORT) fullyScheduledSections = renderGenerateSummary();
  }
  const schoolTerm = getSchoolCurrentContext().currentTerms.find(t => schoolLevelOfTerm(t) === schoolLevelOfTerm(activeTerm));
  const allTermSections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
  const termSections = allTermSections.filter(isSectionIncluded);
  const totalSections = termSections.length;
  if (fullyScheduledSections == null) {
    const bySection = classesBySection(activeTermClasses());
    fullyScheduledSections = termSections.filter(s => isSectionFullyScheduled(s, bySection.get(s.code) || [])).length;
  }
  const totalRooms = includedRoomsForTerm(activeTerm.id).length;

  const statTotal = document.getElementById('statTotalSections');
  if (statTotal) statTotal.textContent = String(totalSections);

  const statAssigned = document.getElementById('statAssignedSections');
  if (statAssigned) statAssigned.textContent = String(fullyScheduledSections);
  updatePublishStatus();

  const work = document.getElementById('workSemester');
  if (work) work.textContent = 'Working on ' + activeSy.yearCode + ' · ' + activeTerm.termName + ' · ' + (schoolLevelOfTerm(activeTerm) === 'shs' ? 'SHS' : 'College');
  const current = document.getElementById('currentSemesterLink');
  if (current) current.hidden = !schoolTerm || schoolTerm.id === activeTerm.id;
  const headerSub = document.getElementById('headerSubtitle');
  if (headerSub && document.getElementById('page-schedule')?.classList.contains('active')) {
    headerSub.textContent = `${activeTerm.termName} ${activeSy.yearCode} · ${totalSections} sections across ${totalRooms} rooms`
      + (schoolTerm && schoolTerm.id !== activeTerm.id ? ` · Current ${schoolLevelOfTerm(activeTerm) === 'shs' ? 'SHS' : 'College'} term: ${termLabelFor(schoolTerm.id)}` : '');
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
  if (sub4) sub4.textContent = allTermSections.length > totalSections ? `${totalSections}/${allTermSections.length} Sections` : `${totalSections} Sections`;
  const sub5 = document.getElementById('stepSub-5');
  if (sub5) {
    const withRoom = termSections.filter(s => s.homeRoom).length;
    sub5.textContent = `Optional · ${withRoom} of ${totalSections} set`;
  }
}
