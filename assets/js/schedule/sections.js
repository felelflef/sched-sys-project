function filteredTermSections() {
  const { activeSy, activeTerm } = getActiveAcademicContext();
  const termSections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id);
  const selection = (id, key, label) => {
    const input = document.getElementById(id);
    if (!input) return '';
    const values = [...new Set(termSections.map(sec => String(sec[key])))].sort(recordCollator.compare);
    const current = input.value;
    if (input.dataset.values !== JSON.stringify(values)) {
      input.dataset.values = JSON.stringify(values);
      input.replaceChildren(input.options[0], ...values.map(v => new Option(label(v), v)));
      if (values.includes(current)) input.value = current;
    }
    return input.value;
  };
  const program = selection('sectionProgram', 'program', String);
  const year = selection('sectionYear', 'year', yearLevelLabel);
  const shift = document.getElementById('sectionShift')?.value;
  const matches = builderSearchMatcher('academicSectionSearch');
  const status = document.getElementById('sectionStatus')?.value || 'all';
  const candidates = termSections.filter(sec => (!program || sec.program === program) &&
    (!year || String(sec.year) === year) && (!shift || (sec.shift || 'AM') === shift) && (!matches || matches(
    sec.code, sec.name, sec.program, sec.shift || 'AM', sec.homeRoom || 'Automatic', sectionAdviserName(sec)
  )));
  const reviews = new Map(candidates.map(sec => [sec, sectionReview(sec)]));
  const visible = candidates.filter(sec => {
    if (status === 'all') return true;
    if (status === 'Included') return isSectionIncluded(sec);
    if (status === 'Excluded') return !isSectionIncluded(sec);
    if (status === 'attention') return isSectionIncluded(sec) && reviews.get(sec).state !== 'Complete';
    return reviews.get(sec).state === status;
  });
  return { activeSy, activeTerm, termSections, visible, reviews };
}

