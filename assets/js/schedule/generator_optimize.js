// Post-generation optimization: compaction, 2/3-way swaps, room consolidation, rebalancing, and repair.

// Group unlocked meetings by (section, subjectCode) for instructor moves whenever Lecture + Lab
// share the same instructor, so post-optimizers move both parts together instead of splitting them.
function buildInstructorGroups(classes, fixed, prepared) {
  const byCourse = new Map();
  for (const task of prepared.tasks) {
    const key = `${task.sec.code}|${task.subj.code.toUpperCase()}`;
    if (!byCourse.has(key)) byCourse.set(key, []);
    byCourse.get(key).push(task);
  }
  const groups = [];
  for (const tasks of byCourse.values()) {
    const { sec, subj } = tasks[0];
    const allRows = classes.filter(c => c.section === sec.code && c.subjectCode === subj.code);
    if (!allRows.length) continue;
    const sameTeacher = allRows.every(c => !fixed.has(c) && !c.locked && c.instructor === allRows[0].instructor);
    if (tasks.length > 1 && sameTeacher) {
      groups.push({
        task: tasks[0],
        rows: allRows,
        units: allRows.reduce((n, c) => n + classUnits(c), 0),
        minutes: allRows.reduce((n, c) => n + classMinutes(c), 0),
        options: Math.min(...tasks.map(t => t.options || 0))
      });
      continue;
    }
    for (const task of tasks) {
      const rows = allRows.filter(c => classPart(c, subj, sec.program) === task.part);
      if (!rows.length || rows.some(c => fixed.has(c) || c.locked || c.instructor !== rows[0].instructor)) continue;
      groups.push({
        task,
        rows,
        units: rows.reduce((n, c) => n + classUnits(c), 0),
        minutes: rows.reduce((n, c) => n + classMinutes(c), 0),
        options: task.options || 0
      });
    }
  }
  return groups;
}

