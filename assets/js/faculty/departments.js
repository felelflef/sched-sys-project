window.openDeptModal = function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can manage departments.');
    return;
  }
  editDepartment();
  renderDeptList();
  document.getElementById('deptModal').style.display = 'flex';
};

window.closeDeptModal = () => closeModal('deptModal');

let editingDepartment = '';
let departmentSaving = false;

function editDepartment(name = '') {
  editingDepartment = name;
  const input = document.getElementById('newDeptInput');
  input.value = name;
  document.getElementById('deptSaveBtn').textContent = name ? 'Save Rename' : '+ Add';
  document.getElementById('deptCancelBtn').style.display = name ? '' : 'none';
  document.getElementById('deptCancelBtn').hidden = !name;
  if (name) input.focus();
}

function departmentUsage(name) {
  const faculty = FACULTY.filter(f => f.dept === name).length;
  const subjects = SUBJECTS.filter(s => s.dept === name).length;
  const certificates = FCC_CERTIFICATES.filter(c => c.areas.includes(name)).length;
  return { faculty, subjects, certificates, inUse: !!(faculty || subjects || certificates) };
}

function renderDeptList() {
  const container = document.getElementById('deptListContainer');
  container.replaceChildren();
  for (const dept of DEPARTMENTS) {
    const usage = departmentUsage(dept);
    const reason = usage.inUse ? 'Move linked faculty, subjects and certificates first.'
      : DEPARTMENTS.length === 1 ? 'At least one department must remain.' : '';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;padding:12px;background:#F8FAFD;border-radius:8px;gap:8px;';
    row.innerHTML = `<div style="flex:1;min-width:145px;overflow-wrap:anywhere">
      <strong>${escapeHtml(dept)}</strong>
      <div class="field-hint">${usage.faculty} faculty · ${usage.subjects} subjects · ${usage.certificates} certificates</div>
      </div>
      <button class="btn btn-outline btn-sm">Rename</button>
      <button class="btn btn-danger btn-sm" title="${reason}" ${reason ? 'disabled' : ''}>Delete</button>`;
    row.querySelector('.btn-outline').onclick = () => editDepartment(dept);
    row.querySelector('.btn-danger').onclick = () => deleteDepartment(dept);
    container.append(row);
  }
}

window.addDepartment = async function() {
  if (!canManageData() || departmentSaving) return;
  const name = document.getElementById('newDeptInput').value.trim().replace(/\s+/g, ' ');
  if (!name || name.length > 50) return alert('Enter a department name of 1 to 50 characters.');
  const problem = INPUT_RULES.text('Department', name);
  if (problem) return alert(problem);
  if (name.toLowerCase() === 'all' || DEPARTMENTS.some(d => d !== editingDepartment && d.toLowerCase() === name.toLowerCase()))
    return alert('This department name is already used or reserved.');
  if (name === editingDepartment) return editDepartment();
  await saveDepartmentsAndRefresh(editingDepartment ? 'rename' : 'add', editingDepartment, name);
};

async function deleteDepartment(name) {
  if (!canManageData() || departmentSaving || DEPARTMENTS.length <= 1 || departmentUsage(name).inUse) return;
  if (await askConfirm('Delete the unused department “' + name + '”?', {
    title: 'Delete Department', confirmLabel: 'Delete', danger: true
  })) await saveDepartmentsAndRefresh('delete', name, '');
}

async function saveDepartmentsAndRefresh(operation, original, name) {
  if (departmentSaving) return;
  departmentSaving = true;
  const controls = document.querySelectorAll('#deptModal button:not(:disabled), #newDeptInput');
  controls.forEach(control => control.disabled = true);
  try {
    if (!await saveDepartmentsToServer(operation, original, name)) return;
    const rename = value => original && value === original ? name : value;
    if (operation === 'add') DEPARTMENTS.push(name);
    if (operation === 'delete') DEPARTMENTS = DEPARTMENTS.filter(d => d !== original);
    if (operation === 'rename') {
      DEPARTMENTS = DEPARTMENTS.map(rename);
      for (const user of USERS) {
        if (FACULTY.some(f => f.dept === original && f.email === user.email))
          user.roleLabel = roleName(user.role) + ' – ' + name;
      }
      for (const item of [...FACULTY, ...SUBJECTS]) item.dept = rename(item.dept);
      for (const cert of FCC_CERTIFICATES) cert.areas = cert.areas.map(rename);
    }
    saveStateToStorage();
    editDepartment();
    renderDeptList();
    for (const id of ['facultyDeptFilter', 'subjectDeptFilter']) {
      const filter = document.getElementById(id);
      if (filter) fillDepartmentSelect(filter, rename(filter.value) || 'all', filter.options[0].outerHTML);
    }
    if (document.getElementById('subjectModal').style.display === 'flex') {
      const select = document.getElementById('subjectDeptSelect');
      fillDepartmentSelect(select, rename(select.value), '<option value="">Choose a subject area</option>');
      renderSubjectCertLink();
    }
    if (document.getElementById('certModal').style.display === 'flex') {
      renderCertAreaPicker(certFormAreas().map(rename));
      renderCertSubjectPicker();
      renderCertList();
    }
    if (document.getElementById('changeFacultyDeptModal').style.display === 'flex') {
      const select = document.getElementById('changeFacultyDeptSelect');
      fillDepartmentSelect(select, rename(select.value), '<option value="">Unassigned</option>');
      refreshProfileCertificates();
    }
    renderFacultyCards();
    renderSubjectTable();
    renderUserTable();
  } finally {
    controls.forEach(control => control.disabled = false);
    departmentSaving = false;
  }
}
