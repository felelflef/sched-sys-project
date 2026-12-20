const PAGER_AREAS = ['#page-users', '#page-faculty', '#page-subjects', '#page-rooms', '#page-reports',
  '#stepPanel-3', '#stepPanel-4', '#stepPanel-5', '#stepPanel-6'];
const PAGER_LISTS = 'table.data-table > tbody, table.lifecycle-table > tbody, .util-rows';
const PAGER_SIZES = [10, 25, 50, 0];
let pagerSize = PAGER_SIZES[0];
try {
  const saved = parseInt(localStorage.getItem('sti_rows_per_page'), 10);
  if (PAGER_SIZES.includes(saved)) pagerSize = saved;
} catch (e) {
}
const pagerState = new WeakMap();
const pagerObservers = [];
let pagerQueued = false;

function pagerAnchor(list) {
  if (list.tagName !== 'TBODY') return list;
  const table = list.closest('table');
  return table.closest('.data-table-wrapper') || table;
}

function pagerPageNumbers(page, pages) {
  const shown = [...new Set([1, page - 1, page, page + 1, pages])].filter(n => n >= 1 && n <= pages).sort((a, b) => a - b);
  const out = [];
  shown.forEach((n, i) => {
    if (i > 0 && n - shown[i - 1] > 1) out.push('…');
    out.push(n);
  });
  return out;
}

function pageList(list) {
  orderTableRows(list);
  const items = [...list.children];
  let state = pagerState.get(list);
  if (!state) state = { page: 1 };
  if (list.tagName==='TBODY' && items[0] !== state.first && list.closest('.module-page.active') && items.length) {
    const texts = items.map(item=>item.textContent.trim());
    if (state.texts?.length === texts.length) {
      const changed = texts.reduce((indexes,text,i)=>{if (text!==state.texts[i]) indexes.push(i);return indexes;},[]);
      if (changed.length===1) items[changed[0]].classList.add('record-changed');
    }
    state.texts = texts;
    state.first = items[0];
  }
  const size = pagerSize || items.length || 1;
  const pages = Math.max(1, Math.ceil(items.length / size));
  state.page = Math.min(Math.max(1, state.page), pages);
  items.forEach((item, i) => item.classList.toggle('pager-off', Math.floor(i / size) !== state.page - 1));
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
  const sig = `${from}-${to}/${items.length}|${state.page}/${pages}|${pagerSize}`;
  if (bar.dataset.pagerSig !== sig) {
    bar.dataset.pagerSig = sig;
    bar.innerHTML = html;
  }
}

function refreshPagers() {
  pagerQueued = false;
  PAGER_AREAS.forEach(sel => {
    const area = document.querySelector(sel);
    if (area && area.offsetParent !== null) area.querySelectorAll(PAGER_LISTS).forEach(pageList);
  });
  pagerObservers.forEach(o => o.takeRecords());
}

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
  const anchor = pagerAnchor(list);
  if (anchor.getBoundingClientRect().top < 0) anchor.scrollIntoView({ block: 'start', behavior: 'smooth' });
});

document.addEventListener('change', event => {
  const select = event.target.closest && event.target.closest('.table-pager select');
  if (!select) return;
  pagerSize = parseInt(select.value, 10) || 0;
  try { localStorage.setItem('sti_rows_per_page', String(pagerSize)); } catch (e) { }
  document.querySelectorAll('.table-pager').forEach(bar => { const s = bar.pagerList && pagerState.get(bar.pagerList); if (s) s.page = 1; });
  refreshPagers();
});

const pagerVisibilityObserver = new MutationObserver(queuePagerRefresh);
const schedulePageEl = document.querySelector('#page-schedule');
if (schedulePageEl) pagerVisibilityObserver.observe(schedulePageEl, { attributes: true, attributeFilter: ['class', 'style'] });

PAGER_AREAS.forEach(sel => {
  const area = document.querySelector(sel);
  if (!area) return;
  const observer = new MutationObserver(() => {
    if (area.offsetParent !== null) queuePagerRefresh();
  });
  observer.observe(area, { childList: true, subtree: true });
  pagerVisibilityObserver.observe(area, { attributes: true, attributeFilter: ['class', 'style'] });
  pagerObservers.push(observer);
});
queuePagerRefresh();
