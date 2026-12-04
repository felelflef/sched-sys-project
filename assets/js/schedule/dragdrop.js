// step 7: moving a class by dragging it on the timetable

// HTML5 Drag-and-Drop schedule rescheduling
let activeDraggedClassId = null;

// moving a class by hand. dropped on an empty time, a class keeps its room when that room is free; when only the
// room is taken, the closest-fitting free room of the same type is used. dropped on another class of the same
// section, the two trade places. while a class is dragged, the spots it fits turn green and the rest red.
function withScheduleData(data, fn) {
  const saved = MASTER_SCHEDULE_DATA;
  MASTER_SCHEDULE_DATA = data;
  try { return fn(); } finally { MASTER_SCHEDULE_DATA = saved; }
}

// where a class would land at that day and start time: { day, start, end, room, roomChanged } or { problem }
function moveTarget(item, day, startMin) {
  const endMin = startMin + Math.max(30, timeToMinutes(item.endTime) - timeToMinutes(item.startTime));
  if (endMin > CLASS_DAY_END) return { problem: `It would end at ${formatTime12(minutesToTime(endMin))}, after the ${formatTime12(minutesToTime(CLASS_DAY_END))} closing time` };
  const moved = { ...item, day, startTime: minutesToTime(startMin), endTime: minutesToTime(endMin) };
  const availability = facultyAvailabilityProblem(item.instructor, day, moved.startTime, moved.endTime);
  if (availability) return { problem: availability };
  const conflict = checkGlobalClassConflict(moved);
  if (!conflict) return { day, start: moved.startTime, end: moved.endTime, room: item.room };
  // anything besides the room (teacher, section, a term running alongside) can't be solved by another room
  if (checkGlobalClassConflict({ ...moved, room: '\u0000no room' }) !== null) return { problem: conflict };
  const current = ROOMS.find(r => r.code === item.room);
  const free = ROOMS.filter(r => r.code !== item.room && (!current || r.type === current.type))
    .sort((a, b) => a.cap - b.cap)
    .find(r => !checkGlobalClassConflict({ ...moved, room: r.code }) && !placementProblem({ ...moved, room: r.code }, item.id));
  return free
    ? { day, start: moved.startTime, end: moved.endTime, room: free.code, roomChanged: true }
    : { problem: `${conflict}, and no other suitable room is free then` };
}

// two classes of one section trade places: each takes the other's day and start time
function swapPlan(item, other) {
  if (other.section !== item.section || (other.termId || null) !== (item.termId || null)) {
    return { problem: `Only classes of the same section can trade places, and ${other.subjectCode} belongs to ${other.section}` };
  }
  const rest = MASTER_SCHEDULE_DATA.filter(c => c.id !== item.id && c.id !== other.id);
  const first = withScheduleData(rest, () => moveTarget(item, other.day, timeToMinutes(other.startTime)));
  if (first.problem) return { problem: `${item.subjectCode} can't take ${other.day} ${formatTime12(other.startTime)}: ${first.problem}` };
  const placed = { ...item, day: first.day, startTime: first.start, endTime: first.end, room: first.room };
  const second = withScheduleData([...rest, placed], () => moveTarget(other, item.day, timeToMinutes(item.startTime)));
  if (second.problem) return { problem: `${other.subjectCode} can't take ${item.day} ${formatTime12(item.startTime)}: ${second.problem}` };
  return { first, second };
}

function applyMove(item, target) {
  item.day = target.day;
  item.startTime = target.start;
  item.endTime = target.end;
  item.room = target.room;
}

function finishManualMove() {
  queueScheduleSave();
  saveStateToStorage();
  renderGrid();
  updateScheduleStats();
}

function markDropCell(cell, ok, title) {
  if (cell.dataset.titleBefore === undefined) cell.dataset.titleBefore = cell.title;
  cell.classList.add(ok ? 'drop-ok' : 'drop-bad');
  cell.title = title;
}

