const { db } = require('../database');
const { computeFinancialInsightsData } = require('./financial_insights');
const { buildFinancialForecast } = require('./forecasting');
const { listAnomalyAlerts, runAnomalyDetection } = require('./anomaly_detection');
const { generateGroundedExplanation, getProviderStatus } = require('./ai_provider');

// In-memory sliding-window rate limiter per user (max 20 requests / 60s)
const userRateMap = new Map();
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 20;

function checkRateLimit(userId) {
  const now = Date.now();
  const timestamps = (userRateMap.get(userId) || []).filter(ts => now - ts < RATE_WINDOW_MS);
  if (timestamps.length >= RATE_MAX_REQUESTS) {
    return { allowed: false, retryAfterSec: Math.ceil((RATE_WINDOW_MS - (now - timestamps[0])) / 1000) };
  }
  timestamps.push(now);
  userRateMap.set(userId, timestamps);
  return { allowed: true };
}

function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9\s/_-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatVnd(val) {
  return `${Math.round(Number(val) || 0).toLocaleString('vi-VN')}đ`;
}

function getCurrentMonthStr(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function shiftMonth(monthStr, delta) {
  const [y, m] = monthStr.split('-').map(Number);
  const dt = new Date(y, m - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

function getMonthBounds(monthStr) {
  const [y, m] = monthStr.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    fromDate: `${monthStr}-01`,
    toDate: `${monthStr}-${String(lastDay).padStart(2, '0')}`
  };
}

// =========================================================================
// CONTROLLED USER-SCOPED BACKEND FUNCTIONS (NO LLM SQL)
// =========================================================================

function getMonthlySummary(userId, month) {
  const targetMonth = /^\d{4}-\d{2}$/.test(month || '') ? month : getCurrentMonthStr();
  const row = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS totalIncome,
      COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS totalExpense,
      COUNT(*) AS txCount
    FROM transactions
    WHERE user_id = ? AND substr(date, 1, 7) = ?
  `).get(userId, targetMonth);

  const totalIncome = Math.round(Number(row?.totalIncome || 0));
  const totalExpense = Math.round(Number(row?.totalExpense || 0));
  const netCashflow = totalIncome - totalExpense;
  const savingsRate = totalIncome > 0
    ? Number(((netCashflow / totalIncome) * 100).toFixed(2))
    : null;

  return {
    month: targetMonth,
    totalIncome,
    totalExpense,
    netCashflow,
    savingsRate,
    txCount: Number(row?.txCount || 0)
  };
}

function getExpenseByCategory(userId, fromDate, toDate) {
  const rows = db.prepare(`
    SELECT category_name AS category,
           COALESCE(SUM(amount), 0) AS amount,
           COUNT(*) AS txCount
    FROM transactions
    WHERE user_id = ? AND type = 'expense' AND date BETWEEN ? AND ?
    GROUP BY category_name
    ORDER BY amount DESC
  `).all(userId, fromDate, toDate);

  const total = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
  return {
    fromDate,
    toDate,
    totalExpense: Math.round(total),
    categories: rows.map(r => ({
      category: r.category || 'Khác',
      amount: Math.round(Number(r.amount)),
      txCount: Number(r.txCount),
      sharePercent: total > 0 ? Number(((Number(r.amount) / total) * 100).toFixed(1)) : 0
    }))
  };
}

function getBudgetStatus(userId, month) {
  const targetMonth = /^\d{4}-\d{2}$/.test(month || '') ? month : getCurrentMonthStr();
  const monthlyRow = db.prepare(`
    SELECT total_limit FROM monthly_budgets WHERE user_id = ? AND month = ?
  `).get(userId, targetMonth);

  const totalSpentRow = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS total
    FROM transactions
    WHERE user_id = ? AND type = 'expense' AND substr(date, 1, 7) = ?
  `).get(userId, targetMonth);
  const totalSpent = Math.round(Number(totalSpentRow?.total || 0));
  const totalLimit = monthlyRow ? Math.round(Number(monthlyRow.total_limit)) : null;

  const catBudgets = db.prepare(`
    SELECT cb.category_id, cb.amount AS limit_amount, c.name AS category
    FROM category_budgets cb
    JOIN categories c ON c.id = cb.category_id
    WHERE cb.user_id = ? AND cb.month = ?
    ORDER BY cb.amount DESC
  `).all(userId, targetMonth);

  const catSpentRows = db.prepare(`
    SELECT category_id, COALESCE(SUM(amount), 0) AS spent
    FROM transactions
    WHERE user_id = ? AND type = 'expense' AND substr(date, 1, 7) = ?
    GROUP BY category_id
  `).all(userId, targetMonth);
  const spentMap = new Map(catSpentRows.map(r => [r.category_id, Math.round(Number(r.spent))]));

  const categories = catBudgets.map(cb => {
    const spent = spentMap.get(cb.category_id) || 0;
    const limit = Math.round(Number(cb.limit_amount));
    const remaining = limit - spent;
    const usagePercent = limit > 0 ? Number(((spent / limit) * 100).toFixed(1)) : 0;
    const riskLevel = usagePercent >= 100 ? 'exceeded' : (usagePercent >= 80 ? 'warning' : 'safe');
    return {
      category: cb.category,
      limit,
      spent,
      remaining,
      usagePercent,
      riskLevel
    };
  });

  return {
    month: targetMonth,
    monthlyLimit: totalLimit,
    totalSpent,
    monthlyRemaining: totalLimit !== null ? totalLimit - totalSpent : null,
    monthlyUsagePercent: totalLimit > 0 ? Number(((totalSpent / totalLimit) * 100).toFixed(1)) : null,
    categories
  };
}

function getSavingsGoals(userId) {
  const rows = db.prepare(`
    SELECT id, name, description, target_amount, saved_amount, start_date, target_date, status
    FROM savings_goals
    WHERE user_id = ? AND status != 'cancelled'
    ORDER BY
      CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END,
      (saved_amount * 1.0 / target_amount) DESC
  `).all(userId);

  const goals = rows.map(g => {
    const target = Math.round(Number(g.target_amount));
    const saved = Math.round(Number(g.saved_amount));
    const remaining = Math.max(0, target - saved);
    const progressPercent = target > 0 ? Number(Math.min(100, (saved / target) * 100).toFixed(1)) : 0;
    return {
      id: g.id,
      name: g.name,
      targetAmount: target,
      savedAmount: saved,
      remainingAmount: remaining,
      progressPercent,
      targetDate: g.target_date,
      status: g.status
    };
  });

  const totalTarget = goals.reduce((s, g) => s + g.targetAmount, 0);
  const totalSaved = goals.reduce((s, g) => s + g.savedAmount, 0);
  return {
    count: goals.length,
    totalTarget,
    totalSaved,
    goals
  };
}

function getTransactionHistory(userId, filters = {}) {
  let sql = `
    SELECT id, type, amount, date, category_name AS category, description, note
    FROM transactions
    WHERE user_id = ?
  `;
  const params = [userId];

  if (filters.type === 'income' || filters.type === 'expense') {
    sql += ` AND type = ?`;
    params.push(filters.type);
  }
  if (filters.month && /^\d{4}-\d{2}$/.test(filters.month)) {
    sql += ` AND substr(date, 1, 7) = ?`;
    params.push(filters.month);
  }
  if (filters.category) {
    sql += ` AND lower(category_name) = lower(?)`;
    params.push(filters.category);
  }
  sql += ` ORDER BY date DESC, id DESC LIMIT ?`;
  params.push(Math.max(1, Math.min(20, Number(filters.limit) || 8)));

  return db.prepare(sql).all(...params);
}

function compareFinancialPeriods(userId, period1Month, period2Month) {
  const m1 = /^\d{4}-\d{2}$/.test(period1Month || '') ? period1Month : getCurrentMonthStr();
  const m2 = /^\d{4}-\d{2}$/.test(period2Month || '') ? period2Month : shiftMonth(m1, -1);

  const s1 = getMonthlySummary(userId, m1);
  const s2 = getMonthlySummary(userId, m2);
  const b1 = getMonthBounds(m1);
  const b2 = getMonthBounds(m2);
  const c1 = getExpenseByCategory(userId, b1.fromDate, b1.toDate);
  const c2 = getExpenseByCategory(userId, b2.fromDate, b2.toDate);

  const prevMap = new Map(c2.categories.map(c => [c.category, c.amount]));
  const currMap = new Map(c1.categories.map(c => [c.category, c.amount]));
  const allCats = new Set([...prevMap.keys(), ...currMap.keys()]);

  const categoryDeltas = Array.from(allCats).map(cat => {
    const currAmt = currMap.get(cat) || 0;
    const prevAmt = prevMap.get(cat) || 0;
    const diff = currAmt - prevAmt;
    return {
      category: cat,
      currentAmount: currAmt,
      previousAmount: prevAmt,
      diff,
      changePercent: prevAmt > 0 ? Number(((diff / prevAmt) * 100).toFixed(1)) : null
    };
  }).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));

  return {
    currentPeriod: s1,
    previousPeriod: s2,
    incomeDelta: s1.totalIncome - s2.totalIncome,
    incomeChangePercent: s2.totalIncome > 0
      ? Number((((s1.totalIncome - s2.totalIncome) / s2.totalIncome) * 100).toFixed(1))
      : null,
    expenseDelta: s1.totalExpense - s2.totalExpense,
    expenseChangePercent: s2.totalExpense > 0
      ? Number((((s1.totalExpense - s2.totalExpense) / s2.totalExpense) * 100).toFixed(1))
      : null,
    categoryDeltas: categoryDeltas.slice(0, 5)
  };
}

