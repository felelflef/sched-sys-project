const ROOM_DAY_HOURS = (NORMAL_DAY_END_MINUTE - NORMAL_DAY_START_MINUTE) / 60;
const ROOM_WEEKLY_HOURS = ROOM_DAY_HOURS * 6;

function reportTable(headings, rows, emptyMessage) {
  if (rows.length === 0) return `<p class="report-empty">${escapeHtml(emptyMessage)}</p>`;
  return `<div class="data-table-wrapper"><table class="data-table">
    <thead><tr>${headings.map(h => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
}

let utilizationTypeFilter = 'All';
let utilizationDay = DAYS.includes(DAYS[new Date().getDay() - 1]) ? DAYS[new Date().getDay() - 1] : DAYS[0];
let utilizationMonth = '';
let teacherLoadScope = 'level';

window.setUtilizationMonth = function(month) {
  utilizationMonth = month;
  renderUtilizationCard();
};

window.setUtilizationTypeFilter = function(type) {
  utilizationTypeFilter = type;
  renderUtilizationCard();
  if (typeof renderRoomUseCard === 'function') renderRoomUseCard();
};

window.setUtilizationDay = function(day) {
  utilizationDay = day;
  renderUtilizationCard();
};

window.setTeacherLoadScope = function(scope) {
  teacherLoadScope = scope === 'all' ? 'all' : 'level';
  renderScheduleReports();
};

window.openOverviewTimetable = function(mode, value) {
  if (!value) return;
  if (typeof canEditSchedule === 'function' && canEditSchedule()) {
    if (mode === 'section') {
      const pf = document.getElementById('programFilter');
      const yf = document.getElementById('yearFilter');
      if (pf) pf.value = 'all';
      if (yf) yf.value = 'all';
      currentSelectedSection = value;
      if (typeof updateSectionDropdown === 'function') updateSectionDropdown();
      switchPage('schedule');
      if (typeof goToScheduleStep === 'function') goToScheduleStep(7);
      if (typeof setGridMode === 'function') setGridMode('section');
      const secSel = document.getElementById('sectionSelect');
      if (secSel) secSel.value = value;
      return;
    }
    if (typeof gridSelection === 'object') gridSelection[mode] = value;
    switchPage('schedule');
    if (typeof goToScheduleStep === 'function') goToScheduleStep(7);
    if (typeof setGridMode === 'function') setGridMode(mode);
    return;
  }
  if (typeof viewerSelection === 'object') viewerSelection[mode] = value;
  if (typeof viewerMode !== 'undefined') viewerMode = mode;
  switchPage('viewer');
};

function isoDate(d) {
  return typeof localDateKey === 'function'
    ? localDateKey(d)
    : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function utilizationTimeRange(startMin, endMin) {
  const start = formatTime12(minutesToTime(startMin));
  const end = formatTime12(minutesToTime(endMin));
  return start.slice(-2) === end.slice(-2) ? `${start.slice(0, -3)} – ${end}` : `${start} – ${end}`;
}

function occupiedStretches(dayClasses) {
  const stretches = [];
  dayClasses.map(c => [timeToMinutes(c.startTime), timeToMinutes(c.endTime)])
    .sort((a, b) => a[0] - b[0])
    .forEach(([s, e]) => {
      const last = stretches[stretches.length - 1];
      if (last && s <= last[1]) last[1] = Math.max(last[1], e);
      else stretches.push([s, e]);
    });
  return stretches;
}

function stretchMinutes(stretches) {
  let total = 0;
  let extended = 0;
  for (const [s, e] of stretches) {
    total += e - s;
    extended += Math.max(0, Math.min(e, NORMAL_DAY_START_MINUTE) - s)
      + Math.max(0, e - Math.max(s, NORMAL_DAY_END_MINUTE));
  }
  return { total, extended };
}

// Cache calendar weekday counts per (month, active-term-set) so clicking filters,
// days, or months never re-iterates every calendar date in the school year.
const calendarBucketCache = new Map();
function calendarBucketsForTerms(terms, clipStart = '', clipEnd = '') {
  const valid = terms.filter(t => t && t.startDate && t.endDate && t.startDate <= t.endDate)
    .sort((a, b) => a.id - b.id);
  const key = `${clipStart}|${clipEnd}|` + valid.map(t => `${t.id}:${t.startDate}:${t.endDate}`).join('|');
  if (calendarBucketCache.has(key)) return calendarBucketCache.get(key);
  if (!valid.length) return { months: [], allBuckets: [], totalDays: 0 };

  let minStart = valid.reduce((m, t) => (t.startDate < m ? t.startDate : m), valid[0].startDate);
  let maxEnd = valid.reduce((m, t) => (t.endDate > m ? t.endDate : m), valid[0].endDate);
  if (clipStart && clipStart > minStart) minStart = clipStart;
  if (clipEnd && clipEnd < maxEnd) maxEnd = clipEnd;
  if (minStart > maxEnd) return { months: [], allBuckets: [], totalDays: 0 };
  const byMonth = new Map();
  const byAll = new Map();
  let totalDays = 0;

  const end = new Date(`${maxEnd}T00:00:00`);
  for (const d = new Date(`${minStart}T00:00:00`); d <= end; d.setDate(d.getDate() + 1)) {
    const dow = d.getDay();
    if (dow === 0) continue;
    const dateStr = isoDate(d);
    const activeIds = [];
    for (const t of valid) {
      if (dateStr >= t.startDate && dateStr <= t.endDate) activeIds.push(t.id);
    }
    if (!activeIds.length) continue;
    const dayIdx = dow - 1;
    const month = dateStr.slice(0, 7);
    const setKey = activeIds.join(',');
    totalDays++;

    if (!byAll.has(setKey)) byAll.set(setKey, { termIds: activeIds, counts: [0, 0, 0, 0, 0, 0], days: 0 });
    const allEntry = byAll.get(setKey);
    allEntry.counts[dayIdx]++;
    allEntry.days++;

    if (!byMonth.has(month)) byMonth.set(month, { month, buckets: new Map(), days: 0 });
    const mEntry = byMonth.get(month);
    mEntry.days++;
    if (!mEntry.buckets.has(setKey)) mEntry.buckets.set(setKey, { termIds: activeIds, counts: [0, 0, 0, 0, 0, 0] });
    mEntry.buckets.get(setKey).counts[dayIdx]++;
  }

  const result = {
    months: [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month))
      .map(m => ({ month: m.month, days: m.days, buckets: [...m.buckets.values()] })),
    allBuckets: [...byAll.values()],
    totalDays
  };
  if (calendarBucketCache.size > 24) calendarBucketCache.clear();
  calendarBucketCache.set(key, result);
  return result;
}

function dayMinutesForTermSet(termIds, roomCodes, fallbackTermId = null) {
  const idSet = new Set(termIds);
  const byDayRoom = Array.from({ length: 6 }, () => new Map());
  for (const c of MASTER_SCHEDULE_DATA) {
    const tid = c.termId || fallbackTermId;
    if (!idSet.has(tid) || !roomCodes.has(c.room)) continue;
    const di = DAYS.indexOf(c.day);
    if (di < 0) continue;
    let list = byDayRoom[di].get(c.room);
    if (!list) { list = []; byDayRoom[di].set(c.room, list); }
    list.push(c);
  }
  return byDayRoom.map(roomMap => {
    let mins = 0;
    roomMap.forEach(list => { mins += stretchMinutes(occupiedStretches(list)).total; });
    return mins;
  });
}

function totalsFromBuckets(buckets, totalDays, roomCount, roomCodes, memo, fallbackTermId = null) {
  let usedMin = 0;
  for (const b of buckets) {
    const key = b.termIds.join(',');
    let perDay = memo.get(key);
    if (!perDay) {
      perDay = dayMinutesForTermSet(b.termIds, roomCodes, fallbackTermId);
      memo.set(key, perDay);
    }
    for (let i = 0; i < 6; i++) usedMin += perDay[i] * b.counts[i];
  }
  const used = usedMin / 60;
  const available = totalDays * roomCount * ROOM_DAY_HOURS;
  return { used, available, percent: available ? used / available * 100 : 0, days: totalDays };
}

function computeRoomUtilization(activeTerm, roomList) {
  const termClasses = activeTermClasses();
  const otherClasses = concurrentClasses(activeTerm.id);
  const allClasses = [...termClasses, ...otherClasses];
  const codes = new Set(roomList.map(r => r.code));

  const termByRoomDay = new Map();
  const allByRoomDay = new Map();
  const classCountByRoom = new Map();
  const addTo = (map, c) => {
    if (!codes.has(c.room)) return;
    const k = `${c.room}|${c.day}`;
    let list = map.get(k);
    if (!list) { list = []; map.set(k, list); }
    list.push(c);
  };
  termClasses.forEach(c => {
    addTo(termByRoomDay, c);
    if (codes.has(c.room)) classCountByRoom.set(c.room, (classCountByRoom.get(c.room) || 0) + 1);
  });
  allClasses.forEach(c => addTo(allByRoomDay, c));

  const dayTotals = DAYS.map(day => ({ day, minutes: 0, extendedMinutes: 0 }));
  const rooms = roomList.map(room => {
    let totalMin = 0;
    let termMin = 0;
    let extendedMin = 0;
    let totalClasses = 0;
    DAYS.forEach((day, di) => {
      const k = `${room.code}|${day}`;
      const allList = allByRoomDay.get(k) || [];
      const termList = termByRoomDay.get(k) || [];
      totalClasses += allList.length;
      if (allList.length) {
        const st = stretchMinutes(occupiedStretches(allList));
        totalMin += st.total;
        extendedMin += st.extended;
        dayTotals[di].minutes += st.total;
        dayTotals[di].extendedMinutes += st.extended;
      }
      if (termList.length) {
        termMin += stretchMinutes(occupiedStretches(termList)).total;
      }
    });
    const hours = totalMin / 60;
    const termHours = termMin / 60;
    const otherHours = Math.max(0, totalMin - termMin) / 60;
    const extendedHours = extendedMin / 60;
    return {
      code: room.code,
      type: room.type,
      classes: classCountByRoom.get(room.code) || 0,
      allClasses: totalClasses,
      hours,
      termHours,
      otherHours,
      extendedHours,
      percent: Math.round(hours / ROOM_WEEKLY_HOURS * 100)
    };
  }).sort((a, b) => b.hours - a.hours || a.code.localeCompare(b.code));

  const days = dayTotals.map(d => {
    const hours = d.minutes / 60;
    const available = roomList.length * ROOM_DAY_HOURS;
    return {
      day: d.day,
      hours,
      extendedHours: d.extendedMinutes / 60,
      available,
      percent: available ? hours / available * 100 : 0
    };
  });

  return { rooms, days, allByRoomDay, hasConcurrent: otherClasses.length > 0 };
}

function roomTargetBadge(hours) {
  const [minRoomHours, maxRoomHours] = ROOM_WEEK_TARGET_HOURS;
  if (hours <= 0.001) return '<span class="badge">Free all week</span>';
  if (hours < minRoomHours - 0.001) return `<span class="badge badge-warning">Under ${minRoomHours} hrs</span>`;
  if (hours > maxRoomHours + 0.001) return `<span class="badge badge-danger">Over ${maxRoomHours} hrs</span>`;
  return '<span class="badge badge-success">On target</span>';
}

function roomFilterButtonsHtml() {
  const types = [...new Set(ROOMS.map(r => r.type))].sort();
  if (utilizationTypeFilter !== 'All' && !types.includes(utilizationTypeFilter)) utilizationTypeFilter = 'All';
  return ['All', ...types].map(t => `
    <button type="button" class="btn btn-sm ${t === utilizationTypeFilter ? 'btn-primary' : 'btn-outline'}" aria-pressed="${t === utilizationTypeFilter}"
      data-type="${escapeHtml(t)}" onclick="setUtilizationTypeFilter(this.dataset.type)">${escapeHtml(t === 'All' ? 'All Rooms' : t)}</button>`).join('');
}

function renderUtilizationCard() {
  const box = document.getElementById('utilizationCard');
  if (!box) return;
  const { activeSy, activeTerm } = getActiveAcademicContext();
  const filterButtons = roomFilterButtonsHtml();
  const shown = ROOMS.filter(r => utilizationTypeFilter === 'All' || r.type === utilizationTypeFilter);
  const shownCodes = new Set(shown.map(r => r.code));

  const { rooms, days, allByRoomDay, hasConcurrent } = computeRoomUtilization(activeTerm, shown);
  const occupied = rooms.reduce((sum, r) => sum + r.hours, 0);
  const available = shown.length * ROOM_WEEKLY_HOURS;
  const overall = available ? occupied / available * 100 : 0;
  const [minRoomHours, maxRoomHours] = ROOM_WEEK_TARGET_HOURS;
  const targetHoursLabel = minRoomHours === maxRoomHours ? `${minRoomHours}` : `${minRoomHours}–${maxRoomHours}`;
  const inUse = rooms.filter(r => r.hours > 0.001);
  const inTarget = inUse.filter(r => r.hours >= minRoomHours - 0.001 && r.hours <= maxRoomHours + 0.001).length;
  const belowTarget = inUse.filter(r => r.hours < minRoomHours - 0.001).length;
  const pct = p => `${Math.round(p)}%`;
  const hrs = h => h.toLocaleString('en-US', { maximumFractionDigits: 1 });
  const barWidth = p => `${Math.min(100, Math.max(0, p)).toFixed(1)}%`;

  // Period math using cached weekday-frequency buckets (O(1) on filter/day/month clicks)
  const overlappingTermObjs = [activeTerm, ...concurrentTermIds(activeTerm.id).map(id => SCHOOL_TERMS.find(t => t.id === id)).filter(Boolean)];
  const activeCal = activeTerm.startDate && activeTerm.endDate
    ? calendarBucketsForTerms(overlappingTermObjs, activeTerm.startDate, activeTerm.endDate)
    : { months: [], allBuckets: [], totalDays: 0 };
  const activeTermMonths = activeCal.months;
  const months = activeTermMonths.map(m => m.month);
  const thisMonth = isoDate(new Date()).slice(0, 7);
  if (!months.includes(utilizationMonth)) utilizationMonth = months.includes(thisMonth) ? thisMonth : (months[0] || '');
  const monthName = month => month ? new Date(`${month}-01T00:00:00`).toLocaleString('en-US', { month: 'long', year: 'numeric' }) : '';

  const periodMemo = new Map();
  const monthTotals = activeTermMonths.map(m => ({
    month: m.month,
    ...totalsFromBuckets(m.buckets, m.days, shown.length, shownCodes, periodMemo, activeTerm.id)
  }));
  const pickedMonth = monthTotals.find(m => m.month === utilizationMonth) || { used: 0, available: 0, percent: 0, days: 0 };

  const yearTerms = SCHOOL_TERMS.filter(t => t.yearId === activeSy.id && t.startDate && t.endDate);
  const yearCal = calendarBucketsForTerms(yearTerms);
  const yearTotals = totalsFromBuckets(yearCal.allBuckets, yearCal.totalDays, shown.length, shownCodes, periodMemo, activeTerm.id);

  const pickedDay = days.find(d => d.day === utilizationDay) || days[0];
  const periodTiles = [
    [pct(pickedDay.percent), `Day: ${utilizationDay}`, `${hrs(Math.round(pickedDay.hours * 10) / 10)} of ${hrs(pickedDay.available)} room-hours`],
    [pct(overall), 'Week', `${hrs(Math.round(occupied * 10) / 10)} of ${hrs(available)} room-hours`],
    [pct(pickedMonth.percent), `Month: ${monthName(utilizationMonth) || '—'}`, `${hrs(Math.round(pickedMonth.used))} of ${hrs(pickedMonth.available)} room-hours · ${pickedMonth.days} class days`],
    [pct(yearTotals.percent), `School year: ${activeSy.yearCode}`, `${hrs(Math.round(yearTotals.used))} of ${hrs(yearTotals.available)} room-hours · ${yearTotals.days} class days in ${yearTerms.length} term${yearTerms.length === 1 ? '' : 's'}`]
  ];
  const monthColumns = monthTotals.map(m => `
    <button type="button" class="util-day${m.month === utilizationMonth ? ' is-selected' : ''}" aria-pressed="${m.month === utilizationMonth}"
      data-month="${escapeHtml(m.month)}" onclick="setUtilizationMonth(this.dataset.month)"
      title="${escapeHtml(monthName(m.month))}: ${hrs(Math.round(m.used))} of ${hrs(m.available)} room-hours used over ${m.days} class days (${pct(m.percent)})">
      <span class="util-day-value">${pct(m.percent)}</span>
      <span class="util-day-track"><span class="util-day-fill" style="height:${barWidth(m.percent)}"></span></span>
      <span class="util-day-label">${escapeHtml(new Date(`${m.month}-01T00:00:00`).toLocaleString('en-US', { month: 'short' }))}</span>
    </button>`).join('');

  const inUseHours = inUse.reduce((sum, r) => sum + r.hours, 0);
  const inUseAverage = inUse.length ? inUseHours / (inUse.length * ROOM_WEEKLY_HOURS) * 100 : 0;
  const tiles = [
    [pct(inUseAverage), `Rooms in use (${inUse.length}): average use`],
    [pct(overall), `All ${shown.length} rooms, counting free ones`],
    [`${hrs(Math.round(occupied * 10) / 10)} <span class="util-tile-of">of ${hrs(available)} hrs</span>`, 'Hours occupied vs available'],
    [`${inTarget} <span class="util-tile-of">of ${inUse.length}</span>`, `Rooms in use at ${targetHoursLabel} hrs a week`],
    [belowTarget, `Rooms in use under ${minRoomHours} hrs`]
  ];

  const dayColumns = days.map(d => `
    <button type="button" class="util-day${d.day === utilizationDay ? ' is-selected' : ''}" aria-pressed="${d.day === utilizationDay}"
      data-day="${escapeHtml(d.day)}" onclick="setUtilizationDay(this.dataset.day)"
      title="${escapeHtml(d.day)}: ${hrs(Math.round(d.hours * 10) / 10)} of ${hrs(d.available)} room-hours used (${pct(d.percent)})${d.extendedHours > 0 ? `, incl. ${hrs(Math.round(d.extendedHours * 10) / 10)} hrs outside 7 AM–5 PM` : ''}. Click to see which rooms are used and vacant.">
      <span class="util-day-value">${pct(d.percent)}</span>
      <span class="util-day-track"><span class="util-day-fill" style="height:${barWidth(d.percent)}"></span></span>
      <span class="util-day-label">${escapeHtml(d.day)}</span>
    </button>`).join('');

  const dayRooms = shown.map(room => {
    const stretches = occupiedStretches(allByRoomDay.get(`${room.code}|${utilizationDay}`) || []);
    return { code: room.code, type: room.type, stretches, hours: stretchMinutes(stretches).total / 60 };
  });
  const usedToday = dayRooms.filter(r => r.hours > 0).sort((a, b) => b.hours - a.hours || a.code.localeCompare(b.code));
  const vacantToday = dayRooms.filter(r => r.hours === 0).sort((a, b) => a.code.localeCompare(b.code));
  const usedList = usedToday.length === 0 ? '<p class="util-none">No rooms are used on this day.</p>' : `<ul class="util-used-list">${usedToday.map(r => `
    <li><span class="util-room"><button type="button" class="report-jump-link" onclick="openOverviewTimetable('room', ${jsArg(r.code)})" title="Open ${escapeHtml(r.code)} timetable"><strong>${escapeHtml(r.code)}</strong></button><small>${escapeHtml(r.type)}</small></span>
      <span class="util-used-hours">${hrs(Math.round(r.hours * 10) / 10)} hrs</span>
      <span class="util-used-times">${r.stretches.map(([s, e]) => escapeHtml(utilizationTimeRange(s, e))).join('<br>')}</span></li>`).join('')}</ul>`;
  const vacantList = vacantToday.length === 0 ? '<p class="util-none">Every room has at least one class on this day.</p>'
    : `<ul class="util-vacant-list">${vacantToday.map(r => `<li><button type="button" class="report-vacant-btn" onclick="openOverviewTimetable('room', ${jsArg(r.code)})" title="${escapeHtml(r.type)} — click to view timetable">${escapeHtml(r.code)}</button></li>`).join('')}</ul>`;

  const roomRows = rooms.map(r => {
    const notes = [];
    if (r.otherHours > 0.01) notes.push(`incl. ${hrs(Math.round(r.otherHours * 10) / 10)} hrs overlapping`);
    if (r.extendedHours > 0.01) notes.push(`incl. ${hrs(Math.round(r.extendedHours * 10) / 10)} hrs outside 7 AM–5 PM`);
    const noteText = notes.length ? ` (${notes.join('; ')})` : '';
    const subMeta = `${escapeHtml(r.type)} · ${r.allClasses} ${r.allClasses === 1 ? 'class' : 'classes'}`;
    return `
      <div class="util-row" title="${escapeHtml(r.code)} (${escapeHtml(r.type)}): ${hrs(Math.round(r.hours * 10) / 10)} of ${ROOM_WEEKLY_HOURS} hrs occupied, ${hrs(Math.round(Math.max(0, ROOM_WEEKLY_HOURS - r.hours) * 10) / 10)} hrs free (${pct(r.percent)})${escapeHtml(noteText)}">
        <span class="util-room">
          <button type="button" class="report-jump-link" onclick="openOverviewTimetable('room', ${jsArg(r.code)})" title="Open ${escapeHtml(r.code)} timetable"><strong>${escapeHtml(r.code)}</strong></button>
          <small>${subMeta}</small>
        </span>
        <div class="util-track" role="img" aria-label="${escapeHtml(r.code)} ${pct(r.percent)} occupied"><div class="util-fill" style="width:${barWidth(r.percent)}"></div></div>
        <span class="util-value">${hrs(Math.round(r.hours * 10) / 10)} / ${ROOM_WEEKLY_HOURS} hrs <strong>${pct(r.percent)}</strong>${notes.length ? `<small class="util-note">${escapeHtml(notes.join(' · '))}</small>` : ''}</span>
        <span class="util-flag">${roomTargetBadge(r.hours)}</span>
      </div>`;
  }).join('');

  const overlapCopy = hasConcurrent ? ', including overlapping College/SHS terms' : '';
  box.innerHTML = `
    <div class="card-header util-header">
      <div><h3>Classroom Utilization</h3><p>Hours each room is occupied against the ${ROOM_WEEKLY_HOURS}-hour core week (Mon–Sat, 7:00 AM–5:00 PM; early/evening classes also count)${overlapCopy}; target ${targetHoursLabel} hrs for each room in use</p></div>
      <div class="util-filter" role="group" aria-label="Room type">${filterButtons}</div>
    </div>
    <div class="util-body">
      ${shown.length === 0 ? '<p class="report-empty">No rooms of this type yet.</p>' : `
      <div class="util-tiles">${tiles.map(([value, label]) => `<div class="util-tile"><div class="util-tile-value">${value}</div><div class="util-tile-label">${escapeHtml(label)}</div></div>`).join('')}</div>
      <h4 class="util-subtitle">By period <small>the weekly timetable repeated over the term's class days (Mon–Sat); breaks between terms are left out</small></h4>
      <div class="util-tiles util-period-tiles">${periodTiles.map(([value, label, note]) => `<div class="util-tile"><div class="util-tile-label util-period-label">${escapeHtml(label)}</div><div class="util-tile-value">${value}</div><div class="util-tile-label">${escapeHtml(note)}</div></div>`).join('')}</div>
      ${months.length ? `<h4 class="util-subtitle">By month <small>${escapeHtml(activeTerm.termName)}, ${escapeHtml(activeSy.yearCode)}; pick a month</small></h4>
      <div class="util-days util-months" role="group" aria-label="Month">${monthColumns}</div>` : '<p class="util-none">Set the term\'s start and end dates in Step 2 to see the month and year figures.</p>'}
      <h4 class="util-subtitle">Busiest days <small>room-hours used out of room-hours available that day; pick a day to see its rooms</small></h4>
      <div class="util-days" role="group" aria-label="Day">${dayColumns}</div>
      <div class="util-day-rooms">
        <div class="util-day-col">
          <h4 class="util-subtitle">Utilized on ${escapeHtml(utilizationDay)} <span class="util-count">${usedToday.length}</span></h4>
          ${usedList}
        </div>
        <div class="util-day-col">
          <h4 class="util-subtitle">Vacant all day on ${escapeHtml(utilizationDay)} <span class="util-count">${vacantToday.length}</span></h4>
          ${vacantList}
        </div>
      </div>
      <h4 class="util-subtitle">By room <small>busiest first; click a room to open its timetable</small></h4>
      <div class="util-rows">${roomRows}</div>`}
    </div>`;
}

function renderRoomUseCard() {
  const box = document.getElementById('roomUseCard');
  if (!box) return;
  const { activeTerm } = getActiveAcademicContext();
  const filterButtons = roomFilterButtonsHtml();
  const shown = ROOMS.filter(r => utilizationTypeFilter === 'All' || r.type === utilizationTypeFilter);
  const { rooms, hasConcurrent } = computeRoomUtilization(activeTerm, shown);
  const [minRoomHours, maxRoomHours] = ROOM_WEEK_TARGET_HOURS;
  const targetHoursLabel = minRoomHours === maxRoomHours ? `${minRoomHours}` : `${minRoomHours}–${maxRoomHours}`;
  const hrs = h => h.toLocaleString('en-US', { maximumFractionDigits: 1 });

  box.innerHTML = `
    <div class="card-header util-header">
      <div><h3>Room Use</h3><p>Share of the ${ROOM_WEEKLY_HOURS}-hour core week (Mon–Sat, 7:00 AM–5:00 PM)${hasConcurrent ? ', including overlapping terms' : ''}; target ${targetHoursLabel} hrs</p></div>
      <div class="util-filter" role="group" aria-label="Room type">${filterButtons}</div>
    </div>
    ${reportTable(
      ['Room', 'Type', 'Classes', 'Hours', 'Use', 'Target Status'],
      rooms.map(r => {
        const notes = [];
        if (r.otherHours > 0.01) notes.push(`incl. ${hrs(Math.round(r.otherHours * 10) / 10)} hrs overlapping`);
        if (r.extendedHours > 0.01) notes.push(`incl. ${hrs(Math.round(r.extendedHours * 10) / 10)} hrs outside 7 AM–5 PM`);
        return [
          `<button type="button" class="report-jump-link" onclick="openOverviewTimetable('room', ${jsArg(r.code)})" title="Open ${escapeHtml(r.code)} timetable"><strong>${escapeHtml(r.code)}</strong></button>`,
          escapeHtml(r.type),
          r.allClasses,
          `${r.hours.toFixed(1)} hrs${notes.length ? ` <span class="report-subnote">(${escapeHtml(notes.join('; '))})</span>` : ''}`,
          `${r.percent}%`,
          roomTargetBadge(r.hours)
        ];
      }),
      'No rooms match this filter.'
    )}`;
}

function reportsTermSwitcherHtml(activeSy, activeTerm) {
  const canEdit = typeof canEditSchedule === 'function' && canEditSchedule();
  const { currentTerms } = getSchoolCurrentContext();
  let list = canEdit
    ? SCHOOL_TERMS.filter(t => t.yearId === activeSy.id).slice().sort((a, b) => (schoolLevelOfTerm(a) === 'shs' ? 1 : 0) - (schoolLevelOfTerm(b) === 'shs' ? 1 : 0) || a.id - b.id)
    : currentTerms.slice();
  if (!list.some(t => t.id === activeTerm.id)) list.unshift(activeTerm);
  if (list.length <= 1) return '';
  const options = list.map(t => {
    const lvl = schoolLevelOfTerm(t) === 'shs' ? 'SHS' : 'College';
    const currentTag = t.isActive ? ' (current)' : '';
    return `<option value="${t.id}" ${t.id === activeTerm.id ? 'selected' : ''}>${lvl} · ${escapeHtml(t.termName)}${currentTag}</option>`;
  }).join('');
  return `<div class="report-term-picker">
    <label for="reportsTermSelect">Term:</label>
    <select id="reportsTermSelect" class="form-input" onchange="setViewingTerm(Number(this.value))">${options}</select>
  </div>`;
}

function renderScheduleReports() {
  const root = document.getElementById('reportsContent');
  if (!root) return;

  const { activeSy, activeTerm } = getActiveAcademicContext();
  const termLevel = termSchoolLevel(activeTerm.id);
  const termLevelLabel = termLevel === 'shs' ? 'SHS' : 'College';
  const classes = activeTermClasses();
  const canEdit = typeof canEditSchedule === 'function' && canEditSchedule();
  const publication = !canEdit && typeof termPublication === 'function' ? termPublication(activeTerm.id) : null;

  const allLoads = FACULTY.map(fac => {
    const otherUnits = concurrentLoadUnits(fac.name, activeTerm.id);
    const termClasses = classes.filter(c => c.instructor === fac.name);
    const level = facultyTeachingLevel(fac);
    const matchesLevel = facultyTeachesLevel(fac, termLevel) || termClasses.length > 0;
    return {
      name: fac.name,
      status: fac.status || 'Full-time',
      level,
      matchesLevel,
      classes: termClasses.length,
      hours: termClasses.reduce((sum, c) => sum + classMinutes(c), 0) / 60,
      units: facultyLoadUnits(fac.name, classes) + otherUnits,
      otherUnits,
      min: facultyMinUnits(fac),
      max: facultyMaxUnits(fac)
    };
  }).sort((a, b) => b.units - a.units || a.name.localeCompare(b.name));

  const levelLoads = allLoads.filter(l => l.matchesLevel);
  const shownLoads = teacherLoadScope === 'all' ? allLoads : levelLoads;

  const missing = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id).flatMap(section =>
    sectionSubjectProgress(section)
      .filter(p => p.scheduledMinutes < p.requiredMinutes)
      .map(p => ({
        section: section.code,
        subject: p.subject,
        label: p.label,
        required: p.requiredMinutes / 60,
        scheduled: p.scheduledMinutes / 60,
        remaining: (p.requiredMinutes - p.scheduledMinutes) / 60
      })));

  const noClasses = l => l.classes === 0 && l.units <= 0.001;
  const overLimit = levelLoads.filter(l => l.units > l.max + 0.001);
  const underMin = levelLoads.filter(l => !noClasses(l) && l.units < l.min - 0.001);

  const summary = [
    ['Classes This Term', classes.length, 'utilization', 'View Classroom Utilization'],
    ['Subjects Missing Hours', missing.length, 'missing', 'View Subjects Missing Hours'],
    ['Teachers Over Max', overLimit.length, 'loads', 'View Teacher Loads'],
    ['Teachers Under Min', underMin.length, 'loads', 'View Teacher Loads']
  ];
  const loadBadge = l => l.units > l.max + 0.001 ? '<span class="badge badge-danger">Over max</span>'
    : noClasses(l) ? '<span class="badge">No classes</span>'
    : l.units < l.min - 0.001 ? '<span class="badge badge-warning">Under min</span>' : '<span class="badge badge-success">Within range</span>';
  const levelBadge = lvl => {
    const style = lvl === 'shs' ? 'background:#F3E8FF; color:#6B21A8;' : lvl === 'mixed' ? 'background:#FEF3C7; color:#92400E;' : 'background:#DBEAFE; color:#1E40AF;';
    const shortLabel = lvl === 'shs' ? 'SHS' : lvl === 'mixed' ? 'Both' : 'College';
    return `<span class="badge" style="${style}" title="${escapeHtml(TEACHING_LEVEL_NAMES[lvl] || shortLabel)}">${shortLabel}</span>`;
  };

  const tabs = [
    ['utilization', 'Utilization'],
    ['missing', `Missing Hours${missing.length ? ` (${missing.length})` : ''}`],
    ['loads', 'Teacher Loads'],
    ['rooms', 'Room Use']
  ];
  if (!tabs.some(([key]) => key === reportsTab)) reportsTab = 'utilization';
  const panel = (key, html) => `<div class="report-tab-panel" id="reportPanel-${key}" role="tabpanel" aria-labelledby="reportTab-${key}" ${key === reportsTab ? '' : 'hidden'}>${html}</div>`;
  const termHeading = `${activeTerm.termName} ${activeSy.yearCode} · ${termLevelLabel}` + (publication ? ` · Published ${publishedAtLabel(publication)}` : '');

  root.innerHTML = `
    <div class="report-header-bar">
      <p class="report-term">${escapeHtml(termHeading)}</p>
      ${reportsTermSwitcherHtml(activeSy, activeTerm)}
    </div>
    <div class="stats-row">${summary.map(([label, value, tabKey, title]) => `
      <button type="button" class="stat-card report-kpi-btn" onclick="setReportsTab('${tabKey}')" title="${escapeHtml(title)}">
        <div><div class="stat-value">${value}</div><div class="stat-label">${escapeHtml(label)}</div></div>
      </button>`).join('')}
    </div>
    <div class="report-tabs" role="tablist" aria-label="Schedule Overview sections">
      ${tabs.map(([key, label]) => `<button type="button" class="report-tab${key === reportsTab ? ' is-active' : ''}" role="tab" id="reportTab-${key}"
        aria-selected="${key === reportsTab}" aria-controls="reportPanel-${key}" data-tab="${key}" onclick="setReportsTab(this.dataset.tab)">${escapeHtml(label)}</button>`).join('')}
    </div>
    ${panel('utilization', '<div class="card report-card" id="utilizationCard"></div>')}
    ${panel('missing', `<div class="card report-card"><div class="card-header"><div><h3>Subjects Missing Hours</h3><p>Included subjects that don't have their full weekly hours yet; click a section to open its timetable</p></div></div>
      ${reportTable(
        ['Section', 'Subject', 'Required', 'Scheduled', 'Remaining'],
        missing.map(m => [
          `<button type="button" class="report-jump-link" onclick="openOverviewTimetable('section', ${jsArg(m.section)})" title="Open ${escapeHtml(m.section)} timetable"><strong>${escapeHtml(m.section)}</strong></button>`,
          `${escapeHtml(m.label)} ${escapeHtml(m.subject.name)}`,
          `${formatUnits(m.required)} hrs`,
          `${formatUnits(m.scheduled)} hrs`,
          `<strong style="color:var(--warning);">${formatUnits(m.remaining)} hrs</strong>`
        ]),
        'Every subject has its full weekly hours.'
      )}
    </div>`)}
    ${panel('loads', `<div class="card report-card"><div class="card-header util-header"><div><h3>Teacher Loads</h3><p>Teaching units against each teacher's minimum and maximum, counting overlapping College/SHS terms (SHS classes count 1 unit per teaching hour)</p></div>
      <div class="util-filter" role="group" aria-label="Teacher level filter">
        <button type="button" class="btn btn-sm ${teacherLoadScope === 'level' ? 'btn-primary' : 'btn-outline'}" aria-pressed="${teacherLoadScope === 'level'}" onclick="setTeacherLoadScope('level')">${termLevelLabel} Faculty (${levelLoads.length})</button>
        <button type="button" class="btn btn-sm ${teacherLoadScope === 'all' ? 'btn-primary' : 'btn-outline'}" aria-pressed="${teacherLoadScope === 'all'}" onclick="setTeacherLoadScope('all')">All Faculty (${allLoads.length})</button>
      </div></div>
      ${reportTable(
        ['Teacher', 'Level', 'Status', 'Classes', 'Units', 'Hours this term', 'Min–Max', 'Load Status'],
        shownLoads.map(l => [
          `<button type="button" class="report-jump-link" onclick="openOverviewTimetable('teacher', ${jsArg(l.name)})" title="Open ${escapeHtml(l.name)} timetable"><strong>${escapeHtml(l.name)}</strong></button>`,
          levelBadge(l.level),
          escapeHtml(l.status),
          l.classes,
          `${formatUnits(l.units)} units${l.otherUnits > 0 ? ` <span class="report-subnote" title="Their classes in overlapping terms">(incl. ${formatUnits(l.otherUnits)} overlapping)</span>` : ''}`,
          `${l.hours.toFixed(1)} hrs`,
          `${l.min}–${l.max} units`,
          loadBadge(l)
        ]),
        'No teachers match this filter.'
      )}
    </div>`)}
    ${panel('rooms', '<div class="card report-card" id="roomUseCard"></div>')}
  `;
  renderUtilizationCard();
  renderRoomUseCard();
}

let reportsTab = 'utilization';
try { reportsTab = localStorage.getItem('sti_reports_tab') || 'utilization'; } catch (e) { }

window.setReportsTab = function(key) {
  reportsTab = key;
  try { localStorage.setItem('sti_reports_tab', key); } catch (e) { }
  document.querySelectorAll('#reportsContent .report-tab').forEach(tab => {
    const active = tab.dataset.tab === key;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('#reportsContent .report-tab-panel').forEach(p => { p.hidden = p.id !== `reportPanel-${key}`; });
};
