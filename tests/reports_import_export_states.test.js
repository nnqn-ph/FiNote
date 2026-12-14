const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const ExcelJS = require('exceljs');

const testDbPath = path.join(os.tmpdir(), `finote.reports_ie.${process.pid}.test.db`);
for (const ext of ['', '-shm', '-wal']) {
  try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
}
process.env.FINOTE_DB_PATH = testDbPath;
process.env.JWT_SECRET = 'reports_ie_test_secret_2026_isolated';

const { app } = require('../server');
const dbHelper = require('../database');
const importExportService = require('../services/importExport');

let server;
let baseUrl;
let token1 = '';
let token2 = '';
let user1Id = null;

async function api(pathUrl, { method = 'GET', body = null, token = token1, binary = false } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathUrl}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });

  if (binary) {
    const ab = await res.arrayBuffer();
    return { status: res.status, headers: res.headers, buffer: Buffer.from(ab) };
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  return { status: res.status, headers: res.headers, data };
}

describe('FiNote Reports & Import/Export – 6 State Integration Tests', () => {
  before(async () => {
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    const r1 = await api('/api/auth/register', {
      method: 'POST',
      token: null,
      body: { name: 'Nguyễn Văn Báo Cáo', email: 'rep_u1@test.vn', password: 'Password123!' }
    });
    assert.equal(r1.status, 201);
    token1 = r1.data.token;
    user1Id = r1.data.user.id;

    const r2 = await api('/api/auth/register', {
      method: 'POST',
      token: null,
      body: { name: 'User Two', email: 'rep_u2@test.vn', password: 'Password123!' }
    });
    assert.equal(r2.status, 201);
    token2 = r2.data.token;

    // User 2 creates a private custom category that User 1 must NOT be allowed to import against
    await api('/api/categories', {
      method: 'POST',
      token: token2,
      body: { name: 'Quỹ Riêng U2', type: 'expense', icon: 'tag', color: '#8b5cf6' }
    });
  });

  after(async () => {
    try { dbHelper.db.close(); } catch {}
    await new Promise((resolve) => server.close(resolve));
    for (const ext of ['', '-shm', '-wal']) {
      try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
    }
  });

  it('Case 1: empty period & single expense-only period return savingsRate=null, zero NaN/Infinity, and prior-period missing notice', async () => {
    // 0 transactions period
    const emptyRep = await api('/api/reports/overview?period=month&month=2025-01');
    assert.equal(emptyRep.status, 200);
    assert.equal(emptyRep.data.summary.totalIncome, 0);
    assert.equal(emptyRep.data.summary.totalExpense, 0);
    assert.equal(emptyRep.data.summary.savingsRate, null);
    assert.ok(!JSON.stringify(emptyRep.data).includes('NaN'));
    assert.ok(!JSON.stringify(emptyRep.data).includes('Infinity'));
    assert.ok(emptyRep.data.insights.some(i => i.text.includes('Chưa có dữ liệu giao dịch')));

    // Add 1 expense only (income=0, no prior period)
    await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: 250_000, date: '2026-08-10', category_name: 'Ăn uống', description: 'Bữa tối T8' }
    });

    const singleRep = await api('/api/reports/overview?period=month&month=2026-08');
    assert.equal(singleRep.status, 200);
    assert.equal(singleRep.data.summary.totalIncome, 0);
    assert.equal(singleRep.data.summary.totalExpense, 250_000);
    assert.equal(singleRep.data.summary.savingsRate, null);
    assert.ok(singleRep.data.insights.some(i => i.text.includes('Chưa đủ dữ liệu kỳ trước')));
    assert.equal(singleRep.data.varianceHistory[0].percentExpense, 0);
  });

  it('Case 2: week / month / quarter / year / custom period filters synchronize KPIs, timeSeries, categoryBreakdown, and varianceHistory', async () => {
    await api('/api/transactions', {
      method: 'POST',
      body: { type: 'income', amount: 15_000_000, date: '2026-12-05', category_name: 'Lương', description: 'Lương T12' }
    });
    await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: 1_200_000, date: '2026-12-06', category_name: 'Mua sắm', description: 'Áo khoác' }
    });

    const badCustom = await api('/api/reports/overview?period=custom&fromDate=2026-12-10&toDate=2026-12-01');
    assert.equal(badCustom.status, 400);

    for (const url of [
      '/api/reports/overview?period=week',
      '/api/reports/overview?period=month&month=2026-12',
      '/api/reports/overview?period=quarter&year=2026',
      '/api/reports/overview?period=year&year=2026',
      '/api/reports/overview?period=custom&fromDate=2026-12-01&toDate=2026-12-31'
    ]) {
      const r = await api(url);
      assert.equal(r.status, 200, `Failed for ${url}`);
      assert.ok(typeof r.data.summary.totalIncome === 'number');
      assert.ok(typeof r.data.summary.totalExpense === 'number');
      assert.ok(typeof r.data.summary.availableBalance === 'number');
      assert.ok(Array.isArray(r.data.timeSeries));
      assert.ok(Array.isArray(r.data.categoryBreakdown));
      assert.ok(Array.isArray(r.data.varianceHistory));
    }

    const customDec = await api('/api/reports/overview?period=custom&fromDate=2026-12-01&toDate=2026-12-31');
    assert.equal(customDec.data.summary.totalIncome, 15_000_000);
    assert.equal(customDec.data.summary.totalExpense, 1_200_000);
    assert.equal(customDec.data.categoryBreakdown[0].categoryName, 'Mua sắm');
  });

  it('Case 3 & Case 4: exports UTF-8 CSV, .xlsx, Unicode PDF matching filter AND neutralizes CSV formula injection (=, +, -, @, \\t, \\r)', async () => {
    const formulaLeads = [
      { desc: '=CMD("calc")', note: '=SUM(A1)' },
      { desc: '+1+1', note: '+cmd' },
      { desc: '-100', note: '-formula' },
      { desc: '@SUM(A1:A2)', note: '@risk' },
      { desc: '\tTAB_ATTACK', note: '\t=2+2' },
      { desc: '\rCR_ATTACK', note: '\r=3+3' }
    ];

    for (const f of formulaLeads) {
      assert.ok(importExportService.sanitizeCsvCell(f.desc).startsWith(`"'`), `Must prefix ' for ${JSON.stringify(f.desc)}`);
      assert.ok(importExportService.sanitizeCsvCell(f.note).startsWith(`"'`), `Must prefix ' for ${JSON.stringify(f.note)}`);
    }

    // Store sanitized transactions directly into DB (so leading \t/\r aren't stripped by trim) to verify end-to-end export
    const catAn = dbHelper.getCategoryByName('Ăn uống', 'expense');
    for (let i = 0; i < formulaLeads.length; i++) {
      dbHelper.createTransaction(user1Id, 'expense', 50_000, '2026-11-15', catAn.id, 'Ăn uống', formulaLeads[i].desc, formulaLeads[i].note);
    }

    const csvRes = await api('/api/export/csv?period=month&month=2026-11', { binary: true });
    assert.equal(csvRes.status, 200);
    assert.deepEqual(csvRes.buffer.slice(0, 3), Buffer.from([0xEF, 0xBB, 0xBF]), 'CSV must start with UTF-8 BOM bytes');
    const csvText = csvRes.buffer.toString('utf8');
    assert.ok(csvText.includes(`"'=CMD(""calc"")"`));
    assert.ok(csvText.includes(`"'+1+1"`));
    assert.ok(csvText.includes(`"'-100"`));
    assert.ok(csvText.includes(`"'@SUM(A1:A2)"`));
    assert.ok(csvText.includes(`"'\tTAB_ATTACK"`));
    assert.ok(csvText.includes(`"'\rCR_ATTACK"`));

    const xlsxRes = await api('/api/export/excel?period=month&month=2026-12&mode=blob', { binary: true });
    assert.equal(xlsxRes.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxRes.buffer);
    assert.equal(wb.worksheets.length, 3);
    const txSheet = wb.getWorksheet('Chi tiết giao dịch');
    assert.ok(txSheet.rowCount >= 3); // header + 2 Dec txs
    const sheetTexts = [];
    txSheet.eachRow(row => sheetTexts.push(row.values.join('|')));
    assert.ok(sheetTexts.some(t => t.includes('Áo khoác') && t.includes('Mua sắm')));

    const pdfRes = await api('/api/export/pdf?period=month&month=2026-12&mode=blob', { binary: true });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.buffer.slice(0, 5).toString('utf8'), '%PDF-');
    assert.ok(pdfRes.buffer.includes(Buffer.from('/FontFile2')) || pdfRes.buffer.includes(Buffer.from('Arial')), 'PDF must embed Unicode TrueType font');
  });

  it('Case 5: preview rejects invalid dates/amounts/descriptions/unknown or mismatched-type categories and commit rejects invalid batches cleanly', async () => {
    const csvMixed = [
      'Ngày,Loại,Danh mục,Mô tả,Số tiền,Ghi chú',
      '2026-09-01,Chi,Ăn uống,Cơm hợp lệ,65000,OK',
      '2026-02-30,Chi,Ăn uống,Ngày sai,-100,Bad date and negative',
      '2026-09-02,Chi,Ăn uống,,50000,Thiếu mô tả',
      '2026-09-03,Chi,Lương,Sai loại danh mục,50000,Expense with Income category',
      '2026-09-04,Chi,DanhMụcLạ,Lạ,0,Zero amount & unknown cat'
    ].join('\n');

    const prev = await api('/api/import/preview', {
      method: 'POST',
      body: { fileName: 'mixed.csv', fileBase64: Buffer.from(csvMixed, 'utf8').toString('base64') }
    });
    assert.equal(prev.status, 200);
    assert.equal(prev.data.totalRows, 5);
    assert.equal(prev.data.validCount, 1);
    assert.equal(prev.data.invalidCount, 4);
    assert.equal(prev.data.rows[0].isValid, true);
    assert.ok(prev.data.rows[1].errors.some(e => e.includes('Ngày không hợp lệ')));
    assert.ok(prev.data.rows[1].errors.some(e => e.includes('Số tiền phải > 0')));
    assert.ok(prev.data.rows[2].errors.some(e => e.includes('Thiếu mô tả')));
    assert.ok(prev.data.rows[3].errors.some(e => e.includes('không tồn tại hoặc không khớp loại')));
    assert.ok(prev.data.rows[4].errors.some(e => e.includes('Số tiền phải > 0')));
    assert.ok(prev.data.rows[4].errors.some(e => e.includes('không tồn tại')));

    // Also test Excel (.xlsx) import parsing
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Giao dịch');
    ws.addRow(['Ngày', 'Loại', 'Danh mục', 'Mô tả', 'Số tiền', 'Ghi chú']);
    ws.addRow(['2026-09-05', 'Thu', 'Thưởng', 'Thưởng Excel', 500000, 'Hợp lệ xlsx']);
    ws.addRow(['2026-09-06', 'Chi', 'Ăn uống', 'Chi âm Excel', -20000, 'Lỗi âm']);
    const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());
    const prevXlsx = await api('/api/import/preview', {
      method: 'POST',
      body: { fileName: 'mixed.xlsx', fileBase64: xlsxBuf.toString('base64') }
    });
    assert.equal(prevXlsx.status, 200);
    assert.equal(prevXlsx.data.validCount, 1);
    assert.equal(prevXlsx.data.invalidCount, 1);

    // Direct commit with an invalid row must fail 400 without writing any row of that batch!
    const countBefore = dbHelper.db.prepare('SELECT COUNT(*) as cnt FROM transactions WHERE user_id = ?').get(user1Id).cnt;
    const badCommit = await api('/api/import/commit', {
      method: 'POST',
      body: {
        rows: [
          { date: '2026-09-01', type: 'expense', categoryName: 'Ăn uống', description: 'Valid Row 1', amount: 50000 },
          { date: '2026-09-02', type: 'expense', categoryName: 'Ăn uống', description: 'Zero Row 2', amount: 0 }
        ]
      }
    });
    assert.equal(badCommit.status, 400);
    assert.equal(dbHelper.db.prepare('SELECT COUNT(*) as cnt FROM transactions WHERE user_id = ?').get(user1Id).cnt, countBefore);
  });

  it('Case 6: committing valid CSV/Excel import saves transactions under req.userId, reconciles budget alerts, and updates Dashboard/Reports balances', async () => {
    // Set monthly budget for 2026-07 = 1,000,000đ before importing 900,000đ expense in 2026-07
    await api('/api/budgets/monthly', {
      method: 'PUT',
      body: { month: '2026-07', totalLimit: 1_000_000 }
    });

    const dashBefore = await api('/api/dashboard/summary?month=2026-07');
    const balBefore = dashBefore.data.currentBalance;

    const commitRes = await api('/api/import/commit', {
      method: 'POST',
      body: {
        rows: [
          { date: '2026-07-10', type: 'income', categoryName: 'Thưởng', description: 'Thưởng nhập CSV', amount: 2_000_000, note: 'T7' },
          { date: '2026-07-12', type: 'expense', categoryName: 'Mua sắm', description: 'Mua đồ nhập Excel', amount: 900_000, note: 'T7' }
        ]
      }
    });
    assert.equal(commitRes.status, 201);
    assert.equal(commitRes.data.importedCount, 2);

    // Budget alert threshold 80 triggered by reconcileBudgetAlerts during commitImport!
    const alerts = dbHelper.db.prepare('SELECT * FROM budget_alerts WHERE user_id = ? AND month = ?').all(user1Id, '2026-07');
    assert.ok(alerts.some(a => a.threshold === 80 && Number(a.usage_percent) === 90));

    // Dashboard & Reports reflect exact +2,000,000 - 900,000 = +1,100,000 net delta
    const dashAfter = await api('/api/dashboard/summary?month=2026-07');
    assert.equal(dashAfter.data.currentBalance, balBefore + 1_100_000);

    const repJuly = await api('/api/reports/overview?period=month&month=2026-07');
    assert.equal(repJuly.data.summary.totalIncome, 2_000_000);
    assert.equal(repJuly.data.summary.totalExpense, 900_000);
    assert.equal(repJuly.data.summary.netCashflow, 1_100_000);
    assert.equal(repJuly.data.summary.savingsRate, 55);
  });
});
