const ACTIVITY_PAGE_SIZE = 25;
let activityCursors = [0];
const ACTIVITY_CATEGORY_STYLES = {
  Schedule: 'background:#DBEAFE; color:#1E40AF;',
  Setup: 'background:#F3E8FF; color:#6B21A8;',
  Resources: 'background:#DEF7EC; color:#03543F;',
  Accounts: 'background:#FEF3C7; color:#92400E;',
  'Sign-in': 'background:#F3F4F6; color:#374151;'
};

let activityRows = [];
let activityClockOffset = 0;
let activityHasMore = false;
let activityLoading = false;
let activitySearchTimer = null;

function activityMessageRow(message) {
  return `<tr><td colspan="4" style="text-align:center; padding:32px 16px; color:var(--text-secondary);">${escapeHtml(message)}</td></tr>`;
}

function activityTrail(row) {
  const text = String(row.summary || '');
  const words = new Set(text.split(/[^A-Za-z0-9-]+/));
  const section = (ACADEMIC_SECTIONS.find(s => words.has(s.code)) || {}).code || '';
  switch (row.category) {
    case 'Schedule':
      return { label: section ? `Open ${section}'s timetable` : 'Open the timetable', page: 'schedule', step: 7, section };
    case 'Setup':
      if (/\bsections?\b/i.test(text)) return { label: 'Open Step 4: Sections', page: 'schedule', step: 4 };
      if (/school year/i.test(text)) return { label: 'Open Step 1: School Year', page: 'schedule', step: 1 };
      if (/\bthe term\b|active term/i.test(text)) return { label: 'Open Step 2: Semester', page: 'schedule', step: 2 };
      if (/^Published/i.test(text)) return { label: 'Open the timetable', page: 'schedule', step: 7 };
      return { label: 'Open Step 3: Select Subjects', page: 'schedule', step: 3 };
    case 'Resources':
      if (/^(Added|Updated|Removed) room\b/i.test(text)) return { label: 'Open Room Information', page: 'rooms' };
      if (/\bsubject/i.test(text)) return { label: 'Open the Subject Catalog', page: 'subjects' };
      return { label: 'Open Faculty Profiles', page: 'faculty' };
    case 'Accounts':
    case 'Sign-in':
      return CURRENT_USER && CURRENT_USER.role === 'admin' ? { label: 'Open User Management', page: 'users' } : null;
    default:
      return null;
  }
}

window.openActivityTrail = function(index) {
  const trail = activityTrail(activityRows[index] || {});
  if (!trail) return;
  switchPage(trail.page);
  if (trail.page !== 'schedule') return;
  goToScheduleStep(trail.step);
  const { activeTerm } = getActiveAcademicContext();
  if (trail.section && ACADEMIC_SECTIONS.some(s => s.code === trail.section && (!activeTerm || s.termId === activeTerm.id))) {
    if (typeof setGridMode === 'function') setGridMode('section');
    ['programFilter', 'yearFilter'].forEach(id => { const el = document.getElementById(id); if (el) el.value = 'all'; });
    document.getElementById('gridAttention').checked = false;
    document.getElementById('sectionSearchInput').value = '';
    currentSelectedSection = trail.section;
    updateSectionDropdown();
    renderGrid();
  }
};

function activityTimeHtml(seconds) {
  const when = new Date(Number(seconds) * 1000);
  const minutes = Math.round((Date.now() + activityClockOffset - when.getTime()) / 60000);
  const ago = minutes < 1 ? 'Just now'
    : minutes < 60 ? `${minutes} min ago`
    : minutes < 1440 ? `${Math.round(minutes / 60)} hr ago`
    : `${Math.round(minutes / 1440)} day${Math.round(minutes / 1440) === 1 ? '' : 's'} ago`;
  const full = when.toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }) + ' PHT';
  return `<div style="font-weight:600;">${escapeHtml(full)}</div><div style="font-size:0.857rem; color:var(--text-secondary);">${ago}</div>`;
}

function activityTypeBadge(row, index) {
  const style = `${ACTIVITY_CATEGORY_STYLES[row.category] || ''} font-size:0.857rem; font-weight:700; white-space:nowrap;`;
  const trail = activityTrail(row);
  if (!trail) return `<span class="badge" style="${style}">${escapeHtml(row.category)}</span>`;
  return `<button type="button" class="badge activity-type-link" style="${style}" onclick="openActivityTrail(${index})"
    title="${escapeHtml(trail.label)}" aria-label="${escapeHtml(row.category)}: ${escapeHtml(trail.label)}">${escapeHtml(row.category)} <span aria-hidden="true">›</span></button>`;
}

