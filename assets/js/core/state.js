const ROLE_NAMES = { admin: 'Academic Head/Admin', 'program-head': 'Program Head/Assistant Principal', faculty: 'Faculty' };
function roleName(role) {
  return ROLE_NAMES[role] || role || 'User';
}

let CURRENT_USER = null;
let ROOMS = [];
let SUBJECTS = [];
let DEPARTMENTS = [];
let FACULTY = [];
let FCC_CERTIFICATES = [];

function certificateCovers(cert, subjectCode, area) {
  if (!area || !(cert.areas || []).includes(area)) return false;
  const chosen = cert.subjects || [];
  return chosen.length === 0 || chosen.includes((subjectCode || '').trim().toUpperCase());
}

function certificateScopeLabel(cert) {
  const chosen = cert.subjects || [];
  return (cert.areas || []).join(', ') + (chosen.length ? ` · ${chosen.length} subject${chosen.length === 1 ? '' : 's'}` : '');
}

function subjectArea(subjectCode) {
  const target = (subjectCode || '').trim().toUpperCase();
  const subj = SUBJECTS.find(s => (s.code || '').trim().toUpperCase() === target);
  return subj ? subj.dept : '';
}

let _prepKeyRefS = null, _prepKeyLenS = -1, _prepKeyRefC = null, _prepKeyLenC = -1;
let _prepKeyByCode = new Map(), _prepLabelByKey = new Map();
function ensurePrepKeyIndex() {
  if (_prepKeyRefS === SUBJECTS && _prepKeyLenS === SUBJECTS.length &&
      _prepKeyRefC === CURRICULUM_SUBJECTS && _prepKeyLenC === CURRICULUM_SUBJECTS.length) return;
  _prepKeyByCode = new Map();
  _prepLabelByKey = new Map();
  for (const s of SUBJECTS) {
    const k = String(s.code || '').trim().toUpperCase();
    const raw = String(s.title || '').trim().replace(/\s+/g, ' ');
    const norm = raw.toLowerCase();
    if (k && norm) {
      _prepKeyByCode.set(k, norm);
      if (!_prepLabelByKey.has(norm)) _prepLabelByKey.set(norm, raw);
    }
  }
  for (const s of CURRICULUM_SUBJECTS) {
    const k = String(s.code || '').trim().toUpperCase();
    const raw = String(s.name || '').trim().replace(/\s+/g, ' ');
    const norm = raw.toLowerCase();
    if (k && norm && !_prepKeyByCode.has(k)) {
      _prepKeyByCode.set(k, norm);
      if (!_prepLabelByKey.has(norm)) _prepLabelByKey.set(norm, raw);
    }
  }
  _prepKeyRefS = SUBJECTS;
  _prepKeyLenS = SUBJECTS.length;
  _prepKeyRefC = CURRICULUM_SUBJECTS;
  _prepKeyLenC = CURRICULUM_SUBJECTS.length;
}
function subjectPrepKey(code, fallbackTitle = '') {
  const normCode = String(code || '').trim().toUpperCase();
  if (!normCode) return '';
  ensurePrepKeyIndex();
  const lookedUp = _prepKeyByCode.get(normCode);
  if (lookedUp) return lookedUp;
  const raw = String(fallbackTitle || '').trim().replace(/\s+/g, ' ');
  if (raw) {
    const norm = raw.toLowerCase();
    if (!_prepLabelByKey.has(norm)) _prepLabelByKey.set(norm, raw);
    return norm;
  }
  return normCode;
}
function subjectPrepLabel(prepKey) {
  ensurePrepKeyIndex();
  return _prepLabelByKey.get(prepKey) || prepKey;
}

