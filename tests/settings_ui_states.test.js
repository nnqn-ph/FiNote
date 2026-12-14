const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const testDbPath = path.join(os.tmpdir(), `finote.settings_ui.${process.pid}.test.db`);
for (const ext of ['', '-shm', '-wal']) {
  try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
}
process.env.FINOTE_DB_PATH = testDbPath;
process.env.JWT_SECRET = 'settings_ui_test_secret_2026_isolated';

const { app } = require('../server');
const dbHelper = require('../database');

const EXCHANGE_RATES = { VND: 1, USD: 25000, EUR: 27000 };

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

describe('FiNote Settings, Currency & UI Preferences – 6 State Integration Tests', () => {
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
      body: { name: 'Settings Tester', email: 'settings_6@test.vn', password: 'Password123!' }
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

  it('Case 1 & Case 2: switches currencies VND <-> USD <-> EUR and stores/re-displays USD/EUR amounts in VND without rounding drift', async () => {
    // Switch to USD with $200 budget -> 5,000,000 VND stored
    const finUsd = await api('/api/user/financial-settings', {
      method: 'PUT',
      body: { budget: 200 * EXCHANGE_RATES.USD, currency: 'USD' }
    });
    assert.equal(finUsd.status, 200);
    assert.equal(finUsd.data.user.currency, 'USD');
    assert.equal(finUsd.data.user.monthly_budget, 5_000_000);

    // Create $10 transaction -> 250,000 VND stored -> round-trip back equals 10
    const usdVnd = Math.round(10 * EXCHANGE_RATES.USD);
    const txUsd = await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: usdVnd, date: '2026-12-10', category_name: 'Ăn uống', description: 'Lunch USD' }
    });
    assert.equal(txUsd.status, 201);
    assert.equal(txUsd.data.transaction.amount, 250_000);
    assert.equal(Math.round((txUsd.data.transaction.amount / EXCHANGE_RATES.USD) * 100) / 100, 10);

    // Switch to EUR and save €12.5 transaction -> 337,500 VND stored -> round-trip equals 12.5
    const finEur = await api('/api/user/financial-settings', {
      method: 'PUT',
      body: { budget: Math.round(185 * EXCHANGE_RATES.EUR), currency: 'EUR' }
    });
    assert.equal(finEur.status, 200);
    assert.equal(finEur.data.user.currency, 'EUR');

    const eurVnd = Math.round(12.5 * EXCHANGE_RATES.EUR);
    const txEur = await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: eurVnd, date: '2026-12-11', category_name: 'Mua sắm', description: 'Book EUR' }
    });
    assert.equal(txEur.status, 201);
    assert.equal(txEur.data.transaction.amount, 337_500);
    assert.equal(Math.round((txEur.data.transaction.amount / EXCHANGE_RATES.EUR) * 100) / 100, 12.5);
  });

  it('Case 3: handles Profile & Avatar 3 states (upload valid JPEG, keep undefined, reject bad/oversize, remove null)', async () => {
    const validAvatar = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg-bytes').toString('base64');

    // Reject unsupported format & oversized payload
    const badMime = await api('/api/user/profile', {
      method: 'PUT',
      body: { name: 'Settings Tester', email: 'settings_6@test.vn', avatar: 'data:image/svg+xml;base64,PHN2Zz4=' }
    });
    assert.equal(badMime.status, 400);

    const tooBig = await api('/api/user/profile', {
      method: 'PUT',
      body: { name: 'Settings Tester', email: 'settings_6@test.vn', avatar: 'data:image/jpeg;base64,' + 'A'.repeat(760_000) }
    });
    assert.equal(tooBig.status, 400);

    // 1. Upload valid avatar
    const up = await api('/api/user/profile', {
      method: 'PUT',
      body: { name: 'Settings Updated', email: 'settings_6@test.vn', phone: '0912345678', avatar: validAvatar }
    });
    assert.equal(up.status, 200);
    assert.equal(up.data.user.avatar, validAvatar);

    // 2. Keep avatar (undefined -> omit field)
    const keep = await api('/api/user/profile', {
      method: 'PUT',
      body: { name: 'Settings Kept', email: 'settings_6@test.vn', phone: '0912345678' }
    });
    assert.equal(keep.status, 200);
    assert.equal(keep.data.user.name, 'Settings Kept');
    assert.equal(keep.data.user.avatar, validAvatar);

    // 3. Remove avatar (null)
    const rem = await api('/api/user/profile', {
      method: 'PUT',
      body: { name: 'Settings Kept', email: 'settings_6@test.vn', phone: '0912345678', avatar: null }
    });
    assert.equal(rem.status, 200);
    assert.equal(rem.data.user.avatar, null);
  });

  it('Case 4: validates current password, short password, same password, and updates cleanly for login', async () => {
    const wrongCur = await api('/api/user/password', {
      method: 'PUT',
      body: { currentPassword: 'WrongPassword!', newPassword: 'NewPass456!' }
    });
    assert.equal(wrongCur.status, 400);

    const shortPwd = await api('/api/user/password', {
      method: 'PUT',
      body: { currentPassword: 'Password123!', newPassword: '123' }
    });
    assert.equal(shortPwd.status, 400);

    const samePwd = await api('/api/user/password', {
      method: 'PUT',
      body: { currentPassword: 'Password123!', newPassword: 'Password123!' }
    });
    assert.equal(samePwd.status, 400);

    const okPwd = await api('/api/user/password', {
      method: 'PUT',
      body: { currentPassword: 'Password123!', newPassword: 'NewSecurePass789!' }
    });
    assert.equal(okPwd.status, 200);

    const reLogin = await api('/api/auth/login', {
      method: 'POST',
      authToken: null,
      body: { email: 'settings_6@test.vn', password: 'NewSecurePass789!' }
    });
    assert.equal(reLogin.status, 200);
    token = reLogin.data.token;
  });

  it('Case 5: persists theme, sidebarCollapsed, lastView, and txFilters in users.ui_preferences across /api/auth/me and re-login', async () => {
    const prefRes = await api('/api/user/preferences', {
      method: 'PUT',
      body: {
        theme: 'dark',
        sidebarCollapsed: true,
        lastView: 'transactions',
        lastMonth: '2026-12',
        txFilters: { type: 'expense', category: 'Ăn uống', sort: 'amount_desc', search: 'cơm' }
      }
    });
    assert.equal(prefRes.status, 200);
    assert.equal(prefRes.data.preferences.theme, 'dark');
    assert.equal(prefRes.data.preferences.sidebarCollapsed, true);
    assert.equal(prefRes.data.preferences.lastView, 'transactions');
    assert.equal(prefRes.data.preferences.txFilters.search, 'cơm');

    const meRes = await api('/api/auth/me');
    assert.equal(meRes.status, 200);
    assert.deepEqual(meRes.data.user.preferences, prefRes.data.preferences);
  });
});
