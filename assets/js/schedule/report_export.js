// Build all three formats from the same filtered report. Keep separate table headers.
function overviewDocument() {
  const root=document.getElementById('reportsContent');
  const panel=document.getElementById('reportPanel-'+reportsTab);
  const title=reportTitles[reportsTab];
  const filters=[...root.querySelectorAll('.ra-filters select, #vacancyFilters select, .ra-actions select')]
    .filter(s=>s.value && s.selectedOptions.length)
    .map(s=>s.parentElement.firstChild.textContent.trim()+' '+s.selectedOptions[0].textContent.trim());
  const availability=reportsTab==='vacant' ? [panel.querySelector('.ra-modes [aria-pressed="true"]').textContent,
    vacancySearch.seats?'At least '+vacancySearch.seats+' seats':''].filter(Boolean) : [];
  const context=[root.querySelector('.report-term').textContent,...filters.slice(3),...availability].join(' · ');
  const sections=[];
  const metrics=[...panel.querySelectorAll('.ra-metric')].map(el=>[...el.children].map(c=>c.textContent));
  if(reportsTab==='vacant' && vacancyResults.length) {
    sections.push({name:'Available rooms',note:'Bookings from overlapping terms are excluded. Free periods are clipped to the selected window.',
      headers:['Day','Room','Room type','Floor','Seats','Day status','Free from','Until','Duration'],rows:vacancyResults});
  }
  if(metrics.length) sections.push({name:'Summary',headers:['Measure','Value','Details'],rows:metrics});
  if(reportsTab==='utilization') {
    const {activeTerm}=getActiveAcademicContext();
    const shown=reportRooms();
    const {allByRoomDay}=computeRoomUtilization(activeTerm,shown);
    const periods=[...panel.querySelectorAll('.util-period-tiles .util-tile')].map(tile=>[...tile.children].map(el=>el.textContent));
    if(periods.length) sections.push({name:'Operating time used',headers:['Period','Use','Room-hours'],rows:periods});
    const rows=shown.map(r=>{
      const daily=DAYS.map(day=>reportStretchMinutes(occupiedStretches(allByRoomDay.get(r.code+'|'+day)||[])).total/60);
      const used=reportSum(daily,Number);
      return [r.code,reportRoomKind(r),...daily.map(n=>formatUnits(n)),formatUnits(used),reportPct(used,ROOM_WEEKLY_HOURS),reportPct(used,roomWeekMaxHours(r))];
    });
    if(rows.length) sections.push({name:'Weekly hours including overlapping terms',headers:['Room','Type',...DAYS,'Hours','Operating','Limit'],rows,weekly:true});
  }
  for(const card of panel.querySelectorAll('.report-card')) {
    const name=card.querySelector('h3')?.textContent||title;
    const note=card.querySelector('.card-header p')?.textContent||'';
    const table=card.querySelector('table');
    if (!table) {
      const empty=card.querySelector('.report-empty');
      if(empty) sections.push({name,note,headers:['Status'],rows:[[empty.textContent]]});
      continue;
    }
    const values=tr=>Array.from(tr.cells,cell=>cell.innerText.trim().replace(/\s+/g,' '));
    sections.push({name,note,headers:values(table.tHead.rows[0]),rows:Array.from(table.tBodies[0].rows,values)});
  }
  return {title,context,sections,filename:'schedule-'+reportsTab+'-term-'+getActiveAcademicContext().activeTerm.id};
}

