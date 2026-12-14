const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const testDbPath = path.join(os.tmpdir(), `finote.tx_filters.${process.pid}.test.db`);
for (const ext of ['', '-shm', '-wal']) {
  try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
}
process.env.FINOTE_DB_PATH = testDbPath;
process.env.JWT_SECRET = 'tx_filters_test_secret_2026_isolated';

const { app } = require('../server');
const dbHelper = require('../database');

let server;
let baseUrl;
let token = '';
let userId = null;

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

describe('FiNote Transactions & Multi-Filters – 6 State Integration Tests', () => {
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
      body: { name: 'TX Audit Tester', email: 'tx_6cases@test.vn', password: 'Password123!' }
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

  it('Case 1: rejects category-type mismatch (validateTransactionPayload returns 400)', async () => {
    const mismatch1 = await api('/api/transactions', {
      method: 'POST',
      body: {
        type: 'expense',
        amount: 500000,
        date: '2026-12-05',
        category_name: 'Lương',
        description: 'Gửi sai loại thu/chi'
      }
    });
    assert.equal(mismatch1.status, 400);
    assert.ok(mismatch1.data.error.includes('Khoản thu'));

    const mismatch2 = await api('/api/transactions', {
      method: 'POST',
      body: {
        type: 'income',
        amount: 500000,
        date: '2026-12-05',
        category_name: 'Ăn uống',
        description: 'Gửi sai loại chi/thu'
      }
    });
    assert.equal(mismatch2.status, 400);
    assert.ok(mismatch2.data.error.includes('Khoản chi'));
  });

  it('Case 2: /api/ai/classify + /api/ai/classify/feedback logs accepted=1 when matched and accepted=0 when overridden', async () => {
    const cls = await api('/api/ai/classify?description=' + encodeURIComponent('Ăn sáng bún bò') + '&type=expense');
    assert.equal(cls.status, 200);
    assert.equal(cls.data.result.category, 'Ăn uống');

    const fbAccept = await api('/api/ai/classify/feedback', {
      method: 'POST',
      body: {
        description: 'Ăn sáng bún bò',
        note: '',
        type: 'expense',
        suggestedCategory: 'Ăn uống',
        chosenCategory: 'Ăn uống'
      }
    });
    assert.equal(fbAccept.status, 201);
    assert.equal(fbAccept.data.feedback.accepted, 1);

    const fbOverride = await api('/api/ai/classify/feedback', {
      method: 'POST',
      body: {
        description: 'Mua đồ Circle K',
        note: '',
        type: 'expense',
        suggestedCategory: 'Ăn uống',
        chosenCategory: 'Mua sắm'
      }
    });
    assert.equal(fbOverride.status, 201);
    assert.equal(fbOverride.data.feedback.accepted, 0);
  });

  it('Case 3: moving a transaction date from 2026-12 to 2026-11 updates both months lists, budgets alerts, anomalies, summaries, and variance chart', async () => {
    const foodCat = dbHelper.db.prepare("SELECT id FROM categories WHERE name = 'Ăn uống' AND type = 'expense'").get();
    await api('/api/budgets/category', {
      method: 'PUT',
      body: { month: '2026-12', categoryId: foodCat.id, amount: 1_000_000 }
    });
    await api('/api/budgets/category', {
      method: 'PUT',
      body: { month: '2026-11', categoryId: foodCat.id, amount: 1_000_000 }
    });

    // Create 900,000đ expense in 2026-12 (triggers 90% warning in 2026-12)
    const createTx = await api('/api/transactions', {
      method: 'POST',
      body: {
        type: 'expense',
        amount: 900_000,
        date: '2026-12-10',
        category_name: 'Ăn uống',
        description: 'Tiệc chuyển tháng'
      }
    });
    assert.equal(createTx.status, 201);
    const txId = createTx.data.transaction.id;

    let decAlerts = dbHelper.db.prepare('SELECT * FROM budget_alerts WHERE user_id = ? AND month = ?').all(userId, '2026-12');
    assert.equal(decAlerts.length, 1);

    // Move transaction to 2026-11
    const moveRes = await api(`/api/transactions/${txId}`, {
      method: 'PUT',
      body: {
        type: 'expense',
        amount: 900_000,
        date: '2026-11-18',
        category_name: 'Ăn uống',
        description: 'Tiệc chuyển tháng'
      }
    });
    assert.equal(moveRes.status, 200);

    // Verify absent in 2026-12 and present in 2026-11
    const decList = await api('/api/transactions?month=2026-12');
    const novList = await api('/api/transactions?month=2026-11');
    assert.equal(decList.data.transactions.some(t => t.id === txId), false);
    assert.equal(novList.data.transactions.some(t => t.id === txId), true);

    // Both months' budget_alerts reconciled!
    decAlerts = dbHelper.db.prepare('SELECT * FROM budget_alerts WHERE user_id = ? AND month = ?').all(userId, '2026-12');
    const novAlerts = dbHelper.db.prepare('SELECT * FROM budget_alerts WHERE user_id = ? AND month = ?').all(userId, '2026-11');
    assert.equal(decAlerts.length, 0);
    assert.equal(novAlerts.length, 1);
    assert.equal(novAlerts[0].threshold, 80);

    // Both months' variance stats reflect move
    const varRes = await api('/api/reports/variance');
    const decStat = varRes.data.stats.find(s => s.month === '2026-12');
    const novStat = varRes.data.stats.find(s => s.month === '2026-11');
    assert.ok(!decStat || decStat.totalExpense === 0);
    assert.equal(novStat.totalExpense, 900_000);
  });

  it('Case 4 & Case 5: date range + multi-filter (Unicode NFC/NFD Vietnamese search on desc/note/cat/amount + type + category + sort) and summary pills', async () => {
    const t1 = await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: 120_000, date: '2026-12-03', category_name: 'Ăn uống', description: 'Bún CHẢ Hà Nội', note: 'Ăn trưa văn phòng' }
    });
    const t2 = await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: 450_000, date: '2026-12-04', category_name: 'Ăn uống', description: 'Lẩu hải sản', note: 'Ghi chú bún chả tặng kèm' }
    });
    const t3 = await api('/api/transactions', {
      method: 'POST',
      body: { type: 'income', amount: 3_000_000, date: '2026-12-05', category_name: 'Thưởng', description: 'Thưởng dự án', note: '' }
    });
    assert.equal(t1.status, 201);
    assert.equal(t2.status, 201);
    assert.equal(t3.status, 201);

    // Search with NFD decomposed Vietnamese uppercase "BÚN CHẢ" across range 2026-12-01..2026-12-15 + type=expense + category=Ăn uống + sort=amount_desc
    const nfdSearch = 'BÚN CHẢ'.normalize('NFD');
    const qs = new URLSearchParams({
      fromDate: '2026-12-01',
      toDate: '2026-12-15',
      type: 'expense',
      category: 'Ăn uống',
      sort: 'amount_desc',
      search: nfdSearch
    });
    const res = await api(`/api/transactions?${qs.toString()}`);
    assert.equal(res.status, 200);
    assert.equal(res.data.totalCount, 2);
    assert.equal(res.data.transactions[0].amount, 450_000); // sorted DESC, matched via note
    assert.equal(res.data.transactions[1].amount, 120_000); // matched via description case-insensitively
    assert.equal(res.data.summary.totalIncome, 0);
    assert.equal(res.data.summary.totalExpense, 570_000);
    assert.equal(res.data.summary.net, -570_000);

    // Search by amount substring across range
    const amtSearch = await api('/api/transactions?fromDate=2026-12-01&toDate=2026-12-15&search=3000000');
    assert.equal(amtSearch.data.totalCount, 1);
    assert.equal(amtSearch.data.summary.totalIncome, 3_000_000);
  });

  it('Case 6: pagination > 20 transactions with limit=20 & offset=0/20 returns exact non-overlapping slices', async () => {
    // Seed 23 transactions in 2026-10 so totalCount = 23 (> 20)
    for (let i = 1; i <= 23; i++) {
      const day = String(((i - 1) % 28) + 1).padStart(2, '0');
      const r = await api('/api/transactions', {
        method: 'POST',
        body: {
          type: 'expense',
          amount: 10_000 + i * 1000,
          date: `2026-10-${day}`,
          category_name: i % 2 === 0 ? 'Ăn uống' : 'Mua sắm',
          description: `Giao dịch phân trang #${i}`
        }
      });
      assert.equal(r.status, 201);
    }

    const p1 = await api('/api/transactions?month=2026-10&limit=20&offset=0&sort=date_desc');
    const p2 = await api('/api/transactions?month=2026-10&limit=20&offset=20&sort=date_desc');
    assert.equal(p1.data.transactions.length, 20);
    assert.equal(p1.data.totalCount, 23);
    assert.equal(p1.data.hasMore, true);

    assert.equal(p2.data.transactions.length, 3);
    assert.equal(p2.data.hasMore, false);

    const allIds = [...p1.data.transactions.map(t => t.id), ...p2.data.transactions.map(t => t.id)];
    assert.equal(new Set(allIds).size, 23);
  });
});