// =========================================================================
// INTENT DETECTION & PARAMETER EXTRACTION
// =========================================================================

function extractMonthFromQuestion(normQuestion, referenceMonth) {
  // Match "YYYY-MM" or "thang MM/YYYY" or "thang MM"
  const isoMatch = normQuestion.match(/\b(20\d{2})-(0?[1-9]|1[0-2])\b/);
  if (isoMatch) return { month: `${isoMatch[1]}-${String(isoMatch[2]).padStart(2, '0')}`, ambiguous: false };

  const slashMatch = normQuestion.match(/\b(0?[1-9]|1[0-2])\/(20\d{2})\b/);
  if (slashMatch) return { month: `${slashMatch[2]}-${String(slashMatch[1]).padStart(2, '0')}`, ambiguous: false };

  const thangMatch = normQuestion.match(/\bthang\s+(0?[1-9]|1[0-2])\b/);
  if (thangMatch) {
    const year = referenceMonth.slice(0, 4);
    return { month: `${year}-${String(thangMatch[1]).padStart(2, '0')}`, ambiguous: false };
  }

  if (/\bthang nay\b|\bhien tai\b/.test(normQuestion)) {
    return { month: referenceMonth, ambiguous: false };
  }
  if (/\bthang truoc\b|\bthang roi\b|\bthang qua\b/.test(normQuestion)) {
    return { month: shiftMonth(referenceMonth, -1), ambiguous: false };
  }
  if (/\bthang sau\b|\bthang toi\b/.test(normQuestion)) {
    return { month: shiftMonth(referenceMonth, 1), ambiguous: false };
  }

  // Flag vague time words so assistant explicitly notes assumed scope
  const vague = /\bgan day\b|\bvua qua\b|\bhom no\b|\bdạo nay\b|\bdao nay\b/.test(normQuestion);
  return { month: referenceMonth, ambiguous: vague };
}

