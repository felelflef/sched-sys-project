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

let publishReview = null;

function matchesPublishReview(review) {
  const { activeTerm } = getActiveAcademicContext();
  return activeTerm.id === review.termId && activeTerm.scheduleVersion === review.version;
}

function showStalePublishReview() {
  publishReview = null;
  document.getElementById('btnConfirmPublish').disabled = true;
  document.getElementById('btnDiscardUnpublished').style.display = 'none';
  document.getElementById('publishRequirements').replaceChildren();
  document.getElementById('publishDetails').hidden = false;
  document.getElementById('publishSummary').textContent = 'The timetable changed. Close and reopen Publish to review the latest draft.';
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
  const review = { termId: activeTerm.id, version: null, force: false };
  publishReview = review;
  const publication = termPublication(activeTerm.id);
  const details = document.getElementById('publishDetails');
  const summary = document.getElementById('publishSummary');
  const requirements = document.getElementById('publishRequirements');
  const confirm = document.getElementById('btnConfirmPublish');
  document.getElementById('publishTermName').textContent = termLabelFor(activeTerm.id);
  details.hidden = false;
  summary.textContent = 'Checking timetable requirements.';
  requirements.innerHTML = '';
  document.getElementById('btnDiscardUnpublished').style.display = publication && hasUnpublishedChanges(activeTerm) ? '' : 'none';
  confirm.textContent = 'Publish';
  confirm.disabled = true;
  document.getElementById('publishModal').style.display = 'flex';

  let data;
  try {
    await flushScheduleSave();
    if (publishReview !== review) return;
    const res = await fetch(`api/schedules.php?action=publish_preview&term_id=${review.termId}`, { headers: { 'Accept': 'application/json' }, cache: 'no-store' });
    if (res.ok) data = (await res.json()).data;
  } catch (e) {
    data = null;
  }
  if (publishReview !== review) return;
  if (!Array.isArray(data?.issues) || data.term_id !== review.termId || !Number.isSafeInteger(data.schedule_version)) {
    summary.textContent = 'Couldn\'t check the timetable. Close this dialog and try again.';
    return;
  }
  review.version = data.schedule_version;
  if (!matchesPublishReview(review)) {
    showStalePublishReview();
    await loadServerState();
    return;
  }
  if (data.issues.length) {
    review.force = true;
    summary.textContent = 'There are timetable warnings to review. You can still publish anyway.';
    const more = data.issues.length - 5;
    requirements.innerHTML = `<ul>${data.issues.slice(0, 5).map(issue => `<li>${escapeHtml(issue)}</li>`).join('')}</ul>`
      + (more > 0 ? `<p>${more} more ${more === 1 ? 'warning' : 'warnings'} to review. See the timetable for details.</p>` : '');
    confirm.textContent = 'Publish Anyway';
    confirm.disabled = false;
    return;
  }
  details.hidden = true;
  confirm.disabled = false;
};

window.closePublishModal = () => {
  publishReview = null;
  closeModal('publishModal');
};

window.confirmPublish = async function() {
  const review = publishReview;
  const btn = document.getElementById('btnConfirmPublish');
  if (!canPublish() || btn.disabled || !review || review.version === null) return;
  btn.disabled = true;
  let body = {};
  let ok = false;
  try {
    await flushScheduleSave();
    if (publishReview !== review) return;
    if (!matchesPublishReview(review)) {
      showStalePublishReview();
      return;
    }
    const payload = { action: 'publish_schedule', term_id: review.termId, expected_version: review.version };
    if (review.force) payload.force = true;
    const res = await fetch('api/schedules.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      quietFailure: true,
      body: JSON.stringify(payload)
    });
    body = await res.json().catch(() => ({}));
    ok = res.ok && body.success;
  } catch (e) {
    body = { error: 'Couldn\'t reach the server, so the timetable wasn\'t published.' };
  }
  if (publishReview === review) closePublishModal();
  await loadServerState();
  if (!ok) {
    alert(`The timetable wasn't published.\n\n${body.error || body.message || ''}`);
    return;
  }
  alert(`${termLabelFor(review.termId)} timetable published.`);
};

let discardUnpublishedBusy = false;
window.discardUnpublished = async function() {
  if (discardUnpublishedBusy) return;
  const { activeTerm } = getActiveAcademicContext();
  const publication = termPublication(activeTerm.id);
  if (!publication) return;
  closePublishModal();
  const ok = await askConfirm(`Every change made to ${termLabelFor(activeTerm.id)} since it was published (${publishedAtLabel(publication)}) will be undone, so the timetable is back to what faculty see. Undo Last Generate can bring the changes back.`,
    { title: 'Discard the unpublished changes?', confirmLabel: 'Discard Changes', danger: true });
  if (!ok) return;
  discardUnpublishedBusy = true;
  try {
    if (typeof flushScheduleSave === 'function') await flushScheduleSave();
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
  } finally {
    discardUnpublishedBusy = false;
  }
};
