// Run with: node tools/tests/shs_generation_regression.js
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const root = join(__dirname, '../..');
const alerts = [];
const reviews = [];
const context = vm.createContext({
  performance, setTimeout, clearTimeout, assert,
  window: { matchMedia: () => ({ matches: false }) },
  document: { getElementById: () => null },
  IS_STANDALONE: true,
  closeModal() {},
  alert: message => alerts.push(message),
  askConfirm: async message => { reviews.push(message); return false; },
  saveTermSchedule() { throw new Error('Cancelled draft must never be saved'); }
});
for (const file of ['core/state.js', 'schedule/core.js', 'schedule/rules.js', 'schedule/generator.js', 'ai/ai_schedule.js']) {
  vm.runInContext(readFileSync(join(root, 'assets/js', file), 'utf8'), context, { filename: file });
}

const tests = String.raw`
const passes = [];
function test(name, run) {
  run();
  passes.push(name);
}
function reset(level = 'shs', shift = 'AM') {
  const shs = level === 'shs';
  const program = shs ? 'ICT-SCPT' : 'BSIT';
  SCHOOL_YEARS = [{ id: 1, yearCode: 'AY 2030-2031' }];
  SCHOOL_TERMS = [{ id: 1, yearId: 1, termName: 'First', level, startDate: '2030-08-01', endDate: '2030-12-01' }];
  ACADEMIC_SECTIONS = [{ termId: 1, code: 'TEST1', program, year: shs ? 11 : 1, studentCount: 30, shift }];
  MASTER_SCHEDULE_DATA = [];
  CURRICULUM_SUBJECTS = [];
  SUBJECTS = [];
  FCC_CERTIFICATES = [];
  FACULTY = [];
  ROOMS = [{ code: 'LR-101', type: 'Lecture', cap: 40 }];
  getActiveAcademicContext = () => ({ activeTerm: SCHOOL_TERMS[0], activeSy: SCHOOL_YEARS[0] });
}
function subject(code, hours, units = hours) {
  const { program, year } = ACADEMIC_SECTIONS[0];
  CURRICULUM_SUBJECTS.push({ termId: 1, code, name: code, program, year, units, type: 'lecture', lecHours: hours, labHours: 0 });
  SUBJECTS.push({ code, dept: 'Testing' });
}
function teacher(name, subjects, ranges, maxLoad = 30, days = ['Mon']) {
  const id = FCC_CERTIFICATES.length + 1;
  FCC_CERTIFICATES.push({ id, areas: ['Testing'], subjects });
  FACULTY.push({ name, certificates: [id], status: 'Part-time', teachingLevel: 'mixed',
    availableDays: days, availableShifts: ranges, maxLoad, minLoad: 0 });
}
function locked(subjectCode, from, to, teacher = 'Teacher A', section = 'TEST1') {
  return { id: 'LOCK-' + from, termId: 1, locked: true, section, subjectCode, instructor: teacher,
    room: 'LR-101', day: 'Mon', startTime: from, endTime: to };
}
function generate(seed = []) {
  return generateBestSchedules({ seed }).slice().sort((a, b) => a.startTime.localeCompare(b.startTime));
}

for (const [shift, from, to] of [['AM', '06:30', '08:30'], ['MIDSHIFT', '09:00', '11:00'], ['PM', '10:00', '12:00']]) {
  test(shift + ' begins at its shift opening and ends when class hours are complete', () => {
    reset('shs', shift);
    subject('A', 1);
    subject('B', 1);
    teacher('Teacher A', ['A', 'B'], [shift]);
    const classes = generate();
    assert.equal(classes.length, 2);
    assert.equal(classes[0].startTime, from);
    assert.equal(classes[1].endTime, to);
    assert.equal(shsSectionGaps(classes).length, 0);
  });
}

test('a 6:30 AM to 3:00 PM SHS day stays continuous with a teacher change', () => {
  reset();
  subject('A', 2); subject('B', 2.5); subject('C', 2); subject('D', 2);
  teacher('Teacher A', ['A', 'B'], ['06:30-11:00']);
  teacher('Teacher B', ['C', 'D'], ['11:00-15:00']);
  const classes = generate();
  assert.equal(classes.length, 4);
  assert.equal(classes[0].startTime, '06:30');
  assert.equal(classes[1].endTime, '11:00');
  assert.equal(classes[2].instructor, 'Teacher B');
  assert.equal(classes[3].endTime, '15:00');
  assert.equal(shsSectionGaps(classes).length, 0);
});

test('SHS can meet a subject at different times on different days', () => {
  reset();
  subject('A', 4);
  teacher('Teacher A', ['A'], ['07:00-11:00'], 30, ['Mon', 'Thu']);
  const monday = locked('OTHER', '09:00', '11:00', 'Teacher B');
  const thursday = { ...locked('OTHER', '07:00', '09:00', 'Teacher B'), day: 'Thu' };
  const classes = generate([monday, thursday]).filter(c => !c.locked);
  assert.equal(classes.length, 2);
  assert.equal(classes.find(c => c.day === 'Mon').startTime, '07:00');
  assert.equal(classes.find(c => c.day === 'Thu').startTime, '09:00');
});

test('SHS schedules can extend a locked block that ends off the half-hour grid', () => {
  reset();
  subject('A', 1);
  teacher('Teacher A', ['A'], ['08:00-16:00']);
  const seed = [locked('OTHER', '06:30', '08:15', 'Teacher B')];
  const classes = generate(seed);
  assert.equal(classes[0], seed[0]);
  assert.equal(classes[1].startTime, '08:15');
  assert.equal(shsSectionGaps(classes).length, 0);
});

test('a 270-minute stretch and a full 60-minute break meet the SHS boundary', () => {
  assert.equal(teacherGetsBreakIn([[390, 600]], 600, 660, SHS_MAX_STRETCH_MINUTES), true);
  assert.equal(teacherGetsBreakIn([[390, 600]], 600, 661, SHS_MAX_STRETCH_MINUTES), false);
  assert.equal(teacherGetsBreakIn([[390, 660]], 719, 779, SHS_MAX_STRETCH_MINUTES), false);
  assert.equal(teacherGetsBreakIn([[390, 660]], 720, 780, SHS_MAX_STRETCH_MINUTES), true);
  assert.equal(teacherGetsBreakIn([[390, 660]], 660, 720), true);
});

test('an overlapping College class counts toward the SHS teacher break', () => {
  reset();
  subject('A', 1);
  teacher('Teacher A', ['A'], ['11:00-13:00']);
  SCHOOL_TERMS.push({ ...SCHOOL_TERMS[0], id: 2, level: 'tertiary' });
  MASTER_SCHEDULE_DATA = [{ ...locked('OTHER', '06:30', '11:00', 'Teacher A', 'COLLEGE1'), termId: 2, room: 'LR-201' }];
  const classes = generate();
  assert.equal(classes.length, 1);
  assert.equal(classes[0].startTime, '12:00');
});

test('College generation leaves the required break when the teaching stretch includes SHS', () => {
  reset('tertiary');
  subject('A', 1);
  teacher('Teacher A', ['A'], ['11:00-13:00']);
  SCHOOL_TERMS.push({ ...SCHOOL_TERMS[0], id: 2, level: 'shs' });
  MASTER_SCHEDULE_DATA = [{ ...locked('OTHER', '06:30', '11:00', 'Teacher A', 'SHS1'), termId: 2, room: 'LR-201' }];
  assert.equal(generate()[0].startTime, '12:00');
});

test('generation can leave a required teacher break, and detects an invalid locked stretch', () => {
  reset();
  subject('A', 2); subject('B', 2.5); subject('C', 1);
  teacher('Teacher A', ['A', 'B', 'C'], ['AM']);
  const classes = generate();
  const gaps = shsSectionGaps(classes);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].to - gaps[0].from, 60);
  assert.equal(gaps[0].teacherBreak, true);
  assert.equal(shsDraftBreakIssue(classes, 1), null);
  assert.match(shsDraftBreakIssue([locked('A', '06:30', '11:00'), locked('C', '11:30', '12:30')], 1), /4.5 hours/);
});

test('a required teacher break is distinguished from an unrelated locked gap', () => {
  reset();
  const full = locked('A', '06:30', '11:00');
  const after = locked('B', '12:00', '13:00');
  assert.equal(shsSectionGaps([full, after])[0].teacherBreak, true);
  assert.equal(shsSectionGaps([full, { ...after, instructor: 'Teacher B' }])[0].teacherBreak, false);
  const anotherSection = locked('C', '11:00', '11:30', 'Teacher A', 'TEST2');
  assert.equal(shsSectionGaps([full, after, anotherSection])[0].teacherBreak, false);
});

for (const level of ['shs', 'tertiary']) {
  test(level + ' prefers a qualified teacher within load and uses the smallest valid overload as fallback', () => {
    reset(level);
    subject('A', 4, 4);
    teacher('Teacher A', ['A'], ['06:30-16:00'], 1, ['Mon', 'Thu']);
    teacher('Teacher B', ['A'], ['06:30-16:00'], 2, ['Mon', 'Thu']);
    teacher('Teacher C', ['A'], ['06:30-16:00'], 4, ['Mon', 'Thu']);
    assert.ok(generate().every(c => c.instructor === 'Teacher C'));
    FACULTY.pop();
    const classes = generate();
    assert.equal(classes.length, 2);
    assert.ok(classes.every(c => c.instructor === 'Teacher B'));
    const warnings = generatedLoadWarnings(classes, 1);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].assigned, 4);
    assert.equal(warnings[0].limit, 2);
    assert.match(generatedLoadMessage(warnings[0], 1), /4 of 2 (units|hours) \(2 over\)/);
    if (level === 'tertiary') assert.equal(classes[0].startTime, classes[1].startTime);
  });
}

test('overload fallback does not schedule an unavailable professor or use an undersized room', () => {
  reset();
  subject('A', 2);
  teacher('Teacher A', ['A'], ['16:00-19:00'], 1);
  assert.equal(generate().length, 0);
  FACULTY[0].availableShifts = ['AM'];
  ROOMS[0].cap = 20;
  assert.equal(generate().length, 0);
});

test('an existing overload can be moved without adding load, while a new manual overload is blocked', () => {
  reset();
  subject('A', 4); subject('B', 1);
  teacher('Teacher A', ['A', 'B'], ['AM'], 2);
  const existing = locked('A', '06:30', '10:30');
  MASTER_SCHEDULE_DATA = [existing];
  assert.equal(placementProblem({ ...existing, startTime: '08:00', endTime: '12:00' }, existing.id), null);
  assert.match(placementProblem({ ...locked('B', '12:00', '13:00'), id: 'NEW' }), /max load/);
});

test('a room booked by an overlapping College term cannot be used at that time', () => {
  reset();
  subject('A', 1);
  teacher('Teacher A', ['A'], ['06:30-08:30']);
  SCHOOL_TERMS.push({ ...SCHOOL_TERMS[0], id: 2, level: 'tertiary' });
  MASTER_SCHEDULE_DATA = [{ ...locked('OTHER', '06:30', '07:30', 'Teacher B', 'COLLEGE1'), termId: 2 }];
  assert.equal(generate()[0].startTime, '07:30');
});

test('local draft validation applies the SHS break without contacting any provider', () => {
  reset();
  subject('A', 1);
  teacher('Teacher A', ['A'], ['AM']);
  const earlier = locked('OTHER', '06:30', '11:00');
  const draft = { section: 'TEST1', subject: 'A', room: 'LR-101', teacher: 'Teacher A', day: 'Mon', start: '11:30', end: '12:30' };
  assert.match(aiDraftRejectReason(draft, [earlier], ACADEMIC_SECTIONS, 1), /1-hour break/);
  assert.equal(aiDraftRejectReason({ ...draft, start: '12:00', end: '13:00' }, [earlier], ACADEMIC_SECTIONS, 1), null);
});

reset();
subject('A', 1); subject('B', 1); subject('C', 1);
teacher('Teacher A', ['A', 'B', 'C'], ['AM']);
MASTER_SCHEDULE_DATA = [locked('A', '06:30', '07:30'), locked('B', '10:30', '11:30')];
const original = MASTER_SCHEDULE_DATA;
executeGenerateBaseline().then(() => {
  assert.equal(MASTER_SCHEDULE_DATA, original);
  return passes;
});
`;

vm.runInContext(tests, context, { filename: 'generation cases' }).then(passes => {
  assert.equal(alerts.length, 0);
  assert.equal(reviews.length, 1);
  assert.match(reviews[0], /TEST1 on Mon.*gap between classes/);
  passes.push('locked gap prompts for review, and cancellation makes no save');
  for (const name of passes) console.log('PASS ' + name);
  console.log(passes.length + '/' + passes.length + ' scheduling checks passed');
}).catch(error => { console.error(error); process.exitCode = 1; });
