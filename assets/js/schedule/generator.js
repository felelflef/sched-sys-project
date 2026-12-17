function openConfirmRegenerateModal() {
  const modal = document.getElementById('confirmRegenerateModal');
  if (modal) modal.style.display = 'flex';
}

function closeConfirmRegenerateModal() { closeModal('confirmRegenerateModal'); }

// generate button: build the term timetable around locked classes, save it (the old one is kept for undo)
async function executeGenerateBaseline() {
  closeConfirmRegenerateModal();
  const { activeTerm: termToGenerate } = getActiveAcademicContext();
  const today = localDateKey(new Date());
  if (termToGenerate.startDate && termToGenerate.startDate <= today && activeTermClasses().length > 0) {
    const started = new Date(`${termToGenerate.startDate}T00:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const ok = await askConfirm(`${termToGenerate.termName} started on ${started}, so teachers and students may already be following its timetable. Generate replaces all of its classes (locked classes stay where they are).\n\nTo change only some classes, for example when a teacher is away, open those classes and edit them instead.`,
      { title: 'Replace the timetable of a term that has started?', confirmLabel: 'Replace the Timetable', danger: true });
    if (!ok) return;
  }
  const generateBtn = document.getElementById('btnGenerate');
  if (generateBtn?.disabled) return;
  const generateBtnHtml = generateBtn ? generateBtn.innerHTML : '';
  const status = document.getElementById('generationStatus');
  const showProgress = text => {
    if (status) status.textContent = text;
    if (generateBtn) generateBtn.textContent = text;
  };
  if (generateBtn) {
    generateBtn.disabled = true;
    generateBtn.setAttribute('aria-busy', 'true');
  }
  showProgress('Preparing…');
  try {
    if (!IS_STANDALONE) {
      await flushScheduleSave();
      await loadServerState();
    }
    showProgress('Generating…');
    await new Promise(resolve => setTimeout(resolve, 50));
    const { activeSy, activeTerm } = getActiveAcademicContext();
    if (activeTerm.id !== termToGenerate.id) return;
    const dateProblem = scheduleDateProblem(activeTerm);
    if (dateProblem) { alert(dateProblem); return; }
    const expectedVersion = activeTerm.scheduleVersion;
    const sectionsToSchedule = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
    if (!sectionsToSchedule.length) {
      alert(`No academic sections found for ${activeTerm.termName} (${activeSy.yearCode}).\n\nPlease go to Step 4 (Create Sections) to create sections before generating a schedule.`);
      return;
    }

    const locked = activeTermClasses().filter(c => c.locked);
    const problem = retainedClassProblem(locked, sectionsToSchedule);
    if (problem) { alert(problem); return; }

    const previousUnassigned = UNASSIGNED_CLASSES;
    const previousReport = LAST_GENERATE_REPORT;
    let newSchedules, unassigned, report;
    try {
      newSchedules = generateBestSchedules({ seed: locked });
      unassigned = UNASSIGNED_CLASSES;
      report = LAST_GENERATE_REPORT;
    } finally {
      UNASSIGNED_CLASSES = previousUnassigned;
      LAST_GENERATE_REPORT = previousReport;
    }

    const draftProblem = generatedDraftProblem(newSchedules, activeTerm.id);
    if (draftProblem) { alert(draftProblem); return; }
    if (termSchoolLevel(activeTerm.id) === 'shs') {
      const issues = unassigned.map(item => `${item.section} ${item.code}: ${item.reason}`);
      if (!newSchedules.length) {
        alert(`No SHS classes could be placed.\n\n${issues.slice(0, 8).join('\n')}`);
        return;
      }
      if (issues.length && !(await askConfirm(`${issues.slice(0, 8).join('\n')}${issues.length > 8 ? `\n${issues.length - 8} more to review in the generated results.` : ''}`,
        { title: 'Review the SHS timetable before saving', confirmLabel: 'Save This Draft' }))) return;
      if (getActiveAcademicContext().activeTerm.id !== activeTerm.id) return;
    }

    showProgress('Saving…');
    const res = await saveTermSchedule('generate_baseline', activeTerm.id, newSchedules, { strict: true, expected_version: expectedVersion });
    if (!res.ok) return;
    const saved = !IS_STANDALONE ? await res.json().catch(() => null) : null;

    MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => c.termId && c.termId !== activeTerm.id).concat(newSchedules);
    if (getActiveAcademicContext().activeTerm.id === activeTerm.id) {
      UNASSIGNED_CLASSES = unassigned;
      LAST_GENERATE_REPORT = report;
      clearEditUndo();
      if (!sectionsToSchedule.some(s => s.code === currentSelectedSection)) currentSelectedSection = sectionsToSchedule[0].code;
      updateSectionDropdown();
      renderGrid();
      updateScheduleStats();
      refreshUnassignedBanner();
      renderGenerateSummary(saved?.load_warnings);
    }
    saveStateToStorage();
    if (!IS_STANDALONE) await loadServerState();
    alert(`Master schedule successfully generated (${newSchedules.length} classes scheduled across ${sectionsToSchedule.length} sections for ${activeTerm.termName}).`);
  } catch (e) {
    if (!e?.reported) alert("Couldn't generate or save the timetable. Please try again.");
  } finally {
    if (status) status.textContent = '';
    if (generateBtn) {
      generateBtn.disabled = false;
      generateBtn.removeAttribute('aria-busy');
      generateBtn.innerHTML = generateBtnHtml;
    }
  }
}

function jumpSummaryToGrid(mode, value) {
  if (typeof setGridMode === 'function') setGridMode(mode);
  if (mode === 'section') {
    ['programFilter', 'yearFilter'].forEach(id => { const el = document.getElementById(id); if (el) el.value = 'all'; });
    currentSelectedSection = value;
    if (typeof updateSectionDropdown === 'function') updateSectionDropdown();
  } else if (typeof gridSelection === 'object') {
    gridSelection[mode] = value;
    if (typeof updateGridPickers === 'function') updateGridPickers();
  }
  if (typeof renderGrid === 'function') renderGrid();
  document.getElementById('sectionGridBody')?.closest('.timetable-table-container')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function renderGenerateSummary(loadWarnings = null) {
  const box = document.getElementById('generateSummary');
  if (!box) return;
  const { activeSy, activeTerm } = getActiveAcademicContext();
  const classes = activeTermClasses();
  const sections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
  const short = sections.filter(s => sectionSubjectProgress(s).some(p => p.scheduledMinutes < p.requiredMinutes));
  const saturday = new Set(classes.filter(c => c.day === 'Sat').map(c => c.section));
  const loadOf = f => facultyLoadUnits(f.name) + concurrentLoadUnits(f.name, activeTerm.id);
  const teaching = FACULTY.filter(f => classes.some(c => c.instructor === f.name));
  const over = loadWarnings ?? generatedLoadWarnings(classes, activeTerm.id);
  const under = teaching
    .filter(f => loadOf(f) < facultyMinUnits(f) - 0.001)
    .sort((a, b) => loadOf(a) - loadOf(b) || a.name.localeCompare(b.name));
  const level = termSchoolLevel(activeTerm.id);
  const idleTeachers = FACULTY
    .filter(f => facultyTeachesLevel(f, level) && !teaching.includes(f))
    .sort((a, b) => (a.dept || '').localeCompare(b.dept || '') || a.name.localeCompare(b.name));
  const [minRoomHours, maxRoomHours] = ROOM_WEEK_TARGET_HOURS;
  const targetHoursLabel = minRoomHours === maxRoomHours ? `${minRoomHours}` : `${minRoomHours}–${maxRoomHours}`;
  const roomHours = {};
  const dayHours = Object.fromEntries(DAYS.map(d => [d, 0]));
  classes.forEach(c => {
    const hrs = (timeToMinutes(c.endTime) - timeToMinutes(c.startTime)) / 60;
    roomHours[c.room] = (roomHours[c.room] || 0) + hrs;
    if (dayHours[c.day] !== undefined) dayHours[c.day] += hrs;
  });
  const usedRooms = Object.keys(roomHours).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const roomsInTarget = usedRooms.filter(r => roomHours[r] >= minRoomHours - 0.001 && roomHours[r] <= maxRoomHours + 0.001);
  const roomsUnder = usedRooms
    .filter(r => roomHours[r] < minRoomHours - 0.001)
    .sort((a, b) => roomHours[b] - roomHours[a] || a.localeCompare(b, undefined, { numeric: true }));
  const roomsOver = usedRooms
    .filter(r => roomHours[r] > maxRoomHours + 0.001)
    .sort((a, b) => roomHours[b] - roomHours[a] || a.localeCompare(b, undefined, { numeric: true }));
  const freeRooms = ROOMS.length - usedRooms.length;
  const pmSectionCodes = new Set(sections.filter(s => s.shift === 'PM').map(s => s.code));
  const afterFiveMins = c => Math.max(0, timeToMinutes(c.endTime) - Math.max(timeToMinutes(c.startTime), NORMAL_DAY_END_MINUTE));
  const lateClasses = classes.filter(c => !pmSectionCodes.has(c.section) && afterFiveMins(c) > 0);
  const lateHours = lateClasses.reduce((sum, c) => sum + afterFiveMins(c) / 60, 0);
  const pmEveningHours = classes.filter(c => pmSectionCodes.has(c.section)).reduce((sum, c) => sum + afterFiveMins(c) / 60, 0);
  const okLine = text => `<li class="ok"><span aria-hidden="true">✓</span> <div>${text}</div></li>`;
  const warnCard = (title, bodyHtml = '') => `<li class="warn gs-warn-card"><div class="gs-warn-title"><span aria-hidden="true">!</span> ${title}</div>${bodyHtml}</li>`;
  const roomChip = r => `<button type="button" class="gs-chip" onclick="jumpSummaryToGrid('room', ${jsArg(r)})" title="Open ${escapeHtml(r)} timetable">${escapeHtml(r)} <strong>${formatUnits(roomHours[r])}h</strong></button>`;
  const teacherChip = (f, detail) => `<button type="button" class="gs-chip" onclick="jumpSummaryToGrid('teacher', ${jsArg(f.name)})" title="Open ${escapeHtml(f.name)} timetable">${escapeHtml(f.name)} <strong>${escapeHtml(detail)}</strong></button>`;
  const report = LAST_GENERATE_REPORT && LAST_GENERATE_REPORT.termId === activeTerm.id ? LAST_GENERATE_REPORT : null;
  LAST_GENERATE_REPORT = null;
  const reportHtml = !report ? '' : (report.tries > 1 ? okLine(`Compared ${report.tries} drafts and kept the best one`) : '')
    + report.repairs.map(text => okLine(`Moved a class: ${escapeHtml(text)}`)).join('');
  const gaps = level === 'shs' ? shsSectionGaps(classes, concurrentClasses(activeTerm.id)) : [];
  const dayPillsHtml = `<div class="gs-day-pills">${DAYS.map(d => `<span class="gs-day-pill"><span>${d}</span><strong>${formatUnits(dayHours[d])}h</strong></span>`).join('')}</div>`;

  const okItems = [
    okLine(`${classes.length} classes placed · ${sections.length - short.length} of ${sections.length} sections fully scheduled`),
    short.length === 0 ? okLine('Every required hour is on the timetable') : '',
    okLine(`Class hours by day:${dayPillsHtml}`),
    over.length === 0 ? okLine('No teacher is over their maximum load') : '',
    under.length === 0 ? okLine('Every teacher with classes reaches their minimum load') : '',
    roomsUnder.length === 0 && roomsOver.length === 0 ? okLine(`All ${usedRooms.length} rooms in use hit ${targetHoursLabel} hrs/week${freeRooms > 0 ? ` (${freeRooms} free all week)` : ''}`) : '',
    level === 'tertiary' && lateHours === 0 ? okLine('Every AM and MIDSHIFT class ends by 5:00 PM') : '',
    level === 'tertiary' && pmEveningHours > 0 ? okLine(`${formatUnits(pmEveningHours)} PM-section class hours use 5:00–7:00 PM (inside shift)`) : '',
    level === 'shs' && saturday.size === 0 ? okLine('No Saturday classes') : '',
    reportHtml
  ].filter(Boolean).join('');

  const warnItems = [
    short.length > 0 ? warnCard(`${short.length} section${short.length === 1 ? ' is' : 's are'} still missing hours`, `<div class="gs-chips">${short.map(s => `<button type="button" class="gs-chip" onclick="jumpSummaryToGrid('section', ${jsArg(s.code)})">${escapeHtml(s.code)}</button>`).join('')}</div>`) : '',
    ...over.map(w => warnCard(escapeHtml(generatedLoadMessage(w, activeTerm.id)), `<div class="gs-chips"><button type="button" class="gs-chip" onclick="jumpSummaryToGrid('teacher', ${jsArg(w.teacher)})">Open ${escapeHtml(w.teacher)}'s timetable</button></div>`)),
    ...gaps.map(g => g.teacherBreak ? '' : warnCard(escapeHtml(shsGapMessage(g)))),
    level === 'shs' && saturday.size > 0 ? warnCard(`${saturday.size} section${saturday.size === 1 ? ' has' : 's have'} Saturday classes`) : '',
    lateClasses.length > 0 ? warnCard(
      `${formatUnits(lateHours)} AM or MIDSHIFT class hour${lateHours === 1 ? '' : 's'} run after 5:00 PM (${lateClasses.length} class${lateClasses.length === 1 ? '' : 'es'})`,
      `<div class="gs-chips">${lateClasses.map(c => `<button type="button" class="gs-chip gs-chip-warn" onclick="openEditClassScheduleModal(${Number(c.id)})" title="Click to edit or move this class">${escapeHtml(c.section)} · ${escapeHtml(c.subjectCode)} (${escapeHtml(c.day)} ${escapeHtml(formatTime12(c.startTime))}–${escapeHtml(formatTime12(c.endTime))} · ${escapeHtml(c.room)} · ${escapeHtml(c.instructor)})</button>`).join('')}</div>`
    ) : '',
    under.length > 0 ? warnCard(
      `Under minimum load: ${under.length} teacher${under.length === 1 ? '' : 's'}`,
      `<details class="gs-subdetails"><summary>Show all ${under.length} teachers (${under.slice(0, 3).map(f => `${escapeHtml(f.name)} ${formatUnits(loadOf(f))}/${facultyMinUnits(f)}u`).join(', ')}${under.length > 3 ? '…' : ''})</summary><div class="gs-chips">${under.map(f => teacherChip(f, `${formatUnits(loadOf(f))}/${facultyMinUnits(f)}u`)).join('')}</div></details>`
    ) : '',
    idleTeachers.length > 0 ? warnCard(
      `${idleTeachers.length} ${level === 'shs' ? 'SHS' : 'College'} teacher${idleTeachers.length === 1 ? ' has' : 's have'} no classes this term`,
      `<details class="gs-subdetails"><summary>Show all ${idleTeachers.length} unassigned teachers</summary><div class="gs-chips">${idleTeachers.map(f => teacherChip(f, f.dept || 'No dept')).join('')}</div></details>`
    ) : '',
    roomsOver.length > 0 ? warnCard(`Over ${maxRoomHours} weekly hours (${roomsOver.length} room${roomsOver.length === 1 ? '' : 's'})`, `<div class="gs-chips">${roomsOver.map(roomChip).join('')}</div>`) : '',
    roomsUnder.length > 0 ? warnCard(
      `Rooms under ${minRoomHours} hrs/week: ${roomsUnder.length} of ${usedRooms.length} in use (${roomsInTarget.length} at ${targetHoursLabel}h${freeRooms > 0 ? `, ${freeRooms} free` : ''})`,
      `<details class="gs-subdetails"><summary>Show ${roomsUnder.length} rooms (${roomsUnder.slice(0, 4).map(r => `${escapeHtml(r)} ${formatUnits(roomHours[r])}h`).join(', ')}${roomsUnder.length > 4 ? '…' : ''})</summary><div class="gs-chips">${roomsUnder.map(roomChip).join('')}</div></details>${level === 'tertiary' && typeof roomMergeLinesHtml === 'function' ? `<ul class="generate-summary-list gs-merge-list">${roomMergeLinesHtml()}</ul>` : ''}`
    ) : ''
  ].filter(Boolean).join('');

  const toCheck = (warnItems.match(/class="warn /g) || []).length;
  box.innerHTML = `
    <div class="generate-summary-head">
      <div class="gs-head-left">
        <strong>Results for ${escapeHtml(activeTerm.termName)} ${escapeHtml(activeSy.yearCode)}</strong>
        <div class="gs-kpi-pills">
          <span class="gs-kpi-pill">${classes.length} classes</span>
          <span class="gs-kpi-pill gs-kpi-ok">${sections.length - short.length}/${sections.length} sections</span>
          <span class="gs-kpi-pill ${over.length ? 'gs-kpi-warn' : 'gs-kpi-ok'}">${over.length} over max</span>
          <span class="gs-kpi-pill ${toCheck ? 'gs-kpi-warn' : 'gs-kpi-ok'}">${toCheck ? `${toCheck} to check` : 'All clear'}</span>
        </div>
      </div>
      <button type="button" class="btn btn-outline btn-sm" onclick="document.getElementById('generateSummary').hidden = true" aria-label="Close the results">Close</button>
    </div>
    <details class="generate-summary-details" ${toCheck ? 'open' : ''} ontoggle="this.querySelector('summary').textContent = this.open ? 'Hide details' : 'Show details'">
      <summary>${toCheck ? 'Hide details' : 'Show details'}</summary>
      ${warnItems ? `<div class="gs-section-label">Things to check (click any item to inspect or fix)</div><ul class="generate-summary-list gs-warn-grid">${warnItems}</ul>` : ''}
      <div class="gs-section-label">Passed checks</div>
      <ul class="generate-summary-list gs-ok-list">${okItems}</ul>
      <div class="generate-summary-actions">
        <button type="button" class="btn btn-outline btn-sm" onclick="switchPage('reports')">Open Schedule Overview</button>
        <button type="button" class="btn btn-outline btn-sm" onclick="switchPage('viewer')">View Timetables</button>
      </div>
    </details>`;
  box.dataset.termId = String(activeTerm.id);
  box.hidden = false;
}

function generatedLoadWarnings(classes, termId) {
  return FACULTY.filter(f => classes.some(c => c.instructor === f.name)).map(f => ({
    teacher: f.name,
    assigned: facultyLoadUnits(f.name, classes) + concurrentLoadUnits(f.name, termId),
    limit: facultyMaxUnits(f)
  })).filter(warning => warning.assigned > warning.limit + 0.001);
}

function generatedLoadMessage({ teacher, assigned, limit }, termId) {
  const level = termSchoolLevel(termId);
  const mixed = concurrentClasses(termId).some(c => c.instructor === teacher && termSchoolLevel(c.termId) !== level);
  const unit = mixed ? 'weekly load' : level === 'shs' ? 'hours' : 'units';
  const over = assigned - limit;
  const fmt = over < 0.005 ? v => +Number(v || 0).toFixed(3) : over < 0.05 ? v => +Number(v || 0).toFixed(2) : formatUnits;
  return `${teacher}: ${fmt(assigned)} of ${fmt(limit)} ${unit} (${fmt(over)} over)`;
}

function shsGapMessage({ section, day, from, to, teacherBreak, betweenLocked }) {
  const time = `${formatTime12(minutesToTime(from))} to ${formatTime12(minutesToTime(to))}`;
  const reason = teacherBreak ? 'required teacher break' : `gap between classes${betweenLocked ? ' (both locked)' : ''}`;
  return `${section} on ${day}, ${time}: ${reason}`;
}

// Unassigned hours can be reviewed as a draft. A broken block cannot be saved.
function generatedDraftProblem(classes, termId) {
  const alongside = concurrentClasses(termId);
  const rest = draftBreakIssue(classes, alongside);
  if (rest || termSchoolLevel(termId) !== 'shs') return rest;
  const gap = shsSectionGaps(classes, alongside).find(g => !g.teacherBreak);
  if (!gap) return null;
  const advice = gap.betweenLocked ? 'Review the locked classes.' : 'Review teacher availability, rooms and locked classes.';
  return `${shsGapMessage(gap)}. ${advice} The current timetable was kept.`;
}

function draftBreakIssue(classes, alongside) {
  const byTeacherDay = new Map();
  for (const c of [...classes, ...alongside]) {
    const key = `${c.instructor}|${c.day}`;
    if (!byTeacherDay.has(key)) byTeacherDay.set(key, []);
    byTeacherDay.get(key).push([timeToMinutes(c.startTime), timeToMinutes(c.endTime)]);
  }
  for (const c of classes) {
    if (!teacherGetsBreakIn(byTeacherDay.get(`${c.instructor}|${c.day}`), timeToMinutes(c.startTime), timeToMinutes(c.endTime))) {
      return `${c.instructor} on ${c.day} has a teaching stretch over 6 hours without a 1-hour break. Review locked classes and overlapping terms before generating again.`;
    }
  }
  return null;
}

// A one-hour gap is justified only if the next lesson would exceed the limit
// when moved directly after the previous one, and the teacher is free to rest.
function needsTeacherPause(blocks, from, nextLength) {
  if (blocks.some(([s, e]) => s < from + BREAK_MINUTES && e > from)) return false;
  const earlier = blocks.filter(([, end]) => end <= from);
  return !teacherGetsBreakIn(earlier, from, from + nextLength);
}

function shsSectionGaps(classes, alongside = []) {
  const sections = new Map();
  const teachers = new Map();
  const add = (map, key, cls) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(cls);
  };
  for (const cls of classes) add(sections, `${cls.section}|${cls.day}`, cls);
  for (const cls of [...classes, ...alongside]) add(teachers, `${cls.instructor}|${cls.day}`, cls);
  const gaps = [];
  for (const meetings of sections.values()) {
    meetings.sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
    let left = meetings[0];
    for (const right of meetings.slice(1)) {
      const from = timeToMinutes(left.endTime);
      const to = timeToMinutes(right.startTime);
      if (to > from) {
        let teacherBreak = false;
        if (left.instructor === right.instructor && to - from === BREAK_MINUTES) {
          const blocks = teachers.get(`${right.instructor}|${right.day}`).filter(c => c !== right)
            .map(c => [timeToMinutes(c.startTime), timeToMinutes(c.endTime)]);
          teacherBreak = needsTeacherPause(blocks, from, classMinutes(right));
        }
        gaps.push({ section: right.section, day: right.day, from, to, teacherBreak, betweenLocked: left.locked && right.locked });
      }
      if (timeToMinutes(right.endTime) > from) left = right;
    }
  }
  return gaps;
}

function updateUndoButton() {
  const btn = document.getElementById('btnUndoGenerate');
  if (!btn) return;
  const { activeTerm } = getActiveAcademicContext();
  const snapshot = SCHEDULE_SNAPSHOTS.find(s => Number(s.term_id) === activeTerm.id);
  btn.style.display = snapshot ? 'inline-flex' : 'none';
  btn.title = snapshot ? `Go back to the schedule saved before the last generate (${snapshot.saved_at})` : '';
}

let undoGenerateBusy = false;
window.undoLastGenerate = async function() {
  if (undoGenerateBusy) return;
  const { activeTerm } = getActiveAcademicContext();
  if (!(await askConfirm(`The current ${activeTerm.termName} schedule will be replaced with the one saved before the last generate. You can undo this too.`, { title: 'Undo the last generate?', confirmLabel: 'Restore Schedule' }))) return;
  undoGenerateBusy = true;
  try {
    if (typeof flushScheduleSave === 'function') await flushScheduleSave();
    const res = await fetch('api/schedules.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'restore_schedule', term_id: activeTerm.id, expected_version: activeTerm.scheduleVersion })
    });
    await loadServerState();
    if (res.ok) {
      alert('The previous schedule has been restored.');
      const summary = document.getElementById('generateSummary');
      if (summary) summary.hidden = true;
    }
  } finally {
    undoGenerateBusy = false;
  }
};

let lastUnassignedSig = '';
function refreshUnassignedBanner() {
  // An immediate refresh after generation supersedes the queued grid refresh.
  clearTimeout(unassignedBannerTimer);
  const banner = document.getElementById('unassignedBanner');
  const list = document.getElementById('unassignedList');
  if (!banner || !list) return;
  const { activeTerm } = getActiveAcademicContext();
  const termClasses = activeTermClasses();
  const sections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
  const canEdit = canEditSchedule();
  const sig = `${activeTerm.id}|${canEdit}|${sections.length}|${termClasses.map(c => `${c.section}:${c.subjectCode}:${c.day}:${c.startTime}-${c.endTime}:${c.room}:${c.instructor}`).join(',')}`;
  if (sig === lastUnassignedSig) return;
  lastUnassignedSig = sig;
  const missing = sections.flatMap(section => sectionSubjectProgress(section)
    .filter(p => p.scheduledMinutes < p.requiredMinutes)
    .map(p => ({ section, ...p })));

  if (!canEdit || missing.length === 0 || termClasses.length === 0) {
    UNASSIGNED_CLASSES = [];
    banner.classList.remove('show');
    list.innerHTML = '';
    return;
  }

  generateSmartBaselineSchedules({ seed: termClasses });
  const trialReasons = UNASSIGNED_CLASSES;
  const hours = minutes => +(minutes / 60).toFixed(1);
  UNASSIGNED_CLASSES = missing.map(m => {
    const code = m.label;
    const trial = trialReasons.find(u => u.section === m.section.code && u.code === code);
    let reason;
    if (m.scheduledMinutes > 0) {
      reason = `${hours(m.scheduledMinutes)} of ${hours(m.requiredMinutes)} weekly hours scheduled. Add a class or generate again.`;
    } else if (trial) {
      reason = trial.reason;
    } else {
      reason = 'A time is now available. Add the class or generate again.';
    }
    return { section: m.section.code, code, reason, missingHours: hours(m.requiredMinutes - m.scheduledMinutes) };
  });

  list.innerHTML = UNASSIGNED_CLASSES.map(u => `
    <li>
      <strong>${escapeHtml(u.section)} · ${escapeHtml(u.code)}</strong>
      <span class="missing-hours">${u.missingHours} hr${u.missingHours === 1 ? '' : 's'} missing</span>
      <div>${escapeHtml(u.reason)}</div>
    </li>
  `).join('');
  const count = UNASSIGNED_CLASSES.length;
  document.getElementById('unassignedSummary').textContent =
    `${count} subject${count === 1 ? ' needs' : 's need'} attention`;
  applyUnassignedListOpen();
  banner.classList.add('show');
}

let unassignedListOpen = !window.matchMedia('(max-width: 800px)').matches;
function applyUnassignedListOpen() {
  const list = document.getElementById('unassignedList');
  const toggle = document.getElementById('unassignedToggle');
  if (!list || !toggle) return;
  list.hidden = !unassignedListOpen;
  toggle.textContent = unassignedListOpen ? 'Hide Details' : 'Show Details';
  toggle.setAttribute('aria-expanded', String(unassignedListOpen));
}
function toggleUnassignedList() {
  unassignedListOpen = !unassignedListOpen;
  applyUnassignedListOpen();
}

let unassignedBannerTimer = null;
function queueUnassignedBannerRefresh() {
  clearTimeout(unassignedBannerTimer);
  unassignedBannerTimer = setTimeout(refreshUnassignedBanner, 250);
}

(function keepTimetableHeadBelowControls() {
  const panel = document.getElementById('stepPanel-7');
  const controls = panel && panel.querySelector('.grid-controls');
  if (!controls || typeof ResizeObserver === 'undefined') return;
  new ResizeObserver(() => panel.style.setProperty('--timetable-head-top', `${Math.max(0, controls.offsetHeight - 14)}px`)).observe(controls);
})();

const GENERATE_RETRY_MS = 1000;
const GENERATE_REPAIR_MS = 800;
const GENERATE_MAX_TRIES = 30;
const MAX_REPEAT_TRIES = 6;
const REPAIR_MOVES_PER_CLASS = 25;
let LAST_GENERATE_REPORT = null;

function lateTimetableMinutes(classes, level) {
  const activeTermId = getActiveAcademicContext().activeTerm.id;
  const pmSections = new Set(ACADEMIC_SECTIONS.filter(s => s.shift === 'PM').map(s => `${s.termId}|${s.code}`));
  return classes.reduce((sum, c) => {
    const start = timeToMinutes(c.startTime);
    const end = timeToMinutes(c.endTime);
    const lateFrom = pmSections.has(`${c.termId || activeTermId}|${c.section}`) ? LAST_GENERATED_MINUTE : NORMAL_DAY_END_MINUTE;
    return sum + Math.max(0, end - Math.max(start, lateFrom)) + (level === 'shs' && c.day === 'Sat' ? end - start : 0);
  }, 0);
}

function seededRandom(seed) {
  let s = seed | 0;
  return () => {
    s = s + 0x6D2B79F5 | 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// Two shorter terms may each overlap the selected term without overlapping each other.
// Count the busiest concurrent week, not the sum of separate semesters.
function concurrentRoomMinutes(classes) {
  const terms = new Map(SCHOOL_TERMS.map(t => [t.id, t]));
  const events = new Map();
  for (const c of classes) {
    const term = terms.get(c.termId);
    if (!term) continue;
    if (!events.has(c.room)) events.set(c.room, []);
    const minutes = classMinutes(c);
    events.get(c.room).push([term.startDate, minutes], [term.endDate, -minutes]);
  }
  const peak = new Map();
  for (const [room, changes] of events) {
    // Start events precede end events on the same date (inclusive term dates).
    changes.sort(([a, x], [b, y]) => a.localeCompare(b) || y - x);
    let total = 0, highest = 0;
    for (const [, delta] of changes) {
      total += delta;
      highest = Math.max(highest, total);
    }
    peak.set(room, highest);
  }
  return peak;
}

// Reuse fixed inputs while trying different task orders and room choices.
function generateBestSchedules({ seed = [], preferred = [] } = {}) {
  const { activeTerm } = getActiveAcademicContext();
  const level = termSchoolLevel(activeTerm.id);
  const alongside = concurrentClasses(activeTerm.id);
  // Only static inputs are shared between attempts. Each attempt has its own bookings.
  const sections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
  const prepared = {
    sections, tasks: buildSchedulingTasks(activeTerm.id, sections),
    availability: new Map(), otherLoad: new Map(), alongside, otherRooms: concurrentRoomMinutes(alongside)
  };
  const measure = (classes, packRooms) => {
    const gaps = level === 'shs' ? shsSectionGaps(classes, alongside) : [];
    const usage = new Map();
    const sectionDays = new Set();
    for (const c of classes) {
      usage.set(c.room, (usage.get(c.room) || 0) + classMinutes(c));
      if (level === 'shs') sectionDays.add(c.section + '|' + c.day);
    }
    const [minHours, maxHours] = ROOM_WEEK_TARGET_HOURS;
    let roomOver = 0, roomUnder = 0;
    for (const [room, minutes] of usage) {
      const booked = prepared.otherRooms.get(room) || 0;
      // Only penalize excess added by this draft.
      roomOver += Math.max(0, minutes - Math.max(0, maxHours * 60 - booked));
      roomUnder += Math.max(0, minHours * 60 - booked - minutes);
    }
    return {
      classes, packRooms, unassigned: UNASSIGNED_CLASSES,
      missing: UNASSIGNED_CLASSES.reduce((sum, item) => sum + item.minutes, 0),
      gapMinutes: gaps.reduce((sum, g) => sum + (g.teacherBreak ? 0 : g.to - g.from), 0),
      overload: generatedLoadWarnings(classes, activeTerm.id).reduce((sum, row) => sum + row.assigned - row.limit, 0),
      roomOver, roomUnder, rooms: usage.size, days: sectionDays.size, late: lateTimetableMinutes(classes, level)
    };
  };
  // A gap-free timetable is a prerequisite. Among valid drafts, fill required hours first.
  const compare = (a, b) => Number(!!a.gapMinutes) - Number(!!b.gapMinutes)
    || a.missing - b.missing || a.gapMinutes - b.gapMinutes || a.overload - b.overload
    || a.roomOver - b.roomOver || a.days - b.days || a.rooms - b.rooms
    || a.roomUnder - b.roomUnder || a.late - b.late;
  const runOnce = options => {
    // A repair supplies its own retained classes, including the original locks.
    const classes = generateSmartBaselineSchedules({ seed, prepared, ...options });
    return measure(classes, options.packRooms);
  };

  let best = runOnce({ packRooms: true, seed: [...seed, ...preferred] });
  let tries = 1;
  // A shuffle can change IDs and insertion order without changing a single booking.
  const seen = new Set();
  let repeats = 0;
  const consider = run => {
    tries++;
    const key = run.classes.map(c => JSON.stringify([c.section, c.subjectCode, c.day,
      c.startTime, c.endTime, c.room, c.instructor])).sort().join('\n');
    repeats = seen.has(key) ? repeats + 1 : 0;
    seen.add(key);
    if (compare(run, best) < 0) best = run;
  };
  if (preferred.length) consider(runOnce({ packRooms: true }));
  if (best.missing || best.gapMinutes || best.overload || best.roomOver) consider(runOnce({ packRooms: false }));
  const retryUntil = performance.now() + GENERATE_RETRY_MS;
  const canRetry = () => repeats < MAX_REPEAT_TRIES && tries < GENERATE_MAX_TRIES && performance.now() < retryUntil;
  const needsRetry = () => best.missing || best.gapMinutes || best.overload || best.roomOver || best.late;
  for (let shuffle = 1; canRetry() && needsRetry(); shuffle++) {
    consider(runOnce({ packRooms: true, shuffle }));
    if ((best.missing || best.gapMinutes) && canRetry()) consider(runOnce({ packRooms: false, shuffle }));
  }

  // Repairs reuse the same task definitions and fixed availability as the initial runs.
  const replan = (rest, first) => runOnce({ seed: rest, packRooms: best.packRooms, first: [first] });
  const repairs = repairUnplacedClasses(best, seed, activeTerm, replan, compare);
  if (level === 'shs' && best.gapMinutes) repairShsSectionGaps(best, seed, activeTerm, alongside, replan, compare, repairs);
  const kept = new Set(seed);
  const usedIds = new Set([...MASTER_SCHEDULE_DATA, ...seed].map(c => c.id));
  let nextId = 101;
  for (const cls of best.classes) {
    if (kept.has(cls)) continue;
    while (usedIds.has(`SCH-${nextId}`)) nextId++;
    cls.id = `SCH-${nextId++}`;
  }
  UNASSIGNED_CLASSES = best.unassigned;
  LAST_GENERATE_REPORT = { termId: activeTerm.id, tries, repairs };
  return best.classes;
}

// for each class still missing, move one blocking class group and place both again
function repairUnplacedClasses(best, seed, activeTerm, replan, compare) {
  const repairs = [];
  const kept = new Set(seed);
  const until = performance.now() + GENERATE_REPAIR_MS;
  const partOf = c => {
    const sec = ACADEMIC_SECTIONS.find(s => s.code === c.section && s.termId === activeTerm.id);
    const subj = sec && curriculumSubjectFor(sec, c.subjectCode, activeTerm.id);
    return subj ? classPart(c, subj, sec.program) : 'lec';
  };
  const meetingsText = group => `${group.map(c => c.day).join('/')} ${formatTime12(group[0].startTime)}`;

  for (const missing of best.unassigned.slice()) {
    if (performance.now() >= until) break;
    if (!best.unassigned.some(u => u.section === missing.section && u.code === missing.code)) continue;
    const qualified = new Set(FACULTY.filter(f => isFacultyQualified(f, (missing.subjectCode || '').toUpperCase())).map(f => f.name));
    const groups = new Map();
    best.classes.forEach(c => {
      if (kept.has(c) || !(c.section === missing.section || qualified.has(c.instructor))) return;
      const key = `${c.section}|${c.subjectCode}|${partOf(c)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    });
    const candidates = [...groups.values()]
      .sort((a, b) => (b[0].section === missing.section) - (a[0].section === missing.section))
      .slice(0, REPAIR_MOVES_PER_CLASS);
    for (const group of candidates) {
      if (performance.now() >= until) break;
      const moved = new Set(group);
      const rest = best.classes.filter(c => !moved.has(c));
      const candidate = replan(rest, missing);
      if (candidate.missing >= best.missing || compare(candidate, best) >= 0) continue;
      if (candidate.unassigned.some(item => item.section === missing.section
        && item.subjectCode === missing.subjectCode && item.part === missing.part)) continue;
      const restSet = new Set(rest);
      const movedTo = candidate.classes.filter(c => !restSet.has(c) && c.section === group[0].section
        && c.subjectCode === group[0].subjectCode && partOf(c) === partOf(group[0]));
      if (!movedTo.length) continue;
      repairs.push(`${missing.section} ${missing.code} now fits: ${group[0].section} ${group[0].subjectCode} (${group[0].instructor}) moved from ${meetingsText(group)}`
        + ` to ${meetingsText(movedTo)}`);
      Object.assign(best, candidate);
      break;
    }
  }
  return repairs;
}

function repairShsSectionGaps(best, seed, activeTerm, alongside, replan, compare, repairs) {
  const until = performance.now() + GENERATE_REPAIR_MS;
  const kept = new Set(seed);
  for (const gap of shsSectionGaps(best.classes, alongside).filter(g => !g.teacherBreak)) {
    if (performance.now() >= until || !best.gapMinutes) break;
    const movable = best.classes.filter(c => c.section === gap.section && !kept.has(c));
    const nearGap = movable.filter(c => c.day === gap.day && (timeToMinutes(c.endTime) === gap.from || timeToMinutes(c.startTime) === gap.to));
    const fillers = movable.filter(c => c.day !== gap.day && classMinutes(c) === gap.to - gap.from);
    for (const cls of [...nearGap, ...fillers].slice(0, REPAIR_MOVES_PER_CLASS)) {
      if (performance.now() >= until) break;
      const section = ACADEMIC_SECTIONS.find(s => s.termId === activeTerm.id && s.code === cls.section);
      const subject = section && curriculumSubjectFor(section, cls.subjectCode, activeTerm.id);
      if (!subject) continue;
      const part = classPart(cls, subject, section.program);
      const rest = best.classes.filter(c => c !== cls);
      const candidate = replan(rest, { section: cls.section, subjectCode: cls.subjectCode, part });
      if (candidate.missing <= best.missing && candidate.gapMinutes < best.gapMinutes && compare(candidate, best) < 0) {
        Object.assign(best, candidate);
        repairs.push(`${cls.section} ${cls.subjectCode}: reduced gaps in the section's timetable`);
        break;
      }
    }
  }
}

// A run starts with locked or retained meetings. Each new placement updates
// the calendar before the next subject is considered.
function generateSmartBaselineSchedules({ seed = [], packRooms = true, shuffle = 0, first = [], prepared = null } = {}) {
  UNASSIGNED_CLASSES = [];
  const schedules = [...seed];
  const { activeTerm } = getActiveAcademicContext();
  const sections = prepared?.sections || ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
  const calendar = createPlacementCalendar(activeTerm.id, seed, prepared);
  const tasks = prepared?.tasks || buildSchedulingTasks(activeTerm.id, sections);
  const random = shuffle ? seededRandom(shuffle) : null;
  const ordered = tasks.map((task, index) => ({
    task, tie: random ? random() : index,
    priority: first.some(f => f.section === task.sec.code && f.subjectCode === task.subj.code && f.part === task.part) ? 0 : 1
  })).sort((a, b) => a.priority - b.priority || a.task.rank - b.task.rank
    || a.task.rooms.length - b.task.rooms.length || a.tie - b.tie);
  const roomsForTask = planGenerationRooms(activeTerm.id, sections, tasks, calendar, packRooms);
  let nextId = 101;

  for (const { task } of ordered) {
    const { sec, subj, part, partMinutes } = task;
    const kept = seed.filter(c => c.section === sec.code && String(c.subjectCode || '').toUpperCase() === String(subj.code || '').toUpperCase()
      && classPart(c, subj, sec.program) === part);
    const remaining = partMinutes - kept.reduce((sum, c) => sum + classMinutes(c), 0);
    if (remaining <= 0) continue;

    const subjectMinutes = subjectWeeklyMinutes(subj);
    const subjectLoad = subjectLoadUnits(subj, activeTerm.id);
    const partUnits = subjectLoad * remaining / (subjectMinutes || remaining);
    const teachers = rankGenerationTeachers(task, schedules, calendar, partUnits);
    const rooms = roomsForTask(task, remaining);
    const isCollege = task.sectionLevel !== 'shs';
    const lengths = isCollege ? splitIntoPairMeetings(remaining) : splitIntoMeetings(remaining);
    const alternate = !packRooms || shuffle > 0;
    const days = generationDayPlans(task, lengths.length, shuffle, alternate);
    const search = isCollege
      ? collegePlacementSearch(sec, calendar, rooms, days, lengths, packRooms)
      : shsPlacementSearch(sec, calendar, rooms, days, lengths, kept, alternate);
    const placement = tryTeacherLoads(teachers, search, rooms.length);
    if (!placement) {
      const code = subjectPartLabel(subj, part);
      const reason = explainUnplacedTask(task, teachers, remaining, code);
      UNASSIGNED_CLASSES.push({ section: sec.code, code, reason, subjectCode: subj.code, part, minutes: remaining });
      continue;
    }

    const { meetings, roomObj, teacherObj } = placement;
    meetings.forEach((meeting, i) => {
      const units = Math.round((subj.units || 3) * lengths[i] / subjectMinutes * 100) / 100;
      const placedClass = {
        id: 'SCH-' + nextId++, termId: activeTerm.id,
        section: sec.code, program: sec.program, year: String(sec.year),
        subjectCode: subj.code, subjectTitle: subj.name, type: subj.type, units,
        room: roomObj.code, instructor: teacherObj.name,
        day: meeting.day, startTime: meeting.start, endTime: meeting.end
      };
      schedules.push(placedClass);
      calendar.track(placedClass, subjectLoad * lengths[i] / (subjectMinutes || remaining), true);
    });
  }
  return schedules;
}

// The calendar is local to a single attempt. Classes in concurrent terms
// occupy teachers and rooms, but do not consume this term's section slots.
function createPlacementCalendar(termId, seed, prepared = null) {
  const otherTermClasses = prepared?.alongside || concurrentClasses(termId);
  const otherTermUnits = prepared?.otherLoad || new Map();
  function otherUnits(name) {
    if (!otherTermUnits.has(name)) otherTermUnits.set(name, concurrentLoadUnits(name, termId));
    return otherTermUnits.get(name);
  }
  const busy = new Map();
  const busyKey = (kind, day, key) => `${kind}|${day}|${key}`;
  const addBusy = (kind, day, key, start, end, instructor) => {
    const k = busyKey(kind, day, key);
    if (!busy.has(k)) busy.set(k, []);
    busy.get(k).push([start, end, instructor]);
  };
  const isBusy = (kind, day, key, start, end) => (busy.get(busyKey(kind, day, key)) || []).some(([s, e]) => start < e && end > s);
  const loadUnits = new Map();
  const roomMinutes = new Map(prepared?.otherRooms ?? concurrentRoomMinutes(otherTermClasses));
  const sectionRoomUses = new Map();
  const teacherDayMinutes = new Map();
  function track(c, units, ownTerm) {
    const start = timeToMinutes(c.startTime);
    const end = timeToMinutes(c.endTime);
    addBusy('room', c.day, c.room, start, end);
    addBusy('teacher', c.day, c.instructor, start, end);
    const dayKey = `${c.termId || termId}|${c.instructor}|${c.day}`;
    teacherDayMinutes.set(dayKey, (teacherDayMinutes.get(dayKey) || 0) + end - start);
    if (!ownTerm) return;
    roomMinutes.set(c.room, (roomMinutes.get(c.room) || 0) + end - start);
    addBusy('section', c.day, c.section, start, end, c.instructor);
    loadUnits.set(c.instructor, (loadUnits.get(c.instructor) || 0) + units);
    sectionRoomUses.set(`${c.section}|${c.room}`, (sectionRoomUses.get(`${c.section}|${c.room}`) || 0) + 1);
  }
  seed.forEach(c => track(c, classUnits(c), true));
  otherTermClasses.forEach(c => track(c, 0, false));

  const alongsideTermIds = concurrentTermIds(termId);
  function healthyTeacherDay(teacherName, day, start, end) {
    const minutesIn = id => teacherDayMinutes.get(`${id}|${teacherName}|${day}`) || 0;
    const otherTerms = Math.max(0, ...alongsideTermIds.map(minutesIn));
    return isHealthyTeacherDay(busy.get(busyKey('teacher', day, teacherName)) || [], start, end, minutesIn(termId) + otherTerms);
  }
  function teacherGetsBreak(teacherName, day, start, end) {
    const key = busyKey('teacher', day, teacherName);
    return teacherGetsBreakIn(busy.get(key) || [], start, end);
  }

  function requiredPause(name, meeting) {
    const { before, after } = meeting.pause;
    const blocks = busy.get(busyKey('teacher', meeting.day, name)) || [];
    if (before && before[2] === name && needsTeacherPause(blocks, before[1], meeting.to - meeting.from)) return true;
    return after && after[2] === name
      && needsTeacherPause([...blocks, [meeting.from, meeting.to]], meeting.to, after[1] - after[0]);
  }

  function roomGap(room, day, start, end) {
    const blocks = busy.get(busyKey('room', day, room)) || [];
    if (blocks.length === 0) return 60;
    return Math.min(...blocks.map(([s, e]) => e <= start ? start - e : s >= end ? s - end : 0));
  }
  const sectionBlocks = (section, day) => busy.get(busyKey('section', day, section)) || [];

  // Only availability is fixed. Recheck clashes and breaks as the timetable fills.
  const availability = prepared?.availability || new Map();
  function canTeach(teacher, meeting, room, section, healthyOnly) {
    const { day, start, end, from, to } = meeting;
    if (isBusy('room', day, room, from, to) || isBusy('teacher', day, teacher.name, from, to)
      || isBusy('section', day, section, from, to)) return false;

    const key = teacher.name + '|' + day + '|' + from + '|' + to;
    if (!availability.has(key)) availability.set(key, !facultyAvailabilityProblem(teacher.name, day, start, end));
    return availability.get(key) && teacherGetsBreak(teacher.name, day, from, to)
      && (!healthyOnly || healthyTeacherDay(teacher.name, day, from, to));
  }

  return { track, isBusy, canTeach, requiredPause, sectionBlocks, roomGap, loadUnits, otherUnits, roomMinutes, sectionRoomUses };
}

function hasLimitedTeachingHours(teacher) {
  return teacher.status === 'Part-time' && teacher.availableDays?.length > 0 && teacher.availableShifts?.length > 0;
}

function suitableGenerationRooms(sec, subj, part) {
  let rooms;
  if (part === 'lab') {
    rooms = ROOMS.filter(r => isLabRoomFor(r, sec.program, ROOMS, subj?.code || ''));
  } else if (subj.type === 'pe') {
    rooms = ROOMS.filter(r => r.code === 'LR-103' || r.type === 'Lecture');
  } else {
    rooms = ROOMS.filter(r => r.type === 'Lecture' && r.cap >= sec.studentCount);
  }
  return rooms.filter(r => !roomFitProblem(r, subj, sec));
}

// Resolve static choices once. Preserve the original section order for ties
// and for rotating College meeting days between sections.
function buildSchedulingTasks(termId, sections) {
  const tasks = [];
  const byCode = new Map();
  sections.forEach((sec, sectionIndex) => {
    const subjects = CURRICULUM_SUBJECTS.filter(s => s.isIncluded !== false && s.termId === termId
      && s.program === sec.program && Number(s.year) === Number(sec.year));
    subjects.forEach((subj, subjIdx) => {
      const code = (subj.code || '').toUpperCase();
      if (!byCode.has(code)) {
        const qualified = FACULTY.filter(f => isFacultyQualified(f, code));
        const partTimers = qualified.filter(f => f.status === 'Part-time');
        const rank = partTimers.some(hasLimitedTeachingHours) ? 0 : partTimers.length ? 1 : 2;
        byCode.set(code, { qualified, rank });
      }
      const { qualified, rank } = byCode.get(code);
      for (const { part, minutes } of subjectParts(subj)) {
        const rooms = suitableGenerationRooms(sec, subj, part);
        tasks.push({
          sec, subj, subjIdx, sectionIndex, sectionLevel: termSchoolLevel(sec.termId),
          part, partMinutes: minutes, qualified, rank, rooms,
          roomGroup: rooms.map(r => r.code).sort().join('|')
        });
      }
    });
  });
  return tasks;
}

// Reserve enough rooms for College demand, and fall back to other suitable
// rooms only after searching the preferred rooms.
function planGenerationRooms(termId, sectionsToSchedule, workItems, calendar, packRooms) {
  const { roomMinutes, sectionRoomUses } = calendar;
  const budgetRooms = {};
  if (termSchoolLevel(termId) === 'tertiary') {
    const groupNeed = {};
    for (const { roomGroup, rooms, partMinutes } of workItems) {
      const group = groupNeed[roomGroup] ??= { rooms, minutes: 0 };
      group.minutes += partMinutes;
    }
    Object.entries(groupNeed).forEach(([key, { rooms, minutes }]) => {
      const count = Math.max(1, Math.ceil(minutes / (ROOM_WEEK_TARGET_HOURS[1] * 60)));
      const order = rooms.slice().sort((a, b) => (roomMinutes.get(b.code) || 0) - (roomMinutes.get(a.code) || 0)
        || a.code.localeCompare(b.code, undefined, { numeric: true }));
      budgetRooms[key] = new Set(order.slice(0, count).map(r => r.code));
    });
  }

  const sectionNeed = {};
  workItems.forEach(({ sec, part, partMinutes }) => {
    const need = sectionNeed[sec.code] ??= { lec: 0, lab: 0 };
    need[part === 'lab' ? 'lab' : 'lec'] += partMinutes;
  });

  const autoHomeRooms = {};
  function homeRoomFor(sec, candidateRooms, part, balance = false) {
    const chosen = candidateRooms.find(r => r.code === sec.homeRoom);
    if (chosen) return chosen;
    const mine = autoHomeRooms[sec.code] ??= {};
    for (const type of new Set(candidateRooms.map(r => r.type))) {
      const earlier = candidateRooms.find(r => r.code === mine[type]);
      if (earlier) return earlier;
    }
    const kind = part === 'lab' ? 'lab' : 'lec';
    const usedBySection = code => sectionRoomUses.get(`${sec.code}|${code}`) || 0;
    const homeSections = code => sectionsToSchedule.filter(s => s.code !== sec.code
      && (s.homeRoom === code || Object.values(autoHomeRooms[s.code] || {}).includes(code)));
    const shiftHours = shift => { const [from, to] = SHIFT_WINDOWS[shift] || SHIFT_WINDOWS.AM; return [from, Math.min(to, LAST_GENERATED_MINUTE)]; };
    const [myFrom, myTo] = shiftHours(sec.shift || 'AM');
    const weekDays = termSchoolLevel(sec.termId) === 'shs' ? 5 : 6;
    const usableMinutes = 0.85 * (myTo - myFrom) * weekDays;
    const myNeed = (sectionNeed[sec.code] || {})[kind] || 0;
    const neededByOthers = code => homeSections(code).reduce((sum, s) => {
      const [from, to] = shiftHours(s.shift || 'AM');
      const overlap = Math.max(0, Math.min(to, myTo) - Math.max(from, myFrom));
      return sum + ((sectionNeed[s.code] || {})[kind] || 0) * overlap / Math.max(1, to - from);
    }, 0);
    const spare = code => usableMinutes - neededByOthers(code) - myNeed;
    function compareRooms(a, b) {
      const reuse = usedBySection(b.code) - usedBySection(a.code);
      if (reuse) return reuse;
      if (!packRooms) return homeSections(a.code).length - homeSections(b.code).length
        || (roomMinutes.get(a.code) || 0) - (roomMinutes.get(b.code) || 0);
      if (balance) return a.cap - b.cap || spare(b.code) - spare(a.code);
      const left = spare(a.code), right = spare(b.code);
      return (right >= 0) - (left >= 0) || a.cap - b.cap || (left >= 0 ? left - right : right - left);
    }
    const pick = candidateRooms.slice().sort(compareRooms)[0];
    if (pick) mine[pick.type] = pick.code;
    return pick || null;
  }

  return function roomsForTask({ sec, rooms: candidateRooms, part, roomGroup }, remaining) {
    const budget = budgetRooms[roomGroup];
    const inBudget = budget ? candidateRooms.filter(r => budget.has(r.code)) : candidateRooms;
    const homeRoom = homeRoomFor(sec, inBudget, part, !!budget);
    const busiestFirst = rooms => packRooms
      ? rooms.slice().sort((a, b) => a.cap - b.cap || (roomMinutes.get(b.code) || 0) - (roomMinutes.get(a.code) || 0))
      : rooms;
    const leastUsedFirst = rooms => rooms.slice().sort((a, b) => a.cap - b.cap || (roomMinutes.get(a.code) || 0) - (roomMinutes.get(b.code) || 0));
    const budgetOrder = budget && packRooms ? leastUsedFirst : busiestFirst;
    const ordered = budgetOrder(inBudget);
    const extras = busiestFirst(candidateRooms.filter(r => budget && !budget.has(r.code)));
    const preferred = homeRoom ? [homeRoom, ...ordered.filter(r => r !== homeRoom)] : ordered;
    // Search all rooms below the weekly ceiling, including spare rooms, before exceeding it.
    const used = room => roomMinutes.get(room.code) || 0;
    const fits = room => used(room) + remaining <= ROOM_WEEK_TARGET_HOURS[1] * 60;
    const within = preferred.filter(fits);
    const reserve = extras.filter(fits);
    const overflow = [...preferred, ...extras].filter(r => !fits(r)).sort((a, b) => used(a) - used(b));
    const groups = [];
    if (within.length || reserve.length) {
      const lists = [];
      if (homeRoom && within[0] === homeRoom) lists.push([within.shift()]);
      if (within.length) lists.push(within);
      if (reserve.length) lists.push(reserve);
      groups.push(lists);
    }
    if (overflow.length) groups.push(overflow.map(r => [r]));
    return groups;
  };
}

function rankGenerationTeachers(task, schedules, calendar, partUnits) {
  const { sec, subj, sectionLevel, qualified } = task;
  const { loadUnits, otherUnits } = calendar;
  const targetSubjCode = (subj.code || '').toUpperCase();
  const candidateTeachers = qualified.filter(f => facultyTeachesLevel(f, sectionLevel));
  const usedUnits = t => (loadUnits.get(t.name) || 0) + otherUnits(t.name);
  const statusRank = t => hasLimitedTeachingHours(t) ? 0 : t.status === 'Part-time' ? 1 : 2;
  const belowMinimum = t => usedUnits(t) < facultyMinUnits(t);
  const loadBand = t => Math.floor(usedUnits(t) / 3);
  const otherPartTeacher = (schedules.find(c => c.section === sec.code && String(c.subjectCode || '').toUpperCase() === targetSubjCode) || {}).instructor;
  const keepsTeacher = t => t.name === otherPartTeacher ? 0 : 1;
  const chosenTeacher = sectionChosenTeacher(sec, targetSubjCode);
  const usesChoice = !!chosenTeacher && candidateTeachers.includes(chosenTeacher);
  const overloadOf = t => usedUnits(t) + partUnits - facultyMaxUnits(t);
  const teachersToTry = (usesChoice ? [chosenTeacher] : candidateTeachers.slice())
    .sort((a, b) => keepsTeacher(a) - keepsTeacher(b) || statusRank(a) - statusRank(b)
      || loadBand(a) - loadBand(b) || (b.seasoned ? 1 : 0) - (a.seasoned ? 1 : 0) || usedUnits(a) - usedUnits(b));
  return { teachersToTry, usesChoice, chosenTeacher, belowMinimum, overloadOf };
}

// Only exceed the load limit if no eligible teacher fits within it.
// Try the smallest excess first and retain the existing tie order.
function tryTeacherLoads({ teachersToTry, belowMinimum, overloadOf }, search, tierCount) {
  const withinLimit = teachersToTry.filter(t => overloadOf(t) <= 0.001);
  const below = withinLimit.filter(belowMinimum);
  const others = withinLimit.filter(t => !belowMinimum(t));
  // Try both groups in rooms within 60 hours before allowing room overflow.
  for (let tier = 0; tier < tierCount; tier++) {
    for (const group of [below, others]) {
      if (!group.length) continue;
      const placement = search(group, tier);
      if (placement) return placement;
    }
  }
  const overLimit = teachersToTry.filter(t => overloadOf(t) > 0.001).sort((a, b) => overloadOf(a) - overloadOf(b));
  for (const teacher of overLimit) {
    for (let tier = 0; tier < tierCount; tier++) {
      const placement = search([teacher], tier);
      if (placement) return placement;
    }
  }
  return null;
}

function generationDayPlans({ sectionLevel, subjIdx, sectionIndex }, count, shuffle, alternate) {
  const pairs = [['Mon', 'Thu'], ['Tue', 'Fri'], ['Wed', 'Sat']];
  const rotate = (list, offset) => list.map((_, i) => list[(i + offset) % list.length]);
  if (sectionLevel !== 'shs') {
    const turn = subjIdx + sectionIndex + shuffle;
    if (count === 1) return rotate(DAYS, turn).map(day => [day]);
    if (count === 2) return rotate(pairs, turn);
    return dayCombinations(DAYS, count);
  }

  // Prefer weekdays for SHS. Keep Saturday available for difficult placements.
  const triples = [['Mon', 'Wed', 'Fri'], ['Tue', 'Thu', 'Fri'], ['Mon', 'Wed', 'Thu'], ['Tue', 'Wed', 'Fri'], ['Mon', 'Tue', 'Thu']];
  const plans = count === 1 ? [['Wed'], ['Sat'], ['Fri'], ['Thu'], ['Tue'], ['Mon']]
    : count === 2 ? [pairs[subjIdx % 2], pairs[(subjIdx + 1) % 2], pairs[2]]
    : rotate(triples, subjIdx);
  if (count > 3) return dayCombinations(DAYS, count);
  if (count > 1) {
    const seen = new Set(plans.map(days => days.join()));
    plans.push(...dayCombinations(DAYS, count).filter(days => !seen.has(days.join())));
  }
  // Stagger equal choices so sections do not all compete for the same weekdays.
  const offset = alternate ? sectionIndex + shuffle : 0;
  return rotate(plans, offset).sort((a, b) => a.includes('Sat') - b.includes('Sat'));
}

// Keep minute values for comparisons and convert to clock strings once per slot.
function generationMeeting(day, from, to) {
  return { day, from, to, start: minutesToTime(from), end: minutesToTime(to) };
}

function shsPlacementSearch(sec, calendar, roomChoices, dayPlans, lengths, keptMeetings, alternate) {
  const roomGroups = roomChoices.map(lists => lists.flat());
  const [open, close] = SHIFT_WINDOWS[sec.shift] || SHIFT_WINDOWS.AM;
  const slots = new Map();
  function slotsForDay(day, length) {
    const key = day + '|' + length;
    if (slots.has(key)) return slots.get(key);
    const blocks = calendar.sectionBlocks(sec.code, day);
    const booked = blocks.reduce((minutes, [s, e]) => minutes + e - s, 0);
    const starts = new Set();
    if (!blocks.length) {
      for (let start = open; start + length <= close; start += 30) starts.add(start);
    }
    for (const [start, end] of blocks) {
      // Exact boundaries also support locked classes ending off the half-hour grid.
      starts.add(end);
      starts.add(start - length);
      starts.add(end + BREAK_MINUTES);
      starts.add(start - length - BREAK_MINUTES);
    }
    const options = [];
    for (const from of starts) {
      const to = from + length;
      if (from < open || to > close || calendar.isBusy('section', day, sec.code, from, to)) continue;
      const left = blocks.find(b => b[1] === from);
      const right = blocks.find(b => b[0] === to);
      const meeting = generationMeeting(day, from, to);
      // Close a hole between two blocks first, then extend a block, then open a day.
      let rank = 3;
      if (left || right) {
        const inside = blocks.some(b => b[1] <= from) && blocks.some(b => b[0] >= to);
        rank = inside ? 0 : 1;
      } else if (blocks.length) {
        const before = blocks.find(b => b[1] + BREAK_MINUTES === from);
        const after = blocks.find(b => b[0] - BREAK_MINUTES === to);
        if (!before && !after) continue;
        meeting.pause = { before, after };
        rank = 2;
      }
      // Start paired lessons early. On retries and for single lessons, fill the
      // busiest day first, breaking ties by how early the lesson can start.
      const time = from - open;
      const timingCost = alternate || lengths.length === 1 ? time / (close - open) - booked : time;
      meeting.score = rank * 1440 + timingCost;
      options.push(meeting);
    }
    options.sort((a, b) => a.score - b.score);
    slots.set(key, options);
    return options;
  }

  const keptDays = new Set(keptMeetings.map(c => c.day));
  const plans = [];
  for (const days of dayPlans) {
    if (days.some(day => keptDays.has(day))) continue;
    const choices = days.map((day, i) => slotsForDay(day, lengths[i]));
    if (choices.some(options => !options.length)) continue;
    const minimum = choices.reduce((total, options) => total + options[0].score, 0);
    plans.push({ choices, minimum, saturday: days.includes('Sat') });
  }
  plans.sort((a, b) => a.saturday - b.saturday || a.minimum - b.minimum);

  // The calendar is unchanged until this subject has a complete placement.
  const cache = new Map();
  function pick(options, teacher, room) {
    if (!cache.has(options)) cache.set(options, new Map());
    const picked = cache.get(options);
    const key = room + '|' + teacher.name;
    if (!picked.has(key)) {
      picked.set(key, options.find(m => (!m.pause || calendar.requiredPause(teacher.name, m))
        && calendar.canTeach(teacher, m, room, sec.code, false)));
    }
    return picked.get(key);
  }

  return function findBlockPlacement(teachers, tier) {
    const rooms = roomGroups[tier];
    let best = null;
    for (const { choices, saturday, minimum } of plans) {
      if (best && (saturday > best.saturday || minimum >= best.score)) break;
      for (const teacherObj of teachers) {
        for (const roomObj of rooms) {
          const meetings = choices.map(options => pick(options, teacherObj, roomObj.code));
          if (meetings.some(m => !m)) continue;
          const score = meetings.reduce((sum, m) => sum + m.score, 0);
          if (!best || score < best.score) best = { meetings, roomObj, teacherObj, score, saturday };
          if (score === minimum) return best;
        }
      }
    }
    return best;
  };
}

// Preferred starts by shift and meeting length, all in minutes from midnight.
// These run before the half-hour alternatives. PM uses the reverse order.
const COLLEGE_PREFERRED_STARTS = {
  AM: { 90: [420, 510, 600, 630, 690], 120: [450, 480, 540, 600], 150: [510] },
  MIDSHIFT: { 90: [600, 690, 780, 870, 840], 120: [630, 720, 810, 840] },
  PM: { 90: [1050, 960, 1020, 870, 780], 120: [1020, 960, 930, 900, 870] }
};

function collegePlacementSearch(sec, calendar, roomChoices, dayPlans, lengths, packRooms) {
  const shift = sec.shift || 'AM';
  const [shiftFrom, shiftTo] = SHIFT_WINDOWS[shift] || SHIFT_WINDOWS.AM;
  const dayEnds = shift === 'PM' ? [LAST_GENERATED_MINUTE] : [NORMAL_DAY_END_MINUTE, LAST_GENERATED_MINUTE];
  const starts = new Set(COLLEGE_PREFERRED_STARTS[shift]?.[lengths[0]] || []);
  const lastStart = Math.min(shiftTo, LAST_GENERATED_MINUTE) - lengths[0];
  const fallbacks = [];
  for (let from = shiftFrom; from <= lastStart; from += 30) {
    if (!starts.has(from)) fallbacks.push(from);
  }
  if (shift === 'PM') fallbacks.reverse();
  const orderedStarts = [...starts, ...fallbacks];

  // The same meetings are considered for several room and teacher lists.
  const plans = dayPlans.map(days => orderedStarts.map(from =>
    days.map((day, i) => generationMeeting(day, from, from + lengths[i]))));

  function bestForDays(options, teachers, rooms, dayEnd, healthyOnly) {
    let best = null;
    for (const meetings of options) {
      if (meetings.some(m => m.from < shiftFrom || m.to > Math.min(dayEnd, shiftTo))) continue;
      for (const roomObj of rooms) {
        const gap = packRooms ? meetings.reduce((sum, m) => sum + calendar.roomGap(roomObj.code, m.day, m.from, m.to), 0) : 0;
        if (best && gap >= best.gap) continue;
        const teacherObj = teachers.find(t => meetings.every(m => calendar.canTeach(t, m, roomObj.code, sec.code, healthyOnly)));
        if (!teacherObj) continue;
        best = { gap, meetings, roomObj, teacherObj };
        if (gap === 0) return best;
      }
    }
    return best;
  }

  return function findPairedPlacement(teachers, tier) {
    const lists = roomChoices[tier];
    for (const dayEnd of dayEnds) {
      for (const healthyOnly of [true, false]) {
        for (const rooms of lists) {
          for (const options of plans) {
            const best = bestForDays(options, teachers, rooms, dayEnd, healthyOnly);
            if (best) return best;
          }
        }
      }
    }
    return null;
  };
}

function explainUnplacedTask(task, teachers, weeklyMinutes, partLabel) {
  const { sec, subj, sectionLevel, qualified, rooms, part } = task;
  const { teachersToTry, chosenTeacher, usesChoice } = teachers;
  const names = list => list.map(t => t.name).join(', ');
  const isShs = sectionLevel === 'shs';
  const hours = weeklyMinutes / 60;

  if (!qualified.length) {
    const area = subjectArea(subj.code);
    return area
      ? `No faculty member has an FCC certificate covering ${area}, the subject area of ${subj.code}. Give a teacher one in Faculty Profiles.`
      : `${subj.code} isn't in the Subject Catalog, so no FCC certificate covers it. Add it to the catalog with its subject area.`;
  }
  if (!teachersToTry.length) {
    const one = qualified.length === 1;
    return `No ${isShs ? 'SHS' : 'college'} teacher has an FCC certificate covering ${subj.code}. `
      + `${names(qualified)} ${one ? 'teaches' : 'teach'} only ${isShs ? 'college' : 'SHS'}: `
      + `set ${one ? 'their' : "one's"} teaching level to ${isShs ? 'SHS' : 'Tertiary'} or Mixed in Faculty Profiles.`;
  }
  if (!rooms.length) {
    return `There is no suitable ${part === 'lab' ? 'lab' : 'room'} for ${partLabel}. Add a room of the right type in Room Information.`;
  }
  if (usesChoice) {
    return `${chosenTeacher.name}, chosen for ${partLabel} in Rooms & Teachers, has no free ${hours}-hour weekly time `
      + `that fits ${sec.code} and a suitable room. Choose another instructor or Automatic.`;
  }
  const blockHint = isShs ? ' Keep SHS classes together except for required breaks.' : '';
  if (teachersToTry.every(hasLimitedTeachingHours)) {
    return `Could not place ${hours} weekly hours. Check part-time availability for ${names(teachersToTry)}.${blockHint}`;
  }

  const shift = sec.shift || 'AM';
  const [from, to] = SHIFT_WINDOWS[shift] || SHIFT_WINDOWS.AM;
  const clock = minutes => formatTime12(minutesToTime(minutes));
  const windowText = `${shift === 'MIDSHIFT' ? 'midshift' : shift} shift (${clock(from)} to ${clock(Math.min(to, LAST_GENERATED_MINUTE))})`;
  return `Cannot fit ${hours} weekly hours in the ${windowText}. `
    + `Check rooms, teacher availability (${names(teachersToTry)}) and the 1-hour break after 6 hours.${blockHint}`;
}
