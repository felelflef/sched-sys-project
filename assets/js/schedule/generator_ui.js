// Schedule generation UI: confirm modal, progress, summary banner, undo, and local draft test.

function openConfirmRegenerateModal() {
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
  const { activeTerm: termToGenerate } = getActiveAcademicContext();
  const today = localDateKey(new Date());
  if (termSchoolLevel(termToGenerate.id) !== 'shs' && termToGenerate.startDate && termToGenerate.startDate <= today && activeTermClasses().length > 0) {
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

    const locked = generationSeed(activeTerm.id);
    const problem = retainedClassProblem(locked, sectionsToSchedule);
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
        blockers.add(label + ' needs a qualified teacher for this level.');
      if (sectionLevel === 'tertiary') {
        const retained = locked.filter(c => c.section === sec.code && c.subjectCode === subj.code && classPart(c, subj, sec.program) === part);
        const pair = collegeMeetingRule(subj, part, retained);
        if (pair?.problem) blockers.add(label + ' — ' + pair.problem);
        if (pair?.instructor && !qualified.some(f => f.name === pair.instructor && (!chosen || f === chosen)
            && facultyTeachesLevel(f, sectionLevel))) {
          blockers.add(label + ' — Review the locked instructor and assigned teacher before pairing.');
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
      newSchedules = generateBestSchedules({ seed: locked, tasks });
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
    const gaps = shsSectionGaps(newSchedules).filter(g => !g.sectionBreak);
    if (unassigned.length || gaps.length) {
      const missing = unassigned.reduce((sum, u) => sum + u.minutes, 0);
      const issues = unassigned.map(u => u.section + ' ' + u.code + ' (' + formatUnits(u.minutes / 60) + ' hrs) - ' + u.reason);
      issues.unshift(...(report?.shortages || []));
      const summary = missing ? formatUnits(missing / 60) + ' missing hours.' : 'Review the draft before saving.';
      const preview = issues.slice(0, 8).join('\n') + (issues.length > 8 ? '\nAnd ' + (issues.length - 8) + ' more.' : '');
      const question = termSchoolLevel(activeTerm.id) === 'shs'
        ? 'Add new meetings and keep all existing SHS classes?' : 'Save this draft and replace the current timetable?';
      if (!(await askConfirm(summary + (preview ? '\n' + preview : '') + '\n' + question,
        { title: 'Review generated timetable', confirmLabel: 'Save This Draft' }))) return;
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
    alert(`${unassigned.length || gaps.length ? "Draft saved for review" : "Master schedule generated"} (${newSchedules.length} classes scheduled across ${sectionsToSchedule.length} sections for ${activeTerm.termName}).`);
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
  const short = [];
  const loadOf = f => facultyLoadUnits(f.name) + concurrentLoadUnits(f.name, activeTerm.id);
  const teaching = FACULTY.filter(f => classes.some(c => c.instructor === f.name));
  const over = loadWarnings ?? generatedLoadWarnings(classes, activeTerm.id);
  const under = FACULTY.filter(f => teaching.includes(f) || (f.status === 'Full-time' && facultyTeachesLevel(f, termSchoolLevel(activeTerm.id))))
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
  for (const sec of sections) {
    const progress = sectionSubjectProgress(sec);
    const missingByCode = new Map();
    for (const p of progress) {
      const minutes = Math.max(0, p.requiredMinutes - p.scheduledMinutes);
      missing += minutes;
      if (minutes) missingByCode.set(p.subject.code, (missingByCode.get(p.subject.code) || 0) + minutes);
    }
    const count = new Set(progress.map(p => p.subject.code)).size;
    if (!count || missingByCode.size) short.push(sec);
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
      const codes = new Set(all.filter(c => c.instructor === f.name && c.subjectCode).map(c => c.subjectCode.trim().toUpperCase()));
      return codes.size > 4 && teaching.includes(f) ? [chip('teacher', f.name, f.name + ' · ' + codes.size + ' courses')] : [];
    });
    group('Teachers over four preparations', preps);
  }
  group('Teachers below minimum load', under.map(f => chip('teacher', f.name,
    `${f.name} · ${formatUnits(loadOf(f))} / ${facultyMinUnits(f)}`)));
  group('Teachers without classes', idleTeachers.map(f => chip('teacher', f.name)));
  const roomChip = r => chip('room', r, `${r} · ${formatUnits(roomHours[r])} h`);
  group(`Rooms over ${maxRoomHours} hours per week`, roomsOver.map(roomChip));
  const merges = roomsUnder.length && level === 'tertiary' && typeof roomMergeLinesHtml === 'function' ? roomMergeLinesHtml() : '';
  group(`Rooms below ${minRoomHours} hours per week`, roomsUnder.map(roomChip),
    merges ? `<ul class="generate-summary-list gs-merge-list">${merges}</ul>` : '');
  group('Unused rooms', ROOMS.filter(r => !roomHours[r.code]).map(r => chip('room', r.code)));

  const total = Object.values(dayHours).reduce((sum, hours) => sum + hours, 0);
  const average = sections.length ? formatUnits(total / sections.length / DAYS.length) : 0;
  const done = sections.length - short.length;
  box.innerHTML = `
    <div class="generate-summary-head">
      <strong>Results for ${escapeHtml(activeTerm.termName)} ${escapeHtml(activeSy.yearCode)}</strong>
      <button type="button" class="btn btn-outline btn-sm" onclick="document.getElementById('generateSummary').hidden = true" aria-label="Close the results">Close</button>
    </div>
    <div class="gs-metrics">
      <span>${classes.length} classes</span>
      <span class="${short.length ? 'gs-attention' : ''}">${done}/${sections.length} sections complete</span>
      <span class="${missing ? 'gs-attention' : ''}">${formatUnits(missing / 60)} h missing</span>
    </div>
    ${groups.length ? groups.join('') : `<p>${sections.length ? 'Schedule generated successfully.' : 'No sections to review.'}</p>`}
    <details class="gs-row gs-stats"><summary>Schedule statistics</summary>
      <div class="gs-stats-body">
        <div>${DAYS.map(d => `<span>${d} <b>${formatUnits(dayHours[d])} h</b></span>`).join('')}</div>
        <div><span>${average} h per section per day</span><span>${completed}/${subjects} subject assignments complete</span>
          <span>${teaching.length} teachers assigned</span><span>${usedRooms.length}/${ROOMS.length} rooms used</span>
          <span>${roomsInTarget.length} rooms at ${targetHoursLabel} h/week</span></div>
      </div>
    </details>
    <div class="generate-summary-actions">
      <button type="button" class="btn btn-outline btn-sm" onclick="switchPage('reports')">Open Schedule Overview</button>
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

// Local acceptance test. Only use data already loaded by the signed-in app.
function testActiveScheduleDraft() {
  if (!['localhost','127.0.0.1','[::1]'].includes(location.hostname) || !canEditSchedule()) return;
  closeExportMenu();
  const {activeTerm} = getActiveAcademicContext();
  const sections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
  if (!sections.length) return alert('No sections in the selected term.');
  const problem = scheduleDateProblem(activeTerm);
  if (problem) return alert(problem);
  const seed = generationSeed(activeTerm.id);
  const previous = UNASSIGNED_CLASSES, report = LAST_GENERATE_REPORT;
  try {
    const tasks = buildSchedulingTasks(activeTerm.id, sections);
    if (sections.some(s => !tasks.some(t => t.sec === s))) return alert('Check sections without a curriculum.');
    UNASSIGNED_CLASSES = [];
    const started = performance.now();
    const draft = generateBestSchedules({seed, tasks});
    const v = verifyGeneratedSchedule(draft, tasks, activeTerm.id);
    const missingNotes = UNASSIGNED_CLASSES.slice(0, 8)
      .map(u => u.section + ' ' + u.code + ' (' + formatUnits(u.minutes / 60) + ' hrs) - ' + u.reason);
    if (UNASSIGNED_CLASSES.length > 8) missingNotes.push('And ' + (UNASSIGNED_CLASSES.length - 8) + ' more missing.');
    alert(['Test only — term ' + activeTerm.id + '. Nothing saved.',
      sections.length + ' sections, ' + draft.length + ' meetings in ' + ((performance.now()-started)/1000).toFixed(2) + 's',
      'Daily spread above one hour, combined: ' + formatUnits(v.spreadExcess/60) + ' hrs',
      ...sections.map(s=>{
        const list=draft.filter(c=>c.section===s.code);
        const hours=DAYS.map(d=>list.filter(c=>c.day===d).reduce((n,c)=>n+classMinutes(c),0)/60);
        if (collegeDayBalance(list,hours.reduce((a,b)=>a+b,0)*60).spread<=60) return '';
        const lengths=tasks.filter(t=>t.sec===s).map(t=>t.partMinutes);
        return s.code+' '+hours.join('/')+' (floor '+minimumPairSpread(lengths)/60+'h)';
      }).filter(Boolean),
      v.openingDays + ' days starting at 6:30 AM. ' + seed.length + ' retained meetings.',
      formatUnits(v.missingHours) + ' missing hours, ' + v.unnecessarySectionGaps + ' unnecessary section gaps, ' + v.unevenSections + ' uneven sections (>1 hr spread)',
      'Instructor gaps >30m: ' + v.instructorGaps.over30 + ' (>60m: ' + v.instructorGaps.over60 + ', max ' + v.instructorGaps.maxGap + 'm)',
      'Room gaps >30m: ' + v.roomGaps.over30 + ' (>60m: ' + v.roomGaps.over60 + ', max ' + v.roomGaps.maxGap + 'm) | Rooms at 48–60h: ' + v.roomsAtTarget,
      'PTFL below min: ' + v.ptflBelowMin + ' | PT zero-load: ' + v.ptZeroLoad + ' (PT range: ' + formatUnits(v.ptMinLoad) + '–' + formatUnits(v.ptMaxLoad) + ' units)',
      ...FACULTY.flatMap(f=>DAYS.flatMap(day=>{
        const rows=draft.filter(c=>c.instructor===f.name && c.day===day);
        const peak=Math.max(0,...collectResourceGaps(rows,'instructor'));
        return peak>120 ? [f.name+' '+day+' '+formatUnits(peak/60)+'h'] : [];
      })),
      v.problem || (v.missingHours ? 'Placed meetings passed validation. Draft is incomplete.' : 'Independent verification passed.'),
      ...FACULTY.filter(f=>facultyTeachesLevel(f,termSchoolLevel(activeTerm.id)) &&
        !draft.some(c=>c.instructor===f.name)).map(f=>{
          const eligible = tasks.filter(t=>isFacultyQualified(f,t.subj.code));
          const days = (f.availableDays || []).join(', ');
          const single = eligible.filter(t=>t.partMinutes===60);
          return f.name + ' — no classes. ' + eligible.length + ' qualified components, ' +
            single.length + ' one-hour options.' + (days ? ' Available days: '+days : '') +
            (single.length ? '. Check ' + single.slice(0,4).map(t=>t.sec.code+' '+t.subj.code).join(', ') : '');
        }),
      ...missingNotes, ...(LAST_GENERATE_REPORT.shortages || [])].join('\n'));
  } finally {
    UNASSIGNED_CLASSES = previous;
    LAST_GENERATE_REPORT = report;
  }
}
if (typeof location !== 'undefined' && ['localhost','127.0.0.1','[::1]'].includes(location.hostname)) {
  const button = document.getElementById('testLocalSchedule');
  if (button) button.hidden = false;
}
