// step 7: scheduling rules — who may teach, clashes, availability, school hours
// checks shared across the master schedule.

// faculty qualification & department eligibility conflict checker
// the school day: classes run from 6:30 AM to 7:00 PM at the latest (the server checks the same: SCHOOL_DAY_START/END)
const CLASS_DAY_START = 6 * 60 + 30;
const CLASS_DAY_END = 19 * 60;
// matches the server's SHIFT_WINDOWS, in minutes from midnight. every shift is 8.5 hours: AM 6:30 AM-3:00 PM,
// midshift 8:30 AM-5:00 PM, PM 10:30 AM-7:00 PM
const SHIFT_WINDOWS = { AM: [CLASS_DAY_START, 900], MIDSHIFT: [510, 1020], PM: [630, CLASS_DAY_END] };

// generated classes finish by 7:00 PM
const LAST_GENERATED_MINUTE = CLASS_DAY_END;
// college classes keep to 5:00 PM; generate uses 5:00-7:00 PM only when nothing fits earlier. a room's normal day,
// for the room use reports, is 7:00 AM-5:00 PM
const NORMAL_DAY_START_MINUTE = 7 * 60;
const NORMAL_DAY_END_MINUTE = 17 * 60;
// each room in use should hold 48 to 60 class hours a week (monday to saturday, 7:00 AM-5:00 PM is 60 hours)
const ROOM_WEEK_TARGET_HOURS = [48, 60];

function subjectWeeklyMinutes(subj) {
  const minutes = subjectPartMinutes(subj);
  return minutes.lec + minutes.lab;
}
// a subject's weekly teaching load. college counts its units (CHED: 1 lecture unit is 1 hour a week, 1 lab unit 3 hours);
// SHS subjects count 1 unit per teaching hour, since DepEd measures SHS teaching time in hours
function subjectLoadUnits(subj, termId) {
  return termSchoolLevel(termId) === 'shs' ? subjectWeeklyMinutes(subj) / 60 : (Number(subj.units) || 0);
}

