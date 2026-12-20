document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.nav-item[data-module]').forEach(item => {
    item.addEventListener('click', () => {
      const role = CURRENT_USER && CURRENT_USER.role;
      const home = homePageForRole(role);
      const parentSection = item.closest('.nav-section');
      const hiddenForRole = getComputedStyle(item).display === 'none'
        || (parentSection && parentSection.classList.contains('nav-section-admin') && role === 'faculty')
        || (item.dataset.module === 'users' && CURRENT_USER && role !== 'admin')
        || ((item.dataset.module === 'schedule' || item.dataset.module === 'reports') && role === 'faculty');
      if (hiddenForRole && item.dataset.module !== home) {
        window.switchPage(home);
        return;
      }
      const mod = item.dataset.module;
      document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
      item.classList.add('active');
      syncMobileSection(item);
      document.querySelectorAll('.module-page').forEach(p => p.classList.remove('active'));
      const pageEl = document.getElementById(`page-${mod}`);
      if (pageEl) pageEl.classList.add('active');
      const info = MODULE_TITLES[mod];
      if (info) {
        const hTitle = document.getElementById('headerTitle');
        if (hTitle) hTitle.textContent = info.title;
        const hSub = document.getElementById('headerSubtitle');
        if (hSub) hSub.textContent = info.sub;
      }
      const aiToggle = document.getElementById('aiPanelToggle');
      if (aiToggle) aiToggle.hidden = !(mod === 'schedule' || mod === 'viewer');
      if (mod !== 'schedule' && mod !== 'viewer' && typeof setAiPanelOpen === 'function') setAiPanelOpen(false);
      try {
        localStorage.setItem('sti_active_page', mod);
        if (CURRENT_USER?.email) localStorage.setItem(schedulePreference('page'),mod);
      } catch (e) {}

      if (!CURRENT_USER || typeof isScheduleInitialized === 'undefined' || isScheduleInitialized) {
        if (mod === 'rooms') renderRoomTable();
        if (mod === 'viewer') {
          if (typeof renderScheduleViewer === 'function') renderScheduleViewer();
        }
        if (mod === 'faculty') renderFacultyCards();
        if (mod === 'subjects') renderSubjectTable();
        if (mod === 'schedule') {
          if (ACTIVE_SCHEDULE_STEP === 4) renderSectionsTable();
          if (ACTIVE_SCHEDULE_STEP === 3) renderSubjectOfferingTable(true);
          renderGrid();
          updateScheduleStats();
        }
        if (mod === 'users') renderUserTable();
        if (mod === 'activity') loadActivityLog(true);
        if (mod === 'reports') renderScheduleReports();
      }
    });
  });

  try {
    const savedPage = CURRENT_USER?.email ? localStorage.getItem(schedulePreference('page')) || localStorage.getItem('sti_active_page') : null;
    if (savedPage) {
      window.switchPage(document.querySelector(`.nav-item[data-module="${savedPage}"]`) ? savedPage : homePageForRole(CURRENT_USER && CURRENT_USER.role));
    }
  } catch (e) {}
  syncMobileSection(document.querySelector('.nav-item.active'));

  document.addEventListener('click', function(e) {
    const menu = document.getElementById('userDropdownMenu');
    const btn = document.getElementById('userMenuBtn');
    if (menu && menu.style.display === 'block' && btn && !btn.contains(e.target) && !menu.contains(e.target)) {
      menu.style.display = 'none';
    }
  });
});

const lastPageInSection = {};
function syncMobileSection(item) {
  const section = item && item.closest('.nav-section[data-section]');
  if (!section) return;
  const name = section.dataset.section;
  lastPageInSection[name] = item.dataset.module;
  document.querySelectorAll('.nav-section[data-section]').forEach(s => s.classList.toggle('mobile-current', s === section));
  document.querySelectorAll('.mobile-section-btn').forEach(btn => {
    const isCurrent = btn.dataset.section === name;
    btn.classList.toggle('active', isCurrent);
    if (isCurrent) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  });
}

window.openMobileSection = function(name) {
  const section = document.querySelector(`.nav-section[data-section="${name}"]`);
  if (!section || (section.classList.contains('nav-section-admin') && CURRENT_USER?.role === 'faculty')) return;
  const pages = [...section.querySelectorAll('.nav-item[data-module]')].filter(item => getComputedStyle(item).display !== 'none');
  const target = pages.find(item => item.dataset.module === lastPageInSection[name]) || pages[0];
  if (target) target.click();
};

window.switchPage = function(mod) {
  const navItem = document.querySelector(`.nav-item[data-module="${mod}"]`);
  if (navItem) navItem.click();
};

window.toggleUserMenu = function(e) {
  if (e) e.stopPropagation();
  const menu = document.getElementById('userDropdownMenu');
  if (menu) {
    menu.style.display = menu.style.display === 'block' ? 'none' : 'block';
  }
};
