// Post-generation optimization: compaction, 2/3-way swaps, room consolidation, rebalancing, and repair.

// Keep the section timetable fixed. Move a complete component only when the
// combined idle cost of the source and destination strictly decreases.
function compactResourceSchedules(classes, fixed, prepared, termId) {
  for (const field of ['instructor', 'room']) {
    const teaching = field === 'instructor';
    const rows = new Map(), costs = new Map();
    for (const c of classes) {
      if (!rows.has(c[field])) rows.set(c[field], []);
      rows.get(c[field]).push(c);
    }
    const cost = list => resourceGapCost(list, field);
    for (const [key, list] of rows) costs.set(key, cost(list));
    if (![...costs.values()].some(Boolean)) continue;
    // Start with the resources that have the most idle time.
    const bySection = new Map();
    for (const c of classes) bySection.set(c.section, Math.max(bySection.get(c.section) || 0, costs.get(c[field]) || 0));
    const order = prepared.tasks.slice().sort((a,b) => (bySection.get(b.sec.code) || 0) - (bySection.get(a.sec.code) || 0));
    for (const task of order) {
      const { sec, subj, part, sectionLevel } = task;
      if (teaching && sectionChosenTeacher(sec, subj.code)) continue;
      const group = classes.filter(c => c.section === sec.code && c.subjectCode === subj.code
        && classPart(c, subj, sec.program) === part);
      if (!group.length || group.some(c => fixed.has(c) || c.locked || c[field] !== group[0][field])) continue;
      const source = group[0][field];
      if (!teaching && source === sec.homeRoom) continue;
      const remaining = rows.get(source).filter(c => !group.includes(c));
      if (!remaining.length) continue;
      const saved = costs.get(source) - cost(remaining);
      const pool = teaching ? task.qualified : task.rooms;
      if (saved <= 0 && !pool.some(r => costs.get(teaching ? r.name : r.code) > 0)) continue;
      const units = group.reduce((n,c) => n + classUnits(c), 0);
      const duration = group.reduce((n,c) => n + classMinutes(c), 0);
      const owner = teaching && facultyByName(source);
      if (teaching && !owner) continue;
      const rest = classes.filter(c => !group.includes(c));
      const calendar = createPlacementCalendar(termId, rest, prepared);
      const candidates = teaching ? rankGenerationTeachers(task, rest, calendar, units).teachersToTry : task.rooms;
      const target = ROOM_WEEK_TARGET_HOURS[0] * 60;
      const used = key => calendar.roomMinutes.get(key) || 0;
      const need = f => Math.max(0, facultyMinUnits(f, sectionLevel) - (calendar.loadUnits.get(f.name) || 0) - calendar.otherUnits(f.name));
      let best = null, gain = 0;
      for (const candidate of candidates) {
        const dest = teaching ? candidate.name : candidate.code;
        if (dest === source || !rows.has(dest) || (!saved && !costs.get(dest))) continue;
        if (teaching) {
          if (candidate.status !== owner.status || Math.min(units, need(owner)) > Math.min(units, need(candidate))
              || (need(owner) > 0 && need(owner) <= units)) continue;
          if (!group.every(c => calendar.canTeach(candidate, generationMeeting(c.day, timeToMinutes(c.startTime),
              timeToMinutes(c.endTime)), c.room, c.section, false))) continue;
        } else {
          if (used(dest) + duration > roomWeekMaxHours(candidate) * 60) continue;
          if (used(source) < target && used(source) + duration >= target &&
              !(used(dest) < target && used(dest) + duration >= target)) continue;
          if (group.some(c => calendar.isBusy('room', c.day, dest, timeToMinutes(c.startTime), timeToMinutes(c.endTime)))) continue;
        }
        const next = cost([...rows.get(dest), ...group.map(c => ({ ...c, [field]: dest }))]);
        const sameSectionRoom = !teaching && rows.get(dest).some(c => c.section === sec.code) ? 1 : 0;
        const delta = saved + costs.get(dest) - next + sameSectionRoom;
        if (delta > gain) { best = dest; gain = delta; }
      }
      if (!best) continue;
      for (const c of group) c[field] = best;
      rows.set(source, remaining);
      rows.get(best).push(...group);
      costs.set(source, cost(remaining));
      costs.set(best, cost(rows.get(best)));
    }
  }
}

