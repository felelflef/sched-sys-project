const STEP_HELP = {
  1: ['Choose the school year', 'Pick the school year you are planning, or add a new one by typing it like 2026-2027. Then press Next.'],
  2: ['Choose the term', 'Pick the college or Senior High term you are planning. Its terms were made for you with the school year. Then press Next.'],
  3: ['Load the subjects', 'Add the subjects each program and year takes this term. Every section of that program and year gets these subjects.'],
  4: ['Create the sections', 'Add each section with its number of students and adviser. Open "subjects" in a row to see what that section takes.'],
  5: ['Pick rooms and teachers', 'For each section, choose its room and who teaches each subject. Leave anything on Automatic and the system picks for you.'],
  6: ['Check that there is enough', 'This step checks there are enough teachers and rooms. Fix anything marked red, then press Next.'],
  7: ['Build the timetable', 'Press Generate to fill the week, or click an empty box to add a class yourself. Click a class to change it.']
};
let stepHelpFoldedChoice = null;
function stepHelpFolded() {
  if (stepHelpFoldedChoice === null) {
    try { stepHelpFoldedChoice = localStorage.getItem('stepHelpFolded') !== '0'; } catch (e) { stepHelpFoldedChoice = true; }
  }
  return stepHelpFoldedChoice;
}
function toggleStepHelp() {
  stepHelpFoldedChoice = !stepHelpFolded();
  try { localStorage.setItem('stepHelpFolded', stepHelpFoldedChoice ? '1' : '0'); } catch (e) { }
  renderStepHelp(ACTIVE_SCHEDULE_STEP);
  document.getElementById('stepHelpToggle')?.focus();
}
function renderStepHelp(stepNumber) {
  const box = document.getElementById('stepHelp');
  if (!box) return;
  const help = STEP_HELP[stepNumber];
  box.style.display = help && canEditSchedule() ? '' : 'none';
  if (!help) return;
  const folded = stepHelpFolded();
  box.classList.toggle('is-folded', folded);
  box.innerHTML = `<div class="step-help-icon" aria-hidden="true">?</div>
    <div class="step-help-body"><div class="step-help-title">What to do here: ${help[0]}</div>${folded ? '' : `<p>${help[1]}</p>`}</div>
    <button type="button" class="step-help-toggle" id="stepHelpToggle" aria-expanded="${!folded}" onclick="toggleStepHelp()">${folded ? 'Show tip' : 'Hide tip'}</button>`;
}

const roomPlanSelection = {};

function roomPlanSectionLabel(sec) {
  const chosen = Object.keys(sec.subjectTeachers || {}).length;
  const status = [sec.homeRoom ? `room ${sec.homeRoom}` : '', chosen ? `${chosen} of ${sectionSubjects(sec).length} teachers chosen` : ''].filter(Boolean);
  return `${sec.code} (${sec.name})${status.length ? ` · ${status.join(' · ')}` : ' · all Automatic'}`;
}

function roomPlanPickerHtml(sections, current) {
  const index = sections.indexOf(current);
  const options = sections.map(sec => `<option value="${escapeHtml(sec.code)}" ${sec === current ? 'selected' : ''}>${escapeHtml(roomPlanSectionLabel(sec))}</option>`).join('');
  return `<div class="room-plan-picker">
    <label class="room-plan-picker-label">Section
      <select class="room-plan-select" onchange="selectRoomPlanSection(this.value)">${options}</select></label>
    <div class="room-plan-picker-nav">
      <button type="button" class="btn btn-outline" onclick="stepRoomPlanSection(-1)" ${index <= 0 ? 'disabled' : ''}>&lsaquo; Previous</button>
      <span>${index + 1} of ${sections.length}</span>
      <button type="button" class="btn btn-outline" onclick="stepRoomPlanSection(1)" ${index >= sections.length - 1 ? 'disabled' : ''}>Next &rsaquo;</button>
    </div>
  </div>`;
}

function activeTermSections() {
  const { activeTerm } = getActiveAcademicContext();
  return includedSectionsForTerm(activeTerm.id).sort((a, b) => a.code.localeCompare(b.code));
}

window.selectRoomPlanSection = function(code) {
  roomPlanSelection[getActiveAcademicContext().activeTerm.id] = code;
  renderRoomPlan();
};

window.stepRoomPlanSection = function(delta) {
  const sections = activeTermSections();
  const current = sections.findIndex(s => s.code === roomPlanSelection[getActiveAcademicContext().activeTerm.id]);
  const next = sections[Math.max(0, Math.min(sections.length - 1, current + delta))];
  if (next) selectRoomPlanSection(next.code);
};

