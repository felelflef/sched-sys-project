const AI_DRAFT_BATCH_SIZE = 8;
let aiDraftResult = null;

function aiDraftSubjectsFor(section, termId) {
  return CURRICULUM_SUBJECTS.filter(s =>
    s.isIncluded !== false && s.termId === termId && s.program === section.program && s.year === section.year
  );
}

function aiDraftPartHours(classes, cls, subject, section) {
  const part = classPart(cls, subject, section.program);
  return classes.filter(c => c.section === cls.section && c.subjectCode === cls.subjectCode && classPart(c, subject, section.program) === part)
    .reduce((sum, c) => sum + classMinutes(c) / 60, 0);
}

function aiAvoidsSaturday(instructions) {
  return /\b(no|avoid|without|exclude|skip|ban|never|don'?t\s+use|not\s+on)\s+sat(urday)?s?\b|\bmon(day)?\s*(to|-|–|thru|through)\s*fri(day)?\b|\bweekdays?\s+only\b|\bno\s+weekends?\b/i.test(instructions || '');
}

function aiDraftRejectReason(raw, accepted, sections, termId, avoidSaturday = false) {
  const section = sections.find(s => s.code === raw.section);
  if (!section) return 'Unknown section';

  const subject = aiDraftSubjectsFor(section, termId).find(s => s.code === raw.subject);
  if (!subject) return 'Subject is not in this section\'s curriculum';

  const room = ROOMS.find(r => r.code === raw.room);
  if (!room) return 'Unknown room';
  if (roomFitProblem(room, subject, section)) return 'Room is too small or the wrong type';

  const teacher = FACULTY.find(f => f.name === raw.teacher);
  if (!teacher) return 'Unknown teacher';
  const eligibility = checkFacultySubjectConflict(raw.teacher, raw.subject, raw.section);
  if (eligibility) return 'Teacher is not qualified for this subject';

  if (!DAYS.includes(raw.day)) return 'Invalid day';
  if (avoidSaturday && raw.day === 'Sat') return 'Saturday excluded by preferences';
  const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!clockTime.test(raw.start) || !clockTime.test(raw.end)) return 'Invalid time';
  const start = timeToMinutes(raw.start);
  const end = timeToMinutes(raw.end);
  if (start < CLASS_DAY_START || end > CLASS_DAY_END || end - start < 60 || end - start > 240) return 'Time is outside school hours or an invalid length';

  const isShs = termSchoolLevel(termId) === 'shs';
  if (!aiDraftInShift({ startTime: raw.start, endTime: raw.end }, section.shift)) {
    return isShs ? 'Outside the SHS section shift' : 'Outside the College section shift';
  }

  if (facultyAvailabilityProblem(raw.teacher, raw.day, raw.start, raw.end)) return 'Teacher is not available at that time';

  for (const other of accepted) {
    if (other.day !== raw.day) continue;
    if (start < timeToMinutes(other.endTime) && end > timeToMinutes(other.startTime)) {
      if (other.room === raw.room) return 'Room is double-booked';
      if (other.instructor === raw.teacher) return 'Teacher is double-booked';
      if (other.section === raw.section) return 'Section is double-booked';
    }
  }
  if (overlappingTermClash({ termId, day: raw.day, startTime: raw.start, endTime: raw.end, room: raw.room, instructor: raw.teacher })) return 'Room or teacher is booked in a term running at the same time';

  const sameDay = accepted.filter(c => c.section === raw.section && c.day === raw.day);
  const toBlock = c => [timeToMinutes(c.startTime), timeToMinutes(c.endTime)];
  if (!sectionGetsBreakIn(sameDay.map(toBlock), start, end)) return 'Section needs a full 1-hour break before exceeding 6 hours';

  const teacherSameDay = accepted.concat(concurrentClasses(termId))
    .filter(c => c.instructor === raw.teacher && c.day === raw.day);
  if (!sectionGetsBreakIn(teacherSameDay.map(toBlock), start, end)) return 'Teacher needs a full 1-hour break before exceeding 6 hours';

  const hours = (end - start) / 60;
  const part = classPart({ room: raw.room }, subject, section.program);
  const partHours = aiDraftPartHours(accepted, { section: raw.section, subjectCode: raw.subject, room: raw.room }, subject, section);
  if (partHours + hours > subjectPartMinutes(subject)[part] / 60) return `More ${part === 'lab' ? 'lab' : 'lecture'} hours than the subject requires`;

  const addedUnits = componentLoadUnits(subject, termId, part, hours * 60);
  if (facultyLoadUnits(raw.teacher, accepted) + concurrentLoadUnits(raw.teacher, termId) + addedUnits > facultyMaxUnits(teacher) + 0.001) return 'Teacher would exceed their maximum load';

  if (teacher.status === 'Full-time') {
    const preps = new Set(accepted.concat(concurrentClasses(termId))
      .filter(c => c.instructor === raw.teacher)
      .map(c => String(c.subjectCode || '').trim().toUpperCase()));
    preps.add(String(raw.subject || '').trim().toUpperCase());
    if (preps.size > 4) return 'PTFL teacher exceeds four different courses (preparations)';
  }

  return null;
}

