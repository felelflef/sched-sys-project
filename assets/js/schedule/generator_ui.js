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

function needsResourceReview(reason) {
  return /Step 6|availability|qualified teacher|suitable (room|lab)/i.test(reason || '');
}

function showGenerationIssues(title, issues, step = null) {
  const messages = [...new Set(issues)];
  const dialog = document.createElement?.('dialog');
  if (!dialog?.showModal) return alert([title, ...messages].join('\n'));
  dialog.className = 'batch-choice generation-issues';
  dialog.setAttribute('aria-labelledby', 'generation-issue-title');
  dialog.innerHTML = `<h3 id="generation-issue-title">${escapeHtml(title)}</h3>
    <p>Your timetable is unchanged.</p>
    <ul tabindex="0">${messages.map(issue => '<li>' + escapeHtml(issue) + '</li>').join('')}</ul>
    <div class="generate-summary-actions">
      <button type="button" class="btn btn-outline" autofocus>Close</button>
      ${step ? '<button type="button" class="btn btn-primary" data-review>Review Step '+step+'</button>' : ''}
    </div>`;
  dialog.querySelector('button').onclick = () => dialog.close();
  if (step) dialog.querySelector('[data-review]').onclick = () => {
    dialog.close();
    goToScheduleStep(step);
  };
  dialog.onclose = () => dialog.remove();
  document.body.appendChild(dialog);
  dialog.showModal();
}