// under 3 hours is one meeting; longer subjects split into meetings of at most 4 hours
function splitIntoMeetings(totalMinutes) {
  if (totalMinutes < 180) return [totalMinutes];
  // when two meetings can't be equal but three can (4.5 hours: 3 × 1.5 hours, Mon/Wed/Fri), use three equal ones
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

// college subjects meet on a day pair (Mon-Thu, Tue-Fri or Wed-Sat): a part under 2 hours is one meeting, others split
// into two meetings of about half each (the first one longer when they can't be equal). A part over 8 hours needs
// more meetings of at most 4 hours.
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

// terms whose dates overlap run at the same time, such as college 1st sem and SHS 1st term. A teacher or
// room can't be in a class of each at the same hour, and a teacher's units in both add up.
function concurrentTermIds(termId) {
  const term = SCHOOL_TERMS.find(t => t.id === termId);
  if (!term || !term.startDate || !term.endDate) return [];
  return SCHOOL_TERMS.filter(t => t.id !== termId && t.startDate && t.endDate && t.startDate <= term.endDate && t.endDate >= term.startDate).map(t => t.id);
}
function concurrentClasses(termId) {
  const ids = concurrentTermIds(termId);
  return MASTER_SCHEDULE_DATA.filter(c => c.termId && ids.includes(c.termId));
}
// a teacher's units in overlapping terms: the busiest overlapping term of each level counts, since the
// terms of one level follow each other instead of running together
function concurrentLoadUnits(name, termId) {
  const busiest = {};
  concurrentTermIds(termId).forEach(id => {
    const level = termSchoolLevel(id);
    busiest[level] = Math.max(busiest[level] || 0, facultyLoadUnits(name, MASTER_SCHEDULE_DATA.filter(c => c.termId === id)));
  });
  return Object.values(busiest).reduce((sum, units) => sum + units, 0);
}
function termWithLevel(termId) {
  return `${termLabelFor(termId)} (${LEVEL_NAMES[termSchoolLevel(termId)]})`;
}
// a room or teacher already booked at that hour in a term running at the same time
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

// the instructor chosen for a section's subject in rooms & teachers, or null for automatic
function sectionChosenTeacher(sec, subjectCode) {
  const email = (sec && sec.subjectTeachers || {})[String(subjectCode || '').toUpperCase()];
  return email ? FACULTY.find(f => (f.email || '').toLowerCase() === String(email).toLowerCase()) || null : null;
}

// the active term's classes plus those of terms running alongside it, for checks that must not strand a class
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

// a class's term (the active one when it has none), its section, and its subject in that section's curriculum.
// sec and subj are missing when not found.
function classSectionAndSubject(c) {
  const termId = c.termId || getActiveAcademicContext().activeTerm.id;
  const sec = ACADEMIC_SECTIONS.find(s => s.code === c.section && s.termId === termId);
  return { termId, sec, subj: sec && curriculumSubjectFor(sec, c.subjectCode, termId) };
}

// a class's share of its subject's units: all of a subject's meetings add up to its units
function classUnits(c) {
  const { termId, subj } = classSectionAndSubject(c);
  if (!subj) return classMinutes(c) / 60;
  const total = subjectWeeklyMinutes(subj);
  return total > 0 ? subjectLoadUnits(subj, termId) * classMinutes(c) / total : 0;
}

function facultyLoadUnits(name, classes = activeTermClasses()) {
  return classes.filter(c => c.instructor === name).reduce((sum, c) => sum + classUnits(c), 0);
}

function formatUnits(units) {
  return +Number(units || 0).toFixed(1);
}

function facultyWeeklyHours(name) {
  return activeTermClasses().filter(c => c.instructor === name).reduce((sum, c) => sum + classMinutes(c), 0) / 60;
}

// each subject part (lecture, lab) a section needs this term, with how many minutes are scheduled
function sectionSubjectProgress(section) {
  const { activeTerm } = getActiveAcademicContext();
  const classes = activeTermClasses().filter(c => c.section === section.code);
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

function isSectionFullyScheduled(section) {
  const progress = sectionSubjectProgress(section);
  return progress.length > 0 && progress.every(p => p.scheduledMinutes >= p.requiredMinutes);
}

// faculty accounts can view schedules but not change them
function canEditSchedule() {
  return !CURRENT_USER || CURRENT_USER.role !== 'faculty';
}


function applyScheduleRole() {
  document.body.classList.toggle('role-faculty', !canEditSchedule());
  document.body.classList.toggle('role-program-head', !!(CURRENT_USER && CURRENT_USER.role === 'program-head'));
}

// a part-time teacher's available hours are a time range such as "13:00-17:00", or a shift name (AM, MIDSHIFT, PM)
// saved before ranges existed. returns [start, end] in minutes, or null when the entry is neither.
function availabilityWindow(entry) {
  if (SHIFT_WINDOWS[entry]) return SHIFT_WINDOWS[entry];
  const m = /^(\d\d):(\d\d)-(\d\d):(\d\d)$/.exec(entry || '');
  return m ? [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])] : null;
}

// available hours as people read them, such as "1:00 PM–5:00 PM"
function availabilityHoursLabel(shifts) {
  return (shifts || []).map(availabilityWindow).filter(Boolean)
    .map(([s, e]) => `${formatTime12(minutesToTime(s))}–${formatTime12(minutesToTime(e))}`).join(', ');
}

// available hours that touch or overlap count as one continuous window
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

// a teacher's day: healthy hours and breaks
// healthy: at most 6 hours of classes, at most 3 hours in a row, and a free half hour for lunch between 11:00 and
// 1:30 when the day runs through midday. generate tries healthy times first. always kept: never more than 6 hours of
// classes without a free hour. blocks are the teacher's other classes that day as [start, end] in minutes.
const HEALTHY_DAY_MINUTES = 6 * 60;
const HEALTHY_RUN_MINUTES = 3 * 60;
const MAX_STRETCH_MINUTES = 6 * 60;
const BREAK_MINUTES = 60;

// how long the stretch is that a class from start to end would join. with a gap, classes less than gap minutes
// apart count as one stretch; without one, only classes that touch do.
function stretchMinutes(blocks, start, end, gap = 0) {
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
  return runEnd - runStart;
}

function teacherGetsBreakIn(blocks, start, end) {
  return stretchMinutes(blocks, start, end, BREAK_MINUTES) <= MAX_STRETCH_MINUTES;
}

// dayMinutes: what the teacher already teaches that day (generate counts only the busiest of the terms alongside)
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

// the curriculum subject a class teaches, for its section's program and year in that term
function curriculumSubjectFor(sec, subjectCode, termId) {
  const code = (subjectCode || '').toUpperCase();
  return CURRICULUM_SUBJECTS.find(s => s.termId === termId && s.isIncluded !== false && s.program === sec.program
    && Number(s.year) === Number(sec.year) && (s.code || '').toUpperCase() === code) || null;
}

