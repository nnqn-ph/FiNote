const express = require('express');
const dbHelper = require('../database');
const aiEngine = require('../ai_engine');
const budgetsService = require('../services/budgets');

const MAX_BATCH_ITEMS = 50;

function createReceiptRouter({ requireAuth, validateTransactionPayload }) {
  const router = express.Router();
  router.use(requireAuth);

  // ================= SCAN RECEIPT IMAGE (GEMINI MULTIMODAL) =================
  router.post('/ai/scan-receipt', async (req, res) => {
    try {
      const { imageBase64, mimeType, defaultDate } = req.body || {};
      const result = await aiEngine.scanReceiptImage(req.userId, {
        imageBase64,
        mimeType,
        defaultDate
      });

      if (!result.ok) {
        return res.status(result.status || 400).json({
          error: result.error,
          fallbackMode: Boolean(result.fallbackMode),
          reason: result.reason || undefined
        });
      }

      return res.json(result);
    } catch (err) {
      console.error('Receipt scan error:', err.message);
      return res.status(500).json({
        error: 'Lỗi xử lý quét hóa đơn trên máy chủ.',
        fallbackMode: true
      });
    }
  });

  // ================= BATCH INSERT VERIFIED RECEIPT TRANSACTIONS =================
  router.post('/transactions/batch', (req, res) => {
    const rawItems = req.body && req.body.items;
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      return res.status(400).json({ error: 'Danh sách giao dịch cần lưu không được để trống.' });
    }
    if (rawItems.length > MAX_BATCH_ITEMS) {
      return res.status(400).json({ error: `Mỗi lần chỉ lưu tối đa ${MAX_BATCH_ITEMS} giao dịch.` });
    }

    const validatedRows = [];
    for (let i = 0; i < rawItems.length; i++) {
      const check = validateTransactionPayload(rawItems[i]);
      if (check.error) {
        return res.status(400).json({
          error: `Dòng ${i + 1}: ${check.error}`,
          rowIndex: i
        });
      }
      validatedRows.push(check.data);
    }

    const db = dbHelper.db;
    const createdTransactions = [];
    const affectedMonths = new Set();

    db.exec('BEGIN');
    try {
      for (const item of validatedRows) {
        const result = dbHelper.createTransaction(
          req.userId,
          item.type,
          item.amount,
          item.date,
          item.categoryId,
          item.categoryName,
          item.description,
          item.note
        );
        const created = dbHelper.getTransactionById(result.lastInsertRowid, req.userId);
        if (created) createdTransactions.push(created);
        affectedMonths.add(item.date.slice(0, 7));
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      console.error('Batch transaction insert error:', err.message);
      return res.status(500).json({ error: 'Không thể lưu danh sách giao dịch vào cơ sở dữ liệu.' });
    }

    // Reconcile budget & anomaly alerts once per unique affected month
    for (const month of affectedMonths) {
      try { budgetsService.reconcileBudgetAlerts(req.userId, month); } catch (_) { /* non-fatal */ }
      try { aiEngine.runAnomalyDetection(req.userId, { month }); } catch (_) { /* non-fatal */ }
    }

    return res.status(201).json({
      message: `Đã lưu thành công ${createdTransactions.length} giao dịch.`,
      count: createdTransactions.length,
      transactions: createdTransactions,
      monthsAffected: Array.from(affectedMonths)
    });
  });

  return router;
}

module.exports = { createReceiptRouter };
