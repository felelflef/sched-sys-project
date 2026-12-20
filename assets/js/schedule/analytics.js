// Report navigation is independent of the schedule editor. Only the active report is built.
const reportTitles = {
  overview:'Room Overview', vacant:'Room Availability', utilization:'Utilization Trends',
  heat:'Occupancy Heatmap', rooms:'Room Details'
};
let reportsTab = 'overview';
const reportFilters = {usage:'',kind:'', floor:'', room:'', slot:null};
const reportHours = minutes => formatUnits(minutes / 60) + ' h';
const reportPct = (n, d) => d ? formatUnits(Math.round(1000 * n / d) / 10) + '%' : '—';
const reportSum = (list, fn) => list.reduce((sum,item) => sum + fn(item), 0);
const reportClock = m => formatTime12(minutesToTime(m));
const reportNames = {Lecture:'Lecture', CompLab:'Computer Lab', Kitchen:'Culinary Lab', Bar:'Bar & Dining Lab', Tourism:'Tourism / Practical Lab', Special:'Special Facility', Lab:'Laboratory'};

function reportRoomKind(r) {
  if (isBarLab(r)) return reportNames.Bar;
  if (isTourismLab(r)) return reportNames.Tourism;
  if (isLabRoomFor(r,'HRS')) return reportNames.Kitchen;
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
  const usage = reportFilters.usage;
  const result = computeRoomUtilization(term, candidates, usage);
  if (!usage) return { ...result, inventory: candidates };
  const codes = new Set(result.rooms.map(r => r.code));
  return { ...result, inventory: candidates.filter(r => codes.has(r.code)) };
}
function reportButton(label, action) {
  return `<button class="report-jump-link" type="button" onclick="${action}">${escapeHtml(label)}</button>`;
}
function reportCard(title, note, content) {
  return `<section class="card report-card"><header class="card-header"><div><h3>${escapeHtml(title)}</h3>
    ${note ? '<p>'+escapeHtml(note)+'</p>' : ''}</div></header>${content}</section>`;
}
function reportSelect(label, values, current, action) {
  return `<label>${label}<select class="form-input" onchange="${action}">${values.map(([value,text]) =>
    `<option value="${escapeHtml(String(value))}" ${String(value)===String(current)?'selected':''}>${escapeHtml(String(text))}</option>`).join('')}</select></label>`;
}
function reportFilter(label,key,values) {
  const options = [...new Set(values.filter(Boolean))].sort();
  if (!options.includes(reportFilters[key])) reportFilters[key]='';
  return reportSelect(label,[['','All'],...options.map(x=>[x,x])],reportFilters[key],
    `reportFilters.${key}=this.value;reportFilters.room='';reportFilters.slot=null;renderScheduleReports()`);
}
function setReportsTab(key) {
  reportsTab = Object.hasOwn(reportTitles,key) ? key : 'overview';
  renderScheduleReports();
  document.getElementById('reportsContent')?.scrollIntoView({block:'start'});
}
function openRoomReport(code) {
  reportsTab='rooms';
  reportFilters.room=code;
  renderScheduleReports();
  document.getElementById('reportsContent').scrollIntoView({block:'start'});
}
function reportTerms(term) {
  const terms = canEditSchedule() ? [...SCHOOL_TERMS] : [...getSchoolCurrentContext().currentTerms];
  if (!terms.some(t=>t.id===term.id)) terms.unshift(term);
  const years = SCHOOL_YEARS.filter(y=>terms.some(t=>t.yearId===y.id));
  const level = schoolLevelOfTerm(term);
  const byYear = terms.filter(t=>t.yearId===term.yearId);
  const levels = [...new Set(byYear.map(schoolLevelOfTerm))];
  function preferred(list) { return (list.find(t=>t.isActive)||list[0]).id; }
  const change="reportFilters.room='';reportFilters.slot=null;setViewingTerm(Number(this.value))";
  return reportSelect('Academic year',years.map(y=>[y.id===term.yearId?term.id:preferred(terms.filter(t=>t.yearId===y.id)),y.yearCode]),term.id,change)
    + reportSelect('Level',levels.map(l=>[l===level?term.id:preferred(byYear.filter(t=>schoolLevelOfTerm(t)===l)),l==='shs'?'SHS':'College']),term.id,change)
    + reportSelect('Working semester',byYear.filter(t=>schoolLevelOfTerm(t)===level).map(t=>[t.id,t.termName]),term.id,change);
}

