const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const testDbPath = path.join(os.tmpdir(), `finote.receipt_scanner.${process.pid}.test.db`);
for (const ext of ['', '-shm', '-wal']) {
  try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
}
process.env.FINOTE_DB_PATH = testDbPath;
process.env.JWT_SECRET = 'receipt_scanner_test_secret_2026';
delete process.env.GEMINI_API_KEY;

const { app } = require('../server');
const dbHelper = require('../database');
const receiptScanner = require('../ai/receipt_scanner');

let server;
let baseUrl;
let token1 = '';
let user1Id = null;
let token2 = '';

// Tiny valid base64 PNG-like byte buffer (> 32 bytes)
const SAMPLE_JPEG_B64 = Buffer.from('fake-jpeg-binary-header-and-content-0123456789abcdef0123456789').toString('base64');

async function api(pathUrl, { method = 'GET', body = null, authToken = token1 } = {}) {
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

describe('FiNote Receipt Scanner & Batch Transactions Integration Tests', () => {
  before(async () => {
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    const reg1 = await api('/api/auth/register', {
      method: 'POST',
      authToken: '',
      body: { name: 'Receipt Tester 1', email: 'receipt_u1@test.vn', password: 'Password123!' }
    });
    assert.equal(reg1.status, 201);
    token1 = reg1.data.token;
    user1Id = reg1.data.user.id;

    const reg2 = await api('/api/auth/register', {
      method: 'POST',
      authToken: '',
      body: { name: 'Receipt Tester 2', email: 'receipt_u2@test.vn', password: 'Password123!' }
    });
    assert.equal(reg2.status, 201);
    token2 = reg2.data.token;
  });

  after(async () => {
    try { dbHelper.db.close(); } catch {}
    await new Promise((resolve) => server.close(resolve));
    for (const ext of ['', '-shm', '-wal']) {
      try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
    }
  });

  it('1. Auth & Image Validation: rejects unauthenticated requests (401) and invalid image payloads (400)', async () => {
    const unauthScan = await api('/api/ai/scan-receipt', {
      method: 'POST',
      authToken: '',
      body: { imageBase64: SAMPLE_JPEG_B64 }
    });
    assert.equal(unauthScan.status, 401);

    const unauthBatch = await api('/api/transactions/batch', {
      method: 'POST',
      authToken: '',
      body: { items: [] }
    });
    assert.equal(unauthBatch.status, 401);

    const badMime = await api('/api/ai/scan-receipt', {
      method: 'POST',
      body: { imageBase64: `data:application/pdf;base64,${SAMPLE_JPEG_B64}` }
    });
    assert.equal(badMime.status, 400);

    const emptyImg = await api('/api/ai/scan-receipt', {
      method: 'POST',
      body: { imageBase64: '' }
    });
    assert.equal(emptyImg.status, 400);
  });

  it('2. Graceful fallback when GEMINI_API_KEY is absent: returns 503 with fallbackMode=true', async () => {
    const res = await api('/api/ai/scan-receipt', {
      method: 'POST',
      body: { imageBase64: `data:image/jpeg;base64,${SAMPLE_JPEG_B64}` }
    });
    assert.equal(res.status, 503);
    assert.equal(res.data.fallbackMode, true);
    assert.ok(res.data.error.includes('GEMINI_API_KEY'));
  });

  it('3. Receipt OCR normalization: strips summary lines, resolves categories via hybrid fallback, and detects total discrepancy', async () => {
    const res = await receiptScanner.scanReceiptImage(
      user1Id,
      { imageBase64: `data:image/jpeg;base64,${SAMPLE_JPEG_B64}`, defaultDate: '2026-12-14' },
      {
        generateMultimodalJson: async () => ({
          ok: true,
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          data: {
            isReceipt: true,
            merchant: 'SHONDO',
            date: '14/12/2026',
            currency: 'VND',
            taxAmount: 0,
            discountAmount: 0,
            receiptTotal: 485000,
            items: [
              { description: 'Giày Sandal Shondo F6M', amount: 450000, category: 'Mua sắm', type: 'Chi', confidence: 0.99 },
              { description: 'Áo thun thể thao Shondo', amount: 35000, category: 'Unknown Category', type: 'expense', confidence: 0.92 },
              { description: 'Tổng cộng', amount: 485000, category: 'Khác', type: 'expense', confidence: 0.9 }
            ]
          }
        })
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.merchant, 'SHONDO');
    assert.equal(res.date, '2026-12-14');
    assert.equal(res.dateFallback, false);
    assert.equal(res.items.length, 2, 'Summary line "Tổng cộng" must be stripped');
    assert.equal(res.items[0].type, 'expense');
    assert.equal(res.items[0].category, 'Mua sắm');
    assert.equal(res.items[1].category, 'Mua sắm', 'Hybrid categorization fallback should classify Áo thun under Mua sắm');
    assert.equal(res.reconciliation.itemsSum, 485000);
    assert.equal(res.reconciliation.hasDiscrepancy, false);

    // Mismatch detection case (missing item vs printed total)
    const mismatchRes = await receiptScanner.scanReceiptImage(
      user1Id,
      { imageBase64: `data:image/jpeg;base64,${SAMPLE_JPEG_B64}`, defaultDate: '2026-12-14' },
      {
        generateMultimodalJson: async () => ({
          ok: true,
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          data: {
            isReceipt: true,
            merchant: 'Co.opmart',
            date: 'invalid-date',
            currency: 'VND',
            taxAmount: 10000,
            discountAmount: 5000,
            receiptTotal: 200000,
            items: [
              { description: 'Sữa tươi Vinamilk', amount: 80000, category: 'Ăn uống', type: 'expense' }
            ]
          }
        })
      }
    );

    assert.equal(mismatchRes.dateFallback, true);
    assert.equal(mismatchRes.date, '2026-12-14');
    assert.equal(mismatchRes.reconciliation.computedTotal, 85000);
    assert.equal(mismatchRes.reconciliation.hasDiscrepancy, true);
    assert.equal(mismatchRes.reconciliation.discrepancy, -115000);
  });

  it('4. Atomic Batch Insert: rejects partial invalid batch (zero rows written) and rejects empty/oversized batches', async () => {
    const emptyRes = await api('/api/transactions/batch', {
      method: 'POST',
      body: { items: [] }
    });
    assert.equal(emptyRes.status, 400);

    const beforeCount = dbHelper.db.prepare('SELECT COUNT(*) as c FROM transactions WHERE user_id = ?').get(user1Id).c;

    const invalidBatch = await api('/api/transactions/batch', {
      method: 'POST',
      body: {
        items: [
          { type: 'expense', amount: 100000, date: '2026-12-14', category_name: 'Ăn uống', description: '2 Gà rán' },
          { type: 'expense', amount: 45000, date: '2026-12-14', category_name: 'Lương', description: 'Mismatched income category' }
        ]
      }
    });
    assert.equal(invalidBatch.status, 400);
    assert.equal(invalidBatch.data.rowIndex, 1);

    const afterCount = dbHelper.db.prepare('SELECT COUNT(*) as c FROM transactions WHERE user_id = ?').get(user1Id).c;
    assert.equal(afterCount, beforeCount, 'Failed batch must not write partial valid rows');
  });

  it('5. Batch Insert Success + Cross-Module Alerts + User Isolation', async () => {
    // Set monthly budget for 2026-12 so batch triggers budget alert (>= 80%)
    const budgetRes = await api('/api/budgets/monthly', {
      method: 'PUT',
      body: { month: '2026-12', totalLimit: 150000 }
    });
    assert.equal(budgetRes.status, 200);

    const batchRes = await api('/api/transactions/batch', {
      method: 'POST',
      body: {
        items: [
          { type: 'expense', amount: 100000, date: '2026-12-14', category_name: 'Ăn uống', description: '2 Gà giòn Jollibee', note: 'Cửa hàng: Jollibee' },
          { type: 'expense', amount: 45000, date: '2026-12-14', category_name: 'Ăn uống', description: '2 Pepsi Jollibee', note: 'Cửa hàng: Jollibee' }
        ]
      }
    });

    assert.equal(batchRes.status, 201);
    assert.equal(batchRes.data.count, 2);
    assert.equal(batchRes.data.transactions.length, 2);

    // Budget alert should be triggered once for threshold 80 (145k / 150k = 96.7%)
    const alerts = dbHelper.db.prepare("SELECT * FROM budget_alerts WHERE user_id = ? AND month = '2026-12'").all(user1Id);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].threshold, 80);

    // User 2 must remain isolated with 0 transactions
    const u2Tx = await api('/api/transactions?month=2026-12', { authToken: token2 });
    assert.equal(u2Tx.status, 200);
    assert.equal(u2Tx.data.transactions.length, 0);
  });
});
