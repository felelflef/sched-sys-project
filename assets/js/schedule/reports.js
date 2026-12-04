// schedule overview
// teacher loads, room use and missing hours for the active term.

// a room's school day is 7:00 AM to 5:00 PM, monday to saturday: 10 hours a day, 60 a week (classes generate places
// until 7:00 PM count as use too)
const ROOM_DAY_HOURS = (NORMAL_DAY_END_MINUTE - NORMAL_DAY_START_MINUTE) / 60;
const ROOM_WEEKLY_HOURS = ROOM_DAY_HOURS * 6;

function reportTable(headings, rows, emptyMessage) {
  if (rows.length === 0) return `<p class="report-empty">${escapeHtml(emptyMessage)}</p>`;
  return `<div class="data-table-wrapper"><table class="data-table">
    <thead><tr>${headings.map(h => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
}

// classroom utilization: hours each room is occupied against the hours it is available
// a room in use should hold 48 to 60 class hours a week (ROOM_WEEK_TARGET_HOURS, the same target generate aims for)
let utilizationTypeFilter = 'All';
let utilizationDay = DAYS.includes(DAYS[new Date().getDay() - 1]) ? DAYS[new Date().getDay() - 1] : DAYS[0]; // today, or monday on sundays
let utilizationMonth = '';   // 'YYYY-MM'; empty picks this month when the term runs in it, otherwise the term's first month

window.setUtilizationMonth = function(month) {
  utilizationMonth = month;
  renderUtilizationCard();
};

// 'YYYY-MM-DD' of a date, in the school's own calendar days
function isoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// the class days of a term (monday to saturday, from its start date to its end date), each with its weekday. days
// between terms (breaks) belong to no term, so they are left out of the month and year figures.
function termClassDays(term) {
  if (!term || !term.startDate || !term.endDate) return [];
  const days = [];
  const end = new Date(`${term.endDate}T00:00:00`);
  for (const d = new Date(`${term.startDate}T00:00:00`); d <= end; d.setDate(d.getDate() + 1)) {
    if (d.getDay() === 0) continue;
    days.push({ date: isoDate(d), month: isoDate(d).slice(0, 7), day: DAYS[d.getDay() - 1] });
  }
  return days;
}

// room-hours used and available on each class day of the given terms, for the given rooms. A term's weekly timetable
// repeats every week of the term; terms running at the same time add up on the days they share.
function utilizationByDate(terms, roomCodes) {
  const byDate = {};
  terms.forEach(term => {
    const termClasses = MASTER_SCHEDULE_DATA.filter(c => c.termId === term.id && roomCodes.has(c.room));
    const minutesOn = Object.fromEntries(DAYS.map(day => [day, termClasses.filter(c => c.day === day).reduce((sum, c) => sum + classMinutes(c), 0)]));
    termClassDays(term).forEach(({ date, month, day }) => {
      const entry = byDate[date] = byDate[date] || { month, used: 0, available: roomCodes.size * ROOM_DAY_HOURS * 60 };
      entry.used += minutesOn[day];
    });
  });
  return byDate;
}

// totals of a list of class days: hours used, hours available, %, and how many class days
function utilizationTotals(entries) {
  const used = entries.reduce((sum, e) => sum + e.used, 0) / 60;
  const available = entries.reduce((sum, e) => sum + e.available, 0) / 60;
  return { used, available, percent: available ? used / available * 100 : 0, days: entries.length };
}

window.setUtilizationTypeFilter = function(type) {
  utilizationTypeFilter = type;
  renderUtilizationCard();
};

window.setUtilizationDay = function(day) {
  utilizationDay = day;
  renderUtilizationCard();
};

// "7:00 – 10:00 AM" or "11:30 AM – 1:00 PM"
function utilizationTimeRange(startMin, endMin) {
  const start = formatTime12(minutesToTime(startMin));
  const end = formatTime12(minutesToTime(endMin));
  return start.slice(-2) === end.slice(-2) ? `${start.slice(0, -3)} – ${end}` : `${start} – ${end}`;
}

// a room's classes on one day, joined into the stretches it is occupied (back-to-back classes become one stretch)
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

// draws room use for the chosen room type: hours each room is used against hours it is open, by day, week, month and year
function renderUtilizationCard() {
  const box = document.getElementById('utilizationCard');
  if (!box) return;
  const classes = activeTermClasses();
  const types = [...new Set(ROOMS.map(r => r.type))].sort();
  if (utilizationTypeFilter !== 'All' && !types.includes(utilizationTypeFilter)) utilizationTypeFilter = 'All';
  const shown = ROOMS.filter(r => utilizationTypeFilter === 'All' || r.type === utilizationTypeFilter);
  const shownCodes = new Set(shown.map(r => r.code));
  const shownClasses = classes.filter(c => shownCodes.has(c.room));

  const rooms = shown.map(room => {
    const hours = shownClasses.filter(c => c.room === room.code).reduce((sum, c) => sum + classMinutes(c), 0) / 60;
    // rounded so the flags agree with the percentage shown beside each bar
    return { code: room.code, type: room.type, hours, percent: Math.round(hours / ROOM_WEEKLY_HOURS * 100) };
  }).sort((a, b) => b.hours - a.hours || a.code.localeCompare(b.code));

  const days = DAYS.map(day => {
    const hours = shownClasses.filter(c => c.day === day).reduce((sum, c) => sum + classMinutes(c), 0) / 60;
    const available = shown.length * ROOM_DAY_HOURS;
    return { day, hours, available, percent: available ? hours / available * 100 : 0 };
  });

  const occupied = rooms.reduce((sum, r) => sum + r.hours, 0);
  const available = shown.length * ROOM_WEEKLY_HOURS;
  const overall = available ? occupied / available * 100 : 0;
  const [minRoomHours, maxRoomHours] = ROOM_WEEK_TARGET_HOURS;
  const inUse = rooms.filter(r => r.hours > 0);
  const inTarget = inUse.filter(r => r.hours >= minRoomHours && r.hours <= maxRoomHours).length;
  const belowTarget = inUse.filter(r => r.hours < minRoomHours).length;
  const pct = p => `${Math.round(p)}%`;
  const hrs = h => h.toLocaleString('en-US', { maximumFractionDigits: 1 });
  const barWidth = p => `${Math.min(100, Math.max(0, p)).toFixed(1)}%`;

  // day, week, month and school year: the weekly timetable repeated over the term's real class days
  const { activeSy, activeTerm } = getActiveAcademicContext();
  const termByDate = Object.values(utilizationByDate([activeTerm], shownCodes));
  const months = [...new Set(termByDate.map(e => e.month))].sort();
  const thisMonth = isoDate(new Date()).slice(0, 7);
  if (!months.includes(utilizationMonth)) utilizationMonth = months.includes(thisMonth) ? thisMonth : (months[0] || '');
  const monthName = month => month ? new Date(`${month}-01T00:00:00`).toLocaleString('en-US', { month: 'long', year: 'numeric' }) : '';
  const monthTotals = months.map(month => ({ month, ...utilizationTotals(termByDate.filter(e => e.month === month)) }));
  const pickedMonth = monthTotals.find(m => m.month === utilizationMonth) || { used: 0, available: 0, percent: 0, days: 0 };
  const yearTerms = SCHOOL_TERMS.filter(t => t.yearId === activeSy.id && t.startDate && t.endDate);
  const yearTotals = utilizationTotals(Object.values(utilizationByDate(yearTerms, shownCodes)));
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

  const filterButtons = ['All', ...types].map(t => `
    <button type="button" class="btn btn-sm ${t === utilizationTypeFilter ? 'btn-primary' : 'btn-outline'}" aria-pressed="${t === utilizationTypeFilter}"
      data-type="${escapeHtml(t)}" onclick="setUtilizationTypeFilter(this.dataset.type)">${escapeHtml(t === 'All' ? 'All Rooms' : t)}</button>`).join('');

  // generate fills as few rooms as the classes need and leaves the rest free, so the rooms in use are the headline;
  // the share of all rooms counts the free ones too
  const inUseHours = inUse.reduce((sum, r) => sum + r.hours, 0);
  const inUseAverage = inUse.length ? inUseHours / (inUse.length * ROOM_WEEKLY_HOURS) * 100 : 0;
  const tiles = [
    [pct(inUseAverage), `Rooms in use (${inUse.length}): average use`],
    [pct(overall), `All ${shown.length} rooms, counting free ones`],
    [`${hrs(Math.round(occupied * 10) / 10)} <span class="util-tile-of">of ${hrs(available)} hrs</span>`, 'Hours occupied vs available'],
    [`${inTarget} <span class="util-tile-of">of ${inUse.length}</span>`, `Rooms in use at ${minRoomHours}–${maxRoomHours} hrs a week`],
    [belowTarget, `Rooms in use under ${minRoomHours} hrs`]
  ];

  // each day column is also the button that picks the day for the room lists below it
  const dayColumns = days.map(d => `
    <button type="button" class="util-day${d.day === utilizationDay ? ' is-selected' : ''}" aria-pressed="${d.day === utilizationDay}"
      data-day="${escapeHtml(d.day)}" onclick="setUtilizationDay(this.dataset.day)"
      title="${escapeHtml(d.day)}: ${hrs(Math.round(d.hours * 10) / 10)} of ${hrs(d.available)} room-hours used (${pct(d.percent)}). Click to see which rooms are used and vacant.">
      <span class="util-day-value">${pct(d.percent)}</span>
      <span class="util-day-track"><span class="util-day-fill" style="height:${barWidth(d.percent)}"></span></span>
      <span class="util-day-label">${escapeHtml(d.day)}</span>
    </button>`).join('');

  // the picked day: rooms with classes (hours and the stretches they are occupied) and rooms vacant all day
  const dayRooms = shown.map(room => {
    const stretches = occupiedStretches(shownClasses.filter(c => c.room === room.code && c.day === utilizationDay));
    return { code: room.code, type: room.type, stretches, hours: stretches.reduce((sum, [s, e]) => sum + e - s, 0) / 60 };
  });
  const usedToday = dayRooms.filter(r => r.hours > 0).sort((a, b) => b.hours - a.hours || a.code.localeCompare(b.code));
  const vacantToday = dayRooms.filter(r => r.hours === 0).sort((a, b) => a.code.localeCompare(b.code));
  const usedList = usedToday.length === 0 ? '<p class="util-none">No rooms are used on this day.</p>' : `<ul class="util-used-list">${usedToday.map(r => `
    <li><span class="util-room"><strong>${escapeHtml(r.code)}</strong><small>${escapeHtml(r.type)}</small></span>
      <span class="util-used-hours">${hrs(Math.round(r.hours * 10) / 10)} hrs</span>
      <span class="util-used-times">${r.stretches.map(([s, e]) => escapeHtml(utilizationTimeRange(s, e))).join('<br>')}</span></li>`).join('')}</ul>`;
  const vacantList = vacantToday.length === 0 ? '<p class="util-none">Every room has at least one class on this day.</p>'
    : `<ul class="util-vacant-list">${vacantToday.map(r => `<li title="${escapeHtml(r.type)}">${escapeHtml(r.code)}</li>`).join('')}</ul>`;

  const roomRows = rooms.map(r => {
    const flag = r.hours === 0 ? '<span class="badge">Free all week</span>'
      : r.hours < minRoomHours ? `<span class="badge badge-warning">Under ${minRoomHours} hrs</span>`
      : r.hours > maxRoomHours ? `<span class="badge badge-danger">Over ${maxRoomHours} hrs</span>` : '<span class="badge badge-success">On target</span>';
    return `
      <div class="util-row" title="${escapeHtml(r.code)} (${escapeHtml(r.type)}): ${hrs(Math.round(r.hours * 10) / 10)} of ${ROOM_WEEKLY_HOURS} hrs occupied, ${hrs(Math.round((ROOM_WEEKLY_HOURS - r.hours) * 10) / 10)} hrs free (${pct(r.percent)})">
        <span class="util-room"><strong>${escapeHtml(r.code)}</strong><small>${escapeHtml(r.type)}</small></span>
        <div class="util-track" role="img" aria-label="${escapeHtml(r.code)} ${pct(r.percent)} occupied"><div class="util-fill" style="width:${barWidth(r.percent)}"></div></div>
        <span class="util-value">${hrs(Math.round(r.hours * 10) / 10)} / ${ROOM_WEEKLY_HOURS} hrs <strong>${pct(r.percent)}</strong></span>
        <span class="util-flag">${flag}</span>
      </div>`;
  }).join('');

  box.innerHTML = `
    <div class="card-header util-header">
      <div><h3>Classroom Utilization</h3><p>Hours each room is occupied against the ${ROOM_WEEKLY_HOURS} hours it is available each week (Mon–Sat, 7:00 AM–5:00 PM); target ${minRoomHours}–${maxRoomHours} hrs for each room in use</p></div>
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
      <h4 class="util-subtitle">By room <small>busiest first; the gray part is free time</small></h4>
      <div class="util-rows">${roomRows}</div>`}
    </div>`;
}

