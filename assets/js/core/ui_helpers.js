window.alert = function(message, type = 'auto') {
  const text = String(message);
  let stack = document.getElementById('toastStack');
  if (!stack) {
    stack = document.createElement('div');
    stack.id = 'toastStack';
    stack.setAttribute('aria-live', 'polite');
    document.body.appendChild(stack);
  }

  const isProblem = type === 'error' || type === 'warning' || /^(\s*⚠|cannot|can't|could not|failed|access denied|the server did not|please|someone else|this class can't)/i.test(text)
    || /(can't|cannot|wasn't saved|already exists|no changes were made|not available|reassign|isn't ready yet|needs sections)/i.test(text);
  const isSuccess = !isProblem && (type === 'success'
    || /(saved|published|created|added|deleted|updated|changed|restored|applied|imported|downloaded|generated|locked|unlocked|discarded|backup download started|successfully)/i.test(text));
  const variant = isProblem ? 'toast-problem' : isSuccess ? 'toast-success' : 'toast-info';

  const existing = [...stack.children].find(el => el.dataset.toastText === text);
  if (existing) existing.remove();
  while (stack.children.length >= 4) {
    const victim = [...stack.children].find(el => !el.classList.contains('toast-problem')) || stack.firstElementChild;
    if (victim) victim.remove();
    else break;
  }

  const toast = document.createElement('div');
  toast.className = `toast ${variant}`;
  toast.dataset.toastText = text;
  toast.setAttribute('role', isProblem ? 'alert' : 'status');

  const body = document.createElement('div');
  body.className = 'toast-text';
  body.textContent = text;

  const close = document.createElement('button');
  close.className = 'toast-close';
  close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss message');
  close.textContent = '×';

  let dismissTimer = null;
  let remaining = isProblem ? 12000 : 5000;
  let startedAt = 0;
  const dismiss = () => {
    clearTimeout(dismissTimer);
    toast.remove();
  };
  const startTimer = () => {
    if (type === 'error') return;
    startedAt = Date.now();
    clearTimeout(dismissTimer);
    dismissTimer = setTimeout(dismiss, Math.max(800, remaining));
  };
  const pauseTimer = () => {
    if (!dismissTimer) return;
    clearTimeout(dismissTimer);
    dismissTimer = null;
    remaining = Math.max(800, remaining - (Date.now() - startedAt));
  };

  close.addEventListener('click', dismiss);
  toast.addEventListener('mouseenter', pauseTimer);
  toast.addEventListener('mouseleave', startTimer);
  toast.addEventListener('focusin', pauseTimer);
  toast.addEventListener('focusout', startTimer);

  toast.append(body, close);
  stack.appendChild(toast);
  startTimer();
  return toast;
};

function requireManageData(action = 'do this') {
  if (canManageData()) return true;
  alert(`Access Denied: Only Academic Head / Admin or Program Head / Assistant Principal can ${action}.`);
  return false;
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (modal) modal.style.display = 'none';
}

const FOCUSABLE_IN_MODAL = 'a[href], button:not([disabled]), input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

document.addEventListener('keydown', event => {
  const open = [...document.querySelectorAll('.modal-overlay')].filter(m => getComputedStyle(m).display !== 'none');
  const top = open[open.length - 1];
  if (event.key === 'Tab' && top && !document.querySelector('.confirm-dialog-overlay')) {
    const focusable = [...top.querySelectorAll(FOCUSABLE_IN_MODAL)].filter(el => el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || !top.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !top.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
    return;
  }
  if (event.key !== 'Escape') return;
  if (top) {
    const closeButton = top.querySelector('button[onclick*="close" i]');
    if (closeButton) closeButton.click();
    else top.style.display = 'none';
    return;
  }
  const exportMenu = document.getElementById('exportDropdownMenu');
  if (exportMenu && exportMenu.style.display === 'block') {
    if (typeof closeExportMenu === 'function') closeExportMenu();
    else exportMenu.style.display = 'none';
    document.getElementById('btnExport')?.focus({ preventScroll: true });
    return;
  }
  const userMenu = document.getElementById('userDropdownMenu');
  if (userMenu && userMenu.style.display === 'block') {
    userMenu.style.display = 'none';
    document.getElementById('userMenuBtn')?.focus({ preventScroll: true });
  }
});

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.modal-overlay button').forEach(btn => {
    if (!btn.getAttribute('aria-label') && /^[×✕]$/.test(btn.textContent.trim())) btn.setAttribute('aria-label', 'Close');
  });
});

