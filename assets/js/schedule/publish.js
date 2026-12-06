function termPublication(termId) {
  return SCHEDULE_PUBLICATIONS.find(p => Number(p.term_id) === termId) || null;
}

function hasUnpublishedChanges(term) {
  const publication = termPublication(term.id);
  return publication ? (term.scheduleVersion || 0) > Number(publication.published_version) : activeTermClasses().length > 0;
}

function publishedAtLabel(publication) {
  const when = new Date(String(publication.published_at).replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00'));
  return isNaN(when) ? String(publication.published_at) : when.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function canPublish() {
  return !IS_STANDALONE && !!CURRENT_USER && CURRENT_USER.role === 'admin';
}

function updatePublishStatus() {
  const chip = document.getElementById('publishStatus');
  const btn = document.getElementById('btnPublish');
  if (!chip || !btn) return;
  if (IS_STANDALONE || !canEditSchedule()) {
    chip.hidden = true;
    btn.style.display = 'none';
    return;
  }
  const { activeTerm } = getActiveAcademicContext();
  const publication = termPublication(activeTerm.id);
  const draft = hasUnpublishedChanges(activeTerm);
  chip.hidden = false;
  chip.className = `publish-status ${draft ? 'is-draft' : 'is-published'}`;
  chip.textContent = !publication
    ? (draft ? 'Not published: faculty can\'t see this timetable yet' : 'Not published yet')
    : draft ? `Unpublished changes · published ${publishedAtLabel(publication)}` : `Published ${publishedAtLabel(publication)}`;
  chip.title = publication ? `Last published by ${publication.published_by}. Faculty see the timetable as it was then.` : '';
  btn.style.display = canPublish() ? 'inline-flex' : 'none';
  btn.disabled = !draft;
}

window.openPublishModal = async function() {
  if (!canPublish()) return;
  const { activeTerm } = getActiveAcademicContext();
  const publication = termPublication(activeTerm.id);
  const summary = document.getElementById('publishSummary');
  const teachers = document.getElementById('publishTeachers');
  const notify = document.getElementById('publishNotify');
  document.getElementById('publishTermName').textContent = termLabelFor(activeTerm.id);
  summary.textContent = 'Checking what changed…';
  teachers.innerHTML = '';
  notify.checked = false;
  notify.disabled = true;
  document.getElementById('publishNotifyLabel').textContent = 'Email the teachers whose classes changed';
  document.getElementById('btnDiscardUnpublished').style.display = publication && hasUnpublishedChanges(activeTerm) ? '' : 'none';
  document.getElementById('btnConfirmPublish').disabled = true;
  document.getElementById('publishModal').style.display = 'flex';

  let data;
  try {
    await flushScheduleSave();
    const res = await fetch(`api/schedules.php?action=publish_preview&term_id=${activeTerm.id}`, { headers: { 'Accept': 'application/json' } });
    if (res.ok) data = (await res.json()).data;
  } catch (e) {
    data = null;
  }
  if (!Array.isArray(data?.issues)) {
    summary.textContent = 'Couldn\'t check the timetable. Close this dialog and try again.';
    return;
  }
  if (data.issues.length) {
    summary.textContent = 'Complete these timetable requirements before publishing.';
    const more = data.issues.length - 5;
    teachers.innerHTML = `<ul>${data.issues.slice(0, 5).map(issue => `<li>${escapeHtml(issue)}</li>`).join('')}</ul>`
      + (more > 0 ? `<p>${more} more ${more === 1 ? 'requirement' : 'requirements'} to complete. See the timetable for details.</p>` : '');
    return;
  }
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : (word.endsWith('s') ? 'es' : 's')}`;
  summary.textContent = data.neverPublished
    ? `This is the first publish: faculty will see all ${count(data.classes, 'class')} of this term.`
    : `Since the last publish (${publishedAtLabel(publication)}): ${count(data.added, 'class')} added or moved in, ${count(data.removed, 'class')} removed or moved out.`;
  teachers.innerHTML = data.teachers.length
    ? `<p class="section-caption" style="margin-top:12px;">Timetables that change (${data.teachers.length})</p><p class="text-hint-m0">${data.teachers.map(escapeHtml).join(', ')}</p>`
    : '';
  notify.disabled = !data.mailConfigured || data.teachers.length === 0;
  notify.checked = !notify.disabled;
  document.getElementById('publishNotifyLabel').textContent = !data.mailConfigured
    ? 'Email the teachers whose classes changed (email is not set up on this server)'
    : `Email the ${count(data.teachers.length, 'teacher')} whose classes changed`;
  document.getElementById('btnConfirmPublish').disabled = false;
};

window.closePublishModal = () => closeModal('publishModal');

window.confirmPublish = async function() {
  const { activeTerm } = getActiveAcademicContext();
  const btn = document.getElementById('btnConfirmPublish');
  if (btn.disabled) return;
  btn.disabled = true;
  let body = {};
  let ok = false;
  try {
    const res = await fetch('api/schedules.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      quietFailure: true,
      body: JSON.stringify({ action: 'publish_schedule', term_id: activeTerm.id, notify: document.getElementById('publishNotify').checked, expected_version: activeTerm.scheduleVersion })
    });
    body = await res.json().catch(() => ({}));
    ok = res.ok && body.success;
  } catch (e) {
    body = { error: 'Couldn\'t reach the server, so the timetable wasn\'t published.' };
  }
  btn.disabled = false;
  closePublishModal();
  await loadServerState();
  if (!ok) {
    alert(`The timetable wasn't published.\n\n${body.error || body.message || ''}`);
    return;
  }
  const d = body.data || {};
  const emailed = d.emailed ? ` ${d.emailed} teacher${d.emailed === 1 ? ' was' : 's were'} emailed.` : '';
  const failed = (d.emailErrors || []).length ? `\n\nSome emails couldn't be sent:\n${d.emailErrors.join('\n')}` : '';
  alert(`${termLabelFor(activeTerm.id)} is published. Faculty now see its ${d.classes} classes.${emailed}${failed}`);
};

window.discardUnpublished = async function() {
  const { activeTerm } = getActiveAcademicContext();
  const publication = termPublication(activeTerm.id);
  if (!publication) return;
  closePublishModal();
  const ok = await askConfirm(`Every change made to ${termLabelFor(activeTerm.id)} since it was published (${publishedAtLabel(publication)}) will be undone, so the timetable is back to what faculty see. Undo Last Generate can bring the changes back.`,
    { title: 'Discard the unpublished changes?', confirmLabel: 'Discard Changes', danger: true });
  if (!ok) return;
  const res = await fetch('api/schedules.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'discard_unpublished', term_id: activeTerm.id, expected_version: activeTerm.scheduleVersion })
  });
  await loadServerState();
  if (!res.ok) return;
  const summary = document.getElementById('generateSummary');
  if (summary) summary.hidden = true;
  alert('The unpublished changes were discarded. The timetable is back to the published one.');
};