// Merge any split (section, subject) Lecture + Lab pair onto one qualified instructor when safe.
function unifySubjectTeachers(classes, fixed, prepared, termId) {
  const level = termSchoolLevel(termId);
  const byCourse = new Map();
  for (const task of prepared.tasks) {
    const key = `${task.sec.code}|${task.subj.code.toUpperCase()}`;
    if (!byCourse.has(key)) byCourse.set(key, []);
    byCourse.get(key).push(task);
  }
  let merged = 0;
  for (const tasks of byCourse.values()) {
    if (tasks.length < 2) continue;
    const { sec, subj, qualified } = tasks[0];
    if (sectionChosenTeacher(sec, subj.code)) continue;
    const allRows = classes.filter(c => c.section === sec.code && c.subjectCode === subj.code);
    const teachers = [...new Set(allRows.map(c => c.instructor))];
    if (teachers.length !== 2) continue;
    const parts = teachers.map(name => ({
      name,
      fac: facultyByName(name),
      rows: allRows.filter(c => c.instructor === name),
      movable: allRows.filter(c => c.instructor === name).every(c => !fixed.has(c) && !c.locked)
    }));
    // Try keeping the PTFL (or higher-unit) instructor and moving the other part onto them.
    const pairsToTry = [[parts[0], parts[1]], [parts[1], parts[0]]].sort(([keepA], [keepB]) => {
      const ftA = keepA.fac?.status === 'Full-time' ? 1 : 0;
      const ftB = keepB.fac?.status === 'Full-time' ? 1 : 0;
      if (ftA !== ftB) return ftB - ftA;
      return keepB.rows.reduce((n, c) => n + classUnits(c), 0) - keepA.rows.reduce((n, c) => n + classUnits(c), 0);
    });
    for (const [keep, move] of pairsToTry) {
      if (!move.movable || !keep.fac || !move.fac) continue;
      if (!qualified.includes(keep.fac) || !facultyTeachesLevel(keep.fac, level)) continue;
      // Never transfer units from PTFL down to PT.
      if (move.fac.status === 'Full-time' && keep.fac.status === 'Part-time') continue;
      const moveUnits = move.rows.reduce((n, c) => n + classUnits(c), 0);
      const keepLoad = facultyLoadUnits(keep.name, classes) + concurrentLoadUnits(keep.name, termId);
      const moveLoad = facultyLoadUnits(move.name, classes) + concurrentLoadUnits(move.name, termId);
      if (keepLoad + moveUnits > facultyMaxUnits(keep.fac) + 0.001) continue;
      // Never pull a PTFL donor below their minimum or leave a PTFL teacher with 0 classes.
      if (move.fac.status === 'Full-time') {
        const minU = facultyMinUnits(move.fac, level);
        if (moveLoad >= minU - 0.001 && moveLoad - moveUnits < minU - 0.001) continue;
        if (!classes.some(c => c.instructor === move.name && !move.rows.includes(c))) continue;
      }
      const keepExisting = classes.concat(prepared.alongside).filter(c => c.instructor === keep.name);
      const fits = move.rows.every(c =>
        !facultyAvailabilityProblem(keep.name, c.day, c.startTime, c.endTime)
        && !keepExisting.some(o => o.day === c.day && timeToMinutes(o.startTime) < timeToMinutes(c.endTime)
          && timeToMinutes(c.startTime) < timeToMinutes(o.endTime))
      );
      if (!fits || !instructorGroupFits(keepExisting, move.rows, termId)) continue;
      // Check instructor gaps don't worsen severely (> 120m max wait).
      const beforeRows = classes.filter(c => c.instructor === keep.name || c.instructor === move.name);
      const afterRows = beforeRows.map(c => move.rows.includes(c) ? { ...c, instructor: keep.name } : c);
      const beforeStats = resourceGapStats(beforeRows, 'instructor');
      const afterStats = resourceGapStats(afterRows, 'instructor');
      const rescuesPtfl = move.fac.status === 'Part-time' && keep.fac.status === 'Full-time'
        && keepLoad < facultyMinUnits(keep.fac, level) - 0.001;
      if (!rescuesPtfl && afterStats.maxGap > Math.max(120, beforeStats.maxGap)) continue;
      move.rows.forEach(c => { c.instructor = keep.name; });
      merged++;
      break;
    }
  }
  return merged;
}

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
    const items = teaching
      ? buildInstructorGroups(classes, fixed, prepared).sort((a, b) => (bySection.get(b.task.sec.code) || 0) - (bySection.get(a.task.sec.code) || 0))
      : prepared.tasks.slice().sort((a, b) => (bySection.get(b.sec.code) || 0) - (bySection.get(a.sec.code) || 0))
        .map(task => {
          const group = classes.filter(c => c.section === task.sec.code && c.subjectCode === task.subj.code
            && classPart(c, task.subj, task.sec.program) === task.part);
          return { task, rows: group };
        });
    for (const { task, rows: group } of items) {
      const { sec, subj, sectionLevel } = task;
      if (teaching && sectionChosenTeacher(sec, subj.code)) continue;
      if (!group.length || group.some(c => fixed.has(c) || c.locked || c[field] !== group[0][field])) continue;
      const source = group[0][field];
      if (!teaching && source === sec.homeRoom) continue;
      const remaining = rows.get(source).filter(c => !group.includes(c));
      if (teaching && !remaining.length) continue;
      const saved = costs.get(source) - cost(remaining);
      const pool = teaching ? task.qualified : task.rooms;
      if (saved <= 0 && remaining.length && !pool.some(r => costs.get(teaching ? r.name : r.code) > 0)) continue;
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
        if (dest === source || !rows.has(dest) || !rows.get(dest).length || (!saved && remaining.length && !costs.get(dest))) continue;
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
        const closesRoom = !teaching && !remaining.length && next <= costs.get(dest) + saved + 30 ? 120 : 0;
        const delta = saved + costs.get(dest) - next + sameSectionRoom + closesRoom;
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
function exchangeResourceGroups(classes, fixed, prepared, polish = false) {
  const roomGroups = [];
  for (const task of prepared.tasks) {
    const { sec, subj, part } = task;
    const rows = classes.filter(c => c.section === sec.code && c.subjectCode === subj.code
      && classPart(c, subj, sec.program) === part);
    if (!rows.length || rows.some(c => fixed.has(c) || c.locked)) continue;
    roomGroups.push({ task, rows, units: rows.reduce((n,c) => n + classUnits(c), 0),
      minutes: rows.reduce((n,c) => n + classMinutes(c), 0) });
  }
  const teacherGroups = buildInstructorGroups(classes, fixed, prepared);
  const target = ROOM_WEEK_TARGET_HOURS[0] * 60;
  const staff = new Map(FACULTY.map(f => [f.name, f]));
  for (const field of ['instructor', 'room']) {
    const teaching = field === 'instructor';
    const groups = teaching ? teacherGroups : roomGroups;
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
        if (!instructorGroupFits(rest, group.rows, group.task.sec.termId)) return false;
        if (f.status === 'Full-time') {
          const courses = new Set(rest.map(c => subjectPrepKey(c.subjectCode, c.subjectTitle)));
          courses.add(subjectPrepKey(group.task.subj.code, group.task.subj.name));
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
    if (polish) movable.sort((a,b)=>scores.get(b.rows[0][field]).longest-scores.get(a.rows[0][field]).longest);
    let remainingChecks = polish ? 80000 : 240000;
    for (let pass = 0; pass < 5 && remainingChecks > 0; pass++) {
      let changed = false;
      for (let i = 0; i < movable.length && remainingChecks > 0; i++) {
        const a = movable[i], x = a.rows[0][field];
        const sx = scores.get(x), left = calendars.get(x).filter(c => !a.rows.includes(c));
        let best = null;
        function consider(y, b, bonus = 0) {
          const sy = scores.get(y);
          if (x === y || !sy || (teaching && !sx.idle && !sy.idle && b)) return;
          if (!teaching && b && a.minutes !== b.minutes) {
            const oldX = used(x,calendars.get(x)), oldY = used(y,calendars.get(y));
            const delta = a.minutes - b.minutes;
            const newX = oldX - delta, newY = oldY + delta;
            if (newX > roomWeekMaxHours(x)*60 || newY > roomWeekMaxHours(y)*60 ||
                (oldX >= target && newX < target) || (oldY >= target && newY < target)) return;
            if ((oldX < target && newX >= target) || (oldY < target && newY >= target)) bonus = 2;
            else if (Math.abs(newX-newY) >= Math.abs(oldX-oldY)) return;
          }
          // The final pass also permits neutral PTFL shortfalls for shorter gaps.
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
                || (!polish && after[0]**2 + after[1]**2 >= before[0]**2 + before[1]**2)) return;
            bonus = after[0]**2 + after[1]**2 < before[0]**2 + before[1]**2 ? 1 : 0;
          }
          const right = b ? calendars.get(y).filter(c => !b.rows.includes(c)) : calendars.get(y);
          if (!fits(a,y,right) || (b && !fits(b,x,left))) return;
          const nextX = b ? left.concat(b.rows) : left, nextY = right.concat(a.rows);
          const nx = score(nextX), ny = score(nextY);
          const long = sx.long + sy.long - nx.long - ny.long;
          const excess = sx.excess + sy.excess - nx.excess - ny.excess;
          const idle = sx.idle + sy.idle - nx.idle - ny.idle;
          if (polish && (idle<0 || Math.max(nx.longest,ny.longest)>Math.max(sx.longest,sy.longest))) return;
          if (Math.max(nx.longest, ny.longest) > Math.max(teaching ? 180 : 120, sx.longest, sy.longest)) return;
          const improved = long > 0 || (long === 0 && excess > 0) || (long === 0 && excess === 0 && idle > 0);
          if (!improved && !(bonus > 0 && long === 0 && excess === 0 && idle === 0)) return;
          const value = long * 1000000 + excess * 1000 + idle + bonus;
          if (value > (best?.value || 0)) best = {y,b,nextX,nextY,nx,ny,value};
        }
        // Minimize the largest PTFL shortfalls without creating a new underload.
        if (polish && teaching && staff.get(x)?.status === 'Part-time' && left.some(c=>!external.has(c))) {
          for (const f of a.task.qualified) {
            if (f.status !== 'Part-time' || !loads.has(f.name) || loads.get(f.name)+a.units>facultyMaxUnits(f)) continue;
            if (loads.get(f.name)+a.units <= loads.get(x)) consider(f.name,null);
          }
        }
        if (teaching && staff.get(x)?.status === 'Full-time' && left.some(c => !external.has(c))) {
          const minimum = f => facultyMinUnits(f, a.task.sectionLevel);
          const spare = loads.get(x) - minimum(staff.get(x));
          for (const f of a.task.qualified) {
            const y = f.name;
            if (!loads.has(y) || f.status !== 'Full-time') continue;
            if (loads.get(y) + a.units > facultyMaxUnits(f)) continue;
            const shortage = minimum(f) - loads.get(y);
            if (spare < a.units && (spare >= 0 || shortage < a.units || (!polish && spare + shortage <= a.units))) continue;
            if (polish && spare < 0 && spare + shortage <= a.units) {
              consider(y,null);
              continue;
            }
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
function compactCollegeDraft(prepared, seed, random, exhausted, order = null) {
  const sections = order ? order.map(sec => ({ sec })) : prepared.sections.map(sec => ({ sec, order: (sec.shift === 'AM' ? 0 : 1) + random() }))
    .sort((a, b) => a.order - b.order);
  if (generationWindows === COLLEGE_GENERATOR_WINDOWS) {
    sections.sort((a, b) => Number(prepared.weekly.get(b.sec.code) > NORMAL_COLLEGE_WEEK)
      - Number(prepared.weekly.get(a.sec.code) > NORMAL_COLLEGE_WEEK));
  }
  let classes = seed.slice();
  const missing = [];
  for (const { sec } of sections) {
    const tasks = prepared.tasks.filter(t => t.sec === sec);
    let best = null;
    for (let k = 0; k < (prepared.balanceDays ? 16 : 24); k++) {
      if (exhausted()) return null;
      // Try long blocks first on alternating repair attempts, then fill with shorter pairs.
      const ordered = (k || prepared.varyFirst) ? tasks.map(t => ({ ...t,
        options: random() - (prepared.longFirst && k % 2 === 0 ? t.partMinutes : 0) })) : tasks;
      const prioritizeLabs = prepared.labsFirst && k % 3 !== 2;
      const attempt = prioritizeLabs ? ordered.map(t => t.part === 'lab'
        ? { ...t, options: -1000 + t.rooms.length + t.options / 100 } : t) : ordered;
      // Vary the starting day pair across retries, even for the same section.
      const shuffle = prepared.balanceDays ? Math.floor(random() * 1000) : k;
      const rows = generateSmartBaselineSchedules({ seed: classes, prepared: { ...prepared, tasks: attempt }, shuffle, packRooms: !prioritizeLabs && k % 2 === 0 });
      const secRows = rows.filter(c => c.section === sec.code);
      const gaps = shsSectionGaps(secRows)
        .reduce((n, g) => n + (g.sectionBreak ? 0 : g.to - g.from), 0);
      const overflow = secRows.reduce((n, c) => n + shiftOverflowMinutes(sec, timeToMinutes(c.startTime), timeToMinutes(c.endTime)), 0);
      const minutes = UNASSIGNED_CLASSES.reduce((n, u) => n + u.minutes, 0);
      const balance = collegeDayBalance(secRows, prepared.weekly.get(sec.code));
      if (!best || (minutes - best.minutes || overflow - best.overflow || gaps - best.gaps || balance.shortfall - best.shortfall ||
          balance.concentration - best.concentration) < 0) {
        best = { rows, minutes, overflow, gaps, ...balance, unassigned: UNASSIGNED_CLASSES };
      }
      if (!minutes && !overflow && !gaps && (!prepared.balanceDays || (!balance.shortfall && balance.spread <= 30))) break;
    }
    classes = best.rows;
    missing.push(...best.unassigned);
  }
  UNASSIGNED_CLASSES = missing;
  return classes;
}

// Retry the sections competing for a scarce skill together. Other bookings remain fixed.
function rebuildBottlenecks(best, prepared, seed, measure, compare, random, exhausted) {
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
    for (let i = 0; i < 6 && !prepared.expired?.(); i++) {
      const order = sections.slice().sort((a, b) => demand(b) - demand(a));
      const draft = compactCollegeDraft({ ...subset, varyFirst: true }, fixed, random, exhausted, order);
      if (!draft) return;
      UNASSIGNED_CLASSES = outside.concat(UNASSIGNED_CLASSES);
      const candidate = measure(draft, true);
      if (compare(candidate, best) < 0) Object.assign(best, candidate);
    }
  }
}

// Transfer whole meetings together without changing any room or time.
// Pack rooms continuously toward 48–60h/week and drain lightly-used surplus rooms to 0h
// so AC/lights run continuously in active rooms and stay off in unused rooms.
function consolidateCollegeRooms(classes, prepared, fixed, termId, order = 0) {
  const goal = ROOM_WEEK_TARGET_HOURS[0] * 60;
  const other = concurrentClasses(termId);
  const peak = concurrentRoomMinutes(other);
  const used = new Map();
  const minutes = room => used.get(room) || 0;
  for (const c of classes) used.set(c.room, minutes(c.room) + classMinutes(c));
  const groups = prepared.tasks.map(({sec, subj, part, rooms}) => ({
    rooms, home: sec.homeRoom, rows: classes.filter(c => c.section === sec.code && c.subjectCode === subj.code &&
      classPart(c, subj, sec.program) === part)
  })).filter(({rows}) => rows.length && rows.every(c => !fixed.has(c) && !c.locked && c.room === rows[0].room));
  const bookings = classes.concat(other);
  const freeIn = (dest, rows) => !rows.some(c => bookings.some(o => o.room === dest && o.day === c.day &&
    o.startTime < c.endTime && o.endTime > c.startTime));
  const touchScore = (dest, rows) => rows.reduce((n, c) =>
    n + (bookings.some(o => o.room === dest && o.day === c.day && (o.endTime === c.startTime || o.startTime === c.endTime)) ? 1 : 0), 0);

  // Pass 1: Top up busiest under-target rooms toward >= 48h, draining lightest source rooms first.
  for (const dest of [...used.keys()].sort((a, b) => minutes(b) - minutes(a))) {
    if (minutes(dest) === 0 || minutes(dest) >= goal) continue;
    const moves = [];
    const candidates = groups.slice().sort((a, b) => {
      const ma = minutes(a.rows[0].room), mb = minutes(b.rows[0].room);
      const aUnder = ma < goal ? 0 : 1, bUnder = mb < goal ? 0 : 1;
      return (aUnder - bUnder) || (ma - mb) || (touchScore(dest, b.rows) - touchScore(dest, a.rows))
        || (order ? order * (classMinutes(a.rows[0]) - classMinutes(b.rows[0])) : 0);
    });
    for (const {rooms, rows, home} of candidates) {
      const src = rows[0].room;
      if (src === home || src === dest || minutes(src) === 0) continue;
      const size = rows.reduce((n, c) => n + classMinutes(c), 0);
      if ((minutes(src) >= goal && minutes(src) - size < goal)
          || minutes(dest) + size + (peak.get(dest) || 0) > roomWeekMaxHours(dest) * 60
          || !rooms.some(r => r.code === dest)) continue;
      if (!freeIn(dest, rows)) continue;
      moves.push({rows, src, size});
      rows.forEach(c => { c.room = dest; });
      used.set(src, minutes(src) - size);
      used.set(dest, minutes(dest) + size);
      if (minutes(dest) >= goal) break;
    }
    const emptiedRoom = moves.some(m => minutes(m.src) === 0);
    if (minutes(dest) < goal && !emptiedRoom) {
      for (const {rows, src, size} of moves) {
        rows.forEach(c => { c.room = src; });
        used.set(src, minutes(src) + size);
        used.set(dest, minutes(dest) - size);
      }
    }
  }

  // Pass 2: Drain remaining lightly-used rooms (< 48h) completely to 0h into active rooms,
  // choosing continuous back-to-back placements (minimizing AC/light on-off idle gaps).
  const lightRooms = [...used.keys()]
    .filter(r => minutes(r) > 0 && minutes(r) < goal)
    .sort((a, b) => minutes(a) - minutes(b));
  for (const src of lightRooms) {
    if (minutes(src) === 0 || minutes(src) >= goal) continue;
    const srcClasses = classes.filter(c => c.room === src);
    const srcGroups = groups.filter(g => g.rows[0].room === src && g.home !== src);
    const groupedCount = srcGroups.reduce((n, g) => n + g.rows.length, 0);
    // Only drain if every single class in src is unlocked/movable.
    if (groupedCount !== srcClasses.length) continue;
    const plan = [];
    const ordered = srcGroups.slice().sort((a, b) =>
      b.rows.reduce((n, c) => n + classMinutes(c), 0) - a.rows.reduce((n, c) => n + classMinutes(c), 0));
    const clashesRow = (a, b) => a.day === b.day && a.startTime < b.endTime && a.endTime > b.startTime;
    const groupByRow = new Map();
    for (const grp of groups) for (const r of grp.rows) groupByRow.set(r, grp);
    let ok = true;
    for (const g of ordered) {
      const size = g.rows.reduce((n, c) => n + classMinutes(c), 0);
      let bestDest = null, bestScore = Infinity;
      for (const r of g.rooms) {
        const dest = r.code;
        if (dest === src || minutes(dest) === 0) continue;
        if (minutes(dest) + size + (peak.get(dest) || 0) > roomWeekMaxHours(dest) * 60) continue;
        if (!freeIn(dest, g.rows)) continue;
        const destRows = bookings.filter(c => c.room === dest);
        const beforeGap = resourceGapCost(destRows, 'room');
        const afterGap = resourceGapCost(destRows.concat(g.rows.map(c => ({ ...c, room: dest }))), 'room');
        const gapDelta = afterGap - beforeGap;
        const hitsTarget = minutes(dest) < goal && minutes(dest) + size >= goal ? -400 : 0;
        const score = gapDelta + hitsTarget - touchScore(dest, g.rows) * 40 - minutes(dest) / 60;
        if (score < bestScore) { bestScore = score; bestDest = dest; }
      }
      if (bestDest) {
        plan.push({ rows: g.rows, from: src, dest: bestDest, size });
        g.rows.forEach(c => { c.room = bestDest; });
        used.set(src, minutes(src) - size);
        used.set(bestDest, minutes(bestDest) + size);
        continue;
      }
      // Bounded 1-hop swap: relocate one movable blocker from dest to another active room so g can move out of src.
      let hop = null;
      for (const r of g.rooms) {
        const dest = r.code;
        if (dest === src || minutes(dest) === 0) continue;
        if (other.some(o => o.room === dest && g.rows.some(row => clashesRow(o, row)))) continue;
        const hitting = classes.filter(c => c.room === dest && g.rows.some(row => clashesRow(c, row)));
        if (!hitting.length) continue;
        const hitGroups = new Set(hitting.map(c => groupByRow.get(c)));
        if (hitGroups.size !== 1 || hitGroups.has(undefined)) continue;
        const blocker = [...hitGroups][0];
        if (blocker.home === dest || blocker.rows.some(c => c.room !== dest)) continue;
        const bSize = blocker.rows.reduce((n, c) => n + classMinutes(c), 0);
        if (minutes(dest) - bSize + size + (peak.get(dest) || 0) > roomWeekMaxHours(dest) * 60) continue;
        const dest2Obj = blocker.rooms.find(r2 => {
          const d2 = r2.code;
          return d2 !== src && d2 !== dest && minutes(d2) > 0
            && minutes(d2) + bSize + (peak.get(d2) || 0) <= roomWeekMaxHours(d2) * 60
            && freeIn(d2, blocker.rows);
        });
        if (dest2Obj) {
          hop = { dest, blocker, bSize, dest2: dest2Obj.code };
          break;
        }
      }
      if (!hop) { ok = false; break; }
      plan.push({ rows: hop.blocker.rows, from: hop.dest, dest: hop.dest2, size: hop.bSize });
      hop.blocker.rows.forEach(c => { c.room = hop.dest2; });
      used.set(hop.dest, minutes(hop.dest) - hop.bSize);
      used.set(hop.dest2, minutes(hop.dest2) + hop.bSize);
      plan.push({ rows: g.rows, from: src, dest: hop.dest, size });
      g.rows.forEach(c => { c.room = hop.dest; });
      used.set(src, minutes(src) - size);
      used.set(hop.dest, minutes(hop.dest) + size);
    }
    if (!ok) {
      for (let i = plan.length - 1; i >= 0; i--) {
        const { rows, from, dest, size } = plan[i];
        rows.forEach(c => { c.room = from; });
        used.set(from, minutes(from) + size);
        used.set(dest, minutes(dest) - size);
      }
    }
  }
}

// One bounded pass over whole components. Keep paired meetings, teaching
// assignments, times, fixed bookings and weekly room targets intact.
function improveRoomFit(classes, fixed, prepared) {
  const rooms = new Map(ROOMS.map(r => [r.code, r]));
  const rows = new Map(), used = new Map(prepared.otherRooms);
  const minutes = code => used.get(code) || 0;
  for (const c of classes) {
    if (!rows.has(c.room)) rows.set(c.room, []);
    rows.get(c.room).push(c);
    used.set(c.room, minutes(c.room) + classMinutes(c));
  }
  const goal = ROOM_WEEK_TARGET_HOURS[0] * 60;
  const idle = list => collectResourceGaps(list, 'room').reduce((n, gap) => n + gap, 0);
  const clashes = (a, b) => a.day === b.day && a.startTime < b.endTime && b.startTime < a.endTime;
  let moves = 0;
  for (const { sec, subj, part, rooms: compatible } of prepared.tasks) {
    if (compatible.length < 2) continue;
    const group = classes.filter(c => c.section === sec.code && c.subjectCode === subj.code &&
      classPart(c, subj, sec.program) === part);
    const src = rooms.get(group[0]?.room);
    if (!src || src.code === sec.homeRoom || group.some(c => fixed.has(c) || c.locked || c.room !== src.code)) continue;
    const duration = group.reduce((n,c) => n + classMinutes(c), 0);
    const left = minutes(src.code) - duration;
    if (minutes(src.code) >= goal && left < goal) continue;
    const remaining = rows.get(src.code).filter(c => !group.includes(c));
    const neighbors = classes.filter(c => c.section === sec.code && !group.includes(c) &&
      group.some(g => g.day === c.day && (g.endTime === c.startTime || g.startTime === c.endTime)));
    const travel = room => neighbors.reduce((n,c) => n + roomTransferCost(room, rooms.get(c.room)), 0);
    const currentTravel = travel(src);
    const saved = idle(rows.get(src.code)) - idle(remaining);
    const savedCost = resourceGapCost(rows.get(src.code), 'room') - resourceGapCost(remaining, 'room');
    let best = null, bestGain = 0;
    for (const dest of compatible) {
      const target = rows.get(dest.code);
      if (dest.code === src.code || !target?.length || dest.cap > src.cap ||
          minutes(dest.code) + duration > roomWeekMaxHours(dest) * 60) continue;
      const shorter = currentTravel - travel(dest);
      if (shorter < 0 || group.some(g => target.some(c => clashes(g,c)) ||
          prepared.alongside.some(c => c.room === dest.code && clashes(g,c)))) continue;
      const moved = group.map(c => ({ ...c, room: dest.code }));
      const combined = target.concat(moved);
      const gapGain = saved + idle(target) - idle(combined);
      if (gapGain < 0 || savedCost + resourceGapCost(target, 'room') < resourceGapCost(combined, 'room')) continue;
      const consolidates = !remaining.length || (minutes(dest.code) < goal && minutes(dest.code) + duration >= goal);
      const gain = gapGain + shorter * 30 + (src.cap - dest.cap) * duration / 60 + (consolidates ? 60 : 0);
      if (gain > bestGain) { bestGain = gain; best = dest; }
    }
    if (!best) continue;
    for (const c of group) c.room = best.code;
    rows.set(src.code, remaining);
    rows.get(best.code).push(...group);
    used.set(src.code, left);
    used.set(best.code, minutes(best.code) + duration);
    moves++;
  }
  return moves;
}

function facultyLoadContext(classes, seed, prepared, termId) {
  const kept = new Set(seed);
  const meetings = new Map();
  for (const c of classes) meetings.set(c.instructor, (meetings.get(c.instructor) || 0) + 1);
  const loads = new Map(FACULTY.map(f => [f.name, facultyLoadUnits(f.name, classes) + concurrentLoadUnits(f.name, termId)]));
  const tasks = prepared.tasks.slice().sort((a,b) => a.options - b.options);
  return { kept, meetings, loads, tasks };
}

function rebalanceFacultyLoads(classes, seed, prepared, termId, ptflOnly = false) {
  const { kept, meetings, loads } = facultyLoadContext(classes, seed, prepared, termId);
  const instructorGroups = buildInstructorGroups(classes, kept, prepared).sort((a, b) => a.options - b.options);
  let count = 0;
  // First spread work, then close small deficits without leaving a donor with a token load.
  for (const finish of [false, true]) for (const { task, rows: group, units } of instructorGroups) {
    const { sec, subj } = task;
    if (sectionChosenTeacher(sec, subj.code)) continue;
    if (!group.length || group.some(c => kept.has(c) || c.locked || c.instructor !== group[0].instructor)) continue;
    const owner = FACULTY.find(f => f.name === group[0].instructor);
    // Protect the final PTFL course. PT work can move to an eligible PTFL teacher.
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
    const candidates = rankGenerationTeachers(task, rest, calendar, units).teachersToTry
      .sort((a, b) => priority(a) - priority(b) || Number(hasLimitedTeachingHours(b)) - Number(hasLimitedTeachingHours(a)) ||
        (finish ? -1 : 1) * ((loads.get(a.name) - facultyMinUnits(a, task.sectionLevel)) - (loads.get(b.name) - facultyMinUnits(b, task.sectionLevel)))).filter(f =>
      targets.includes(f) && group.every(c => calendar.canTeach(f, generationMeeting(c.day, timeToMinutes(c.startTime),
        timeToMinutes(c.endTime)), c.room, c.section, false)));
    let next = candidates[0];
    if (next && task.sectionLevel === 'tertiary') {
      // Removing a middle class can strand the donor as well as the recipient.
      const donor = rest.filter(c => c.instructor === owner.name);
      const need = t => t.status === 'Full-time' ? facultyMinUnits(t, task.sectionLevel) - loads.get(t.name) : 0;
      const loss = owner.status === 'Full-time' ? Math.max(0, need(owner) + units) - Math.max(0, need(owner)) : 0;
      let bestGain = -Infinity, bestMinutes = Infinity;
      next = null;
      for (const f of candidates) {
        const rows = donor.concat(rest.filter(c => c.instructor === f.name));
        const before = resourceGapStats(rows.concat(group), 'instructor');
        const after = resourceGapStats(rows.concat(group.map(c => ({ ...c, instructor: f.name }))), 'instructor');
        const rescuesPtfl = owner.status === 'Part-time' && f.status === 'Full-time' && need(f) > 0.001;
        if (rescuesPtfl) {
          if (after.maxGap > Math.max(120, before.maxGap)) continue;
        } else if (instructorWaitsWorsen(before, after) || after.excess > before.excess) continue;
        const relief = Math.min(units, Math.max(0, need(f)));
        const gain = relief - loss;
        const minutes = after.minutes - before.minutes;
        if (gain < -0.001 || (gain < 0.001 && minutes > 0)) continue;
        if (next && (priority(f) > priority(next) || gain < bestGain ||
            (gain === bestGain && minutes >= bestMinutes))) continue;
        next = f;
        bestGain = gain;
        bestMinutes = minutes;
      }
    }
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
// Moves complete course groups (keeping Lec + Lab together) without changing times or rooms.
function distributePartTimeLoads(classes, seed, prepared, termId) {
  const { kept, meetings, loads } = facultyLoadContext(classes, seed, prepared, termId);
  const instructorGroups = buildInstructorGroups(classes, kept, prepared).sort((a, b) => a.options - b.options);
  let count = 0;
  for (let pass = 0; pass < 3; pass++) {
    let moved = 0;
    for (const { task, rows: group, units } of instructorGroups) {
      const { sec, subj, sectionLevel } = task;
      if (sectionChosenTeacher(sec, subj.code)) continue;
      if (!group.length || group.some(c => kept.has(c) || c.locked || c.instructor !== group[0].instructor)) continue;
      const owner = facultyByName(group[0].instructor);
      if (!owner || owner.status !== 'Part-time') continue;
      if ((meetings.get(owner.name) || 0) <= group.length) continue;
      const ownerLoad = loads.get(owner.name) || 0;
      if (ownerLoad - units < 3 - 0.001) continue;
      const candidates = task.qualified.filter(f => {
        if (f === owner || f.status !== 'Part-time' || !facultyTeachesLevel(f, sectionLevel) || !isFacultyIncludedForTerm(f, termId)) return false;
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
        const slack = (loads.get(f.name) || 0) < 0.001 ? 60 : 0;
        return afterOwnerGap + afterDestGap <= beforeOwnerGap + beforeDestGap + slack;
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
// Reserve one component per incumbent. Augmenting paths can change which
// component they keep, without leaving an instructor empty.
function allocateFirstClasses(classes, fixed, prepared, termId) {
  const level = termSchoolLevel(termId), groups = [], movable = new Set();
  for (const { task, rows, units } of buildInstructorGroups(classes, fixed, prepared)) {
    const { sec, subj } = task;
    if (sec.subjectTeachers?.[subj.code.toUpperCase()]) continue;
    const owner = facultyByName(rows[0].instructor);
    if (!owner) continue;
    rows.forEach(c => movable.add(c));
    groups.push({ task, rows, owner, units });
  }
  const assigned = new Set(classes.map(c => c.instructor));
  const anchored = new Set(classes.filter(c => !movable.has(c)).map(c => c.instructor));
  const offers = new Map(), match = new Map(), loads = new Map();
  for (const f of FACULTY) loads.set(f,facultyLoadUnits(f.name,classes)+concurrentLoadUnits(f.name,termId));
  for (const f of FACULTY) {
    if (anchored.has(f.name)) continue;
    if (assigned.has(f.name)) {
      const own = groups.filter(g => g.owner === f).sort((a,b) => b.units-a.units);
      if (own.length) { offers.set(f,own); match.set(own[0],f); }
      continue;
    }
    if (!facultyTeachesLevel(f,level) || !isFacultyIncludedForTerm(f, termId)) continue;
    const used = loads.get(f);
    const other = prepared.alongside.filter(c => c.instructor === f.name);
    offers.set(f,groups.filter(g => {
      if (f.status === 'Part-time' && g.owner.status === 'Full-time') return false;
      if (g.owner.status === 'Full-time' && loads.get(g.owner)-g.units < facultyMinUnits(g.owner,level)-0.001) return false;
      if (!g.task.qualified.includes(f) || used + g.units > facultyMaxUnits(f) + 0.001) return false;
      if (!instructorGroupFits(other, g.rows, termId)) return false;
      if (f.status === 'Full-time' && new Set([
        ...other.map(c => subjectPrepKey(c.subjectCode, c.subjectTitle)),
        subjectPrepKey(g.task.subj.code, g.task.subj.name)
      ]).size > 4) return false;
      return g.rows.every(c => !facultyAvailabilityProblem(f.name,c.day,c.startTime,c.endTime) &&
        !other.some(r => r.day === c.day && timeToMinutes(r.startTime) < timeToMinutes(c.endTime)
          && timeToMinutes(c.startTime) < timeToMinutes(r.endTime)));
    }));
  }
  const loss = g => Math.max(0,g.units - Math.max(0,loads.get(g.owner)-facultyMinUnits(g.owner,level)));
  function place(f, seen) {
    const choices = offers.get(f).slice().sort((a,b) => loss(a)-loss(b) ||
      Number(a.owner.status === 'Full-time')-Number(b.owner.status === 'Full-time') ||
      loads.get(b.owner)-loads.get(a.owner) || a.units-b.units);
    for (const g of choices) {
      if (seen.has(g)) continue;
      const prior = match.get(g);
      // A previous match can consume surplus while other instructors are waiting.
      if ((!prior || prior === g.owner) && f !== g.owner && g.owner.status === 'Full-time' &&
          loads.get(g.owner)-g.units < facultyMinUnits(g.owner,level)-0.001) continue;
      seen.add(g);
      if (prior && !place(prior,seen)) continue;
      if (prior && prior !== g.owner) loads.set(g.owner,loads.get(g.owner)+g.units);
      match.set(g,f);
      if (f !== g.owner) loads.set(g.owner,loads.get(g.owner)-g.units);
      return true;
    }
    return false;
  }
  const waiting = [...offers.keys()].filter(f=>!assigned.has(f.name))
    .sort((a,b)=>Number(b.status==='Full-time')-Number(a.status==='Full-time') ||
      offers.get(a).length-offers.get(b).length ||
      (a.availableDays?.length || DAYS.length)-(b.availableDays?.length || DAYS.length));
  for (const f of waiting) place(f,new Set());
  let moved = 0;
  for (const [g,f] of match) if (g.owner !== f) {
    g.rows.forEach(c=>{ c.instructor = f.name; });
    moved++;
  }
  return moved;
}
// Slide a section's paired days together. Internal breaks, room hours,
// teacher loads and the duration of every meeting remain unchanged.
// Search compact orders for an entire pair of days. A paired component
// moves as one unit. Single meetings may sit at either end of the block.
function rebuildCollegeBlocks(classes,fixed,prepared,termId,flexible=false,peakOnly=false) {
  const bySection = classesBySection(classes);
  const byTask = new Map();
  for (const task of prepared.tasks) {
    if (!byTask.has(task.sec)) byTask.set(task.sec, []);
    byTask.get(task.sec).push(task);
  }
  const sections = [...byTask.keys()];
  const anchored = row => fixed.has(row) || row.locked;
  const start = c=>timeToMinutes(c.startTime), end = c=>timeToMinutes(c.endTime);
  const target = ROOM_WEEK_TARGET_HOURS[0]*60;
  const metrics = rows=>{
    const gaps=collectResourceGaps(rows,'instructor');
    return {count:gaps.filter(n=>n>60).length, over30:gaps.filter(n=>n>30).length,peak:Math.max(0,...gaps),
      cost:gaps.reduce((n,g)=>n+g+Math.max(0,g-120)**2,0)};
  };
  for (let pass=0;pass<(peakOnly ? 1 : 2);pass++) {
    let changed=false;
    for (const sec of flexible ? [...sections].reverse() : sections) {
      if (prepared.expired?.()) return;
      const current = bySection.get(sec.code) || [];
      if (current.every(anchored)) continue;
      const weekly=current.reduce((n,c)=>n+classMinutes(c),0);
      const balance=collegeDayBalance(current,weekly);
      const [open,close] = generationWindow(sec.shift, sec.code);
      const others=classes.filter(c=>c.section!==sec.code);
      const staff=new Set(current.map(c=>c.instructor));
      const affected=others.filter(c=>staff.has(c.instructor));
      const base=metrics(affected.concat(current));
      if (peakOnly && base.peak<=120) continue;
      const maxPeak=flexible ? metrics(classes).peak : base.peak;
      if (!base.over30 && balance.spread<=60) continue;
      const bookings=new Map(), totals=new Map(prepared.otherRooms);
      for (const c of others.concat(prepared.alongside)) {
        for (const key of ['i'+c.instructor,'r'+c.room]) {
          const id=c.day+'|'+key;
          if (!bookings.has(id)) bookings.set(id,[]);
          bookings.get(id).push([start(c),end(c)]);
        }
      }
      for (const c of classes) totals.set(c.room,(totals.get(c.room)||0)+classMinutes(c));
      const busy=(day,key,a,b)=>bookings.get(day+'|'+key)?.some(([x,y])=>x<b && a<y);
      const firstDays=new Set(current.filter(c=>start(c)===CLASS_DAY_START &&
        !others.some(r=>r.day===c.day && start(r)===CLASS_DAY_START)).map(c=>c.day));
      const blocks=COLLEGE_DAY_PAIRS.map(()=>[]);
      let valid=true;
      for (const task of byTask.get(sec)) {
        const rows=current.filter(c=>c.subjectCode===task.subj.code && classPart(c,task.subj,sec.program)===task.part);
        if (!rows.length || rows.length>2) { valid=false; break; }
        const index=COLLEGE_DAY_PAIRS.findIndex(pair=>rows.every(c=>pair.includes(c.day)));
        if (index<0) { valid=false; break; }
        rows.sort((a,b) => COLLEGE_DAY_PAIRS[index].indexOf(a.day) - COLLEGE_DAY_PAIRS[index].indexOf(b.day));
        blocks[index].push({rows,task,len:classMinutes(rows[0]), anchored:rows.some(anchored)});
      }
      if (!valid || blocks.flat().reduce((n,g)=>n+g.rows.length,0)!==current.length) continue;
      let winner=null, winnerRows=null, bestGain=0;
      const otherByTeacher = new Map();
      for (const c of others.concat(prepared.alongside)) {
        if (!otherByTeacher.has(c.instructor)) otherByTeacher.set(c.instructor, []);
        otherByTeacher.get(c.instructor).push(c);
      }
      function layouts(groups,index) {
        const days=COLLEGE_DAY_PAIRS[index], result=[];
        const paired=groups.filter(g=>g.rows.length===2), singles=groups.filter(g=>g.rows.length===1);
        if (singles.length>1 || paired.length>6) return result;
        const placements=new Map();
        function place(g,a) {
          if (!placements.has(g)) placements.set(g,new Map());
          const cache=placements.get(g);
          if (cache.has(a)) return cache.get(a);
          cache.set(a,null);
          const b=a+g.len, list=[];
          if (a<open || b>close) return null;
          for (const [i,c] of g.rows.entries()) {
            const day=g.rows.length===2 ? days[i] : (g.singleDay || c.day);
            if (anchored(c) && (c.day !== day || start(c) !== a || end(c) !== b)) return null;
            if (busy(day,'i'+c.instructor,a,b) ||
                facultyAvailabilityProblem(c.instructor,day,minutesToTime(a),minutesToTime(b))) return null;
            list.push({...c,day,startTime:minutesToTime(a),endTime:minutesToTime(b)});
          }
          if (list.some(c=>busy(c.day,'r'+c.room,a,b))) {
            if (g.anchored) return null;
            const room=g.task.rooms.find(r=>list.every(c=>!busy(c.day,'r'+r.code,a,b)) &&
              (totals.get(r.code)||0)+g.len*list.length<=roomWeekMaxHours(r.code)*60);
            if (!room) return null;
            list.forEach(c=>{c.room=room.code;});
          }
          const entries=list.map((c,i)=>[g.rows[i],c]);
          cache.set(a,entries);
          return entries;
        }
        function build(left,a,continuous,entries) {
          if (result.length>=140) return;
          if (!left.length) {
            if (days.some(d=>firstDays.has(d) && !entries.some(([,c])=>c.day===d && start(c)===CLASS_DAY_START))) return;
            result.push(entries);
            return;
          }
          for (const g of left) {
            if (g.rows.length===1 && entries.length && left.length>1) continue;
            const rest=left.filter(x=>x!==g);
            if (continuous+g.len<=MAX_STRETCH_MINUTES) {
              const placed=place(g,a);
              if (placed) build(rest,a+g.len,continuous+g.len,entries.concat(placed));
            }
            // Try every class boundary on a long day. The audit checks each paired day separately.
            const remaining=left.reduce((sum,item)=>sum+item.len,0);
            if (continuous && continuous+remaining>MAX_STRETCH_MINUTES &&
                remaining<=MAX_STRETCH_MINUTES && a+BREAK_MINUTES+remaining<=close) {
              const t=a+BREAK_MINUTES, placed=place(g,t);
              if (placed) build(rest,t+g.len,g.len,entries.concat(placed));
            }
          }
        }
        for (let a=open;a<=close && result.length<140;a+=30) build(groups,a,0,[]);
        return result;
      }
      function consider(entries) {
        if (entries.every(([c,next]) => c.day === next.day && c.startTime === next.startTime &&
            c.endTime === next.endTime && c.room === next.room)) return;
        const changes=new Map(entries), rows=current.map(c=>changes.get(c)||c);
        const next=metrics(affected.concat(rows));
        if (next.count>base.count || next.over30>base.over30 || next.peak>maxPeak || (peakOnly && next.peak>=base.peak)) return;
        const daily=collegeDayBalance(rows,weekly);
        if (daily.shortfall>balance.shortfall || daily.shortCount>balance.shortCount ||
            daily.spread>Math.max(60,balance.spread) || daily.unusedPairs>balance.unusedPairs) return;
        const gain=(base.count-next.count)*1e6 + (base.over30-next.over30)*1e5 +
          (base.peak-next.peak)*(peakOnly?1e6:1000) + base.cost-next.cost +
          (Math.max(60,balance.spread)-Math.max(60,daily.spread));
        if (gain<=bestGain) return;
        const use=new Map(totals);
        for (const [old,c] of entries) {
          use.set(old.room,use.get(old.room)-classMinutes(old));
          use.set(c.room,(use.get(c.room)||0)+classMinutes(c));
        }
        for (const [room,n] of use) if ((!flexible && n<target && totals.get(room)>=target) || n>roomWeekMaxHours(room)*60) return;
        if (shsSectionGaps(rows).some(g => !g.sectionBreak)) return;
        const changedStaff = new Set(entries.map(([, c]) => c.instructor));
        for (const name of changedStaff) {
          if (!instructorGroupFits(otherByTeacher.get(name) || [], rows.filter(c => c.instructor === name), termId)) return;
        }
        winner = entries;
        winnerRows = rows;
        bestGain = gain;
      }
      for (const [i,block] of blocks.entries()) {
        if (!block.length) continue;
        for (const entries of layouts(block,i)) consider(entries);
        if (balance.spread<=60) continue;
        for (const single of block.filter(g=>!g.anchored && g.rows.length===1)) {
          const left=layouts(block.filter(g=>g!==single),i);
          for (const [j,pair] of COLLEGE_DAY_PAIRS.entries()) for (const singleDay of pair) {
            if (j===i) continue;
            const right=layouts(blocks[j].concat({...single,singleDay}),j);
            for (const l of left.slice(0,12)) for (const r of right.slice(0,12)) consider(l.concat(r));
          }
        }
        for (let j=i+1;j<blocks.length;j++) for (const a of block) for (const b of blocks[j]) {
          if (a.anchored || b.anchored || a.rows.length!==2 || b.rows.length!==2 || a.len===b.len) continue;
          const left=block.map(g=>g===a?b:g), right=blocks[j].map(g=>g===b?a:g);
          const sum=list=>list.reduce((n,g)=>n+g.len*g.rows.length,0);
          if (Math.abs(sum(left)-sum(right))>=Math.abs(sum(block)-sum(blocks[j]))) continue;
          const x=layouts(left,i).slice(0,10), y=layouts(right,j).slice(0,10);
          for (const l of x) for (const r of y) consider(l.concat(r));
        }
      }
      if (winner) {
        const check = auditTimetable(others.concat(winnerRows), termId);
        if (!check.errors.length && !check.gaps && !check.missingMinutes) {
          for (const [old,c] of winner) if (!anchored(old)) Object.assign(old,c);
          changed=true;
        }
      }
    }
    if (!changed) break;
  }
}
// Try complete teaching groups at fixed room/time slots, starting with
// instructors still waiting longer than two hours.
function shortenPeakWait(classes,fixed,prepared,termId,threshold=120,prioritizeLoad=false) {
  const groups = buildInstructorGroups(classes, fixed, prepared)
    .filter(({ task }) => !sectionChosenTeacher(task.sec, task.subj.code))
    .map(({ task, rows, units }) => ({ rows, qualified: task.qualified, units }));
  const alongsideByTeacher = new Map();
  for (const c of prepared.alongside) {
    if (!alongsideByTeacher.has(c.instructor)) alongsideByTeacher.set(c.instructor, []);
    alongsideByTeacher.get(c.instructor).push(c);
  }
  const withinPreps = (fac, existing, incoming) => {
    if (fac.status !== 'Full-time') return true;
    const codes = new Set();
    for (const c of existing) if (c.subjectCode) codes.add(subjectPrepKey(c.subjectCode, c.subjectTitle));
    for (const c of incoming) if (c.subjectCode) codes.add(subjectPrepKey(c.subjectCode, c.subjectTitle));
    return codes.size <= 4;
  };
  const gaps=list=>collectResourceGaps(list,'instructor');
  for (let pass=0;pass<12;pass++) {
    const lists=new Map(), loads=new Map();
    for (const c of classes) {
      if (!lists.has(c.instructor)) lists.set(c.instructor,[]);
      lists.get(c.instructor).push(c);
    }
    const waits=new Map();
    for (const f of includedFacultyForTerm(termId, 'tertiary')) {
      const list = lists.get(f.name) || [];
      lists.set(f.name, list);
      waits.set(f.name, gaps(list));
      loads.set(f.name, facultyLoadUnits(f.name, list) + concurrentLoadUnits(f.name, termId));
    }
    for (const [name,list] of lists) {
      if (!waits.has(name)) {
        waits.set(name,gaps(list));
        loads.set(name,facultyLoadUnits(name,list)+concurrentLoadUnits(name,termId));
      }
    }
    let winner=null, best=0;
    for (const a of groups) {
      if (prepared.expired?.()) return;
      const x=a.rows[0].instructor, fx=facultyByName(x);
      if (!fx || (!prioritizeLoad && !(waits.get(x) || []).some(t=>t>threshold))) continue;
      const left=(lists.get(x) || []).filter(c=>!a.rows.includes(c));
      const leftWithOther = left.concat(alongsideByTeacher.get(x) || []);
      for (const fy of a.qualified) {
        const y=fy.name;
        if (x===y || !facultyTeachesLevel(fy,'tertiary') || !isFacultyIncludedForTerm(fy, termId)) continue;
        const listY = lists.get(y) || [];
        const old=(waits.get(x) || []).concat(waits.get(y) || []);
        const otherY = alongsideByTeacher.get(y) || [];
        for (const b of [null,...groups.filter(g=>g.rows[0].instructor===y && g.qualified.includes(fx))]) {
          if (!b && !left.length) continue;
          const delta=a.units-(b?.units||0);
          // A PT increase would invalidate the entire batch, including earlier improvements.
          if (fx.status !== fy.status && (fx.status === 'Full-time' ? delta : -delta) > 0.001) continue;
          const loadX = loads.get(x) || 0, loadY = loads.get(y) || 0;
          if (loadX-delta>facultyMaxUnits(fx)+0.001 || loadY+delta>facultyMaxUnits(fy)+0.001) continue;
          const deficit=(f,n)=>f.status==='Full-time'?Math.max(0,facultyMinUnits(f,'tertiary')-(loads.get(f.name)||0)-n):0;
          const relief=deficit(fx,0)+deficit(fy,0)-deficit(fx,-delta)-deficit(fy,delta);
          if (relief < -0.001 || (prioritizeLoad && relief < 0.001)) continue;
          if (Number(deficit(fx,-delta)>0)+Number(deficit(fy,delta)>0)>
              Number(deficit(fx,0)>0)+Number(deficit(fy,0)>0)) continue;
          const right=listY.filter(c=>!b?.rows.includes(c));
          const rightWithOther = right.concat(otherY);
          const fits=(rows,name,list)=>rows.every(c=>!facultyAvailabilityProblem(name,c.day,c.startTime,c.endTime) &&
            !list.some(r=>r.day===c.day && timeToMinutes(r.startTime)<timeToMinutes(c.endTime) && timeToMinutes(r.endTime)>timeToMinutes(c.startTime)));
          if (!fits(a.rows,y,rightWithOther) || (b && !fits(b.rows,x,leftWithOther))) continue;
          if (!withinPreps(fy, rightWithOther, a.rows) || (b && !withinPreps(fx, leftWithOther, b.rows))) continue;
          if (!instructorGroupFits(rightWithOther, a.rows, termId) || (b && !instructorGroupFits(leftWithOther, b.rows, termId))) continue;
          const changes=new Map(a.rows.map(c=>[c,{...c,instructor:y}]));
          if (b) for (const c of b.rows) changes.set(c,{...c,instructor:x});
          const next=gaps(left.concat(right,[...changes.values()]));
          const oldMax = Math.max(0,...old), nextMax = Math.max(0,...next);
          if (nextMax > (prioritizeLoad ? Math.max(120, oldMax) : oldMax)) continue;
          const cutsExtremePeak = !prioritizeLoad && threshold >= 120 && oldMax > 120 && nextMax < oldMax;
          const over60Worse = next.filter(n=>n>60).length > old.filter(n=>n>60).length;
          const over30Worse = next.filter(n=>n>30).length > old.filter(n=>n>30).length;
          const oldSum = old.reduce((s,t)=>s+t,0), nextSum = next.reduce((s,t)=>s+t,0);
          if (over60Worse) continue;
          if (over30Worse && ((!cutsExtremePeak && !prioritizeLoad) || nextSum > oldSum + 60)) continue;
          const cost=values=>values.reduce((n,t)=>n+Math.max(0,t-threshold)**2+
            (threshold===30 && t>30 ? 10000 : 0),0);
          const waitGain=cost(old)-cost(next) + (cutsExtremePeak ? (oldMax - nextMax) * 500 : 0);
          if (prioritizeLoad && nextSum > oldSum + 60) continue;
          const gain=prioritizeLoad ? relief * 10000 + (60 + oldSum - nextSum) : waitGain;
          if (gain<=best) continue;
          winner=changes; best=gain;
        }
      }
    }
    if (!winner) break;
    const trial=classes.map(c=>winner.get(c)||c);
    if (auditTimetable(trial,termId).errors.length) break;
    for (const [c,r] of winner) c.instructor=r.instructor;
  }
}
function slidePairedDays(classes, fixed, prepared) {
  const external = prepared.alongside;
  const sections = new Set(prepared.tasks.map(t=>t.sec));
  const early = rows=>new Set(rows.filter(c=>timeToMinutes(c.startTime)===CLASS_DAY_START).map(c=>c.day)).size;
  const score = (rows,key)=>{
    const gaps=collectResourceGaps(rows,key);
    return [gaps.filter(t=>t>60).length,gaps.filter(t=>t>30).length,
      Math.max(0,...gaps),gaps.reduce((a,b)=>a+b,0)];
  };
  for (const sec of sections) for (const days of COLLEGE_DAY_PAIRS) {
    const block=classes.filter(c=>c.section===sec.code && days.includes(c.day));
    if (!block.length || block.some(c=>fixed.has(c)||c.locked)) continue;
    const [open,close] = generationWindow(sec.shift, sec.code);
    const from=Math.min(...block.map(c=>timeToMinutes(c.startTime)));
    const to=Math.max(...block.map(c=>timeToMinutes(c.endTime)));
    const rest=classes.filter(c=>!block.includes(c));
    const affected=rest.filter(c=>days.includes(c.day) && block.some(b=>b.instructor===c.instructor || b.room===c.room));
    const busy=affected.concat(external);
    const metrics = rows=>['instructor','room'].flatMap(k=>score(affected.concat(rows),k));
    const base=metrics(block), starts=early(classes);
    if (!base[1] && !base[5]) continue;
    let best=0, winner;
    for (let delta=open-from; delta<=close-to; delta+=30) {
      if (!delta) continue;
      const shifted=block.map(c=>({...c,startTime:minutesToTime(timeToMinutes(c.startTime)+delta),
        endTime:minutesToTime(timeToMinutes(c.endTime)+delta)}));
      if (shifted.some(c=>facultyAvailabilityProblem(c.instructor,c.day,c.startTime,c.endTime) ||
        busy.some(r=>r.day===c.day && (r.room===c.room || r.instructor===c.instructor) &&
          timeToMinutes(r.startTime)<timeToMinutes(c.endTime) && timeToMinutes(r.endTime)>timeToMinutes(c.startTime)))) continue;
      if (early(rest.concat(shifted))<starts) continue;
      const next=metrics(shifted);
      if (next.some((v,i)=>v>base[i])) continue;
      const gain=base.reduce((sum,v,i)=>sum+(v-next[i])*[10000,1000,1,1][i%4],0);
      if (gain>best) { best=gain; winner=shifted; }
    }
    if (winner) block.forEach((c,i)=>Object.assign(c,winner[i]));
  }
}
// Move complete components at the edges of compact days.
function refineCollegeDays(classes, fixed, prepared, termId, flexible = false) {
  const audit = auditTimetable(classes, termId);
  if (audit.errors.length || audit.gaps || audit.missingMinutes) return 0;
  const groups = [];
  for (const task of prepared.tasks) {
    const {sec,subj,part} = task;
    const rows = classes.filter(c => c.section === sec.code && c.subjectCode === subj.code &&
      classPart(c,subj,sec.program) === part);
    if (!rows.length || rows.length > 2 || rows.some(c => fixed.has(c) || c.locked ||
        c.instructor !== rows[0].instructor || classMinutes(c) !== classMinutes(rows[0]))) continue;
    groups.push({task,rows});
  }
  const bySection = new Map();
  for (const group of groups) {
    const code = group.task.sec.code;
    if (!bySection.has(code)) bySection.set(code,[]);
    bySection.get(code).push(group);
  }
  const openings = list => new Set(list.filter(c=>timeToMinutes(c.startTime)===CLASS_DAY_START).map(c=>c.day)).size;
  const idle = (list,field) => {
    const gaps = collectResourceGaps(list,field);
    return [gaps.filter(n=>n>60).length, gaps.filter(n=>n>30).length, Math.max(0,...gaps),
      gaps.reduce((n,t)=>n+t+2*Math.max(0,t-30)+4*Math.max(0,t-60)+6*Math.max(0,t-120),0)];
  };
  let changes = 0;
  for (const coverage of [true,false]) for (const {task,rows} of groups) {
    const {sec,subj} = task, owner = rows[0].instructor;
    const teachers = coverage ? task.qualified.filter(f=>facultyTeachesLevel(f,'tertiary') &&
      !classes.some(c=>c.instructor===f.name)).sort((a,b)=>(a.availableDays?.length||6)-(b.availableDays?.length||6)).map(f=>f.name) : [owner];
    if (!teachers.length) continue;
    const rest = classes.filter(c=>!rows.includes(c));
    if (!teachers.length || (coverage && (sectionChosenTeacher(sec,subj.code) ||
        !rest.some(c=>c.instructor===owner)))) continue;
    const section = rest.filter(c=>c.section===sec.code);
    const duration = classMinutes(rows[0]);
    const weekly = section.concat(rows).reduce((n,c)=>n+classMinutes(c),0);
    const before = collegeDayBalance(section.concat(rows),weekly);
    const [open,close] = generationWindow(sec.shift, sec.code);
    const occupied = rest.concat(prepared.alongside);
    const original = rows.map(c=>({...c}));
    const staff = rest.filter(c=>c.instructor===owner);
    const rooms = rest.filter(c=>rows.some(r=>r.room===c.room));
    const oldStaff = idle(staff.concat(rows),'instructor'), oldRooms = idle(rooms.concat(rows),'room');
    const early = openings(classes);
    let best = null;
    // Exchange complete time slots within a section. The two rooms can
    // follow their original slots when both subjects fit those rooms.
    for (const peer of bySection.get(sec.code)) {
      const other = peer.rows;
      if (other===rows || peer.task.sec.code!==sec.code || other.length!==rows.length) continue;
      const unequal = classMinutes(other[0])!==duration;
      if (unequal && before.spread<=60) continue;
      const swap = (list,slots,keepRoom) => list.map((c,i)=>{
        const slot=slots[i], len=classMinutes(c);
        const atStart=!section.concat(rows).some(r=>r.day===slot.day && timeToMinutes(r.startTime)<timeToMinutes(slot.startTime));
        const start=atStart ? timeToMinutes(slot.endTime)-len : timeToMinutes(slot.startTime);
        return {...c,day:slot.day,startTime:minutesToTime(start),endTime:minutesToTime(start+len),
          room:keepRoom ? c.room : slot.room};
      });
      const remaining = rest.filter(c=>!other.includes(c));
      for (const instructor of teachers) for (const keepRoom of unequal ? [true] : [false,true]) {
        const trial = swap(rows,other,keepRoom), peerTrial = swap(other,rows,keepRoom);
        trial.forEach(c=>{ c.instructor=instructor; });
        const proposal = trial.concat(peerTrial);
        let balanceGain = 0;
        if (unequal) {
          const after = collegeDayBalance(section.filter(c=>!other.includes(c)).concat(proposal),weekly);
          if (after.spread>=before.spread || after.shortfall>before.shortfall ||
              openings(remaining.concat(proposal))<early) continue;
          balanceGain = (before.spread-after.spread)*1000;
        }
        if (proposal.some(c=>facultyAvailabilityProblem(c.instructor,c.day,c.startTime,c.endTime) ||
          remaining.some(r=>r.day===c.day && (r.room===c.room || r.instructor===c.instructor) &&
            timeToMinutes(r.startTime)<timeToMinutes(c.endTime) && timeToMinutes(r.endTime)>timeToMinutes(c.startTime)))) continue;
        let gain = coverage ? 1000000 : balanceGain;
        for (const field of ['instructor','room']) {
          const affected = new Set(rows.concat(other).map(c=>c[field]));
          const base = remaining.filter(c=>affected.has(c[field]));
          const old = idle(base.concat(rows,other),field), next = idle(base.concat(proposal),field);
          if (!coverage && next.some((v,i)=>v>old[i])) { gain=-1; break; }
          gain += old[3]-next[3];
        }
        if (gain <= (best?.gain || 0)) continue;
        const check = auditTimetable(remaining.concat(proposal),termId);
        if (!check.errors.length && !check.gaps && !check.missingMinutes)
          best = {gain,trial,other,peerTrial};
      }
    }
    for (const days of rows.length===2 ? COLLEGE_DAY_PAIRS : DAYS.map(d=>[d])) {
      const edges = section.filter(c=>c.day===days[0]);
      const starts = edges.length ? new Set(edges.flatMap(c=>[timeToMinutes(c.endTime),timeToMinutes(c.startTime)-duration]))
        : Array.from({length:Math.max(0,1+Math.floor((close-open-duration)/30))},(_,i)=>open+30*i);
      for (const start of starts) for (const instructor of teachers) {
        const end = start+duration;
        if (start<open || end>close) continue;
        const trial = rows.map((c,i)=>({...c,day:days[i],startTime:minutesToTime(start),endTime:minutesToTime(end),instructor}));
        if (trial.some(c=>facultyAvailabilityProblem(instructor,c.day,c.startTime,c.endTime) ||
          occupied.some(r=>r.day===c.day && (r.section===sec.code || r.instructor===instructor) &&
            timeToMinutes(r.startTime)<end && timeToMinutes(r.endTime)>start))) continue;
        const free = room=>trial.every(c=>!occupied.some(r=>r.room===room && r.day===c.day &&
          timeToMinutes(r.startTime)<end && timeToMinutes(r.endTime)>start));
        let affectedRooms = rooms;
        if (trial.some(c=>!free(c.room))) {
          if (!flexible || (!coverage && before.spread<=60) || sec.homeRoom===rows[0].room) continue;
          const replacement = task.rooms.find(r=>free(r.code));
          if (!replacement) continue;
          trial.forEach(c=>{ c.room=replacement.code; });
          affectedRooms = rest.filter(c=>c.room===replacement.code || rows.some(r=>r.room===c.room));
        }
        const balance = collegeDayBalance(section.concat(trial),weekly);
        if (balance.spread>before.spread || balance.shortfall>before.shortfall ||
            balance.unusedPairs>before.unusedPairs || openings(rest.concat(trial))<early) continue;
        const ns = idle(staff.concat(trial),'instructor'), nr = idle(affectedRooms.concat(trial),'room');
        const baseline = affectedRooms===rooms ? oldRooms : idle(affectedRooms.concat(rows),'room');
        const improvedDay = balance.spread < before.spread && before.spread > 60;
        if (!coverage && (ns.some((n,i)=>n>oldStaff[i]) ||
            nr.some((n,i)=>n>baseline[i] && (!improvedDay || i===0 || i===2)))) continue;
        const gain = (coverage ? 1000000 : 0) + (before.spread-balance.spread)*1000 +
          oldStaff[3]-ns[3]+baseline[3]-nr[3];
        if (gain <= (best?.gain ?? (coverage ? -1 : 0))) continue;
        const check = auditTimetable(rest.concat(trial),termId);
        if (!check.errors.length && !check.gaps && !check.missingMinutes) best = {gain,trial};
      }
    }
    if (!best) continue;
    const previous = best.other?.map(c=>({...c}));
    best.other?.forEach((c,i)=>Object.assign(c,best.peerTrial[i]));
    rows.forEach((c,i)=>Object.assign(c,best.trial[i]));
    if (generatedDraftProblem(classes,termId)) {
      rows.forEach((c,i)=>Object.assign(c,original[i]));
      best.other?.forEach((c,i)=>Object.assign(c,previous[i]));
    }
    else changes++;
  }
  return changes;
}
// A part-time assignment may be the only common-time fit. Recheck the pair
// against underloaded PTFL instructors without moving any other classes.
function improveCollegePairLoads(classes, fixed, prepared, termId, before) {
  const sections = classesBySection(classes);
  let transfers = 0;
  for (const task of prepared.tasks) {
    if (prepared.expired?.() || !before.ptflBelowMin) break;
    const { sec, subj, part } = task;
    if (sectionChosenTeacher(sec, subj.code) || !task.qualified.some(f => f.status === 'Full-time')) continue;
    const pair = (sections.get(sec.code) || []).filter(c => c.subjectCode === subj.code &&
      classPart(c, subj, sec.program) === part);
    if (pair.length !== 2 || pair.some(c => fixed.has(c) || c.locked) ||
        facultyByName(pair[0].instructor)?.status !== 'Part-time') continue;
    const rest = classes.filter(c => !pair.includes(c));
    const calendar = createPlacementCalendar(termId, rest, prepared);
    const units = pair.reduce((total,c) => total + classUnits(c), 0);
    const ranking = rankGenerationTeachers(task, rest, calendar, units);
    const candidates = ranking.teachersToTry.filter(f => f.status === 'Full-time' && ranking.belowMinimum(f));
    if (!candidates.length) continue;
    const days = [pair.map(c => c.day)], lengths = pair.map(classMinutes);
    for (const flexible of [false, true]) {
      const search = collegePlacementSearch(sec, calendar, task.rooms, days, lengths, null, pair[0].room, flexible, subjectPrepKey(subj.code, subj.name));
      const placement = search(candidates, false);
      if (!placement) continue;
      const trial = pair.map((c,i) => ({ ...c, instructor: placement.teacherObj.name,
        startTime: placement.meetings[i].start, endTime: placement.meetings[i].end }));
      const after = verifyGeneratedSchedule(rest.concat(trial), prepared.tasks, termId);
      if (!preservesScheduleQuality(before, after) || after.ptflDeficit >= before.ptflDeficit - 0.001) continue;
      pair.forEach((c,i) => Object.assign(c, trial[i]));
      before = after;
      transfers++;
      break;
    }
  }
  return transfers;
}

// Once the matching-time plan is settled, try changing only one day at a time.
// Rooms, instructors, durations and partner days stay attached to the meetings.
function improveCollegePairTimes(classes, fixed, prepared, termId) {
  const sections = classesBySection(classes);
  const partner = new Map();
  for (const { sec, subj, part } of prepared.tasks) {
    const pair = (sections.get(sec.code) || []).filter(c => c.subjectCode === subj.code &&
      classPart(c, subj, sec.program) === part);
    if (pair.length !== 2 || collegePairDay(pair[0].day) !== pair[1].day) continue;
    for (const c of pair) {
      if (!fixed.has(c) && !c.locked) partner.set(c, c === pair[0] ? pair[1] : pair[0]);
    }
  }
  const start = c => timeToMinutes(c.startTime);
  const finish = c => timeToMinutes(c.endTime);
  const gaps = rows => shsSectionGaps(rows).filter(g => !g.sectionBreak);
  const gapMinutes = list => list.reduce((n, g) => n + g.to - g.from, 0);
  let changes = 0;
  for (const day of DAYS) {
    const today = classes.filter(c => c.day === day);
    for (const sec of prepared.sections) {
      if (prepared.expired?.()) return changes;
      const rows = today.filter(c => c.section === sec.code).sort((a,b) => start(a) - start(b));
      if (!rows.some(c => partner.has(c))) continue;
      const others = today.filter(c => c.section !== sec.code);
      const staff = new Set(rows.map(c => c.instructor));
      const affected = others.filter(c => staff.has(c.instructor));
      const before = resourceGapStats(affected.concat(rows), 'instructor');
      const oldGaps = gaps(rows);
      if (!before.over30 && !oldGaps.length) continue;
      const calendar = createPlacementCalendar(termId, others, prepared);
      const [open, close] = generationWindow(sec.shift, sec.code);
      const preserveOpening = start(rows[0]) === CLASS_DAY_START && !others.some(c => start(c) === CLASS_DAY_START);
      const allowed = rows.map(c => {
        const times = new Set([start(c)]);
        if (!partner.has(c)) return times;
        const teacher = facultyByName(c.instructor), length = classMinutes(c);
        for (let t = open; t + length <= close; t += 30) {
          if (calendar.canTeach(teacher, generationMeeting(day,t,t+length), c.room, sec.code, false)) times.add(t);
        }
        return times;
      });
      let best = null;
      function consider(times) {
        if (times.some((t,i) => !allowed[i].has(t)) ||
            (preserveOpening && !times.includes(CLASS_DAY_START))) return;
        const trial = rows.map((c,i) => ({ ...c, startTime: minutesToTime(times[i]),
          endTime: minutesToTime(times[i] + classMinutes(c)) }));
        const blocks = [];
        for (const c of trial) {
          const from = start(c), to = finish(c);
          if (blocks.some(([s,e]) => s < to && e > from) || !sectionGetsBreakIn(blocks,from,to)) return;
          blocks.push([from,to]);
        }
        const nextGaps = gaps(trial);
        if (nextGaps.length > oldGaps.length || gapMinutes(nextGaps) > gapMinutes(oldGaps)) return;
        const fixesStudentGap = nextGaps.length < oldGaps.length || gapMinutes(nextGaps) < gapMinutes(oldGaps);
        const after = resourceGapStats(affected.concat(trial), 'instructor');
        if (fixesStudentGap) {
          if (after.maxGap > Math.max(120, before.maxGap)) return;
        } else {
          if (instructorWaitsWorsen(before,after) || after.minutes > before.minutes || after.excess > before.excess) return;
          if (after.over30 === before.over30 && after.over60 === before.over60 &&
              after.maxGap === before.maxGap && after.excess === before.excess) return;
        }
        // Multiple meetings taught by one instructor must also fit together.
        if (staff.size < rows.length && [...staff].some(name => !instructorGroupFits(
            affected.concat(prepared.alongside).filter(c => c.instructor === name),
            trial.filter(c => c.instructor === name), termId))) return;
        const offsets = rows.map((c,i) => partner.has(c) ? Math.abs(times[i] - start(partner.get(c))) : 0);
        const score = [nextGaps.length, gapMinutes(nextGaps), after.maxGap, after.excess,
          after.over60, after.over30, offsets.filter(Boolean).length, offsets.reduce((a,b) => a+b,0), after.minutes];
        const diff = best && score.findIndex((v,i) => v !== best.score[i]);
        if (!best || (diff >= 0 && score[diff] < best.score[diff])) best = { trial, score };
      }
      // An isolated move can fill a hole. For a packed day, shift or reorder
      // contiguous lessons together so that moving one never strands students.
      const times = rows.map(start);
      for (const [i, choices] of allowed.entries()) {
        for (const t of choices) if (t !== times[i]) consider(times.map((old,j) => i === j ? t : old));
      }
      const duration = rows.reduce((sum,c) => sum + classMinutes(c), 0);
      const order = rows.map((_,i) => i);
      function pack(indices) {
        for (let first = open; first + duration <= close; first += 30) {
          const starts = [];
          let t = first;
          for (const i of indices) {
            starts[i] = t;
            t += classMinutes(rows[i]);
          }
          consider(starts);
        }
      }
      if (rows.length > 1 && duration <= MAX_STRETCH_MINUTES) {
        pack(order);
        for (const i of order) for (const j of order) {
          if (i === j || !partner.has(rows[i])) continue;
          const reordered = order.slice();
          reordered.splice(i,1);
          reordered.splice(j,0,i);
          pack(reordered);
        }
      }
      if (best) {
        rows.forEach((c,i) => {
          if (!partner.has(c)) return;
          c.startTime = best.trial[i].startTime;
          c.endTime = best.trial[i].endTime;
        });
        changes++;
      }
    }
  }
  return changes;
}

function losesScheduledHours(candidate, best) {
  return candidate.unassigned.some(u => u.minutes > (best.unassigned.find(old =>
    old.section === u.section && old.subjectCode === u.subjectCode && old.part === u.part)?.minutes || 0));
}

// Retry one blocker, then two related groups together, without disturbing locks.
function repairUnplacedClasses(best, seed, activeTerm, replan, compare, exhausted) {
  const repairs = [];
  const kept = new Set(seed);
  const partOf = c => {
    const sec = ACADEMIC_SECTIONS.find(s => s.code === c.section && s.termId === activeTerm.id);
    const subj = sec && curriculumSubjectFor(sec, c.subjectCode, activeTerm.id);
    return subj ? classPart(c, subj, sec.program) : 'lec';
  };

  for (const missing of best.unassigned.slice()) {
    if (exhausted()) break;
    if (!best.unassigned.some(u => u.section === missing.section && u.code === missing.code)) continue;
    const qualified = new Set(FACULTY.filter(f => !facultySetupIssues(f).length && isFacultyQualified(f, (missing.subjectCode || '').toUpperCase())).map(f => f.name));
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
      if (exhausted()) break;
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

function repairSectionGaps(best, seed, activeTerm, replan, compare, repairs, exhausted) {
  const kept = new Set(seed);
  const college = termSchoolLevel(activeTerm.id) !== 'shs';
  const sections = new Map(includedSectionsForTerm(activeTerm.id).map(s => [s.code, s]));
  // Interleave sections so one difficult gap cannot consume all retries.
  while (best.gapMinutes && !exhausted()) {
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
        if (exhausted()) return;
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
          if (exhausted()) return;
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
