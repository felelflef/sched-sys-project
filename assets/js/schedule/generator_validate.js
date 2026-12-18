// Schedule draft validation, gap metrics, and independent verification.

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
  const over = assigned - limit;
  const fmt = over < 0.005 ? v => +Number(v || 0).toFixed(3) : over < 0.05 ? v => +Number(v || 0).toFixed(2) : formatUnits;
  return `${teacher}: ${fmt(assigned)} of ${fmt(limit)} ${unit} (${fmt(over)} over)`;
}

function shsGapMessage({ section, day, from, to, sectionBreak, betweenLocked }) {
  const time = `${formatTime12(minutesToTime(from))} to ${formatTime12(minutesToTime(to))}`;
  const reason = sectionBreak ? 'required section break' : `gap between classes${betweenLocked ? ' (both locked)' : ''}`;
  return `${section} on ${day}, ${time}: ${reason}`;
}

// Unassigned hours can be reviewed as a draft. A broken block cannot be saved.
function generatedDraftProblem(classes, termId) {
  const rest = draftBreakIssue(classes);
  if (rest) return rest;
  const alongside = concurrentClasses(termId);
  const used = concurrentRoomMinutes(alongside);
  const staff = new Map(FACULTY.map(f => [f.name,f]));
  const rooms = new Map(ROOMS.map(r => [r.code,r]));
  const preps = new Map();
  function recordCourse(c) {
    if (!preps.has(c.instructor)) preps.set(c.instructor, new Set());
    preps.get(c.instructor).add(String(c.subjectCode || '').trim().toUpperCase());
  }
  alongside.forEach(recordCourse);
  const occupied = new Map();
  function book(c, external) {
    const from = timeToMinutes(c.startTime), to = timeToMinutes(c.endTime);
    const fields = external ? ['room', 'instructor'] : ['room', 'instructor', 'section'];
    for (const field of fields) {
      const key = [field, c[field], c.day].join('|');
      if (!occupied.has(key)) occupied.set(key, []);
      const list = occupied.get(key);
      if (!external && list.some(([a,b]) => from < b && a < to))
        return c[field] + ' is double-booked on ' + c.day + ' at ' + c.startTime + '. Review the timetable.';
      list.push([from, to]);
    }
    return null;
  }
  for (const c of alongside) book(c, true);
  const groups = new Map();
  const college = termSchoolLevel(termId) === 'tertiary';
  for (const c of classes) {
    const { sec, subj } = classSectionAndSubject(c);
    if (!sec) return 'Review the section for ' + c.section + ' before saving.';
    if (!staff.has(c.instructor) || !c.instructor || ['TBA', 'Unassigned'].includes(c.instructor))
      return c.section + ' ' + c.subjectCode + ' needs a registered instructor.';
    if (!rooms.has(c.room)) return c.section + ' needs a registered room.';
    if ((c.termId && c.termId !== termId) || !DAYS.includes(c.day) || !(classMinutes(c) > 0))
      return c.section + ' has an invalid term, day or time.';
    if (!subj) return c.section + ' ' + c.subjectCode + ' is missing from the curriculum.';
    const fac = staff.get(c.instructor);
    const chosen = sectionChosenTeacher(sec, subj.code);
    if (!facultyTeachesLevel(fac, termSchoolLevel(termId)) || !isFacultyQualified(fac, subj.code)
        || (chosen && chosen !== fac)) return c.section + ' ' + subj.code + ' needs an eligible instructor.';
    const issue = facultyAvailabilityProblem(fac.name, c.day, c.startTime, c.endTime)
      || roomFitProblem(rooms.get(c.room), subj, sec);
    if (issue) return issue;
    recordCourse(c);
    if (fac.status === 'Full-time' && preps.get(fac.name).size > 4) return fac.name + ' exceeds four preparations.';
    const clash = book(c, false);
    if (clash) return clash;
    used.set(c.room, (used.get(c.room) || 0) + classMinutes(c));
    if (used.get(c.room) > roomWeekMaxHours() * 60)
      return c.room + ' exceeds the ' + roomWeekMaxHours() + '-hour weekly limit including overlapping terms.';
    const shift = sectionShiftProblem(c, sec);
    if (shift) return shift;
    const part = classPart(c, subj, sec.program);
    const key = [sec.code, subj.code, part].join('|');
    if (!groups.has(key)) groups.set(key, { sec, subj, part, rows: [] });
    groups.get(key).rows.push(c);
  }
  for (const {sec, subj, part, rows} of groups.values()) {
    const required = subjectPartMinutes(subj)[part];
    const actual = rows.reduce((sum,c) => sum + classMinutes(c), 0);
    if (actual > required || rows.some(c => Math.abs(classUnits(c) * 2 - Math.round(classUnits(c) * 2)) > 0.001))
      return sec.code + ' ' + subjectPartLabel(subj, part) + ' has excess hours or invalid teaching units.';
  }
  const overload = generatedLoadWarnings(classes, termId)[0];
  if (overload) return overload.teacher + ' exceeds the ' + overload.limit + '-unit maximum.';
  if (college) {
    for (const { sec, subj, part, rows } of groups.values()) {
      const issue = collegeMeetingRule(subj, part, rows, true)?.problem;
      if (issue) {
        const label = sec.code + ' ' + subjectPartLabel(subj, part);
        const partner = rows.length === 1 ? collegeMeetingRule(subj, part, rows) : null;
        if (partner?.instructor) return label + ' needs ' + partner.instructor + ' on ' + partner.days[0][0]
          + ' at ' + rows[0].startTime + '. Review the locked class, instructor availability and rooms. The current timetable was kept.';
        return label + ' — ' + issue;
      }
    }
    return null;
  }
  const gap = shsSectionGaps(classes).find(g => !g.sectionBreak);
  if (!gap) return null;
  const advice = gap.betweenLocked ? 'Review the locked classes.' : 'Review teacher availability, rooms and locked classes.';
  return `${shsGapMessage(gap)}. ${advice} The current timetable was kept.`;
}

