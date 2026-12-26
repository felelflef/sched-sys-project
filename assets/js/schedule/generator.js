// Core timetable generation engine: multi-draft search, scarce-faculty reservation, and placement.

// Count search work, not elapsed time. The shared deadline is only a safety exit.
const GENERATE_SAFETY_MS = 60000;
const GENERATE_MAX_TRIES = 10;
function generationBudget(prepared, attempts) {
  return () => attempts-- <= 0 || !!prepared.expired?.();
}

function retainedBookingScore(previous, rows) {
  let score = 0;
  for (const c of rows) {
    const candidates = previous.get(JSON.stringify([c.section, c.subjectCode, c.day]));
    if (!candidates || c.locked) continue;
    score += Math.max(...candidates.map(old => Number(c.instructor === old.instructor) +
      Number(c.room === old.room) + Number(c.startTime === old.startTime && c.endTime === old.endTime)));
  }
  return score;
}
const MAX_REPEAT_TRIES = 6;
const REPAIR_MOVES_PER_CLASS = 25;
let LAST_GENERATE_REPORT = null;

function generateBestSchedules({ seed = [], tasks = null, retryMissing = false, completionOnly = false } = {}) {
  const deadline = performance.now() + GENERATE_SAFETY_MS;
  const { activeTerm } = getActiveAcademicContext();
  const level = termSchoolLevel(activeTerm.id);
  const alongside = concurrentClasses(activeTerm.id);
  // Only static inputs are shared between attempts. Each attempt has its own bookings.
  const sections = includedSectionsForTerm(activeTerm.id);
  const prepared = {
    expired: () => performance.now() >= deadline,
    shifts: new Map(ACADEMIC_SECTIONS.map(sec => [sec.termId+'|'+sec.code, sec.shift || 'AM'])),
    sections, tasks: tasks || buildSchedulingTasks(activeTerm.id, sections),
    availability: new Map(), otherLoad: peakConcurrentUsage(alongside, 'instructor', classUnits),
    alongside, otherRooms: concurrentRoomMinutes(alongside)
  };
  for (const f of FACULTY) if (!prepared.otherLoad.has(f.name)) prepared.otherLoad.set(f.name, 0);
  reserveScarceFaculty(prepared, seed, activeTerm.id);
  const labs = prepared.tasks.filter(t => t.part === 'lab' && t.rooms.length);
  const labDemand = new Map();
  let labShortfall = 0;
  for (const t of labs) {
    labDemand.set(t.sec, (labDemand.get(t.sec) || 0) + t.partMinutes / t.rooms.length);
  }
  // Count each compatible room once, including demand with a narrower choice of rooms.
  if (level === 'tertiary') {
    for (const rooms of new Map(labs.map(t => [t.roomGroup, t.rooms])).values()) {
      const codes = new Set(rooms.map(r => r.code));
      const required = labs.filter(t => t.rooms.every(r => codes.has(r.code)))
        .reduce((sum, t) => sum + t.partMinutes, 0);
      const capacity = rooms.reduce((sum, r) => sum + Math.max(0,
        roomWeekMaxHours(r) * 60 - (prepared.otherRooms.get(r.code) || 0)), 0);
      labShortfall = Math.max(labShortfall, required - capacity);
      if (required > capacity) prepared.shortages.push([...codes].join(', ') + ' need ' +
        formatUnits(required / 60) + ' lab hours. Available: ' + formatUnits(capacity / 60) +
        ' hours. Shortfall: ' + formatUnits((required - capacity) / 60) + ' hours.');
    }
  }
  const roomsByCode = new Map(ROOMS.map(r => [r.code, r]));
  const enrollment = new Map(sections.map(s => [s.code, s.studentCount]));
  const secByCode = new Map(sections.map(s => [s.code, s]));
  const activeRooms = includedRoomsForTerm(activeTerm.id);
  const readyFaculty = includedFacultyForTerm(activeTerm.id, level).filter(f => !facultySetupIssues(f).length);
  const partTime = new Set(FACULTY.filter(f => f.status === 'Part-time').map(f => f.name));
  const bookingKey = rows => rows.map(c => JSON.stringify([c.section, c.subjectCode, c.day,
    c.startTime, c.endTime, c.room, c.instructor])).sort().join('\n');
  const measure = (classes, packRooms) => {
    const gaps = shsSectionGaps(classes).filter(g => !g.sectionBreak);
    const loads = new Map();
    for (const c of classes) loads.set(c.instructor, (loads.get(c.instructor) || 0) + classUnits(c));
    let ptUnits = 0, squaredShortfall = 0, idleFaculty = 0, loadPressure = 0;
    const deficit = readyFaculty.reduce((sum, f) => {
      const totalLoad = (loads.get(f.name) || 0) + prepared.otherLoad.get(f.name);
      if (totalLoad < 0.001) idleFaculty++;
      if (f.status !== 'Full-time') {
        ptUnits += loads.get(f.name) || 0;
        return sum;
      }
      const shortfall = Math.max(0, facultyMinUnits(f, level) - totalLoad);
      squaredShortfall += shortfall * shortfall;
      return sum + shortfall;
    }, 0);
    const usage = new Map();
    const sectionDays = new Map();
    const teacherDays = new Map();
    for (const f of FACULTY) {
      const units = loads.get(f.name);
      // Prefer sharing comparable work in proportion to individual load limits.
      if (units) {
        const other = prepared.otherLoad.get(f.name) || 0;
        loadPressure += units * (units + 2 * other) / Math.max(1, facultyMaxUnits(f));
      }
    }
    let spareSeatMinutes = 0, saturday = 0, transfers = 0;
    const bySection = new Map();
    const openingDays = new Set();
    let earlyStarts = 0;
    for (const c of classes) {
      if (timeToMinutes(c.startTime) === CLASS_DAY_START) {
        openingDays.add(c.day);
        earlyStarts++;
      }
      usage.set(c.room, (usage.get(c.room) || 0) + classMinutes(c));
      const key = c.section + '|' + c.day;
      if (!sectionDays.has(key)) {
        sectionDays.set(key, []);
        if (c.day === 'Sat') saturday++;
      }
      sectionDays.get(key).push(c);
      const teacherKey = c.instructor + '|' + c.day;
      if (!teacherDays.has(teacherKey)) teacherDays.set(teacherKey, []);
      teacherDays.get(teacherKey).push(c);
      const seats = roomsByCode.get(c.room)?.cap;
      const count = enrollment.get(c.section);
      if (count && seats) spareSeatMinutes += Math.max(0, seats - count) * classMinutes(c);
      if (level === 'tertiary') {
        if (!bySection.has(c.section)) bySection.set(c.section, []);
        bySection.get(c.section).push(c);
      }
    }
    let singleDays = 0, partTimeDays = 0, longRuns = 0, concentration = 0;
    const byStart = (a, b) => a.startTime.localeCompare(b.startTime);
    for (const day of sectionDays.values()) {
      if (day.length === 1) singleDays++;
      concentration += day.reduce((n, c) => n + classMinutes(c), 0) ** 2;
      day.sort(byStart);
      for (let i = 1; i < day.length; i++) {
        if (day[i-1].endTime === day[i].startTime) {
          transfers += roomTransferCost(roomsByCode.get(day[i-1].room), roomsByCode.get(day[i].room));
        }
      }
    }
    for (const day of teacherDays.values()) {
      if (partTime.has(day[0].instructor)) partTimeDays++;
      let end = null, run = 0;
      for (const c of day.sort(byStart)) {
        if (end !== c.startTime) run = 0;
        const duration = classMinutes(c);
        longRuns += Math.min(duration, Math.max(0, run + duration - HEALTHY_RUN_MINUTES));
        run += duration;
        end = c.endTime;
      }
    }
    const balances = level === 'tertiary' ? sections.map(s =>
      collegeDayBalance(bySection.get(s.code) || [], prepared.weekly.get(s.code))) : [];
    let shiftOverflow = 0, splitPairs = 0;
    const [minHours] = ROOM_WEEK_TARGET_HOURS;
    let roomOver = 0, roomUnder = 0, roomsAtTarget = 0;
    // Include active rooms and overlapping bookings in every candidate's baseline.
    for (const {code: room} of activeRooms) {
      const minutes = usage.get(room) || 0;
      const booked = prepared.otherRooms.get(room) || 0;
      const total = booked + minutes;
      if (total >= minHours * 60 && total <= roomWeekMaxHours(room) * 60) roomsAtTarget++;
      // Only penalize excess added by this draft.
      roomOver += Math.max(0, minutes - Math.max(0, roomWeekMaxHours(room) * 60 - booked));
      roomUnder += Math.max(0, minHours * 60 - total);
    }
    if (level === 'tertiary') {
      const pairStart = new Map();
      for (const c of classes) {
        shiftOverflow += shiftOverflowMinutes(secByCode.get(c.section), timeToMinutes(c.startTime), timeToMinutes(c.endTime));
        const pKey = `${c.section}|${c.subjectCode}|${c.room}`;
        const prev = pairStart.get(pKey);
        if (prev && prev !== c.startTime) splitPairs++;
        else if (!prev) pairStart.set(pKey, c.startTime);
      }
    }
    const waits = level === 'tertiary' ? resourceGapStats(classes, 'instructor') : null;
    return {
      extremeWait: Math.max(120, waits?.maxGap || 0), hourWaits: waits?.over60 || 0, halfHourWaits: waits?.over30 || 0,
      incomplete: new Set(UNASSIGNED_CLASSES.map(u => u.section)).size, deficit, squaredShortfall, shiftOverflow, splitPairs,
      longest: gaps.reduce((max, g) => Math.max(max, g.to - g.from), 0),
      shortSections: balances.filter(b => b.shortCount).length,
      shortfall: balances.reduce((n, b) => n + b.shortfall, 0),
      unusedPairs: balances.reduce((n, b) => n + (b.unusedPairs || 0), 0),
      uneven: balances.filter(b => b.spread > 60).length,
      concentration,
      openingDays: openingDays.size, earlyStarts,
      saturday, singleDays, partTimeDays, longRuns, transfers, spareSeatMinutes, loadPressure,
      classes, packRooms, unassigned: UNASSIGNED_CLASSES,
      missing: UNASSIGNED_CLASSES.reduce((sum, item) => sum + item.minutes, 0),
      gapMinutes: gaps.reduce((sum, g) => sum + g.to - g.from, 0),
      overload: generatedLoadWarnings(classes, activeTerm.id).reduce((sum, row) => sum + row.assigned - row.limit, 0),
      ptUnits, idleFaculty, teacherGaps: waits?.minutes ?? resourceGapCost(classes, 'instructor'),
      roomGaps: resourceGapCost(classes, 'room'),
      roomOver, roomUnder, roomsAtTarget, rooms: usage.size, days: sectionDays.size, late: lateTimetableMinutes(classes, level)
    };
  };
  // Retention only resolves exact ties. Full regeneration may still move every unlocked meeting.
  const previous = new Map();
  if (!completionOnly && level === 'tertiary') for (const c of MASTER_SCHEDULE_DATA) {
    if (c.termId !== activeTerm.id || c.locked) continue;
    const key = JSON.stringify([c.section,c.subjectCode,c.day]);
    if (!previous.has(key)) previous.set(key, []);
    previous.get(key).push(c);
  }
  // Compare attendance and resource preferences only after feasibility and coverage.
  const compare = (a, b) => a.overload - b.overload || a.roomOver - b.roomOver
    || (level === 'shs' ? Number(!!a.gapMinutes) - Number(!!b.gapMinutes) : 0)
    || a.missing - b.missing || a.incomplete - b.incomplete
    || a.shiftOverflow - b.shiftOverflow
    || a.longest - b.longest || a.gapMinutes - b.gapMinutes
    || a.deficit - b.deficit || a.squaredShortfall - b.squaredShortfall
    || (level === 'tertiary' ? a.extremeWait - b.extremeWait || a.hourWaits - b.hourWaits : 0)
    || a.splitPairs - b.splitPairs || a.ptUnits - b.ptUnits
    || (level === 'tertiary' ? a.halfHourWaits - b.halfHourWaits || a.teacherGaps - b.teacherGaps : 0)
    || b.roomsAtTarget - a.roomsAtTarget || a.roomUnder - b.roomUnder
    || b.openingDays - a.openingDays
    || a.shortSections - b.shortSections || a.shortfall - b.shortfall
    || a.singleDays - b.singleDays || a.uneven - b.uneven || (level === 'shs' ? a.saturday - b.saturday : 0)
    || a.unusedPairs - b.unusedPairs || a.concentration - b.concentration
    || a.longRuns - b.longRuns || (level === 'shs' ? a.teacherGaps - b.teacherGaps : 0)
    || a.idleFaculty - b.idleFaculty || a.partTimeDays - b.partTimeDays
    || a.loadPressure - b.loadPressure || a.roomGaps - b.roomGaps
    || a.transfers - b.transfers || a.spareSeatMinutes - b.spareSeatMinutes
    || b.earlyStarts - a.earlyStarts
    || a.late - b.late || a.rooms - b.rooms || a.days - b.days || a.saturday - b.saturday
    || (previous.size ? retainedBookingScore(previous, b.classes) - retainedBookingScore(previous, a.classes) : 0);
  const seen = new Set();
  let repeats = 0, tries = 0;
  const runOnce = options => {
    // Repairs supply their own seed and still need a full score.
    const classes = generateSmartBaselineSchedules({ seed, prepared, ...options });
    if (options.seed) return measure(classes, options.packRooms);
    const key = bookingKey(classes);
    if (seen.has(key)) return null;
    seen.add(key);
    return measure(classes, options.packRooms);
  };
  if (completionOnly && generationWindows === COLLEGE_GENERATOR_WINDOWS) {
    // Treat a valid extended meeting from an earlier run as fixed without changing its lock.
    for (const c of seed) {
      if (shiftOverflowMinutes(secByCode.get(c.section), timeToMinutes(c.startTime), timeToMinutes(c.endTime))) {
        extendedSections.add(c.section);
      }
    }
  }
  let best = runOnce({ packRooms: true });
  tries++;
  const consider = run => {
    tries++;
    if (!run) { repeats++; return; }
    repeats = 0;
    if (compare(run, best) < 0) best = run;
  };
  function finish(repairs) {
    const kept = new Set(seed);
    const usedIds = new Set([...MASTER_SCHEDULE_DATA, ...seed].map(c => c.id));
    let nextId = 101;
    for (const cls of best.classes) {
      if (kept.has(cls)) continue;
      while (usedIds.has(`SCH-${nextId}`)) nextId++;
      cls.id = `SCH-${nextId++}`;
    }
    UNASSIGNED_CLASSES = best.unassigned;
    const verification = verifyGeneratedSchedule(best.classes, prepared.tasks, activeTerm.id);
    LAST_GENERATE_REPORT = { termId: activeTerm.id, tries, repairs, shortages: prepared.shortages || [], verification };
    return best.classes;
  }
  if (completionOnly) {
    // Each attempt starts from the original meetings. Never run a replacement or movement pass.
    for (let shuffle = 1; shuffle <= 4 && best.missing && !prepared.expired(); shuffle++) {
      if (shuffle === 3 && retryMissing && generationWindows === COLLEGE_GENERATOR_WINDOWS) {
        for (const item of best.unassigned) extendedSections.add(item.section);
      }
      consider(runOnce({ packRooms: shuffle % 2 === 0, shuffle, first: best.unassigned,
        prepared: { ...prepared, flexiblePairs: true } }));
    }
    return finish([]);
  }
  if (level === 'tertiary' || best.missing || best.gapMinutes || best.overload || best.roomOver) consider(runOnce({ packRooms: false }));
  const canRetry = () => repeats < MAX_REPEAT_TRIES && tries < GENERATE_MAX_TRIES && !prepared.expired();
  const tryCompact = () => tries < 4 && (best.singleDays || best.saturday || best.longRuns || best.transfers ||
    best.partTimeDays || best.spareSeatMinutes);
  const qualityMet = () => !tryCompact() && !best.missing && !best.gapMinutes && !best.overload && !best.roomOver
    && !best.shortfall && !best.uneven && !best.teacherGaps && !best.roomGaps;
  const needsRetry = () => !qualityMet() && (best.missing || best.gapMinutes || best.overload || best.roomOver || best.late || best.shortfall
    || tryCompact() || ((best.teacherGaps || best.roomGaps) && tries < 4)
    || (level === 'tertiary' && best.uneven && tries < 8));
  for (let shuffle = 1; canRetry() && needsRetry(); shuffle++) {
    consider(runOnce({ packRooms: true, shuffle, prepared: { ...prepared, compactDays: shuffle % 2 === 1 } }));
    if ((best.missing || best.gapMinutes) && canRetry()) consider(runOnce({ packRooms: false, shuffle }));
  }

  // Run the normal windows first. Only sections still missing hours can spill into the extended fringe
  // or fall back to differing paired start times when matching times cannot fit.
  const extendMissingSections = list => {
    let added = false;
    if (!retryMissing || generationWindows !== COLLEGE_GENERATOR_WINDOWS) return false;
    for (const { section } of list) {
      if (!extendedSections.has(section)) {
        extendedSections.add(section);
        added = true;
      }
    }
    return added;
  };
  if (retryMissing && generationWindows === COLLEGE_GENERATOR_WINDOWS && best.missing) {
    if (extendMissingSections(best.unassigned)) {
      consider(runOnce({ packRooms: true }));
      consider(runOnce({ packRooms: false, shuffle: 1 }));
    }
    if (best.missing) {
      extendMissingSections(best.unassigned);
      consider(runOnce({ packRooms: true, prepared: { ...prepared, flexiblePairs: true } }));
      consider(runOnce({ packRooms: false, shuffle: 2, prepared: { ...prepared, flexiblePairs: true } }));
    }
  }
  if (level === 'tertiary' && (best.missing || best.gapMinutes)) {
    const exhausted = generationBudget(prepared, labShortfall ? 900 : 480);
    const random = seededRandom(31);
    const scarce = new Set(prepared.tasks.filter(t => t.sole).map(t => t.sec.code));
    const draftPrepared = () => (best.missing || best.gapMinutes) ? { ...prepared, flexiblePairs: true } : prepared;
    if (best.missing) extendMissingSections(best.unassigned);
    if (extendedSections.size || best.unassigned.some(u => u.part === 'lab')) {
      const order = sections.slice().sort((a,b) => (labDemand.get(b) || 0) - (labDemand.get(a) || 0));
      const draft = compactCollegeDraft({ ...draftPrepared(), labsFirst: true }, seed, seededRandom(73),
        exhausted, order);
      if (draft) consider(measure(draft, false));
    }
    const critical = new Map();
    for (const task of prepared.tasks) {
      if (prepared.constrained.has(task.sole)) critical.set(task.sec, (critical.get(task.sec) || 0) + task.partMinutes);
    }
    const urgent = [...critical.keys()].sort((a, b) => critical.get(b) - critical.get(a));
    let prefix = null;
    if (urgent.length) {
      const shuffle = seededRandom(31);
      for (let i = 0; i < 3 && !prepared.expired(); i++) {
        const draft = compactCollegeDraft({ ...draftPrepared(), varyFirst: true }, seed, shuffle, exhausted, urgent);
        if (!draft) break;
        const candidate = measure(draft, true);
        if (!prefix || compare(candidate, prefix) < 0) prefix = candidate;
      }
    }
    for (let pass = 0; pass < (labShortfall ? 14 : 8) && !prepared.expired(); pass++) {
      if (best.missing) extendMissingSections(best.unassigned);
      const missingSecs = new Set(best.unassigned.map(u => u.section));
      const difficult = new Set(shsSectionGaps(best.classes).filter(g => !g.sectionBreak).map(g => g.section));
      const priority = sections.map(sec => ({ sec, rank: (missingSecs.has(sec.code) ? -4 : 0)
        + (difficult.has(sec.code) ? -2 : 0)
        + (pass % 2 === 1 ? (sec.shift === 'MIDSHIFT' ? -1 : 0) : (sec.shift === 'AM' ? 0 : 1)) + random() }))
        .sort((a, b) => a.rank - b.rank).map(x => x.sec);
      if (pass % 3 === 1) priority.sort((a, b) => Number(missingSecs.has(b.code)) - Number(missingSecs.has(a.code))
        || Number(scarce.has(b.code)) - Number(scarce.has(a.code)));
      const reserve = prefix && pass % 2 === 0;
      const basePrepared = draftPrepared();
      const draft = reserve
        ? compactCollegeDraft(basePrepared, prefix.classes, random, exhausted, priority.filter(sec => !critical.has(sec)))
        : compactCollegeDraft(basePrepared, seed, random, exhausted, pass % 3 ? priority : null);
      if (draft && reserve) UNASSIGNED_CLASSES = prefix.unassigned.concat(UNASSIGNED_CLASSES);
      if (!draft) break;
      const candidate = measure(draft, true);
      if (candidate.missing && candidate.missing <= best.missing + 720) {
        rebuildBottlenecks(candidate, basePrepared, seed, measure, compare, seededRandom(31 + pass), exhausted);
      }
      consider(candidate);
      // Once coverage and section gaps are settled, leave day balancing to its own pass.
      if (best.missing === labShortfall && !best.gapMinutes &&
          ((!best.uneven && !best.shortfall) || pass >= 2)) break;
    }
  }
  // Repairs reuse the same task definitions and fixed availability as the initial runs.
  const replan = (rest, first) => runOnce({ seed: rest, packRooms: best.packRooms, first: [first],
    prepared: (best.missing || best.gapMinutes) ? { ...prepared, flexiblePairs: true } : prepared });
  const repairs = best.missing && best.missing === labShortfall ? [] :
    repairUnplacedClasses(best, seed, activeTerm, replan, compare, generationBudget(prepared, 30));
  if (level === 'tertiary' && best.gapMinutes) {
    const exhausted = generationBudget(prepared, 220);
    const random = seededRandom(734);
    const affected = new Set(shsSectionGaps(best.classes).filter(g => !g.sectionBreak).map(g => g.section));
    for (const code of affected) {
      if (prepared.expired()) break;
      const section = sections.find(s => s.code === code);
      if (!section) continue;
      const fixed = best.classes.filter(c => c.section !== code || seed.includes(c));
      const tasks = prepared.tasks.filter(t => t.sec === section);
      const draft = compactCollegeDraft({ ...prepared, tasks, flexiblePairs: true }, fixed, random, exhausted, [section]);
      if (!draft) break;
      UNASSIGNED_CLASSES = best.unassigned.filter(u => u.section !== code).concat(UNASSIGNED_CLASSES);
      const candidate = measure(draft, true);
      if (!losesScheduledHours(candidate, best) && compare(candidate, best) < 0) Object.assign(best, candidate);
    }
  }
  if (best.gapMinutes) repairSectionGaps(best, seed, activeTerm, replan, compare, repairs, generationBudget(prepared, 32));
  if (prepared.expired()) return finish(repairs);
  if (level === 'tertiary') {
    if (best.missing) {
      rebuildBottlenecks(best, prepared, seed, measure, compare, seededRandom(31), generationBudget(prepared, 180));
    }
    // Rebuild one section at a time against the other sections' actual bookings.
    const exhausted = generationBudget(prepared, best.uneven || best.shortfall ? 240 : 150);
    const random = seededRandom(87);
    const fixed = new Set(seed);
    const balanceOf = sec => collegeDayBalance(best.classes.filter(c => c.section === sec.code), prepared.weekly.get(sec.code));
    const uneven = sections.map(sec => ({ sec, ...balanceOf(sec) }))
      .filter(s => s.shortfall || s.spread > 60)
      .sort((a, b) => b.shortfall - a.shortfall || b.spread - a.spread);
    let improved = 0;
    const acceptBalance = rows => {
      const candidate = measure(rows, true);
      if (candidate.openingDays < best.openingDays || candidate.gapMinutes > best.gapMinutes ||
          losesScheduledHours(candidate, best) || compare(candidate, best) >= 0) return;
      if (candidate.shortfall < best.shortfall || candidate.concentration < best.concentration) improved++;
      Object.assign(best, candidate);
    };
    // Try moving just one complete pair first, preserving its instructor.
    // Never detach a locked half or move a lecture into a lab slot.
    for (const { sec } of uneven) {
      for (const task of prepared.tasks.filter(t => t.sec === sec)) {
        if (exhausted()) break;
        const local = best.classes.filter(c => c.section === sec.code);
        const pair = local.filter(c => c.subjectCode === task.subj.code &&
          classPart(c, task.subj, sec.program) === task.part);
        if (pair.length !== 2 || pair.some(c => fixed.has(c) || c.locked || c.instructor !== pair[0].instructor)) continue;
        const teacher = FACULTY.find(f => f.name === pair[0].instructor);
        if (!teacher) continue;
        const dayLoad = day => local.reduce((n, c) => n + (c.day === day ? classMinutes(c) : 0), 0);
        const targets = COLLEGE_DAY_PAIRS.filter(days =>
          days.every((day, i) => dayLoad(day) + classMinutes(pair[i]) < dayLoad(pair[i].day)));
        if (!targets.length) continue;
        const rest = best.classes.filter(c => !pair.includes(c));
        const calendar = createPlacementCalendar(activeTerm.id, rest, prepared);
        const rooms = task.rooms.slice().sort((a, b) => Number(b.code === pair[0].room) - Number(a.code === pair[0].room));
        const search = collegePlacementSearch(sec, calendar, rooms, targets, pair.map(classMinutes), null);
        const placement = search([teacher], false);
        if (!placement) continue;
        const moved = placement.meetings.map((m, i) => ({ ...pair[i], day: m.day,
          startTime: m.start, endTime: m.end, room: placement.roomObj.code }));
        UNASSIGNED_CLASSES = best.unassigned;
        acceptBalance(rest.concat(moved));
      }
    }
    // A shorter pair can replace a longer one even when neither fits as an extra class.
    for (const { sec } of uneven) {
      if (exhausted() || balanceOf(sec).spread <= 60) continue;
      const local = best.classes.filter(c => c.section === sec.code);
      const pairs = prepared.tasks.filter(t => t.sec === sec).map(t => local.filter(c =>
        c.subjectCode === t.subj.code && classPart(c, t.subj, sec.program) === t.part))
        .filter(p => p.length === 2 && p.every(c => !fixed.has(c) && !c.locked &&
          c.room === p[0].room && c.instructor === p[0].instructor && classMinutes(c) === classMinutes(p[0]))
          && COLLEGE_DAY_PAIRS.some(days => days.every(day => p.some(c => c.day === day))));
      const load = day => local.reduce((n,c) => n + (c.day === day ? classMinutes(c) : 0), 0);
      const exchange = (pair, target, rest) => {
        const teacher = FACULTY.find(f => f.name === pair[0].instructor);
        const task = prepared.tasks.find(t => t.sec === sec && t.subj.code === pair[0].subjectCode &&
          t.part === classPart(pair[0], t.subj, sec.program));
        if (!teacher || !task) return null;
        const rooms = task.rooms.slice().sort((a,b) => Number(b.code === pair[0].room) - Number(a.code === pair[0].room));
        const calendar = createPlacementCalendar(activeTerm.id, rest, prepared);
        const find = collegePlacementSearch(sec, calendar, rooms, [target.map(c => c.day)],
          pair.map(classMinutes), null);
        const slot = find([teacher], false);
        return slot?.meetings.map((m,i) => ({ ...pair[i], room: slot.roomObj.code, day: m.day, startTime: m.start, endTime: m.end }));
      };
      const original = best.classes;
      for (const a of pairs) for (const b of pairs) {
        if (best.classes !== original || exhausted()) break;
        const diff = classMinutes(a[0]) - classMinutes(b[0]);
        if (diff <= 0 || diff >= load(a[0].day) - load(b[0].day)) continue;
        const rest = original.filter(c => !a.includes(c) && !b.includes(c));
        const first = exchange(a, b, rest);
        if (!first) continue;
        const second = exchange(b, a, rest.concat(first));
        if (!second) continue;
        UNASSIGNED_CLASSES = best.unassigned;
        acceptBalance(rest.concat(first, second));
      }
    }
    const retrySections = (order, longFirst = false) => {
      const codes = new Set(order.map(s => s.code));
      const tasks = prepared.tasks.filter(t => codes.has(t.sec.code));
      if (!tasks.length) return;
      const rest = best.classes.filter(c => !codes.has(c.section) || fixed.has(c) || c.locked);
      const rows = compactCollegeDraft({ ...prepared, tasks, balanceDays: true, longFirst }, rest, random, exhausted, order);
      if (!rows) return;
      UNASSIGNED_CLASSES = best.unassigned.filter(u => !codes.has(u.section)).concat(UNASSIGNED_CLASSES);
      acceptBalance(rows);
    };
    for (const { sec } of uneven) {
      if (exhausted()) break;
      for (let attempt = 0; attempt < 4 && !prepared.expired(); attempt++) {
        const balance = balanceOf(sec);
        if (!balance.shortfall && balance.spread <= 60) break;
        retrySections([sec]);
      }
    }
    // Release two sections' bookings together so a scarce teacher or lab
    // can change slots. The normal placement search rebuilds complete pairs.
    for (const { sec } of uneven) {
      if (exhausted()) break;
      const teachers = new Set(best.classes.filter(c => c.section === sec.code).map(c => c.instructor));
      for (const peer of sections) {
        const balance = balanceOf(sec);
        if (exhausted() || (!balance.shortfall && balance.spread <= 60)) break;
        if (peer === sec || !best.classes.some(c => c.section === peer.code && teachers.has(c.instructor))) continue;
        retrySections([sec, peer]);
      }
    }
    // Revisit only remaining uneven sections with long pairs first and reversed peer order.
    for (const { sec } of uneven) {
      if (exhausted()) break;
      if (balanceOf(sec).spread <= 60) continue;
      retrySections([sec], true);
      const teachers = new Set(best.classes.filter(c => c.section === sec.code).map(c => c.instructor));
      for (const peer of sections) {
        if (exhausted() || balanceOf(sec).spread <= 60) break;
        if (peer !== sec && best.classes.some(c => c.section === peer.code && teachers.has(c.instructor)))
          retrySections([peer, sec], true);
      }
    }
    if (improved) repairs.push('Improved daily distribution in ' + improved + ' passes.');
    if (prepared.expired()) return finish(repairs);

    // Compare room layouts on copies. Only room codes change, never the meeting times.
    // Prefer hitting the 48–60h target, closing lightly-used surplus rooms (0h = AC/lights off),
    // and keeping daily idle gaps low for continuous room operation.
    const roomMetrics = rows => {
      const totals = new Map(prepared.otherRooms);
      for (const c of rows) totals.set(c.room, (totals.get(c.room) || 0) + classMinutes(c));
      const vals = [...totals.values()];
      return {
        atTarget: vals.filter(n => n >= ROOM_WEEK_TARGET_HOURS[0] * 60).length,
        active: vals.filter(n => n > 0).length,
        idle: resourceGapCost(rows, 'room')
      };
    };
    let bestRooms = roomMetrics(best.classes);
    const original = best.classes;
    for (const order of [0, 1, -1]) {
      const trial = original.map(c => fixed.has(c) || c.locked ? c : { ...c });
      consolidateCollegeRooms(trial, prepared, fixed, activeTerm.id, order);
      const next = roomMetrics(trial);
      const betterTarget = next.atTarget > bestRooms.atTarget && next.idle <= bestRooms.idle + 120;
      const fewerActive = next.atTarget >= bestRooms.atTarget && next.active < bestRooms.active && next.idle <= bestRooms.idle + 120;
      const lessIdle = next.atTarget >= bestRooms.atTarget && next.active <= bestRooms.active && next.idle < bestRooms.idle;
      if (betterTarget || fewerActive || lessIdle) {
        bestRooms = next;
        best.classes = trial;
      }
    }
    // Later assignments can consume capacity that was free at the first attempt.
    if (best.unassigned.length) {
      const calendar = createPlacementCalendar(activeTerm.id, best.classes, prepared);
      for (const item of best.unassigned) {
        const task = prepared.tasks.find(t => t.sec.code === item.section && t.subj.code === item.subjectCode && t.part === item.part);
        if (!task || !task.rooms.length || collegeMeetingRule(task.subj, task.part, [])?.problem) continue;
        const units = componentLoadUnits(task.subj, activeTerm.id, task.part, item.minutes);
        const teachers = rankGenerationTeachers(task, best.classes, calendar, units);
        if (!teachers.teachersToTry.length && teachers.blocked.length) {
          item.reason = explainUnplacedTask(task, teachers, item.minutes, item.code);
        }
      }
    }
  }
  const protectedRows = new Set(seed);
  const copyMovable = () => best.classes.map(c => protectedRows.has(c) || c.locked ? c : {...c});
  const changedBookings = trial => trial.length !== best.classes.length || trial.some((row,i) => {
    const old = best.classes[i];
    return row !== old && (row.day !== old.day || row.startTime !== old.startTime || row.endTime !== old.endTime
      || row.room !== old.room || row.instructor !== old.instructor || row.section !== old.section || row.subjectCode !== old.subjectCode);
  });
  const initialDraft = level === 'tertiary' ? copyMovable() : null;
  const initialRepairCount = repairs.length;
  let balanced = rebalanceFacultyLoads(best.classes, protectedRows, prepared, activeTerm.id);
  // Always revisit PT assignments to top up PTFL up to 39 units / 4 preps, then spread remaining PT work.
  balanced += rebalanceFacultyLoads(best.classes, protectedRows, prepared, activeTerm.id, true);
  balanced += distributePartTimeLoads(best.classes, protectedRows, prepared, activeTerm.id);
  if (balanced) repairs.push('Rebalanced ' + balanced + ' subject groups across instructors.');
  compactResourceSchedules(best.classes, protectedRows, prepared, activeTerm.id);
  exchangeResourceGroups(best.classes, protectedRows, prepared);
  // Stop when another pass cannot reduce idle time without worsening either resource.
  for (let pass = 0; pass < 3; pass++) {
    const before = best.classes.map(c => [c.instructor, c.room]);
    const staff = resourceGapCost(best.classes, 'instructor');
    const rooms = resourceGapCost(best.classes, 'room');
    if (!staff && !rooms) break;
    compactResourceSchedules(best.classes, protectedRows, prepared, activeTerm.id);
    exchangeResourceGroups(best.classes, protectedRows, prepared);
    const nextStaff = resourceGapCost(best.classes, 'instructor');
    const nextRooms = resourceGapCost(best.classes, 'room');
    if (nextStaff > staff || (nextStaff === staff && nextRooms >= rooms) || (level === 'shs' && nextRooms > rooms)) {
      best.classes.forEach((c,i) => { [c.instructor, c.room] = before[i]; });
      break;
    }
  }
  const unified = unifySubjectTeachers(best.classes, protectedRows, prepared, activeTerm.id);
  if (unified) repairs.push('Matched lecture and lab teachers for ' + unified + ' section courses.');
  const firstClasses = allocateFirstClasses(best.classes, protectedRows, prepared, activeTerm.id);
  if (firstClasses) repairs.push('Assigned first classes to ' + firstClasses + ' instructors.');
  if (initialDraft && changedBookings(initialDraft)) {
    const prior = verifyGeneratedSchedule(initialDraft, prepared.tasks, activeTerm.id);
    const next = verifyGeneratedSchedule(best.classes, prepared.tasks, activeTerm.id);
    if (!prior.problem && !preservesScheduleQuality(prior, next)) {
      best.classes = initialDraft;
      repairs.length = initialRepairCount;
    }
  }
  // Finish placement before optimizing teacher waits, including any recovered meetings.
  if (level === 'tertiary' && best.unassigned.length) {
    function retrySection(code) {
      const missing = best.unassigned.filter(u => u.section === code);
      const outside = best.unassigned.filter(u => u.section !== code);
      const sectionTasks = prepared.tasks.filter(t => t.sec.code === code);
      const fixed = best.classes.filter(c => c.section !== code || c.locked || protectedRows.has(c));
      // First try additions only. Then give the missing component first choice
      // when rearranging this section's newly generated meetings.
      for (let attempt = 0; attempt < (retryMissing ? 7 : 1); attempt++) {
        if (prepared.expired() || (attempt && exhausted())) break;
        const trial = generateSmartBaselineSchedules({
          seed: attempt ? fixed : best.classes,
          first: missing,
          prepared: { ...prepared, tasks: sectionTasks, flexiblePairs: true },
          shuffle: attempt, packRooms: attempt % 2 === 0
        });
        const unassigned = outside.concat(UNASSIGNED_CLASSES);
        const minutes = unassigned.reduce((n,u) => n + u.minutes, 0);
        if (minutes >= best.unassigned.reduce((n,u) => n + u.minutes, 0) ||
            losesScheduledHours({ unassigned }, best)) continue;
        const checked = verifyGeneratedSchedule(trial, prepared.tasks, activeTerm.id);
        if (checked.problem || Math.abs(checked.missingHours * 60 - minutes) > 0.001) continue;
        best.classes = trial;
        best.unassigned = unassigned;
        best.missing = minutes;
        repairs.push('Recovered missing hours for ' + code + '.');
        if (!UNASSIGNED_CLASSES.length) return;
      }
      // If still missing, release one overlapping neighbor section alongside this section.
      if (!retryMissing || prepared.expired()) return;
      const missingNow = best.unassigned.filter(u => u.section === code);
      if (!missingNow.length) return;
      const targetRooms = new Set(missingNow.flatMap(u => {
        const t = sectionTasks.find(x => x.subj.code === u.subjectCode && x.part === u.part);
        return t ? t.rooms.map(r => r.code) : [];
      }));
      const neighbors = [...new Set(best.classes.filter(c => c.section !== code && !c.locked && !protectedRows.has(c)
        && targetRooms.has(c.room)).map(c => c.section))].slice(0, 4);
      for (const peer of neighbors) {
        if (exhausted()) break;
        const pairCodes = new Set([code, peer]);
        const pairTasks = prepared.tasks.filter(t => pairCodes.has(t.sec.code));
        const pairFixed = best.classes.filter(c => !pairCodes.has(c.section) || c.locked || protectedRows.has(c));
        const pairOutside = best.unassigned.filter(u => !pairCodes.has(u.section));
        const trial = generateSmartBaselineSchedules({
          seed: pairFixed,
          first: missingNow,
          prepared: { ...prepared, tasks: pairTasks, flexiblePairs: true },
          shuffle: 3, packRooms: false
        });
        const unassigned = pairOutside.concat(UNASSIGNED_CLASSES);
        const minutes = unassigned.reduce((n, u) => n + u.minutes, 0);
        if (minutes >= best.unassigned.reduce((n, u) => n + u.minutes, 0) ||
            losesScheduledHours({ unassigned }, best)) continue;
        const checked = verifyGeneratedSchedule(trial, prepared.tasks, activeTerm.id);
        if (checked.problem || Math.abs(checked.missingHours * 60 - minutes) > 0.001) continue;
        best.classes = trial;
        best.unassigned = unassigned;
        best.missing = minutes;
        repairs.push('Recovered missing hours for ' + code + ' with ' + peer + '.');
        if (!UNASSIGNED_CLASSES.some(u => u.section === code)) return;
      }
    }
    const exhausted = generationBudget(prepared, 48);
    for (const code of new Set(best.unassigned.map(u => u.section))) {
      if (retryMissing && generationWindows === COLLEGE_GENERATOR_WINDOWS) {
        extendedSections.add(code);
      }
      retrySection(code);
    }
  }
  if (level === 'tertiary' && !best.unassigned.length) {
    let moves = 0;
    let before = verifyGeneratedSchedule(best.classes, prepared.tasks, activeTerm.id);
    const copyDraft = copyMovable;
    function accept(trial, extra = 0) {
      if (!changedBookings(trial)) return;
      const covered = new Set(trial.map(c=>c.instructor));
      const after = verifyGeneratedSchedule(trial, prepared.tasks, activeTerm.id);
      const ptflImproved = after.ptflDeficit < before.ptflDeficit - 0.001 || after.ptflBelowMin < before.ptflBelowMin;
      const missingCovered = best.classes.some(c => {
        if (covered.has(c.instructor)) return false;
        if (!ptflImproved) return true;
        return facultyByName(c.instructor)?.status === 'Full-time';
      });
      if (missingCovered) return;
      if (!collegeDraftImproves(before,after)) return;
      best.classes = trial;
      before = after;
      moves += extra;
    }
    const initial = copyDraft();
    accept(initial, refineCollegeDays(initial, protectedRows, prepared, activeTerm.id));
    for (const polish of [false,true]) {
      const trial = copyDraft();
      exchangeResourceGroups(trial, protectedRows, prepared, polish);
      if (polish) accept(trial.map(c=>protectedRows.has(c)||c.locked ? c : {...c}));
      const extra = refineCollegeDays(trial, protectedRows, prepared, activeTerm.id, polish);
      accept(trial,extra);
    }
    const shifted = copyDraft();
    slidePairedDays(shifted, protectedRows, prepared);
    accept(shifted);
    for (const order of [-1,1,0]) {
      const trial = copyDraft();
      consolidateCollegeRooms(trial,prepared,protectedRows,activeTerm.id,order);
      if (trial.some((c,i)=>c.room!==best.classes[i].room)) accept(trial);
    }
    if (!before.problem && !before.unnecessarySectionGaps && !before.missingHours) {
      for (const mode of ['fixed','flexible','peak']) {
        if (prepared.expired()) return finish(repairs);
        const flexible=mode!=='fixed';
        if (mode==='flexible' && before.instructorGaps.maxGap<=120 && before.instructorGaps.over60<=12) continue;
        if (mode==='peak' && before.instructorGaps.maxGap<=120) continue;
        const trial = copyDraft();
        rebuildCollegeBlocks(trial,protectedRows,prepared,activeTerm.id,flexible,mode==='peak');
        function check(candidate) {
          if (!changedBookings(candidate)) return;
          const after = verifyGeneratedSchedule(candidate,prepared.tasks,activeTerm.id);
          if (flexible && after.roomsAtTarget < before.roomsAtTarget) {
            for (const order of [0,1,-1]) {
              const rooms=candidate.map(c=>protectedRows.has(c)||c.locked?c:{...c});
              consolidateCollegeRooms(rooms,prepared,protectedRows,activeTerm.id,order);
              const result=verifyGeneratedSchedule(rooms,prepared.tasks,activeTerm.id);
              if (finalGapImproves(before,result)) {
                best.classes=rooms;
                before=result;
                return;
              }
            }
          }
          if (!finalGapImproves(before,after)) return;
          best.classes = candidate;
          before = after;
        }
        check(trial);
        const exchanged=trial.map(c=>protectedRows.has(c)||c.locked ? c : {...c});
        exchangeResourceGroups(exchanged,protectedRows,prepared,true);
        check(exchanged);
      }
      // Retry load transfers after the day and room passes free up instructor slots.
      if (prepared.expired()) return finish(repairs);
      const staffed = copyDraft();
      const transfers = rebalanceFacultyLoads(staffed, protectedRows, prepared, activeTerm.id)
        + rebalanceFacultyLoads(staffed, protectedRows, prepared, activeTerm.id, true);
      if (transfers) accept(staffed, transfers);
      if (before.ptflBelowMin) {
        const swapped = copyDraft();
        shortenPeakWait(swapped, protectedRows, prepared, activeTerm.id, 120, true);
        accept(swapped);
      }
      for (const threshold of [120,60,30]) {
        if (prepared.expired()) return finish(repairs);
        if (before.instructorGaps.maxGap<=threshold) continue;
        const peak = copyDraft();
        shortenPeakWait(peak,protectedRows,prepared,activeTerm.id,threshold);
        if (!changedBookings(peak)) continue;
        const checked=verifyGeneratedSchedule(peak,prepared.tasks,activeTerm.id);
        if (finalGapImproves(before,checked)) { best.classes=peak; before=checked; }
      }
      // Staffing changes can make previously blocked time orders feasible.
      if (before.instructorGaps.maxGap>120) {
        const last=copyDraft();
        rebuildCollegeBlocks(last,protectedRows,prepared,activeTerm.id,true,true);
        let result=verifyGeneratedSchedule(last,prepared.tasks,activeTerm.id);
        if (result.roomsAtTarget<before.roomsAtTarget) {
          consolidateCollegeRooms(last,prepared,protectedRows,activeTerm.id);
          result=verifyGeneratedSchedule(last,prepared.tasks,activeTerm.id);
        }
        if (finalGapImproves(before,result)) { best.classes=last; before=result; }
      }
      // Retain the instructor assignments while compacting room bookings.
      const rooms=copyDraft();
      exchangeResourceGroups(rooms,protectedRows,prepared);
      rooms.forEach((c,i)=>{if (c!==best.classes[i]) c.instructor=best.classes[i].instructor;});
      const compact=verifyGeneratedSchedule(rooms,prepared.tasks,activeTerm.id);
      if (preservesScheduleQuality(before, compact) && !compact.missingHours && !compact.unnecessarySectionGaps &&
          compact.roomsAtTarget>=before.roomsAtTarget &&
          compact.roomGaps.over60<before.roomGaps.over60 &&
          compact.roomGaps.minutes<=before.roomGaps.minutes) best.classes=rooms;
      else accept(rooms);
    }
    if (moves) repairs.push('Adjusted ' + moves + ' subject groups for coverage and balance.');
  }
  const fitted = copyMovable();
  const fittedCount = improveRoomFit(fitted, protectedRows, prepared);
  if (fittedCount) {
    const checked = verifyGeneratedSchedule(fitted, prepared.tasks, activeTerm.id);
    if (!checked.problem && (level !== 'tertiary' ||
        preservesScheduleQuality(verifyGeneratedSchedule(best.classes, prepared.tasks, activeTerm.id), checked))) {
      best.classes = fitted;
      repairs.push('Improved room fit for ' + fittedCount + ' subject groups.');
    }
  }
  if (level === 'tertiary') {
    let before = verifyGeneratedSchedule(best.classes, prepared.tasks, activeTerm.id);
    if (!before.problem && (before.unnecessarySectionGaps || before.instructorGaps.over30)) {
      const trial = best.classes.map(c => protectedRows.has(c) || c.locked ? c : { ...c });
      const moves = improveCollegePairTimes(trial, protectedRows, prepared, activeTerm.id);
      if (moves) {
        const after = verifyGeneratedSchedule(trial, prepared.tasks, activeTerm.id);
        if (preservesScheduleQuality(before, after)) {
          best.classes = trial;
          repairs.push('Adjusted paired meeting times on ' + moves + ' section days.');
          before = after;
        }
      }
    }
    if (!before.problem && before.ptflBelowMin && before.ptUnits) {
      const transfers = improveCollegePairLoads(best.classes, protectedRows, prepared, activeTerm.id, before);
      if (transfers) {
        repairs.push('Reassigned ' + transfers + ' paired components to PTFL instructors.');
        before = verifyGeneratedSchedule(best.classes, prepared.tasks, activeTerm.id);
      }
    }
    if (!before.problem) {
      const merged = best.classes.map(c => protectedRows.has(c) || c.locked ? c : { ...c });
      const mergedCount = unifySubjectTeachers(merged, protectedRows, prepared, activeTerm.id);
      if (mergedCount) {
        const after = verifyGeneratedSchedule(merged, prepared.tasks, activeTerm.id);
        if (preservesScheduleQuality(before, after)) {
          best.classes = merged;
          before = after;
          repairs.push('Unified lecture and lab teachers for ' + mergedCount + ' section courses.');
        }
      }
      // Spread remaining PT overflow fairly so PT teachers receive classes without pulling from PTFL.
      const ptSpread = best.classes.map(c => protectedRows.has(c) || c.locked ? c : { ...c });
      const ptMoved = distributePartTimeLoads(ptSpread, protectedRows, prepared, activeTerm.id)
        + allocateFirstClasses(ptSpread, protectedRows, prepared, activeTerm.id);
      if (ptMoved) {
        const after = verifyGeneratedSchedule(ptSpread, prepared.tasks, activeTerm.id);
        if (preservesScheduleQuality(before, after)) {
          best.classes = ptSpread;
          before = after;
        }
      }
      // Final room consolidation to keep active rooms continuous and surplus rooms off.
      for (const order of [0, -1, 1]) {
        const packed = best.classes.map(c => protectedRows.has(c) || c.locked ? c : { ...c });
        consolidateCollegeRooms(packed, prepared, protectedRows, activeTerm.id, order);
        if (!packed.some((c, i) => c.room !== best.classes[i].room)) continue;
        const after = verifyGeneratedSchedule(packed, prepared.tasks, activeTerm.id);
        if (preservesScheduleQuality(before, after)
            && after.roomsAtTarget >= before.roomsAtTarget
            && ((after.activeRooms < before.activeRooms && after.roomGaps.minutes <= before.roomGaps.minutes + 120)
              || (after.activeRooms <= before.activeRooms && after.roomGaps.minutes < before.roomGaps.minutes))) {
          best.classes = packed;
          before = after;
        }
      }
    }
  }
  return finish(repairs);
}