// while dragging a class: marks each empty cell green or red with the reason it can or can't go there
function showDropTargets(item) {
  document.querySelectorAll('td.empty-cell[data-drop-day]').forEach(cell => {
    const target = moveTarget(item, cell.dataset.dropDay, Number(cell.dataset.dropSlot));
    markDropCell(cell, !target.problem, target.problem ? `Can't move here: ${target.problem}` : target.roomChanged ? `Fits here, in room ${target.room}` : 'Fits here');
  });
  // other classes of the same section are places to trade with
  document.querySelectorAll('td.class-block-cell[data-class-id]').forEach(cell => {
    const other = MASTER_SCHEDULE_DATA.find(c => c.id === cell.dataset.classId);
    if (!other || other.id === item.id || other.section !== item.section) return;
    const plan = swapPlan(item, other);
    markDropCell(cell, !plan.problem, plan.problem ? `Can't trade places: ${plan.problem}` : `Drop here to trade places with ${other.subjectCode}`);
  });
}

function clearDropTargets() {
  document.querySelectorAll('td.drop-ok, td.drop-bad, td.drag-over').forEach(cell => {
    cell.classList.remove('drop-ok', 'drop-bad', 'drag-over');
    if (cell.dataset.titleBefore !== undefined) {
      cell.title = cell.dataset.titleBefore;
      delete cell.dataset.titleBefore;
    }
  });
}

function handleClassDragStart(event, classId) {
  activeDraggedClassId = classId;
  if (event.dataTransfer) {
    event.dataTransfer.setData('text/plain', classId);
    event.dataTransfer.effectAllowed = 'move';
  }
  const item = MASTER_SCHEDULE_DATA.find(c => c.id === classId);
  if (item) showDropTargets(item);
}

// another class accepts a drop only while a different class is being dragged
function handleClassDragOver(event, classId) {
  if (!activeDraggedClassId || activeDraggedClassId === classId) return;
  handleSlotDragOver(event);
}

// dropping a class on another class of the same section swaps their times when both still fit
function handleClassDrop(event, targetId) {
  event.preventDefault();
  const classId = (event.dataTransfer && event.dataTransfer.getData('text/plain')) || activeDraggedClassId;
  activeDraggedClassId = null;
  clearDropTargets();
  if (!classId || classId === targetId) return;
  const item = MASTER_SCHEDULE_DATA.find(c => c.id === classId);
  const other = MASTER_SCHEDULE_DATA.find(c => c.id === targetId);
  if (!item || !other) return;

  const plan = swapPlan(item, other);
  if (plan.problem) {
    alert(`These classes can't trade places. ${plan.problem}.`);
    return;
  }
  const rooms = [plan.first.roomChanged ? `${item.subjectCode} is now in room ${plan.first.room}` : '', plan.second.roomChanged ? `${other.subjectCode} is now in room ${plan.second.room}` : ''].filter(Boolean);
  applyMove(item, plan.first);
  applyMove(other, plan.second);
  finishManualMove();
  alert(`${item.subjectCode} and ${other.subjectCode} traded places.${rooms.length ? ` ${rooms.join('; ')}, since the usual room was taken.` : ''}`);
}

function handleSlotDragOver(event) {
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move';
  }
  event.currentTarget.classList.add('drag-over');
}

function handleSlotDragLeave(event) {
  event.currentTarget.classList.remove('drag-over');
}

// dropping a class on an empty cell moves it there (and to a free room if needed) when it passes every check, then saves
function handleSlotDrop(event, targetDay, targetSlotMin) {
  event.preventDefault();
  event.currentTarget.classList.remove('drag-over');

  const classId = (event.dataTransfer && event.dataTransfer.getData('text/plain')) || activeDraggedClassId;
  activeDraggedClassId = null;
  clearDropTargets();
  if (!classId) return;

  const item = MASTER_SCHEDULE_DATA.find(c => c.id === classId);
  if (!item) return;

  const target = moveTarget(item, targetDay, targetSlotMin);
  if (target.problem) {
    alert(`This class can't move there. ${target.problem}.`);
    return;
  }
  const oldRoom = item.room;
  applyMove(item, target);
  finishManualMove();
  if (target.roomChanged) alert(`${item.subjectCode} moved to ${targetDay} ${formatTime12(target.start)} in room ${target.room}, since ${oldRoom} is taken then.`);
}
