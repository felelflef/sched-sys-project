// Schedule generation UI: confirm modal, progress, summary banner, and undo.

const LAST_UNASSIGNED_REASONS = new Map();

function openConfirmRegenerateModal() {
  const { activeTerm } = getActiveAcademicContext();
  const secEl = document.getElementById('confirmGenerateSectionsText');
  if (secEl && activeTerm) {
    const allSecs = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
    const activeSecs = allSecs.filter(isSectionIncluded);
    const excludedSecs = allSecs.filter(s => !isSectionIncluded(s));
    if (!excludedSecs.length) {
      secEl.innerHTML = `<strong>Sections:</strong> Scheduling all ${allSecs.length} section${allSecs.length === 1 ? '' : 's'}.`;
    } else {
      const preview = excludedSecs.slice(0, 4).map(s => escapeHtml(s.code)).join(', ') + (excludedSecs.length > 4 ? ` +${excludedSecs.length - 4} more` : '');
      secEl.innerHTML = `<strong>Sections:</strong> Scheduling ${activeSecs.length} of ${allSecs.length} (${excludedSecs.length} excluded: ${preview}).`;
    }
  }
  const noteEl = document.getElementById('confirmGenerateRoomsText');
  if (noteEl && activeTerm) {
    const active = includedRoomsForTerm(activeTerm.id);
    const excluded = ROOMS.filter(r => !isRoomIncludedForTerm(r, activeTerm.id));
    if (!excluded.length) {
      noteEl.innerHTML = `<strong>Rooms:</strong> Using all ${ROOMS.length} campus rooms.`;
    } else {
      const preview = excluded.slice(0, 4).map(r => escapeHtml(r.code)).join(', ') + (excluded.length > 4 ? ` +${excluded.length - 4} more` : '');
      noteEl.innerHTML = `<strong>Rooms:</strong> Using ${active.length} of ${ROOMS.length} (${excluded.length} excluded: ${preview}).`;
    }
  }
  const facEl = document.getElementById('confirmGenerateFacultyText');
  if (facEl && activeTerm) {
    const level = termSchoolLevel(activeTerm.id);
    const levelFac = FACULTY.filter(f => facultyTeachesLevel(f, level));
    const activeFac = includedFacultyForTerm(activeTerm.id, level);
    const excludedFac = levelFac.filter(f => !isFacultyIncludedForTerm(f, activeTerm.id));
    if (!excludedFac.length) {
      facEl.innerHTML = `<strong>Teachers:</strong> Using all ${levelFac.length} teacher${levelFac.length === 1 ? '' : 's'}.`;
    } else {
      const preview = excludedFac.slice(0, 3).map(f => escapeHtml(f.name)).join(', ') + (excludedFac.length > 3 ? ` +${excludedFac.length - 3} more` : '');
      facEl.innerHTML = `<strong>Teachers:</strong> Using ${activeFac.length} of ${levelFac.length} (${excludedFac.length} excluded: ${preview}).`;
    }
  }
  const modal = document.getElementById('confirmRegenerateModal');
  if (modal) modal.style.display = 'flex';
}

function closeConfirmRegenerateModal() { closeModal('confirmRegenerateModal'); }

// Existing SHS meetings are fixed for this run only. Keep the user's lock flags.
function generationSeed(termId) {
  const preserve = termSchoolLevel(termId) === 'shs';
  return activeTermClasses().filter(c => preserve || c.locked).map(c => ({ ...c }));
}

