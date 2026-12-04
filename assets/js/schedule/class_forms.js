// step 7: class forms — class details, lock, edit class, add class

// class details modal
// a locked class stays put when the timetable is generated again; everything else is placed around it
window.toggleClassLock = function(classId) {
  const item = MASTER_SCHEDULE_DATA.find(c => c.id === classId);
  if (!item || !canEditSchedule()) return;
  item.locked = !item.locked;
  saveStateToStorage();
  renderGrid();
  queueScheduleSave();
  // the saved timetable comes back with new class IDs, so the details window closes rather than go stale
  closeClassDetailModal();
  alert(item.locked ? `${item.subjectCode} for ${item.section} is locked. Generate will keep it at ${item.day} ${formatTime12(item.startTime)}.` : `${item.subjectCode} for ${item.section} is unlocked.`);
};

// lock or unlock classes: a whole section, program or term at once
// lock what's approved, then generate places the rest around it; to rebuild one section, lock the whole term and
// unlock that section. the picker's values are 'term', 'program:<program>' and 'section:<section code>'.

const classCount = n => `${n} class${n === 1 ? '' : 'es'}`;

// the classes the picker's choice covers, and its name for messages
function chosenLockClasses() {
  const value = document.getElementById('lockScope').value;
  const termClasses = activeTermClasses();
  if (value === 'term') return { label: 'the whole term', classes: termClasses };
  const name = value.slice(value.indexOf(':') + 1);
  const program = value.startsWith('program:');
  const codes = program ? activeTermSections().filter(s => s.program === name).map(s => s.code) : [name];
  return { label: program ? `all ${name} sections` : name, classes: termClasses.filter(c => codes.includes(c.section)) };
}

// choices: the whole term, each program, then each section, in name order; it starts on the section on screen
window.openLockClassesModal = function() {
  if (!canEditSchedule()) return;
  const sections = activeTermSections();
  const programs = [...new Set(sections.map(s => s.program))].sort((a, b) => a.localeCompare(b));
  const option = (value, label) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
  const pick = document.getElementById('lockScope');
  pick.innerHTML = option('term', 'The whole term (every section)')
    + `<optgroup label="Programs">${programs.map(p => option(`program:${p}`, `All ${p} sections`)).join('')}</optgroup>`
    + `<optgroup label="Sections">${sections.map(s => option(`section:${s.code}`, `${s.code} (${s.program} ${yearLevelLabel(s.year)})`)).join('')}</optgroup>`;
  pick.value = sections.some(s => s.code === currentSelectedSection) ? `section:${currentSelectedSection}` : 'term';
  updateLockScopeSummary();
  document.getElementById('lockClassesModal').style.display = 'flex';
};

window.closeLockClassesModal = function() {
  document.getElementById('lockClassesModal').style.display = 'none';
};

// how many of the chosen classes are locked; lock and unlock are only offered when they would change something
window.updateLockScopeSummary = function() {
  const { classes } = chosenLockClasses();
  const locked = classes.filter(c => c.locked).length;
  document.getElementById('lockScopeSummary').textContent = classes.length ? `${classCount(classes.length)} · ${locked} locked` : 'No classes are scheduled here yet.';
  document.getElementById('btnLockScope').disabled = locked === classes.length;
  document.getElementById('btnUnlockScope').disabled = locked === 0;
};

// locks or unlocks every class the lock picker chose, then saves the timetable (locked classes stay put when generating again)
window.setChosenClassesLocked = function(locked) {
  if (!canEditSchedule()) return;
  const { label, classes } = chosenLockClasses();
  const changing = classes.filter(c => !c.locked === locked);
  closeLockClassesModal();
  if (!changing.length) return;
  changing.forEach(c => { c.locked = locked; });
  saveStateToStorage();
  renderGrid();
  queueScheduleSave();
  const what = `${classCount(changing.length)} of ${label}`;
  alert(locked ? `Locked ${what}. Generate will keep them where they are and place the rest around them.` : `Unlocked ${what}. Generate can move them again.`);
};

