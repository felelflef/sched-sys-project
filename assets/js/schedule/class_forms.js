window.toggleClassLock = function(classId) {
  const item = MASTER_SCHEDULE_DATA.find(c => c.id === classId);
  if (!item || !canEditSchedule()) return;
  item.locked = !item.locked;
  renderGrid();
  queueScheduleSave();
  closeClassDetailModal();
  alert(item.locked ? `${item.subjectCode} for ${item.section} is locked. Generate will keep it at ${item.day} ${formatTime12(item.startTime)}.` : `${item.subjectCode} for ${item.section} is unlocked.`);
};

const classCount = n => `${n} class${n === 1 ? '' : 'es'}`;

function currentViewLockInfo() {
  const termClasses = activeTermClasses();
  if (gridMode === 'teacher') {
    const name = gridSelection.teacher || '';
    const classes = name ? termClasses.filter(c => c.instructor === name) : [];
    return { label: name || 'this teacher', shortLabel: 'Teacher', classes };
  }
  if (gridMode === 'room') {
    const code = gridSelection.room || '';
    const classes = code ? termClasses.filter(c => c.room === code) : [];
    return { label: code || 'this room', shortLabel: code || 'Room', classes };
  }
  const code = currentSelectedSection || '';
  const classes = code ? termClasses.filter(c => c.section === code) : [];
  return { label: code || 'this section', shortLabel: code || 'Section', classes };
}

function updateQuickLockButton() {
  const btn = document.getElementById('btnQuickLockView');
  if (!btn) return;
  if (!canEditSchedule()) {
    btn.style.display = 'none';
    return;
  }
  btn.style.display = '';
  const { label, shortLabel, classes } = currentViewLockInfo();
  const lockedCount = classes.filter(c => c.locked).length;
  const allLocked = classes.length > 0 && lockedCount === classes.length;
  btn.disabled = classes.length === 0;
  const lockIcon = allLocked
    ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>'
    : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
  const tag = shortLabel.length > 14 ? shortLabel.slice(0, 13) + '…' : shortLabel;
  btn.innerHTML = `${lockIcon} ${allLocked ? 'Unlock' : 'Lock'} ${escapeHtml(tag)}`;
  btn.title = !classes.length
    ? `No scheduled classes in ${label} to lock`
    : allLocked
      ? `Unlock all ${classCount(classes.length)} of ${label} so Generate can move them`
      : `Lock all ${classCount(classes.length - lockedCount)} unlocked class${classes.length - lockedCount === 1 ? '' : 'es'} of ${label} (${lockedCount}/${classes.length} locked)`;
}

window.toggleCurrentViewLock = function() {
  if (!canEditSchedule()) return;
  const { label, classes } = currentViewLockInfo();
  if (!classes.length) return;
  const allLocked = classes.every(c => c.locked);
  const nextLocked = !allLocked;
  const changing = classes.filter(c => !c.locked === nextLocked);
  if (!changing.length) return;
  changing.forEach(c => { c.locked = nextLocked; });
  renderGrid();
  queueScheduleSave();
  const what = `${classCount(changing.length)} of ${label}`;
  alert(nextLocked
    ? `Locked ${what}. Generate will keep them where they are and place the rest around them.`
    : `Unlocked ${what}. Generate can move them again.`);
};

function chosenLockClasses() {
  const value = document.getElementById('lockScope').value;
  const termClasses = activeTermClasses();
  if (value === 'term') return { label: 'the whole term', classes: termClasses };
  const sep = value.indexOf(':');
  const kind = value.slice(0, sep);
  const name = value.slice(sep + 1);
  if (kind === 'program') {
    const codes = activeTermSections().filter(s => s.program === name).map(s => s.code);
    return { label: `all ${name} sections`, classes: termClasses.filter(c => codes.includes(c.section)) };
  }
  if (kind === 'teacher') {
    return { label: name, classes: termClasses.filter(c => c.instructor === name) };
  }
  if (kind === 'room') {
    return { label: `room ${name}`, classes: termClasses.filter(c => c.room === name) };
  }
  return { label: name, classes: termClasses.filter(c => c.section === name) };
}