function termExcludedRoomIds(termId) {
  const id = termId ?? (typeof getActiveAcademicContext === 'function' ? getActiveAcademicContext().activeTerm?.id : null);
  const term = SCHOOL_TERMS.find(t => t.id === id);
  return new Set((term?.excludedRooms || []).map(Number).filter(n => n > 0));
}
function isRoomIncludedForTerm(room, termId) {
  if (!room) return false;
  const roomObj = typeof room === 'string' ? ROOMS.find(r => r.code === room) : room;
  if (!roomObj) return false;
  return !termExcludedRoomIds(termId).has(Number(roomObj.dbId));
}
function includedRoomsForTerm(termId) {
  const excluded = termExcludedRoomIds(termId);
  return ROOMS.filter(r => !excluded.has(Number(r.dbId)));
}

function termExcludedFacultyIds(termId) {
  const id = termId ?? (typeof getActiveAcademicContext === 'function' ? getActiveAcademicContext().activeTerm?.id : null);
  const term = SCHOOL_TERMS.find(t => t.id === id);
  return new Set((term?.excludedFaculty || []).map(Number).filter(n => n > 0));
}
function isFacultyIncludedForTerm(fac, termId) {
  if (!fac) return false;
  const facObj = typeof fac === 'string' ? FACULTY.find(f => f.name === fac) : fac;
  if (!facObj) return false;
  return !termExcludedFacultyIds(termId).has(Number(facObj.dbId));
}
function includedFacultyForTerm(termId, level = null) {
  const excluded = termExcludedFacultyIds(termId);
  return FACULTY.filter(f => !excluded.has(Number(f.dbId)) && (!level || facultyTeachesLevel(f, level)));
}

function facultyCertificates(fac, certs = FCC_CERTIFICATES) {
  const held = fac?.certificates || [];
  return certs.filter(c => held.includes(c.id));
}

function coveringCertificate(fac, subjectCode, certs = FCC_CERTIFICATES) {
  const area = subjectArea(subjectCode);
  return area ? facultyCertificates(fac, certs).find(c => certificateCovers(c, subjectCode, area)) || null : null;
}

function isFacultyQualified(fac, subjectCode, certs = FCC_CERTIFICATES) {
  return !!coveringCertificate(fac, subjectCode, certs);
}

const DEFAULT_LOAD_UNITS = { 'Full-time': { min: 24, max: 39 }, 'Part-time': { min: 15, max: 24 } };
function setDefaultLoadUnits(loads) {
  ['Full-time', 'Part-time'].forEach(status => {
    const r = loads && loads[status];
    if (r && Number.isFinite(Number(r.min)) && Number(r.max) > 0) {
      const max = status === 'Full-time' ? Math.max(30, Math.min(39, Number(r.max))) : Number(r.max);
      DEFAULT_LOAD_UNITS[status] = { min: Math.min(max, Math.max(status === 'Full-time' ? 24 : 0, Number(r.min))), max };
    }
  });
}
function defaultLoadUnits(status) {
  return DEFAULT_LOAD_UNITS[status === 'Part-time' ? 'Part-time' : 'Full-time'];
}
function facultyMinUnits(fac, level = activeSchoolLevel()) {
  const min = Number(fac?.minLoad ?? defaultLoadUnits(fac?.status).min);
  if (fac?.status !== 'Full-time') return min;
  const teaching = facultyTeachingLevel(fac);
  return Math.max(min, teaching === 'shs' || (teaching === 'mixed' && level === 'shs') ? 30 : 24);
}
function facultyMaxUnits(fac) {
  const max = Number(fac?.maxLoad) || defaultLoadUnits(fac?.status).max;
  return fac?.status === 'Full-time' ? Math.min(39, max) : max;
}

function facultySetupIssues(fac) {
  const missing = [];
  if (!fac.email || !fac.name) missing.push('account');
  if (!DEPARTMENTS.includes(fac.dept)) missing.push('department');
  if (!['Full-time','Part-time'].includes(fac.status)) missing.push('employment status');
  if (!TEACHING_LEVEL_NAMES[fac.teachingLevel]) missing.push('teaching level');
  const min = facultyMinUnits(fac, facultyTeachingLevel(fac) === 'tertiary' ? 'tertiary' : 'shs');
  const max = facultyMaxUnits(fac);
  if (!Number.isInteger(min) || min < 0 || !Number.isInteger(max) || max < Math.max(3, min) || max > 40) missing.push('valid load');
  if (!facultyCertificates(fac).length) missing.push('FCC certificate');
  if (fac.status === 'Part-time' && (!fac.availableDays?.length || !fac.availableShifts?.some(availabilityWindow))) missing.push('availability');
  return missing;
}