// Reserve scarce faculty by placing single-instructor tasks first and ranking
// flexible assignments behind the instructor's remaining commitments.
function reserveScarceFaculty(prepared, seed, termId) {
  const initial = createPlacementCalendar(termId, seed, prepared);
  const demand = new Map();
  prepared.weekly = new Map();
  const requiredCodes = new Map();
  const possible = new Map();
  const pools = new Map();
  let availableUnits = 0;
  for (const task of prepared.tasks) {
    const { sec, subj, part, partMinutes } = task;
    prepared.weekly.set(sec.code, (prepared.weekly.get(sec.code) || 0) + partMinutes);
    delete task.pairedInstructor;
    delete task.sole;
    delete task.soleUnits;
    delete task.scarceTeachers;
    delete task.scarceShare;
    delete task.requiredCodes;
    const fixed = seed.filter(c => c.section === sec.code && c.subjectCode === subj.code
      && classPart(c, subj, sec.program) === part);
    const remaining = partMinutes - fixed.reduce((n, c) => n + classMinutes(c), 0);
    if (remaining <= 0) continue;
    const units = componentLoadUnits(subj, termId, part, remaining);
    const pair = task.sectionLevel === 'tertiary' && fixed.length ? collegeMeetingRule(subj, part, fixed) : null;
    task.pairedInstructor = pair?.instructor;
    const eligible = rankGenerationTeachers(task, seed, initial, units).teachersToTry;
    task.options = eligible.length;
    const full = eligible.filter(f => f.status === 'Full-time');
    if (full.length) availableUnits += units;
    // Count each component once for instructors sharing exactly the same eligible work.
    const key = JSON.stringify(full.map(f => f.name).sort());
    if (!pools.has(key)) pools.set(key, { full, units: 0, areas: new Set() });
    const pool = pools.get(key);
    pool.units += units;
    pool.areas.add(subjectArea(subj.code) || subj.code);
    for (const f of eligible) possible.set(f.name, (possible.get(f.name) || 0) + units);
    if (eligible.length === 1) {
      const name = eligible[0].name;
      task.sole = name;
      task.soleUnits = units;
      demand.set(name, (demand.get(name) || 0) + units);
      if (!requiredCodes.has(name)) requiredCodes.set(name, new Set());
      requiredCodes.get(name).add(subjectPrepKey(subj.code, subj.name));
    } else if (eligible.length >= 2 && eligible.length <= 3) {
      task.scarceTeachers = eligible.map(f => f.name);
      task.scarceShare = units / eligible.length;
    }
  }
  prepared.shortages = [];
  const level = termSchoolLevel(termId);
  let needed = 0;
  const needs = new Map();
  for (const f of includedFacultyForTerm(termId, level)) {
    if (facultySetupIssues(f).length || f.status !== 'Full-time') continue;
    const need = Math.max(0, facultyMinUnits(f, level) - (initial.loadUnits.get(f.name) || 0) - initial.otherUnits(f.name));
    needs.set(f.name, need);
    needed += need;
    const supply = possible.get(f.name) || 0;
    if (need > supply + 0.001) prepared.shortages.push(f.name + ' needs ' + formatUnits(need)
      + ' more units to reach the minimum. Only ' + formatUnits(supply) + ' teaching units are available.');
  }
  if (needed > availableUnits + 0.001) prepared.shortages.unshift('PTFL minimums require ' + formatUnits(needed)
    + ' more units. Only ' + formatUnits(availableUnits) + ' remaining units can go to PTFL instructors.');
  for (const {full, units, areas} of pools.values()) {
    if (full.length < 2 || full.some(f => possible.get(f.name) !== units)) continue;
    const total = full.reduce((n,f) => n + (needs.get(f.name) || 0), 0);
    if (total > units + 0.001) prepared.shortages.push([...areas].join(', ') + ' has ' + formatUnits(units)
      + ' eligible units for ' + full.length + ' PTFL instructors who need ' + formatUnits(total)
      + ' more units in total. Shortfall of ' + formatUnits(total - units) + ' units.');
  }
  prepared.possible = possible;
  prepared.constrained = new Set();
  for (const task of prepared.tasks) {
    task.requiredCodes = requiredCodes;
    task.possible = possible;
  }
  for (const [name, units] of demand) {
    const faculty = FACULTY.find(f => f.name === name);
    const booked = initial.loadUnits.get(name) || 0;
    const other = initial.otherUnits(name);
    const capacity = Math.max(0, facultyMaxUnits(faculty) - booked - other);
    const preparations = new Set([...(initial.preparations.get(name) || []), ...requiredCodes.get(name)]);
    if (faculty.status === 'Full-time' && preparations.size > 4) {
      prepared.constrained.add(name);
      prepared.shortages.push(name + ' would need ' + preparations.size + ' different courses including existing classes. The limit is 4.');
    }
    if (units > capacity + 0.001) {
      prepared.constrained.add(name);
      prepared.shortages.push(name + ' is the only eligible instructor for ' + formatUnits(units)
        + ' units but has ' + formatUnits(capacity) + ' available. Review qualifications, assigned teachers and overlapping preparations.');
    }
  }
}