function exportOverview(format) {
  const data=overviewDocument();
  if(!data.sections.length) return alert('No report rows to export.');
  if(format==='pdf') return exportAnalyticsPdf(data);
  if(format==='csv') {
    const quote=value=>{
      const s=String(value??'');
      return '"'+(/^\s*[=+@-]/.test(s)?"'":"")+s.replaceAll('"','""')+'"';
    };
    const rows=[[data.title],[data.context]];
    for(const part of data.sections) rows.push([], [part.name],part.headers,...part.rows);
    const csv='\uFEFF'+rows.map(row=>row.map(quote).join(',')).join('\r\n');
    const link=document.createElement('a');
    link.download=data.filename+'.csv';
    link.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    return;
  }
  const frame=document.createElement('iframe');
  frame.style.cssText='position:fixed;left:-10000px;width:1000px;height:700px';
  document.body.append(frame);
  const doc=frame.contentDocument;
  doc.title=data.title;
  doc.body.innerHTML='<style>@page{size:A4 landscape;margin:12mm}body{font:10pt Arial;color:#172b4d}table{border-collapse:collapse;width:100%}td,th{padding:5px;border:1px solid #bcc9db;text-align:left;overflow-wrap:anywhere}th{background:#edf3fa}tr{break-inside:avoid}h3,p{break-after:avoid}</style>'+
    '<b>STI College Marikina</b><h2>'+escapeHtml(data.title)+'</h2><p>'+escapeHtml(data.context)+'</p>'+
    data.sections.map(s=>'<h3>'+escapeHtml(s.name)+'</h3><p>'+escapeHtml(s.note||'')+'</p>'+
      reportTable(s.headers,s.rows.map(row=>row.map(v=>escapeHtml(String(v)))), '')).join('');
  frame.contentWindow.onafterprint=()=>frame.remove();
  frame.contentWindow.print();
}

