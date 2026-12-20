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

function draftCoverage(classes, sections) {
  const bySection = classesBySection(classes);
  let complete = 0, missing = 0;
  for (const section of sections) {
    const parts = sectionSubjectProgress(section, bySection.get(section.code) || []);
    const minutes = parts.reduce((sum, p) => sum + Math.max(0, p.requiredMinutes - p.scheduledMinutes), 0);
    if (parts.length && !minutes) complete++;
    missing += minutes;
  }
  return { complete: complete + ' / ' + sections.length, missing: missing / 60 };
}

// Keep the draft isolated from editable grids, autosaves and exports until accepted.
async function reviewGeneratedDraft(term, year, sections, draft, verification) {
  const dialog = document.getElementById('generationPreview');
  const field = id => dialog.querySelector('#draft' + id);
  const current = activeTermClasses();
  const before = draftCoverage(current, sections);
  const after = draftCoverage(draft, sections);
  field('Term').textContent = term.termName + ' · ' + year.yearCode;
  const note = field('Note');
  note.classList.toggle('draft-warning', after.missing > 0);
  note.textContent = (after.missing ? 'This draft still has missing hours.' : 'All required hours are scheduled.') +
    ' Your current timetable stays unchanged until you choose Use Schedule.';
  const metrics = field('Metrics');
  metrics.innerHTML = [
    ['Sections with all hours', before.complete, after.complete],
    ['Scheduled meetings', current.length, draft.length],
    ['Missing hours', formatUnits(before.missing), formatUnits(after.missing)],
    ['Student gaps', auditTimetable(current, term.id).gaps, verification.unnecessarySectionGaps]
  ].map(([label, saved, proposed]) =>
    `<tr><th scope="row">${label}</th><td>${saved}</td><td>${proposed}</td></tr>`).join('');

  const mode = field('Mode'), search = field('Search'), pick = field('Pick');
  const prev = field('Prev'), next = field('Next'), grid = field('Grid');
  const toggle = field('Toggle'), viewer = field('Viewer');
  function render() {
    prev.disabled = pick.selectedIndex <= 0;
    next.disabled = pick.selectedIndex + 1 >= pick.options.length;
    const rows = viewerClassesFor(pick.value, draft, mode.value);
    grid.innerHTML = rows.length ? timetableRowsHtml(rows, true, mode.value)
      : '<tr><td colspan="7">No matching timetable.</td></tr>';
  }
  function filter() {
    const query = search.value.trim().toLowerCase();
    const options = viewerOptions(term, draft, mode.value)
      .filter(o => o.label.toLowerCase().includes(query));
    pick.replaceChildren(...options.map(o => new Option(o.label, o.value)));
    if (mode.value === 'section' && options.some(o => o.value === currentSelectedSection)) {
      pick.value = currentSelectedSection;
    }
    render();
  }
  function showViewer(open) {
    dialog.classList.toggle('viewing-draft', open);
    viewer.hidden = !open;
    metrics.closest('table').hidden = open;
    toggle.textContent = open ? 'Back to comparison' : 'View Draft';
    toggle.setAttribute('aria-expanded', String(open));
    if (open && !grid.childElementCount) filter();
  }
  mode.value = 'section';
  search.value = '';
  viewer.classList.toggle('by-academic-year', termSchoolLevel(term.id) === 'tertiary');
  showViewer(false);
  const events = new AbortController();
  const listen = (el, type, fn) => el.addEventListener(type, fn, { signal: events.signal });
  listen(toggle, 'click', () => showViewer(viewer.hidden));
  listen(mode, 'change', () => { search.value = ''; filter(); });
  listen(search, 'input', filter);
  listen(pick, 'change', render);
  listen(prev, 'click', () => { pick.selectedIndex--; render(); });
  listen(next, 'click', () => { pick.selectedIndex++; render(); });
  dialog.returnValue = 'discard';
  try {
    dialog.showModal();
    await new Promise(resolve => listen(dialog, 'close', resolve));
    return dialog.returnValue === 'use';
  } finally {
    events.abort();
    grid.replaceChildren();
    pick.replaceChildren();
  }
}