window.openLockClassesModal = function() {
  if (!canEditSchedule()) return;
  const termClasses = activeTermClasses();
  const sections = activeTermSections();
  const programs = [...new Set(sections.map(s => s.program))].sort((a, b) => a.localeCompare(b));
  const teachers = [...new Set(termClasses.map(c => c.instructor).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const rooms = [...new Set(termClasses.map(c => c.room).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const option = (value, label) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
  const pick = document.getElementById('lockScope');
  pick.innerHTML = option('term', 'The whole term (every section)')
    + `<optgroup label="Programs">${programs.map(p => option(`program:${p}`, `All ${p} sections`)).join('')}</optgroup>`
    + `<optgroup label="Sections">${sections.map(s => option(`section:${s.code}`, `${s.code} (${s.program} ${yearLevelLabel(s.year)})`)).join('')}</optgroup>`
    + (teachers.length ? `<optgroup label="Teachers">${teachers.map(t => option(`teacher:${t}`, t)).join('')}</optgroup>` : '')
    + (rooms.length ? `<optgroup label="Rooms">${rooms.map(r => option(`room:${r}`, r)).join('')}</optgroup>` : '');
  if (gridMode === 'teacher' && teachers.includes(gridSelection.teacher)) pick.value = `teacher:${gridSelection.teacher}`;
  else if (gridMode === 'room' && rooms.includes(gridSelection.room)) pick.value = `room:${gridSelection.room}`;
  else pick.value = sections.some(s => s.code === currentSelectedSection) ? `section:${currentSelectedSection}` : 'term';
  updateLockScopeSummary();
  document.getElementById('lockClassesModal').style.display = 'flex';
};

window.closeLockClassesModal = () => closeModal('lockClassesModal');

window.updateLockScopeSummary = function() {
  const { classes } = chosenLockClasses();
  const locked = classes.filter(c => c.locked).length;
  document.getElementById('lockScopeSummary').textContent = classes.length ? `${classCount(classes.length)} · ${locked} locked` : 'No classes are scheduled here yet.';
  document.getElementById('btnLockScope').disabled = locked === classes.length;
  document.getElementById('btnUnlockScope').disabled = locked === 0;
};

window.setChosenClassesLocked = function(locked) {
  if (!canEditSchedule()) return;
  const { label, classes } = chosenLockClasses();
  const changing = classes.filter(c => !c.locked === locked);
  closeLockClassesModal();
  if (!changing.length) return;
  changing.forEach(c => { c.locked = locked; });
  renderGrid();
  queueScheduleSave();
  const what = `${classCount(changing.length)} of ${label}`;
  alert(locked ? `Locked ${what}. Generate will keep them where they are and place the rest around them.` : `Unlocked ${what}. Generate can move them again.`);
};

function classFooterHtml(item, actionsHtml) {
  return `
      <div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
        <button class="btn btn-danger" onclick="deleteClassSchedule('${escapeHtml(item.id)}')">Remove</button>
        <div style="display:flex; gap:8px; flex-wrap:wrap; justify-content:flex-end;">${actionsHtml}
        </div>
      </div>`;
}

function showClassDetails(classId) {
  const item = MASTER_SCHEDULE_DATA.find(c => c.id === classId);
  if (!item) return;

  const modal = document.getElementById('classDetailModal');
  const body = document.getElementById('detailModalBody');
  if (!modal || !body) return;

  const title = document.getElementById('detailModalTitle');
  if (title) title.textContent = 'Class Schedule Details';

  const footer = document.getElementById('detailModalFooter');
  if (footer) {
    footer.innerHTML = classFooterHtml(item, `
          <button class="btn btn-outline" onclick="toggleClassLock('${escapeHtml(item.id)}')"
            title="${item.locked ? 'Let Generate move this class again' : 'Generate keeps a locked class at this day, time, room and teacher'}">${item.locked ? 'Unlock' : 'Lock'}</button>
          <button class="btn btn-secondary" onclick="closeClassDetailModal()">Close</button>
          <button class="btn btn-primary" onclick="openEditClassScheduleModal('${escapeHtml(item.id)}')">Edit Schedule</button>`);
  }

  const durationHrs = ((timeToMinutes(item.endTime) - timeToMinutes(item.startTime)) / 60).toFixed(1);
  const instFac = FACULTY.find(f => f.name && f.name.toLowerCase() === (item.instructor || '').toLowerCase());
  const itemSubjCode = (item.subjectCode || '').toUpperCase();
  let qualBadge = '';
  if (instFac) {
    if (isFacultyQualified(instFac, itemSubjCode)) {
      qualBadge = `<span class="badge" style="background:#e0f2fe; color:#0369a1; border:1px solid #bae6fd; font-size:0.857rem; padding:1px 6px; margin-left:6px; font-weight:700;">Certified</span>`;
    } else {
      qualBadge = `<span class="badge" style="background:#fee2e2; color:#b91c1c; border:1px solid #fca5a5; font-size:0.857rem; padding:1px 6px; margin-left:6px; font-weight:700;">Not Qualified</span>`;
    }
  }

  body.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:16px;">
      <div>
        <div style="font-size:1.286rem; font-weight:800; color:var(--accent-primary);">${escapeHtml(item.subjectCode)}</div>
        <div style="font-size:0.964rem; color:var(--text-secondary); margin-top:2px;">${escapeHtml(item.subjectTitle || 'No title available')}</div>
      </div>
      <span class="badge" style="background:#EEF1F7; color:var(--accent-primary); font-weight:700; font-size:0.857rem; text-transform:uppercase;">
        ${escapeHtml(item.type || 'Lecture')}
      </span>
    </div>

    <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; font-size:0.929rem;">
      <div>
        <div style="color:var(--text-secondary); font-size:0.857rem; font-weight:700; text-transform:uppercase;">Section</div>
        <div style="font-weight:700; color:var(--text-primary); margin-top:2px;">${escapeHtml(item.section)}</div>
      </div>
      <div>
        <div style="color:var(--text-secondary); font-size:0.857rem; font-weight:700; text-transform:uppercase;">Academic Units</div>
        <div style="font-weight:700; color:var(--text-primary); margin-top:2px;">${escapeHtml(String(subjectUnitsFor(item)))} Units</div>
      </div>
      <div>
        <div style="color:var(--text-secondary); font-size:0.857rem; font-weight:700; text-transform:uppercase;">Classroom</div>
        <div style="font-weight:700; color:var(--text-primary); margin-top:2px; display:flex; align-items:center; gap:6px;">
          <span>${escapeHtml(item.room)}</span>
          <button class="btn btn-outline btn-sm" onclick="viewRoomSchedule(${jsArg(item.room)})">
            View Timetables
          </button>
        </div>
      </div>
      <div>
        <div style="color:var(--text-secondary); font-size:0.857rem; font-weight:700; text-transform:uppercase;">Teacher</div>
        <div style="font-weight:700; color:var(--text-primary); margin-top:2px; display:flex; align-items:center; flex-wrap:wrap;"><span>${escapeHtml(item.instructor)}</span>${qualBadge}</div>
      </div>
      <div style="grid-column: span 2;">
        <div style="color:var(--text-secondary); font-size:0.857rem; font-weight:700; text-transform:uppercase;">Schedule</div>
        <div style="font-weight:700; color:var(--text-primary); margin-top:2px;">
          ${escapeHtml(item.day)} · ${formatTime12(item.startTime)} – ${formatTime12(item.endTime)} (${durationHrs} hrs)
        </div>
      </div>
    </div>
  `;

  modal.style.display = 'flex';
}

function classTimeSlotOptions() {
  const list = [];
  for (let m = CLASS_DAY_START; m <= CLASS_DAY_END; m += 30) {
    const value = minutesToTime(m);
    list.push({ value, label: formatTime12(value) });
  }
  return list;
}

function findPairedCollegeClass(item) {
  if (!item) return null;
  const termId = item.termId || getActiveAcademicContext().activeTerm.id;
  if (termSchoolLevel(termId) === 'shs') return null;
  const sec = ACADEMIC_SECTIONS.find(s => s.termId === termId && s.code.toUpperCase() === (item.section || '').toUpperCase());
  const subj = sec && curriculumSubjectFor(sec, item.subjectCode, termId);
  const pairDay = collegePairDay(item.day);
  if (!sec || !subj || !pairDay) return null;
  const part = classPart(item, subj, sec.program);
  return MASTER_SCHEDULE_DATA.find(c => c.id !== item.id && (c.termId || termId) === termId
    && c.section === item.section && c.day === pairDay
    && (c.subjectCode || '').toUpperCase() === item.subjectCode.toUpperCase()
    && classPart(c, subj, sec.program) === part) || null;
}

function refreshEditClassPickers() {
  const schedId = document.getElementById('editScheduleId')?.value;
  const item = MASTER_SCHEDULE_DATA.find(c => c.id === schedId);
  if (!item) return;
  const termId = item.termId || getActiveAcademicContext().activeTerm.id;
  const day = document.getElementById('editScheduleDay')?.value || item.day;
  const startTime = document.getElementById('editScheduleStartTime')?.value || item.startTime;
  const endTime = document.getElementById('editScheduleEndTime')?.value || item.endTime;
  const subjCode = (document.getElementById('editScheduleSubject')?.value || item.subjectCode || '').trim().toUpperCase();
  const secCode = (document.getElementById('editScheduleSection')?.value || item.section || '').trim();
  const sec = ACADEMIC_SECTIONS.find(s => s.termId === termId && s.code.toUpperCase() === secCode.toUpperCase()) || null;
  const subj = sec && subjCode ? curriculumSubjectFor(sec, subjCode, termId) : null;
  const partner = findPairedCollegeClass(item);
  const syncPartner = !!(partner && document.getElementById('editSyncPartner')?.checked
    && secCode.toUpperCase() === item.section.toUpperCase()
    && subjCode === (item.subjectCode || '').toUpperCase());
  const ignoreIds = new Set(syncPartner ? [item.id, partner.id] : [item.id]);
  const sMin = timeToMinutes(startTime), eMin = timeToMinutes(endTime);
  const allBusy = MASTER_SCHEDULE_DATA.filter(c => (c.termId || termId) === termId && !ignoreIds.has(c.id))
    .concat(concurrentClasses(termId));
  const checkSlots = syncPartner
    ? [{ day, sMin, eMin, startTime, endTime }, { day: partner.day, sMin: timeToMinutes(partner.startTime), eMin: timeToMinutes(partner.endTime), startTime: partner.startTime, endTime: partner.endTime }]
    : [{ day, sMin, eMin, startTime, endTime }];
  const busyOn = (field, val) => checkSlots.find(sl => allBusy.some(c =>
    c.day === sl.day && c[field] === val && sl.sMin < timeToMinutes(c.endTime) && sl.eMin > timeToMinutes(c.startTime)));

  const roomSel = document.getElementById('editScheduleRoom');
  if (roomSel) {
    const curRoom = roomSel.value || item.room;
    const ready = [], other = [];
    ROOMS.forEach(r => {
      const excluded = !isRoomIncludedForTerm(r, termId);
      const fitBad = sec && subj ? roomFitProblem(r, subj, sec) : (sec && r.cap < sec.studentCount ? 'Too small' : null);
      const clashSlot = busyOn('room', r.code);
      const reason = excluded ? 'Excluded this term' : fitBad ? 'Unsuitable' : clashSlot ? `Busy ${clashSlot.day}` : '';
      (reason ? other : ready).push({ r, reason });
    });
    const opt = ({ r, reason }) => `<option value="${escapeHtml(r.code)}" ${r.code === curRoom ? 'selected' : ''}>${escapeHtml(r.code)} (${escapeHtml(r.type)} · ${r.cap} seats)${reason ? ` — ${escapeHtml(reason)}` : ''}</option>`;
    const groups = [];
    if (ready.length) groups.push(`<optgroup label="Available &amp; compatible (${ready.length})">${ready.map(opt).join('')}</optgroup>`);
    if (other.length) groups.push(`<optgroup label="Other rooms (${other.length})">${other.map(opt).join('')}</optgroup>`);
    roomSel.innerHTML = groups.join('');
    roomSel.value = curRoom;
  }

  const instSel = document.getElementById('editScheduleInstructor');
  if (instSel) {
    const curInst = instSel.value || item.instructor;
    const level = termSchoolLevel(termId);
    const prepMap = new Map();
    allBusy.forEach(c => {
      if (!c.instructor || !c.subjectCode) return;
      if (!prepMap.has(c.instructor)) prepMap.set(c.instructor, new Set());
      prepMap.get(c.instructor).add(subjectPrepKey(c.subjectCode, c.subjectTitle));
    });
    const targetPrep = subj ? subjectPrepKey(subj.code, subj.name) : subjectPrepKey(subjCode);
    const ready = [], other = [];
    FACULTY.forEach(f => {
      const levelBad = !facultyTeachesLevel(f, level);
      const excludedBad = !isFacultyIncludedForTerm(f, termId);
      const qualBad = subjCode && !isFacultyQualified(f, subjCode);
      const clashSlot = busyOn('instructor', f.name);
      const availBad = checkSlots.some(sl => facultyAvailabilityProblem(f.name, sl.day, sl.startTime, sl.endTime));
      const preps = prepMap.get(f.name) || new Set();
      const prepBad = f.status === 'Full-time' && targetPrep && !preps.has(targetPrep) && preps.size >= 4;
      const breakBad = checkSlots.some(sl => teacherBreakProblem({ ...item, day: sl.day, startTime: sl.startTime, endTime: sl.endTime, instructor: f.name, termId }, ignoreIds));
      const reason = levelBad ? 'Wrong level'
        : excludedBad ? 'Excluded this term'
        : qualBad ? 'Not qualified'
        : clashSlot ? `Busy ${clashSlot.day}`
        : availBad ? 'Unavailable'
        : prepBad ? '4 preps max'
        : breakBad ? '6h continuous max' : '';
      (reason ? other : ready).push({ f, reason });
    });
    const opt = ({ f, reason }) => `<option value="${escapeHtml(f.name)}" ${f.name === curInst ? 'selected' : ''}>${escapeHtml(f.name)} (${escapeHtml(f.dept || 'Faculty')})${reason ? ` — ${escapeHtml(reason)}` : ''}</option>`;
    const groups = [];
    if (ready.length) groups.push(`<optgroup label="Available &amp; qualified (${ready.length})">${ready.map(opt).join('')}</optgroup>`);
    if (other.length) groups.push(`<optgroup label="Other teachers (${other.length})">${other.map(opt).join('')}</optgroup>`);
    instSel.innerHTML = groups.join('');
    instSel.value = curInst;
  }
}

function openEditClassScheduleModal(classId) {
  const item = MASTER_SCHEDULE_DATA.find(c => c.id === classId);
  if (!item) return;

  const modal = document.getElementById('classDetailModal');
  const title = document.getElementById('detailModalTitle');
  const body = document.getElementById('detailModalBody');
  const footer = document.getElementById('detailModalFooter');
  if (!modal || !body) return;

  if (title) title.textContent = 'Edit Class Schedule';

  const timeOptions = classTimeSlotOptions();

  const itemTermId = item.termId || getActiveAcademicContext().activeTerm.id;
  const itemSection = ACADEMIC_SECTIONS.find(s => s.termId === itemTermId && s.code.toUpperCase() === (item.section || '').toUpperCase());
  const partner = findPairedCollegeClass(item);
  const editSubjects = (() => {
    const seen = new Set();
    const list = itemSection
      ? CURRICULUM_SUBJECTS.filter(s => s.termId === itemTermId && s.isIncluded !== false && s.program === itemSection.program && Number(s.year) === Number(itemSection.year))
      : CURRICULUM_SUBJECTS.filter(s => s.termId === itemTermId && s.isIncluded !== false);
    return list.filter(s => {
      const k = s.code.toUpperCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  })();

  body.innerHTML = `
    <input type="hidden" id="editScheduleId" value="${escapeHtml(item.id)}" />
    <div id="editScheduleError" style="display:none; color:var(--danger); font-size:0.857rem; margin-bottom:12px; padding:8px 12px; background:#FFF5F5; border-radius:6px; border:1px solid #FADBD8;"></div>

    <div class="form-group" style="margin-bottom:12px;">
      <label class="form-label" style="font-weight:700; font-size:0.857rem;">Course / Subject</label>
      <select id="editScheduleSubject" class="form-input" style="width:100%; font-weight:600;" onchange="handleEditSubjectChange(this.value)">
        ${editSubjects.map(s => `
          <option value="${escapeHtml(s.code)}" ${s.code.toUpperCase() === item.subjectCode.toUpperCase() ? 'selected' : ''}>
            ${escapeHtml(s.code)} — ${escapeHtml(s.name)} (${s.units}u · ${s.type})
          </option>
        `).join('')}
        ${!editSubjects.some(s => s.code.toUpperCase() === item.subjectCode.toUpperCase()) ? `
          <option value="${escapeHtml(item.subjectCode)}" selected>${escapeHtml(item.subjectCode)} — ${escapeHtml(item.subjectTitle || '')}</option>
        ` : ''}
      </select>
    </div>

    <div class="form-group" style="margin-bottom:12px;">
      <label class="form-label" for="editScheduleSubjTitle" style="font-weight:700; font-size:0.857rem;">Subject Title <span style="font-weight:500; color:var(--text-secondary);">(follows the course code)</span></label>
      <input type="text" id="editScheduleSubjTitle" class="form-input" value="${escapeHtml(subjectTitleForCode(item.subjectCode, item.section)?.title || item.subjectTitle || '')}" style="width:100%;" readonly tabindex="-1" />
    </div>

    <div class="form-row" style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:10px; margin-bottom:12px;">
      <div class="form-group" style="margin-bottom:0;">
        <label class="form-label" style="font-weight:700; font-size:0.857rem;">Day of Week</label>
        <select id="editScheduleDay" class="form-input" style="width:100%;" onchange="refreshEditClassPickers()">
          ${DAYS.map(d => `<option value="${d}" ${d === item.day ? 'selected' : ''}>${d}</option>`).join('')}
        </select>
      </div>
      <div class="form-group" style="margin-bottom:0;">
        <label class="form-label" style="font-weight:700; font-size:0.857rem;">Start Time</label>
        <select id="editScheduleStartTime" class="form-input" style="width:100%;" onchange="refreshEditClassPickers()">
          ${timeOptions.map(t => `<option value="${t.value}" ${t.value === item.startTime ? 'selected' : ''}>${t.label}</option>`).join('')}
        </select>
      </div>
      <div class="form-group" style="margin-bottom:0;">
        <label class="form-label" style="font-weight:700; font-size:0.857rem;">End Time</label>
        <select id="editScheduleEndTime" class="form-input" style="width:100%;" onchange="refreshEditClassPickers()">
          ${timeOptions.map(t => `<option value="${t.value}" ${t.value === item.endTime ? 'selected' : ''}>${t.label}</option>`).join('')}
        </select>
      </div>
    </div>

    <div class="form-row" style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:12px;">
      <div class="form-group" style="margin-bottom:0;">
        <label class="form-label" style="font-weight:700; font-size:0.857rem;">Classroom / Room</label>
        <select id="editScheduleRoom" class="form-input" style="width:100%;"></select>
      </div>
      <div class="form-group" style="margin-bottom:0;">
        <label class="form-label" style="font-weight:700; font-size:0.857rem;">Teacher</label>
        <select id="editScheduleInstructor" class="form-input" style="width:100%;"></select>
      </div>
    </div>

    ${partner ? `
      <label style="display:flex; align-items:center; gap:8px; margin-bottom:12px; font-size:0.857rem; color:var(--text-primary); background:#F8FAFD; border:1px solid var(--border-subtle); border-radius:6px; padding:8px 10px; cursor:${partner.locked ? 'not-allowed' : 'pointer'};">
        <input type="checkbox" id="editSyncPartner" ${partner.locked ? 'disabled' : 'checked'} onchange="refreshEditClassPickers()" style="width:15px; height:15px;" />
        <span>Also update paired <strong>${escapeHtml(partner.day)}</strong> meeting (${formatTime12(partner.startTime)}–${formatTime12(partner.endTime)}) to the same room &amp; teacher${partner.locked ? ' <em>(paired meeting is locked)</em>' : ''}</span>
      </label>
    ` : ''}

    <div class="form-group" style="margin-bottom:0;">
      <label class="form-label" style="font-weight:700; font-size:0.857rem;">Section</label>
      <input type="text" id="editScheduleSection" class="form-input" value="${escapeHtml(item.section)}" oninput="refreshEditClassPickers()" style="width:100%; font-weight:700;" />
    </div>
    ${typeof editRecommendationsHtml === 'function' ? editRecommendationsHtml(item) : ''}
  `;

  refreshEditClassPickers();

  if (footer) {
    footer.innerHTML = classFooterHtml(item, `
          <button class="btn btn-secondary" onclick="showClassDetails('${escapeHtml(item.id)}')">Cancel</button>
          <button class="btn btn-primary" onclick="submitEditClassSchedule()">Save Changes</button>`);
  }

  modal.style.display = 'flex';
}

function handleEditSubjectChange(code) {
  const section = document.getElementById('editScheduleSection')?.value || '';
  const match = subjectTitleForCode(code, section);
  const titleInput = document.getElementById('editScheduleSubjTitle');
  if (titleInput) titleInput.value = match ? match.title : '';
  refreshEditClassPickers();
}

function submitEditClassSchedule() {
  const schedId = document.getElementById('editScheduleId')?.value;
  const item = MASTER_SCHEDULE_DATA.find(c => c.id === schedId);
  const errDiv = document.getElementById('editScheduleError');
  const fail = message => {
    if (errDiv) { errDiv.textContent = message; errDiv.style.display = 'block'; }
  };
  if (!item) return;

  const subjCode = document.getElementById('editScheduleSubject')?.value.trim();
  const subjTitle = subjectTitleForCode(subjCode, document.getElementById('editScheduleSection')?.value || '')?.title || '';
  const day = document.getElementById('editScheduleDay')?.value;
  const startTime = document.getElementById('editScheduleStartTime')?.value;
  const endTime = document.getElementById('editScheduleEndTime')?.value;
  const room = document.getElementById('editScheduleRoom')?.value;
  const instructor = document.getElementById('editScheduleInstructor')?.value;
  const section = document.getElementById('editScheduleSection')?.value.trim();

  if (!subjCode) return fail('Subject is required.');

  const classSectionProblem = INPUT_RULES.code('Section', section || '');
  if (classSectionProblem) return fail(classSectionProblem);

  if (timeToMinutes(startTime) >= timeToMinutes(endTime)) return fail('Start time must be earlier than end time.');

  const editTermId = item.termId || getActiveAcademicContext().activeTerm.id;
  const partner = findPairedCollegeClass(item);
  const syncPartner = !!(partner && !partner.locked
    && document.getElementById('editSyncPartner')?.checked
    && section.toUpperCase() === item.section.toUpperCase()
    && subjCode.toUpperCase() === item.subjectCode.toUpperCase()
    && (room !== partner.room || instructor !== partner.instructor));

  const edited = { ...item, subjectCode: subjCode, subjectTitle: subjTitle || subjCode, day, startTime, endTime, room, instructor, section };
  const editedPartner = syncPartner ? { ...partner, room, instructor } : null;

  function validateEntry(candidate, ignoreIds, prefix = '') {
    const p = placementProblem(candidate, ignoreIds);
    if (p) return prefix + p;
    const booked = findDoubleBooking(candidate);
    if (booked && !(Array.isArray(ignoreIds) && ignoreIds.includes(booked.other.id))) {
      const { clash, other } = booked;
      if (clash === 'room') return `${prefix}Room conflict: ${candidate.room} is already booked by ${other.section} (${other.subjectCode}) on ${candidate.day} at this time.`;
      if (clash === 'faculty') return `${prefix}Faculty conflict: ${candidate.instructor} is already teaching ${other.section} on ${candidate.day} at this time.`;
      return `${prefix}Section conflict: ${candidate.section} already has ${other.subjectCode} on ${candidate.day} at this time.`;
    }
    const crossClash = overlappingTermClash({ ...candidate, termId: candidate.termId || editTermId });
    if (crossClash) return prefix + crossClash;
    const qualConflict = checkFacultySubjectConflict(candidate.instructor, candidate.subjectCode, candidate.section);
    if (qualConflict) return prefix + qualConflict;
    const availabilityProblem = facultyAvailabilityProblem(candidate.instructor, candidate.day, candidate.startTime, candidate.endTime);
    if (availabilityProblem) return prefix + availabilityProblem;
    return null;
  }

  if (editedPartner) {
    const saved = MASTER_SCHEDULE_DATA;
    let combinedErr = null;
    try {
      MASTER_SCHEDULE_DATA = saved.filter(c => c.id !== partner.id);
      combinedErr = validateEntry(edited, item.id);
      if (!combinedErr) {
        MASTER_SCHEDULE_DATA = saved.map(c => c.id === item.id ? edited : c);
        combinedErr = validateEntry(editedPartner, partner.id, `Paired ${partner.day} meeting: `);
      }
    } finally {
      MASTER_SCHEDULE_DATA = saved;
    }
    if (combinedErr) return fail(combinedErr);
  } else {
    const singleErr = validateEntry(edited, item.id);
    if (singleErr) return fail(singleErr);
  }

  item.subjectCode = subjCode;
  item.subjectTitle = subjTitle || subjCode;
  item.day = day;
  item.startTime = startTime;
  item.endTime = endTime;
  item.room = room;
  item.instructor = instructor;
  item.section = section;
  if (editedPartner) {
    partner.room = room;
    partner.instructor = instructor;
  }

  const editedSection = ACADEMIC_SECTIONS.find(s => s.termId === editTermId && s.code.toUpperCase() === section.toUpperCase());
  const matchedSubj = editedSection
    ? curriculumSubjectFor(editedSection, subjCode, editTermId)
    : CURRICULUM_SUBJECTS.find(s => s.termId === editTermId && s.code.toUpperCase() === subjCode.toUpperCase());
  item.section = editedSection ? editedSection.code : section;
  if (editedSection) {
    item.program = editedSection.program;
    item.year = String(editedSection.year);
  }
  if (matchedSubj) {
    item.type = matchedSubj.type;
    const classMin = timeToMinutes(endTime) - timeToMinutes(startTime);
    if (editedSection) {
      item.units = componentLoadUnits(matchedSubj, editTermId, classPart(item, matchedSubj, editedSection.program), classMin);
    } else {
      const weeklyMin = subjectPartMinutes(matchedSubj).lec + subjectPartMinutes(matchedSubj).lab;
      item.units = weeklyMin > 0 ? Math.round((matchedSubj.units * classMin / weeklyMin) * 100) / 100 : matchedSubj.units;
    }
  }

  closeClassDetailModal();
  renderGrid();
  updateScheduleStats();

  queueScheduleSave();
  if (editedPartner) {
    alert(`Updated ${item.subjectCode} (${item.day} & paired ${partner.day}) to ${room} with ${instructor}.`, 'success');
  }
}

async function deleteClassSchedule(classId) {
  if (!(await askConfirm('The class will be taken off the schedule.', { title: 'Remove this class?', confirmLabel: 'Remove Class', danger: true }))) return;
  MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => c.id !== classId);
  queueScheduleSave();
  closeClassDetailModal();
  renderGrid();
  updateScheduleStats();
}

function closeClassDetailModal() { closeModal('classDetailModal'); }

function subjectTitleForCode(code, sectionCode = '') {
  const target = (code || '').trim().toUpperCase();
  if (!target) return null;
  const { activeTerm } = getActiveAcademicContext();
  const sec = ACADEMIC_SECTIONS.find(s => s.code.toUpperCase() === (sectionCode || '').trim().toUpperCase() && s.termId === activeTerm.id);
  const entry = (sec && curriculumSubjectFor(sec, target, activeTerm.id))
    || CURRICULUM_SUBJECTS.find(s => s.termId === activeTerm.id && (s.code || '').toUpperCase() === target);
  if (entry) return { code: entry.code, title: entry.name, units: entry.units };
  const catalog = SUBJECTS.find(s => (s.code || '').toUpperCase() === target);
  return catalog ? { code: catalog.code, title: catalog.title, units: catalog.units } : null;
}

function subjectsMatchingTitle(text) {
  const needle = (text || '').trim().toLowerCase();
  if (needle.length < 3) return [];
  const { activeTerm } = getActiveAcademicContext();
  const found = new Map();
  CURRICULUM_SUBJECTS.filter(s => s.termId === activeTerm.id).forEach(s => {
    if ((s.name || '').toLowerCase().includes(needle) && !found.has(s.code.toUpperCase())) found.set(s.code.toUpperCase(), { code: s.code, title: s.name, units: s.units });
  });
  SUBJECTS.forEach(s => {
    if ((s.title || '').toLowerCase().includes(needle) && !found.has((s.code || '').toUpperCase())) found.set(s.code.toUpperCase(), { code: s.code, title: s.title, units: s.units });
  });
  return [...found.values()].slice(0, 5);
}

const slotModalState = {
  part: '',
  pairToggled: false,
  durationMin: 90,
  roomTouched: false,
  teacherTouched: false
};

function clearSlotModalError() {
  const errDiv = document.getElementById('slotModalError');
  if (errDiv) errDiv.style.display = 'none';
}

function activeSlotSection() {
  const raw = (document.getElementById('slotSectionInput')?.value || '').trim().toUpperCase();
  if (!raw) return null;
  const { activeTerm } = getActiveAcademicContext();
  return ACADEMIC_SECTIONS.find(s => s.termId === activeTerm.id && s.code.toUpperCase() === raw) || null;
}

function slotTargetSubject(sec) {
  if (!sec) return null;
  const code = (document.getElementById('slotSubjectInput')?.value || '').trim().toUpperCase();
  if (!code) return null;
  return curriculumSubjectFor(sec, code, getActiveAcademicContext().activeTerm.id);
}

function slotEffectivePart(sec, subj) {
  if (!subj) return '';
  const parts = subjectParts(subj);
  if (!parts.length) return 'lec';
  if (parts.length === 1) return parts[0].part;
  if (slotModalState.part && parts.some(p => p.part === slotModalState.part)) return slotModalState.part;
  if (sec) {
    const missing = sectionSubjectProgress(sec).find(p => p.subject.code.toUpperCase() === subj.code.toUpperCase() && p.scheduledMinutes < p.requiredMinutes);
    if (missing) return missing.part;
  }
  const roomCode = document.getElementById('slotRoomSelect')?.value || '';
  if (roomCode && sec) return classPart({ room: roomCode }, subj, sec.program);
  return parts[0].part;
}

function populateSlotSubjectDatalist(sec) {
  const datalist = document.getElementById('subjectDatalist');
  if (!datalist) return;
  const { activeTerm } = getActiveAcademicContext();
  const termSubjects = CURRICULUM_SUBJECTS.filter(s => s.termId === activeTerm.id && s.isIncluded !== false);
  const ordered = sec
    ? [
      ...termSubjects.filter(s => s.program === sec.program && Number(s.year) === Number(sec.year)),
      ...termSubjects.filter(s => !(s.program === sec.program && Number(s.year) === Number(sec.year)))
    ]
    : termSubjects;
  const seen = new Set();
  const unique = ordered.filter(s => {
    const key = (s.code || '').toUpperCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  datalist.innerHTML = unique.map(s => `
    <option value="${escapeHtml(s.code)}">${escapeHtml(s.name)} (${s.units}u · ${s.type})</option>
  `).join('');
}

function renderSlotUnscheduledPicks(sec) {
  const wrap = document.getElementById('slotUnscheduledPicks');
  if (!wrap) return;
  if (!sec) {
    wrap.hidden = true;
    wrap.innerHTML = '';
    return;
  }
  const missing = sectionSubjectProgress(sec).filter(p => p.scheduledMinutes < p.requiredMinutes);
  if (!missing.length) {
    wrap.hidden = true;
    wrap.innerHTML = '';
    return;
  }
  const typedCode = (document.getElementById('slotSubjectInput')?.value || '').trim().toUpperCase();
  const currentSubj = slotTargetSubject(sec);
  const activePart = currentSubj ? slotEffectivePart(sec, currentSubj) : '';
  wrap.hidden = false;
  wrap.innerHTML = `<span class="slot-picks-label">Still needed for ${escapeHtml(sec.code)}:</span>`
    + missing.map(p => {
      const leftHours = formatUnits((p.requiredMinutes - p.scheduledMinutes) / 60);
      const isSelected = p.subject.code.toUpperCase() === typedCode && (!activePart || p.part === activePart);
      return `<button type="button" class="slot-pick-chip${isSelected ? ' is-selected' : ''}" data-code="${escapeHtml(p.subject.code)}" data-part="${escapeHtml(p.part)}" onclick="pickSlotUnscheduled(this.dataset.code, this.dataset.part)" title="${escapeHtml(p.subject.name)} — ${leftHours}h remaining">${escapeHtml(p.label)} <span class="slot-pick-hrs">${leftHours}h</span></button>`;
    }).join('');
}

function updateSlotPairRow(sec, subj, part) {
  const row = document.getElementById('slotPairRow');
  const check = document.getElementById('slotPairCheck');
  const label = document.getElementById('slotPairText');
  if (!row || !check || !label) return false;
  const { activeTerm } = getActiveAcademicContext();
  const day = document.getElementById('slotDaySelect')?.value || 'Mon';
  const startTime = document.getElementById('slotStartSelect')?.value || '07:00';
  const endTime = document.getElementById('slotEndSelect')?.value || '08:30';
  const pairDay = collegePairDay(day);
  if (termSchoolLevel(activeTerm.id) === 'shs' || !pairDay) {
    row.hidden = true;
    check.checked = false;
    return false;
  }
  const duration = Math.max(30, timeToMinutes(endTime) - timeToMinutes(startTime));
  if (sec && subj) {
    const progress = sectionSubjectProgress(sec).find(p => p.subject.code.toUpperCase() === subj.code.toUpperCase() && p.part === part);
    const remaining = progress ? Math.max(0, progress.requiredMinutes - progress.scheduledMinutes) : 0;
    const partReq = subjectPartMinutes(subj)[part] || 0;
    if (progress?.scheduledMinutes > 0 || partReq < 120 || remaining < duration * 2) {
      row.hidden = true;
      check.checked = false;
      return false;
    }
    row.hidden = false;
    label.textContent = `Also place paired day (${day} & ${pairDay}, ${formatTime12(startTime)} – ${formatTime12(endTime)})`;
    if (!slotModalState.pairToggled) check.checked = true;
    return check.checked;
  }
  row.hidden = false;
  label.textContent = `Also place paired day (${day} & ${pairDay})`;
  if (!slotModalState.pairToggled) check.checked = false;
  return check.checked;
}

function refreshSlotPickers({ autoSelectRoom = false, autoSelectTeacher = false, preferredRoom = '', preferredTeacher = '', skipRoom = false } = {}) {
  const roomSel = document.getElementById('slotRoomSelect');
  const facSel = document.getElementById('slotFacultySelect');
  const day = document.getElementById('slotDaySelect')?.value || 'Mon';
  const startTime = document.getElementById('slotStartSelect')?.value || '07:00';
  const endTime = document.getElementById('slotEndSelect')?.value || '08:30';
  const startMin = timeToMinutes(startTime);
  const endMin = Math.max(startMin + 30, timeToMinutes(endTime));
  const duration = endMin - startMin;

  const { activeTerm } = getActiveAcademicContext();
  const sec = activeSlotSection();
  const subj = slotTargetSubject(sec);
  const part = slotEffectivePart(sec, subj);
  const retained = retainedPair(sec, subj, part);
  if (retained?.days) {
    preferredRoom = retained.room;
    preferredTeacher = retained.instructor;
  }
  const paired = updateSlotPairRow(sec, subj, part);
  const pairDay = collegePairDay(day);
  const targetDays = paired && pairDay ? [day, pairDay] : [day];

  const termClasses = activeTermClasses();
  const overlapping = concurrentClasses(activeTerm.id);
  const allBusy = termClasses.concat(overlapping);
  const isBusy = (field, d, value) => allBusy.some(c =>
    c.day === d && c[field] === value && startMin < timeToMinutes(c.endTime) && endMin > timeToMinutes(c.startTime)
  );

  if (roomSel && !skipRoom) {
    const prevRoom = roomSel.value;
    const readyRooms = [];
    const otherRooms = [];
    ROOMS.forEach(r => {
      if (retained?.days && r.code !== retained.room) return;
      const excluded = !isRoomIncludedForTerm(r, activeTerm.id);
      const busyDay = targetDays.find(d => isBusy('room', d, r.code));
      const tooSmall = sec && r.cap < sec.studentCount;
      const fitIssue = sec && subj ? roomFitProblem(r, subj, sec) : null;
      const partMismatch = sec && subj && part
        ? (part === 'lab' ? !isLabRoomFor(r, sec.program, subj) : (r.type !== 'Lecture' || /kitchen|tourism/i.test(r.code)))
        : false;
      const reason = excluded ? 'Excluded this term'
        : busyDay ? `Busy ${busyDay}`
        : tooSmall ? `Too small (${r.cap}/${sec.studentCount})`
        : partMismatch ? (part === 'lab' ? 'Needs lab' : 'Lecture room needed')
        : fitIssue ? 'Wrong room type'
        : '';
      const entry = { r, reason };
      if (!reason) readyRooms.push(entry);
      else otherRooms.push(entry);
    });
    readyRooms.sort((a, b) => {
      const aHome = sec && sec.homeRoom === a.r.code ? 1 : 0;
      const bHome = sec && sec.homeRoom === b.r.code ? 1 : 0;
      return (bHome - aHome) || (a.r.cap - b.r.cap) || a.r.code.localeCompare(b.r.code);
    });
    const roomOpt = ({ r, reason }) => `<option value="${escapeHtml(r.code)}">${escapeHtml(r.code)} (${escapeHtml(r.type)}, ${r.cap} seats)${reason ? ` — ${escapeHtml(reason)}` : ''}</option>`;
    const groups = [];
    if (readyRooms.length) groups.push(`<optgroup label="Available &amp; compatible (${readyRooms.length})">${readyRooms.map(roomOpt).join('')}</optgroup>`);
    if (otherRooms.length) groups.push(`<optgroup label="Other rooms (${otherRooms.length})">${otherRooms.map(roomOpt).join('')}</optgroup>`);
    roomSel.innerHTML = groups.join('');

    const hasRoom = code => code && ROOMS.some(r => r.code === code);
    if (hasRoom(preferredRoom)) {
      roomSel.value = preferredRoom;
    } else if (autoSelectRoom || (!slotModalState.roomTouched && !readyRooms.some(e => e.r.code === prevRoom))) {
      roomSel.value = readyRooms[0]?.r.code || (hasRoom(prevRoom) ? prevRoom : ROOMS[0]?.code || '');
    } else if (hasRoom(prevRoom)) {
      roomSel.value = prevRoom;
    } else {
      roomSel.value = readyRooms[0]?.r.code || ROOMS[0]?.code || '';
    }
  }

  if (facSel) {
    const prevTeacher = facSel.value;
    const level = termSchoolLevel(activeTerm.id);
    const effectiveRoom = roomSel?.value || '';
    const effectivePart = (sec && subj && effectiveRoom && !slotModalState.part)
      ? classPart({ room: effectiveRoom }, subj, sec.program)
      : part;
    const addedUnits = (subj && effectivePart)
      ? componentLoadUnits(subj, activeTerm.id, effectivePart, duration) * targetDays.length
      : 0;
    const chosenName = (sec && subj) ? (sectionChosenTeacher(sec, subj.code)?.name || '') : '';
    const prepMap = new Map();
    allBusy.forEach(c => {
      if (!c.instructor || !c.subjectCode) return;
      if (!prepMap.has(c.instructor)) prepMap.set(c.instructor, new Set());
      prepMap.get(c.instructor).add(subjectPrepKey(c.subjectCode, c.subjectTitle));
    });

    const readyFac = [];
    const otherFac = [];
    const targetPrep = subj ? subjectPrepKey(subj.code, subj.name) : '';
    FACULTY.forEach(f => {
      if (retained?.days && f.name !== retained.instructor) return;
      const load = facultyLoadUnits(f.name, termClasses) + concurrentLoadUnits(f.name, activeTerm.id);
      const maxLoad = facultyMaxUnits(f);
      const levelBad = !facultyTeachesLevel(f, level);
      const excludedBad = !isFacultyIncludedForTerm(f, activeTerm.id);
      const qualBad = subj && !isFacultyQualified(f, subj.code);
      const busyDay = targetDays.find(d => isBusy('instructor', d, f.name));
      const availBad = targetDays.some(d => facultyAvailabilityProblem(f.name, d, startTime, endTime));
      const preps = prepMap.get(f.name) || new Set();
      const prepBad = subj && f.status === 'Full-time' && !preps.has(targetPrep) && preps.size >= 4;
      const loadBad = addedUnits > 0 && load + addedUnits > maxLoad + 0.001;
      const reason = levelBad ? 'Wrong level'
        : excludedBad ? 'Excluded this term'
        : qualBad ? 'Not qualified'
        : busyDay ? `Busy ${busyDay}`
        : availBad ? 'Unavailable'
        : prepBad ? '4 preps max'
        : loadBad ? 'Max load'
        : '';
      const entry = { f, load, maxLoad, reason, isChosen: f.name === chosenName };
      if (!reason) readyFac.push(entry);
      else otherFac.push(entry);
    });
    readyFac.sort((a, b) =>
      (b.isChosen - a.isChosen)
      || ((b.f.status === 'Full-time') - (a.f.status === 'Full-time'))
      || (a.load - b.load)
      || a.f.name.localeCompare(b.f.name)
    );
    const facOpt = ({ f, load, maxLoad, reason, isChosen }) => {
      const tag = f.status === 'Full-time' ? 'PTFL' : 'PT';
      const star = isChosen ? ' ★' : '';
      const suffix = reason ? ` — ${reason}` : ` (${tag})${star}`;
      return `<option value="${escapeHtml(f.name)}">${escapeHtml(f.name)} · ${formatUnits(load)}/${maxLoad}u${escapeHtml(suffix)}</option>`;
    };
    const groups = [];
    if (readyFac.length) groups.push(`<optgroup label="Available &amp; qualified (${readyFac.length})">${readyFac.map(facOpt).join('')}</optgroup>`);
    if (otherFac.length) groups.push(`<optgroup label="Other teachers (${otherFac.length})">${otherFac.map(facOpt).join('')}</optgroup>`);
    facSel.innerHTML = groups.join('');

    const hasTeacher = name => name && FACULTY.some(f => f.name === name);
    if (hasTeacher(preferredTeacher)) {
      facSel.value = preferredTeacher;
    } else if (autoSelectTeacher || (!slotModalState.teacherTouched && !readyFac.some(e => e.f.name === prevTeacher))) {
      facSel.value = readyFac[0]?.f.name || (hasTeacher(prevTeacher) ? prevTeacher : FACULTY[0]?.name || '');
    } else if (hasTeacher(prevTeacher)) {
      facSel.value = prevTeacher;
    } else {
      facSel.value = readyFac[0]?.f.name || FACULTY[0]?.name || '';
    }
  }
}

function handleSlotSubjectInput(opts = {}) {
  const input = document.getElementById('slotSubjectInput');
  const hint = document.getElementById('slotSubjectHint');
  if (!input || !hint) return;
  clearSlotModalError();
  if (!opts.preservePart) slotModalState.part = '';
  const typed = input.value.trim();
  const section = document.getElementById('slotSectionInput')?.value || '';
  const sec = activeSlotSection();
  const match = subjectTitleForCode(typed, section);
  if (!typed) {
    hint.textContent = 'Type a course code, or part of a subject title to find its code.';
  } else if (match) {
    hint.innerHTML = `<strong>${escapeHtml(match.code)}</strong> — ${escapeHtml(match.title)} · ${formatUnits(Number(match.units) || 0)} units`;
  } else {
    const byTitle = subjectsMatchingTitle(typed);
    hint.innerHTML = byTitle.length
      ? `Matching subjects: ${byTitle.map(s => `<button type="button" class="subject-pick" data-code="${escapeHtml(s.code)}" onclick="pickSlotSubject(this.dataset.code)">${escapeHtml(s.code)} — ${escapeHtml(s.title)}</button>`).join(' ')}`
      : 'No subject with that code or title in this term\'s curriculum or the Subject Catalog.';
  }
  renderSlotUnscheduledPicks(sec);
  refreshSlotPickers({
    autoSelectRoom: !!opts.autoSelect || !slotModalState.roomTouched,
    autoSelectTeacher: !!opts.autoSelect || !slotModalState.teacherTouched
  });
  if (typeof renderSlotRecommendations === 'function') renderSlotRecommendations();
}

function handleSlotSectionInput() {
  clearSlotModalError();
  const sec = activeSlotSection();
  const progSel = document.getElementById('slotProgramSelect');
  if (progSel && sec) progSel.value = sec.program;
  populateSlotSubjectDatalist(sec);
  handleSlotSubjectInput();
}

function handleSlotStartChange() {
  clearSlotModalError();
  const startSel = document.getElementById('slotStartSelect');
  const endSel = document.getElementById('slotEndSelect');
  if (startSel && endSel) {
    const startMin = timeToMinutes(startSel.value);
    const dur = Math.max(30, slotModalState.durationMin || 90);
    const nextEnd = Math.min(CLASS_DAY_END, startMin + dur);
    endSel.value = minutesToTime(nextEnd > startMin ? nextEnd : Math.min(CLASS_DAY_END, startMin + 30));
  }
  handleSlotTimingChange();
}

function handleSlotTimingChange() {
  clearSlotModalError();
  const startMin = timeToMinutes(document.getElementById('slotStartSelect')?.value || '07:00');
  const endMin = timeToMinutes(document.getElementById('slotEndSelect')?.value || '08:30');
  if (endMin > startMin) slotModalState.durationMin = endMin - startMin;
  refreshSlotPickers({
    autoSelectRoom: !slotModalState.roomTouched,
    autoSelectTeacher: !slotModalState.teacherTouched
  });
}

function handleSlotPairToggle() {
  clearSlotModalError();
  slotModalState.pairToggled = true;
  refreshSlotPickers({
    autoSelectRoom: !slotModalState.roomTouched,
    autoSelectTeacher: !slotModalState.teacherTouched
  });
}

function handleSlotRoomChange() {
  clearSlotModalError();
  slotModalState.roomTouched = true;
  const sec = activeSlotSection();
  const subj = slotTargetSubject(sec);
  const roomCode = document.getElementById('slotRoomSelect')?.value || '';
  if (sec && subj && subjectParts(subj).length > 1 && roomCode) {
    slotModalState.part = classPart({ room: roomCode }, subj, sec.program);
    renderSlotUnscheduledPicks(sec);
  }
  refreshSlotPickers({ skipRoom: true, autoSelectTeacher: !slotModalState.teacherTouched });
}

function handleSlotTeacherChange() {
  clearSlotModalError();
  slotModalState.teacherTouched = true;
}

function pickSlotSubject(code) {
  const input = document.getElementById('slotSubjectInput');
  if (!input) return;
  input.value = code;
  handleSlotSubjectInput({ autoSelect: true });
}

function pickSlotUnscheduled(code, part) {
  const input = document.getElementById('slotSubjectInput');
  const startSel = document.getElementById('slotStartSelect');
  const endSel = document.getElementById('slotEndSelect');
  if (!input) return;
  slotModalState.part = part || '';
  slotModalState.pairToggled = false;
  slotModalState.roomTouched = false;
  slotModalState.teacherTouched = false;
  input.value = code;

  const sec = activeSlotSection();
  if (sec && startSel && endSel) {
    const prog = sectionSubjectProgress(sec).find(p => p.subject.code.toUpperCase() === code.toUpperCase() && (!part || p.part === part));
    if (prog && prog.scheduledMinutes < prog.requiredMinutes) {
      const remaining = prog.requiredMinutes - prog.scheduledMinutes;
      const plan = missingMeetingPlan(sec, prog);
      if (plan.problem) return alert(plan.problem, 'warning');
      const { meetings } = plan;
      if (plan.onlyDays) document.getElementById('slotDaySelect').value = plan.onlyDays[0];
      const dur = Math.max(30, meetings[0] || remaining);
      let startMin = timeToMinutes(startSel.value);
      if (startMin + dur > CLASS_DAY_END) {
        startMin = Math.max(CLASS_DAY_START, CLASS_DAY_END - dur);
        startSel.value = minutesToTime(startMin);
      }
      endSel.value = minutesToTime(Math.min(CLASS_DAY_END, startMin + dur));
      slotModalState.durationMin = dur;
    }
  }
  handleSlotSubjectInput({ autoSelect: true, preservePart: true });
}

function openManualSlotModal(day, timeStr, preset = null) {
  const modal = document.getElementById('slotModal');
  if (!modal) return;

  const subInput = document.getElementById('slotSubjectInput');
  const progSel = document.getElementById('slotProgramSelect');
  const secInput = document.getElementById('slotSectionInput');

  clearSlotModalError();
  slotModalState.part = preset?.part || '';
  slotModalState.pairToggled = typeof preset?.paired === 'boolean';
  slotModalState.roomTouched = false;
  slotModalState.teacherTouched = false;

  const targetSection = preset?.section || (gridMode === 'section' ? (currentSelectedSection || '') : '');
  if (secInput) secInput.value = targetSection;

  const { activeTerm } = getActiveAcademicContext();
  const secObj = ACADEMIC_SECTIONS.find(s => s.termId === activeTerm.id && s.code === targetSection)
    || ACADEMIC_SECTIONS.find(s => s.code === targetSection);
  if (progSel && secObj) progSel.value = secObj.program;

  const dur = Math.max(30, preset?.durationMin || 90);
  let startMin = timeToMinutes(timeStr);
  if (startMin + dur > CLASS_DAY_END) startMin = Math.max(CLASS_DAY_START, CLASS_DAY_END - dur);
  const startTimeStr = minutesToTime(startMin);
  const endTimeStr = minutesToTime(Math.min(CLASS_DAY_END, startMin + dur));
  slotModalState.durationMin = timeToMinutes(endTimeStr) - startMin;

  const timeOptions = classTimeSlotOptions().map(t => `<option value="${t.value}">${t.label}</option>`);
  document.getElementById('slotDaySelect').innerHTML = DAYS.map(d => `<option value="${d}">${d}</option>`).join('');
  document.getElementById('slotDaySelect').value = day;
  document.getElementById('slotStartSelect').innerHTML = timeOptions.join('');
  document.getElementById('slotStartSelect').value = startTimeStr;
  document.getElementById('slotEndSelect').innerHTML = timeOptions.join('');
  document.getElementById('slotEndSelect').value = endTimeStr;

  const pairCheck = document.getElementById('slotPairCheck');
  if (pairCheck && typeof preset?.paired === 'boolean') pairCheck.checked = preset.paired;

  populateSlotSubjectDatalist(secObj || null);
  if (subInput) subInput.value = preset?.subjectCode || '';

  const preferredRoom = preset?.room || (gridMode === 'room' ? gridSelection.room : '');
  const preferredTeacher = preset?.instructor || (gridMode === 'teacher' ? gridSelection.teacher : '');
  if (preferredRoom) slotModalState.roomTouched = gridMode === 'room' && !preset?.room;
  if (preferredTeacher) slotModalState.teacherTouched = gridMode === 'teacher' && !preset?.instructor;

  handleSlotSubjectInput({ preservePart: !!preset?.part });
  refreshSlotPickers({
    autoSelectRoom: !preferredRoom,
    autoSelectTeacher: !preferredTeacher,
    preferredRoom,
    preferredTeacher
  });

  modal.style.display = 'flex';
}

function closeSlotModal() { closeModal('slotModal'); }

function submitSlotAssignment() {
  const facSel = document.getElementById('slotFacultySelect');
  const subInput = document.getElementById('slotSubjectInput');
  const secInput = document.getElementById('slotSectionInput');
  const errDiv = document.getElementById('slotModalError');

  const showError = (message, field) => {
    if (!errDiv) return;
    errDiv.textContent = message;
    errDiv.style.display = 'block';
    const target = field || errDiv;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  };
  const day = document.getElementById('slotDaySelect').value;
  const startTime = document.getElementById('slotStartSelect').value;
  const endTime = document.getElementById('slotEndSelect').value;
  const room = document.getElementById('slotRoomSelect').value;
  const instructor = facSel?.value || (FACULTY.length > 0 ? FACULTY[0].name : 'TBA');
  const subjectCode = (subInput?.value || '').trim().toUpperCase();
  const rawSection = (secInput?.value || '').trim();
  const activeTermId = getActiveAcademicContext().activeTerm.id;
  const matchedSection = ACADEMIC_SECTIONS.find(s => s.termId === activeTermId && s.code.toUpperCase() === rawSection.toUpperCase());
  const section = matchedSection ? matchedSection.code : rawSection.toUpperCase();

  if (!section) {
    showError('Enter a section name.', secInput);
    return;
  }
  if (!subjectCode) {
    showError('Enter a subject code or select a subject.', subInput);
    return;
  }

  if (timeToMinutes(startTime) >= timeToMinutes(endTime)) {
    showError('Choose an end time after the start time.', document.getElementById('slotEndSelect'));
    return;
  }
  const sectionProblem = INPUT_RULES.code('Section', section);
  if (sectionProblem) {
    showError(sectionProblem, secInput);
    return;
  }

  const eligibility = checkFacultySubjectConflict(instructor, subjectCode, section);
  if (eligibility) {
    showError(eligibility);
    return;
  }

  const pairRow = document.getElementById('slotPairRow');
  const pairChecked = pairRow && !pairRow.hidden && document.getElementById('slotPairCheck')?.checked;
  const pairDay = pairChecked ? collegePairDay(day) : '';
  const targetDays = pairDay ? [day, pairDay] : [day];

  const added = [];
  const rollback = () => {
    if (!added.length) return;
    const ids = new Set(added.map(c => c.id));
    MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => !ids.has(c.id));
  };
  const stamp = Date.now();
  const classMin = timeToMinutes(endTime) - timeToMinutes(startTime);
  const subject = matchedSection && curriculumSubjectFor(matchedSection, subjectCode, activeTermId);
  const retained = retainedPair(matchedSection, subject, slotEffectivePart(matchedSection, subject));
  if (retained?.problem) return showError(retained.problem);
  if (retained?.days && (pairChecked || day !== retained.days[0][0] || classMin !== retained.lengths[0]
      || room !== retained.room || instructor !== retained.instructor)) {
    return showError(`Complete the pair on ${retained.days[0][0]} for ${retained.lengths[0]} minutes with ${retained.instructor} in ${retained.room}.`);
  }

  for (let i = 0; i < targetDays.length; i++) {
    const targetDay = targetDays[i];
    const prefix = targetDays.length > 1 ? `${targetDay}: ` : '';

    const availabilityProblem = facultyAvailabilityProblem(instructor, targetDay, startTime, endTime);
    if (availabilityProblem) {
      rollback();
      showError(availabilityProblem.includes(targetDay) ? availabilityProblem : `${prefix}${availabilityProblem}`);
      return;
    }

    const addPlacementProblem = placementProblem({ termId: activeTermId, section, subjectCode, room, instructor, day: targetDay, startTime, endTime });
    if (addPlacementProblem) {
      rollback();
      showError(addPlacementProblem.includes(targetDay) ? addPlacementProblem : `${prefix}${addPlacementProblem}`);
      return;
    }

    const slotSection = matchedSection || ACADEMIC_SECTIONS.find(s => s.code.toUpperCase() === section.toUpperCase() && s.termId === activeTermId);
    const matchingSubj = curriculumSubjectFor(slotSection, subjectCode, activeTermId);
    const part = classPart({ room }, matchingSubj, slotSection.program);
    const units = componentLoadUnits(matchingSubj, activeTermId, part, classMin);

    const newClass = {
      id: targetDays.length > 1 ? `SCH-MANUAL-${stamp}-${i}` : `SCH-MANUAL-${stamp}`,
      termId: activeTermId,
      section,
      program: slotSection.program,
      year: String(slotSection.year),
      subjectCode,
      subjectTitle: matchingSubj.name,
      type: matchingSubj.type,
      units,
      room,
      instructor,
      day: targetDay,
      startTime,
      endTime
    };

    const conflict = checkGlobalClassConflict(newClass);
    if (conflict) {
      rollback();
      showError(conflict.includes(targetDay) ? conflict : `${prefix}${conflict}`);
      return;
    }

    MASTER_SCHEDULE_DATA.push(newClass);
    added.push(newClass);
  }

  queueScheduleSave();
  closeSlotModal();
  renderGrid();
  updateScheduleStats();
  if (added.length === 2) {
    alert(`Scheduled ${subjectCode} for ${section} on ${targetDays[0]} & ${targetDays[1]} (${formatTime12(startTime)} – ${formatTime12(endTime)}).`, 'success');
  }
}
