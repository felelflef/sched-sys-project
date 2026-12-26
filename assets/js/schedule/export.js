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

const PDF_TOOLS_MISSING = "The PDF tool couldn't load. Check your internet connection and reload the page.";
let pdfExportBusy = false;

function pdfToolsReady() {
  return !!(window.jspdf && window.jspdf.jsPDF);
}

let pdfToolsPromise = null;
function ensurePdfTools() {
  if (pdfToolsReady()) return Promise.resolve(true);
  if (!pdfToolsPromise) {
    pdfToolsPromise = new Promise(resolve => {
      const script = document.createElement('script');
      script.src = 'assets/vendor/jspdf-4.2.1.umd.min.js';
      script.onload = () => resolve(pdfToolsReady());
      script.onerror = () => {
        pdfToolsPromise = null;
        resolve(false);
      };
      document.head.appendChild(script);
    });
  }
  return pdfToolsPromise;
}

function exportFileName(label, extension, context = getActiveAcademicContext()) {
  const { activeSy, activeTerm } = context;
  return `${label} ${activeTerm.termName} ${activeSy.yearCode}.${extension}`.replace(/[\\/:*?"<>|]/g, '-');
}

function newTimetablePdf() {
  return new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
}

const PDF_ROOM_COLORS = {
  lecture: [[239, 246, 255], [96, 165, 250], [29, 78, 216], [30, 58, 138]],
  lab:     [[236, 253, 245], [52, 211, 153], [4, 120, 87],  [6, 78, 59]],
  special: [[255, 247, 237], [251, 146, 60], [194, 65, 12], [124, 45, 18]]
};
const PDF_YEAR_COLORS = [null,PDF_ROOM_COLORS.lecture,PDF_ROOM_COLORS.lab,
  [[254,249,195],[234,179,8],[133,77,14],[133,77,14]],
  [[243,232,255],[192,132,252],[107,33,168],[107,33,168]]];
const PDF_YEAR_LAB_COLORS = [null,
  [[191,219,254],[29,78,216],[30,58,138],[30,58,138]],
  [[167,243,208],[4,120,87],[6,78,59],[6,78,59]],
  [[253,230,138],[180,83,9],[113,63,18],[113,63,18]],
  [[216,180,254],[126,34,206],[88,28,135],[88,28,135]]];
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
  const heading = mode === 'room' ? 'Selected term usage'
    : mode === 'teacher' ? 'Teaching load' : 'Section summary';
  const summary = mode === 'room'
    ? `${number(weekMinutes / 60)} / ${ROOM_WEEKLY_HOURS} hrs${roomUsageSuffix(weekMinutes, true)}`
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
    const labelMaxW = width - (4 * tier.colStep + 6);
    const items = rows.map(r => {
      const meta = rowMeta(r);
      const primary = pdfText(r.title || r.code) || '-';
      const codeSub = r.title && r.code && r.title.trim().toUpperCase() !== r.code.trim().toUpperCase() ? pdfText(r.code) : '';
      const subParts = [codeSub, meta].filter(Boolean);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(tier.fontSize);
      if (tier.layout === 'oneLine') {
        const titleText = fitLine(primary, labelMaxW);
        const titleW = pdf.getTextWidth(titleText + ' ');
        pdf.setFont('helvetica', 'normal');
        const rest = subParts.join(' \u00B7 ');
        const inlineText = labelMaxW - titleW > 8 && rest ? fitLine(rest, labelMaxW - titleW) : '';
        return { r, code: [titleText], inlineX: x + 2 + titleW, inlineText, details: [], height: tier.pad + tier.step };
      }
      if (tier.layout === 'twoLine') {
        const titleText = fitLine(primary, labelMaxW);
        pdf.setFont('helvetica', 'normal');
        const combined = subParts.join(' \u00B7 ');
        const detailLine = combined ? [fitLine(combined, width - 4)] : [];
        return { r, code: [titleText], details: detailLine, height: tier.pad + (1 + detailLine.length) * tier.step };
      }
      const code = pdf.splitTextToSize(primary, labelMaxW);
      pdf.setFont('helvetica', 'normal');
      const parts = tier.layout === 'combined'
        ? [subParts.join(' \u00B7 ')].filter(Boolean)
        : subParts;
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
  const yearColors = (classes[0]?.termId ? termSchoolLevel(classes[0].termId) : activeSchoolLevel()) === 'tertiary';
  if (!isFirstPage) pdf.addPage('a4', 'landscape');
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 10;
  const head = details ? { title:pdfText(details.title), subtitle:pdfText(details.subtitle),
    stats:details.stats.map(pair => pair.map(pdfText)) } : sheetHeaderFor(card);

  // Reserve separate columns so long names cannot run into the statistics.
  function fitText(text, width, size, minimum = 7) {
    pdf.setFontSize(size);
    const measured = pdf.getTextWidth(text);
    if (measured > width) pdf.setFontSize(Math.max(minimum, size * width / measured));
    if (pdf.getTextWidth(text) > width) {
      while (text && pdf.getTextWidth(text + '...') > width) text = text.slice(0, -1);
      text += '...';
    }
    return text;
  }
  function fitLine(text, x, y, width, size, align = 'left') {
    pdf.text(fitText(text, width, size), x, y, { align });
  }
  pdf.setFont('helvetica', 'bold');
  let boxRight = pageW - margin;
  head.stats.slice().reverse().forEach(([label, value]) => {
    pdf.setFontSize(6.5);
    const labelW = pdf.getTextWidth(label.toUpperCase());
    pdf.setFontSize(11);
    const valueW = pdf.getTextWidth(value);
    const boxW = Math.min(50, Math.max(labelW, valueW) + 8);
    const boxX = boxRight - boxW;
    pdf.setDrawColor(214, 221, 232);
    pdf.setFillColor(248, 250, 253);
    pdf.roundedRect(boxX, margin, boxW, 13, 1.5, 1.5, 'FD');
    pdf.setTextColor(...PDF_SLATE);
    fitLine(label.toUpperCase(), boxX + boxW / 2, margin + 4.6, boxW - 4, 8, 'center');
    pdf.setTextColor(...PDF_NAVY);
    fitLine(value, boxX + boxW / 2, margin + 10.6, boxW - 4, 11, 'center');
    boxRight = boxX - 3;
  });
  pdf.setTextColor(...PDF_SLATE);
  fitLine(head.subtitle.replace(/�/g, '-'), margin, margin + 4, boxRight - margin, 9);
  pdf.setTextColor(...PDF_NAVY);
  fitLine(head.title, margin, margin + 12, boxRight - margin, 18);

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
  const weekFootH = mode === 'room' ? 6.5 : 0;
  const rowH = Math.min(12, (pageH - top - headH - footH - weekFootH - 16) / slots);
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
    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(i === 0 || onHour ? 0.6 : 0.45);
    pdf.line(margin, y, margin + gridW, y);
    pdf.setFont('helvetica', onHour ? 'bold' : 'normal');
    pdf.setFontSize(onHour ? 8 : 7.5);
    pdf.setTextColor(...(onHour ? [31, 41, 55] : [82, 97, 120]));
    pdf.text(formatTime12(minutesToTime(slotMin)), margin + timeW - 2, y + Math.min(4, rowH - 1.5), { align: 'right' });
  }
  pdf.setDrawColor(0, 0, 0);
  pdf.setLineWidth(0.55);
  for (let i = 0; i <= DAYS.length; i++) {
    const x = margin + timeW + colW * i;
    pdf.line(x, top, x, gridBottom + footH);
  }

  const lineGap = size => size * 0.4;
  classes.forEach(c => {
    const col = DAYS.indexOf(c.day);
    if (col < 0) return;
    const y1 = gridTop + ((timeToMinutes(c.startTime) - dayStart) / 30) * rowH;
    const y2 = gridTop + ((timeToMinutes(c.endTime) - dayStart) / 30) * rowH;
    const x1 = margin + timeW + colW * col;
    const roomKind = roomKindOf(c.room);
    const yearIdx = yearColors ? timetableYear(c) : 0;
    const yearPalette = yearIdx ? (roomKind !== 'lecture' ? PDF_YEAR_LAB_COLORS[yearIdx] : PDF_YEAR_COLORS[yearIdx]) : null;
    const [fill] = yearPalette || PDF_ROOM_COLORS[roomKind] || PDF_ROOM_COLORS.lecture;
    const boxX = x1 + 0.6;
    const boxY = y1 + 0.5;
    const boxW = colW - 1.2;
    const boxH = Math.max(2, y2 - y1 - 1.0);
    pdf.setFillColor(...fill);
    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.9);
    pdf.roundedRect(boxX, boxY, boxW, boxH, 1.4, 1.4, 'FD');

    const subjectName = pdfText(c.subjectTitle || c.subjectCode || '-');
    const secondLine = pdfText(mode === 'section' ? c.room : c.section);
    const thirdLine = pdfText(mode === 'teacher' ? c.room : c.instructor);
    const textW = boxW - 2;
    const metaCount = (secondLine ? 1 : 0) + (thirdLine ? 1 : 0);
    const titleSize = boxH >= 18 ? 7.6 : boxH >= 12 ? 7.0 : 6.4;
    const metaSize = boxH >= 18 ? 7.2 : 6.6;
    const maxTitleLines = boxH >= 20 ? 3 : boxH >= 11 ? 2 : 1;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(titleSize);
    const splitTitle = pdf.splitTextToSize(subjectName, textW);
    const titleLines = splitTitle.slice(0, maxTitleLines);
    if (splitTitle.length > maxTitleLines) {
      const lastIdx = maxTitleLines - 1;
      titleLines[lastIdx] = fitText(splitTitle.slice(lastIdx).join(' '), textW, titleSize, titleSize);
    }
    const metaBudget = metaCount * lineGap(metaSize);
    while (titleLines.length > 1 && titleLines.length * lineGap(titleSize) + metaBudget > boxH - 0.8) {
      titleLines.pop();
      const lastIdx = titleLines.length - 1;
      titleLines[lastIdx] = fitText(splitTitle.slice(lastIdx).join(' '), textW, titleSize, titleSize);
    }
    const fitted = [];
    let usedH = 0;
    titleLines.forEach(line => {
      const step = lineGap(titleSize);
      fitted.push([line, 'bold', titleSize, PDF_DARK, step]);
      usedH += step;
    });
    const metaRaw = [
      [secondLine, 'bold', metaSize, PDF_DARK],
      [thirdLine, 'normal', Math.max(6.2, metaSize - 0.4), PDF_SLATE]
    ].filter(([txt]) => txt);
    for (const [label, weight, preferredSize, color] of metaRaw) {
      pdf.setFont('helvetica', weight);
      const text = fitText(label, textW, preferredSize, 5.8);
      const size = pdf.getFontSize();
      const step = lineGap(size);
      if (usedH + step > boxH - 0.5 && fitted.length) break;
      fitted.push([text, weight, size, color, step]);
      usedH += step;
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
  pdf.setDrawColor(0, 0, 0);
  pdf.setLineWidth(0.6);
  pdf.line(margin, gridBottom, margin + gridW, gridBottom);
  pdf.setLineWidth(0.55);
  for (let i = 0; i <= DAYS.length; i++) pdf.line(margin + timeW + colW * i, gridBottom, margin + timeW + colW * i, gridBottom + footH);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.5);
  pdf.setTextColor(...PDF_NAVY);
  pdf.text('# of Hrs', margin + timeW / 2, gridBottom + 4.7, { align: 'center' });
  let weekMinutes = 0;
  DAYS.forEach((day, i) => {
    const minutes = classes.filter(c => c.day === day).reduce((sum, c) => sum + timeToMinutes(c.endTime) - timeToMinutes(c.startTime), 0);
    weekMinutes += minutes;
    const dayLabel = `${(minutes / 60).toFixed(1)} hrs` + (mode === 'room' ? roomUsageSuffix(minutes) : '');
    pdf.text(fitText(dayLabel, colW - 2, 7.5, 5.8), margin + timeW + colW * i + colW / 2, gridBottom + 4.7, { align: 'center' });
  });
  if (mode === 'room') {
    const weekY = gridBottom + footH;
    pdf.setFillColor(232, 239, 248);
    pdf.rect(margin, weekY, gridW, weekFootH, 'F');
    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.6);
    pdf.line(margin, weekY, margin + gridW, weekY);
    pdf.setFont('helvetica', 'bold');
    pdf.setTextColor(...PDF_NAVY);
    const weekText = `Selected term • weekly room utilization ${(weekMinutes / 60).toFixed(1)} / ${ROOM_WEEKLY_HOURS} hrs${roomUsageSuffix(weekMinutes, true)}`;
    pdf.text(fitText(weekText, gridW - 6, 8, 6.5), margin + gridW / 2, weekY + 4.4, { align: 'center' });
  }
  pdf.setDrawColor(0, 0, 0);
  pdf.setLineWidth(0.9);
  pdf.rect(margin, top, gridW, gridBottom + footH + weekFootH - top);

  const legendY = gridBottom + footH + weekFootH + 6;
  let legendX = margin;
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.5);
  const legend=yearColors ? ['1st year','2nd year','3rd year','4th year'].map((label,i)=>[label,PDF_YEAR_COLORS[i+1]]) :
    [['Lecture room', PDF_ROOM_COLORS.lecture], ['Computer lab', PDF_ROOM_COLORS.lab], ['Specialized lab (Kitchen, Bar, Tourism)', PDF_ROOM_COLORS.special]];
  legend.forEach(([name, [fill]]) => {
    pdf.setFillColor(...fill);
    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.55);
    pdf.roundedRect(legendX, legendY - 3, 4, 4, 0.8, 0.8, 'FD');
    pdf.setTextColor(...PDF_GREY);
    pdf.text(name, legendX + 5.5, legendY);
    legendX += pdf.getTextWidth(name) + 12;
  });
  if (yearColors) {
    pdf.setFont('helvetica', 'italic');
    pdf.setTextColor(...PDF_GREY);
    pdf.text('(Darker shade = Lab)', legendX, legendY);
  }
  pdf.setFontSize(6.5);
  pdf.text(`STI College Marikina \u00B7 Generated ${new Date().toLocaleDateString('en-PH', { dateStyle: 'medium' })}`, margin, pageH - 5);
  drawSideSubjectList(pdf, head, classes, mode, pageW - margin - sideWidth, top, sideWidth, weekMinutes);
}

