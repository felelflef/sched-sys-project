function renderCertificatePicker(containerId, selected = []) {
  const box = document.getElementById(containerId);
  const dept = document.getElementById('changeFacultyDeptSelect').value;
  const matches = c => c.areas.includes(dept);
  const sorted = [...FCC_CERTIFICATES].sort((a,b) => Number(matches(b)) - Number(matches(a)) || a.name.localeCompare(b.name));
  box.innerHTML = sorted.map(c => {
    const scope = certificateScopeLabel(c);
    const search = [c.name,...c.areas,...(c.subjects || [])].join(' ').toLowerCase();
    return `<label data-search="${escapeHtml(search)}">
      <input type="checkbox" data-cert="${containerId}" value="${c.id}" ${selected.includes(c.id) ? 'checked' : ''}>
      <span>${escapeHtml(c.name)} ${matches(c) ? '<b>Department match</b>' : ''}<small>${escapeHtml(scope)}</small></span></label>`;
  }).join('');
  box.onchange = renderProfileTags;
  renderProfileTags();
  filterProfileCertificates();
}

function refreshProfileCertificates() {
  renderCertificatePicker('changeFacultyCertPicker', readCertificatePicker('changeFacultyCertPicker'));
}

function renderProfileTags() {
  const tags = document.getElementById('facultyCertTags');
  tags.replaceChildren();
  for (const input of document.querySelectorAll('#changeFacultyCertPicker input:checked')) {
    const button = document.createElement('button');
    button.type = 'button';
    const name = FCC_CERTIFICATES.find(c => c.id === Number(input.value)).name;
    button.textContent = name + ' ×';
    button.setAttribute('aria-label', 'Remove ' + name);
    button.onclick = () => { input.checked = false; renderProfileTags(); };
    tags.append(button);
  }
  if (!tags.childElementCount) tags.textContent = 'Select a certificate to enable automatic assignment.';
}

function filterProfileCertificates() {
  const query = document.getElementById('facultyCertSearch').value.trim().toLowerCase();
  const labels = document.querySelectorAll('#changeFacultyCertPicker label');
  for (const label of labels) label.hidden = !label.dataset.search.includes(query);
  document.getElementById('facultyCertEmpty').hidden = [...labels].some(label => !label.hidden);
}

function readCertificatePicker(containerId) {
  return [...document.querySelectorAll(`input[data-cert="${containerId}"]:checked`)].map(i => Number(i.value));
}

window.openCertModal = function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can manage FCC certificates.');
    return;
  }
  resetCertForm();
  renderCertList();
  document.getElementById('certModal').style.display = 'flex';
};

window.closeCertModal = () => closeModal('certModal');

function renderCertAreaPicker(selected = []) {
  document.getElementById('certAreaPicker').innerHTML = DEPARTMENTS.map(dept =>
    `<label class="availability-option"><input type="checkbox" data-group="cert-area" value="${escapeHtml(dept)}" ${selected.includes(dept) ? 'checked' : ''} onchange="renderCertSubjectPicker()" /> ${escapeHtml(dept)}</label>`
  ).join('');
}

let certChosenSubjects = new Set();

function certFormAreas() {
  return [...document.querySelectorAll('input[data-group="cert-area"]:checked')].map(i => i.value);
}

window.renderCertSubjectPicker = function() {
  const chosenMode = document.querySelector('input[name="certScope"]:checked')?.value === 'chosen';
  const wrap = document.getElementById('certSubjectPickerWrap');
  wrap.style.display = chosenMode ? '' : 'none';
  if (!chosenMode) {
    updateCertSubjectCount();
    return;
  }
  const areas = certFormAreas();
  const query = document.getElementById('certSubjectSearch').value.trim().toLowerCase();
  const list = document.getElementById('certSubjectPicker');
  if (areas.length === 0) {
    list.innerHTML = '<p class="cert-subject-empty">Tick a subject area above to list its subjects.</p>';
  } else {
    list.innerHTML = areas.map(area => {
      const subjects = SUBJECTS.filter(s => s.dept === area)
        .filter(s => !query || `${s.code} ${s.title || ''}`.toLowerCase().includes(query))
        .sort((a, b) => a.code.localeCompare(b.code));
      if (subjects.length === 0) return query ? '' : `<div class="cert-subject-group"><div class="cert-subject-area">${escapeHtml(area)}</div><p class="cert-subject-empty">No catalog subjects in this area yet.</p></div>`;
      return `<div class="cert-subject-group"><div class="cert-subject-area">${escapeHtml(area)}</div>${subjects.map(s => {
        const code = s.code.trim().toUpperCase();
        return `<label class="cert-subject-item"><input type="checkbox" data-group="cert-subject" value="${escapeHtml(code)}" ${certChosenSubjects.has(code) ? 'checked' : ''}
          onchange="toggleCertSubject(this.value, this.checked)" /> <strong>${escapeHtml(s.code)}</strong> <span>${escapeHtml(s.title || '')}</span></label>`;
      }).join('')}</div>`;
    }).join('') || '<p class="cert-subject-empty">No subjects match that search.</p>';
  }
  updateCertSubjectCount();
};