function reportGroups(items,key) {
  const groups = new Map();
  for (const item of items) {
    const k=key(item);
    if (!groups.has(k)) groups.set(k,[]);
    groups.get(k).push(item);
  }
  return groups;
}
function overviewReport(term) {
  const {inventory,rooms,allByRoomDay}=reportUtilization(term);
  if (!rooms.length) return reportCard('Room Overview','No rooms match this selection. Change the room type or floor.','');
  const occupied=reportSum(rooms,r=>r.hours);
  const capacity=rooms.length*ROOM_WEEKLY_HOURS;
  const active=rooms.filter(r=>r.hours>0).length;
  const cards=[
    ['Rooms',rooms.length,active+' used · '+(rooms.length-active)+' unused','rooms'],
    ['Weekly utilization',reportPct(occupied,capacity),formatUnits(occupied)+' of '+capacity+' room-hours','utilization'],
  ];
  const metrics=`<div class="ra-metrics">${cards.map(([label,value,note,tab])=>`<button class="ra-metric" onclick="setReportsTab('${tab}')"><span>${label}</span><strong>${value}</strong><small>${note}</small></button>`).join('')}</div>`;
  const rows=[...reportGroups(rooms,reportRoomKind)].map(([kind,list])=>{
    const used=reportSum(list,r=>r.hours);
    const max=list.length*ROOM_WEEKLY_HOURS;
    const ratio=reportPct(used,max);
    const meter=`<progress aria-label="Operating time used" max="100" value="${Math.min(100,100*used/max)}"></progress> ${ratio}`;
    return [reportButton(kind,`reportFilters.kind=${jsArg(kind)};reportFilters.room='';setReportsTab('rooms')`),list.length,
      formatUnits(used),meter,formatUnits(reportSum(list,r=>Math.max(0,roomWeekMaxHours(r)-r.hours))),list.filter(r=>!r.hours).length];
  });
  return metrics+roomDaySummary(inventory,allByRoomDay,utilizationDay,true)+
    reportCard('Weekly use by room type','Includes overlapping terms. Operating time is 75 hours per room. The 48-hour target and 60-hour scheduling limit apply separately.',
      reportTable(['Room type','Rooms','Used (h)','Operating use','Remaining (h)','Unused rooms'],rows,'No rooms.'));
}