// Exchange whole components without shifting any section time. Compare the
// two affected calendars only, including shared bookings from other terms.
function exchangeResourceGroups(classes, fixed, prepared) {
  const groups = [];
  for (const task of prepared.tasks) {
    const { sec, subj, part } = task;
    const rows = classes.filter(c => c.section === sec.code && c.subjectCode === subj.code
      && classPart(c, subj, sec.program) === part);
    if (!rows.length || rows.some(c => fixed.has(c) || c.locked)) continue;
    groups.push({ task, rows, units: rows.reduce((n,c) => n + classUnits(c), 0),
      minutes: rows.reduce((n,c) => n + classMinutes(c), 0) });
  }
  const target = ROOM_WEEK_TARGET_HOURS[0] * 60;
  const staff = new Map(FACULTY.map(f => [f.name, f]));
  for (const field of ['instructor', 'room']) {
    const teaching = field === 'instructor';
    const movable = groups.filter(({rows, task}) => rows.every(c => c[field] === rows[0][field]) &&
      (teaching ? !sectionChosenTeacher(task.sec, task.subj.code) : rows[0].room !== task.sec.homeRoom));
    const calendars = new Map();
    const external = new Set(prepared.alongside);
    for (const c of [...classes, ...external]) {
      const key = c[field];
      if (!calendars.has(key)) calendars.set(key, []);
      calendars.get(key).push(c);
    }
    const span = new Map([...classes, ...external].map(c => [c, [timeToMinutes(c.startTime), timeToMinutes(c.endTime)]]));
    const loads = new Map();
    if (teaching) for (const [name,list] of calendars) {
      loads.set(name, (prepared.otherLoad.get(name) || 0) + list.reduce((n,c) => n + (external.has(c) ? 0 : classUnits(c)), 0));
    }
    function score(list) {
      const ends = new Map();
      let long = 0, idle = 0, excess = 0, longest = 0;
      for (const c of list.slice().sort((a,b) => span.get(a)[0] - span.get(b)[0])) {
        const [start,end] = span.get(c);
        const gap = start - (ends.get(c.day) ?? start);
        if (gap > 60) long++;
        longest = Math.max(longest, gap);
        excess += Math.max(0, gap - 60);
        idle += Math.max(0, gap);
        ends.set(c.day, Math.max(end, ends.get(c.day) || 0));
      }
      return {long, idle, excess, longest};
    }
    const scores = new Map([...calendars].map(([key, list]) => [key, score(list)]));
    function fits(group, dest, rest) {
      if (teaching) {
        const f = staff.get(dest);
        if (!f || !group.task.qualified.includes(f) || !facultyTeachesLevel(f, group.task.sectionLevel)) return false;
        if (f.status === 'Full-time') {
          const courses = new Set(rest.map(c => c.subjectCode.trim().toUpperCase()));
          courses.add(group.task.subj.code.trim().toUpperCase());
          if (courses.size > 4) return false;
        }
      } else if (!group.task.rooms.some(r => r.code === dest)) return false;
      return group.rows.every(c => {
        const [start,end] = span.get(c);
        return !(teaching && facultyAvailabilityProblem(dest, c.day, c.startTime, c.endTime))
          && !rest.some(d => d.day === c.day && span.get(d)[0] < end && span.get(d)[1] > start);
      });
    }
    const used = (key,list) => (prepared.otherRooms.get(key) || 0)
      + list.reduce((n,c) => n + (external.has(c) ? 0 : span.get(c)[1] - span.get(c)[0]), 0);
    // Use a stable work limit so ordinary loads get the same swap search on slower devices.
    let remainingChecks = 240000;
    for (let pass = 0; pass < 5 && remainingChecks > 0; pass++) {
      let changed = false;
      for (let i = 0; i < movable.length && remainingChecks > 0; i++) {
        const a = movable[i], x = a.rows[0][field];
        const sx = scores.get(x), left = calendars.get(x).filter(c => !a.rows.includes(c));
        let best = null;
        function consider(y, b, bonus = 0) {
          const sy = scores.get(y);
          if (x === y || !sy || (!sx.idle && !sy.idle && b)) return;
          // Different credits may be exchanged only if the two PTFL loads improve together.
          if (teaching && b && b.units !== a.units) {
            const fx = staff.get(x), fy = staff.get(y);
            if (fx?.status !== 'Full-time' || fy?.status !== 'Full-time') return;
            const delta = a.units - b.units;
            const mx = facultyMinUnits(fx, a.task.sectionLevel), my = facultyMinUnits(fy, b.task.sectionLevel);
            const ax = loads.get(x), ay = loads.get(y);
            if (ax - delta > facultyMaxUnits(fx) || ay + delta > facultyMaxUnits(fy)) return;
            const before = [Math.max(0,mx-ax), Math.max(0,my-ay)];
            const after = [Math.max(0,mx-ax+delta), Math.max(0,my-ay-delta)];
            if (after.some((v,i) => v && !before[i]) || after[0]+after[1] > before[0]+before[1]
                || after[0]**2 + after[1]**2 >= before[0]**2 + before[1]**2) return;
            bonus = 1;
          }
          const right = b ? calendars.get(y).filter(c => !b.rows.includes(c)) : calendars.get(y);
          if (!fits(a,y,right) || (b && !fits(b,x,left))) return;
          const nextX = b ? left.concat(b.rows) : left, nextY = right.concat(a.rows);
          const nx = score(nextX), ny = score(nextY);
          const long = sx.long + sy.long - nx.long - ny.long;
          const excess = sx.excess + sy.excess - nx.excess - ny.excess;
          const idle = sx.idle + sy.idle - nx.idle - ny.idle;
          if (Math.max(nx.longest, ny.longest) > Math.max(teaching ? 180 : 120, sx.longest, sy.longest)) return;
          const improved = long > 0 || (long === 0 && excess > 0) || (long === 0 && excess === 0 && idle > 0);
          if (!improved && !(bonus > 0 && long === 0 && excess === 0 && idle === 0)) return;
          const value = long * 1000000 + excess * 1000 + idle + bonus;
          if (value > (best?.value || 0)) best = {y,b,nextX,nextY,nx,ny,value};
        }
        // Minimize the largest PTFL shortfalls without creating a new underload.
        if (teaching && staff.get(x)?.status === 'Full-time' && left.some(c => !external.has(c))) {
          const minimum = f => facultyMinUnits(f, a.task.sectionLevel);
          const spare = loads.get(x) - minimum(staff.get(x));
          for (const f of a.task.qualified) {
            const y = f.name;
            if (!loads.has(y) || f.status !== 'Full-time') continue;
            if (loads.get(y) + a.units > facultyMaxUnits(f)) continue;
            const shortage = minimum(f) - loads.get(y);
            if (spare < a.units && (spare >= 0 || shortage < a.units || spare + shortage <= a.units)) continue;
            consider(y, null, shortage > 0 ? 1 : 0);
          }
        }
        // Protect rooms already at target. Otherwise close a deficit or
        // distribute spare hours more evenly across compatible rooms.
        if (!teaching && left.some(c => !external.has(c))) {
          const after = used(x, left);
          if (after >= target || after + a.minutes < target) {
            for (const {code} of a.task.rooms) {
              if (!calendars.has(code)) continue;
              const minutes = used(code, calendars.get(code));
              if (minutes >= target || minutes + a.minutes > roomWeekMaxHours() * 60) continue;
              if (minutes + a.minutes >= target || minutes < after)
                consider(code, null, minutes + a.minutes >= target ? 2 : 1);
            }
          }
        }
        for (let j = i+1; j < movable.length && remainingChecks-- > 0; j++) {
          const b = movable[j];
          if (!teaching && a.minutes !== b.minutes) continue;
          consider(b.rows[0][field], b);
        }
        if (!best) continue;
        const {y,b,nextX,nextY,nx,ny} = best;
        for (const c of a.rows) c[field] = y;
        if (b) for (const c of b.rows) c[field] = x;
        if (teaching) {
          const delta = a.units - (b?.units || 0);
          loads.set(x, loads.get(x) - delta);
          loads.set(y, loads.get(y) + delta);
        }
        calendars.set(x,nextX); calendars.set(y,nextY);
        scores.set(x,nx); scores.set(y,ny);
        changed = true;
      }
      if (!changed) break;
    }
    // Phase 7: Bounded 3-class cyclic exchange (a -> y, b -> z, c -> x) when >60 min gaps remain.
    const gapped = movable.filter(g => (scores.get(g.rows[0][field])?.long || 0) > 0);
    let triChecks = 12000;
    for (let i = 0; i < gapped.length && triChecks > 0; i++) {
      const a = gapped[i], x = a.rows[0][field];
      const sx = scores.get(x);
      if (!sx || !sx.long) continue;
      const leftA = calendars.get(x).filter(c => !a.rows.includes(c));
      let done = false;
      for (let j = 0; j < movable.length && !done && triChecks > 0; j++) {
        const b = movable[j], y = b.rows[0][field];
        if (y === x || (teaching ? b.units !== a.units : b.minutes !== a.minutes)) continue;
        const leftB = calendars.get(y).filter(c => !b.rows.includes(c));
        if (!fits(a, y, leftB)) continue;
        for (let k = j + 1; k < movable.length && !done && triChecks-- > 0; k++) {
          const c = movable[k], z = c.rows[0][field];
          if (z === x || z === y || (teaching ? c.units !== a.units : c.minutes !== a.minutes)) continue;
          const leftC = calendars.get(z).filter(r => !c.rows.includes(r));
          if (!fits(b, z, leftC) || !fits(c, x, leftA)) continue;
          const sy = scores.get(y), sz = scores.get(z);
          const nextX = leftA.concat(c.rows), nextY = leftB.concat(a.rows), nextZ = leftC.concat(b.rows);
          const nx = score(nextX), ny = score(nextY), nz = score(nextZ);
          const dLong = (sx.long + sy.long + sz.long) - (nx.long + ny.long + nz.long);
          const dExcess = (sx.excess + sy.excess + sz.excess) - (nx.excess + ny.excess + nz.excess);
          const dIdle = (sx.idle + sy.idle + sz.idle) - (nx.idle + ny.idle + nz.idle);
          const triImproved = dLong > 0 || (dLong === 0 && dExcess > 0) || (dLong === 0 && dExcess === 0 && dIdle >= 30);
          if (!triImproved) continue;
          for (const r of a.rows) r[field] = y;
          for (const r of b.rows) r[field] = z;
          for (const r of c.rows) r[field] = x;
          calendars.set(x, nextX); calendars.set(y, nextY); calendars.set(z, nextZ);
          scores.set(x, nx); scores.set(y, ny); scores.set(z, nz);
          done = true;
        }
      }
    }
  }
}