function renderRoomPlan() {
  const box = document.getElementById('roomPlanList');
  if (!box) return;
  const { activeTerm } = getActiveAcademicContext();
  const level = termSchoolLevel(activeTerm.id);
  const canEdit = canManageData();
  const sections = activeTermSections();
  if (sections.length === 0) {
    box.innerHTML = '<p class="term-empty">No sections yet. Create them in Step 4 first.</p>';
    return;
  }
  const current = sections.find(s => s.code === roomPlanSelection[activeTerm.id]) || sections[0];
  roomPlanSelection[activeTerm.id] = current.code;
  const teacherLoads = new Map();
  const loadText = f => {
    if (!teacherLoads.has(f.name)) {
      teacherLoads.set(f.name, `${formatUnits(facultyLoadUnits(f.name) + concurrentLoadUnits(f.name, activeTerm.id))} of ${facultyMaxUnits(f)} units`);
    }
    return teacherLoads.get(f.name);
  };
  box.innerHTML = roomPlanPickerHtml(sections, current) + [current].map(sec => {
    const rooms = ROOMS.filter(r => r.cap >= sec.studentCount && (isRoomIncludedForTerm(r, activeTerm.id) || r.code === sec.homeRoom)).sort((a, b) => a.code.localeCompare(b.code));
    const sharing = code => sections.filter(o => o !== sec && o.homeRoom === code).map(o => o.code);
    const roomOptions = '<option value="">Automatic (the generator picks one room and reuses it)</option>' + rooms.map(r => {
      const others = sharing(r.code);
      const excludedTag = isRoomIncludedForTerm(r, activeTerm.id) ? '' : ' · excluded this term';
      return `<option value="${escapeHtml(r.code)}" ${r.code === sec.homeRoom ? 'selected' : ''}>${escapeHtml(r.code)} · ${escapeHtml(r.type)}, ${r.cap} seats${others.length ? ` · also ${others.join(', ')}` : ''}${excludedTag}</option>`;
    }).join('');
    const subjects = sectionSubjects(sec);
    const rows = subjects.map(subj => {
      const code = subj.code.toUpperCase();
      const teachers = FACULTY.filter(f => isFacultyQualified(f, subj.code) && facultyTeachesLevel(f, level) && (isFacultyIncludedForTerm(f, activeTerm.id) || (sec.subjectTeachers?.[code] || '').toLowerCase() === (f.email || '').toLowerCase())).sort((a, b) => a.name.localeCompare(b.name));
      const chosen = sectionChosenTeacher(sec, code);
      const stale = chosen && !teachers.includes(chosen);
      const options = '<option value="">Automatic</option>' + teachers.map(f => {
        const excludedTag = isFacultyIncludedForTerm(f, activeTerm.id) ? '' : ' · excluded this term';
        return `<option value="${escapeHtml(f.email)}" ${chosen === f ? 'selected' : ''}>${escapeHtml(f.name)} · ${loadText(f)}${excludedTag}</option>`;
      }).join('')
        + (stale ? `<option value="${escapeHtml(chosen.email)}" selected>${escapeHtml(chosen.name)} (no longer qualified)</option>` : '');
      return `<tr>
        <td><strong>${escapeHtml(subj.code)}</strong> ${escapeHtml(subj.name)}</td>
        <td>${subj.units} units · ${subjectHoursText(subj)}</td>
        <td><select class="room-plan-select" aria-label="Teacher for ${escapeHtml(subj.code)}, ${escapeHtml(sec.code)}" ${canEdit ? '' : 'disabled'}
          onchange="setSectionTeacher(${sec.id}, ${jsArg(code)}, this.value)">${options}</select>
          ${teachers.length === 0 ? '<div class="room-plan-warning">No qualified teacher for this level. Give someone the FCC certificate for its area.</div>' : ''}
          ${stale ? '<div class="room-plan-warning">This teacher can no longer teach it. Choose another or Automatic.</div>' : ''}</td>
      </tr>`;
    }).join('');
    return `<div class="room-plan-card">
      <div class="room-plan-head">
        <div><div class="room-plan-title">${escapeHtml(sec.code)} <span>${escapeHtml(sec.name)}</span></div>
          <div class="room-plan-meta">${escapeHtml(sec.program)} ${yearLevelLabel(sec.year)} · ${sec.studentCount} students · ${escapeHtml(sec.shift || 'AM')} shift${sectionAdviserName(sec) ? ` · Adviser: ${escapeHtml(sectionAdviserName(sec))}` : ''}</div></div>
        <label class="room-plan-room">Room
          <select class="room-plan-select" ${canEdit ? '' : 'disabled'} onchange="setSectionRoom(${sec.id}, this.value)">${roomOptions}</select></label>
      </div>
      ${subjects.length ? `<table class="lifecycle-table room-plan-table"><thead><tr><th>Subject</th><th>Units and hours</th><th>Teacher</th></tr></thead><tbody>${rows}</tbody></table>`
        : '<p class="room-plan-warning">No subjects for this section yet. Add them in Step 3.</p>'}
    </div>`;
  }).join('');
}

