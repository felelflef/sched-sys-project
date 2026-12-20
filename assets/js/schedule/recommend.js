const RECOMMEND_PAIRS = [['Mon', 'Thu'], ['Tue', 'Fri'], ['Wed', 'Sat']];
let slotRecommendations = [];
let roomMergeSuggestions = [];

function recommendTimeRange(start, end) {
  const a = formatTime12(start);
  const b = formatTime12(end);
  return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)} – ${b}` : `${a} – ${b}`;
}

function recommendContext(ignoreIds = [], classes = null) {
  const { activeTerm } = getActiveAcademicContext();
  const ignore = new Set(ignoreIds);
  const termClasses = (classes || activeTermClasses()).filter(c => !ignore.has(c.id));
  const busy = new Map();
  const add = (kind, day, key, c) => {
    const k = `${kind}|${day}|${key}`;
    if (!busy.has(k)) busy.set(k, []);
    busy.get(k).push([timeToMinutes(c.startTime), timeToMinutes(c.endTime)]);
  };
  termClasses.forEach(c => { add('room', c.day, c.room, c); add('teacher', c.day, c.instructor, c); add('section', c.day, c.section, c); });
  concurrentClasses(activeTerm.id).forEach(c => { add('room', c.day, c.room, c); add('teacher', c.day, c.instructor, c); });
  const isFree = (kind, day, key, start, end) => !(busy.get(`${kind}|${day}|${key}`) || []).some(([s, e]) => start < e && end > s);
  const roomMinutes = {};
  termClasses.forEach(c => { roomMinutes[c.room] = (roomMinutes[c.room] || 0) + classMinutes(c); });
  const hasBreak = (name, m) => sectionGetsBreakIn(busy.get(`section|${m.day}|${name}`) || [], m.start, m.end);
  return { activeTerm, termClasses, isFree, roomMinutes, hasBreak };
}

function recommendPlacements({ sec, subj, part, meetings, ignoreIds = [], preferTeacher = '', limit = 3, onlyDays = null, skip = null,
  classes = null, onlyTeacher = '', excludeTeachers = [], teacherOk = null }) {
  const { activeTerm, termClasses, isFree, roomMinutes, hasBreak } = recommendContext(ignoreIds, classes);
  const isCollege = termSchoolLevel(activeTerm.id) !== 'shs';
  const [minRoomHours, maxRoomHours] = ROOM_WEEK_TARGET_HOURS;
  const rooms = ROOMS.filter(r => !roomFitProblem(r, subj, sec) && (part === 'lab' ? isLabRoomFor(r, sec.program, subj) : r.type === 'Lecture'));
  const level = termSchoolLevel(sec.termId);
  const addedUnits = meetings.reduce((sum, m) => sum + componentLoadUnits(subj, activeTerm.id, part, m), 0);
  const teachers = FACULTY.filter(f => !facultySetupIssues(f).length && isFacultyQualified(f, subj.code) && facultyTeachesLevel(f, level))
    .filter(f => (!onlyTeacher || f.name === onlyTeacher) && !excludeTeachers.includes(f.name))
    .filter(f => facultyLoadUnits(f.name, termClasses) + concurrentLoadUnits(f.name, activeTerm.id) + addedUnits <= facultyMaxUnits(f) + 0.001)
    .sort((a, b) => (b.name === preferTeacher) - (a.name === preferTeacher) || facultyLoadUnits(a.name, termClasses) - facultyLoadUnits(b.name, termClasses));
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
  for (const days of dayPlans) {
    const affected = day => days.includes(day) || vacated.has(day);
    const kept = isCollege ? [] : sectionClasses.filter(c => affected(c.day));
    for (let start = shiftFrom; start + longest <= Math.min(shiftTo, LAST_GENERATED_MINUTE); start += 30) {
      const ms = days.map((day, i) => ({ day, start, end: start + meetings[i] }));
      if (!ms.every(m => isFree('section', m.day, sec.code, m.start, m.end) && hasBreak(sec.code, m))) continue;
      const proposed = ms.map(m => ({ day: m.day, startTime: minutesToTime(m.start), endTime: minutesToTime(m.end) }));
      const teacher = teachers.find(t => {
        if (!ms.every((m, i) => isFree('teacher', m.day, t.name, m.start, m.end)
          && !facultyAvailabilityProblem(t.name, m.day, proposed[i].startTime, proposed[i].endTime))) return false;
        if (kept.length) {
          const added = proposed.map(m => ({ ...m, section: sec.code, instructor: t.name }));
          if (shsSectionGaps([...kept, ...added]).some(g => !g.sectionBreak)) return false;
        }
        return !teacherOk || teacherOk(t.name, proposed);
      });
      if (!teacher) continue;
      for (const room of rooms) {
        if (skip && days.length === 1 && days[0] === skip.day && start === skip.start && room.code === skip.room) continue;
        if (!ms.every(m => isFree('room', m.day, room.code, m.start, m.end))) continue;
        const before = (roomMinutes[room.code] || 0) / 60;
        const after = before + meetings.reduce((a, b) => a + b, 0) / 60;
        const roomMax = roomWeekMaxHours(room);
        const late = sec.shift !== 'PM' && ms.some(m => m.end > NORMAL_DAY_END_MINUTE);
        const score = (late ? 1000 : 0) + (after > roomMax ? 300 : 0) + (before === 0 ? 150 : Math.max(0, roomMax - after))
          - (sectionRooms.has(room.code) ? 30 : 0) - (teacher.name === preferTeacher ? 50 : 0) + start / 1000;
        options.push({ days, start, meetings, room: room.code, teacher: teacher.name, before, after, late, score,
          reachesTarget: after >= minRoomHours - 0.001 && after <= roomMax + 0.001 });
      }
    }
  }
  const seen = new Set();
  return options.sort((a, b) => a.score - b.score).filter(o => {
    const key = `${o.days.join()}|${o.start}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, limit);
}