// A run starts with locked or retained meetings. Each new placement updates
// the calendar before the next subject is considered.
function generateSmartBaselineSchedules({ seed = [], packRooms = true, shuffle = 0, first = [], prepared = null } = {}) {
  UNASSIGNED_CLASSES = [];
  const schedules = [...seed];
  const { activeTerm } = getActiveAcademicContext();
  const sections = prepared?.sections || includedSectionsForTerm(activeTerm.id);
  const calendar = createPlacementCalendar(activeTerm.id, seed, prepared);
  const tasks = prepared?.tasks || buildSchedulingTasks(activeTerm.id, sections);
  const random = shuffle ? seededRandom(shuffle) : null;
  const pending = new Map();
  const seedBySection = classesBySection(seed);
  const priority = new Set(first.map(f => JSON.stringify([f.section, f.subjectCode, f.part])));
  for (const task of tasks) {
    if (task.sole) pending.set(task.sole, (pending.get(task.sole) || 0) + task.soleUnits);
    else if (task.scarceTeachers) {
      for (const name of task.scarceTeachers) pending.set(name, (pending.get(name) || 0) + task.scarceShare);
    }
  }
  const localCollege = generationWindows === COLLEGE_GENERATOR_WINDOWS;
  const courseDemand = new Map();
  for (const task of tasks) {
    const code = (task.subj.code || '').trim().toUpperCase();
    courseDemand.set(code, (courseDemand.get(code) || 0) + componentLoadUnits(task.subj, activeTerm.id, task.part, task.partMinutes));
  }
  const ordered = tasks.map((task, index) => {
    const code = (task.subj.code || '').trim().toUpperCase();
    return {
      heavy: localCollege && prepared?.weekly?.get(task.sec.code) > NORMAL_COLLEGE_WEEK ? 0 : 1,
      lab: localCollege && task.part === 'lab' && task.partMinutes >= 180 ? 0 : 1,
      sole: task.options <= 1 ? 0 : 1,
      demand: courseDemand.get(code) || 0,
      code,
      task, tie: random ? random() : index,
      priority: priority.has(JSON.stringify([task.sec.code, task.subj.code, task.part])) ? 0 : 1
    };
  }).sort((a, b) => a.heavy - b.heavy || a.priority - b.priority || a.sole - b.sole || a.lab - b.lab
    || (localCollege && !random ? b.demand - a.demand || a.code.localeCompare(b.code) : 0)
    || a.task.options - b.task.options || a.task.rank - b.task.rank
    || a.task.rooms.length - b.task.rooms.length || a.tie - b.tie);
  const roomsForTask = planGenerationRooms(activeTerm.id, sections, tasks, calendar, packRooms);
  let nextId = 101;

  for (const { task } of ordered) {
    const { sec, subj, part, partMinutes } = task;
    const kept = (seedBySection.get(sec.code) || []).filter(c => String(c.subjectCode || '').toUpperCase() === String(subj.code || '').toUpperCase()
      && classPart(c, subj, sec.program) === part);
    if (task.sole) pending.set(task.sole, Math.max(0, (pending.get(task.sole) || 0) - task.soleUnits));
    else if (task.scarceTeachers) {
      for (const name of task.scarceTeachers) pending.set(name, Math.max(0, (pending.get(name) || 0) - task.scarceShare));
    }
    const remaining = partMinutes - kept.reduce((sum, c) => sum + classMinutes(c), 0);
    if (remaining <= 0) continue;

    const isCollege = task.sectionLevel !== 'shs';
    const pair = isCollege ? collegeMeetingRule(subj, part, kept) : null;
    if (pair?.problem) {
      UNASSIGNED_CLASSES.push({ section: sec.code, code: subjectPartLabel(subj, part), reason: pair.problem,
        subjectCode: subj.code, part, minutes: remaining });
      continue;
    }
    const partUnits = componentLoadUnits(subj, activeTerm.id, part, remaining);
    const placementTask = pair?.instructor ? { ...task, pairedInstructor: pair.instructor } : task;
    const teachers = rankGenerationTeachers(placementTask, schedules, calendar, partUnits, pending);
    const rooms = roomsForTask(task, remaining);
    const lengths = pair?.lengths || (isCollege ? splitIntoPairMeetings(remaining) : splitIntoMeetings(remaining));
    const alternate = !packRooms || shuffle > 0;
    const days = pair?.days || generationDayPlans(task, lengths.length, shuffle, alternate);
    const targetPrep = subjectPrepKey(subj.code, subj.name);
    const search = isCollege
      ? collegePlacementSearch(sec, calendar, rooms, days, lengths, pair?.start, pair?.room, false, targetPrep)
      : shsPlacementSearch(sec, calendar, rooms, days, lengths, kept, alternate);
    let placement = tryTeacherLoads(teachers, search, rooms.length);
    // Exhaust matching times first. Only expand the search for a missing component
    // or the partner of a retained meeting, never for a single-hour course.
    if (!placement && isCollege && rooms.length && teachers.teachersToTry.length &&
        (pair?.instructor || (prepared?.flexiblePairs && lengths.length === 2))) {
      const flexible = collegePlacementSearch(sec, calendar, rooms, days, lengths, pair?.start, pair?.room, true, targetPrep);
      placement = tryTeacherLoads(teachers, flexible, rooms.length);
    }
    if (!placement) {
      const code = subjectPartLabel(subj, part);
      const maxH = roomWeekMaxHours();
      const reason = !rooms.length && task.rooms.length
        ? 'No suitable room can fit these hours within the ' + maxH + '-hour weekly maximum.'
        : explainUnplacedTask(task, teachers, remaining, code);
      UNASSIGNED_CLASSES.push({ section: sec.code, code, reason, subjectCode: subj.code, part, minutes: remaining });
      continue;
    }

    const { meetings, roomObj, teacherObj } = placement;
    meetings.forEach((meeting, i) => {
      const units = componentLoadUnits(subj, activeTerm.id, part, lengths[i]);
      const placedClass = {
        id: 'SCH-' + nextId++, termId: activeTerm.id,
        section: sec.code, program: sec.program, year: String(sec.year),
        subjectCode: subj.code, subjectTitle: subj.name, type: subj.type, units,
        room: roomObj.code, instructor: teacherObj.name,
        day: meeting.day, startTime: meeting.start, endTime: meeting.end
      };
      schedules.push(placedClass);
      calendar.track(placedClass, units, true);
    });
  }
  return schedules;
}