function aiDraftBuildClass(raw, sections, termId, index) {
  const section = sections.find(s => s.code === raw.section);
  const subject = aiDraftSubjectsFor(section, termId).find(s => s.code === raw.subject);
  const minutes = timeToMinutes(raw.end) - timeToMinutes(raw.start);
  const part = classPart({ room: raw.room }, subject, section.program);
  return {
    id: `AI-${index}`,
    aiPlaced: true,
    termId,
    section: raw.section,
    program: section.program,
    year: String(section.year),
    subjectCode: raw.subject,
    subjectTitle: subject.name,
    type: subject.type,
    units: Math.round(componentLoadUnits(subject, termId, part, minutes) * 100) / 100,
    room: raw.room,
    instructor: raw.teacher,
    day: raw.day,
    startTime: raw.start,
    endTime: raw.end
  };
}

function aiDraftInShift(cls, shift) {
  const [from, to] = SHIFT_WINDOWS[shift] || SHIFT_WINDOWS.AM;
  return timeToMinutes(cls.startTime) >= from && timeToMinutes(cls.endTime) <= to;
}

function aiDraftWarnings(schedules, sections, termId) {
  const warnings = generatedLoadWarnings(schedules, termId).map(warning => generatedLoadMessage(warning, termId));
  if (termSchoolLevel(termId) === 'shs') warnings.push(...shsSectionGaps(schedules, concurrentClasses(termId)).filter(g => !g.sectionBreak).map(shsGapMessage));
  sections.forEach(section => {
    aiDraftSubjectsFor(section, termId).forEach(subject => {
      subjectParts(subject).forEach(({ part, minutes }) => {
        const scheduled = schedules.filter(c => c.section === section.code && c.subjectCode === subject.code && classPart(c, subject, section.program) === part)
          .reduce((sum, c) => sum + classMinutes(c) / 60, 0);
        const required = minutes / 60;
        if (scheduled > 0 && scheduled < required) {
          warnings.push(`${section.code} ${subjectPartLabel(subject, part)}: ${scheduled} of ${required} required hours`);
        }
      });
    });
  });
  schedules.forEach(cls => {
    const section = sections.find(s => s.code === cls.section);
    if (section && !aiDraftInShift(cls, section.shift)) {
      warnings.push(`${cls.section} ${cls.subjectCode}: outside its ${section.shift || 'AM'} shift (${cls.day} ${formatTime12(cls.startTime)})`);
    }
  });
  schedules.filter(c => !c.aiPlaced).forEach(cls => {
    const section = sections.find(s => s.code === cls.section);
    const room = ROOMS.find(r => r.code === cls.room);
    if (section && room && room.cap < section.studentCount) {
      warnings.push(`${cls.section} ${cls.subjectCode}: ${section.studentCount} students in ${room.code} (${room.cap} seats)`);
    }
  });
  return [...new Set(warnings)];
}

