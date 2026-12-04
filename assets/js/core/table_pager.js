// table pager
// long tables and lists show one page of rows with page numbers under them, instead of one long scroll.
// it works on top of each table: whenever a table is drawn, redrawn (a search or filter) or sorted, its rows are
// paged again, so no table's own code changes. tables with no more rows than the smallest page are left as they are.

// the pages it watches, and the tables and lists in them that it pages (timetable grids are never paged)
const PAGER_AREAS = ['#page-users', '#page-faculty', '#page-subjects', '#page-rooms', '#page-activity', '#page-reports',
  '#stepPanel-3', '#stepPanel-4', '#stepPanel-5', '#stepPanel-6'];
const PAGER_LISTS = 'table.data-table > tbody, table.lifecycle-table > tbody, .util-rows, #roomPlanList';
const PAGER_SIZES = [10, 25, 50, 0];   // rows per page; 0 shows all
let pagerSize = PAGER_SIZES[0];
try {
  const saved = parseInt(localStorage.getItem('sti_rows_per_page'), 10);
  if (PAGER_SIZES.includes(saved)) pagerSize = saved;
} catch (e) {
  // storage can be blocked; the default is used
}
const pagerState = new WeakMap();   // list -> { page, first, firstText, count }: the page shown and the list as it was then
const pagerObservers = [];
let pagerQueued = false;

// the element the page controls go after: a table's scroll wrapper (or the table), or the list itself
function pagerAnchor(list) {
  if (list.tagName !== 'TBODY') return list;
  const table = list.closest('table');
  return table.closest('.data-table-wrapper') || table;
}

// "1 2 3 … 8": the first and last pages, and the ones around the current page
function pagerPageNumbers(page, pages) {
  const shown = [...new Set([1, page - 1, page, page + 1, pages])].filter(n => n >= 1 && n <= pages).sort((a, b) => a - b);
  const out = [];
  shown.forEach((n, i) => {
    if (i > 0 && n - shown[i - 1] > 1) out.push('…');
    out.push(n);
  });
  return out;
}

// splits a long table or list into pages and draws the page numbers under it; keeps the page when the same rows are redrawn
function pageList(list) {
  const items = [...list.children];
  let state = pagerState.get(list);
  // the page is kept when the list is sorted (same rows), redrawn with the same data after a save, or grows at the end
  // (the activity log's load older changes): it still starts with the same row and has no fewer rows. A search or
  // filter changes the list, so it starts again at page 1.
  const firstText = items[0] ? items[0].textContent : '';
  const sameList = state && ((state.first && list.contains(state.first)) || (state.firstText === firstText && items.length >= state.count));
  if (!sameList) state = { page: 1 };
  const size = pagerSize || items.length || 1;
  const pages = Math.max(1, Math.ceil(items.length / size));
  state.page = Math.min(Math.max(1, state.page), pages);
  items.forEach((item, i) => item.classList.toggle('pager-off', Math.floor(i / size) !== state.page - 1));
  state.first = items[0] || null;
  state.firstText = firstText;
  state.count = items.length;
  pagerState.set(list, state);

  const anchor = pagerAnchor(list);
  let bar = anchor.nextElementSibling && anchor.nextElementSibling.classList.contains('table-pager') ? anchor.nextElementSibling : null;
  if (items.length <= PAGER_SIZES[0]) {
    if (bar) bar.remove();
    return;
  }
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'table-pager';
    anchor.after(bar);
  }
  bar.pagerList = list;
  const from = (state.page - 1) * size + 1;
  const to = Math.min(items.length, state.page * size);
  const html = `
    <span class="pager-info">Showing ${from}–${to} of ${items.length}</span>
    <div class="pager-pages" role="group" aria-label="Pages">
      <button type="button" class="btn btn-outline btn-sm" data-page="prev" ${state.page === 1 ? 'disabled' : ''} aria-label="Previous page">‹ Prev</button>
      ${pagerPageNumbers(state.page, pages).map(n => n === '…' ? '<span class="pager-gap" aria-hidden="true">…</span>'
        : `<button type="button" class="btn btn-sm ${n === state.page ? 'btn-primary' : 'btn-outline'}" data-page="${n}" ${n === state.page ? 'aria-current="page"' : ''} aria-label="Page ${n}">${n}</button>`).join('')}
      <button type="button" class="btn btn-outline btn-sm" data-page="next" ${state.page === pages ? 'disabled' : ''} aria-label="Next page">Next ›</button>
    </div>
    <label class="pager-size">Rows per page
      <select class="form-input" aria-label="Rows per page">
        ${PAGER_SIZES.map(n => `<option value="${n}" ${n === pagerSize ? 'selected' : ''}>${n || 'All'}</option>`).join('')}
      </select>
    </label>`;
  if (bar.innerHTML !== html) bar.innerHTML = html;
}

// pages every long table and list in the watched pages. its own changes are dropped from the watchers afterwards,
// so drawing the page controls doesn't start another round.
function refreshPagers() {
  pagerQueued = false;
  PAGER_AREAS.forEach(sel => {
    const area = document.querySelector(sel);
    if (area) area.querySelectorAll(PAGER_LISTS).forEach(pageList);
  });
  pagerObservers.forEach(o => o.takeRecords());
}

// runs once after the current batch of changes; a timer (not the next screen paint) so tabs in the background stay paged too
function queuePagerRefresh() {
  if (pagerQueued) return;
  pagerQueued = true;
  setTimeout(refreshPagers, 0);
}

document.addEventListener('click', event => {
  const button = event.target.closest && event.target.closest('.table-pager button[data-page]');
  if (!button) return;
  const bar = button.closest('.table-pager');
  const list = bar.pagerList;
  const state = list && pagerState.get(list);
  if (!state) return;
  const target = button.dataset.page;
  state.page = target === 'prev' ? state.page - 1 : target === 'next' ? state.page + 1 : parseInt(target, 10);
  pageList(list);
  pagerObservers.forEach(o => o.takeRecords());
  // the top of the table comes back into view when it had scrolled away
  const anchor = pagerAnchor(list);
  if (anchor.getBoundingClientRect().top < 0) anchor.scrollIntoView({ block: 'start', behavior: 'smooth' });
});

document.addEventListener('change', event => {
  const select = event.target.closest && event.target.closest('.table-pager select');
  if (!select) return;
  pagerSize = parseInt(select.value, 10) || 0;
  try { localStorage.setItem('sti_rows_per_page', String(pagerSize)); } catch (e) { /* kept for this visit only */ }
  // every list goes back to page 1 with the new size
  document.querySelectorAll('.table-pager').forEach(bar => { const s = bar.pagerList && pagerState.get(bar.pagerList); if (s) s.page = 1; });
  refreshPagers();
});

// watch the pages for tables being drawn, redrawn or sorted
PAGER_AREAS.forEach(sel => {
  const area = document.querySelector(sel);
  if (!area) return;
  const observer = new MutationObserver(queuePagerRefresh);
  observer.observe(area, { childList: true, subtree: true });
  pagerObservers.push(observer);
});
queuePagerRefresh();
