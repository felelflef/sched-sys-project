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
const PDF_YEAR_COLORS = [null,PDF_ROOM_COLORS.lecture,PDF_ROOM_COLORS.lab,
  [[254,249,195],[234,179,8],[133,77,14],[133,77,14]],
  [[243,232,255],[192,132,252],[107,33,168],[107,33,168]]];
const PDF_NAVY = [28, 54, 100];
const PDF_DARK = [15, 23, 42];
const PDF_SLATE = [51, 65, 85];
const PDF_GREY = [92, 99, 117];

function pdfText(value) {
  return String(value ?? '').trim().replace(/[\u0007\u001a]/g, ' - ')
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

function timetableSubjectRows(classes,mode) {
  const grouped=new Map();
  for (const c of classes) {
    const key=JSON.stringify([c.section,c.subjectCode,mode==='teacher'?'':c.instructor]);
    if (!grouped.has(key)) grouped.set(key,{code:c.subjectCode,title:c.subjectTitle,section:c.section,
      teacher:c.instructor,rooms:new Set(),lec:0,lab:0,units:0});
    const row=grouped.get(key);
    const {sec,subj}=classSectionAndSubject(c);
    const lab=subj && sec ? classPart(c,subj,sec.program)==='lab' : c.type==='lab';
    row[lab?'lab':'lec']+=classMinutes(c)/60;
    row.units+=classUnits(c);
    row.rooms.add(c.room);
  }
  return [...grouped.values()].sort((a,b)=>String(a.code).localeCompare(String(b.code)) ||
    String(a.section).localeCompare(String(b.section)));
}

// Keep the timetable and subject list on the same A4 page. Overflow uses the full-width table below.
function drawSideSubjectList(pdf, head, classes, mode, x, y, width, weekMinutes) {
  const rows = timetableSubjectRows(classes, mode);
  const startY = y;
  const bottom = pdf.internal.pageSize.getHeight() - 9;
  const number = n => String(Number(n.toFixed(2)));
  const values = row => [row.lec, row.lab, row.lec + row.lab, row.units];
  const totals = [0, 0, 0, 0];
  for (const row of rows) values(row).forEach((n, i) => totals[i] += n);
  const right = x + width;
  const heading = mode === 'room' ? 'Room utilization'
    : mode === 'teacher' ? 'Teaching load' : 'Section summary';
  const summary = mode === 'room'
    ? `${number(weekMinutes / 60)} hours / week${roomUsageSuffix(weekMinutes, true)}`
    : `${number(weekMinutes / 60)} hours / week \u00B7 ${number(totals[3])} units`;

  function fitLine(text, maxWidth) {
    const clean = pdfText(text) || '-';
    if (maxWidth <= 2) return '';
    if (pdf.getTextWidth(clean) <= maxWidth) return clean;
    const ell = '...';
    let out = clean;
    while (out.length > 1 && pdf.getTextWidth(out + ell) > maxWidth) out = out.slice(0, -1);
    return out.trimEnd() + ell;
  }

  function rowMeta(r) {
    const rooms = [...r.rooms].filter(Boolean).sort().join(', ');
    return (mode === 'room' ? [r.section, r.teacher]
      : mode === 'section' ? [rooms, r.teacher]
      : [r.section, rooms]).filter(Boolean).join(' / ');
  }

  const tiers = [
    { bannerH: 13,   headH: 7.5, footH: 7.5, fontSize: 8.2, step: 3.5,  pad: 3.0, baseline: 3.9, lhf: 1.18, colStep: 11,   layout: 'full' },
    { bannerH: 11.5, headH: 6.5, footH: 6.5, fontSize: 7.2, step: 2.95, pad: 2.2, baseline: 3.2, lhf: 1.15, colStep: 10.5, layout: 'full' },
    { bannerH: 10.5, headH: 6.0, footH: 6.0, fontSize: 6.6, step: 2.6,  pad: 1.8, baseline: 2.9, lhf: 1.12, colStep: 10,   layout: 'combined' },
    { bannerH: 9.5,  headH: 5.5, footH: 5.5, fontSize: 5.9, step: 2.25, pad: 1.3, baseline: 2.5, lhf: 1.08, colStep: 9.2,  layout: 'twoLine' },
    { bannerH: 9.0,  headH: 5.5, footH: 5.5, fontSize: 5.5, step: 2.1,  pad: 1.2, baseline: 2.4, lhf: 1.05, colStep: 8.5,  layout: 'oneLine' }
  ];

  function measureTier(tier) {
    const codeMaxW = width - (4 * tier.colStep + 6);
    const items = rows.map(r => {
      const meta = rowMeta(r);
      const title = pdfText(r.title);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(tier.fontSize);
      if (tier.layout === 'oneLine') {
        const codeText = fitLine(r.code, codeMaxW);
        const codeW = pdf.getTextWidth(codeText + ' ');
        pdf.setFont('helvetica', 'normal');
        const rest = [title, meta].filter(Boolean).join(' \u00B7 ');
        const inlineText = codeMaxW - codeW > 8 && rest ? fitLine(rest, codeMaxW - codeW) : '';
        return { r, code: [codeText], inlineX: x + 2 + codeW, inlineText, details: [], height: tier.pad + tier.step };
      }
      if (tier.layout === 'twoLine') {
        const codeText = fitLine(r.code, codeMaxW);
        pdf.setFont('helvetica', 'normal');
        const combined = [title, meta].filter(Boolean).join(' \u00B7 ');
        const detailLine = combined ? [fitLine(combined, width - 4)] : [];
        return { r, code: [codeText], details: detailLine, height: tier.pad + (1 + detailLine.length) * tier.step };
      }
      const code = pdf.splitTextToSize(pdfText(r.code) || '-', codeMaxW);
      pdf.setFont('helvetica', 'normal');
      const parts = tier.layout === 'combined'
        ? [[title, meta].filter(Boolean).join(' \u00B7 ')].filter(Boolean)
        : [title, meta].filter(Boolean);
      const details = parts.flatMap(value => pdf.splitTextToSize(pdfText(value) || '-', width - 4));
      return { r, code, details, height: tier.pad + (code.length + details.length) * tier.step };
    });
    const totalH = tier.bannerH + tier.headH + tier.footH + items.reduce((sum, m) => sum + m.height, 0);
    return { tier, items, totalH };
  }

  let chosen = null;
  for (const tier of tiers) {
    const candidate = measureTier(tier);
    chosen = candidate;
    if (startY + candidate.totalH <= bottom) break;
  }
  const { tier, items: measured } = chosen;
  const headerFont = Math.min(8.2, Math.max(6.2, tier.fontSize + 0.5));

  function figures(items, baseline) {
    items.forEach((v, i) => pdf.text(v, right - 2 - (3 - i) * tier.colStep, baseline, { align: 'right' }));
  }
  function drawOuterFrame(endY) {
    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.4);
    pdf.rect(x, startY, width, endY - startY, 'S');
  }

  pdf.setFillColor(...PDF_NAVY);
  pdf.rect(x, y, width, tier.bannerH, 'F');
  pdf.setFont('helvetica', 'bold');
  pdf.setTextColor(255, 255, 255);
  pdf.setFontSize(tier.bannerH >= 11 ? 9.5 : 8.5);
  pdf.text(heading, x + 2, y + tier.bannerH * 0.38);
  pdf.setFontSize(tier.bannerH >= 11 ? 8.2 : 7.5);
  pdf.text(pdfText(summary), x + 2, y + tier.bannerH * 0.8);
  y += tier.bannerH;

  pdf.setFillColor(222, 233, 248);
  pdf.rect(x, y, width, tier.headH, 'F');
  pdf.setDrawColor(0, 0, 0);
  pdf.setLineWidth(0.25);
  pdf.line(x, y, right, y);
  pdf.setTextColor(...PDF_NAVY);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(headerFont);
  pdf.text('Subject list', x + 2, y + tier.headH * 0.68);
  figures(['Lec h', 'Lab h', 'Hours', 'Units'], y + tier.headH * 0.68);
  y += tier.headH;

  for (let i = 0; i < measured.length; i++) {
    const m = measured[i];
    if (y + m.height + tier.footH > bottom) {
      pdf.setFillColor(222, 233, 248);
      pdf.rect(x, y, width, tier.footH, 'F');
      pdf.setDrawColor(0, 0, 0);
      pdf.setLineWidth(0.25);
      pdf.line(x, y, right, y);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(headerFont);
      pdf.setTextColor(...PDF_NAVY);
      pdf.text('Subject list continues on the next page', x + 2, y + tier.footH * 0.68);
      drawOuterFrame(y + tier.footH);
      drawSubjectList(pdf, head, classes, mode, Infinity, rows, i);
      return;
    }
    pdf.setFillColor(...(i % 2 ? [242, 246, 251] : [255, 255, 255]));
    pdf.rect(x, y, width, m.height, 'F');
    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.25);
    pdf.line(x, y, right, y);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(tier.fontSize);
    pdf.setTextColor(...PDF_NAVY);
    pdf.text(m.code, x + 2, y + tier.baseline, { lineHeightFactor: tier.lhf });
    pdf.setTextColor(...PDF_DARK);
    figures(values(m.r).map(number), y + tier.baseline);
    pdf.setFont('helvetica', 'normal');
    if (tier.layout === 'oneLine') {
      if (m.inlineText) pdf.text(m.inlineText, m.inlineX, y + tier.baseline);
    } else if (m.details.length) {
      pdf.text(m.details, x + 2, y + tier.baseline + tier.step * m.code.length, { lineHeightFactor: tier.lhf });
    }
    y += m.height;
  }

  pdf.setFillColor(222, 233, 248);
  pdf.rect(x, y, width, tier.footH, 'F');
  pdf.setDrawColor(0, 0, 0);
  pdf.setLineWidth(0.35);
  pdf.line(x, y, right, y);
  pdf.setTextColor(...PDF_NAVY);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(headerFont);
  pdf.text(rows.length ? 'Weekly total' : 'No classes', x + 2, y + tier.footH * 0.68);
  figures(totals.map(number), y + tier.footH * 0.68);
  drawOuterFrame(y + tier.footH);
}

