function saveRoomToServer(action, room) {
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
    .catch(e => {
      if (!e || !e.reported) alert("Couldn't reach the server, so this room change wasn't saved. Check your connection and try again.");
      return null;
    });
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
  setText('roomSummaryText', `${countOf('Lecture')} lecture rooms, ${countOf('CompLab')} computer labs and ${countOf('Special') + countOf('Kitchen') + countOf('Bar')} specialized labs`);

  const searchVal = (document.getElementById('roomSearchInput')?.value || '').trim().toLowerCase();
  const sortChoice = document.getElementById('roomSortSelect')?.value || 'az';
  const minSeats = Number(document.getElementById('roomMinSeats')?.value || 0);
  const kind = document.getElementById('roomKindFilter');
  if (kind) {
    const selected = kind.value;
    const types = [...new Set(ROOMS.map(reportRoomKind))].sort();
    if (kind.dataset.types !== JSON.stringify(types)) {
      kind.dataset.types = JSON.stringify(types);
      kind.replaceChildren(new Option('All types',''),...types.map(t=>new Option(t,t)));
      if (types.includes(selected)) kind.value = selected;
    }
  }
  setText('roomLoadTerm',termLabelFor(getActiveAcademicContext().activeTerm.id)+' · Weekly hours include overlapping semesters. Check Room Availability for specific times.');
  const usage = document.getElementById('roomUsage')?.value || 'all';
  const utilization = computeRoomUtilization(getActiveAcademicContext().activeTerm, ROOMS).rooms;
  const hoursByCode = new Map(utilization.map(r=>[r.code,r.hours]));
  const rowsHtml = [];
  sortByChoice(ROOMS, sortChoice, r => r.dbId, r => r.code).forEach(room => {
    if (room.cap<minSeats || (kind?.value && reportRoomKind(room)!==kind.value)) return;
    const hours = hoursByCode.get(room.code)||0, limit = roomWeekMaxHours(room);
    const state = roomUseLabel(hours,room);
    if (usage!=='all' && usage!==state) return;
    let typeBadge = 'badge-lecture';
    let typeLabel = 'Lecture Room';

    if (room.type === 'CompLab' || room.type === 'Lab') {
      typeBadge = 'badge-lab';
      typeLabel = room.type === 'CompLab' ? 'Computer Lab' : 'Laboratory';
    } else if (room.type === 'Kitchen' || room.type === 'Bar' || room.type === 'Special') {
      typeBadge = 'badge-warning';
      if (room.type === 'Kitchen' || room.code.toLowerCase().includes('kitchen')) typeLabel = 'Culinary Lab';
      else if (isBarLab(room)) typeLabel = 'Bar & Dining Lab';
      else if (room.code.toLowerCase().includes('tourism')) typeLabel = 'Tourism Lab';
      else typeLabel = 'Special Facility';
    }
    if (searchVal && ![room.code, String(room.floor), typeLabel].some(text => text.toLowerCase().includes(searchVal))) return;

    const actionButtons = isAdmin
      ? `<button class="btn btn-outline btn-sm" style="margin-right:4px;" onclick="viewRoomSchedule(${jsArg(room.code)})">View Timetables</button>
         <button class="btn btn-outline btn-sm" style="margin-right:4px;" onclick="openEditRoomModal(${jsArg(room.code)})">Edit</button>
         <button class="btn btn-danger btn-sm" onclick="promptDeleteRoom(${jsArg(room.code)})">Delete</button>`
      : `<button class="btn btn-outline btn-sm" onclick="viewRoomSchedule(${jsArg(room.code)})">View Timetables</button>`;

    rowsHtml.push(`<tr>
      <td style="font-weight:700;">${escapeHtml(room.code)}</td>
      <td>${escapeHtml(room.floor)}</td>
      <td><span class="badge ${typeBadge}">${typeLabel}</span></td>
      <td>${room.cap} seats</td>
      <td data-sort="${hours}"><button class="report-jump-link" onclick="viewRoomSchedule(${jsArg(room.code)})">${formatUnits(hours)} / ${limit}</button></td>
      <td>${formatUnits(Math.max(0,limit-hours))}</td>
      <td>${state}</td>
      <td style="text-align:right;">
        ${actionButtons}
      </td>
    </tr>`);
  });
  tbody.innerHTML = rowsHtml.length
    ? rowsHtml.join('')
    : '<tr><td colspan="8" style="text-align:center; padding:32px 16px; color:var(--text-secondary);">No rooms found matching the selected criteria.</td></tr>';
}