// units of the subject a class teaches. each meeting only stores its share of the units.
function subjectUnitsFor(c) {
  const { subj } = classSectionAndSubject(c);
  return subj ? subj.units : (c.units || 0);
}

// total units of the subjects in a list of classes, counting each section's subject once
function totalSubjectUnits(classes) {
  const seen = new Map();
  classes.forEach(c => {
    const key = `${c.termId}|${c.section}|${(c.subjectCode || '').toUpperCase()}`;
    if (!seen.has(key)) seen.set(key, subjectUnitsFor(c));
  });
  return +[...seen.values()].reduce((sum, units) => sum + (Number(units) || 0), 0).toFixed(1);
}

// a room must seat the section, and lab subjects need the right kind of lab
// a lab can hold the subject's lab hours; any other room its lecture hours
function roomFitProblem(room, subj, sec) {
  if (room.cap < sec.studentCount) return `${room.code} seats ${room.cap}, but ${sec.code} has ${sec.studentCount} students.`;
  const { lec, lab } = subjectPartMinutes(subj);
  if (lab > 0 && isLabRoomFor(room, sec.program)) return null;
  const isSpecial = room.type === 'Special' || /kitchen|tourism/i.test(room.code);
  if (lec === 0) {
    const needed = KITCHEN_PROGRAMS.includes(sec.program) ? 'the Kitchen Lab' : TOURISM_LAB_PROGRAMS.includes(sec.program) ? (ROOMS.some(r => /tourism/i.test(r.code)) ? 'the Tourism Lab' : 'a computer lab') : 'a computer lab';
    return `${subj.code} only has lab hours, so it needs ${needed}. ${room.code} is a ${room.type} room.`;
  }
  if (isSpecial) return `${room.code} is a specialized lab, so it can't be used for ${subj.code}'s lecture hours.`;
  return null;
}

// true when a class no longer fits its section after the section is changed
function sectionChangeBreaks(c, updatedSec) {
  const subj = curriculumSubjectFor(updatedSec, c.subjectCode, updatedSec.termId);
  if (!subj) return true;
  const room = ROOMS.find(r => r.code === c.room);
  return !!(room && roomFitProblem(room, subj, updatedSec));
}

// lists the classes a change would break and asks before saving. resolves true to go ahead.
// the caller takes the classes off the schedule with removeClassesAndSave once every prompt is confirmed.
function askToUnscheduleBroken(affected, title, reason) {
  if (affected.length === 0) return Promise.resolve(true);
  const listed = affected.slice(0, 6).map(c => `${c.section} ${c.subjectCode} (${c.day} ${formatTime12(c.startTime)})`).join(', ');
  const more = affected.length > 6 ? `, and ${affected.length - 6} more` : '';
  const them = affected.length === 1 ? 'it' : 'them';
  return askConfirm(`${reason}\n\nThis affects ${scheduledClassesNote(affected)}: ${listed}${more}.\n\nSaving takes ${them} off the schedule, so ${affected.length === 1 ? 'it shows' : 'they show'} as missing hours and can be placed again.`,
    { title, confirmLabel: 'Save and Unschedule', danger: true });
}