function aiDraftSetStage(stage) {
  ['aiDraftSetup', 'aiDraftProgress', 'aiDraftPreview'].forEach(id => {
    document.getElementById(id).style.display = id === stage ? 'block' : 'none';
  });
  document.getElementById('aiDraftGenerateBtn').style.display = stage === 'aiDraftSetup' ? 'inline-flex' : 'none';
  document.getElementById('aiDraftApplyBtn').style.display = stage === 'aiDraftPreview' ? 'inline-flex' : 'none';
}

window.openAiDraftModal = function() {
  if (!CURRENT_USER || CURRENT_USER.role === 'faculty') {
    alert('Only scheduling staff can generate schedules.');
    return;
  }
  aiDraftResult = null;
  document.getElementById('aiDraftError').style.display = 'none';
  aiDraftSetStage('aiDraftSetup');
  document.getElementById('aiDraftModal').style.display = 'flex';
};

let aiDraftRunToken = 0;

window.closeAiDraftModal = function() {
  aiDraftRunToken++;
  aiDraftResult = null;
  document.getElementById('aiDraftModal').style.display = 'none';
};

function aiDraftShowError(message) {
  const el = document.getElementById('aiDraftError');
  el.textContent = message;
  el.style.display = 'block';
}

async function aiDraftRequestBatch(body) {
  if (!csrfToken && typeof refreshCsrfToken === 'function') await refreshCsrfToken();
  const res = await fetch('api/ai_schedule.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken || '' },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) throw new Error(data.message || 'The AI service could not create a draft.');
  return data.data.classes;
}

window.runAiDraft = async function() {
  const runToken = ++aiDraftRunToken;
  if (typeof flushScheduleSave === 'function') await flushScheduleSave();
  if (runToken !== aiDraftRunToken) return;
  const { activeTerm } = getActiveAcademicContext();
  const dateProblem = typeof scheduleDateProblem === 'function' ? scheduleDateProblem(activeTerm) : null;
  if (dateProblem) {
    aiDraftShowError(dateProblem);
    return;
  }
  const expectedVersion = activeTerm.scheduleVersion;
  const sections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
  if (sections.length === 0) {
    aiDraftShowError('Create sections in Step 4 before generating a schedule.');
    return;
  }

  const instructions = document.getElementById('aiDraftInstructions').value.trim();
  const avoidSaturday = aiAvoidsSaturday(instructions);
  const limits = Object.fromEntries(FACULTY.map(f => [f.name, facultyMaxUnits(f)]));
  const batches = [];
  for (let i = 0; i < sections.length; i += AI_DRAFT_BATCH_SIZE) {
    batches.push(sections.slice(i, i + AI_DRAFT_BATCH_SIZE));
  }

  document.getElementById('aiDraftError').style.display = 'none';
  aiDraftSetStage('aiDraftProgress');

  const locked = generationSeed(activeTerm.id);
  const lockedProblem = retainedClassProblem(locked, sections);
  if (lockedProblem) {
    aiDraftSetStage('aiDraftSetup');
    aiDraftShowError(lockedProblem);
    return;
  }
  const accepted = [...locked];
  const rejected = {};
  let proposed = 0;
  let failedBatches = 0;
  let lastError = '';

  for (let i = 0; i < batches.length; i++) {
    document.getElementById('aiDraftProgressText').textContent = `Gemini is drafting part ${i + 1} of ${batches.length}. This can take up to a minute.`;
    try {
      const classes = await aiDraftRequestBatch({
        term_id: activeTerm.id,
        section_codes: batches[i].map(s => s.code),
        limits,
        instructions,
        booked: [...accepted, ...concurrentClasses(activeTerm.id)].map(c => ({ day: c.day, start: c.startTime, end: c.endTime, room: c.room, teacher: c.instructor }))
      });
      proposed += classes.length;
      classes.forEach(raw => {
        const reason = aiDraftRejectReason(raw, accepted, sections, activeTerm.id, avoidSaturday);
        if (reason) rejected[reason] = (rejected[reason] || 0) + 1;
        else accepted.push(aiDraftBuildClass(raw, sections, activeTerm.id, accepted.length + 1));
      });
    } catch (e) {
      failedBatches++;
      lastError = e.message;
    }
  }

  if (runToken !== aiDraftRunToken || document.getElementById('aiDraftModal').style.display === 'none') return;
  if (getActiveAcademicContext().activeTerm.id !== activeTerm.id) {
    aiDraftSetStage('aiDraftSetup');
    aiDraftShowError('The selected term changed. Create a new draft for the current term.');
    return;
  }

  if (failedBatches === batches.length) {
    aiDraftSetStage('aiDraftSetup');
    aiDraftShowError(`${lastError} Your current schedule was not changed.`);
    return;
  }

  const proposedClasses = accepted.slice(locked.length);
  const complete = proposedClasses.filter(cls => {
    const section = sections.find(s => s.code === cls.section);
    const subject = aiDraftSubjectsFor(section, activeTerm.id).find(s => String(s.code).toUpperCase() === String(cls.subjectCode).toUpperCase());
    if (!subject) return false;
    const part = classPart(cls, subject, section.program);
    return aiDraftPartHours(accepted, cls, subject, section) >= Math.min(subjectPartMinutes(subject)[part] / 60, 3);
  });
  if (complete.length < proposedClasses.length) {
    rejected['Too few valid meetings for the subject, so it was rescheduled whole'] = proposedClasses.length - complete.length;
  }

  const savedUnassigned = UNASSIGNED_CLASSES;
  const savedReport = LAST_GENERATE_REPORT;
  let schedules, draftUnassigned;
  try {
    schedules = generateBestSchedules({ seed: locked, preferred: complete, avoidSaturday });
    draftUnassigned = UNASSIGNED_CLASSES;
  } finally {
    UNASSIGNED_CLASSES = savedUnassigned;
    LAST_GENERATE_REPORT = savedReport;
  }
  const kept = schedules.filter(c => c.aiPlaced && !c.locked).length;
  if (complete.length > kept) rejected['Replaced by the regular generator to improve the timetable'] = complete.length - kept;
  aiDraftResult = { schedules, termId: activeTerm.id, expectedVersion };
  aiDraftRenderPreview({
    schedules,
    sections,
    proposed,
    accepted: kept,
    rejected,
    failedBatches,
    totalBatches: batches.length,
    warnings: aiDraftWarnings(schedules, sections, activeTerm.id),
    unassigned: draftUnassigned
  });
  aiDraftSetStage('aiDraftPreview');
};

function aiDraftRenderPreview(r) {
  const filled = r.schedules.length - r.accepted;
  const notes = [];
  if (r.failedBatches > 0) notes.push(`${r.failedBatches} of ${r.totalBatches} AI request(s) failed, so the normal generator handled those sections.`);
  Object.entries(r.rejected).sort((a, b) => b[1] - a[1]).forEach(([reason, count]) => notes.push(`Rejected ${count}: ${reason}`));

  const listHtml = (title, items, color) => items.length === 0 ? '' : `
    <div style="margin-top:12px;">
      <div style="font-weight:700; font-size:0.893rem; color:${color}; margin-bottom:4px;">${escapeHtml(title)}</div>
      <ul style="margin:0; padding-left:18px; font-size:0.857rem; color:var(--text-secondary);">
        ${items.slice(0, 12).map(i => `<li>${escapeHtml(i)}</li>`).join('')}
        ${items.length > 12 ? `<li>and ${items.length - 12} more</li>` : ''}
      </ul>
    </div>`;

  const stat = (value, label) => `
    <div style="flex:1; min-width:90px; background:#F8FAFD; border:1px solid var(--border-subtle); border-radius:8px; padding:10px; text-align:center;">
      <div style="font-size:1.429rem; font-weight:800; color:var(--accent-primary);">${value}</div>
      <div style="font-size:0.857rem; color:var(--text-secondary);">${escapeHtml(label)}</div>
    </div>`;

  const sectionTables = r.sections.map(section => {
    const rows = r.schedules
      .filter(c => c.section === section.code)
      .sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day) || timeToMinutes(a.startTime) - timeToMinutes(b.startTime))
      .map(c => `<tr>
        <td>${escapeHtml(c.day)}</td>
        <td>${formatTime12(c.startTime)} – ${formatTime12(c.endTime)}</td>
        <td style="font-weight:600;">${escapeHtml(c.subjectCode)}</td>
        <td>${escapeHtml(c.room)}</td>
        <td>${escapeHtml(c.instructor)}</td>
        <td>${c.aiPlaced ? 'AI' : 'Filled'}</td>
      </tr>`).join('');
    return `<details style="margin-top:8px;">
      <summary style="cursor:pointer; font-weight:700; font-size:0.929rem;">${escapeHtml(section.code)} (${escapeHtml(section.name)})</summary>
      <div style="overflow-x:auto;"><table style="width:100%; font-size:0.857rem; margin-top:6px;">
        <thead><tr><th style="text-align:left;">Day</th><th style="text-align:left;">Time</th><th style="text-align:left;">Subject</th><th style="text-align:left;">Room</th><th style="text-align:left;">Teacher</th><th style="text-align:left;">Source</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6">No classes</td></tr>'}</tbody>
      </table></div>
    </details>`;
  }).join('');

  document.getElementById('aiDraftPreview').innerHTML = `
    <div style="display:flex; gap:8px; flex-wrap:wrap;">
      ${stat(r.schedules.length, 'Total classes')}
      ${stat(r.accepted, 'Placed by AI')}
      ${stat(filled, 'Filled by generator')}
      ${stat(r.unassigned.length, 'Unassigned')}
    </div>
    ${listHtml('Problems with the AI draft (these classes were not used)', notes, '#92400E')}
    ${listHtml('Could not be scheduled', r.unassigned.map(u => `${u.section} ${u.code}: ${u.reason}`), '#991B1B')}
    ${listHtml('Please review', r.warnings, '#92400E')}
    <div style="margin-top:14px; font-weight:700; font-size:0.929rem;">Preview by section</div>
    ${sectionTables}
    <div style="margin-top:14px; font-size:0.857rem; color:var(--text-secondary);">Nothing has been saved. Apply keeps existing SHS classes and locked College classes.</div>
  `;
}

window.applyAiDraft = async function() {
  if (!aiDraftResult) return;
  const btn = document.getElementById('aiDraftApplyBtn');
  const { schedules, termId, expectedVersion } = aiDraftResult;
  const problem = auditTimetable(schedules,termId).errors[0] || generatedDraftProblem(schedules, termId);
  if (problem) { aiDraftShowError(problem); return; }
  btn.disabled = true;
  try {
    const res = await saveTermSchedule('generate_baseline', termId, schedules, { strict: true, expected_version: expectedVersion });
    if (!res.ok) return;
    const saved = await res.json().catch(() => null);
    closeAiDraftModal();
    await loadServerState();
    clearEditUndo();
    alert(`AI schedule applied: ${schedules.length} classes saved.`);
    if (getActiveAcademicContext().activeTerm.id === termId) renderGenerateSummary(saved?.load_warnings);
  } catch (e) {
    aiDraftShowError('Could not reach the server. Your current schedule was not changed.');
  } finally {
    btn.disabled = false;
  }
};
