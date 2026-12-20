let searchResults = [];
let searchActiveIndex = -1;

function searchCandidates() {
  const { activeTerm } = getActiveAcademicContext();
  const termIds = [activeTerm.id, ...concurrentTermIds(activeTerm.id)];
  const sections = ACADEMIC_SECTIONS.filter(s => termIds.includes(s.termId)).map(s => ({
    kind: 'section', label: s.code, value: s.code, termId: s.termId,
    detail: s.termId === activeTerm.id ? s.name : `${s.name} · ${termWithLevel(s.termId)}`
  }));
  const teachers = FACULTY.map(f => ({ kind: 'teacher', label: f.name, detail: f.dept || 'Teacher', value: f.name }));
  const rooms = ROOMS.map(r => ({ kind: 'room', label: r.code, detail: `${r.type}, ${r.cap} seats`, value: r.code }));
  const subjects = SUBJECTS.map(s => ({ kind: 'subject', label: s.code, detail: s.title || s.name || '', value: s.code }));
  return [...sections, ...teachers, ...rooms, ...subjects];
}

const SEARCH_KIND_LABELS = { section: 'Section', teacher: 'Teacher', room: 'Room', subject: 'Subject' };

function renderSearchResults() {
  const list = document.getElementById('globalSearchResults');
  const input = document.getElementById('globalSearchInput');
  if (!list || !input) return;
  const query = input.value.trim().toLowerCase();
  if (!query) {
    searchResults = [];
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    return;
  }
  const scored = searchCandidates().map(item => {
    const label = item.label.toLowerCase();
    const text = `${label} ${item.detail.toLowerCase()}`;
    const score = label.startsWith(query) ? 0 : text.includes(query) ? 1 : -1;
    return { item, score };
  }).filter(x => x.score >= 0);
  scored.sort((a, b) => a.score - b.score || a.item.label.localeCompare(b.item.label));
  searchResults = scored.slice(0, 8).map(x => x.item);
  searchActiveIndex = searchResults.length ? 0 : -1;
  list.innerHTML = searchResults.length
    ? searchResults.map((r, i) => `<li role="option" id="globalSearchOption${i}" class="global-search-option${i === searchActiveIndex ? ' active' : ''}" aria-selected="${i === searchActiveIndex}"
        onmousedown="event.preventDefault(); openSearchResult(${i})"><span class="global-search-kind">${SEARCH_KIND_LABELS[r.kind]}</span>
        <strong>${escapeHtml(r.label)}</strong> <span class="global-search-detail">${escapeHtml(r.detail)}</span></li>`).join('')
    : '<li class="global-search-empty">No section, teacher, room or subject matches.</li>';
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-activedescendant', searchActiveIndex >= 0 ? `globalSearchOption${searchActiveIndex}` : '');
}

function openSearchResult(index) {
  const result = searchResults[index];
  if (!result) return;
  const input = document.getElementById('globalSearchInput');
  input.value = '';
  renderSearchResults();
  input.blur();
  if (result.kind === 'subject') {
    switchPage('subjects');
    const filter = document.getElementById('subjectSearchInput');
    if (filter) { filter.value = result.value; renderSubjectTable(); }
    return;
  }
  if (result.termId) {
    if (typeof viewerTermId !== 'undefined') viewerTermId = result.termId;
    if (result.termId !== getActiveAcademicContext().activeTerm.id) setViewingTerm(result.termId);
  }
  switchPage('viewer');
  setViewerMode(result.kind);
  setViewerSelection(result.value);
}

function handleSearchKeys(event) {
  if (!searchResults.length && event.key !== 'Escape') return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    searchActiveIndex = (searchActiveIndex + step + searchResults.length) % searchResults.length;
    document.querySelectorAll('.global-search-option').forEach((li, i) => {
      li.classList.toggle('active', i === searchActiveIndex);
      li.setAttribute('aria-selected', String(i === searchActiveIndex));
    });
    event.target.setAttribute('aria-activedescendant', `globalSearchOption${searchActiveIndex}`);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    openSearchResult(Math.max(searchActiveIndex, 0));
  } else if (event.key === 'Escape') {
    event.target.value = '';
    renderSearchResults();
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const input = document.getElementById('globalSearchInput');
  if (!input) return;
  input.addEventListener('input', renderSearchResults);
  input.addEventListener('keydown', handleSearchKeys);
  input.addEventListener('blur', () => setTimeout(() => { const list = document.getElementById('globalSearchResults'); if (list) list.hidden = true; }, 150));
  input.addEventListener('focus', () => { if (input.value.trim()) renderSearchResults(); });

  document.addEventListener('keydown', event => {
    if (!CURRENT_USER) return;
    if (document.querySelector('.confirm-dialog-overlay, dialog[open]')
        || [...document.querySelectorAll('.modal-overlay')].some(m => getComputedStyle(m).display !== 'none')) return;
    const tag = event.target?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target?.isContentEditable;
    if (((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k')
        || (!typing && !event.ctrlKey && !event.metaKey && !event.altKey && event.key === '/')) {
      event.preventDefault();
      input.focus();
      input.select();
      return;
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && !typing && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      const onViewer = document.getElementById('page-viewer')?.classList.contains('active');
      const onGrid = document.getElementById('page-schedule')?.classList.contains('active')
        && document.getElementById('stepPanel-7')?.classList.contains('active');
      if (!onViewer && !onGrid) return;
      event.preventDefault();
      if (typeof stepTimetable === 'function') stepTimetable(onViewer, event.key === 'ArrowRight' ? 1 : -1);
    }
  });
});
