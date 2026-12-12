const PDFDocument = require('pdfkit');
const { fmtDate, monthLabel } = require('./util');
const ROWS = 27, RH = 17, COLS = [62, 62, 46, 33, 33, 34], BW = 270;
const KIND_COL = { after_client: 3, end_of_day: 4, weekly: 5 };

function renderSheet(res, { station, business, tech, entries }) {
  const doc = new PDFDocument({ size: 'LETTER', margin: 36 });
  doc.pipe(res);
  const L = 36, W = 540;
  const from = entries.length ? monthLabel(entries[0].local_date) : '';
  const to = entries.length ? monthLabel(entries[entries.length - 1].local_date) : '';

  doc.font('Helvetica-Bold').fontSize(13).text(`${tech.first_name} ${tech.last_name}`, L, 20, { width: W, align: 'right' });
  doc.fontSize(13).text('AFTER CLIENT/END OF DAY/WEEKLY', L, 42, { width: W, align: 'center' })
     .text('PEDICURE EQUIPMENT CLEANING AND DISINFECTING LOG', L, 58, { width: W, align: 'center' });
  doc.fontSize(11).text('CHAIR/TUB #', 200, 82, { lineBreak: false });
  doc.font('Helvetica').text(station.label, 280, 82, { lineBreak: false });
  doc.moveTo(278, 95).lineTo(380, 95).lineWidth(0.7).stroke();

  const bar = (y, t) => { doc.rect(L, y, W, 14).fillAndStroke('#cfd4d8', '#000'); doc.fillColor('#000').font('Helvetica-Bold').fontSize(9).text(t, L + 4, y + 3, { lineBreak: false }); };
  bar(106, 'SECTION A: ESTABLISHMENT INFORMATION');
  doc.rect(L, 120, 310, 38).stroke(); doc.rect(L + 310, 120, 230, 19).stroke(); doc.rect(L + 310, 139, 230, 19).stroke();
  doc.font('Helvetica-Bold').fontSize(8).text('Name of Establishment', L + 4, 123, { lineBreak: false });
  doc.text('License Number', L + 314, 126, { lineBreak: false }).text('Month', L + 314, 145, { lineBreak: false });
  doc.font('Helvetica').fontSize(11).text(business.name, L + 8, 138, { width: 296, lineBreak: false });
  doc.fontSize(10).text(business.license_number, L + 390, 125, { lineBreak: false });
  doc.fontSize(9).text(`FROM ${from}   TO ${to}`, L + 350, 145, { lineBreak: false });
  bar(158, 'SECTION B: LOG');

  const top = 172;
  [0, 1].forEach(b => {
    const x0 = L + b * BW;
    doc.font('Helvetica-Bold').fontSize(8);
    doc.rect(x0, top, 170, 14).stroke().text('WHEN/WHO', x0, top + 4, { width: 170, align: 'center', lineBreak: false });
    doc.rect(x0 + 170, top, 100, 14).stroke().text('CLEANED', x0 + 170, top + 4, { width: 100, align: 'center', lineBreak: false });
    let x = x0; const names = ['Date', 'Time', 'Initials', 'After Client', 'End of Day', 'Weekly'];
    COLS.forEach((w, i) => { doc.rect(x, top + 14, w, 26).stroke(); doc.fontSize(i > 2 ? 6.5 : 8).text(names[i], x + 1, top + (i > 2 ? 20 : 23), { width: w - 2, align: 'center', lineBreak: i > 2 }); x += w; });
    const slice = entries.slice(b * ROWS, (b + 1) * ROWS);
    for (let r = 0; r < ROWS; r++) {
      const y = top + 40 + r * RH, e = slice[r]; x = x0;
      COLS.forEach((w, i) => {
        doc.rect(x, y, w, RH).stroke();
        if (e && i === 0) doc.font('Helvetica').fontSize(8).text(fmtDate(e.local_date), x, y + 5, { width: w, align: 'center', lineBreak: false });
        if (e && i === 1) doc.font('Helvetica').fontSize(8).text(e.local_time, x, y + 5, { width: w, align: 'center', lineBreak: false });
        if (e && i === 2) doc.font('Helvetica').fontSize(9).text(e.initials, x, y + 4, { width: w, align: 'center', lineBreak: false });
        if (e && i === KIND_COL[e.kind]) {
          const cx = x + w / 2, cy = y + RH / 2;
          doc.lineWidth(1.5).moveTo(cx - 4, cy).lineTo(cx - 1, cy + 3).lineTo(cx + 5, cy - 4).stroke().lineWidth(0.7);
        }
        x += w;
      });
    }
  });
  doc.font('Helvetica').fontSize(7).fillColor('#000').text('NOTE: End of day and weekly cleaning not required for "Non-Whirlpool Foot Basin" or "Tubs", defined as any basin, tub, footbath, sink and bowl -- and all non-electrical equipment that holds water for a client\'s feet during a pedicure service.', L, top + 40 + ROWS * RH + 8, { width: W });
  doc.end();
}
module.exports = { renderSheet, CAP: ROWS * 2 };
