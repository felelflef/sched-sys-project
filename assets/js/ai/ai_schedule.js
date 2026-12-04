// ai schedule draft
// Gemini proposes classes, every class is checked here,
// the normal generator fills the gaps, and nothing is
// saved until an admin clicks apply.

const AI_DRAFT_BATCH_SIZE = 8;
const AI_DRAFT_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

let aiDraftResult = null;

function aiDraftSubjectsFor(section, termId) {
  return CURRICULUM_SUBJECTS.filter(s =>
    s.isIncluded !== false && s.termId === termId && s.program === section.program && s.year === section.year
  );
}

// lab hours go in the section's kind of lab, lecture hours in a lecture room
function aiDraftRoomFits(room, subject, section) {
  if (room.cap < section.studentCount) return false;
  const { lec, lab } = subjectPartMinutes(subject);
  if (lab > 0 && isLabRoomFor(room, section.program)) return true;
  return lec > 0 && room.type === 'Lecture';
}

function aiDraftPartHours(classes, cls, subject, section) {
  const part = classPart(cls, subject, section.program);
  return classes.filter(c => c.section === cls.section && c.subjectCode === cls.subjectCode && classPart(c, subject, section.program) === part)
    .reduce((sum, c) => sum + aiDraftHours(c), 0);
}

function aiDraftHours(cls) {
  return (timeToMinutes(cls.endTime) - timeToMinutes(cls.startTime)) / 60;
}

// returns a reason this class can't be used, or null if it passes every rule.
function aiDraftRejectReason(raw, accepted, sections, termId) {
  const section = sections.find(s => s.code === raw.section);
  if (!section) return 'Unknown section';

  const subject = aiDraftSubjectsFor(section, termId).find(s => s.code === raw.subject);
  if (!subject) return 'Subject is not in this section\'s curriculum';

  const room = ROOMS.find(r => r.code === raw.room);
  if (!room) return 'Unknown room';
  if (!aiDraftRoomFits(room, subject, section)) return 'Room is too small or the wrong type';

  const teacher = FACULTY.find(f => f.name === raw.teacher);
  if (!teacher) return 'Unknown teacher';
  const eligibility = checkFacultySubjectConflict(raw.teacher, raw.subject, raw.section);
  if (eligibility) return 'Teacher is not qualified for this subject';

  if (!AI_DRAFT_DAYS.includes(raw.day)) return 'Invalid day';
  if (!/^\d{2}:\d{2}$/.test(raw.start || '') || !/^\d{2}:\d{2}$/.test(raw.end || '')) return 'Invalid time';
  const start = timeToMinutes(raw.start);
  const end = timeToMinutes(raw.end);
  if (start < CLASS_DAY_START || end > CLASS_DAY_END || end - start < 60 || end - start > 240) return 'Time is outside school hours or an invalid length';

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

  const hours = (end - start) / 60;
  const part = classPart({ room: raw.room }, subject, section.program);
  const partHours = aiDraftPartHours(accepted, { section: raw.section, subjectCode: raw.subject, room: raw.room }, subject, section);
  if (partHours + hours > subjectPartMinutes(subject)[part] / 60) return `More ${part === 'lab' ? 'lab' : 'lecture'} hours than the subject requires`;

  const addedUnits = subjectLoadUnits(subject, termId) * hours * 60 / (subjectWeeklyMinutes(subject) || hours * 60);
  if (facultyLoadUnits(raw.teacher, accepted) + concurrentLoadUnits(raw.teacher, termId) + addedUnits > facultyMaxUnits(teacher) + 0.001) return 'Teacher would exceed their maximum load';

  return null;
}

// turns one class proposed by gemini into a timetable class (section, subject, room, teacher, hours)
function aiDraftBuildClass(raw, sections, termId, index) {
  const section = sections.find(s => s.code === raw.section);
  const subject = aiDraftSubjectsFor(section, termId).find(s => s.code === raw.subject);
  const hours = (timeToMinutes(raw.end) - timeToMinutes(raw.start)) / 60;
  const totalHours = subjectWeeklyMinutes(subject) / 60;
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
    units: Math.round((subject.units * hours / totalHours) * 100) / 100,
    room: raw.room,
    instructor: raw.teacher,
    day: raw.day,
    startTime: raw.start,
    endTime: raw.end
  };
}

// matches the time ranges the generator tries first for each shift
function aiDraftInShift(cls, shift) {
  const start = timeToMinutes(cls.startTime);
  const end = timeToMinutes(cls.endTime);
  if (shift === 'PM') return start >= 13 * 60;
  if (shift === 'MIDSHIFT') return start >= 10 * 60 && end <= 16 * 60;
  return end <= 13 * 60;
}

