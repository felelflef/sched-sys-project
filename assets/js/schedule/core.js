const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

let MASTER_SCHEDULE_DATA = [];
let currentSelectedSection = '';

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

function jsArg(value) {
  return escapeHtml(JSON.stringify(String(value ?? '')));
}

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
  fullName: v => {
    const [first, ...rest] = v.split(/\s+/);
    if (first.length > 50 || rest.join(' ').length > 50) return 'First and last name must each be 50 characters or fewer.';
    return /^\p{L}[\p{L}\p{M}0-9 .'\u2019-]*$/u.test(v)
      ? null : 'Start with a letter. Use letters, numbers, spaces, periods, apostrophes or hyphens.';
  }
};

let isScheduleInitialized = false;

function schedulePreference(name) {
  return 'sti_schedule_' + name + ':' + (CURRENT_USER?.email || 'local');
}
let viewingTermId = (() => { try { return Number(localStorage.getItem(schedulePreference('term'))) || null; } catch { return null; } })();
function setViewingTerm(termId) {
  viewingTermId = termId || null;
  try {
    if (viewingTermId) localStorage.setItem(schedulePreference('term'), String(viewingTermId));
    else localStorage.removeItem(schedulePreference('term'));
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

function getSchoolCurrentContext() {
  const activeSy = (typeof SCHOOL_YEARS !== 'undefined' ? SCHOOL_YEARS.find(y => y.isActive) : null)
    || (typeof SCHOOL_YEARS !== 'undefined' && SCHOOL_YEARS.length > 0 ? SCHOOL_YEARS[0] : { id: 1, yearCode: 'AY 2026-2027' });

  const terms = (typeof SCHOOL_TERMS !== 'undefined') ? termsOfYear(activeSy.id) : [];
  const college = terms.find(t => t.isActive && schoolLevelOfTerm(t) === 'tertiary');
  const shs = terms.find(t => t.isActive && schoolLevelOfTerm(t) === 'shs');
  const currentTerms = [college, shs].filter(Boolean);
  const faculty = typeof CURRENT_USER !== 'undefined' && CURRENT_USER?.role === 'faculty'
    ? FACULTY.find(f => f.email?.toLowerCase() === CURRENT_USER.email?.toLowerCase()) : null;
  const preferred = faculty && facultyTeachingLevel(faculty) === 'shs' ? shs : college;
  const activeTerm = preferred || currentTerms[0] || terms[0]
    || { id: 1, yearId: activeSy.id, termName: '1st Sem', status: 'active' };

  return { activeSy, activeTerm, currentTerms };
}

function firstIncompleteStep(readiness = evaluateResourceReadiness()) {
  if (!SCHOOL_YEARS.length) return { step: 1, reason: 'Add a school year.' };
  const { activeSy, activeTerm } = getActiveAcademicContext();
  if (!SCHOOL_TERMS.some(t => t.yearId === activeSy.id)) return { step: 2, reason: `Add a semester for ${activeSy.yearCode}.` };

  if (!CURRICULUM_SUBJECTS.some(s => s.termId === activeTerm.id && s.isIncluded)) {
    return { step: 3, reason: `Load and include subjects for ${activeTerm.termName} (${activeSy.yearCode}).` };
  }

  if (!ACADEMIC_SECTIONS.some(s => s.termId === activeTerm.id)) {
    return { step: 4, reason: `Create the sections for ${activeTerm.termName} (${activeSy.yearCode}).` };
  }

  if (readiness?.hasCritical) return { step: 6, reason: readiness.criticalReasons.join('\n• ') };
  return null;
}

function stepLockReason(step, readiness, incomplete) {
  if (step === 4 || step === 5) {
    return incomplete && incomplete.step < step ? `Locked: finish Step ${incomplete.step} first` : '';
  }
  if (step === 7) return readiness.hasCritical ? 'Locked: resolve the critical teacher and room shortages in Step 6 first' : '';
  return '';
}

function updateStepLocks(readiness = evaluateResourceReadiness(), incomplete = firstIncompleteStep(readiness)) {
  [4, 5, 7].forEach(step => {
    const btn = document.getElementById(`stepBtn-${step}`);
    if (!btn) return;
    const reason = stepLockReason(step, readiness, incomplete);
    btn.classList.toggle('locked', !!reason);
    btn.setAttribute('aria-disabled', String(!!reason));
    if (reason) {
      btn.title = reason;
    } else {
      btn.removeAttribute('title');
    }
  });
}

window.clickScheduleStep = function(stepNumber) {
  // Only the timetable step depends on room and faculty readiness.
  const readiness = stepNumber === 7 && canEditSchedule() ? evaluateResourceReadiness() : null;
  const incomplete = firstIncompleteStep(readiness);
  const reason = canEditSchedule() ? stepLockReason(stepNumber, readiness, incomplete) : '';
  if (reason) {
    const detail = incomplete && (stepNumber !== 7 || incomplete.step === 6) ? incomplete.reason : '';
    alert([reason.replace(/^Locked: (.)/, (_, c) => c.toUpperCase()) + '.', detail].filter(Boolean).join('\n\n'));
    return;
  }
  goToScheduleStep(stepNumber);
};

function goToScheduleStep(stepNumber) {
  stepNumber = parseInt(stepNumber, 10);
  if (isNaN(stepNumber) || stepNumber < 1 || stepNumber > 7) stepNumber = 7;
  applyScheduleRole();
  if (!canEditSchedule()) stepNumber = 7;

  const readiness = evaluateResourceReadiness();
  const incompleteStep = firstIncompleteStep(readiness);
  if (isScheduleInitialized && (stepNumber === 4 || stepNumber === 5)) {
    const incomplete = incompleteStep;
    if (incomplete && incomplete.step < stepNumber) {
      const names = { 4: 'Sections', 5: 'Assignments (Optional)' };
      alert(`Step ${stepNumber} (${names[stepNumber]}) isn't ready yet.\n\nFinish Step ${incomplete.step} first:\n\u2022 ${incomplete.reason}`);
      goToScheduleStep(incomplete.step);
      return;
    }
  }
  if (isScheduleInitialized && stepNumber === 7 && canEditSchedule()
    && ACADEMIC_SECTIONS.filter(s => s.termId === getActiveAcademicContext().activeTerm.id).length === 0) {
    alert(`Step 7 (Class Schedule) needs sections.\n\nCreate this term's sections in Step 4 first.`);
    goToScheduleStep(4);
    return;
  }
  ACTIVE_SCHEDULE_STEP = stepNumber;
  if (canEditSchedule()) {
    try { localStorage.setItem(schedulePreference('step'),String(stepNumber)); } catch {}
  }

  const isStepDone = i => i < stepNumber && !(incompleteStep && incompleteStep.step <= i);

  for (let i = 1; i <= 7; i++) {
    const btn = document.getElementById(`stepBtn-${i}`);
    const num = document.getElementById(`stepNum-${i}`);
    if (btn) {
      btn.classList.toggle('active', i === stepNumber);
      btn.classList.toggle('completed', isStepDone(i));
      if (i === stepNumber) btn.setAttribute('aria-current', 'step');
      else btn.removeAttribute('aria-current');
    }
    if (num) {
      if (isStepDone(i)) {
        num.innerHTML = '&check;';
      } else {
        num.textContent = String(i);
      }
    }
  }

  if (stepNumber !== 6) updateStepLocks(readiness, incompleteStep);

  const activeBtn = document.getElementById(`stepBtn-${stepNumber}`);
  const bar = activeBtn && activeBtn.parentElement;
  if (bar && bar.scrollWidth > bar.clientWidth) {
    const left = activeBtn.getBoundingClientRect().left - bar.getBoundingClientRect().left + bar.scrollLeft;
    if (left < bar.scrollLeft || left + activeBtn.offsetWidth > bar.scrollLeft + bar.clientWidth) {
      bar.scrollLeft = left - (bar.clientWidth - activeBtn.offsetWidth) / 2;
    }
  }

  for (let i = 1; i <= 7; i++) {
    const panel = document.getElementById(`stepPanel-${i}`);
    if (panel) {
      panel.classList.toggle('active', i === stepNumber);
    }
  }

  if (stepNumber === 1) renderSchoolYearTable();
  if (stepNumber === 2) renderSchoolTermTable();
  if (stepNumber === 3) {
    updateCurriculumTermFilter();
    renderSubjectOfferingTable();
  }
  renderStepHelp(stepNumber);
  if (stepNumber === 4) renderSectionsTable();
  if (stepNumber === 5) renderRoomPlan();
  if (stepNumber === 6) renderResourceValidation(readiness);
  if (stepNumber === 7) {
    updateSectionDropdown();
    renderGrid();
  }
  updateScheduleStats();
}
