// Report navigation is independent of the schedule editor. Only the active report is built.
const reportTitles = {
  utilization: 'Utilization',
  vacant: 'Vacant Rooms',
  heat: 'Peak Hours'
};
let reportsTab = 'utilization';
const reportFilters = { kind: '', floor: '', room: '', slot: null };
const reportHours = minutes => formatUnits(minutes / 60) + ' h';
const reportPct = (n, d) => d ? formatUnits(Math.round(1000 * n / d) / 10) + '%' : '—';
const reportSum = (list, fn) => list.reduce((sum, item) => sum + fn(item), 0);
const reportClock = m => formatTime12(minutesToTime(m));
const reportNames = {
  Lecture: 'Lecture',
  CompLab: 'Computer Lab',
  Kitchen: 'Culinary Lab',
  Bar: 'Bar & Dining Lab',
  Tourism: 'Tourism / Practical Lab',
  Special: 'Special Facility',
  Lab: 'Laboratory'
};

function reportRoomKind(r) {
  if (isBarLab(r)) return reportNames.Bar;
  if (isTourismLab(r)) return reportNames.Tourism;
  if (isLabRoomFor(r, 'HRS')) return reportNames.Kitchen;
  return reportNames[r.type] || r.type || 'Other';
}

function roomUseLabel(hours, room) {
  if (!hours) return 'Unused';
  if (hours >= roomWeekMaxHours(room)) return 'At weekly limit';
  return hours < ROOM_WEEK_TARGET_HOURS[0] ? 'Below target' : 'Within target';
}

function reportRoomCandidates() {
  return ROOMS.filter(r => (!reportFilters.kind || reportRoomKind(r) === reportFilters.kind)
    && (!reportFilters.floor || String(r.floor) === reportFilters.floor));
}

function reportUtilization(term, candidates = reportRoomCandidates()) {
  const result = computeRoomUtilization(term, candidates);
  return { ...result, inventory: candidates };
}

function reportButton(label, action) {
  return `<button class="report-jump-link" type="button" onclick="${action}">${escapeHtml(label)}</button>`;
}

function reportCard(title, note, content) {
  return `<section class="card report-card"><header class="card-header"><div><h3>${escapeHtml(title)}</h3>
    ${note ? '<p>' + escapeHtml(note) + '</p>' : ''}</div></header>${content}</section>`;
}

function reportSelect(label, values, current, action) {
  return `<label>${label}<select class="form-input" onchange="${action}">${values.map(([value, text]) =>
    `<option value="${escapeHtml(String(value))}" ${String(value) === String(current) ? 'selected' : ''}>${escapeHtml(String(text))}</option>`).join('')}</select></label>`;
}

function reportFilter(label, key, values) {
  const options = [...new Set(values.filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));
  if (!options.includes(reportFilters[key])) reportFilters[key] = '';
  return reportSelect(label, [['', 'All'], ...options.map(x => [x, x])], reportFilters[key],
    `reportFilters.${key}=this.value;reportFilters.room='';reportFilters.slot=null;renderScheduleReports()`);
}

function setReportsTab(key) {
  reportsTab = Object.hasOwn(reportTitles, key) ? key : 'utilization';
  if (reportsTab !== 'utilization') reportFilters.room = '';
  renderScheduleReports();
  document.getElementById('reportsContent')?.scrollIntoView({ block: 'start' });
}

function openRoomReport(code) {
  reportsTab = 'utilization';
  reportFilters.room = code;
  renderScheduleReports();
  document.getElementById('reportsContent')?.scrollIntoView({ block: 'start' });
}

function reportTerms(term) {
  const terms = canEditSchedule() ? [...SCHOOL_TERMS] : [...getSchoolCurrentContext().currentTerms];
  if (!terms.some(t => t.id === term.id)) terms.unshift(term);
  const options = terms.map(t => {
    const sy = SCHOOL_YEARS.find(y => y.id === t.yearId);
    const levelLabel = schoolLevelOfTerm(t) === 'shs' ? 'SHS' : 'College';
    return [t.id, `${t.termName}${sy ? ' · ' + sy.yearCode : ''} (${levelLabel})`];
  });
  return reportSelect('Semester', options, term.id, "reportFilters.room='';reportFilters.slot=null;setViewingTerm(Number(this.value))");
}

function reportGroups(items, key) {
  const groups = new Map();
  for (const item of items) {
    const k = key(item);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(item);
  }
  return groups;
}

