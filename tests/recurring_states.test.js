const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const testDbPath = path.join(os.tmpdir(), `finote.recurring.${process.pid}.test.db`);
for (const ext of ['', '-shm', '-wal']) {
  try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
}
process.env.FINOTE_DB_PATH = testDbPath;
process.env.JWT_SECRET = 'recurring_test_secret_2026_isolated';

const { app } = require('../server');
const dbHelper = require('../database');
const recurringService = require('../services/recurring');

let server;
let baseUrl;
let token = '';
let userId = null;

function todayLocalStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

async function api(pathUrl, { method = 'GET', body = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathUrl}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  return { status: res.status, data };
}

describe('FiNote Recurring Transactions – 6 State & Edge-Case Integration Tests', () => {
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
      body: { name: 'Recurring Tester', email: 'rec_6cases@test.vn', password: 'Password123!' }
    });
    assert.equal(reg.status, 201);
    token = reg.data.token;
    userId = reg.data.user.id;
  });

  after(async () => {
    try { dbHelper.db.close(); } catch {}
    await new Promise((resolve) => server.close(resolve));
    for (const ext of ['', '-shm', '-wal']) {
      try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
    }
  });

  it('Case 1: due active schedule creates linked tx on dashboard & manual process, logs status=success, handles anchor_day 29-31 across daily/weekly/monthly/yearly, and triggers budget + anomaly alerts', async () => {
    const today = todayLocalStr();
    const currentMonth = today.slice(0, 7);

    // Verify anchor_day clamping across all 4 frequencies
    assert.equal(recurringService.computeNextRunDate('2026-01-31', 'daily', 31), '2026-02-01');
    assert.equal(recurringService.computeNextRunDate('2026-01-31', 'weekly', 31), '2026-02-07');
    assert.equal(recurringService.computeNextRunDate('2026-01-31', 'monthly', 31), '2026-02-28');
    assert.equal(recurringService.computeNextRunDate('2026-02-28', 'monthly', 31), '2026-03-31');
    assert.equal(recurringService.computeNextRunDate('2026-03-31', 'monthly', 31), '2026-04-30');
    assert.equal(recurringService.computeNextRunDate('2024-02-29', 'yearly', 29), '2025-02-28');
    assert.equal(recurringService.computeNextRunDate('2024-01-31', 'monthly', 31), '2024-02-29');

    // Seed baseline small meals + budget in currentMonth so the due recurring expense triggers BOTH budget_alerts AND anomaly_alerts
    for (const day of ['01', '02', '03', '04', '05']) {
      const txSeed = await api('/api/transactions', {
        method: 'POST',
        body: { type: 'expense', amount: 50_000, date: `${currentMonth}-${day}`, category_name: 'Ăn uống', description: `Bữa ăn ${day}` }
      });
      assert.equal(txSeed.status, 201);
    }
    const bRes = await api('/api/budgets/monthly', {
      method: 'PUT',
      body: { month: currentMonth, totalLimit: 1_000_000 }
    });
    assert.equal(bRes.status, 200);

    // Insert a due active rule directly with next_run_date = today (without pre-running createRecurring catch-up)
    // so we test Dashboard open trigger directly!
    const catAnUong = dbHelper.getCategoryByName('Ăn uống', 'expense');
    const ruleIns = dbHelper.db.prepare(`
      INSERT INTO recurring_transactions (
        user_id, name, type, amount, category_id, category_name,
        description, note, frequency, anchor_day, start_date, next_run_date, status
      ) VALUES (?, ?, 'expense', 950000, ?, 'Ăn uống', 'Tiệc định kỳ lớn', '', 'monthly', ?, ?, ?, 'active')
    `).run(userId, 'Tiệc định kỳ', catAnUong.id, Number(today.slice(8, 10)), today, today);
    const recId = Number(ruleIns.lastInsertRowid);

    // Open Dashboard -> server calls processDueRecurring(userId)
    const dashRes = await api(`/api/dashboard/summary?month=${currentMonth}`);
    assert.equal(dashRes.status, 200);

    const txs = dbHelper.db.prepare('SELECT * FROM transactions WHERE recurring_id = ?').all(recId);
    assert.equal(txs.length, 1);
    assert.equal(txs[0].amount, 950_000);
    assert.equal(txs[0].date, today);

    const execs = dbHelper.db.prepare('SELECT * FROM recurring_executions WHERE recurring_id = ?').all(recId);
    assert.equal(execs.length, 1);
    assert.equal(execs[0].status, 'success');
    assert.equal(execs[0].transaction_id, txs[0].id);

    const updatedRule = dbHelper.db.prepare('SELECT * FROM recurring_transactions WHERE id = ?').get(recId);
    const expectedNext = recurringService.computeNextRunDate(today, 'monthly', Number(today.slice(8, 10)));
    assert.equal(updatedRule.next_run_date, expectedNext);

    // Budget alert triggered (>= 100%)
    const budgetAlerts = dbHelper.db.prepare('SELECT * FROM budget_alerts WHERE user_id = ? AND month = ?').all(userId, currentMonth);
    assert.ok(budgetAlerts.some(a => a.threshold === 100));

    // Anomaly alert triggered without needing manual AI refresh
    const anomalyAlerts = dbHelper.db.prepare('SELECT * FROM anomaly_alerts WHERE user_id = ? AND related_transaction_id = ?').all(userId, txs[0].id);
    assert.ok(anomalyAlerts.length >= 1, 'Expected anomaly alert created for large recurring expense');
  });

  it('Case 2: re-running processDueRecurring on the same day or colliding scheduled_date never creates duplicates (UNIQUE(recurring_id, scheduled_date))', async () => {
    const createRes = await api('/api/recurring', {
      method: 'POST',
      body: {
        name: 'Thuê nhà tháng',
        type: 'expense',
        amount: 3_000_000,
        categoryName: 'Nhà ở',
        frequency: 'monthly',
        startDate: '2026-10-05',
        asOfDate: '2026-10-05'
      }
    });
    assert.equal(createRes.status, 201);
    const recId = createRes.data.schedule.id;

    // Trigger manual process multiple times on same day
    const r1 = await api('/api/recurring/process', { method: 'POST', body: { asOfDate: '2026-10-05' } });
    const r2 = await api('/api/recurring/process', { method: 'POST', body: { asOfDate: '2026-10-05' } });
    assert.equal(r1.data.generatedCount, 0);
    assert.equal(r2.data.generatedCount, 0);

    // Even if next_run_date were stale at 2026-10-05, existingExec + UNIQUE constraint blocks duplication
    dbHelper.db.prepare("UPDATE recurring_transactions SET next_run_date = '2026-10-05' WHERE id = ?").run(recId);
    const r3 = await api('/api/recurring/process', { method: 'POST', body: { asOfDate: '2026-10-05' } });
    assert.equal(r3.data.generatedCount, 0);

    const execs = dbHelper.db.prepare('SELECT * FROM recurring_executions WHERE recurring_id = ?').all(recId);
    assert.equal(execs.length, 1);

    assert.throws(() => {
      dbHelper.db.prepare(`
        INSERT INTO recurring_executions (recurring_id, user_id, scheduled_date, status, message)
        VALUES (?, ?, '2026-10-05', 'success', 'dup')
      `).run(recId, userId);
    }, /UNIQUE constraint failed/);
  });

  it('Case 3: reaching or passing end_date generates valid final period and transitions next_run_date to NULL without generating after end_date', async () => {
    const createRes = await api('/api/recurring', {
      method: 'POST',
      body: {
        name: 'Khóa học 2 kỳ',
        type: 'expense',
        amount: 500_000,
        categoryName: 'Mua sắm',
        frequency: 'monthly',
        startDate: '2026-08-31',
        endDate: '2026-09-30',
        asOfDate: '2026-12-15'
      }
    });
    assert.equal(createRes.status, 201);
    const recId = createRes.data.schedule.id;

    const hist = await api(`/api/recurring/${recId}/executions`);
    assert.equal(hist.status, 200);
    assert.deepEqual(hist.data.executions.map(e => e.scheduled_date).sort(), ['2026-08-31', '2026-09-30']);
    assert.equal(hist.data.schedule.next_run_date, null);

    const later = await api('/api/recurring/process', { method: 'POST', body: { asOfDate: '2027-01-15' } });
    const generatedForEndedRule = (later.data.generated || []).filter(g => g.recurringId === recId);
    assert.equal(generatedForEndedRule.length, 0);
    const histAfterLater = await api(`/api/recurring/${recId}/executions`);
    assert.equal(histAfterLater.data.executions.length, 2);
  });

  it('Case 4: paused schedule creates 0 transactions even after next_run_date becomes overdue and Dashboard or processDueRecurring runs', async () => {
    const createRes = await api('/api/recurring', {
      method: 'POST',
      body: {
        name: 'Tập Gym',
        type: 'expense',
        amount: 400_000,
        categoryName: 'Giải trí',
        frequency: 'monthly',
        startDate: '2099-01-10',
        asOfDate: '2026-10-01'
      }
    });
    assert.equal(createRes.status, 201);
    const recId = createRes.data.schedule.id;

    // Pause before due date, then adjust next_run_date to an already overdue date (e.g. today - 1 day)
    await api(`/api/recurring/${recId}/status`, { method: 'PATCH', body: { status: 'paused' } });
    const yest = new Date(Date.now() - 86400000);
    const overdueDate = `${yest.getFullYear()}-${String(yest.getMonth() + 1).padStart(2, '0')}-${String(yest.getDate()).padStart(2, '0')}`;
    dbHelper.db.prepare('UPDATE recurring_transactions SET start_date = ?, next_run_date = ? WHERE id = ?').run(overdueDate, overdueDate, recId);

    // Dashboard catch-up + manual process must generate 0 tx for paused rule
    await api('/api/dashboard/summary');
    const procRes = await api('/api/recurring/process', { method: 'POST', body: { asOfDate: '2026-12-31' } });
    assert.equal(procRes.data.generatedCount, 0);

    const txs = dbHelper.db.prepare('SELECT * FROM transactions WHERE recurring_id = ?').all(recId);
    assert.equal(txs.length, 0);
  });

  it('Case 5: resuming paused schedule after multiple overdue periods skips missed periods without bulk backfill and sets valid future next_run_date', async () => {
    const createRes = await api('/api/recurring', {
      method: 'POST',
      body: {
        name: 'Lương cố định',
        type: 'income',
        amount: 15_000_000,
        categoryName: 'Lương',
        frequency: 'monthly',
        startDate: '2026-08-05',
        asOfDate: '2026-08-05'
      }
    });
    assert.equal(createRes.status, 201);
    const recId = createRes.data.schedule.id;
    assert.equal(createRes.data.schedule.next_run_date, '2026-09-05');

    // Pause in August; time advances across Sept 5, Oct 5, Nov 5, Dec 5 -> resume on 2026-12-14
    await api(`/api/recurring/${recId}/status`, { method: 'PATCH', body: { status: 'paused' } });

    const resumed = await api(`/api/recurring/${recId}/status`, {
      method: 'PATCH',
      body: { status: 'active', asOfDate: '2026-12-14' }
    });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.data.schedule.status, 'active');
    assert.equal(resumed.data.schedule.next_run_date, '2027-01-05');

    // Only the original 2026-08-05 transaction exists (Sept/Oct/Nov/Dec MUST NOT be backfilled)
    const execs = dbHelper.db.prepare('SELECT scheduled_date FROM recurring_executions WHERE recurring_id = ? ORDER BY scheduled_date').all(recId);
    assert.deepEqual(execs.map(e => e.scheduled_date), ['2026-08-05']);
  });

  it('Case 6: editing amount/category only affects future executions without mutating past transactions, and deleting schedule preserves past transactions via ON DELETE SET NULL', async () => {
    const createRes = await api('/api/recurring', {
      method: 'POST',
      body: {
        name: 'Streaming Subscription',
        type: 'expense',
        amount: 100_000,
        categoryName: 'Giải trí',
        frequency: 'monthly',
        startDate: '2026-09-10',
        asOfDate: '2026-09-10'
      }
    });
    assert.equal(createRes.status, 201);
    const recId = createRes.data.schedule.id;

    const pastTxBeforeEdit = dbHelper.db.prepare('SELECT * FROM transactions WHERE recurring_id = ?').get(recId);
    assert.equal(pastTxBeforeEdit.amount, 100_000);
    assert.equal(pastTxBeforeEdit.category_name, 'Giải trí');

    // Edit amount & category for future runs
    const editRes = await api(`/api/recurring/${recId}`, {
      method: 'PUT',
      body: {
        name: 'Streaming Pro',
        type: 'expense',
        amount: 250_000,
        categoryName: 'Hóa đơn',
        frequency: 'monthly',
        startDate: '2026-09-10'
      }
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.schedule.next_run_date, '2026-10-10');

    // Past transaction remains completely unchanged
    const pastTxAfterEdit = dbHelper.db.prepare('SELECT * FROM transactions WHERE id = ?').get(pastTxBeforeEdit.id);
    assert.equal(pastTxAfterEdit.amount, 100_000);
    assert.equal(pastTxAfterEdit.category_name, 'Giải trí');

    // Trigger next period (2026-10-10) -> new tx picks up edited 250,000 & Hóa đơn
    const procNext = await api('/api/recurring/process', { method: 'POST', body: { asOfDate: '2026-10-10' } });
    assert.equal(procNext.data.generatedCount, 1);

    const allTxsBeforeDel = dbHelper.db.prepare('SELECT id, amount, category_name, recurring_id FROM transactions WHERE recurring_id = ? ORDER BY date').all(recId);
    assert.equal(allTxsBeforeDel.length, 2);
    assert.equal(allTxsBeforeDel[0].amount, 100_000);
    assert.equal(allTxsBeforeDel[1].amount, 250_000);
    assert.equal(allTxsBeforeDel[1].category_name, 'Hóa đơn');

    // Delete schedule -> transactions MUST remain intact with recurring_id = NULL
    const delRes = await api(`/api/recurring/${recId}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);

    const preservedTx1 = dbHelper.db.prepare('SELECT id, amount, category_name, recurring_id FROM transactions WHERE id = ?').get(allTxsBeforeDel[0].id);
    const preservedTx2 = dbHelper.db.prepare('SELECT id, amount, category_name, recurring_id FROM transactions WHERE id = ?').get(allTxsBeforeDel[1].id);
    assert.ok(preservedTx1 && preservedTx2);
    assert.equal(preservedTx1.recurring_id, null);
    assert.equal(preservedTx2.recurring_id, null);
    assert.equal(preservedTx1.amount, 100_000);
    assert.equal(preservedTx2.amount, 250_000);

    const leftoverExecs = dbHelper.db.prepare('SELECT * FROM recurring_executions WHERE recurring_id = ?').all(recId);
    assert.equal(leftoverExecs.length, 0);
  });
});
