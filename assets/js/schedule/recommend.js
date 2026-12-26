const RECOMMEND_PAIRS = [['Mon', 'Thu'], ['Tue', 'Fri'], ['Wed', 'Sat']];
let slotRecommendations = [];

function recommendTimeRange(start, end) {
  const a = formatTime12(start);
  const b = formatTime12(end);
  return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)} – ${b}` : `${a} – ${b}`;
}

function recommendContext(ignoreIds = [], classes = null) {
  const { activeTerm } = getActiveAcademicContext();
  const ignore = new Set(ignoreIds);
  const termClasses = (classes || activeTermClasses()).filter(c => !ignore.has(c.id));
  const concurrent = concurrentClasses(activeTerm.id);
  const busy = new Map();
  const add = (kind, day, key, c) => {
    const k = `${kind}|${day}|${key}`;
    if (!busy.has(k)) busy.set(k, []);
    busy.get(k).push([timeToMinutes(c.startTime), timeToMinutes(c.endTime), c.termId || activeTerm.id]);
  };
  termClasses.forEach(c => { add('room', c.day, c.room, c); add('teacher', c.day, c.instructor, c); add('section', c.day, c.section, c); });
  concurrent.forEach(c => { add('room', c.day, c.room, c); add('teacher', c.day, c.instructor, c); });
  const isFree = (kind, day, key, start, end) => !(busy.get(`${kind}|${day}|${key}`) || []).some(([s, e]) => start < e && end > s);
  const roomMinutes = Object.fromEntries(concurrentRoomMinutes(concurrent));
  termClasses.forEach(c => { roomMinutes[c.room] = (roomMinutes[c.room] || 0) + classMinutes(c); });
  const prepMap = new Map();
  for (const c of termClasses.concat(concurrent)) {
    if (!c.instructor || !c.subjectCode) continue;
    if (!prepMap.has(c.instructor)) prepMap.set(c.instructor, new Set());
    prepMap.get(c.instructor).add(subjectPrepKey(c.subjectCode, c.subjectTitle));
  }
  const hasBreak = (name, m) => sectionGetsBreakIn(busy.get(`section|${m.day}|${name}`) || [], m.start, m.end);
  const teacherHasBreak = (name, m) => {
    const blocks = busy.get(`teacher|${m.day}|${name}`) || [];
    return typeof instructorRunFits === 'function'
      ? instructorRunFits(blocks, m.start, m.end, activeTerm.id)
      : sectionGetsBreakIn(blocks, m.start, m.end);
  };
  return { activeTerm, termClasses, isFree, roomMinutes, prepMap, hasBreak, teacherHasBreak };
}

function recommendPlacements({ sec, subj, part, meetings, ignoreIds = [], preferTeacher = '', limit = 3, onlyDays = null, skip = null,
  preferredStart = null, classes = null, onlyTeacher = '', onlyRoom = '', excludeTeachers = [], teacherOk = null }) {
  const { activeTerm, termClasses, isFree, roomMinutes, prepMap, hasBreak, teacherHasBreak } = recommendContext(ignoreIds, classes);
  const isCollege = termSchoolLevel(activeTerm.id) !== 'shs';
  const [minRoomHours] = ROOM_WEEK_TARGET_HOURS;
  const rooms = includedRoomsForTerm(activeTerm.id)
    .filter(r => (!onlyRoom || r.code === onlyRoom) && !roomFitProblem(r, subj, sec) && (part === 'lab' ? isLabRoomFor(r, sec.program, subj) : r.type === 'Lecture'));
  const level = termSchoolLevel(sec.termId);
  const addedUnits = meetings.reduce((sum, m) => sum + componentLoadUnits(subj, activeTerm.id, part, m), 0);
  const targetPrep = subjectPrepKey(subj.code, subj.name);
  const teachers = includedFacultyForTerm(activeTerm.id, level).filter(f => !facultySetupIssues(f).length && isFacultyQualified(f, subj.code))
    .filter(f => (!onlyTeacher || f.name === onlyTeacher) && !excludeTeachers.includes(f.name))
    .filter(f => facultyLoadUnits(f.name, termClasses) + concurrentLoadUnits(f.name, activeTerm.id) + addedUnits <= facultyMaxUnits(f) + 0.001)
    .filter(f => {
      if (f.status !== 'Full-time') return true;
      const preps = prepMap.get(f.name);
      return !preps || preps.size < 4 || preps.has(targetPrep);
    })
    .sort((a, b) => (b.name === preferTeacher) - (a.name === preferTeacher)
      || Number(b.status === 'Full-time') - Number(a.status === 'Full-time')
      || facultyLoadUnits(a.name, termClasses) - facultyLoadUnits(b.name, termClasses));
  const sectionClasses = termClasses.filter(c => c.section === sec.code);
  const sectionRooms = new Set(sectionClasses.map(c => c.room));
  // A move can leave a hole on its original day even when the new day is empty.
  const vacated = new Set((classes || activeTermClasses())
    .filter(c => c.section === sec.code && ignoreIds.includes(c.id)).map(c => c.day));
  const dayPlans = meetings.length === 2 ? (isCollege ? RECOMMEND_PAIRS : [['Mon', 'Thu'], ['Tue', 'Fri'], ['Wed', 'Sat'], ['Mon', 'Wed'], ['Tue', 'Thu']])
    : meetings.length === 1 ? (onlyDays || DAYS).map(d => [d]) : dayCombinations(DAYS, meetings.length);
  const [shiftFrom, shiftTo] = SHIFT_WINDOWS[sec.shift || 'AM'] || SHIFT_WINDOWS.AM;
  const longest = Math.max(...meetings);
  const options = [];

  function evaluate(days, starts, split = false) {
    const ms = days.map((day, i) => ({ day, start: starts[i], end: starts[i] + meetings[i] }));
    if (!ms.every(m => isFree('section', m.day, sec.code, m.start, m.end) && hasBreak(sec.code, m))) return;
    const affected = day => days.includes(day) || vacated.has(day);
    const kept = isCollege ? [] : sectionClasses.filter(c => affected(c.day));
    const proposed = ms.map(m => ({ day: m.day, startTime: minutesToTime(m.start), endTime: minutesToTime(m.end) }));
    const teacher = teachers.find(t => {
      if (!ms.every((m, i) => isFree('teacher', m.day, t.name, m.start, m.end)
        && teacherHasBreak(t.name, m)
        && !facultyAvailabilityProblem(t.name, m.day, proposed[i].startTime, proposed[i].endTime))) return false;
      if (kept.length) {
        const added = proposed.map(m => ({ ...m, section: sec.code, instructor: t.name }));
        if (shsSectionGaps([...kept, ...added]).some(g => !g.sectionBreak)) return false;
      }
      return !teacherOk || teacherOk(t.name, proposed);
    });
    if (!teacher) return;
    const overflow = isCollege ? ms.reduce((sum, m) => sum + shiftOverflowMinutes(sec, m.start, m.end), 0) : 0;
    const late = sec.shift !== 'PM' && ms.some(m => m.end > NORMAL_DAY_END_MINUTE);
    const splitPenalty = split ? 450 + Math.abs(starts[0] - starts[1]) / 10 : 0;
    for (const room of rooms) {
      if (skip && days.length === 1 && days[0] === skip.day && starts[0] === skip.start && room.code === skip.room) continue;
      if (!ms.every(m => isFree('room', m.day, room.code, m.start, m.end))) continue;
      const before = (roomMinutes[room.code] || 0) / 60;
      const after = before + meetings.reduce((a, b) => a + b, 0) / 60;
      const roomMax = roomWeekMaxHours(room);
      if (onlyDays && preferredStart !== null && after > roomMax) continue;
      const score = (overflow > 0 ? 700 + overflow : 0) + splitPenalty + (late ? 1000 : 0)
        + (preferredStart !== null && starts[0] !== preferredStart ? 450 + Math.abs(starts[0] - preferredStart) / 10 : 0)
        + (after > roomMax ? 300 : 0) + (before === 0 ? 150 : Math.max(0, roomMax - after))
        - (sectionRooms.has(room.code) ? 30 : 0) - (teacher.name === preferTeacher ? 50 : 0) + starts[0] / 1000;
      options.push({ days, start: starts[0], starts, split, extended: overflow > 0, meetings, room: room.code, teacher: teacher.name, before, after, late, score,
        reachesTarget: after >= minRoomHours - 0.001 && after <= roomMax + 0.001 });
    }
  }

  const maxStart = Math.min(shiftTo, LAST_GENERATED_MINUTE) - longest;
  for (const days of dayPlans) {
    for (let start = shiftFrom; start <= maxStart; start += 30) {
      evaluate(days, days.map(() => start), false);
    }
  }
  if (isCollege && meetings.length === 2 && options.length < limit) {
    const [extFrom, extTo] = COLLEGE_EXTENDED_WINDOWS[sec.shift || 'AM'] || [shiftFrom, shiftTo];
    const fFrom = Math.max(shiftFrom, extFrom);
    const fMax = Math.min(shiftTo, extTo, LAST_GENERATED_MINUTE) - longest;
    for (const days of dayPlans) {
      for (let s1 = fFrom; s1 <= fMax; s1 += 30) {
        if (!isFree('section', days[0], sec.code, s1, s1 + meetings[0])) continue;
        for (let s2 = fFrom; s2 <= fMax; s2 += 30) {
          if (s2 === s1) continue;
          evaluate(days, [s1, s2], true);
          if (options.length >= limit * 6) break;
        }
      }
    }
  }
  const seen = new Set();
  return options.sort((a, b) => a.score - b.score).filter(o => {
    const key = `${o.days.join()}|${(o.starts || [o.start]).join()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, limit);
}