function saveSectionPlan(sec) {
  postScheduleAction({ action: 'save_section_plan', section_id: sec.id, home_room: sec.homeRoom || '', subject_teachers: sec.subjectTeachers || {} });
  renderRoomPlan();
  updateScheduleStats();
}
window.setSectionRoom = function(id, roomCode) {
  const sec = ACADEMIC_SECTIONS.find(s => s.id === id);
  if (!sec || !canManageData()) return;
  const room = ROOMS.find(r => r.code === roomCode);
  if (room && room.cap < sec.studentCount) {
    alert(`${room.code} seats ${room.cap}, but ${sec.code} has ${sec.studentCount} students. Pick a bigger room.`);
    renderRoomPlan();
    return;
  }
  sec.homeRoom = roomCode;
  saveSectionPlan(sec);
};
window.setSectionTeacher = function(id, subjectCode, email) {
  const sec = ACADEMIC_SECTIONS.find(s => s.id === id);
  if (!sec || !canManageData()) return;
  const plan = { ...(sec.subjectTeachers || {}) };
  if (email) plan[subjectCode] = email;
  else delete plan[subjectCode];
  sec.subjectTeachers = plan;
  saveSectionPlan(sec);
};

async function saveTermExcludedRooms(term, nextExcludedIds) {
  const prev = [...(term.excludedRooms || [])];
  const clean = [...new Set(nextExcludedIds.map(Number).filter(n => n > 0))].sort((a, b) => a - b);
  term.excludedRooms = clean;
  renderResourceValidation();
  if (ACTIVE_SCHEDULE_STEP === 5) renderRoomPlan();
  const res = await postScheduleAction({ action: 'save_term_excluded_rooms', term_id: term.id, excluded_room_ids: clean });
  if (!res || !res.ok) {
    term.excludedRooms = prev;
    renderResourceValidation();
    if (ACTIVE_SCHEDULE_STEP === 5) renderRoomPlan();
    return false;
  }
  return true;
}

window.toggleTermRoomIncluded = async function(roomId, included) {
  if (!canManageData()) return;
  const { activeTerm } = getActiveAcademicContext();
  if (!activeTerm) return;
  const room = ROOMS.find(r => Number(r.dbId) === Number(roomId));
  if (!room) return;
  const termClasses = activeTermClasses().filter(c => c.room === room.code);
  if (!included) {
    const lockedCount = termClasses.filter(c => c.locked).length;
    if (lockedCount > 0) {
      alert(`${room.code} has ${lockedCount} locked class${lockedCount === 1 ? '' : 'es'} in ${activeTerm.termName}. Unlock or move them before unchecking this room.`, 'warning');
      renderResourceValidation();
      return;
    }
  }
  const excluded = termExcludedRoomIds(activeTerm.id);
  if (included) excluded.delete(Number(room.dbId));
  else excluded.add(Number(room.dbId));
  const ok = await saveTermExcludedRooms(activeTerm, [...excluded]);
  if (ok && !included && termClasses.length > 0) {
    alert(`${room.code} unchecked for ${activeTerm.termName}. Click Generate Schedule to move its ${termClasses.length} unlocked class${termClasses.length === 1 ? '' : 'es'} into included rooms.`, 'info');
  }
};

window.setAllTermRoomsIncluded = async function(includeAll) {
  if (!canManageData()) return;
  const { activeTerm } = getActiveAcademicContext();
  if (!activeTerm) return;
  if (includeAll) {
    if (await saveTermExcludedRooms(activeTerm, [])) {
      alert(`All ${ROOMS.length} campus rooms are now included for ${activeTerm.termName}.`, 'success');
    }
  }
};

window.excludeUnusedTermRooms = async function() {
  if (!canManageData()) return;
  const { activeTerm } = getActiveAcademicContext();
  if (!activeTerm) return;
  const usedCodes = new Set(activeTermClasses().map(c => c.room));
  if (!usedCodes.size) {
    alert('No classes are scheduled yet for this term, so every room is currently unused.', 'warning');
    return;
  }
  const toExclude = ROOMS.filter(r => !usedCodes.has(r.code)).map(r => Number(r.dbId));
  const ok = await saveTermExcludedRooms(activeTerm, toExclude);
  if (ok) {
    alert(toExclude.length
      ? `Unchecked ${toExclude.length} unused room${toExclude.length === 1 ? '' : 's'} for ${activeTerm.termName} (${ROOMS.length - toExclude.length} kept active).`
      : `Every room is currently in use for ${activeTerm.termName}.`, 'success');
  }
};