function drawSubjectList(pdf, head, classes, mode, y, rows = timetableSubjectRows(classes, mode), offset = 0) {
  const widths = [31, 77, 41, 55, 18, 18, 18, 19];
  const tableW = widths.reduce((sum, w) => sum + w, 0);
  const labelSpanW = widths[0] + widths[1] + widths[2] + widths[3];
  const labels = ['Code', 'Subject', mode === 'section' ? 'Room(s)' : 'Section', mode === 'teacher' ? 'Room(s)' : 'Instructor',
    'Lec h', 'Lab h', 'Hours', 'Units'];
  const bottom = pdf.internal.pageSize.getHeight() - 12;
  const number = n => String(Number(n.toFixed(2)));
  let tableTop = null;

  function closeFrame() {
    if (tableTop === null) return;
    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.4);
    pdf.rect(10, tableTop, tableW, y - tableTop, 'S');
  }

  function drawRow(values, style, rowIndex = 0) {
    const isBold = style === 'header' || style === 'total';
    const colWidths = style === 'total' ? [labelSpanW, ...widths.slice(4)]
      : style === 'empty' ? [tableW] : widths;
    const numericFrom = style === 'total' ? 1 : style === 'empty' ? 99 : 4;
    pdf.setFont('helvetica', isBold ? 'bold' : 'normal');
    pdf.setFontSize(9);
    const cells = values.map((v, i) => {
      const cleaned = pdfText(v);
      const text = cleaned !== '' ? cleaned : (style === 'body' ? '-' : '');
      return pdf.splitTextToSize(text, colWidths[i] - 3.6);
    });
    const h = 4 * Math.max(1, ...cells.map(c => c.length)) + 3;
    if (y + h > bottom && style !== 'header') {
      closeFrame();
      header(true, true);
    }
    pdf.setFont('helvetica', isBold ? 'bold' : 'normal');
    pdf.setFontSize(9);
    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.25);
    if (style === 'header') {
      pdf.setFillColor(...PDF_NAVY);
      pdf.setTextColor(255, 255, 255);
    } else if (style === 'total') {
      pdf.setFillColor(232, 239, 248);
      pdf.setTextColor(...PDF_NAVY);
    } else if (style === 'empty') {
      pdf.setFillColor(248, 250, 253);
      pdf.setTextColor(...PDF_SLATE);
    } else {
      pdf.setFillColor(...(rowIndex % 2 ? [248, 250, 253] : [255, 255, 255]));
      pdf.setTextColor(...PDF_DARK);
    }
    let x = 10;
    cells.forEach((cell, i) => {
      const w = colWidths[i];
      pdf.rect(x, y, w, h, 'FD');
      const alignRight = i >= numericFrom;
      pdf.text(cell, alignRight ? x + w - 2 : x + 1.8, y + 4.6,
        alignRight ? { align: 'right', lineHeightFactor: 1.25 } : { lineHeightFactor: 1.25 });
      x += w;
    });
    y += h;
  }

  function header(newPage, continued = false) {
    if (newPage) {
      pdf.addPage('a4', 'landscape');
      y = 14;
    }
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(11);
    pdf.setTextColor(...PDF_NAVY);
    const titleText = 'Subject list' + (continued ? ' (continued)' : '') + ' - ' + head.title
      + (head.subtitle ? ' \u00B7 ' + head.subtitle : '');
    const heading = pdf.splitTextToSize(titleText, tableW);
    pdf.text(heading, 10, y);
    y += heading.length * 5 + 1;
    tableTop = y;
    drawRow(labels, 'header');
  }

  header(y + 21 + 7 * (rows.length - offset + 1) > bottom, offset > 0);
  const totals = [0, 0, 0, 0];
  let drawn = 0;
  for (const [index, r] of rows.entries()) {
    const rooms = [...r.rooms].sort().join(', ');
    const nums = [r.lec, r.lab, r.lec + r.lab, r.units];
    nums.forEach((n, i) => { totals[i] += n; });
    if (index >= offset) {
      drawRow([r.code, r.title, mode === 'section' ? rooms : r.section,
        mode === 'teacher' ? rooms : r.teacher, ...nums.map(number)], 'body', drawn++);
    }
  }
  if (rows.length) drawRow(['Total', ...totals.map(number)], 'total');
  else drawRow(['No classes'], 'empty');
  closeFrame();
}