// Build one section at a time. Keep every lock and carry the chosen bookings
// forward, so every alternative uses the actual shared room and faculty calendar.
function compactCollegeDraft(prepared, seed, random, until, order = null) {
  const sections = order ? order.map(sec => ({ sec })) : prepared.sections.map(sec => ({ sec, order: (sec.shift === 'AM' ? 0 : 1) + random() }))
    .sort((a, b) => a.order - b.order);
  let classes = seed.slice();
  const missing = [];
  for (const { sec } of sections) {
    const tasks = prepared.tasks.filter(t => t.sec === sec);
    let best = null;
    for (let k = 0; k < (prepared.balanceDays ? 16 : 24); k++) {
      if (performance.now() >= until) return null;
      // Try long blocks first on alternating repair attempts, then fill with shorter pairs.
      const ordered = (k || prepared.varyFirst) ? tasks.map(t => ({ ...t,
        options: random() - (prepared.longFirst && k % 2 === 0 ? t.partMinutes : 0) })) : tasks;
      const prioritizeLabs = prepared.labsFirst && k % 3 !== 2;
      const attempt = prioritizeLabs ? ordered.map(t => t.part === 'lab'
        ? { ...t, options: -1000 + t.rooms.length + t.options / 100 } : t) : ordered;
      // Vary the starting day pair across retries, even for the same section.
      const shuffle = prepared.balanceDays ? Math.floor(random() * 1000) : k;
      const rows = generateSmartBaselineSchedules({ seed: classes, prepared: { ...prepared, tasks: attempt }, shuffle, packRooms: !prioritizeLabs && k % 2 === 0 });
      const gaps = shsSectionGaps(rows.filter(c => c.section === sec.code))
        .reduce((n, g) => n + (g.sectionBreak ? 0 : g.to - g.from), 0);
      const minutes = UNASSIGNED_CLASSES.reduce((n, u) => n + u.minutes, 0);
      const balance = collegeDayBalance(rows.filter(c => c.section === sec.code), prepared.weekly.get(sec.code));
      if (!best || (minutes - best.minutes || gaps - best.gaps || balance.shortfall - best.shortfall ||
          balance.concentration - best.concentration) < 0) {
        best = { rows, minutes, gaps, ...balance, unassigned: UNASSIGNED_CLASSES };
      }
      if (!minutes && !gaps && (!prepared.balanceDays || (!balance.shortfall && balance.spread <= 30))) break;
    }
    classes = best.rows;
    missing.push(...best.unassigned);
  }
  UNASSIGNED_CLASSES = missing;
  return classes;
}

