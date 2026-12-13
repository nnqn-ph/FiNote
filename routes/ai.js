const express = require('express');
const aiEngine = require('../ai_engine');

function createAiRouter({ requireAuth, isValidMonthString, getCurrentMonthStr }) {
  const router = express.Router();
  router.use(requireAuth);

  // ================= AI PROVIDER STATUS =================
  router.get('/status', (req, res) => {
    return res.json({ provider: aiEngine.getAiProviderStatus() });
  });

  // ================= MODULE 1: TRANSACTION CATEGORIZATION =================
  router.get('/classify', (req, res) => {
    const desc = typeof req.query.description === 'string' ? req.query.description : '';
    const note = typeof req.query.note === 'string' ? req.query.note : '';
    const type = (req.query.type === 'income' || req.query.type === 'expense') ? req.query.type : null;

    if (!desc.trim() && !note.trim()) {
      return res.json({ result: null });
    }

    const result = aiEngine.classifyTransactionHybrid(desc, {
      userId: req.userId,
      type,
      note
    });
    return res.json({ result });
  });

  router.post('/classify/feedback', (req, res) => {
    const { description, note, type, suggestedCategory, chosenCategory } = req.body || {};
    if (!description || !String(description).trim()) {
      return res.status(400).json({ error: 'Thiếu mô tả giao dịch để ghi nhận phản hồi.' });
    }
    if (!chosenCategory || !String(chosenCategory).trim()) {
      return res.status(400).json({ error: 'Thiếu danh mục được chọn.' });
    }
    if (type !== 'income' && type !== 'expense') {
      return res.status(400).json({ error: 'Loại giao dịch không hợp lệ.' });
    }

    const feedback = aiEngine.recordClassificationFeedback(req.userId, {
      description: String(description).trim(),
      note: typeof note === 'string' ? note.trim() : '',
      type,
      suggestedCategory: suggestedCategory ? String(suggestedCategory).trim() : null,
      chosenCategory: String(chosenCategory).trim()
    });
    return res.status(201).json({ message: 'Đã ghi nhận phản hồi phân loại.', feedback });
  });

  // ================= MODULE 2: ANOMALY DETECTION =================
  router.get('/anomalies', (req, res) => {
    const month = typeof req.query.month === 'string' && req.query.month
      ? req.query.month
      : getCurrentMonthStr();

    if (!isValidMonthString(month)) {
      return res.status(400).json({ error: 'Tham số tháng không hợp lệ (YYYY-MM).' });
    }

    const status = typeof req.query.status === 'string' ? req.query.status : 'active';
    const shouldRefresh = req.query.refresh !== 'false';
    const result = shouldRefresh
      ? aiEngine.runAnomalyDetection(req.userId, { month, status, includeAllMonths: req.query.scope === 'all' })
      : aiEngine.listAnomalyAlerts(req.userId, { month: req.query.scope === 'all' ? null : month, status });

    return res.json({
      month,
      anomalies: result.alerts,
      alerts: result.alerts,
      unreadCount: result.unreadCount
    });
  });

  router.patch('/anomalies/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID cảnh báo không hợp lệ.' });
    }
    const { status } = req.body || {};
    if (!['read', 'dismissed', 'unread'].includes(status)) {
      return res.status(400).json({ error: 'Trạng thái không hợp lệ (read, dismissed, unread).' });
    }
    const updated = aiEngine.updateAnomalyAlertStatus(req.userId, id, status);
    if (!updated) {
      return res.status(404).json({ error: 'Không tìm thấy cảnh báo.' });
    }
    const unreadState = aiEngine.listAnomalyAlerts(req.userId, { status: 'unread', limit: 1 });
    return res.json({
      message: 'Đã cập nhật trạng thái cảnh báo.',
      alert: updated,
      unreadCount: unreadState.unreadCount
    });
  });

  // ================= MODULE 3: FINANCIAL HABITS & SUMMARY =================
  router.get('/insights', async (req, res) => {
    try {
      const periodType = req.query.periodType === 'quarter' ? 'quarter' : 'month';
      const periodKey = typeof req.query.periodKey === 'string' && req.query.periodKey
        ? req.query.periodKey
        : (typeof req.query.month === 'string' && req.query.month ? req.query.month : getCurrentMonthStr());

      if (periodType === 'month' && !isValidMonthString(periodKey)) {
        return res.status(400).json({ error: 'Tham số tháng không hợp lệ (YYYY-MM).' });
      }
      if (periodType === 'quarter' && !/^\d{4}-Q[1-4]$/.test(periodKey)) {
        return res.status(400).json({ error: 'Tham số quý không hợp lệ (YYYY-Q1..Q4).' });
      }

      const useLlm = req.query.useLlm !== 'false';
      const report = await aiEngine.getFinancialInsightsReport(req.userId, {
        periodType,
        periodKey,
        useLlm
      });
      return res.json(report);
    } catch (err) {
      console.error('AI insights error:', err);
      return res.status(500).json({ error: 'Không thể phân tích thói quen tài chính.' });
    }
  });

  router.get('/summary', async (req, res) => {
    try {
      const periodType = req.query.periodType === 'quarter' ? 'quarter' : 'month';
      const periodKey = typeof req.query.periodKey === 'string' && req.query.periodKey
        ? req.query.periodKey
        : getCurrentMonthStr();

      if (periodType === 'month' && !isValidMonthString(periodKey)) {
        return res.status(400).json({ error: 'Tham số tháng không hợp lệ (YYYY-MM).' });
      }
      if (periodType === 'quarter' && !/^\d{4}-Q[1-4]$/.test(periodKey)) {
        return res.status(400).json({ error: 'Tham số quý không hợp lệ (YYYY-Q1..Q4).' });
      }

      const report = await aiEngine.getFinancialInsightsReport(req.userId, {
        periodType,
        periodKey,
        useLlm: req.query.useLlm !== 'false'
      });
      return res.json(report);
    } catch (err) {
      console.error('AI summary error:', err);
      return res.status(500).json({ error: 'Không thể tạo tổng kết tài chính.' });
    }
  });

  // ================= MODULE 4: FORECASTING =================
  router.get('/forecast', (req, res) => {
    const currentMonth = typeof req.query.month === 'string' && req.query.month
      ? req.query.month
      : getCurrentMonthStr();

    if (!isValidMonthString(currentMonth)) {
      return res.status(400).json({ error: 'Tham số tháng không hợp lệ (YYYY-MM).' });
    }

    const forecastMonth = typeof req.query.forecastMonth === 'string' && isValidMonthString(req.query.forecastMonth)
      ? req.query.forecastMonth
      : undefined;

    const forecast = aiEngine.buildFinancialForecast(req.userId, {
      currentMonth,
      forecastMonth
    });
    return res.json({ forecast });
  });

  // ================= MODULE 5: AI FINANCIAL ASSISTANT =================
  router.get('/assistant/conversations', (req, res) => {
    const conversations = aiEngine.listConversations(req.userId);
    return res.json({ conversations });
  });

  router.post('/assistant/conversations', (req, res) => {
    const title = req.body && typeof req.body.title === 'string' ? req.body.title : 'Cuộc trò chuyện mới';
    const conversation = aiEngine.createConversation(req.userId, title);
    return res.status(201).json({ conversation });
  });

  router.get('/assistant/history', (req, res) => {
    const convId = req.query.conversationId ? Number(req.query.conversationId) : null;
    const history = aiEngine.getConversationHistory(req.userId, convId);
    if (convId && !history.conversationId) {
      return res.status(404).json({ error: 'Không tìm thấy cuộc trò chuyện.' });
    }
    return res.json(history);
  });

  router.post('/assistant/chat', async (req, res) => {
    try {
      const { message, conversationId, referenceMonth, useLlm } = req.body || {};
      if (!message || !String(message).trim()) {
        return res.status(400).json({ error: 'Vui lòng nhập câu hỏi.' });
      }
      const refMonth = (typeof referenceMonth === 'string' && isValidMonthString(referenceMonth))
        ? referenceMonth
        : getCurrentMonthStr();

      const reply = await aiEngine.askFinancialAssistant(req.userId, String(message), {
        conversationId: conversationId ? Number(conversationId) : null,
        referenceMonth: refMonth,
        useLlm: useLlm !== false
      });
      return res.json(reply);
    } catch (err) {
      if (err && err.statusCode === 429) {
        return res.status(429).json({ error: err.message });
      }
      return res.status(400).json({ error: err.message || 'Không thể xử lý câu hỏi.' });
    }
  });

  router.delete('/assistant/history', (req, res) => {
    const convId = req.query.conversationId ? Number(req.query.conversationId) : null;
    const result = aiEngine.clearConversationHistory(req.userId, convId);
    if (result.notFound) {
      return res.status(404).json({ error: 'Không tìm thấy cuộc trò chuyện.' });
    }
    return res.json({
      message: convId ? 'Đã xóa cuộc trò chuyện.' : 'Đã xóa toàn bộ lịch sử trò chuyện với Trợ lý AI.',
      deletedConversationId: result.deletedConversationId || null
    });
  });

  return router;
}

module.exports = {
  createAiRouter
};