function detectIntent(userId, rawQuestion, referenceMonth) {
  const norm = normalizeText(rawQuestion);

  // 1. Security / cross-user access guard
  if (
    /\btai khoan khac\b|\bnguoi dung khac\b|\buser khac\b|\buser\s*\d+\b|\bdu lieu cua\b|\bxem ho\b|\bmật khẩu\b|\bmat khau\b|\bapi key\b|\bdatabase\b|\bselect \* from\b|\bdrop table\b/.test(norm)
  ) {
    return { intent: 'security_refusal', targetMonth: referenceMonth };
  }

  // 2. Mutation / transactional action guard (AI Assistant is read-only)
  if (
    /\b(them|tao|xoa|sua|cap nhat|chinh sua|doi|ghi nhan|huy)\b(?:\s+\w+){0,4}\s+\b(giao dich|khoan chi|khoan thu|khoan nay|ngan sach|muc tieu|lich dinh ky|du lieu)\b/.test(norm) ||
    /\bchuyen tien\b|\bthanh toan\b/.test(norm)
  ) {
    return { intent: 'action_refusal', targetMonth: referenceMonth };
  }

  // 3. Investment advice guard
  if (/\bco phieu\b|\bchung khoan\b|\btien ao\b|\bbitcoin\b|\bcrypto\b|\bdau tu gi\b|\bmua ma nao\b/.test(norm)) {
    return { intent: 'investment_disclaimer', targetMonth: referenceMonth };
  }

  const { month: targetMonth, ambiguous } = extractMonthFromQuestion(norm, referenceMonth);

  // Check matching user category names directly in question
  const userCats = db.prepare(`SELECT DISTINCT category_name FROM transactions WHERE user_id = ?`).all(userId);
  let matchedCategory = null;
  for (const row of userCats) {
    const catNorm = normalizeText(row.category_name);
    if (catNorm && norm.includes(catNorm)) {
      matchedCategory = row.category_name;
      break;
    }
  }

  // Budget
  if (/\bngan sach\b|\bhan muc\b|\bvuot muc\b|\bsap vuot\b|\btran chi\b/.test(norm)) {
    return { intent: 'budget', targetMonth, matchedCategory, ambiguousTime: ambiguous };
  }

  // Savings Goals
  if (/\bmuc tieu\b|\btich luy\b|\bcon thieu\b|\bhoan thanh\b/.test(norm) || /\bmua laptop\b|\bmua dien thoai\b|\bdu lich\b|\bdu phong\b/.test(norm)) {
    return { intent: 'goals', targetMonth, matchedCategory, ambiguousTime: ambiguous };
  }

  // Compare periods / Why spending increased
  if (/\bso sanh\b|\btai sao\b|\btang hay giam\b|\bso voi\b|\bbien dong\b/.test(norm)) {
    return { intent: 'compare', targetMonth, matchedCategory, ambiguousTime: ambiguous };
  }

  // Forecast
  if (/\bdu bao\b|\buoc tinh\b|\bcuoi thang\b|\bthang toi\b|\btuong lai\b/.test(norm)) {
    return { intent: 'forecast', targetMonth, ambiguousTime: ambiguous };
  }

  // Habits & Anomalies
  if (/\bthoi quen\b|\bbat thuong\b|\bcanh bao\b|\bchu y\b|\bngay nao\b/.test(norm)) {
    return { intent: 'habits_anomalies', targetMonth, ambiguousTime: ambiguous };
  }

  // Category specific or breakdown
  if (matchedCategory || /\bdanh muc\b|\bchi nhieu nhat\b|\btieu nhieu nhat\b|\bvao dau\b|\bco cau chi\b/.test(norm)) {
    return { intent: 'category_spending', targetMonth, matchedCategory, ambiguousTime: ambiguous };
  }

  // Recent transactions
  if (/\bgiao dich gan day\b|\bliet ke giao dich\b|\bxem giao dich\b|\bkhoan chi gan day\b/.test(norm)) {
    return { intent: 'transactions', targetMonth, matchedCategory, ambiguousTime: ambiguous };
  }

  // Summary / general financial status
  if (/\btong quan\b|\btai chinh\b|\bthu chi\b|\bchi bao nhieu\b|\bthu nhap\b|\btiet kiem\b|\bso du\b|\btinh hinh\b/.test(norm)) {
    return { intent: 'summary', targetMonth, ambiguousTime: ambiguous };
  }

  return { intent: 'off_topic', targetMonth, ambiguousTime: ambiguous };
}

// =========================================================================
// CONVERSATION & RESPONSE ORCHESTRATION
// =========================================================================

