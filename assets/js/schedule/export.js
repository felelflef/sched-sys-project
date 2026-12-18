function toggleExportMenu(e) {
  if (e) e.stopPropagation();
  const menu = document.getElementById('exportDropdownMenu');
  if (menu) {
    menu.style.display = menu.style.display === 'block' ? 'none' : 'block';
    document.getElementById('btnExport')?.setAttribute('aria-expanded', String(menu.style.display === 'block'));
  }
}
function closeExportMenu() {
  const menu = document.getElementById('exportDropdownMenu');
  if (menu) menu.style.display = 'none';
  document.getElementById('btnExport')?.setAttribute('aria-expanded', 'false');
}

const printHiddenElements = [];
window.addEventListener('beforeprint', () => {
  const sheet = [...document.querySelectorAll('.module-page.active .timetable-sheet-card')].find(el => el.offsetParent !== null);
  if (!sheet) return;
  for (let el = sheet; el.parentElement && el !== document.body; el = el.parentElement) {
    [...el.parentElement.children].forEach(sibling => {
      if (sibling !== el && !sibling.classList.contains('print-hide')) {
        sibling.classList.add('print-hide');
        printHiddenElements.push(sibling);
      }
    });
  }
});
window.addEventListener('afterprint', () => {
  printHiddenElements.splice(0).forEach(el => el.classList.remove('print-hide'));
});

const PDF_TOOLS_MISSING = "The PDF tool couldn't load. Check your internet connection and reload the page.";
let pdfExportBusy = false;

function pdfToolsReady() {
  return !!(window.jspdf && window.jspdf.jsPDF);
}