function renderActivityTable() {
  const body = document.getElementById('activityTableBody');
  if (!body) return;
  const filtered = ['activityUser','activityFrom','activityTo'].some(id=>document.getElementById(id).value) || !!(document.getElementById('activityCategoryFilter')?.value || document.getElementById('activitySearchInput')?.value.trim());
  body.innerHTML = activityRows.length === 0
    ? activityMessageRow(filtered ? 'No changes match these filters.' : 'No changes have been recorded yet. Saved changes appear here.')
    : activityRows.map((row, index) => `
      <tr>
        <td>${activityTimeHtml(row.at)}</td>
        <td>
          <div style="font-weight:600;">${escapeHtml(row.user_name || row.user_email)}</div>
          <div style="font-size:0.857rem; color:var(--text-secondary);">${escapeHtml(ROLE_NAMES[row.user_role] || row.user_role || '')}</div>
        </td>
        <td>${activityTypeBadge(row, index)}</td>
        <td style="overflow-wrap:anywhere;">${escapeHtml(row.summary)}</td>
      </tr>
    `).join('');
  const offset = (activityCursors.length-1)*ACTIVITY_PAGE_SIZE;
  document.getElementById('activityPage').textContent = activityRows.length ? 'Showing ' + (offset+1) + '–' + (offset+activityRows.length) : 'No changes';
  document.getElementById('activityPrev').disabled = !offset;
  document.getElementById('activityNext').disabled = !activityHasMore;
}

let activityReqSeq = 0;

async function loadActivityLog(reset = true, direction = 1) {
  const body = document.getElementById('activityTableBody');
  if (!body) return;
  if (!reset && (activityLoading || (direction>0 ? !activityHasMore : activityCursors.length<2))) return;
  clearTimeout(activitySearchTimer);
  const cursors = reset ? [0] : direction<0 ? activityCursors.slice(0,-1) : [...activityCursors,activityRows.at(-1).log_id];
  const reqSeq = ++activityReqSeq;
  activityLoading = true;
  if (reset) {
    activityRows = [];
    activityHasMore = false;
    document.getElementById('activityPage').textContent = '';
    document.getElementById('activityPrev').disabled = document.getElementById('activityNext').disabled = true;
    body.innerHTML = activityMessageRow('Loading the activity log…');
  }

  const params = new URLSearchParams({ limit: String(ACTIVITY_PAGE_SIZE+1) });
  const category = document.getElementById('activityCategoryFilter')?.value || '';
  const search = document.getElementById('activitySearchInput')?.value.trim() || '';
  if (category) params.set('category', category);
  if (search) params.set('q', search);
  if (cursors.at(-1)) params.set('before',String(cursors.at(-1)));
  for (const key of ['User','From','To']) {
    const value = document.getElementById('activity'+key).value.trim();
    if (value) params.set(key.toLowerCase(),value);
  }

  try {
    const res = await fetch(`api/activity.php?${params}`, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (reqSeq !== activityReqSeq) return;
    if (!res.ok || !data.success) throw new Error(data.error || data.message || 'The activity log could not be loaded.');
    const serverNow = Date.parse(res.headers.get('Date') || '');
    if (!Number.isNaN(serverNow)) activityClockOffset = serverNow - Date.now();
    activityCursors = cursors;
    activityRows = data.data.slice(0,ACTIVITY_PAGE_SIZE);
    activityHasMore = data.data.length > ACTIVITY_PAGE_SIZE;
    renderActivityTable();
  } catch (e) {
    if (reqSeq !== activityReqSeq) return;
    if (reset) {
      body.innerHTML = activityMessageRow(params.get('from') && params.get('to') && params.get('from')>params.get('to') ? 'Choose a start date on or before the end date.' : 'Could not load the activity log. Check your connection, then choose Refresh.');
    } else {
      alert('Could not load older changes. Check your connection and try again.');
    }
  } finally {
    if (reqSeq === activityReqSeq) activityLoading = false;
  }
}

function queueActivitySearch() {
  clearTimeout(activitySearchTimer);
  document.getElementById('activityNext').disabled = true;
  document.getElementById('activityPrev').disabled = true;
  activitySearchTimer = setTimeout(() => loadActivityLog(true), 300);
}