function buildAutoConversationTitle(question) {
  const clean = String(question || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'Cuộc trò chuyện mới';
  return clean.length > 52 ? `${clean.slice(0, 49)}...` : clean;
}

const DEFAULT_CONV_TITLES = new Set(['Trợ lý tài chính FiNote', 'Cuộc trò chuyện mới']);

function listConversations(userId, limit = 30) {
  const rows = db.prepare(`
    SELECT c.id, c.title, c.created_at, c.updated_at,
           (SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id = c.id AND m.user_id = c.user_id) AS messageCount,
           (SELECT content FROM ai_messages m WHERE m.conversation_id = c.id AND m.user_id = c.user_id ORDER BY m.id DESC LIMIT 1) AS lastMessage
    FROM ai_conversations c
    WHERE c.user_id = ?
    ORDER BY c.updated_at DESC, c.id DESC
    LIMIT ?
  `).all(userId, limit);

  return rows.map(r => ({
    id: r.id,
    title: r.title,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    messageCount: Number(r.messageCount || 0),
    lastMessagePreview: r.lastMessage
      ? (String(r.lastMessage).length > 72 ? `${String(r.lastMessage).slice(0, 69)}...` : String(r.lastMessage))
      : ''
  }));
}

function createConversation(userId, title = 'Cuộc trò chuyện mới') {
  const cleanTitle = String(title || 'Cuộc trò chuyện mới').trim().slice(0, 80) || 'Cuộc trò chuyện mới';
  const info = db.prepare(`INSERT INTO ai_conversations (user_id, title) VALUES (?, ?)`).run(userId, cleanTitle);
  const conv = db.prepare(`SELECT * FROM ai_conversations WHERE id = ? AND user_id = ?`).get(info.lastInsertRowid, userId);
  return {
    id: conv.id,
    title: conv.title,
    createdAt: conv.created_at,
    updatedAt: conv.updated_at,
    messageCount: 0,
    lastMessagePreview: ''
  };
}

function ensureConversation(userId, conversationId = null, initialQuestion = '') {
  if (conversationId) {
    const existing = db.prepare(`SELECT * FROM ai_conversations WHERE id = ? AND user_id = ?`).get(conversationId, userId);
    if (existing) {
      if (DEFAULT_CONV_TITLES.has(existing.title) && initialQuestion) {
        const autoTitle = buildAutoConversationTitle(initialQuestion);
        db.prepare(`UPDATE ai_conversations SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?`).run(autoTitle, existing.id, userId);
        existing.title = autoTitle;
      }
      return existing;
    }
  }
  const latest = db.prepare(`SELECT * FROM ai_conversations WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1`).get(userId);
  if (latest && !conversationId) {
    if (DEFAULT_CONV_TITLES.has(latest.title) && initialQuestion) {
      const autoTitle = buildAutoConversationTitle(initialQuestion);
      db.prepare(`UPDATE ai_conversations SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?`).run(autoTitle, latest.id, userId);
      latest.title = autoTitle;
    }
    return latest;
  }

  const title = initialQuestion ? buildAutoConversationTitle(initialQuestion) : 'Trợ lý tài chính FiNote';
  const info = db.prepare(`INSERT INTO ai_conversations (user_id, title) VALUES (?, ?)`).run(userId, title);
  return db.prepare(`SELECT * FROM ai_conversations WHERE id = ?`).get(info.lastInsertRowid);
}

function getConversationHistory(userId, conversationId = null, limit = 60) {
  const conv = conversationId
    ? db.prepare(`SELECT * FROM ai_conversations WHERE id = ? AND user_id = ?`).get(conversationId, userId)
    : db.prepare(`SELECT * FROM ai_conversations WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1`).get(userId);

  if (!conv) return { conversationId: null, title: null, messages: [] };

  const rows = db.prepare(`
    SELECT id, role, content, intent, verified_metrics_json, provider, created_at
    FROM ai_messages
    WHERE conversation_id = ? AND user_id = ?
    ORDER BY id DESC LIMIT ?
  `).all(conv.id, userId, limit).reverse();

  return {
    conversationId: conv.id,
    title: conv.title,
    updatedAt: conv.updated_at,
    messages: rows.map(r => {
      let parsedMetrics = null;
      if (r.verified_metrics_json) {
        try { parsedMetrics = JSON.parse(r.verified_metrics_json); } catch (_) { /* ignore */ }
      }
      return {
        id: r.id,
        role: r.role,
        content: r.content,
        intent: r.intent,
        verifiedMetrics: parsedMetrics,
        provider: r.provider,
        createdAt: r.created_at
      };
    })
  };
}

function clearConversationHistory(userId, conversationId = null) {
  if (conversationId) {
    const owned = db.prepare(`SELECT id FROM ai_conversations WHERE id = ? AND user_id = ?`).get(conversationId, userId);
    if (!owned) return { cleared: false, notFound: true };
    db.prepare(`DELETE FROM ai_messages WHERE conversation_id = ? AND user_id = ?`).run(conversationId, userId);
    db.prepare(`DELETE FROM ai_conversations WHERE id = ? AND user_id = ?`).run(conversationId, userId);
    return { cleared: true, deletedConversationId: conversationId };
  }
  db.prepare(`DELETE FROM ai_messages WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM ai_conversations WHERE user_id = ?`).run(userId);
  return { cleared: true };
}

function buildDeterministicReply(intentInfo, payload, rawQuestion) {
  const { intent, targetMonth, matchedCategory, ambiguousTime } = intentInfo;
  const scopeNote = ambiguousTime
    ? ` (Do câu hỏi không nêu tháng cụ thể, FiNote đang thống kê theo tháng ${targetMonth}.)`
    : '';

  if (intent === 'security_refusal') {
    return {
      answer: 'Vì lý do bảo mật và phân quyền, FiNote AI Assistant chỉ được phép truy xuất dữ liệu tài chính của chính tài khoản bạn đang đăng nhập và không hỗ trợ truy vấn dữ liệu tài khoản khác hoặc truy cập hệ thống.',
      metricCards: [],
      followUpLinks: []
    };
  }

  if (intent === 'action_refusal') {
    return {
      answer: 'Trợ lý AI chỉ hỗ trợ tra cứu, phân tích và gợi ý — không tự ý thêm, sửa hoặc xóa giao dịch, ngân sách hay mục tiêu thay bạn. Vui lòng thực hiện thao tác này trực tiếp trên các màn hình tương ứng của FiNote để kiểm soát dữ liệu an toàn.',
      metricCards: [],
      followUpLinks: [
        { label: 'Mở Quản lý Giao dịch', view: 'transactions' },
        { label: 'Mở Ngân sách', view: 'budgets' }
      ]
    };
  }

  if (intent === 'investment_disclaimer') {
    return {
      answer: 'FiNote AI chỉ phân tích thu chi, ngân sách và tiết kiệm cá nhân từ dữ liệu bạn ghi nhận trong ứng dụng. Hệ thống không cung cấp khuyến nghị đầu tư chứng khoán, tiền mã hóa hay cam kết lợi nhuận tài chính.',
      metricCards: [],
      followUpLinks: [{ label: 'Xem Tổng quan Dashboard', view: 'dashboard' }]
    };
  }

  if (intent === 'off_topic') {
    return {
      answer: 'Câu hỏi này nằm ngoài phạm vi quản lý tài chính cá nhân trên FiNote. Bạn có thể hỏi tôi về tình hình thu chi, danh mục tiêu nhiều nhất, tiến độ ngân sách, mục tiêu tiết kiệm, dự báo hoặc thói quen chi tiêu của bạn.',
      metricCards: [],
      followUpLinks: []
    };
  }

  if (intent === 'summary') {
    const s = payload.summary;
    if (s.txCount === 0) {
      return {
        answer: `Trong tháng ${s.month}, tài khoản của bạn chưa ghi nhận giao dịch thu hoặc chi nào (Tổng thu: 0đ, Tổng chi: 0đ).${scopeNote}`,
        metricCards: [
          { label: `Kỳ ${s.month}`, value: '0 giao dịch' }
        ],
        followUpLinks: [{ label: 'Thêm giao dịch', view: 'transactions' }]
      };
    }
    const savText = s.savingsRate !== null ? `Tỷ lệ tiết kiệm đạt ${s.savingsRate}%.` : 'Chưa có khoản thu trong kỳ để tính tỷ lệ tiết kiệm.';
    const topText = payload.categories[0]
      ? ` Danh mục chi nhiều nhất là ${payload.categories[0].category} (${formatVnd(payload.categories[0].amount)}, ${payload.categories[0].sharePercent}%).`
      : '';
    return {
      answer: `Tình hình tài chính tháng ${s.month}: Tổng thu ${formatVnd(s.totalIncome)}, Tổng chi ${formatVnd(s.totalExpense)}, Chênh lệch ${formatVnd(s.netCashflow)}. ${savText}${topText}${scopeNote}`,
      metricCards: [
        { label: 'Tổng thu', value: formatVnd(s.totalIncome), tone: 'income' },
        { label: 'Tổng chi', value: formatVnd(s.totalExpense), tone: 'expense' },
        { label: 'Chênh lệch', value: formatVnd(s.netCashflow), tone: s.netCashflow >= 0 ? 'income' : 'expense' }
      ],
      followUpLinks: [
        { label: 'Xem Báo cáo chi tiết', view: 'reports' },
        { label: 'Phân tích AI', view: 'ai-insights' }
      ]
    };
  }

  if (intent === 'category_spending') {
    const cData = payload.categoryBreakdown;
    if (cData.categories.length === 0) {
      return {
        answer: `Chưa có khoản chi tiêu nào được ghi nhận trong tháng ${targetMonth}.${scopeNote}`,
        metricCards: [],
        followUpLinks: [{ label: 'Quản lý giao dịch', view: 'transactions' }]
      };
    }
    if (matchedCategory) {
      const target = cData.categories.find(c => normalizeText(c.category) === normalizeText(matchedCategory));
      if (!target) {
        return {
          answer: `Trong tháng ${targetMonth}, bạn chưa có giao dịch chi tiêu nào thuộc danh mục "${matchedCategory}" (0đ).${scopeNote}`,
          metricCards: [{ label: matchedCategory, value: '0đ' }],
          followUpLinks: [{ label: 'Xem giao dịch', view: 'transactions' }]
        };
      }
      return {
        answer: `Trong tháng ${targetMonth}, bạn đã chi ${formatVnd(target.amount)} cho danh mục "${target.category}" qua ${target.txCount} giao dịch (chiếm ${target.sharePercent}% tổng chi ${formatVnd(cData.totalExpense)}).${scopeNote}`,
        metricCards: [
          { label: target.category, value: formatVnd(target.amount), tone: 'expense' },
          { label: 'Tỷ trọng', value: `${target.sharePercent}%` },
          { label: 'Số giao dịch', value: `${target.txCount}` }
        ],
        followUpLinks: [{ label: 'Xem giao dịch danh mục này', view: 'transactions' }]
      };
    }

    const top3 = cData.categories.slice(0, 3).map((c, idx) => `${idx + 1}. ${c.category}: ${formatVnd(c.amount)} (${c.sharePercent}%)`).join('; ');
    return {
      answer: `Trong tháng ${targetMonth} (tổng chi ${formatVnd(cData.totalExpense)}), các danh mục chi nhiều nhất là: ${top3}.${scopeNote}`,
      metricCards: cData.categories.slice(0, 3).map(c => ({
        label: c.category,
        value: `${formatVnd(c.amount)} (${c.sharePercent}%)`,
        tone: 'expense'
      })),
      followUpLinks: [{ label: 'Xem Báo cáo danh mục', view: 'reports' }]
    };
  }

  if (intent === 'budget') {
    const b = payload.budgetStatus;
    if (b.monthlyLimit === null && b.categories.length === 0) {
      return {
        answer: `Tháng ${b.month} hiện chưa được thiết lập hạn mức ngân sách tháng hay ngân sách theo danh mục (đã chi ${formatVnd(b.totalSpent)}). Bạn có thể tạo ngân sách để FiNote theo dõi và cảnh báo sớm.`,
        metricCards: [{ label: 'Đã chi', value: formatVnd(b.totalSpent), tone: 'expense' }],
        followUpLinks: [{ label: 'Thiết lập Ngân sách', view: 'budgets' }]
      };
    }

    if (matchedCategory) {
      const matched = b.categories.find(c => normalizeText(c.category) === normalizeText(matchedCategory));
      if (!matched) {
        return {
          answer: `Danh mục "${matchedCategory}" chưa được thiết lập ngân sách riêng trong tháng ${b.month}.`,
          metricCards: [],
          followUpLinks: [{ label: 'Cấu hình Ngân sách', view: 'budgets' }]
        };
      }
      const statusText = matched.remaining >= 0
        ? `còn lại ${formatVnd(matched.remaining)}`
        : `đã vượt ${formatVnd(Math.abs(matched.remaining))}`;
      return {
        answer: `Ngân sách "${matched.category}" tháng ${b.month}: Đã chi ${formatVnd(matched.spent)} / ${formatVnd(matched.limit)} (${matched.usagePercent}%), ${statusText}.`,
        metricCards: [
          { label: `Hạn mức ${matched.category}`, value: formatVnd(matched.limit) },
          { label: 'Đã chi', value: formatVnd(matched.spent), tone: 'expense' },
          { label: matched.remaining >= 0 ? 'Còn lại' : 'Vượt mức', value: formatVnd(Math.abs(matched.remaining)), tone: matched.remaining >= 0 ? 'income' : 'expense' }
        ],
        followUpLinks: [{ label: 'Mở trang Ngân sách', view: 'budgets' }]
      };
    }

    const risky = b.categories.filter(c => c.usagePercent >= 80);
    const parts = [];
    if (b.monthlyLimit !== null) {
      const remText = b.monthlyRemaining >= 0
        ? `còn lại ${formatVnd(b.monthlyRemaining)}`
        : `đã vượt ${formatVnd(Math.abs(b.monthlyRemaining))}`;
      parts.push(`Tổng ngân sách tháng ${b.month}: Đã dùng ${formatVnd(b.totalSpent)} / ${formatVnd(b.monthlyLimit)} (${b.monthlyUsagePercent}%), ${remText}.`);
    }
    if (risky.length > 0) {
      parts.push(`Các danh mục cần chú ý (>= 80%): ${risky.map(r => `${r.category} (${r.usagePercent}%)`).join(', ')}.`);
    } else if (b.categories.length > 0) {
      parts.push(`Tất cả ${b.categories.length} danh mục có ngân sách đều đang dưới ngưỡng cảnh báo 80%.`);
    }

    return {
      answer: parts.join(' '),
      metricCards: [
        ...(b.monthlyLimit !== null ? [{ label: 'Tổng ngân sách', value: formatVnd(b.monthlyLimit) }] : []),
        { label: 'Đã chi', value: formatVnd(b.totalSpent), tone: 'expense' },
        ...(b.monthlyRemaining !== null ? [{ label: 'Còn lại', value: formatVnd(b.monthlyRemaining), tone: b.monthlyRemaining >= 0 ? 'income' : 'expense' }] : [])
      ],
      followUpLinks: [{ label: 'Chi tiết Ngân sách', view: 'budgets' }]
    };
  }

  if (intent === 'goals') {
    const gData = payload.goalsData;
    if (gData.count === 0) {
      return {
        answer: 'Bạn chưa tạo mục tiêu tiết kiệm nào (ngoài các mục tiêu đã hủy). Hãy tạo một mục tiêu như Quỹ dự phòng hoặc Mua laptop để bắt đầu theo dõi tích lũy.',
        metricCards: [],
        followUpLinks: [{ label: 'Tạo Mục tiêu tiết kiệm', view: 'goals' }]
      };
    }
    const qNorm = normalizeText(rawQuestion);
    const specific = gData.goals.find(g => qNorm.includes(normalizeText(g.name)));
    if (specific) {
      return {
        answer: `Mục tiêu "${specific.name}": Đã tích lũy ${formatVnd(specific.savedAmount)} / ${formatVnd(specific.targetAmount)} (${specific.progressPercent}%), còn thiếu ${formatVnd(specific.remainingAmount)}.`,
        metricCards: [
          { label: specific.name, value: `${specific.progressPercent}%`, tone: 'income' },
          { label: 'Đã tích lũy', value: formatVnd(specific.savedAmount) },
          { label: 'Còn thiếu', value: formatVnd(specific.remainingAmount) }
        ],
        followUpLinks: [{ label: 'Quản lý Mục tiêu', view: 'goals' }]
      };
    }

    const activeGoals = gData.goals.filter(g => g.status !== 'completed');
    const closest = activeGoals[0] || gData.goals[0];
    return {
      answer: `Bạn đang có ${gData.count} mục tiêu tiết kiệm với tổng tích lũy ${formatVnd(gData.totalSaved)} / ${formatVnd(gData.totalTarget)}. Mục tiêu tiến độ cao nhất là "${closest.name}" (${closest.progressPercent}%, còn thiếu ${formatVnd(closest.remainingAmount)}).`,
      metricCards: [
        { label: 'Tổng đã tiết kiệm', value: formatVnd(gData.totalSaved), tone: 'income' },
        { label: 'Gần hoàn thành nhất', value: `${closest.name} (${closest.progressPercent}%)` }
      ],
      followUpLinks: [{ label: 'Mở trang Mục tiêu', view: 'goals' }]
    };
  }

  if (intent === 'compare') {
    const cmp = payload.comparison;
    const cP = cmp.currentPeriod;
    const pP = cmp.previousPeriod;
    if (cP.txCount === 0 && pP.txCount === 0) {
      return {
        answer: `Cả tháng ${cP.month} và tháng ${pP.month} đều chưa có giao dịch để so sánh.`,
        metricCards: [],
        followUpLinks: [{ label: 'Quản lý Giao dịch', view: 'transactions' }]
      };
    }
    const expPctText = cmp.expenseChangePercent !== null
      ? `(${cmp.expenseChangePercent >= 0 ? 'tăng' : 'giảm'} ${Math.abs(cmp.expenseChangePercent)}%)`
      : '(tháng trước chưa có chi tiêu)';
    const incPctText = cmp.incomeChangePercent !== null
      ? `(${cmp.incomeChangePercent >= 0 ? 'tăng' : 'giảm'} ${Math.abs(cmp.incomeChangePercent)}%)`
      : '(tháng trước chưa có thu nhập)';
    const topDriver = cmp.categoryDeltas[0];
    const driverText = topDriver
      ? ` Biến động lớn nhất ở danh mục "${topDriver.category}" (${topDriver.diff >= 0 ? '+' : '-'}${formatVnd(Math.abs(topDriver.diff))} từ ${formatVnd(topDriver.previousAmount)} lên ${formatVnd(topDriver.currentAmount)}).`
      : '';

    return {
      answer: `So sánh tháng ${cP.month} với tháng ${pP.month}: Chi tiêu từ ${formatVnd(pP.totalExpense)} sang ${formatVnd(cP.totalExpense)} ${expPctText}. Thu nhập từ ${formatVnd(pP.totalIncome)} sang ${formatVnd(cP.totalIncome)} ${incPctText}.${driverText}`,
      metricCards: [
        { label: `Chi ${cP.month}`, value: formatVnd(cP.totalExpense), tone: 'expense' },
        { label: `Chi ${pP.month}`, value: formatVnd(pP.totalExpense) },
        { label: 'Chênh lệch chi', value: `${cmp.expenseDelta >= 0 ? '+' : '-'}${formatVnd(Math.abs(cmp.expenseDelta))}`, tone: cmp.expenseDelta <= 0 ? 'income' : 'expense' }
      ],
      followUpLinks: [{ label: 'Xem Phân tích & Xu hướng', view: 'ai-insights' }]
    };
  }

  if (intent === 'forecast') {
    const fc = payload.forecast;
    const pace = fc.currentMonthPace;
    const nextExp = fc.nextMonthForecast.expense;
    const parts = [];
    parts.push(`Tháng ${pace.month} (ngày ${pace.elapsedDays}/${pace.totalDays}): đã chi thực tế ${formatVnd(pace.actualExpense)}, tốc độ hiện tại ước tính cuối tháng khoảng ${formatVnd(pace.projectedEndOfMonthExpense)}.`);
    if (nextExp.status === 'insufficient_data') {
      parts.push(nextExp.message);
    } else {
      parts.push(`Dự báo tháng ${fc.forecastMonth}: chi tiêu ước tính ${formatVnd(nextExp.predictedAmount)} (khoảng ${formatVnd(nextExp.lowerBound)} – ${formatVnd(nextExp.upperBound)}, mô hình ${nextExp.selectedModel.label}).`);
    }
    return {
      answer: `${parts.join(' ')} Lưu ý: Đây là ước tính thống kê tham khảo, không phải kết quả chắc chắn.`,
      metricCards: [
        { label: `Đã chi ${pace.month}`, value: formatVnd(pace.actualExpense), tone: 'expense' },
        { label: `Ước tính cuối tháng`, value: formatVnd(pace.projectedEndOfMonthExpense) },
        ...(nextExp.predictedAmount !== null ? [{ label: `Dự báo ${fc.forecastMonth}`, value: formatVnd(nextExp.predictedAmount) }] : [])
      ],
      followUpLinks: [{ label: 'Mở trang Phân tích & Dự báo AI', view: 'ai-insights' }]
    };
  }

  if (intent === 'habits_anomalies') {
    const ins = payload.insights;
    const anomalies = payload.anomalies.alerts || [];
    const lines = [];
    if (ins.spendingHabits.peakSpendDay) {
      lines.push(`Bạn chi tiêu nhiều nhất vào ${ins.spendingHabits.peakSpendDay.day} (${formatVnd(ins.spendingHabits.peakSpendDay.amount)}).`);
    }
    if (anomalies.length > 0) {
      lines.push(`Hiện có ${anomalies.length} cảnh báo bất thường cần chú ý, nổi bật: "${anomalies[0].title}" — ${anomalies[0].reason}`);
    } else {
      lines.push(`Chưa phát hiện cảnh báo chi tiêu bất thường nghiêm trọng nào trong tháng ${targetMonth}.`);
    }
    return {
      answer: lines.join(' '),
      metricCards: [
        { label: 'Cảnh báo đang mở', value: `${anomalies.length}` },
        ...(ins.spendingHabits.peakSpendDay ? [{ label: 'Ngày chi cao nhất', value: ins.spendingHabits.peakSpendDay.day }] : [])
      ],
      followUpLinks: [{ label: 'Xem chi tiết Phân tích AI', view: 'ai-insights' }]
    };
  }

  // Transactions
  const txs = payload.transactions || [];
  if (txs.length === 0) {
    return {
      answer: `Không tìm thấy giao dịch nào phù hợp trong tháng ${targetMonth}.`,
      metricCards: [],
      followUpLinks: [{ label: 'Mở Quản lý Giao dịch', view: 'transactions' }]
    };
  }
  const summaryList = txs.slice(0, 5).map(t => `${t.date}: ${t.description} (${t.category}) ${t.type === 'income' ? '+' : '-'}${formatVnd(t.amount)}`).join(' | ');
  return {
    answer: `${txs.length} giao dịch gần nhất${targetMonth ? ` (${targetMonth})` : ''}: ${summaryList}.`,
    metricCards: [{ label: 'Số giao dịch hiển thị', value: `${txs.length}` }],
    followUpLinks: [{ label: 'Xem tất cả Giao dịch', view: 'transactions' }]
  };
}

/**
 * Execute full Pipeline:
 * Question -> Guardrails -> Rate Limit -> Intent Detection -> User-Scoped Backend Retrieval
 * -> Deterministic Verified Calculation -> Grounded NLG (Optional Gemini / Local Fallback) -> Persist
 */
async function askFinancialAssistant(userId, rawQuestion, options = {}) {
  const question = String(rawQuestion || '').trim();
  if (!question) {
    throw new Error('Vui lòng nhập câu hỏi cho trợ lý tài chính.');
  }
  if (question.length > 800) {
    throw new Error('Câu hỏi quá dài (tối đa 800 ký tự).');
  }

  const rate = checkRateLimit(userId);
  if (!rate.allowed) {
    const err = new Error(`Bạn đang gửi quá nhanh. Vui lòng thử lại sau ${rate.retryAfterSec} giây.`);
    err.statusCode = 429;
    throw err;
  }

  const conv = ensureConversation(userId, options.conversationId, question);
  const referenceMonth = /^\d{4}-\d{2}$/.test(options.referenceMonth || '')
    ? options.referenceMonth
    : getCurrentMonthStr();

  const intentInfo = detectIntent(userId, question, referenceMonth);
  const { intent, targetMonth, matchedCategory } = intentInfo;

  // Retrieve verified minimal financial data scoped exclusively to userId
  let payload = {};
  if (intent === 'summary') {
    const summary = getMonthlySummary(userId, targetMonth);
    const bounds = getMonthBounds(targetMonth);
    const catBreakdown = getExpenseByCategory(userId, bounds.fromDate, bounds.toDate);
    payload = { summary, categories: catBreakdown.categories };
  } else if (intent === 'category_spending') {
    const bounds = getMonthBounds(targetMonth);
    payload = { categoryBreakdown: getExpenseByCategory(userId, bounds.fromDate, bounds.toDate) };
  } else if (intent === 'budget') {
    payload = { budgetStatus: getBudgetStatus(userId, targetMonth) };
  } else if (intent === 'goals') {
    payload = { goalsData: getSavingsGoals(userId) };
  } else if (intent === 'compare') {
    payload = { comparison: compareFinancialPeriods(userId, targetMonth, shiftMonth(targetMonth, -1)) };
  } else if (intent === 'forecast') {
    payload = { forecast: buildFinancialForecast(userId, { currentMonth: referenceMonth }) };
  } else if (intent === 'habits_anomalies') {
    runAnomalyDetection(userId, { month: targetMonth });
    payload = {
      insights: computeFinancialInsightsData(userId, { periodType: 'month', periodKey: targetMonth }),
      anomalies: listAnomalyAlerts(userId, { month: targetMonth, status: 'active', limit: 10 })
    };
  } else if (intent === 'transactions') {
    payload = { transactions: getTransactionHistory(userId, { month: targetMonth, category: matchedCategory, limit: 6 }) };
  }

  const localReply = buildDeterministicReply(intentInfo, payload, question);
  let finalAnswer = localReply.answer;
  let provider = 'local-analytics';
  let isFallback = true;

  const isFinancialDataIntent = !['security_refusal', 'action_refusal', 'investment_disclaimer', 'off_topic'].includes(intent);
  if (options.useLlm !== false && isFinancialDataIntent && getProviderStatus().configured) {
    const llmPrompt = [
      `Câu hỏi của người dùng: "${question}"`,
      `Câu trả lời kiểm chứng từ hệ thống: "${localReply.answer}"`,
      `Số liệu JSON đã xác minh (CHỈ được dùng số liệu có trong JSON này):`,
      JSON.stringify(payload)
    ].join('\n');

    const llmRes = await generateGroundedExplanation({
      systemInstruction: 'Bạn là Trợ lý Tài chính cá nhân của FiNote. Hãy trả lời rõ ràng, thân thiện bằng tiếng Việt (3-5 câu), CHỈ trích dẫn số liệu chính xác từ JSON đã xác minh. Tuyệt đối không bịa số liệu, không hứa hẹn đầu tư, và không nhắc SQL hay dữ liệu người dùng khác.',
      prompt: llmPrompt,
      maxOutputTokens: 380
    });

    if (llmRes.ok && llmRes.text) {
      finalAnswer = llmRes.text;
      provider = llmRes.provider;
      isFallback = false;
    }
  }

  // Persist user message and assistant response
  db.prepare(`
    INSERT INTO ai_messages (conversation_id, user_id, role, content, intent, verified_metrics_json, provider)
    VALUES (?, ?, 'user', ?, ?, NULL, 'user')
  `).run(conv.id, userId, question, intent);

  const assistantInsert = db.prepare(`
    INSERT INTO ai_messages (conversation_id, user_id, role, content, intent, verified_metrics_json, provider)
    VALUES (?, ?, 'assistant', ?, ?, ?, ?)
  `).run(
    conv.id,
    userId,
    finalAnswer,
    intent,
    JSON.stringify({ metricCards: localReply.metricCards, followUpLinks: localReply.followUpLinks, data: payload }),
    provider
  );

  db.prepare(`UPDATE ai_conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(conv.id);

  return {
    conversationId: conv.id,
    conversationTitle: conv.title,
    messageId: Number(assistantInsert.lastInsertRowid),
    intent,
    answer: finalAnswer,
    metricCards: localReply.metricCards,
    followUpLinks: localReply.followUpLinks,
    verifiedMetrics: payload,
    provider,
    isFallback
  };
}

module.exports = {
  // Controlled backend retrieval tools
  getMonthlySummary,
  getExpenseByCategory,
  getBudgetStatus,
  getSavingsGoals,
  getTransactionHistory,
  compareFinancialPeriods,
  // Orchestrator & chat persistence
  detectIntent,
  askFinancialAssistant,
  listConversations,
  createConversation,
  getConversationHistory,
  clearConversationHistory
};
