function saveRoomToServer(action, room) {
  if (IS_STANDALONE) return;
  const body = JSON.stringify({
    action,
    room_id: room.dbId,
    room_name_number: room.code,
    room_type: room.type,
    capacity: room.cap,
    floor_level: parseInt(room.floor, 10)
  });
  return flushScheduleSave()
    .then(() => fetch('api/rooms.php', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }))
    .catch(() => {});
}

function renderRoomTable() {
  const tbody = document.getElementById('roomTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  const isAdmin = canManageData();
  const btnAddRoom = document.getElementById('btnAddRoom');
  if (btnAddRoom) {
    btnAddRoom.style.display = isAdmin ? 'inline-flex' : 'none';
  }

  const countOf = type => ROOMS.filter(r => r.type === type).length;
  setText('statTotalRooms', ROOMS.length);
  setText('statLectureRooms', countOf('Lecture'));
  setText('statComputerLabs', countOf('CompLab'));
  setText('statTotalCapacity', ROOMS.reduce((sum, r) => sum + r.cap, 0));
  setText('roomSummaryText', `${countOf('Lecture')} lecture rooms, ${countOf('CompLab')} computer labs and ${countOf('Special')} specialized labs`);

  const searchVal = (document.getElementById('roomSearchInput')?.value || '').trim().toLowerCase();
  const sortChoice = document.getElementById('roomSortSelect')?.value || 'az';
  const rowsHtml = [];
  sortByChoice(ROOMS, sortChoice, r => r.dbId, r => r.code).forEach(room => {
    let typeBadge = 'badge-lecture';
    let typeLabel = 'Lecture Room';

    if (room.type === 'CompLab' || room.type === 'Lab') {
      typeBadge = 'badge-lab';
      typeLabel = room.type === 'CompLab' ? 'Computer Lab' : 'Laboratory';
    } else if (room.type === 'Kitchen' || room.type === 'Bar' || room.type === 'Special') {
      typeBadge = 'badge-warning';
      if (room.type === 'Kitchen' || room.code.toLowerCase().includes('kitchen')) typeLabel = 'Culinary Lab';
      else if (room.type === 'Bar') typeLabel = 'Bar Lab';
      else if (room.code.toLowerCase().includes('tourism')) typeLabel = 'Tourism Lab';
      else typeLabel = 'Special Facility';
    }
    if (searchVal && ![room.code, String(room.floor), typeLabel].some(text => text.toLowerCase().includes(searchVal))) return;

    const actionButtons = isAdmin
      ? `<button class="btn btn-outline btn-sm" style="margin-right:4px;" onclick="viewRoomSchedule(${jsArg(room.code)})">View Schedule</button>
         <button class="btn btn-outline btn-sm" style="margin-right:4px;" onclick="openEditRoomModal(${jsArg(room.code)})">Edit</button>
         <button class="btn btn-danger btn-sm" onclick="promptDeleteRoom(${jsArg(room.code)})">Delete</button>`
      : `<button class="btn btn-outline btn-sm" onclick="viewRoomSchedule(${jsArg(room.code)})">View Schedule</button>`;

    rowsHtml.push(`<tr>
      <td style="font-weight:700;">${escapeHtml(room.code)}</td>
      <td>${escapeHtml(room.floor)}</td>
      <td><span class="badge ${typeBadge}">${typeLabel}</span></td>
      <td>${room.cap} seats</td>
      <td style="text-align:right;">
        ${actionButtons}
      </td>
    </tr>`);
  });
  tbody.innerHTML = rowsHtml.length
    ? rowsHtml.join('')
    : '<tr><td colspan="5" style="text-align:center; padding:32px 16px; color:var(--text-secondary);">No rooms found matching the selected criteria.</td></tr>';
}

function openRoomModal(room = null) {
  if (!canManageData()) {
    alert(`Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can ${room ? 'edit' : 'add'} rooms.`);
    return;
  }
  document.getElementById('roomModalTitle').textContent = room ? `Edit Room (${room.code})` : 'Add Room';
  document.getElementById('roomEditOriginalCode').value = room ? room.code : '';
  document.getElementById('roomCodeInput').value = room ? room.code : '';
  document.getElementById('roomCodeInput').disabled = false;
  document.getElementById('roomFloorInput').value = room ? room.floor : '1F';
  document.getElementById('roomTypeInput').value = room ? room.type : 'Lecture';
  document.getElementById('roomCapInput').value = room ? room.cap : '40';
  document.getElementById('roomModalSubmitBtn').textContent = room ? 'Save Changes' : 'Add Room';
  document.getElementById('roomModal').style.display = 'flex';
}

window.openAddRoomModal = () => openRoomModal();

window.openEditRoomModal = function(code) {
  const room = ROOMS.find(r => r.code === code);
  if (room) openRoomModal(room);
};

window.closeRoomModal = () => closeModal('roomModal');

let roomSubmitBusy = false;
window.submitRoomForm = async function() {
  if (roomSubmitBusy) return;
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can save room changes.');
    closeRoomModal();
    return;
  }
  const origCode = document.getElementById('roomEditOriginalCode').value;
  const typedCode = document.getElementById('roomCodeInput').value.trim();
  const code = typedCode === origCode ? origCode : typedCode.toUpperCase();
  const floor = document.getElementById('roomFloorInput').value;
  const type = document.getElementById('roomTypeInput').value;
  const cap = parseInt(document.getElementById('roomCapInput').value, 10);

  if (!code || isNaN(cap) || cap < 1) {
    alert('Please provide a valid room code and positive capacity.');
    return;
  }

  const roomProblem = INPUT_RULES.code('Room code', code) || INPUT_RULES.int('Capacity', document.getElementById('roomCapInput').value, 1, 100);
  if (roomProblem) {
    alert(roomProblem);
    return;
  }
  if (ROOMS.some(r => r.code !== origCode && r.code.toUpperCase() === code.toUpperCase())) {
    alert(`Room ${code} already exists.`);
    return;
  }

  const submitBtn = document.getElementById('roomModalSubmitBtn');
  roomSubmitBusy = true;
  if (submitBtn) submitBtn.disabled = true;
  try {
    if (origCode) {
      const room = ROOMS.find(r => r.code === origCode);
      if (room) {
        const updated = { ...room, code, floor, type, cap };
        const home = ACADEMIC_SECTIONS.find(s => s.homeRoom === origCode && s.studentCount > cap);
        if (cap < room.cap && home) {
          alert(`${origCode} is the home room of ${home.code} (${home.studentCount} students). Choose a larger capacity or change the home room first.`);
          return;
        }
        // A mixed subject's lecture must not become a lab just because its room changed.
        const proposedRooms = ROOMS.map(r => r === room ? updated : r);
        for (const c of MASTER_SCHEDULE_DATA) {
          if (c.room !== origCode) continue;
          const { sec, subj } = classSectionAndSubject(c);
          if (!sec || !subj) continue;
          const problem = roomFitProblem(updated, subj, sec, proposedRooms);
          const changesPart = subjectPartMinutes(subj).lab > 0
            && isLabRoomFor(room, sec.program, subj) !== isLabRoomFor(updated, sec.program, subj, proposedRooms);
          if (problem || changesPart) {
            alert((problem || 'This change would switch a class between lecture and lab.')
              + ` Move ${c.section} ${c.subjectCode} before changing this room.`);
            return;
          }
        }
        if (!IS_STANDALONE && !(await saveRoomToServer('edit', updated))?.ok) return;
        Object.assign(room, updated);
        if (code !== origCode) {
          MASTER_SCHEDULE_DATA.forEach(c => { if (c.room === origCode) c.room = code; });
          ACADEMIC_SECTIONS.forEach(s => { if (s.homeRoom === origCode) s.homeRoom = code; });
          if (viewerSelection.room === origCode) viewerSelection.room = code;
        }
      }
    } else {
      const room = { code, floor, type, cap };
      if (!IS_STANDALONE) {
        const res = await saveRoomToServer('add', room);
        if (!res?.ok) return;
        room.dbId = Number((await res.json()).room_id);
      }
      ROOMS.push(room);
    }

    saveStateToStorage();
    closeRoomModal();
    renderRoomTable();
    renderScheduleViewer();
    renderGrid();
  } finally {
    roomSubmitBusy = false;
    if (submitBtn) submitBtn.disabled = false;
  }
};