function utilizationReport(term) {
  const { inventory, rooms, days, allByRoomDay, hasConcurrent } = reportUtilization(term);
  if (!inventory.some(room => room.code === reportFilters.room)) reportFilters.room = '';
  const selected = reportFilters.room;
  if (!rooms.length) {
    return reportCard('Room Utilization', 'No rooms match this selection. Try changing the room type or floor.', '');
  }

  // Single-room detail drill-down
  if (selected) {
    const room = inventory.find(x => x.code === selected);
    const stat = rooms.find(x => x.code === selected);
    const byRoom = activeTermClasses().concat(concurrentClasses(term.id)).filter(c => c.room === selected);
    const dayRows = DAYS.map(day => {
      const meetings = allByRoomDay.get(selected + '|' + day) || [];
      const busy = occupiedStretches(meetings);
      const free = vacantIntervals(meetings, CLASS_DAY_START, CLASS_DAY_END, 1);
      const ranges = items => items.map(([a, b]) => utilizationTimeRange(a, b)).join(', ') || '—';
      const used = reportStretchMinutes(busy).total;
      return { day, used, busy: ranges(busy), free: ranges(free) };
    });
    const totalUsed = reportSum(dayRows, d => d.used);
    const openingRows = dayRows.map(d => [d.day, reportHours(d.used), reportPct(d.used, ROOM_DAY_HOURS * 60), d.busy, d.free]);
    openingRows.push(['<strong>Weekly Total</strong>', `<strong>${reportHours(totalUsed)}</strong>`, `<strong>${reportPct(totalUsed, ROOM_WEEKLY_HOURS * 60)}</strong>`, '—', '—']);
    const limit = roomWeekMaxHours(room);
    const remaining = Math.max(0, limit - (stat?.hours || 0));
    const headCards = [
      ['Weekly Utilization', reportPct(stat?.hours || 0, ROOM_WEEKLY_HOURS), `${formatUnits(stat?.hours || 0)} of ${ROOM_WEEKLY_HOURS} operating hrs`],
      ['Room Info', escapeHtml(reportRoomKind(room)), `Floor ${escapeHtml(String(room.floor || '—'))} · ${Number(room.cap) || '—'} seats`],
      ['Remaining Capacity', `${formatUnits(remaining)} hrs`, `Limit ${limit} hrs/wk · ${stat?.allClasses || 0} meetings`]
    ];
    return `<div class="ra-actions">
        <button type="button" class="btn btn-outline btn-sm" onclick="openRoomReport('')">&larr; All rooms</button>
        <button type="button" class="btn btn-primary btn-sm" onclick="openOverviewTimetable('room',${jsArg(selected)})">Open Timetable</button>
      </div>
      <div class="ra-metrics ra-metrics-3">${headCards.map(([l, v, n], i) => `<div class="ra-metric ${i === 0 ? 'ra-metric-hero' : ''}"><span>${l}</span><strong>${v}</strong><small>${n}</small></div>`).join('')}</div>` +
      reportCard(`${selected} · Daily Utilization & Free Times`, 'Occupied and free windows per day (6:30 AM – 7:00 PM), including overlapping terms.',
        reportTable(['Day', 'Used', 'Utilization', 'Occupied periods', 'Free periods'], openingRows, '')) +
      reportCard(`${selected} · Scheduled Classes`, 'Includes overlapping terms.', reportTable(
        ['Day', 'Time', 'Semester', 'Section', 'Subject', 'Teacher'],
        byRoom.slice().sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day) || a.startTime.localeCompare(b.startTime)).map(c =>
          [c.day, utilizationTimeRange(timeToMinutes(c.startTime), timeToMinutes(c.endTime)), termLabelFor(c.termId || term.id), c.section, c.subjectCode, c.instructor].map(v => escapeHtml(String(v || '—')))),
        'No classes scheduled in this room.'));
  }

  const occupied = reportSum(rooms, r => r.hours);
  const capacity = rooms.length * ROOM_WEEKLY_HOURS;
  const active = rooms.filter(r => r.hours > 0.001).length;
  const lectureRooms = rooms.filter(r => r.type === 'Lecture');
  const compLabs = rooms.filter(r => r.type === 'CompLab');
  const pct = p => `${Math.round(p)}%`;
  const barWidth = p => `${Math.min(100, Math.max(0, p)).toFixed(1)}%`;

  const cards = [
    ['Weekly Utilization', reportPct(occupied, capacity), `${formatUnits(occupied)} of ${capacity} room-hrs`, true],
    ['Rooms Used', `${active} / ${rooms.length}`, `${rooms.length - active} completely unused`, false]
  ];
  if (lectureRooms.length) {
    const lHrs = reportSum(lectureRooms, r => r.hours);
    cards.push(['Lecture Rooms', reportPct(lHrs, lectureRooms.length * ROOM_WEEKLY_HOURS), `${lectureRooms.length} rooms · ${formatUnits(lHrs)} hrs`, false]);
  }
  if (compLabs.length) {
    const cHrs = reportSum(compLabs, r => r.hours);
    cards.push(['Computer Labs', reportPct(cHrs, compLabs.length * ROOM_WEEKLY_HOURS), `${compLabs.length} rooms · ${formatUnits(cHrs)} hrs`, false]);
  }
  const metrics = `<div class="ra-metrics ra-metrics-${cards.length}">${cards.map(([label, value, note, hero]) =>
    `<div class="ra-metric ${hero ? 'ra-metric-hero' : ''}"><span>${label}</span><strong>${value}</strong><small>${note}</small></div>`).join('')}</div>`;

  const pickedDay = days.find(d => d.day === utilizationDay) || days[0];
  const vacantToday = inventory.filter(r => !(allByRoomDay.get(r.code + '|' + pickedDay.day) || []).length).length;
  const dayButtons = days.map(d => `
    <button type="button" class="util-day${d.day === pickedDay.day ? ' is-selected' : ''}" aria-pressed="${d.day === pickedDay.day}"
      onclick="utilizationDay='${d.day}';renderScheduleReports()"
      title="${d.day}: ${formatUnits(d.hours)} of ${formatUnits(d.available)} room-hrs (${pct(d.percent)})">
      <span class="util-day-value">${pct(d.percent)}</span>
      <span class="util-day-track"><span class="util-day-fill" style="height:${barWidth(d.percent)}"></span></span>
      <span class="util-day-label">${d.day}</span>
    </button>`).join('');
  const dayCard = `<section class="card report-card ra-day-strip-card">
    <div class="card-header">
      <div><h3>Daily Utilization (Mon–Sat)</h3>
      <p><strong>${pickedDay.day}:</strong> ${reportPct(pickedDay.hours, pickedDay.available)} used (${formatUnits(pickedDay.hours)} / ${formatUnits(pickedDay.available)} room-hrs) · <strong>${vacantToday}</strong> room${vacantToday === 1 ? '' : 's'} vacant all day.</p></div>
      <button type="button" class="btn btn-outline btn-sm" onclick="checkRoomAtTime('${pickedDay.day}')">Find free rooms on ${pickedDay.day} &rarr;</button>
    </div>
    <div class="util-days ra-day-strip" role="group" aria-label="Select day">${dayButtons}</div>
  </section>`;

  const [minRoomHours] = ROOM_WEEK_TARGET_HOURS;
  const rows = rooms.map(r => {
    const room = inventory.find(x => x.code === r.code);
    const limit = roomWeekMaxHours(room);
    const fillTone = r.hours <= 0.001 ? 'is-free'
      : r.hours > limit + 0.001 ? 'is-over'
      : r.hours < minRoomHours - 0.001 ? 'is-under'
      : 'is-target';
    const meter = `<div class="ra-inline-bar"><div class="util-track"><div class="util-fill ${fillTone}" style="width:${barWidth(r.percent)}"></div></div><strong>${reportPct(r.hours, ROOM_WEEKLY_HOURS)}</strong></div>`;
    return [
      reportButton(r.code, `openRoomReport(${jsArg(r.code)})`),
      escapeHtml(reportRoomKind(room)),
      room.cap,
      r.allClasses,
      `${formatUnits(r.hours)} / ${ROOM_WEEKLY_HOURS}`,
      meter,
      `${formatUnits(Math.max(0, limit - r.hours))} h`,
      roomTargetBadge(r.hours, room)
    ];
  });

  const roomTable = reportCard(
    'Utilization by Room',
    `Booked time out of ${ROOM_WEEKLY_HOURS} operating hours/week (Mon–Sat, 6:30 AM–7:00 PM). Target: ${ROOM_WEEK_TARGET_HOURS[0]}–${ROOM_WEEK_TARGET_HOURS[1]} hrs.${hasConcurrent ? ' Includes overlapping terms.' : ''} Click a room to see its daily free times.`,
    reportTable(['Room', 'Type', 'Seats', 'Classes', 'Used (h)', 'Weekly %', 'Week left', 'Status'], rows, 'No matching rooms.')
  );

  return metrics + dayCard + roomTable;
}