function recommendationLabel(o) {
  if (o.split && o.starts && o.starts.length === 2) {
    return `${o.days[0]} ${recommendTimeRange(minutesToTime(o.starts[0]), minutesToTime(o.starts[0] + o.meetings[0]))} & ${o.days[1]} ${recommendTimeRange(minutesToTime(o.starts[1]), minutesToTime(o.starts[1] + o.meetings[1]))}`;
  }
  const times = [...new Set(o.meetings.map(m => recommendTimeRange(minutesToTime(o.start), minutesToTime(o.start + m))))].join(' / ');
  return `${o.days.join(' & ')}, ${times}`;
}

function recommendationNote(o) {
  const hours = h => formatUnits(Math.round(h * 10) / 10);
  return `${escapeHtml(o.room)} (now ${hours(o.before)} → ${hours(o.after)} hrs a week${o.reachesTarget ? ', on target' : ''}) · ${escapeHtml(o.teacher)}`
    + (o.extended ? ' · extended shift' : '')
    + (o.split ? ' · split times' : '')
    + (o.late ? ' · ends after 5:00 PM' : '');
}

window.renderSlotRecommendations = function() {
  const box = document.getElementById('slotRecommendations');
  if (!box) return;
  slotRecommendations = [];
  const { activeTerm } = getActiveAcademicContext();
  const code = (document.getElementById('slotSubjectInput')?.value || '').trim().toUpperCase();
  const sectionCode = (document.getElementById('slotSectionInput')?.value || '').trim().toUpperCase();
  const sec = ACADEMIC_SECTIONS.find(s => s.code.toUpperCase() === sectionCode && s.termId === activeTerm.id);
  const subj = sec && code ? curriculumSubjectFor(sec, code, activeTerm.id) : null;
  if (!sec || !subj) {
    box.innerHTML = '<p class="rec-hint">Enter the section and subject to see the recommended day, time, room and teacher.</p>';
    return;
  }
  const preferredPart = typeof slotModalState !== 'undefined' ? slotModalState.part : '';
  const missingParts = sectionSubjectProgress(sec).filter(p => p.subject.code.toUpperCase() === subj.code.toUpperCase() && p.scheduledMinutes < p.requiredMinutes);
  const missing = (preferredPart && missingParts.find(p => p.part === preferredPart)) || missingParts[0];
  if (!missing) {
    box.innerHTML = `<p class="rec-hint">Every hour of ${escapeHtml(subj.code)} is already on ${escapeHtml(sec.code)}'s timetable.</p>`;
    return;
  }
  const minutes = missing.requiredMinutes - missing.scheduledMinutes;
  const plan = missingMeetingPlan(sec, missing);
  if (plan.problem) {
    box.innerHTML = '<p class="rec-hint">' + escapeHtml(plan.problem) + '</p>';
    return;
  }
  slotRecommendations = recommendPlacements({ sec, subj, part: missing.part, ...plan }).map(o => ({ ...o, sec, subj, part: missing.part }));
  box.innerHTML = `<div class="rec-title">Recommended for ${escapeHtml(missing.label)} <small>${formatUnits(minutes / 60)} hrs still needed</small></div>`
    + (slotRecommendations.length === 0
      ? '<p class="rec-hint">No free time fits the scheduling rules. Check section gaps, section breaks, availability and rooms.</p>'
      : slotRecommendations.map((o, i) => `
        <div class="rec-option">
          <div><strong>${escapeHtml(recommendationLabel(o))}</strong><div class="rec-note">${recommendationNote(o)}</div></div>
          <button type="button" class="btn btn-primary btn-sm" onclick="addRecommendedClasses(${i})">Add ${o.meetings.length === 1 ? 'Class' : `${o.meetings.length} Classes`}</button>
        </div>`).join(''));
};