// The calendar is local to a single attempt. Classes in concurrent terms
// occupy teachers and rooms, but do not consume this term's section slots.
function createPlacementCalendar(termId, seed, prepared = null) {
  const otherTermClasses = prepared?.alongside || concurrentClasses(termId);
  const otherTermUnits = prepared?.otherLoad || new Map();
  function otherUnits(name) {
    if (!otherTermUnits.has(name)) otherTermUnits.set(name, concurrentLoadUnits(name, termId));
    return otherTermUnits.get(name);
  }
  const college = termSchoolLevel(termId) === 'tertiary';
  const preparations = new Map();
  const overlappingLoads = otherTermUnits;
  const busy = new Map();
  const busyKey = (kind, day, key) => `${kind}|${day}|${key}`;
  const addBusy = (kind, day, key, start, end, detail, resource) => {
    const k = busyKey(kind, day, key);
    if (!busy.has(k)) busy.set(k, []);
    busy.get(k).push([start, end, detail, resource]);
  };
  const isBusy = (kind, day, key, start, end) => (busy.get(busyKey(kind, day, key)) || []).some(([s, e]) => start < e && end > s);
  const loadUnits = new Map();
  const roomMinutes = new Map(prepared?.otherRooms ?? concurrentRoomMinutes(otherTermClasses));
  const sectionRoomUses = new Map();
  const teacherDayMinutes = new Map();
  function track(c, units, ownTerm) {
    const start = timeToMinutes(c.startTime);
    const end = timeToMinutes(c.endTime);
    addBusy('room', c.day, c.room, start, end);
    const shift = prepared?.shifts?.get((c.termId || termId)+'|'+c.section);
    addBusy('teacher', c.day, c.instructor, start, end, c.termId || termId, shift);
    const dayKey = `${c.termId || termId}|${c.instructor}|${c.day}`;
    teacherDayMinutes.set(dayKey, (teacherDayMinutes.get(dayKey) || 0) + end - start);
    if (c.instructor) {
      if (!preparations.has(c.instructor)) preparations.set(c.instructor, new Set());
      if (c.subjectCode) preparations.get(c.instructor).add(subjectPrepKey(c.subjectCode, c.subjectTitle));
      if (!ownTerm) otherUnits(c.instructor);
    }
    if (!ownTerm) return;
    roomMinutes.set(c.room, (roomMinutes.get(c.room) || 0) + end - start);
    addBusy('section', c.day, c.section, start, end, c.instructor, c.room);
    loadUnits.set(c.instructor, (loadUnits.get(c.instructor) || 0) + units);
    sectionRoomUses.set(`${c.section}|${c.room}`, (sectionRoomUses.get(`${c.section}|${c.room}`) || 0) + 1);
  }
  seed.forEach(c => track(c, classUnits(c), true));
  otherTermClasses.forEach(c => track(c, 0, false));

  const alongsideTermIds = concurrentTermIds(termId);
  function healthyTeacherDay(teacherName, day, start, end) {
    const minutesIn = id => teacherDayMinutes.get(`${id}|${teacherName}|${day}`) || 0;
    const otherTerms = Math.max(0, ...alongsideTermIds.map(minutesIn));
    return isHealthyTeacherDay(busy.get(busyKey('teacher', day, teacherName)) || [], start, end, minutesIn(termId) + otherTerms);
  }
  function requiredPause(section, meeting) {
    const { before, after } = meeting.pause;
    const blocks = sectionBlocks(section, meeting.day);
    if (before && needsSectionPause(blocks, before[1], meeting.to - meeting.from)) return true;
    return after
      && needsSectionPause([...blocks, [meeting.from, meeting.to]], meeting.to, after[1] - after[0]);
  }

  const sectionBlocks = (section, day) => busy.get(busyKey('section', day, section)) || [];

  // Only availability is fixed. Recheck clashes and breaks as the timetable fills.
  const availability = prepared?.availability || new Map();
  function canTeach(teacher, meeting, room, section, healthyOnly) {
    const { day, start, end, from, to } = meeting;
    if (isBusy('room', day, room, from, to) || isBusy('teacher', day, teacher.name, from, to)
      || isBusy('section', day, section, from, to)) return false;

    const key = teacher.name + '|' + day + '|' + from + '|' + to;
    if (!availability.has(key)) availability.set(key, !facultyAvailabilityProblem(teacher.name, day, start, end));
    return availability.get(key) && sectionGetsBreakIn(sectionBlocks(section, day), from, to)
      && instructorRunFits(busy.get(busyKey('teacher', day, teacher.name)) || [], from, to, termId)
      && (!healthyOnly || healthyTeacherDay(teacher.name, day, from, to));
  }

  // Only compare compatible rooms and eligible teachers. A new booking can
  // close an existing gap, extend a day, or start a separate attendance day.
  function waitChange(kind, key, m, newDayCost, shift = null) {
    const list = busy.get(busyKey(kind, m.day, key));
    if (!list?.length) return newDayCost;
    let left = Infinity, right = Infinity;
    let sameShift = !shift;
    for (const [s, e, , existingShift] of list) {
      if (existingShift === shift) sameShift = true;
      if (e <= m.from) left = Math.min(left, m.from - e);
      if (s >= m.to) right = Math.min(right, s - m.to);
    }
    if (Number.isFinite(left) && Number.isFinite(right)) return -(m.to - m.from);
    const wait = Math.min(left, right);
    // Prefer the same shift for long waits without penalizing a normal lunch break.
    return wait + (!sameShift && wait > 120 ? 5 : 0);
  }
  let byRoom;
  function roomCost(sec, room, meetings) {
    byRoom ??= new Map(ROOMS.map(r => [r.code, r]));
    let cost = 0;
    for (const m of meetings) {
      cost += waitChange('room', room.code, m, 30);
      cost += Math.max(0, room.cap - (sec.studentCount || room.cap)) * (m.to - m.from) / 60;
      for (const [s, e, , code] of sectionBlocks(sec.code, m.day)) {
        if (e === m.from || s === m.to) cost += 30 * roomTransferCost(byRoom.get(code), room);
      }
    }
    return cost;
  }
  function teacherCost(teacher, meetings, targetPrep = null, shift = null) {
    const used = (loadUnits.get(teacher.name) || 0) + otherUnits(teacher.name);
    let cost = 60 * used / Math.max(1, facultyMaxUnits(teacher));
    if (teacher.status === 'Full-time') {
      const shortfall = Math.max(0, facultyMinUnits(teacher, college ? 'tertiary' : 'shs') - used);
      cost -= shortfall * 3;
      if (targetPrep) {
        const codes = preparations.get(teacher.name);
        if (codes?.size && !codes.has(targetPrep)) cost += codes.size >= 3 ? 180 : 90;
      }
    }
    for (const m of meetings) {
      const wait = waitChange('teacher', teacher.name, m, teacher.status === 'Part-time' ? 60 : 0, shift);
      cost += wait > 60 ? wait + (wait - 60) * 3 : wait;
      if (!healthyTeacherDay(teacher.name, m.day, m.from, m.to)) cost += 180;
    }
    return cost;
  }
  const compactDays = prepared?.compactDays;
  const weekly = prepared?.weekly;
  return { track, preparations, overlappingLoads, isBusy, canTeach, requiredPause, sectionBlocks, loadUnits, otherUnits,
    roomMinutes, sectionRoomUses, roomCost, teacherCost, healthyTeacherDay, compactDays, weekly };
}

