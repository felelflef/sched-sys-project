function renderSubjectDeptFilterOptions() {
  const select = document.getElementById('subjectDeptFilter');
  if (!select) return;
  fillDepartmentSelect(select, select.value, '<option value="all">All Subject Areas</option>');
}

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

  showCatalogTab(catalogTab);

  const filterVal = document.getElementById('subjectDeptFilter')?.value || 'all';
  const levelFilter = document.getElementById('subjectLevelFilter')?.value || 'all';
  const searchVal = (document.getElementById('subjectSearchInput')?.value || '').trim().toLowerCase();

  const uncovered = document.getElementById('catalogUncovered')?.checked;
  const counts = new Map(SUBJECTS.map(s=>[s,FACULTY.filter(f=>isFacultyQualified(f,s.code) &&
    ['tertiary','shs'].some(level=>(levelFilter==='all'||levelFilter===level) && catalogFitsLevel(s,level) && facultyTeachesLevel(f,level))).length]));
  const filtered = SUBJECTS.filter(s => {
    let matchDept = true;
    if (filterVal !== 'all') {
      matchDept = s.dept === filterVal;
    }

    let matchSearch = true;
    if (searchVal) {
      matchSearch = s.code.toLowerCase().includes(searchVal) || s.title.toLowerCase().includes(searchVal);
    }

    return (!uncovered || !counts.get(s)) && matchDept && matchSearch && (levelFilter === 'all' || catalogFitsLevel(s, levelFilter));
  });

  setText('statTotalSubjects', SUBJECTS.length);
  setText('statCollegeSubjects', SUBJECTS.filter(s => catalogFitsLevel(s, 'tertiary')).length);
  setText('statShsSubjects', SUBJECTS.filter(s => catalogFitsLevel(s, 'shs')).length);
  setText('statSubjectSets', SUBJECT_SETS.length);
  setText('catalogSetCount', SUBJECT_SETS.length);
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

  const holderCounts = new Map();
  FACULTY.forEach(f => (f.certificates || []).forEach(id => holderCounts.set(id, (holderCounts.get(id) || 0) + 1)));

  const sortChoice = document.getElementById('subjectSortSelect')?.value || 'az';
  tbody.innerHTML = sortByChoice(filtered, sortChoice, s => s.addedOrder, s => s.code).map(subj => {
    const actionButtons = isAdmin
      ? `<button class="btn btn-outline btn-sm" style="margin-right:4px;" onclick="openEditSubjectModal(${jsArg(subj.code)})">Edit</button>
         <button class="btn btn-danger btn-sm" onclick="promptDeleteSubject(${jsArg(subj.code)})">Delete</button>`
      : `<span style="font-size:0.857rem; color:var(--text-secondary);">&mdash;</span>`;

    return `<tr>
      <td style="font-weight:700; color:var(--accent-primary);">${escapeHtml(subj.code)}</td>
      <td>
        <div style="font-weight:600; color:var(--text-primary); font-size:0.929rem;">${escapeHtml(subj.title)}</div>
      </td>
      <td><span class="badge" style="${catalogLevel(subj) === 'shs' ? 'background:#F3E8FF; color:#6B21A8;' : catalogLevel(subj) === 'both' ? 'background:#FEF3C7; color:#92400E;' : 'background:#DBEAFE; color:#1E40AF;'} font-size:0.857rem;">${CATALOG_LEVEL_NAMES[catalogLevel(subj)]}</span></td>
      <td><span class="badge" style="background:#F8FAFC; border:1px solid var(--border-subtle); color:var(--text-primary);">${escapeHtml(subj.dept)}</span></td>
      <td><strong>${counts.get(subj)} qualified</strong><br>${subjectCertificatesHtml(subj.code, subj.dept, holderCounts)}</td>
      <td style="text-align:center; font-weight:600;">${subj.units || 3}</td>
      <td style="text-align:right;">${actionButtons}</td>
    </tr>`;
  }).join('');
}

