// school day and shift windows in minutes; keep in sync with includes/functions.php
const CLASS_DAY_START = 6 * 60 + 30;
const CLASS_DAY_END = 19 * 60;
const SHIFT_WINDOWS = {
  AM: [CLASS_DAY_START, 16 * 60],
  MIDSHIFT: [8 * 60 + 30, CLASS_DAY_END],
  PM: [10 * 60, CLASS_DAY_END]
};

const COLLEGE_GENERATOR_WINDOWS = {
  AM: [CLASS_DAY_START, 12 * 60 + 30],
  MIDSHIFT: [9 * 60 + 30, 15 * 60 + 30],
  PM: [12 * 60 + 30, CLASS_DAY_END]
};

const COLLEGE_EXTENDED_WINDOWS = {
  AM: [CLASS_DAY_START, 14 * 60 + 30],
  MIDSHIFT: [8 * 60 + 30, 17 * 60],
  PM: [11 * 60, CLASS_DAY_END]
};
const NORMAL_COLLEGE_WEEK = 36 * 60;

function needsShiftExtension(sec) {
  const required = CURRICULUM_SUBJECTS.reduce((sum, subject) =>
    subject.isIncluded !== false && subject.termId === sec.termId && subject.program === sec.program &&
      Number(subject.year) === Number(sec.year) ? sum + subjectWeeklyMinutes(subject) : sum, 0);
  return required > NORMAL_COLLEGE_WEEK;
}

function localGenerationWindows(termId) {
  return termSchoolLevel(termId) === 'tertiary' ? COLLEGE_GENERATOR_WINDOWS : SHIFT_WINDOWS;
}

// The local generator and its audits run synchronously. Gemini also calls
// the engine, so only opt in for the duration of a local College operation.
let generationWindows = SHIFT_WINDOWS;
let extendedSections = new Set();
function withLocalGenerationWindows(termId, run) {
  const previous = generationWindows;
  const previousExtensions = extendedSections;
  generationWindows = localGenerationWindows(termId);
  extendedSections = new Set();
  try {
    return run();
  } finally {
    generationWindows = previous;
    extendedSections = previousExtensions;
  }
}

function generationWindow(shift, sectionCode) {
  const windows = generationWindows === COLLEGE_GENERATOR_WINDOWS && extendedSections.has(sectionCode)
    ? COLLEGE_EXTENDED_WINDOWS : generationWindows;
  return windows[shift] || windows.AM;
}

// Retained meetings may already occupy a valid extended slot from a previous run.
function allowedSectionWindow(sec, windows, start, end, allowExtended = false) {
  const shift = sec.shift || 'AM';
  const normal = windows[shift] || windows.AM;
  if (windows === COLLEGE_GENERATOR_WINDOWS && (start < normal[0] || end > normal[1])
      && (allowExtended || extendedSections.has(sec.code) || needsShiftExtension(sec))) {
    return COLLEGE_EXTENDED_WINDOWS[shift] || normal;
  }
  return normal;
}

function shiftOverflowMinutes(sec, startMin, endMin) {
  if (!sec || termSchoolLevel(sec.termId) !== 'tertiary') return 0;
  const [from, to] = COLLEGE_GENERATOR_WINDOWS[sec.shift || 'AM'] || COLLEGE_GENERATOR_WINDOWS.AM;
  return Math.max(0, from - startMin) + Math.max(0, endMin - to);
}

const LAST_GENERATED_MINUTE = CLASS_DAY_END;
const NORMAL_DAY_START_MINUTE = 7 * 60;
const NORMAL_DAY_END_MINUTE = 17 * 60;
const ROOM_WEEK_TARGET_HOURS = [48, 60];
function roomWeekMaxHours() {
  return ROOM_WEEK_TARGET_HOURS[1];
}

function subjectWeeklyMinutes(subj) {
  const minutes = subjectPartMinutes(subj);
  return minutes.lec + minutes.lab;
}
function subjectLoadUnits(subj, termId) {
  return termSchoolLevel(termId) === 'shs' ? subjectWeeklyMinutes(subj) / 60 : (Number(subj.units) || 0);
}

function splitIntoMeetings(totalMinutes) {
  if (totalMinutes < 180) return [totalMinutes];
  if (totalMinutes <= 480 && (totalMinutes / 2) % 30 !== 0 && (totalMinutes / 3) % 30 === 0) return [0, 0, 0].map(() => totalMinutes / 3);
  const count = totalMinutes <= 480 ? 2 : Math.ceil(totalMinutes / 240);
  const longest = Math.ceil(totalMinutes / count / 30) * 30;
  const lengths = [];
  let left = totalMinutes;
  for (let i = 0; i < count; i++) {
    const length = i === count - 1 ? left : Math.min(longest, left);
    lengths.push(length);
    left -= length;
  }
  return lengths;
}