const LAB_HOURS_PER_UNIT = 3;
function subjectLabUnits(subj) {
  const units = Number(subj?.units) || 0;
  if (subj && subj.labUnits !== undefined && subj.labUnits !== null && subj.labUnits !== '') {
    return Math.min(Math.max(Number(subj.labUnits) || 0, 0), units);
  }
  if (!(Number(subj?.labHours) > 0)) return 0;
  return Math.min(units, Math.max(units - Math.round(Number(subj.lecHours) || 0), 1));
}
function subjectLecUnits(subj) {
  return Math.max((Number(subj?.units) || 0) - subjectLabUnits(subj), 0);
}
// Shared with PHP so the room, credit and contact-hour rules agree.
const collegeLabs = new Map();
for (const row of JSON.parse(document.getElementById('collegeLabs').textContent)) {
  for (const code of row.codes) collegeLabs.set(code, row);
}
function collegeLab(program, code) {
  const row = collegeLabs.get(String(code || '').toUpperCase().replace(/[\s-]/g, ''));
  return row?.programs.includes(program) ? row : null;
}
function collegeLabProfile(s) {
  const row = collegeLab(s.program, s.code);
  if (!row) return null;
  return { units: row.lecture + row.labUnits, labUnits: row.labUnits,
    lecHours: row.lecture, labHours: row.labHours, type: 'lab' };
}
function applyCollegeLab(s) {
  const profile = collegeLabProfile(s);
  return profile ? { ...s, ...profile } : s;
}

// Academic credit and contact time are separate. Never round a load to hide bad input.
function collegeProfile(s) {
  const lab = collegeLabProfile(s);
  if (lab) return lab;
  const u = Number(s.units), code = String(s.code || '').trim(), title = s.name || s.title || '';
  const area = (s.area || subjectArea(code) || '').trim();
  const profile = (lecHours, labHours, labUnits = labHours) =>
    ({ units: lecHours + labUnits, lecHours, labHours, labUnits });
  if (/^STIC\s*100[27]$/i.test(code) || /^Euthenics\s*(1|2|I|II)$/i.test(title.trim())) return profile(1, 0);
  if (s.program === 'BSTM' && (/^STIC\s*1003$/i.test(code) || /computer productivity tools?/i.test(title)))
    return profile(0, 3, 1);
  if (/^GE(?:DC)?[ -]?\d/i.test(code)) return profile(3, 0);
  if (/^IT\s*\/\s*Computing$/i.test(area) || ['BSIT','BSCS'].includes(s.program)) {
    if ((s.labHours > 0 || s.labUnits > 0 || s.type === 'lab') && !/^STIC[ -]?100[34]$/i.test(code))
      return profile(2, 3, 1);
    return null;
  }
  if (s.program === 'HRS' && !/^STIC/i.test(code)) {
    if (u === 5 || u === 7) return profile(2, u - 2);
    if (u === 3) return profile(3, 0);
  }
  return null;
}

function subjectPartMinutes(subj) {
  const lec = Number(subj?.lecHours) || 0;
  const lab = Number(subj?.labHours) || 0;
  if (subj?.type === 'lab' && lab === 0) return { lec: 0, lab: Math.round((lec || subj.units || 3) * 60) };
  if (lec + lab === 0) return { lec: Math.round((Number(subj?.units) || 3) * 60), lab: 0 };
  return { lec: Math.round(lec * 60), lab: Math.round(lab * 60) };
}
function subjectParts(subj) {
  const minutes = subjectPartMinutes(subj);
  return ['lec', 'lab'].filter(part => minutes[part] > 0).map(part => ({ part, minutes: minutes[part] }));
}
function isTourismLab(room) {
  return room.type === 'Special' && /tourism/i.test(room.code);
}

