// Keep lecture and laboratory requirements separate, including partial assignments.
function sectionReview(sec, rows = activeTermClasses().filter(c => c.section === sec.code),
                       parts = sectionSubjectProgress(sec, rows)) {
  let required = 0, missing = 0;
  const notes = [];
  for (const p of parts) {
    required += p.requiredMinutes;
    const diff = p.requiredMinutes - p.scheduledMinutes;
    if (diff > 0) {
      missing += diff;
      notes.push(p.label + ' · ' + formatUnits(diff / 60) + ' h missing');
    }
  }
  const scheduled = rows.reduce((total,c) => total + classMinutes(c), 0);
  let issue = null;
  for (const row of rows) {
    issue = checkGlobalClassConflict(row) || facultyAvailabilityProblem(row.instructor,row.day,row.startTime,row.endTime)
      || placementProblem(row,row.id);
    if (issue) break;
  }
  const conflict = issue || (scheduled > required - missing && 'Review extra scheduled hours');
  if (conflict) notes.unshift(conflict);
  const state = conflict ? 'Conflict' : !parts.length ? 'No subjects' : !scheduled ? 'Unscheduled'
    : missing ? 'Incomplete' : 'Complete';
  return {state, required, scheduled, missing, notes};
}

function reviewIncomplete() {
  document.getElementById('sectionStatus').value = 'attention';
  for (const id of ['academicSectionSearch','sectionProgram','sectionYear','sectionShift']) document.getElementById(id).value='';
  pagerState.delete(document.getElementById('sectionsTableBody'));
  goToScheduleStep(4);
}

function reviewSection(code) {
  for (const id of ['programFilter','yearFilter']) document.getElementById(id).value = 'all';
  document.getElementById('sectionSearchInput').value = '';
  document.getElementById('gridAttention').checked = false;
  currentSelectedSection = code;
  goToScheduleStep(7);
  setGridMode('section');
}

function updateTimetableNav(viewer) {
  const box = document.getElementById(viewer ? 'viewerNav' : 'gridNav');
  if (!box) return;
  const select = document.getElementById(viewer ? 'viewerSelect' : gridMode === 'section' ? 'sectionSelect' : 'gridPickSelect');
  const count = select.value ? select.options.length : 0;
  box.querySelector('span').textContent = (count ? select.selectedIndex+1 : 0) + ' of ' + count;
  box.querySelector('button:first-child').disabled = select.selectedIndex <= 0;
  box.querySelector('button:last-child').disabled = !count || select.selectedIndex >= count-1;
}

function stepTimetable(viewer, delta) {
  const select = document.getElementById(viewer ? 'viewerSelect' : gridMode === 'section' ? 'sectionSelect' : 'gridPickSelect');
  const next = select.options[select.selectedIndex+delta];
  if (!next || !next.value) return;
  select.value = next.value;
  select.dispatchEvent(new Event('change', {bubbles:true}));
}

function qualifiedForOffering(s) {
  return includedFacultyForTerm(s.termId, termSchoolLevel(s.termId)).filter(f => isFacultyQualified(f, s.code));
}