async function executeGenerateBaseline() {
  closeConfirmRegenerateModal();
  const owner = CURRENT_USER;
  const { activeTerm: termToGenerate } = getActiveAcademicContext();
  const today = localDateKey(new Date());
  if (termSchoolLevel(termToGenerate.id) !== 'shs' && termToGenerate.startDate && termToGenerate.startDate <= today && activeTermClasses().length > 0) {
    const started = new Date(`${termToGenerate.startDate}T00:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const ok = await askConfirm(`${termToGenerate.termName} started on ${started}. Teachers and students may already be following its timetable. Generating will replace unlocked classes (you can revert with Undo Generate).`,
      { title: 'Generate for a term that has started?', confirmLabel: 'Generate Schedule' });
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
    if (typeof flushScheduleSave === 'function') await flushScheduleSave();
    if (typeof loadServerState === 'function' && await loadServerState() === false) return alert("Could not refresh the timetable. Check your connection before generating.");
    showProgress('Generating…');
    await new Promise(resolve => setTimeout(resolve, 50));
    const { activeSy, activeTerm } = getActiveAcademicContext();
    if (activeTerm.id !== termToGenerate.id) return;
    const dateProblem = scheduleDateProblem(activeTerm);
    if (dateProblem) { alert(dateProblem); return; }
    const expectedVersion = activeTerm.scheduleVersion;
    const sectionsToSchedule = includedSectionsForTerm(activeTerm.id);
    if (!sectionsToSchedule.length) {
      const hasAny = ACADEMIC_SECTIONS.some(s => s.termId === activeTerm.id);
      alert(hasAny
        ? `All sections are unchecked for ${activeTerm.termName} (${activeSy.yearCode}).\n\nGo to Step 4 (Sections) and check at least one section to schedule.`
        : `No academic sections found for ${activeTerm.termName} (${activeSy.yearCode}).\n\nPlease go to Step 4 (Sections) to create sections before generating a schedule.`);
      return;
    }

    const locked = generationSeed(activeTerm.id);
    const problem = retainedClassProblem(locked, sectionsToSchedule, localGenerationWindows(activeTerm.id));
    if (problem) { alert(problem); return; }
    const lockedOver = generatedLoadWarnings(locked, activeTerm.id);
    if (lockedOver.length) {
      alert(lockedOver.map(w => generatedLoadMessage(w, activeTerm.id)).join('\n') + '\nReview locked classes and overlapping terms before generating.');
      return;
    }
    const tasks = buildSchedulingTasks(activeTerm.id, sectionsToSchedule);
    const blockers = new Set();
    const covered = new Set(tasks.map(t => t.sec.code));
    for (const sec of sectionsToSchedule) {
      if (!covered.has(sec.code)) blockers.add(sec.code + ' has no included subjects. Review its curriculum.');
    }
    for (const { sec, subj, part, qualified, sectionLevel, rooms } of tasks) {
      const label = sec.code + ' ' + subjectPartLabel(subj, part);
      const chosen = sectionChosenTeacher(sec, subj.code);
      if (!chosen && sec.subjectTeachers?.[subj.code.toUpperCase()]) blockers.add(label + ' has an unavailable assigned teacher.');
      if (!rooms.length) blockers.add(label + ' needs a compatible room.');
      if (!qualified.some(f => (!chosen || f === chosen) && facultyTeachesLevel(f, sectionLevel)))
        blockers.add(label + ' needs a qualified teacher with a complete profile for this level.');
      if (sectionLevel === 'tertiary') {
        const retained = locked.filter(c => c.section === sec.code && c.subjectCode === subj.code && classPart(c, subj, sec.program) === part);
        const pair = collegeMeetingRule(subj, part, retained);
        if (pair?.problem) blockers.add(label + ' — ' + pair.problem);
        if (pair?.instructor && !qualified.some(f => f.name === pair.instructor && (!chosen || f === chosen)
            && facultyTeachesLevel(f, sectionLevel))) {
          blockers.add(label + ' — Review the locked class and assigned teacher before pairing.');
        }
      }
    }
    if (blockers.size) {
      alert([...blockers].slice(0, 10).join('\n') + '\n' + blockers.size + ' setup issues. The current timetable was kept.');
      return;
    }

    const previousUnassigned = UNASSIGNED_CLASSES;
    const previousReport = LAST_GENERATE_REPORT;
    let newSchedules, unassigned, report;
    try {
      newSchedules = withLocalGenerationWindows(activeTerm.id, () =>
        generateBestSchedules({ seed: locked, tasks, retryMissing: true }));
      unassigned = UNASSIGNED_CLASSES;
      report = LAST_GENERATE_REPORT;
    } finally {
      UNASSIGNED_CLASSES = previousUnassigned;
      LAST_GENERATE_REPORT = previousReport;
    }

    if (termSchoolLevel(activeTerm.id) === 'tertiary' && newSchedules.length === locked.length) {
      const reasons = unassigned.slice(0, 8).map(item => item.section + ' ' + item.code + ': ' + item.reason);
      alert(['No new College classes could be placed. The current timetable was kept.', ...reasons].join('\n'));
      return;
    }
    const draftProblem = report.verification.problem;
    if (draftProblem) { alert(draftProblem); return; }
    if (Math.abs(report.verification.missingHours*60 - unassigned.reduce((n,u)=>n+u.minutes,0)) > 0.001) {
      alert('The curriculum and draft disagree on missing hours. The current timetable was kept.');
      return;
    }

    if (!newSchedules.length) { alert('No classes could be placed. The current timetable was kept.'); return; }
    if (getActiveAcademicContext().activeTerm.id !== activeTerm.id) return;

    const latest = getActiveAcademicContext().activeTerm;
    if (owner !== CURRENT_USER || !canEditSchedule() || latest.id !== activeTerm.id || latest.scheduleVersion !== expectedVersion) {
      return alert('The semester or session changed while generating. Generate again before saving.');
    }
    showProgress('Saving…');
    const res = await saveTermSchedule('generate_baseline', activeTerm.id, newSchedules, { strict: true, expected_version: expectedVersion });
    if (!res.ok) return;
    const saved = await res.json().catch(() => null);

    MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => c.termId && c.termId !== activeTerm.id).concat(newSchedules);
    for (const key of [...LAST_UNASSIGNED_REASONS.keys()]) {
      if (key.startsWith(`${activeTerm.id}|`)) LAST_UNASSIGNED_REASONS.delete(key);
    }
    for (const u of unassigned) {
      if (u.reason) LAST_UNASSIGNED_REASONS.set(`${activeTerm.id}|${u.section}|${u.subjectCode}|${u.part}`, u.reason);
    }
    if (getActiveAcademicContext().activeTerm.id === activeTerm.id) {
      UNASSIGNED_CLASSES = unassigned;
      LAST_GENERATE_REPORT = report;
      clearEditUndo();
      if (!sectionsToSchedule.some(s => s.code === currentSelectedSection)) currentSelectedSection = sectionsToSchedule[0].code;
      if (document.getElementById('gridAttention')?.checked && sectionsToSchedule.every(sec=>sectionReview(sec).state==='Complete')) {
        document.getElementById('gridAttention').checked=false;
      }
      updateSectionDropdown();
      renderGrid();
      updateScheduleStats();
      refreshUnassignedBanner();
      renderGenerateSummary(saved?.load_warnings);
    }
    if (typeof loadServerState === 'function') await loadServerState();
  } catch (e) {
    if (!e?.reported) alert("Couldn't generate or save the timetable. Please try again.", 'error');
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
  if (mode === 'section') {
    const section = sectionByTermCode(getActiveAcademicContext().activeTerm.id, value);
    if (!section) return;
    for (const [id, expected] of [['programFilter', section.program], ['yearFilter', section.year]]) {
      const filter = document.getElementById(id);
      if (filter && filter.value !== String(expected)) filter.value = 'all';
    }
    document.getElementById('gridAttention').checked = false;
    document.getElementById('sectionSearchInput').value = '';
    currentSelectedSection = value;
    updateSectionDropdown();
  } else {
    gridSelection[mode] = value;
  }
  setGridMode(mode);
  document.getElementById('sectionGridBody')?.closest('.timetable-table-container')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function renderGenerateSummary(loadWarnings = null) {
  const box = document.getElementById('generateSummary');
  if (!box) return;
  const { activeSy, activeTerm } = getActiveAcademicContext();
  const classes = activeTermClasses();
  const sections = includedSectionsForTerm(activeTerm.id);
  const short = [];
  const loadOf = f => facultyLoadUnits(f.name) + concurrentLoadUnits(f.name, activeTerm.id);
  const teaching = FACULTY.filter(f => classes.some(c => c.instructor === f.name));
  const over = loadWarnings ?? generatedLoadWarnings(classes, activeTerm.id);
  const level = termSchoolLevel(activeTerm.id);
  const includedFac = includedFacultyForTerm(activeTerm.id, level);
  const under = FACULTY.filter(f => teaching.includes(f) || (f.status === 'Full-time' && includedFac.includes(f)))
    .filter(f => loadOf(f) < facultyMinUnits(f) - 0.001)
    .sort((a, b) => loadOf(a) - loadOf(b) || a.name.localeCompare(b.name));
  const idleTeachers = includedFac
    .filter(f => !teaching.includes(f))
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
  const otherRooms = concurrentRoomMinutes(concurrentClasses(activeTerm.id));
  for (const room of Object.keys(roomHours)) roomHours[room] += (otherRooms.get(room) || 0) / 60;
  const usedRooms = Object.keys(roomHours).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const roomsInTarget = usedRooms.filter(r => roomHours[r] >= minRoomHours - 0.001 && roomHours[r] <= roomWeekMaxHours(r) + 0.001);
  const roomsUnder = usedRooms
    .filter(r => roomHours[r] < minRoomHours - 0.001)
    .sort((a, b) => roomHours[b] - roomHours[a] || a.localeCompare(b, undefined, { numeric: true }));
  const roomsOver = usedRooms
    .filter(r => roomHours[r] > roomWeekMaxHours(r) + 0.001)
    .sort((a, b) => roomHours[b] - roomHours[a] || a.localeCompare(b, undefined, { numeric: true }));
  const report = LAST_GENERATE_REPORT?.termId === activeTerm.id ? LAST_GENERATE_REPORT : null;
  LAST_GENERATE_REPORT = null;
  const groups = [];
  const chip = (mode, value, label = value) =>
    `<button type="button" class="gs-chip" onclick="jumpSummaryToGrid('${mode}', ${jsArg(value)})">${escapeHtml(label)}</button>`;
  const group = (title, items, extra = '') => {
    if (!items.length) return;
    groups.push(`<details class="gs-row"><summary>${title}<strong>${items.length}</strong></summary>
      <div class="gs-chips">${items.join('')}</div>${extra}</details>`);
  };

  let missing = 0, completed = 0, subjects = 0;
  const incomplete = [];
  const bySection = classesBySection(classes);
  for (const sec of sections) {
    const rows = bySection.get(sec.code) || [];
    const progress = sectionSubjectProgress(sec, rows);
    const missingByCode = new Map();
    for (const p of progress) {
      const minutes = Math.max(0, p.requiredMinutes - p.scheduledMinutes);
      missing += minutes;
      if (minutes) missingByCode.set(p.subject.code, (missingByCode.get(p.subject.code) || 0) + minutes);
    }
    const count = new Set(progress.map(p => p.subject.code)).size;
    if (!count || missingByCode.size || sectionReview(sec, rows, progress).state==='Conflict') short.push(sec);
    subjects += count;
    completed += count - missingByCode.size;
    if (!count) incomplete.push(chip('section', sec.code, sec.code + ' · No subjects loaded'));
    for (const [code, minutes] of missingByCode) {
      incomplete.push(chip('section', sec.code, `${sec.code} · ${code} · ${formatUnits(minutes / 60)} h missing`));
    }
  }
  group('Missing subjects or hours', incomplete);
  group('Teachers over maximum load', over.map(w => chip('teacher', w.teacher, generatedLoadMessage(w, activeTerm.id))));
  if (level === 'tertiary') {
    const all = classes.concat(concurrentClasses(activeTerm.id));
    const preps = FACULTY.filter(f => f.status === 'Full-time').flatMap(f => {
      const codes = new Set(all.filter(c => c.instructor === f.name && c.subjectCode).map(c => subjectPrepKey(c.subjectCode, c.subjectTitle)));
      return codes.size > 4 && teaching.includes(f) ? [chip('teacher', f.name, f.name + ' · ' + codes.size + ' courses')] : [];
    });
    group('Teachers over four preparations', preps);
    const extended = classes.filter(c => shiftOverflowMinutes(sectionByTermCode(activeTerm.id, c.section), timeToMinutes(c.startTime), timeToMinutes(c.endTime)) > 0);
    group('Classes using extended shift hours', extended.map(c =>
      chip('section', c.section, [c.section, c.subjectTitle || c.subjectCode, c.day, `${formatTime12(c.startTime)}–${formatTime12(c.endTime)}`].join(' · '))));
  }
  group('Teachers below minimum load', under.map(f => chip('teacher', f.name,
    `${f.name} · ${formatUnits(loadOf(f))} / ${facultyMinUnits(f)}`)));
  group('Teachers without classes', idleTeachers.map(f => chip('teacher', f.name)));
  const roomChip = r => chip('room', r, `${r} · ${formatUnits(roomHours[r])} h`);
  group(`Rooms over ${maxRoomHours} hours per week`, roomsOver.map(roomChip));
  group(`Rooms below ${minRoomHours} hours per week`, roomsUnder.map(roomChip));
  group('Unused rooms', includedRoomsForTerm(activeTerm.id).filter(r => !roomHours[r.code]).map(r => chip('room', r.code)));
  const excludedRooms = ROOMS.filter(r => !isRoomIncludedForTerm(r, activeTerm.id));
  group('Excluded rooms (unchecked in Step 6)', excludedRooms.map(r => chip('room', r.code)));
  const excludedSections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id && !isSectionIncluded(s));
  group('Excluded sections (unchecked in Step 4)', excludedSections.map(s => `<span class="gs-chip" style="cursor:default;">${escapeHtml(s.code)}</span>`));
  const excludedTeachers = FACULTY.filter(f => facultyTeachesLevel(f, level) && !isFacultyIncludedForTerm(f, activeTerm.id));
  group('Excluded teachers (unchecked in Step 6)', excludedTeachers.map(f => chip('teacher', f.name)));

  const total = Object.values(dayHours).reduce((sum, hours) => sum + hours, 0);
  const average = sections.length ? formatUnits(total / sections.length / DAYS.length) : 0;
  const done = sections.length - short.length;
  const conflicts = classes.filter(c => findDoubleBooking(c) || overlappingTermClash(c));
  group('Review double bookings', conflicts.map(c =>
    chip('section', c.section, [c.section, c.subjectCode, c.day, formatTime12(c.startTime)].join(' · '))));
  box.innerHTML = `
    <div class="generate-summary-head">
      <strong>${conflicts.length || short.length ? "Schedule needs attention" : "Schedule complete"} · ${escapeHtml(activeTerm.termName)} ${escapeHtml(activeSy.yearCode)}</strong>
      <button type="button" class="btn btn-outline btn-sm" onclick="document.getElementById('generateSummary').hidden = true" aria-label="Close the results">Close</button>
    </div>
    <div class="gs-metrics">
      <span>${classes.length} scheduled meetings</span>
      <span class="${conflicts.length ? 'gs-attention' : ''}">${conflicts.length ? conflicts.length + ' meetings with double bookings' : 'No double bookings'}</span>
      <span class="${short.length ? 'gs-attention' : ''}">${done}/${sections.length} sections complete</span>
      <span class="${missing ? 'gs-attention' : ''}">${formatUnits(missing / 60)} h missing</span>
    </div>
    ${short.length ? '<p><button class="btn btn-outline btn-sm" onclick="reviewIncomplete()">Review incomplete sections</button></p>' : ''}
    ${groups.join('')}
    <details class="gs-row gs-stats"><summary>Schedule statistics</summary>
      <div class="gs-stats-body">
        <div>${DAYS.map(d => `<span>${d} <b>${formatUnits(dayHours[d])} h</b></span>`).join('')}</div>
        <div><span>${average} h per section per day</span><span>${completed}/${subjects} subject assignments complete</span>
          <span>${teaching.length} teachers assigned</span><span>${usedRooms.length}/${excludedRooms.length ? includedRoomsForTerm(activeTerm.id).length + ' active' : ROOMS.length} rooms used</span>
          <span>${roomsInTarget.length} rooms at ${targetHoursLabel} h/week</span></div>
      </div>
    </details>
    <div class="generate-summary-actions">
      <button type="button" class="btn btn-outline btn-sm" onclick="switchPage('reports')">Open Room Utilization</button>
      <button type="button" class="btn btn-primary btn-sm" onclick="switchPage('viewer')">View Timetables</button>
    </div>`;
  box.dataset.termId = String(activeTerm.id);
  box.hidden = false;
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
  const sections = includedSectionsForTerm(activeTerm.id);
  const canEdit = canEditSchedule();
  // Report only the current timetable. A trial placement is not a booking.
  const bySection = canEdit ? classesBySection(termClasses) : null;
  const missing = !canEdit || !termClasses.length ? [] : sections.flatMap(section =>
    sectionSubjectProgress(section, bySection.get(section.code) || [])
    .filter(p => p.scheduledMinutes < p.requiredMinutes)
    .map(p => ({ section, ...p })));

  if (!missing.length) {
    lastUnassignedSig = '';
    UNASSIGNED_CLASSES = [];
    banner.classList.remove('show');
    list.innerHTML = '';
    return;
  }

  const level = termSchoolLevel(activeTerm.id);
  const hours = minutes => +(minutes / 60).toFixed(2);
  UNASSIGNED_CLASSES = missing.map(m => {
    const code = m.label;
    const minutes = m.requiredMinutes - m.scheduledMinutes;
    const savedReason = LAST_UNASSIGNED_REASONS.get(`${activeTerm.id}|${m.section.code}|${m.subject.code}|${m.part}`);
    let reason = savedReason;
    if (!reason) {
      const rooms = typeof suitableGenerationRooms === 'function' ? suitableGenerationRooms(m.section, m.subject, m.part) : [];
      const qualified = includedFacultyForTerm(activeTerm.id, level).filter(f => !facultySetupIssues(f).length && isFacultyQualified(f, (m.subject.code || '').toUpperCase()));
      if (typeof suitableGenerationRooms === 'function' && !rooms.length) {
        reason = `No included ${m.part === 'lab' ? 'lab' : 'room'} fits ${m.section.code} (${m.section.studentCount} seats). Check Step 6 room checkboxes or Room Information.`;
      } else if (!qualified.length) {
        const hasExcluded = FACULTY.some(f => isFacultyQualified(f, (m.subject.code || '').toUpperCase()) && facultyTeachesLevel(f, level) && !isFacultyIncludedForTerm(f, activeTerm.id));
        reason = hasExcluded
          ? `Qualified teachers for ${m.subject.code} are unchecked in Step 6. Re-check a teacher to schedule this class.`
          : `No qualified ${level === 'shs' ? 'SHS' : 'college'} teacher with a complete profile covers ${m.subject.code}.`;
      } else if (m.scheduledMinutes) {
        reason = `${hours(m.scheduledMinutes)} of ${hours(m.requiredMinutes)} weekly hours scheduled. Check remaining teacher and room availability in ${m.section.shift || 'AM'}.`;
      } else {
        reason = `Could not fit ${hours(minutes)} hr${hours(minutes) === 1 ? '' : 's'} within ${m.section.shift || 'AM'} rooms and teacher limits. Click Generate Schedule for the exact blocker or place manually.`;
      }
    }
    return { section: m.section.code, code, subjectCode: m.subject.code, part: m.part,
      reason, minutes, missingHours: hours(minutes) };
  });
  const sig = JSON.stringify([activeTerm.id, UNASSIGNED_CLASSES]);
  if (sig === lastUnassignedSig && banner.classList.contains('show') && list.childElementCount) return;
  lastUnassignedSig = sig;

  list.innerHTML = UNASSIGNED_CLASSES.map(u => `
    <li>
      <strong>${escapeHtml(u.section)} · ${escapeHtml(u.code)}</strong>
      <span class="missing-hours">${u.missingHours} hr${u.missingHours === 1 ? '' : 's'} missing</span>
      <div>${escapeHtml(u.reason)}</div>
    </li>
  `).join('');
  const count = UNASSIGNED_CLASSES.length;
  document.getElementById('unassignedSummary').textContent =
    formatUnits(UNASSIGNED_CLASSES.reduce((sum, u) => sum + u.minutes, 0) / 60) + ' hrs missing across ' + count + ' course component' + (count === 1 ? '' : 's');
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
