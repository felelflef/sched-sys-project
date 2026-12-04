// application bootstrapper & initialization

document.addEventListener('DOMContentLoaded', () => {
  fillSavedYearsMissingLevelTerms();
  applySchoolLevelOptions();
  renderDeptFilterOptions();
  renderSubjectDeptFilterOptions();
  renderSubjectDatalist();
  renderGrid();
  renderScheduleViewer();
  renderRoomTable();
  renderFacultyCards();
  renderSubjectTable();
  renderUserTable();
  syncUsersFromDB();
  loadServerState();
});