function exportAnalyticsPdf(data) {
  if(!pdfToolsReady()) return alert('The PDF library is unavailable. Use Print to save a PDF instead.');
  const pdf=newTimetablePdf();
  const width=pdf.internal.pageSize.getWidth()-24;
  const bottom=pdf.internal.pageSize.getHeight()-15;
  let y=0;
  function page() {
    if(y) pdf.addPage('a4','landscape');
    pdf.setFillColor(28,54,100);
    pdf.rect(0,0,width+24,22,'F');
    pdf.setTextColor(255);
    pdf.setFont('helvetica','bold');
    pdf.setFontSize(14);
    pdf.text(pdfText(data.title),12,14);
    pdf.setFontSize(10);
    pdf.text('STI College Marikina',width+12,14,{align:'right'});
    pdf.setTextColor(53,75,102);
    pdf.setFont('helvetica','normal');
    pdf.setFontSize(9);
    const context=pdf.splitTextToSize(pdfText(data.context),width);
    pdf.text(context,12,29);
    y=34+context.length*4;
  }
  page();
  // Add subject names only to the PDF, keeping CSV and print column order stable.
  const parts=data.sections.slice();
  if(['overview','utilization','rooms'].includes(reportsTab)) {
    const inventory=reportRooms();
    const {rooms,allByRoomDay}=computeRoomUtilization(getActiveAcademicContext().activeTerm,inventory);
    if(reportsTab==='overview' && rooms.length) {
      parts.push({name:'Weekly room utilization',note:'Includes bookings from overlapping terms.',
        headers:['Room','Type','Used (h)','Utilization'],rows:rooms.map(r=>[r.code,reportRoomKind(r),
          formatUnits(r.hours),reportPct(r.hours,ROOM_WEEKLY_HOURS)]),weekly:true});
    }
    const subjectsFor=code=>{
      const titles=new Map();
      for(const day of DAYS) for(const c of allByRoomDay.get(code+'|'+day)||[]) {
        const key=c.subjectCode||c.subjectTitle;
        if(key) titles.set(key,c.subjectTitle && c.subjectTitle!==key ? key+' - '+c.subjectTitle : key);
      }
      return [...titles.values()].sort((a,b)=>a.localeCompare(b)).join('\n')||'No classes';
    };
    for(const part of parts) {
      if(!part.weekly && !(reportsTab==='rooms' && part.headers[0]==='Room' && part.headers.includes('Utilization'))) continue;
      part.headers=[...part.headers,'Subject list'];
      part.rows=part.rows.map(row=>[...row,subjectsFor(row[0])]);
      part.withSubjects=true;
    }
  }
  for(const part of parts) {
    const font=part.withSubjects ? 9 : part.headers.length>9?8.5:9;
    pdf.setFontSize(font);
    const weights=part.headers.map((h,i)=>Math.min(65,Math.max(14,pdf.getTextWidth(pdfText(h))+4,
      ...part.rows.slice(0,80).map(row=>Math.min(56,pdf.getTextWidth(pdfText(row[i]))+4)))));
    const subjectWidth=part.withSubjects ? (part.headers.length>10 ? 89 : 106) : 0;
    if(part.withSubjects) weights.pop();
    const total=reportSum(weights,Number);
    const widths=weights.map(w=>(width-subjectWidth)*w/total);
    if(part.withSubjects) widths.push(subjectWidth);
    function draw(cells,h,header,shade) {
      let x=12;
      pdf.setFont('helvetica',header?'bold':'normal');
      pdf.setFontSize(font);
      pdf.setFillColor(...(header?[218,231,248]:shade?[243,247,252]:[255,255,255]));
      pdf.rect(x,y,width,h,'F');
      pdf.setTextColor(26,49,79);
      cells.forEach((lines,i)=>{
        if(lines.length) {
          const subject=part.withSubjects && i===widths.length-1;
          if(subject) {
            pdf.setDrawColor(183,201,223);
            pdf.setLineWidth(0.25);
            pdf.line(x,y,x,y+h);
          }
          pdf.setFont('helvetica',header || (part.withSubjects && i===0)?'bold':'normal');
          pdf.text(lines,x+1.5,y+4,{lineHeightFactor:1.18});
        }
        x+=widths[i];
      });
      y+=h;
    }
    function heading(continued) {
      pdf.setFont('helvetica','bold');
      pdf.setFontSize(11);
      pdf.text(pdfText(part.name)+(continued?' (continued)':''),12,y);
      y+=5;
      if(part.note&&!continued) {
        pdf.setFont('helvetica','normal');
        pdf.setFontSize(8);
        const lines=pdf.splitTextToSize(pdfText(part.note),width);
        pdf.text(lines,12,y);
        y+=lines.length*4+1;
      }
      pdf.setFont('helvetica','bold');
      pdf.setFontSize(font);
      const cells=part.headers.map((v,i)=>pdf.splitTextToSize(pdfText(v),widths[i]-3));
      draw(cells,4+4*Math.max(...cells.map(c=>c.length)),true,false);
    }
    if(y+44>bottom) page();
    heading(false);
    part.rows.forEach((row,index)=>{
      pdf.setFontSize(font);
      const cells=row.map((value,i)=>{
        pdf.setFont('helvetica',part.withSubjects && i===0?'bold':'normal');
        return pdf.splitTextToSize(pdfText(value)||'-',widths[i]-3);
      });
      const count=Math.max(...cells.map(c=>c.length));
      if(y+count*4+3>bottom) {page();heading(true);}
      let line=0;
      while(line<count) {
        const n=Math.min(count-line,Math.floor((bottom-y-3)/4));
        if(n<1) {page();heading(true);continue;}
        const slice=cells.map(c=>c.slice(line,line+n));
        if(line && part.withSubjects && !slice[0].length) slice[0]=cells[0].slice(0,n);
        draw(slice,n*4+3,false,index%2===0);
        line+=n;
      }
    });
    y+=10;
  }
  const pages=pdf.getNumberOfPages();
  for(let i=1;i<=pages;i++) {
    pdf.setPage(i);
    pdf.setFont('helvetica','normal');
    pdf.setFontSize(8);
    pdf.setTextColor(77,96,120);
    pdf.text('Room Utilization  /  '+new Date().toLocaleDateString('en-PH'),12,bottom+8);
    pdf.text(i+' / '+pages,width+12,bottom+8,{align:'right'});
  }
  pdf.save(data.filename+'.pdf');
}