function recommendationLabel(o) {
  const times = [...new Set(o.meetings.map(m => recommendTimeRange(minutesToTime(o.start), minutesToTime(o.start + m))))].join(' / ');
  return `${o.days.join(' & ')}, ${times}`;
}

function recommendationNote(o) {
  const hours = h => formatUnits(Math.round(h * 10) / 10);
  return `${escapeHtml(o.room)} (now ${hours(o.before)} → ${hours(o.after)} hrs a week${o.reachesTarget ? ', on target' : ''}) · ${escapeHtml(o.teacher)}`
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
  const meetings = termSchoolLevel(activeTerm.id) === 'shs' ? splitIntoMeetings(minutes) : splitIntoPairMeetings(minutes);
  const preferTeacher = sectionChosenTeacher(sec, subj.code.toUpperCase())?.name || '';
  slotRecommendations = recommendPlacements({ sec, subj, part: missing.part, meetings, preferTeacher }).map(o => ({ ...o, sec, subj }));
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
  const added = [];
  for (const [i, minutes] of o.meetings.entries()) {
    const cls = {
      id: `SCH-MANUAL-${Date.now()}-${i}`, termId: activeTerm.id, section: o.sec.code, program: o.sec.program, year: String(o.sec.year),
      subjectCode: o.subj.code, subjectTitle: o.subj.name, type: o.subj.type, units: componentLoadUnits(o.subj, activeTerm.id, classPart({room:o.room}, o.subj, o.sec.program), minutes), room: o.room, instructor: o.teacher,
      day: o.days[i], startTime: minutesToTime(o.start), endTime: minutesToTime(o.start + minutes)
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
    onlyDays: partner ? [item.day] : null, skip: { day: item.day, start: timeToMinutes(item.startTime), room: item.room } });
  window.editRecommendations = options;
  if (options.length === 0) return '';
  return `<div class="rec-box"><div class="rec-title">Recommended times for this class <small>${partner ? `other times and rooms on ${escapeHtml(item.day)}, so its day pair stays` : 'free for the section, room and teacher'}</small></div>`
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
};

