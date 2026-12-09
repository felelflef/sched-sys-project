function openConfirmRegenerateModal() {
  const modal = document.getElementById('confirmRegenerateModal');
  if (modal) modal.style.display = 'flex';
}

function closeConfirmRegenerateModal() { closeModal('confirmRegenerateModal'); }

// generate button: build the term timetable around locked classes, save it (the old one is kept for undo)
async function executeGenerateBaseline() {
  closeConfirmRegenerateModal();
  const { activeTerm: termToGenerate } = getActiveAcademicContext();
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (termToGenerate.startDate && termToGenerate.startDate <= today && activeTermClasses().length > 0) {
    const started = new Date(`${termToGenerate.startDate}T00:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const ok = await askConfirm(`${termToGenerate.termName} started on ${started}, so teachers and students may already be following its timetable. Generate replaces all of its classes (locked classes stay where they are).\n\nTo change only some classes, for example when a teacher is away, open those classes and edit them instead.`,
      { title: 'Replace the timetable of a term that has started?', confirmLabel: 'Replace the Timetable', danger: true });
    if (!ok) return;
  }
  const generateBtn = document.getElementById('btnGenerate');
  if (generateBtn?.disabled) return;
  const generateBtnHtml = generateBtn ? generateBtn.innerHTML : '';
  if (generateBtn) { generateBtn.disabled = true; generateBtn.textContent = 'Generating…'; }
  try {
    if (!IS_STANDALONE) {
      await flushScheduleSave();
      await loadServerState();
    }
    await new Promise(resolve => setTimeout(resolve, 50));
    const { activeSy, activeTerm } = getActiveAcademicContext();
    if (activeTerm.id !== termToGenerate.id) return;
    const expectedVersion = activeTerm.scheduleVersion;
    const sectionsToSchedule = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
    if (!sectionsToSchedule.length) {
      alert(`No academic sections found for ${activeTerm.termName} (${activeSy.yearCode}).\n\nPlease go to Step 4 (Create Sections) to create sections before generating a schedule.`);
      return;
    }

    const previousUnassigned = UNASSIGNED_CLASSES;
    const previousReport = LAST_GENERATE_REPORT;
    let newSchedules, unassigned, report;
    try {
      newSchedules = generateBestSchedules({ seed: activeTermClasses().filter(c => c.locked) });
      unassigned = UNASSIGNED_CLASSES;
      report = LAST_GENERATE_REPORT;
    } finally {
      UNASSIGNED_CLASSES = previousUnassigned;
      LAST_GENERATE_REPORT = previousReport;
    }

    if (termSchoolLevel(activeTerm.id) === 'shs') {
      const breakIssue = shsDraftBreakIssue(newSchedules, activeTerm.id);
      if (breakIssue) { alert(breakIssue); return; }
      const issues = shsDraftIssues(newSchedules, unassigned, activeTerm.id);
      if (!newSchedules.length) {
        alert(`No SHS classes could be placed.\n\n${issues.slice(0, 8).join('\n')}`);
        return;
      }
      if (issues.length && !(await askConfirm(`${issues.slice(0, 8).join('\n')}${issues.length > 8 ? `\n${issues.length - 8} more to review in the generated results.` : ''}`,
        { title: 'Review the SHS timetable before saving', confirmLabel: 'Save This Draft' }))) return;
      if (getActiveAcademicContext().activeTerm.id !== activeTerm.id) return;
    }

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
    if (generateBtn) { generateBtn.disabled = false; generateBtn.innerHTML = generateBtnHtml; }
  }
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
  const under = teaching.filter(f => loadOf(f) < facultyMinUnits(f) - 0.001);
  const level = termSchoolLevel(activeTerm.id);
  const idle = FACULTY.filter(f => facultyTeachesLevel(f, level) && !teaching.includes(f)).length;
  const [minRoomHours, maxRoomHours] = ROOM_WEEK_TARGET_HOURS;
  const roomHours = {};
  classes.forEach(c => { roomHours[c.room] = (roomHours[c.room] || 0) + (timeToMinutes(c.endTime) - timeToMinutes(c.startTime)) / 60; });
  const usedRooms = Object.keys(roomHours).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const roomsInTarget = usedRooms.filter(r => roomHours[r] >= minRoomHours && roomHours[r] <= maxRoomHours);
  const roomsUnder = usedRooms.filter(r => roomHours[r] < minRoomHours);
  const roomsOver = usedRooms.filter(r => roomHours[r] > maxRoomHours);
  const freeRooms = ROOMS.length - usedRooms.length;
  const roomList = list => list.map(r => `${escapeHtml(r)} (${formatUnits(roomHours[r])} hrs)`).join(', ');
  const pmSectionCodes = new Set(sections.filter(s => s.shift === 'PM').map(s => s.code));
  const hoursAfterFive = list => list.reduce((sum, c) => sum + Math.max(0, timeToMinutes(c.endTime) - Math.max(timeToMinutes(c.startTime), NORMAL_DAY_END_MINUTE)) / 60, 0);
  const lateHours = hoursAfterFive(classes.filter(c => !pmSectionCodes.has(c.section)));
  const pmEveningHours = hoursAfterFive(classes.filter(c => pmSectionCodes.has(c.section)));
  const names = list => list.slice(0, 3).map(f => escapeHtml(f.name)).join(', ') + (list.length > 3 ? ` and ${list.length - 3} more` : '');
  const line = (ok, text) => `<li class="${ok ? 'ok' : 'warn'}"><span aria-hidden="true">${ok ? '✓' : '!'}</span> ${text}</li>`;
  const report = LAST_GENERATE_REPORT && LAST_GENERATE_REPORT.termId === activeTerm.id ? LAST_GENERATE_REPORT : null;
  LAST_GENERATE_REPORT = null;
  const reportHtml = !report ? '' : (report.tries > 1 ? line(true, `Built the timetable ${report.tries} ways and kept the best one`) : '')
    + report.repairs.map(text => line(true, `Moved a class: ${escapeHtml(text)}`)).join('');
  const gaps = level === 'shs' ? shsSectionGaps(classes, concurrentClasses(activeTerm.id)) : [];
  const listHtml = `
      ${line(true, `${classes.length} classes placed; ${sections.length - short.length} of ${sections.length} sections fully scheduled`)}
      ${line(short.length === 0, short.length === 0 ? 'Every required hour is on the timetable' : `${short.length} section${short.length === 1 ? ' is' : 's are'} still missing hours; the list below says why`)}
      ${reportHtml}
      ${level === 'tertiary'
        ? line(true, `${saturday.size} section${saturday.size === 1 ? ' has' : 's have'} Saturday classes (Wed–Sat pair)`)
        : line(saturday.size === 0, saturday.size === 0 ? 'No Saturday classes' : `${saturday.size} section${saturday.size === 1 ? ' has' : 's have'} Saturday classes`)}
      ${over.length ? over.map(warning => line(false, escapeHtml(generatedLoadMessage(warning, activeTerm.id)))).join('') : line(true, 'No teacher is over their maximum load')}
      ${gaps.map(gap => line(gap.teacherBreak, escapeHtml(shsGapMessage(gap)))).join('')}
      ${line(under.length === 0, under.length === 0 ? 'Every teacher with classes reaches their minimum load' : `Under their minimum load: ${under.length} teacher${under.length === 1 ? '' : 's'} (${names(under)})`)}
      ${idle > 0 ? line(false, `${idle} ${level === 'shs' ? 'SHS' : 'College'} teacher${idle === 1 ? ' has' : 's have'} no classes this term`) : ''}
      ${line(roomsUnder.length === 0 && roomsOver.length === 0, `${roomsInTarget.length} of ${usedRooms.length} rooms in use have ${minRoomHours}–${maxRoomHours} class hours a week${freeRooms > 0 ? `; ${freeRooms} ${freeRooms === 1 ? 'room is' : 'rooms are'} free all week` : ''}`)}
      ${roomsUnder.length ? line(false, `Under ${minRoomHours} hours: ${roomList(roomsUnder)}`) : ''}
      ${roomsUnder.length && level === 'tertiary' && typeof roomMergeLinesHtml === 'function' ? roomMergeLinesHtml() : ''}
      ${roomsOver.length ? line(false, `Over ${maxRoomHours} hours (classes after 5:00 PM): ${roomList(roomsOver)}`) : ''}
      ${level === 'tertiary' ? line(lateHours === 0, lateHours === 0 ? 'Every AM and MIDSHIFT class ends by 5:00 PM' : `${formatUnits(lateHours)} AM or MIDSHIFT class hours run after 5:00 PM`) : ''}
      ${level === 'tertiary' && pmEveningHours > 0 ? line(true, `${formatUnits(pmEveningHours)} PM-section class hours use 5:00 to 7:00 PM, inside their shift`) : ''}`;
  const toCheck = (listHtml.match(/class="warn"/g) || []).length;
  box.innerHTML = `
    <div class="generate-summary-head">
      <div><strong>Results for ${escapeHtml(activeTerm.termName)} ${escapeHtml(activeSy.yearCode)}:</strong>
        ${classes.length} classes placed, ${sections.length - short.length} of ${sections.length} sections fully scheduled${toCheck ? `, <span class="generate-summary-warn">${toCheck} thing${toCheck === 1 ? '' : 's'} to check</span>` : ''}</div>
      <button type="button" class="btn btn-outline btn-sm" onclick="document.getElementById('generateSummary').hidden = true" aria-label="Close the results">Close</button></div>
    <details class="generate-summary-details" ontoggle="this.querySelector('summary').textContent = this.open ? 'Hide details' : 'Show details'">
      <summary>Show details</summary>
      <ul class="generate-summary-list">${listHtml}
      </ul>
      <div class="generate-summary-actions">
        <button type="button" class="btn btn-outline" onclick="switchPage('reports')">Open Schedule Overview</button>
        <button type="button" class="btn btn-outline" onclick="switchPage('viewer')">View Timetables</button>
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
  const formatLoad = value => +value.toFixed(3);
  return `${teacher}: ${formatLoad(assigned)} of ${formatLoad(limit)} ${unit} (${formatLoad(assigned - limit)} over)`;
}

function shsGapMessage({ section, day, from, to, teacherBreak, betweenLocked }) {
  const time = `${formatTime12(minutesToTime(from))} to ${formatTime12(minutesToTime(to))}`;
  const reason = teacherBreak ? 'required teacher break' : `gap between classes${betweenLocked ? ' (both locked)' : ''}`;
  return `${section} on ${day}, ${time}: ${reason}`;
}

function shsDraftIssues(classes, unassigned, termId) {
  return [
    ...unassigned.map(item => `${item.section} ${item.code}: ${item.reason}`),
    ...shsSectionGaps(classes, concurrentClasses(termId)).filter(gap => !gap.teacherBreak).map(shsGapMessage)
  ];
}

function shsDraftBreakIssue(classes, termId) {
  const byTeacherDay = new Map();
  for (const c of [...classes, ...concurrentClasses(termId)]) {
    const key = `${c.instructor}|${c.day}`;
    if (!byTeacherDay.has(key)) byTeacherDay.set(key, []);
    byTeacherDay.get(key).push([timeToMinutes(c.startTime), timeToMinutes(c.endTime)]);
  }
  for (const c of classes) {
    if (!teacherGetsBreakIn(byTeacherDay.get(`${c.instructor}|${c.day}`), timeToMinutes(c.startTime), timeToMinutes(c.endTime), SHS_MAX_STRETCH_MINUTES)) {
      return `${c.instructor} on ${c.day} has a teaching stretch over 4.5 hours without a 1-hour break. Review locked classes and overlapping terms before generating again.`;
    }
  }
  return null;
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
          const free = !blocks.some(([start, end]) => start < to && end > from);
          const earlier = blocks.filter(([, end]) => end <= from);
          teacherBreak = free && !teacherGetsBreakIn(earlier, from, from + classMinutes(right), SHS_MAX_STRETCH_MINUTES);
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

window.undoLastGenerate = async function() {
  const { activeTerm } = getActiveAcademicContext();
  if (!(await askConfirm(`The current ${activeTerm.termName} schedule will be replaced with the one saved before the last generate. You can undo this too.`, { title: 'Undo the last generate?', confirmLabel: 'Restore Schedule' }))) return;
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
};

function refreshUnassignedBanner() {
  const banner = document.getElementById('unassignedBanner');
  const list = document.getElementById('unassignedList');
  if (!banner || !list) return;
  const { activeTerm } = getActiveAcademicContext();
  const sections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
  const missing = sections.flatMap(section => sectionSubjectProgress(section)
    .filter(p => p.scheduledMinutes < p.requiredMinutes)
    .map(p => ({ section, ...p })));

  if (!canEditSchedule() || missing.length === 0 || activeTermClasses().length === 0) {
    UNASSIGNED_CLASSES = [];
    banner.classList.remove('show');
    list.innerHTML = '';
    return;
  }

  generateSmartBaselineSchedules({ seed: activeTermClasses() });
  const trialReasons = UNASSIGNED_CLASSES;
  const hours = minutes => +(minutes / 60).toFixed(1);
  UNASSIGNED_CLASSES = missing.map(m => {
    const code = m.label;
    const trial = trialReasons.find(u => u.section === m.section.code && u.code === code);
    let reason;
    if (m.scheduledMinutes > 0) {
      reason = `Only ${hours(m.scheduledMinutes)} of ${hours(m.requiredMinutes)} hrs a week are scheduled. Add the remaining time manually or run Generate.`;
    } else if (trial) {
      reason = trial.reason;
    } else {
      reason = 'Not scheduled yet, but a clash-free time is now available. Run Generate or add it manually.';
    }
    return { section: m.section.code, code, reason };
  });

  list.innerHTML = UNASSIGNED_CLASSES.map(u => `
    <li><strong>${escapeHtml(u.section)} - ${escapeHtml(u.code)}:</strong> ${escapeHtml(u.reason)}</li>
  `).join('');
  const count = UNASSIGNED_CLASSES.length;
  document.getElementById('unassignedSummary').textContent =
    `${count} subject${count === 1 ? " doesn't" : "s don't"} have their full weekly hours on the schedule yet.`;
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

// several placement runs; keep the one with the fewest missing hours, then fewest rooms, then fewest late hours
function generateBestSchedules({ seed = [], preferred = [] } = {}) {
  const { activeTerm } = getActiveAcademicContext();
  const level = termSchoolLevel(activeTerm.id);
  const alongside = level === 'shs' ? concurrentClasses(activeTerm.id) : [];
  const measure = (classes, packRooms) => ({
    classes,
    packRooms,
    unassigned: UNASSIGNED_CLASSES,
    missing: UNASSIGNED_CLASSES.reduce((sum, item) => sum + item.minutes, 0),
    gapMinutes: level === 'shs' ? shsSectionGaps(classes, alongside).reduce((sum, g) => sum + (g.teacherBreak ? 0 : g.to - g.from), 0) : 0,
    overload: generatedLoadWarnings(classes, activeTerm.id).reduce((sum, row) => sum + row.assigned - row.limit, 0),
    late: lateTimetableMinutes(classes, level)
  });
  const compare = (a, b) => a.missing - b.missing || a.gapMinutes - b.gapMinutes || a.overload - b.overload
    || b.packRooms - a.packRooms || a.late - b.late;
  const runOnce = (options, extra = []) => {
    const classes = generateSmartBaselineSchedules({ seed: [...seed, ...extra], ...options });
    return measure(classes, options.packRooms);
  };

  let best = runOnce({ packRooms: true }, preferred);
  let tries = 1;
  const consider = run => { tries++; if (compare(run, best) < 0) best = run; };
  if (preferred.length) consider(runOnce({ packRooms: true }));
  if (best.missing || best.gapMinutes || best.overload) consider(runOnce({ packRooms: false }));
  const retryUntil = performance.now() + GENERATE_RETRY_MS;
  for (let shuffle = 1; tries < GENERATE_MAX_TRIES && performance.now() < retryUntil && (best.missing || best.gapMinutes || best.overload || best.late); shuffle++) {
    consider(runOnce({ packRooms: true, shuffle }));
    if ((best.missing || best.gapMinutes) && tries < GENERATE_MAX_TRIES && performance.now() < retryUntil) consider(runOnce({ packRooms: false, shuffle }));
  }

  const repairs = repairUnplacedClasses(best, seed, activeTerm, measure, compare);
  if (level === 'shs' && best.gapMinutes) repairShsSectionGaps(best, seed, activeTerm, alongside, measure, compare, repairs);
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
function repairUnplacedClasses(best, seed, activeTerm, measure, compare) {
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
      const classes = generateSmartBaselineSchedules({
        seed: rest, packRooms: best.packRooms,
        first: [{ section: missing.section, subjectCode: missing.subjectCode, part: missing.part }]
      });
      const candidate = measure(classes, best.packRooms);
      if (compare(candidate, best) >= 0) continue;
      const restSet = new Set(rest);
      const movedTo = classes.filter(c => !restSet.has(c) && c.section === group[0].section && c.subjectCode === group[0].subjectCode);
      repairs.push(`${missing.section} ${missing.code} now fits: ${group[0].section} ${group[0].subjectCode} (${group[0].instructor}) moved from ${meetingsText(group)}`
        + (movedTo.length ? ` to ${meetingsText(movedTo)}` : ''));
      Object.assign(best, candidate);
      break;
    }
  }
  return repairs;
}

function repairShsSectionGaps(best, seed, activeTerm, alongside, measure, compare, repairs) {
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
      const classes = generateSmartBaselineSchedules({ seed: rest, packRooms: best.packRooms,
        first: [{ section: cls.section, subjectCode: cls.subjectCode, part }] });
      const candidate = measure(classes, best.packRooms);
      if (candidate.gapMinutes < best.gapMinutes && compare(candidate, best) < 0) {
        Object.assign(best, candidate);
        repairs.push(`${cls.section} ${cls.subjectCode}: reduced gaps in the section's timetable`);
        break;
      }
    }
  }
}

// one placement run: every section subject goes into paired-day slots inside the section shift
function generateSmartBaselineSchedules({ seed = [], packRooms = true, shuffle = 0, first = [] } = {}) {
  UNASSIGNED_CLASSES = [];
  const schedules = [...seed];

  const { activeTerm: generatorTerm } = getActiveAcademicContext();
  const isShsTerm = termSchoolLevel(generatorTerm.id) === 'shs';
  const otherTermClasses = concurrentClasses(generatorTerm.id);
  const otherTermUnits = {};
  const otherUnits = name => (otherTermUnits[name] ??= concurrentLoadUnits(name, generatorTerm.id));
  const busy = new Map();
  const shsTeacherBlocks = new Map();
  const busyKey = (kind, day, key) => `${kind}|${day}|${key}`;
  const addBusy = (kind, day, key, start, end) => {
    const k = busyKey(kind, day, key);
    if (!busy.has(k)) busy.set(k, []);
    busy.get(k).push([start, end]);
  };
  const isBusy = (kind, day, key, start, end) => (busy.get(busyKey(kind, day, key)) || []).some(([s, e]) => start < e && end > s);
  const loadUnits = new Map();
  const roomMinutes = new Map();
  const sectionRoomUses = new Map();
  const teacherDayMinutes = new Map();
  function track(c, units, ownTerm) {
    const start = timeToMinutes(c.startTime);
    const end = timeToMinutes(c.endTime);
    addBusy('room', c.day, c.room, start, end);
    addBusy('teacher', c.day, c.instructor, start, end);
    if (!isShsTerm && !ownTerm && termSchoolLevel(c.termId) === 'shs') {
      const key = busyKey('teacher', c.day, c.instructor);
      if (!shsTeacherBlocks.has(key)) shsTeacherBlocks.set(key, []);
      shsTeacherBlocks.get(key).push([start, end]);
    }
    const dayKey = `${c.termId || generatorTerm.id}|${c.instructor}|${c.day}`;
    teacherDayMinutes.set(dayKey, (teacherDayMinutes.get(dayKey) || 0) + end - start);
    roomMinutes.set(c.room, (roomMinutes.get(c.room) || 0) + end - start);
    if (!ownTerm) return;
    addBusy('section', c.day, c.section, start, end);
    loadUnits.set(c.instructor, (loadUnits.get(c.instructor) || 0) + units);
    sectionRoomUses.set(`${c.section}|${c.room}`, (sectionRoomUses.get(`${c.section}|${c.room}`) || 0) + 1);
  }
  schedules.forEach(c => track(c, classUnits(c), true));
  otherTermClasses.forEach(c => track(c, 0, false));

  const alongsideTermIds = concurrentTermIds(generatorTerm.id);
  function healthyTeacherDay(teacherName, day, start, end) {
    const minutesIn = termId => teacherDayMinutes.get(`${termId}|${teacherName}|${day}`) || 0;
    const otherTerms = Math.max(0, ...alongsideTermIds.map(minutesIn));
    return isHealthyTeacherDay(busy.get(busyKey('teacher', day, teacherName)) || [], start, end, minutesIn(generatorTerm.id) + otherTerms);
  }
  function teacherGetsBreak(teacherName, day, start, end) {
    const key = busyKey('teacher', day, teacherName);
    return teacherGetsBreakIn(busy.get(key) || [], start, end,
      isShsTerm ? SHS_MAX_STRETCH_MINUTES : MAX_STRETCH_MINUTES, shsTeacherBlocks.get(key));
  }

  function roomGap(room, day, start, end) {
    const blocks = busy.get(busyKey('room', day, room)) || [];
    if (blocks.length === 0) return 60;
    return Math.min(...blocks.map(([s, e]) => e <= start ? start - e : s >= end ? s - end : 0));
  }

  const workDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function hasOverlap(day, start, end, room, teacher, section) {
    const sMin = timeToMinutes(start);
    const eMin = timeToMinutes(end);
    return isBusy('room', day, room, sMin, eMin) || isBusy('teacher', day, teacher, sMin, eMin) || isBusy('section', day, section, sMin, eMin);
  }

  const { activeSy, activeTerm } = getActiveAcademicContext();
  const sectionsToSchedule = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);

  let schedCounter = 100;

  const limitedHours = t => t.status === 'Part-time' && (t.availableDays || []).length > 0 && (t.availableShifts || []).length > 0;
  const partTimeRanks = {};
  const partTimeRank = subj => {
    const code = (subj.code || '').toUpperCase();
    if (partTimeRanks[code] === undefined) {
      const partTimers = FACULTY.filter(f => f.status === 'Part-time' && isFacultyQualified(f, code));
      partTimeRanks[code] = partTimers.some(limitedHours) ? 0 : partTimers.length > 0 ? 1 : 2;
    }
    return partTimeRanks[code];
  };
  function roomsFor(sec, subj, part) {
    let rooms;
    if (part === 'lab') {
      rooms = ROOMS.filter(r => isLabRoomFor(r, sec.program));
    } else if (subj.type === 'pe') {
      rooms = ROOMS.filter(r => r.code === 'LR-103' || r.type === 'Lecture');
    } else {
      rooms = ROOMS.filter(r => r.type === 'Lecture' && r.cap >= sec.studentCount);
    }
    return rooms.filter(r => !roomFitProblem(r, subj, sec));
  }

  const workItems = [];
  sectionsToSchedule.forEach(sec => {
    CURRICULUM_SUBJECTS.filter(s => s.isIncluded !== false && s.termId === activeTerm.id && s.program === sec.program && Number(s.year) === Number(sec.year))
      .forEach((subj, subjIdx) => subjectParts(subj).forEach(({ part, minutes }) =>
        workItems.push({ sec, subj, subjIdx, part, partMinutes: minutes, order: workItems.length })));
  });
  const random = shuffle ? seededRandom(shuffle) : null;
  workItems.forEach(item => {
    item.roomChoices = roomsFor(item.sec, item.subj, item.part).length;
    item.tie = random ? random() : item.order;
    item.first = first.some(f => f.section === item.sec.code && f.subjectCode === item.subj.code && f.part === item.part) ? 0 : 1;
  });
  workItems.sort((a, b) => a.first - b.first || partTimeRank(a.subj) - partTimeRank(b.subj) || a.roomChoices - b.roomChoices || a.tie - b.tie);

  const ROOM_FILL_MINUTES = ROOM_WEEK_TARGET_HOURS[1] * 60;
  const roomGroupKey = rooms => rooms.map(r => r.code).sort().join('|');
  const budgetRooms = {};
  if (termSchoolLevel(activeTerm.id) === 'tertiary') {
    const groupNeed = {};
    workItems.forEach(item => {
      const rooms = roomsFor(item.sec, item.subj, item.part);
      const group = groupNeed[roomGroupKey(rooms)] = groupNeed[roomGroupKey(rooms)] || { rooms, minutes: 0 };
      group.minutes += item.partMinutes;
    });
    Object.entries(groupNeed).forEach(([key, { rooms, minutes }]) => {
      const count = Math.max(1, Math.ceil(minutes / ROOM_FILL_MINUTES));
      const order = rooms.slice().sort((a, b) => (roomMinutes.get(b.code) || 0) - (roomMinutes.get(a.code) || 0)
        || a.code.localeCompare(b.code, undefined, { numeric: true }));
      budgetRooms[key] = new Set(order.slice(0, count).map(r => r.code));
    });
  }

  const sectionNeed = {};
  workItems.forEach(({ sec, part, partMinutes }) => {
    const need = sectionNeed[sec.code] = sectionNeed[sec.code] || { lec: 0, lab: 0 };
    need[part === 'lab' ? 'lab' : 'lec'] += partMinutes;
  });

  const autoHomeRooms = {};
  function homeRoomFor(sec, candidateRooms, part, balance = false) {
    const chosen = candidateRooms.find(r => r.code === sec.homeRoom);
    if (chosen) return chosen;
    const mine = autoHomeRooms[sec.code] = autoHomeRooms[sec.code] || {};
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
    const pick = candidateRooms.slice().sort(balance && packRooms
      ? (a, b) => usedBySection(b.code) - usedBySection(a.code) || a.cap - b.cap || spare(b.code) - spare(a.code)
      : packRooms
      ? (a, b) => usedBySection(b.code) - usedBySection(a.code)
        || (spare(b.code) >= 0) - (spare(a.code) >= 0) || a.cap - b.cap
        || (spare(a.code) >= 0 ? spare(a.code) - spare(b.code) : spare(b.code) - spare(a.code))
      : (a, b) => usedBySection(b.code) - usedBySection(a.code)
        || homeSections(a.code).length - homeSections(b.code).length || (roomMinutes.get(a.code) || 0) - (roomMinutes.get(b.code) || 0))[0];
    if (pick) mine[pick.type] = pick.code;
    return pick || null;
  }

  workItems.forEach(({ sec, subj, subjIdx, part, partMinutes }) => {
    {
      const keptMeetings = seed.filter(c => c.section === sec.code && c.subjectCode === subj.code && classPart(c, subj, sec.program) === part);
      const keptMinutes = keptMeetings.reduce((sum, c) => sum + classMinutes(c), 0);
      if (keptMinutes >= partMinutes) return;
      partMinutes -= keptMinutes;
      let placed = false;
      const partLabel = subjectPartLabel(subj, part);

      const candidateRooms = roomsFor(sec, subj, part);

      const targetSubjCode = (subj.code || '').toUpperCase();
      const sectionLevel = termSchoolLevel(sec.termId);
      const qualifiedAnyLevel = FACULTY.filter(f => isFacultyQualified(f, targetSubjCode));
      const candidateTeachers = qualifiedAnyLevel.filter(f => facultyTeachesLevel(f, sectionLevel));
      const hasQualifiedFaculty = candidateTeachers.length > 0;

      const secShift = sec.shift || 'AM';
      let shiftSlots = [];
      if (secShift === 'AM') {
        shiftSlots = [{ start: '07:00', end: '08:30' }, { start: '08:30', end: '10:00' }, { start: '10:00', end: '11:30' }, { start: '10:30', end: '12:00' }, { start: '11:30', end: '13:00' }, { start: '07:30', end: '09:30' }, { start: '08:00', end: '10:00' }, { start: '08:30', end: '11:00' }, { start: '09:00', end: '11:00' }, { start: '10:00', end: '12:00' }];
      } else if (secShift === 'MIDSHIFT') {
        shiftSlots = [{ start: '10:00', end: '11:30' }, { start: '11:30', end: '13:00' }, { start: '13:00', end: '14:30' }, { start: '14:30', end: '16:00' }, { start: '14:00', end: '15:30' }, { start: '10:30', end: '12:30' }, { start: '12:00', end: '14:00' }, { start: '13:30', end: '15:30' }, { start: '14:00', end: '16:00' }];
      } else if (secShift === 'PM') {
        shiftSlots = [{ start: '17:30', end: '19:00' }, { start: '16:00', end: '17:30' }, { start: '17:00', end: '18:30' }, { start: '14:30', end: '16:00' }, { start: '13:00', end: '14:30' }, { start: '17:00', end: '19:00' }, { start: '16:00', end: '18:00' }, { start: '15:30', end: '17:30' }, { start: '15:00', end: '17:00' }, { start: '14:30', end: '16:30' }];
      }

      const isCollege = sectionLevel !== 'shs';
      const DAY_PAIRS = [['Mon', 'Thu'], ['Tue', 'Fri'], ['Wed', 'Sat']];
      const pairTurn = subjIdx + sectionsToSchedule.indexOf(sec) + shuffle;
      const orderedDayPairs = DAY_PAIRS.map((_, i) => DAY_PAIRS[(pairTurn + i) % DAY_PAIRS.length]);

      const weeklyMinutes = partMinutes;
      const subjectMinutes = subjectWeeklyMinutes(subj);
      const meetingLengths = isCollege ? splitIntoPairMeetings(weeklyMinutes) : splitIntoMeetings(weeklyMinutes);

      const DAY_TRIPLES = sectionLevel === 'shs'
        ? [['Mon', 'Wed', 'Fri'], ['Tue', 'Thu', 'Fri'], ['Mon', 'Wed', 'Thu'], ['Tue', 'Wed', 'Fri'], ['Mon', 'Tue', 'Thu']]
        : [['Mon', 'Wed', 'Fri'], ['Tue', 'Thu', 'Sat']];
      const orderedTriples = DAY_TRIPLES.map((_, i) => DAY_TRIPLES[(subjIdx + i) % DAY_TRIPLES.length]);

      const singleDays = workDays.map((_, i) => [workDays[(pairTurn + i) % workDays.length]]);
      const dayPlans = isCollege
        ? (meetingLengths.length === 1 ? singleDays : meetingLengths.length === 2 ? orderedDayPairs : dayCombinations(workDays, meetingLengths.length))
        : meetingLengths.length === 1
          ? [['Wed'], ['Sat'], ['Fri'], ['Thu'], ['Tue'], ['Mon']]
          : [...(meetingLengths.length === 2 ? [DAY_PAIRS[subjIdx % 2], DAY_PAIRS[(subjIdx + 1) % 2], ['Wed', 'Sat']] : orderedTriples), ...dayCombinations(workDays, meetingLengths.length)];
      if (sectionLevel === 'shs') dayPlans.sort((a, b) => a.includes('Sat') - b.includes('Sat'));

      const firstLength = meetingLengths[0];
      const startsFor = (slots, fromMin, toMin) => {
        const starts = slots.filter(s => timeToMinutes(s.end) - timeToMinutes(s.start) === firstLength).map(s => s.start);
        for (let m = fromMin; m + firstLength <= toMin; m += 30) starts.push(minutesToTime(m));
        return [...new Set(starts)];
      };
      const [shiftFrom, shiftTo] = SHIFT_WINDOWS[secShift] || SHIFT_WINDOWS.AM;
      const shiftStarts = startsFor(shiftSlots, shiftFrom, Math.min(shiftTo, LAST_GENERATED_MINUTE));
      const inShiftStarts = secShift === 'PM' ? shiftStarts.reverse() : shiftStarts;

      const subjectLoad = subjectLoadUnits(subj, activeTerm.id);
      const partUnits = subjectLoad * weeklyMinutes / (subjectMinutes || weeklyMinutes);
      const usedUnits = t => loadUnits.get(t.name) || 0;
      const statusRank = t => limitedHours(t) ? 0 : t.status === 'Part-time' ? 1 : 2;
      const underMin = t => usedUnits(t) < facultyMinUnits(t) ? 0 : 1;
      const loadBand = t => Math.floor(usedUnits(t) / 3);
      const otherPartTeacher = (schedules.find(c => c.section === sec.code && c.subjectCode === subj.code) || {}).instructor;
      const keepsTeacher = t => t.name === otherPartTeacher ? 0 : 1;
      const chosenTeacher = sectionChosenTeacher(sec, targetSubjCode);
      const usesChoice = !!chosenTeacher && candidateTeachers.includes(chosenTeacher);
      const overloadOf = t => usedUnits(t) + otherUnits(t.name) + partUnits - facultyMaxUnits(t);
      const teachersToTry = (usesChoice ? [chosenTeacher] : candidateTeachers.slice())
        .sort((a, b) => keepsTeacher(a) - keepsTeacher(b) || statusRank(a) - statusRank(b) || underMin(a) - underMin(b)
          || loadBand(a) - loadBand(b) || (b.seasoned ? 1 : 0) - (a.seasoned ? 1 : 0) || usedUnits(a) - usedUnits(b));

      const budget = budgetRooms[roomGroupKey(candidateRooms)];
      const inBudget = budget ? candidateRooms.filter(r => budget.has(r.code)) : candidateRooms;
      const homeRoom = homeRoomFor(sec, inBudget, part, !!budget);
      const busiestFirst = rooms => packRooms
        ? rooms.slice().sort((a, b) => a.cap - b.cap || (roomMinutes.get(b.code) || 0) - (roomMinutes.get(a.code) || 0))
        : rooms;
      const leastUsedFirst = rooms => rooms.slice().sort((a, b) => a.cap - b.cap || (roomMinutes.get(a.code) || 0) - (roomMinutes.get(b.code) || 0));
      const budgetOrder = budget && packRooms ? leastUsedFirst : busiestFirst;
      const budgetRoomLists = homeRoom ? [[homeRoom], budgetOrder(inBudget)] : [budgetOrder(inBudget)];
      const extraRooms = candidateRooms.filter(r => !inBudget.includes(r));
      const extraRoomLists = extraRooms.length ? [busiestFirst(extraRooms)] : [];
      const dayEnds = isCollege && secShift !== 'PM' ? [NORMAL_DAY_END_MINUTE, LAST_GENERATED_MINUTE] : [LAST_GENERATED_MINUTE];

      const canTeachMeeting = (t, m, room) => !hasOverlap(m.day, m.start, m.end, room, t.name, sec.code)
        && !facultyAvailabilityProblem(t.name, m.day, m.start, m.end)
        && teacherGetsBreak(t.name, m.day, timeToMinutes(m.start), timeToMinutes(m.end));
      const shsSlots = new Map();
      function slotsForDay(day, length) {
        const key = `${day}|${length}`;
        if (shsSlots.has(key)) return shsSlots.get(key);
        const blocks = busy.get(busyKey('section', day, sec.code)) || [];
        const first = Math.min(...blocks.map(([start]) => start));
        const last = Math.max(...blocks.map(([, end]) => end));
        const options = [];
        const starts = new Set();
        for (let start = shiftFrom; start + length <= shiftTo; start += 30) starts.add(start);
        for (const [start, end] of blocks) {
          starts.add(start - length);
          starts.add(end);
        }
        for (const start of starts) {
          const end = start + length;
          if (start < shiftFrom || end > shiftTo) continue;
          if (isBusy('section', day, sec.code, start, end)) continue;
          // Opening a new day has a small cost so a valid class extends an existing block first.
          const gap = blocks.length ? (end <= first ? first - end : start >= last ? start - last : -length) : 30;
          options.push({ day, start: minutesToTime(start), end: minutesToTime(end), score: gap * 1440 + start - shiftFrom });
        }
        options.sort((a, b) => a.score - b.score);
        shsSlots.set(key, options);
        return options;
      }

      function findBlockPlacement(teachers) {
        const rooms = [...new Set([...budgetRoomLists, ...extraRoomLists].flat())];
        const keptDays = new Set(keptMeetings.map(c => c.day));
        const possibleDays = dayPlans.filter(days => days.every(day => !keptDays.has(day)))
          .map(days => ({ days, slots: days.map((day, i) => slotsForDay(day, meetingLengths[i])) }))
          .filter(plan => plan.slots.every(slots => slots.length))
          .map(plan => ({ ...plan, minimum: plan.slots.reduce((sum, slots) => sum + slots[0].score, 0) }));
        possibleDays.sort((a, b) => a.days.includes('Sat') - b.days.includes('Sat') || a.minimum - b.minimum);
        const cachedMeetings = [new Map(), new Map()];
        function pickMeeting(options, teacher, room, healthyOnly) {
          const cache = cachedMeetings[Number(healthyOnly)];
          if (!cache.has(options)) cache.set(options, new Map());
          const picked = cache.get(options);
          const key = `${room}|${teacher.name}`;
          if (!picked.has(key)) picked.set(key, options.find(m => canTeachMeeting(teacher, m, room)
            && (!healthyOnly || healthyTeacherDay(teacher.name, m.day, timeToMinutes(m.start), timeToMinutes(m.end)))));
          return picked.get(key);
        }
        let best = null;
        for (const healthyOnly of [true, false]) {
          for (const { days, slots, minimum } of possibleDays) {
            const saturday = days.includes('Sat');
            if (best && (saturday > best.saturday || (saturday === best.saturday && minimum >= best.score))) continue;
            for (const roomObj of rooms) {
              for (const teacherObj of teachers) {
                const meetings = slots.map(options => pickMeeting(options, teacherObj, roomObj.code, healthyOnly));
                if (meetings.some(m => !m)) continue;
                const score = meetings.reduce((sum, m) => sum + m.score, 0);
                if (!best || saturday < best.saturday || score < best.score) best = { meetings, roomObj, teacherObj, score, saturday };
                if (score === minimum) break;
              }
              if (best && best.score === minimum) break;
            }
          }
        }
        return best;
      }

      const findPairedPlacement = teachers => {
        for (const roomLists of [budgetRoomLists, extraRoomLists]) for (const dayEnd of dayEnds) for (const healthyOnly of [true, false]) for (const rooms of roomLists) {
          for (const days of dayPlans) {
            let best = null;
            for (const start of inShiftStarts) {
              const meetings = days.map((day, i) => ({ day, start, end: minutesToTime(timeToMinutes(start) + meetingLengths[i]) }));
              if (meetings.some(m => timeToMinutes(m.start) < shiftFrom || timeToMinutes(m.end) > Math.min(dayEnd, shiftTo))) continue;
              for (const roomObj of rooms) {
                const gap = packRooms ? meetings.reduce((sum, m) => sum + roomGap(roomObj.code, m.day, timeToMinutes(m.start), timeToMinutes(m.end)), 0) : 0;
                if (best && gap >= best.gap) continue;
                const teacherObj = teachers.find(t => meetings.every(m =>
                  canTeachMeeting(t, m, roomObj.code)
                  && (!healthyOnly || healthyTeacherDay(t.name, m.day, timeToMinutes(m.start), timeToMinutes(m.end)))));
                if (teacherObj) best = { gap, meetings, roomObj, teacherObj };
                if (best && best.gap === 0) break;
              }
              if (best && best.gap === 0) break;
            }
            if (best) return best;
          }
        }
        return null;
      };
      const findPlacement = isCollege ? findPairedPlacement : findBlockPlacement;
      const withinLimit = teachersToTry.filter(t => overloadOf(t) <= 0.001);
      let placement = withinLimit.length ? findPlacement(withinLimit) : null;
      if (!placement) {
        const overLimit = teachersToTry.filter(t => overloadOf(t) > 0.001).sort((a, b) => overloadOf(a) - overloadOf(b));
        for (const teacher of overLimit) {
          placement = findPlacement([teacher]);
          if (placement) break;
        }
      }
      if (placement) {
        const { meetings, roomObj, teacherObj } = placement;
        meetings.forEach((m, i) => {
          schedCounter++;
          const units = Math.round(((subj.units || 3) * meetingLengths[i] / subjectMinutes) * 100) / 100;
          const placedClass = {
            id: `SCH-${schedCounter}`,
            termId: activeTerm.id,
            section: sec.code,
            program: sec.program,
            year: String(sec.year),
            subjectCode: subj.code,
            subjectTitle: subj.name,
            type: subj.type,
            units,
            room: roomObj.code,
            instructor: teacherObj.name,
            day: m.day,
            startTime: m.start,
            endTime: m.end
          };
          schedules.push(placedClass);
          track(placedClass, subjectLoad * meetingLengths[i] / (subjectMinutes || meetingLengths[i]), true);
        });
        placed = true;
      }

      const unplacedReason = () => {
        const hours = weeklyMinutes / 60;
        if (!hasQualifiedFaculty && qualifiedAnyLevel.length > 0) {
          return `No ${sectionLevel === 'shs' ? 'SHS' : 'college'} teacher has an FCC certificate covering ${subj.code}. ${qualifiedAnyLevel.map(t => t.name).join(", ")} ${qualifiedAnyLevel.length === 1 ? 'teaches' : 'teach'} only ${sectionLevel === 'shs' ? 'college' : 'SHS'}: set ${qualifiedAnyLevel.length === 1 ? 'their' : 'one\'s'} teaching level to ${sectionLevel === 'shs' ? 'SHS' : 'Tertiary'} or Mixed in Faculty Profiles.`;
        }
        if (!hasQualifiedFaculty) return (subjectArea(subj.code) ? `No faculty member has an FCC certificate covering ${subjectArea(subj.code)}, the subject area of ${subj.code}. Give a teacher one in Faculty Profiles.` : `${subj.code} isn't in the Subject Catalog, so no FCC certificate covers it. Add it to the catalog with its subject area.`);
        if (candidateRooms.length === 0) return `There is no suitable ${part === 'lab' ? 'lab' : 'room'} for ${partLabel}. Add a room of the right type in Room Information.`;
        const names = list => list.map(t => t.name).join(', ');
        if (usesChoice) {
          return `${chosenTeacher.name}, chosen for ${partLabel} in Rooms & Teachers, has no free ${hours}-hour weekly time that fits ${sec.code} and a suitable room. Choose another instructor or Automatic.`;
        }
        if (teachersToTry.every(limitedHours)) {
          return `The qualified teacher${teachersToTry.length === 1 ? '' : 's'} (${names(teachersToTry)}) ${teachersToTry.length === 1 ? 'is' : 'are'} part-time, and no ${hours}-hour weekly schedule fits inside their available days and shifts without a clash.`;
        }
        const shiftText = `${secShift === 'MIDSHIFT' ? 'midshift' : secShift} shift (${formatTime12(minutesToTime(shiftFrom))} to ${formatTime12(minutesToTime(Math.min(shiftTo, LAST_GENERATED_MINUTE)))})`;
        return `No clash-free ${hours}-hour weekly schedule is left inside ${sec.code}'s ${shiftText}. Check suitable rooms, qualified teachers (${names(teachersToTry)}), and the 1-hour break required after a ${isCollege ? 6 : 4.5}-hour teaching stretch.`;
      };

      if (!placed) {
        UNASSIGNED_CLASSES.push({ section: sec.code, code: partLabel, reason: unplacedReason(), subjectCode: subj.code, part, minutes: weeklyMinutes });
      }
    }
  });

  return schedules;
}
