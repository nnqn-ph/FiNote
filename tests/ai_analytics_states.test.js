const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const testDbPath = path.join(os.tmpdir(), `finote.ai_analytics.${process.pid}.test.db`);
for (const ext of ['', '-shm', '-wal']) {
  try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
}
process.env.FINOTE_DB_PATH = testDbPath;
process.env.JWT_SECRET = 'ai_analytics_test_secret_2026_isolated';
delete process.env.GEMINI_API_KEY;

const { app } = require('../server');
const dbHelper = require('../database');

let server;
let baseUrl;
let token = '';
let userId = null;

async function api(pathUrl, { method = 'GET', body = null, authToken = token } = {}) {
  const headers = {};
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  if (body !== null) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathUrl}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  return { status: res.status, data };
}

describe('FiNote AI Analytics & Anomalies – 6 State Integration Tests', () => {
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
      authToken: null,
      body: { name: 'AI Analytics Tester', email: 'ai_6cases@test.vn', password: 'Password123!' }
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

  it('Cases 1–4: anomaly lifecycle (auto-detect >= 2x & >= 200k unread, mark read stays in active, dismiss + refresh avoids duplicate, edit/delete cleans stale alerts)', async () => {
    // Baseline: 2 meals of 100,000đ in 2026-12 (mean = 100,000đ) -> no anomaly
    for (const day of ['02', '04']) {
      const r = await api('/api/transactions', {
        method: 'POST',
        body: { type: 'expense', amount: 100_000, date: `2026-12-${day}`, category_name: 'Ăn uống', description: `Cơm trưa ${day}` }
      });
      assert.equal(r.status, 201);
    }

    const beforeAnom = await api('/api/ai/anomalies?month=2026-12&status=active');
    assert.equal(beforeAnom.status, 200);
    assert.equal(beforeAnom.data.alerts.length, 0);
    assert.equal(beforeAnom.data.unreadCount, 0);

    // Case 1: Add spike 200,000đ (= 2x mean & >= 200,000đ) -> auto triggers runAnomalyDetection as unread
    const spikeRes = await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: 200_000, date: '2026-12-06', category_name: 'Ăn uống', description: 'Tiệc nhỏ nhóm' }
    });
    assert.equal(spikeRes.status, 201);
    const spikeTxId = spikeRes.data.transaction.id;

    const afterSpike = await api('/api/ai/anomalies?month=2026-12&status=active&refresh=false');
    assert.equal(afterSpike.status, 200);
    assert.equal(afterSpike.data.alerts.length, 1);
    assert.equal(afterSpike.data.unreadCount, 1);
    const alert = afterSpike.data.alerts[0];
    assert.equal(alert.status, 'unread');
    assert.equal(alert.related_transaction_id, spikeTxId);

    // Case 2: Mark as read -> status='read', unreadCount becomes 0, STILL appears in status='active'
    const readRes = await api(`/api/ai/anomalies/${alert.id}`, {
      method: 'PATCH',
      body: { status: 'read' }
    });
    assert.equal(readRes.status, 200);
    assert.equal(readRes.data.alert.status, 'read');
    assert.equal(readRes.data.unreadCount, 0);

    const activeAfterRead = await api('/api/ai/anomalies?month=2026-12&status=active');
    assert.equal(activeAfterRead.data.alerts.length, 1);
    assert.equal(activeAfterRead.data.alerts[0].status, 'read');
    assert.equal(activeAfterRead.data.unreadCount, 0);

    // Case 3: Dismiss + rescan (refresh=true) -> stays dismissed & hidden from active; no duplicate created
    const disRes = await api(`/api/ai/anomalies/${alert.id}`, {
      method: 'PATCH',
      body: { status: 'dismissed' }
    });
    assert.equal(disRes.status, 200);
    assert.equal(disRes.data.alert.status, 'dismissed');

    const rescanActive = await api('/api/ai/anomalies?month=2026-12&status=active&refresh=true');
    assert.equal(rescanActive.status, 200);
    assert.equal(rescanActive.data.alerts.length, 0);

    const dbRows = dbHelper.db.prepare('SELECT id, status FROM anomaly_alerts WHERE user_id = ? AND fingerprint = ?').all(userId, alert.fingerprint);
    assert.equal(dbRows.length, 1);
    assert.equal(dbRows[0].status, 'dismissed');

    // Reopen for Case 4 testing
    await api(`/api/ai/anomalies/${alert.id}`, { method: 'PATCH', body: { status: 'unread' } });

    // Case 4A: Edit amount down below threshold (95,000đ) -> auto cleans stale alert
    const editRes = await api(`/api/transactions/${spikeTxId}`, {
      method: 'PUT',
      body: { type: 'expense', amount: 95_000, date: '2026-12-06', category_name: 'Ăn uống', description: 'Tiệc nhỏ nhóm' }
    });
    assert.equal(editRes.status, 200);

    const afterEditLower = await api('/api/ai/anomalies?month=2026-12&status=active');
    assert.equal(afterEditLower.data.alerts.length, 0);
    assert.equal(dbHelper.db.prepare('SELECT COUNT(*) as cnt FROM anomaly_alerts WHERE user_id = ?').get(userId).cnt, 0);

    // Case 4B: Recreate 500,000đ outlier then DELETE transaction -> no ghost alerts remain
    const spike2 = await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: 500_000, date: '2026-12-08', category_name: 'Ăn uống', description: 'Buffet tối' }
    });
    assert.equal(spike2.status, 201);
    assert.equal(dbHelper.db.prepare('SELECT COUNT(*) as cnt FROM anomaly_alerts WHERE user_id = ? AND status = ?').get(userId, 'unread').cnt, 1);

    const delRes = await api(`/api/transactions/${spike2.data.transaction.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const afterDelete = await api('/api/ai/anomalies?month=2026-12&status=active&refresh=true');
    assert.equal(afterDelete.data.alerts.length, 0);
  });

  it('Case 5: insufficient history (< 2 and < 3 months) returns clear insufficient/preliminary status and zero NaN values', async () => {
    // User currently has only 2026-12 (0 completed months prior to 2026-12)
    const fcZero = await api('/api/ai/forecast?month=2026-12');
    assert.equal(fcZero.status, 200);
    assert.equal(fcZero.data.forecast.historyMonthsCount, 0);
    assert.equal(fcZero.data.forecast.nextMonthForecast.expense.status, 'insufficient_data');
    assert.equal(fcZero.data.forecast.nextMonthForecast.expense.predictedAmount, null);
    assert.equal(fcZero.data.forecast.nextMonthForecast.expense.modelComparison.length, 0);
    assert.ok(!JSON.stringify(fcZero.data).includes('NaN'));

    // Add 2 completed months (2026-10 and 2026-11) -> preliminary MA only, still cannot run Walk-Forward (< 3 months)
    await api('/api/transactions', {
      method: 'POST',
      body: { type: 'income', amount: 12_000_000, date: '2026-10-05', category_name: 'Lương', description: 'Lương T10' }
    });
    await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: 1_500_000, date: '2026-10-12', category_name: 'Mua sắm', description: 'Mua đồ T10' }
    });
    await api('/api/transactions', {
      method: 'POST',
      body: { type: 'income', amount: 12_000_000, date: '2026-11-05', category_name: 'Lương', description: 'Lương T11' }
    });
    await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: 1_700_000, date: '2026-11-15', category_name: 'Mua sắm', description: 'Mua đồ T11' }
    });

    const fcTwo = await api('/api/ai/forecast?month=2026-12');
    assert.equal(fcTwo.status, 200);
    assert.equal(fcTwo.data.forecast.historyMonthsCount, 2);
    assert.equal(fcTwo.data.forecast.nextMonthForecast.expense.status, 'preliminary');
    assert.equal(fcTwo.data.forecast.nextMonthForecast.expense.modelComparison.length, 0);
    assert.ok(fcTwo.data.forecast.nextMonthForecast.expense.message.includes('>= 3 tháng'));
    assert.ok(Number.isFinite(fcTwo.data.forecast.nextMonthForecast.expense.predictedAmount));
  });

  it('Case 6: switches month <-> quarter KPIs, spending structure & habits cleanly and falls back to local-analytics when LLM key is absent', async () => {
    // 2026-12 currently has 3 meals: 100k + 100k + 95k = 295,000đ expense, 0 income
    const mRes = await api('/api/ai/insights?periodType=month&periodKey=2026-12&useLlm=true');
    assert.equal(mRes.status, 200);
    assert.equal(mRes.data.verifiedMetrics.summary.totalExpense, 295_000);
    assert.equal(mRes.data.verifiedMetrics.summary.totalIncome, 0);
    assert.equal(mRes.data.aiInterpretation.provider, 'local-analytics');
    assert.equal(mRes.data.aiInterpretation.isFallback, true);

    // 2026-Q4 = Oct + Nov + Dec = income 24,000,000, expense 1,500,000 + 1,700,000 + 295,000 = 3,495,000
    const qRes = await api('/api/ai/insights?periodType=quarter&periodKey=2026-Q4&useLlm=false');
    assert.equal(qRes.status, 200);
    assert.equal(qRes.data.verifiedMetrics.period.periodType, 'quarter');
    assert.equal(qRes.data.verifiedMetrics.summary.totalIncome, 24_000_000);
    assert.equal(qRes.data.verifiedMetrics.summary.totalExpense, 3_495_000);
    assert.equal(qRes.data.verifiedMetrics.summary.topExpenseCategory, 'Mua sắm');
    assert.equal(qRes.data.aiInterpretation.provider, 'local-analytics');
    assert.equal(qRes.data.aiInterpretation.isFallback, true);
    assert.ok(qRes.data.verifiedMetrics.spendingHabits.peakSpendDay !== null);
  });
});