// Retry the sections competing for a scarce skill together. Other bookings remain fixed.
function rebuildBottlenecks(best, prepared, seed, measure, compare, random, until) {
  const kept = new Set(seed);
  const areas = new Set(best.unassigned.map(u => subjectArea(u.subjectCode)));
  for (const area of areas) {
    const related = prepared.tasks.filter(t => subjectArea(t.subj.code) === area);
    const codes = new Set(related.map(t => t.sec.code));
    if (!codes.size || codes.size > 8) continue;
    const sections = prepared.sections.filter(s => codes.has(s.code));
    const subset = { ...prepared, sections, tasks: prepared.tasks.filter(t => codes.has(t.sec.code)) };
    const fixed = best.classes.filter(c => !codes.has(c.section) || kept.has(c));
    const outside = best.unassigned.filter(u => !codes.has(u.section));
    const demand = sec => related.filter(t => t.sec === sec).reduce((n, t) => n + t.partMinutes, 0);
    for (let i = 0; i < 6 && performance.now() < until; i++) {
      const order = sections.slice().sort((a, b) => demand(b) - demand(a));
      const draft = compactCollegeDraft({ ...subset, varyFirst: true }, fixed, random, until, order);
      if (!draft) return;
      UNASSIGNED_CLASSES = outside.concat(UNASSIGNED_CLASSES);
      const candidate = measure(draft, true);
      if (compare(candidate, best) < 0) Object.assign(best, candidate);
    }
  }
}