window.addRecommendedClasses = function(index) {
  const o = slotRecommendations[index];
  if (!o) return;
  const { activeTerm } = getActiveAcademicContext();
  if (o.sec.termId !== activeTerm.id) return;
  const retained = retainedPair(o.sec, o.subj, o.part);
  if (retained?.problem || (retained?.days && (o.days.length !== 1 || o.days[0] !== retained.days[0][0]
      || o.meetings[0] !== retained.lengths[0] || o.teacher !== retained.instructor || o.room !== retained.room))) {
    renderSlotRecommendations();
    return;
  }
  const added = [];
  for (const [i, minutes] of o.meetings.entries()) {
    const mStart = o.starts ? o.starts[i] : o.start;
    const cls = {
      id: `SCH-MANUAL-${Date.now()}-${i}`, termId: activeTerm.id, section: o.sec.code, program: o.sec.program, year: String(o.sec.year),
      subjectCode: o.subj.code, subjectTitle: o.subj.name, type: o.subj.type, units: componentLoadUnits(o.subj, activeTerm.id, classPart({room:o.room}, o.subj, o.sec.program), minutes), room: o.room, instructor: o.teacher,
      day: o.days[i], startTime: minutesToTime(mStart), endTime: minutesToTime(mStart + minutes)
    };
    const problem = placementProblem(cls) || checkGlobalClassConflict(cls) || facultyAvailabilityProblem(cls.instructor, cls.day, cls.startTime, cls.endTime);
    if (problem) {
      added.forEach(c => { MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(x => x !== c); });
      const err = document.getElementById('slotModalError');
      if (err) { err.textContent = problem; err.style.display = 'block'; }
      return;
    }
    MASTER_SCHEDULE_DATA.push(cls);
    added.push(cls);
  }
  queueScheduleSave();
  closeSlotModal();
  renderGrid();
  updateScheduleStats();
};