const dialogReturnFocus = new Map();
function focusOpenedDialog(overlay) {
  const box = overlay.querySelector('.modal') || overlay;
  const visible = el => el.offsetParent !== null;
  let target = null;
  if (!window.matchMedia('(pointer: coarse)').matches) {
    target = [...box.querySelectorAll('input:not([type=hidden]):not([disabled]):not([readonly]), select:not([disabled]), textarea:not([disabled])')].find(visible)
      || [...box.querySelectorAll('button:not([disabled])')].find(visible);
  }
  if (!target) {
    if (!box.hasAttribute('tabindex')) box.setAttribute('tabindex', '-1');
    target = box;
  }
  target.focus({ preventScroll: true });
}
document.addEventListener('DOMContentLoaded', () => {
  const modalObserver = new MutationObserver(records => {
    records.forEach(record => {
      const overlay = record.target;
      if (!overlay.classList || !overlay.classList.contains('modal-overlay')) return;
      const isOpen = getComputedStyle(overlay).display !== 'none';
      if (isOpen && !dialogReturnFocus.has(overlay)) {
        dialogReturnFocus.set(overlay, document.activeElement);
        setTimeout(() => focusOpenedDialog(overlay), 0);
      } else if (!isOpen && dialogReturnFocus.has(overlay)) {
        const previous = dialogReturnFocus.get(overlay);
        dialogReturnFocus.delete(overlay);
        if (previous && previous.isConnected && typeof previous.focus === 'function') previous.focus({ preventScroll: true });
      }
    });
  });
  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    modalObserver.observe(overlay, { attributes: true, attributeFilter: ['style', 'class'] });
  });
});

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.nav-item, .stepper-step').forEach(item => {
    item.setAttribute('tabindex', '0');
    item.setAttribute('role', 'button');
  });
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  if (event.target.matches && event.target.matches('button, a, input, select, textarea')) return;
  const item = event.target.closest && event.target.closest('.nav-item, .stepper-step, .class-block-cell[tabindex]');
  if (!item) return;
  event.preventDefault();
  item.click();
});

const LABELLED_FIELD = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea';
let labelLinkCount = 0;
function linkFormLabels(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  const labels = [];
  if (root !== document && root.matches?.('label:not([for]), .form-label:not(label)')) labels.push(root);
  labels.push(...root.querySelectorAll('label:not([for]), .form-label:not(label)'));
  labels.forEach(label => {
    if (label.querySelector('input, select, textarea')) return;
    let field = label.nextElementSibling && label.nextElementSibling.matches(LABELLED_FIELD) ? label.nextElementSibling : null;
    if (!field) {
      const group = label.closest('.form-group');
      const fields = group ? group.querySelectorAll(LABELLED_FIELD) : [];
      if (fields.length === 1) field = fields[0];
    }
    if (!field || field.getAttribute('aria-labelledby') || (field.labels && field.labels.length)) return;
    if (!field.id) field.id = `labelled-field-${++labelLinkCount}`;
    if (label.tagName === 'LABEL') {
      label.htmlFor = field.id;
    } else {
      if (!label.id) label.id = `field-label-${++labelLinkCount}`;
      field.setAttribute('aria-labelledby', label.id);
    }
  });
  const fields = [];
  if (root !== document && root.matches?.('input[placeholder], textarea[placeholder]')) fields.push(root);
  fields.push(...root.querySelectorAll('input[placeholder], textarea[placeholder]'));
  fields.forEach(field => {
    if (!(field.labels && field.labels.length) && !field.getAttribute('aria-label') && !field.getAttribute('aria-labelledby')) {
      field.setAttribute('aria-label', field.placeholder);
    }
  });
}
let labelLinkTimer = null;
const pendingLabelRoots = new Set();
document.addEventListener('DOMContentLoaded', () => {
  linkFormLabels(document);
  new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.id === 'toastStack' || node.classList?.contains('toast')) continue;
        if (node.matches?.('label, .form-label, input[placeholder], textarea[placeholder]')
            || node.querySelector?.('label:not([for]), .form-label:not(label), input[placeholder], textarea[placeholder]')) {
          pendingLabelRoots.add(node);
        }
      }
    }
    if (!pendingLabelRoots.size) return;
    clearTimeout(labelLinkTimer);
    labelLinkTimer = setTimeout(() => {
      const roots = [...pendingLabelRoots];
      pendingLabelRoots.clear();
      roots.forEach(r => { if (r.isConnected) linkFormLabels(r); });
    }, 100);
  }).observe(document.body, { childList: true, subtree: true });
});