// opens the class details window: subject, section, room, teacher, time, and any clash or rule problems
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
    footer.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
        <button class="btn btn-danger" onclick="deleteClassSchedule('${escapeHtml(item.id)}')">
          Remove
        </button>
        <div style="display:flex; gap:8px; flex-wrap:wrap; justify-content:flex-end;">
          <button class="btn btn-outline" onclick="toggleClassLock('${escapeHtml(item.id)}')"
            title="${item.locked ? 'Let Generate move this class again' : 'Generate keeps a locked class at this day, time, room and teacher'}">${item.locked ? 'Unlock' : 'Lock'}</button>
          <button class="btn btn-secondary" onclick="closeClassDetailModal()">Close</button>
          <button class="btn btn-primary" onclick="openEditClassScheduleModal('${escapeHtml(item.id)}')">
            Edit Schedule
          </button>
        </div>
      </div>
    `;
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
        ${escapeHtml(item.type || 'Lecture')}${item.aiPlaced ? ' · Placed by AI' : ''}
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
            View Schedule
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

// interactive class schedule editor
function openEditClassScheduleModal(classId) {
  const item = MASTER_SCHEDULE_DATA.find(c => c.id === classId);
  if (!item) return;

  const modal = document.getElementById('classDetailModal');
  const title = document.getElementById('detailModalTitle');
  const body = document.getElementById('detailModalBody');
  const footer = document.getElementById('detailModalFooter');
  if (!modal || !body) return;

  if (title) title.textContent = 'Edit Class Schedule';

  // time options every 30 minutes through the school day (6:30 AM - 7:00 PM)
  const timeOptions = [];
  for (let m = CLASS_DAY_START; m <= CLASS_DAY_END; m += 30) {
    const tStr = minutesToTime(m);
    timeOptions.push({ value: tStr, label: formatTime12(tStr) });
  }

  body.innerHTML = `
    <input type="hidden" id="editScheduleId" value="${escapeHtml(item.id)}" />
    <div id="editScheduleError" style="display:none; color:var(--danger); font-size:0.857rem; margin-bottom:12px; padding:8px 12px; background:#FFF5F5; border-radius:6px; border:1px solid #FADBD8;"></div>

    <div class="form-group" style="margin-bottom:12px;">
      <label class="form-label" style="font-weight:700; font-size:0.857rem;">Course / Subject</label>
      <select id="editScheduleSubject" class="form-input" style="width:100%; font-weight:600;" onchange="handleEditSubjectChange(this.value)">
        ${CURRICULUM_SUBJECTS.map(s => `
          <option value="${escapeHtml(s.code)}" ${s.code.toUpperCase() === item.subjectCode.toUpperCase() ? 'selected' : ''}>
            ${escapeHtml(s.code)} — ${escapeHtml(s.name)} (${s.units}u · ${s.type})
          </option>
        `).join('')}
        ${!CURRICULUM_SUBJECTS.some(s => s.code.toUpperCase() === item.subjectCode.toUpperCase()) ? `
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
        <select id="editScheduleDay" class="form-input" style="width:100%;">
          ${DAYS.map(d => `<option value="${d}" ${d === item.day ? 'selected' : ''}>${d}</option>`).join('')}
        </select>
      </div>
      <div class="form-group" style="margin-bottom:0;">
        <label class="form-label" style="font-weight:700; font-size:0.857rem;">Start Time</label>
        <select id="editScheduleStartTime" class="form-input" style="width:100%;">
          ${timeOptions.map(t => `<option value="${t.value}" ${t.value === item.startTime ? 'selected' : ''}>${t.label}</option>`).join('')}
        </select>
      </div>
      <div class="form-group" style="margin-bottom:0;">
        <label class="form-label" style="font-weight:700; font-size:0.857rem;">End Time</label>
        <select id="editScheduleEndTime" class="form-input" style="width:100%;">
          ${timeOptions.map(t => `<option value="${t.value}" ${t.value === item.endTime ? 'selected' : ''}>${t.label}</option>`).join('')}
        </select>
      </div>
    </div>

    <div class="form-row" style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:12px;">
      <div class="form-group" style="margin-bottom:0;">
        <label class="form-label" style="font-weight:700; font-size:0.857rem;">Classroom / Room</label>
        <select id="editScheduleRoom" class="form-input" style="width:100%;">
          ${ROOMS.map(r => `<option value="${escapeHtml(r.code)}" ${r.code === item.room ? 'selected' : ''}>${escapeHtml(r.code)} (${r.type} · ${r.cap} seats)</option>`).join('')}
        </select>
      </div>
      <div class="form-group" style="margin-bottom:0;">
        <label class="form-label" style="font-weight:700; font-size:0.857rem;">Teacher</label>
        <select id="editScheduleInstructor" class="form-input" style="width:100%;">
          ${FACULTY.map(f => {
            const qualTag = !facultyTeachesLevel(f, sectionSchoolLevel(item.section)) ? ' (Wrong Level)' : isFacultyQualified(f, item.subjectCode) ? ' (Certified)' : ' (Not Qualified)';
            return `<option value="${escapeHtml(f.name)}" ${f.name === item.instructor ? 'selected' : ''}>${escapeHtml(f.name)} (${escapeHtml(f.dept || 'Faculty')})${qualTag}</option>`;
          }).join('')}
        </select>
      </div>
    </div>

    <div class="form-group" style="margin-bottom:0;">
      <label class="form-label" style="font-weight:700; font-size:0.857rem;">Section</label>
      <input type="text" id="editScheduleSection" class="form-input" value="${escapeHtml(item.section)}" style="width:100%; font-weight:700;" />
    </div>
    ${typeof editRecommendationsHtml === 'function' ? editRecommendationsHtml(item) : ''}
  `;

  if (footer) {
    footer.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
        <button class="btn btn-danger" onclick="deleteClassSchedule('${escapeHtml(item.id)}')">
          Remove
        </button>
        <div style="display:flex; gap:8px;">
          <button class="btn btn-secondary" onclick="showClassDetails('${escapeHtml(item.id)}')">Cancel</button>
          <button class="btn btn-primary" onclick="submitEditClassSchedule()">Save Changes</button>
        </div>
      </div>
    `;
  }

  modal.style.display = 'flex';
}

// edit class form: a new subject code fills in its title and refreshes which teachers are qualified for it
function handleEditSubjectChange(code) {
  // the title always follows the course code (the section's curriculum entry, else the subject catalog)
  const section = document.getElementById('editScheduleSection')?.value || '';
  const match = subjectTitleForCode(code, section);
  const titleInput = document.getElementById('editScheduleSubjTitle');
  if (titleInput) titleInput.value = match ? match.title : '';
  const instSelect = document.getElementById('editScheduleInstructor');
  if (instSelect) {
    const curVal = instSelect.value;
    const targetCode = (code || '').toUpperCase();
    instSelect.innerHTML = FACULTY.map(f => {
      const qualTag = !facultyTeachesLevel(f, activeSchoolLevel()) ? ' (Wrong Level)' : isFacultyQualified(f, targetCode) ? ' (Certified)' : ' (Not Qualified)';
      return `<option value="${escapeHtml(f.name)}" ${f.name === curVal ? 'selected' : ''}>${escapeHtml(f.name)} (${escapeHtml(f.dept || 'Faculty')})${qualTag}</option>`;
    }).join('');
  }
}

// saves the edit class form: checks the time, room and teacher for clashes and rules, then saves the timetable
function submitEditClassSchedule() {
  const schedId = document.getElementById('editScheduleId')?.value;
  const item = MASTER_SCHEDULE_DATA.find(c => c.id === schedId);
  const errDiv = document.getElementById('editScheduleError');
  const fail = message => {
    if (errDiv) { errDiv.textContent = message; errDiv.style.display = 'block'; }
  };
  if (!item) return;

  const subjCode = document.getElementById('editScheduleSubject')?.value.trim();
  // the saved title comes from the course code, never from free text, so code and title can't disagree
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

  const edited = { ...item, subjectCode: subjCode, day, startTime, endTime, room, instructor, section };
  const editPlacementProblem = placementProblem(edited, item.id);
  if (editPlacementProblem) return fail(editPlacementProblem);

  // check conflicts with other scheduled items
  const booked = findDoubleBooking(edited);
  if (booked) {
    const { clash, other } = booked;
    if (clash === 'room') return fail(`Room conflict: ${room} is already booked by ${other.section} (${other.subjectCode}) at this time.`);
    if (clash === 'faculty') return fail(`Faculty conflict: ${instructor} is already teaching ${other.section} at this time.`);
    return fail(`Section conflict: ${section} already has ${other.subjectCode} at this time.`);
  }

  const qualConflict = checkFacultySubjectConflict(instructor, subjCode, section);
  if (qualConflict) return fail(qualConflict);

  const availabilityProblem = facultyAvailabilityProblem(instructor, day, startTime, endTime);
  if (availabilityProblem) return fail(availabilityProblem);

  // apply updates
  item.subjectCode = subjCode;
  item.subjectTitle = subjTitle || subjCode;
  item.day = day;
  item.startTime = startTime;
  item.endTime = endTime;
  item.room = room;
  item.instructor = instructor;
  item.section = section;

  const matchedSubj = CURRICULUM_SUBJECTS.find(s => s.code.toUpperCase() === subjCode.toUpperCase());
  if (matchedSubj) {
    item.type = matchedSubj.type;
  }

  saveStateToStorage();
  closeClassDetailModal();
  renderGrid();
  updateScheduleStats();

  queueScheduleSave();
}

async function deleteClassSchedule(classId) {
  if (!(await askConfirm('The class will be taken off the schedule.', { title: 'Remove this class?', confirmLabel: 'Remove Class', danger: true }))) return;
  MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => c.id !== classId);
  queueScheduleSave();
  saveStateToStorage();
  closeClassDetailModal();
  renderGrid();
  updateScheduleStats();
}

function closeClassDetailModal() {
  const modal = document.getElementById('classDetailModal');
  if (modal) modal.style.display = 'none';
}

// manual slot scheduling via modal
// course code ↔ subject title
// the title and units of a course code: the section's curriculum entry first, then this term's curriculum, then the
// subject catalog. null when the code is in none of them.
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

// subjects whose title contains the text (this term's curriculum, then the catalog), one per code, for finding a code by its title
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

// add class: the subject's title shows under its code as it is typed; typing part of a title offers the matching codes
function handleSlotSubjectInput() {
  const input = document.getElementById('slotSubjectInput');
  const hint = document.getElementById('slotSubjectHint');
  if (!input || !hint) return;
  const typed = input.value.trim();
  const section = document.getElementById('slotSectionInput')?.value || '';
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
  if (typeof renderSlotRecommendations === 'function') renderSlotRecommendations();
}

function pickSlotSubject(code) {
  const input = document.getElementById('slotSubjectInput');
  if (!input) return;
  input.value = code;
  handleSlotSubjectInput();
}

// opens the add class form for an empty grid cell, with the day and time filled in and the free rooms and teachers listed
function openManualSlotModal(day, timeStr) {
  const modal = document.getElementById('slotModal');
  if (!modal) return;

  const roomSel = document.getElementById('slotRoomSelect');
  const facSel = document.getElementById('slotFacultySelect');
  const subInput = document.getElementById('slotSubjectInput');
  const datalist = document.getElementById('subjectDatalist');
  const progSel = document.getElementById('slotProgramSelect');
  const secInput = document.getElementById('slotSectionInput');
  const errDiv = document.getElementById('slotModalError');

  if (errDiv) errDiv.style.display = 'none';

  // target section (in room and teacher views the section is typed in)
  let targetSection = gridMode === 'section' ? (currentSelectedSection || '') : '';
  if (secInput) secInput.value = targetSection;

  // target program
  const secObj = ACADEMIC_SECTIONS.find(s => s.code === targetSection);
  if (progSel && secObj) progSel.value = secObj.program;

  // target time & duration (default 1.5 hrs)
  const startMin = timeToMinutes(timeStr);
  const endTimeStr = minutesToTime(Math.min(CLASS_DAY_END, startMin + 90));

  const timeOptions = [];
  for (let m = CLASS_DAY_START; m <= CLASS_DAY_END; m += 30) {
    const value = minutesToTime(m);
    timeOptions.push(`<option value="${value}">${formatTime12(value)}</option>`);
  }
  document.getElementById('slotDaySelect').innerHTML = DAYS.map(d => `<option value="${d}">${d}</option>`).join('');
  document.getElementById('slotDaySelect').value = day;
  document.getElementById('slotStartSelect').innerHTML = timeOptions.join('');
  document.getElementById('slotStartSelect').value = timeStr;
  document.getElementById('slotEndSelect').innerHTML = timeOptions.join('');
  document.getElementById('slotEndSelect').value = endTimeStr;

  // starts on the first room that's free at this time; the user can change it
  const isRoomFree = room => !activeTermClasses().some(c => c.room === room.code && c.day === day
    && startMin < timeToMinutes(c.endTime) && timeToMinutes(endTimeStr) > timeToMinutes(c.startTime));
  roomSel.innerHTML = ROOMS.map(r => `<option value="${escapeHtml(r.code)}">${escapeHtml(r.code)} (${escapeHtml(r.type)}, ${r.cap} seats)</option>`).join('');
  const firstFree = ROOMS.find(isRoomFree);
  if (gridMode === 'room' && gridSelection.room) roomSel.value = gridSelection.room;
  else if (firstFree) roomSel.value = firstFree.code;

  // populate faculty select
  if (facSel) {
    facSel.innerHTML = FACULTY.map(f => `
      <option value="${escapeHtml(f.name)}">
        ${escapeHtml(f.name)} (${escapeHtml(f.dept || 'Academic Faculty')})
      </option>
    `).join('');
  }

  // populate subjects datalist
  if (datalist) {
    datalist.innerHTML = CURRICULUM_SUBJECTS.map(s => `
      <option value="${escapeHtml(s.code)}">${escapeHtml(s.name)} (${s.units}u · ${s.type})</option>
    `).join('');
  }

  if (gridMode === 'teacher' && facSel && gridSelection.teacher) facSel.value = gridSelection.teacher;
  if (subInput) subInput.value = '';
  handleSlotSubjectInput();

  modal.style.display = 'flex';
}

function closeSlotModal() {
  const modal = document.getElementById('slotModal');
  if (modal) modal.style.display = 'none';
}

// saves the add class form: checks the subject, section, room and teacher against clashes and rules, then adds the class and saves
function submitSlotAssignment() {
  const facSel = document.getElementById('slotFacultySelect');
  const subInput = document.getElementById('slotSubjectInput');
  const progSel = document.getElementById('slotProgramSelect');
  const secInput = document.getElementById('slotSectionInput');
  const errDiv = document.getElementById('slotModalError');

  const showError = message => {
    if (errDiv) {
      errDiv.textContent = message;
      errDiv.style.display = 'block';
    }
  };
  const day = document.getElementById('slotDaySelect').value;
  const startTime = document.getElementById('slotStartSelect').value;
  const endTime = document.getElementById('slotEndSelect').value;
  const room = document.getElementById('slotRoomSelect').value;
  const instructor = facSel?.value || (FACULTY.length > 0 ? FACULTY[0].name : 'TBA');
  const subjectCode = (subInput?.value || '').trim().toUpperCase();
  const program = progSel?.value || 'BSIT';
  const section = (secInput?.value || '').trim().toUpperCase();

  if (!section) {
    showError('Please enter the section this class is for.');
    return;
  }
  if (!subjectCode) {
    showError('Please enter or select a Course / Subject Code.');
    return;
  }

  if (timeToMinutes(startTime) >= timeToMinutes(endTime)) {
    showError('Start time must be earlier than end time.');
    return;
  }
  const sectionProblem = INPUT_RULES.code('Section', section);
  if (sectionProblem) {
    showError(sectionProblem);
    return;
  }

  // same eligibility rule as editing a class
  const eligibility = checkFacultySubjectConflict(instructor, subjectCode, section);
  if (eligibility) {
    showError(eligibility);
    return;
  }

  const availabilityProblem = facultyAvailabilityProblem(instructor, day, startTime, endTime);
  if (availabilityProblem) {
    showError(availabilityProblem);
    return;
  }

  const activeTermId = getActiveAcademicContext().activeTerm.id;
  const addPlacementProblem = placementProblem({ termId: activeTermId, section, subjectCode, room, instructor, day, startTime, endTime });
  if (addPlacementProblem) {
    showError(addPlacementProblem);
    return;
  }

  // details come from the section and its curriculum entry
  const slotSection = ACADEMIC_SECTIONS.find(s => s.code === section && s.termId === activeTermId);
  const matchingSubj = curriculumSubjectFor(slotSection, subjectCode, activeTermId);
  const subjectTitle = matchingSubj.name;
  const units = matchingSubj.units;
  const type = matchingSubj.type;

  const newId = `SCH-MANUAL-${Date.now()}`;
  const newClass = {
    id: newId,
    termId: activeTermId,
    section,
    program: slotSection.program,
    year: String(slotSection.year),
    subjectCode,
    subjectTitle,
    type,
    units,
    room,
    instructor,
    day,
    startTime,
    endTime
  };

  const conflict = checkGlobalClassConflict(newClass);
  if (conflict) {
    showError(conflict);
    return;
  }

  MASTER_SCHEDULE_DATA.push(newClass);
  queueScheduleSave();
  saveStateToStorage();
  closeSlotModal();
  renderGrid();
  updateScheduleStats();

}
