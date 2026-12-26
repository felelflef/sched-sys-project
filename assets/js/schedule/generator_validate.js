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
    preps.get(c.instructor).add(subjectPrepKey(c.subjectCode, c.subjectTitle));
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
    const shift = sectionShiftProblem(c, sec, generationWindows, !!c.locked);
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
          + ' in ' + partner.room + '. Review the locked class and availability within the section shift. The current timetable was kept.';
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

// College can take the break earlier if joining both stretches would exceed six hours.
function needsSectionPause(blocks, from, nextLength, college = false) {
  if (blocks.some(([s, e]) => s < from + BREAK_MINUTES && e > from)) return false;
  if (college) {
    const resume = from + BREAK_MINUTES;
    const [, end] = teachingStretch(blocks, resume, resume + nextLength, BREAK_MINUTES);
    nextLength = end - resume;
  }
  const earlier = blocks.filter(([, end]) => end <= from);
  return !sectionGetsBreakIn(earlier, from, from + nextLength);
}

function shsSectionGaps(classes) {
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
          sectionBreak = needsSectionPause(blocks, from, classMinutes(right), termSchoolLevel(right.termId) === 'tertiary');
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
// Reconstruct demand directly from the curriculum, without placement tasks,
// cached calendars, draft scores or the generator's meeting splitter.
// Blocks are [start, end, sourceTerm]. Only a full break resets the six-hour run.
function instructorRunFits(blocks, start, end, termId) {
  if (sectionGetsBreakIn(blocks, start, end)) return true;
  // Two SHS terms can overlap the college semester at different times.
  // Check the busiest combinations that actually coexist, including boundary dates.
  const ids = new Set(blocks.map(b => b[2]).filter(id => id && id !== termId));
  if (ids.size < 2) return false;
  const terms = new Map(SCHOOL_TERMS.filter(t => ids.has(t.id) || t.id === termId).map(t => [t.id,t]));
  const active = terms.get(termId);
  if (!active?.startDate || !active.endDate) return false;
  for (const {startDate} of terms.values()) {
    if (startDate < active.startDate || startDate > active.endDate) continue;
    const present = blocks.filter(([, , id]) => !id || id === termId ||
      (terms.get(id)?.startDate <= startDate && terms.get(id)?.endDate >= startDate));
    if (!sectionGetsBreakIn(present, start, end)) return false;
  }
  return true;
}

function instructorGroupFits(existing, incoming, termId) {
  const days = new Map();
  for (const row of incoming) {
    if (!days.has(row.day)) days.set(row.day, existing.filter(c => c.day === row.day)
      .map(c => [timeToMinutes(c.startTime), timeToMinutes(c.endTime), c.termId]));
    const blocks = days.get(row.day);
    const start = timeToMinutes(row.startTime), end = timeToMinutes(row.endTime);
    if (!instructorRunFits(blocks, start, end, termId)) return false;
    blocks.push([start, end, termId]);
  }
  return true;
}

function auditTimetable(rows, termId, {completion = false} = {}) {
  const level = termSchoolLevel(termId), college = level === 'tertiary';
  const errors = new Set(), parts = new Map(), loads = new Map(), courses = new Map();
  const rooms = new Map(ROOMS.map(r=>[r.code,r]));
  const staff = new Map(FACULTY.map(f=>[f.name,f]));
  const sections = includedSectionsForTerm(termId);
  const key = (sec,code) => JSON.stringify([sec,code.toUpperCase()]);
  for (const sec of sections) {
    const subjects = CURRICULUM_SUBJECTS.filter(s=>s.termId === termId && s.isIncluded !== false &&
      s.program === sec.program && Number(s.year) === Number(sec.year));
    if (!subjects.length) errors.add(sec.code+' has no curriculum.');
    for (const s of subjects) {
      const id = key(sec.code,s.code);
      if (parts.has(id)) errors.add(sec.code+' duplicate subject '+s.code);
      let lec = Number(s.lecHours)||0, lab = Number(s.labHours)||0;
      const units = Number(s.units)||0;
      if (s.type === 'lab' && !lab) { lab = lec || units || 3; lec = 0; }
      if (!lec && !lab) lec = units || 3;
      const credits = !lab ? 0 : !lec ? units : s.labUnits == null || s.labUnits === ''
        ? Math.min(units,Math.max(1,units-Math.round(lec))) : Number(s.labUnits);
      if (!(credits >= 0 && credits <= units)) errors.add(s.code+' invalid lab units.');
      parts.set(id,{sec,s,lec:{minutes:Math.round(lec*60),units:units-credits,list:[]},
        lab:{minutes:Math.round(lab*60),units:credits,list:[]}});
    }
  }
  const external = concurrentClasses(termId), roomUse = concurrentRoomMinutes(external);
  const slots = new Map(), days = new Map(), teacherDays = new Map();
  const clock = t => typeof t==='string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::00)?$/.test(t)
    ? Number(t.slice(0,2))*60 + Number(t.slice(3,5)) : NaN;
  const add = (map,k,v) => map.set(k,(map.get(k)||0)+v);
  const signature = c=>JSON.stringify([c.section,c.subjectCode,c.day,c.startTime,c.endTime,c.room,c.instructor,!!c.locked]);
  const present = new Set(rows.map(signature));
  for (const c of MASTER_SCHEDULE_DATA) if (c.termId === termId && (!college || c.locked) && !present.has(signature(c)))
    errors.add(c.section+' '+c.subjectCode+' retained meeting changed.');
  function record(c,other) {
    const start = clock(c.startTime), end = clock(c.endTime);
    const label = c.section+' '+c.subjectCode;
    const teacherDay = JSON.stringify([c.instructor,c.day]);
    if (!teacherDays.has(teacherDay)) teacherDays.set(teacherDay, []);
    const blocks = teacherDays.get(teacherDay);
    if (!other && !instructorRunFits(blocks,start,end,termId)) {
      errors.add(c.instructor+' on '+c.day+' exceeds six hours without a one-hour break.');
    }
    blocks.push([start,end,c.termId]);
    if (!courses.has(c.instructor)) courses.set(c.instructor,new Set());
    courses.get(c.instructor).add(subjectPrepKey(c.subjectCode, c.subjectTitle));
    for (const field of other ? ['room','instructor'] : ['section','room','instructor']) {
      const id = JSON.stringify([field,c[field],c.day]);
      if (!slots.has(id)) slots.set(id,[]);
      const list = slots.get(id);
      const clash = !other && list.find(r => r.start < end && start < r.end);
      if (clash) errors.add(c[field]+' is double-booked on '+c.day+' at '+c.startTime+' (conflict between '+label+' and '+clash.label+').');
      list.push({start,end,label});
      if (field === 'section') days.set(id,list);
    }
    if (other) return;
    const entry = parts.get(key(c.section,c.subjectCode)), room = rooms.get(c.room), f = staff.get(c.instructor);
    if (!entry || !room || !f || !DAYS.includes(c.day) || !(end > start) || (c.termId && c.termId !== termId)) {
      const issue = !entry ? 'check the included section and subject' : !room ? 'room not found' :
        !f ? 'instructor not found' : 'check the term, day and time';
      errors.add(label+' — '+issue+'.'); return;
    }
    const {sec,s} = entry;
    const [open,close] = allowedSectionWindow(sec, generationWindows, start, end, completion || !!c.locked);
    if (start < open || end > close) errors.add(label+' outside shift.');
    const choice = sec.subjectTeachers?.[s.code.toUpperCase()];
    if ((choice && choice.toLowerCase() !== f.email?.toLowerCase()) || !facultyTeachesLevel(f,level) ||
        !isFacultyQualified(f,s.code) || facultyAvailabilityProblem(f.name,c.day,c.startTime,c.endTime))
      errors.add(label+' — '+c.instructor+' is unavailable or ineligible on '+c.day+' at '+c.startTime+'.');
    const roomIssue = roomFitProblem(room,s,sec);
    if (roomIssue) errors.add(label+' — '+roomIssue);
    add(roomUse,c.room,end-start);
    if (roomUse.get(c.room)>3600) errors.add(c.room+' exceeds 60 hours.');
    const part = entry.lab.minutes && isLabRoomFor(room,sec.program,s) ? entry.lab : entry.lec;
    part.list.push({c,start,end});
    if (!part.minutes) { errors.add(label+' invalid component.'); return; }
    const credit = college ? part.units*(end-start)/part.minutes : (end-start)/60;
    if (college && Math.abs(2*credit-Math.round(2*credit))>0.001) errors.add(label+' invalid credit increment.');
    add(loads,c.instructor,credit);
  }
  external.forEach(c=>record(c,true));
  rows.forEach(c=>record(c,false));
  let missingMinutes = 0, gaps = 0, calendar;
  for (const {sec,s,lec,lab} of parts.values()) for (const component of [lec,lab]) {
    const {minutes,list} = component;
    const total = list.reduce((n,r)=>n+r.end-r.start,0);
    const label = sec.code+' '+s.code;
    missingMinutes += Math.max(0,minutes-total);
    if (total>minutes) errors.add(label+' exceeds required hours.');
    if (!college || !list.length) continue;
    if (completion) {
      const part = component === lab ? 'lab' : 'lec';
      const pair = collegeMeetingRule(s, part, list.map(row => row.c));
      const name = sec.code+' '+subjectPartLabel(s, part);
      if (pair?.problem) errors.add(name+' — '+pair.problem.replace(/locked/g, 'saved'));
      if (pair?.days) {
        const teacher = staff.get(pair.instructor), room = rooms.get(pair.room);
        if (!isFacultyIncludedForTerm(teacher, termId) || facultySetupIssues(teacher).length ||
            !isRoomIncludedForTerm(room, termId)) {
          errors.add(name+' needs '+pair.instructor+' and '+pair.room+' on '+pair.days[0][0]+'. Review Step 6 and the teacher profile.');
          continue;
        }
        // Only reject a half-pair if even an extended, flexible start cannot work.
        calendar ??= createPlacementCalendar(termId, rows);
        const day = pair.days[0][0], length = pair.lengths[0];
        const [open, close] = COLLEGE_EXTENDED_WINDOWS[sec.shift || 'AM'] || COLLEGE_EXTENDED_WINDOWS.AM;
        let fits = false;
        for (let from = open; from + length <= Math.min(close, LAST_GENERATED_MINUTE); from += 30) {
          const to = from + length;
          if (calendar.canTeach(teacher, {day, from, to, start:minutesToTime(from), end:minutesToTime(to)}, pair.room, sec.code, false)) {
            fits = true;
            break;
          }
        }
        if (!fits) errors.add(name+' needs '+length+' minutes on '+day+' with '+pair.instructor+' in '+pair.room+
          '. Check availability or move the saved meeting.');
      }
      continue;
    }
    if (minutes===60 && (list.length!==1 || total!==60)) errors.add(label+' requires one hour.');
    if (minutes>=120 && minutes<=480) {
      const [a,b] = list;
      if (list.length!==2 || total!==minutes || a.end-a.start!==b.end-b.start ||
          a.c.instructor!==b.c.instructor || a.c.room!==b.c.room || collegePairDay(a.c.day)!==b.c.day)
        errors.add(label+' invalid paired meetings.');
    }
  }
  for (const [id,list] of days) {
    list.sort((a,b)=>a.start-b.start);
    let from=list[0].start, last=from;
    for (const [index,r] of list.entries()) {
      const gap=r.start-last;
      if (gap>0) {
        let end=r.end;
        if (college && gap===BREAK_MINUTES) {
          for (let j=index+1;j<list.length && list[j].start-end<BREAK_MINUTES;j++) end=list[j].end;
        }
        if (gap!==BREAK_MINUTES || last-from+end-r.start<=MAX_STRETCH_MINUTES) gaps++;
      }
      if (gap>=60) from=r.start;
      if (r.end-from>360) {
        const [, section, day] = JSON.parse(id);
        errors.add(section+' on '+day+' exceeds six hours without a one-hour break.');
      }
      last=r.end;
    }
  }
  for (const [name,n] of loads) {
    const f=staff.get(name);
    if (n+concurrentLoadUnits(name,termId)>facultyMaxUnits(f)+0.001) errors.add(name+' exceeds maximum load.');
    if (f.status==='Full-time' && courses.get(name).size>4) errors.add(name+' exceeds four preparations.');
  }
  return {errors:[...errors],missingMinutes,gaps,loads,roomUse};
}
function worsensFacultyPriority(before, after) {
  return after.ptflBelowMin > before.ptflBelowMin ||
    after.ptflDeficit > before.ptflDeficit + 0.001 || after.ptUnits > before.ptUnits + 0.001;
}

function instructorWaitsWorsen(a, b) {
  return b.maxGap > a.maxGap || b.over60 > a.over60 || b.over30 > a.over30;
}

// Later room and staffing passes must not undo earlier coverage, shift or workload gains.
function preservesScheduleQuality(before, after) {
  if (after.problem || after.missingHours > before.missingHours ||
      after.unnecessarySectionGaps > before.unnecessarySectionGaps ||
      (after.shiftOverflow || 0) > (before.shiftOverflow || 0) ||
      after.openingDays < before.openingDays || worsensFacultyPriority(before, after)) return false;
  const a = before.instructorGaps, b = after.instructorGaps;
  if (!instructorWaitsWorsen(a, b)) return true;
  const priorityGain = after.ptflDeficit < before.ptflDeficit - 0.001 || after.ptflBelowMin < before.ptflBelowMin ||
    after.unnecessarySectionGaps < before.unnecessarySectionGaps || (a.maxGap > 120 && b.maxGap < a.maxGap && b.over30 <= a.over30);
  return priorityGain && b.maxGap <= Math.max(120, a.maxGap) && b.over60 <= a.over60 && b.minutes <= a.minutes + 60;
}

function finalGapImproves(before, after) {
  const ptflImproved = after.ptflDeficit < before.ptflDeficit - 0.001 || after.ptflBelowMin < before.ptflBelowMin;
  if (!preservesScheduleQuality(before, after) || after.missingHours || after.unnecessarySectionGaps ||
      (!ptflImproved && after.ptZeroLoad > before.ptZeroLoad) || after.roomsAtTarget < before.roomsAtTarget ||
      after.shortDays > before.shortDays || after.spreadExcess > before.spreadExcess ||
      after.unevenSections > before.unevenSections) return false;
  const a = before.instructorGaps, b = after.instructorGaps;
  const cutsExtremePeak = a.maxGap > 120 && b.maxGap < a.maxGap && b.over60 <= a.over60 && b.minutes <= a.minutes + 60;
  if (ptflImproved || cutsExtremePeak || (after.shiftOverflow || 0) < (before.shiftOverflow || 0) || b.maxGap < a.maxGap || b.over60 < a.over60 || b.over30 < a.over30 ||
      b.excess < a.excess || (b.excess === a.excess && b.minutes < a.minutes)) return true;
  return b.excess <= a.excess && b.minutes <= a.minutes && after.roomsAtTarget >= before.roomsAtTarget &&
    (after.unevenSections < before.unevenSections || after.spreadExcess < before.spreadExcess ||
      (after.activeRooms ?? Infinity) < (before.activeRooms ?? Infinity));
}
function collegeDraftImproves(before, after) {
  if (after.problem || after.missingHours || after.unnecessarySectionGaps) return false;
  if (before.problem || before.missingHours || before.unnecessarySectionGaps) return true;
  if (!preservesScheduleQuality(before, after)) return false;
  if (finalGapImproves(before, after)) return true;
  const ptflImproved = after.ptflDeficit < before.ptflDeficit - 0.001 || after.ptflBelowMin < before.ptflBelowMin;
  const gains = [(before.shiftOverflow || 0)-(after.shiftOverflow || 0),
    before.ptflBelowMin-after.ptflBelowMin, after.roomsAtTarget-before.roomsAtTarget,
    (before.activeRooms ?? 0)-(after.activeRooms ?? 0),
    (before.ptflDeficit ?? 0)-(after.ptflDeficit ?? 0), (before.ptUnits ?? 0)-(after.ptUnits ?? 0),
    before.unevenSections-after.unevenSections, after.openingDays-before.openingDays,
    ptflImproved ? 0 : before.ptZeroLoad-after.ptZeroLoad, before.shortDays-after.shortDays,
    before.spreadExcess-after.spreadExcess];
  for (const key of ['roomGaps','instructorGaps']) for (const field of ['over30','over60','maxGap','minutes'])
    gains.push(before[key][field]-after[key][field]);
  return gains.every(n=>n>=0) && gains.some(n=>n>0);
}
function resourceGapStats(classes, field) {
  let over30 = 0, over60 = 0, maxGap = 0, minutes = 0, excess = 0;
  for (const idle of collectResourceGaps(classes, field)) {
    minutes += idle;
    excess += Math.max(0,idle-120);
    if (idle > 30) over30++;
    if (idle > 60) over60++;
    if (idle > maxGap) maxGap = idle;
  }
  return { over30, over60, maxGap, minutes, excess };
}

function verifyGeneratedSchedule(classes, tasks, termId) {
  const level = termSchoolLevel(termId);
  const audit = auditTimetable(classes,termId);
  const problem = audit.errors[0] || generatedDraftProblem(classes, termId);
  const instructorGaps = resourceGapStats(classes,'instructor');
  const roomGaps = resourceGapStats(classes,'room');
  const loads = audit.loads;
  let ptflBelowMin = 0, ptZeroLoad = 0, ptflDeficit = 0, ptUnits = 0;
  const sharedLoads = peakConcurrentUsage(concurrentClasses(termId), 'instructor', classUnits);
  for (const f of includedFacultyForTerm(termId, level)) {
    const total = (loads.get(f.name) || 0) + (sharedLoads.get(f.name) || 0);
    if (f.status === 'Full-time') {
      const deficit = facultyMinUnits(f, level) - total;
      if (deficit > 0.001) {
        ptflBelowMin++;
        ptflDeficit += deficit;
      }
    } else {
      ptUnits += loads.get(f.name) || 0;
      if (!loads.has(f.name)) ptZeroLoad++;
    }
  }
  const roomTotals = audit.roomUse;
  const activeRooms = [...roomTotals.values()].filter(m => m > 0).length;
  const roomsAtTarget = [...roomTotals.entries()].filter(([code, m]) =>
    m >= ROOM_WEEK_TARGET_HOURS[0] * 60 && m <= roomWeekMaxHours(code) * 60).length;
  const sections = includedSectionsForTerm(termId);
  const weekly = new Map();
  for (const t of (tasks || [])) weekly.set(t.sec.code, (weekly.get(t.sec.code) || 0) + t.partMinutes);
  const grouped = level === 'tertiary' ? classesBySection(classes) : null;
  const balances = level === 'tertiary' ? sections.map(s =>
    collegeDayBalance(grouped.get(s.code) || [],weekly.get(s.code)||Infinity)) : [];
  const unevenSections = balances.filter(b=>b.spread>60).length;
  const shortDays = balances.reduce((n,b)=>n+b.shortCount,0);
  const spreadExcess = balances.reduce((n,b)=>n+Math.max(0,b.spread-60),0);
  const openingDays = new Set(classes.filter(c => timeToMinutes(c.startTime) === CLASS_DAY_START).map(c => c.day)).size;
  let shiftOverflow = 0;
  if (level === 'tertiary') {
    for (const c of classes) {
      shiftOverflow += shiftOverflowMinutes(sectionByTermCode(termId, c.section), timeToMinutes(c.startTime), timeToMinutes(c.endTime));
    }
  }
  return {
    problem, errors: audit.errors, missingHours: audit.missingMinutes / 60, unnecessarySectionGaps: audit.gaps,
    shiftOverflow,
    instructorGaps, roomGaps, ptflBelowMin, ptflDeficit, ptUnits, ptZeroLoad,
    activeRooms, roomsAtTarget, unevenSections, openingDays, shortDays, spreadExcess
  };
}
