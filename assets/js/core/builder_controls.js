// Sort all matching records before the pager hides rows.
const tableOrders = new WeakMap();
const recordCollator = new Intl.Collator(undefined,{numeric:true,sensitivity:'base'});
function orderTableRows(list) {
  const table = list.closest('table');
  if (!table?.tHead || !table.matches('.data-table,.lifecycle-table')) return;
  let state = tableOrders.get(table);
  if (!state) {
    state = {column:-1,direction:0,order:new WeakMap()};
    tableOrders.set(table,state);
    table.parentElement.classList.add('record-scroll');
    for (const th of table.tHead.rows[0].cells) {
      if (th.children.length || th.colSpan>1 || !th.textContent.trim() ||
          /^(actions?|include)$/i.test(th.textContent.trim())) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'column-order';
      button.textContent = th.textContent.trim();
      th.replaceChildren(button);
      button.onclick = () => {
        state.direction = state.column !== th.cellIndex ? 1 : ({1:-1,'-1':0,0:1})[state.direction];
        state.column = th.cellIndex;
        table.tHead.querySelector('[aria-sort]')?.removeAttribute('aria-sort');
        if (state.direction) th.setAttribute('aria-sort',state.direction>0?'ascending':'descending');
        pagerState.delete(list);
        refreshPagers();
      };
    }
  }
  const rows = [...list.rows];
  if (rows.length < 2 || rows.some(r=>r.cells.length!==table.tHead.rows[0].cells.length)) return;
  rows.forEach((r,i)=>{ if (!state.order.has(r)) state.order.set(r,i); });
  const key = row => {
    const cell = row.cells[state.column];
    return cell?.dataset.sort ?? cell?.textContent.trim() ?? '';
  };
  const sorted = rows.slice().sort((a,b) => {
    if (!state.direction) return state.order.get(a)-state.order.get(b);
    const x=key(a), y=key(b);
    const cmp = /^-?[0-9.]+%?$/.test(x) && /^-?[0-9.]+%?$/.test(y) ? parseFloat(x)-parseFloat(y) : recordCollator.compare(x,y);
    return cmp*state.direction || state.order.get(a)-state.order.get(b);
  });
  if (sorted.some((r,i)=>r!==rows[i])) list.append(...sorted);
}

const filterScopes = '.builder-filter-row, .card-filters, #gridSectionPickers';
function resetListPage(scope) {
  const area = scope.closest('.step-panel, [id^="stepPanel-"], .module-page');
  area?.querySelectorAll('tbody').forEach(list=>pagerState.delete(list));
}
document.addEventListener('DOMContentLoaded', () => {
  for (const scope of document.querySelectorAll(filterScopes)) {
    const controls = [...scope.querySelectorAll('select[id], input[id]')].filter(el=>!['curriculumTermFilter','sectionSelect'].includes(el.id));
    if (!controls.length) continue;
    const grid = scope.id === 'gridSectionPickers';
    // Keep small lists instant. Coalesce repeated keystrokes on larger resource lists.
    for (const input of controls.filter(el=>el.type==='search' && el.oninput && scope.matches('.card-filters') && !scope.closest('#page-activity'))) {
      const render = input.oninput;
      let timer;
      input.oninput = function(event) {
        clearTimeout(timer);
        const area = scope.closest('.step-panel, .module-page');
        const large = (area?.querySelector('tbody')?.rows.length || 0) > 100;
        if (large && this.value) timer=setTimeout(()=>render.call(this,event),150);
        else render.call(this,event);
      };
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Clear filters';
    button.className = 'btn btn-outline btn-sm clear-filters';
    scope.addEventListener('input',()=>resetListPage(scope),true);
    scope.addEventListener('change',()=>resetListPage(scope),true);
    button.onclick = () => {
      resetListPage(scope);
      for (const el of controls) {
        if (el.id.endsWith('SortSelect')) continue;
        if (el.type==='checkbox') el.checked=false;
        else if (el.tagName==='SELECT') el.selectedIndex=0;
        else el.value='';
      }
      if (grid) { updateSectionDropdown(); renderGrid(); return; }
      const trigger = controls.find(el=>el.type==='search') || controls[0];
      trigger.dispatchEvent(new Event(trigger.tagName==='SELECT'?'change':'input',{bubbles:true}));
    };
    const row = scope.querySelector('.grid-controls') || scope;
    row.append(button);
  }
});
