const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const ExcelJS = require('exceljs');

const testDbPath = path.join(__dirname, '..', 'finote.stage2.test.db');
for (const ext of ['', '-shm', '-wal']) {
  if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext);
}
process.env.FINOTE_DB_PATH = testDbPath;
process.env.JWT_SECRET = 'stage2_test_jwt_secret_for_finote_verification_2026_secure';

const { app } = require('../server');
const dbHelper = require('../database');

let server;
let baseUrl;
let token = '';

async function api(pathUrl, { method = 'GET', auth = true, body = null } = {}) {
  const headers = {};
  if (auth && token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathUrl}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });

  const ct = res.headers.get('content-type') || '';
  let data;
  if (ct.includes('application/json')) data = await res.json();
  else if (ct.includes('spreadsheetml') || ct.includes('application/pdf')) data = Buffer.from(await res.arrayBuffer());
  else data = await res.text();

  return { status: res.status, data, headers: res.headers };
}

describe('FiNote Stage 2 Full-Stack Integration Tests', () => {
  before(async () => {
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    const reg = await api('/api/auth/register', {
      method: 'POST',
      auth: false,
      body: { name: 'Stage 2 Tester', email: 'stage2@test.vn', password: 'password123' }
    });
    assert.equal(reg.status, 201);
    token = reg.data.token;
  });

  after(async () => {
    if (server) await new Promise(res => server.close(res));
    try { dbHelper.db.close(); } catch {}
    for (const ext of ['', '-shm', '-wal']) {
      if (fs.existsSync(testDbPath + ext)) {
        try { fs.unlinkSync(testDbPath + ext); } catch {}
      }
    }
  });

  it('1. Budgets: creates monthly & category budgets, checks 80%/100% alerts, recalculates on edit/delete, copies previous month', async () => {
    const catsRes = await api('/api/categories');
    const foodCat = catsRes.data.categories.find(c => c.name === 'Ăn uống');
    const salaryCat = catsRes.data.categories.find(c => c.name === 'Lương');
    assert.ok(foodCat && salaryCat);

    // Reject budget on income category
    const badCatBudget = await api('/api/budgets/category', {
      method: 'PUT',
      body: { month: '2026-10', categoryId: salaryCat.id, amount: 1000000 }
    });
    assert.equal(badCatBudget.status, 400);

    // Set monthly budget & category budget for 2026-10
    const setM = await api('/api/budgets/monthly', {
      method: 'PUT',
      body: { month: '2026-10', totalLimit: 5000000 }
    });
    assert.equal(setM.status, 200);

    const setC = await api('/api/budgets/category', {
      method: 'PUT',
      body: { month: '2026-10', categoryId: foodCat.id, amount: 1000000 }
    });
    assert.equal(setC.status, 200);
    assert.equal(setC.data.alerts.length, 0);

    // Add Income transaction -> must NOT count toward expense budget
    await api('/api/transactions', {
      method: 'POST',
      body: { type: 'income', amount: 10000000, date: '2026-10-01', category_name: 'Lương', description: 'Lương T10' }
    });

    // Add Expense 800,000 (80% of 1,000,000) -> triggers 80% warning alert
    const tx1 = await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: 800000, date: '2026-10-05', category_name: 'Ăn uống', description: 'Ăn uống tuần 1' }
    });
    assert.equal(tx1.status, 201);

    let bud = await api('/api/budgets?month=2026-10');
    const foodRow1 = bud.data.categories.find(c => c.categoryId === foodCat.id);
    assert.equal(foodRow1.percent, 80);
    assert.equal(foodRow1.status, 'warning');
    assert.equal(bud.data.alerts.filter(a => a.category_id === foodCat.id).length, 1);
    assert.equal(bud.data.alerts.find(a => a.category_id === foodCat.id).threshold, 80);

    // Add Expense 300,000 -> total 1,100,000 (110%) -> upgrades alert to 100% (no duplicate)
    const tx2 = await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: 300000, date: '2026-10-06', category_name: 'Ăn uống', description: 'Liên hoan' }
    });
    assert.equal(tx2.status, 201);

    bud = await api('/api/budgets?month=2026-10');
    const foodRow2 = bud.data.categories.find(c => c.categoryId === foodCat.id);
    assert.equal(foodRow2.percent, 110);
    assert.equal(foodRow2.status, 'exceeded');
    assert.equal(bud.data.alerts.filter(a => a.category_id === foodCat.id).length, 1);
    assert.equal(bud.data.alerts.find(a => a.category_id === foodCat.id).threshold, 100);

    // Delete both expenses -> alerts clear & status returns to safe (0%)
    await api(`/api/transactions/${tx2.data.transaction.id}`, { method: 'DELETE' });
    await api(`/api/transactions/${tx1.data.transaction.id}`, { method: 'DELETE' });
    bud = await api('/api/budgets?month=2026-10');
    assert.equal(bud.data.alerts.filter(a => a.category_id === foodCat.id).length, 0);
    assert.equal(bud.data.categories.find(c => c.categoryId === foodCat.id).status, 'safe');

    // Copy budget to 2026-11
    const copied = await api('/api/budgets/copy', {
      method: 'POST',
      body: { month: '2026-11' }
    });
    assert.equal(copied.status, 200);
    assert.equal(copied.data.monthlyBudget.limitAmount, 5000000);
    assert.equal(copied.data.categories.length, 1);
  });

  it('2. Savings Goals: separates internal vs linked expense contributions with zero double-subtraction on Available Balance', async () => {
    // User currently has 10,000,000 income from Test 1 => currentBalance = 10,000,000
    const gRes = await api('/api/goals', {
      method: 'POST',
      body: {
        name: 'Mua Laptop',
        description: 'Laptop học tập',
        targetAmount: 5000000,
        initialSavedAmount: 0,
        startDate: '2026-10-01',
        targetDate: '2026-12-31',
        icon: '💻'
      }
    });
    assert.equal(gRes.status, 201);
    const goalId = gRes.data.goal.id;

    // Contribution A: Internal allocation 2,000,000 (linkAsExpense = false)
    const c1 = await api(`/api/goals/${goalId}/contributions`, {
      method: 'POST',
      body: { amount: 2000000, date: '2026-10-10', note: 'Trích lương', linkAsExpense: false }
    });
    assert.equal(c1.status, 201);
    assert.equal(c1.data.contribution.linked_transaction_id, null);
    assert.equal(c1.data.balance.currentBalance, 10000000);
    assert.equal(c1.data.balance.internalAllocatedSavings, 2000000);
    assert.equal(c1.data.balance.totalGoalSaved, 2000000);
    assert.equal(c1.data.balance.availableBalance, 8000000);

    // Contribution B: Linked expense 3,000,000 (linkAsExpense = true)
    // Total saved reaches 5,000,000 => goal auto-completes!
    // currentBalance drops to 7,000,000; availableBalance MUST be 7,000,000 - 2,000,000 = 5,000,000 (NO double-subtraction!)
    const c2 = await api(`/api/goals/${goalId}/contributions`, {
      method: 'POST',
      body: { amount: 3000000, date: '2026-10-12', note: 'Chuyển quỹ ngân hàng', linkAsExpense: true }
    });
    assert.equal(c2.status, 201);
    assert.ok(c2.data.contribution.linked_transaction_id > 0);
    assert.equal(c2.data.justCompleted, true);
    assert.equal(c2.data.goal.status, 'completed');
    assert.equal(c2.data.balance.currentBalance, 7000000);
    assert.equal(c2.data.balance.internalAllocatedSavings, 2000000);
    assert.equal(c2.data.balance.linkedExpenseSavings, 3000000);
    assert.equal(c2.data.balance.totalGoalSaved, 5000000);
    assert.equal(c2.data.balance.availableBalance, 5000000);

    // Delete Contribution B -> linked expense transaction is also deleted, restoring balance & reverting goal status to active
    const delC2 = await api(`/api/goals/contributions/${c2.data.contribution.id}`, { method: 'DELETE' });
    assert.equal(delC2.status, 200);
    assert.equal(delC2.data.goal.status, 'active');
    assert.equal(delC2.data.goal.saved_amount, 2000000);
    assert.equal(delC2.data.balance.currentBalance, 10000000);
    assert.equal(delC2.data.balance.availableBalance, 8000000);

    // Pause the goal, then add another contribution -> automatically resumes to 'active'
    const pauseRes = await api(`/api/goals/${goalId}`, {
      method: 'PUT',
      body: { status: 'paused' }
    });
    assert.equal(pauseRes.status, 200);
    assert.equal(pauseRes.data.goal.status, 'paused');

    const cResume = await api(`/api/goals/${goalId}/contributions`, {
      method: 'POST',
      body: { amount: 500000, date: '2026-10-15', note: 'Tiếp tục tích lũy', linkAsExpense: false }
    });
    assert.equal(cResume.status, 201);
    assert.equal(cResume.data.resumedFromPaused, true);
    assert.equal(cResume.data.goal.status, 'active');
    assert.equal(cResume.data.goal.saved_amount, 2500000);
  });

  it('3. Recurring Transactions: handles end-of-month clamping, end_date stop, pause/resume, and prevents duplicate generation', async () => {
    // Create monthly schedule starting 2026-01-31 with end_date 2026-03-31, running asOf 2026-04-15
    const rec = await api('/api/recurring', {
      method: 'POST',
      body: {
        name: 'Tiền Internet',
        type: 'expense',
        amount: 200000,
        categoryName: 'Hóa đơn',
        frequency: 'monthly',
        startDate: '2026-01-31',
        endDate: '2026-03-31',
        asOfDate: '2026-04-15'
      }
    });
    assert.equal(rec.status, 201);
    const recId = rec.data.schedule.id;

    // Should have created exact 3 executions: 2026-01-31, 2026-02-28 (clamped!), 2026-03-31 (restored!), and stopped at endDate
    const hist = await api(`/api/recurring/${recId}/executions`);
    assert.equal(hist.status, 200);
    assert.equal(hist.data.executions.length, 3);
    const dates = hist.data.executions.map(e => e.scheduled_date).sort();
    assert.deepEqual(dates, ['2026-01-31', '2026-02-28', '2026-03-31']);
    assert.equal(hist.data.schedule.next_run_date, null);

    // Re-running process must NOT generate duplicates
    const rerun = await api('/api/recurring/process', {
      method: 'POST',
      body: { asOfDate: '2026-04-15' }
    });
    assert.equal(rerun.status, 200);
    assert.equal(rerun.data.generatedCount, 0);

    // Pause / Resume test on a daily schedule
    const daily = await api('/api/recurring', {
      method: 'POST',
      body: {
        name: 'Tiết kiệm cà phê',
        type: 'expense',
        amount: 30000,
        categoryName: 'Ăn uống',
        frequency: 'daily',
        startDate: '2026-10-20',
        asOfDate: '2026-10-20'
      }
    });
    const dId = daily.data.schedule.id;
    await api(`/api/recurring/${dId}/status`, { method: 'PATCH', body: { status: 'paused' } });
    const procWhilePaused = await api('/api/recurring/process', { method: 'POST', body: { asOfDate: '2026-10-22' } });
    assert.equal(procWhilePaused.data.generatedCount, 0);

    const resumed = await api(`/api/recurring/${dId}/status`, {
      method: 'PATCH',
      body: { status: 'active', asOfDate: '2026-10-22' }
    });
    assert.equal(resumed.status, 200);
    const dailyHist = await api(`/api/recurring/${dId}/executions`);
    assert.deepEqual(dailyHist.data.executions.map(e => e.scheduled_date).sort(), ['2026-10-20', '2026-10-22']);
  });

  it('4. Reports Overview: computes period totals, savings rate, category Donut breakdown, and insights from real data', async () => {
    const rep = await api('/api/reports/overview?period=month&month=2026-10');
    assert.equal(rep.status, 200);
    assert.equal(rep.data.summary.totalIncome, 10000000);
    assert.equal(rep.data.summary.totalExpense, 60000); // 2 * 30,000 daily recurring in 2026-10 (skipped paused day)
    assert.ok(rep.data.summary.savingsRate > 90);
    assert.equal(rep.data.categoryBreakdown.length, 1);
    assert.equal(rep.data.categoryBreakdown[0].categoryName, 'Ăn uống');
    assert.ok(rep.data.insights.length >= 2);
  });

  it('5. Export (CSV, Excel .xlsx, Unicode PDF) & Import (Preview + Duplicate Detection + Transactional Commit)', async () => {
    // Export Excel
    const xlsxRes = await api('/api/export/excel?period=year&year=2026');
    assert.equal(xlsxRes.status, 200);
    assert.ok(Buffer.isBuffer(xlsxRes.data));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxRes.data);
    assert.equal(wb.worksheets.length, 3);

    // Export PDF with embedded Unicode font
    const pdfRes = await api('/api/export/pdf?period=year&year=2026');
    assert.equal(pdfRes.status, 200);
    assert.ok(Buffer.isBuffer(pdfRes.data));
    assert.equal(pdfRes.data.slice(0, 5).toString('utf8'), '%PDF-');

    // Import Preview with 1 valid, 1 invalid, 1 duplicate (matches 2026-10-01 Lương 10,000,000 'Lương T10')
    const csvContent = [
      'Ngày,Loại,Danh mục,Mô tả,Số tiền,Ghi chú',
      '2026-10-01,Thu,Lương,Lương T10,10000000,Trùng với DB',
      '2026-10-15,Chi,Mua sắm,Mua sách Node.js,180000,Hợp lệ',
      '2026-02-30,Chi,Ăn uống,Ngày sai,-5000,Không hợp lệ'
    ].join('\n');

    const prev = await api('/api/import/preview', {
      method: 'POST',
      body: {
        fileName: 'import_test.csv',
        fileBase64: Buffer.from(csvContent, 'utf8').toString('base64')
      }
    });
    assert.equal(prev.status, 200);
    assert.equal(prev.data.totalRows, 3);
    assert.equal(prev.data.validCount, 2);
    assert.equal(prev.data.invalidCount, 1);
    assert.equal(prev.data.duplicateCount, 1);
    assert.equal(prev.data.rows[0].isDuplicate, true);
    assert.equal(prev.data.rows[0].selected, false);
    assert.equal(prev.data.rows[1].isValid, true);
    assert.equal(prev.data.rows[1].selected, true);
    assert.equal(prev.data.rows[2].isValid, false);

    // Commit rejected if invalid row passed (atomicity check)
    const badCommit = await api('/api/import/commit', {
      method: 'POST',
      body: { rows: [prev.data.rows[1], prev.data.rows[2]] }
    });
    assert.equal(badCommit.status, 400);

    // Commit valid non-duplicate row
    const goodCommit = await api('/api/import/commit', {
      method: 'POST',
      body: { rows: [prev.data.rows[1]] }
    });
    assert.equal(goodCommit.status, 201);
    assert.equal(goodCommit.data.importedCount, 1);
  });
});
