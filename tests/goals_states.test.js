const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const testDbPath = path.join(os.tmpdir(), `finote.goals_states.${process.pid}.test.db`);
for (const ext of ['', '-shm', '-wal']) {
  try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
}
process.env.FINOTE_DB_PATH = testDbPath;
process.env.JWT_SECRET = 'goals_states_test_secret_2026_isolated';

const { app } = require('../server');
const dbHelper = require('../database');

let server;
let baseUrl;
let token = '';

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

describe('FiNote Savings Goals – 10 State Transition & Balance Integration Tests', () => {
  const baseMonth = '2026-12';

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
      body: { name: 'Goals Audit Tester', email: 'goals_10cases@test.vn', password: 'Password123!' }
    });
    assert.equal(reg.status, 201);
    token = reg.data.token;

    // Seed 20,000,000đ monthly income so balance math has clean positive baseline
    const inc = await api('/api/transactions', {
      method: 'POST',
      body: {
        type: 'income',
        amount: 20_000_000,
        date: `${baseMonth}-01`,
        category_name: 'Lương',
        description: 'Thu nhập khởi tạo test mục tiêu'
      }
    });
    assert.equal(inc.status, 201);
  });

  after(async () => {
    try { dbHelper.db.close(); } catch {}
    await new Promise((resolve) => server.close(resolve));
    for (const ext of ['', '-shm', '-wal']) {
      try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
    }
  });

  it('Case 1 & Case 9: active + internal contribution < remaining stays active, updates progress %, available decreases only, no expense created', async () => {
    const createRes = await api('/api/goals', {
      method: 'POST',
      body: { name: 'Laptop Audit', targetAmount: 10_000_000, startDate: `${baseMonth}-02` }
    });
    assert.equal(createRes.status, 201);
    const goalId = createRes.data.goal.id;

    const contribRes = await api(`/api/goals/${goalId}/contributions`, {
      method: 'POST',
      body: { amount: 2_500_000, date: `${baseMonth}-05`, note: 'Đóng góp nội bộ 1', linkAsExpense: false }
    });
    assert.equal(contribRes.status, 201);
    assert.equal(contribRes.data.goal.status, 'active');
    assert.equal(contribRes.data.goal.saved_amount, 2_500_000);
    assert.equal(contribRes.data.goal.progressPercent, 25);
    assert.equal(contribRes.data.contribution.linked_transaction_id, null);

    // Balance check: currentBalance stays 20M, availableBalance drops to 17.5M, monthExpense stays 0
    assert.equal(contribRes.data.balance.currentBalance, 20_000_000);
    assert.equal(contribRes.data.balance.availableBalance, 17_500_000);
    const sumRes = await api(`/api/dashboard/summary?month=${baseMonth}`);
    assert.equal(sumRes.data.monthExpense, 0);
  });

  it('Case 2: active + contribution >= remaining auto-transitions to completed with completed_at', async () => {
    const gRes = await api('/api/goals', {
      method: 'POST',
      body: { name: 'Xe đạp Audit', targetAmount: 3_000_000, initialSavedAmount: 1_000_000, startDate: `${baseMonth}-02` }
    });
    const goalId = gRes.data.goal.id;

    const cRes = await api(`/api/goals/${goalId}/contributions`, {
      method: 'POST',
      body: { amount: 2_000_000, date: `${baseMonth}-06`, linkAsExpense: false }
    });
    assert.equal(cRes.status, 201);
    assert.equal(cRes.data.justCompleted, true);
    assert.equal(cRes.data.goal.status, 'completed');
    assert.ok(cRes.data.goal.completed_at);
    assert.equal(cRes.data.goal.saved_amount, 3_000_000);
    assert.equal(cRes.data.goal.progressPercent, 100);
  });

  it('Case 3 & Case 5: paused + edit info keeps paused; paused + contribution < remaining auto-resumes to active', async () => {
    const gRes = await api('/api/goals', {
      method: 'POST',
      body: { name: 'Khóa học Audit', targetAmount: 5_000_000, startDate: `${baseMonth}-03` }
    });
    const goalId = gRes.data.goal.id;

    // Pause goal
    const pauseRes = await api(`/api/goals/${goalId}`, {
      method: 'PUT',
      body: { status: 'paused' }
    });
    assert.equal(pauseRes.status, 200);
    assert.equal(pauseRes.data.goal.status, 'paused');

    // Case 5: Edit name, description & targetDate without contributing -> MUST stay paused
    const editInfoRes = await api(`/api/goals/${goalId}`, {
      method: 'PUT',
      body: {
        name: 'Khóa học Fullstack',
        description: 'Cập nhật mô tả khi đang tạm dừng',
        targetDate: '2027-06-01',
        status: 'paused'
      }
    });
    assert.equal(editInfoRes.status, 200);
    assert.equal(editInfoRes.data.goal.name, 'Khóa học Fullstack');
    assert.equal(editInfoRes.data.goal.status, 'paused');

    // Case 3: Add contribution < remaining while paused -> auto-resumes to active
    const resumeContrib = await api(`/api/goals/${goalId}/contributions`, {
      method: 'POST',
      body: { amount: 1_500_000, date: `${baseMonth}-07`, linkAsExpense: false }
    });
    assert.equal(resumeContrib.status, 201);
    assert.equal(resumeContrib.data.resumedFromPaused, true);
    assert.equal(resumeContrib.data.goal.status, 'active');
    assert.equal(resumeContrib.data.goal.saved_amount, 1_500_000);
  });

  it('Case 4: paused + contribution >= remaining transitions directly to completed (not stopping at active)', async () => {
    const gRes = await api('/api/goals', {
      method: 'POST',
      body: { name: 'Tai nghe Audit', targetAmount: 2_000_000, initialSavedAmount: 500_000, startDate: `${baseMonth}-03` }
    });
    const goalId = gRes.data.goal.id;

    await api(`/api/goals/${goalId}`, { method: 'PUT', body: { status: 'paused' } });

    const finishRes = await api(`/api/goals/${goalId}/contributions`, {
      method: 'POST',
      body: { amount: 1_500_000, date: `${baseMonth}-08`, linkAsExpense: false }
    });
    assert.equal(finishRes.status, 201);
    assert.equal(finishRes.data.justCompleted, true);
    assert.equal(finishRes.data.resumedFromPaused, false);
    assert.equal(finishRes.data.goal.status, 'completed');
    assert.ok(finishRes.data.goal.completed_at);
  });

  it('Case 6 & Case 7: completed goal blocks new contributions; increasing target_amount > saved_amount reopens to active', async () => {
    const gRes = await api('/api/goals', {
      method: 'POST',
      body: { name: 'Quỹ dự phòng Audit', targetAmount: 1_000_000, initialSavedAmount: 1_000_000, startDate: `${baseMonth}-04` }
    });
    const goalId = gRes.data.goal.id;
    assert.equal(gRes.data.goal.status, 'completed');

    // Case 7: Reject contribution on completed goal
    const blockedRes = await api(`/api/goals/${goalId}/contributions`, {
      method: 'POST',
      body: { amount: 200_000, date: `${baseMonth}-09`, linkAsExpense: false }
    });
    assert.equal(blockedRes.status, 400);
    assert.ok(blockedRes.data.error.includes('hoàn thành'));

    // Case 6: Edit target_amount > saved_amount (even when status field stays 'completed' from modal) -> auto-reverts to active
    const reopenRes = await api(`/api/goals/${goalId}`, {
      method: 'PUT',
      body: { targetAmount: 2_500_000, status: 'completed' }
    });
    assert.equal(reopenRes.status, 200);
    assert.equal(reopenRes.data.reopenedFromCompleted, true);
    assert.equal(reopenRes.data.goal.status, 'active');
    assert.equal(reopenRes.data.goal.completed_at, null);
    assert.equal(reopenRes.data.goal.progressPercent, 40);
  });

  it('Case 8: active/paused + cancel transitions to cancelled and frees internal allocation back to availableBalance', async () => {
    const beforeCancel = await api('/api/goals');
    const prevAvail = beforeCancel.data.balance.availableBalance;
    const prevSaved = beforeCancel.data.balance.totalGoalSaved;

    const gRes = await api('/api/goals', {
      method: 'POST',
      body: { name: 'Quỹ hủy thử', targetAmount: 3_000_000, initialSavedAmount: 1_000_000, startDate: `${baseMonth}-05` }
    });
    const goalId = gRes.data.goal.id;
    assert.equal(gRes.data.balance.availableBalance, prevAvail - 1_000_000);

    // Pause first, then cancel
    await api(`/api/goals/${goalId}`, { method: 'PUT', body: { status: 'paused' } });
    const cancelRes = await api(`/api/goals/${goalId}`, { method: 'PUT', body: { status: 'cancelled' } });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.goal.status, 'cancelled');
    assert.equal(cancelRes.data.balance.availableBalance, prevAvail);
    assert.equal(cancelRes.data.balance.totalGoalSaved, prevSaved);
  });

  it('Case 10: linked expense contribution (category Tiết kiệm) decreases both currentBalance & availableBalance once and increases monthExpense', async () => {
    const beforeSum = await api(`/api/dashboard/summary?month=${baseMonth}`);
    const gRes = await api('/api/goals', {
      method: 'POST',
      body: { name: 'Quỹ ghi chi thật', targetAmount: 5_000_000, startDate: `${baseMonth}-05` }
    });
    const goalId = gRes.data.goal.id;

    const linkedRes = await api(`/api/goals/${goalId}/contributions`, {
      method: 'POST',
      body: {
        amount: 1_200_000,
        date: `${baseMonth}-10`,
        note: 'Gửi tiết kiệm ngân hàng',
        linkAsExpense: true,
        categoryName: 'Tiết kiệm'
      }
    });
    assert.equal(linkedRes.status, 201);
    assert.ok(linkedRes.data.contribution.linked_transaction_id > 0);
    assert.equal(linkedRes.data.balance.currentBalance, beforeSum.data.currentBalance - 1_200_000);
    assert.equal(linkedRes.data.balance.availableBalance, beforeSum.data.availableBalance - 1_200_000);

    const afterSum = await api(`/api/dashboard/summary?month=${baseMonth}`);
    assert.equal(afterSum.data.monthExpense, beforeSum.data.monthExpense + 1_200_000);

    // Verify linked transaction uses category 'Tiết kiệm'
    const txRes = await api(`/api/transactions/${linkedRes.data.contribution.linked_transaction_id}`);
    assert.equal(txRes.status, 200);
    assert.equal(txRes.data.transaction.category_name, 'Tiết kiệm');
    assert.equal(txRes.data.transaction.type, 'expense');
  });
});