async function saveTermExcludedFaculty(term, nextExcludedIds) {
  const prev = [...(term.excludedFaculty || [])];
  const clean = [...new Set(nextExcludedIds.map(Number).filter(n => n > 0))].sort((a, b) => a - b);
  term.excludedFaculty = clean;
  renderResourceValidation();
  if (ACTIVE_SCHEDULE_STEP === 5) renderRoomPlan();
  if (ACTIVE_SCHEDULE_STEP === 3 && typeof renderSubjectOfferingTable === 'function') renderSubjectOfferingTable();
  const res = await postScheduleAction({ action: 'save_term_excluded_faculty', term_id: term.id, excluded_faculty_ids: clean });
  if (!res || !res.ok) {
    term.excludedFaculty = prev;
    renderResourceValidation();
    if (ACTIVE_SCHEDULE_STEP === 5) renderRoomPlan();
    return false;
  }
  return true;
}

window.toggleTermFacultyIncluded = async function(userId, included) {
  if (!canManageData()) return;
  const { activeTerm } = getActiveAcademicContext();
  if (!activeTerm) return;
  const fac = FACULTY.find(f => Number(f.dbId) === Number(userId));
  if (!fac) return;
  const termClasses = activeTermClasses().filter(c => c.instructor === fac.name);
  if (!included) {
    const lockedCount = termClasses.filter(c => c.locked).length;
    if (lockedCount > 0) {
      alert(`${fac.name} has ${lockedCount} locked class${lockedCount === 1 ? '' : 'es'} in ${activeTerm.termName}. Unlock or reassign them before unchecking this teacher.`, 'warning');
      renderResourceValidation();
      return;
    }
  }
  const excluded = termExcludedFacultyIds(activeTerm.id);
  if (included) excluded.delete(Number(fac.dbId));
  else excluded.add(Number(fac.dbId));
  const ok = await saveTermExcludedFaculty(activeTerm, [...excluded]);
  if (ok && !included && termClasses.length > 0) {
    alert(`${fac.name} unchecked for ${activeTerm.termName}. Click Generate Schedule to reassign their ${termClasses.length} unlocked class${termClasses.length === 1 ? '' : 'es'}.`, 'info');
  }
};

window.setAllTermFacultyIncluded = async function(includeAll) {
  if (!canManageData()) return;
  const { activeTerm } = getActiveAcademicContext();
  if (!activeTerm) return;
  if (includeAll) {
    if (await saveTermExcludedFaculty(activeTerm, [])) {
      const level = termSchoolLevel(activeTerm.id);
      const count = FACULTY.filter(f => facultyTeachesLevel(f, level)).length;
      alert(`All ${count} teachers for this level are now included for ${activeTerm.termName}.`, 'success');
    }
  }
};

window.excludeUnusedTermFaculty = async function() {
  if (!canManageData()) return;
  const { activeTerm } = getActiveAcademicContext();
  if (!activeTerm) return;
  const usedNames = new Set(activeTermClasses().map(c => c.instructor));
  if (!usedNames.size) {
    alert('No classes are scheduled yet for this term, so every teacher is currently unused.', 'warning');
    return;
  }
  const level = termSchoolLevel(activeTerm.id);
  const levelFaculty = FACULTY.filter(f => facultyTeachesLevel(f, level));
  const toExclude = levelFaculty.filter(f => !usedNames.has(f.name) && Number(f.dbId) > 0).map(f => Number(f.dbId));
  const ok = await saveTermExcludedFaculty(activeTerm, toExclude);
  if (ok) {
    alert(toExclude.length
      ? `Unchecked ${toExclude.length} unused teacher${toExclude.length === 1 ? '' : 's'} for ${activeTerm.termName} (${levelFaculty.length - toExclude.length} kept active).`
      : `Every teacher for this level currently has classes in ${activeTerm.termName}.`, 'success');
  }
};

