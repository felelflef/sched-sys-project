// module 4 — fcc certificates

function renderCertificatePicker(containerId, selected = []) {
  const box = document.getElementById(containerId);
  if (!box) return;
  box.innerHTML = FCC_CERTIFICATES.map(c =>
    `<label class="availability-option" title="Covers ${escapeHtml(certificateScopeLabel(c))}"><input type="checkbox" data-cert="${containerId}" value="${c.id}" ${selected.includes(c.id) ? 'checked' : ''} /> ${escapeHtml(c.name)}</label>`
  ).join('') || '<span style="font-size:0.857rem; color:var(--text-secondary);">No FCC certificates yet. Add them with the FCC Certificates button.</span>';
}

function readCertificatePicker(containerId) {
  return [...document.querySelectorAll(`input[data-cert="${containerId}"]:checked`)].map(i => Number(i.value));
}

// ─── FCC certificate manager ───
window.openCertModal = function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can manage FCC certificates.');
    return;
  }
  resetCertForm();
  renderCertList();
  document.getElementById('certModal').style.display = 'flex';
};

window.closeCertModal = function() {
  document.getElementById('certModal').style.display = 'none';
};

function renderCertAreaPicker(selected = []) {
  document.getElementById('certAreaPicker').innerHTML = DEPARTMENTS.map(dept =>
    `<label class="availability-option"><input type="checkbox" data-group="cert-area" value="${escapeHtml(dept)}" ${selected.includes(dept) ? 'checked' : ''} onchange="renderCertSubjectPicker()" /> ${escapeHtml(dept)}</label>`
  ).join('');
}

// the subjects ticked in "Only selected subjects" (codes in capitals); kept while areas or the search change
let certChosenSubjects = new Set();

function certFormAreas() {
  return [...document.querySelectorAll('input[data-group="cert-area"]:checked')].map(i => i.value);
}

// "Only selected subjects": a checklist of the catalog subjects in the ticked areas, grouped by area
window.renderCertSubjectPicker = function() {
  const chosenMode = document.querySelector('input[name="certScope"]:checked')?.value === 'chosen';
  const wrap = document.getElementById('certSubjectPickerWrap');
  wrap.style.display = chosenMode ? '' : 'none';
  if (!chosenMode) return;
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

// only subjects that are still in a ticked area count
function certChosenInAreas() {
  const areas = certFormAreas();
  return [...certChosenSubjects].filter(code => areas.includes(subjectArea(code))).sort();
}

function updateCertSubjectCount() {
  const count = certChosenInAreas().length;
  document.getElementById('certSubjectCount').textContent = `${count} subject${count === 1 ? '' : 's'} selected`;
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

// draws the fcc certificate list with the subjects each covers and who holds it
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

// fills the certificate form with an existing certificate to edit it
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
  renderFacultyCards();
  renderSubjectTable();
  if (typeof renderSubjectOfferingTable === 'function') renderSubjectOfferingTable();
  if (typeof renderGrid === 'function') renderGrid();
}

// saves the certificate form (save_certificate); if teachers would lose classes they no longer qualify for, asks first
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
  if (!(await askToUnscheduleBroken(lost, `Change ${name}?`, `${name} would no longer cover some subjects its holders teach this term.`))) return;
  MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => !lost.includes(c));
  FCC_CERTIFICATES = updated;
  saveCertificateToServer(cert, !id, lost.length > 0);
  refreshAfterCertificateChange();
};

// deletes a certificate (delete_certificate) after asking; classes its holders lose are listed first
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
  const ok = lost.length > 0
    ? await askToUnscheduleBroken(lost, `Delete ${cert.name}?`, `Teachers rely on ${cert.name} for some of their classes this term.`)
    : await askConfirm(`${cert.name} will be deleted${holders.length ? ` and taken away from ${holders.map(f => f.name).join(', ')}` : ''}.`, { title: 'Delete this certificate?', confirmLabel: 'Delete Certificate', danger: true });
  if (!ok) return;
  MASTER_SCHEDULE_DATA = MASTER_SCHEDULE_DATA.filter(c => !lost.includes(c));
  FCC_CERTIFICATES = remaining;
  holders.forEach(f => { f.certificates = f.certificates.filter(c => c !== id); });
  deleteCertificateFromServer(id, lost.length > 0);
  refreshAfterCertificateChange();
};