function roomTransferCost(a, b) {
  if (!a || !b || a.code === b.code) return 0;
  const floors = Math.abs(parseInt(a.floor, 10) - parseInt(b.floor, 10));
  return 1 + (Number.isFinite(floors) ? floors : 0);
}

function hasLimitedTeachingHours(teacher) {
  return teacher.status === 'Part-time' && teacher.availableDays?.length > 0 && teacher.availableShifts?.length > 0;
}

function suitableGenerationRooms(sec, subj, part) {
  const pool = includedRoomsForTerm(sec.termId);
  let rooms;
  if (part === 'lab') {
    rooms = pool.filter(r => isLabRoomFor(r, sec.program, subj));
  } else if (subj.type === 'pe') {
    rooms = pool.filter(r => r.code === 'LR-103' || r.type === 'Lecture');
  } else {
    rooms = pool.filter(r => r.type === 'Lecture' && r.cap >= sec.studentCount);
  }
  return rooms.filter(r => !roomFitProblem(r, subj, sec));
}

// Resolve static choices once. Preserve the original section order for ties
// and for rotating College meeting days between sections.
function buildSchedulingTasks(termId, sections) {
  const tasks = [];
  const byCode = new Map();
  sections.forEach((sec, sectionIndex) => {
    const subjects = CURRICULUM_SUBJECTS.filter(s => s.isIncluded !== false && s.termId === termId
      && s.program === sec.program && Number(s.year) === Number(sec.year));
    subjects.forEach((subj, subjIdx) => {
      const code = (subj.code || '').toUpperCase();
      if (!byCode.has(code)) {
        const qualified = includedFacultyForTerm(termId).filter(f => !facultySetupIssues(f).length && isFacultyQualified(f, code));
        const partTimers = qualified.filter(f => f.status === 'Part-time');
        const rank = partTimers.some(hasLimitedTeachingHours) ? 0 : partTimers.length ? 1 : 2;
        byCode.set(code, { qualified, rank });
      }
      const { qualified, rank } = byCode.get(code);
      for (const { part, minutes } of subjectParts(subj)) {
        const rooms = suitableGenerationRooms(sec, subj, part);
        tasks.push({
          options: sectionChosenTeacher(sec, code) ? 1 : qualified.filter(f => facultyTeachesLevel(f, termSchoolLevel(sec.termId))).length,
          sec, subj, subjIdx, sectionIndex, sectionLevel: termSchoolLevel(sec.termId),
          part, partMinutes: minutes, qualified, rank, rooms,
          roomGroup: rooms.map(r => r.code).sort().join('|')
        });
      }
    });
  });
  return tasks;
}

