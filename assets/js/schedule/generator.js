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
        const required = subjectPartMinutes(subj)[part];
        if (retained.reduce((n, c) => n + classMinutes(c), 0) >= required) continue;
        const issue = collegeMeetingRule(subj, part, retained)?.problem;
        if (issue) blockers.add(label + ' — ' + issue);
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
    const draftProblem = generatedDraftProblem(newSchedules, activeTerm.id);
    if (draftProblem) { alert(draftProblem); return; }
    const overloads = generatedLoadWarnings(newSchedules, activeTerm.id);
    if (overloads.length) { alert(overloads.map(w => generatedLoadMessage(w, activeTerm.id)).join('\n')); return; }
    if (!newSchedules.length) { alert('No classes could be placed. The current timetable was kept.'); return; }
    const gaps = shsSectionGaps(newSchedules).filter(g => !g.sectionBreak);
    if (unassigned.length || gaps.length) {
      const missing = unassigned.reduce((sum, u) => sum + u.minutes, 0);
      const issues = unassigned.map(u => u.section + ' ' + u.code + ' (' + formatUnits(u.minutes / 60) + ' hrs) - ' + u.reason);
      issues.unshift(...(report?.shortages || []));
      const summary = missing ? formatUnits(missing / 60) + ' missing hours.' : 'Review the draft before saving.';
      const preview = issues.slice(0, 8).join('\n') + (issues.length > 8 ? '\nAnd ' + (issues.length - 8) + ' more.' : '');
      if (!(await askConfirm(summary + (preview ? '\n' + preview : '') + '\nSave this draft and replace the current timetable?',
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
  group('Faculty capacity concerns', [...new Set(report?.shortages || [])].map(t => `<span>${escapeHtml(t)}</span>`));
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

function shsGapMessage({ section, day, from, to, sectionBreak, betweenLocked }) {
  const time = `${formatTime12(minutesToTime(from))} to ${formatTime12(minutesToTime(to))}`;
  const reason = sectionBreak ? 'required section break' : `gap between classes${betweenLocked ? ' (both locked)' : ''}`;
  return `${section} on ${day}, ${time}: ${reason}`;
}

// Unassigned hours can be reviewed as a draft. A broken block cannot be saved.
function generatedDraftProblem(classes, termId) {
  const rest = draftBreakIssue(classes);
  if (rest || termSchoolLevel(termId) !== 'shs') return rest;
  const gap = shsSectionGaps(classes).find(g => !g.sectionBreak);
  if (!gap) return null;
  const advice = gap.betweenLocked ? 'Review the locked classes.' : 'Review teacher availability, rooms and locked classes.';
  return `${shsGapMessage(gap)}. ${advice} The current timetable was kept.`;
}

function draftBreakIssue(classes) {
  const bySectionDay = new Map();
  for (const c of classes) {
    const key = `${c.section}|${c.day}`;
    if (!bySectionDay.has(key)) bySectionDay.set(key, []);
    bySectionDay.get(key).push([timeToMinutes(c.startTime), timeToMinutes(c.endTime)]);
  }
  for (const c of classes) {
    if (!sectionGetsBreakIn(bySectionDay.get(`${c.section}|${c.day}`), timeToMinutes(c.startTime), timeToMinutes(c.endTime))) {
      return `${c.section} on ${c.day} exceeds 6 hours without a 1-hour break. Review locked classes before generating again.`;
    }
  }
  return null;
}

// A one-hour gap is justified only if the next lesson would exceed the limit
// when moved directly after the previous one.
function needsSectionPause(blocks, from, nextLength) {
  if (blocks.some(([s, e]) => s < from + BREAK_MINUTES && e > from)) return false;
  const earlier = blocks.filter(([, end]) => end <= from);
  return !sectionGetsBreakIn(earlier, from, from + nextLength);
}

function shsSectionGaps(classes, alongside = []) {
  const sections = new Map();
  const add = (map, key, cls) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(cls);
  };
  for (const cls of classes) add(sections, `${cls.section}|${cls.day}`, cls);
  const gaps = [];
  for (const meetings of sections.values()) {
    meetings.sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
    let left = meetings[0];
    for (const right of meetings.slice(1)) {
      const from = timeToMinutes(left.endTime);
      const to = timeToMinutes(right.startTime);
      if (to > from) {
        let sectionBreak = false;
        if (to - from === BREAK_MINUTES) {
          const blocks = meetings.filter(c => c !== right)
            .map(c => [timeToMinutes(c.startTime), timeToMinutes(c.endTime)]);
          sectionBreak = needsSectionPause(blocks, from, classMinutes(right));
        }
        gaps.push({ section: right.section, day: right.day, from, to, sectionBreak, betweenLocked: left.locked && right.locked });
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

// A light curriculum cannot fill six three-hour days. Count only teaching
// days for those sections, using required hours so missing classes never qualify.
function collegeDayBalance(rows, required = Infinity) {
  const totals = new Map(DAYS.map(day => [day, 0]));
  for (const c of rows) totals.set(c.day, (totals.get(c.day) || 0) + classMinutes(c));
  const minutes = DAYS.map(day => totals.get(day)).filter(m => m || required >= DAYS.length * 180);
  return {
    shortCount: minutes.filter(m => m < 180).length,
    shortfall: minutes.reduce((sum, m) => sum + Math.max(0, 180 - m), 0),
    spread: minutes.length ? Math.max(...minutes) - Math.min(...minutes) : 0,
    concentration: minutes.reduce((sum, m) => sum + m * m, 0)
  };
}

function generateBestSchedules({ seed = [], preferred = [], tasks = null } = {}) {
  const { activeTerm } = getActiveAcademicContext();
  const level = termSchoolLevel(activeTerm.id);
  const alongside = concurrentClasses(activeTerm.id);
  // Only static inputs are shared between attempts. Each attempt has its own bookings.
  const sections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
  const prepared = {
    sections, tasks: tasks || buildSchedulingTasks(activeTerm.id, sections),
    availability: new Map(), otherLoad: new Map(), alongside, otherRooms: concurrentRoomMinutes(alongside)
  };
  if (level === 'tertiary') reserveScarceFaculty(prepared, seed, activeTerm.id);
  const measure = (classes, packRooms) => {
    const gaps = shsSectionGaps(classes).filter(g => !g.sectionBreak);
    const loads = new Map();
    for (const c of classes) loads.set(c.instructor, (loads.get(c.instructor) || 0) + classUnits(c));
    const deficit = FACULTY.reduce((sum, f) => {
      if (!facultyTeachesLevel(f, level)) return sum;
      if (!prepared.otherLoad.has(f.name)) prepared.otherLoad.set(f.name, concurrentLoadUnits(f.name, activeTerm.id));
      return sum + Math.max(0, facultyMinUnits(f) - (loads.get(f.name) || 0) - prepared.otherLoad.get(f.name));
    }, 0);
    const usage = new Map();
    const sectionDays = new Map();
    const bySection = new Map();
    const openingDays = new Set();
    for (const c of classes) {
      usage.set(c.room, (usage.get(c.room) || 0) + classMinutes(c));
      const key = c.section + '|' + c.day;
      const before = sectionDays.get(key) || 0;
      const after = before + classMinutes(c);
      sectionDays.set(key, after);
      if (level === 'tertiary') {
        if (!bySection.has(c.section)) bySection.set(c.section, []);
        bySection.get(c.section).push(c);
        if (timeToMinutes(c.startTime) === CLASS_DAY_START) openingDays.add(c.day);
      }
    }
    const balances = level === 'tertiary' ? sections.map(s =>
      collegeDayBalance(bySection.get(s.code) || [], prepared.weekly.get(s.code))) : [];
    const [minHours] = ROOM_WEEK_TARGET_HOURS;
    let roomOver = 0, roomUnder = 0;
    for (const [room, minutes] of usage) {
      const booked = prepared.otherRooms.get(room) || 0;
      // Only penalize excess added by this draft.
      roomOver += Math.max(0, minutes - Math.max(0, roomWeekMaxHours(room) * 60 - booked));
      roomUnder += Math.max(0, minHours * 60 - booked - minutes);
    }
    return {
      incomplete: new Set(UNASSIGNED_CLASSES.map(u => u.section)).size, deficit,
      longest: gaps.reduce((max, g) => Math.max(max, g.to - g.from), 0),
      shortSections: balances.filter(b => b.shortCount).length,
      shortfall: balances.reduce((n, b) => n + b.shortfall, 0),
      uneven: balances.filter(b => b.spread > 60).length,
      concentration: balances.reduce((n, b) => n + b.concentration, 0),
      openingDays: openingDays.size,
      saturday: level === 'shs' ? new Set(classes.filter(c => c.day === 'Sat').map(c => c.section)).size : 0,
      classes, packRooms, unassigned: UNASSIGNED_CLASSES,
      missing: UNASSIGNED_CLASSES.reduce((sum, item) => sum + item.minutes, 0),
      gapMinutes: gaps.reduce((sum, g) => sum + (g.sectionBreak ? 0 : g.to - g.from), 0),
      overload: generatedLoadWarnings(classes, activeTerm.id).reduce((sum, row) => sum + row.assigned - row.limit, 0),
      assigned: level === 'tertiary' ? loads.size : 0,
      roomOver, roomUnder, rooms: usage.size, days: sectionDays.size, late: lateTimetableMinutes(classes, level)
    };
  };
  // SHS drafts with broken blocks cannot be saved. Rank feasible drafts by coverage first.
  const compare = (a, b) => a.overload - b.overload
    || (level === 'shs' ? Number(!!a.gapMinutes) - Number(!!b.gapMinutes) : 0)
    || a.missing - b.missing || a.gapMinutes - b.gapMinutes
    || a.incomplete - b.incomplete || a.longest - b.longest
    || a.shortSections - b.shortSections || a.shortfall - b.shortfall || b.openingDays - a.openingDays
    || a.uneven - b.uneven || a.concentration - b.concentration
    || b.assigned - a.assigned || a.deficit - b.deficit || a.late - b.late || a.saturday - b.saturday
    || a.roomOver - b.roomOver
    || (level === 'tertiary' ? b.rooms - a.rooms : a.days - b.days || a.rooms - b.rooms)
    || a.roomUnder - b.roomUnder;
  const runOnce = options => {
    // A repair supplies its own retained classes, including the original locks.
    const classes = generateSmartBaselineSchedules({ seed, prepared, ...options });
    return measure(classes, options.packRooms);
  };

  // College suggestions influence ordering, never bypass the placement constraints.
  const first = level === 'shs' ? [] : preferred.map(c => {
    const { sec, subj } = classSectionAndSubject(c);
    return { ...c, part: subj ? classPart(c, subj, sec.program) : 'lec' };
  });
  let best = runOnce(level === 'shs' ? { packRooms: true, seed: [...seed, ...preferred] } : { packRooms: true, first });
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
  if (level === 'tertiary' || best.missing || best.gapMinutes || best.overload || best.roomOver) consider(runOnce({ packRooms: false }));
  const retryUntil = performance.now() + GENERATE_RETRY_MS;
  const canRetry = () => repeats < MAX_REPEAT_TRIES && tries < GENERATE_MAX_TRIES && performance.now() < retryUntil;
  const needsRetry = () => best.missing || best.gapMinutes || best.overload || best.roomOver || best.late || best.shortfall
    || (level === 'tertiary' && best.uneven && tries < 8);
  for (let shuffle = 1; canRetry() && needsRetry(); shuffle++) {
    consider(runOnce({ packRooms: true, shuffle }));
    if ((best.missing || best.gapMinutes) && canRetry()) consider(runOnce({ packRooms: false, shuffle }));
  }

  if (level === 'tertiary' && (best.missing || best.gapMinutes)) {
    const until = performance.now() + 3200;
    const random = seededRandom(31);
    const scarce = new Set(prepared.tasks.filter(t => t.sole).map(t => t.sec.code));
    const critical = new Map();
    for (const task of prepared.tasks) {
      if (prepared.constrained.has(task.sole)) critical.set(task.sec, (critical.get(task.sec) || 0) + task.partMinutes);
    }
    const urgent = [...critical.keys()].sort((a, b) => critical.get(b) - critical.get(a));
    let prefix = null;
    if (urgent.length) {
      const shuffle = seededRandom(31);
      for (let i = 0; i < 3 && performance.now() < until; i++) {
        const draft = compactCollegeDraft({ ...prepared, varyFirst: true }, seed, shuffle, until, urgent);
        if (!draft) break;
        const candidate = measure(draft, true);
        if (!prefix || compare(candidate, prefix) < 0) prefix = candidate;
      }
    }
    for (let pass = 0; pass < 8 && performance.now() < until; pass++) {
      const difficult = new Set(shsSectionGaps(best.classes).filter(g => !g.sectionBreak).map(g => g.section));
      const priority = sections.map(sec => ({ sec, rank: (difficult.has(sec.code) ? -2 : 0)
        + (sec.shift === 'AM' ? 0 : 1) + random() })).sort((a, b) => a.rank - b.rank).map(x => x.sec);
      if (pass % 3 === 1) priority.sort((a, b) => Number(scarce.has(b.code)) - Number(scarce.has(a.code)));
      const reserve = prefix && pass % 2 === 0;
      const draft = reserve
        ? compactCollegeDraft(prepared, prefix.classes, random, until, priority.filter(sec => !critical.has(sec)))
        : compactCollegeDraft(prepared, seed, random, until, pass % 3 ? priority : null);
      if (draft && reserve) UNASSIGNED_CLASSES = prefix.unassigned.concat(UNASSIGNED_CLASSES);
      if (!draft) break;
      const candidate = measure(draft, true);
      if (candidate.missing && candidate.missing <= best.missing + 720) {
        rebuildBottlenecks(candidate, prepared, seed, measure, compare, seededRandom(31 + pass), Math.min(until, performance.now() + 450));
      }
      consider(candidate);
      if (!best.missing && !best.gapMinutes && !best.shortfall &&
          (!best.uneven || pass >= 3)) break;
    }
  }
  // Repairs reuse the same task definitions and fixed availability as the initial runs.
  const replan = (rest, first) => runOnce({ seed: rest, packRooms: best.packRooms, first: [first] });
  const repairs = repairUnplacedClasses(best, seed, activeTerm, replan, compare);
  if (level === 'tertiary' && best.gapMinutes) {
    const until = performance.now() + 1400;
    const random = seededRandom(734);
    const affected = new Set(shsSectionGaps(best.classes).filter(g => !g.sectionBreak).map(g => g.section));
    for (const code of affected) {
      if (performance.now() >= until) break;
      const section = sections.find(s => s.code === code);
      if (!section) continue;
      const fixed = best.classes.filter(c => c.section !== code || seed.includes(c));
      const tasks = prepared.tasks.filter(t => t.sec === section);
      const draft = compactCollegeDraft({ ...prepared, tasks }, fixed, random, until, [section]);
      if (!draft) break;
      UNASSIGNED_CLASSES = best.unassigned.filter(u => u.section !== code).concat(UNASSIGNED_CLASSES);
      const candidate = measure(draft, true);
      if (!losesScheduledHours(candidate, best) && compare(candidate, best) < 0) Object.assign(best, candidate);
    }
  }
  if (best.gapMinutes) repairSectionGaps(best, seed, activeTerm, replan, compare, repairs);
  if (level === 'tertiary') {
    if (best.missing) {
      rebuildBottlenecks(best, prepared, seed, measure, compare, seededRandom(31), performance.now() + 1100);
    }
    // Rebuild one section at a time against the other sections' actual bookings.
    const until = performance.now() + (best.uneven || best.shortfall ? 3000 : 2000);
    const random = seededRandom(87);
    const fixed = new Set(seed);
    const balanceOf = sec => collegeDayBalance(best.classes.filter(c => c.section === sec.code), prepared.weekly.get(sec.code));
    const uneven = sections.map(sec => ({ sec, ...balanceOf(sec) }))
      .filter(s => s.shortfall || s.spread > 60)
      .sort((a, b) => b.shortfall - a.shortfall || b.spread - a.spread);
    let improved = 0;
    const acceptBalance = rows => {
      const candidate = measure(rows, true);
      if (candidate.assigned < best.assigned || candidate.openingDays < best.openingDays || candidate.gapMinutes > best.gapMinutes ||
          losesScheduledHours(candidate, best) || compare(candidate, best) >= 0) return;
      if (candidate.shortfall < best.shortfall || candidate.concentration < best.concentration) improved++;
      Object.assign(best, candidate);
    };
    // Try moving just one complete pair first, preserving its instructor.
    // Never detach a locked half or move a lecture into a lab slot.
    for (const { sec } of uneven) {
      for (const task of prepared.tasks.filter(t => t.sec === sec)) {
        if (performance.now() >= until) break;
        const local = best.classes.filter(c => c.section === sec.code);
        const pair = local.filter(c => c.subjectCode === task.subj.code &&
          classPart(c, task.subj, sec.program) === task.part);
        if (pair.length !== 2 || pair.some(c => fixed.has(c) || c.locked || c.instructor !== pair[0].instructor)) continue;
        const teacher = FACULTY.find(f => f.name === pair[0].instructor);
        if (!teacher) continue;
        const dayLoad = day => local.reduce((n, c) => n + (c.day === day ? classMinutes(c) : 0), 0);
        const targets = COLLEGE_DAY_PAIRS.filter(days => days.every((day, i) =>
          dayLoad(day) + classMinutes(pair[i]) < dayLoad(pair[i].day)));
        if (!targets.length) continue;
        const rest = best.classes.filter(c => !pair.includes(c));
        const calendar = createPlacementCalendar(activeTerm.id, rest, prepared);
        const rooms = task.rooms.slice().sort((a, b) => Number(b.code === pair[0].room) - Number(a.code === pair[0].room));
        const search = collegePlacementSearch(sec, calendar, rooms, targets, pair.map(classMinutes), null, []);
        const placement = search([teacher], false);
        if (!placement) continue;
        const moved = placement.meetings.map((m, i) => ({ ...pair[i], day: m.day,
          startTime: m.start, endTime: m.end, room: placement.roomObj.code }));
        UNASSIGNED_CLASSES = best.unassigned;
        acceptBalance(rest.concat(moved));
      }
    }
    // A shorter pair can replace a longer one even when neither fits as an extra class.
    for (const { sec } of uneven) {
      if (performance.now() >= until || balanceOf(sec).spread <= 60) continue;
      const local = best.classes.filter(c => c.section === sec.code);
      const pairs = prepared.tasks.filter(t => t.sec === sec).map(t => local.filter(c =>
        c.subjectCode === t.subj.code && classPart(c, t.subj, sec.program) === t.part))
        .filter(p => p.length === 2 && p.every(c => !fixed.has(c) && !c.locked &&
          c.room === p[0].room && c.instructor === p[0].instructor && classMinutes(c) === classMinutes(p[0]))
          && COLLEGE_DAY_PAIRS.some(days => days.every(day => p.some(c => c.day === day))));
      const load = day => local.reduce((n,c) => n + (c.day === day ? classMinutes(c) : 0), 0);
      const exchange = (pair, target, rest) => {
        const teacher = FACULTY.find(f => f.name === pair[0].instructor);
        const task = prepared.tasks.find(t => t.sec === sec && t.subj.code === pair[0].subjectCode &&
          t.part === classPart(pair[0], t.subj, sec.program));
        if (!teacher || !task) return null;
        const rooms = task.rooms.slice().sort((a,b) => Number(b.code === pair[0].room) - Number(a.code === pair[0].room));
        const calendar = createPlacementCalendar(activeTerm.id, rest, prepared);
        const find = collegePlacementSearch(sec, calendar, rooms, [target.map(c => c.day)],
          pair.map(classMinutes), null, []);
        const slot = find([teacher], false);
        return slot?.meetings.map((m,i) => ({ ...pair[i], room: slot.roomObj.code, day: m.day, startTime: m.start, endTime: m.end }));
      };
      const original = best.classes;
      for (const a of pairs) for (const b of pairs) {
        if (best.classes !== original || performance.now() >= until) break;
        const diff = classMinutes(a[0]) - classMinutes(b[0]);
        if (diff <= 0 || diff >= load(a[0].day) - load(b[0].day)) continue;
        const rest = original.filter(c => !a.includes(c) && !b.includes(c));
        const first = exchange(a, b, rest);
        if (!first) continue;
        const second = exchange(b, a, rest.concat(first));
        if (!second) continue;
        UNASSIGNED_CLASSES = best.unassigned;
        acceptBalance(rest.concat(first, second));
      }
    }
    const retrySections = (order, longFirst = false) => {
      const codes = new Set(order.map(s => s.code));
      const tasks = prepared.tasks.filter(t => codes.has(t.sec.code));
      if (!tasks.length) return;
      const rest = best.classes.filter(c => !codes.has(c.section) || fixed.has(c) || c.locked);
      const rows = compactCollegeDraft({ ...prepared, tasks, balanceDays: true, longFirst }, rest, random, until, order);
      if (!rows) return;
      UNASSIGNED_CLASSES = best.unassigned.filter(u => !codes.has(u.section)).concat(UNASSIGNED_CLASSES);
      acceptBalance(rows);
    };
    for (const { sec } of uneven) {
      if (performance.now() >= until) break;
      for (let attempt = 0; attempt < 4 && performance.now() < until; attempt++) {
        const balance = balanceOf(sec);
        if (!balance.shortfall && balance.spread <= 60) break;
        retrySections([sec]);
      }
    }
    // Release two sections' bookings together so a scarce teacher or lab
    // can change slots. The normal placement search rebuilds complete pairs.
    for (const { sec } of uneven) {
      if (performance.now() >= until) break;
      const teachers = new Set(best.classes.filter(c => c.section === sec.code).map(c => c.instructor));
      for (const peer of sections) {
        const balance = balanceOf(sec);
        if (performance.now() >= until || (!balance.shortfall && balance.spread <= 60)) break;
        if (peer === sec || !best.classes.some(c => c.section === peer.code && teachers.has(c.instructor))) continue;
        retrySections([sec, peer]);
      }
    }
    // Revisit only remaining uneven sections with long pairs first and reversed peer order.
    for (const { sec } of uneven) {
      if (performance.now() >= until) break;
      if (balanceOf(sec).spread <= 60) continue;
      retrySections([sec], true);
      const teachers = new Set(best.classes.filter(c => c.section === sec.code).map(c => c.instructor));
      for (const peer of sections) {
        if (performance.now() >= until || balanceOf(sec).spread <= 60) break;
        if (peer !== sec && best.classes.some(c => c.section === peer.code && teachers.has(c.instructor)))
          retrySections([peer, sec], true);
      }
    }
    if (improved) repairs.push('Improved daily distribution in ' + improved + ' passes.');
    const balanced = rebalanceCollegeLoads(best.classes, seed, prepared, activeTerm.id);
    if (balanced) repairs.push('Rebalanced ' + balanced + ' subject groups across instructors.');
    // Compare room layouts on copies. Only room codes change, never the meeting times.
    const roomScore = rows => {
      const totals = new Map();
      for (const c of rows) totals.set(c.room, (totals.get(c.room) || 0) + classMinutes(c));
      return [...totals.values()].filter(n => n >= ROOM_WEEK_TARGET_HOURS[0] * 60).length;
    };
    let score = roomScore(best.classes);
    const original = best.classes;
    for (const order of [0, 1, -1]) {
      const trial = original.map(c => fixed.has(c) || c.locked ? c : { ...c });
      consolidateCollegeRooms(trial, prepared, fixed, activeTerm.id, order);
      const next = roomScore(trial);
      if (next > score) {
        best.classes = trial;
        score = next;
      }
    }
    // Later assignments can consume capacity that was free at the first attempt.
    if (best.unassigned.length) {
      const calendar = createPlacementCalendar(activeTerm.id, best.classes, prepared);
      for (const item of best.unassigned) {
        const task = prepared.tasks.find(t => t.sec.code === item.section && t.subj.code === item.subjectCode && t.part === item.part);
        if (!task || !task.rooms.length || collegeMeetingRule(task.subj, task.part, [])?.problem) continue;
        const units = subjectLoadUnits(task.subj, activeTerm.id) * item.minutes / subjectWeeklyMinutes(task.subj);
        const teachers = rankGenerationTeachers(task, best.classes, calendar, units);
        if (!teachers.teachersToTry.length && teachers.blocked.length) {
          item.reason = explainUnplacedTask(task, teachers, item.minutes, item.code);
        }
      }
    }
  }
  const kept = new Set(seed);
  const usedIds = new Set([...MASTER_SCHEDULE_DATA, ...seed].map(c => c.id));
  let nextId = 101;
  for (const cls of best.classes) {
    if (kept.has(cls)) continue;
    while (usedIds.has(`SCH-${nextId}`)) nextId++;
    if (first.some(p => p.section === cls.section && p.subjectCode === cls.subjectCode && p.day === cls.day
      && p.instructor === cls.instructor && p.room === cls.room && p.startTime === cls.startTime && p.endTime === cls.endTime)) {
      cls.aiPlaced = true;
    }
    cls.id = `SCH-${nextId++}`;
  }
  UNASSIGNED_CLASSES = best.unassigned;
  LAST_GENERATE_REPORT = { termId: activeTerm.id, tries, repairs, shortages: prepared.shortages || [] };
  return best.classes;
}

// Reserve scarce faculty by placing single-instructor tasks first and ranking
// flexible assignments behind the instructor's remaining commitments.
function reserveScarceFaculty(prepared, seed, termId) {
  const initial = createPlacementCalendar(termId, seed, prepared);
  const demand = new Map();
  prepared.weekly = new Map();
  const requiredCodes = new Map();
  for (const task of prepared.tasks) {
    const { sec, subj, part, partMinutes } = task;
    prepared.weekly.set(sec.code, (prepared.weekly.get(sec.code) || 0) + partMinutes);
    delete task.sole;
    delete task.soleUnits;
    delete task.requiredCodes;
    const fixed = seed.filter(c => c.section === sec.code && c.subjectCode === subj.code
      && classPart(c, subj, sec.program) === part);
    const remaining = partMinutes - fixed.reduce((n, c) => n + classMinutes(c), 0);
    if (remaining <= 0) continue;
    const units = subjectLoadUnits(subj, termId) * remaining / subjectWeeklyMinutes(subj);
    const eligible = rankGenerationTeachers(task, seed, initial, units).teachersToTry;
    task.options = eligible.length;
    if (eligible.length === 1) {
      const name = eligible[0].name;
      task.sole = name;
      task.soleUnits = units;
      demand.set(name, (demand.get(name) || 0) + units);
      if (!requiredCodes.has(name)) requiredCodes.set(name, new Set());
      requiredCodes.get(name).add(subj.code.trim().toUpperCase());
    }
  }
  prepared.shortages = [];
  prepared.constrained = new Set();
  for (const task of prepared.tasks) task.requiredCodes = requiredCodes;
  for (const [name, units] of demand) {
    const faculty = FACULTY.find(f => f.name === name);
    const booked = initial.loadUnits.get(name) || 0;
    const other = faculty.status === 'Full-time' ? Math.max(initial.otherUnits(name), initial.overlappingLoads.get(name) || 0) : initial.otherUnits(name);
    const capacity = Math.max(0, facultyMaxUnits(faculty) - booked - other);
    const preparations = new Set([...(initial.preparations.get(name) || []), ...requiredCodes.get(name)]);
    if (faculty.status === 'Full-time' && preparations.size > 4) {
      prepared.constrained.add(name);
      prepared.shortages.push(name + ' would need ' + preparations.size + ' different courses including existing classes. The limit is 4.');
    }
    if (units > capacity + 0.001) {
      prepared.constrained.add(name);
      prepared.shortages.push(name + ' is the only eligible instructor for ' + formatUnits(units)
        + ' units but has ' + formatUnits(capacity) + ' available. Review qualifications, assigned teachers and overlapping preparations.');
    }
  }
}

// Build one section at a time. Keep every lock and carry the chosen bookings
// forward, so every alternative uses the actual shared room and faculty calendar.
function compactCollegeDraft(prepared, seed, random, until, order = null) {
  const sections = order ? order.map(sec => ({ sec })) : prepared.sections.map(sec => ({ sec, order: (sec.shift === 'AM' ? 0 : 1) + random() }))
    .sort((a, b) => a.order - b.order);
  let classes = seed.slice();
  const missing = [];
  for (const { sec } of sections) {
    const tasks = prepared.tasks.filter(t => t.sec === sec);
    let best = null;
    for (let k = 0; k < (prepared.balanceDays ? 16 : 24); k++) {
      if (performance.now() >= until) return null;
      // Try long blocks first on alternating repair attempts, then fill with shorter pairs.
      const ordered = (k || prepared.varyFirst) ? tasks.map(t => ({ ...t,
        options: random() - (prepared.longFirst && k % 2 === 0 ? t.partMinutes : 0) })) : tasks;
      // Vary the starting day pair across retries, even for the same section.
      const shuffle = prepared.balanceDays ? Math.floor(random() * 1000) : k;
      const rows = generateSmartBaselineSchedules({ seed: classes, prepared: { ...prepared, tasks: ordered }, shuffle, packRooms: k % 2 === 0 });
      const gaps = shsSectionGaps(rows.filter(c => c.section === sec.code))
        .reduce((n, g) => n + (g.sectionBreak ? 0 : g.to - g.from), 0);
      const minutes = UNASSIGNED_CLASSES.reduce((n, u) => n + u.minutes, 0);
      const balance = collegeDayBalance(rows.filter(c => c.section === sec.code), prepared.weekly.get(sec.code));
      if (!best || (minutes - best.minutes || gaps - best.gaps || balance.shortfall - best.shortfall ||
          balance.concentration - best.concentration) < 0) {
        best = { rows, minutes, gaps, ...balance, unassigned: UNASSIGNED_CLASSES };
      }
      if (!minutes && !gaps && (!prepared.balanceDays || (!balance.shortfall && balance.spread <= 30))) break;
    }
    classes = best.rows;
    missing.push(...best.unassigned);
  }
  UNASSIGNED_CLASSES = missing;
  return classes;
}

// Retry the sections competing for a scarce skill together. Other bookings remain fixed.
function rebuildBottlenecks(best, prepared, seed, measure, compare, random, until) {
  const kept = new Set(seed);
  const areas = new Set(best.unassigned.map(u => subjectArea(u.subjectCode)));
  for (const area of areas) {
    const related = prepared.tasks.filter(t => subjectArea(t.subj.code) === area);
    const codes = new Set(related.map(t => t.sec.code));
    if (!codes.size || codes.size > 8) continue;
    const sections = prepared.sections.filter(s => codes.has(s.code));
    const subset = { ...prepared, sections, tasks: prepared.tasks.filter(t => codes.has(t.sec.code)) };
    const fixed = best.classes.filter(c => !codes.has(c.section) || kept.has(c));
    const outside = best.unassigned.filter(u => !codes.has(u.section));
    const demand = sec => related.filter(t => t.sec === sec).reduce((n, t) => n + t.partMinutes, 0);
    for (let i = 0; i < 6 && performance.now() < until; i++) {
      const order = sections.slice().sort((a, b) => demand(b) - demand(a));
      const draft = compactCollegeDraft({ ...subset, varyFirst: true }, fixed, random, until, order);
      if (!draft) return;
      UNASSIGNED_CLASSES = outside.concat(UNASSIGNED_CLASSES);
      const candidate = measure(draft, true);
      if (compare(candidate, best) < 0) Object.assign(best, candidate);
    }
  }
}

// Transfer whole meetings together without changing any room or time.
// Fill compatible rooms toward the target without moving times or emptying a room.
function consolidateCollegeRooms(classes, prepared, fixed, termId, order = 0) {
  const goal = ROOM_WEEK_TARGET_HOURS[0] * 60;
  const other = concurrentClasses(termId);
  const peak = concurrentRoomMinutes(other);
  const used = new Map();
  const minutes = room => used.get(room) || 0;
  for (const c of classes) used.set(c.room, minutes(c.room) + classMinutes(c));
  const groups = prepared.tasks.map(({sec, subj, part, rooms}) => ({
    rooms, rows: classes.filter(c => c.section === sec.code && c.subjectCode === subj.code &&
      classPart(c, subj, sec.program) === part)
  })).filter(({rows}) => rows.length && rows.every(c => !fixed.has(c) && !c.locked && c.room === rows[0].room));
  if (order) groups.sort((a,b) => order * (classMinutes(a.rows[0]) - classMinutes(b.rows[0])));
  const bookings = classes.concat(other);
  for (const dest of [...used.keys()].sort((a,b) => minutes(b) - minutes(a))) {
    if (minutes(dest) >= goal) continue;
    const moves = [];
    for (const {rooms, rows} of groups) {
      const src = rows[0].room;
      const size = rows.reduce((n,c) => n + classMinutes(c), 0);
      if (src === dest || minutes(src) <= size || (minutes(src) >= goal && minutes(src) - size < goal)
          || minutes(dest) + size + (peak.get(dest) || 0) > roomWeekMaxHours(dest) * 60 || !rooms.some(r => r.code === dest)) continue;
      if (rows.some(c => bookings.some(o => o.room === dest && o.day === c.day &&
          o.startTime < c.endTime && o.endTime > c.startTime))) continue;
      moves.push({rows, src, size});
      rows.forEach(c => { c.room = dest; });
      used.set(src, minutes(src) - size);
      used.set(dest, minutes(dest) + size);
      if (minutes(dest) >= goal) break;
    }
    if (minutes(dest) < goal) for (const {rows, src, size} of moves) {
      rows.forEach(c => { c.room = src; });
      used.set(src, minutes(src) + size);
      used.set(dest, minutes(dest) - size);
    }
  }
}

function rebalanceCollegeLoads(classes, seed, prepared, termId) {
  const kept = new Set(seed);
  let count = 0;
  const meetings = new Map();
  for (const c of classes) meetings.set(c.instructor, (meetings.get(c.instructor) || 0) + 1);
  const loads = new Map(FACULTY.map(f => [f.name, facultyLoadUnits(f.name, classes) + concurrentLoadUnits(f.name, termId)]));
  const tasks = prepared.tasks.slice().sort((a,b) => a.options - b.options);
  // First spread work, then close small deficits without leaving a donor with a token load.
  for (const finish of [false, true]) for (const task of tasks) {
    const { sec, subj, part } = task;
    if (sectionChosenTeacher(sec, subj.code)) continue;
    const group = classes.filter(c => c.section === sec.code && c.subjectCode === subj.code && classPart(c, subj, sec.program) === part);
    if (!group.length || group.some(c => kept.has(c) || c.locked || c.instructor !== group[0].instructor)) continue;
    const owner = FACULTY.find(f => f.name === group[0].instructor);
    const units = group.reduce((n, c) => n + classUnits(c), 0);
    // Never create a new zero-load teacher by moving their last course.
    if (!owner || meetings.get(owner.name) <= group.length) continue;
    const targets = task.qualified.filter(f => {
      if (f === owner || !facultyTeachesLevel(f, 'tertiary') || loads.get(f.name) + units > facultyMaxUnits(f) + 0.001) return false;
      if (!meetings.get(f.name)) return true;
      const surplus = loads.get(owner.name) - facultyMinUnits(owner);
      if (finish) {
        const need = facultyMinUnits(f) - loads.get(f.name);
        const remaining = loads.get(owner.name) - units;
        if (need <= 0.001 || (f.status !== owner.status && f.status !== 'Part-time')) return false;
        if (surplus >= units - 0.001) return true;
        return surplus < -0.001 && Math.abs(need - units) <= 0.001 &&
          remaining >= 0.75 * facultyMinUnits(owner);
      }
      if (surplus >= -0.001 && surplus < units - 0.001 &&
          loads.get(f.name) + units < facultyMinUnits(f) - 0.001) return false;
      return f.status === owner.status && loads.get(f.name) < facultyMinUnits(f)
        && loads.get(owner.name) - facultyMinUnits(owner) > loads.get(f.name) - facultyMinUnits(f) + units + 0.001;
    });
    if (!targets.length) continue;
    const rest = classes.filter(c => !group.includes(c));
    const calendar = createPlacementCalendar(termId, rest, prepared);
    const priority = f => (meetings.get(f.name) ? 2 : 0) + Number(f.status !== 'Part-time');
    const next = rankGenerationTeachers(task, rest, calendar, units).teachersToTry
      .sort((a, b) => priority(a) - priority(b) || Number(hasLimitedTeachingHours(b)) - Number(hasLimitedTeachingHours(a)) ||
        (finish ? -1 : 1) * ((loads.get(a.name) - facultyMinUnits(a)) - (loads.get(b.name) - facultyMinUnits(b)))).find(f =>
      targets.includes(f) && group.every(c => calendar.canTeach(f, generationMeeting(c.day, timeToMinutes(c.startTime),
        timeToMinutes(c.endTime)), c.room, c.section, false)));
    if (!next) continue;
    group.forEach(c => { c.instructor = next.name; });
    meetings.set(owner.name, meetings.get(owner.name) - group.length);
    meetings.set(next.name, (meetings.get(next.name) || 0) + group.length);
    loads.set(owner.name, loads.get(owner.name) - units);
    loads.set(next.name, loads.get(next.name) + units);
    count++;
  }
  return count;
}

// A repair may never transfer missing hours to a different class or component.
function losesScheduledHours(candidate, best) {
  return candidate.unassigned.some(u => u.minutes > (best.unassigned.find(old =>
    old.section === u.section && old.subjectCode === u.subjectCode && old.part === u.part)?.minutes || 0));
}

// Retry one blocker, then two related groups together, without disturbing locks.
function repairUnplacedClasses(best, seed, activeTerm, replan, compare) {
  const repairs = [];
  const kept = new Set(seed);
  const until = performance.now() + GENERATE_REPAIR_MS;
  const partOf = c => {
    const sec = ACADEMIC_SECTIONS.find(s => s.code === c.section && s.termId === activeTerm.id);
    const subj = sec && curriculumSubjectFor(sec, c.subjectCode, activeTerm.id);
    return subj ? classPart(c, subj, sec.program) : 'lec';
  };

  for (const missing of best.unassigned.slice()) {
    if (performance.now() >= until) break;
    if (!best.unassigned.some(u => u.section === missing.section && u.code === missing.code)) continue;
    const qualified = new Set(FACULTY.filter(f => isFacultyQualified(f, (missing.subjectCode || '').toUpperCase())).map(f => f.name));
    const task = ACADEMIC_SECTIONS.find(s => s.code === missing.section && s.termId === activeTerm.id);
    const subject = task && curriculumSubjectFor(task, missing.subjectCode, activeTerm.id);
    const rooms = new Set(subject ? suitableGenerationRooms(task, subject, missing.part).map(r => r.code) : []);
    const groups = new Map();
    best.classes.forEach(c => {
      if (kept.has(c) || c.locked || !(c.section === missing.section || qualified.has(c.instructor) || rooms.has(c.room))) return;
      const key = `${c.section}|${c.subjectCode}|${partOf(c)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    });
    const candidates = [...groups.values()]
      .sort((a, b) => Number(qualified.has(b[0].instructor)) - Number(qualified.has(a[0].instructor))
        || Number(b[0].section === missing.section) - Number(a[0].section === missing.section))
      .slice(0, REPAIR_MOVES_PER_CLASS);
    const attempts = candidates.slice();
    for (const [i, group] of candidates.slice(0, 5).entries()) {
      for (const other of candidates.slice(i + 1, 6)) attempts.push([...group, ...other]);
    }
    for (const group of attempts) {
      if (performance.now() >= until) break;
      const moved = new Set(group);
      const rest = best.classes.filter(c => !moved.has(c));
      const candidate = replan(rest, missing);
      if (candidate.missing >= best.missing || compare(candidate, best) >= 0) continue;
      if (candidate.unassigned.some(item => item.section === missing.section
        && item.subjectCode === missing.subjectCode && item.part === missing.part)) continue;
      if (losesScheduledHours(candidate, best)) continue;
      repairs.push(missing.section + ' ' + missing.code + ' now fits after replanning ' + group.length + ' meetings');
      Object.assign(best, candidate);
      break;
    }
  }
  return repairs;
}

function repairSectionGaps(best, seed, activeTerm, replan, compare, repairs) {
  const until = performance.now() + GENERATE_REPAIR_MS;
  const kept = new Set(seed);
  const college = termSchoolLevel(activeTerm.id) !== 'shs';
  const sections = new Map(ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id).map(s => [s.code, s]));
  // Interleave sections so one difficult gap cannot consume all retries.
  while (best.gapMinutes && performance.now() < until) {
    const queues = new Map();
    for (const gap of shsSectionGaps(best.classes)) {
      if (gap.sectionBreak) continue;
      const section = sections.get(gap.section);
      if (!section) continue;
      const movable = best.classes.filter(c => c.section === gap.section && !kept.has(c) && !c.locked);
      const edges = movable.filter(c => c.day === gap.day &&
        (timeToMinutes(c.endTime) === gap.from || timeToMinutes(c.startTime) === gap.to));
      const fillers = movable.filter(c => c.day !== gap.day && classMinutes(c) === gap.to - gap.from);
      if (!queues.has(gap.section)) queues.set(gap.section, new Set());
      for (const cls of [...edges, ...fillers]) queues.get(gap.section).add(cls);
    }
    const pending = [...queues.values()].map(q => [...q].slice(0, REPAIR_MOVES_PER_CLASS));
    const tried = new Set();
    let improved = false;
    search: for (let i = 0; i < REPAIR_MOVES_PER_CLASS; i++) {
      for (const queue of pending) {
        if (performance.now() >= until) return;
        const cls = queue[i];
        if (!cls || tried.has(cls)) continue;
        const section = sections.get(cls.section);
        const subject = curriculumSubjectFor(section, cls.subjectCode, activeTerm.id);
        if (!subject) continue;
        const part = classPart(cls, subject, section.program);
        const matches = c => c.section === cls.section && c.subjectCode === cls.subjectCode
          && classPart(c, subject, section.program) === part;
        // Replan a College pair together. Retained meetings constrain its partner.
        const moving = new Set(college ? best.classes.filter(c => matches(c) && !kept.has(c) && !c.locked) : [cls]);
        moving.forEach(c => tried.add(c));
        const priority = { section: cls.section, subjectCode: cls.subjectCode, part };
        const neighbours = best.classes.filter(c => !moving.has(c) && !kept.has(c) && !c.locked
          && [...moving].some(m => m.day === c.day && (c.section === cls.section || c.instructor === m.instructor || c.room === m.room)));
        const attempts = [moving];
        const seen = new Set();
        for (const other of neighbours) {
          const key = other.section + '|' + other.subjectCode;
          if (seen.has(key)) continue;
          seen.add(key);
          const group = best.classes.filter(c => c.section === other.section && c.subjectCode === other.subjectCode && !kept.has(c) && !c.locked);
          attempts.push(new Set([...moving, ...group]));
          if (seen.size >= 3) break;
        }
        if (college) attempts.push(new Set(best.classes.filter(c => c.section === cls.section && !kept.has(c) && !c.locked)));
        for (const released of attempts) {
          if (performance.now() >= until) return;
          const candidate = replan(best.classes.filter(c => !released.has(c)), priority);
          if (candidate.gapMinutes >= best.gapMinutes || compare(candidate, best) >= 0) continue;
          if (losesScheduledHours(candidate, best)) continue;
          Object.assign(best, candidate);
          repairs.push(cls.section + ' ' + cls.subjectCode + ': reduced gaps in the section timetable');
          improved = true;
          break search;
        }
      }
    }
    if (!improved) return;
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
  const pending = new Map();
  for (const task of tasks) {
    if (task.sole) pending.set(task.sole, (pending.get(task.sole) || 0) + task.soleUnits);
  }
  const ordered = tasks.map((task, index) => ({
    task, tie: random ? random() : index,
    priority: first.some(f => f.section === task.sec.code && f.subjectCode === task.subj.code && f.part === task.part) ? 0 : 1
  })).sort((a, b) => a.priority - b.priority || a.task.options - b.task.options || a.task.rank - b.task.rank
    || a.task.rooms.length - b.task.rooms.length || a.tie - b.tie);
  const roomsForTask = planGenerationRooms(activeTerm.id, sections, tasks, calendar, packRooms);
  let nextId = 101;

  for (const { task } of ordered) {
    const { sec, subj, part, partMinutes } = task;
    const kept = seed.filter(c => c.section === sec.code && String(c.subjectCode || '').toUpperCase() === String(subj.code || '').toUpperCase()
      && classPart(c, subj, sec.program) === part);
    if (task.sole) pending.set(task.sole, pending.get(task.sole) - task.soleUnits);
    const remaining = partMinutes - kept.reduce((sum, c) => sum + classMinutes(c), 0);
    if (remaining <= 0) continue;

    const isCollege = task.sectionLevel !== 'shs';
    const pair = isCollege ? collegeMeetingRule(subj, part, kept) : null;
    if (pair?.problem) {
      UNASSIGNED_CLASSES.push({ section: sec.code, code: subjectPartLabel(subj, part), reason: pair.problem,
        subjectCode: subj.code, part, minutes: remaining });
      continue;
    }
    const subjectMinutes = subjectWeeklyMinutes(subj);
    const subjectLoad = subjectLoadUnits(subj, activeTerm.id);
    const partUnits = subjectLoad * remaining / (subjectMinutes || remaining);
    const teachers = rankGenerationTeachers(task, schedules, calendar, partUnits, pending);
    const rooms = roomsForTask(task, remaining);
    const lengths = pair?.lengths || (isCollege ? splitIntoPairMeetings(remaining) : splitIntoMeetings(remaining));
    const alternate = !packRooms || shuffle > 0;
    const days = pair?.days || generationDayPlans(task, lengths.length, shuffle, alternate);
    const suggested = first.filter(c => c.section === sec.code && c.subjectCode === subj.code && c.part === part && c.aiPlaced);
    const search = isCollege
      ? collegePlacementSearch(sec, calendar, rooms, days, lengths, pair?.start, suggested)
      : shsPlacementSearch(sec, calendar, rooms, days, lengths, kept, alternate);
    const placement = tryTeacherLoads(teachers, search, rooms.length);
    if (!placement) {
      const code = subjectPartLabel(subj, part);
      const maxH = task.rooms.length && task.rooms.every(r => r.type === 'CompLab')
        ? COMPLAB_WEEK_MAX_HOURS : ROOM_WEEK_TARGET_HOURS[1];
      const reason = !rooms.length && task.rooms.length
        ? 'No suitable room can fit these hours within the ' + maxH + '-hour weekly maximum.'
        : explainUnplacedTask(task, teachers, remaining, code);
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
  const college = termSchoolLevel(termId) === 'tertiary';
  const preparations = new Map();
  const overlappingLoads = new Map();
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
    if (college) {
      if (!preparations.has(c.instructor)) preparations.set(c.instructor, new Set());
      if (c.subjectCode) preparations.get(c.instructor).add(c.subjectCode.trim().toUpperCase());
      if (!ownTerm) overlappingLoads.set(c.instructor, (overlappingLoads.get(c.instructor) || 0) + classUnits(c));
    }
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
  function requiredPause(section, meeting) {
    const { before, after } = meeting.pause;
    const blocks = sectionBlocks(section, meeting.day);
    if (before && needsSectionPause(blocks, before[1], meeting.to - meeting.from)) return true;
    return after
      && needsSectionPause([...blocks, [meeting.from, meeting.to]], meeting.to, after[1] - after[0]);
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
    return availability.get(key) && sectionGetsBreakIn(sectionBlocks(section, day), from, to)
      && (!healthyOnly || healthyTeacherDay(teacher.name, day, from, to));
  }

  return { track, preparations, overlappingLoads, isBusy, canTeach, requiredPause, sectionBlocks, loadUnits, otherUnits, roomMinutes, sectionRoomUses };
}

function hasLimitedTeachingHours(teacher) {
  return teacher.status === 'Part-time' && teacher.availableDays?.length > 0 && teacher.availableShifts?.length > 0;
}

function suitableGenerationRooms(sec, subj, part) {
  let rooms;
  if (part === 'lab') {
    rooms = ROOMS.filter(r => isLabRoomFor(r, sec.program, subj));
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
          options: sectionChosenTeacher(sec, code) ? 1 : qualified.filter(f => facultyTeachesLevel(f, termSchoolLevel(sec.termId))).length,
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
      const count = Math.max(1, Math.ceil(minutes / (ROOM_WEEK_TARGET_HOURS[0] * 60)));
      const order = rooms.slice().sort((a, b) => (roomMinutes.get(b.code) || 0) - (roomMinutes.get(a.code) || 0)
        || a.code.localeCompare(b.code, undefined, { numeric: true }));
      // Compare the compact plan against a plan using every suitable room.
      budgetRooms[key] = new Set((packRooms ? order.slice(0, count) : rooms).map(r => r.code));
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
    const homeRoom = budget && !packRooms
      ? candidateRooms.find(r => r.code === sec.homeRoom)
      : homeRoomFor(sec, inBudget, part, !!budget);
    const busiestFirst = rooms => packRooms
      ? rooms.slice().sort((a, b) => a.cap - b.cap || (roomMinutes.get(b.code) || 0) - (roomMinutes.get(a.code) || 0))
      : rooms;
    const leastUsedFirst = rooms => rooms.slice().sort((a, b) =>
      (roomMinutes.get(a.code) || 0) - (roomMinutes.get(b.code) || 0) || a.cap - b.cap);
    const budgetOrder = budget ? leastUsedFirst : busiestFirst;
    const ordered = budgetOrder(inBudget);
    const extras = busiestFirst(candidateRooms.filter(r => budget && !budget.has(r.code)));
    const preferred = homeRoom ? [homeRoom, ...ordered.filter(r => r !== homeRoom)] : ordered;
    // Include concurrent bookings when checking the entire meeting group.
    const used = room => roomMinutes.get(room.code) || 0;
    const fits = room => used(room) + remaining <= roomWeekMaxHours(room) * 60;
    const within = preferred.filter(fits);
    const reserve = extras.filter(fits);
    const groups = [];
    if (within.length || reserve.length) {
      const lists = [];
      if (homeRoom && within[0] === homeRoom) lists.push([within.shift()]);
      if (within.length) lists.push(within);
      if (reserve.length) lists.push(reserve);
      groups.push(lists);
    }
    return groups;
  };
}

function rankGenerationTeachers(task, schedules, calendar, partUnits, pending = null) {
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
  const pool = usesChoice ? [chosenTeacher] : candidateTeachers.slice();
  const college = sectionLevel === 'tertiary';
  const teachersToTry = pool.filter(t => {
    if (overloadOf(t) > 0.001) return false;
    if (!college || t.status !== 'Full-time') return true;
    const codes = calendar.preparations.get(t.name);
    const total = (loadUnits.get(t.name) || 0) + (calendar.overlappingLoads.get(t.name) || 0);
    return total + partUnits <= 39.001 && (!codes || codes.size < 4 || codes.has(targetSubjCode.trim()));
  });
  const reserved = t => Math.max(0, (pending?.get(t.name) || 0) + overloadOf(t));
  const newPrep = t => college && t.status === 'Full-time' && !calendar.preparations.get(t.name)?.has(targetSubjCode.trim()) ? 1 : 0;
  const crowdsOutCourse = t => {
    const required = task.requiredCodes?.get(t.name);
    if (!required || !newPrep(t) || required.has(targetSubjCode.trim())) return 0;
    return Number(new Set([...required, ...(calendar.preparations.get(t.name) || [])]).size >= 4);
  };
  teachersToTry.sort((a, b) => crowdsOutCourse(a) - crowdsOutCourse(b) || reserved(a) - reserved(b) || keepsTeacher(a) - keepsTeacher(b)
    || newPrep(a) - newPrep(b) || Number(belowMinimum(b)) - Number(belowMinimum(a))
    || statusRank(a) - statusRank(b) || loadBand(a) - loadBand(b)
    || (b.seasoned ? 1 : 0) - (a.seasoned ? 1 : 0) || usedUnits(a) - usedUnits(b));
  const blocked = !teachersToTry.length ? pool.map(t => {
    const codes = calendar.preparations.get(t.name);
    if (college && t.status === 'Full-time' && codes?.size >= 4 && !codes.has(targetSubjCode.trim())) {
      return t.name + ' already has four preparations (' + [...codes].join(', ') + ')';
    }
    const used = college && t.status === 'Full-time'
      ? Math.max(usedUnits(t), (loadUnits.get(t.name) || 0) + (calendar.overlappingLoads.get(t.name) || 0)) : usedUnits(t);
    return t.name + ' has ' + formatUnits(Math.max(0, facultyMaxUnits(t) - used)) + ' units left, needs ' + formatUnits(partUnits);
  }) : [];
  const unassigned = t => !loadUnits.has(t.name);
  return { teachersToTry, college, blocked, usesChoice, chosenTeacher, belowMinimum, overloadOf, unassigned };
}

// Individual maximums apply to every employment type, including fallback searches.
function tryTeacherLoads({ teachersToTry, belowMinimum, overloadOf, college, unassigned }, search, tierCount) {
  const withinLimit = teachersToTry.filter(t => overloadOf(t) <= 0.001);
  if (college) {
    const full = withinLimit.filter(t => t.status === 'Full-time');
    const part = withinLimit.filter(t => t.status !== 'Full-time');
    // Offer first assignments before repeat loads. For subsequent meetings,
    // prefer part-time at the same slot so scarce paired times stay usable.
    const groups = [part.filter(unassigned), full.filter(unassigned), part.concat(full)];
    for (const allowLargeGap of [false, true]) {
      for (const group of groups) {
        if (!group.length) continue;
        const placement = search(group, allowLargeGap);
        if (placement) return placement;
      }
    }
    return null;
  }
  const below = withinLimit.filter(belowMinimum);
  const others = withinLimit.filter(t => !belowMinimum(t));
  // SHS retains its minimum-load priority.
  for (let tier = 0; tier < tierCount; tier++) {
    for (const group of [below, others]) {
      if (!group.length) continue;
      const placement = search(group, tier);
      if (placement) return placement;
    }
  }
  return null;
}

function generationDayPlans({ sectionLevel, subjIdx, sectionIndex }, count, shuffle, alternate) {
  const pairs = COLLEGE_DAY_PAIRS;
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
      picked.set(key, options.find(m => (!m.pause || calendar.requiredPause(sec.code, m))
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

// Compare section idle time before choosing a room. Inserting a meeting
// into an existing gap can reduce idle time, so its cost can be negative.
function collegePlacementSearch(sec, calendar, roomChoices, dayPlans, lengths, fixedStart, suggested) {
  const [opening, closing] = SHIFT_WINDOWS[sec.shift] || SHIFT_WINDOWS.AM;
  const slots = [];
  for (const days of dayPlans) {
    const blocks = days.map(day => calendar.sectionBlocks(sec.code, day));
    const last = Math.min(closing, LAST_GENERATED_MINUTE) - Math.max(...lengths);
    for (let from = fixedStart ?? opening; from <= last && from >= opening; from += 30) {
      if (fixedStart != null && from !== fixedStart) break;
      const meetings = days.map((day, i) => generationMeeting(day, from, from + lengths[i]));
      if (meetings.some(m => calendar.isBusy('section', m.day, sec.code, m.from, m.to))) continue;
      if (meetings.some((m, i) => !sectionGetsBreakIn(blocks[i], m.from, m.to))) continue;
      let idle = 0, large = false;
      for (const [i, m] of meetings.entries()) {
        let before = -Infinity, after = Infinity;
        for (const [s, e] of blocks[i]) {
          if (e <= from) before = Math.max(before, e);
          if (s >= m.to) after = Math.min(after, s);
        }
        const left = Number.isFinite(before) ? from - before : 0;
        const right = Number.isFinite(after) ? after - m.to : 0;
        if (left > 60 || right > 60) large = true;
        const required = left === BREAK_MINUTES && needsSectionPause(blocks[i], before, lengths[i]);
        idle += Number.isFinite(before) && Number.isFinite(after) ? -lengths[i] : (required ? 0 : left) + right;
      }
      const preferred = suggested.length > 0 && meetings.every(m => suggested.some(c =>
        c.day === m.day && c.startTime === m.start && c.endTime === m.end));
      const late = sec.shift === 'PM' ? 0 : Math.max(0, from + Math.max(...lengths) - NORMAL_DAY_END_MINUTE);
      const load = blocks.reduce((total, list) => total + list.reduce((sum, [s, e]) => sum + e - s, 0), 0);
      slots.push({ meetings, large, idle, from, preferred, late, load });
    }
  }
  slots.sort((a, b) => a.idle - b.idle || a.load - b.load || a.late - b.late
    || a.from - b.from || b.preferred - a.preferred);
  // Pair repairs can supply rooms directly, bypassing the initial room plan.
  const minutes = lengths.reduce((sum, n) => sum + n, 0);
  const rooms = roomChoices.flat(2).filter(r =>
    (calendar.roomMinutes.get(r.code) || 0) + minutes <= roomWeekMaxHours(r) * 60);
  if (!rooms.length) return () => null;
  return function findPairedPlacement(teachers, large) {
    for (const slot of slots) {
      if (slot.large !== large) continue;
      const { meetings } = slot;
      if (slot.preferred) {
        const candidate = suggested.find(c => c.day === meetings[0].day);
        const roomObj = rooms.find(r => r.code === candidate.room);
        const teacherObj = teachers.find(t => t.name === candidate.instructor);
        if (roomObj && teacherObj && meetings.every(m => calendar.canTeach(teacherObj, m, roomObj.code, sec.code, false))) {
          return { meetings, roomObj, teacherObj };
        }
      }
      const roomObj = rooms.find(r => meetings.every(m => !calendar.isBusy('room', m.day, r.code, m.from, m.to)));
      if (!roomObj) continue;
      for (const healthyOnly of [true, false]) {
        const teacherObj = teachers.find(t => meetings.every(m => calendar.canTeach(t, m, roomObj.code, sec.code, healthyOnly)));
        if (teacherObj) return { meetings, teacherObj, roomObj };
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
  if (!teachersToTry.length && teachers.blocked?.length) {
    return 'No eligible capacity in this draft. ' + teachers.blocked.join('. ') + '.';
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
    + `Check rooms, teacher availability (${names(teachersToTry)}) and the required section 1-hour break after 6 hours.${blockHint}`;
}
