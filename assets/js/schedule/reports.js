const ROOM_WINDOW_HOURS = (CLASS_DAY_END - CLASS_DAY_START) / 60;
const ROOM_DAY_HOURS = ROOM_WINDOW_HOURS;
const ROOM_WEEKLY_HOURS = ROOM_DAY_HOURS * DAYS.length;

function reportTable(headings, rows, emptyMessage) {
  if (rows.length === 0) return `<p class="report-empty">${escapeHtml(emptyMessage)}</p>`;
  return `<div class="data-table-wrapper"><table class="data-table">
    <thead><tr>${headings.map(h => `<th scope="col">${escapeHtml(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
}

let utilizationDay = DAYS.includes(DAYS[new Date().getDay() - 1]) ? DAYS[new Date().getDay() - 1] : DAYS[0];

window.openOverviewTimetable = function(mode, value) {
  if (!value) return;
  if (typeof canEditSchedule === 'function' && canEditSchedule()) {
    if (mode === 'section') {
      const pf = document.getElementById('programFilter');
      const yf = document.getElementById('yearFilter');
      if (pf) pf.value = 'all';
      if (yf) yf.value = 'all';
      document.getElementById('gridAttention').checked = false;
      document.getElementById('sectionSearchInput').value = '';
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
  viewerTermId = null;
  if (typeof viewerSelection === 'object') viewerSelection[mode] = value;
  if (typeof viewerMode !== 'undefined') viewerMode = mode;
  switchPage('viewer');
};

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

function vacantIntervals(bookings, from, to, minimum) {
  const free = [];
  let cursor = from;
  for (const [start,end] of occupiedStretches(bookings)) {
    if (start >= to) break;
    if (start - cursor >= minimum) free.push([cursor,start]);
    cursor = Math.max(cursor,end);
  }
  if (to - cursor >= minimum) free.push([cursor,to]);
  return free;
}

function defaultVacancyTime() {
  const now = new Date();
  const mins = Math.floor((now.getHours() * 60 + now.getMinutes()) / 30) * 30;
  return String(mins >= CLASS_DAY_START && mins < CLASS_DAY_END ? mins : 8 * 60);
}
function defaultVacancySearch() {
  return {
    day: utilizationDay,
    at: defaultVacancyTime(), // '' = All day, or minutes-from-midnight (e.g. '960' = 4:00 PM)
    seats: '',
    dayIndex: 0
  };
}
let vacancySearch = defaultVacancySearch();
let vacancyResults = [];
let vacancyExportMeta = { headers: [], note: '' };

function checkRoomAtTime(day, at = defaultVacancyTime()) {
  vacancySearch = { ...defaultVacancySearch(), day, at, dayIndex: 0 };
  setReportsTab('vacant');
}
function stepVacancyDay(delta) {
  vacancySearch.dayIndex = (vacancySearch.dayIndex || 0) + delta;
  renderVacancies();
}
function openingTime(start, end) {
  return reportClock(start) + ' – ' + reportClock(end);
}

function openingDuration(minutes) {
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return [hours ? hours + ' hr' : '', rest ? rest + ' min' : ''].filter(Boolean).join(' ');
}

function roomNextClass(bookings, afterMin) {
  const next = bookings
    .map(c => ({ c, start: timeToMinutes(c.startTime) }))
    .filter(x => x.start >= afterMin)
    .sort((a, b) => a.start - b.start)[0];
  if (!next) return 'Free until closing (7:00 PM)';
  return `Next: ${next.c.subjectCode || next.c.section} at ${reportClock(next.start)}`;
}

function vacancyCard() {
  const f = vacancySearch;
  const select = (key, label, values) =>
    `<label>${label}<select class="form-input" data-vfield="${key}" onchange="vacancySearch.${key}=this.value;vacancySearch.dayIndex=0;renderVacancies()">${values.map(([value, text]) =>
      `<option value="${escapeHtml(String(value))}" ${String(value) === String(f[key]) ? 'selected' : ''}>${escapeHtml(String(text))}</option>`).join('')}</select></label>`;
  const timeOptions = [['', 'All day (show all free times)']];
  for (let t = CLASS_DAY_START; t < CLASS_DAY_END; t += 30) timeOptions.push([String(t), reportClock(t)]);
  return `<section class="card report-card ra-finder">
    <header class="card-header"><div><h3>Vacant Rooms &amp; Free Times</h3>
    <p>Pick a day and time (e.g. <strong>Thu</strong> + <strong>4:00 PM</strong>) to see every free room right then, or pick <strong>All day</strong> for the full vacant-time list. Includes overlapping semesters.</p></div></header>
    <form id="vacancyFilters" onsubmit="return false">
      ${select('day', 'Day', [['', 'All days (Mon–Sat)'], ...DAYS.map(d => [d, d])])}
      ${select('at', 'Time', timeOptions)}
      <label>Minimum seats<input class="form-input" type="number" min="1" step="1" placeholder="Any" value="${escapeHtml(f.seats)}"
        oninput="vacancySearch.seats=this.value;vacancySearch.dayIndex=0;renderVacancies()"></label>
    </form>
    <div id="vacancyRows" aria-live="polite"></div>
  </section>`;
}

function renderVacancies() {
  const f = vacancySearch, box = document.getElementById('vacancyRows');
  if (!box) return;
  vacancyResults = [];
  const seatsInput = document.querySelector('#vacancyFilters input');
  if (seatsInput && !seatsInput.validity.valid) {
    box.innerHTML = '<p class="report-empty">Enter a positive minimum seat count.</p>';
    return;
  }
  const atTime = f.at !== '';
  const atMin = Number(f.at);
  const candidates = reportRoomCandidates().filter(r => !f.seats || r.cap >= Number(f.seats));
  const { rooms, allByRoomDay } = reportUtilization(getActiveAcademicContext().activeTerm, candidates);
  const used = new Map(rooms.map(r => [r.code, r.hours]));
  const dayPages = [];
  const found = new Set();
  let slotCount = 0;

  vacancyExportMeta = atTime
    ? {
        headers: ['Day', 'Room', 'Room type', 'Floor', 'Seats', 'Status', 'Free window', `Free from ${reportClock(atMin)}`, 'Next class', 'Week left (h)'],
        note: `Rooms free at ${reportClock(atMin)}${f.day ? ' on ' + f.day : ' (Mon–Sat)'}. Full uninterrupted free windows are shown; overlapping terms are excluded.`
      }
    : {
        headers: ['Day', 'Room', 'Room type', 'Floor', 'Seats', 'Status', 'Free from', 'Until', 'Duration', 'Week left (h)'],
        note: `All vacant rooms and free periods (30 min minimum)${f.day ? ' on ' + f.day : ' (Mon–Sat)'}. Overlapping terms are excluded.`
      };

  for (const day of DAYS) {
    if (f.day && f.day !== day) continue;
    const matches = [];
    for (const room of candidates) {
      const list = allByRoomDay.get(room.code + '|' + day) || [];
      const remaining = Math.max(0, roomWeekMaxHours(room) - (used.get(room.code) || 0));
      const dayFree = vacantIntervals(list, CLASS_DAY_START, CLASS_DAY_END, 1);
      if (atTime) {
        const span = dayFree.find(([a, b]) => a <= atMin && b > atMin);
        if (!span) continue;
        matches.push({
          room,
          span,
          free: dayFree.filter(([a, b]) => (b - a) >= 30),
          vacant: !list.length,
          remaining,
          nextLabel: roomNextClass(list, span[1]),
          remFromTime: span[1] - atMin
        });
      } else {
        const free = dayFree.filter(([a, b]) => (b - a) >= 30);
        if (!free.length) continue;
        matches.push({ room, free, vacant: !list.length, remaining });
      }
    }
    if (!matches.length) continue;
    matches.sort((a, b) =>
      Number(b.vacant) - Number(a.vacant)
      || (atTime ? b.remFromTime - a.remFromTime : 0)
      || (f.seats ? a.room.cap - b.room.cap : 0)
      || a.room.code.localeCompare(b.room.code, undefined, { numeric: true })
    );

    const tableRows = [];
    for (const m of matches) {
      const { room, free, vacant, remaining } = m;
      found.add(room.code);
      const type = reportRoomKind(room);
      const status = vacant ? 'Vacant all day' : 'Partly utilized';
      const limitTag = remaining <= 0 ? '<br><span class="ra-pill ra-pill-limit">60h limit reached</span>' : '';
      if (atTime) {
        slotCount++;
        const [a, b] = m.span;
        const spanText = openingTime(a, b);
        const durText = `${openingDuration(b - atMin)} left from ${reportClock(atMin)}`;
        vacancyResults.push([day, room.code, type, room.floor || '-', room.cap, status, spanText, durText, m.nextLabel, formatUnits(remaining)]);
        const extraSlots = free.filter(([x, y]) => x !== a || y !== b);
        const extraNote = extraSlots.length
          ? `<div class="ra-sub-times">Also free: ${extraSlots.map(([x, y]) => escapeHtml(openingTime(x, y))).join(', ')}</div>`
          : '';
        tableRows.push([
          reportButton(room.code, `openRoomReport(${jsArg(room.code)})`),
          escapeHtml(type),
          escapeHtml(String(room.floor || '—')),
          Number(room.cap) || '—',
          `<span class="ra-time-chip">${escapeHtml(spanText)}</span><small class="ra-time-sub">${escapeHtml(durText)}</small>${extraNote}`,
          escapeHtml(m.nextLabel),
          `<span class="ra-pill ${vacant ? 'ra-pill-free' : 'ra-pill-partial'}">${status}</span>${limitTag}`,
          reportButton('Timetable', `openOverviewTimetable('room',${jsArg(room.code)})`)
        ]);
      } else {
        slotCount += free.length;
        free.forEach(([a, b]) => {
          vacancyResults.push([day, room.code, type, room.floor || '-', room.cap, status, reportClock(a), reportClock(b), reportHours(b - a), formatUnits(remaining)]);
        });
        const slotsHtml = free.map(([a, b]) =>
          `<div class="ra-slot-row"><span class="ra-time-chip">${escapeHtml(openingTime(a, b))}</span><small>${escapeHtml(openingDuration(b - a))}</small></div>`
        ).join('');
        tableRows.push([
          reportButton(room.code, `openRoomReport(${jsArg(room.code)})`),
          escapeHtml(type),
          escapeHtml(String(room.floor || '—')),
          Number(room.cap) || '—',
          slotsHtml,
          `<span class="ra-pill ${vacant ? 'ra-pill-free' : 'ra-pill-partial'}">${status}</span>${limitTag}`,
          `${formatUnits(remaining)} h`,
          reportButton('Timetable', `openOverviewTimetable('room',${jsArg(room.code)})`)
        ]);
      }
    }

    const headers = atTime
      ? ['Room', 'Type', 'Floor', 'Seats', 'Free window', 'Next class', 'Status', 'View']
      : ['Room', 'Type', 'Floor', 'Seats', 'Free times', 'Status', 'Week left', 'View'];
    dayPages.push({ day, count: matches.length, tableHtml: reportTable(headers, tableRows, '') });
  }

  const querySummary = atTime
    ? `Free at ${reportClock(atMin)}${f.day ? ' · ' + f.day : ' · Mon–Sat'}`
    : `All free times${f.day ? ' · ' + f.day : ' · Mon–Sat'}`;
  if (!slotCount || !dayPages.length) {
    box.innerHTML = `<p class="report-empty">No vacant rooms match <strong>${escapeHtml(querySummary)}</strong>. Try another time, day, room type, or fewer seats.</p>`;
    return;
  }
  const idx = Math.max(0, Math.min(f.dayIndex || 0, dayPages.length - 1));
  f.dayIndex = idx;
  const page = dayPages[idx];
  const dayPager = dayPages.length > 1
    ? `<div class="sheet-nav ra-day-pager">
        <button type="button" class="btn btn-outline btn-sm" onclick="stepVacancyDay(-1)" ${idx === 0 ? 'disabled' : ''}>‹ Previous</button>
        <span role="status">${idx + 1} of ${dayPages.length}</span>
        <button type="button" class="btn btn-outline btn-sm" onclick="stepVacancyDay(1)" ${idx + 1 >= dayPages.length ? 'disabled' : ''}>Next ›</button>
      </div>`
    : '';
  box.innerHTML = `<div class="ra-result-summary"><strong>${found.size} vacant room${found.size === 1 ? '' : 's'}</strong><span class="ra-query-badge">${escapeHtml(querySummary)}</span></div>
    <div class="ra-day-bar"><h4>${page.day} <small>${page.count} free room${page.count === 1 ? '' : 's'}</small></h4>${dayPager}</div>
    ${page.tableHtml}`;
}

function reportStretchMinutes(stretches) {
  let total = 0;
  let extended = 0;
  for (const [s, e] of stretches) {
    total += e - s;
    extended += Math.max(0, Math.min(e, NORMAL_DAY_START_MINUTE) - s)
      + Math.max(0, e - Math.max(s, NORMAL_DAY_END_MINUTE));
  }
  return { total, extended };
}

function computeRoomUtilization(activeTerm, roomList, usage = '') {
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
  const rooms = [];
  for (const room of roomList) {
    const daily = [];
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
        const st = reportStretchMinutes(occupiedStretches(allList));
        totalMin += st.total;
        extendedMin += st.extended;
        daily[di] = st;
      }
      if (termList.length) {
        termMin += reportStretchMinutes(occupiedStretches(termList)).total;
      }
    });
    const hours = totalMin / 60;
    const termHours = termMin / 60;
    const otherHours = Math.max(0, totalMin - termMin) / 60;
    const extendedHours = extendedMin / 60;
    // Only included rooms contribute to the daily totals and capacity.
    if (usage && roomUseLabel(hours, room) !== usage) {
      for (const day of DAYS) allByRoomDay.delete(room.code + '|' + day);
      continue;
    }
    daily.forEach((st, di) => {
      dayTotals[di].minutes += st.total;
      dayTotals[di].extendedMinutes += st.extended;
    });
    rooms.push({
      code: room.code,
      type: room.type,
      classes: classCountByRoom.get(room.code) || 0,
      allClasses: totalClasses,
      hours,
      termHours,
      otherHours,
      extendedHours,
      percent: Math.round(hours / ROOM_WEEKLY_HOURS * 100)
    });
  }
  rooms.sort((a, b) => b.hours - a.hours || a.code.localeCompare(b.code));

  const days = dayTotals.map(d => {
    const hours = d.minutes / 60;
    const available = rooms.length * ROOM_WINDOW_HOURS;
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

function roomTargetBadge(hours, room = null) {
  const [minRoomHours] = ROOM_WEEK_TARGET_HOURS;
  const maxRoomHours = room ? roomWeekMaxHours(room) : ROOM_WEEK_TARGET_HOURS[1];
  if (hours <= 0.001) return '<span class="badge">Free all week</span>';
  if (hours < minRoomHours - 0.001) return `<span class="badge badge-warning">Under ${minRoomHours} hrs</span>`;
  if (hours > maxRoomHours + 0.001) return `<span class="badge badge-danger">Over ${maxRoomHours} hrs</span>`;
  return '<span class="badge badge-success">On target</span>';
}