function findRoomMergeSuggestions() {
  const { termClasses, isFree, roomMinutes } = recommendContext();
  const [minRoomHours, maxRoomHours] = ROOM_WEEK_TARGET_HOURS;
  const minutes = { ...roomMinutes };
  const taken = new Map();
  const under = Object.keys(minutes).filter(r => minutes[r] / 60 < minRoomHours - 0.001).sort((a, b) => minutes[a] - minutes[b]);
  const suggestions = [];
  under.forEach(from => {
    const fromClasses = termClasses.filter(c => c.room === from);
    const moves = [];
    const planned = { ...minutes };
    const plannedTaken = new Map(taken);
    for (const c of fromClasses) {
      const sec = ACADEMIC_SECTIONS.find(s => s.code === c.section && s.termId === c.termId);
      const subj = sec && curriculumSubjectFor(sec, c.subjectCode, sec.termId);
      if (!subj || c.locked || sectionShiftProblem(c, sec)) return;
      const part = classPart(c, subj, sec.program);
      const start = timeToMinutes(c.startTime);
      const end = timeToMinutes(c.endTime);
      const to = ROOMS.filter(r => r.code !== from && (planned[r.code] || 0) > 0 && !under.includes(r.code)
          && !roomFitProblem(r, subj, sec) && (part === 'lab' ? isLabRoomFor(r, sec.program, subj) : r.type === 'Lecture')
          && (planned[r.code] + end - start) / 60 <= roomWeekMaxHours(r) + 0.001
          && isFree('room', c.day, r.code, start, end) && !(plannedTaken.get(`${r.code}|${c.day}`) || []).some(([s, e]) => start < e && end > s))
        .sort((a, b) => (planned[b.code] || 0) - (planned[a.code] || 0))[0];
      if (!to) return;
      moves.push({ id: c.id, to: to.code });
      planned[to.code] += end - start;
      planned[from] -= end - start;
      const key = `${to.code}|${c.day}`;
      plannedTaken.set(key, [...(plannedTaken.get(key) || []), [start, end]]);
    }
    if (moves.length === 0) return;
    Object.assign(minutes, planned);
    plannedTaken.forEach((v, k) => taken.set(k, v));
    const targets = [...new Set(moves.map(m => m.to))];
    suggestions.push({ from, moves, hours: roomMinutes[from] / 60, targets: targets.map(t => ({ room: t, after: minutes[t] / 60 })) });
  });
  return suggestions;
}

function roomMergeLinesHtml() {
  roomMergeSuggestions = findRoomMergeSuggestions();
  return roomMergeSuggestions.map((s, i) => `
    <li class="warn rec-merge"><span aria-hidden="true">→</span> Suggestion: move ${escapeHtml(s.from)}'s ${s.moves.length} class${s.moves.length === 1 ? '' : 'es'} (${formatUnits(s.hours)} hrs) into
      ${s.targets.map(t => `${escapeHtml(t.room)} (→ ${formatUnits(Math.round(t.after * 10) / 10)} hrs)`).join(', ')}, same days and times; ${escapeHtml(s.from)} becomes free.
      <button type="button" class="btn btn-outline btn-sm" onclick="applyRoomMerge(${i})">Apply Suggestion</button></li>`).join('');
}

window.applyRoomMerge = function(index) {
  const s = roomMergeSuggestions[index];
  if (!s) return;
  s.moves.forEach(m => {
    const c = MASTER_SCHEDULE_DATA.find(x => x.id === m.id);
    if (c) c.room = m.to;
  });
  queueScheduleSave();
  renderGrid();
  updateScheduleStats();
  renderGenerateSummary();
};