function heatReport(term) {
  const { inventory: rooms, allByRoomDay } = reportUtilization(term);
  if (!rooms.length) return reportCard('Peak Hours', 'No rooms match these filters.', '');
  const cells = [];
  let details = '';
  for (let start = CLASS_DAY_START; start < CLASS_DAY_END; start += 90) {
    const end = Math.min(start + 90, CLASS_DAY_END);
    const row = [utilizationTimeRange(start, end)];
    for (const day of DAYS) {
      let minutes = 0, freeRooms = 0;
      const selected = reportFilters.slot === day + start;
      const entries = [];
      for (const room of rooms) {
        const bookings = (allByRoomDay.get(room.code + '|' + day) || []).filter(c => timeToMinutes(c.endTime) > start && timeToMinutes(c.startTime) < end);
        const used = reportSum(occupiedStretches(bookings), ([a, b]) => Math.min(end, b) - Math.max(start, a));
        minutes += used;
        if (used === 0) freeRooms++;
        if (selected) {
          const rank = used === 0 ? 0 : used === end - start ? 2 : 1;
          const badge = rank === 0 ? '<span class="ra-pill ra-pill-free">Available</span>'
            : rank === 2 ? '<span class="ra-pill ra-pill-busy">Occupied</span>'
            : '<span class="ra-pill ra-pill-partial">Partly occupied</span>';
          entries.push({
            rank,
            code: room.code,
            row: [
              reportButton(room.code, `openRoomReport(${jsArg(room.code)})`),
              room.cap,
              badge,
              vacantIntervals(bookings, start, end, 1).map(([a, b]) => utilizationTimeRange(a, b)).join(', ') || '—',
              bookings.map(c => escapeHtml([c.startTime + '–' + c.endTime, c.section, c.subjectCode, c.instructor].join(' · '))).join('<br>') || '—'
            ]
          });
        }
      }
      const max = rooms.length * (end - start), value = minutes * 100 / max;
      const band = [25, 50, 75, 90].filter(n => value >= n).length;
      row.push(`<button class="ra-cell ra-band-${band}" aria-label="${day} ${row[0]}, ${reportPct(minutes, max)} occupied, ${freeRooms} free rooms" aria-pressed="${selected}"
        onclick="reportFilters.slot='${day}${start}';renderScheduleReports();document.getElementById('raSlot').scrollIntoView({block:'nearest'})"><span>${reportPct(minutes, max)}</span><small class="ra-cell-free">${freeRooms} free</small></button>`);
      if (selected) {
        entries.sort((a, b) => a.rank - b.rank || a.code.localeCompare(b.code, undefined, { numeric: true }));
        details = '<div id="raSlot">' + reportCard(`${day} · ${row[0]} (${freeRooms} free)`, 'Available rooms are listed first. Free periods are clipped to this interval.',
          reportTable(['Room', 'Seats', 'Status', 'Free periods', 'Meetings'], entries.map(e => e.row), '')) + '</div>';
      }
    }
    cells.push(row);
  }
  return reportCard('Peak Hours (Occupancy Heatmap)', 'Click any time block to see which rooms are free or occupied. Includes overlapping terms.',
    '<div class="ra-scale">' + ['Below 25%', '25–49%', '50–74%', '75–89%', '90%+'].map((s, i) => `<span class="ra-band-${i}">${s}</span>`).join('') + '</div>' +
    reportTable(['Time', ...DAYS], cells, '')) + details;
}