function openRoomModal(room = null) {
  if (!requireManageData(`${room ? 'edit' : 'add'} rooms`)) return;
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
  if (!requireManageData('save room changes')) { closeRoomModal(); return; }
  const origCode = document.getElementById('roomEditOriginalCode').value;
  const code = document.getElementById('roomCodeInput').value.trim();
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
        const affected = new Set();
        for (const c of MASTER_SCHEDULE_DATA) {
          if (c.room !== origCode || cap >= room.cap) continue;
          const sec = ACADEMIC_SECTIONS.find(s=>s.termId===c.termId && s.code===c.section);
          if (sec && sec.studentCount>cap) affected.add(sec.code + ' (' + sec.studentCount + ' students)');
        }
        if (affected.size) {
          alert('Move these sections to a larger room before reducing capacity. ' + [...affected].join(', '),'warning');
          return;
        }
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
        const res = await saveRoomToServer('edit', updated);
        if (!await resourceSaveSucceeded(res)) return;
        Object.assign(room, updated);
        if (code !== origCode) {
          MASTER_SCHEDULE_DATA.forEach(c => { if (c.room === origCode) c.room = code; });
          ACADEMIC_SECTIONS.forEach(s => { if (s.homeRoom === origCode) s.homeRoom = code; });
          if (typeof viewerSelection !== 'undefined' && viewerSelection.room === origCode) viewerSelection.room = code;
          if (typeof gridSelection !== 'undefined' && gridSelection.room === origCode) gridSelection.room = code;
          if (typeof loadServerState === 'function') await loadServerState();
        }
      }
    } else {
      const room = { code, floor, type, cap };
      const res = await saveRoomToServer('add', room);
      if (!await resourceSaveSucceeded(res)) return;
      room.dbId = Number((await res.json()).room_id);
      ROOMS.push(room);
    }

    closeRoomModal();
    renderRoomTable();
    renderScheduleViewer();
    renderGrid();
    if (typeof renderSectionTable === 'function') renderSectionTable();
    if (typeof renderScheduleReports === 'function') renderScheduleReports();
  } finally {
    roomSubmitBusy = false;
    if (submitBtn) submitBtn.disabled = false;
  }
};

let roomDeleteBusy = false;
window.promptDeleteRoom = async function(code) {
  if (roomDeleteBusy || !requireManageData('remove rooms')) return;
  const room = ROOMS.find(r => r.code === code);
  if (!room) return;
  const roomClasses = MASTER_SCHEDULE_DATA.filter(c => c.room === code);
  const homeCount = ACADEMIC_SECTIONS.filter(s => s.homeRoom === code).length;
  const homeNote = homeCount ? `\n• ${homeCount} section${homeCount === 1 ? '' : 's'} will have their home room cleared.` : '';
  const details = `${room.code} (${room.floor} · ${room.type} · ${room.cap} seats)`;
  let ok;
  if (roomClasses.length > 0) {
    const count = roomClasses.length;
    const termText = typeof classesByTermText === 'function' ? classesByTermText(roomClasses) : `${count} scheduled class${count === 1 ? '' : 'es'}`;
    ok = await askConfirm(`${details} currently has ${termText}.${homeNote}\n\nTake ${count === 1 ? 'that class' : 'those classes'} off the timetable and permanently delete ${room.code}? You can then run Generate to place them in other rooms.`,
      { title: 'Room still has scheduled classes', confirmLabel: `Take Off ${count} Class${count === 1 ? '' : 'es'} & Delete`, danger: true });
  } else {
    ok = await askConfirm(`Permanently delete room ${details}?${homeNote}\nThis cannot be undone.`,
      { title: 'Delete Room', confirmLabel: 'Delete Room', danger: true });
  }
  if (!ok) return;

  roomDeleteBusy = true;
  try {
    if (roomClasses.length > 0) {
      const cleared = await clearScheduledClassesForRemoval(roomClasses);
      if (!cleared) {
        alert(`Not all classes in ${room.code} could be taken off the timetable, so the room was kept. Please try again.`);
        return;
      }
    }
    const res = await saveRoomToServer('delete', room);
    if (!res || !res.ok) {
      await loadServerState();
      return;
    }
    ROOMS = ROOMS.filter(r => r.code !== code);
    ACADEMIC_SECTIONS.forEach(s => { if (s.homeRoom === code) s.homeRoom = ''; });
    if (typeof MASTER_SCHEDULE_DATA !== 'undefined' && Array.isArray(MASTER_SCHEDULE_DATA)) {
      MASTER_SCHEDULE_DATA.forEach(c => { if (c.room === code) c.room = 'TBA'; });
    }
    renderRoomTable();
    renderScheduleViewer();
    renderGrid();
    alert(`Room ${room.code} deleted.`);
  } finally {
    roomDeleteBusy = false;
  }
};