function certificatesCoveringSubject(code, area) {
  return FCC_CERTIFICATES.filter(c => certificateCovers(c, code, area));
}
function certificateHolderCount(cert) {
  return FACULTY.filter(f => (f.certificates || []).includes(cert.id)).length;
}
function subjectCertificatesHtml(code, area, holderCounts = null) {
  const certs = certificatesCoveringSubject(code, area);
  if (certs.length === 0) return '<span style="font-size:0.857rem; color:var(--danger); font-weight:600;">No certificate covers this subject</span>';
  return `<div class="qual-tags">${certs.map(c => {
    const holders = holderCounts ? (holderCounts.get(c.id) || 0) : certificateHolderCount(c);
    return `<span class="qual-tag locked" style="background:#F5F3FF; color:#6D28D9; border:1px solid #DDD6FE; font-weight:600;" title="${holders} teacher${holders === 1 ? '' : 's'} hold this certificate">${escapeHtml(c.name)}</span>`;
  }).join('')}</div>`;
}
function renderSubjectCertLink() {
  const box = document.getElementById('subjectCertLink');
  const area = document.getElementById('subjectDeptSelect')?.value || '';
  if (!box) return;
  const original = document.getElementById('subjectEditOriginalCode').value;
  const code = original || document.getElementById('subjectCodeInput').value.trim();
  if (!area) {
    box.textContent = 'Choose an area to preview FCC coverage.';
    return;
  }
  const problem = original && areaChangeProblem(original, area);
  const certs = certificatesCoveringSubject(code, area);
  const summary = certs.map(c => escapeHtml(c.name) + ' (' + certificateHolderCount(c) + ' holders)').join(', ');
  box.innerHTML = (problem ? '<div style="color:var(--danger)">' + escapeHtml(problem) + '</div>' : '')
    + (summary ? 'Covered by ' + summary : 'No FCC certificate covers this subject yet. Review FCC Certificates before scheduling.');
}

function areaChangeProblem(code, newArea) {
  const subj = SUBJECTS.find(s => s.code.toUpperCase() === code.toUpperCase());
  if (!subj || subj.dept === newArea) return null;
  const oldArea = subj.dept;
  const conflicts = FCC_CERTIFICATES.filter(c => c.subjects?.includes(code.toUpperCase()) && !c.areas.includes(newArea));
  if (conflicts.length) return 'Add ' + newArea + ' to ' + conflicts.map(c => c.name).join(', ') +
    ' or remove ' + code + ' from their selected subjects before moving it.';
  const lost = currentAndOverlappingClasses().filter(c => {
    if ((c.subjectCode || '').toUpperCase() !== code.toUpperCase()) return false;
    const fac = FACULTY.find(f => f.name === c.instructor);
    return fac && isFacultyQualified(fac, code) && !facultyCertificates(fac).some(cert => certificateCovers(cert, code, newArea));
  });
  if (lost.length === 0) return null;
  const names = [...new Set(lost.map(c => c.instructor))].join(', ');
  return `${names} teach${lost.length === 1 && !names.includes(',') ? 'es' : ''} ${code} through an FCC certificate for ${oldArea}. Moving ${code} to ${newArea} would leave ${lost.length === 1 ? 'that class' : 'those classes'} without a qualified teacher. Give them a certificate covering ${newArea} or reassign the classes first.`;
}

let subjectUnitsManual = false;
window.markSubjectUnitsManual = function() {
  subjectUnitsManual = true;
  const hint = document.getElementById('subjectUnitsHint');
  if (hint) hint.textContent = '';
};

function inferCatalogUnits(code, title) {
  const c = String(code || '').trim().toUpperCase();
  const t = String(title || '').trim();
  if (!c && !t) return null;
  // Match existing subject sets / catalog entries first.
  for (const set of (typeof SUBJECT_SETS !== 'undefined' ? SUBJECT_SETS : [])) {
    const hit = (set.items || []).find(i =>
      (c && String(i.code || '').trim().toUpperCase() === c)
      || (t.length >= 5 && String(i.name || i.title || '').trim().toLowerCase() === t.toLowerCase()));
    if (hit && Number(hit.units) >= 1 && Number(hit.units) <= 7) {
      return { units: Number(hit.units), note: 'Auto-assigned from curriculum' };
    }
  }
  if (/^STIC[ -]?100[1257]$/.test(c) || /^Euthenics\b/i.test(t)) return { units: 1, note: 'Auto-assigned (Euthenics: 1 unit)' };
  if (/^STIC[ -]?1003$/.test(c) || /computer productivity tool/i.test(t)) return { units: 1, note: 'Auto-assigned (Comp. Productivity Tools: 1 unit)' };
  if (/^PHED\b|^PATHFIT\b/i.test(c) || /^Physical Education\b/i.test(t)) return { units: 2, note: 'Auto-assigned (PE: 2 units)' };
  if (/^HOSP[ -]?1001$/.test(c) || /foundations of culinary arts/i.test(t)) return { units: 7, note: 'Auto-assigned (HRS 7-unit course)' };
  if (/^HOSP[ -]?10(04|06|10|11|12)$/.test(c)) return { units: 5, note: 'Auto-assigned (HRS 5-unit course)' };
  if (/^(GEDC|NSTP|CITE|COSC|INTE|CTHC|BUSS|CBMC|OJTC|STIC[ -]?1004)\b/.test(c)) return { units: 3, note: 'Auto-assigned (standard 3-unit course)' };
  return null;
}