// Transfer whole meetings together without changing any room or time.
// Fill compatible rooms toward the target without moving times or emptying a room.
function consolidateCollegeRooms(classes, prepared, fixed, termId, order = 0) {
  const goal = ROOM_WEEK_TARGET_HOURS[0] * 60;
  const other = concurrentClasses(termId);
  const peak = concurrentRoomMinutes(other);
  const used = new Map();
  const minutes = room => used.get(room) || 0;
  for (const c of classes) used.set(c.room, minutes(c.room) + classMinutes(c));
  const groups = prepared.tasks.map(({sec, subj, part, rooms}) => ({
    rooms, rows: classes.filter(c => c.section === sec.code && c.subjectCode === subj.code &&
      classPart(c, subj, sec.program) === part)
  })).filter(({rows}) => rows.length && rows.every(c => !fixed.has(c) && !c.locked && c.room === rows[0].room));
  if (order) groups.sort((a,b) => order * (classMinutes(a.rows[0]) - classMinutes(b.rows[0])));
  const bookings = classes.concat(other);
  for (const dest of [...used.keys()].sort((a,b) => minutes(b) - minutes(a))) {
    if (minutes(dest) >= goal) continue;
    const moves = [];
    for (const {rooms, rows} of groups) {
      const src = rows[0].room;
      const size = rows.reduce((n,c) => n + classMinutes(c), 0);
      if (src === dest || minutes(src) <= size || (minutes(src) >= goal && minutes(src) - size < goal)
          || minutes(dest) + size + (peak.get(dest) || 0) > roomWeekMaxHours(dest) * 60 || !rooms.some(r => r.code === dest)) continue;
      if (rows.some(c => bookings.some(o => o.room === dest && o.day === c.day &&
          o.startTime < c.endTime && o.endTime > c.startTime))) continue;
      moves.push({rows, src, size});
      rows.forEach(c => { c.room = dest; });
      used.set(src, minutes(src) - size);
      used.set(dest, minutes(dest) + size);
      if (minutes(dest) >= goal) break;
    }
    if (minutes(dest) < goal) for (const {rows, src, size} of moves) {
      rows.forEach(c => { c.room = src; });
      used.set(src, minutes(src) + size);
      used.set(dest, minutes(dest) - size);
    }
  }
}

