function importHeaderKey(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function loadSpreadsheetReader() {
  if (window.XLSX) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'assets/vendor/xlsx-0.20.3.full.min.js';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("The spreadsheet reader couldn't be loaded. Reload the page and try again."));
    document.head.appendChild(script);
  });
}

function downloadTextFile(name, text, type) {
  const url = URL.createObjectURL(new Blob(['﻿' + text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function importFileProblem(file) {
  if (!/\.(xlsx|xls|csv)$/i.test(file.name)) return 'Choose an Excel (.xlsx, .xls) or CSV (.csv) file.';
  if (file.size > 2 * 1024 * 1024) return 'The file is larger than 2 MB. Split it into smaller files.';
  return '';
}

async function readImportSheet(file, columns, required, noun, limit) {
  await loadSpreadsheetReader();
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error('The file has no sheets.');
  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '', blankrows: true });
  const isBlank = row => !row || row.every(cell => String(cell).trim() === '');
  const headerIndex = grid.findIndex(row => !isBlank(row));
  if (headerIndex < 0) throw new Error('The file is empty.');

  const columnOf = {};
  grid[headerIndex].forEach((title, col) => {
    const key = importHeaderKey(title);
    const match = columns.find(([field, header, others]) => importHeaderKey(header) === key || importHeaderKey(field) === key || others.includes(key));
    if (match && columnOf[match[0]] === undefined) columnOf[match[0]] = col;
  });
  const missing = required.filter(field => columnOf[field] === undefined)
    .map(field => columns.find(c => c[0] === field)[1]);
  if (missing.length) {
    throw new Error(`The file is missing these columns: ${missing.join(', ')}. Download the template to see the expected columns.`);
  }

  const rows = [];
  for (let r = headerIndex + 1; r < grid.length; r++) {
    if (isBlank(grid[r])) continue;
    const row = { line: r + 1 };
    Object.entries(columnOf).forEach(([field, col]) => { row[field] = String(grid[r][col] ?? '').trim(); });
    rows.push(row);
  }
  if (!rows.length) throw new Error(`The file has a header row but no ${noun} rows.`);
  if (rows.length > limit) throw new Error(`The file has ${rows.length} ${noun} rows; import at most ${limit.toLocaleString('en-US')} at a time.`);
  return rows;
}

async function postImport(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    quietFailure: true
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) throw new Error(data.message || data.error || `The server answered ${res.status}.`);
  return data.data;
}

// Both dialogs have the same three steps. Each module handles its own preview and save.
function setImportStep(prefix, step) {
  for (const name of ['File', 'Check', 'Done']) {
    const el = document.getElementById(prefix + 'Step' + name);
    if (el) el.style.display = name === step ? 'block' : 'none';
  }
}

function showImportError(prefix, message) {
  const box = document.getElementById(prefix + 'Error');
  if (!box) return;
  box.textContent = message;
  box.style.display = message ? 'block' : 'none';
}

function openImportDialog(prefix) {
  const input = document.getElementById(prefix + 'File');
  if (input) input.value = '';
  showImportError(prefix, '');
  setImportStep(prefix, 'File');
  document.getElementById(prefix + 'Modal').style.display = 'flex';
}

async function previewImportFile(prefix, input, preview) {
  showImportError(prefix, '');
  const file = input.files && input.files[0];
  if (!file) return;
  const label = document.getElementById(prefix + 'FileLabel');
  try {
    const problem = importFileProblem(file);
    if (problem) throw new Error(problem);
    if (label) label.textContent = 'Checking ' + file.name + '\u2026';
    if (label) label.setAttribute('role','status');
    input.disabled = true;
    await new Promise(resolve=>setTimeout(resolve,0));
    if (await preview(file) === false) return;
    setImportStep(prefix, 'Check');
  } catch (error) {
    showImportError(prefix, error.message || String(error));
  } finally {
    if (label) label.textContent = '';
    input.value = '';
    input.disabled = false;
  }
}