function reportAverageStudents(list) {
  let students=0, minutes=0;
  for (const c of list) {
    const size=Number(sectionByTermCode(c.termId||getActiveAcademicContext().activeTerm.id,c.section)?.studentCount);
    if (!(size>0)) continue;
    students+=size*classMinutes(c);
    minutes+=classMinutes(c);
  }
  return minutes?formatUnits(students/minutes):'-';
}
function roomDetailReport(term) {
  const {inventory,rooms,allByRoomDay}=reportUtilization(term);
  if (!inventory.some(room=>room.code===reportFilters.room)) reportFilters.room='';
  const selected=reportFilters.room;
  const byRoom=reportGroups(activeTermClasses().concat(concurrentClasses(term.id)),c=>c.room);
  const rows=rooms.filter(r=>!selected||r.code===selected).map(r=>{
    const room=inventory.find(x=>x.code===r.code);
    const limit=roomWeekMaxHours(room);
    return [reportButton(r.code,`openRoomReport(${jsArg(r.code)})`),escapeHtml(reportRoomKind(room)),room.cap,r.allClasses,
      formatUnits(r.hours),reportPct(r.hours,ROOM_WEEKLY_HOURS),formatUnits(Math.max(0,limit-r.hours)),
      reportAverageStudents(byRoom.get(r.code)||[]),roomTargetBadge(r.hours,room)];
  });
  const table=reportCard('Room Details','Select a room to see meetings and openings. The weekly target is 48 hours, subject to curriculum demand.',
    reportTable(['Room','Type','Seats','Meetings','Used (h)','Operating use','Remaining (h)','Avg. students','Target'],rows,'No matching rooms.'));
  if (!selected) return table;
  const list=byRoom.get(selected)||[];
  const days=DAYS.map(day=>{
    const meetings=allByRoomDay.get(selected+'|'+day)||[];
    const busy=occupiedStretches(meetings);
    const free=vacantIntervals(meetings,CLASS_DAY_START,CLASS_DAY_END,1);
    const ranges=items=>items.map(([a,b])=>utilizationTimeRange(a,b)).join(', ')||'—';
    return {day,used:reportStretchMinutes(busy).total,busy:ranges(busy),free:ranges(free)};
  });
  const totalUsed=reportSum(days,d=>d.used);
  const peak=Math.max(...days.map(d=>d.used)),low=Math.min(...days.map(d=>d.used));
  const dates=n=>days.filter(d=>d.used===n).map(d=>d.day).join(', ');
  const openingRows=days.map(d=>[d.day,reportHours(d.used),reportPct(d.used,ROOM_DAY_HOURS*60),d.busy,d.free]);
  openingRows.push(['<strong>Weekly Total</strong>',`<strong>${reportHours(totalUsed)}</strong>`,`<strong>${reportPct(totalUsed,ROOM_WEEKLY_HOURS*60)}</strong>`,'—','—']);
  return `<div class="ra-actions">${reportButton('All rooms',"openRoomReport('')")}
    ${reportButton('Open timetable',`openOverviewTimetable('room',${jsArg(selected)})`)}</div>`+table+
    reportCard(selected+' · Weekly openings',peak?'Busiest days · '+dates(peak)+' / Least occupied · '+dates(low):'No scheduled meetings.',
      reportTable(['Day','Used','Utilization','Occupied periods','Free periods'],openingRows,''))+
    reportCard('Scheduled meetings','Includes overlapping terms.',reportTable(['Day','Time','Semester','Section','Subject','Teacher'],
      list.slice().sort((a,b)=>DAYS.indexOf(a.day)-DAYS.indexOf(b.day)||a.startTime.localeCompare(b.startTime)).map(c=>
        [c.day,utilizationTimeRange(timeToMinutes(c.startTime),timeToMinutes(c.endTime)),termLabelFor(c.termId||term.id),c.section,c.subjectCode,c.instructor].map(v=>escapeHtml(String(v||'—')))),'No meetings.'));
}