function editRecommendationsHtml(item) {
  const { activeTerm } = getActiveAcademicContext();
  const sec = ACADEMIC_SECTIONS.find(s => s.code === item.section && s.termId === activeTerm.id);
  const subj = sec && curriculumSubjectFor(sec, item.subjectCode, activeTerm.id);
  if (!sec || !subj) return '';
  const part = classPart(item, subj, sec.program);
  const partner = termSchoolLevel(activeTerm.id) !== 'shs' && activeTermClasses().some(c => c.id !== item.id && c.section === item.section
    && (c.subjectCode || '').toUpperCase() === item.subjectCode.toUpperCase() && classPart(c, subj, sec.program) === part && c.day !== item.day);
  const options = recommendPlacements({ sec, subj, part, meetings: [classMinutes(item)], ignoreIds: [item.id], preferTeacher: item.instructor,
    onlyTeacher: partner ? item.instructor : '', onlyRoom: partner ? item.room : '',
    onlyDays: partner ? [item.day] : null, skip: { day: item.day, start: timeToMinutes(item.startTime), room: item.room } });
  window.editRecommendations = options;
  if (options.length === 0) return '';
  return `<div class="rec-box"><div class="rec-title">Recommended times for this class <small>${partner ? `other times on ${escapeHtml(item.day)} keeping ${escapeHtml(item.room)} &amp; ${escapeHtml(item.instructor)} so its day pair stays intact` : 'free for the section, room and teacher'}</small></div>`
    + options.map((o, i) => `
      <div class="rec-option">
        <div><strong>${escapeHtml(recommendationLabel(o))}</strong><div class="rec-note">${recommendationNote(o)}</div></div>
        <button type="button" class="btn btn-outline btn-sm" onclick="useEditRecommendation(${i})">Use</button>
      </div>`).join('') + '</div>';
}

window.useEditRecommendation = function(index) {
  const o = (window.editRecommendations || [])[index];
  if (!o) return;
  const set = (id, value) => { const el = document.getElementById(id); if (el) el.value = value; };
  set('editScheduleDay', o.days[0]);
  set('editScheduleStartTime', minutesToTime(o.start));
  set('editScheduleEndTime', minutesToTime(o.start + o.meetings[0]));
  set('editScheduleRoom', o.room);
  set('editScheduleInstructor', o.teacher);
  if (typeof refreshEditClassPickers === 'function') refreshEditClassPickers();
};
