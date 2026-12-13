const path = require('node:path');
const fs = require('node:fs');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const dbHelper = require('../database');
const reportsService = require('./reports');
const budgetsService = require('./budgets');

const FONT_REGULAR = path.join(__dirname, '..', 'assets', 'fonts', 'arial.ttf');
const FONT_BOLD = path.join(__dirname, '..', 'assets', 'fonts', 'arialbd.ttf');

function formatDateVi(dateStr) {
  if (!dateStr || !dateStr.includes('-')) return String(dateStr || '');
  const [y, m, d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}

function formatVnd(amount) {
  return `${Math.round(Number(amount) || 0).toLocaleString('vi-VN')}đ`;
}

function sanitizeCsvCell(value) {
  const str = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function getFilteredExportData(userId, query = {}) {
  const { period, month, year, fromDate, toDate, type, category, search, sort } = query;
  let rangeInfo = null;
  let effectiveFrom = fromDate;
  let effectiveTo = toDate;

  if (period && ['week', 'month', 'quarter', 'year', 'custom'].includes(period)) {
    rangeInfo = reportsService.resolvePeriodDates(period, { month, year, fromDate, toDate });
    effectiveFrom = rangeInfo.fromDate;
    effectiveTo = rangeInfo.toDate;
  } else {
    rangeInfo = {
      label: (fromDate || toDate)
        ? `Từ ${fromDate || '...'} đến ${toDate || '...'}`
        : (month && month !== 'all' ? `Tháng ${month}` : 'Tất cả thời gian')
    };
  }

  const transactions = dbHelper.getTransactions(userId, {
    month: (!effectiveFrom && !effectiveTo) ? (month || 'all') : undefined,
    fromDate: effectiveFrom,
    toDate: effectiveTo,
    type,
    category,
    search,
    sort: sort || 'date_desc'
  });

  const report = (effectiveFrom && effectiveTo)
    ? reportsService.getAdvancedReport(userId, { period: period || 'custom', month, year, fromDate: effectiveFrom, toDate: effectiveTo })
    : reportsService.getAdvancedReport(userId, { period: 'month', month });

  return { rangeInfo, transactions, report };
}

function buildCsvExport(userId, query = {}) {
  const { rangeInfo, transactions, report } = getFilteredExportData(userId, query);
  const mode = query.mode || 'transactions';

  if (mode === 'categories') {
    let csv = `${sanitizeCsvCell('BÁO CÁO THỐNG KÊ THEO DANH MỤC - FINOTE')}\n`;
    csv += `${sanitizeCsvCell('Kỳ báo cáo: ' + rangeInfo.label)}\n\n`;
    csv += 'Danh mục,Số giao dịch,Tổng chi (VNĐ),Tỷ trọng (%)\n';
    for (const c of report.categoryBreakdown) {
      csv += [
        sanitizeCsvCell(c.categoryName),
        sanitizeCsvCell(c.txCount),
        sanitizeCsvCell(c.totalAmount),
        sanitizeCsvCell(`${c.percent}%`)
      ].join(',') + '\n';
    }
    return '\uFEFF' + csv;
  }

  let csv = `${sanitizeCsvCell('BÁO CÁO GIAO DỊCH TÀI CHÍNH - FINOTE')}\n`;
  csv += `${sanitizeCsvCell('Kỳ báo cáo: ' + rangeInfo.label)}\n\n`;
  csv += 'ID,Loại,Danh mục,Mô tả,Số tiền (VNĐ),Ngày,Ghi chú\n';
  for (const t of transactions) {
    csv += [
      sanitizeCsvCell(t.id),
      sanitizeCsvCell(t.type === 'income' ? 'Khoản thu' : 'Khoản chi'),
      sanitizeCsvCell(t.category_name),
      sanitizeCsvCell(t.description),
      sanitizeCsvCell(t.amount),
      sanitizeCsvCell(formatDateVi(t.date)),
      sanitizeCsvCell(t.note || '')
    ].join(',') + '\n';
  }
  return '\uFEFF' + csv;
}

async function buildExcelExport(userId, query = {}) {
  const { rangeInfo, transactions, report } = getFilteredExportData(userId, query);
  const user = dbHelper.getUserById(userId);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'FiNote Personal Finance';
  workbook.created = new Date();

  const headerStyle = {
    font: { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF242F7D' } },
    alignment: { vertical: 'middle', horizontal: 'center' }
  };

  // Sheet 1: Tổng quan
  const wsSummary = workbook.addWorksheet('Tổng quan');
  wsSummary.columns = [
    { key: 'metric', width: 34 },
    { key: 'value', width: 26 }
  ];
  wsSummary.addRow(['BÁO CÁO TÀI CHÍNH CÁ NHÂN - FINOTE']).font = { bold: true, size: 14, color: { argb: 'FF242F7D' } };
  wsSummary.addRow([`Người dùng: ${user ? user.name : ''} (${user ? user.email : ''})`]);
  wsSummary.addRow([`Kỳ báo cáo: ${rangeInfo.label}`]);
  wsSummary.addRow([`Ngày xuất: ${new Date().toLocaleString('vi-VN')}`]);
  wsSummary.addRow([]);

  const sumHeader = wsSummary.addRow(['Chỉ tiêu tài chính', 'Giá trị']);
  sumHeader.eachCell(cell => { Object.assign(cell, headerStyle); });

  const summaryRows = [
    ['Tổng thu trong kỳ', report.summary.totalIncome],
    ['Tổng chi trong kỳ', report.summary.totalExpense],
    ['Chênh lệch thu - chi', report.summary.netCashflow],
    ['Tỷ lệ tiết kiệm (%)', report.summary.savingsRate !== null ? `${report.summary.savingsRate}%` : 'N/A'],
    ['Tổng số dư tích lũy', report.summary.currentBalance],
    ['Đã dành cho mục tiêu tiết kiệm', report.summary.totalGoalSaved],
    ['Số dư khả dụng', report.summary.availableBalance],
    ['Số lượng giao dịch trong kỳ', report.summary.transactionCount]
  ];
  for (const [label, val] of summaryRows) {
    const row = wsSummary.addRow([label, val]);
    if (typeof val === 'number' && !label.includes('Số lượng')) {
      row.getCell(2).numFmt = '#,##0"đ"';
    }
  }

  // Sheet 2: Chi tiết giao dịch
  const wsTx = workbook.addWorksheet('Chi tiết giao dịch');
  wsTx.columns = [
    { header: 'STT', key: 'stt', width: 8 },
    { header: 'Ngày', key: 'date', width: 14 },
    { header: 'Loại', key: 'type', width: 14 },
    { header: 'Danh mục', key: 'category', width: 20 },
    { header: 'Mô tả', key: 'description', width: 32 },
    { header: 'Số tiền (VNĐ)', key: 'amount', width: 18 },
    { header: 'Ghi chú', key: 'note', width: 32 }
  ];
  wsTx.getRow(1).eachCell(cell => { Object.assign(cell, headerStyle); });

  transactions.forEach((tx, idx) => {
    const row = wsTx.addRow({
      stt: idx + 1,
      date: formatDateVi(tx.date),
      type: tx.type === 'income' ? 'Khoản thu' : 'Khoản chi',
      category: tx.category_name,
      description: tx.description,
      amount: tx.amount,
      note: tx.note || ''
    });
    row.getCell('amount').numFmt = '#,##0';
    row.getCell('amount').font = {
      bold: true,
      color: { argb: tx.type === 'income' ? 'FF16A34A' : 'FFDC2626' }
    };
  });

  // Sheet 3: Thống kê theo danh mục
  const wsCat = workbook.addWorksheet('Theo danh mục');
  wsCat.columns = [
    { header: 'Danh mục', key: 'categoryName', width: 24 },
    { header: 'Số giao dịch', key: 'txCount', width: 16 },
    { header: 'Tổng chi (VNĐ)', key: 'totalAmount', width: 20 },
    { header: 'Tỷ trọng (%)', key: 'percent', width: 16 }
  ];
  wsCat.getRow(1).eachCell(cell => { Object.assign(cell, headerStyle); });

  for (const cat of report.categoryBreakdown) {
    const row = wsCat.addRow({
      categoryName: cat.categoryName,
      txCount: cat.txCount,
      totalAmount: cat.totalAmount,
      percent: `${cat.percent}%`
    });
    row.getCell('totalAmount').numFmt = '#,##0';
  }

  return workbook.xlsx.writeBuffer();
}

function buildPdfExport(userId, query = {}) {
  const { rangeInfo, transactions, report } = getFilteredExportData(userId, query);
  const user = dbHelper.getUserById(userId);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 40 });
      const chunks = [];
      doc.on('data', chunk => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const hasRegularFont = fs.existsSync(FONT_REGULAR);
      const hasBoldFont = fs.existsSync(FONT_BOLD);
      if (hasRegularFont) doc.registerFont('FiNoteRegular', FONT_REGULAR);
      if (hasBoldFont) doc.registerFont('FiNoteBold', FONT_BOLD);

      const fontReg = hasRegularFont ? 'FiNoteRegular' : 'Helvetica';
      const fontBold = hasBoldFont ? 'FiNoteBold' : 'Helvetica-Bold';

      // Header Banner
      doc.rect(40, 36, 515, 62).fill('#242f7d');
      doc.fillColor('#ffffff').font(fontBold).fontSize(16)
        .text('BÁO CÁO TÀI CHÍNH CÁ NHÂN - FINOTE', 56, 48);
      doc.font(fontReg).fontSize(10)
        .text(`Kỳ báo cáo: ${rangeInfo.label}  |  Người dùng: ${user ? user.name : 'FiNote User'}`, 56, 72);

      doc.moveDown(2.2);
      let y = 116;

      // Summary Box
      doc.fillColor('#0f172a').font(fontBold).fontSize(12).text('1. TỔNG QUAN TÀI CHÍNH', 40, y);
      y += 20;

      const summaryPairs = [
        ['Tổng thu trong kỳ:', formatVnd(report.summary.totalIncome), 'Tổng chi trong kỳ:', formatVnd(report.summary.totalExpense)],
        ['Chênh lệch thu - chi:', formatVnd(report.summary.netCashflow), 'Tỷ lệ tiết kiệm:', report.summary.savingsRate !== null ? `${report.summary.savingsRate}%` : 'N/A'],
        ['Tổng số dư:', formatVnd(report.summary.currentBalance), 'Số dư khả dụng:', formatVnd(report.summary.availableBalance)]
      ];

      doc.rect(40, y, 515, 70).fillAndStroke('#f8fafc', '#e2e8f0');
      let sy = y + 10;
      for (const [l1, v1, l2, v2] of summaryPairs) {
        doc.fillColor('#475569').font(fontReg).fontSize(9.5).text(l1, 52, sy);
        doc.fillColor('#0f172a').font(fontBold).fontSize(9.5).text(v1, 175, sy);
        doc.fillColor('#475569').font(fontReg).fontSize(9.5).text(l2, 305, sy);
        doc.fillColor('#0f172a').font(fontBold).fontSize(9.5).text(v2, 430, sy);
        sy += 20;
      }
      y += 86;

      // Category Breakdown
      doc.fillColor('#0f172a').font(fontBold).fontSize(12).text('2. PHÂN TÍCH CHI TIÊU THEO DANH MỤC', 40, y);
      y += 18;

      if (report.categoryBreakdown.length === 0) {
        doc.fillColor('#64748b').font(fontReg).fontSize(10).text('Chưa có khoản chi tiêu nào trong kỳ báo cáo.', 40, y);
        y += 22;
      } else {
        doc.rect(40, y, 515, 22).fill('#e2e8f0');
        doc.fillColor('#1e293b').font(fontBold).fontSize(9.5);
        doc.text('Danh mục', 50, y + 6);
        doc.text('Số giao dịch', 240, y + 6);
        doc.text('Tổng chi', 340, y + 6);
        doc.text('Tỷ trọng', 475, y + 6);
        y += 22;

        for (const cat of report.categoryBreakdown.slice(0, 12)) {
          if (y > 760) { doc.addPage(); y = 40; }
          doc.fillColor('#1e293b').font(fontReg).fontSize(9.5);
          doc.text(cat.categoryName, 50, y + 5, { width: 180, ellipsis: true });
          doc.text(String(cat.txCount), 255, y + 5);
          doc.text(formatVnd(cat.totalAmount), 340, y + 5);
          doc.text(`${cat.percent}%`, 475, y + 5);
          doc.moveTo(40, y + 20).lineTo(555, y + 20).stroke('#f1f5f9');
          y += 21;
        }
        y += 12;
      }

      // Transaction list (top rows)
      if (y > 700) { doc.addPage(); y = 40; }
      doc.fillColor('#0f172a').font(fontBold).fontSize(12).text(`3. DANH SÁCH GIAO DỊCH (${transactions.length} giao dịch)`, 40, y);
      y += 18;

      if (transactions.length === 0) {
        doc.fillColor('#64748b').font(fontReg).fontSize(10).text('Không có giao dịch nào phù hợp với bộ lọc.', 40, y);
      } else {
        const drawTxHeader = () => {
          doc.rect(40, y, 515, 22).fill('#242f7d');
          doc.fillColor('#ffffff').font(fontBold).fontSize(9);
          doc.text('Ngày', 48, y + 6);
          doc.text('Loại', 115, y + 6);
          doc.text('Danh mục', 175, y + 6);
          doc.text('Mô tả', 275, y + 6);
          doc.text('Số tiền', 465, y + 6);
          y += 22;
        };

        drawTxHeader();
        for (const tx of transactions.slice(0, 200)) {
          if (y > 770) {
            doc.addPage();
            y = 40;
            drawTxHeader();
          }
          doc.fillColor('#334155').font(fontReg).fontSize(8.8);
          doc.text(formatDateVi(tx.date), 48, y + 5);
          doc.text(tx.type === 'income' ? 'Thu' : 'Chi', 115, y + 5);
          doc.text(tx.category_name, 175, y + 5, { width: 92, ellipsis: true });
          doc.text(tx.description, 275, y + 5, { width: 180, ellipsis: true });
          doc.fillColor(tx.type === 'income' ? '#16a34a' : '#dc2626').font(fontBold)
            .text(`${tx.type === 'income' ? '+' : '-'}${formatVnd(tx.amount)}`, 465, y + 5);
          doc.moveTo(40, y + 20).lineTo(555, y + 20).stroke('#f1f5f9');
          y += 20;
        }
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

// ================= IMPORT PARSING, VALIDATION & DUPLICATE DETECTION =================
function parseCsvLines(text) {
  const clean = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field.trim());
        field = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && next === '\n') i++;
        row.push(field.trim());
        if (row.some(c => c !== '')) rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  row.push(field.trim());
  if (row.some(c => c !== '')) rows.push(row);
  return rows;
}

function normalizeDateInput(val) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, '0');
    const d = String(val.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const str = String(val || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const dmy = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    const dd = dmy[1].padStart(2, '0');
    const mm = dmy[2].padStart(2, '0');
    const yyyy = dmy[3];
    return `${yyyy}-${mm}-${dd}`;
  }
  return str;
}

function isValidCalendarDate(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

function normalizeTypeInput(val) {
  const s = String(val || '').trim().toLowerCase();
  if (['income', 'thu', 'khoản thu', 'thu nhập'].includes(s)) return 'income';
  if (['expense', 'chi', 'khoản chi', 'chi tiêu'].includes(s)) return 'expense';
  return null;
}

function parseAmountInput(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
  const raw = String(val || '').replace(/[^\d.,\-]/g, '').trim();
  if (!raw) return NaN;
  // Handle Vietnamese thousands separators like 125.000 or 1.250.000
  let normalized = raw;
  if (/^\d{1,3}(\.\d{3})+$/.test(raw)) {
    normalized = raw.replace(/\./g, '');
  } else if (/^\d{1,3}(,\d{3})+$/.test(raw)) {
    normalized = raw.replace(/,/g, '');
  } else {
    normalized = raw.replace(/,/g, '');
  }
  const num = Number(normalized);
  return Number.isFinite(num) ? num : NaN;
}

async function parseImportFile(fileName, fileBase64) {
  const buffer = Buffer.from(fileBase64, 'base64');
  const ext = path.extname(fileName || '').toLowerCase();

  if (ext === '.csv' || ext === '.txt') {
    const text = buffer.toString('utf8');
    return parseCsvLines(text);
  }

  if (ext === '.xlsx') {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.worksheets.find(ws => ws.name.toLowerCase().includes('giao dịch')) || workbook.worksheets[0];
    if (!sheet) throw new Error('Tệp Excel không có sheet dữ liệu nào.');

    const rows = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const vals = [];
      for (let col = 1; col <= Math.max(row.cellCount, 7); col++) {
        const cellVal = row.getCell(col).value;
        if (cellVal && typeof cellVal === 'object' && cellVal.result !== undefined) {
          vals.push(cellVal.result);
        } else if (cellVal && typeof cellVal === 'object' && cellVal.text !== undefined) {
          vals.push(cellVal.text);
        } else {
          vals.push(cellVal ?? '');
        }
      }
      if (vals.some(v => String(v).trim() !== '')) {
        rows.push(vals);
      }
    });
    return rows;
  }

  throw new Error('Định dạng tệp không được hỗ trợ. Vui lòng chọn tệp .csv hoặc .xlsx');
}

