/* ═══════════════════════════════════════════════════
   SCHEDULE RECOMMENDATIONS (rule-based, no AI)
   When and where a class should go: a free day pair, time, room and teacher, ranked by the school's rules
   (no clashes, before 5:00 PM, the section's shift, the rooms it already uses, and rooms filled toward
   48-60 hours a week). Used when adding or moving a class by hand, and after Generate for rooms under 48 hours.
   ═══════════════════════════════════════════════════ */

const RECOMMEND_PAIRS = [['Mon', 'Thu'], ['Tue', 'Fri'], ['Wed', 'Sat']];
let slotRecommendations = [];   // the options shown in the Add Class dialog
let roomMergeSuggestions = [];  // the moves shown in the Generate results

// "10:00 – 11:30 AM" or "11:30 AM – 1:00 PM"
function recommendTimeRange(start, end) {
  const a = formatTime12(start);
  const b = formatTime12(end);
  return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)} – ${b}` : `${a} – ${b}`;
}

// The open term's classes without the given ones, and a check for free times. Classes of terms running alongside
// hold their room and teacher. classes replaces the open term's classes with a planned version (Reassign Faculty).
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
  return { activeTerm, termClasses, isFree, roomMinutes };
}

// The best options for a subject part of a section: meetings (minutes each) on a day pair (or one day), with a room
// and a teacher. preferTeacher is tried first; ignoreIds are classes being moved.
// onlyDays limits a single meeting to those days; skip leaves out one day, time and room (the class's current place).
// classes is a planned version of the open term's classes to fit into; onlyTeacher or excludeTeachers limit who teaches.
// teacherOk(name, meetings) is an extra check on a teacher, given the meetings as { day, startTime, endTime }.
function recommendPlacements({ sec, subj, part, meetings, ignoreIds = [], preferTeacher = '', limit = 3, onlyDays = null, skip = null,
  classes = null, onlyTeacher = '', excludeTeachers = [], teacherOk = null }) {
  const { activeTerm, termClasses, isFree, roomMinutes } = recommendContext(ignoreIds, classes);
  const isCollege = termSchoolLevel(activeTerm.id) !== 'shs';
  const [minRoomHours, maxRoomHours] = ROOM_WEEK_TARGET_HOURS;
  // The same rooms Generate uses: lab hours in the program's labs, lecture hours in lecture rooms
  const rooms = ROOMS.filter(r => !roomFitProblem(r, subj, sec) && (part === 'lab' ? isLabRoomFor(r, sec.program) : r.type === 'Lecture'));
  const level = termSchoolLevel(sec.termId);
  const addedUnits = meetings.reduce((sum, m) => sum + subjectLoadUnits(subj, activeTerm.id) * m / (subjectWeeklyMinutes(subj) || m), 0);
  const teachers = FACULTY.filter(f => isFacultyQualified(f, subj.code) && facultyTeachesLevel(f, level))
    .filter(f => (!onlyTeacher || f.name === onlyTeacher) && !excludeTeachers.includes(f.name))
    .filter(f => facultyLoadUnits(f.name, termClasses) + concurrentLoadUnits(f.name, activeTerm.id) + addedUnits <= facultyMaxUnits(f) + 0.001)
    .sort((a, b) => (b.name === preferTeacher) - (a.name === preferTeacher) || facultyLoadUnits(a.name, termClasses) - facultyLoadUnits(b.name, termClasses));
  const sectionRooms = new Set(termClasses.filter(c => c.section === sec.code).map(c => c.room));
  const dayPlans = meetings.length === 2 ? (isCollege ? RECOMMEND_PAIRS : [['Mon', 'Thu'], ['Tue', 'Fri'], ['Wed', 'Sat'], ['Mon', 'Wed'], ['Tue', 'Thu']])
    : meetings.length === 1 ? (onlyDays || DAYS).map(d => [d]) : dayCombinations(DAYS, meetings.length);
  const [shiftFrom, shiftTo] = SHIFT_WINDOWS[sec.shift || 'AM'] || SHIFT_WINDOWS.AM;
  const longest = Math.max(...meetings);
  const options = [];
  for (const days of dayPlans) {
    for (let start = CLASS_DAY_START; start + longest <= LAST_GENERATED_MINUTE; start += 30) {
      const ms = days.map((day, i) => ({ day, start, end: start + meetings[i] }));
      if (!ms.every(m => isFree('section', m.day, sec.code, m.start, m.end))) continue;
      for (const room of rooms) {
        if (skip && days.length === 1 && days[0] === skip.day && start === skip.start && room.code === skip.room) continue;
        if (!ms.every(m => isFree('room', m.day, room.code, m.start, m.end))) continue;
        const teacher = teachers.find(t => ms.every(m => isFree('teacher', m.day, t.name, m.start, m.end)
          && !facultyAvailabilityProblem(t.name, m.day, minutesToTime(m.start), minutesToTime(m.end)))
          && (!teacherOk || teacherOk(t.name, ms.map(m => ({ day: m.day, startTime: minutesToTime(m.start), endTime: minutesToTime(m.end) })))));
        if (!teacher) continue;
        const before = (roomMinutes[room.code] || 0) / 60;
        const after = before + meetings.reduce((a, b) => a + b, 0) / 60;
        const late = ms.some(m => m.end > NORMAL_DAY_END_MINUTE);
        const inShift = ms.every(m => m.start >= shiftFrom && m.end <= shiftTo);
        // Lower is better: after 5:00 PM, outside the shift, a room past 60 hours or a room opened just for this
        // class count against it; filling a room in use toward 60 hours, the section's own rooms and the teacher
        // asked for count for it
        const score = (late ? 1000 : 0) + (inShift ? 0 : 200) + (after > maxRoomHours ? 300 : 0) + (before === 0 ? 150 : Math.max(0, maxRoomHours - after))
          - (sectionRooms.has(room.code) ? 30 : 0) - (teacher.name === preferTeacher ? 50 : 0) + start / 1000;
        options.push({ days, start, meetings, room: room.code, teacher: teacher.name, before, after, late, inShift, score,
          reachesTarget: after >= minRoomHours && after <= maxRoomHours });
      }
    }
  }
  // The best few, each at a different day and time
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
    + (o.late ? ' · ends after 5:00 PM' : '') + (o.inShift ? '' : ' · outside the section\'s shift');
}

/* ─── Add Class dialog: the best day pair, time, room and teacher for the hours a subject still needs ─── */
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
  const missing = sectionSubjectProgress(sec).find(p => p.subject.code.toUpperCase() === subj.code.toUpperCase() && p.scheduledMinutes < p.requiredMinutes);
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
      ? '<p class="rec-hint">No free time fits: the section, every suitable room or every qualified teacher is busy. Free some time first.</p>'
      : slotRecommendations.map((o, i) => `
        <div class="rec-option">
          <div><strong>${escapeHtml(recommendationLabel(o))}</strong><div class="rec-note">${recommendationNote(o)}</div></div>
          <button type="button" class="btn btn-primary btn-sm" onclick="addRecommendedClasses(${i})">Add ${o.meetings.length === 1 ? 'Class' : `${o.meetings.length} Classes`}</button>
        </div>`).join(''));
};

// Adds every meeting of a recommendation, checked by the same rules as a class added by hand
window.addRecommendedClasses = function(index) {
  const o = slotRecommendations[index];
  if (!o) return;
  const { activeTerm } = getActiveAcademicContext();
  const added = [];
  for (const [i, minutes] of o.meetings.entries()) {
    const cls = {
      id: `SCH-MANUAL-${Date.now()}-${i}`, termId: activeTerm.id, section: o.sec.code, program: o.sec.program, year: String(o.sec.year),
      subjectCode: o.subj.code, subjectTitle: o.subj.name, type: o.subj.type, units: o.subj.units, room: o.room, instructor: o.teacher,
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
  saveStateToStorage();
  closeSlotModal();
  renderGrid();
  updateScheduleStats();
};

/* ─── Edit Class dialog: better times and rooms for this one class ─── */
function editRecommendationsHtml(item) {
  const { activeTerm } = getActiveAcademicContext();
  const sec = ACADEMIC_SECTIONS.find(s => s.code === item.section && s.termId === activeTerm.id);
  const subj = sec && curriculumSubjectFor(sec, item.subjectCode, activeTerm.id);
  if (!sec || !subj) return '';
  const part = classPart(item, subj, sec.program);
  // A College class that meets with another on a day pair stays on its day, so the pair keeps its days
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

// Fills the edit form with a recommendation; the user still saves it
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

/* ─── After Generate: rooms under 48 hours whose classes fit into other rooms in use ─── */
// For each room in use under 48 hours: its classes keep their day, time, teacher and section, and move into other
// rooms in use that are free then and stay at 60 hours or less. Offered only when every class fits, so the room
// becomes free and the others move toward the target.
function findRoomMergeSuggestions() {
  const { termClasses, isFree, roomMinutes } = recommendContext();
  const [minRoomHours, maxRoomHours] = ROOM_WEEK_TARGET_HOURS;
  const minutes = { ...roomMinutes };
  const taken = new Map();   // extra bookings from earlier suggestions, so two suggestions don't use the same time
  const under = Object.keys(minutes).filter(r => minutes[r] / 60 < minRoomHours).sort((a, b) => minutes[a] - minutes[b]);
  const suggestions = [];
  under.forEach(from => {
    const fromClasses = termClasses.filter(c => c.room === from);
    const moves = [];
    const planned = { ...minutes };
    const plannedTaken = new Map(taken);
    for (const c of fromClasses) {
      const sec = ACADEMIC_SECTIONS.find(s => s.code === c.section && s.termId === c.termId);
      const subj = sec && curriculumSubjectFor(sec, c.subjectCode, sec.termId);
      if (!subj) return;
      const part = classPart(c, subj, sec.program);
      const start = timeToMinutes(c.startTime);
      const end = timeToMinutes(c.endTime);
      const to = ROOMS.filter(r => r.code !== from && (planned[r.code] || 0) > 0 && !under.includes(r.code)
          && !roomFitProblem(r, subj, sec) && (part === 'lab' ? isLabRoomFor(r, sec.program) : r.type === 'Lecture')
          && (planned[r.code] + end - start) / 60 <= maxRoomHours
          && isFree('room', c.day, r.code, start, end) && !(plannedTaken.get(`${r.code}|${c.day}`) || []).some(([s, e]) => start < e && end > s))
        .sort((a, b) => (planned[b.code] || 0) - (planned[a.code] || 0))[0];
      if (!to) return;   // a class that fits nowhere keeps the room in use, so no suggestion for it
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

// Moves the classes (room only: day, time, teacher and section stay), then saves; Undo Last Change can take it back
window.applyRoomMerge = function(index) {
  const s = roomMergeSuggestions[index];
  if (!s) return;
  s.moves.forEach(m => {
    const c = MASTER_SCHEDULE_DATA.find(x => x.id === m.id);
    if (c) c.room = m.to;
  });
  queueScheduleSave();
  saveStateToStorage();
  renderGrid();
  updateScheduleStats();
  renderGenerateSummary();
};
