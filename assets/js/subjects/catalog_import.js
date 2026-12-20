const CATALOG_IMPORT_COLUMNS = [
  ['subject_code', 'Course Code', ['subjectcode', 'code', 'coursecode']],
  ['subject_title', 'Subject Title', ['title', 'subjectname', 'coursetitle', 'description', 'descriptivetitle', 'name']],
  ['department', 'Subject Area', ['area', 'department', 'dept']],
  ['units', 'Units', ['creditunits', 'credits', 'unit']],
  ['level', 'Level', ['schoollevel']]
];
const CATALOG_IMPORT_REQUIRED = ['subject_code', 'subject_title', 'department', 'units'];
let catalogImportRows = [];

window.openCatalogImportModal = function() {
  if (!canManageData()) return;
  catalogImportRows = [];
  openImportDialog('catalogImport');
};

window.closeCatalogImportModal = () => closeModal('catalogImportModal');

window.backToCatalogImportFile = function() {
  showImportError('catalogImport', '');
  setImportStep('catalogImport', 'File');
};

window.downloadCatalogImportTemplate = function() {
  const rows = [
    CATALOG_IMPORT_COLUMNS.map(c => c[1]),
    ['IT 201', 'Advanced Web Development', 'IT / Computing', '3', 'College'],
    ['MAWD 105', 'Game Development Basics', 'IT / Computing', '3', 'SHS']
  ];
  downloadTextFile('subject-catalog-template.csv', rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
};

let catalogCheck = [];
const catalogSelected = new Set();
const catalogEdited = new Set();
const catalogEl = suffix => document.getElementById('catalogImport' + suffix);

function curriculumDepartment(prefix) {
  const code = String(prefix || '').toUpperCase();
  const candidates = {
    CITE: ['IT / Computing'],
    COSC: ['IT / Computing'],
    INTE: ['IT / Computing'],
    INSY: ['IT / Computing'],
    ENGR: ['IT / Computing'],
    GEDC: ['General Education'],
    STIC: ['General Education'],
    PHED: ['General Education', 'PE & NSTP'],
    NSTP: ['General Education', 'PE & NSTP'],
    TOUR: ['Tourism'],
    CTHC: ['Tourism'],
    OJTC: ['Tourism'],
    BUSS: ['Business & Entrepreneurship'],
    CBMC: ['Business & Entrepreneurship'],
    HOSP: ['Hospitality & Culinary']
  }[code] || [];
  return candidates.find(d => DEPARTMENTS.includes(d)) || '';
}

function isCurriculumWorkbook(book) {
  return book.SheetNames.some(name => {
    const grid = XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: false, defval: '', blankrows: true });
    return grid.some(cells => {
      const keys = cells.map(importHeaderKey);
      return keys.includes('catalogno') && keys.includes('subjectarea');
    });
  });
}

async function readCatalogRows(file) {
  await loadSpreadsheetReader();
  const book = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: true, codepage: 65001 });
  if (!book.SheetNames.length) throw new Error('The file has no sheets.');
  if (isCurriculumWorkbook(book) && typeof curriculum !== 'undefined' && typeof curriculum.importBook === 'function') {
    curriculum.importBook(book);
    closeCatalogImportModal();
    return null;
  }
  return readImportSheet(file, CATALOG_IMPORT_COLUMNS, CATALOG_IMPORT_REQUIRED, 'subject', 1000);
}

function submitCatalogRows(mode, rows) {
  return postImport('api/schedules.php', { action: 'import_catalog', mode,
    rows: rows.map(({ group, component, ...fields }) => fields) });
}

window.handleCatalogImportFile = input => previewImportFile('catalogImport', input, async file => {
  input.disabled = true;
  try {
    const rows = await readCatalogRows(file);
    if (!rows) return false;
    catalogImportRows = rows;
    catalogCheck = (await submitCatalogRows('check', catalogImportRows)).rows;
    catalogSelected.clear();
    catalogEdited.clear();
    const groups = [...new Set(catalogImportRows.map(r => r.group).filter(Boolean))];
    const select = catalogEl('Group');
    select.replaceChildren(new Option('All years and terms', ''), ...groups.map(g => new Option(g, g)));
    select.hidden = !groups.length;
    renderCatalogImportCheck();
  } finally {
    input.disabled = false;
  }
});

function catalogVisible(i) {
  return !catalogEl('Group').value || catalogImportRows[i].group === catalogEl('Group').value;
}

function catalogReady(i) {
  return catalogCheck[i].status === 'ready' && !catalogEdited.has(i);
}