// Reserve enough rooms for College demand, and fall back to other suitable
// rooms only after searching the preferred rooms.
function planGenerationRooms(termId, sectionsToSchedule, workItems, calendar, packRooms) {
  const { roomMinutes, sectionRoomUses } = calendar;
  const budgetRooms = {};
  if (termSchoolLevel(termId) === 'tertiary') {
    const groupNeed = {};
    for (const { roomGroup, rooms, partMinutes } of workItems) {
      const group = groupNeed[roomGroup] ??= { rooms, minutes: 0 };
      group.minutes += partMinutes;
    }
    Object.entries(groupNeed).forEach(([key, { rooms, minutes }]) => {
      const count = Math.max(1, Math.ceil(minutes / (ROOM_WEEK_TARGET_HOURS[0] * 60)));
      const order = rooms.slice().sort((a, b) => (roomMinutes.get(b.code) || 0) - (roomMinutes.get(a.code) || 0)
        || a.code.localeCompare(b.code, undefined, { numeric: true }));
      // Compare the compact plan against a plan using every suitable room.
      budgetRooms[key] = new Set((packRooms ? order.slice(0, count) : rooms).map(r => r.code));
    });
  }

  const sectionNeed = {};
  workItems.forEach(({ sec, part, partMinutes }) => {
    const need = sectionNeed[sec.code] ??= { lec: 0, lab: 0 };
    need[part === 'lab' ? 'lab' : 'lec'] += partMinutes;
  });

  const autoHomeRooms = {};
  function homeRoomFor(sec, candidateRooms, part, balance = false) {
    const chosen = candidateRooms.find(r => r.code === sec.homeRoom);
    if (chosen) return chosen;
    const mine = autoHomeRooms[sec.code] ??= {};
    for (const type of new Set(candidateRooms.map(r => r.type))) {
      const earlier = candidateRooms.find(r => r.code === mine[type]);
      if (earlier) return earlier;
    }
    const kind = part === 'lab' ? 'lab' : 'lec';
    const usedBySection = code => sectionRoomUses.get(`${sec.code}|${code}`) || 0;
    const homeSections = code => sectionsToSchedule.filter(s => s.code !== sec.code
      && (s.homeRoom === code || Object.values(autoHomeRooms[s.code] || {}).includes(code)));
    const shiftHours = section => {
      const [from, to] = generationWindow(section.shift || 'AM', section.code);
      return [from, Math.min(to, LAST_GENERATED_MINUTE)];
    };
    const [myFrom, myTo] = shiftHours(sec);
    const weekDays = termSchoolLevel(sec.termId) === 'shs' ? 5 : 6;
    const usableMinutes = 0.85 * (myTo - myFrom) * weekDays;
    const myNeed = (sectionNeed[sec.code] || {})[kind] || 0;
    const neededByOthers = code => homeSections(code).reduce((sum, s) => {
      const [from, to] = shiftHours(s);
      const overlap = Math.max(0, Math.min(to, myTo) - Math.max(from, myFrom));
      return sum + ((sectionNeed[s.code] || {})[kind] || 0) * overlap / Math.max(1, to - from);
    }, 0);
    const spare = code => usableMinutes - neededByOthers(code) - myNeed;
    function compareRooms(a, b) {
      const reuse = usedBySection(b.code) - usedBySection(a.code);
      if (reuse) return reuse;
      if (!packRooms) return homeSections(a.code).length - homeSections(b.code).length
        || (roomMinutes.get(a.code) || 0) - (roomMinutes.get(b.code) || 0);
      if (balance) return a.cap - b.cap || spare(b.code) - spare(a.code);
      const left = spare(a.code), right = spare(b.code);
      return (right >= 0) - (left >= 0) || a.cap - b.cap || (left >= 0 ? left - right : right - left);
    }
    const pick = candidateRooms.slice().sort(compareRooms)[0];
    if (pick) mine[pick.type] = pick.code;
    return pick || null;
  }

  return function roomsForTask({ sec, rooms: candidateRooms, part, roomGroup }, remaining) {
    const budget = budgetRooms[roomGroup];
    const inBudget = budget ? candidateRooms.filter(r => budget.has(r.code)) : candidateRooms;
    const homeRoom = budget && !packRooms
      ? candidateRooms.find(r => r.code === sec.homeRoom)
      : homeRoomFor(sec, inBudget, part, !!budget);
    const busiestFirst = rooms => packRooms
      ? rooms.slice().sort((a, b) => a.cap - b.cap || (roomMinutes.get(b.code) || 0) - (roomMinutes.get(a.code) || 0))
      : rooms;
    const leastUsedFirst = rooms => rooms.slice().sort((a, b) =>
      (roomMinutes.get(a.code) || 0) - (roomMinutes.get(b.code) || 0) || a.cap - b.cap);
    const budgetOrder = budget ? leastUsedFirst : busiestFirst;
    const ordered = budgetOrder(inBudget);
    const extras = busiestFirst(candidateRooms.filter(r => budget && !budget.has(r.code)));
    const preferred = homeRoom ? [homeRoom, ...ordered.filter(r => r !== homeRoom)] : ordered;
    // Include concurrent bookings when checking the entire meeting group.
    const used = room => roomMinutes.get(room.code) || 0;
    const fits = room => used(room) + remaining <= roomWeekMaxHours(room) * 60;
    const within = preferred.filter(fits);
    const reserve = extras.filter(fits);
    const groups = [];
    if (within.length || reserve.length) {
      const lists = [];
      if (homeRoom && within[0] === homeRoom) lists.push([within.shift()]);
      if (within.length) lists.push(within);
      if (reserve.length) lists.push(reserve);
      groups.push(lists);
    }
    return groups;
  };
}