window.autoFillCatalogUnits = function() {
  if (subjectUnitsManual) return;
  const orig = document.getElementById('subjectEditOriginalCode')?.value || '';
  if (orig) return;
  const code = document.getElementById('subjectCodeInput')?.value || '';
  const title = document.getElementById('subjectTitleInput')?.value || '';
  const inferred = inferCatalogUnits(code, title);
  const input = document.getElementById('subjectUnitsInput');
  const hint = document.getElementById('subjectUnitsHint');
  if (inferred && input) {
    input.value = String(inferred.units);
    if (hint) hint.textContent = inferred.note;
  } else if (hint) {
    hint.textContent = '';
  }
};

window.openAddSubjectModal = function() {
  if (!requireManageData('add subjects')) return;
  subjectUnitsManual = false;
  document.getElementById('subjectModalTitle').textContent = 'Add Subject to Catalog';
  document.getElementById('subjectEditOriginalCode').value = '';
  document.getElementById('subjectCodeInput').value = '';
  document.getElementById('subjectCodeInput').disabled = false;
  document.getElementById('subjectTitleInput').value = '';
  document.getElementById('subjectUnitsInput').value = '3';
  const hint = document.getElementById('subjectUnitsHint');
  if (hint) hint.textContent = '';
  document.getElementById('subjectLevelSelect').value = 'tertiary';

  fillDepartmentSelect(document.getElementById('subjectDeptSelect'), '', '<option value="">Choose a subject area</option>');
  renderSubjectCertLink();

  document.getElementById('subjectModalSubmitBtn').textContent = 'Add Subject';
  document.getElementById('subjectModal').style.display = 'flex';
};

window.openEditSubjectModal = function(code) {
  if (!requireManageData('edit subjects')) return;
  const subj = SUBJECTS.find(s => s.code.toLowerCase() === code.toLowerCase());
  if (!subj) return;
  subjectUnitsManual = true;
  const hint = document.getElementById('subjectUnitsHint');
  if (hint) hint.textContent = '';

  document.getElementById('subjectModalTitle').textContent = `Edit Subject (${subj.code})`;
  document.getElementById('subjectEditOriginalCode').value = subj.code;
  document.getElementById('subjectCodeInput').value = subj.code;
  document.getElementById('subjectCodeInput').disabled = false;
  document.getElementById('subjectTitleInput').value = subj.title;
  document.getElementById('subjectUnitsInput').value = subj.units || 3;
  document.getElementById('subjectLevelSelect').value = catalogLevel(subj);

  fillDepartmentSelect(document.getElementById('subjectDeptSelect'), subj.dept, '<option value="">Choose a subject area</option>');
  renderSubjectCertLink();

  document.getElementById('subjectModalSubmitBtn').textContent = 'Save Changes';
  document.getElementById('subjectModal').style.display = 'flex';
};

window.closeSubjectModal = () => closeModal('subjectModal');

