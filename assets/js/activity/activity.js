// module — activity log
// who changed what, and when. the server records each successful save;
// this page lists them newest first.

const ACTIVITY_PAGE_SIZE = 100;
const ACTIVITY_CATEGORY_STYLES = {
  Schedule: 'background:#DBEAFE; color:#1E40AF;',
  Setup: 'background:#F3E8FF; color:#6B21A8;',
  Resources: 'background:#DEF7EC; color:#03543F;',
  Accounts: 'background:#FEF3C7; color:#92400E;',
  'Sign-in': 'background:#F3F4F6; color:#374151;'
};

let activityRows = [];
// how far the viewer's clock is from the server's (ms). "5 min ago" is measured on the server's clock, so a computer set
// to the wrong time or time zone (for example Philippine time under a US time zone) can't make a change look hours old.
let activityClockOffset = 0;
let activityHasMore = false;
let activityLoading = false;
let activitySearchTimer = null;

function activityMessageRow(message) {
  return `<tr><td colspan="4" style="text-align:center; padding:32px 16px; color:var(--text-secondary);">${escapeHtml(message)}</td></tr>`;
}

// where a change was made, read from its type and sentence (the log keeps only those): { label, page, step, section }
function activityTrail(row) {
  const text = String(row.summary || '');
  // a section named in the sentence ("section CS101M", "for CS101M in …"), matched against the real section codes
  const words = new Set(text.split(/[^A-Za-z0-9-]+/));
  const section = (ACADEMIC_SECTIONS.find(s => words.has(s.code)) || {}).code || '';
  switch (row.category) {
    case 'Schedule':
      return { label: section ? `Open ${section}'s timetable` : 'Open the timetable', page: 'schedule', step: 7, section };
    case 'Setup':
      if (/\bsections?\b/i.test(text)) return { label: 'Open Step 4: Create Sections', page: 'schedule', step: 4 };
      if (/school year/i.test(text)) return { label: 'Open Step 1: School Year', page: 'schedule', step: 1 };
      if (/\bthe term\b|active term/i.test(text)) return { label: 'Open Step 2: School Term', page: 'schedule', step: 2 };
      if (/^Published/i.test(text)) return { label: 'Open the timetable', page: 'schedule', step: 7 };
      return { label: 'Open Step 3: Load Subjects', page: 'schedule', step: 3 };
    case 'Resources':
      if (/^(Added|Updated|Removed) room\b/i.test(text)) return { label: 'Open Room Information', page: 'rooms' };
      if (/\bsubject/i.test(text)) return { label: 'Open the Subject Catalog', page: 'subjects' };
      return { label: 'Open Faculty Profiles', page: 'faculty' };
    case 'Accounts':
    case 'Sign-in':
      // only the academic Head/Admin can open user management
      return CURRENT_USER && CURRENT_USER.role === 'admin' ? { label: 'Open User Management', page: 'users' } : null;
    default:
      return null;
  }
}

// opens the page (and schedule step) where a logged change was made
window.openActivityTrail = function(index) {
  const trail = activityTrail(activityRows[index] || {});
  if (!trail) return;
  switchPage(trail.page);
  if (trail.page !== 'schedule') return;
  goToScheduleStep(trail.step);
  // show the named section when it is in the term on screen; otherwise the timetable stays as it was
  const { activeTerm } = getActiveAcademicContext();
  if (trail.section && ACADEMIC_SECTIONS.some(s => s.code === trail.section && (!activeTerm || s.termId === activeTerm.id))) {
    if (typeof setGridMode === 'function') setGridMode('section');
    ['programFilter', 'yearFilter'].forEach(id => { const el = document.getElementById(id); if (el) el.value = 'all'; });
    currentSelectedSection = trail.section;
    updateSectionDropdown();
    renderGrid();
  }
};

// "Nov 13, 2026, 2:05 PM PHT" with "5 min ago" under it; always Philippine time (UTC+8, same as singapore), whatever the viewer's computer is set to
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

// the type badge; a link to where the change was made when the viewer can open that page
function activityTypeBadge(row, index) {
  const style = `${ACTIVITY_CATEGORY_STYLES[row.category] || ''} font-size:0.857rem; font-weight:700; white-space:nowrap;`;
  const trail = activityTrail(row);
  if (!trail) return `<span class="badge" style="${style}">${escapeHtml(row.category)}</span>`;
  return `<button type="button" class="badge activity-type-link" style="${style}" onclick="openActivityTrail(${index})"
    title="${escapeHtml(trail.label)}" aria-label="${escapeHtml(row.category)}: ${escapeHtml(trail.label)}">${escapeHtml(row.category)} <span aria-hidden="true">›</span></button>`;
}

// draws the activity log rows loaded from api/activity.php, or a message when there are none
function renderActivityTable() {
  const body = document.getElementById('activityTableBody');
  if (!body) return;
  const filtered = !!(document.getElementById('activityCategoryFilter')?.value || document.getElementById('activitySearchInput')?.value.trim());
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
  const more = document.getElementById('activityLoadMore');
  if (more) more.style.display = activityHasMore ? 'inline-flex' : 'none';
}

// reset: start again from the newest change; otherwise load the next older page
async function loadActivityLog(reset = true) {
  const body = document.getElementById('activityTableBody');
  if (!body) return;
  if (IS_STANDALONE) {
    body.innerHTML = activityMessageRow('The activity log is kept by the server, so it is not available in the offline demo.');
    return;
  }
  if (activityLoading) return;
  activityLoading = true;
  if (reset) {
    activityRows = [];
    body.innerHTML = activityMessageRow('Loading the activity log…');
  }

  const params = new URLSearchParams({ limit: String(ACTIVITY_PAGE_SIZE) });
  const category = document.getElementById('activityCategoryFilter')?.value || '';
  const search = document.getElementById('activitySearchInput')?.value.trim() || '';
  if (category) params.set('category', category);
  if (search) params.set('q', search);
  if (!reset && activityRows.length) params.set('before', String(activityRows[activityRows.length - 1].log_id));

  try {
    const res = await fetch(`api/activity.php?${params}`, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data.message || 'The activity log could not be loaded.');
    // every reply carries the server's time in its Date header
    const serverNow = Date.parse(res.headers.get('Date') || '');
    if (!Number.isNaN(serverNow)) activityClockOffset = serverNow - Date.now();
    activityRows = activityRows.concat(data.data || []);
    activityHasMore = (data.data || []).length === ACTIVITY_PAGE_SIZE;
    renderActivityTable();
  } catch (e) {
    body.innerHTML = activityMessageRow('Could not load the activity log. Check your connection, then choose Refresh.');
  } finally {
    activityLoading = false;
  }
}

function queueActivitySearch() {
  clearTimeout(activitySearchTimer);
  activitySearchTimer = setTimeout(() => loadActivityLog(true), 300);
}
