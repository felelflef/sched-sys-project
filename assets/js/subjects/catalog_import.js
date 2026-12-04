// subject catalog import (admin and program heads)
// reads course codes, titles, subject areas and units from an Excel or CSV file, has the server check every row
// (missing details, invalid values, codes already in the catalog or repeated) and shows the result before saving.
// uses the spreadsheet reader and file helpers from faculty/import.js.

const CATALOG_IMPORT_COLUMNS = [
  // [field sent to the server, template header, other header spellings accepted]
  ['subject_code', 'Course Code', ['subjectcode', 'code', 'coursecode']],
  ['subject_title', 'Subject Title', ['title', 'subjectname', 'coursetitle', 'description', 'descriptivetitle', 'name']],
  ['department', 'Subject Area', ['area', 'department', 'dept']],
  ['units', 'Units', ['creditunits', 'credits', 'unit']],
  ['level', 'Level', ['schoollevel']]
];
const CATALOG_IMPORT_REQUIRED = ['subject_code', 'subject_title', 'department', 'units'];
let catalogImportRows = [];

function setCatalogImportStep(step) {
  ['catalogImportStepFile', 'catalogImportStepCheck', 'catalogImportStepDone'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = id === step ? 'block' : 'none';
  });
}

function showCatalogImportError(message) {
  const box = document.getElementById('catalogImportError');
  if (!box) return;
  box.textContent = message || '';
  box.style.display = message ? 'block' : 'none';
}

window.openCatalogImportModal = function() {
  if (!canManageData()) return;
  catalogImportRows = [];
  const input = document.getElementById('catalogImportFile');
  if (input) input.value = '';
  showCatalogImportError('');
  setCatalogImportStep('catalogImportStepFile');
  document.getElementById('catalogImportModal').style.display = 'flex';
};

window.closeCatalogImportModal = function() {
  document.getElementById('catalogImportModal').style.display = 'none';
};

window.backToCatalogImportFile = function() {
  showCatalogImportError('');
  setCatalogImportStep('catalogImportStepFile');
};

window.downloadCatalogImportTemplate = function() {
  const rows = [
    CATALOG_IMPORT_COLUMNS.map(c => c[1]),
    ['IT 201', 'Advanced Web Development', 'IT / Computing', '3', 'College'],
    ['MAWD 105', 'Game Development Basics', 'IT / Computing', '3', 'SHS']
  ];
  downloadTextFile('subject-catalog-template.csv', rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
};

async function postCatalogImport(mode) {
  return postImport('api/schedules.php', { action: 'import_catalog', mode, rows: catalogImportRows });
}

// reads the chosen spreadsheet and asks api/schedules.php (import_catalog, check) which subjects are ready, duplicates or wrong
window.handleCatalogImportFile = async function(input) {
  showCatalogImportError('');
  const file = input.files && input.files[0];
  if (!file) return;
  const fileProblem = importFileProblem(file);
  if (fileProblem) {
    showCatalogImportError(fileProblem);
    input.value = '';
    return;
  }
  const label = document.getElementById('catalogImportFileLabel');
  if (label) label.textContent = `Checking ${file.name}…`;
  try {
    catalogImportRows = await readImportSheet(file, CATALOG_IMPORT_COLUMNS, CATALOG_IMPORT_REQUIRED, 'subject', 1000);
    renderCatalogImportCheck(await postCatalogImport('check'), file.name);
    setCatalogImportStep('catalogImportStepCheck');
  } catch (e) {
    showCatalogImportError(e.message || String(e));
  } finally {
    if (label) label.textContent = '';
    input.value = '';
  }
};

// shows the catalog import check row by row
function renderCatalogImportCheck(result, fileName) {
  const c = result.counts;
  const statusBadge = {
    ready: '<span class="badge" style="background:#DEF7EC; color:#03543F;">Ready</span>',
    error: '<span class="badge" style="background:#FDE8E8; color:#9B1C1C;">Needs fixing</span>',
    duplicate: '<span class="badge" style="background:#FEF3C7; color:#92400E;">Already there</span>'
  };
  document.getElementById('catalogImportSummary').innerHTML =
    `<strong>${escapeHtml(fileName)}</strong>: ${c.ready} ready to import, ${c.error} need fixing, ${c.duplicate} already in the catalog or repeated (skipped). `
    + (c.error ? 'Rows that need fixing are not imported; fix them in the file and choose it again, or import the ready rows now.' : 'Nothing has been saved yet.');
  document.getElementById('catalogImportTableBody').innerHTML = result.rows.map(r => `
    <tr>
      <td>${r.line}</td>
      <td>${escapeHtml(r.code || '—')}</td>
      <td>${escapeHtml(r.title || '—')}</td>
      <td>${r.units ?? '—'}</td>
      <td>${statusBadge[r.status] || escapeHtml(r.status)}</td>
      <td style="font-size:0.857rem;">${r.notes.length ? r.notes.map(n => escapeHtml(n)).join('<br>') : '—'}</td>
    </tr>`).join('');
  const button = document.getElementById('btnCatalogImportSave');
  button.disabled = c.ready === 0;
  button.textContent = c.ready === 1 ? 'Import 1 Ready Row' : `Import ${c.ready} Ready Rows`;
}

// saves the catalog import (import_catalog, save) and reloads the subject catalog
window.saveCatalogImport = async function() {
  const button = document.getElementById('btnCatalogImportSave');
  button.disabled = true;
  showCatalogImportError('');
  try {
    const result = await postCatalogImport('save');
    const skipped = result.counts.error + result.counts.duplicate;
    document.getElementById('catalogImportDoneSummary').textContent =
      `Added ${result.added} subject${result.added === 1 ? '' : 's'} to the Subject Catalog${skipped ? `; ${skipped} row${skipped === 1 ? ' was' : 's were'} skipped` : ''}. `
      + 'They now fill in their title, units and subject area wherever a course code is typed or picked.';
    setCatalogImportStep('catalogImportStepDone');
    if (typeof loadServerState === 'function') loadServerState();
  } catch (e) {
    showCatalogImportError(e.message || String(e));
    button.disabled = false;
  }
};