function rebalanceFacultyLoads(classes, seed, prepared, termId, ptflOnly = false) {
  const kept = new Set(seed);
  let count = 0;
  const meetings = new Map();
  for (const c of classes) meetings.set(c.instructor, (meetings.get(c.instructor) || 0) + 1);
  const loads = new Map(FACULTY.map(f => [f.name, facultyLoadUnits(f.name, classes) + concurrentLoadUnits(f.name, termId)]));
  const tasks = prepared.tasks.slice().sort((a,b) => a.options - b.options);
  // First spread work, then close small deficits without leaving a donor with a token load.
  for (const finish of [false, true]) for (const task of tasks) {
    const { sec, subj, part } = task;
    if (sectionChosenTeacher(sec, subj.code)) continue;
    const group = classes.filter(c => c.section === sec.code && c.subjectCode === subj.code && classPart(c, subj, sec.program) === part);
    if (!group.length || group.some(c => kept.has(c) || c.locked || c.instructor !== group[0].instructor)) continue;
    const owner = FACULTY.find(f => f.name === group[0].instructor);
    const units = group.reduce((n, c) => n + classUnits(c), 0);
    // Never create a new zero-load teacher by moving their last course.
    if (!owner || (ptflOnly && owner.status !== 'Part-time') ||
        (owner.status === 'Full-time' && meetings.get(owner.name) <= group.length)) continue;
    const targets = task.qualified.filter(f => {
      if ((ptflOnly && f.status !== 'Full-time') || f === owner || !facultyTeachesLevel(f, task.sectionLevel) || loads.get(f.name) + units > facultyMaxUnits(f) + 0.001) return false;
      if (meetings.get(owner.name) <= group.length && owner.status === f.status) return false;
      if (owner.status === 'Full-time' && f.status === 'Part-time') return false;
      if (owner.status === 'Part-time' && f.status === 'Full-time') return true;
      // A transfer must never pull a PTFL instructor back below the minimum.
      if (owner.status === 'Full-time' && loads.get(owner.name) >= facultyMinUnits(owner, task.sectionLevel)
          && loads.get(owner.name) - units < facultyMinUnits(owner, task.sectionLevel)) return false;
      if (!meetings.get(f.name)) return true;
      const surplus = loads.get(owner.name) - facultyMinUnits(owner, task.sectionLevel);
      if (finish) {
        const need = facultyMinUnits(f, task.sectionLevel) - loads.get(f.name);
        const remaining = loads.get(owner.name) - units;
        if (need <= 0.001 || (f.status !== owner.status)) return false;
        if (surplus >= units - 0.001) return true;
        return surplus < -0.001 && Math.abs(need - units) <= 0.001 &&
          remaining >= 0.75 * facultyMinUnits(owner, task.sectionLevel);
      }
      if (surplus >= -0.001 && surplus < units - 0.001 &&
          loads.get(f.name) + units < facultyMinUnits(f, task.sectionLevel) - 0.001) return false;
      return f.status === owner.status && loads.get(f.name) < facultyMinUnits(f, task.sectionLevel)
        && loads.get(owner.name) - facultyMinUnits(owner, task.sectionLevel) > loads.get(f.name) - facultyMinUnits(f, task.sectionLevel) + units + 0.001;
    });
    if (!targets.length) continue;
    const rest = classes.filter(c => !group.includes(c));
    const calendar = createPlacementCalendar(termId, rest, prepared);
    const priority = f => f.status === 'Full-time' ? Number(loads.get(f.name) >= facultyMinUnits(f, task.sectionLevel)) : 2;
    const next = rankGenerationTeachers(task, rest, calendar, units).teachersToTry
      .sort((a, b) => priority(a) - priority(b) || Number(hasLimitedTeachingHours(b)) - Number(hasLimitedTeachingHours(a)) ||
        (finish ? -1 : 1) * ((loads.get(a.name) - facultyMinUnits(a, task.sectionLevel)) - (loads.get(b.name) - facultyMinUnits(b, task.sectionLevel)))).find(f =>
      targets.includes(f) && group.every(c => calendar.canTeach(f, generationMeeting(c.day, timeToMinutes(c.startTime),
        timeToMinutes(c.endTime)), c.room, c.section, false)));
    if (!next) continue;
    group.forEach(c => { c.instructor = next.name; });
    meetings.set(owner.name, meetings.get(owner.name) - group.length);
    meetings.set(next.name, (meetings.get(next.name) || 0) + group.length);
    loads.set(owner.name, loads.get(owner.name) - units);
    loads.set(next.name, loads.get(next.name) + units);
    count++;
  }
  return count;
}

