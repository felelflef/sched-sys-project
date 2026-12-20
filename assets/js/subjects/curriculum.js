// Program versions are read-only. All changes to scheduling happen on term copies.
const curriculum = (() => {
  const el = id => document.getElementById(id);
  const h = value => escapeHtml(String(value ?? ''));
  const unique = list => [...new Set(list)];
  const key = code => code.toUpperCase().replace(/[\s-]/g,'');
  const units = list => list.reduce((n,c) => n + c.units,0);
  const external = c => c.component === 'OJT';
  const elective = c => /\belective\s*\d+/i.test(c.name);
  const options = (values,current) => values.map(v => `<option value="${h(v)}" ${v===current?'selected':''}>${h(v)}</option>`).join('');
  let versions = [], assignments = [], incoming = [], selected = [], target, program, semester, busy = false;
  let mode, serial = 0;
  const version = id => versions.find(p=>p.id===id);
  const planCourses = (p,year,sem) => p.courses.filter(c=>c.year===year && c.sem===sem);
  const programs = () => unique(versions.map(v=>v.program));
  function sync(data) {
    versions = (data.curricula || []).map(p=>({id:p.version_id,program:p.program,courses:JSON.parse(p.courses)}));
    assignments = (data.curriculumAssignments || []).map(a=>({term:+a.term_id,program:a.program,
      year:+a.year_level,id:a.version_id,sem:+a.semester,choices:JSON.parse(a.choices)}));
  }
  function table(rows, edit=false) {
    return `<div class="plan-table"><table><thead><tr><th>Course</th><th>Description</th><th>Units</th><th>Component</th><th>Weekly hours</th></tr></thead>
      <tbody>${rows.map(c=>{
        const field = (label,prop,max) => `<label>${label}<input type="number" min="0" max="${max}" step="${prop==='labUnits'?1:0.5}" value="${c[prop]}" data-field="${prop}" data-course="${c.index}" aria-label="${h(c.code)} ${label}"></label>`;
        const hours = external(c) ? 'External training' : edit && !collegeLab(c.program,c.code)
          ? field('Lec','lecHours',6) + field('Lab','labHours',6) + field('Lab units','labUnits',c.units)
          : `${c.lecHours} lec · ${c.labHours} lab<small>${c.labUnits} lab units</small>`;
        return `<tr><td>${h(c.code)}<small>ID ${h(c.courseId)}</small></td>
          <td>${h(c.name)}<small>${h(c.track || 'Year '+c.year+' · Semester '+c.sem)}</small>
          ${c.requisite?'<small>Pre/co-requisite · '+h(c.requisite)+'</small>':''}
          <small>Offering ${h(c.offering || '—')} ${c.category?'· '+h(c.category):''}</small></td>
          <td>${c.units}</td><td>${h(c.component)}<small>${h(collegeLabLabel(c.program,c.code))}</small></td><td>${hours}</td></tr>`;
      }).join('')}</tbody></table></div>`;
  }
  function browse() {
    const current = el('planVersion')?.value;
    const p = el('planProgram')?.value || programs()[0];
    el('programCurriculum').innerHTML = `<div class="plan-bar"><h3>Program Curriculum</h3>
      <button class="btn btn-primary" onclick="curriculum.importFile()">Import Curriculum</button></div>
      <p>Keep the official curriculum here. Load a copy into Select Subjects for each semester.</p>` +
      (versions.length ? `<div class="plan-bar">
      <label>Program<select id="planProgram" onchange="curriculum.browse()">${options(programs(),p)}</select></label>
      <label>Version<select id="planVersion" onchange="curriculum.filter()">${options(versions.filter(v=>v.program===p).map(v=>v.id),current)}</select></label>
      <label>Year<select id="planYear" onchange="curriculum.filter()"><option value="">All years</option>${options([1,2,3,4])}</select></label>
      <label>Semester<select id="planSem" onchange="curriculum.filter()"><option value="1">First</option><option value="2">Second</option><option value="0">Electives</option></select></label>
      <input type="search" id="planSearch" aria-label="Search curriculum" placeholder="Course code or title" oninput="curriculum.filter()"></div>
      <div id="planResults"></div>` : '<p class="plan-note">Import the original program curriculum CSV or Excel file to get started.</p>');
    if (versions.length) filter();
  }
  function filter() {
    const sem = +el('planSem').value, year = +el('planYear').value;
    el('planYear').disabled = !sem;
    const query = el('planSearch').value.toLowerCase().trim();
    const list = version(el('planVersion').value).courses.filter(c=>c.sem===sem && (!sem || !year || c.year===year)
      && [c.code,c.name,c.courseId,c.track].join(' ').toLowerCase().includes(query));
    el('planResults').innerHTML = `<strong>${list.length} ${sem?'subjects · '+units(list)+' units':'elective options'}</strong>` +
      (list.length ? table(list) : '<p>No matching courses.</p>');
  }

  function open(title,action) {
    serial++;
    el('planTitle').textContent = title;
    el('planApply').textContent = action;
    el('planApply').disabled = true;
    el('planStatus').textContent = '';
    el('curriculumOverlay').style.display='flex';
    el('curriculumDialog').querySelector('.btn-close').focus();
  }
  function close() {
    if (busy) return;
    serial++;
    closeModal('curriculumOverlay');
  }
  function importFile() {
    mode='import';
    incoming=[];
    open('Import Curriculum','Import selected');
    el('planBody').innerHTML = `<p>Use the original curriculum structure with course lists, components and semester totals. Existing versions and catalog records stay unchanged.</p>
      <label>Curriculum file <input type="file" accept=".csv,.xlsx,.xls" onchange="curriculum.read(this.files[0])"></label>
      <div id="planPreview"></div>`;
  }

  function parseSheet(grid,plans) {
    let plan,year,sem,track,columns,subtotal=0;
    grid.forEach((cells,i)=>{
      const row = cells.map(v=>String(v??'').trim());
      const head = row[0] || '';
      const id = row.find(v=>/^[A-Z]{2,10}-\d{2,4}-\d+$/i.test(v))?.toUpperCase();
      if (id && head.toUpperCase().startsWith(id.split('-')[0]+'-')) {
        if (plans.some(v=>v.id===id)) throw Error('Repeated curriculum heading '+id);
        plan={id,program:id.split('-')[0],courses:[],warnings:[]};
        plans.push(plan);
        columns=null;
        year=sem=0;
        track='';
        return;
      }
      if (!plan) return;
      const term=head.match(/\bY(\d+)S(\d+)\b/i);
      const group=head.match(/elective.*\((.+)\)/i);
      if(term || group) {
        year=term?+term[1]:0;
        sem=term?+term[2]:0;
        track=group?group[1].trim():'';
        subtotal=0;
        columns=null;
        return;
      }
      if(importHeaderKey(head)==='courseid') {
        const keys=row.map(importHeaderKey);
        columns=['courseid','subjectarea','catalogno','offeringno','description','units','component','prerequisitecorequisite'].map(k=>keys.indexOf(k));
        if(columns.slice(0,7).includes(-1) || (!year && !track)) throw Error('Check the column headings and year or track above row '+(i+1));
        return;
      }
      if(!columns) return;
      const [courseId,area,number,offering,name,credit,component,requisite]=columns.map(j=>row[j]||'');
      if(!area && !number && !name) {
        if(credit && Number(credit)!==subtotal) plan.warnings.push(`Row ${i+1} lists ${credit} units. Courses total ${subtotal}.`);
        return;
      }
      const code=(area+' '+number).toUpperCase();
      if(!courseId || !area || !number || !name || !component || !Number.isInteger(+credit) || +credit<=0)
        throw Error(`Check missing fields or units on row ${i+1} of ${plan.id}.`);
      const c={courseId,area,number,offering,name,units:+credit,component,requisite,category:row[columns[6]+2]||'',
        code,program:plan.program,year,sem,track};
      if(!external(c)) {
        const lab=/lab/i.test(component);
        const labUnits=lab ? (/lec/i.test(component)?1:c.units) : 0;
        Object.assign(c,{type:lab?'lab':/^PE/i.test(component)?'pe':/NSTP/i.test(component)?'special':'lecture',
          labUnits,lecHours:c.units-labUnits,labHours:labUnits*LAB_HOURS_PER_UNIT});
        const rule=collegeLabProfile(c);
        if(rule && rule.units!==c.units) throw Error(code+' has different credits in the laboratory rules. Review this before importing.');
        if(rule) Object.assign(c,rule);
      }
      subtotal+=c.units;
      plan.courses.push(c);
    });
  }
  async function read(file) {
    const token=++serial;
    el('planApply').disabled=true;
    el('planPreview').replaceChildren();
    el('planStatus').textContent='Reading file…';
    try {
      const problem=file && importFileProblem(file);
      if(!file || problem) throw Error(problem || 'Choose a file.');
      await loadSpreadsheetReader();
      const book=XLSX.read(await file.arrayBuffer(),{type:'array',raw:true,codepage:65001});
      if(token!==serial) return;
      incoming=[];
      for(const name of book.SheetNames) parseSheet(XLSX.utils.sheet_to_json(book.Sheets[name],{header:1,raw:false,defval:'',blankrows:true}),incoming);
      if(!incoming.length || incoming.some(p=>!p.courses.length)) throw Error('No complete curriculum found. Check the program ID and Y1S1 course list headings.');
      const catalog=new Map(SUBJECTS.map(s=>[key(s.code),s]));
      const areas=new Set();
      for (const plan of incoming) {
        const seen=new Set();
        for(const c of plan.courses) {
          const entry=[c.year,c.sem,c.track,key(c.code)].join('|');
          if(seen.has(entry)) throw Error(plan.id+' repeats '+c.code+' in the same course list. Check the source file.');
          seen.add(entry);
        }
      }
      incoming.flatMap(p=>p.courses).forEach((c,i)=>{
        c.index=i;
        const existing=catalog.get(key(c.code));
        if(!existing) areas.add(c.area);
        else if(existing.level==='shs') throw Error(c.code+' is marked SHS only in the catalog. Review its level first.');
        else if(existing.units!==c.units || existing.title.toLowerCase()!==c.name.toLowerCase())
          incoming.find(p=>p.courses.includes(c)).warnings.push(c.code+' differs from the catalog. The semester will use the template definition.');
      });
      const suggested={GEDC:'General Education',STIC:'General Education',TOUR:'Tourism',CTHC:'Tourism',CBMC:'Business & Entrepreneurship',ENGR:'IT / Computing',OJTC:'Tourism'};
      el('planPreview').innerHTML=incoming.map((p,i)=>{
        const regular=p.courses.filter(c=>!c.track);
        const exists=!!version(p.id);
        return `<div class="plan-bar"><label><input type="checkbox" data-version="${i}" ${exists?'disabled':'checked'} onchange="curriculum.review()">${h(p.id)}</label>
          ${regular.length} required · ${p.courses.length-regular.length} elective options ${exists?'· Already imported':''}</div>
          ${p.warnings.map(w=>'<p class="plan-warn">'+h(w)+'</p>').join('')}
          ${exists?'':`<details><summary>Review courses and weekly hours</summary>${table(p.courses,true)}</details>`}`;
      }).join('')+`<p>Review suggested hours. Established lab rules are fixed. OJT counts toward credits without classroom meetings.</p>
        <div class="plan-bar">${[...areas].sort().map(a=>`<label>${h(a)}<select data-prefix="${h(a)}" onchange="curriculum.review()"><option value="">Choose department</option>${options(DEPARTMENTS,curriculumDepartment(a)||suggested[a])}</select></label>`).join('')}</div>`;
      review();
    } catch(error) {
      if(token===serial) el('planStatus').textContent=error.message;
    }
  }
  function review() {
    const body=el('planBody');
    selected=[...body.querySelectorAll('[data-version]:checked')].map(box=>incoming[+box.dataset.version]);
    const known=new Set(SUBJECTS.map(s=>key(s.code)));
    const missing=selected.flatMap(p=>p.courses).filter(c=>!known.has(key(c.code)));
    const fields=[...body.querySelectorAll('[data-prefix]')];
    for(const field of fields) field.parentElement.hidden=!missing.some(c=>c.area===field.dataset.prefix);
    for(const c of missing) c.department=fields.find(f=>f.dataset.prefix===c.area)?.value;
    const incomplete=missing.some(c=>!c.department);
    el('planStatus').textContent=incomplete?'Choose a department for each prefix.':`${selected.length} versions · ${unique(missing.map(c=>key(c.code))).length} new catalog entries`;
    el('planApply').disabled=!selected.length || incomplete;
  }

  const assigned = (term,p,y) => assignments.find(a=>a.term===term && a.program===p && a.year===y);
  function compare(group,term,p,sem) {
    const plan=version(group.id);
    const offered=CURRICULUM_SUBJECTS.filter(s=>s.termId===term && s.program===p && s.year===group.year);
    const requirements=planCourses(plan,group.year,sem);
    const rows=requirements.map(slot=>{
      const course=elective(slot) ? plan.courses.find(c=>c.track && c.code===group.choices[slot.code]) : slot;
      if(!course) return {slot,status:'Choose elective'};
      const existing=offered.find(s=>key(s.code)===key(course.code));
      const status=external(course) ? 'External OJT' : !existing ? 'Missing' : !existing.isIncluded ? 'Excluded'
        : ['units','labUnits','lecHours','labHours'].some(field=>Number(existing[field])!==course[field]) ? 'Review hours or units' : 'Offered';
      return {slot,course,status};
    });
    const extra=offered.filter(s=>s.isIncluded && !rows.some(r=>r.course && !external(r.course) && key(r.course.code)===key(s.code)));
    return {rows,extra,required:units(requirements)};
  }

  function coverage() {
    const box=el('curriculumCoverage');
    if(!box) return;
    const term=curriculumFilterTermId();
    const enabled=!!term && termSchoolLevel(term)==='tertiary' && canManageData();
    el('loadCurriculum').hidden=!enabled;
    el('loadLegacySet').hidden=enabled;
    const prog=el('curriculumProgFilter').value, yr=el('curriculumYearFilter').value;
    const groups=assignments.filter(a=>a.term===term && version(a.id) && (!prog || prog==='all' || prog===a.program)
      && (!yr || yr==='all' || +yr===a.year));
    box.hidden=!enabled || !groups.length;
    if(box.hidden) return;
    box.innerHTML=`<small>Curriculum coverage · ${h(termLabelFor(term))} · All subjects in the selected program and year</small>`+
      groups.map(g=>{
        const {rows,extra,required}=compare(g,term,g.program,g.sem);
        const missing=rows.filter(r=>['Missing','Excluded'].includes(r.status));
        const review=rows.filter(r=>r.status==='Review hours or units');
        const complete=rows.filter(r=>['Offered','External OJT'].includes(r.status));
        const label=[missing.length && missing.length+' missing',review.length && review.length+' to review',
          extra.length && extra.length+' additional'].filter(Boolean).join(' · ') || 'Complete';
        return `<details><summary>${h(g.id)} · Year ${g.year} · ${complete.length}/${rows.length} subjects · ${units(complete.map(r=>r.course))}/${required} units · ${label}</summary>
          ${rows.map(r=>`<p>${h(r.course?.code)} ${h(r.course?.name)} — ${r.status}</p>`).join('')}
          ${extra.map(s=>`<p>${h(s.code)} ${h(s.name)} — Additional</p>`).join('')}
          ${missing.length?`<button class="btn btn-outline" onclick="curriculum.restore(${assignments.indexOf(g)})">Restore Missing</button>`:''}</details>`;
      }).join('');
  }

  function load() {
    mode='load';
    selected=[];
    target=SCHOOL_TERMS.find(t=>t.id===curriculumFilterTermId());
    if(!target) return;
    open('Load Curriculum · '+termLabelFor(target.id),'Load Subjects');
    const match=target.termName.match(/^(1|2|first|second)/i);
    semester=match ? (/^(1|first)/i.test(match[1])?1:2) : 0;
    const pref=el('curriculumProgFilter').value;
    program=programs().includes(pref)?pref:programs()[0];
    el('planBody').innerHTML=`<div class="plan-bar"><button class="btn btn-outline" onclick="curriculum.savedSets()">Load Saved Subjects</button>
      <button class="btn btn-outline" onclick="curriculum.importFile()">Import Curriculum</button></div>`+
      (!versions.length?'<p>Import a curriculum first, or use a saved subject set.</p>':
      `<div class="plan-bar"><label>Program<select id="loadPlanProgram" onchange="curriculum.years()">${options(programs(),program)}</select></label>
      <label>Curriculum semester<select id="loadPlanSem" ${match?'disabled':''} onchange="curriculum.years()">
        <option value="">Select semester</option><option value="1" ${semester===1?'selected':''}>First</option>
        <option value="2" ${semester===2?'selected':''}>Second</option></select></label></div>
      <p>Check the version for each year. Applying a new assignment updates coverage and keeps existing offerings, including exclusions.</p>
      <div id="loadYears"></div><div id="loadReview"></div>`);
    if(versions.length) years();
  }
  function savedSets() { close(); openLoadSubjectSetModal(); }
  function years() {
    program=el('loadPlanProgram').value;
    semester=+el('loadPlanSem').value;
    const yr=el('curriculumYearFilter').value;
    el('loadYears').innerHTML=[1,2,3,4].map(year=>{
      const ids=versions.filter(v=>v.program===program && planCourses(v,year,semester).length).map(v=>v.id);
      if(!ids.length) return '';
      const prev=assigned(target.id,program,year);
      return `<div class="plan-bar" data-year="${year}"><label><input type="checkbox" ${!+yr || +yr===year?'checked':''} onchange="curriculum.preview()">Year ${year}</label>
        <select aria-label="Year ${year} version" onchange="curriculum.preview()">${ids.length>1?'<option value="">Choose version</option>':''}${options(ids,prev?.id)}</select>
        <span></span></div>`;
    }).join('');
    preview();
  }
  function preview() {
    const old=selected;
    selected=[];
    let invalid=false,needsVersion=false,total=0,newCount=0;
    const blocks=[];
    for(const row of el('loadYears').children) {
      const year=+row.dataset.year, id=row.querySelector('select').value;
      if(!id) {
        row.querySelector('span').textContent='';
        if(row.querySelector('input').checked) needsVersion=true;
        continue;
      }
      const required=planCourses(version(id),year,semester);
      row.querySelector('span').textContent=required.length+' subjects · '+units(required)+' units';
      if(!row.querySelector('input').checked) continue;
      const saved=assigned(target.id,program,year);
      const previous=old.find(g=>g.id===id && g.year===year) || saved;
      const group={year,id,choices:previous?.id===id ? {...previous.choices}:{}};
      const index=selected.push(group)-1;
      const {rows,extra,required:credits}=compare(group,target.id,program,semester);
      total+=credits;
      newCount+=rows.filter(r=>r.status==='Missing').length;
      const picked=rows.filter(r=>r.course).map(r=>key(r.course.code));
      const duplicate=unique(picked).length!==picked.length;
      invalid ||= duplicate || rows.some(r=>!r.course);
      const picks=rows.filter(r=>elective(r.slot)).map(({slot})=>`<label>Year ${year} · ${h(slot.name)}
        <select data-slot="${h(slot.code)}" onchange="curriculum.choose(${index},this)">
        <option value="">Choose elective</option>${version(id).courses.filter(c=>c.track && c.units===slot.units).map(c=>
          `<option value="${h(c.code)}" ${group.choices[slot.code]===c.code?'selected':''}>${h(c.track)} · ${h(c.name)}</option>`).join('')}</select></label>`).join('');
      const warnings=rows.filter(r=>['Excluded','Review hours or units'].includes(r.status)).length;
      blocks.push(`<div class="plan-bar">${picks}</div>
        ${duplicate?'<p class="plan-warn">Choose distinct electives.</p>':''}
        ${saved && saved.id!==id?`<p class="plan-warn">Year ${year} currently uses ${h(saved.id)}. Its offerings will stay in place.</p>`:''}
        <details ${warnings || extra.length?'open':''}><summary>Year ${year} · ${h(id)} · ${rows.filter(r=>r.status==='Missing').length} new · ${extra.length} additional</summary>
        ${rows.map(r=>`<p>${h((r.course||r.slot).code)} ${h((r.course||r.slot).name)} — ${r.status==='Missing'?'Add':r.status}</p>`).join('')}
        ${extra.map(s=>`<p>${h(s.code)} ${h(s.name)} — Already offered, kept</p>`).join('')}</details>`);
    }
    el('loadReview').innerHTML=blocks.join('');
    el('planStatus').textContent=needsVersion?'Choose a version for each checked year.':!selected.length?'Choose a semester and year.':invalid?'Review elective choices.':
      `${newCount} new offerings · ${total} curriculum units including OJT`;
    el('planApply').disabled=needsVersion || !selected.length || invalid;
  }
  function choose(i,field) {
    selected[i].choices[field.dataset.slot]=field.value;
    preview();
  }
  function restore(index) {
    const g=assignments[index];
    target=SCHOOL_TERMS.find(t=>t.id===g.term);
    program=g.program;
    semester=g.sem;
    selected=[g];
    mode='restore';
    const {rows}=compare(g,g.term,program,semester);
    open('Restore Missing · '+termLabelFor(g.term),'Restore Missing');
    el('planBody').innerHTML=`<p>${h(g.id)} · Year ${g.year}. Missing courses will be added and excluded courses will be included again. Existing schedules stay unchanged.</p>`+
      rows.filter(r=>['Missing','Excluded'].includes(r.status)).map(r=>`<p>${h(r.course.code)} ${h(r.course.name)} — ${r.status}</p>`).join('');
    el('planApply').disabled=false;
  }
  async function apply() {
    if (busy || !canManageData() || el('planApply').disabled) return;
    let body;
    if(mode==='import') {
      const courses=incoming.flatMap(p=>p.courses);
      for(const field of el('planBody').querySelectorAll('[data-field]')) {
        const c=courses[+field.dataset.course];
        if(!selected.some(p=>p.courses.includes(c))) continue;
        if(!field.value || !field.validity.valid) {
          field.closest('details').open=true;
          field.focus();
          el('planStatus').textContent='Check hours and units for '+c.code;
          return;
        }
        c[field.dataset.field]=+field.value;
        c.type=c.labHours?'lab':c.type==='lab'?'lecture':c.type;
      }
      for(const c of selected.flatMap(p=>p.courses)) {
        if(external(c)) continue;
        if(c.lecHours+c.labHours<=0 || (c.labHours>0)!==(c.labUnits>0)
            || (c.labUnits<c.units && !c.lecHours)) {
          const field=el('planBody').querySelector('[data-course="'+c.index+'"]');
          if(field) { field.closest('details').open=true; field.focus(); }
          el('planStatus').textContent='Review '+c.code+'. Each lecture or lab component needs corresponding weekly hours.';
          return;
        }
      }
      body={action:'import_curricula',versions:selected};
    } else {
      body={action:'load_curriculum',term_id:target.id,program,semester,groups:selected,restore:mode==='restore'};
    }
    busy=true;
    el('planBody').inert=true;
    el('planApply').disabled=true;
    el('planStatus').textContent='Saving…';
    let saved=false;
    try {
      saved=await saveSubjectChange(body);
    } finally {
      busy=false;
      el('planBody').inert=false;
      el('planApply').disabled=false;
    }
    if(!saved) {
      el('planStatus').textContent='Save could not be confirmed. Close to review the latest records.';
      return;
    }
    close();
    if(mode==='import') {
      if(catalogTab==='curriculum') browse();
      alert('Imported '+selected.map(v=>v.id).join(', ')+'. Use Load Curriculum in Select Subjects to add semester offerings.','success');
    } else {
      renderSubjectOfferingTable();
      alert('Curriculum saved for '+program+' · '+termLabelFor(target.id)+'. Review coverage in Select Subjects.','success');
    }
  }
  return {sync,browse,filter,importFile,read,review,load,years,choose,preview,restore,coverage,savedSets,apply,close};
})();