function drawTimetablePage(pdf, card, classes, mode, isFirstPage, details = null) {
  const yearColors = activeSchoolLevel() === 'tertiary';
  if (!isFirstPage) pdf.addPage('a4', 'landscape');
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 10;
  const head = details ? { title:pdfText(details.title), subtitle:pdfText(details.subtitle),
    stats:details.stats.map(pair => pair.map(pdfText)) } : sheetHeaderFor(card);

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
  const sideWidth = 96;
  const gridW = pageW - margin * 2 - sideWidth - 5;
  const timeW = 19;
  const colW = (gridW - timeW) / DAYS.length;
  const headH = 7;
  const footH = 7;
  const rowH = Math.min(12, (pageH - top - headH - footH - 16) / slots);
  const gridTop = top + headH;
  const gridBottom = gridTop + slots * rowH;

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
    pdf.setFontSize(onHour ? 8 : 7.5);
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
    const [fill, edge, accent, textCol] = (yearColors && PDF_YEAR_COLORS[timetableYear(c)]) || PDF_ROOM_COLORS[roomKindOf(c.room)] || PDF_ROOM_COLORS.lecture;
    const boxX = x1 + 0.6;
    const boxY = y1 + 0.5;
    const boxW = colW - 1.2;
    const boxH = Math.max(2, y2 - y1 - 1.0);
    pdf.setFillColor(...fill);
    pdf.setDrawColor(...edge);
    pdf.setLineWidth(0.5);
    pdf.roundedRect(boxX, boxY, boxW, boxH, 1.4, 1.4, 'FD');

    const title = pdfText(c.subjectTitle || c.subjectCode || '');
    const rawLines = (mode === 'room' ? [
      [pdfText(c.subjectCode || title), 'bold', 8.5, PDF_DARK],
      [pdfText(c.section), 'bold', 8, accent],
      [pdfText(c.instructor), 'normal', 7.5, PDF_SLATE]
    ] : mode === 'teacher' ? [
      [pdfText(c.subjectCode || title), 'bold', 8.5, PDF_DARK],
      [pdfText(c.section), 'bold', 8, accent],
      [pdfText(c.room), 'normal', 7.5, textCol]
    ] : [
      [pdfText(c.subjectCode || title), 'bold', 8.5, PDF_DARK],
      [pdfText(c.room), 'bold', 8, textCol],
      [pdfText(c.instructor), 'normal', 7.5, PDF_SLATE]
    ]).filter(([txt]) => txt !== '');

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
  let legendX = margin;
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.5);
  const legend=yearColors ? ['1st year','2nd year','3rd year','4th year'].map((label,i)=>[label,PDF_YEAR_COLORS[i+1]]) :
    [['Lecture room', PDF_ROOM_COLORS.lecture], ['Computer lab', PDF_ROOM_COLORS.lab], ['Specialized lab (Kitchen, Bar, Tourism)', PDF_ROOM_COLORS.special]];
  legend.forEach(([name, [fill, edge]]) => {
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
  drawSideSubjectList(pdf, head, classes, mode, pageW - margin - sideWidth, top, sideWidth, weekMinutes);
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
      drawSubjectList(pdf,sheetHeaderFor(card),classes,mode,Infinity);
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