function evaluateResourceReadiness() {
  const { activeSy, activeTerm } = getActiveAcademicContext();
  const termLevel = termSchoolLevel(activeTerm.id);
  const activeRooms = includedRoomsForTerm(activeTerm.id);
  const lecRooms = activeRooms.filter(r => r.type === 'Lecture');
  const labRooms = activeRooms.filter(r => r.type === 'CompLab');
  const specialRooms = activeRooms.filter(r => ['Special','Kitchen','Bar'].includes(r.type));
  const barRooms = activeRooms.filter(isBarLab);
  const kitchenRooms = activeRooms.filter(r => isLabRoomFor(r, KITCHEN_PROGRAMS[0], null, activeRooms));
  const tourismRooms = activeRooms.filter(r => isTourismLab(r));

  const includedSubjects = CURRICULUM_SUBJECTS.filter(s => s.isIncluded && s.termId === activeTerm.id);
  const labs = { Bar: [], Kitchen: [], Tourism: [], CompLab: [] };
  for (const subject of includedSubjects) {
    if (subjectPartMinutes(subject).lab > 0) labs[labKindFor(subject.program, subject)].push(subject);
  }
  const { Kitchen: culinarySubjects, Tourism: tourismSubjects, CompLab: compLabSubjects } = labs;

  const levelFaculty = FACULTY.filter(f => facultyTeachesLevel(f, termLevel));
  const eligibleFaculty = includedFacultyForTerm(activeTerm.id, termLevel);
  const totalMaxLoad = Math.round(eligibleFaculty.reduce((sum, f) => sum + Math.max(0, facultyMaxUnits(f) - concurrentLoadUnits(f.name, activeTerm.id)), 0) * 10) / 10;
  const totalRequiredUnits = includedSectionsForTerm(activeTerm.id)
    .reduce((sum, sec) => sum + includedSubjects.filter(s => s.program === sec.program && Number(s.year) === Number(sec.year))
      .reduce((units, s) => units + subjectLoadUnits(s, activeTerm.id), 0), 0);

  function checkSubjectHasQualifiedFaculty(subj) {
    return includedFacultyForTerm(activeTerm.id, termSchoolLevel(subj.termId)).some(f => isFacultyQualified(f, subj.code));
  }

  const unqualifiedSubjects = includedSubjects.filter(s => !checkSubjectHasQualifiedFaculty(s));
  const overloadedTeachers = levelFaculty.filter(f => facultyLoadUnits(f.name) + concurrentLoadUnits(f.name, activeTerm.id) > facultyMaxUnits(f) + 0.001);

  const checks = [];
  const criticalReasons = [];

  if (activeRooms.length === 0) {
    checks.push({
      status: 'critical',
      title: 'No Classrooms Included',
      desc: ROOMS.length ? 'All campus classrooms are unchecked for this term. Check at least one room to proceed.' : 'Zero active rooms configured in the campus directory. Add classrooms before proceeding.'
    });
    criticalReasons.push(ROOMS.length ? 'All rooms are unchecked for this term.' : 'No classrooms configured in the campus inventory.');
  } else if (lecRooms.length < 5) {
    checks.push({
      status: 'warning',
      title: 'Low Lecture Room Availability',
      desc: `Only ${lecRooms.length} lecture room(s) included for this term. May constrain simultaneous class scheduling.`
    });
  } else {
    const excludedCount = ROOMS.length - activeRooms.length;
    checks.push({
      status: 'pass',
      title: 'Classroom Physical Capacity Check Passed',
      desc: `${activeRooms.length} of ${ROOMS.length} classrooms included (${lecRooms.length} lecture halls, ${labRooms.length} computer labs, ${specialRooms.length} specialized facilities${excludedCount ? ` · ${excludedCount} excluded` : ''}).`
    });
  }

  let labIssues = 0;
  if (labs.Bar.length && !barRooms.length) {
    labIssues++;
    const desc = 'HOSP 1012 requires a Bar & Dining Lab for 3 hours per section each week.';
    checks.push({status:'critical', title:'Missing Bar & Dining Lab', desc});
    criticalReasons.push(desc);
  }
  if ((compLabSubjects.length > 0 || (tourismSubjects.length > 0 && tourismRooms.length === 0)) && labRooms.length === 0) {
    labIssues++;
    const neededCount = compLabSubjects.length + (tourismRooms.length === 0 ? tourismSubjects.length : 0);
    checks.push({
      status: 'critical',
      title: 'Missing Room Type: Computer Laboratories',
      desc: `Curriculum requires computer lab rooms for ${neededCount} practical course(s), but NO computer labs exist in the room directory!`
    });
    criticalReasons.push(`Missing Computer Labs for ${neededCount} practical courses.`);
  }
  if (culinarySubjects.length > 0 && kitchenRooms.length === 0) {
    labIssues++;
    checks.push({
      status: 'critical',
      title: 'Missing Room Type: Commercial Kitchen Lab',
      desc: `HRS and HTCUA subjects need the culinary kitchen lab for ${culinarySubjects.length} course(s), but NO kitchen lab is registered!`
    });
    criticalReasons.push(`Missing Commercial Kitchen Lab for ${culinarySubjects.length} culinary courses.`);
  }
  if (tourismSubjects.length > 0 && tourismRooms.length === 0 && labRooms.length > 0) {
    labIssues++;
    checks.push({
      status: 'warning',
      title: 'No Tourism Lab: Computer Labs Used',
      desc: `No Tourism Lab is registered, so the lab hours of ${tourismSubjects.length} BSTM or HTTO course(s) are held in the computer labs.`
    });
  }
  if (labIssues === 0) {
    checks.push({
      status: 'pass',
      title: 'Computer & Specialized Laboratories Ready',
      desc: `${labRooms.length} computer, ${kitchenRooms.length} kitchen, ${barRooms.length} bar & dining and ${tourismRooms.length} tourism labs available.`
    });
  }

  if (eligibleFaculty.length === 0) {
    checks.push({
      status: 'critical',
      title: 'No Teaching Faculty Included',
      desc: levelFaculty.length ? 'All teachers for this level are unchecked for this term. Check at least one teacher to proceed.' : 'No teachers found for this level. Add them in Faculty Profiles.'
    });
    criticalReasons.push(levelFaculty.length ? 'All teachers are unchecked for this term.' : 'No teachers in Faculty Profiles.');
  } else if (unqualifiedSubjects.length > 0) {
    const uniqueUnqualifiedCodes = [...new Set(unqualifiedSubjects.map(s => s.code))];
    checks.push({
      status: 'critical',
      title: 'Subjects with No Qualified Faculty',
      desc: `No faculty member has an FCC certificate covering these ${uniqueUnqualifiedCodes.length} subject(s): ${uniqueUnqualifiedCodes.join(', ')}.`
    });
    criticalReasons.push(`Not enough teachers: ${uniqueUnqualifiedCodes.length} course(s) lack qualified faculty (${uniqueUnqualifiedCodes.join(', ')}).`);
  } else if (totalMaxLoad < totalRequiredUnits) {
    checks.push({
      status: 'critical',
      title: 'Insufficient Total Teaching Capacity',
      desc: `Teachers can take up to ${totalMaxLoad} units in total, but this term's sections need ${totalRequiredUnits} units. Please assign more teachers.`
    });
    criticalReasons.push(`Insufficient faculty capacity: ${totalRequiredUnits} units needed vs ${totalMaxLoad} units total max faculty capacity.`);
  } else if (overloadedTeachers.length > 0) {
    checks.push({
      status: 'warning',
      title: 'Faculty Max Load Warning',
      desc: `${overloadedTeachers.length} teacher(s) over their maximum load: ${overloadedTeachers.map(f => f.name).join(', ')}.`
    });
  } else {
    const excludedFacCount = levelFaculty.length - eligibleFaculty.length;
    checks.push({
      status: 'pass',
      title: 'Faculty Qualifications & Workload Readiness',
      desc: `${eligibleFaculty.length} of ${levelFaculty.length} teachers included${excludedFacCount ? ` (${excludedFacCount} excluded)` : ''}, covering all offered subjects with balanced loads.`
    });
  }

  if (includedSubjects.length === 0) {
    checks.push({
      status: 'critical',
      title: 'No Subjects Included for Term',
      desc: 'Zero curriculum subjects are marked included for this semester. Please include subjects in Step 3.'
    });
    criticalReasons.push('No curriculum subjects marked as included for this term.');
  } else if (includedSubjects.length < 5) {
    checks.push({
      status: 'warning',
      title: 'Low Curriculum Count',
      desc: `Only ${includedSubjects.length} subjects are currently included for this semester. Review Step 3.`
    });
  } else {
    checks.push({
      status: 'pass',
      title: 'Semester Curriculum Offerings Validated',
      desc: `${includedSubjects.length} subjects included for scheduling across all academic programs in ${activeTerm.termName} (${activeSy.yearCode}).`
    });
  }

  const hasCritical = checks.some(c => c.status === 'critical');
  const hasWarning = checks.some(c => c.status === 'warning');

  return {
    hasCritical,
    hasWarning,
    checks,
    criticalReasons,
    unqualifiedSubjects,
    lecRoomsCount: lecRooms.length,
    labRoomsCount: labRooms.length + specialRooms.length,
    totalMaxLoad,
    totalRequiredUnits
  };
}