// draws the schedule overview page: summary numbers and the tabs for teacher loads, room use and missing hours
function renderScheduleReports() {
  const root = document.getElementById('reportsContent');
  if (!root) return;

  const { activeSy, activeTerm } = getActiveAcademicContext();
  const classes = activeTermClasses();

  const loads = FACULTY.map(fac => ({
    name: fac.name,
    status: fac.status || 'Full-time',
    classes: classes.filter(c => c.instructor === fac.name).length,
    hours: facultyWeeklyHours(fac.name),
    units: facultyLoadUnits(fac.name) + concurrentLoadUnits(fac.name, activeTerm.id),
    otherUnits: concurrentLoadUnits(fac.name, activeTerm.id),
    min: facultyMinUnits(fac),
    max: facultyMaxUnits(fac)
  })).sort((a, b) => b.units - a.units);

  const rooms = ROOMS.map(room => {
    const roomClasses = classes.filter(c => c.room === room.code);
    const hours = roomClasses.reduce((sum, c) => sum + classMinutes(c), 0) / 60;
    return { code: room.code, type: room.type, classes: roomClasses.length, hours, percent: Math.round(hours / ROOM_WEEKLY_HOURS * 100) };
  }).sort((a, b) => b.hours - a.hours);

  const missing = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id).flatMap(section =>
    sectionSubjectProgress(section)
      .filter(p => p.scheduledMinutes < p.requiredMinutes)
      .map(p => ({ section: section.code, subject: p.subject, label: p.label, required: p.requiredMinutes / 60, scheduled: p.scheduledMinutes / 60 })));
  const overLimit = loads.filter(l => l.units > l.max + 0.001);
  // counted as generate's results count them: teachers with classes this term who are below their minimum.
  // teachers with no classes at all are shown as "No classes" in teacher loads instead.
  const noClasses = l => l.classes === 0 && l.units <= 0.001;
  const underMin = loads.filter(l => !noClasses(l) && l.classes > 0 && l.units < l.min - 0.001);

  const summary = [
    ['Classes This Term', classes.length],
    ['Subjects Missing Hours', missing.length],
    ['Teachers Over Max', overLimit.length],
    ['Teachers Under Min', underMin.length]
  ];
  const loadBadge = l => l.units > l.max + 0.001 ? '<span class="badge badge-danger">Over max</span>'
    : noClasses(l) ? '<span class="badge">No classes</span>'
    : l.units < l.min - 0.001 ? '<span class="badge badge-warning">Under min</span>' : '<span class="badge badge-success">Within range</span>';

  // the four sections are tabs, so only one shows at a time; the last one opened is remembered in this browser
  const tabs = [
    ['utilization', 'Utilization'],
    ['missing', `Missing Hours${missing.length ? ` (${missing.length})` : ''}`],
    ['loads', 'Teacher Loads'],
    ['rooms', 'Room Use']
  ];
  if (!tabs.some(([key]) => key === reportsTab)) reportsTab = 'utilization';
  const panel = (key, html) => `<div class="report-tab-panel" id="reportPanel-${key}" role="tabpanel" aria-labelledby="reportTab-${key}" ${key === reportsTab ? '' : 'hidden'}>${html}</div>`;

  root.innerHTML = `
    <p class="report-term">${escapeHtml(activeTerm.termName)} ${escapeHtml(activeSy.yearCode)}</p>
    <div class="stats-row">${summary.map(([label, value]) => `
      <div class="stat-card"><div><div class="stat-value">${value}</div><div class="stat-label">${escapeHtml(label)}</div></div></div>`).join('')}
    </div>
    <div class="report-tabs" role="tablist" aria-label="Schedule Overview sections">
      ${tabs.map(([key, label]) => `<button type="button" class="report-tab${key === reportsTab ? ' is-active' : ''}" role="tab" id="reportTab-${key}"
        aria-selected="${key === reportsTab}" aria-controls="reportPanel-${key}" data-tab="${key}" onclick="setReportsTab(this.dataset.tab)">${escapeHtml(label)}</button>`).join('')}
    </div>
    ${panel('utilization', '<div class="card report-card" id="utilizationCard"></div>')}
    ${panel('missing', `<div class="card report-card"><div class="card-header"><div><h3>Subjects Missing Hours</h3><p>Included subjects that don't have their full weekly hours yet</p></div></div>
      ${reportTable(['Section', 'Subject', 'Required', 'Scheduled'], missing.map(m => [escapeHtml(m.section), `${escapeHtml(m.label)} ${escapeHtml(m.subject.name)}`, `${m.required} hrs`, `${m.scheduled} hrs`]), 'Every subject has its full weekly hours.')}
    </div>`)}
    ${panel('loads', `<div class="card report-card"><div class="card-header"><div><h3>Teacher Loads</h3><p>Teaching units against each teacher's minimum and maximum, counting the College or SHS term that runs at the same time (SHS classes count 1 unit per teaching hour)</p></div></div>
      ${reportTable(['Teacher', 'Status', 'Classes', 'Units', 'Hours this term', 'Min–Max', ''], loads.map(l => [escapeHtml(l.name), escapeHtml(l.status), l.classes, `${formatUnits(l.units)} units${l.otherUnits > 0 ? ` <span style="font-size:0.857rem; color:var(--text-secondary);" title="Their classes in the term of the other level that runs at the same time">(incl. ${formatUnits(l.otherUnits)} from overlapping terms)</span>` : ''}`, `${l.hours.toFixed(1)} hrs`, `${l.min}–${l.max} units`, loadBadge(l)]), 'No teachers yet.')}
    </div>`)}
    ${panel('rooms', `<div class="card report-card"><div class="card-header"><div><h3>Room Use</h3><p>Share of the ${ROOM_WEEKLY_HOURS}-hour school week (Mon–Sat, 7:00 AM–5:00 PM) each room is booked</p></div></div>
      ${reportTable(['Room', 'Type', 'Classes', 'Hours', 'Use'], rooms.map(r => [escapeHtml(r.code), escapeHtml(r.type), r.classes, `${r.hours.toFixed(1)} hrs`, `${r.percent}%`]), 'No rooms yet.')}
    </div>`)}
  `;
  renderUtilizationCard();
}

// which schedule overview tab is open (a per-browser convenience; it falls back to utilization)
let reportsTab = 'utilization';
try { reportsTab = localStorage.getItem('sti_reports_tab') || 'utilization'; } catch (e) { /* storage blocked */ }

// switches the overview tab and remembers it for next time
window.setReportsTab = function(key) {
  reportsTab = key;
  try { localStorage.setItem('sti_reports_tab', key); } catch (e) { /* kept for this visit only */ }
  document.querySelectorAll('#reportsContent .report-tab').forEach(tab => {
    const active = tab.dataset.tab === key;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('#reportsContent .report-tab-panel').forEach(p => { p.hidden = p.id !== `reportPanel-${key}`; });
};