// lists subject hours the ai draft left unscheduled for each section
function aiDraftWarnings(schedules, sections, termId) {
  const warnings = [];
  sections.forEach(section => {
    aiDraftSubjectsFor(section, termId).forEach(subject => {
      subjectParts(subject).forEach(({ part, minutes }) => {
        const scheduled = schedules.filter(c => c.section === section.code && c.subjectCode === subject.code && classPart(c, subject, section.program) === part)
          .reduce((sum, c) => sum + aiDraftHours(c), 0);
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

// opens the ai draft window (editors only, not in demo mode)
window.openAiDraftModal = function() {
  if (IS_STANDALONE) {
    alert('AI scheduling is not available in demo mode.');
    return;
  }
  if (!CURRENT_USER || CURRENT_USER.role === 'faculty') {
    alert('Only scheduling staff can generate schedules.');
    return;
  }
  aiDraftResult = null;
  document.getElementById('aiDraftError').style.display = 'none';
  aiDraftSetStage('aiDraftSetup');
  document.getElementById('aiDraftModal').style.display = 'flex';
};

window.closeAiDraftModal = function() {
  aiDraftResult = null;
  document.getElementById('aiDraftModal').style.display = 'none';
};

function aiDraftShowError(message) {
  const el = document.getElementById('aiDraftError');
  el.textContent = message;
  el.style.display = 'block';
}

// sends one batch of sections to api/ai_schedule.php, which asks gemini for their classes
async function aiDraftRequestBatch(body) {
  const res = await fetch('api/ai_schedule.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken || '' },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) throw new Error(data.message || 'The AI service could not create a draft.');
  return data.data.classes;
}

// ai draft: asks gemini for classes section by section, checks every class against the same rules as generate, and fills the gaps with the normal generator
window.runAiDraft = async function() {
  const { activeTerm } = getActiveAcademicContext();
  const sections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
  if (sections.length === 0) {
    aiDraftShowError('Create sections in Step 4 before generating a schedule.');
    return;
  }

  const instructions = document.getElementById('aiDraftInstructions').value.trim();
  const limits = Object.fromEntries(FACULTY.map(f => [f.name, facultyMaxUnits(f)]));
  const batches = [];
  for (let i = 0; i < sections.length; i += AI_DRAFT_BATCH_SIZE) {
    batches.push(sections.slice(i, i + AI_DRAFT_BATCH_SIZE));
  }

  document.getElementById('aiDraftError').style.display = 'none';
  aiDraftSetStage('aiDraftProgress');

  const accepted = [];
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
        const reason = aiDraftRejectReason(raw, accepted, sections, activeTerm.id);
        if (reason) rejected[reason] = (rejected[reason] || 0) + 1;
        else accepted.push(aiDraftBuildClass(raw, sections, activeTerm.id, accepted.length + 1));
      });
    } catch (e) {
      failedBatches++;
      lastError = e.message;
    }
  }

  if (document.getElementById('aiDraftModal').style.display === 'none') return;

  if (failedBatches === batches.length) {
    aiDraftSetStage('aiDraftSetup');
    aiDraftShowError(`${lastError} Your current schedule was not changed.`);
    return;
  }

  // a lecture or lab part left with too few valid meetings goes back to the generator to be placed whole
  const complete = accepted.filter(cls => {
    const section = sections.find(s => s.code === cls.section);
    const subject = aiDraftSubjectsFor(section, activeTerm.id).find(s => s.code === cls.subjectCode);
    const part = classPart(cls, subject, section.program);
    return aiDraftPartHours(accepted, cls, subject, section) >= Math.min(subjectPartMinutes(subject)[part] / 60, 3);
  });
  if (complete.length < accepted.length) {
    rejected['Too few valid meetings for the subject, so it was rescheduled whole'] = accepted.length - complete.length;
  }

  // the normal generator fills anything Gemini missed or got wrong, within teaching limits
  const schedules = generateBestSchedules({ seed: complete });
  aiDraftResult = { schedules, termId: activeTerm.id };
  aiDraftRenderPreview({
    schedules,
    sections,
    proposed,
    accepted: complete.length,
    rejected,
    failedBatches,
    totalBatches: batches.length,
    warnings: aiDraftWarnings(schedules, sections, activeTerm.id),
    unassigned: UNASSIGNED_CLASSES
  });
  aiDraftSetStage('aiDraftPreview');
};

// shows the ai draft result: classes accepted, filled in, and rejected with reasons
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
      .sort((a, b) => AI_DRAFT_DAYS.indexOf(a.day) - AI_DRAFT_DAYS.indexOf(b.day) || timeToMinutes(a.startTime) - timeToMinutes(b.startTime))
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
    <div style="margin-top:14px; font-size:0.857rem; color:var(--text-secondary);">Nothing has been saved. Apply replaces this term's current schedule.</div>
  `;
}

// saves the ai draft as the term's timetable with generate_baseline (keeps a copy of the old one for undo)
window.applyAiDraft = async function() {
  if (!aiDraftResult) return;
  const btn = document.getElementById('aiDraftApplyBtn');
  const { schedules, termId } = aiDraftResult;
  btn.disabled = true;
  try {
    const res = await saveTermSchedule('generate_baseline', termId, schedules, { strict: true });
    if (!res.ok) return; // the save helper has already shown the server's message
    closeAiDraftModal();
    await loadServerState();
    clearEditUndo();   // a whole new timetable; undo last generate covers going back from here
    alert(`AI schedule applied: ${schedules.length} classes saved.`);
    if (typeof renderGenerateSummary === 'function') renderGenerateSummary();
  } catch (e) {
    aiDraftShowError('Could not reach the server. Your current schedule was not changed.');
  } finally {
    btn.disabled = false;
  }
};