function rankGenerationTeachers(task, schedules, calendar, partUnits, pending = null) {
  const { sec, subj, sectionLevel, qualified } = task;
  const { loadUnits, otherUnits } = calendar;
  const targetSubjCode = (subj.code || '').toUpperCase();
  const targetPrep = subjectPrepKey(subj.code, subj.name);
  const candidateTeachers = qualified.filter(f => facultyTeachesLevel(f, sectionLevel));
  const usedUnits = t => (loadUnits.get(t.name) || 0) + otherUnits(t.name);
  const statusRank = t => t.status === 'Full-time' ? 0 : hasLimitedTeachingHours(t) ? 1 : 2;
  const belowMinimum = t => usedUnits(t) < facultyMinUnits(t, sectionLevel);
  const loadBand = t => Math.floor(usedUnits(t) / 3);
  const otherPartTeacher = (schedules.find(c => c.section === sec.code && String(c.subjectCode || '').toUpperCase() === targetSubjCode) || {}).instructor;
  const keepsTeacher = t => t.name === otherPartTeacher ? 0 : 1;
  const chosenTeacher = sectionChosenTeacher(sec, targetSubjCode);
  const usesChoice = !!chosenTeacher && candidateTeachers.includes(chosenTeacher);
  const overloadOf = t => usedUnits(t) + partUnits - facultyMaxUnits(t);
  const pool = (usesChoice ? [chosenTeacher] : sec.subjectTeachers?.[targetSubjCode] ? [] : candidateTeachers)
    .filter(t => !task.pairedInstructor || t.name === task.pairedInstructor);
  const college = sectionLevel === 'tertiary';
  const teachersToTry = pool.filter(t => {
    if (overloadOf(t) > 0.001) return false;
    if (t.status !== 'Full-time') return true;
    const codes = calendar.preparations.get(t.name);
    const total = (loadUnits.get(t.name) || 0) + (calendar.overlappingLoads.get(t.name) || 0);
    return total + partUnits <= 39.001 && (!codes || codes.size < 4 || codes.has(targetPrep));
  });
  const reserved = t => Math.max(0, (pending?.get(t.name) || 0) + overloadOf(t)
    + (t.status === 'Full-time' ? Math.max(0, (calendar.overlappingLoads.get(t.name) || 0) - otherUnits(t.name)) : 0));
  const newPrep = t => t.status === 'Full-time' && !calendar.preparations.get(t.name)?.has(targetPrep) ? 1 : 0;
  const crowdsOutCourse = t => {
    const required = task.requiredCodes?.get(t.name);
    if (!required || !newPrep(t) || required.has(targetPrep)) return 0;
    return Number(new Set([...required, ...(calendar.preparations.get(t.name) || [])]).size >= 4);
  };
  const supplyOf = t => task.possible?.get(t.name) ?? Infinity;
  const zeroPt = t => t.status === 'Part-time' && usedUnits(t) < 0.001 ? 0 : 1;
  const prepReuse = t => t.status === 'Full-time' && !newPrep(t) ? 0 : 1;
  teachersToTry.sort((a, b) => crowdsOutCourse(a) - crowdsOutCourse(b) || reserved(a) - reserved(b) || keepsTeacher(a) - keepsTeacher(b)
    || (college ? prepReuse(a) - prepReuse(b) : 0)
    || (college ? Number(belowMinimum(b)) - Number(belowMinimum(a)) : 0)
    || (college && a.status === 'Full-time' && b.status === 'Full-time' && belowMinimum(a) && belowMinimum(b)
      ? loadBand(a) - loadBand(b) || supplyOf(a) - supplyOf(b) : 0)
    || newPrep(a) - newPrep(b) || Number(belowMinimum(b)) - Number(belowMinimum(a))
    || statusRank(a) - statusRank(b)
    || (a.status === 'Part-time' && b.status === 'Part-time' ? zeroPt(a) - zeroPt(b) || usedUnits(a) - usedUnits(b) : 0)
    || loadBand(a) - loadBand(b)
    || usedUnits(a) - usedUnits(b));
  const blocked = !teachersToTry.length ? pool.map(t => {
    const codes = calendar.preparations.get(t.name);
    if (t.status === 'Full-time' && codes?.size >= 4 && !codes.has(targetPrep)) {
      return t.name + ' already has four preparations (' + [...codes].map(subjectPrepLabel).join(', ') + ')';
    }
    const used = t.status === 'Full-time'
      ? Math.max(usedUnits(t), (loadUnits.get(t.name) || 0) + (calendar.overlappingLoads.get(t.name) || 0)) : usedUnits(t);
    return t.name + ' has ' + formatUnits(Math.max(0, facultyMaxUnits(t) - used)) + ' units left, needs ' + formatUnits(partUnits);
  }) : [];
  const protectedLoad = t => crowdsOutCourse(t) || reserved(t) > 0.001;
  return { teachersToTry, college, blocked, usesChoice, chosenTeacher, otherPartTeacher, belowMinimum, overloadOf, protectedLoad, newPrep };
}

// Individual maximums apply to every employment type, including fallback searches.
function tryTeacherLoads({ teachersToTry, otherPartTeacher, belowMinimum, overloadOf, college, protectedLoad, newPrep }, search, tierCount) {
  const eligible = teachersToTry.filter(t => overloadOf(t) <= 0.001);
  const pairedOwner = otherPartTeacher ? eligible.find(t => t.name === otherPartTeacher && !protectedLoad(t)) : null;
  const full = eligible.filter(t => t.status === 'Full-time');
  // Use PT before taking the last units or preparation needed for a sole-qualified course.
  const free = full.filter(t => !protectedLoad(t));
  const unprotected = [
    ...(pairedOwner?.status === 'Full-time' ? [[pairedOwner]] : []),
    free.filter(t => t !== pairedOwner && belowMinimum(t)),
    free.filter(t => t !== pairedOwner && !belowMinimum(t) && !newPrep(t)),
    free.filter(t => t !== pairedOwner && !belowMinimum(t) && newPrep(t))
  ];
  const part = eligible.filter(t => t.status !== 'Full-time');
  const partUnprotected = [
    ...(pairedOwner?.status === 'Part-time' ? [[pairedOwner]] : []),
    part.filter(t => t !== pairedOwner && !protectedLoad(t))
  ];
  // Exhaust compact College options before accepting a large gap for any teacher.
  const buckets = [...unprotected, ...partUnprotected, full.filter(protectedLoad), part.filter(protectedLoad)];
  const tiers = college ? [[false], [true]] : [Array.from({length: tierCount}, (_, i) => i)];
  for (const choices of tiers) {
    for (const group of buckets) {
      for (const tier of choices) {
        if (!group.length) continue;
        const placement = search(group, tier);
        if (placement) return placement;
      }
    }
  }
  return null;
}

function generationDayPlans({ sectionLevel, subjIdx, sectionIndex }, count, shuffle, alternate) {
  const rotate = (list, offset) => list.map((_, i) => list[(i + offset) % list.length]);
  if (sectionLevel !== 'shs') {
    const turn = subjIdx + sectionIndex + shuffle;
    if (count === 1) return rotate(DAYS, turn).map(day => [day]);
    if (count === 2) return rotate(COLLEGE_DAY_PAIRS, turn);
    return dayCombinations(DAYS, count);
  }

  // Prefer weekdays for SHS. Keep Saturday available for difficult placements.
  const triples = [['Mon', 'Wed', 'Fri'], ['Tue', 'Thu', 'Fri'], ['Mon', 'Wed', 'Thu'], ['Tue', 'Wed', 'Fri'], ['Mon', 'Tue', 'Thu']];
  const plans = count === 1 ? [['Wed'], ['Sat'], ['Fri'], ['Thu'], ['Tue'], ['Mon']]
    : count === 2 ? [COLLEGE_DAY_PAIRS[subjIdx % 2], COLLEGE_DAY_PAIRS[(subjIdx + 1) % 2], COLLEGE_DAY_PAIRS[2]]
    : rotate(triples, subjIdx);
  if (count > 3) return dayCombinations(DAYS, count);
  if (count > 1) {
    const seen = new Set(plans.map(days => days.join()));
    plans.push(...dayCombinations(DAYS, count).filter(days => !seen.has(days.join())));
  }
  // Stagger equal choices so sections do not all compete for the same weekdays.
  const offset = alternate ? sectionIndex + shuffle : 0;
  return rotate(plans, offset).sort((a, b) => a.includes('Sat') - b.includes('Sat'));
}

// Keep minute values for comparisons and convert to clock strings once per slot.
function generationMeeting(day, from, to) {
  return { day, from, to, start: minutesToTime(from), end: minutesToTime(to) };
}