window.submitSubjectForm = async function() {
  if (!requireManageData('save subjects')) { closeSubjectModal(); return; }
  const origCode = document.getElementById('subjectEditOriginalCode').value;
  const code = document.getElementById('subjectCodeInput').value.trim().toUpperCase();
  const title = document.getElementById('subjectTitleInput').value.trim();
  const units = parseInt(document.getElementById('subjectUnitsInput').value, 10) || 3;
  const dept = document.getElementById('subjectDeptSelect').value;
  if (!DEPARTMENTS.includes(dept)) return alert('Choose a subject area before saving.');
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
    || INPUT_RULES.int('Units', document.getElementById('subjectUnitsInput').value, 1, 12);
  if (subjectProblem) {
    alert(subjectProblem);
    return;
  }

  const subj = origCode ? SUBJECTS.find(s => s.code.toLowerCase() === origCode.toLowerCase()) : null;
  if (origCode && !subj) return;
  if (SUBJECTS.some(s => s !== subj && s.code.toUpperCase() === code)) {
    alert(`Subject code ${code} already exists in the catalog.`);
    return;
  }
  const areaProblem = origCode ? areaChangeProblem(origCode, dept) : null;
  if (areaProblem) {
    alert(areaProblem);
    return;
  }
  const updated = { ...subj, code, title, units, dept, level };
  await flushScheduleSave();
  const res = await saveCatalogSubject(updated, origCode);
  if (!await resourceSaveSucceeded(res)) return;
  if (subj) {
    Object.assign(subj, updated);
    if (origCode !== code) {
      const matches = value => String(value || '').toUpperCase() === origCode.toUpperCase();
      CURRICULUM_SUBJECTS.forEach(s => { if (matches(s.code)) s.code = code; });
      MASTER_SCHEDULE_DATA.forEach(c => { if (matches(c.subjectCode)) c.subjectCode = code; });
      SUBJECT_SETS.forEach(set => set.items.forEach(s => { if (matches(s.code)) s.code = code; }));
      FCC_CERTIFICATES.forEach(cert => {
        cert.subjects = [...new Set((cert.subjects || []).map(s => matches(s) ? code : s))];
      });
      ACADEMIC_SECTIONS.forEach(section => {
        const plan = section.subjectTeachers || {};
        Object.keys(plan).filter(matches).forEach(key => {
          if (key === code) return;
          plan[code] = plan[key];
          delete plan[key];
        });
      });
      if (typeof loadServerState === 'function') await loadServerState();
    }
  } else {
    SUBJECTS.push(updated);
  }

  closeSubjectModal();
  renderSubjectTable();
  renderSubjectDatalist();
  if (typeof renderGrid === 'function') renderGrid();
  if (typeof renderScheduleViewer === 'function') renderScheduleViewer();
  if (typeof renderScheduleReports === 'function') renderScheduleReports();
};

let subjectDeleteBusy = false;
window.promptDeleteSubject = async function(code) {
  if (subjectDeleteBusy || !requireManageData('remove subjects')) return;
  const subj = SUBJECTS.find(s => s.code.toLowerCase() === code.toLowerCase());
  if (!subj) return;
  const upper = subj.code.toUpperCase();
  const linked = FCC_CERTIFICATES.filter(c => c.subjects?.includes(upper));
  const last = linked.filter(c => c.subjects.every(code => code === upper));
  if (last.length) return alert(upper + ' is the only selected subject in ' + last.map(c => c.name).join(', ') +
    '. Edit or retire those certificates first to prevent area-wide coverage.');
  const certTaught = currentAndOverlappingClasses().filter(c => (c.subjectCode || '').toUpperCase() === upper)
    .filter(c => { const fac = FACULTY.find(f => f.name === c.instructor); return fac && isFacultyQualified(fac, subj.code); });
  if (certTaught.length > 0) {
    const names = [...new Set(certTaught.map(c => c.instructor))].join(', ');
    alert(`${names} teach${names.includes(',') ? '' : 'es'} ${subj.code} through an FCC certificate, which only covers catalog subjects. Reassign ${certTaught.length === 1 ? 'that class' : 'those classes'} before removing ${subj.code}. No changes were made.`);
    return;
  }
  const setCount = (typeof SUBJECT_SETS !== 'undefined' ? SUBJECT_SETS : [])
    .filter(set => (set.items || []).some(i => String(i.code || '').toUpperCase() === upper)).length;
  const termCount = new Set((typeof CURRICULUM_SUBJECTS !== 'undefined' ? CURRICULUM_SUBJECTS : [])
    .filter(s => String(s.code || '').toUpperCase() === upper).map(s => s.termId)).size;
  const impact = [];
  if (linked.length) impact.push('Removed from the selected subjects of ' + linked.map(c => c.name).join(', '));
  if (setCount) impact.push('Appears in ' + setCount + ' subject sets');
  if (termCount) impact.push('Used in ' + termCount + ' term curricula');
  const impactText = impact.length ? '\n' + impact.join('\n') : '';
  const ok = await askConfirm(`Remove ${subj.code} (${subj.title} · ${subj.dept}) from the subject catalog?${impactText}`,
    { title: 'Delete Subject', confirmLabel: 'Delete Subject', danger: true });
  if (!ok) return;

  subjectDeleteBusy = true;
  try {
    const res = await deleteCatalogSubject(subj.code);
    if (!res || !res.ok) {
      await loadServerState();
      return;
    }
    SUBJECTS = SUBJECTS.filter(s => s.code.toLowerCase() !== subj.code.toLowerCase());
    for (const cert of linked) cert.subjects = cert.subjects.filter(code => code !== upper);
    renderSubjectTable();
    renderSubjectDatalist();
    alert(`Subject ${subj.code} deleted.`);
  } finally {
    subjectDeleteBusy = false;
  }
};
