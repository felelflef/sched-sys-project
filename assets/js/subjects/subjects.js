// module — subject catalog & curriculum management

function renderSubjectDeptFilterOptions() {
  const select = document.getElementById('subjectDeptFilter');
  if (!select) return;
  fillDepartmentSelect(select, select.value, '<option value="all">All Subject Areas</option>');
}

// fills the subject code suggestions used by the class forms
function renderSubjectDatalist() {
  const dl = document.getElementById('subjectDatalist');
  if (!dl) return;
  dl.innerHTML = '';
  SUBJECTS.forEach(s => {
    const opt = document.createElement('option');
    opt.value = s.code;
    opt.label = `${s.title} (${s.dept})`;
    dl.appendChild(opt);
  });
}

// draws the subject catalog table with each subject's department, units, level and terms offered
function renderSubjectTable() {
  const tbody = document.getElementById('subjectTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  const isAdmin = canManageData();
  const btnAdd = document.getElementById('btnAddSubject');
  if (btnAdd) {
    btnAdd.style.display = isAdmin ? 'inline-flex' : 'none';
  }
  const btnImport = document.getElementById('btnImportSubjects');
  if (btnImport) {
    btnImport.style.display = isAdmin ? 'inline-flex' : 'none';
  }

  renderSubjectSetTable();
  showCatalogTab(catalogTab);

  const filterVal = document.getElementById('subjectDeptFilter')?.value || 'all';
  const levelFilter = document.getElementById('subjectLevelFilter')?.value || 'all';
  const searchVal = (document.getElementById('subjectSearchInput')?.value || '').trim().toLowerCase();

  const filtered = SUBJECTS.filter(s => {
    // department / eligibility filter
    let matchDept = true;
    if (filterVal !== 'all') {
      matchDept = s.dept === filterVal;
    }

    // search filter
    let matchSearch = true;
    if (searchVal) {
      matchSearch = s.code.toLowerCase().includes(searchVal) || s.title.toLowerCase().includes(searchVal);
    }

    return matchDept && matchSearch && (levelFilter === 'all' || catalogFitsLevel(s, levelFilter));
  });

  // a subject for both levels counts under college and under senior high school
  const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
  setText('statTotalSubjects', SUBJECTS.length);
  setText('statCollegeSubjects', SUBJECTS.filter(s => catalogFitsLevel(s, 'tertiary')).length);
  setText('statShsSubjects', SUBJECTS.filter(s => catalogFitsLevel(s, 'shs')).length);
  setText('statSubjectSets', SUBJECT_SETS.length);
  setText('subjectSummaryText', filtered.length === SUBJECTS.length
    ? `${SUBJECTS.length} subjects with their subject areas, FCC certificates and units`
    : `Showing ${filtered.length} of ${SUBJECTS.length} subjects`);

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" style="text-align:center; padding:32px 16px; color:var(--text-secondary);">
          No subjects found matching the selected criteria.
        </td>
      </tr>
    `;
    return;
  }

  const sortChoice = document.getElementById('subjectSortSelect')?.value || 'az';
  sortByChoice(filtered, sortChoice, s => s.addedOrder, s => s.code).forEach(subj => {
    const tr = document.createElement('tr');

    const actionButtons = isAdmin
      ? `<button class="btn btn-outline btn-sm" style="margin-right:4px;" onclick="openEditSubjectModal(${jsArg(subj.code)})">Edit</button>
         <button class="btn btn-danger btn-sm" onclick="promptDeleteSubject(${jsArg(subj.code)})">Delete</button>`
      : `<span style="font-size:0.857rem; color:var(--text-secondary);">&mdash;</span>`;

    tr.innerHTML = `
      <td style="font-weight:700; color:var(--accent-primary);">${escapeHtml(subj.code)}</td>
      <td>
        <div style="font-weight:600; color:var(--text-primary); font-size:0.929rem;">${escapeHtml(subj.title)}</div>
      </td>
      <td><span class="badge" style="${catalogLevel(subj) === 'shs' ? 'background:#F3E8FF; color:#6B21A8;' : catalogLevel(subj) === 'both' ? 'background:#FEF3C7; color:#92400E;' : 'background:#DBEAFE; color:#1E40AF;'} font-size:0.857rem;">${CATALOG_LEVEL_NAMES[catalogLevel(subj)]}</span></td>
      <td><span class="badge" style="background:#F8FAFC; border:1px solid var(--border-subtle); color:var(--text-primary);">${escapeHtml(subj.dept)}</span></td>
      <td>${subjectCertificatesHtml(subj.code, subj.dept)}</td>
      <td style="text-align:center; font-weight:600;">${subj.units || 3}</td>
      <td style="text-align:right;">${actionButtons}</td>
    `;
    tbody.appendChild(tr);
  });
}

// a subject is linked to the FCC certificates that cover it (its whole area, or the subject itself when chosen);
// their holders may teach it
function certificatesCoveringSubject(code, area) {
  return FCC_CERTIFICATES.filter(c => certificateCovers(c, code, area));
}
function certificateHolderCount(cert) {
  return FACULTY.filter(f => (f.certificates || []).includes(cert.id)).length;
}
function subjectCertificatesHtml(code, area) {
  const certs = certificatesCoveringSubject(code, area);
  if (certs.length === 0) return '<span style="font-size:0.857rem; color:var(--danger); font-weight:600;">No certificate covers this subject</span>';
  return `<div class="qual-tags">${certs.map(c => {
    const holders = certificateHolderCount(c);
    return `<span class="qual-tag locked" style="background:#F5F3FF; color:#6D28D9; border:1px solid #DDD6FE; font-weight:600;" title="${holders} teacher${holders === 1 ? '' : 's'} hold this certificate">${escapeHtml(c.name)}</span>`;
  }).join('')}</div>`;
}
// the line under subject area in the subject form
function renderSubjectCertLink() {
  const box = document.getElementById('subjectCertLink');
  const area = document.getElementById('subjectDeptSelect')?.value || '';
  const code = document.getElementById('subjectCodeInput')?.value || '';
  if (!box) return;
  const certs = certificatesCoveringSubject(code, area);
  box.innerHTML = certs.length === 0
    ? `<span style="color:var(--danger); font-weight:600;">No FCC certificate covers this subject in ${escapeHtml(area)} yet, so no one can teach it. Create or edit one with the FCC Certificates button in Faculty Profiles.</span>`
    : `<span style="color:#6D28D9;">Covered by: ${certs.map(c => {
        const holders = certificateHolderCount(c);
        return `<strong>${escapeHtml(c.name)}</strong> · ${holders} teacher${holders === 1 ? '' : 's'} hold${holders === 1 ? 's' : ''} it`;
      }).join('; ')}</span>`;
}

// moving a catalog subject to another area must not strand classes taught through a certificate for its old area
function areaChangeProblem(code, newArea) {
  const subj = SUBJECTS.find(s => s.code.toUpperCase() === code.toUpperCase());
  if (!subj || subj.dept === newArea) return null;
  const oldArea = subj.dept;
  subj.dept = newArea;
  const stillQualified = new Set(currentAndOverlappingClasses().filter(c => (c.subjectCode || '').toUpperCase() === code.toUpperCase())
    .filter(c => { const fac = FACULTY.find(f => f.name === c.instructor); return fac && isFacultyQualified(fac, code); }));
  subj.dept = oldArea;
  const lost = currentAndOverlappingClasses().filter(c => (c.subjectCode || '').toUpperCase() === code.toUpperCase() && !stillQualified.has(c))
    .filter(c => { const fac = FACULTY.find(f => f.name === c.instructor); return fac && isFacultyQualified(fac, code); });
  if (lost.length === 0) return null;
  const names = [...new Set(lost.map(c => c.instructor))].join(', ');
  return `${names} teach${lost.length === 1 && !names.includes(',') ? 'es' : ''} ${code} through an FCC certificate for ${oldArea}. Moving ${code} to ${newArea} would leave ${lost.length === 1 ? 'that class' : 'those classes'} without a qualified teacher. Give them a certificate covering ${newArea} or reassign the classes first.`;
}

// opens the catalog subject form empty
window.openAddSubjectModal = function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can add subjects.');
    return;
  }
  document.getElementById('subjectModalTitle').textContent = 'Add Subject to Catalog';
  document.getElementById('subjectEditOriginalCode').value = '';
  document.getElementById('subjectCodeInput').value = '';
  document.getElementById('subjectCodeInput').disabled = false;
  document.getElementById('subjectTitleInput').value = '';
  document.getElementById('subjectUnitsInput').value = '3';
  document.getElementById('subjectLevelSelect').value = 'tertiary';

  const deptSelect = document.getElementById('subjectDeptSelect');
  fillDepartmentSelect(deptSelect);
  deptSelect.value = DEPARTMENTS[0];
  renderSubjectCertLink();

  document.getElementById('subjectModalSubmitBtn').textContent = 'Add Subject';
  document.getElementById('subjectModal').style.display = 'flex';
};

// opens the catalog subject form filled with a subject's details
window.openEditSubjectModal = function(code) {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can edit subjects.');
    return;
  }
  const subj = SUBJECTS.find(s => s.code.toLowerCase() === code.toLowerCase());
  if (!subj) return;

  document.getElementById('subjectModalTitle').textContent = `Edit Subject (${subj.code})`;
  document.getElementById('subjectEditOriginalCode').value = subj.code;
  document.getElementById('subjectCodeInput').value = subj.code;
  document.getElementById('subjectCodeInput').disabled = true;
  document.getElementById('subjectTitleInput').value = subj.title;
  document.getElementById('subjectUnitsInput').value = subj.units || 3;
  document.getElementById('subjectLevelSelect').value = catalogLevel(subj);

  fillDepartmentSelect(document.getElementById('subjectDeptSelect'), subj.dept);
  renderSubjectCertLink();

  document.getElementById('subjectModalSubmitBtn').textContent = 'Save Changes';
  document.getElementById('subjectModal').style.display = 'flex';
};

window.closeSubjectModal = function() {
  document.getElementById('subjectModal').style.display = 'none';
};

// saves a catalog subject (save_catalog_subject); checks code, title, units and department first
window.submitSubjectForm = async function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can save subjects.');
    closeSubjectModal();
    return;
  }
  const origCode = document.getElementById('subjectEditOriginalCode').value;
  const code = document.getElementById('subjectCodeInput').value.trim().toUpperCase();
  const title = document.getElementById('subjectTitleInput').value.trim();
  const units = parseInt(document.getElementById('subjectUnitsInput').value, 10) || 3;
  const dept = document.getElementById('subjectDeptSelect').value;
  const level = document.getElementById('subjectLevelSelect').value;

  if (!code) {
    alert('Please enter a course code.');
    return;
  }
  if (!title) {
    alert('Please enter a subject title.');
    return;
  }

  const subjectProblem = INPUT_RULES.code('Course code', code) || INPUT_RULES.text('Subject title', title)
    || INPUT_RULES.int('Units', document.getElementById('subjectUnitsInput').value, 1, 6);
  if (subjectProblem) {
    alert(subjectProblem);
    return;
  }

  const areaProblem = origCode ? areaChangeProblem(origCode, dept) : null;
  if (areaProblem) {
    alert(areaProblem);
    return;
  }
  if (origCode) {
    // edit existing
    const subj = SUBJECTS.find(s => s.code.toLowerCase() === origCode.toLowerCase());
    if (subj) {
      subj.title = title;
      subj.units = units;
      subj.dept = dept;
      subj.level = level;
      saveCatalogSubject(subj);
    }
  } else {
    // add new
    if (SUBJECTS.some(s => s.code.toLowerCase() === code.toLowerCase())) {
      alert(`Subject code ${code} already exists in the catalog.`);
      return;
    }
    SUBJECTS.push({
      code,
      title,
      dept,
      units,
      level
    });
    saveCatalogSubject(SUBJECTS[SUBJECTS.length - 1]);
  }

  saveStateToStorage();
  closeSubjectModal();
  renderSubjectTable();
  renderSubjectDatalist();
};

// opens the remove subject window, listing where the subject is still used
window.promptDeleteSubject = function(code) {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can remove subjects.');
    return;
  }
  const subj = SUBJECTS.find(s => s.code.toLowerCase() === code.toLowerCase());
  if (!subj) return;

  document.getElementById('deleteSubjectTargetCode').value = subj.code;
  document.getElementById('deleteSubjectCodeDisplay').textContent = subj.code;
  document.getElementById('deleteSubjectTitleDisplay').textContent = `${subj.title} \u2022 ${subj.dept}`;
  document.getElementById('deleteSubjectModal').style.display = 'flex';
};

window.closeDeleteSubjectModal = function() {
  document.getElementById('deleteSubjectModal').style.display = 'none';
};

// removes a catalog subject (delete_catalog_subject)
window.confirmDeleteSubject = function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can remove subjects.');
    return;
  }
  const code = document.getElementById('deleteSubjectTargetCode').value;
  // an FCC certificate only covers catalog subjects, so its holders would lose these classes (the server refuses the same)
  const certTaught = currentAndOverlappingClasses().filter(c => (c.subjectCode || '').toUpperCase() === code.toUpperCase())
    .filter(c => { const fac = FACULTY.find(f => f.name === c.instructor); return fac && isFacultyQualified(fac, code); });
  if (certTaught.length > 0) {
    const names = [...new Set(certTaught.map(c => c.instructor))].join(', ');
    alert(`${names} teach${names.includes(',') ? '' : 'es'} ${code} through an FCC certificate, which only covers catalog subjects. Reassign ${certTaught.length === 1 ? 'that class' : 'those classes'} before removing ${code}. No changes were made.`);
    return;
  }
  SUBJECTS = SUBJECTS.filter(s => s.code.toLowerCase() !== code.toLowerCase());
  deleteCatalogSubject(code);

  saveStateToStorage();
  closeDeleteSubjectModal();
  renderSubjectTable();
  renderSubjectDatalist();
};