function isBarLab(room) {
  return room.type === 'Bar' || (room.type === 'Special' && /\bbar\b/i.test(room.code));
}

function labKindFor(program, subject) {
  const row = collegeLab(program, subject?.code);
  if (row) return row.room;
  if (program === 'BSTM' && (/^STIC\s*1003$/i.test(subject?.code) || /computer productivity tools?/i.test(subject?.name))) return 'CompLab';
  if (subject && /^it\s*\/\s*computing$/i.test((subjectArea(subject.code) || '').trim())) return 'CompLab';
  if (KITCHEN_PROGRAMS.includes(program)) return 'Kitchen';
  if (TOURISM_LAB_PROGRAMS.includes(program)) return 'Tourism';
  return 'CompLab';
}

function isLabRoomFor(room, program, subject, rooms = ROOMS) {
  if (!room) return false;
  const kind = labKindFor(program, subject);
  if (kind === 'Bar') return isBarLab(room);
  if (kind === 'Kitchen') {
    return room.type === 'Kitchen' || (room.type === 'Special' && /kitchen/i.test(room.code));
  }
  if (kind === 'Tourism') {
    return isTourismLab(room) || (room.type === 'CompLab' && !rooms.some(isTourismLab));
  }
  return room.type === 'CompLab';
}
const ROOM_KIND_LABELS = { lecture: 'Lecture room', lab: 'Computer lab', special: 'Specialized lab' };
const ROOM_KIND_SHORT = { lecture: 'Lecture', lab: 'Lab', special: 'Special lab' };
function roomKindOf(roomCode) {
  const room = ROOMS.find(r => r.code === roomCode);
  if (!room) return 'lecture';
  if (room.type === 'CompLab') return 'lab';
  if (['Special','Kitchen','Bar'].includes(room.type) || /kitchen|tourism|\bbar\b/i.test(room.code)) return 'special';
  return 'lecture';
}
function classPart(cls, subj, program) {
  const room = ROOMS.find(r => r.code === cls.room);
  return subjectPartMinutes(subj).lab > 0 && isLabRoomFor(room, program, subj) ? 'lab' : 'lec';
}
function subjectPartLabel(subj, part) {
  return subjectParts(subj).length > 1 ? `${subj.code} ${part === 'lab' ? 'lab' : 'lecture'}` : subj.code;
}

function sectionAdviser(sec) {
  const saved = String(sec?.adviser || '').trim();
  if (!saved) return null;
  return FACULTY.find(f => (f.email || '').toLowerCase() === saved.toLowerCase()) || FACULTY.find(f => f.name === saved) || null;
}
function sectionAdviserName(sec) {
  const fac = sectionAdviser(sec);
  return fac ? fac.name : '';
}

function homePageForRole(role) {
  return role === 'faculty' ? 'viewer' : 'schedule';
}

function canManageData() {
  return !!(CURRENT_USER && (CURRENT_USER.role === 'admin' || CURRENT_USER.role === 'program-head'));
}

let USERS = [];

const MODULE_TITLES = {
  schedule: { title: 'Master Schedule', sub: 'Set up the semester and build the weekly timetable' },
  viewer:   { title: 'View Timetables', sub: 'Weekly timetables by section, teacher or room' },
  reports:  { title: 'Room Utilization', sub: 'Explore occupancy, compare rooms and find available times' },
  rooms:    { title: 'Room Information', sub: 'Rooms, capacity and weekly schedules' },
  faculty:  { title: 'Faculty Profiles', sub: 'Teachers and the subjects they can teach' },
  subjects: { title: 'Subject Catalog', sub: 'Courses, subject areas and units' },
  users:    { title: 'User Management', sub: 'Accounts, roles and passwords' },
  activity: { title: 'Activity Log', sub: 'Who changed what, and when' },
};

let ACTIVE_SCHEDULE_STEP = 7;
let SCHEDULE_SNAPSHOTS = [];
let SCHEDULE_PUBLICATIONS = [];

let SCHOOL_YEARS = [];