function renderSectionsTable() {
  const tbody = document.getElementById('sectionsTableBody');
  if (!tbody) return;

  const { activeSy, activeTerm, termSections, visible, reviews } = filteredTermSections();
  const canEdit = canManageData();
  const searching = !!document.getElementById('academicSectionSearch')?.value.trim();
  for (const action of ['Include', 'Exclude']) {
    const button = document.getElementById(action.toLowerCase() + 'ListedSections');
    if (!button) continue;
    button.disabled = !canEdit || !visible.length;
    button.textContent = searching || visible.length !== termSections.length
      ? `${action} ${visible.length} ${visible.length === 1 ? 'Match' : 'Matches'}`
      : action + ' All';
  }
  const includedCount = termSections.filter(isSectionIncluded).length;
  const count = document.getElementById('sectionSearchCount');
  if (count) {
    const exclNote = includedCount < termSections.length ? ` (${includedCount} included, ${termSections.length - includedCount} excluded)` : '';
    count.textContent = `Showing ${visible.length} of ${termSections.length} ${termSections.length === 1 ? 'section' : 'sections'}${exclNote}`;
  }

  if (termSections.length === 0) {
    tbody.innerHTML = `<tr><td colspan="14" style="text-align:center; padding:28px 16px; color:var(--text-secondary);"><div style="font-size:1.071rem; font-weight:700; color:var(--text-primary); margin-bottom:6px;">No sections created for ${escapeHtml(activeTerm.termName)} (${escapeHtml(activeSy.yearCode)})</div><div>Click <strong>"+ Add Section"</strong> to create sections for this term.</div></td></tr>`;
    return;
  }

  if (!visible.length) {
    tbody.innerHTML = '<tr><td colspan="14" style="text-align:center; padding:24px; color:var(--text-secondary);">No matching sections. Clear the filters or try a different code.</td></tr>';
    return;
  }

  tbody.innerHTML = visible.map(sec => {
    const review = reviews.get(sec);
    const included = isSectionIncluded(sec);
    const attachedCount = CURRICULUM_SUBJECTS.filter(s => s.isIncluded && s.program === sec.program && s.year === sec.year && s.termId === activeTerm.id).length;

    return `
      <tr style="${!included ? 'opacity:0.55; background:#FAFAFA;' : ''}">
        <td style="text-align:center;">
          <input type="checkbox" ${included ? 'checked' : ''} ${canEdit ? '' : 'disabled'} onchange="toggleSectionInclusion(${sec.id}, this.checked)" aria-label="Include section ${escapeHtml(sec.code)} in scheduling" style="width:16px; height:16px; cursor:pointer;" />
        </td>
        <td style="font-weight:800; color:var(--accent-primary); font-size:0.964rem;">${escapeHtml(sec.code)}</td>
        <td style="font-weight:700; color:var(--text-primary);">${escapeHtml(sec.name)}</td>
        <td><span class="badge" style="background:#F3F4F6; color:#374151; font-size:0.857rem;">${escapeHtml(sec.program)}</span>${isRetiredProgram(sec.program) ? '<span class="badge" style="background:#FEE2E2; color:#B91C1C; font-size:0.857rem; margin-left:4px;" title="STI no longer offers this program. Move or delete this section.">No longer offered</span>' : ''}</td>
        <td>${yearLevelLabel(sec.year)}</td>
        <td><span class="badge" style="${sec.shift === 'PM' ? 'background:#FEF3C7; color:#92400E;' : (sec.shift === 'MIDSHIFT' ? 'background:#EDE9FE; color:#5B21B6;' : 'background:#E0F2FE; color:#0369A1;')} font-size:0.857rem; font-weight:700;">${escapeHtml(sec.shift || 'AM')}</span></td>
        <td>${sec.homeRoom ? `<span class="badge" style="background:#ECFDF5; color:#065F46; font-size:0.857rem; font-weight:700;">${escapeHtml(sec.homeRoom)}</span>` : '<span style="font-size:0.857rem; color:var(--text-secondary);">Automatic</span>'}</td>
        <td>${sectionAdviserName(sec) ? escapeHtml(sectionAdviserName(sec)) : '<span style="font-size:0.857rem; color:var(--text-secondary);">None yet</span>'}</td>
        <td><strong>${sec.studentCount}</strong> students</td>
        <td>${sectionSubjectsHtml(sec, attachedCount)}</td>
        <td data-sort="${review.scheduled}">${formatUnits(review.scheduled/60)}/${formatUnits(review.required/60)}</td>
        <td data-sort="${review.missing}">${included ? formatUnits(review.missing/60) : '—'}</td>
        <td>${included
          ? `<button type="button" class="review-link" data-state="${review.state}" onclick="reviewSection(${jsArg(sec.code)})">${review.state} ›</button>${review.notes.length ? '<details><summary>Details</summary>' + review.notes.map(escapeHtml).join('<br>') + '</details>' : ''}`
          : '<span class="badge" style="background:#F3F4F6; color:#6B7280; font-size:0.857rem; font-weight:700;">Excluded</span>'}</td>
        <td style="text-align:right;">
          <div style="display:inline-flex; gap:6px;">
            <button class="btn btn-outline btn-sm" onclick="openEditSectionModal(${sec.id})">Edit</button>
            <button class="btn btn-danger btn-sm" onclick="deleteSectionItem(${sec.id})">Delete</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

async function toggleSectionInclusion(id, isIncluded) {
  if (!canManageData()) return;
  const sec = ACADEMIC_SECTIONS.find(s => s.id === id);
  if (!sec) return;
  const term = SCHOOL_TERMS.find(t => t.id === sec.termId);
  if (!term) return;
  const scheduled = isIncluded ? [] : MASTER_SCHEDULE_DATA.filter(c => c.termId === sec.termId && (c.section || '').toUpperCase() === sec.code.toUpperCase());
  const locked = scheduled.filter(c => c.locked);
  if (locked.length > 0) {
    alert(`${sec.code} has ${locked.length} locked class${locked.length === 1 ? '' : 'es'}. Unlock or move them before excluding this section.`, 'warning');
    renderSectionsTable();
    return;
  }
  if (scheduled.length > 0 && !(await askConfirm(`${sec.code} has ${scheduled.length} scheduled class${scheduled.length === 1 ? '' : 'es'}. Excluding it also takes ${scheduled.length === 1 ? 'that class' : 'those classes'} off the schedule.`, { title: `Exclude ${sec.code}?`, confirmLabel: 'Exclude and Unschedule', danger: true }))) {
    renderSectionsTable();
    return;
  }
  if (typeof flushScheduleSave === 'function') await flushScheduleSave();
  const res = await postScheduleAction({
    action: 'toggle_section_included',
    section_id: id,
    is_included: isIncluded,
    expected_version: term.scheduleVersion
  });
  if (res && res.ok) {
    if (typeof loadServerState === 'function') await loadServerState();
    return;
  }
  renderSectionsTable();
}

async function toggleAllSectionInclusion(status) {
  if (!canManageData()) return;
  const { visible } = filteredTermSections();
  const targets = visible.filter(s => isSectionIncluded(s) !== status);
  if (!targets.length) return;
  const targetKeys = new Set(targets.map(s => `${s.termId}|${s.code.toUpperCase()}`));
  const scheduled = status ? [] : MASTER_SCHEDULE_DATA.filter(c => targetKeys.has(`${c.termId}|${(c.section || '').toUpperCase()}`));
  const locked = scheduled.filter(c => c.locked);
  if (locked.length > 0) {
    const codes = [...new Set(locked.map(c => c.section))].slice(0, 5).join(', ');
    alert(`Cannot exclude sections with locked classes (${codes}). Unlock or move them first.`, 'warning');
    return;
  }
  if (scheduled.length > 0 && !(await askConfirm(`The listed sections have ${scheduled.length} scheduled class${scheduled.length === 1 ? '' : 'es'}. Excluding them also takes those classes off the schedule.`, { title: `Exclude ${targets.length} section${targets.length === 1 ? '' : 's'}?`, confirmLabel: 'Exclude and Unschedule', danger: true }))) {
    return;
  }
  if (typeof flushScheduleSave === 'function') await flushScheduleSave();
  const expected_versions = {};
  for (const s of targets) {
    const term = SCHOOL_TERMS.find(t => t.id === s.termId);
    if (term) expected_versions[term.id] = term.scheduleVersion;
  }
  const res = await postScheduleAction({
    action: 'set_all_sections_included',
    is_included: status,
    section_ids: targets.map(s => s.id),
    expected_versions
  });
  if (res && res.ok) {
    if (typeof loadServerState === 'function') await loadServerState();
    return;
  }
  renderSectionsTable();
}

function addLocalSection(section) {
  const id = ACADEMIC_SECTIONS.length ? Math.max(...ACADEMIC_SECTIONS.map(s => s.id)) + 1 : 1;
  ACADEMIC_SECTIONS.push({ id, isIncluded: true, ...section });
}

function sectionCodeFor(prog, yr, index, shift = 'AM') {
  const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  const prefix = prog.startsWith('BS') ? prog.substring(2) : prog.replace(/[^A-Za-z0-9-]/g, '');
  if (Number(yr) >= 11) return `${prefix}${yr}-${letters[index] || index + 1}`;
  const term = getActiveAcademicContext().activeTerm.termName.trim();
  const semester = /^(2nd|second|2)\b/i.test(term) ? 2 : /^(1st|first|1)\b/i.test(term) ? 1 : 0;
  const block = semester ? (Number(yr) - 1) * 2 + semester : yr;
  return `${prefix}${block}${String(index + 1).padStart(2, '0')}${shift[0]}`;
}

function suggestSectionCode() {
  if (activeSchoolLevel() !== 'tertiary' || document.getElementById('secEditId').value) return;
  const program = document.getElementById('secProgramInput').value;
  const year = document.getElementById('secYearInput').value;
  const shift = document.getElementById('secShiftInput').value;
  const { activeTerm } = getActiveAcademicContext();
  const taken = new Set(ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id).map(s => s.code.toUpperCase()));
  const input = document.getElementById('secCodeInput');
  input.value = '';
  for (let i = 0; i < 99; i++) {
    const code = sectionCodeFor(program, year, i, shift);
    if (!taken.has(code.toUpperCase())) {
      input.value = code;
      break;
    }
  }
}

// Use the first available College code, cycling through all three shifts.
function planCollegeSections(programs, years, count) {
  const { activeTerm } = getActiveAcademicContext();
  const taken = new Set(ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id).map(s => s.code.toUpperCase()));
  const shifts = ['AM', 'MIDSHIFT', 'PM'];
  const result = [];
  for (const program of programs) {
    for (const year of years.filter(y => yearsForProgram(program, 'tertiary').includes(y))) {
      let created = 0;
      for (let i = 0; i < 99 * shifts.length && created < count; i++) {
        const shift = shifts[i % shifts.length];
        const code = sectionCodeFor(program, year, Math.floor(i / shifts.length), shift);
        if (taken.has(code.toUpperCase())) continue;
        taken.add(code.toUpperCase());
        result.push({ code, name: program + code.slice(-4, -1), program, year, shift });
        created++;
      }
      if (created < count) return null;
    }
  }
  return result;
}

function refreshYearsForProgram(programId, yearId) {
  const program = document.getElementById(programId)?.value;
  const select = document.getElementById(yearId);
  if (!select || !program) return;
  const years = yearsForProgram(program, programId === 'curricSubjProgram' ? curricFormLevel() : activeSchoolLevel());
  const current = select.value;
  select.innerHTML = years.map(y => `<option value="${y}">${escapeHtml(yearLevelOptionLabel(y))}</option>`).join('');
  select.value = years.map(String).includes(current) ? current : String(years[0]);
}

function openAutoGenerateSectionsModal() {
  const modal = document.getElementById('autoGenerateSectionsModal');
  if (modal) {
    const college = activeSchoolLevel() === 'tertiary';
    document.getElementById('autoGenShiftField').hidden = !college;
    document.getElementById(college ? 'autoGenModeCount' : 'autoGenModeProj').checked = true;
    if (college) document.getElementById('autoGenDirectCount').value = '3';
    toggleAutoGenModeUI();
    modal.style.display = 'flex';
  }
}

function closeAutoGenerateSectionsModal() { closeModal('autoGenerateSectionsModal'); }

function toggleAutoGenModeUI() {
  const isProj = document.getElementById('autoGenModeProj')?.checked;
  const projFields = document.getElementById('autoGenProjectionFields');
  const countFields = document.getElementById('autoGenCountFields');
  if (projFields) projFields.style.display = isProj ? 'grid' : 'none';
  if (countFields) countFields.style.display = isProj ? 'none' : 'grid';
  calculateAutoGenPreview();
}

function calculateAutoGenPreview() {
  const label = document.getElementById('autoGenPreviewLabel');
  if (!label) return;

  const isProj = document.getElementById('autoGenModeProj')?.checked;
  const prog = document.getElementById('autoGenProgram')?.value || 'all';
  const yr = document.getElementById('autoGenYear')?.value || 'all';

  let secCount = 3;
  let stuPerSec = 38;

  if (isProj) {
    const total = parseInt(document.getElementById('autoGenTotalStudents')?.value, 10) || 150;
    const max = parseInt(document.getElementById('autoGenMaxStudentsPerSec')?.value, 10) || 38;
    secCount = Math.max(1, Math.ceil(total / max));
    stuPerSec = Math.round(total / secCount);
  } else {
    secCount = parseInt(document.getElementById('autoGenDirectCount')?.value, 10) || 3;
    stuPerSec = parseInt(document.getElementById('autoGenDirectStudents')?.value, 10) || 35;
  }

  const progLabel = prog === 'all' ? 'All Programs' : prog;
  const yrLabel = yr === 'all' ? 'All Years' : yearLevelLabel(yr);
  label.textContent = `Preview: Will generate ${secCount} section${secCount > 1 ? 's' : ''} (~${stuPerSec} students each) for ${progLabel} (${yrLabel}).`;
  if (activeSchoolLevel() === 'tertiary' && secCount > 0 && secCount <= 26) {
    const programs = prog === 'all' ? LEVEL_PROGRAMS.tertiary : [prog];
    const years = yr === 'all' ? LEVEL_YEARS.tertiary : [Number(yr)];
    const plan = planCollegeSections(programs, years, secCount);
    if (!plan?.length) {
      label.textContent = 'No available section codes for this selection. Check the program, year and section count.';
      return;
    }
    label.textContent = `Create ${plan.length} new sections (~${stuPerSec} students each). `
      + plan.slice(0, 6).map(s => `${s.code} (${s.name})`).join(', ')
      + (plan.length > 6 ? ', …' : '') + '. Existing sections will be kept.';
  }
}

// The server rechecks the reviewed classes under the schedule version lock.
async function saveSectionChanges(term, changes, affected) {
  await flushScheduleSave();
  if (getActiveAcademicContext().activeTerm !== term) {
    alert('The timetable changed. Reopen the section and review it again.');
    return false;
  }
  const res = await postScheduleAction({
    ...changes, term_id: term.id, expected_version: term.scheduleVersion, confirm_unschedule: affected.length
  });
  if (!res?.ok) return false;
  const result = await res.json();
  if (getActiveAcademicContext().activeTerm !== term) {
    await loadServerState();
    return false;
  }
  if (result.schedule_version !== undefined) term.scheduleVersion = result.schedule_version;
  return true;
}

async function submitAutoGenerateSections() {
  const { activeSy, activeTerm } = getActiveAcademicContext();
  const progVal = document.getElementById('autoGenProgram')?.value || 'all';
  const yrVal = document.getElementById('autoGenYear')?.value || 'all';
  const isProj = document.getElementById('autoGenModeProj')?.checked;
  const attachSubjs = document.getElementById('autoGenAttachSubjects')?.checked;

  let countPerGroup = 2;
  let studentsPerSec = 35;

  if (isProj) {
    const total = parseInt(document.getElementById('autoGenTotalStudents')?.value, 10) || 150;
    const max = parseInt(document.getElementById('autoGenMaxStudentsPerSec')?.value, 10) || 38;
    countPerGroup = Math.max(1, Math.ceil(total / max));
    studentsPerSec = Math.round(total / countPerGroup);
  } else {
    countPerGroup = parseInt(document.getElementById('autoGenDirectCount')?.value, 10) || 3;
    studentsPerSec = parseInt(document.getElementById('autoGenDirectStudents')?.value, 10) || 35;
  }

  const autoGenValue = id => document.getElementById(id)?.value ?? '';
  const autoGenProblem = isProj
    ? INPUT_RULES.int('Total students', autoGenValue('autoGenTotalStudents'), 15, 1000)
      || INPUT_RULES.int('Maximum students per section', autoGenValue('autoGenMaxStudentsPerSec'), 20, 60)
    : INPUT_RULES.int('Number of sections', autoGenValue('autoGenDirectCount'), 1, 10)
      || INPUT_RULES.int('Students per section', autoGenValue('autoGenDirectStudents'), 15, 60);
  if (autoGenProblem || countPerGroup > 26) {
    alert(autoGenProblem || `This would create ${countPerGroup} sections per group. The limit is 26, so please raise the maximum students per section.`);
    return;
  }

  const targetProgs = progVal === 'all' ? LEVEL_PROGRAMS[activeSchoolLevel()] : [progVal];
  const targetYears = yrVal === 'all' ? LEVEL_YEARS[activeSchoolLevel()] : [parseInt(yrVal, 10)];

  const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

  const college = activeSchoolLevel() === 'tertiary';
  const plan = college ? planCollegeSections(targetProgs, targetYears, countPerGroup) : null;
  if (college && !plan?.length) {
    alert('No available section codes for this selection. Check the program, year and section count.');
    return;
  }
  const shift = 'AM';
  const resetCodeSet = college ? new Set() : new Set(targetProgs.flatMap(prog => targetYears.filter(yr => yearsForProgram(prog, activeSchoolLevel()).includes(yr)).flatMap(yr =>
    Array.from({ length: countPerGroup }, (_, i) => sectionCodeFor(prog, yr, i, shift).toUpperCase()))));
  const resetSections = ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id && resetCodeSet.has(s.code.toUpperCase()));
  const tooSmall = MASTER_SCHEDULE_DATA.filter(c => {
    const sec = resetSections.find(s => s.code === c.section && (c.termId || s.termId) === s.termId);
    return sec && ROOMS.some(r => r.code === c.room && r.cap < studentsPerSec);
  });
  if (tooSmall.some(c => c.locked)) {
    alert('A locked class would no longer fit. Move or unlock it before updating these sections.');
    return;
  }
  if (!(await askToUnscheduleBroken(tooSmall, 'Update existing sections?', `Existing sections will have ${studentsPerSec} students each, and some of their classes are in rooms that are too small.`))) return;
  const saved = await saveSectionChanges(activeTerm, {
    action: 'auto_generate_sections', programs: targetProgs, years: targetYears,
    sections_per_group: countPerGroup, students_per_section: studentsPerSec, shift,
    attach_curriculum: attachSubjs ? 1 : 0,
    ...(college ? { expected_codes: plan.map(s => s.code) } : {})
  }, tooSmall);
  if (!saved) return;
  if (tooSmall.length) {
    MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => !tooSmall.includes(c));
    clearEditUndo();
  }

  if (college) {
    // Reload real database IDs instead of assigning temporary ones to saved sections.
    await loadServerState();
    closeAutoGenerateSectionsModal();
    const visible = plan.every(s => ACADEMIC_SECTIONS.some(x => x.termId === activeTerm.id && x.code === s.code));
    renderSectionsTable();
    updateSectionDropdown();
    renderGrid();
    updateScheduleStats();
    alert(visible ? `Academic sections generated (${plan.length} new sections created).`
      : 'Academic sections were saved. Reload the page to see the new sections.');
    return;
  }
  let createdCount = 0;

  targetProgs.forEach(prog => {
    targetYears.filter(yr => yearsForProgram(prog, activeSchoolLevel()).includes(yr)).forEach(yr => {
      for (let i = 0; i < countPerGroup; i++) {
        const letter = letters[i] || String(i + 1);
        const code = sectionCodeFor(prog, yr, i, shift);
        const name = `${prog} ${yr}${letter}`;

        let existing = ACADEMIC_SECTIONS.find(s => s.code.toUpperCase() === code.toUpperCase() && s.termId === activeTerm.id);
        if (existing) {
          existing.studentCount = studentsPerSec;
          existing.name = name;
        } else {
          addLocalSection({ termId: activeTerm.id, code, name, program: prog, year: yr, studentCount: studentsPerSec, shift });
          createdCount++;
        }
      }
    });
  });

  if (attachSubjs) {
    const level = activeSchoolLevel();
    CURRICULUM_SUBJECTS.forEach(s => {
      if (s.termId === activeTerm.id && targetProgs.includes(s.program) && targetYears.includes(s.year) && yearsForProgram(s.program, level).includes(s.year)) {
        s.isIncluded = true;
      }
    });
  }

  closeAutoGenerateSectionsModal();
  renderSectionsTable();
  updateSectionDropdown();
  renderGrid();
  updateScheduleStats();

  alert(`Academic sections generated (${createdCount} new created, ${ACADEMIC_SECTIONS.length} total sections configured).`);
}

function openAddSectionModal() {
  applySchoolLevelOptions();
  document.getElementById('secModalTitle').textContent = 'Add Academic Section';
  document.getElementById('secEditId').value = '';
  document.getElementById('secCodeInput').value = '';
  document.getElementById('secNameInput').value = '';
  document.getElementById('secProgramInput').value = LEVEL_PROGRAMS[activeSchoolLevel()][0];
  refreshYearsForProgram('secProgramInput', 'secYearInput');
  document.getElementById('secYearInput').value = String(LEVEL_YEARS[activeSchoolLevel()][0]);
  document.getElementById('secStudentsInput').value = '35';
  if (document.getElementById('secShiftInput')) document.getElementById('secShiftInput').value = 'AM';
  suggestSectionCode();
  fillHomeRoomSelect('');
  fillAdviserSelect(null);
  renderSectionSubjectsPreview();
  document.getElementById('sectionModal').style.display = 'flex';
}

function fillHomeRoomSelect(selected) {
  const sel = document.getElementById('secHomeRoomInput');
  const known = ROOMS.some(r => r.code === selected);
  sel.innerHTML = '<option value="">Automatic: the generator picks one room and keeps reusing it</option>'
    + ROOMS.slice().sort((a, b) => a.code.localeCompare(b.code)).map(r => `<option value="${escapeHtml(r.code)}">${escapeHtml(r.code)} (${escapeHtml(r.type)}, ${r.cap} seats)</option>`).join('');
  sel.value = known ? selected : '';
}

function fillAdviserSelect(sec) {
  const sel = document.getElementById('secAdviserInput');
  const level = activeSchoolLevel();
  const options = FACULTY.filter(f => f.email && ['mixed', level].includes(facultyTeachingLevel(f)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const current = sec ? sectionAdviser(sec) : null;
  sel.innerHTML = '<option value="">No adviser yet</option>'
    + options.map(f => `<option value="${escapeHtml(f.email)}">${escapeHtml(f.name)}</option>`).join('');
  sel.value = current && options.includes(current) ? current.email : '';
}

function sectionSubjects(sec) {
  return CURRICULUM_SUBJECTS.filter(s => s.isIncluded !== false && s.termId === sec.termId && s.program === sec.program && Number(s.year) === Number(sec.year))
    .sort((a, b) => a.code.localeCompare(b.code));
}
function subjectHoursText(subj) {
  const { lec, lab } = subjectPartMinutes(subj);
  return lab > 0 && lec > 0 ? `${lec / 60}h lecture + ${lab / 60}h lab` : `${(lec + lab) / 60}h ${lab > 0 ? 'lab' : 'lecture'}`;
}
function sectionSubjectsHtml(sec, count) {
  const list = sectionSubjects(sec);
  if (list.length === 0) return '<span style="font-size:0.857rem; color:var(--danger);">None yet: add them in Step 3</span>';
  return `<details class="section-subjects"><summary><span class="badge" style="background:#EFF6FF; color:#1D4ED8;">${count} subject${count === 1 ? '' : 's'}</span></summary>
    <ul>${list.map(s => `<li><strong>${escapeHtml(s.code)}</strong> ${escapeHtml(s.name)} <span>${s.units} units · ${subjectHoursText(s)}</span></li>`).join('')}</ul></details>`;
}
function renderSectionSubjectsPreview() {
  const box = document.getElementById('secSubjectsPreview');
  if (!box) return;
  const idVal = document.getElementById('secEditId').value;
  const existing = idVal ? ACADEMIC_SECTIONS.find(s => String(s.id) === idVal) : null;
  const sec = {
    termId: existing ? existing.termId : getActiveAcademicContext().activeTerm.id,
    program: document.getElementById('secProgramInput').value,
    year: parseInt(document.getElementById('secYearInput').value, 10)
  };
  const list = sectionSubjects(sec);
  box.innerHTML = list.length
    ? `<ul>${list.map(s => `<li><strong>${escapeHtml(s.code)}</strong> ${escapeHtml(s.name)} <span>${s.units} units · ${subjectHoursText(s)}</span></li>`).join('')}</ul>`
    : `<p>No subjects are loaded for ${escapeHtml(sec.program)} ${yearLevelLabel(sec.year)} yet. Add them in Step 3.</p>`;
}

function openEditSectionModal(id) {
  applySchoolLevelOptions();
  const sec = ACADEMIC_SECTIONS.find(s => s.id === id);
  if (!sec) return;
  document.getElementById('secModalTitle').textContent = 'Edit Academic Section';
  document.getElementById('secEditId').value = sec.id;
  document.getElementById('secCodeInput').value = sec.code;
  document.getElementById('secNameInput').value = sec.name;
  document.getElementById('secProgramInput').value = sec.program;
  refreshYearsForProgram('secProgramInput', 'secYearInput');
  document.getElementById('secYearInput').value = String(sec.year);
  document.getElementById('secStudentsInput').value = sec.studentCount;
  if (document.getElementById('secShiftInput')) document.getElementById('secShiftInput').value = sec.shift || 'AM';
  fillHomeRoomSelect(sec.homeRoom || '');
  fillAdviserSelect(sec);
  renderSectionSubjectsPreview();
  document.getElementById('sectionModal').style.display = 'flex';
}

function closeSectionModal() { closeModal('sectionModal'); }

async function submitSectionModal() {
  const { activeSy, activeTerm } = getActiveAcademicContext();
  const idVal = document.getElementById('secEditId').value;
  const code = document.getElementById('secCodeInput').value.trim();
  const name = document.getElementById('secNameInput').value.trim();
  const prog = document.getElementById('secProgramInput').value;
  const yr = parseInt(document.getElementById('secYearInput').value, 10) || 1;
  const students = parseInt(document.getElementById('secStudentsInput').value, 10) || 35;
  const shift = document.getElementById('secShiftInput') ? document.getElementById('secShiftInput').value : 'AM';
  const homeRoom = document.getElementById('secHomeRoomInput').value;
  const adviser = document.getElementById('secAdviserInput').value;

  if (!code || !name) {
    alert('Please enter both Section Code and Section Name.');
    return;
  }
  if (!yearsForProgram(prog, activeSchoolLevel()).includes(yr)) {
    alert(`${prog} is a ${yearsForProgram(prog, activeSchoolLevel()).length}-year program, so choose ${yearLevelLabel(yearsForProgram(prog, activeSchoolLevel())[0])} to ${yearLevelLabel(Math.max(...yearsForProgram(prog, activeSchoolLevel())))}.`);
    return;
  }

  const sectionProblem = INPUT_RULES.code('Section code', code) || INPUT_RULES.text('Section name', name)
    || INPUT_RULES.int('Student count', document.getElementById('secStudentsInput').value, 1, 60);
  if (sectionProblem) {
    alert(sectionProblem);
    return;
  }
  const homeRoomObj = ROOMS.find(r => r.code === homeRoom);
  if (homeRoomObj && homeRoomObj.cap < students) {
    alert(`${homeRoom} seats ${homeRoomObj.cap}, but this section has ${students} students. Pick a bigger home room.`);
    return;
  }

  const savedSection = idVal ? ACADEMIC_SECTIONS.find(s => s.id === parseInt(idVal, 10)) : null;
  const previousCode = savedSection ? savedSection.code : null;

  if (ACADEMIC_SECTIONS.some(s => s.termId === activeTerm.id && s.code.toLowerCase() === code.toLowerCase() && String(s.id) !== idVal)) {
    alert(`Section code ${code} already exists in this term.`);
    return;
  }

  const updated = { code, name, program: prog, year: yr, studentCount: students, shift, homeRoom, adviser };
  if (idVal && !savedSection) return alert('This section no longer exists. Reload and try again.');
  const sectionClasses = savedSection ? MASTER_SCHEDULE_DATA.filter(c =>
    c.section === previousCode && (c.termId || savedSection.termId) === savedSection.termId) : [];
  const proposed = { ...savedSection, ...updated };
  const broken = sectionClasses.filter(c => sectionChangeBreaks(c, proposed));
  const locked = broken.find(c => c.locked);
  if (locked) {
    alert(`Unlock or move ${locked.subjectCode} on ${locked.day} at ${formatTime12(locked.startTime)} before changing ${previousCode}. The locked class would no longer fit.`);
    return;
  }
  if (broken.length) {
    const reason = `These classes no longer fit the ${shift} shift, room capacity or curriculum of ${code}.`;
    if (!(await askToUnscheduleBroken(broken, `Change ${previousCode}?`, reason))) return;
  }

  const saved = await saveSectionChanges(activeTerm, {
    action: 'save_section', section_id: idVal, section_code: code, section_name: name,
    program: prog, year_level: yr, student_count: students, shift, home_room: homeRoom, adviser
  }, broken);
  if (!saved) return;

  if (savedSection) {
    MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => !broken.includes(c));
    if (previousCode !== code) {
      sectionClasses.forEach(c => { c.section = code; });
      if (currentSelectedSection === previousCode) currentSelectedSection = code;
    }
    Object.assign(savedSection, updated);
    if (broken.length || previousCode !== code) clearEditUndo();
  } else {
    addLocalSection({ termId: activeTerm.id, ...updated });
  }

  closeSectionModal();
  renderSectionsTable();
  updateSectionDropdown();
  renderGrid();
  updateScheduleStats();
}

async function deleteSectionItem(id) {
  if (ACADEMIC_SECTIONS.length <= 1) {
    alert('At least one academic section must remain.');
    return;
  }
  const target = ACADEMIC_SECTIONS.find(s => s.id === id);
  const inSection = c => target && c.section === target.code && (!c.termId || c.termId === target.termId);
  const classCount = MASTER_SCHEDULE_DATA.filter(inSection).length;
  const warning = classCount > 0
    ? `Its ${classCount} scheduled class${classCount === 1 ? '' : 'es'} will be deleted too. This can't be undone.`
    : 'This section will be removed from the term.';
  if (!(await askConfirm(warning, { title: 'Delete this section?', confirmLabel: 'Delete Section', danger: true }))) return;
  if (typeof flushScheduleSave === 'function') await flushScheduleSave();
  const term = target ? SCHOOL_TERMS.find(t => t.id === target.termId) : null;
  MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => !inSection(c));
  ACADEMIC_SECTIONS = ACADEMIC_SECTIONS.filter(s => s.id !== id);
  renderSectionsTable();
  updateSectionDropdown();
  renderGrid();
  updateScheduleStats();

  postScheduleAction({ action: 'delete_section', section_id: id, expected_version: term ? term.scheduleVersion : undefined });
}