function exportFileName(label, extension) {
  const { activeSy, activeTerm } = getActiveAcademicContext();
  return `${label} ${activeTerm.termName} ${activeSy.yearCode}.${extension}`.replace(/[\\/:*?"<>|]/g, '-');
}

async function captureTimetableSheet(card) {
  card.setAttribute('data-capture', 'true');
  try {
    return await html2canvas(card, {
      scale: 2,
      useCORS: true,
      backgroundColor: '#FFFFFF',
      logging: false,
      windowWidth: 1400,
      onclone: doc => {
        const copy = doc.querySelector('[data-capture]');
        if (!copy) return;
        copy.style.width = '1240px';
        copy.style.maxWidth = 'none';
        copy.querySelectorAll('.timetable-table-container').forEach(el => { el.style.overflow = 'visible'; });
        copy.querySelectorAll('button').forEach(el => el.remove());
      }
    });
  } finally {
    card.removeAttribute('data-capture');
  }
}

function newTimetablePdf() {
  return new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
}

function addSheetToPdf(pdf, canvas, isFirstPage) {
  if (!isFirstPage) pdf.addPage('a4', 'landscape');
  const margin = 8;
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const scale = Math.min((pageWidth - margin * 2) / canvas.width, (pageHeight - margin * 2) / canvas.height);
  const width = canvas.width * scale;
  const height = canvas.height * scale;
  pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', (pageWidth - width) / 2, margin, width, height);
}

const PDF_ROOM_COLORS = {
  lecture: [[239, 246, 255], [96, 165, 250], [29, 78, 216], [30, 58, 138]],
  lab:     [[236, 253, 245], [52, 211, 153], [4, 120, 87],  [6, 78, 59]],
  special: [[255, 247, 237], [251, 146, 60], [194, 65, 12], [124, 45, 18]]
};
const PDF_NAVY = [28, 54, 100];
const PDF_DARK = [15, 23, 42];
const PDF_SLATE = [51, 65, 85];
const PDF_GREY = [92, 99, 117];

function pdfText(value) {
  return String(value ?? '').trim()
    .replace(/[\u2013\u2014]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u2022/g, '\u00B7');
}

function sheetHeaderFor(card) {
  const read = selector => pdfText(card.querySelector(selector)?.textContent);
  const sub = card.querySelector('.section-badge-program');
  return {
    title: read('.section-title-large'),
    subtitle: pdfText([sub?.textContent, sub?.dataset.term].map(s => String(s ?? '').trim()).filter(Boolean).join(' • ')),
    stats: [...card.querySelectorAll('.sheet-stat-pill')]
      .map(pill => [pdfText(pill.querySelector('.sheet-stat-label')?.textContent), pdfText(pill.querySelector('.sheet-stat-value')?.textContent)])
      .filter(([label, value]) => label || value)
  };
}

function drawTimetablePage(pdf, card, classes, mode, isFirstPage) {
  if (!isFirstPage) pdf.addPage('a4', 'landscape');
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 10;
  const head = sheetHeaderFor(card);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8);
  pdf.setTextColor(...PDF_GREY);
  pdf.text(head.subtitle.toUpperCase(), margin, margin + 4);
  pdf.setFontSize(18);
  pdf.setTextColor(...PDF_NAVY);
  pdf.text(head.title, margin, margin + 12);
  let boxRight = pageW - margin;
  head.stats.slice().reverse().forEach(([label, value]) => {
    pdf.setFontSize(6.5);
    const labelW = pdf.getTextWidth(label.toUpperCase());
    pdf.setFontSize(11);
    const valueW = pdf.getTextWidth(value);
    const boxW = Math.max(labelW, valueW) + 8;
    const boxX = boxRight - boxW;
    pdf.setDrawColor(214, 221, 232);
    pdf.setFillColor(248, 250, 253);
    pdf.roundedRect(boxX, margin, boxW, 13, 1.5, 1.5, 'FD');
    pdf.setFontSize(6.5);
    pdf.setTextColor(...PDF_GREY);
    pdf.text(label.toUpperCase(), boxX + boxW / 2, margin + 4.6, { align: 'center' });
    pdf.setFontSize(11);
    pdf.setTextColor(...PDF_NAVY);
    pdf.text(value, boxX + boxW / 2, margin + 10.6, { align: 'center' });
    boxRight = boxX - 3;
  });

  const times = classes.flatMap(c => [timeToMinutes(c.startTime), timeToMinutes(c.endTime)]);
  const dayStart = Math.min(NORMAL_DAY_START_MINUTE, times.length ? Math.floor(Math.min(...times) / 30) * 30 : NORMAL_DAY_START_MINUTE);
  const dayEnd = Math.max(12 * 60, times.length ? Math.ceil(Math.max(...times) / 30) * 30 : 12 * 60);
  const slots = Math.max(1, (dayEnd - dayStart) / 30);
  const top = margin + 18;
  const timeW = 22;
  const colW = (pageW - margin * 2 - timeW) / DAYS.length;
  const headH = 7;
  const footH = 7;
  const rowH = Math.min(12, (pageH - top - headH - footH - 16) / slots);
  const gridTop = top + headH;
  const gridBottom = gridTop + slots * rowH;
  const gridW = pageW - margin * 2;

  pdf.setFillColor(...PDF_NAVY);
  pdf.rect(margin, top, gridW, headH, 'F');
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8);
  pdf.setTextColor(255, 255, 255);
  pdf.text('TIME', margin + timeW / 2, top + 4.8, { align: 'center' });
  DAYS.forEach((day, i) => pdf.text(day.toUpperCase(), margin + timeW + colW * i + colW / 2, top + 4.8, { align: 'center' }));

  pdf.setFillColor(247, 249, 252);
  pdf.rect(margin, gridTop, timeW, slots * rowH, 'F');
  for (let i = 0; i < slots; i++) {
    const slotMin = dayStart + i * 30;
    const onHour = slotMin % 60 === 0;
    const y = gridTop + i * rowH;
    if (!onHour) {
      pdf.setFillColor(250, 252, 255);
      pdf.rect(margin + timeW, y, gridW - timeW, rowH, 'F');
    }
    pdf.setDrawColor(...(onHour ? [148, 163, 184] : [203, 213, 225]));
    pdf.setLineWidth(onHour ? 0.35 : 0.2);
    pdf.line(margin, y, margin + gridW, y);
    pdf.setFont('helvetica', onHour ? 'bold' : 'normal');
    pdf.setFontSize(onHour ? 7 : 6.5);
    pdf.setTextColor(...(onHour ? [31, 41, 55] : [82, 97, 120]));
    pdf.text(formatTime12(minutesToTime(slotMin)), margin + timeW - 2, y + Math.min(4, rowH - 1.5), { align: 'right' });
  }
  pdf.setDrawColor(148, 163, 184);
  pdf.setLineWidth(0.25);
  for (let i = 0; i <= DAYS.length; i++) {
    const x = margin + timeW + colW * i;
    pdf.line(x, gridTop, x, gridBottom + footH);
  }

  const lineGap = size => size * 0.4;
  classes.forEach(c => {
    const col = DAYS.indexOf(c.day);
    if (col < 0) return;
    const y1 = gridTop + ((timeToMinutes(c.startTime) - dayStart) / 30) * rowH;
    const y2 = gridTop + ((timeToMinutes(c.endTime) - dayStart) / 30) * rowH;
    const x1 = margin + timeW + colW * col;
    const [fill, edge, accent, textCol] = PDF_ROOM_COLORS[roomKindOf(c.room)] || PDF_ROOM_COLORS.lecture;
    const boxX = x1 + 0.6;
    const boxY = y1 + 0.5;
    const boxW = colW - 1.2;
    const boxH = Math.max(2, y2 - y1 - 1.0);
    pdf.setFillColor(...fill);
    pdf.setDrawColor(...edge);
    pdf.setLineWidth(0.5);
    pdf.roundedRect(boxX, boxY, boxW, boxH, 1.4, 1.4, 'FD');

    const title = pdfText(c.subjectTitle || c.subjectCode || '');
    const rawLines = [
      [pdfText(c.section || ''), 'bold', 7.2, accent],
      [title, 'bold', 7.8, PDF_DARK],
      [pdfText(c.room || ''), 'bold', 7.0, textCol],
      [pdfText(c.instructor || ''), 'normal', 6.8, PDF_SLATE]
    ].filter(([txt]) => txt !== '');

    const textW = boxW - 3;
    const wrapped = [];
    for (const [text, weight, size, color] of rawLines) {
      pdf.setFont('helvetica', weight);
      pdf.setFontSize(size);
      for (const part of pdf.splitTextToSize(text, textW)) {
        wrapped.push([part, weight, size, color, lineGap(size) + 0.55]);
      }
    }
    const maxH = boxH - 2;
    let usedH = 0;
    const fitted = [];
    for (const item of wrapped) {
      if (usedH + item[4] > maxH && fitted.length > 0) break;
      fitted.push(item);
      usedH += item[4];
    }
    let textY = boxY + (boxH - usedH) / 2 + (fitted[0] ? fitted[0][2] * 0.32 : 2.5);
    const centerX = boxX + boxW / 2;
    for (const [part, weight, size, color, step] of fitted) {
      pdf.setFont('helvetica', weight);
      pdf.setFontSize(size);
      pdf.setTextColor(...color);
      pdf.text(part, centerX, textY, { align: 'center' });
      textY += step;
    }
  });

  pdf.setFillColor(241, 243, 247);
  pdf.rect(margin, gridBottom, gridW, footH, 'F');
  pdf.setDrawColor(214, 221, 232);
  pdf.setLineWidth(0.2);
  for (let i = 0; i <= DAYS.length; i++) pdf.line(margin + timeW + colW * i, gridBottom, margin + timeW + colW * i, gridBottom + footH);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.5);
  pdf.setTextColor(...PDF_NAVY);
  pdf.text('# of Hrs', margin + timeW / 2, gridBottom + 4.7, { align: 'center' });
  let weekMinutes = 0;
  DAYS.forEach((day, i) => {
    const minutes = classes.filter(c => c.day === day).reduce((sum, c) => sum + timeToMinutes(c.endTime) - timeToMinutes(c.startTime), 0);
    weekMinutes += minutes;
    pdf.text(`${(minutes / 60).toFixed(1)} hrs` + (mode === 'room' ? roomUsageSuffix(minutes) : ''), margin + timeW + colW * i + colW / 2, gridBottom + 4.7, { align: 'center' });
  });
  pdf.setDrawColor(148, 163, 184);
  pdf.setLineWidth(0.5);
  pdf.rect(margin, top, gridW, gridBottom + footH - top);

  const legendY = gridBottom + footH + 6;
  pdf.setFontSize(9);
  pdf.text(`Weekly Schedule Total: ${(weekMinutes / 60).toFixed(1)} hrs / week` + (mode === 'room' ? roomUsageSuffix(weekMinutes, true) : ''), pageW - margin, legendY, { align: 'right' });
  let legendX = margin;
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.5);
  [['Lecture room', PDF_ROOM_COLORS.lecture], ['Computer lab', PDF_ROOM_COLORS.lab], ['Specialized lab (Kitchen, Bar, Tourism)', PDF_ROOM_COLORS.special]].forEach(([name, [fill, edge]]) => {
    pdf.setFillColor(...fill);
    pdf.setDrawColor(...edge);
    pdf.setLineWidth(0.45);
    pdf.roundedRect(legendX, legendY - 3, 4, 4, 0.8, 0.8, 'FD');
    pdf.setTextColor(...PDF_GREY);
    pdf.text(name, legendX + 5.5, legendY);
    legendX += pdf.getTextWidth(name) + 12;
  });
  pdf.setFontSize(6.5);
  pdf.text(`STI College Marikina \u00B7 Generated ${new Date().toLocaleDateString('en-PH', { dateStyle: 'medium' })}`, margin, pageH - 5);
}