// rules for a class placed by hand, on top of clash, qualification and availability checks
function placementProblem(cls, ignoreId = null) {
  const termId = cls.termId || getActiveAcademicContext().activeTerm.id;
  const start = timeToMinutes(cls.startTime);
  const end = timeToMinutes(cls.endTime);
  if (start < CLASS_DAY_START || end > CLASS_DAY_END) {
    return `Classes must be between 6:30 AM and 7:00 PM. This one would run ${formatTime12(cls.startTime)} to ${formatTime12(cls.endTime)}.`;
  }
  const sec = ACADEMIC_SECTIONS.find(s => s.code === cls.section && s.termId === termId);
  if (!sec) return `Section ${cls.section} doesn't exist in this term.`;
  const subj = curriculumSubjectFor(sec, cls.subjectCode, termId);
  if (!subj) return `${cls.subjectCode} isn't an included subject for ${sec.code} (${sec.program} ${yearLevelLabel(sec.year)}) this term. Add it in Step 3 first.`;
  const room = ROOMS.find(r => r.code === cls.room);
  if (!room) return `Room ${cls.room} doesn't exist.`;
  const roomProblem = roomFitProblem(room, subj, sec);
  if (roomProblem) return roomProblem;
  const part = classPart(cls, subj, sec.program);
  const partMinutes = MASTER_SCHEDULE_DATA
    .filter(c => c.id !== ignoreId && c.section === sec.code && (c.termId || termId) === termId
      && (c.subjectCode || '').toUpperCase() === subj.code.toUpperCase() && classPart(c, subj, sec.program) === part)
    .reduce((sum, c) => sum + timeToMinutes(c.endTime) - timeToMinutes(c.startTime), 0) + (end - start);
  const partRequired = subjectPartMinutes(subj)[part];
  if (partMinutes > partRequired) {
    const partName = part === 'lab' ? 'lab' : (subjectPartMinutes(subj).lab > 0 ? 'lecture' : 'weekly');
    return `${sec.code} would have ${+(partMinutes / 60).toFixed(1)} ${partName} hrs of ${subj.code}, but it needs only ${+(partRequired / 60).toFixed(1)}.`;
  }
  const fac = FACULTY.find(f => f.name === cls.instructor);
  if (fac) {
    const otherUnits = concurrentLoadUnits(fac.name, termId);
    const units = facultyLoadUnits(fac.name, MASTER_SCHEDULE_DATA.filter(c => c.id !== ignoreId && (c.termId || termId) === termId))
      + classUnits({ ...cls, termId }) + otherUnits;
    const maxLoad = facultyMaxUnits(fac);
    if (units > maxLoad + 0.001) return `${fac.name} would teach ${formatUnits(units)} units${otherUnits > 0 ? ' a week, counting their classes in overlapping terms' : ''}, over their ${maxLoad}-unit max load.`;
  }
  return null;
}

function facultyAvailabilityProblem(instructorName, day, startTime, endTime) {
  const fac = FACULTY.find(f => f.name && f.name.toLowerCase() === (instructorName || '').toLowerCase());
  if (!fac || fac.status !== 'Part-time' || !(fac.availableDays || []).length || !(fac.availableShifts || []).length) return null;
  if (isWithinAvailability(fac.availableDays, fac.availableShifts, day, startTime, endTime)) return null;
  return `Not Available: ${fac.name} only teaches ${fac.availableDays.join(', ')}, ${availabilityHoursLabel(fac.availableShifts)}`;
}

// checks if a teacher may take a subject: assigned, has a certificate covering it, teaches the level, and has load left; returns the problem or nothing
function checkFacultySubjectConflict(instructorName, subjectCode, sectionCode) {
  if (!instructorName || instructorName === 'TBA' || instructorName === 'Unassigned') {
    return 'Teacher Unassigned';
  }

  // check the faculty profile
  const fac = FACULTY.find(f => f.name && f.name.toLowerCase() === instructorName.toLowerCase());
  if (!fac) {
    return `Unregistered Faculty: ${instructorName}`;
  }

  // main qualifications are the only list of what a teacher may teach
  if (!isFacultyQualified(fac, subjectCode)) {
    return `Not Qualified: ${fac.name} has no FCC certificate covering ${(subjectCode || '').toUpperCase()}`;
  }

  // the teacher's teaching level must include the section's level
  const level = sectionSchoolLevel(sectionCode);
  if (!facultyTeachesLevel(fac, level)) {
    return `Wrong Level: ${fac.name} teaches ${TEACHING_LEVEL_NAMES[facultyTeachingLevel(fac)]} only, and ${sectionCode} is a ${level === 'shs' ? 'Senior High School' : 'college'} section`;
  }

  return null;
}

// the first other class in the same term and day whose time overlaps this one and that shares its room, teacher or
// section: { clash: 'room' | 'faculty' | 'section', other }, or null. each caller words the message its own way.
function findDoubleBooking(classItem) {
  const sMin = timeToMinutes(classItem.startTime);
  const eMin = timeToMinutes(classItem.endTime);

  for (const other of MASTER_SCHEDULE_DATA) {
    if (other.id === classItem.id) continue;
    if (other.day !== classItem.day) continue;
    if (other.termId && classItem.termId && other.termId !== classItem.termId) continue;

    const timesOverlap = sMin < timeToMinutes(other.endTime) && eMin > timeToMinutes(other.startTime);
    if (!timesOverlap) continue;

    if (other.room === classItem.room) return { clash: 'room', other };
    if (other.instructor === classItem.instructor) return { clash: 'faculty', other };
    if (other.section === classItem.section) return { clash: 'section', other };
  }
  return null;
}

// global class conflict check helper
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