function mapHeaderColumns(headerRow) {
  const map = {};
  headerRow.forEach((h, idx) => {
    const k = String(h || '').trim().toLowerCase();
    if (['ngày', 'date', 'ngay'].includes(k)) map.date = idx;
    else if (['loại', 'type', 'loai'].includes(k)) map.type = idx;
    else if (['danh mục', 'category', 'danh muc', 'category_name'].includes(k)) map.category = idx;
    else if (['mô tả', 'description', 'mo ta', 'tên giao dịch'].includes(k)) map.description = idx;
    else if (k.startsWith('số tiền') || ['amount', 'so tien'].includes(k)) map.amount = idx;
    else if (['ghi chú', 'note', 'ghi chu'].includes(k)) map.note = idx;
  });
  return map;
}

async function previewImport(userId, { fileName, fileBase64 }) {
  const rawRows = await parseImportFile(fileName, fileBase64);
  if (rawRows.length < 2) {
    throw new Error('Tệp không có dữ liệu hoặc thiếu dòng tiêu đề.');
  }

  // Locate actual header row (skip optional title lines exported by Finote)
  let headerIdx = -1;
  let colMap = null;
  for (let i = 0; i < Math.min(rawRows.length, 6); i++) {
    const candidate = mapHeaderColumns(rawRows[i]);
    if (candidate.amount !== undefined && candidate.date !== undefined && candidate.type !== undefined) {
      headerIdx = i;
      colMap = candidate;
      break;
    }
  }

  if (headerIdx === -1) {
    throw new Error('Không nhận diện được cột tiêu đề chuẩn (cần có: Ngày, Loại, Danh mục, Mô tả, Số tiền).');
  }

  const allCategories = dbHelper.db.prepare('SELECT * FROM categories').all();
  const existingTxs = dbHelper.db.prepare('SELECT date, type, amount, description FROM transactions WHERE user_id = ?').all(userId);
  const existingKeys = new Set(
    existingTxs.map(t => `${t.date}|${t.type}|${Math.round(t.amount)}|${String(t.description || '').trim().toLowerCase()}`)
  );
  const seenInFile = new Set();

  const previewRows = [];
  let validCount = 0;
  let invalidCount = 0;
  let duplicateCount = 0;

  for (let i = headerIdx + 1; i < rawRows.length; i++) {
    const raw = rawRows[i];
    const dateStr = normalizeDateInput(raw[colMap.date]);
    const txType = normalizeTypeInput(raw[colMap.type]);
    const catInput = colMap.category !== undefined ? String(raw[colMap.category] || '').trim() : '';
    const descInput = colMap.description !== undefined ? String(raw[colMap.description] || '').trim() : '';
    const amountVal = parseAmountInput(raw[colMap.amount]);
    const noteInput = colMap.note !== undefined ? String(raw[colMap.note] || '').trim() : '';

    const errors = [];
    if (!isValidCalendarDate(dateStr)) errors.push('Ngày không hợp lệ');
    if (!txType) errors.push('Loại phải là Thu hoặc Chi');
    if (!Number.isFinite(amountVal) || amountVal <= 0) errors.push('Số tiền phải > 0');
    if (!descInput) errors.push('Thiếu mô tả');

    let matchedCat = null;
    if (catInput && txType) {
      matchedCat = allCategories.find(c => c.name.toLowerCase() === catInput.toLowerCase() && c.type === txType);
      if (!matchedCat) {
        errors.push(`Danh mục "${catInput}" không tồn tại hoặc không khớp loại ${txType === 'income' ? 'Thu' : 'Chi'}`);
      }
    } else if (!catInput) {
      errors.push('Thiếu danh mục');
    }

    const dupKey = `${dateStr}|${txType}|${Math.round(amountVal || 0)}|${descInput.toLowerCase()}`;
    const isDuplicate = errors.length === 0 && (existingKeys.has(dupKey) || seenInFile.has(dupKey));
    if (errors.length === 0) seenInFile.add(dupKey);

    const isValid = errors.length === 0;
    if (isValid) validCount++;
    else invalidCount++;
    if (isDuplicate) duplicateCount++;

    previewRows.push({
      rowNumber: i + 1,
      date: dateStr,
      type: txType || String(raw[colMap.type] || ''),
      categoryId: matchedCat ? matchedCat.id : null,
      categoryName: matchedCat ? matchedCat.name : catInput,
      description: descInput,
      amount: Number.isFinite(amountVal) ? Math.round(amountVal * 100) / 100 : raw[colMap.amount],
      note: noteInput,
      isValid,
      errors,
      isDuplicate,
      selected: isValid && !isDuplicate
    });
  }

  return {
    fileName,
    totalRows: previewRows.length,
    validCount,
    invalidCount,
    duplicateCount,
    rows: previewRows
  };
}