async function executeGenerateBaseline(completionOnly = false) {
  if (!canEditSchedule()) return;
  closeConfirmRegenerateModal();
  const owner = CURRENT_USER;
  const { activeTerm: termToGenerate } = getActiveAcademicContext();
  const today = localDateKey(new Date());
  if (!completionOnly && termSchoolLevel(termToGenerate.id) !== 'shs' && termToGenerate.startDate && termToGenerate.startDate <= today && activeTermClasses().length > 0) {
    const started = new Date(`${termToGenerate.startDate}T00:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const ok = await askConfirm(`${termToGenerate.termName} started on ${started}. Teachers and students may already be following its timetable. Generating will replace unlocked classes (you can revert with Undo Generate).`,
      { title: 'Generate for a term that has started?', confirmLabel: 'Generate Schedule' });
    if (!ok) return;
  }
  const generateBtn = document.getElementById('btnGenerate');
  if (generateBtn?.disabled) return;
  const completeBtn = document.getElementById('completeMissing');
  if (completeBtn) completeBtn.disabled = true;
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
    if (owner !== CURRENT_USER || !canEditSchedule()) return;
    const revision = typeof saveRevision === 'number' ? saveRevision : null;
    const dateProblem = scheduleDateProblem(activeTerm);
    if (dateProblem) { alert(dateProblem); return; }
    const expectedVersion = activeTerm.scheduleVersion;
    const sectionsToSchedule = includedSectionsForTerm(activeTerm.id);
    if (!sectionsToSchedule.length) {
      const hasAny = ACADEMIC_SECTIONS.some(s => s.termId === activeTerm.id);
      return showGenerationIssues('Select sections first', [hasAny
        ? 'All sections are unchecked. Include at least one section for '+activeTerm.termName+'.'
        : 'Create a section for '+activeTerm.termName+' ('+activeSy.yearCode+').'], 4);
    }

    const locked = completionOnly ? activeTermClasses().map(c => ({...c})) : generationSeed(activeTerm.id);
    if (completionOnly && !locked.length) return alert('There are no saved meetings. Use Generate Schedule to get started.');
    if (completionOnly) {
      const {errors} = withLocalGenerationWindows(activeTerm.id, () =>
        auditTimetable(locked, activeTerm.id, {completion: true}));
      if (errors.length) return showGenerationIssues('Fix these saved meetings before adding classes',
        errors, errors.some(needsResourceReview) ? 6 : null);
    } else {
      const problem = retainedClassProblem(locked, sectionsToSchedule, localGenerationWindows(activeTerm.id));
      if (problem) return showGenerationIssues('Review retained classes', [problem]);
      const lockedOver = generatedLoadWarnings(locked, activeTerm.id);
      if (lockedOver.length) return showGenerationIssues('Review locked classes and overlapping terms',
        lockedOver.map(w => generatedLoadMessage(w, activeTerm.id)));
    }
    const tasks = buildSchedulingTasks(activeTerm.id, sectionsToSchedule);
    if (!completionOnly) {
      const blockers = new Set();
      let reviewResources = false;
      const lockedBySection = classesBySection(locked);
      const covered = new Set(tasks.map(t => t.sec.code));
      for (const sec of sectionsToSchedule) {
        if (!covered.has(sec.code)) blockers.add(sec.code + ' has no included subjects. Review its curriculum.');
      }
      for (const { sec, subj, part, qualified, sectionLevel, rooms } of tasks) {
        const label = sec.code + ' ' + subjectPartLabel(subj, part);
        const chosen = sectionChosenTeacher(sec, subj.code);
        if (!chosen && sec.subjectTeachers?.[subj.code.toUpperCase()]) {
          reviewResources = true;
          blockers.add(label + ' has an unavailable assigned teacher.');
        }
        if (!rooms.length) {
          reviewResources = true;
          blockers.add(label + ' needs a compatible room.');
        }
        if (!qualified.some(f => (!chosen || f === chosen) && facultyTeachesLevel(f, sectionLevel))) {
          reviewResources = true;
          blockers.add(label + ' needs a qualified teacher with a complete profile for this level.');
        }
        if (sectionLevel === 'tertiary') {
          const retained = (lockedBySection.get(sec.code) || []).filter(c => c.subjectCode === subj.code && classPart(c, subj, sec.program) === part);
          const pair = collegeMeetingRule(subj, part, retained);
          if (pair?.problem) blockers.add(label + ' — ' + pair.problem);
          if (pair?.instructor && !qualified.some(f => f.name === pair.instructor && (!chosen || f === chosen)
              && facultyTeachesLevel(f, sectionLevel))) {
            reviewResources = true;
            blockers.add(label + ' — Review the locked class and assigned teacher before pairing.');
          }
        }
      }
      if (blockers.size) {
        return showGenerationIssues('Review schedule setup', blockers, reviewResources ? 6 : null);
      }
    }

    const previousUnassigned = UNASSIGNED_CLASSES;
    const previousReport = LAST_GENERATE_REPORT;
    let newSchedules, unassigned, report;
    try {
      newSchedules = withLocalGenerationWindows(activeTerm.id, () =>
        generateBestSchedules({ seed: locked, tasks, retryMissing: true, completionOnly }));
      unassigned = UNASSIGNED_CLASSES;
      report = LAST_GENERATE_REPORT;
    } finally {
      UNASSIGNED_CLASSES = previousUnassigned;
      LAST_GENERATE_REPORT = previousReport;
    }

    if ((completionOnly || termSchoolLevel(activeTerm.id) === 'tertiary') && newSchedules.length === locked.length) {
      const reasons = unassigned.map(item => item.section + ' ' + item.code + ' — ' + item.reason);
      const message = completionOnly ? 'No missing classes fit around the saved meetings.' : 'No new College classes could be placed.';
      if (!reasons.length) reasons.push(report.verification.problem || 'Review the included sections and required hours.');
      return showGenerationIssues(message, reasons, reasons.some(needsResourceReview) ? 6 : null);
    }
    const draftProblem = report.verification.problem;
    if (draftProblem) {
      const issues = report.verification.errors?.length ? report.verification.errors : [draftProblem];
      return showGenerationIssues('Review the timetable before generating again', issues, issues.some(needsResourceReview) ? 6 : null);
    }
    if (Math.abs(report.verification.missingHours*60 - unassigned.reduce((n,u)=>n+u.minutes,0)) > 0.001) {
      alert('The curriculum and draft disagree on missing hours. The current timetable was kept.');
      return;
    }

    if (!newSchedules.length) { alert('No classes could be placed. The current timetable was kept.'); return; }
    if (getActiveAcademicContext().activeTerm.id !== activeTerm.id) return;
    if (completionOnly) {
      const added = newSchedules.length - locked.length;
      const remaining = report.verification.missingHours;
      const ok = await askConfirm(`Add ${added} meeting${added === 1 ? '' : 's'} to ${activeTerm.termName}? All ${locked.length} existing meetings and their locks will stay in place. ` +
        (remaining ? `${formatUnits(remaining)} hours will still need scheduling.` : 'All required hours will be scheduled.'),
        {title: 'Complete missing classes only?', confirmLabel: 'Add meetings'});
      if (!ok) return;
    }

    const latest = getActiveAcademicContext().activeTerm;
    if (owner !== CURRENT_USER || !canEditSchedule() || latest.id !== activeTerm.id || latest.scheduleVersion !== expectedVersion ||
        (revision !== null && (revision !== saveRevision || pendingScheduleSaves.size || selectionWrites.size || subjectSave))) {
      return alert('The semester or session changed while generating. Generate again before saving.');
    }
    showProgress('Saving…');
    const panel = document.getElementById('page-schedule');
    const wasInert = panel?.inert;
    if (panel) panel.inert = true;
    let saved;
    try {
      const res = await saveTermSchedule('generate_baseline', activeTerm.id, newSchedules,
        { strict: true, completion_only: completionOnly, expected_version: expectedVersion });
      if (!res.ok || owner !== CURRENT_USER) return;
      saved = await res.json().catch(() => null);
    } finally {
      if (panel) panel.inert = wasInert;
    }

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
      const completedSections = renderGenerateSummary(saved?.load_warnings);
      if (document.getElementById('gridAttention')?.checked && completedSections === sectionsToSchedule.length) {
        document.getElementById('gridAttention').checked=false;
      }
      updateSectionDropdown();
      renderGrid();
      updateScheduleStats(completedSections);
      refreshUnassignedBanner();
    }
    if (typeof loadServerState === 'function') await loadServerState();
  } catch (e) {
    if (!e?.reported) alert("Couldn't generate or save the timetable. Please try again.", 'error');
  } finally {
    if (completeBtn) completeBtn.disabled = false;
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

// Explain constraints on the current timetable without running another search.
function underloadReason(f, termId, load, offerings, all) {
  if (!isFacultyIncludedForTerm(f, termId)) return 'Excluded in Step 6';
  const setup = facultySetupIssues(f);
  if (setup.length) return 'Check '+setup.join(', ')+' in Faculty';
  const own = all.filter(c => c.instructor === f.name);
  const preps = new Set(own.map(c => subjectPrepKey(c.subjectCode, c.subjectTitle)));
  const college = termSchoolLevel(termId) === 'tertiary';
  const blockers = new Set();
  for (const {sec, subject, part, requiredMinutes, scheduledMinutes, rows} of offerings) {
    if (!isFacultyQualified(f, subject.code)) continue;
    const missing = Math.max(0, requiredMinutes - scheduledMinutes);
    const others = rows.filter(c => c.instructor !== f.name);
    if (!missing && !others.length) continue;
    if (f.status === 'Full-time' && preps.size >= 4 && !preps.has(subjectPrepKey(subject.code, subject.name))) {
      blockers.add('Four preparations reached');
      continue;
    }
    if ((sec.subjectTeachers?.[subject.code.toUpperCase()] && sectionChosenTeacher(sec, subject.code) !== f) ||
        (college && others.some(c => c.locked)) || (!college && !missing)) {
      blockers.add('Other eligible classes are fixed or assigned to a specific teacher');
      continue;
    }
    if (missing && (!college || !others.length)) return sec.code+' '+subject.code+' still needs a slot';
    const units = componentLoadUnits(subject, termId, part, missing + others.reduce((n,c) => n + classMinutes(c), 0));
    if (load + units > facultyMaxUnits(f) + 0.001) {
      blockers.add('Another assignment would exceed the load limit');
      continue;
    }
    if (others.some(c => facultyAvailabilityProblem(f.name, c.day, c.startTime, c.endTime) ||
        own.some(r => r.day === c.day && r.startTime < c.endTime && c.startTime < r.endTime)) ||
        !instructorGroupFits(own, others, termId)) {
      blockers.add('Meeting times conflict with availability, classes or required breaks');
      continue;
    }
    return 'Eligible classes already assigned, including '+sec.code+' '+subject.code;
  }
  return [...blockers].join(' · ') || 'No remaining qualified subjects in the included sections';
}

function renderGenerateSummary(loadWarnings = null) {
  const box = document.getElementById('generateSummary');
  if (!box) return;
  const openPanels = new Map();
  if (!box.hidden) for (const panel of box.querySelectorAll?.('details') || []) {
    openPanels.set(panel.dataset.panel, panel.open);
  }
  const { activeSy, activeTerm } = getActiveAcademicContext();
  const classes = activeTermClasses();
  const sections = includedSectionsForTerm(activeTerm.id);
  const short = [];
  const alongside = concurrentClasses(activeTerm.id);
  const loads = peakConcurrentUsage(alongside, 'instructor', classUnits);
  const assigned = new Set();
  for (const c of classes) {
    assigned.add(c.instructor);
    loads.set(c.instructor, (loads.get(c.instructor) || 0) + classUnits(c));
  }
  const loadOf = f => loads.get(f.name) || 0;
  const teaching = FACULTY.filter(f => assigned.has(f.name));
  const over = loadWarnings ?? generatedLoadWarnings(classes, activeTerm.id);
  const level = termSchoolLevel(activeTerm.id);
  const includedFac = includedFacultyForTerm(activeTerm.id, level);
  const under = FACULTY.filter(f => teaching.includes(f) || (f.status === 'Full-time' && includedFac.includes(f)))
    .filter(f => loadOf(f) < facultyMinUnits(f, level) - 0.001)
    .sort((a, b) => loadOf(a) - loadOf(b) || a.name.localeCompare(b.name));
  const idleTeachers = includedFac
    .filter(f => !teaching.includes(f))
    .sort((a, b) => (a.dept || '').localeCompare(b.dept || '') || a.name.localeCompare(b.name));
  const [minRoomHours, maxRoomHours] = ROOM_WEEK_TARGET_HOURS;
  const targetHoursLabel = minRoomHours === maxRoomHours ? `${minRoomHours}` : `${minRoomHours}–${maxRoomHours}`;
  const roomHours = Object.create(null);
  const dayHours = Object.fromEntries(DAYS.map(d => [d, 0]));
  classes.forEach(c => {
    const hrs = (timeToMinutes(c.endTime) - timeToMinutes(c.startTime)) / 60;
    roomHours[c.room] = (roomHours[c.room] || 0) + hrs;
    if (dayHours[c.day] !== undefined) dayHours[c.day] += hrs;
  });
  const otherRooms = concurrentRoomMinutes(alongside);
  for (const room of includedRoomsForTerm(activeTerm.id)) {
    const other = otherRooms.get(room.code) || 0;
    if (other) roomHours[room.code] = (roomHours[room.code] || 0) + other / 60;
  }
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
  const attention = [], faculty = [], rooms = [], waits = [], exclusions = [];
  const chip = (mode, value, label = value) =>
    `<button type="button" class="gs-chip" onclick="jumpSummaryToGrid('${mode}', ${jsArg(value)})">${escapeHtml(label)}</button>`;
  const group = (groups, title, items) => {
    if (items.length) groups.push(`<div class="gs-group"><b>${escapeHtml(title)} (${items.length})</b>
      <div class="gs-chips">${items.join('')}</div></div>`);
  };
  const panel = (title, items, open = false) => {
    const key = title.split(' · ')[0];
    const expanded = openPanels.get(key) ?? open;
    return items.length ? `<details data-panel="${key}" class="gs-row${open ? '' : ' gs-stats'}"${expanded ? ' open' : ''}><summary>${title}</summary>${items.join('')}</details>` : '';
  };

  let missing = 0, completed = 0, subjects = 0;
  const incomplete = [], offerings = [];
  const bySection = classesBySection(classes);
  for (const sec of sections) {
    const rows = bySection.get(sec.code) || [];
    const progress = sectionSubjectProgress(sec, rows);
    const missingByCode = new Map();
    for (const p of progress) {
      if (under.length) offerings.push({sec, ...p, rows: rows.filter(c =>
        c.subjectCode.toUpperCase() === p.subject.code.toUpperCase() && classPart(c, p.subject, sec.program) === p.part)});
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
  group(attention, 'Missing subjects or hours', incomplete);
  const conflicts = classes.filter(c => findDoubleBooking(c) || overlappingTermClash(c));
  group(attention, 'Double bookings', conflicts.map(c =>
    chip('section', c.section, [c.section, c.subjectCode, c.day, formatTime12(c.startTime)].join(' · '))));
  group(attention, 'Teachers over maximum load', over.map(w => chip('teacher', w.teacher, generatedLoadMessage(w, activeTerm.id))));
  if (level === 'tertiary') {
    const all = classes.concat(alongside);
    const preps = FACULTY.filter(f => f.status === 'Full-time').flatMap(f => {
      const codes = new Set(all.filter(c => c.instructor === f.name && c.subjectCode).map(c => subjectPrepKey(c.subjectCode, c.subjectTitle)));
      return codes.size > 4 && teaching.includes(f) ? [chip('teacher', f.name, f.name + ' · ' + codes.size + ' courses')] : [];
    });
    group(attention, 'Teachers over four preparations', preps);
    const extended = classes.filter(c => shiftOverflowMinutes(sectionByTermCode(activeTerm.id, c.section), timeToMinutes(c.startTime), timeToMinutes(c.endTime)) > 0);
    group(attention, 'Classes using extended shift hours', extended.map(c =>
      chip('section', c.section, [c.section, c.subjectTitle || c.subjectCode, c.day, `${formatTime12(c.startTime)}–${formatTime12(c.endTime)}`].join(' · '))));
  }
  const allMeetings = classes.concat(alongside);
  group(faculty, 'Teachers below minimum load', under.map(f => {
    const reason = underloadReason(f, activeTerm.id, loadOf(f), offerings, allMeetings);
    return chip('teacher', f.name, `${f.name} · ${formatUnits(loadOf(f))} / ${facultyMinUnits(f, level)} · ${reason}`);
  }));
  group(faculty, 'Teachers without classes', idleTeachers.map(f => chip('teacher', f.name)));
  const teacherDays = new Map();
  for (const c of classes) {
    if (!teacherDays.has(c.instructor)) teacherDays.set(c.instructor, new Map());
    const days = teacherDays.get(c.instructor);
    if (!days.has(c.day)) days.set(c.day, []);
    days.get(c.day).push(c);
  }
  const longest = [];
  for (const [name, days] of teacherDays) {
    let peak = 0, day = '';
    for (const [d, meetings] of days) {
      const minutes = Math.max(0, ...collectResourceGaps(meetings, 'instructor'));
      if (minutes > peak) { peak = minutes; day = d; }
    }
    if (peak > 30) longest.push({name, day, peak});
  }
  longest.sort((a,b) => b.peak - a.peak || a.name.localeCompare(b.name));
  const waitChip = w => chip('teacher', w.name, `${w.name} · ${w.day} · ${w.peak} min`);
  group(waits, 'Longest wait over 1 hour', longest.filter(w => w.peak > 60).map(waitChip));
  group(waits, 'Longest wait over 30 minutes up to 1 hour', longest.filter(w => w.peak <= 60).map(waitChip));
  const roomChip = r => chip('room', r, `${r} · ${formatUnits(roomHours[r])} h`);
  group(rooms, `Rooms over ${maxRoomHours} hours per week`, roomsOver.map(roomChip));
  group(rooms, `Rooms below ${minRoomHours} hours per week`, roomsUnder.map(roomChip));
  group(rooms, 'Unused rooms', includedRoomsForTerm(activeTerm.id).filter(r => !roomHours[r.code]).map(r => chip('room', r.code)));
  const excludedRooms = ROOMS.filter(r => !isRoomIncludedForTerm(r, activeTerm.id));
  group(exclusions, 'Excluded rooms (unchecked in Step 6)', excludedRooms.map(r => chip('room', r.code)));
  const excludedSections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id && !isSectionIncluded(s));
  group(exclusions, 'Excluded sections (unchecked in Step 4)', excludedSections.map(s => `<span class="gs-chip" style="cursor:default;">${escapeHtml(s.code)}</span>`));
  const excludedTeachers = FACULTY.filter(f => facultyTeachesLevel(f, level) && !isFacultyIncludedForTerm(f, activeTerm.id));
  group(exclusions, 'Excluded teachers (unchecked in Step 6)', excludedTeachers.map(f => chip('teacher', f.name)));

  const total = Object.values(dayHours).reduce((sum, hours) => sum + hours, 0);
  const average = sections.length ? formatUnits(total / sections.length / DAYS.length) : 0;
  const done = sections.length - short.length;
  if (report?.shortages?.length) attention.push('<div class="gs-group">' +
    report.shortages.map(text => '<p>' + escapeHtml(text) + '</p>').join('') + '</div>');
  box.innerHTML = `
    <div class="generate-summary-head">
      <strong>${report ? "Saved · " : ""}${attention.length || short.length ? "Review needed" : "Schedule complete"} · ${escapeHtml(activeTerm.termName)} ${escapeHtml(activeSy.yearCode)}</strong>
      <button type="button" class="btn btn-outline btn-sm" onclick="document.getElementById('generateSummary').hidden = true" aria-label="Close the results">Close</button>
    </div>
    <div class="gs-metrics">
      <span>${classes.length} scheduled meeting${classes.length === 1 ? '' : 's'}</span>
      <span class="${conflicts.length ? 'gs-attention' : ''}">${conflicts.length ? conflicts.length + ' meetings with double bookings' : 'No double bookings'}</span>
      <span class="${short.length ? 'gs-attention' : ''}">${done}/${sections.length} sections complete</span>
      <span class="${missing ? 'gs-attention' : ''}">${formatUnits(missing / 60)} h missing</span>
    </div>
    ${short.length ? '<p><button class="btn btn-outline btn-sm" onclick="reviewIncomplete()">Review incomplete sections</button></p>' : ''}
    ${panel('Requires attention', attention, true)}
    ${panel('Faculty workload', faculty)}
    ${panel('Instructor waits · ' + longest.length + ' affected', waits)}
    ${panel('Room utilization · peak week including overlapping terms', rooms)}
    ${panel('Excluded from generation', exclusions)}
    <details class="gs-row gs-stats" data-panel="statistics"${openPanels.get("statistics") ? " open" : ""}><summary>Schedule statistics</summary>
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
      <button type="button" class="btn btn-outline btn-sm" onclick="chooseAllTimetables()">Download All…</button>
    </div>`;
  box.dataset.termId = String(activeTerm.id);
  box.hidden = false;
  return done;
}

function snapshotTime(snapshot) {
  const date = new Date(snapshot.saved_at);
  return Number.isNaN(date.getTime()) ? snapshot.saved_at : date.toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'});
}

function updateUndoButton() {
  const btn = document.getElementById('btnUndoGenerate');
  if (!btn) return;
  const { activeTerm } = getActiveAcademicContext();
  const snapshot = SCHEDULE_SNAPSHOTS.find(s => Number(s.term_id) === activeTerm.id);
  btn.style.display = snapshot ? 'inline-flex' : 'none';
  btn.title = snapshot ? `Restore the timetable saved ${snapshotTime(snapshot)}` : '';
}

let undoGenerateBusy = false;
window.undoLastGenerate = async function() {
  if (undoGenerateBusy) return;
  const { activeTerm } = getActiveAcademicContext();
  const snapshot = SCHEDULE_SNAPSHOTS.find(s => Number(s.term_id) === activeTerm.id);
  if (!snapshot || !canEditSchedule()) return;
  if (!(await askConfirm(`Replace the current ${activeTerm.termName} timetable with the copy saved ${snapshotTime(snapshot)}? If the timetable was empty then, this will clear its classes. You can undo this restore.`, { title: 'Undo generation?', confirmLabel: 'Restore Schedule' }))) return;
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
  } catch (error) {
    if (!error?.reported) alert('Could not restore this timetable. Check your connection and try again.', 'error');
  } finally {
    undoGenerateBusy = false;
  }
};

window.findSlotForUnassigned = function(sectionCode, subjectCode, part) {
  if (!canEditSchedule()) return;
  jumpSummaryToGrid('section', sectionCode);
  if (typeof openUnscheduledSubjectSlot === 'function') {
    openUnscheduledSubjectSlot(subjectCode, part);
  }
};

let lastUnassignedSig = '';
function renderEmptySchedule(term, sections, show) {
  const panel = document.getElementById('scheduleEmpty');
  if (!panel) return;
  panel.hidden = !show;
  if (!show) return;
  const subjects = CURRICULUM_SUBJECTS.filter(s => s.termId === term.id && s.isIncluded !== false);
  const missing = sections.filter(sec => !subjects.some(s => s.program === sec.program && Number(s.year) === Number(sec.year)));
  let step, label, message;
  if (!subjects.length || missing.length) {
    step = 3;
    label = 'Select Subjects';
    message = missing.length ? 'Select subjects for ' + missing.map(s => s.code).slice(0, 3).join(', ') + (missing.length > 3 ? ' and more.' : '.') : 'Choose the subjects offered this term.';
  } else if (!sections.length) {
    step = 4;
    label = 'Choose sections';
    message = 'Create or include at least one section for this term.';
  } else if (evaluateResourceReadiness().hasCritical) {
    step = 6;
    label = 'Check requirements';
    message = 'Review the available teachers and rooms before generating.';
  } else {
    label = 'Generate Schedule';
    message = `${sections.length} included section${sections.length === 1 ? '' : 's'} · ${subjects.length} subject offerings`;
  }
  const sec = sections.find(s => s.code === currentSelectedSection) || sections[0];
  const start = sec && minutesToTime((SHIFT_WINDOWS[sec.shift] || SHIFT_WINDOWS.AM)[0]);
  panel.innerHTML = `<div><strong>No schedule generated yet</strong><div>${escapeHtml(message)}</div></div>
    <button class="btn btn-primary btn-sm" type="button" onclick="${step ? 'goToScheduleStep(' + step + ')' : 'openConfirmRegenerateModal()'}">${label}</button>
    ${step ? '' : `<button class="btn btn-outline btn-sm" type="button" onclick="openManualSlotModal('Mon', '${start}', {section:${jsArg(sec.code)}})">Add manually</button>`}`;
}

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
  renderEmptySchedule(activeTerm, sections, canEdit && !termClasses.length);
  const bySection = canEdit ? classesBySection(termClasses) : null;
  const missing = !canEdit || !termClasses.length ? [] : sections.flatMap(section =>
    sectionSubjectProgress(section, bySection.get(section.code) || [])
    .filter(p => p.scheduledMinutes < p.requiredMinutes)
    .map(p => ({ section, ...p })));
  const complete = document.getElementById('completeMissing');
  if (complete) complete.hidden = !missing.length;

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
    const rooms = suitableGenerationRooms(m.section, m.subject, m.part);
    const choice = m.section.subjectTeachers?.[m.subject.code.toUpperCase()];
    const qualified = includedFacultyForTerm(activeTerm.id, level).filter(f => !facultySetupIssues(f).length &&
      (!choice || f === sectionChosenTeacher(m.section, m.subject.code)) && isFacultyQualified(f, m.subject.code));
    const reviewResources = !rooms.length || !qualified.length || needsResourceReview(savedReason);
    let reason = savedReason;
    if (!reason || !rooms.length || !qualified.length) {
      if (!rooms.length) {
        reason = `No included ${m.part === 'lab' ? 'lab' : 'room'} fits ${m.section.code} (${m.section.studentCount} seats). Check Step 6 room checkboxes or Room Information.`;
      } else if (choice && !qualified.length) {
        reason = 'Check the assigned teacher, their qualifications and inclusion in Step 6.';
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
      reason, reviewResources, minutes, missingHours: hours(minutes) };
  });
  const sig = JSON.stringify([activeTerm.id, UNASSIGNED_CLASSES]);
  if (sig === lastUnassignedSig && banner.classList.contains('show') && list.childElementCount) return;
  lastUnassignedSig = sig;

  list.innerHTML = UNASSIGNED_CLASSES.map(u => `
    <li style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap;">
      <div style="flex:1; min-width:220px;">
        <strong>${escapeHtml(u.section)} · ${escapeHtml(u.code)}</strong>
        <span class="missing-hours">${u.missingHours} hr${u.missingHours === 1 ? '' : 's'} missing</span>
        <div>${escapeHtml(u.reason)}</div>
      </div>
      <div class="missing-class-actions">
        ${u.reviewResources ? '<button type="button" class="btn btn-outline btn-sm" onclick="goToScheduleStep(6)">Review Step 6</button>' : ''}
        <button type="button" class="btn btn-outline btn-sm"
          onclick="findSlotForUnassigned(${jsArg(u.section)}, ${jsArg(u.subjectCode)}, ${jsArg(u.part)})">Find Slot</button>
      </div>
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