const COLLEGE_DAY_PAIRS = [['Mon', 'Thu'], ['Tue', 'Fri'], ['Wed', 'Sat']];

function collegePairDay(day) {
  const pair = COLLEGE_DAY_PAIRS.find(p => p.includes(day));
  return pair ? pair.find(d => d !== day) || '' : '';
}

// A retained meeting fixes the partner day, teacher and room. Its time is preferred.
function collegeMeetingRule(subj, part, kept, final = false) {
  const { lec, lab } = subjectPartMinutes(subj);
  const expected = collegeProfile(subj);
  if (expected && (expected.units !== Number(subj.units) || expected.lecHours * 60 !== lec ||
      expected.labHours * 60 !== lab || (lec && lab && expected.labUnits !== subjectLabUnits(subj)))) {
    return { problem: 'Review curriculum. Expected ' + expected.units + ' units, ' + expected.lecHours +
      ' lecture hours and ' + expected.labHours + ' lab hours (' + expected.labUnits + ' lab units).' };
  }
  const area = subjectArea(subj.code).trim();
  const ge = /^GE(?:DC)?[ -]?\d/i.test(subj.code);
  const computing = /^it\s*\/\s*computing$/i.test(area) && lab > 0
    && !/^STIC[ -]?100[34]$/i.test(subj.code.trim());
  if (!collegeLab(subj.program, subj.code) && ge && (lec !== 180 || lab !== 0)) {
    return { problem: 'Check the subject set. GE requires three weekly lecture hours and no lab.' };
  }
  if (!collegeLab(subj.program, subj.code) && computing && (lec !== 120 || lab !== 180)) {
    return { problem: 'Check the subject set. IT requires two lecture hours and three computer lab hours.' };
  }
  const minutes = part === 'lec' ? lec : lab;
  const lengths = splitIntoPairMeetings(minutes);
  if (lengths.length === 2 && lengths[0] !== lengths[1]) {
    return { problem: 'Review curriculum hours. Paired meetings need equal durations on the 30-minute grid.' };
  }
  if (lengths.some(m => {
    const halfUnits = componentLoadUnits(subj, subj.termId, part, m) * 2;
    return Math.abs(halfUnits - Math.round(halfUnits)) > 0.001;
  })) return { problem: 'Review lecture and laboratory credits. Each meeting must carry a multiple of 0.5 units.' };
  if (minutes === 60 && kept.length && (kept.length !== 1 || classMinutes(kept[0]) !== 60)) {
    return { problem: 'Use one 60-minute meeting. Review any locked half-hour meetings before generating.' };
  }
  if (!kept.length || lengths.length !== 2) return null;
  const [fixed] = kept;
  const days = COLLEGE_DAY_PAIRS.find(pair => pair.includes(fixed.day));
  if (kept.length === 2 || final) {
    const other = kept[1];
    if (kept.length !== 2 || !days || !days.includes(other.day) || fixed.day === other.day ||
        !fixed.instructor || fixed.instructor !== other.instructor ||
        !fixed.room || fixed.room !== other.room ||
        classMinutes(fixed) !== lengths[0] || classMinutes(other) !== lengths[1]) {
      return { problem: 'Use two equal-length meetings on Mon/Thu, Tue/Fri or Wed/Sat with the same instructor and room. Review locked meetings.' };
    }
    return null;
  }
  const index = lengths.indexOf(classMinutes(fixed));
  if (!days || index < 0 || kept.length !== 1) {
    return { problem: 'Review the locked meeting. Its duration does not fit the required pair.' };
  }
  return { days: [days.filter(day => day !== fixed.day)], lengths: [lengths[1 - index]],
    start: timeToMinutes(fixed.startTime), instructor: fixed.instructor, room: fixed.room };
}

function retainedPair(sec, subject, part) {
  if (!sec || !subject || !part || termSchoolLevel(sec.termId) === 'shs') return null;
  const kept = activeTermClasses().filter(c => c.section === sec.code
    && c.subjectCode.toUpperCase() === subject.code.toUpperCase() && classPart(c, subject, sec.program) === part);
  return kept.length ? collegeMeetingRule(subject, part, kept) : null;
}

