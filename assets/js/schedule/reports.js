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
let utilizationMonth = '';
window.setUtilizationMonth = function(month) {
  utilizationMonth = month;
  renderUtilizationCard();
};

window.setUtilizationDay = function(day) {
  utilizationDay = day;
  renderUtilizationCard();
};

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
  document.getElementById('viewerOccupied').checked = false;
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

function defaultVacancySearch() {
  return {day:utilizationDay,mode:'open',from:String(CLASS_DAY_START),until:String(CLASS_DAY_END),duration:'60',seats:'',room:''};
}
let vacancySearch=defaultVacancySearch();
let vacancyResults=[];

function browseOpenings(day,mode) {
  vacancySearch={...defaultVacancySearch(),day,mode,duration:'30'};
  setReportsTab('vacant');
}
function openingTime(start,end) {
  return reportClock(start)+' – '+reportClock(end);
}

function openingDuration(minutes) {
  const hours=Math.floor(minutes/60), rest=minutes%60;
  return [hours?hours+' hr':'',rest?rest+' min':''].filter(Boolean).join(' ');
}

function roomDaySummary(rooms,byDay,day,showDays=false) {
  const open=[];
  for(const room of rooms) {
    const list=byDay.get(room.code+'|'+day)||[];
    if(!list.length) continue;
    const free=vacantIntervals(list,CLASS_DAY_START,CLASS_DAY_END,30);
    if(!free.length) continue;
    const longest=free.reduce((a,b)=>b[1]-b[0]>a[1]-a[0]?b:a);
    open.push({room,longest});
  }
  open.sort((a,b)=>(b.longest[1]-b.longest[0])-(a.longest[1]-a.longest[0]));
  const column=`<section class="ra-open-list">
    <h4>Partly utilized <span>${open.length}</span></h4><p>Longest available period of at least 30 minutes per room.</p>
    ${open.slice(0,4).map(({room,longest})=>`<button type="button" onclick="openRoomReport(${jsArg(room.code)})">
      <span><strong>${escapeHtml(room.code)}</strong><small>${escapeHtml(reportRoomKind(room))} · ${Number(room.cap)||'—'} seats</small></span>
      <span class="ra-time">${openingTime(...longest)}
        <small>${openingDuration(longest[1]-longest[0])} free</small></span></button>`).join('')||'<p class="ra-none">No matching rooms for this day.</p>'}
    <button class="ra-link" onclick="browseOpenings('${day}','open')">View all openings &rarr;</button>
    </section>`;
  const days=showDays?`<div class="ra-days">${DAYS.map(d=>`<button aria-pressed="${d===day}" onclick="utilizationDay='${d}';renderScheduleReports()">${d}</button>`).join('')}</div>`:'';
  return `<section class="card ra-day-card"><div class="card-header"><div><h3>Room availability · ${day}</h3>
    <p>Weekly schedule including overlapping terms. Select a room for details.</p></div>${days}</div>
    <div class="ra-open-lists">${column}</div></section>`;
}

function vacancyCard(inventory = reportRoomCandidates()) {
  const f=vacancySearch;
  if(!inventory.some(r=>r.code===f.room)) f.room='';
  const select=(key,label,values)=>reportSelect(label,values,f[key],`vacancySearch.${key}=this.value;renderVacancies()`);
  const times=[];
  for(let t=CLASS_DAY_START;t<=CLASS_DAY_END;t+=30) times.push([t,reportClock(t)]);
  const modes=[['open','All openings'],['partial','Partly utilized'],['exact','Free for entire time']];
  return `<section class="card report-card ra-finder">
    <header class="card-header"><div><h3>Find an available room</h3>
    <p>Openings account for overlapping semesters. Weekly capacity limits how much time you can add.</p>
    <label><input type="checkbox" ${!f.allFree?'checked':''} onchange="vacancySearch.allFree=!this.checked;renderVacancies()"> Available for scheduling only</label></div></header>
    <div class="ra-days ra-modes">${modes.map(([mode,name])=>`<button aria-pressed="${mode===f.mode}" onclick="vacancySearch.mode='${mode}';renderScheduleReports()">${name}</button>`).join('')}</div>
    <form id="vacancyFilters" onsubmit="return false">
      ${select('day','Day',[['','All days'],...DAYS.map(d=>[d,d])])}
      ${select('room','Room',[['','All rooms'],...inventory.map(r=>r.code).sort().map(c=>[c,c])])}
      <label>Minimum seats<input class="form-input" type="number" min="1" step="1" placeholder="Any" value="${escapeHtml(f.seats)}"
        oninput="vacancySearch.seats=this.value;renderVacancies()"></label>
      ${select('from','From',times.slice(0,-1))}${select('until','Until',times.slice(1))}
      ${['open','partial'].includes(f.mode)?select('duration','Minimum length',[30,60,90,120,150,180,240,300,360].map(n=>[n,openingDuration(n)])):''}
    </form>
    <div id="vacancyRows" aria-live="polite"></div>
  </section>`;
}

