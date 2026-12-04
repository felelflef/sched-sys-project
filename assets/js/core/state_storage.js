// browser storage — loading and saving the app's data in this browser

function migrateSavedAreas() {
  try {
    if (localStorage.getItem('sti_areas_2026')) return;
    localStorage.setItem('sti_areas_2026', '1');
  } catch (e) {
    return;
  }
  const rename = area => AREA_RENAMES[area] || area;
  DEPARTMENTS = [...new Set([...DEPARTMENTS.map(rename), ...STANDARD_AREAS])];
  SUBJECTS.forEach(s => {
    s.dept = rename(s.dept);
    if (s.dept === 'General Education' && /^(PE|NSTP|PATHFIT)/i.test(s.code)) s.dept = 'PE & NSTP';
  });
  STANDARD_SUBJECTS.forEach(s => { if (!SUBJECTS.some(x => x.code.toUpperCase() === s.code.toUpperCase())) SUBJECTS.push({ ...s }); });
  FACULTY.forEach(f => { f.dept = rename(f.dept); });
  FCC_CERTIFICATES.forEach(c => {
    c.areas = [...new Set((c.areas || []).map(rename))];
    const m = /^FCC - (.+)$/.exec(c.name);
    if (m && AREA_RENAMES[m[1]] && !FCC_CERTIFICATES.some(o => o !== c && o.name === `FCC - ${AREA_RENAMES[m[1]]}`)) c.name = `FCC - ${AREA_RENAMES[m[1]]}`;
  });
  STANDARD_AREAS.forEach(area => {
    if (FCC_CERTIFICATES.some(c => c.areas.length === 1 && c.areas[0] === area)) return;
    FCC_CERTIFICATES.push({ id: Math.max(0, ...FCC_CERTIFICATES.map(c => c.id)) + 1, name: `FCC - ${area}`, areas: [area] });
  });
  const pe = FCC_CERTIFICATES.find(c => c.areas.length === 1 && c.areas[0] === 'PE & NSTP');
  FACULTY.forEach(f => {
    if (facultyCertificates(f).some(c => c.areas.includes('General Education')) && !(f.certificates || []).includes(pe.id)) f.certificates = [...(f.certificates || []), pe.id];
  });
  saveStateToStorage();
}

// localStorage synchronization helpers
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

    migrateSavedAreas();

    // older saved profiles listed single subjects; those become FCC certificates for the subjects' areas
    let convertedQuals = false;
    FACULTY.forEach(f => { if (convertMainQualsToCertificates(f)) convertedQuals = true; });
    if (convertedQuals) saveStateToStorage();

    // self-healing: ensure active term matches active school year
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

// saves every shared list (rooms, subjects, terms, sections, classes...) to localStorage so a reload shows the same data before the server answers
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

// the browser's copy of the school's data (timetables, sections, teachers and their emails). it only speeds up
// opening the app; the database is the real copy. it is removed on sign-out, so a shared computer keeps none of it.
const CACHED_SCHOOL_DATA_KEYS = ['sti_rooms', 'sti_subject_catalog', 'sti_departments', 'sti_fcc_certificates', 'sti_subject_sets',
  'sti_school_years', 'sti_school_terms', 'sti_curriculum_subjects', 'sti_academic_sections', 'sti_faculty_data', 'sti_master_schedule_data', 'sti_viewing_term'];
function clearCachedSchoolData() {
  // opened from disk, the browser copy is the only copy, so it stays
  if (typeof IS_STANDALONE !== 'undefined' && IS_STANDALONE) return;
  try { CACHED_SCHOOL_DATA_KEYS.forEach(key => localStorage.removeItem(key)); } catch (e) {}
  if (typeof viewingTermId !== 'undefined') viewingTermId = null;
}

// initial state load
loadStateFromStorage();