function missingMeetingPlan(sec, progress) {
  const {subject, part} = progress;
  const remaining = progress.requiredMinutes - progress.scheduledMinutes;
  const pair = retainedPair(sec, subject, part);
  if (pair?.problem) return pair;
  if (pair?.days) {
    if (!pair.instructor || !pair.room) return {problem: 'Set the room and teacher on the existing meeting first.'};
    return {meetings: pair.lengths, onlyDays: pair.days[0], onlyTeacher: pair.instructor,
      onlyRoom: pair.room, preferredStart: pair.start};
  }
  return {meetings: termSchoolLevel(sec.termId) === 'shs' ? splitIntoMeetings(remaining) : splitIntoPairMeetings(remaining),
    preferTeacher: sectionChosenTeacher(sec, subject.code)?.name || ''};
}

function splitIntoPairMeetings(totalMinutes) {
  if (totalMinutes < 120) return [totalMinutes];
  if (totalMinutes > 480) return splitIntoMeetings(totalMinutes);
  const first = Math.ceil(totalMinutes / 2 / 30) * 30;
  return [first, totalMinutes - first];
}

function dayCombinations(days, size) {
  if (size === 0) return [[]];
  return days.flatMap((day, i) => dayCombinations(days.slice(i + 1), size - 1).map(rest => [day, ...rest]));
}

function validScheduleDates(term) {
  const validDate = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  return validDate(term.startDate) && validDate(term.endDate) && term.startDate < term.endDate;
}

function scheduleDateProblem(activeTerm) {
  const booked = new Set(MASTER_SCHEDULE_DATA.map(c => c.termId));
  const invalid = !validScheduleDates(activeTerm) ? activeTerm
    : SCHOOL_TERMS.find(t => booked.has(t.id) && !validScheduleDates(t));
  return invalid ? `Check the start and end dates for ${invalid.termName}. A valid date range is required to check shared rooms and teachers.` : null;
}

function concurrentTermIds(termId) {
  const term = SCHOOL_TERMS.find(t => t.id === termId);
  if (!term || !term.startDate || !term.endDate) return [];
  return SCHOOL_TERMS.filter(t => t.id !== termId && t.startDate && t.endDate && t.startDate <= term.endDate && t.endDate >= term.startDate).map(t => t.id);
}
function concurrentClasses(termId) {
  const ids = concurrentTermIds(termId);
  return MASTER_SCHEDULE_DATA.filter(c => c.termId && ids.includes(c.termId));
}
// Two shorter terms may each overlap the selected term without overlapping each other.
// Count the busiest concurrent week, not the sum of separate semesters.
function peakConcurrentUsage(classes, field, amount, peakDates = null) {
  const terms = new Map(SCHOOL_TERMS.map(t => [t.id, t]));
  const events = new Map();
  for (const c of classes) {
    const term = terms.get(c.termId);
    if (!term) continue;
    if (!events.has(c[field])) events.set(c[field], []);
    const value = amount(c);
    events.get(c[field]).push([term.startDate, value], [term.endDate, -value]);
  }
  const peak = new Map();
  for (const [resource, changes] of events) {
    // Start events precede end events on the same date (inclusive term dates).
    changes.sort(([a, x], [b, y]) => a.localeCompare(b) || y - x);
    let total = 0, highest = 0;
    for (const [date, delta] of changes) {
      total += delta;
      if (total > highest) {
        highest = total;
        peakDates?.set(resource, date);
      }
    }
    peak.set(resource, highest);
  }
  return peak;
}

function concurrentRoomMinutes(classes) {
  return peakConcurrentUsage(classes, 'room', classMinutes);
}
function concurrentLoadUnits(name, termId) {
  const rows = concurrentClasses(termId).filter(c => c.instructor === name);
  return peakConcurrentUsage(rows, 'instructor', classUnits).get(name) || 0;
}
function termWithLevel(termId) {
  return `${termLabelFor(termId)} (${LEVEL_NAMES[termSchoolLevel(termId)]})`;
}
function overlappingTermClash(cls) {
  if (!cls.termId) return null;
  const start = timeToMinutes(cls.startTime);
  const end = timeToMinutes(cls.endTime);
  for (const other of concurrentClasses(cls.termId)) {
    if (other.day !== cls.day || !(start < timeToMinutes(other.endTime) && end > timeToMinutes(other.startTime))) continue;
    const where = `${other.subjectCode} for ${other.section} in ${termWithLevel(other.termId)}`;
    if (other.room === cls.room) return `Room ${cls.room} is already booked for ${where}`;
    if (other.instructor === cls.instructor) return `${cls.instructor} already teaches ${where} at this time`;
  }
  return null;
}