window.toggleCertSubject = function(code, checked) {
  if (checked) certChosenSubjects.add(code); else certChosenSubjects.delete(code);
  updateCertSubjectCount();
};

function certChosenInAreas() {
  const areas = certFormAreas();
  return [...certChosenSubjects].filter(code => areas.includes(subjectArea(code))).sort();
}

function updateCertSubjectCount() {
  const areas = certFormAreas();
  const chosen = document.querySelector('input[name="certScope"]:checked')?.value === 'chosen';
  const count = certChosenInAreas().length;
  const catalogCount = SUBJECTS.filter(s => areas.includes(s.dept)).length;
  const hidden = [...certChosenSubjects].filter(code => !areas.includes(subjectArea(code)));
  document.getElementById('certSubjectCount').textContent = count + ' selected';
  const preview = document.getElementById('certCoveragePreview');
  preview.textContent = !areas.length ? 'Choose at least one subject area.'
    : chosen ? count + ' of ' + catalogCount + ' catalog subjects selected.' +
      (hidden.length ? ' Saving will remove ' + hidden.join(', ') + ' from this certificate.' : '')
    : 'Covers all ' + catalogCount + ' current subjects and future subjects in these areas.';
}

function setCertScope(subjects) {
  certChosenSubjects = new Set(subjects || []);
  document.querySelector(`input[name="certScope"][value="${certChosenSubjects.size ? 'chosen' : 'all'}"]`).checked = true;
  document.getElementById('certSubjectSearch').value = '';
  renderCertSubjectPicker();
}

function resetCertForm() {
  document.getElementById('certEditId').value = '';
  document.getElementById('certNameInput').value = '';
  document.getElementById('certFormTitle').textContent = 'New certificate';
  document.getElementById('certSubmitBtn').textContent = '+ Add Certificate';
  document.getElementById('certCancelEditBtn').style.display = 'none';
  renderCertAreaPicker();
  setCertScope([]);
}

function renderCertList() {
  const box = document.getElementById('certListContainer');
  if (!box) return;
  box.innerHTML = FCC_CERTIFICATES.map(c => {
    const holders = FACULTY.filter(f => (f.certificates || []).includes(c.id)).map(f => f.name);
    const covered = SUBJECTS.filter(s => certificateCovers(c, s.code, s.dept));
    const chosen = (c.subjects || []).length > 0;
    const coverText = chosen
      ? `Covers only ${covered.length} chosen subject${covered.length === 1 ? '' : 's'} in ${c.areas.join(', ')}: ${covered.map(s => s.code).join(', ') || 'none in the catalog now'}`
      : `Covers every subject in ${c.areas.join(', ')} · ${covered.length} catalog subject${covered.length === 1 ? '' : 's'}`;
    return `<div style="display:flex; align-items:center; justify-content:space-between; padding:10px 14px; background:#F8FAFD; border:1px solid var(--border-subtle); border-radius:8px; gap:8px;">
      <div style="flex:1; min-width:0;">
        <div style="font-weight:600; font-size:0.929rem; color:var(--text-primary);">${escapeHtml(c.name)}</div>
        <div style="font-size:0.857rem; color:var(--text-secondary);">${escapeHtml(coverText)}</div>
        <div style="font-size:0.857rem; color:var(--text-secondary);">${holders.length ? `Held by ${escapeHtml(holders.join(', '))}` : 'No holders yet: give it to teachers in Edit Profile'}</div>
      </div>
      <div style="display:flex; gap:6px;">
        <button class="btn btn-outline btn-sm" onclick="editCertificate(${c.id})">Edit</button>
        <button class="btn btn-danger btn-sm" onclick="deleteCertificate(${c.id})">Delete</button>
      </div>
    </div>`;
  }).join('') || '<div style="font-size:0.857rem; color:var(--text-secondary);">No certificates yet.</div>';
}

window.editCertificate = function(id) {
  const cert = FCC_CERTIFICATES.find(c => c.id === id);
  if (!cert) return;
  document.getElementById('certEditId').value = cert.id;
  document.getElementById('certNameInput').value = cert.name;
  document.getElementById('certFormTitle').textContent = `Edit ${cert.name}`;
  document.getElementById('certSubmitBtn').textContent = 'Save Certificate';
  document.getElementById('certCancelEditBtn').style.display = '';
  renderCertAreaPicker(cert.areas);
  setCertScope(cert.subjects || []);
  document.getElementById('certNameInput').focus();
};