function draftBreakIssue(classes) {
  const bySectionDay = new Map();
  for (const c of classes) {
    const key = `${c.section}|${c.day}`;
    if (!bySectionDay.has(key)) bySectionDay.set(key, []);
    bySectionDay.get(key).push([timeToMinutes(c.startTime), timeToMinutes(c.endTime)]);
  }
  for (const c of classes) {
    if (!sectionGetsBreakIn(bySectionDay.get(`${c.section}|${c.day}`), timeToMinutes(c.startTime), timeToMinutes(c.endTime))) {
      return `${c.section} on ${c.day} exceeds 6 hours without a 1-hour break. Review locked classes before generating again.`;
    }
  }
  return null;
}

// A one-hour gap is justified only if the next lesson would exceed the limit
// when moved directly after the previous one.
function needsSectionPause(blocks, from, nextLength) {
  if (blocks.some(([s, e]) => s < from + BREAK_MINUTES && e > from)) return false;
  const earlier = blocks.filter(([, end]) => end <= from);
  return !sectionGetsBreakIn(earlier, from, from + nextLength);
}

function shsSectionGaps(classes, alongside = []) {
  const sections = new Map();
  const add = (map, key, cls) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(cls);
  };
  for (const cls of classes) add(sections, `${cls.section}|${cls.day}`, cls);
  const gaps = [];
  for (const meetings of sections.values()) {
    meetings.sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
    let left = meetings[0];
    for (const right of meetings.slice(1)) {
      const from = timeToMinutes(left.endTime);
      const to = timeToMinutes(right.startTime);
      if (to > from) {
        let sectionBreak = false;
        if (to - from === BREAK_MINUTES) {
          const blocks = meetings.filter(c => c !== right)
            .map(c => [timeToMinutes(c.startTime), timeToMinutes(c.endTime)]);
          sectionBreak = needsSectionPause(blocks, from, classMinutes(right));
        }
        gaps.push({ section: right.section, day: right.day, from, to, sectionBreak, betweenLocked: left.locked && right.locked });
      }
      if (timeToMinutes(right.endTime) > from) left = right;
    }
  }
  return gaps;
}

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

// A light curriculum cannot fill six three-hour days. Count only teaching
// days for those sections, using required hours so missing classes never qualify.
function collegeDayBalance(rows, required = Infinity) {
  const totals = new Map(DAYS.map(day => [day, 0]));
  for (const c of rows) totals.set(c.day, (totals.get(c.day) || 0) + classMinutes(c));
  const minutes = DAYS.map(day => totals.get(day)).filter(m => m || required >= DAYS.length * 180);
  const unusedPairs = required >= 540
    ? COLLEGE_DAY_PAIRS.filter(([d1, d2]) => !(totals.get(d1) || 0) && !(totals.get(d2) || 0)).length
    : 0;
  return {
    shortCount: minutes.filter(m => m < 180).length,
    shortfall: minutes.reduce((sum, m) => sum + Math.max(0, 180 - m), 0),
    spread: minutes.length ? Math.max(...minutes) - Math.min(...minutes) : 0,
    concentration: minutes.reduce((sum, m) => sum + m * m, 0),
    unusedPairs
  };
}