function nameInitials(name) {
  return name.split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase() || 'ST';
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function localDateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function fillDepartmentSelect(select, selected, firstOption = '') {
  select.innerHTML = firstOption;
  DEPARTMENTS.forEach(dept => {
    const opt = document.createElement('option');
    opt.value = dept;
    opt.textContent = dept;
    if (dept === selected) opt.selected = true;
    select.appendChild(opt);
  });
}

function sortByChoice(items, choice, addedOrder, label) {
  const added = new Map(items.map((item, index) => [item, addedOrder(item) ?? 1e9 + index]));
  const byLabel = (a, b) => label(a).localeCompare(label(b), undefined, { numeric: true, sensitivity: 'base' });
  const compare = {
    first: (a, b) => added.get(a) - added.get(b),
    recent: (a, b) => added.get(b) - added.get(a),
    az: byLabel,
    za: (a, b) => byLabel(b, a)
  }[choice] || byLabel;
  return [...items].sort(compare);
}

function clearTableSort(bodyId) {
  const table = document.getElementById(bodyId)?.closest('table');
  const order = table && tableOrders.get(table);
  if (!order) return;
  order.direction=0;
  table.querySelector('[aria-sort]')?.removeAttribute('aria-sort');
}

function askConfirm(message, { title = 'Please confirm', confirmLabel = 'Confirm', danger = false } = {}) {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-dialog-overlay';
    overlay.innerHTML = `
      <div class="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirmDialogTitle" aria-describedby="confirmDialogText">
        <h3 id="confirmDialogTitle"></h3>
        <p id="confirmDialogText"></p>
        <div class="confirm-dialog-actions">
          <button type="button" class="btn btn-outline" data-answer="no">Cancel</button>
          <button type="button" class="btn ${danger ? 'btn-danger-solid' : 'btn-primary'}" data-answer="yes"></button>
        </div>
      </div>`;
    overlay.querySelector('h3').textContent = title;
    overlay.querySelector('p').textContent = String(message);
    overlay.querySelector('[data-answer="yes"]').textContent = confirmLabel;

    const previousFocus = document.activeElement;
    const finish = answer => {
      window.removeEventListener('keydown', onKey, true);
      overlay.remove();
      if (previousFocus && previousFocus.focus) previousFocus.focus();
      resolve(answer);
    };
    const onKey = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        finish(false);
      } else if (event.key === 'Tab') {
        const buttons = [...overlay.querySelectorAll('button')];
        const index = buttons.indexOf(document.activeElement);
        event.preventDefault();
        buttons[(index + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length].focus();
      }
    };
    overlay.addEventListener('click', event => {
      if (event.target === overlay) finish(false);
      const button = event.target.closest('[data-answer]');
      if (button) finish(button.dataset.answer === 'yes');
    });
    window.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    overlay.querySelector(danger ? '[data-answer="no"]' : '[data-answer="yes"]').focus();
  });
}

const SEARCHABLE_SELECT_MIN = 8;
let selectSearch = null;

function selectSearchWanted(sel) {
  return !!sel && !sel.multiple && !sel.disabled && !(sel.size > 1) && sel.options.length >= SEARCHABLE_SELECT_MIN
    && !window.matchMedia('(pointer: coarse)').matches;
}

function closeSelectSearch(refocus) {
  if (!selectSearch) return;
  const { select, box } = selectSearch;
  selectSearch = null;
  box.remove();
  if (refocus) select.focus({ preventScroll: true });
}

function setSelectSearchActive(index) {
  const s = selectSearch;
  if (!s || !s.items.length) return;
  s.active = Math.max(0, Math.min(index, s.items.length - 1));
  s.items.forEach(({ item }, i) => item.classList.toggle('is-active', i === s.active));
  const active = s.items[s.active].item;
  s.input.setAttribute('aria-activedescendant', active.id);
  if (active.offsetTop < s.list.scrollTop) s.list.scrollTop = active.offsetTop;
  else if (active.offsetTop + active.offsetHeight > s.list.scrollTop + s.list.clientHeight) s.list.scrollTop = active.offsetTop + active.offsetHeight - s.list.clientHeight;
}

function pickSelectSearch(opt) {
  const sel = selectSearch.select;
  closeSelectSearch(true);
  if (sel.selectedIndex === opt.index) return;
  opt.selected = true;
  sel.dispatchEvent(new Event('input', { bubbles: true }));
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}