window.promptDeleteRoom = function(code) {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can remove rooms.');
    return;
  }
  const room = ROOMS.find(r => r.code === code);
  if (!room) return;
  const roomClasses = MASTER_SCHEDULE_DATA.filter(c => c.room === code);
  if (!IS_STANDALONE && roomClasses.length > 0) {
    const termCount = new Set(roomClasses.map(c => c.termId)).size;
    alert(`${code} can't be removed yet. It has ${roomClasses.length} scheduled class${roomClasses.length === 1 ? '' : 'es'}${termCount > 1 ? ` across ${termCount} terms` : ''}. Move them to another room first.`);
    return;
  }

  document.getElementById('deleteRoomTargetCode').value = room.code;
  document.getElementById('deleteRoomCodeDisplay').textContent = room.code;
  document.getElementById('deleteRoomDetailsDisplay').textContent = `${room.floor} · ${room.type} · ${room.cap} seats`;
  document.getElementById('deleteRoomModal').style.display = 'flex';
};

window.closeDeleteRoomModal = () => closeModal('deleteRoomModal');

window.confirmDeleteRoom = function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can remove rooms.');
    return;
  }
  const code = document.getElementById('deleteRoomTargetCode').value;
  const deletedRoom = ROOMS.find(r => r.code === code);
  if (!IS_STANDALONE && MASTER_SCHEDULE_DATA.some(c => c.room === code)) {
    alert(`${code} still has scheduled classes. Move them to another room before removing it.`);
    closeDeleteRoomModal();
    return;
  }
  if (deletedRoom) saveRoomToServer('delete', deletedRoom);
  ROOMS = ROOMS.filter(r => r.code !== code);
  ACADEMIC_SECTIONS.forEach(s => {
    if (s.homeRoom === code) s.homeRoom = '';
  });
  if (typeof MASTER_SCHEDULE_DATA !== 'undefined' && Array.isArray(MASTER_SCHEDULE_DATA)) {
    MASTER_SCHEDULE_DATA.forEach(c => {
      if (c.room === code) c.room = 'TBA';
    });
  }
  saveStateToStorage();
  closeDeleteRoomModal();
  renderRoomTable();
  renderScheduleViewer();
  renderGrid();
};