function sectionChosenTeacher(sec, subjectCode) {
  const email = (sec && sec.subjectTeachers || {})[String(subjectCode || '').toUpperCase()];
  return email ? FACULTY.find(f => (f.email || '').toLowerCase() === String(email).toLowerCase()) || null : null;
}

function currentAndOverlappingClasses() {
  const { activeTerm } = getActiveAcademicContext();
  return [...activeTermClasses(), ...concurrentClasses(activeTerm.id)];
}

function activeTermClasses() {
  const { activeTerm } = getActiveAcademicContext();
  return MASTER_SCHEDULE_DATA.filter(c => !c.termId || c.termId === activeTerm.id);
}

function classMinutes(c) {
  return timeToMinutes(c.endTime) - timeToMinutes(c.startTime);
}

let _sectionIndexRef = null, _sectionIndexLen = -1, _sectionIndexMap = new Map();
function sectionByTermCode(termId, code) {
  if (_sectionIndexRef !== ACADEMIC_SECTIONS || _sectionIndexLen !== ACADEMIC_SECTIONS.length) {
    _sectionIndexMap = new Map();
    for (const s of ACADEMIC_SECTIONS) _sectionIndexMap.set(`${s.termId}|${s.code}`, s);
    _sectionIndexRef = ACADEMIC_SECTIONS;
    _sectionIndexLen = ACADEMIC_SECTIONS.length;
  }
  return _sectionIndexMap.get(`${termId}|${code}`);
}

let _facultyIndexRef = null, _facultyIndexLen = -1, _facultyIndexMap = new Map();
function facultyByName(name) {
  if (_facultyIndexRef !== FACULTY || _facultyIndexLen !== FACULTY.length) {
    _facultyIndexMap = new Map();
    for (const f of FACULTY) _facultyIndexMap.set(f.name, f);
    _facultyIndexRef = FACULTY;
    _facultyIndexLen = FACULTY.length;
  }
  return _facultyIndexMap.get(name);
}

function classSectionAndSubject(c) {
  const termId = c.termId || getActiveAcademicContext().activeTerm.id;
  const sec = sectionByTermCode(termId, c.section);
  return { termId, sec, subj: sec && curriculumSubjectFor(sec, c.subjectCode, termId) };
}

function componentLoadUnits(subj, termId, part, minutes) {
  if (termSchoolLevel(termId) === 'shs') return minutes / 60;
  const times = subjectPartMinutes(subj);
  const total = Number(subj.units) || 0;
  const lab = !times.lab ? 0 : !times.lec ? total : subjectLabUnits(subj);
  const credit = part === 'lab' ? lab : total - lab;
  return times[part] ? credit * minutes / times[part] : 0;
}
function classUnits(c) {
  const { termId, sec, subj } = classSectionAndSubject(c);
  if (!subj) return classMinutes(c) / 60;
  return componentLoadUnits(subj, termId, classPart(c, subj, sec.program), classMinutes(c));
}

function facultyLoadUnits(name, classes = activeTermClasses()) {
  return classes.filter(c => c.instructor === name).reduce((sum, c) => sum + classUnits(c), 0);
}

function formatUnits(units) {
  return +Number(units || 0).toFixed(1);
}

function classesBySection(classes) {
  const groups = new Map();
  for (const row of classes) {
    if (!groups.has(row.section)) groups.set(row.section, []);
    groups.get(row.section).push(row);
  }
  return groups;
}

function sectionSubjectProgress(section, classes = activeTermClasses().filter(c => c.section === section.code)) {
  const { activeTerm } = getActiveAcademicContext();
  return CURRICULUM_SUBJECTS
    .filter(s => s.isIncluded !== false && s.termId === activeTerm.id && s.program === section.program && Number(s.year) === Number(section.year))
    .flatMap(subject => subjectParts(subject).map(({ part, minutes }) => ({
      subject,
      part,
      label: subjectPartLabel(subject, part),
      requiredMinutes: minutes,
      scheduledMinutes: classes.filter(c => (c.subjectCode || '').toUpperCase() === subject.code.toUpperCase() && classPart(c, subject, section.program) === part)
        .reduce((sum, c) => sum + classMinutes(c), 0)
    })));
}

