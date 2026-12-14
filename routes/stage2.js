const express = require('express');
const dbHelper = require('../database');
const budgetsService = require('../services/budgets');
const goalsService = require('../services/goals');
const recurringService = require('../services/recurring');
const reportsService = require('../services/reports');
const importExportService = require('../services/importExport');

function createStage2Router({ requireAuth, isValidDateString, isValidMonthString, getCurrentMonthStr }) {
  const router = express.Router();
  router.use(requireAuth);

  // ================= 1. BUDGETS =================
  router.get('/budgets', (req, res) => {
    const month = req.query.month || getCurrentMonthStr();
    if (!isValidMonthString(month)) {
      return res.status(400).json({ error: 'Tham số tháng không hợp lệ (YYYY-MM).' });
    }
    const overview = budgetsService.getBudgetOverview(req.userId, month);
    const monthsHistory = budgetsService.getBudgetMonthsHistory(req.userId);
    return res.json({ ...overview, monthsHistory });
  });

  router.put('/budgets/monthly', (req, res) => {
    const { month, totalLimit } = req.body || {};
    const targetMonth = month || getCurrentMonthStr();
    if (!isValidMonthString(targetMonth)) {
      return res.status(400).json({ error: 'Tháng không hợp lệ (YYYY-MM).' });
    }
    const parsedLimit = Number(totalLimit);
    if (!Number.isFinite(parsedLimit) || parsedLimit < 0 || parsedLimit > 1_000_000_000_000) {
      return res.status(400).json({ error: 'Tổng ngân sách phải là số hợp lệ (>= 0).' });
    }

    const overview = budgetsService.upsertMonthlyBudget(req.userId, targetMonth, Math.round(parsedLimit));
    return res.json({ message: 'Đã lưu tổng ngân sách tháng.', ...overview });
  });

  router.delete('/budgets/monthly', (req, res) => {
    const month = req.query.month || getCurrentMonthStr();
    if (!isValidMonthString(month)) {
      return res.status(400).json({ error: 'Tháng không hợp lệ (YYYY-MM).' });
    }
    const del = budgetsService.deleteMonthlyBudget(req.userId, month);
    if (!del || del.changes === 0) {
      return res.status(404).json({ error: 'Tháng này chưa thiết lập tổng ngân sách.' });
    }
    const overview = budgetsService.getBudgetOverview(req.userId, month);
    return res.json({ message: 'Đã xóa tổng ngân sách tháng.', ...overview });
  });

  router.put('/budgets/category', (req, res) => {
    const { month, categoryId, amount } = req.body || {};
    const targetMonth = month || getCurrentMonthStr();
    if (!isValidMonthString(targetMonth)) {
      return res.status(400).json({ error: 'Tháng không hợp lệ (YYYY-MM).' });
    }
    const parsedCatId = parseInt(categoryId, 10);
    if (isNaN(parsedCatId) || parsedCatId <= 0) {
      return res.status(400).json({ error: 'Vui lòng chọn danh mục chi tiêu hợp lệ.' });
    }
    const cat = dbHelper.getCategoryById(parsedCatId);
    if (!cat || cat.type !== 'expense') {
      return res.status(400).json({ error: 'Chỉ được thiết lập ngân sách cho danh mục Khoản chi.' });
    }

    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > 1_000_000_000_000) {
      return res.status(400).json({ error: 'Ngân sách danh mục phải lớn hơn 0.' });
    }

    const overview = budgetsService.upsertCategoryBudget(req.userId, targetMonth, parsedCatId, Math.round(parsedAmount));
    return res.json({ message: `Đã lưu ngân sách cho danh mục "${cat.name}".`, ...overview });
  });

  router.delete('/budgets/category/:id', (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id) || id <= 0) {
      return res.status(400).json({ error: 'ID ngân sách không hợp lệ.' });
    }
    const removed = budgetsService.deleteCategoryBudget(req.userId, id);
    if (!removed) {
      return res.status(404).json({ error: 'Không tìm thấy ngân sách danh mục cần xóa.' });
    }
    const overview = budgetsService.getBudgetOverview(req.userId, removed.month);
    return res.json({ message: 'Đã xóa ngân sách danh mục.', ...overview });
  });

  router.post('/budgets/copy', (req, res) => {
    const targetMonth = (req.body && req.body.month) || getCurrentMonthStr();
    if (!isValidMonthString(targetMonth)) {
      return res.status(400).json({ error: 'Tháng đích không hợp lệ.' });
    }
    const result = budgetsService.copyFromPreviousMonth(req.userId, targetMonth);
    if (!result.copied) {
      return res.status(404).json({ error: result.reason });
    }
    return res.json({ message: `Đã sao chép ngân sách từ tháng ${result.prevMonth}.`, ...result.overview });
  });

  router.post('/budgets/alerts/read', (req, res) => {
    const month = (req.body && req.body.month) || getCurrentMonthStr();
    if (!isValidMonthString(month)) {
      return res.status(400).json({ error: 'Tháng không hợp lệ.' });
    }
    budgetsService.markAlertsRead(req.userId, month);
    return res.json({ message: 'Đã đánh dấu đã đọc cảnh báo.' });
  });

  // ================= 2. SAVINGS GOALS & CONTRIBUTIONS =================
  router.get('/goals', (req, res) => {
    const status = req.query.status || 'all';
    if (!['all', 'active', 'completed', 'paused', 'cancelled'].includes(status)) {
      return res.status(400).json({ error: 'Trạng thái lọc không hợp lệ.' });
    }
    return res.json(goalsService.getGoalsOverview(req.userId, status));
  });

  router.get('/goals/:id', (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id) || id <= 0) {
      return res.status(400).json({ error: 'ID mục tiêu không hợp lệ.' });
    }
    const detail = goalsService.getGoalDetail(req.userId, id);
    if (!detail) {
      return res.status(404).json({ error: 'Không tìm thấy mục tiêu tiết kiệm.' });
    }
    return res.json(detail);
  });

  router.post('/goals', (req, res) => {
    const { name, description, targetAmount, initialSavedAmount, startDate, targetDate, icon, color } = req.body || {};
    const trimmedName = String(name || '').trim();
    if (!trimmedName || trimmedName.length > 100) {
      return res.status(400).json({ error: 'Tên mục tiêu không hợp lệ (1–100 ký tự).' });
    }

    const parsedTarget = Number(targetAmount);
    if (!Number.isFinite(parsedTarget) || parsedTarget <= 0 || parsedTarget > 1_000_000_000_000) {
      return res.status(400).json({ error: 'Số tiền mục tiêu phải lớn hơn 0.' });
    }

    const parsedInitial = initialSavedAmount !== undefined && initialSavedAmount !== '' ? Number(initialSavedAmount) : 0;
    if (!Number.isFinite(parsedInitial) || parsedInitial < 0 || parsedInitial > 1_000_000_000_000) {
      return res.status(400).json({ error: 'Số tiền đã tích lũy ban đầu phải >= 0.' });
    }

    if (!isValidDateString(startDate)) {
      return res.status(400).json({ error: 'Ngày bắt đầu không hợp lệ (YYYY-MM-DD).' });
    }
    if (targetDate && !isValidDateString(targetDate)) {
      return res.status(400).json({ error: 'Ngày dự kiến hoàn thành không hợp lệ.' });
    }
    if (targetDate && targetDate < startDate) {
      return res.status(400).json({ error: 'Ngày dự kiến hoàn thành phải sau hoặc bằng ngày bắt đầu.' });
    }

    const created = goalsService.createGoal(req.userId, {
      name: trimmedName,
      description: String(description || '').trim().slice(0, 300),
      targetAmount: Math.round(parsedTarget),
      initialSavedAmount: Math.round(parsedInitial),
      startDate,
      targetDate: targetDate || null,
      icon: String(icon || '🎯').trim() || '🎯',
      color: /^#[0-9a-fA-F]{6}$/.test(String(color || '')) ? color : '#3b82f6'
    });
    return res.status(201).json({ message: 'Đã tạo mục tiêu tiết kiệm mới.', ...created });
  });

  router.put('/goals/:id', (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id) || id <= 0) {
      return res.status(400).json({ error: 'ID mục tiêu không hợp lệ.' });
    }
    const { name, description, targetAmount, startDate, targetDate, icon, color, status } = req.body || {};

    if (name !== undefined && !String(name).trim()) {
      return res.status(400).json({ error: 'Tên mục tiêu không được để trống.' });
    }
    if (targetAmount !== undefined && (!Number.isFinite(Number(targetAmount)) || Number(targetAmount) <= 0)) {
      return res.status(400).json({ error: 'Số tiền mục tiêu phải lớn hơn 0.' });
    }
    if (startDate !== undefined && !isValidDateString(startDate)) {
      return res.status(400).json({ error: 'Ngày bắt đầu không hợp lệ.' });
    }
    if (targetDate && !isValidDateString(targetDate)) {
      return res.status(400).json({ error: 'Ngày dự kiến hoàn thành không hợp lệ.' });
    }
    if (status && !['active', 'completed', 'paused', 'cancelled'].includes(status)) {
      return res.status(400).json({ error: 'Trạng thái mục tiêu không hợp lệ.' });
    }

    const updated = goalsService.updateGoal(req.userId, id, {
      name: name !== undefined ? String(name).trim().slice(0, 100) : undefined,
      description: description !== undefined ? String(description).trim().slice(0, 300) : undefined,
      targetAmount: targetAmount !== undefined ? Math.round(Number(targetAmount)) : undefined,
      startDate,
      targetDate: targetDate !== undefined ? (targetDate || null) : undefined,
      icon,
      color,
      status
    });
    if (!updated) {
      return res.status(404).json({ error: 'Không tìm thấy mục tiêu.' });
    }
    const msg = updated.reopenedFromCompleted
      ? `Đã cập nhật mục tiêu và chuyển lại sang Đang thực hiện do tiến độ dưới 100%.`
      : (updated.justCompleted
          ? `Chúc mừng! Mục tiêu "${updated.goal.name}" đã hoàn thành!`
          : 'Đã cập nhật mục tiêu tiết kiệm.');
    return res.json({ message: msg, ...updated });
  });

  router.delete('/goals/:id', (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id) || id <= 0) {
      return res.status(400).json({ error: 'ID mục tiêu không hợp lệ.' });
    }
    const del = goalsService.deleteGoal(req.userId, id);
    if (!del) {
      return res.status(404).json({ error: 'Không tìm thấy mục tiêu cần xóa.' });
    }
    return res.json({ message: 'Đã xóa mục tiêu tiết kiệm.', ...del });
  });

  router.post('/goals/:id/contributions', (req, res) => {
    const goalId = parseInt(req.params.id, 10);
    if (isNaN(goalId) || goalId <= 0) {
      return res.status(400).json({ error: 'ID mục tiêu không hợp lệ.' });
    }
    const { amount, date, note, linkAsExpense, categoryName } = req.body || {};
    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > 1_000_000_000_000) {
      return res.status(400).json({ error: 'Số tiền đóng góp phải lớn hơn 0.' });
    }
    if (!isValidDateString(date)) {
      return res.status(400).json({ error: 'Ngày đóng góp không hợp lệ (YYYY-MM-DD).' });
    }

    const result = goalsService.addContribution(req.userId, goalId, {
      amount: Math.round(parsedAmount),
      date,
      note: String(note || '').trim().slice(0, 300),
      linkAsExpense: Boolean(linkAsExpense),
      categoryName
    });
    if (result.error) {
      return res.status(result.status || 400).json({ error: result.error });
    }
    return res.status(201).json({
      message: result.justCompleted
        ? `Chúc mừng! Bạn đã hoàn thành mục tiêu "${result.goal.name}"!`
        : (result.resumedFromPaused
            ? `Đã thêm khoản đóng góp và tự động chuyển mục tiêu "${result.goal.name}" sang Đang thực hiện.`
            : 'Đã thêm khoản đóng góp.'),
      ...result
    });
  });

  router.put('/goals/contributions/:contribId', (req, res) => {
    const contribId = parseInt(req.params.contribId, 10);
    if (isNaN(contribId) || contribId <= 0) {
      return res.status(400).json({ error: 'ID đóng góp không hợp lệ.' });
    }
    const { amount, date, note, linkAsExpense, categoryName } = req.body || {};
    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > 1_000_000_000_000) {
      return res.status(400).json({ error: 'Số tiền đóng góp phải lớn hơn 0.' });
    }
    if (!isValidDateString(date)) {
      return res.status(400).json({ error: 'Ngày đóng góp không hợp lệ.' });
    }

    const result = goalsService.updateContribution(req.userId, contribId, {
      amount: Math.round(parsedAmount),
      date,
      note: String(note || '').trim().slice(0, 300),
      linkAsExpense,
      categoryName
    });
    if (result.error) {
      return res.status(result.status || 400).json({ error: result.error });
    }
    return res.json({ message: 'Đã cập nhật khoản đóng góp.', ...result });
  });

  router.delete('/goals/contributions/:contribId', (req, res) => {
    const contribId = parseInt(req.params.contribId, 10);
    if (isNaN(contribId) || contribId <= 0) {
      return res.status(400).json({ error: 'ID đóng góp không hợp lệ.' });
    }
    const result = goalsService.deleteContribution(req.userId, contribId);
    if (result.error) {
      return res.status(result.status || 400).json({ error: result.error });
    }
    return res.json({ message: 'Đã xóa khoản đóng góp.', ...result });
  });

  // ================= 3. RECURRING TRANSACTIONS =================
  function validateRecurringBody(body) {
    const { name, type, amount, categoryName, categoryId, description, note, frequency, startDate, endDate } = body || {};
    const trimmedName = String(name || '').trim();
    if (!trimmedName || trimmedName.length > 100) {
      return { error: 'Tên giao dịch định kỳ không hợp lệ (1–100 ký tự).' };
    }
    if (!['income', 'expense'].includes(type)) {
      return { error: 'Loại giao dịch phải là Khoản thu hoặc Khoản chi.' };
    }
    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > 1_000_000_000_000) {
      return { error: 'Số tiền phải lớn hơn 0.' };
    }
    if (!['daily', 'weekly', 'monthly', 'yearly'].includes(frequency)) {
      return { error: 'Chu kỳ lặp lại không hợp lệ (daily, weekly, monthly, yearly).' };
    }
    if (!isValidDateString(startDate)) {
      return { error: 'Ngày bắt đầu không hợp lệ (YYYY-MM-DD).' };
    }
    if (endDate && !isValidDateString(endDate)) {
      return { error: 'Ngày kết thúc không hợp lệ (YYYY-MM-DD).' };
    }
    if (endDate && endDate < startDate) {
      return { error: 'Ngày kết thúc phải sau hoặc bằng ngày bắt đầu.' };
    }

    let cat = null;
    if (categoryId) cat = dbHelper.getCategoryById(parseInt(categoryId, 10));
    else if (categoryName) cat = dbHelper.getCategoryByName(String(categoryName).trim(), type) || dbHelper.getCategoryByName(String(categoryName).trim());

    if (!cat || cat.type !== type) {
      return { error: 'Danh mục không tồn tại hoặc không khớp với loại Thu/Chi.' };
    }

    return {
      data: {
        name: trimmedName,
        type,
        amount: Math.round(parsedAmount),
        categoryId: cat.id,
        categoryName: cat.name,
        description: String(description || trimmedName).trim().slice(0, 200),
        note: String(note || '').trim().slice(0, 400),
        frequency,
        startDate,
        endDate: endDate || null
      }
    };
  }

  router.get('/recurring', (req, res) => {
    const asOfDate = req.query.asOfDate && isValidDateString(req.query.asOfDate) ? req.query.asOfDate : null;
    return res.json(recurringService.getRecurringOverview(req.userId, asOfDate));
  });

  router.get('/recurring/:id/executions', (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id) || id <= 0) {
      return res.status(400).json({ error: 'ID lịch định kỳ không hợp lệ.' });
    }
    const data = recurringService.getRecurringExecutions(req.userId, id);
    if (!data) {
      return res.status(404).json({ error: 'Không tìm thấy lịch giao dịch định kỳ.' });
    }
    return res.json(data);
  });

  router.post('/recurring', (req, res) => {
    const check = validateRecurringBody(req.body);
    if (check.error) {
      return res.status(400).json({ error: check.error });
    }
    const asOfDate = req.body.asOfDate && isValidDateString(req.body.asOfDate) ? req.body.asOfDate : null;
    const created = recurringService.createRecurring(req.userId, check.data, asOfDate);
    return res.status(201).json({ message: 'Đã tạo lịch giao dịch định kỳ.', ...created });
  });

  router.put('/recurring/:id', (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id) || id <= 0) {
      return res.status(400).json({ error: 'ID lịch định kỳ không hợp lệ.' });
    }
    const check = validateRecurringBody(req.body);
    if (check.error) {
      return res.status(400).json({ error: check.error });
    }
    const updated = recurringService.updateRecurring(req.userId, id, check.data);
    if (!updated) {
      return res.status(404).json({ error: 'Không tìm thấy lịch định kỳ.' });
    }
    return res.json({ message: 'Đã cập nhật lịch giao dịch định kỳ.', schedule: updated });
  });

  router.patch('/recurring/:id/status', (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id) || id <= 0) {
      return res.status(400).json({ error: 'ID lịch định kỳ không hợp lệ.' });
    }
    const { status, asOfDate } = req.body || {};
    if (!['active', 'paused'].includes(status)) {
      return res.status(400).json({ error: 'Trạng thái phải là active hoặc paused.' });
    }
    const validAsOf = asOfDate && isValidDateString(asOfDate) ? asOfDate : null;
    const updated = recurringService.toggleRecurringStatus(req.userId, id, status, validAsOf);
    if (!updated) {
      return res.status(404).json({ error: 'Không tìm thấy lịch định kỳ.' });
    }
    return res.json({
      message: status === 'active' ? 'Đã tiếp tục lịch định kỳ.' : 'Đã tạm dừng lịch định kỳ.',
      schedule: updated
    });
  });

  router.delete('/recurring/:id', (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id) || id <= 0) {
      return res.status(400).json({ error: 'ID lịch định kỳ không hợp lệ.' });
    }
    const del = recurringService.deleteRecurring(req.userId, id);
    if (!del || del.changes === 0) {
      return res.status(404).json({ error: 'Không tìm thấy lịch định kỳ cần xóa.' });
    }
    return res.json({ message: 'Đã xóa lịch giao dịch định kỳ.' });
  });

  router.post('/recurring/process', (req, res) => {
    const asOfDate = req.body?.asOfDate && isValidDateString(req.body.asOfDate) ? req.body.asOfDate : null;
    const result = recurringService.processDueRecurring(req.userId, asOfDate);
    return res.json({ message: `Đã đồng bộ ${result.generatedCount} giao dịch định kỳ đến hạn.`, ...result });
  });

  // ================= 4. ADVANCED REPORTS =================
  router.get('/reports/overview', (req, res) => {
    const { period, month, year, fromDate, toDate } = req.query;
    if (period && !['week', 'month', 'quarter', 'year', 'custom'].includes(period)) {
      return res.status(400).json({ error: 'Chu kỳ báo cáo không hợp lệ.' });
    }
    if (period === 'custom') {
      if (!isValidDateString(fromDate) || !isValidDateString(toDate)) {
        return res.status(400).json({ error: 'Vui lòng chọn ngày bắt đầu và kết thúc hợp lệ.' });
      }
      if (fromDate > toDate) {
        return res.status(400).json({ error: 'Ngày bắt đầu không được lớn hơn ngày kết thúc.' });
      }
    }
    if (month && !isValidMonthString(month)) {
      return res.status(400).json({ error: 'Tham số tháng không hợp lệ.' });
    }

    const report = reportsService.getAdvancedReport(req.userId, { period, month, year, fromDate, toDate });
    return res.json(report);
  });

  // ================= 5. EXPORT & IMPORT DATA =================
  router.get('/export/excel', async (req, res) => {
    try {
      const buffer = await importExportService.buildExcelExport(req.userId, req.query);
      const stamp = new Date().toISOString().slice(0, 10);
      const filename = `finote_report_${stamp}.xlsx`;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('X-Suggested-Filename', filename);
      if (req.query.mode !== 'blob') {
        res.setHeader('Content-Disposition', `attachment; filename=${filename}`);
      }
      return res.send(Buffer.from(buffer));
    } catch (err) {
      return res.status(500).json({ error: 'Lỗi khi xuất tệp Excel: ' + err.message });
    }
  });

  router.get('/export/pdf', async (req, res) => {
    try {
      const buffer = await importExportService.buildPdfExport(req.userId, req.query);
      const stamp = new Date().toISOString().slice(0, 10);
      const filename = `finote_report_${stamp}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('X-Suggested-Filename', filename);
      if (req.query.mode !== 'blob') {
        res.setHeader('Content-Disposition', `attachment; filename=${filename}`);
      }
      return res.send(buffer);
    } catch (err) {
      return res.status(500).json({ error: 'Lỗi khi xuất tệp PDF: ' + err.message });
    }
  });

  router.post('/import/preview', async (req, res) => {
    const { fileName, fileBase64 } = req.body || {};
    if (!fileName || !fileBase64) {
      return res.status(400).json({ error: 'Vui lòng chọn tệp CSV hoặc Excel (.xlsx) để nhập.' });
    }
    try {
      const preview = await importExportService.previewImport(req.userId, { fileName, fileBase64 });
      return res.json(preview);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  router.post('/import/commit', (req, res) => {
    const { rows } = req.body || {};
    try {
      const result = importExportService.commitImport(req.userId, rows);
      if (result.error) {
        return res.status(result.status || 400).json({ error: result.error });
      }
      return res.status(201).json(result);
    } catch (err) {
      return res.status(500).json({ error: 'Lỗi khi nhập dữ liệu: ' + err.message });
    }
  });

  return router;
}

module.exports = { createStage2Router };