// card quick actions: add or remove one FCC certificate
window.toggleAddCertDropdown = function(email, event) {
  if (event) event.stopPropagation();
  const safeId = email.replace(/[^a-zA-Z0-9]/g, '_');
  const container = document.getElementById(`addCertContainer-${safeId}`);
  if (!container) return;
  if (container.style.display === 'block') {
    container.style.display = 'none';
    return;
  }
  const fac = FACULTY.find(f => f.email && f.email.toLowerCase() === email.toLowerCase());
  if (!fac) return;
  const available = FCC_CERTIFICATES.filter(c => !(fac.certificates || []).includes(c.id));
  container.innerHTML = available.length === 0
    ? '<div style="font-size:0.857rem; color:var(--text-secondary); padding:4px;">This teacher already holds every certificate. Make new ones with the FCC Certificates button.</div>'
    : `<div style="background:#F8FAFD; border:1px solid #DDD6FE; border-radius:6px; padding:6px 8px; margin-top:4px;">
        <div id="selectAddCert-${safeId}" class="availability-options" style="margin-bottom:6px;">
          ${available.map(c => `<label class="availability-option" title="Covers ${escapeHtml(certificateScopeLabel(c))}"><input type="checkbox" value="${c.id}" /> ${escapeHtml(c.name)}</label>`).join('')}
        </div>
        <div style="display:flex; gap:6px; justify-content:flex-end;">
          <button class="btn btn-outline btn-sm" onclick="toggleAddCertDropdown(${jsArg(fac.email)})">Cancel</button>
          <button class="btn btn-primary btn-sm" onclick="confirmAddFacultyCert(${jsArg(fac.email)})">Add selected</button>
        </div>
      </div>`;
  container.style.display = 'block';
};

// gives a teacher the ticked certificates and saves them with save_faculty_qualifications
window.confirmAddFacultyCert = function(email) {
  const safeId = email.replace(/[^a-zA-Z0-9]/g, '_');
  const picker = document.getElementById(`selectAddCert-${safeId}`);
  const ids = picker ? [...picker.querySelectorAll('input[type="checkbox"]:checked')].map(cb => Number(cb.value)) : [];
  if (ids.length === 0) {
    alert('Tick at least one certificate to add.');
    return;
  }
  const fac = FACULTY.find(f => f.email && f.email.toLowerCase() === email.toLowerCase());
  if (!fac) return;
  fac.certificates = [...new Set([...(fac.certificates || []), ...ids])];
  if (typeof saveStateToStorage === 'function') saveStateToStorage();
  saveFacultyQualifications(fac);
  renderFacultyCards();
  if (typeof renderGrid === 'function') renderGrid();
};

// takes a certificate from a teacher; asks first if they'd lose classes, then saves with save_faculty_qualifications
window.removeFacultyCertificate = async function(email, certId, event) {
  if (event) event.stopPropagation();
  const fac = FACULTY.find(f => f.email && f.email.toLowerCase() === email.toLowerCase());
  if (!fac) return;
  const kept = (fac.certificates || []).filter(id => id !== certId);
  const removal = await confirmClassRemoval(classesLosingQualification({ fac: { email: fac.email, certificates: kept } }));
  if (!removal) return;
  fac.certificates = kept;
  if (typeof saveStateToStorage === 'function') saveStateToStorage();
  saveFacultyQualifications(fac, removal.removeClasses);
  renderFacultyCards();
  if (typeof renderGrid === 'function') renderGrid();
};