function isSectionFullyScheduled(section, rows) {
  const progress = sectionSubjectProgress(section, rows);
  return progress.length > 0 && progress.every(p => p.scheduledMinutes >= p.requiredMinutes)
    && sectionReview(section, rows, progress).state === 'Complete';
}

function canEditSchedule() {
  return !CURRENT_USER || CURRENT_USER.role !== 'faculty';
}

function applyScheduleRole() {
  document.body.classList.toggle('role-faculty', !canEditSchedule());
  document.body.classList.toggle('role-program-head', !!(CURRENT_USER && CURRENT_USER.role === 'program-head'));
}

function availabilityWindow(entry) {
  if (SHIFT_WINDOWS[entry]) return SHIFT_WINDOWS[entry];
  const m = /^(\d\d):(\d\d)-(\d\d):(\d\d)$/.exec(entry || '');
  return m ? [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])] : null;
}

function availabilityHoursLabel(shifts) {
  return (shifts || []).map(availabilityWindow).filter(Boolean)
    .map(([s, e]) => `${formatTime12(minutesToTime(s))}–${formatTime12(minutesToTime(e))}`).join(', ');
}

function isWithinAvailability(days, shifts, day, startTime, endTime) {
  if (!days.includes(day)) return false;
  const start = timeToMinutes(startTime);
  const end = timeToMinutes(endTime);
  const windows = shifts.map(availabilityWindow).filter(Boolean).sort((a, b) => a[0] - b[0]);
  let from = null;
  let to = null;
  for (const [windowStart, windowEnd] of windows) {
    if (from !== null && windowStart > to) {
      if (start >= from && end <= to) return true;
      from = null;
    }
    if (from === null) {
      from = windowStart;
      to = windowEnd;
    } else {
      to = Math.max(to, windowEnd);
    }
  }
  return from !== null && start >= from && end <= to;
}

const HEALTHY_DAY_MINUTES = 6 * 60;
const HEALTHY_RUN_MINUTES = 3 * 60;
// Each section has its own daily break clock within its term.
const MAX_STRETCH_MINUTES = 360;
const BREAK_MINUTES = 60;

function teachingStretch(blocks, start, end, gap = 0) {
  let runStart = start, runEnd = end, grew = true;
  const joins = (s, e) => gap > 0 ? s < runEnd + gap && e > runStart - gap : s <= runEnd && e >= runStart;
  while (grew) {
    grew = false;
    for (const [s, e] of blocks) {
      if (joins(s, e) && (s < runStart || e > runEnd)) {
        runStart = Math.min(runStart, s);
        runEnd = Math.max(runEnd, e);
        grew = true;
      }
    }
  }
  return [runStart, runEnd];
}

function stretchMinutes(blocks, start, end) {
  const [from, to] = teachingStretch(blocks, start, end);
  return to - from;
}

function sectionGetsBreakIn(blocks, start, end) {
  const [from, to] = teachingStretch(blocks, start, end, BREAK_MINUTES);
  return to - from <= MAX_STRETCH_MINUTES;
}

function sectionBreakProblem(cls, ignoreId = null) {
  const termId = cls.termId || getActiveAcademicContext().activeTerm.id;
  const ignored = ignoreId instanceof Set ? ignoreId : Array.isArray(ignoreId) ? new Set(ignoreId) : null;
  const blocks = MASTER_SCHEDULE_DATA.filter(c => (c.termId || termId) === termId
      && (ignored ? !ignored.has(c.id) : (ignoreId === null || c.id !== ignoreId)) && c.day === cls.day && c.section === cls.section)
    .map(c => [timeToMinutes(c.startTime), timeToMinutes(c.endTime)]);
  if (sectionGetsBreakIn(blocks, timeToMinutes(cls.startTime), timeToMinutes(cls.endTime))) return null;
  return `${cls.section} on ${cls.day} needs a full 1-hour break before exceeding 6 hours.`;
}