// Collect internal idle gaps (in minutes) for a resource field, excluding unavailable windows for limited-hour PT.
function collectResourceGaps(classes, field) {
  const days = new Map();
  for (const c of classes) {
    const key = c[field] + '|' + c.day;
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(c);
  }
  const gaps = [];
  for (const rows of days.values()) {
    if (rows.length < 2) continue;
    rows.sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
    const teacher = field === 'instructor' && facultyByName(rows[0].instructor);
    let end = timeToMinutes(rows[0].endTime);
    for (let i = 1; i < rows.length; i++) {
      const c = rows[i], start = timeToMinutes(c.startTime);
      let idle = Math.max(0, start - end);
      if (idle > 0 && teacher && hasLimitedTeachingHours(teacher)) {
        for (let t = end; t < start; t += 30) {
          const to = Math.min(t + 30, start);
          if (facultyAvailabilityProblem(teacher.name, c.day, minutesToTime(t), minutesToTime(to))) idle -= to - t;
        }
      }
      if (idle > 0) gaps.push(idle);
      end = Math.max(end, timeToMinutes(c.endTime));
    }
  }
  return gaps;
}

// Score only internal idle time. A long wait costs more than several small transitions.
function resourceGapCost(classes, field) {
  let score = 0;
  for (const idle of collectResourceGaps(classes, field)) {
    score += idle + 2 * Math.max(0, idle - 30) + 4 * Math.max(0, idle - 60) + 6 * Math.max(0, idle - 120);
  }
  return score;
}

// Phase 10: Independent post-generation schedule verification.
function verifyGeneratedSchedule(classes, tasks, termId) {
  const level = termSchoolLevel(termId);
  const problem = generatedDraftProblem(classes, termId);
  const gaps = shsSectionGaps(classes).filter(g => !g.sectionBreak);
  const missingMinutes = (tasks || []).reduce((sum, t) => {
    const rows = classes.filter(c => c.section === t.sec.code && c.subjectCode === t.subj.code
      && classPart(c, t.subj, t.sec.program) === t.part);
    return sum + Math.max(0, t.partMinutes - rows.reduce((n, c) => n + classMinutes(c), 0));
  }, 0);
  const gapStats = field => {
    let over30 = 0, over60 = 0, maxGap = 0;
    for (const idle of collectResourceGaps(classes, field)) {
      if (idle > 30) over30++;
      if (idle > 60) over60++;
      if (idle > maxGap) maxGap = idle;
    }
    return { over30, over60, maxGap };
  };
  const instructorGaps = gapStats('instructor');
  const roomGaps = gapStats('room');
  const loads = new Map();
  for (const c of classes) loads.set(c.instructor, (loads.get(c.instructor) || 0) + classUnits(c));
  let ptflBelowMin = 0, ptZeroLoad = 0;
  const ptLoads = [];
  for (const f of FACULTY) {
    if (!facultyTeachesLevel(f, level)) continue;
    const total = (loads.get(f.name) || 0) + concurrentLoadUnits(f.name, termId);
    if (f.status === 'Full-time') {
      if (total < facultyMinUnits(f, level) - 0.001) ptflBelowMin++;
    } else {
      if (total < 0.001) ptZeroLoad++;
      ptLoads.push(total);
    }
  }
  const roomTotals = concurrentRoomMinutes(concurrentClasses(termId));
  for (const c of classes) roomTotals.set(c.room, (roomTotals.get(c.room) || 0) + classMinutes(c));
  const roomsAtTarget = [...roomTotals.entries()].filter(([code, m]) =>
    m >= ROOM_WEEK_TARGET_HOURS[0] * 60 && m <= roomWeekMaxHours(code) * 60).length;
  const sections = ACADEMIC_SECTIONS.filter(s => s.termId === termId);
  const weekly = new Map();
  for (const t of (tasks || [])) weekly.set(t.sec.code, (weekly.get(t.sec.code) || 0) + t.partMinutes);
  const unevenSections = level === 'tertiary'
    ? sections.filter(s => collegeDayBalance(classes.filter(c => c.section === s.code), weekly.get(s.code) || Infinity).spread > 60).length
    : 0;
  const openingDays = new Set(classes.filter(c => timeToMinutes(c.startTime) === CLASS_DAY_START).map(c => c.day)).size;
  return {
    problem, missingHours: missingMinutes / 60, unnecessarySectionGaps: gaps.length,
    instructorGaps, roomGaps, ptflBelowMin, ptZeroLoad,
    ptMinLoad: ptLoads.length ? Math.min(...ptLoads) : 0,
    ptMaxLoad: ptLoads.length ? Math.max(...ptLoads) : 0,
    roomsAtTarget, unevenSections, openingDays
  };
}