async function withPdfBusyNotice(run) {
  const trigger = document.activeElement?.matches?.('button') ? document.activeElement : null;
  const wasDisabled = trigger ? trigger.disabled : false;
  if (trigger) {
    trigger.disabled = true;
    trigger.setAttribute('aria-busy', 'true');
  }
  const notice = alert('Preparing PDF…', 'info');
  try {
    return await run();
  } finally {
    notice?.remove();
    if (trigger && trigger.isConnected) {
      trigger.disabled = wasDisabled;
      trigger.removeAttribute('aria-busy');
    }
  }
}

async function saveTimetableSheetPdf(card, label, classes, mode, context = getActiveAcademicContext()) {
  if (!card || pdfExportBusy) return;
  pdfExportBusy = true;
  try {
    await withPdfBusyNotice(async () => {
      if (!await ensurePdfTools()) {
        alert(PDF_TOOLS_MISSING);
        return;
      }
      const pdf = newTimetablePdf();
      drawTimetablePage(pdf, card, classes, mode, true);
      pdf.save(exportFileName(`${label} Timetable`, 'pdf',context));
    });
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

function exportAllSectionsBatchPDF(mode = 'section') {
  closeExportMenu();
  chooseTimetableBatch(mode, getActiveAcademicContext());
}

function chooseAllTimetables() {
  closeExportMenu();
  chooseTimetableBatch('all', getActiveAcademicContext());
}

function chooseTimetableBatch(mode, context) {
  if (pdfExportBusy) return;
  ensurePdfTools();
  const {activeSy,activeTerm} = context;
  const sections = includedSectionsForTerm(activeTerm.id);
  const rows = viewerRows(activeTerm);
  const combined = mode === 'all';
  const modes = combined ? ['section','teacher','room'] : [mode];
  const names = {section: 'Section schedules', teacher: 'Instructor schedules', room: 'Room utilization'};
  const title = combined ? 'Download All' : VIEWER_LABELS[mode] + ' timetables';
  const pages = modes.flatMap(kind => {
    const groups = new Map();
    for (const row of rows) {
      const value = row[kind === 'teacher' ? 'instructor' : kind];
      if (!groups.has(value)) groups.set(value, []);
      groups.get(value).push(row);
    }
    return viewerOptions(activeTerm, rows, kind).map(({value}) =>
      ({kind, value, classes: groups.get(value) || []}));
  });
  const publication = !canEditSchedule() ? termPublication(activeTerm.id) : null;
  const label = activeTerm.termName + ' ' + activeSy.yearCode + (publication ? ' · Published ' + publishedAtLabel(publication) : '');
  const dialog = document.createElement('dialog');
  dialog.className = 'batch-choice';
  dialog.setAttribute('aria-labelledby','batchTitle');
  dialog.innerHTML = '<h3 id="batchTitle">' + title + '</h3><p>' + escapeHtml(label) +
    '</p><div class="batch-fields"></div>' +
    '<p role="status"></p><button class="btn btn-outline">Cancel</button> <button class="btn btn-primary">Download PDF</button>';
  const fields = dialog.querySelector('.batch-fields');
  if (combined) {
    fields.innerHTML = '<div>Choose what to include in one printable PDF.</div>' +
      modes.map(kind => `<label><input type="checkbox" name="${kind}" checked> ${names[kind]}</label>`).join('') +
      '<label><input type="checkbox" name="booked" checked> Skip empty timetables</label>';
  }
  function field(key, name) {
    const select = document.createElement('select');
    select.className = 'form-input';
    select.setAttribute('aria-label',name);
    select.add(new Option('All ' + name, ''));
    for (const v of [...new Set(sections.map(s=>String(s[key])))].sort()) {
      select.add(new Option(key==='year' ? yearLevelLabel(v) : v, v));
    }
    if (mode==='section') fields.append(select);
    return select;
  }
  const program = field('program','programs'), year = field('year','year levels');
  const [cancel,download] = dialog.querySelectorAll('button');
  const info = dialog.querySelector('[role=status]');
  const checked = name => fields.querySelector('input[name="' + name + '"]')?.checked;
  let selected;
  function refresh() {
    const allowed = new Set(sections.filter(s=>(!program.value || program.value===s.program) &&
      (!year.value || year.value===String(s.year))).map(s=>s.code));
    selected = pages.filter(page => combined
      ? checked(page.kind) && (!checked('booked') || page.classes.length)
      : mode !== 'section' || allowed.has(page.value));
    info.textContent = selected.length ? selected.length + (selected.length === 1 ? ' timetable' : ' timetables') + ' selected'
      : 'No timetables match your selection.';
    download.disabled = !selected.length;
  }
  dialog.addEventListener('change',refresh);
  cancel.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  download.onclick = async () => {
    if (pdfExportBusy) return;
    pdfExportBusy = true;
    dialog.querySelectorAll('select,input,button:last-child').forEach(el=>el.disabled=true);
    try {
      if (!await ensurePdfTools()) {
        alert(PDF_TOOLS_MISSING);
        return;
      }
      const pdf = newTimetablePdf();
      const peaks = concurrentRoomMinutes(concurrentClasses(activeTerm.id));
      for (const [index,{kind,value,classes}] of selected.entries()) {
        if (!dialog.open) return;
        const head = viewerSheetDetails(value,classes,activeTerm,label,kind,peaks);
        drawTimetablePage(pdf,null,classes,kind,index===0,{...head,title:value});
        info.textContent = (index+1) + ' of ' + selected.length + ' prepared';
        if (index%3===0) await new Promise(resolve=>setTimeout(resolve,0));
      }
      if (dialog.open) pdf.save(exportFileName(combined ? 'All Schedules' : VIEWER_LABELS[mode]+' Timetables','pdf',context));
    } catch (error) {
      alert('Could not create the PDF. Please try again.');
    } finally {
      pdfExportBusy = false;
      dialog.close();
    }
  };
  document.body.append(dialog);
  refresh();
  dialog.showModal();
}