function teacherBreakProblem(cls, ignoreId = null) {
  if (!cls.instructor || ['TBA', 'Unassigned'].includes(cls.instructor)) return null;
  const termId = cls.termId || getActiveAcademicContext().activeTerm.id;
  const ignored = ignoreId instanceof Set ? ignoreId : Array.isArray(ignoreId) ? new Set(ignoreId) : null;
  const concurrent = new Set(concurrentTermIds(termId));
  const blocks = MASTER_SCHEDULE_DATA.filter(c => {
      const cTerm = c.termId || termId;
      return (cTerm === termId || concurrent.has(cTerm))
        && (ignored ? !ignored.has(c.id) : (ignoreId === null || c.id !== ignoreId))
        && c.day === cls.day && c.instructor === cls.instructor;
    }).map(c => [timeToMinutes(c.startTime), timeToMinutes(c.endTime), c.termId || termId]);
  const start = timeToMinutes(cls.startTime), end = timeToMinutes(cls.endTime);
  const ok = typeof instructorRunFits === 'function'
    ? instructorRunFits(blocks, start, end, termId)
    : sectionGetsBreakIn(blocks, start, end);
  if (ok) return null;
  return `${cls.instructor} on ${cls.day} needs a full 1-hour break before exceeding 6 continuous hours.`;
}

function isHealthyTeacherDay(blocks, start, end, dayMinutes) {
  if (dayMinutes + end - start > HEALTHY_DAY_MINUTES) return false;
  if (stretchMinutes(blocks, start, end) > HEALTHY_RUN_MINUTES) return false;
  const all = [...blocks, [start, end]];
  const throughMidday = all.some(([s]) => s < 11 * 60 + 30) && all.some(([, e]) => e > 13 * 60);
  if (!throughMidday) return true;
  for (let t = 11 * 60; t + 30 <= 13 * 60 + 30; t += 30) {
    if (!all.some(([s, e]) => s < t + 30 && e > t)) return true;
  }
  return false;
}

function curriculumSubjectFor(sec, subjectCode, termId) {
  const code = (subjectCode || '').toUpperCase();
  return CURRICULUM_SUBJECTS.find(s => s.termId === termId && s.isIncluded !== false && s.program === sec.program
    && Number(s.year) === Number(sec.year) && (s.code || '').toUpperCase() === code) || null;
}

function subjectUnitsFor(c) {
  const { subj } = classSectionAndSubject(c);
  return subj ? subj.units : (c.units || 0);
}

function totalSubjectUnits(classes) {
  const seen = new Map();
  classes.forEach(c => {
    const key = `${c.termId}|${c.section}|${(c.subjectCode || '').toUpperCase()}`;
    if (!seen.has(key)) seen.set(key, subjectUnitsFor(c));
  });
  return +[...seen.values()].reduce((sum, units) => sum + (Number(units) || 0), 0).toFixed(1);
}

function sectionShiftProblem(cls, sec, windows = SHIFT_WINDOWS, allowExtended = false) {
  const shift = sec.shift || 'AM';
  const [from, to] = allowedSectionWindow(sec, windows, timeToMinutes(cls.startTime), timeToMinutes(cls.endTime), allowExtended);
  if (timeToMinutes(cls.startTime) >= from && timeToMinutes(cls.endTime) <= to) return null;
  const clock = minutes => formatTime12(minutesToTime(minutes));
  return `${sec.code} ${cls.subjectCode} on ${cls.day} must fit the ${shift} shift (${clock(from)} to ${clock(to)}).`;
}

function retainedClassProblem(classes, sections, windows = SHIFT_WINDOWS) {
  for (const cls of classes) {
    const sec = sections.find(s => s.code === cls.section);
    if (!sec) continue;
    const issue = sectionShiftProblem(cls, sec, windows, true);
    if (issue) return issue + ' Unlock and move the affected class first.';
    const room = ROOMS.find(r => r.code === cls.room);
    const subj = curriculumSubjectFor(sec, cls.subjectCode, sec.termId);
    if (room && subj) {
      const problem = roomFitProblem(room, subj, sec);
      if (problem) return problem + ' Unlock and move the affected class first.';
    }
  }
  return null;
}

function roomFitProblem(room, subj, sec, rooms = ROOMS) {
  if (room.cap < sec.studentCount) return `${room.code} seats ${room.cap}, but ${sec.code} has ${sec.studentCount} students.`;
  const { lec, lab } = subjectPartMinutes(subj);
  if (lab > 0 && isLabRoomFor(room, sec.program, subj, rooms)) return null;
  const isLecture = room.type === 'Lecture' && !/kitchen|tourism/i.test(room.code);
  if (lec === 0) {
    const kind = labKindFor(sec.program, subj);
    const needed = kind === 'Bar' ? 'the Bar & Dining Lab' : kind === 'Kitchen' ? 'the Kitchen Lab'
      : kind === 'Tourism' && rooms.some(isTourismLab) ? 'the Tourism Lab' : 'a computer lab';
    return `${subj.code} only has lab hours, so it needs ${needed}. ${room.code} is a ${room.type} room.`;
  }
  if (!isLecture) return `${room.code} cannot be used for ${subj.code}. Choose a lecture room${lab ? ' or a suitable lab' : ''}.`;
  return null;
}