function updateCatalogSelection() {
  let visible = 0, ready = 0, checked = 0;
  catalogCheck.forEach((r, i) => {
    if (!catalogVisible(i)) return;
    visible++;
    if (catalogReady(i)) ready++;
    if (catalogSelected.has(i)) checked++;
  });
  const all = catalogEl('All');
  all.disabled = !ready;
  all.checked = ready > 0 && ready === checked;
  all.indeterminate = checked > 0 && checked < ready;
  const count = catalogSelected.size;
  const hidden = count - checked;
  catalogEl('Summary').textContent = visible + ' shown · ' + ready + ' ready · ' + count + ' selected'
    + (hidden ? ' (' + hidden + ' outside this filter)' : '')
    + (catalogEdited.size ? ' · Check changes before importing.' : '');
  catalogEl('Recheck').hidden = !catalogEdited.size;
  const save = document.getElementById('btnCatalogImportSave');
  save.disabled = !count || !!catalogEdited.size;
  save.textContent = 'Import Selected (' + count + ')';
}

function selectCatalogRows(checked, clearAll = false) {
  if (clearAll) catalogSelected.clear();
  else catalogCheck.forEach((r, i) => {
    if (catalogVisible(i) && catalogReady(i)) checked ? catalogSelected.add(i) : catalogSelected.delete(i);
  });
  renderCatalogImportCheck();
}

function renderCatalogImportCheck() {
  catalogEl('TableBody').innerHTML = catalogCheck.map((r, i) => {
    if (!catalogVisible(i)) return '';
    const row = catalogImportRows[i];
    const label = escapeHtml(r.code || 'Row ' + r.line);
    const status = catalogEdited.has(i) ? 'Check changes' : {ready:'Ready', duplicate:'Skipped', error:'Needs review'}[r.status];
    const options = DEPARTMENTS.map(d => '<option' + (d.toLowerCase() === row.department.toLowerCase() ? ' selected' : '') + '>' + escapeHtml(d) + '</option>').join('');
    const notes = catalogEdited.has(i) ? '' : r.notes.map(n => '<br>' + escapeHtml(n)).join('');
    return `<tr>
      <td><input type="checkbox" aria-label="Add ${label}" data-add="${i}" ${catalogReady(i) ? "" : "disabled"} ${catalogSelected.has(i) ? "checked" : ""}></td>
      <td>${label}<br><small>Row ${Number(r.line)}</small></td>
      <td style="white-space:normal">${escapeHtml(r.title || "-")}<br><small>${escapeHtml([row.group, row.component].filter(Boolean).join(" · "))}</small></td>
      <td>${escapeHtml(String(row.units || "-"))}</td>
      <td><select data-area="${i}" aria-label="Department for ${label}" style="max-width:165px" ${r.status === "duplicate" ? "disabled" : ""}><option value="">Choose department</option>${options}</select></td>
      <td style="white-space:normal">${status}<small>${notes}</small></td></tr>`;
  }).join('');
  catalogEl('TableBody').onchange = ({ target }) => {
    if (target.dataset.add !== undefined) {
      const i = Number(target.dataset.add);
      if (target.checked && catalogReady(i)) catalogSelected.add(i);
      else catalogSelected.delete(i);
    } else if (target.dataset.area !== undefined) {
      const i = Number(target.dataset.area);
      catalogImportRows[i].department = target.value;
      catalogEdited.add(i);
      catalogSelected.delete(i);
      const tr = target.closest('tr');
      const checkbox = tr.querySelector('input');
      checkbox.checked = false;
      checkbox.disabled = true;
      tr.lastElementChild.textContent = 'Check changes';
    }
    updateCatalogSelection();
  };
  updateCatalogSelection();
}

async function recheckCatalogRows() {
  const panel = catalogEl('StepCheck');
  if (panel.disabled) return;
  panel.disabled = true;
  showImportError('catalogImport', '');
  try {
    catalogCheck = (await submitCatalogRows('check', catalogImportRows)).rows;
    catalogEdited.clear();
    for (const i of catalogSelected) if (!catalogReady(i)) catalogSelected.delete(i);
    renderCatalogImportCheck();
  } catch (e) {
    showImportError('catalogImport', e.message || String(e));
  } finally {
    panel.disabled = false;
  }
}

window.saveCatalogImport = async function() {
  const panel = catalogEl('StepCheck');
  if (panel.disabled || catalogEdited.size) return;
  const rows = catalogImportRows.filter((row, i) => catalogSelected.has(i) && catalogReady(i));
  if (!rows.length) return;
  panel.disabled = true;
  showImportError('catalogImport', '');
  try {
    const result = await submitCatalogRows('save', rows);
    const skipped = result.counts.error + result.counts.duplicate;
    catalogEl('DoneSummary').textContent = 'Added ' + result.added + ' of ' + rows.length + ' selected subjects.'
      + (skipped ? ' Skipped ' + skipped + ' after final validation.' : '');
    setImportStep('catalogImport', 'Done');
    if (typeof loadServerState === 'function') loadServerState();
  } catch (e) {
    showImportError('catalogImport', e.message || String(e));
  } finally {
    panel.disabled = false;
  }
};