async function saveTimetableSheetPdf(card, label, classes, mode) {
  if (!pdfToolsReady()) {
    alert(PDF_TOOLS_MISSING);
    return;
  }
  if (!card || pdfExportBusy) return;
  pdfExportBusy = true;
  try {
    let pdf = newTimetablePdf();
    try {
      drawTimetablePage(pdf, card, classes, mode, true);
    } catch (drawError) {
      if (typeof html2canvas === 'undefined') throw drawError;
      console.warn('Text PDF failed, saving a picture of the timetable instead:', drawError);
      pdf = newTimetablePdf();
      addSheetToPdf(pdf, await captureTimetableSheet(card), true);
    }
    pdf.save(exportFileName(`${label} Timetable`, 'pdf'));
  } catch (e) {
    alert('Could not create the PDF. Please try again.');
  } finally {
    pdfExportBusy = false;
  }
}

function exportTimetablePDF() {
  closeExportMenu();

  saveTimetableSheetPdf(document.getElementById('sectionTimetableCard'), gridMode === 'section' ? currentSelectedSection : gridSelection[gridMode], gridModeClasses(), gridMode);
}

async function exportTimetablePNG() {
  closeExportMenu();

  const card = document.getElementById('sectionTimetableCard');
  if (!card) {
    alert('Timetable sheet not found.');
    return;
  }

  if (typeof html2canvas === 'undefined') {
    alert('The image tool is still loading. Please try again in a moment.');
    return;
  }

  try {
    const canvas = await html2canvas(card, {
      scale: 2,
      useCORS: true,
      backgroundColor: '#FFFFFF',
      logging: false
    });

    const label = (gridMode === 'section' ? currentSelectedSection : gridSelection[gridMode]) || 'Schedule';
    const link = document.createElement('a');
    link.download = exportFileName(`${label} Timetable`, 'png');
    link.href = canvas.toDataURL('image/png');
    link.click();
  } catch (err) {
    alert('Unable to generate the PNG image. Please use Download PDF instead.');
  }
}