function sectionChangeBreaks(c, updatedSec) {
  const subj = curriculumSubjectFor(updatedSec, c.subjectCode, updatedSec.termId);
  if (!subj || sectionShiftProblem(c, updatedSec)) return true;
  const room = ROOMS.find(r => r.code === c.room);
  return !!(room && roomFitProblem(room, subj, updatedSec));
}

function askToUnscheduleBroken(affected, title, reason) {
  if (affected.length === 0) return Promise.resolve(true);
  const listed = affected.slice(0, 6).map(c => `${c.section} ${c.subjectCode} (${c.day} ${formatTime12(c.startTime)})`).join(', ');
  const more = affected.length > 6 ? `, and ${affected.length - 6} more` : '';
  const them = affected.length === 1 ? 'it' : 'them';
  return askConfirm(`${reason}\n\nThis affects ${scheduledClassesNote(affected)}: ${listed}${more}.\n\nSaving takes ${them} off the schedule, so ${affected.length === 1 ? 'it shows' : 'they show'} as missing hours and can be placed again.`,
    { title, confirmLabel: 'Save and Unschedule', danger: true });
}

function placementProblem(cls, ignoreId = null) {
  const termId = cls.termId || getActiveAcademicContext().activeTerm.id;
  const start = timeToMinutes(cls.startTime);
  const end = timeToMinutes(cls.endTime);
  if (start < CLASS_DAY_START || end > CLASS_DAY_END) {
    return `Classes must be between 6:30 AM and 7:00 PM. This one would run ${formatTime12(cls.startTime)} to ${formatTime12(cls.endTime)}.`;
  }
  const sec = ACADEMIC_SECTIONS.find(s => s.code === cls.section && s.termId === termId);
  if (!sec) return `Section ${cls.section} doesn't exist in this term.`;
  const shiftProblem = sectionShiftProblem(cls, sec);
  if (shiftProblem) return shiftProblem;
  const subj = curriculumSubjectFor(sec, cls.subjectCode, termId);
  if (!subj) return `${cls.subjectCode} isn't an included subject for ${sec.code} (${sec.program} ${yearLevelLabel(sec.year)}) this term. Add it in Step 3 first.`;
  const room = ROOMS.find(r => r.code === cls.room);
  if (!room) return `Room ${cls.room} doesn't exist.`;
  const roomProblem = roomFitProblem(room, subj, sec);
  if (roomProblem) return roomProblem;
  const ignored = ignoreId instanceof Set ? ignoreId : Array.isArray(ignoreId) ? new Set(ignoreId) : null;
  const isIgnored = id => ignored ? ignored.has(id) : (ignoreId !== null && id === ignoreId);
  const part = classPart(cls, subj, sec.program);
  const partMinutes = MASTER_SCHEDULE_DATA
    .filter(c => !isIgnored(c.id) && c.section === sec.code && (c.termId || termId) === termId
      && (c.subjectCode || '').toUpperCase() === subj.code.toUpperCase() && classPart(c, subj, sec.program) === part)
    .reduce((sum, c) => sum + timeToMinutes(c.endTime) - timeToMinutes(c.startTime), 0) + (end - start);
  const credit = componentLoadUnits(subj, termId, part, end - start);
  if (Math.abs(credit * 2 - Math.round(credit * 2)) > 0.001)
    return 'Choose a meeting duration worth a multiple of 0.5 teaching units.';
  const partRequired = subjectPartMinutes(subj)[part];
  if (partMinutes > partRequired) {
    const partName = part === 'lab' ? 'lab' : (subjectPartMinutes(subj).lab > 0 ? 'lecture' : 'weekly');
    return `${sec.code} would have ${+(partMinutes / 60).toFixed(1)} ${partName} hrs of ${subj.code}, but it needs only ${+(partRequired / 60).toFixed(1)}.`;
  }
  const fac = FACULTY.find(f => f.name === cls.instructor);
  if (fac) {
    if (fac.status === 'Full-time') {
      const all = MASTER_SCHEDULE_DATA.filter(c => (c.termId || termId) === termId && !isIgnored(c.id))
        .concat(concurrentClasses(termId)).filter(c => c.instructor === fac.name);
      const preps = new Set(all.map(c => subjectPrepKey(c.subjectCode, c.subjectTitle)));
      preps.add(subjectPrepKey(cls.subjectCode, cls.subjectTitle));
      if (preps.size > 4) return 'PTFL teachers may handle at most four different courses.';
    }
    const otherUnits = concurrentLoadUnits(fac.name, termId);
    const termClasses = MASTER_SCHEDULE_DATA.filter(c => (c.termId || termId) === termId);
    const currentUnits = facultyLoadUnits(fac.name, termClasses);
    const units = facultyLoadUnits(fac.name, termClasses.filter(c => !isIgnored(c.id))) + classUnits({ ...cls, termId });
    const maxLoad = facultyMaxUnits(fac);
    if (units > currentUnits + 0.001 && units + otherUnits > maxLoad + 0.001) {
      return `${fac.name} would teach ${formatUnits(units + otherUnits)} units${otherUnits > 0 ? ' a week, counting their classes in overlapping terms' : ''}, over their ${maxLoad}-unit max load.`;
    }
  }
  return sectionBreakProblem(cls, ignoreId) || teacherBreakProblem(cls, ignoreId);
}

