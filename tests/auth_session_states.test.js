const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');

const testDbPath = path.join(os.tmpdir(), `finote.auth_session.${process.pid}.test.db`);
for (const ext of ['', '-shm', '-wal']) {
  try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
}
process.env.FINOTE_DB_PATH = testDbPath;
process.env.JWT_SECRET = 'auth_session_test_secret_2026_isolated_len_32';

const { app } = require('../server');
const dbHelper = require('../database');

let server;
let baseUrl;
let tokenA = '';
let tokenB = '';
let userAId = null;
let userBId = null;

async function api(pathUrl, { method = 'GET', body = null, token = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathUrl}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => ({})) : await res.text();
  return { status: res.status, data };
}

function makeExpiredToken(subId) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({ sub: subId, iat: now - 7200, exp: now - 60 })).toString('base64url');
  const sig = crypto.createHmac('sha256', process.env.JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

describe('FiNote Auth, Security & Session – 6 State Integration Tests', () => {
  before(async () => {
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    try { dbHelper.db.close(); } catch {}
    await new Promise((resolve) => server.close(resolve));
    for (const ext of ['', '-shm', '-wal']) {
      try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
    }
  });

  it('Case 1: rejects missing, tampered, and expired tokens with 401 across all business endpoints', async () => {
    const protectedEndpoints = [
      '/api/transactions',
      '/api/budgets',
      '/api/goals',
      '/api/ai/insights',
      '/api/ai/assistant/history',
      '/api/export/csv',
      '/api/export/excel',
      '/api/export/pdf'
    ];
    const expiredJwt = makeExpiredToken(1);

    for (const ep of protectedEndpoints) {
      const noTok = await api(ep);
      const badTok = await api(ep, { token: 'invalid.tampered.jwt' });
      const expTok = await api(ep, { token: expiredJwt });
      assert.equal(noTok.status, 401, `Expected 401 without token for ${ep}`);
      assert.equal(badTok.status, 401, `Expected 401 with tampered token for ${ep}`);
      assert.equal(expTok.status, 401, `Expected 401 with expired token for ${ep}`);
    }
  });

  it('Case 2: validates register inputs, rejects duplicate emails with 400, and never exposes password_hash', async () => {
    assert.equal((await api('/api/auth/register', { method: 'POST', body: { name: '', email: 'a@b.vn', password: 'Password1' } })).status, 400);
    assert.equal((await api('/api/auth/register', { method: 'POST', body: { name: 'A', email: 'bad-email', password: 'Password1' } })).status, 400);
    assert.equal((await api('/api/auth/register', { method: 'POST', body: { name: 'A', email: 'a@b.vn', phone: '12345', password: 'Password1' } })).status, 400);
    assert.equal((await api('/api/auth/register', { method: 'POST', body: { name: 'A', email: 'a@b.vn', password: '123' } })).status, 400);

    const regA = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'User Alpha', email: 'alpha@test.vn', phone: '0911 222 333', password: 'Password123!' }
    });
    assert.equal(regA.status, 201);
    assert.equal('password_hash' in regA.data.user, false);
    assert.ok(regA.data.token);
    tokenA = regA.data.token;
    userAId = regA.data.user.id;

    // Duplicate email -> 400
    const dupA = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'Dup Alpha', email: 'ALPHA@test.vn', password: 'Password123!' }
    });
    assert.equal(dupA.status, 400);

    const regB = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'User Beta', email: 'beta@test.vn', phone: '0988777666', password: 'Password123!' }
    });
    assert.equal(regB.status, 201);
    tokenB = regB.data.token;
    userBId = regB.data.user.id;
  });

  it('Case 3: supports login via Email or Phone (formatted/normalized) and transparently upgrades legacy fixed-salt hashes to salted scrypt', async () => {
    // Seed a legacy-hashed account using the legacy fixed salt
    const legacyHash = crypto.scryptSync('LegacyPass99!', 'finote_salt_secure_2026', 32).toString('hex');
    assert.equal(dbHelper.isLegacyHash(legacyHash), true);
    const ins = dbHelper.createUser('Legacy User', 'legacy@test.vn', '0909 111 222', legacyHash);
    const legId = Number(ins.lastInsertRowid);

    // Login using unformatted phone digits '0909111222' matching stored '0909 111 222'
    const loginPhone = await api('/api/auth/login', {
      method: 'POST',
      body: { email: '0909111222', password: 'LegacyPass99!' }
    });
    assert.equal(loginPhone.status, 200);
    assert.equal(loginPhone.data.user.id, legId);
    assert.equal('password_hash' in loginPhone.data.user, false);

    // DB hash MUST now be transparently upgraded to scrypt:<salt>:<hex>
    const upgradedRow = dbHelper.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(legId);
    assert.ok(upgradedRow.password_hash.startsWith('scrypt:'));
    assert.equal(dbHelper.verifyPassword('LegacyPass99!', upgradedRow.password_hash), true);

    // Also login by email with User A
    const loginEmail = await api('/api/auth/login', {
      method: 'POST',
      body: { email: 'alpha@test.vn', password: 'Password123!' }
    });
    assert.equal(loginEmail.status, 200);
    assert.equal(loginEmail.data.user.id, userAId);
  });

  it('Case 4: enforces 2-step OTP password reset (SHA-256 hashed, never exposed, rejects wrong/expired/reused OTP)', async () => {
    const fRes = await api('/api/auth/forgot-password', {
      method: 'POST',
      body: { email: 'alpha@test.vn' }
    });
    assert.equal(fRes.status, 200);
    assert.equal(fRes.data.otp, undefined);

    // Check DB stored SHA-256 hash, not 6 digits
    const resetRow = dbHelper.db.prepare('SELECT otp, expires_at FROM password_resets WHERE email = ?').get('alpha@test.vn');
    assert.ok(resetRow && resetRow.otp.length === 64);

    // Wrong OTP -> 400
    const badOtp = await api('/api/auth/reset-password', {
      method: 'POST',
      body: { email: 'alpha@test.vn', otp: '000000', newPassword: 'NewPassword99!' }
    });
    assert.equal(badOtp.status, 400);

    // Expired OTP -> 400
    dbHelper.createPasswordReset('alpha@test.vn', '654321', 10);
    dbHelper.db.prepare("UPDATE password_resets SET expires_at = ? WHERE email = 'alpha@test.vn'")
      .run(new Date(Date.now() - 60_000).toISOString());
    const expOtp = await api('/api/auth/reset-password', {
      method: 'POST',
      body: { email: 'alpha@test.vn', otp: '654321', newPassword: 'NewPassword99!' }
    });
    assert.equal(expOtp.status, 400);

    // Fresh valid OTP -> 200 and consumes OTP
    dbHelper.createPasswordReset('alpha@test.vn', '778899', 10);
    const okReset = await api('/api/auth/reset-password', {
      method: 'POST',
      body: { email: 'alpha@test.vn', otp: '778899', newPassword: 'NewPassword99!' }
    });
    assert.equal(okReset.status, 200);

    // Reusing consumed OTP -> 400
    const reuseOtp = await api('/api/auth/reset-password', {
      method: 'POST',
      body: { email: 'alpha@test.vn', otp: '778899', newPassword: 'AnotherPassword1!' }
    });
    assert.equal(reuseOtp.status, 400);

    // Old password rejected 401; new password succeeds 200
    assert.equal((await api('/api/auth/login', { method: 'POST', body: { email: 'alpha@test.vn', password: 'Password123!' } })).status, 401);
    const loginNew = await api('/api/auth/login', { method: 'POST', body: { email: 'alpha@test.vn', password: 'NewPassword99!' } });
    assert.equal(loginNew.status, 200);
    tokenA = loginNew.data.token;
  });

  it('Case 5: strictly isolates cross-user resources (IDOR blocked with 404 across transactions, budgets, goals, recurring, anomalies, AI chat)', async () => {
    // Create User B resources across all modules
    const txB = await api('/api/transactions', {
      method: 'POST',
      token: tokenB,
      body: { type: 'expense', amount: 250_000, date: '2026-12-10', category_name: 'Ăn uống', description: 'Secret Tx B' }
    });
    const txBId = txB.data.transaction.id;

    const catsB = (await api('/api/categories', { token: tokenB })).data.categories;
    const catAn = catsB.find(c => c.name === 'Ăn uống');
    const bgtB = await api('/api/budgets/category', {
      method: 'PUT',
      token: tokenB,
      body: { month: '2026-12', categoryId: catAn.id, amount: 1_000_000 }
    });
    assert.equal(bgtB.status, 200);
    const catBgtId = dbHelper.db.prepare('SELECT id FROM category_budgets WHERE user_id = ?').get(userBId).id;
    assert.ok(Number.isInteger(catBgtId) && catBgtId > 0);

    const goalB = await api('/api/goals', {
      method: 'POST',
      token: tokenB,
      body: { name: 'Secret Goal B', targetAmount: 5_000_000, startDate: '2026-12-01' }
    });
    const goalBId = goalB.data.goal.id;
    const contribB = await api(`/api/goals/${goalBId}/contributions`, {
      method: 'POST',
      token: tokenB,
      body: { amount: 500_000, date: '2026-12-05', linkAsExpense: false }
    });
    const contribBId = contribB.data.contribution.id;

    const recB = await api('/api/recurring', {
      method: 'POST',
      token: tokenB,
      body: { name: 'Secret Rec B', type: 'expense', amount: 100_000, categoryName: 'Hóa đơn', frequency: 'monthly', startDate: '2099-01-01' }
    });
    const recBId = recB.data.schedule.id;

    const chatB = await api('/api/ai/assistant/chat', {
      method: 'POST',
      token: tokenB,
      body: { message: 'Tổng quan thu chi tháng này', referenceMonth: '2026-12' }
    });
    const convBId = chatB.data.conversationId;

    // Create an anomaly alert owned by User B
    const anomIns = dbHelper.db.prepare(`
      INSERT INTO anomaly_alerts (user_id, anomaly_type, fingerprint, period_key, title, reason, status)
      VALUES (?, 'value_outlier', 'fp_user_b_secret', '2026-12', 'Secret B', 'Reason B', 'unread')
    `).run(userBId);
    const anomBId = Number(anomIns.lastInsertRowid);

    // Attempt cross-user access using User A's valid token -> MUST return 404!
    assert.equal((await api(`/api/transactions/${txBId}`, { token: tokenA })).status, 404);
    assert.equal((await api(`/api/transactions/${txBId}`, { method: 'PUT', token: tokenA, body: { type: 'expense', amount: 10, date: '2026-12-10', category_name: 'Ăn uống', description: 'Hacked' } })).status, 404);
    assert.equal((await api(`/api/transactions/${txBId}`, { method: 'DELETE', token: tokenA })).status, 404);

    assert.equal((await api(`/api/budgets/category/${catBgtId}`, { method: 'DELETE', token: tokenA })).status, 404);

    assert.equal((await api(`/api/goals/${goalBId}`, { token: tokenA })).status, 404);
    assert.equal((await api(`/api/goals/${goalBId}`, { method: 'PUT', token: tokenA, body: { name: 'Hacked' } })).status, 404);
    assert.equal((await api(`/api/goals/${goalBId}`, { method: 'DELETE', token: tokenA })).status, 404);
    assert.equal((await api(`/api/goals/${goalBId}/contributions`, { method: 'POST', token: tokenA, body: { amount: 100, date: '2026-12-10' } })).status, 404);
    assert.equal((await api(`/api/goals/contributions/${contribBId}`, { method: 'DELETE', token: tokenA })).status, 404);

    assert.equal((await api(`/api/recurring/${recBId}/executions`, { token: tokenA })).status, 404);
    assert.equal((await api(`/api/recurring/${recBId}/status`, { method: 'PATCH', token: tokenA, body: { status: 'paused' } })).status, 404);
    assert.equal((await api(`/api/recurring/${recBId}`, { method: 'DELETE', token: tokenA })).status, 404);

    assert.equal((await api(`/api/ai/anomalies/${anomBId}`, { method: 'PATCH', token: tokenA, body: { status: 'dismissed' } })).status, 404);
    assert.equal((await api(`/api/ai/assistant/history?conversationId=${convBId}`, { token: tokenA })).status, 404);
    assert.equal((await api(`/api/ai/assistant/history?conversationId=${convBId}`, { method: 'DELETE', token: tokenA })).status, 404);

    // Verify User B's transaction is completely untouched
    const txCheck = await api(`/api/transactions/${txBId}`, { token: tokenB });
    assert.equal(txCheck.status, 200);
    assert.equal(txCheck.data.transaction.description, 'Secret Tx B');
  });
});