function heatReport(term) {
  const {inventory:rooms,allByRoomDay}=reportUtilization(term);
  if (!rooms.length) return reportCard('Occupancy Heatmap','No rooms match these filters.','');
  const cells=[];
  let details='';
  for (let start=CLASS_DAY_START;start<CLASS_DAY_END;start+=90) {
    const end=Math.min(start+90,CLASS_DAY_END);
    const row=[utilizationTimeRange(start,end)];
    for (const day of DAYS) {
      let minutes=0;
      const selected=reportFilters.slot===day+start;
      const entries=[];
      for (const room of rooms) {
        const bookings=(allByRoomDay.get(room.code+'|'+day)||[]).filter(c=>timeToMinutes(c.endTime)>start&&timeToMinutes(c.startTime)<end);
        const used=reportSum(occupiedStretches(bookings),([a,b])=>Math.min(end,b)-Math.max(start,a));
        minutes+=used;
        if (selected) entries.push([reportButton(room.code,`openRoomReport(${jsArg(room.code)})`),room.cap,
          used===0?'Available':used===end-start?'Occupied':'Partly occupied',
          vacantIntervals(bookings,start,end,1).map(([a,b])=>utilizationTimeRange(a,b)).join(', ')||'—',
          bookings.map(c=>escapeHtml([c.startTime+'–'+c.endTime,c.section,c.subjectCode,c.instructor].join(' · '))).join('<br>')||'—']);
      }
      const max=rooms.length*(end-start), value=minutes*100/max;
      const band=[25,50,75,90].filter(n=>value>=n).length;
      row.push(`<button class="ra-cell ra-band-${band}" aria-label="${day} ${row[0]}, ${reportPct(minutes,max)} occupied" aria-pressed="${selected}"
        onclick="reportFilters.slot='${day}${start}';renderScheduleReports();document.getElementById('raSlot').scrollIntoView({block:'nearest'})">${reportPct(minutes,max)}</button>`);
      if (selected) details='<div id="raSlot">'+reportCard(day+' · '+row[0],'Free periods are clipped to this interval.',
        reportTable(['Room','Seats','Status','Free periods','Meetings'],entries,''))+'</div>';
    }
    cells.push(row);
  }
  return reportCard('Occupancy Heatmap','Select an interval to see occupied rooms and exact openings. Each percentage uses occupied room-minutes including overlapping terms.',
    '<div class="ra-scale">'+['Below 25%','25–49%','50–74%','75–89%','90% and up'].map((s,i)=>`<span class="ra-band-${i}">${s}</span>`).join('')+'</div>'+
    reportTable(['Time',...DAYS],cells,''))+details;
}

function renderScheduleReports() {
  const root=document.getElementById('reportsContent');
  if(!root) return;
  const {activeTerm:term,activeSy}=getActiveAcademicContext();
  const filters=reportTerms(term)+reportFilter('Room type','kind',ROOMS.map(reportRoomKind))+
    reportFilter('Floor','floor',ROOMS.map(r=>String(r.floor||''))) +
    reportFilter('Weekly use','usage',['Unused','Below target','Within target','At weekly limit']);
  const publication=!canEditSchedule()&&typeof termPublication==='function'?termPublication(term.id):null;
  const title=[activeSy.yearCode,schoolLevelOfTerm(term)==='shs'?'SHS':'College',term.termName,
    publication?'Published '+publishedAtLabel(publication):''].filter(Boolean).join(' · ');
  const nav=(key,label,active)=>`<button type="button" class="report-tab ${active?'is-active':''}" aria-pressed="${active}" onclick="setReportsTab('${key}')">${label}</button>`;
  let body, vacancyUsage;
  switch(reportsTab) {
    case 'overview': body=overviewReport(term); break;
    case 'utilization': body='<div class="card report-card" id="utilizationCard"></div>'; break;
    case 'rooms': body=roomDetailReport(term); break;
    case 'heat': body=heatReport(term); break;
    case 'vacant':
      // Weekly usage is needed for both the room picker and its initial results.
      if (reportFilters.usage) vacancyUsage = reportUtilization(term);
      body = vacancyCard(vacancyUsage?.inventory);
      break;
  }
  root.innerHTML=`<div class="report-header-bar"><p class="report-term">${escapeHtml(title)}</p>
    <div class="ra-actions"><button class="btn btn-outline btn-sm" onclick="exportOverview('print')">Print</button>
      <button class="btn btn-primary btn-sm" onclick="exportOverview('pdf')">Export PDF</button></div></div>
    <nav class="report-tabs" aria-label="Room reports">${Object.entries(reportTitles).map(([key,label])=>nav(key,label,key===reportsTab)).join('')}</nav>
    <div class="ra-filters">${filters}<button class="btn btn-outline btn-sm" onclick="resetReportFilters()">Reset filters</button></div>
    <div id="reportPanel-${reportsTab}">${body}</div>`;
  if(reportsTab==='vacant') renderVacancies(vacancyUsage);
  if(reportsTab==='utilization') renderUtilizationCard();
}
function resetReportFilters() {
  Object.assign(reportFilters,{usage:'',kind:'',floor:'',room:'',slot:null});
  vacancySearch=defaultVacancySearch();
  renderScheduleReports();
}