function commitImport(userId, rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { error: 'Không có dòng dữ liệu nào được chọn để nhập.', status: 400 };
  }

  const allCategories = dbHelper.db.prepare('SELECT * FROM categories').all();
  const validated = [];

  for (let idx = 0; idx < rows.length; idx++) {
    const r = rows[idx];
    const dateStr = normalizeDateInput(r.date);
    const txType = normalizeTypeInput(r.type);
    const amountVal = Number(r.amount);
    const desc = String(r.description || '').trim();
    const note = String(r.note || '').trim();
    const catName = String(r.categoryName || r.category_name || '').trim();

    if (!isValidCalendarDate(dateStr)) {
      return { error: `Dòng ${idx + 1}: Ngày "${r.date}" không hợp lệ.`, status: 400 };
    }
    if (!txType) {
      return { error: `Dòng ${idx + 1}: Loại giao dịch không hợp lệ.`, status: 400 };
    }
    if (!Number.isFinite(amountVal) || amountVal <= 0) {
      return { error: `Dòng ${idx + 1}: Số tiền phải lớn hơn 0.`, status: 400 };
    }
    if (!desc) {
      return { error: `Dòng ${idx + 1}: Thiếu mô tả giao dịch.`, status: 400 };
    }

    const cat = allCategories.find(c => c.name.toLowerCase() === catName.toLowerCase() && c.type === txType);
    if (!cat) {
      return { error: `Dòng ${idx + 1}: Danh mục "${catName}" không tồn tại hoặc không khớp loại.`, status: 400 };
    }

    validated.push({
      type: txType,
      amount: Math.round(amountVal * 100) / 100,
      date: dateStr,
      categoryId: cat.id,
      categoryName: cat.name,
      description: desc.slice(0, 200),
      note: note.slice(0, 500)
    });
  }

  const affectedMonths = new Set();
  dbHelper.db.exec('BEGIN');
  try {
    for (const item of validated) {
      dbHelper.createTransaction(
        userId,
        item.type,
        item.amount,
        item.date,
        item.categoryId,
        item.categoryName,
        item.description,
        item.note
      );
      if (item.type === 'expense') {
        affectedMonths.add(item.date.slice(0, 7));
      }
    }
    dbHelper.db.exec('COMMIT');
  } catch (err) {
    dbHelper.db.exec('ROLLBACK');
    throw err;
  }

  for (const m of affectedMonths) {
    budgetsService.reconcileBudgetAlerts(userId, m);
  }

  return {
    importedCount: validated.length,
    message: `Đã nhập thành công ${validated.length} giao dịch vào hệ thống.`
  };
}

module.exports = {
  buildCsvExport,
  buildExcelExport,
  buildPdfExport,
  previewImport,
  commitImport
};