function renderVacancies(initialUsage) {
  const f=vacancySearch,box=document.getElementById('vacancyRows');
  if(!box) return;
  vacancyResults=[];
  const from=Number(f.from), until=Number(f.until);
  const minimum=f.mode==='exact'?until-from:Number(f.duration);
  if(from>=until||minimum>until-from||!document.querySelector('#vacancyFilters input').validity.valid) {
    box.innerHTML='<p class="report-empty">Use a positive seat count and a time window long enough for the requested duration.</p>';
    return;
  }
  const matchesFilters = r => (!f.room || f.room === r.code) && (!f.seats || r.cap >= Number(f.seats));
  const {inventory: available, rooms, allByRoomDay} = initialUsage ||
    reportUtilization(getActiveAcademicContext().activeTerm, reportRoomCandidates().filter(matchesFilters));
  const inventory = initialUsage ? available.filter(matchesFilters) : available;
  const used=new Map(rooms.map(r=>[r.code,r.hours]));
  const cards=[];
  const found=new Set();
  let count=0;
  for(const day of DAYS) {
    if(f.day&&f.day!==day) continue;
    const matches=[];
    for(const room of inventory) {
      const list=allByRoomDay.get(room.code+'|'+day)||[];
      if(f.mode==='partial'&&!list.length) continue;
      const free=vacantIntervals(list,from,until,minimum);
      if(!free.length) continue;
      const remaining=Math.max(0,roomWeekMaxHours(room)-used.get(room.code));
      if (!f.allFree && remaining*60<minimum) continue;
      matches.push({room,free,vacant:!list.length,remaining});
    }
    if(!matches.length) continue;
    matches.sort((a,b)=>Number(b.remaining>=minimum/60)-Number(a.remaining>=minimum/60)||(f.seats ? a.room.cap-b.room.cap : 0)||b.remaining-a.remaining||Number(b.vacant)-Number(a.vacant)||a.room.code.localeCompare(b.room.code,undefined,{numeric:true}));
    const items=matches.map(({room,free,vacant,remaining})=>{
      found.add(room.code);
      count+=free.length;
      const type=reportRoomKind(room);
      const status=vacant?'Unused':'Partly utilized';
      const spans=free.map(([a,b])=>{
        vacancyResults.push([day,room.code,type,room.floor||'-',room.cap,status,reportClock(a),reportClock(b),reportHours(b-a),formatUnits(remaining)]);
        return `<li><span>${openingTime(a,b)}</span><b>${openingDuration(b-a)}</b></li>`;
      }).join('');
      const bar=free.map(([a,b])=>`<i style="left:${100*(a-CLASS_DAY_START)/(CLASS_DAY_END-CLASS_DAY_START)}%;width:${100*(b-a)/(CLASS_DAY_END-CLASS_DAY_START)}%"></i>`).join('');
      return `<article class="ra-room">
        <div><h5>${escapeHtml(room.code)}</h5><span class="ra-status ${vacant?'all':''}">${status}</span></div>
        <p class="ra-room-meta"><span>${escapeHtml(type)}</span><span>${escapeHtml(String(room.floor||'—'))}</span><strong>${Number(room.cap)||'—'} seats</strong></p>
        <ul aria-label="Available times">${spans}</ul>
        <div class="ra-timeline" aria-hidden="true">${bar}</div>
        <div class="ra-axis"><span>6:30 AM</span><span>7 PM</span></div>
        <footer><span>${formatUnits(remaining)} h left this week</span><span class="ra-tight">${remaining<=0?'Weekly limit reached':remaining<minimum/60?'Exceeds weekly limit':''}</span>
        ${reportButton('View room',`openRoomReport(${jsArg(room.code)})`)}</footer>
      </article>`;
    });
    cards.push(`<h4>${day} <small>${matches.length} room${matches.length===1?'':'s'}</small></h4><div class="ra-room-grid">${items.join('')}</div>`);
  }
  box.innerHTML=count?`<div class="ra-result-summary"><strong>${found.size} matching room${found.size===1?'':'s'} · ${count} opening${count===1?'':'s'}</strong><span>Matching free time</span></div>${cards.join('')}`:
    '<p class="report-empty">No rooms match. Try another day, a shorter duration or fewer seats.</p>';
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
    const dateStr = localDateKey(d);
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
    roomMap.forEach(list => { mins += reportStretchMinutes(occupiedStretches(list)).total; });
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

function roomHoursNote(concurrent) {
  return `<p>Utilization measures booked time out of ${ROOM_WEEKLY_HOURS} operating hours per room each week (Monday–Saturday, 6:30 AM–7 PM). The weekly target is ${ROOM_WEEK_TARGET_HOURS[0]} hours and the scheduling limit is ${ROOM_WEEK_TARGET_HOURS[1]} hours.` +
    (concurrent ? ' Includes overlapping terms.' : '') + '</p>';
}

function renderUtilizationCard() {
  const box = document.getElementById('utilizationCard');
  if (!box) return;
  const { activeSy, activeTerm } = getActiveAcademicContext();

  const { inventory: shown, rooms, days, allByRoomDay, hasConcurrent } = reportUtilization(activeTerm);
  const shownCodes = new Set(shown.map(r => r.code));
  const occupied = rooms.reduce((sum, r) => sum + r.hours, 0);
  const available = shown.length * ROOM_WEEKLY_HOURS;
  const overall = available ? occupied / available * 100 : 0;
  const [minRoomHours, maxRoomHours] = ROOM_WEEK_TARGET_HOURS;
  const inUse = rooms.filter(r => r.hours > 0.001);
  const inTarget = inUse.filter(r => r.hours >= minRoomHours - 0.001 && r.hours <= roomWeekMaxHours(r) + 0.001).length;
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
  const thisMonth = localDateKey(new Date()).slice(0, 7);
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
    [reportPct(occupied, available), 'Weekly utilization', `${hrs(occupied)} of ${hrs(available)} room-hours booked across ${shown.length} rooms`],
    [pct(pickedDay.percent), utilizationDay, `${hrs(pickedDay.hours)} of ${hrs(pickedDay.available)} room-hours`],
    [pct(pickedMonth.percent), monthName(utilizationMonth) || '-', `${hrs(pickedMonth.used)} of ${hrs(pickedMonth.available)} room-hours · ${pickedMonth.days} class days`],
    [pct(yearTotals.percent), activeSy.yearCode, `${hrs(yearTotals.used)} of ${hrs(yearTotals.available)} room-hours · ${yearTotals.days} class days in ${yearTerms.length} term${yearTerms.length === 1 ? '' : 's'}`]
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
  const categories = !reportFilters.kind ? ['Lecture', 'CompLab'].flatMap(type => {
    const group = rooms.filter(r => r.type === type);
    if (!group.length) return [];
    const total = group.reduce((n,r) => n + r.hours, 0);
    return [[pct(total / (group.length * ROOM_WEEKLY_HOURS) * 100),
      type === 'Lecture' ? 'Lecture room utilization' : 'Computer lab utilization']];
  }) : [];
  const barLabs = rooms.filter(isBarLab);
  const tiles = [
    [`${inUse.length} of ${shown.length}`, 'Rooms with bookings'],
    [inUse.length ? pct(inUseAverage) : '–', 'Utilization of booked rooms'],
    [`${inTarget} of ${inUse.length}`, `Booked rooms at ${minRoomHours}–${maxRoomHours} hrs`],
    [belowTarget, `Booked rooms below ${minRoomHours} hrs`],
    ...categories,
    ...(barLabs.length ? [[hrs(barLabs.reduce((sum, room) => sum + room.hours, 0)) + ' hrs', 'Bar & Dining Lab per week']] : [])
  ];

  const dayColumns = days.map(d => `
    <button type="button" class="util-day${d.day === utilizationDay ? ' is-selected' : ''}" aria-pressed="${d.day === utilizationDay}"
      data-day="${escapeHtml(d.day)}" onclick="setUtilizationDay(this.dataset.day)"
      title="${escapeHtml(d.day)}: ${hrs(Math.round(d.hours * 10) / 10)} of ${hrs(d.available)} room-hours used (${pct(d.percent)})${d.extendedHours > 0 ? `, incl. ${hrs(Math.round(d.extendedHours * 10) / 10)} hrs outside 7 AM–5 PM` : ''}. Click to see which rooms are used and vacant.">
      <span class="util-day-value">${pct(d.percent)}</span>
      <span class="util-day-track"><span class="util-day-fill" style="height:${barWidth(d.percent)}"></span></span>
      <span class="util-day-label">${escapeHtml(d.day)}</span>
    </button>`).join('');

  const roomRows = rooms.map(r => {
    const notes = [];
    if (r.otherHours > 0.01) notes.push(`incl. ${hrs(Math.round(r.otherHours * 10) / 10)} hrs overlapping`);
    if (r.extendedHours > 0.01) notes.push(`incl. ${hrs(Math.round(r.extendedHours * 10) / 10)} hrs outside 7 AM–5 PM`);
    const noteText = notes.length ? ` (${notes.join('; ')})` : '';
    const subMeta = `${escapeHtml(reportRoomKind(r))} · ${r.allClasses} ${r.allClasses === 1 ? 'class' : 'classes'}`;
    return `
      <div class="util-row" title="${escapeHtml(r.code)} (${escapeHtml(reportRoomKind(r))}): ${hrs(Math.round(r.hours * 10) / 10)} of ${ROOM_WEEKLY_HOURS} hrs occupied, ${hrs(Math.round(Math.max(0, ROOM_WEEKLY_HOURS - r.hours) * 10) / 10)} hrs free (${pct(r.percent)})${escapeHtml(noteText)}">
        <span class="util-room">
          <button type="button" class="report-jump-link" onclick="openRoomReport(${jsArg(r.code)})" title="Open ${escapeHtml(r.code)} timetable"><strong>${escapeHtml(r.code)}</strong></button>
          <small>${subMeta}</small>
        </span>
        <div class="util-track" role="img" aria-label="${escapeHtml(r.code)} ${pct(r.percent)} occupied"><div class="util-fill" style="width:${barWidth(r.percent)}"></div></div>
        <span class="util-value">${hrs(Math.round(r.hours * 10) / 10)} / ${ROOM_WEEKLY_HOURS} hrs <strong>${pct(r.percent)}</strong>${notes.length ? `<small class="util-note">${escapeHtml(notes.join(' · '))}</small>` : ''}</span>
        <span class="util-flag">${roomTargetBadge(r.hours, r)}</span>
      </div>`;
  }).join('');

  box.innerHTML = `
    <div class="card-header util-header">
      <div><h3>Room Utilization</h3>${roomHoursNote(hasConcurrent)}</div>

    </div>
    <div class="util-body">
      ${shown.length === 0 ? '<p class="report-empty">No rooms of this type yet.</p>' : `
      <h4 class="util-subtitle">Operating hours used <small>Monthly and yearly figures count class days only</small></h4>
      <div class="util-tiles util-period-tiles">${periodTiles.map(([value, label, note]) => `<div class="util-tile"><div class="util-tile-label util-period-label">${escapeHtml(label)}</div><div class="util-tile-value">${value}</div><div class="util-tile-label">${escapeHtml(note)}</div></div>`).join('')}</div>
      <h4 class="util-subtitle">Weekly bookings and targets</h4>
      <div class="util-tiles">${tiles.map(([value, label]) => `<div class="util-tile"><div class="util-tile-value">${value}</div><div class="util-tile-label">${escapeHtml(label)}</div></div>`).join('')}</div>
      <div class="report-charts"><div>
      ${months.length ? `<h4 class="util-subtitle">By month <small>Select a month</small></h4>
      <div class="util-days util-months" role="group" aria-label="Month">${monthColumns}</div>` : '<p class="util-none">Set the term\'s start and end dates in Step 2 to see the month and year figures.</p>'}
      </div><div><h4 class="util-subtitle">By day <small>Select a day to see room availability</small></h4>
      <div class="util-days" role="group" aria-label="Day">${dayColumns}</div>
      </div></div>
      ${roomDaySummary(shown,allByRoomDay,utilizationDay)}
      <h4 class="util-subtitle">Weekly utilization by room <small>Select a room to view its details</small></h4>
      <div class="util-rows">${roomRows}</div>`}
    </div>`;
}
