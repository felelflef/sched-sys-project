function loadStateFromStorage() {
  try {
    const storedUser = localStorage.getItem('sti_auth_user');
    if (storedUser) {
      try {
        const u = JSON.parse(storedUser);
        if (u && u.email) CURRENT_USER = u;
      } catch (e) {}
    }

    const storedRooms = JSON.parse(localStorage.getItem('sti_rooms') || 'null');
    if (Array.isArray(storedRooms) && storedRooms.length > 0) ROOMS = storedRooms;

    const sy = localStorage.getItem('sti_school_years');
    if (sy) SCHOOL_YEARS = JSON.parse(sy);

    const st = localStorage.getItem('sti_school_terms');
    if (st) SCHOOL_TERMS = JSON.parse(st);

    const cs = localStorage.getItem('sti_curriculum_subjects');
    if (cs) CURRICULUM_SUBJECTS = JSON.parse(cs);

    const as = localStorage.getItem('sti_academic_sections');
    if (as) {
      ACADEMIC_SECTIONS = JSON.parse(as);
      ACADEMIC_SECTIONS.forEach(s => {
        if (!s.termId) s.termId = 1;
        if (!s.shift) s.shift = 'AM';
      });
    }

    const fac = localStorage.getItem('sti_faculty_data');
    if (fac) {
      const parsedFac = JSON.parse(fac);
      if (Array.isArray(parsedFac) && parsedFac.length > 0) {
        FACULTY = parsedFac;
      }
    }
    const storedCatalog = JSON.parse(localStorage.getItem('sti_subject_catalog') || 'null');
    if (Array.isArray(storedCatalog) && storedCatalog.length > 0) SUBJECTS = storedCatalog;

    const storedSets = JSON.parse(localStorage.getItem('sti_subject_sets') || 'null');
    if (Array.isArray(storedSets)) SUBJECT_SETS = storedSets;

    const storedDepts = JSON.parse(localStorage.getItem('sti_departments') || 'null');
    if (Array.isArray(storedDepts) && storedDepts.length > 0) DEPARTMENTS = storedDepts;

    const storedCerts = JSON.parse(localStorage.getItem('sti_fcc_certificates') || 'null');
    if (Array.isArray(storedCerts)) FCC_CERTIFICATES = storedCerts;

    const activeSy = SCHOOL_YEARS.find(y => y.isActive) || SCHOOL_YEARS[0];
    if (activeSy && !SCHOOL_TERMS.some(t => t.yearId === activeSy.id && t.isActive)) {
      const firstTerm = SCHOOL_TERMS.find(t => t.yearId === activeSy.id && t.termName === '1st Sem') 
        || SCHOOL_TERMS.find(t => t.yearId === activeSy.id);
      if (firstTerm) {
        SCHOOL_TERMS.forEach(t => t.isActive = (t.id === firstTerm.id));
      }
    }
  } catch (e) {
    console.warn('LocalStorage load warning:', e);
  }
}

function saveStateToStorage() {
  try {
    localStorage.setItem('sti_rooms', JSON.stringify(ROOMS));
    localStorage.setItem('sti_subject_catalog', JSON.stringify(SUBJECTS));
    localStorage.setItem('sti_departments', JSON.stringify(DEPARTMENTS));
    localStorage.setItem('sti_fcc_certificates', JSON.stringify(FCC_CERTIFICATES));
    localStorage.setItem('sti_subject_sets', JSON.stringify(SUBJECT_SETS));
    localStorage.setItem('sti_school_years', JSON.stringify(SCHOOL_YEARS));
    localStorage.setItem('sti_school_terms', JSON.stringify(SCHOOL_TERMS));
    localStorage.setItem('sti_curriculum_subjects', JSON.stringify(CURRICULUM_SUBJECTS));
    localStorage.setItem('sti_academic_sections', JSON.stringify(ACADEMIC_SECTIONS));
    localStorage.setItem('sti_faculty_data', JSON.stringify(FACULTY));
    if (typeof MASTER_SCHEDULE_DATA !== 'undefined' && Array.isArray(MASTER_SCHEDULE_DATA) && MASTER_SCHEDULE_DATA.length > 0) {
      localStorage.setItem('sti_master_schedule_data', JSON.stringify(MASTER_SCHEDULE_DATA));
    }
  } catch (e) {
    console.warn('LocalStorage save warning:', e);
  }
}

const CACHED_SCHOOL_DATA_KEYS = ['sti_rooms', 'sti_subject_catalog', 'sti_departments', 'sti_fcc_certificates', 'sti_subject_sets',
  'sti_school_years', 'sti_school_terms', 'sti_curriculum_subjects', 'sti_academic_sections', 'sti_faculty_data', 'sti_master_schedule_data', 'sti_viewing_term'];
function clearCachedSchoolData() {
  if (typeof IS_STANDALONE !== 'undefined' && IS_STANDALONE) return;
  try { CACHED_SCHOOL_DATA_KEYS.forEach(key => localStorage.removeItem(key)); } catch (e) {}
  if (typeof viewingTermId !== 'undefined') viewingTermId = null;
}

loadStateFromStorage();