async function executeGenerateBaseline() {
  closeConfirmRegenerateModal();
  const owner = CURRENT_USER;
  const { activeTerm: termToGenerate } = getActiveAcademicContext();
  const today = localDateKey(new Date());
  if (termSchoolLevel(termToGenerate.id) !== 'shs' && termToGenerate.startDate && termToGenerate.startDate <= today && activeTermClasses().length > 0) {
    const started = new Date(`${termToGenerate.startDate}T00:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const ok = await askConfirm(`${termToGenerate.termName} started on ${started}. Teachers and students may already be following its timetable. You can review a draft first. Choosing Use Schedule will replace unlocked classes.`,
      { title: 'Generate a draft for a term that has started?', confirmLabel: 'Generate draft' });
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
    const sectionsToSchedule = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
    if (!sectionsToSchedule.length) {
      alert(`No academic sections found for ${activeTerm.termName} (${activeSy.yearCode}).\n\nPlease go to Step 4 (Sections) to create sections before generating a schedule.`);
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

    showProgress('Reviewing draft…');
    if (!await reviewGeneratedDraft(activeTerm, activeSy, sectionsToSchedule, newSchedules, report.verification)) return;
    const latest = getActiveAcademicContext().activeTerm;
    if (owner !== CURRENT_USER || !canEditSchedule() || latest.id !== activeTerm.id || latest.scheduleVersion !== expectedVersion) {
      return alert('The semester or session changed during preview. Generate a fresh draft before saving.');
    }
    showProgress('Saving…');
    const res = await saveTermSchedule('generate_baseline', activeTerm.id, newSchedules, { strict: true, expected_version: expectedVersion });
    if (!res.ok) return;
    const saved = await res.json().catch(() => null);

    MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => c.termId && c.termId !== activeTerm.id).concat(newSchedules);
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
          <span>${teaching.length} teachers assigned</span><span>${usedRooms.length}/${ROOMS.length} rooms used</span>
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
  const sections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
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

  const college = termSchoolLevel(activeTerm.id) === 'tertiary';
  const hours = minutes => +(minutes / 60).toFixed(2);
  UNASSIGNED_CLASSES = missing.map(m => {
    const code = m.label;
    const minutes = m.requiredMinutes - m.scheduledMinutes;
    const lengths = college ? splitIntoPairMeetings(m.requiredMinutes) : [];
    const reason = m.scheduledMinutes
      ? `${hours(m.scheduledMinutes)} of ${hours(m.requiredMinutes)} weekly hours scheduled. Check the remaining time against teacher and room availability.`
      : lengths.length === 2 && lengths[0] === lengths[1]
        ? `Check for two ${lengths[0]}-minute meetings at the same time on paired days with one teacher (${m.section.shift || 'AM'} shift).`
        : 'Check teacher and room availability during the section shift.';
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
  if (termSchoolLevel(activeTerm.id) === 'tertiary') {
    const lockedProblem = retainedClassProblem(seed, sections, COLLEGE_GENERATOR_WINDOWS);
    if (lockedProblem) return alert(lockedProblem);
  }
  const previous = UNASSIGNED_CLASSES, report = LAST_GENERATE_REPORT;
  try {
    const tasks = buildSchedulingTasks(activeTerm.id, sections);
    if (sections.some(s => !tasks.some(t => t.sec === s))) return alert('Check sections without a curriculum.');
    UNASSIGNED_CLASSES = [];
    const started = performance.now();
    const { draft, v } = withLocalGenerationWindows(activeTerm.id, () => {
      const draft = generateBestSchedules({seed, tasks, retryMissing: true});
      return { draft, v: verifyGeneratedSchedule(draft, tasks, activeTerm.id) };
    });
    const missingNotes = UNASSIGNED_CLASSES.slice(0, 5).map(u =>
      [u.section, u.code, formatUnits(u.minutes / 60) + ' hrs missing', u.reason].join(' · '));
    if (UNASSIGNED_CLASSES.length > 5) missingNotes.push('Plus ' + (UNASSIGNED_CLASSES.length - 5) + ' more incomplete components.');
    const result = v.problem ? 'Validation failed. ' + v.problem
      : v.missingHours ? 'Scheduled meetings passed validation. The timetable is incomplete.'
      : 'All required hours scheduled. Validation passed.';
    alert([
      'Test only — nothing saved.',
      result,
      sections.length + ' sections · ' + draft.length + ' meetings · ' + formatUnits(v.missingHours) + ' hrs missing',
      ...missingNotes,
      'Student gaps to review: ' + v.unnecessarySectionGaps + '. Teacher waits over 30 minutes: ' + v.instructorGaps.over30,
      seed.length + ' retained meetings · ' + ((performance.now() - started) / 1000).toFixed(1) + ' seconds'
    ].join('\n'));
  } finally {
    UNASSIGNED_CLASSES = previous;
    LAST_GENERATE_REPORT = report;
  }
}
if (typeof location !== 'undefined' && ['localhost','127.0.0.1','[::1]'].includes(location.hostname)) {
  const button = document.getElementById('testLocalSchedule');
  if (button) button.hidden = false;
}