const LEVEL_PROGRAMS = { tertiary: ['BSCS', 'BSIT', 'BSTM', 'HRS'], shs: ['HTCUA', 'HTTO', 'ASSH', 'B&E', 'ICT-SCPT'] };
const LEVEL_YEARS = { tertiary: [1, 2, 3, 4], shs: [11, 12] };
const PROGRAM_YEARS = { HRS: [1, 2] };
function yearsForProgram(program, level) {
  return PROGRAM_YEARS[program] || LEVEL_YEARS[level] || LEVEL_YEARS.tertiary;
}
function isRetiredProgram(program) {
  return !Object.values(LEVEL_PROGRAMS).some(list => list.includes(program));
}
const KITCHEN_PROGRAMS = ['HRS', 'HTCUA'];
const TOURISM_LAB_PROGRAMS = ['BSTM', 'HTTO'];
const LEVEL_NAMES = { tertiary: 'College', shs: 'Senior High School' };

function schoolLevelOfTerm(term) {
  const level = term && (term.level || (SCHOOL_YEARS.find(y => y.id === term.yearId) || {}).level);
  return level === 'shs' ? 'shs' : 'tertiary';
}
function termSchoolLevel(termId) {
  return schoolLevelOfTerm(SCHOOL_TERMS.find(t => t.id === termId));
}
function activeSchoolLevel() {
  return schoolLevelOfTerm(typeof getActiveAcademicContext === 'function' ? getActiveAcademicContext().activeTerm : SCHOOL_TERMS.find(t => t.isActive));
}
const TEACHING_LEVEL_NAMES = { tertiary: 'Tertiary', shs: 'SHS', mixed: 'Mixed (SHS and Tertiary)' };
function facultyTeachingLevel(fac) {
  return fac && TEACHING_LEVEL_NAMES[fac.teachingLevel] ? fac.teachingLevel : 'tertiary';
}
function facultyTeachesLevel(fac, level) {
  const teaches = facultyTeachingLevel(fac);
  return teaches === 'mixed' || teaches === level;
}
function sectionSchoolLevel(sectionCode) {
  const { activeTerm } = getActiveAcademicContext();
  const sec = ACADEMIC_SECTIONS.find(s => s.code === sectionCode && s.termId === activeTerm.id) || ACADEMIC_SECTIONS.find(s => s.code === sectionCode);
  return sec ? termSchoolLevel(sec.termId) : activeSchoolLevel();
}

function yearLevelLabel(year) {
  const n = Number(year);
  return n >= 11 ? `Grade ${n}` : `Year ${n}`;
}
function yearLevelOptionLabel(year) {
  const n = Number(year);
  return n >= 11 ? `Grade ${n}` : `${n}${['st', 'nd', 'rd'][n - 1] || 'th'} Year`;
}
function termsOfYear(yearId) {
  return SCHOOL_TERMS.filter(t => t.yearId === yearId)
    .sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')) || a.id - b.id);
}

let SCHOOL_TERMS = [];
let CURRICULUM_SUBJECTS = [];

function subjectSetItem(s) {
  return { code: s.code, name: s.name, units: s.units, labUnits: subjectLabUnits(s), lecHours: s.lecHours, labHours: s.labHours, type: s.type, program: s.program, year: Number(s.year) };
}
let SUBJECT_SETS = [];
let ACADEMIC_SECTIONS = [];
function isSectionIncluded(sec) {
  return !!sec && sec.isIncluded !== false;
}
function includedSectionsForTerm(termId) {
  return ACADEMIC_SECTIONS.filter(s => s.termId === termId && isSectionIncluded(s));
}
let UNASSIGNED_CLASSES = [];

const CATALOG_LEVEL_NAMES = { tertiary: 'College', shs: 'SHS', both: 'Both' };
function catalogLevel(subj) {
  return subj && CATALOG_LEVEL_NAMES[subj.level] ? subj.level : 'both';
}
function catalogFitsLevel(subj, level) {
  const own = catalogLevel(subj);
  return own === 'both' || own === level;
}