async function exportAllSectionsBatchPDF(mode = 'section') {
  closeExportMenu();
  if (!pdfToolsReady()) {
    alert(PDF_TOOLS_MISSING);
    return;
  }
  if (pdfExportBusy) return;

  const { activeSy, activeTerm } = getActiveAcademicContext();
  const label = { section: 'Sections', room: 'Rooms', teacher: 'Instructors' }[mode];
  const selections = mode === 'room' ? ROOMS.map(r => r.code)
    : mode === 'teacher' ? FACULTY.map(f => f.name)
    : ACADEMIC_SECTIONS.filter(s => s.termId === activeTerm.id).map(s => s.code);
  if (!selections.length) {
    alert('No ' + label.toLowerCase() + ' to export.');
    return;
  }
  const card = document.getElementById('sectionTimetableCard');
  const previousMode = gridMode, previousSection = currentSelectedSection;
  const previousSelection = { ...gridSelection };
  pdfExportBusy = true;
  try {
    gridMode = mode;
    const pdf = newTimetablePdf();
    if (mode === 'teacher') {
      const termClasses = activeTermClasses();
      const loadMap = new Map();
      for (const c of termClasses) loadMap.set(c.instructor, (loadMap.get(c.instructor) || 0) + classUnits(c));
      const otherLoads = peakConcurrentUsage(concurrentClasses(activeTerm.id), 'instructor', classUnits);
      const totalOf = name => (loadMap.get(name) || 0) + (otherLoads.get(name) || 0);
      selections.sort((a, b) => totalOf(b) - totalOf(a) || a.localeCompare(b));
    } else {
      selections.sort((a, b) => a.localeCompare(b));
    }
    selections.forEach((value, i) => {
      if (mode === 'section') currentSelectedSection = value;
      else gridSelection[mode] = value;
      renderGrid();
      drawTimetablePage(pdf, card, gridModeClasses(), mode, i === 0);
    });
    pdf.save(exportFileName('All ' + label + ' Timetables', 'pdf'));
  } catch (e) {
    alert('Could not create the PDF. Please try again.');
  } finally {
    gridMode = previousMode;
    currentSelectedSection = previousSection;
    Object.assign(gridSelection, previousSelection);
    pdfExportBusy = false;
    renderGrid();
  }
}
