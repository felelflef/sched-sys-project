/* ═══════════════════════════════════════════════════
   REASSIGN FACULTY (MASTER SCHEDULE, rule-based)
   Changes who teaches on a schedule that is already made, without generating it again.
   - Replace a Teacher (one who is leaving): each of their classes goes to a qualified teacher who is free at the same days, time and
     room (the replacement chosen, if any, is tried first). When nobody is, the class moves to the best other time
     and room with any qualified teacher; when nothing fits, it comes off the schedule and shows with the missing hours.
   - Add a New Teacher: they first get subject hours still missing from the schedule that they can teach, then take
     over classes, at the same times and rooms, from the busiest qualified teachers (never taking anyone below their
     own minimum load) until they reach their minimum load.
   Nothing changes until Apply. Apply is one change: the server checks it like any other save (clashes, loads), and
   Undo Last Change takes it back. A section's subject moves as a whole when it can, so it keeps one teacher.
   ═══════════════════════════════════════════════════ */

let teacherChangeMode = 'leaving';
let teacherChangePlan = null;   // { mode, teacher, work: the open term's classes after the change, rows, summary, signature }

// The open term's timetable in a form that shows whether it changed since a preview was made
function teacherChangeSignature() {
  return activeTermClasses().map(c => [c.id, c.instructor, c.day, c.startTime, c.endTime, c.room].join('|')).sort().join('#');
}

// Checks against a working copy of the open term's classes, which a plan changes before anything is applied
function teacherChangeContext(work) {
  const { activeTerm } = getActiveAcademicContext();
  const level = termSchoolLevel(activeTerm.id);
  const others = concurrentClasses(activeTerm.id);
  const overlaps = (a, b) => a.day === b.day && timeToMinutes(a.startTime) < timeToMinutes(b.endTime) && timeToMinutes(a.endTime) > timeToMinutes(b.startTime);
  const otherTermUnits = new Map();
  let unitsCache = null;
  return {
    activeTerm,
    level,
    // Call after changing the working copy, so loads are counted again
    changed() { unitsCache = null; },
    // Units this term plus the busiest term running alongside, as placementProblem counts them
    load(name) {
      if (!unitsCache) {
        unitsCache = {};
        work.forEach(c => { unitsCache[c.instructor] = (unitsCache[c.instructor] || 0) + classUnits(c); });
      }
      if (!otherTermUnits.has(name)) otherTermUnits.set(name, concurrentLoadUnits(name, activeTerm.id));
      return (unitsCache[name] || 0) + otherTermUnits.get(name);
    },
    unitsOf: classes => classes.reduce((sum, c) => sum + classUnits(c), 0),
    canTeach: (fac, code) => isFacultyQualified(fac, code) && facultyTeachesLevel(fac, level),
    // Free for every meeting: no other class of theirs then (here or in a term running alongside), within a part-timer's hours
    isFree: (name, meetings) => meetings.every(m =>
      !work.some(c => c.instructor === name && c.id !== m.id && overlaps(c, m))
      && !others.some(c => c.instructor === name && overlaps(c, m))
      && !facultyAvailabilityProblem(name, m.day, m.startTime, m.endTime))
  };
}