function refreshAfterCertificateChange() {
  saveStateToStorage();
  resetCertForm();
  renderCertList();
  if (document.getElementById('changeFacultyDeptModal').style.display === 'flex') refreshProfileCertificates();
  if (document.getElementById('subjectModal').style.display === 'flex') renderSubjectCertLink();
  renderFacultyCards();
  renderSubjectTable();
  if (typeof renderSubjectOfferingTable === 'function') renderSubjectOfferingTable();
  if (typeof renderGrid === 'function') renderGrid();
}

window.submitCertificate = async function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can manage FCC certificates.');
    return;
  }
  const id = parseInt(document.getElementById('certEditId').value, 10) || 0;
  const name = document.getElementById('certNameInput').value.trim().replace(/\s+/g, ' ');
  const areas = [...document.querySelectorAll('input[data-group="cert-area"]:checked')].map(i => i.value);
  if (!name) {
    alert('Please name the certificate, for example FCC - IT / CS.');
    return;
  }
  const nameProblem = name.length > 60 ? 'Certificate name must be 60 characters or fewer.' : INPUT_RULES.text('Certificate name', name);
  if (nameProblem) {
    alert(nameProblem);
    return;
  }
  if (areas.length === 0) {
    alert('Tick at least one subject area the certificate covers.');
    return;
  }
  const chosenMode = document.querySelector('input[name="certScope"]:checked')?.value === 'chosen';
  const subjects = chosenMode ? certChosenInAreas() : [];
  if (chosenMode && subjects.length === 0) {
    alert('Tick at least one subject, or choose "All subjects in these areas".');
    return;
  }
  if (FCC_CERTIFICATES.some(c => c.id !== id && c.name.toLowerCase() === name.toLowerCase())) {
    alert('Another certificate already has that name.');
    return;
  }
  const newId = FCC_CERTIFICATES.reduce((max, c) => Math.max(max, c.id), 0) + 1;
  const cert = { id: id || newId, name, areas, subjects };
  const updated = id ? FCC_CERTIFICATES.map(c => c.id === id ? cert : c) : [...FCC_CERTIFICATES, cert];
  const lost = id ? classesLosingQualification({ certs: updated }) : [];
  if (lost.length) return showFacultyConflicts(lost, 'This change would remove FCC coverage.');
  const previous = FCC_CERTIFICATES.find(c => c.id === id);
  if (previous) {
    const removed = SUBJECTS.filter(s => certificateCovers(previous, s.code, s.dept) && !certificateCovers(cert, s.code, s.dept));
    const expanded = !chosenMode && previous.subjects?.length;
    const added = SUBJECTS.filter(s => certificateCovers(cert, s.code, s.dept) && !certificateCovers(previous, s.code, s.dept));
    const changes = [];
    if (expanded) changes.push('This will cover all current and future subjects in ' + areas.join(', ') + '.');
    if (added.length) changes.push('Newly covered subjects include ' + added.slice(0, 10).map(s => s.code).join(', ') + (added.length > 10 ? ' and ' + (added.length - 10) + ' more.' : '.'));
    if (removed.length) changes.push('Coverage will end for ' + removed.slice(0, 10).map(s => s.code).join(', ') + (removed.length > 10 ? ' and ' + (removed.length - 10) + ' more.' : '.'));
    if (changes.length && !await askConfirm(changes.join('\n'), { title: 'Change FCC coverage?', confirmLabel: 'Save Certificate' })) return;
  }
  const response = await saveCertificateToServer(cert, !id);
  if (!response?.ok) return;
  if (!IS_STANDALONE) {
    const result = await response.json().catch(() => null);
    const savedId = Number(result?.data?.cert_id ?? result?.cert_id);
    if (!result?.success || !savedId) return alert(result?.error || 'Could not confirm the saved certificate.');
    cert.id = savedId;
  }
  FCC_CERTIFICATES = updated;
  refreshAfterCertificateChange();
};

window.deleteCertificate = async function(id) {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can manage FCC certificates.');
    return;
  }
  const cert = FCC_CERTIFICATES.find(c => c.id === id);
  if (!cert) return;
  const remaining = FCC_CERTIFICATES.filter(c => c.id !== id);
  const lost = classesLosingQualification({ certs: remaining });
  const holders = FACULTY.filter(f => (f.certificates || []).includes(id));
  if (lost.length) return showFacultyConflicts(lost, 'Deleting this certificate would remove FCC coverage.');
  const ok = await askConfirm(`${cert.name} will be deleted${holders.length ? ` and taken away from ${holders.map(f => f.name).join(', ')}` : ''}.`, { title: 'Delete this certificate?', confirmLabel: 'Delete Certificate', danger: true });
  if (!ok) return;
  const response = await deleteCertificateFromServer(id);
  if (!response?.ok || (!IS_STANDALONE && !(await response.json().catch(() => null))?.success)) return;
  FCC_CERTIFICATES = remaining;
  holders.forEach(f => { f.certificates = f.certificates.filter(c => c !== id); });
  refreshAfterCertificateChange();
};
