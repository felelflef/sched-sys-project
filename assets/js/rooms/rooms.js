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
  const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
  setText('statTotalRooms', ROOMS.length);
  setText('statLectureRooms', countOf('Lecture'));
  setText('statComputerLabs', countOf('CompLab'));
  setText('statTotalCapacity', ROOMS.reduce((sum, r) => sum + r.cap, 0));
  setText('roomSummaryText', `${countOf('Lecture')} lecture rooms, ${countOf('CompLab')} computer labs and ${countOf('Special')} specialized labs`);

  const searchVal = (document.getElementById('roomSearchInput')?.value || '').trim().toLowerCase();
  const sortChoice = document.getElementById('roomSortSelect')?.value || 'az';
  sortByChoice(ROOMS, sortChoice, r => r.dbId, r => r.code).forEach(room => {
    const tr = document.createElement('tr');
    let typeBadge = 'badge-lecture';
    let typeLabel = 'Lecture Room';

    if (room.type === 'CompLab' || room.code.startsWith('CL-')) {
      typeBadge = 'badge-lab';
      typeLabel = 'Computer Lab';
    } else if (room.type === 'Special' || room.code.includes('Lab')) {
      typeBadge = 'badge-warning';
      if (room.code === 'Kitchen Lab') typeLabel = 'Culinary Lab';
      else if (room.code === 'Tourism Lab') typeLabel = 'Tourism Lab';
      else typeLabel = 'Special Facility';
    }
    if (searchVal && ![room.code, String(room.floor), typeLabel].some(text => text.toLowerCase().includes(searchVal))) return;

    const actionButtons = isAdmin
      ? `<button class="btn btn-outline btn-sm" style="margin-right:4px;" onclick="viewRoomSchedule(${jsArg(room.code)})">View Schedule</button>
         <button class="btn btn-outline btn-sm" style="margin-right:4px;" onclick="openEditRoomModal(${jsArg(room.code)})">Edit</button>
         <button class="btn btn-danger btn-sm" onclick="promptDeleteRoom(${jsArg(room.code)})">Delete</button>`
      : `<button class="btn btn-outline btn-sm" onclick="viewRoomSchedule(${jsArg(room.code)})">View Schedule</button>`;

    tr.innerHTML = `
      <td style="font-weight:700;">${escapeHtml(room.code)}</td>
      <td>${escapeHtml(room.floor)}</td>
      <td><span class="badge ${typeBadge}">${typeLabel}</span></td>
      <td>${room.cap} seats</td>
      <td style="text-align:right;">
        ${actionButtons}
      </td>
    `;
    tbody.appendChild(tr);
  });
  if (!tbody.children.length) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:32px 16px; color:var(--text-secondary);">No rooms found matching the selected criteria.</td></tr>';
  }
}

window.openAddRoomModal = function() {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can add rooms.');
    return;
  }
  document.getElementById('roomModalTitle').textContent = 'Add Room';
  document.getElementById('roomEditOriginalCode').value = '';
  document.getElementById('roomCodeInput').value = '';
  document.getElementById('roomCodeInput').disabled = false;
  document.getElementById('roomFloorInput').value = '1F';
  document.getElementById('roomTypeInput').value = 'Lecture';
  document.getElementById('roomCapInput').value = '40';
  document.getElementById('roomModalSubmitBtn').textContent = 'Add Room';
  document.getElementById('roomModal').style.display = 'flex';
};

window.openEditRoomModal = function(code) {
  if (!canManageData()) {
    alert('Access Denied: Only the Academic Head/Admin or a Program Head/Assistant Principal can edit rooms.');
    return;
  }
  const room = ROOMS.find(r => r.code === code);
  if (!room) return;
  document.getElementById('roomModalTitle').textContent = `Edit Room (${room.code})`;
  document.getElementById('roomEditOriginalCode').value = room.code;
  document.getElementById('roomCodeInput').value = room.code;
  document.getElementById('roomCodeInput').disabled = false;
  document.getElementById('roomFloorInput').value = room.floor;
  document.getElementById('roomTypeInput').value = room.type;
  document.getElementById('roomCapInput').value = room.cap;
  document.getElementById('roomModalSubmitBtn').textContent = 'Save Changes';
  document.getElementById('roomModal').style.display = 'flex';
};

window.closeRoomModal = () => closeModal('roomModal');

window.submitRoomForm = async function() {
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
          && isLabRoomFor(room, sec.program) !== isLabRoomFor(updated, sec.program, proposedRooms);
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
