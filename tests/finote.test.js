const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

// Isolate test database completely from production finote.db
const testDbPath = path.join(__dirname, '..', `finote.test.db`);
for (const ext of ['', '-shm', '-wal']) {
  if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext);
}
process.env.FINOTE_DB_PATH = testDbPath;
process.env.JWT_SECRET = 'test_jwt_secret_for_finote_stage1_verification_2026_secure';

const { app } = require('../server');
const dbHelper = require('../database');

let server;
let baseUrl;

async function api(pathUrl, { method = 'GET', token = null, body = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathUrl}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();
  return { status: res.status, data, headers: res.headers };
}

describe('FiNote Stage 1 Full-Stack Integration Tests', () => {
  before(async () => {
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    try { dbHelper.db.close(); } catch {}
    for (const ext of ['', '-shm', '-wal']) {
      if (fs.existsSync(testDbPath + ext)) {
        try { fs.unlinkSync(testDbPath + ext); } catch {}
      }
    }
  });

  let userAToken = '';
  let userBToken = '';
  let createdTxId = null;

  it('1. Auth & Security: rejects unauthenticated and tampered tokens', async () => {
    const r1 = await api('/api/transactions');
    assert.equal(r1.status, 401);

    const r2 = await api('/api/dashboard/summary', { token: 'invalid.jwt.token' });
    assert.equal(r2.status, 401);

    const r3 = await api('/api/categories');
    assert.equal(r3.status, 401);
  });

  it('2. Auth: registers new users, prevents duplicate email, and logs in', async () => {
    const regA = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'User A', email: 'usera@test.vn', phone: '0911223344', password: 'password123' }
    });
    assert.equal(regA.status, 201);
    assert.ok(regA.data.token);
    assert.equal(regA.data.user.password_hash, undefined);
    userAToken = regA.data.token;

    const dup = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'Dup A', email: 'usera@test.vn', password: 'password123' }
    });
    assert.equal(dup.status, 400);

    const regB = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'User B', email: 'userb@test.vn', password: 'password123' }
    });
    assert.equal(regB.status, 201);
    userBToken = regB.data.token;

    // Login by phone & verify seeded demo user
    const loginPhone = await api('/api/auth/login', {
      method: 'POST',
      body: { email: '0911223344', password: 'password123' }
    });
    assert.equal(loginPhone.status, 200);
    assert.ok(loginPhone.data.token);
  });

  it('3. Validation: rejects invalid transactions and category-type mismatches', async () => {
    const badZero = await api('/api/transactions', {
      method: 'POST',
      token: userAToken,
      body: { type: 'expense', amount: 0, date: '2026-12-10', category_name: 'Ăn uống', description: 'Test' }
    });
    assert.equal(badZero.status, 400);

    const badNeg = await api('/api/transactions', {
      method: 'POST',
      token: userAToken,
      body: { type: 'expense', amount: -5000, date: '2026-12-10', category_name: 'Ăn uống', description: 'Test' }
    });
    assert.equal(badNeg.status, 400);

    const badDate = await api('/api/transactions', {
      method: 'POST',
      token: userAToken,
      body: { type: 'expense', amount: 50000, date: '2026-02-30', category_name: 'Ăn uống', description: 'Test' }
    });
    assert.equal(badDate.status, 400);

    const badMismatch = await api('/api/transactions', {
      method: 'POST',
      token: userAToken,
      body: { type: 'expense', amount: 50000, date: '2026-12-10', category_name: 'Lương', description: 'Sai loại' }
    });
    assert.equal(badMismatch.status, 400);
  });

  it('4. CRUD & Cross-user isolation & Dashboard consistency', async () => {
    // Create Income for User A
    const inc = await api('/api/transactions', {
      method: 'POST',
      token: userAToken,
      body: {
        type: 'income',
        amount: 10000000,
        date: '2026-12-05',
        category_name: 'Lương',
        description: 'Lương tháng 12',
        note: 'Chuyển khoản'
      }
    });
    assert.equal(inc.status, 201);
    assert.ok(inc.data.transaction.category_id > 0);

    // Create Expense for User A
    const exp1 = await api('/api/transactions', {
      method: 'POST',
      token: userAToken,
      body: {
        type: 'expense',
        amount: 150000,
        date: '2026-12-10',
        category_name: 'Ăn uống',
        description: 'Ăn trưa bún chả',
        note: 'Với đồng nghiệp'
      }
    });
    assert.equal(exp1.status, 201);
    createdTxId = exp1.data.transaction.id;

    // Create Expense in another month (2026-11)
    const expPrev = await api('/api/transactions', {
      method: 'POST',
      token: userAToken,
      body: {
        type: 'expense',
        amount: 300000,
        date: '2026-11-20',
        category_name: 'Phương tiện',
        description: 'Đổ xăng tháng 11'
      }
    });
    assert.equal(expPrev.status, 201);

    // User B cannot access or delete User A's transaction
    const crossRead = await api(`/api/transactions/${createdTxId}`, { token: userBToken });
    assert.equal(crossRead.status, 404);
    const crossDel = await api(`/api/transactions/${createdTxId}`, { method: 'DELETE', token: userBToken });
    assert.equal(crossDel.status, 404);

    // Verify Dashboard totals for 2026-12
    const dash = await api('/api/dashboard/summary?month=2026-12', { token: userAToken });
    assert.equal(dash.status, 200);
    assert.equal(dash.data.monthIncome, 10000000);
    assert.equal(dash.data.monthExpense, 150000);
    assert.equal(dash.data.currentBalance, 10000000 - 150000 - 300000);
    assert.ok(Array.isArray(dash.data.chartData.fullIncomes));
    assert.ok(Array.isArray(dash.data.chartData.fullExpenses));

    // Edit transaction amount, category, date
    const upd = await api(`/api/transactions/${createdTxId}`, {
      method: 'PUT',
      token: userAToken,
      body: {
        type: 'expense',
        amount: 250000,
        date: '2026-12-11',
        category_name: 'Mua sắm',
        description: 'Mua áo khoác',
        note: 'Sale cuối năm'
      }
    });
    assert.equal(upd.status, 200);
    assert.equal(upd.data.transaction.amount, 250000);
    assert.equal(upd.data.transaction.category_name, 'Mua sắm');

    const dashAfterEdit = await api('/api/dashboard/summary?month=2026-12', { token: userAToken });
    assert.equal(dashAfterEdit.data.monthExpense, 250000);
    assert.equal(dashAfterEdit.data.currentBalance, 10000000 - 250000 - 300000);
  });

  it('5. Search, Multi-filters, Sorting & Pagination', async () => {
    // Add another expense in 2026-12 for filter/sort tests
    await api('/api/transactions', {
      method: 'POST',
      token: userAToken,
      body: {
        type: 'expense',
        amount: 55000,
        date: '2026-12-08',
        category_name: 'Ăn uống',
        description: 'Ăn sáng phở bò'
      }
    });

    // Unicode Vietnamese search ("ăn" matches "Ăn sáng phở bò")
    const s1 = await api('/api/transactions?month=2026-12&search=%C4%83n', { token: userAToken });
    assert.equal(s1.status, 200);
    assert.equal(s1.data.totalCount, 1);
    assert.equal(s1.data.transactions[0].description, 'Ăn sáng phở bò');

    // Combined filter: type=expense + category=Mua sắm + month=2026-12
    const comb = await api('/api/transactions?month=2026-12&type=expense&category=Mua%20s%E1%BA%AFm', { token: userAToken });
    assert.equal(comb.status, 200);
    assert.equal(comb.data.totalCount, 1);
    assert.equal(comb.data.transactions[0].amount, 250000);

    // Date range filter spanning Nov & Dec
    const range = await api('/api/transactions?fromDate=2026-11-01&toDate=2026-12-31&sort=amount_asc', { token: userAToken });
    assert.equal(range.status, 200);
    assert.equal(range.data.totalCount, 4);
    assert.equal(range.data.transactions[0].amount, 55000);
    assert.equal(range.data.transactions[3].amount, 10000000);

    // Pagination check
    const page1 = await api('/api/transactions?month=all&limit=2&offset=0', { token: userAToken });
    assert.equal(page1.data.transactions.length, 2);
    assert.equal(page1.data.hasMore, true);
    const page2 = await api('/api/transactions?month=all&limit=2&offset=2', { token: userAToken });
    assert.equal(page2.data.transactions.length, 2);
    assert.equal(page2.data.hasMore, false);

    // Empty result check
    const empty = await api('/api/transactions?month=2026-12&search=khongtontai123', { token: userAToken });
    assert.equal(empty.data.totalCount, 0);
    assert.equal(empty.data.transactions.length, 0);
  });

  it('6. Delete transaction & Dashboard recalculation', async () => {
    const del = await api(`/api/transactions/${createdTxId}`, { method: 'DELETE', token: userAToken });
    assert.equal(del.status, 200);

    const checkDeleted = await api(`/api/transactions/${createdTxId}`, { token: userAToken });
    assert.equal(checkDeleted.status, 404);

    const dash = await api('/api/dashboard/summary?month=2026-12', { token: userAToken });
    assert.equal(dash.data.monthExpense, 55000);
    assert.equal(dash.data.currentBalance, 10000000 - 55000 - 300000);
  });

  it('7. Category CRUD & Safe Reassignment on Delete', async () => {
    const createdCat = await api('/api/categories', {
      method: 'POST',
      token: userAToken,
      body: { name: 'Cà phê Test', type: 'expense', icon: '☕', color: '#f97316' }
    });
    assert.equal(createdCat.status, 201);
    const catId = createdCat.data.category.id;

    const txWithCustomCat = await api('/api/transactions', {
      method: 'POST',
      token: userAToken,
      body: {
        type: 'expense',
        amount: 45000,
        date: '2026-12-12',
        category_name: 'Cà phê Test',
        description: 'Highlands Coffee'
      }
    });
    assert.equal(txWithCustomCat.status, 201);

    // Delete custom category -> transaction should safely reassign to "Khác"
    const delCat = await api(`/api/categories/${catId}`, { method: 'DELETE', token: userAToken });
    assert.equal(delCat.status, 200);

    const txAfter = await api(`/api/transactions/${txWithCustomCat.data.transaction.id}`, { token: userAToken });
    assert.equal(txAfter.status, 200);
    assert.equal(txAfter.data.transaction.category_name, 'Khác');
  });

  it('8. Settings (Profile, Password, Financial Settings) & Forgot Password OTP security', async () => {
    // Update profile
    const prof = await api('/api/user/profile', {
      method: 'PUT',
      token: userAToken,
      body: { name: 'User A Updated', email: 'usera@test.vn', phone: '0909888777' }
    });
    assert.equal(prof.status, 200);
    assert.equal(prof.data.user.name, 'User A Updated');

    // Wrong current password fails
    const badPwd = await api('/api/user/password', {
      method: 'PUT',
      token: userAToken,
      body: { currentPassword: 'wrongpassword', newPassword: 'newpassword123' }
    });
    assert.equal(badPwd.status, 400);

    // Valid password change works
    const goodPwd = await api('/api/user/password', {
      method: 'PUT',
      token: userAToken,
      body: { currentPassword: 'password123', newPassword: 'newpassword123' }
    });
    assert.equal(goodPwd.status, 200);

    // Login with new password works
    const relogin = await api('/api/auth/login', {
      method: 'POST',
      body: { email: 'usera@test.vn', password: 'newpassword123' }
    });
    assert.equal(relogin.status, 200);

    // Update financial settings
    const fin = await api('/api/user/financial-settings', {
      method: 'PUT',
      token: userAToken,
      body: { budget: 8000000, currency: 'USD' }
    });
    assert.equal(fin.status, 200);
    assert.equal(fin.data.user.monthly_budget, 8000000);
    assert.equal(fin.data.user.currency, 'USD');

    // Forgot password does NOT leak OTP and reset rejects wrong OTP
    const forgot = await api('/api/auth/forgot-password', {
      method: 'POST',
      body: { email: 'usera@test.vn' }
    });
    assert.equal(forgot.status, 200);
    assert.equal(forgot.data.otpHint, undefined);

    const wrongReset = await api('/api/auth/reset-password', {
      method: 'POST',
      body: { email: 'usera@test.vn', otp: '000000', newPassword: 'hacked123' }
    });
    assert.equal(wrongReset.status, 400);
  });

  it('9. Reports Variance & Authenticated CSV Export', async () => {
    const rep = await api('/api/reports/variance', { token: userAToken });
    assert.equal(rep.status, 200);
    assert.ok(rep.data.stats.length >= 2);

    const csv = await api('/api/export/csv', { token: userAToken });
    assert.equal(csv.status, 200);
    assert.ok(csv.data.includes('Lương tháng 12'));
  });
});