// Phase 2: Spread remaining Part-Time assignments evenly, prioritizing zero-load PT instructors.
// Moves complete paired components without changing times or rooms (zero section gaps added).
function distributePartTimeLoads(classes, seed, prepared, termId) {
  const kept = new Set(seed);
  let count = 0;
  const meetings = new Map();
  for (const c of classes) meetings.set(c.instructor, (meetings.get(c.instructor) || 0) + 1);
  const loads = new Map(FACULTY.map(f => [f.name, facultyLoadUnits(f.name, classes) + concurrentLoadUnits(f.name, termId)]));
  const tasks = prepared.tasks.slice().sort((a, b) => a.options - b.options);
  for (let pass = 0; pass < 3; pass++) {
    let moved = 0;
    for (const task of tasks) {
      const { sec, subj, part, sectionLevel } = task;
      if (sectionChosenTeacher(sec, subj.code)) continue;
      const group = classes.filter(c => c.section === sec.code && c.subjectCode === subj.code
        && classPart(c, subj, sec.program) === part);
      if (!group.length || group.some(c => kept.has(c) || c.locked || c.instructor !== group[0].instructor)) continue;
      const owner = facultyByName(group[0].instructor);
      if (!owner || owner.status !== 'Part-time') continue;
      if ((meetings.get(owner.name) || 0) <= group.length) continue;
      const units = group.reduce((n, c) => n + classUnits(c), 0);
      const ownerLoad = loads.get(owner.name) || 0;
      if (ownerLoad - units < facultyMinUnits(owner, sectionLevel) - 0.001) continue;
      const candidates = task.qualified.filter(f => {
        if (f === owner || f.status !== 'Part-time' || !facultyTeachesLevel(f, sectionLevel)) return false;
        const destLoad = loads.get(f.name) || 0;
        if (destLoad + units > facultyMaxUnits(f) + 0.001) return false;
        if (!(destLoad < 0.001 || destLoad + units < ownerLoad - 0.001)) return false;
        return group.every(c => !facultyAvailabilityProblem(f.name, c.day, c.startTime, c.endTime));
      });
      if (!candidates.length) continue;
      const rest = classes.filter(c => !group.includes(c));
      const calendar = createPlacementCalendar(termId, rest, prepared);
      const ownerRows = classes.filter(c => c.instructor === owner.name);
      const ownerRemaining = ownerRows.filter(c => !group.includes(c));
      const beforeOwnerGap = resourceGapCost(ownerRows, 'instructor');
      const afterOwnerGap = resourceGapCost(ownerRemaining, 'instructor');
      candidates.sort((a, b) => {
        const la = loads.get(a.name) || 0, lb = loads.get(b.name) || 0;
        return Number(la >= 0.001) - Number(lb >= 0.001) || la - lb
          || Number(hasLimitedTeachingHours(b)) - Number(hasLimitedTeachingHours(a));
      });
      const next = candidates.find(f => {
        if (!group.every(c => calendar.canTeach(f, generationMeeting(c.day, timeToMinutes(c.startTime),
          timeToMinutes(c.endTime)), c.room, c.section, false))) return false;
        const destRows = classes.filter(c => c.instructor === f.name);
        const beforeDestGap = resourceGapCost(destRows, 'instructor');
        const afterDestGap = resourceGapCost([...destRows, ...group.map(c => ({ ...c, instructor: f.name }))], 'instructor');
        return afterOwnerGap + afterDestGap <= beforeOwnerGap + beforeDestGap;
      });
      if (!next) continue;
      group.forEach(c => { c.instructor = next.name; });
      meetings.set(owner.name, (meetings.get(owner.name) || 0) - group.length);
      meetings.set(next.name, (meetings.get(next.name) || 0) + group.length);
      loads.set(owner.name, ownerLoad - units);
      loads.set(next.name, (loads.get(next.name) || 0) + units);
      count++;
      moved++;
    }
    if (!moved) break;
  }
  return count;
}
function losesScheduledHours(candidate, best) {
  return candidate.unassigned.some(u => u.minutes > (best.unassigned.find(old =>
    old.section === u.section && old.subjectCode === u.subjectCode && old.part === u.part)?.minutes || 0));
}

