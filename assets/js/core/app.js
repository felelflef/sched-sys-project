document.addEventListener('DOMContentLoaded', () => {
  if (CURRENT_USER) {
    beginSchoolDataLoad();
    loadServerState();
  }

  const progFilter = document.getElementById('programFilter');
  if (progFilter) progFilter.addEventListener('change', () => {
    updateSectionDropdown();
    renderGrid();
  });

  const yrFilter = document.getElementById('yearFilter');
  if (yrFilter) yrFilter.addEventListener('change', () => {
    updateSectionDropdown();
    renderGrid();
  });

  const sectionSelect = document.getElementById('sectionSelect');
  if (sectionSelect) {
    sectionSelect.addEventListener('change', (e) => {
      currentSelectedSection = e.target.value;
      renderGrid();
    });
  }

  document.addEventListener('click', (e) => {
    const menu = document.getElementById('exportDropdownMenu');
    const btn = document.getElementById('btnExport');
    if (menu && menu.style.display === 'block' && btn && !btn.contains(e.target) && !menu.contains(e.target)) {
      if (typeof closeExportMenu === 'function') closeExportMenu();
      else menu.style.display = 'none';
    }
  });
});
