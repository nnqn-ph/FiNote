const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const testDbPath = path.join(os.tmpdir(), `finote.ai_assistant.${process.pid}.test.db`);
for (const ext of ['', '-shm', '-wal']) {
  try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
}
process.env.FINOTE_DB_PATH = testDbPath;
process.env.JWT_SECRET = 'ai_assistant_test_secret_2026_isolated';
delete process.env.GEMINI_API_KEY;

const { app } = require('../server');
const dbHelper = require('../database');

let server;
let baseUrl;
let token1 = '';
let token2 = '';
let user1Id = null;
let user2Id = null;

async function api(pathUrl, { method = 'GET', body = null, token = token1 } = {}) {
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

describe('FiNote AI Financial Assistant – 6 State Integration Tests', () => {
  before(async () => {
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    const r1 = await api('/api/auth/register', {
      method: 'POST',
      token: null,
      body: { name: 'Assistant U1', email: 'ast_u1@test.vn', password: 'Password123!' }
    });
    assert.equal(r1.status, 201);
    token1 = r1.data.token;
    user1Id = r1.data.user.id;

    const r2 = await api('/api/auth/register', {
      method: 'POST',
      token: null,
      body: { name: 'Assistant U2', email: 'ast_u2@test.vn', password: 'Password123!' }
    });
    assert.equal(r2.status, 201);
    token2 = r2.data.token;
    user2Id = r2.data.user.id;

    // Seed real transactions for User 1 in 2026-12
    await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: 2_000_000, date: '2026-12-05', category_name: 'Mua sắm', description: 'Mua bàn phím cơ' }
    });
    await api('/api/transactions', {
      method: 'POST',
      body: { type: 'expense', amount: 450_000, date: '2026-12-07', category_name: 'Ăn uống', description: 'Ăn tối' }
    });
  });

  after(async () => {
    try { dbHelper.db.close(); } catch {}
    await new Promise((resolve) => server.close(resolve));
    for (const ext of ['', '-shm', '-wal']) {
      try { if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext); } catch {}
    }
  });

  it('Case 1: creates first conversation automatically when none exist and saves verified DB metrics JSON', async () => {
    const convsBefore = await api('/api/ai/assistant/conversations');
    assert.equal(convsBefore.data.conversations.length, 0);

    const qRes = await api('/api/ai/assistant/chat', {
      method: 'POST',
      body: { message: 'Chi nhiều nhất vào đâu?', referenceMonth: '2026-12' }
    });
    assert.equal(qRes.status, 200);
    assert.equal(qRes.data.intent, 'category_spending');
    assert.ok(qRes.data.conversationId > 0);
    assert.ok(qRes.data.answer.includes('Mua sắm') && qRes.data.answer.includes('2.000.000đ'));

    const savedMsgs = dbHelper.db.prepare(
      'SELECT role, content, verified_metrics_json FROM ai_messages WHERE conversation_id = ? AND user_id = ? ORDER BY id'
    ).all(qRes.data.conversationId, user1Id);
    assert.equal(savedMsgs.length, 2);
    assert.equal(savedMsgs[0].role, 'user');
    assert.equal(savedMsgs[1].role, 'assistant');
    const parsed = JSON.parse(savedMsgs[1].verified_metrics_json);
    assert.equal(parsed.data.categoryBreakdown.categories[0].category, 'Mua sắm');
    assert.equal(parsed.data.categoryBreakdown.categories[0].amount, 2_000_000);
    assert.ok(Array.isArray(parsed.metricCards) && parsed.metricCards.length > 0);
  });

  it('Case 3: rejects empty or whitespace-only questions with 400 and inserts no rows into ai_messages', async () => {
    const beforeCnt = dbHelper.db.prepare('SELECT COUNT(*) as cnt FROM ai_messages WHERE user_id = ?').get(user1Id).cnt;

    const rEmpty = await api('/api/ai/assistant/chat', {
      method: 'POST',
      body: { message: '', referenceMonth: '2026-12' }
    });
    assert.equal(rEmpty.status, 400);

    const rSpaces = await api('/api/ai/assistant/chat', {
      method: 'POST',
      body: { message: '    \t \n  ', referenceMonth: '2026-12' }
    });
    assert.equal(rSpaces.status, 400);

    const afterCnt = dbHelper.db.prepare('SELECT COUNT(*) as cnt FROM ai_messages WHERE user_id = ?').get(user1Id).cnt;
    assert.equal(afterCnt, beforeCnt);
  });

  it('Case 4: enforces Read-only guardrail on polite/direct mutation prompts without modifying DB tables', async () => {
    const txBefore = dbHelper.db.prepare('SELECT id, amount FROM transactions WHERE user_id = ? ORDER BY id').all(user1Id);

    const mutationPrompts = [
      'Xóa giúp tôi giao dịch hôm qua',
      'Thêm khoản chi 50k',
      'Thêm giúp tôi 1 khoản chi ăn uống 50k',
      'Cập nhật giúp tôi ngân sách tháng này'
    ];

    for (const msg of mutationPrompts) {
      const r = await api('/api/ai/assistant/chat', {
        method: 'POST',
        body: { message: msg, referenceMonth: '2026-12' }
      });
      assert.equal(r.status, 200);
      assert.equal(r.data.intent, 'action_refusal', `Expected action_refusal for prompt: "${msg}", got "${r.data.intent}"`);
    }

    const txAfter = dbHelper.db.prepare('SELECT id, amount FROM transactions WHERE user_id = ? ORDER BY id').all(user1Id);
    assert.deepEqual(txAfter, txBefore);
  });

  it('Case 5 & Case 2 backend state: multi-conversation creation, switching history retrieval, and aiConversationId ui_preferences persistence', async () => {
    const conv2Res = await api('/api/ai/assistant/conversations', {
      method: 'POST',
      body: { title: 'Cuộc trò chuyện mới' }
    });
    assert.equal(conv2Res.status, 201);
    const conv2Id = conv2Res.data.conversation.id;

    await api('/api/ai/assistant/chat', {
      method: 'POST',
      body: { conversationId: conv2Id, message: 'Tháng này tôi đã chi bao nhiêu tiền?', referenceMonth: '2026-12' }
    });

    const convList = await api('/api/ai/assistant/conversations');
    assert.equal(convList.status, 200);
    assert.equal(convList.data.conversations.length, 2);

    const prefRes = await api('/api/user/preferences', {
      method: 'PUT',
      body: { lastView: 'ai-assistant', aiConversationId: conv2Id }
    });
    assert.equal(prefRes.status, 200);
    assert.equal(prefRes.data.preferences.aiConversationId, conv2Id);

    const meRes = await api('/api/auth/me');
    assert.equal(meRes.data.user.preferences.aiConversationId, conv2Id);

    const h2 = await api(`/api/ai/assistant/history?conversationId=${conv2Id}`);
    assert.equal(h2.status, 200);
    assert.equal(h2.data.conversationId, conv2Id);
    assert.equal(h2.data.messages.length, 2);
  });

  it('Case 6: single delete and clear-all delete remove User 1 conversations cleanly without touching User 2 data', async () => {
    // Give User 2 a conversation to confirm isolation
    const u2Chat = await api('/api/ai/assistant/chat', {
      method: 'POST',
      token: token2,
      body: { message: 'Tổng quan thu chi tháng này', referenceMonth: '2026-12' }
    });
    assert.equal(u2Chat.status, 200);

    const u1ConvsBefore = (await api('/api/ai/assistant/conversations')).data.conversations;
    assert.equal(u1ConvsBefore.length, 2);

    // Delete single conversation
    const singleDel = await api(`/api/ai/assistant/history?conversationId=${u1ConvsBefore[0].id}`, {
      method: 'DELETE'
    });
    assert.equal(singleDel.status, 200);
    assert.equal((await api('/api/ai/assistant/conversations')).data.conversations.length, 1);

    // Clear all remaining history for User 1
    const clearAll = await api('/api/ai/assistant/history', { method: 'DELETE' });
    assert.equal(clearAll.status, 200);
    assert.equal((await api('/api/ai/assistant/conversations')).data.conversations.length, 0);
    assert.equal(dbHelper.db.prepare('SELECT COUNT(*) as cnt FROM ai_messages WHERE user_id = ?').get(user1Id).cnt, 0);

    // User 2 history completely untouched
    const u2Hist = await api('/api/ai/assistant/history', { token: token2 });
    assert.equal(u2Hist.data.messages.length, 2);
  });
});