function facultyAvailabilityProblem(instructorName, day, startTime, endTime) {
  const fac = FACULTY.find(f => f.name && f.name.toLowerCase() === (instructorName || '').toLowerCase());
  if (!fac || fac.status !== 'Part-time' || !(fac.availableDays || []).length || !(fac.availableShifts || []).length) return null;
  if (isWithinAvailability(fac.availableDays, fac.availableShifts, day, startTime, endTime)) return null;
  return `Not Available: ${fac.name} only teaches ${fac.availableDays.join(', ')}, ${availabilityHoursLabel(fac.availableShifts)}`;
}

function checkFacultySubjectConflict(instructorName, subjectCode, sectionCode) {
  if (!instructorName || instructorName === 'TBA' || instructorName === 'Unassigned') {
    return 'Teacher Unassigned';
  }

  const fac = FACULTY.find(f => f.name && f.name.toLowerCase() === instructorName.toLowerCase());
  if (!fac) {
    return `Unregistered Faculty: ${instructorName}`;
  }

  if (!isFacultyQualified(fac, subjectCode)) {
    return `Not Qualified: ${fac.name} has no FCC certificate covering ${(subjectCode || '').toUpperCase()}`;
  }

  const level = sectionSchoolLevel(sectionCode);
  if (!facultyTeachesLevel(fac, level)) {
    return `Wrong Level: ${fac.name} teaches ${TEACHING_LEVEL_NAMES[facultyTeachingLevel(fac)]} only, and ${sectionCode} is a ${level === 'shs' ? 'Senior High School' : 'college'} section`;
  }

  return null;
}

function findDoubleBooking(classItem) {
  const sMin = timeToMinutes(classItem.startTime);
  const eMin = timeToMinutes(classItem.endTime);
  const fallbackTermId = getActiveAcademicContext().activeTerm?.id;
  const itemTermId = classItem.termId || fallbackTermId;

  for (const other of MASTER_SCHEDULE_DATA) {
    if (other.id === classItem.id) continue;
    if (other.day !== classItem.day) continue;
    const otherTermId = other.termId || fallbackTermId;
    if (otherTermId && itemTermId && otherTermId !== itemTermId) continue;

    const timesOverlap = sMin < timeToMinutes(other.endTime) && eMin > timeToMinutes(other.startTime);
    if (!timesOverlap) continue;

    if (other.room === classItem.room) return { clash: 'room', other };
    if (other.instructor === classItem.instructor) return { clash: 'faculty', other };
    if (other.section === classItem.section) return { clash: 'section', other };
  }
  return null;
}

function checkGlobalClassConflict(classItem) {
  const booked = findDoubleBooking(classItem);
  if (booked) {
    const { clash, other } = booked;
    if (clash === 'room') return `Room ${classItem.room} double-booked with ${other.section} (${other.subjectCode})`;
    if (clash === 'faculty') return `Faculty ${classItem.instructor} double-booked with ${other.section}`;
    return `Section ${classItem.section} double-booked with ${other.subjectCode}`;
  }
  const overlappingTerm = overlappingTermClash({ ...classItem, termId: classItem.termId || getActiveAcademicContext().activeTerm.id });
  if (overlappingTerm) return overlappingTerm;

  const qualConflict = checkFacultySubjectConflict(classItem.instructor, classItem.subjectCode, classItem.section);
  if (qualConflict) return qualConflict;
  return null;
}
