const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const testDbPath = path.join(os.tmpdir(), `finote.categories.${process.pid}.test.db`);
for (const ext of ['', '-shm', '-wal']) {
  try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
}
process.env.FINOTE_DB_PATH = testDbPath;
process.env.JWT_SECRET = 'categories_test_secret_2026_isolated';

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

describe('FiNote Categories – 5 State & Cross-Table Integration Tests', () => {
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
      body: { name: 'Category Tester', email: 'cat_5cases@test.vn', password: 'Password123!' }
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

  it('Case 1: rejects DELETE on default protected categories Khác and Thu nhập khác with 400', async () => {
    const catsRes = await api('/api/categories');
    const otherExp = catsRes.data.categories.find(c => c.name === 'Khác');
    const otherInc = catsRes.data.categories.find(c => c.name === 'Thu nhập khác');
    assert.ok(otherExp && otherInc);

    const d1 = await api(`/api/categories/${otherExp.id}`, { method: 'DELETE' });
    const d2 = await api(`/api/categories/${otherInc.id}`, { method: 'DELETE' });
    assert.equal(d1.status, 400);
    assert.equal(d2.status, 400);
  });

  it('Case 2: allows changing type (expense <-> income) when usage_count = 0', async () => {
    const created = await api('/api/categories', {
      method: 'POST',
      body: { name: 'Danh mục đổi loại', type: 'expense', icon: 'tag', color: '#3b82f6' }
    });
    assert.equal(created.status, 201);
    const catId = created.data.category.id;

    const updated = await api(`/api/categories/${catId}`, {
      method: 'PUT',
      body: { name: 'Danh mục đổi loại', type: 'income', icon: 'tag', color: '#10b981' }
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.category.type, 'income');

    const back = await api(`/api/categories/${catId}`, {
      method: 'PUT',
      body: { name: 'Danh mục đổi loại', type: 'expense', icon: 'tag', color: '#3b82f6' }
    });
    assert.equal(back.status, 200);
    assert.equal(back.data.category.type, 'expense');
  });

  it('Case 3 & Case 4: when usage_count >= 1, blocks type change with 400; allows rename and syncs categories + transactions + recurring_transactions atomically', async () => {
    const cRes = await api('/api/categories', {
      method: 'POST',
      body: { name: 'Cà phê Sáng', type: 'expense', icon: 'coffee', color: '#f59e0b' }
    });
    assert.equal(cRes.status, 201);
    const catId = cRes.data.category.id;

    // Create 1 transaction and 1 recurring schedule referencing 'Cà phê Sáng'
    const txRes = await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: 45_000, date: '2026-12-10', category_name: 'Cà phê Sáng', description: 'Cà phê muối' }
    });
    assert.equal(txRes.status, 201);

    const recRes = await api('/api/recurring', {
      method: 'POST',
      body: {
        name: 'Gói cà phê tháng',
        type: 'expense',
        amount: 300_000,
        categoryName: 'Cà phê Sáng',
        frequency: 'monthly',
        startDate: '2027-01-01'
      }
    });
    assert.equal(recRes.status, 201);

    // Case 3: Attempt to switch expense -> income -> MUST fail 400 with exact message
    const badTypeRes = await api(`/api/categories/${catId}`, {
      method: 'PUT',
      body: { name: 'Cà phê Sáng', type: 'income', icon: 'coffee', color: '#f59e0b' }
    });
    assert.equal(badTypeRes.status, 400);
    assert.equal(badTypeRes.data.error, 'Không thể đổi loại (Thu/Chi) của danh mục đang có giao dịch sử dụng.');

    // Case 4: Rename 'Cà phê Sáng' -> 'Cà phê & Trà' keeping type='expense' -> MUST sync all 3 tables
    const renameRes = await api(`/api/categories/${catId}`, {
      method: 'PUT',
      body: { name: 'Cà phê & Trà', type: 'expense', icon: 'coffee', color: '#f59e0b' }
    });
    assert.equal(renameRes.status, 200);

    const dbCat = dbHelper.db.prepare('SELECT name FROM categories WHERE id = ?').get(catId);
    const dbTx = dbHelper.db.prepare('SELECT category_name FROM transactions WHERE id = ?').get(txRes.data.transaction.id);
    const dbRec = dbHelper.db.prepare('SELECT category_name FROM recurring_transactions WHERE id = ?').get(recRes.data.schedule.id);
    assert.equal(dbCat.name, 'Cà phê & Trà');
    assert.equal(dbTx.category_name, 'Cà phê & Trà');
    assert.equal(dbRec.category_name, 'Cà phê & Trà');

    // Case 5: Delete 'Cà phê & Trà' -> reassigns transactions & recurring_transactions to fallback 'Khác' and updates usage_count
    const catsBeforeDel = await api('/api/categories');
    const khacBefore = catsBeforeDel.data.categories.find(c => c.name === 'Khác');
    const delRes = await api(`/api/categories/${catId}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.ok(delRes.data.message.includes('Khác'));

    const deletedCat = dbHelper.db.prepare('SELECT * FROM categories WHERE id = ?').get(catId);
    assert.equal(deletedCat, undefined);

    const catsAfterDel = await api('/api/categories');
    const khacAfter = catsAfterDel.data.categories.find(c => c.name === 'Khác');
    assert.equal(khacAfter.usage_count, khacBefore.usage_count + 1);

    const txAfterDel = dbHelper.db.prepare('SELECT category_id, category_name FROM transactions WHERE id = ?').get(txRes.data.transaction.id);
    const recAfterDel = dbHelper.db.prepare('SELECT category_id, category_name FROM recurring_transactions WHERE id = ?').get(recRes.data.schedule.id);
    assert.equal(txAfterDel.category_id, khacAfter.id);
    assert.equal(txAfterDel.category_name, 'Khác');
    assert.equal(recAfterDel.category_id, khacAfter.id);
    assert.equal(recAfterDel.category_name, 'Khác');

    // Verify income custom category also deletes to 'Thu nhập khác'
    const incCatRes = await api('/api/categories', {
      method: 'POST',
      body: { name: 'Hoa hồng Audit', type: 'income', icon: 'coin', color: '#10b981' }
    });
    const incTxRes = await api('/api/transactions', {
      method: 'POST',
      body: { type: 'income', amount: 500_000, date: '2026-12-10', category_name: 'Hoa hồng Audit', description: 'Hoa hồng T12' }
    });
    assert.equal(incTxRes.status, 201);
    await api(`/api/categories/${incCatRes.data.category.id}`, { method: 'DELETE' });
    const incTxAfter = dbHelper.db.prepare('SELECT category_name FROM transactions WHERE id = ?').get(incTxRes.data.transaction.id);
    assert.equal(incTxAfter.category_name, 'Thu nhập khác');
  });
});