function renderScheduleReports() {
  const root = document.getElementById('reportsContent');
  if (!root) return;
  const { activeTerm: term, activeSy } = getActiveAcademicContext();
  const filters = reportTerms(term)
    + reportFilter('Room type', 'kind', ROOMS.map(reportRoomKind))
    + reportFilter('Floor', 'floor', ROOMS.map(r => String(r.floor || '')));
  const publication = !canEditSchedule() && typeof termPublication === 'function' ? termPublication(term.id) : null;
  const title = [activeSy.yearCode, schoolLevelOfTerm(term) === 'shs' ? 'SHS' : 'College', term.termName,
    publication ? 'Published ' + publishedAtLabel(publication) : ''].filter(Boolean).join(' · ');
  const nav = (key, label, active) => `<button type="button" class="report-tab ${active ? 'is-active' : ''}" aria-pressed="${active}" onclick="setReportsTab('${key}')">${label}</button>`;
  let body;
  switch (reportsTab) {
    case 'utilization': body = utilizationReport(term); break;
    case 'heat': body = heatReport(term); break;
    case 'vacant': body = vacancyCard(); break;
  }
  root.innerHTML = `<div class="report-header-bar"><p class="report-term">${escapeHtml(title)}</p></div>
    <nav class="report-tabs" aria-label="Room reports">${Object.entries(reportTitles).map(([key, label]) => nav(key, label, key === reportsTab)).join('')}</nav>
    <div class="ra-filters">${filters}<button class="btn btn-outline btn-sm" onclick="resetReportFilters()">Reset</button></div>
    <div id="reportPanel-${reportsTab}">${body}</div>`;
  if (reportsTab === 'vacant') renderVacancies();
}

function resetReportFilters() {
  Object.assign(reportFilters, { kind: '', floor: '', room: '', slot: null });
  vacancySearch = defaultVacancySearch();
  renderScheduleReports();
}