// Retry one blocker, then two related groups together, without disturbing locks.
function repairUnplacedClasses(best, seed, activeTerm, replan, compare) {
  const repairs = [];
  const kept = new Set(seed);
  const until = performance.now() + GENERATE_REPAIR_MS;
  const partOf = c => {
    const sec = ACADEMIC_SECTIONS.find(s => s.code === c.section && s.termId === activeTerm.id);
    const subj = sec && curriculumSubjectFor(sec, c.subjectCode, activeTerm.id);
    return subj ? classPart(c, subj, sec.program) : 'lec';
  };

  for (const missing of best.unassigned.slice()) {
    if (performance.now() >= until) break;
    if (!best.unassigned.some(u => u.section === missing.section && u.code === missing.code)) continue;
    const qualified = new Set(FACULTY.filter(f => isFacultyQualified(f, (missing.subjectCode || '').toUpperCase())).map(f => f.name));
    const task = ACADEMIC_SECTIONS.find(s => s.code === missing.section && s.termId === activeTerm.id);
    const subject = task && curriculumSubjectFor(task, missing.subjectCode, activeTerm.id);
    const rooms = new Set(subject ? suitableGenerationRooms(task, subject, missing.part).map(r => r.code) : []);
    const groups = new Map();
    best.classes.forEach(c => {
      if (kept.has(c) || c.locked || !(c.section === missing.section || qualified.has(c.instructor) || rooms.has(c.room))) return;
      const key = `${c.section}|${c.subjectCode}|${partOf(c)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    });
    const candidates = [...groups.values()]
      .sort((a, b) => Number(qualified.has(b[0].instructor)) - Number(qualified.has(a[0].instructor))
        || Number(b[0].section === missing.section) - Number(a[0].section === missing.section))
      .slice(0, REPAIR_MOVES_PER_CLASS);
    const attempts = candidates.slice();
    for (const [i, group] of candidates.slice(0, 5).entries()) {
      for (const other of candidates.slice(i + 1, 6)) attempts.push([...group, ...other]);
    }
    for (const group of attempts) {
      if (performance.now() >= until) break;
      const moved = new Set(group);
      const rest = best.classes.filter(c => !moved.has(c));
      const candidate = replan(rest, missing);
      if (candidate.missing >= best.missing || compare(candidate, best) >= 0) continue;
      if (candidate.unassigned.some(item => item.section === missing.section
        && item.subjectCode === missing.subjectCode && item.part === missing.part)) continue;
      if (losesScheduledHours(candidate, best)) continue;
      repairs.push(missing.section + ' ' + missing.code + ' now fits after replanning ' + group.length + ' meetings');
      Object.assign(best, candidate);
      break;
    }
  }
  return repairs;
}

function repairSectionGaps(best, seed, activeTerm, replan, compare, repairs) {
  const until = performance.now() + GENERATE_REPAIR_MS;
  const kept = new Set(seed);
  const college = termSchoolLevel(activeTerm.id) !== 'shs';
  const sections = new Map(ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id).map(s => [s.code, s]));
  // Interleave sections so one difficult gap cannot consume all retries.
  while (best.gapMinutes && performance.now() < until) {
    const queues = new Map();
    for (const gap of shsSectionGaps(best.classes)) {
      if (gap.sectionBreak) continue;
      const section = sections.get(gap.section);
      if (!section) continue;
      const movable = best.classes.filter(c => c.section === gap.section && !kept.has(c) && !c.locked);
      const edges = movable.filter(c => c.day === gap.day &&
        (timeToMinutes(c.endTime) === gap.from || timeToMinutes(c.startTime) === gap.to));
      const fillers = movable.filter(c => c.day !== gap.day && classMinutes(c) === gap.to - gap.from);
      if (!queues.has(gap.section)) queues.set(gap.section, new Set());
      for (const cls of [...edges, ...fillers]) queues.get(gap.section).add(cls);
    }
    const pending = [...queues.values()].map(q => [...q].slice(0, REPAIR_MOVES_PER_CLASS));
    const tried = new Set();
    let improved = false;
    search: for (let i = 0; i < REPAIR_MOVES_PER_CLASS; i++) {
      for (const queue of pending) {
        if (performance.now() >= until) return;
        const cls = queue[i];
        if (!cls || tried.has(cls)) continue;
        const section = sections.get(cls.section);
        const subject = curriculumSubjectFor(section, cls.subjectCode, activeTerm.id);
        if (!subject) continue;
        const part = classPart(cls, subject, section.program);
        const matches = c => c.section === cls.section && c.subjectCode === cls.subjectCode
          && classPart(c, subject, section.program) === part;
        // Replan a College pair together. Retained meetings constrain its partner.
        const moving = new Set(college ? best.classes.filter(c => matches(c) && !kept.has(c) && !c.locked) : [cls]);
        moving.forEach(c => tried.add(c));
        const priority = { section: cls.section, subjectCode: cls.subjectCode, part };
        const neighbours = best.classes.filter(c => !moving.has(c) && !kept.has(c) && !c.locked
          && [...moving].some(m => m.day === c.day && (c.section === cls.section || c.instructor === m.instructor || c.room === m.room)));
        const attempts = [moving];
        const seen = new Set();
        for (const other of neighbours) {
          const key = other.section + '|' + other.subjectCode;
          if (seen.has(key)) continue;
          seen.add(key);
          const group = best.classes.filter(c => c.section === other.section && c.subjectCode === other.subjectCode && !kept.has(c) && !c.locked);
          attempts.push(new Set([...moving, ...group]));
          if (seen.size >= 3) break;
        }
        if (college) attempts.push(new Set(best.classes.filter(c => c.section === cls.section && !kept.has(c) && !c.locked)));
        for (const released of attempts) {
          if (performance.now() >= until) return;
          const candidate = replan(best.classes.filter(c => !released.has(c)), priority);
          if (candidate.gapMinutes >= best.gapMinutes || compare(candidate, best) >= 0) continue;
          if (losesScheduledHours(candidate, best)) continue;
          Object.assign(best, candidate);
          repairs.push(cls.section + ' ' + cls.subjectCode + ': reduced gaps in the section timetable');
          improved = true;
          break search;
        }
      }
    }
    if (!improved) return;
  }
}