// A section's subject taught by one teacher: all its meetings, lecture and lab
function teacherChangeGroups(classes) {
  const groups = new Map();
  classes.forEach(c => {
    const key = `${c.section}|${(c.subjectCode || '').toUpperCase()}|${c.instructor}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  });
  return [...groups.values()].sort((a, b) => a[0].section.localeCompare(b[0].section, undefined, { numeric: true }) || a[0].subjectCode.localeCompare(b[0].subjectCode));
}

function teacherChangeSubject(c) {
  const sec = ACADEMIC_SECTIONS.find(s => s.code === c.section && s.termId === c.termId);
  const subj = sec && curriculumSubjectFor(sec, c.subjectCode, sec.termId);
  return { sec, subj };
}

// "IT201A · COMP 103 lab", or the code alone when every part of the subject is listed
function teacherChangeLabel(classes) {
  const { sec, subj } = teacherChangeSubject(classes[0]);
  if (!sec || !subj) return `${classes[0].section} · ${classes[0].subjectCode}`;
  const parts = [...new Set(classes.map(c => classPart(c, subj, sec.program)))];
  return `${sec.code} · ${parts.length === 1 ? subjectPartLabel(subj, parts[0]) : subj.code}`;
}

// "Mon & Thu 7:00 – 8:30 AM · CL-102"
function teacherChangeWhen(classes) {
  const sorted = [...classes].sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day) || timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
  const times = [...new Set(sorted.map(c => recommendTimeRange(c.startTime, c.endTime)))];
  const when = times.length === 1 ? `${sorted.map(c => c.day).join(' & ')} ${times[0]}` : sorted.map(c => `${c.day} ${recommendTimeRange(c.startTime, c.endTime)}`).join(', ');
  return `${when} · ${[...new Set(sorted.map(c => c.room))].join(', ')}`;
}

function removeFromWork(work, classes) {
  classes.forEach(c => {
    const i = work.indexOf(c);
    if (i >= 0) work.splice(i, 1);
  });
}

// New classes for a recommendation (as Add Class makes them)
function teacherChangeNewClasses(o, sec, subj, termId) {
  return o.meetings.map((minutes, i) => ({
    id: `SCH-MANUAL-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${i}`, termId, section: sec.code, program: sec.program, year: String(sec.year),
    subjectCode: subj.code, subjectTitle: subj.name, type: subj.type, units: subj.units, room: o.room, instructor: o.teacher,
    day: o.days[i], startTime: minutesToTime(o.start), endTime: minutesToTime(o.start + minutes)
  }));
}

/* ─── Replace a Teacher (one who is leaving) ─── */
function planTeacherLeaving(leaving, replacementName) {
  const work = activeTermClasses().map(c => ({ ...c }));
  const ctx = teacherChangeContext(work);
  const belowMin = f => ctx.load(f.name) < facultyMinUnits(f) - 0.001;
  // Qualified teachers who can take these classes at their days and times: the replacement chosen first, then
  // teachers still under their minimum load, then the least loaded
  const takers = classes => FACULTY
    .filter(f => f.name !== leaving.name && ctx.canTeach(f, classes[0].subjectCode))
    .filter(f => ctx.load(f.name) + ctx.unitsOf(classes) <= facultyMaxUnits(f) + 0.001 && ctx.isFree(f.name, classes))
    .sort((a, b) => (b.name === replacementName) - (a.name === replacementName) || belowMin(b) - belowMin(a) || ctx.load(a.name) - ctx.load(b.name));
  const hand = (classes, teacher) => {
    classes.forEach(c => { c.instructor = teacher; });
    ctx.changed();
  };
  const rows = [];
  for (const group of teacherChangeGroups(work.filter(c => c.instructor === leaving.name))) {
    const before = group.map(c => ({ ...c }));
    const whole = takers(group)[0];
    if (whole) {
      hand(group, whole.name);
      rows.push({ kind: 'same', label: teacherChangeLabel(before), when: teacherChangeWhen(before), result: `${whole.name}, same days, time and room` });
      continue;
    }
    // Nobody can take the whole subject: its lecture and lab are tried one at a time
    const { sec, subj } = teacherChangeSubject(group[0]);
    const parts = new Map();
    group.forEach(c => {
      const part = sec && subj ? classPart(c, subj, sec.program) : 'lec';
      if (!parts.has(part)) parts.set(part, []);
      parts.get(part).push(c);
    });
    for (const [part, classes] of parts) {
      const was = classes.map(c => ({ ...c }));
      const row = { label: teacherChangeLabel(was), when: teacherChangeWhen(was) };
      const taker = takers(classes)[0];
      if (taker) {
        hand(classes, taker.name);
        rows.push({ ...row, kind: 'same', result: `${taker.name}, same days, time and room` });
        continue;
      }
      if (classes.some(c => c.locked)) {
        rows.push({ ...row, kind: 'kept', result: `Kept with ${leaving.name}: it is locked and no qualified teacher is free at its time. Change it by hand.` });
        continue;
      }
      const option = sec && subj ? recommendPlacements({ sec, subj, part, meetings: classes.map(classMinutes), ignoreIds: classes.map(c => c.id),
        classes: work, excludeTeachers: [leaving.name], preferTeacher: replacementName, limit: 1 })[0] : null;
      if (option) {
        removeFromWork(work, classes);
        const moved = teacherChangeNewClasses(option, sec, subj, ctx.activeTerm.id);
        work.push(...moved);
        ctx.changed();
        rows.push({ ...row, kind: 'moved', result: `Moved to ${teacherChangeWhen(moved)} with ${option.teacher} (nobody qualified is free at the old time)` });
      } else {
        removeFromWork(work, classes);
        ctx.changed();
        rows.push({ ...row, kind: 'off', result: 'Taken off the schedule: no qualified teacher is free at any time that fits. It shows with the missing hours.' });
      }
    }
  }
  const count = kind => rows.filter(r => r.kind === kind).length;
  const left = work.filter(c => c.instructor === leaving.name).length;
  const summary = rows.length === 0 ? `${leaving.name} has no classes this term, so nothing needs to change.`
    : `${rows.length} class group${rows.length === 1 ? '' : 's'} of ${leaving.name}: ${count('same')} go to other teachers at the same time, `
      + `${count('moved')} move to another time, ${count('off')} come off the schedule${count('kept') ? `, ${count('kept')} locked stay` : ''}. `
      + (left === 0 ? `Afterwards ${leaving.name} has no classes, so their account can be removed in User Management.` : '');
  return { mode: 'leaving', teacher: leaving.name, work, rows, summary, changed: rows.some(r => r.kind !== 'kept') };
}

/* ─── Add a New Teacher ─── */
function planNewTeacher(fac) {
  const work = activeTermClasses().map(c => ({ ...c }));
  const ctx = teacherChangeContext(work);
  const max = facultyMaxUnits(fac);
  const min = facultyMinUnits(fac);
  const startLoad = ctx.load(fac.name);
  const rows = [];

  // 1. Subject hours still missing from the schedule that they can teach, placed at the best free time and room
  for (const sec of ACADEMIC_SECTIONS.filter(s => s.termId === ctx.activeTerm.id)) {
    for (const p of sectionSubjectProgress(sec)) {
      const missing = p.requiredMinutes - p.scheduledMinutes;
      if (missing <= 0 || !ctx.canTeach(fac, p.subject.code)) continue;
      const meetings = ctx.level === 'shs' ? splitIntoMeetings(missing) : splitIntoPairMeetings(missing);
      const option = recommendPlacements({ sec, subj: p.subject, part: p.part, meetings, classes: work, onlyTeacher: fac.name, limit: 1 })[0];
      if (!option) continue;
      const added = teacherChangeNewClasses(option, sec, p.subject, ctx.activeTerm.id);
      work.push(...added);
      ctx.changed();
      rows.push({ kind: 'gap', label: `${sec.code} · ${p.label}`, when: teacherChangeWhen(added), result: 'Hours that were missing from the schedule' });
    }
  }

  // 2. Classes taken over at the same days, times and rooms, from the busiest qualified teachers, until the new
  // teacher reaches their minimum load. A teacher over their maximum gives first; nobody goes below their minimum.
  for (let guard = 0; ctx.load(fac.name) < min - 0.001 && guard < 200; guard++) {
    const choices = teacherChangeGroups(work.filter(c => c.instructor && c.instructor !== fac.name && !c.locked))
      .filter(g => ctx.canTeach(fac, g[0].subjectCode))
      .map(g => {
        const owner = FACULTY.find(f => f.name === g[0].instructor);
        const ownerLoad = ctx.load(g[0].instructor);
        const units = ctx.unitsOf(g);
        return { g, owner, ownerLoad, units, over: owner ? ownerLoad - facultyMaxUnits(owner) : 0, spare: owner ? ownerLoad - units - facultyMinUnits(owner) : ownerLoad };
      })
      .filter(x => x.spare >= -0.001 && ctx.load(fac.name) + x.units <= max + 0.001 && ctx.isFree(fac.name, x.g))
      .sort((a, b) => (b.over > 0.001) - (a.over > 0.001) || b.ownerLoad - a.ownerLoad || b.units - a.units);
    const pick = choices[0];
    if (!pick) break;
    const before = pick.g.map(c => ({ ...c }));
    const from = pick.g[0].instructor;
    pick.g.forEach(c => { c.instructor = fac.name; });
    ctx.changed();
    rows.push({ kind: 'takeover', label: teacherChangeLabel(before), when: teacherChangeWhen(before),
      result: `Taken over from ${from} (${formatUnits(pick.ownerLoad)} → ${formatUnits(ctx.load(from))} units)` });
  }

  const endLoad = ctx.load(fac.name);
  const range = `minimum ${formatUnits(min)}, maximum ${formatUnits(max)}`;
  const summary = !fac.certificates || fac.certificates.length === 0
    ? `${fac.name} has no FCC certificate, so they can't be given classes yet. Add one in Faculty Profiles first.`
    : rows.length === 0
      ? (startLoad >= min - 0.001 ? `${fac.name} already has ${formatUnits(startLoad)} units (${range}), and no missing hours fit them.`
        : `No class fits ${fac.name}: no missing hours they can teach, and no qualified teacher can spare a class at a time they are free.`)
      : `${fac.name}: ${formatUnits(startLoad)} → ${formatUnits(endLoad)} units (${range}).`
        + (endLoad < min - 0.001 ? ' Still under their minimum: no more classes fit their certificates, free times and the other teachers\' minimum loads.' : '');
  return { mode: 'new', teacher: fac.name, work, rows, summary, changed: rows.length > 0 };
}

/* ─── The dialog ─── */
function teacherChangeOptions(list, label) {
  return list.map(f => `<option value="${escapeHtml(f.name)}">${escapeHtml(label(f))}</option>`).join('');
}

function fillTeacherChangeSelects() {
  const { activeTerm } = getActiveAcademicContext();
  const level = termSchoolLevel(activeTerm.id);
  const classes = activeTermClasses();
  const byName = (a, b) => a.name.localeCompare(b.name);
  const load = f => facultyLoadUnits(f.name) + concurrentLoadUnits(f.name, activeTerm.id);
  const teaching = FACULTY.filter(f => classes.some(c => c.instructor === f.name)).sort(byName);
  document.getElementById('tcLeavingTeacher').innerHTML = teaching.length
    ? teacherChangeOptions(teaching, f => `${f.name} (${classes.filter(c => c.instructor === f.name).length} classes, ${formatUnits(load(f))} units)`)
    : '<option value="">No teacher has classes this term</option>';
  fillTeacherChangeReplacements();
  // Teachers of this term's level, the least loaded first, so a new teacher is near the top
  const levelTeachers = FACULTY.filter(f => facultyTeachesLevel(f, level)).sort((a, b) => load(a) - load(b) || byName(a, b));
  document.getElementById('tcNewTeacher').innerHTML = teacherChangeOptions(levelTeachers,
    f => `${f.name} (${formatUnits(load(f))} of ${formatUnits(facultyMinUnits(f))}–${formatUnits(facultyMaxUnits(f))} units)`);
}

window.fillTeacherChangeReplacements = function() {
  const { activeTerm } = getActiveAcademicContext();
  const level = termSchoolLevel(activeTerm.id);
  const leaving = document.getElementById('tcLeavingTeacher').value;
  const list = FACULTY.filter(f => f.name !== leaving && facultyTeachesLevel(f, level)).sort((a, b) => a.name.localeCompare(b.name));
  document.getElementById('tcReplacement').innerHTML = '<option value="">Anyone qualified (recommended)</option>' + teacherChangeOptions(list, f => f.name);
  clearTeacherChangePreview();
};

window.setTeacherChangeMode = function(mode) {
  teacherChangeMode = mode === 'new' ? 'new' : 'leaving';
  document.querySelectorAll('#teacherChangesModal .report-tab').forEach(tab => {
    const active = tab.dataset.mode === teacherChangeMode;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  document.getElementById('tcPanelLeaving').hidden = teacherChangeMode !== 'leaving';
  document.getElementById('tcPanelNew').hidden = teacherChangeMode !== 'new';
  clearTeacherChangePreview();
};

window.clearTeacherChangePreview = function() {
  teacherChangePlan = null;
  document.getElementById('tcPreview').innerHTML = '';
  document.getElementById('btnTeacherChangesApply').disabled = true;
};

window.openTeacherChangesModal = function() {
  if (!canEditSchedule()) return;
  fillTeacherChangeSelects();
  setTeacherChangeMode(teacherChangeMode);
  document.getElementById('teacherChangesModal').style.display = 'flex';
};

window.closeTeacherChangesModal = function() {
  document.getElementById('teacherChangesModal').style.display = 'none';
  teacherChangePlan = null;
};

window.previewTeacherChanges = function() {
  const name = document.getElementById(teacherChangeMode === 'leaving' ? 'tcLeavingTeacher' : 'tcNewTeacher').value;
  const fac = FACULTY.find(f => f.name === name);
  const box = document.getElementById('tcPreview');
  if (!fac) {
    box.innerHTML = '<p class="rec-hint">Choose a teacher first.</p>';
    return;
  }
  const signature = teacherChangeSignature();
  teacherChangePlan = teacherChangeMode === 'leaving'
    ? planTeacherLeaving(fac, document.getElementById('tcReplacement').value)
    : planNewTeacher(fac);
  teacherChangePlan.signature = signature;
  const tone = { same: 'tc-ok', gap: 'tc-ok', takeover: 'tc-ok', moved: 'tc-moved', off: 'tc-off', kept: 'tc-off' };
  box.innerHTML = `<p class="tc-summary">${escapeHtml(teacherChangePlan.summary)}</p>`
    + (teacherChangePlan.rows.length ? `
      <div class="data-table-wrapper"><table class="data-table">
        <thead><tr><th>Class</th><th>${teacherChangeMode === 'leaving' ? 'Now' : 'Days, time and room'}</th><th>${teacherChangeMode === 'leaving' ? 'After the change' : 'Where it comes from'}</th></tr></thead>
        <tbody>${teacherChangePlan.rows.map(r => `<tr><td>${escapeHtml(r.label)}</td><td>${escapeHtml(r.when)}</td><td class="${tone[r.kind] || ''}">${escapeHtml(r.result)}</td></tr>`).join('')}</tbody>
      </table></div>` : '');
  document.getElementById('btnTeacherChangesApply').disabled = !teacherChangePlan.changed;
};

// Puts the previewed change on the timetable as one change, saved and checked by the server like any other
window.applyTeacherChanges = function() {
  const plan = teacherChangePlan;
  if (!plan || !plan.changed || !canEditSchedule()) return;
  if (plan.signature !== teacherChangeSignature()) {
    clearTeacherChangePreview();
    alert('The schedule changed since this preview was made. Press Find again to see the changes for the schedule as it is now.');
    return;
  }
  const { activeTerm } = getActiveAcademicContext();
  MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => c.termId && c.termId !== activeTerm.id).concat(plan.work);
  queueScheduleSave();
  saveStateToStorage();
  renderGrid();
  updateScheduleStats();
  if (typeof queueUnassignedBannerRefresh === 'function') queueUnassignedBannerRefresh();
  closeTeacherChangesModal();
  alert(`Faculty reassigned. ${plan.summary}\n\nUndo Last Change takes it back.`);
};