function renderResourceValidation() {
  const roomTbody = document.getElementById('valRoomTableBody');
  const facTbody = document.getElementById('valFacultyTableBody');
  const checkContainer = document.getElementById('readinessChecklistContainer');
  const badgeContainer = document.getElementById('readinessStatusBadge');
  const btnStep5 = document.getElementById('btnProceedFromValidate');

  const readiness = evaluateResourceReadiness();

  const elLec = document.getElementById('valLecRoomsCount');
  if (elLec) elLec.textContent = `${readiness.lecRoomsCount} Lecture Room${readiness.lecRoomsCount === 1 ? '' : 's'}`;

  const elLab = document.getElementById('valLabRoomsCount');
  if (elLab) elLab.textContent = `${readiness.labRoomsCount} Labs`;

  const { activeTerm } = getActiveAcademicContext();
  const termLevel = termSchoolLevel(activeTerm.id);
  const levelFaculty = FACULTY.filter(f => facultyTeachesLevel(f, termLevel));
  const activeFaculty = includedFacultyForTerm(activeTerm.id, termLevel);
  const excludedFacIds = termExcludedFacultyIds(activeTerm.id);
  const totalCurrentLoad = levelFaculty.reduce((sum, f) => sum + facultyLoadUnits(f.name), 0);
  const elFac = document.getElementById('valFacultyCapacity');
  if (elFac) elFac.textContent = `${readiness.totalMaxLoad} Units Max (${formatUnits(totalCurrentLoad)} Assigned)`;

  const activeRooms = includedRoomsForTerm(activeTerm.id);
  const excludedIds = termExcludedRoomIds(activeTerm.id);
  const canEdit = canManageData();

  const countLabel = document.getElementById('valRoomsSelectedCount');
  if (countLabel) countLabel.textContent = `(${activeRooms.length}/${ROOMS.length} used)`;
  const bulkActions = document.getElementById('valRoomsBulkActions');
  if (bulkActions) bulkActions.style.display = canEdit ? 'inline-flex' : 'none';

  const facCountLabel = document.getElementById('valFacultySelectedCount');
  if (facCountLabel) facCountLabel.textContent = `(${activeFaculty.length}/${levelFaculty.length} used)`;
  const facBulkActions = document.getElementById('valFacultyBulkActions');
  if (facBulkActions) facBulkActions.style.display = canEdit ? 'inline-flex' : 'none';

  const lectureCaps = activeRooms.filter(r => r.type === 'Lecture').map(r => r.cap);
  const elLecDetail = document.getElementById('valLecRoomsDetail');
  if (elLecDetail) {
    const low = Math.min(...lectureCaps), high = Math.max(...lectureCaps);
    elLecDetail.textContent = lectureCaps.length ? `Capacity: ${low === high ? low : `${low}-${high}`} students/room` : 'No lecture rooms included';
  }
  const elLabDetail = document.getElementById('valLabRoomsDetail');
  if (elLabDetail) {
    const kitchen = activeRooms.filter(r => isLabRoomFor(r, 'HRS', null, activeRooms)).length;
    const bar = activeRooms.filter(isBarLab).length;
    const tourism = activeRooms.filter(r => r.type !== 'Lecture' && /tourism/i.test(r.code)).length;
    const otherSpecial = activeRooms.filter(r => r.type === 'Special' && !isBarLab(r) && !/kitchen|tourism/i.test(r.code)).length;
    const parts = [[activeRooms.filter(r => r.type === 'CompLab').length, 'CompLab', 'CompLabs'], [kitchen, 'Kitchen', 'Kitchens'], [bar, 'Bar & Dining Lab', 'Bar & Dining Labs'], [tourism, 'Tourism', 'Tourism'], [otherSpecial, 'Other Lab', 'Other Labs']]
      .filter(([n]) => n > 0).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
    elLabDetail.textContent = parts.length ? parts.join(' • ') : 'No labs included';
  }
  const elFacDetail = document.getElementById('valFacultyDetail');
  if (elFacDetail) {
    const excludedCount = levelFaculty.length - activeFaculty.length;
    elFacDetail.textContent = `${activeFaculty.length} of ${levelFaculty.length} Teaching Faculty Included${excludedCount ? ` · ${excludedCount} excluded` : ''}`;
  }

  if (roomTbody && typeof ROOMS !== 'undefined') {
    const termClasses = activeTermClasses();
    const roomClassCount = new Map();
    termClasses.forEach(c => roomClassCount.set(c.room, (roomClassCount.get(c.room) || 0) + 1));
    roomTbody.innerHTML = ROOMS.map(r => {
      const included = !excludedIds.has(Number(r.dbId));
      const booked = roomClassCount.get(r.code) || 0;
      const statusHtml = included
        ? `<span style="color:#10B981; font-weight:700;">Ready (${escapeHtml(r.floor || '1F')})</span>`
        : `<span style="color:#94A3B8; font-weight:700;">Excluded${booked ? ` (${booked} booked)` : ''}</span>`;
      return `
      <tr style="${included ? '' : 'opacity:0.58;'}">
        <td style="text-align:center;">
          <input type="checkbox" ${included ? 'checked' : ''} ${canEdit ? '' : 'disabled'}
            aria-label="Use ${escapeHtml(r.code)} in ${escapeHtml(activeTerm.termName)}"
            onchange="toggleTermRoomIncluded(${Number(r.dbId)}, this.checked)"
            style="width:16px; height:16px; cursor:${canEdit ? 'pointer' : 'default'};" />
        </td>
        <td style="font-weight:700; color:var(--accent-primary);">${escapeHtml(r.code)}</td>
        <td><span class="badge" style="font-size:0.857rem;">${escapeHtml(r.type)}</span></td>
        <td>${r.cap} seats</td>
        <td>${statusHtml}</td>
      </tr>
    `;
    }).join('');
  }

  if (facTbody && typeof FACULTY !== 'undefined') {
    const termClasses = activeTermClasses();
    const facClassCount = new Map();
    termClasses.forEach(c => facClassCount.set(c.instructor, (facClassCount.get(c.instructor) || 0) + 1));
    facTbody.innerHTML = levelFaculty.map(f => {
      const included = !excludedFacIds.has(Number(f.dbId));
      const booked = facClassCount.get(f.name) || 0;
      const units = facultyLoadUnits(f.name) + concurrentLoadUnits(f.name, activeTerm.id);
      const isOverloaded = units > facultyMaxUnits(f) + 0.001;
      const isUnder = included && units < facultyMinUnits(f);
      const loadCell = !included
        ? `<span style="color:#94A3B8; font-weight:700;">Excluded${booked ? ` (${formatUnits(units)}u)` : ''}</span>`
        : `${formatUnits(units)} units`;
      return `
        <tr style="${included ? '' : 'opacity:0.58;'}">
          <td style="text-align:center;">
            <input type="checkbox" ${included ? 'checked' : ''} ${canEdit ? '' : 'disabled'}
              aria-label="Use ${escapeHtml(f.name)} in ${escapeHtml(activeTerm.termName)}"
              onchange="toggleTermFacultyIncluded(${Number(f.dbId)}, this.checked)"
              style="width:16px; height:16px; cursor:${canEdit ? 'pointer' : 'default'};" />
          </td>
          <td style="font-weight:700; color:var(--text-primary);">${escapeHtml(f.name)}</td>
          <td><span class="badge" style="font-size:0.857rem;">${escapeHtml(f.dept || '—')}</span></td>
          <td style="${isOverloaded ? 'color:#DC2626; font-weight:800;' : isUnder ? 'color:#B45309; font-weight:700;' : ''}">${loadCell}</td>
          <td>${facultyMinUnits(f)}–${facultyMaxUnits(f)} units</td>
        </tr>
      `;
    }).join('');
  }

  if (checkContainer) {
    checkContainer.innerHTML = readiness.checks.map(c => `
      <div class="readiness-item">
        <div class="readiness-icon ${c.status}">
          ${c.status === 'pass' ? '&check;' : (c.status === 'warning' ? '!' : '&times;')}
        </div>
        <div>
          <div style="font-weight:700; font-size:0.893rem; color:${c.status === 'critical' ? '#991B1B' : (c.status === 'warning' ? '#92400E' : '#065F46')};">
            ${escapeHtml(c.title)}
          </div>
          <div style="font-size:0.857rem; color:var(--text-secondary); margin-top:1px;">
            ${escapeHtml(c.desc)}
          </div>
        </div>
      </div>
    `).join('');
  }

  if (badgeContainer) {
    if (readiness.hasCritical) {
      badgeContainer.innerHTML = `<span class="badge" style="background:#FEE2E2; color:#991B1B; font-size:0.857rem; font-weight:800;">&times; Critical Resource Error</span>`;
    } else if (readiness.hasWarning) {
      badgeContainer.innerHTML = `<span class="badge" style="background:#FEF3C7; color:#92400E; font-size:0.857rem; font-weight:800;">&#9888; Ready with Warnings</span>`;
    } else {
      badgeContainer.innerHTML = `<span class="badge" style="background:#DEF7EC; color:#03543F; font-size:0.857rem; font-weight:800;">&check; Ready to Schedule</span>`;
    }
  }

  if (btnStep5) {
    btnStep5.disabled = readiness.hasCritical;
    btnStep5.style.opacity = readiness.hasCritical ? '0.5' : '1';
    btnStep5.style.cursor = readiness.hasCritical ? 'not-allowed' : 'pointer';
    btnStep5.title = readiness.hasCritical ? 'Blocked: Resolve critical teacher and room shortages to proceed.' : '';
    btnStep5.onclick = function() {
      if (readiness.hasCritical) {
        alert('Cannot go to Step 7 (Timetable) yet:\n\nPlease resolve the critical teacher/room shortages listed in the readiness checklist above.');
      } else {
        goToScheduleStep(7);
      }
    };
  }

  updateStepLocks();
}
