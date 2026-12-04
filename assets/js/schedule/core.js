// master schedule: shared state, helpers and step navigation
// part of the master schedule; the schedule/*.js files load in order (see the page's script tags).

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// global repositories and runtime trackers
let MASTER_SCHEDULE_DATA = [];
let currentSelectedSection = '';

// helpers: time parsing & formatting
function timeToMinutes(timeStr) {
  if (!timeStr) return 0;
  const parts = timeStr.split(':');
  return parseInt(parts[0], 10) * 60 + parseInt(parts[1] || '0', 10);
}

function minutesToTime(mins) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function formatTime12(timeStr) {
  if (!timeStr) return '';
  const [hStr, mStr] = timeStr.split(':');
  let h = parseInt(hStr, 10);
  const m = mStr || '00';
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${m} ${ampm}`;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// encodes a value for use as an argument inside an inline onclick attribute
function jsArg(value) {
  return escapeHtml(JSON.stringify(String(value ?? '')));
}

// form checks matching includes/functions.php. each returns an error message, or null if valid.
const INPUT_RULES = {
  name: (label, v) => /^\p{L}[\p{L}\p{M} .'\-]*$/u.test(v) ? null : `${label} can only contain letters, spaces, periods, apostrophes and hyphens.`,
  code: (label, v) => /^[A-Za-z0-9][A-Za-z0-9 \-]*$/.test(v) ? null : `${label} can only contain letters, numbers, spaces and hyphens.`,
  text: (label, v) => (/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,:;&\/()'+#\-]*$/u.test(v) && /\p{L}/u.test(v)) ? null : `${label} must contain a letter and only ordinary punctuation.`,
  int: (label, raw, min, max) => {
    const text = String(raw).trim();
    const n = Number(text);
    return text !== '' && Number.isInteger(n) && n >= min && n <= max ? null : `${label} must be a whole number from ${min} to ${max}.`;
  },
  hours: (label, raw) => {
    const text = String(raw).trim();
    const n = Number(text);
    return text !== '' && n >= 0 && n <= 6 && Number.isInteger(n * 2) ? null : `${label} must be from 0 to 6, in steps of 0.5.`;
  },
  schoolYear: v => {
    const m = /^AY (20\d{2})-(20\d{2})$/.exec(v);
    return m && Number(m[2]) === Number(m[1]) + 1 ? null : 'School year must look like AY 2026-2027, and the second year must follow the first.';
  },
  password: v => {
    if (v.length < 8) return 'Password must be at least 8 characters.';
    if (v.length > 72) return 'Password must be 72 characters or fewer.';
    return /[A-Za-z]/.test(v) && /\d/.test(v) ? null : 'Password must include at least one letter and one number.';
  },
  // full names are stored as a first word and the remainder, each up to 50 characters
  fullName: v => {
    const [first, ...rest] = v.split(/\s+/);
    if (first.length > 50 || rest.join(' ').length > 50) return 'First and last name must each be 50 characters or fewer.';
    return INPUT_RULES.name('Full name', v);
  }
};

// step navigation controller

let isScheduleInitialized = false;

// each person picks the term they work on, kept in their browser, so a college registrar and an SHS coordinator
// can each work on their own term. the school's current term (set for everyone in step 2) is the default, and
// the server keeps using it for its own checks. everything that says "active term" in the app means this one.
let viewingTermId = (() => { try { return Number(localStorage.getItem('sti_viewing_term')) || null; } catch (e) { return null; } })();
function setViewingTerm(termId) {
  viewingTermId = termId || null;
  try {
    if (viewingTermId) localStorage.setItem('sti_viewing_term', String(viewingTermId));
    else localStorage.removeItem('sti_viewing_term');
  } catch (e) {}
  if (typeof refreshAllSchedulingViews === 'function') refreshAllSchedulingViews();
}
window.setViewingTerm = setViewingTerm;

function getActiveAcademicContext() {
  const viewed = viewingTermId && typeof SCHOOL_TERMS !== 'undefined' ? SCHOOL_TERMS.find(t => t.id === viewingTermId) : null;
  const viewedYear = viewed && typeof SCHOOL_YEARS !== 'undefined' ? SCHOOL_YEARS.find(y => y.id === viewed.yearId) : null;
  if (viewed && viewedYear) return { activeSy: viewedYear, activeTerm: viewed };
  return getSchoolCurrentContext();
}

// the school's current year and term, as set for everyone
function getSchoolCurrentContext() {
  const activeSy = (typeof SCHOOL_YEARS !== 'undefined' ? SCHOOL_YEARS.find(y => y.isActive) : null)
    || (typeof SCHOOL_YEARS !== 'undefined' && SCHOOL_YEARS.length > 0 ? SCHOOL_YEARS[0] : { id: 1, yearCode: 'AY 2026-2027' });

  const terms = (typeof SCHOOL_TERMS !== 'undefined') ? termsOfYear(activeSy.id) : [];
  let activeTerm = terms.find(t => t.isActive);

  // with no active term, the year's earliest term becomes active
  if (!activeTerm && terms.length > 0) {
    activeTerm = terms[0];
    activeTerm.isActive = true;
  }

  if (!activeTerm) {
    activeTerm = { id: 1, yearId: activeSy.id, termName: '1st Sem', status: 'active', isActive: true };
  }

  return { activeSy, activeTerm };
}

// steps: 1 school year, 2 school term, 3 load subjects, 4 create sections, 5 rooms & teachers,
// 6 validate resources, 7 timetable. returns the first unfinished setup step, or null when all are done.
function firstIncompleteStep() {
  if (!SCHOOL_YEARS.length) return { step: 1, reason: 'Add a school year.' };
  const { activeSy } = getActiveAcademicContext();
  if (!SCHOOL_TERMS.some(t => t.yearId === activeSy.id)) return { step: 2, reason: `Add a school term for ${activeSy.yearCode}.` };

  const { activeTerm } = getActiveAcademicContext();
  if (!CURRICULUM_SUBJECTS.some(s => s.termId === activeTerm.id && s.isIncluded)) {
    return { step: 3, reason: `Load and include subjects for ${activeTerm.termName} (${activeSy.yearCode}).` };
  }

  if (!ACADEMIC_SECTIONS.some(s => s.termId === activeTerm.id)) {
    return { step: 4, reason: `Create the sections for ${activeTerm.termName} (${activeSy.yearCode}).` };
  }

  const readiness = evaluateResourceReadiness();
  if (readiness.hasCritical) return { step: 6, reason: readiness.criticalReasons.join('\n• ') };
  return null;
}

// why a step can't be opened yet, or '' when it can. sections need steps 1-3; rooms & teachers needs sections;
// the timetable needs no critical shortages. the stepper greys these steps out and refuses clicks on them.
function stepLockReason(step) {
  if (step === 4 || step === 5) {
    const incomplete = firstIncompleteStep();
    return incomplete && incomplete.step < step ? `Locked: finish Step ${incomplete.step} first` : '';
  }
  if (step === 7) return evaluateResourceReadiness().hasCritical ? 'Locked: resolve the critical teacher and room shortages in Step 6 first' : '';
  return '';
}

// locks steps 4, 5 and 7 until the steps they need are done, and shows why on hover
function updateStepLocks() {
  [4, 5, 7].forEach(step => {
    const btn = document.getElementById(`stepBtn-${step}`);
    if (!btn) return;
    const reason = stepLockReason(step);
    btn.classList.toggle('locked', !!reason);
    btn.setAttribute('aria-disabled', String(!!reason));
    if (reason) {
      btn.title = reason;
    } else {
      btn.removeAttribute('title');
    }
  });
}

// a click on a step in the stepper bar: a locked step says why and stays closed
window.clickScheduleStep = function(stepNumber) {
  const reason = canEditSchedule() ? stepLockReason(stepNumber) : '';
  if (reason) {
    const incomplete = firstIncompleteStep();
    const detail = incomplete && (stepNumber !== 7 || incomplete.step === 6) ? `\n\n• ${incomplete.reason}` : '';
    alert(`${reason.replace(/^Locked: (.)/, (_, c) => c.toUpperCase())}.${detail}`);
    return;
  }
  goToScheduleStep(stepNumber);
};

// opens a schedule builder step, unless an earlier step it needs isn't done yet, and draws that step
function goToScheduleStep(stepNumber) {
  stepNumber = parseInt(stepNumber, 10);
  if (isNaN(stepNumber) || stepNumber < 1 || stepNumber > 7) stepNumber = 7;
  applyScheduleRole();
  if (!canEditSchedule()) stepNumber = 7;

  // gatekeeper: a step opens only once the steps it depends on are done (sections need steps 1-3, rooms &
  // instructors needs sections). only when the user moves through the steps, never during page startup.
  if (isScheduleInitialized && (stepNumber === 4 || stepNumber === 5)) {
    const incomplete = firstIncompleteStep();
    if (incomplete && incomplete.step < stepNumber) {
      const names = { 4: 'Create Sections', 5: 'Rooms & Teachers' };
      alert(`Step ${stepNumber} (${names[stepNumber]}) isn't ready yet.\n\nFinish Step ${incomplete.step} first:\n\u2022 ${incomplete.reason}`);
      goToScheduleStep(incomplete.step);
      return;
    }
  }
  if (isScheduleInitialized && stepNumber === 7 && canEditSchedule()
    && ACADEMIC_SECTIONS.filter(s => s.termId === getActiveAcademicContext().activeTerm.id).length === 0) {
    alert(`Step 7 (Timetable) needs sections.\n\nCreate this term's sections in Step 4 first.`);
    goToScheduleStep(4);
    return;
  }
  ACTIVE_SCHEDULE_STEP = stepNumber;

  // a step only shows as done when it really is finished
  const incompleteStep = firstIncompleteStep();
  const isStepDone = i => i < stepNumber && !(incompleteStep && incompleteStep.step <= i);

  // update stepper bar indicators
  for (let i = 1; i <= 7; i++) {
    const btn = document.getElementById(`stepBtn-${i}`);
    const num = document.getElementById(`stepNum-${i}`);
    if (btn) {
      btn.classList.toggle('active', i === stepNumber);
      btn.classList.toggle('completed', isStepDone(i));
    }
    if (num) {
      if (isStepDone(i)) {
        num.innerHTML = '&check;';
      } else {
        num.textContent = String(i);
      }
    }
  }

  updateStepLocks();

  // on a screen too narrow for all seven steps, the bar scrolls sideways so the current step is in view
  const activeBtn = document.getElementById(`stepBtn-${stepNumber}`);
  const bar = activeBtn && activeBtn.parentElement;
  if (bar && bar.scrollWidth > bar.clientWidth) {
    const left = activeBtn.getBoundingClientRect().left - bar.getBoundingClientRect().left + bar.scrollLeft;
    if (left < bar.scrollLeft || left + activeBtn.offsetWidth > bar.scrollLeft + bar.clientWidth) {
      bar.scrollLeft = left - (bar.clientWidth - activeBtn.offsetWidth) / 2;
    }
  }

  // update active panel
  for (let i = 1; i <= 7; i++) {
    const panel = document.getElementById(`stepPanel-${i}`);
    if (panel) {
      panel.classList.toggle('active', i === stepNumber);
    }
  }

  // render step content
  if (stepNumber === 1) renderSchoolYearTable();
  if (stepNumber === 2) renderSchoolTermTable();
  if (stepNumber === 3) {
    updateCurriculumTermFilter();
    renderSubjectOfferingTable();
  }
  renderStepHelp(stepNumber);
  if (stepNumber === 4) renderSectionsTable();
  if (stepNumber === 5) renderRoomPlan();
  if (stepNumber === 6) renderResourceValidation();
  if (stepNumber === 7) {
    updateSectionDropdown();
    renderGrid();
  }
  updateScheduleStats();
}