function shsPlacementSearch(sec, calendar, roomChoices, dayPlans, lengths, keptMeetings, alternate) {
  const roomGroups = roomChoices.map(lists => lists.flat());
  const [open, close] = SHIFT_WINDOWS[sec.shift] || SHIFT_WINDOWS.AM;
  const slots = new Map();
  function slotsForDay(day, length) {
    const key = day + '|' + length;
    if (slots.has(key)) return slots.get(key);
    const blocks = calendar.sectionBlocks(sec.code, day);
    const booked = blocks.reduce((minutes, [s, e]) => minutes + e - s, 0);
    const starts = new Set();
    if (!blocks.length) {
      for (let start = open; start + length <= close; start += 30) starts.add(start);
    }
    for (const [start, end] of blocks) {
      // Exact boundaries also support locked classes ending off the half-hour grid.
      starts.add(end);
      starts.add(start - length);
      starts.add(end + BREAK_MINUTES);
      starts.add(start - length - BREAK_MINUTES);
    }
    const options = [];
    for (const from of starts) {
      const to = from + length;
      if (from < open || to > close || calendar.isBusy('section', day, sec.code, from, to)) continue;
      const left = blocks.find(b => b[1] === from);
      const right = blocks.find(b => b[0] === to);
      const meeting = generationMeeting(day, from, to);
      // Close a hole between two blocks first, then extend a block, then open a day.
      let rank = 3;
      if (left || right) {
        const inside = blocks.some(b => b[1] <= from) && blocks.some(b => b[0] >= to);
        rank = inside ? 0 : 1;
      } else if (blocks.length) {
        const before = blocks.find(b => b[1] + BREAK_MINUTES === from);
        const after = blocks.find(b => b[0] - BREAK_MINUTES === to);
        if (!before && !after) continue;
        meeting.pause = { before, after };
        rank = 2;
      }
      // Keep gap-free days first. Try balancing occupied days on alternate drafts.
      const time = from - open;
      const timingCost = calendar.compactDays ? booked + time / (close - open)
        : alternate || lengths.length === 1 ? time / (close - open) - booked : time;
      meeting.score = rank * 1440 + timingCost;
      options.push(meeting);
    }
    options.sort((a, b) => a.score - b.score);
    slots.set(key, options);
    return options;
  }

  const keptDays = new Set(keptMeetings.map(c => c.day));
  const plans = [];
  for (const days of dayPlans) {
    if (days.some(day => keptDays.has(day))) continue;
    const choices = days.map((day, i) => slotsForDay(day, lengths[i]));
    if (choices.some(options => !options.length)) continue;
    const minimum = choices.reduce((total, options) => total + options[0].score, 0);
    plans.push({ choices, minimum, saturday: days.includes('Sat') });
  }
  plans.sort((a, b) => a.saturday - b.saturday || a.minimum - b.minimum);

  // The calendar is unchanged until this subject has a complete placement.
  const cache = new Map();
  function pick(options, teacher, room) {
    if (!cache.has(options)) cache.set(options, new Map());
    const picked = cache.get(options);
    const key = room + '|' + teacher.name;
    if (!picked.has(key)) {
      picked.set(key, options.find(m => (!m.pause || calendar.requiredPause(sec.code, m))
        && calendar.canTeach(teacher, m, room, sec.code, false)));
    }
    return picked.get(key);
  }

  return function findBlockPlacement(teachers, tier) {
    const rooms = roomGroups[tier];
    let best = null;
    for (const { choices, saturday, minimum } of plans) {
      if (best && (saturday > best.saturday || minimum > best.score)) break;
      for (const teacherObj of teachers) {
        for (const roomObj of rooms) {
          const meetings = choices.map(options => pick(options, teacherObj, roomObj.code));
          if (meetings.some(m => !m)) continue;
          const score = meetings.reduce((sum, m) => sum + m.score, 0);
          if (!calendar.compactDays && score === minimum) return { meetings, roomObj, teacherObj };
          if (best && score > best.score) continue;
          const home = Number(roomObj.code === sec.homeRoom);
          const cost = calendar.teacherCost(teacherObj, meetings) + calendar.roomCost(sec, roomObj, meetings);
          if (!best || score < best.score || (score === best.score &&
              (home > best.home || (home === best.home && cost < best.cost)))) {
            best = { meetings, roomObj, teacherObj, score, saturday, home, cost };
          }
        }
      }
    }
    return best;
  };
}

// Compare section idle time before choosing a room. Inserting a meeting
// into an existing gap can reduce idle time, so its cost can be negative.
function collegePlacementSearch(sec, calendar, roomChoices, dayPlans, lengths, fixedStart, pairedRoom = null, flexible = false, targetPrep = null) {
  const [opening, closing] = generationWindow(sec.shift, sec.code);
  const slots = [];
  for (const days of dayPlans) {
    const blocks = days.map(day => calendar.sectionBlocks(sec.code, day));
    const last = Math.min(closing, LAST_GENERATED_MINUTE) - Math.max(...lengths);
    function consider(from, second) {
      const meetings = days.map((day, i) => {
        const start = i === 1 ? second : from;
        return generationMeeting(day, start, start + lengths[i]);
      });
      if (meetings.some(m => calendar.isBusy('section', m.day, sec.code, m.from, m.to))) return;
      if (meetings.some((m, i) => !sectionGetsBreakIn(blocks[i], m.from, m.to))) return;
      let idle = 0, large = false;
      for (const [i, m] of meetings.entries()) {
        let before = -Infinity, after = Infinity;
        for (const [s, e] of blocks[i]) {
          if (e <= m.from) before = Math.max(before, e);
          if (s >= m.to) after = Math.min(after, s);
        }
        const left = Number.isFinite(before) ? m.from - before : 0;
        const right = Number.isFinite(after) ? after - m.to : 0;
        if (left > 60 || right > 60) large = true;
        const required = left === BREAK_MINUTES && needsSectionPause(blocks[i], before, lengths[i], true);
        const following = blocks[i].find(([s]) => s === after);
        const pauseAfter = right === BREAK_MINUTES && following &&
          needsSectionPause([...blocks[i], [m.from, m.to]], m.to, following[1] - following[0], true);
        idle += Number.isFinite(before) && Number.isFinite(after) ? -lengths[i] : (required ? 0 : left) + (pauseAfter ? 0 : right);
      }
      const overflow = meetings.reduce((sum, m) => sum + shiftOverflowMinutes(sec, m.from, m.to), 0);
      const late = sec.shift === 'PM' ? 0 : Math.max(0, ...meetings.map(m => m.to - NORMAL_DAY_END_MINUTE));
      const load = blocks.reduce((total, list) => total + list.reduce((sum, [s, e]) => sum + e - s, 0), 0);
      const singles = blocks.reduce((n, list) => n + (list.length === 1 ? -1 : list.length === 0 ? 1 : 0), 0);
      const saturday = Number(days.includes('Sat') && !calendar.sectionBlocks(sec.code, 'Sat').length);
      const difference = Math.abs(from - (fixedStart ?? second));
      slots.push({ meetings, large, idle, overflow, from, difference, late, load, singles, saturday });
    }
    if (!flexible && fixedStart != null) {
      if (fixedStart >= opening && fixedStart <= last) consider(fixedStart, fixedStart);
      continue;
    }
    for (let from = opening; from <= last; from += 30) {
      if (!flexible || fixedStart != null) {
        if (from !== fixedStart) consider(from, from);
      } else {
        for (let second = opening; second <= last; second += 30) {
          if (second !== from) consider(from, second);
        }
      }
    }
  }
  // Prefer normal-shift slots before extended-fringe slots, then compact gap-free days.
  const consolidate = calendar.compactDays && (lengths.length === 1 || calendar.weekly?.get(sec.code) < 540);
  const compareDays = (a, b) => a.overflow - b.overflow || a.idle - b.idle || a.difference - b.difference ||
    (consolidate ? a.singles - b.singles : 0) ||
    a.load - b.load || a.late - b.late ||
    (calendar.compactDays ? a.saturday - b.saturday : 0);
  slots.sort((a, b) => compareDays(a, b) || a.from - b.from);
  // Pair repairs can supply rooms directly, bypassing the initial room plan.
  const minutes = lengths.reduce((sum, n) => sum + n, 0);
  const rooms = roomChoices.flat(2).filter(r =>
    (!pairedRoom || r.code === pairedRoom) &&
    (calendar.roomMinutes.get(r.code) || 0) + minutes <= roomWeekMaxHours(r) * 60);
  if (!rooms.length) return () => null;
  const preferredRoom = pairedRoom || sec.homeRoom;
  if (preferredRoom) {
    const prefIdx = rooms.findIndex(r => r.code === preferredRoom);
    if (prefIdx > 0) rooms.unshift(rooms.splice(prefIdx, 1)[0]);
  }
  return function findPairedPlacement(teachers, large) {
    let best = null;
    for (const slot of slots) {
      if (slot.large !== large) continue;
      if (best && compareDays(slot, best.slot)) break;
      const { meetings } = slot;
      let roomObj = null, roomScore = Infinity, checkedRooms = 0;
      for (const room of rooms) {
        if (meetings.some(m => calendar.isBusy('room', m.day, room.code, m.from, m.to))) continue;
        const cost = calendar.roomCost(sec, room, meetings);
        if (room.code === preferredRoom) {
          roomObj = room;
          roomScore = cost - 120;
          break;
        }
        if (cost < roomScore) { roomObj = room; roomScore = cost; }
        if (++checkedRooms >= 6) break;
      }
      if (!roomObj) continue;
      for (let ti = 0; ti < teachers.length; ti++) {
        const teacherObj = teachers[ti];
        if (!meetings.every(m => calendar.canTeach(teacherObj, m, roomObj.code, sec.code, false))) continue;
        const healthy = meetings.every(m => calendar.healthyTeacherDay(teacherObj.name, m.day, m.from, m.to));
        if (best?.healthy && !healthy) continue;
        const cost = calendar.teacherCost(teacherObj, meetings, targetPrep, sec.shift || 'AM') + ti * 15 + roomScore + slot.from / 1000;
        if (!best || (healthy && !best.healthy) || cost < best.cost) {
          best = { meetings, teacherObj, roomObj, slot, cost, healthy };
        }
      }
    }
    return best;
  };
}

function explainUnplacedTask(task, teachers, weeklyMinutes, partLabel) {
  const { sec, subj, sectionLevel, qualified, rooms, part } = task;
  const { teachersToTry, chosenTeacher, usesChoice } = teachers;
  const names = list => list.map(t => t.name).join(', ');
  const isShs = sectionLevel === 'shs';
  const hours = weeklyMinutes / 60;

  if (!qualified.length) {
    if (FACULTY.some(f => isFacultyQualified(f, subj.code) && facultyTeachesLevel(f, sectionLevel) && !isFacultyIncludedForTerm(f, sec.termId)))
      return 'Qualified teachers for ' + subj.code + ' are currently unchecked in Step 6. Re-check a teacher to schedule this class.';
    if (FACULTY.some(f => isFacultyQualified(f, subj.code) && facultySetupIssues(f).length))
      return 'Complete faculty setup for teachers qualified to teach ' + subj.code + '.';
    const area = subjectArea(subj.code);
    return area
      ? `No faculty member has an FCC certificate covering ${area}, the subject area of ${subj.code}. Give a teacher one in Faculty Profiles.`
      : `${subj.code} isn't in the Subject Catalog, so no FCC certificate covers it. Add it to the catalog with its subject area.`;
  }
  if (!teachersToTry.length && teachers.blocked?.length) {
    return 'No qualified teacher can take this class within the load and preparation limits. ' + teachers.blocked.join('. ') + '.';
  }
  if (!teachersToTry.length) {
    const one = qualified.length === 1;
    return `No ${isShs ? 'SHS' : 'college'} teacher has an FCC certificate covering ${subj.code}. `
      + `${names(qualified)} ${one ? 'teaches' : 'teach'} only ${isShs ? 'college' : 'SHS'}: `
      + `set ${one ? 'their' : "one's"} teaching level to ${isShs ? 'SHS' : 'Tertiary'} or Mixed in Faculty Profiles.`;
  }
  if (!rooms.length) {
    return `There is no suitable ${part === 'lab' ? 'lab' : 'room'} for ${partLabel}. Add a room of the right type in Room Information.`;
  }
  if (usesChoice) {
    return `${chosenTeacher.name}, chosen for ${partLabel} in Rooms & Teachers, has no free ${hours}-hour weekly time `
      + `that fits ${sec.code} and a suitable room. Choose another instructor or Automatic.`;
  }
  const blockHint = isShs ? ' Keep SHS classes together except for required breaks.' : '';
  if (teachersToTry.every(hasLimitedTeachingHours)) {
    return `${hours} weekly ${Number(hours) === 1 ? 'hour remains' : 'hours remain'} unscheduled. Check part-time availability for ${names(teachersToTry)}.${blockHint}`;
  }

  const shift = sec.shift || 'AM';
  const [from, to] = generationWindow(shift, sec.code);
  const clock = minutes => formatTime12(minutesToTime(minutes));
  const windowText = `${shift === 'MIDSHIFT' ? 'midshift' : shift + ' shift'} (${clock(from)} to ${clock(Math.min(to, LAST_GENERATED_MINUTE))})`;
  return `${hours} weekly ${Number(hours) === 1 ? 'hour remains' : 'hours remain'} unscheduled in the ${windowText}. `
    + `Check rooms and teacher availability (${names(teachersToTry)}). Allow a full hour for a break before exceeding six hours of classes.${blockHint}`;
}