function renderSelectSearchList() {
  const s = selectSearch;
  const words = s.input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  s.list.innerHTML = '';
  s.items = [];
  let lastGroup = null;
  [...s.select.options].forEach(opt => {
    if (opt.hidden) return;
    const group = opt.parentElement && opt.parentElement.tagName === 'OPTGROUP' ? opt.parentElement.label : '';
    const text = opt.textContent.trim();
    if (words.length && !words.every(w => `${text} ${group}`.toLowerCase().includes(w))) return;
    if (group && group !== lastGroup) {
      const heading = document.createElement('div');
      heading.className = 'select-search-group';
      heading.textContent = group;
      s.list.appendChild(heading);
    }
    lastGroup = group;
    const item = document.createElement('div');
    const isCurrent = opt.index === s.select.selectedIndex;
    item.className = `select-search-option${isCurrent ? ' is-selected' : ''}${opt.disabled ? ' is-disabled' : ''}`;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(isCurrent));
    item.textContent = text || ' ';
    item.title = text;
    if (!opt.disabled) {
      const index = s.items.length;
      item.id = `selectSearchOption${index}`;
      item.addEventListener('mousedown', event => event.preventDefault());
      item.addEventListener('click', () => pickSelectSearch(opt));
      item.addEventListener('mousemove', () => { if (selectSearch && selectSearch.active !== index) setSelectSearchActive(index); });
      s.items.push({ item, opt });
    } else {
      item.setAttribute('aria-disabled', 'true');
    }
    s.list.appendChild(item);
  });
  if (!s.items.length) {
    const none = document.createElement('div');
    none.className = 'select-search-empty';
    none.textContent = 'No matches';
    s.list.appendChild(none);
  }
  const current = s.items.findIndex(({ opt }) => opt.index === s.select.selectedIndex);
  setSelectSearchActive(words.length || current < 0 ? 0 : current);
}

function positionSelectSearch() {
  const { select, box } = selectSearch;
  const rect = select.getBoundingClientRect();
  const width = Math.min(Math.max(rect.width, 260), window.innerWidth - 16);
  box.style.width = `${width}px`;
  box.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
  const below = window.innerHeight - rect.bottom - 12;
  const above = rect.top - 12;
  if (below >= 240 || below >= above) {
    box.style.top = `${rect.bottom + 4}px`;
    box.style.bottom = '';
    box.style.maxHeight = `${below}px`;
  } else {
    box.style.top = '';
    box.style.bottom = `${window.innerHeight - rect.top + 4}px`;
    box.style.maxHeight = `${above}px`;
  }
}

function handleSelectSearchKeys(event) {
  const s = selectSearch;
  if (!s) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    setSelectSearchActive(s.active + (event.key === 'ArrowDown' ? 1 : -1));
  } else if (event.key === 'PageDown' || event.key === 'PageUp') {
    event.preventDefault();
    setSelectSearchActive(s.active + (event.key === 'PageDown' ? 8 : -8));
  } else if (event.key === 'Enter') {
    event.preventDefault();
    if (s.items[s.active]) pickSelectSearch(s.items[s.active].opt);
  } else if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault();
    event.stopPropagation();
    closeSelectSearch(true);
  }
}

function openSelectSearch(sel) {
  closeSelectSearch(false);
  const box = document.createElement('div');
  box.className = 'select-search';
  const input = document.createElement('input');
  input.type = 'search';
  input.className = 'select-search-input';
  input.placeholder = 'Type to search…';
  input.autocomplete = 'off';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-controls', 'selectSearchList');
  input.setAttribute('aria-label', `Search ${sel.getAttribute('aria-label') || (sel.labels && sel.labels[0] ? sel.labels[0].textContent.trim() : 'the choices')}`);
  const list = document.createElement('div');
  list.className = 'select-search-list';
  list.id = 'selectSearchList';
  list.setAttribute('role', 'listbox');
  box.append(input, list);
  document.body.appendChild(box);
  selectSearch = { select: sel, box, input, list, items: [], active: 0 };
  positionSelectSearch();
  renderSelectSearchList();
  input.addEventListener('input', renderSelectSearchList);
  input.addEventListener('keydown', handleSelectSearchKeys);
  input.focus({ preventScroll: true });
}

document.addEventListener('mousedown', event => {
  const sel = event.target.closest && event.target.closest('select');
  if (selectSearch && !selectSearch.box.contains(event.target)) {
    if (sel === selectSearch.select) {
      event.preventDefault();
      closeSelectSearch(true);
      return;
    }
    closeSelectSearch(false);
  }
  if (event.button !== 0 || !selectSearchWanted(sel)) return;
  event.preventDefault();
  sel.focus({ preventScroll: true });
  openSelectSearch(sel);
}, true);

document.addEventListener('keydown', event => {
  const sel = event.target;
  if (!sel || sel.tagName !== 'SELECT' || !selectSearchWanted(sel)) return;
  if (event.key === 'Enter' || event.key === ' ' || event.key === 'F4' || (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp'))) {
    event.preventDefault();
    openSelectSearch(sel);
  }
});

document.addEventListener('scroll', event => {
  if (selectSearch && !selectSearch.box.contains(event.target)) closeSelectSearch(false);
}, true);
window.addEventListener('resize', () => closeSelectSearch(false));
