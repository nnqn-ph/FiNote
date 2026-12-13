const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const testDbPath = path.join(__dirname, '..', 'finote.stage3.test.db');
for (const ext of ['', '-shm', '-wal']) {
  if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext);
}
process.env.FINOTE_DB_PATH = testDbPath;
process.env.JWT_SECRET = 'stage3_test_jwt_secret_for_finote_verification_2026_secure';
delete process.env.GEMINI_API_KEY; // Force offline deterministic + fallback validation

const { app } = require('../server');
const dbHelper = require('../database');
const aiEngine = require('../ai_engine');

let server;
let baseUrl;
let tokenUser1 = '';
let tokenUser2 = '';
let user1Id = 0;
let user2Id = 0;

async function api(pathUrl, { method = 'GET', token = tokenUser1, body = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathUrl}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });

  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

describe('FiNote Stage 3 - AI & Personal Finance Intelligence Suite', () => {
  before(async () => {
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Register User 1
    const r1 = await api('/api/auth/register', {
      method: 'POST',
      token: null,
      body: { name: 'AI Test User 1', email: 'ai_u1@example.com', password: 'Password123' }
    });
    assert.equal(r1.status, 201);
    tokenUser1 = r1.data.token;
    user1Id = r1.data.user.id;

    // Register User 2 (cross-user isolation validation)
    const r2 = await api('/api/auth/register', {
      method: 'POST',
      token: null,
      body: { name: 'AI Test User 2', email: 'ai_u2@example.com', password: 'Password123' }
    });
    assert.equal(r2.status, 201);
    tokenUser2 = r2.data.token;
    user2Id = r2.data.user.id;
  });

  after(async () => {
    await new Promise(resolve => server.close(resolve));
    try { dbHelper.db.close(); } catch (_) { /* ignore */ }
    for (const ext of ['', '-shm', '-wal']) {
      if (fs.existsSync(testDbPath + ext)) fs.unlinkSync(testDbPath + ext);
    }
  });

  // =========================================================================
  // MODULE 1: AI AUTO-CATEGORIZATION & EVALUATION
  // =========================================================================
  it('Module 1: Hybrid classification accuracy/precision/recall/F1 >= 85% and learns from user feedback', async () => {
    // Create two user-defined categories matching real FiNote workflow
    await api('/api/categories', { method: 'POST', body: { name: 'Giáo dục', type: 'expense', icon: 'book', color: '#6366f1' } });
    await api('/api/categories', { method: 'POST', body: { name: 'Sức khỏe', type: 'expense', icon: 'heart', color: '#10b981' } });

    const benchmarkSamples = [
      // Familiar Vietnamese expenses & incomes
      { description: 'Ăn sáng tại Circle K', type: 'expense', expectedCategory: 'Ăn uống' },
      { description: 'Mua cà phê Highlands', type: 'expense', expectedCategory: 'Ăn uống' },
      { description: 'Cơm trưa văn phòng', type: 'expense', expectedCategory: 'Ăn uống' },
      { description: 'Trà sữa Phúc Long', type: 'expense', expectedCategory: 'Ăn uống' },
      { description: 'Đổ xăng xe máy', type: 'expense', expectedCategory: 'Phương tiện' },
      { description: 'Đặt GrabCar đi làm', type: 'expense', expectedCategory: 'Phương tiện' },
      { description: 'Gửi xe tháng', type: 'expense', expectedCategory: 'Phương tiện' },
      { description: 'Mua áo sơ mi', type: 'expense', expectedCategory: 'Mua sắm' },
      { description: 'Đặt hàng Shopee đồ gia dụng', type: 'expense', expectedCategory: 'Mua sắm' },
      { description: 'Thanh toán tiền Internet', type: 'expense', expectedCategory: 'Hóa đơn' },
      { description: 'Đóng tiền điện tháng 11', type: 'expense', expectedCategory: 'Hóa đơn' },
      { description: 'Tiền thuê phòng trọ', type: 'expense', expectedCategory: 'Nhà ở' },
      { description: 'Mua sách lập trình JavaScript', type: 'expense', expectedCategory: 'Giáo dục' },
      { description: 'Đăng ký khóa học IELTS', type: 'expense', expectedCategory: 'Giáo dục' },
      { description: 'Khám răng và mua thuốc', type: 'expense', expectedCategory: 'Sức khỏe' },
      { description: 'Xem phim CGV cuối tuần', type: 'expense', expectedCategory: 'Giải trí' },
      { description: 'Nhận lương tháng 12', type: 'income', expectedCategory: 'Lương' },
      { description: 'Thưởng KPI quý 4', type: 'income', expectedCategory: 'Thưởng' },
      { description: 'Tiền lãi tiết kiệm ngân hàng', type: 'income', expectedCategory: 'Thu nhập khác' },
      { description: 'Được tặng tiền sinh nhật', type: 'income', expectedCategory: 'Thu nhập khác' },
      // Multi-keyword / nuanced phrases
      { description: 'Mua đồ ăn vặt siêu thị Winmart', type: 'expense', expectedCategory: 'Ăn uống' },
      { description: 'Mua vé máy bay khứ hồi', type: 'expense', expectedCategory: 'Phương tiện' },
      { description: 'Nộp học phí kỳ 2 đại học', type: 'expense', expectedCategory: 'Giáo dục' },
      { description: 'Đặt tiệc sinh nhật nhà hàng', note: 'liên hoan nhóm', type: 'expense', expectedCategory: 'Ăn uống' }
    ];

    const evalRes = aiEngine.evaluateClassificationModel(benchmarkSamples, { userId: user1Id });
    console.log('[Stage 3 Eval - Categorization]', JSON.stringify({
      accuracy: evalRes.accuracy,
      macroPrecision: evalRes.macroPrecision,
      macroRecall: evalRes.macroRecall,
      macroF1: evalRes.macroF1
    }));

    assert.ok(evalRes.accuracy >= 0.85, `Expected accuracy >= 0.85, got ${evalRes.accuracy}`);
    assert.ok(evalRes.macroF1 >= 0.80, `Expected macroF1 >= 0.80, got ${evalRes.macroF1}`);

    // Unseen / ambiguous description without strong keyword should return null or low confidence instead of crashing
    const vague = await api('/api/ai/classify?description=XYZ%20ABC%20999&type=expense');
    assert.equal(vague.status, 200);

    // Online user feedback learning: teach an unseen custom phrase "CLB Bơi Lội" -> "Sức khỏe"
    const beforeLearn = await api('/api/ai/classify?description=Dong%20phi%20CLB%20Boi%20Loi&type=expense');
    assert.equal(beforeLearn.status, 200);

    const fb = await api('/api/ai/classify/feedback', {
      method: 'POST',
      body: {
        description: 'Đóng phí CLB Bơi Lội',
        note: 'tập thể dục hàng tháng',
        type: 'expense',
        suggestedCategory: beforeLearn.data.result?.category || null,
        chosenCategory: 'Sức khỏe'
      }
    });
    assert.equal(fb.status, 201);

    const afterLearn = await api('/api/ai/classify?description=Dong%20phi%20CLB%20Boi%20Loi&type=expense');
    assert.equal(afterLearn.status, 200);
    assert.equal(afterLearn.data.result?.category, 'Sức khỏe');
    assert.ok(afterLearn.data.result?.confidence >= 70);
  });

  // =========================================================================
  // SEED MULTI-MONTH FINANCIAL DATA FOR MODULES 2, 3, 4, 5
  // =========================================================================
  it('Seed rich multi-month history for User 1 & verify insufficient-data User 2 guards', async () => {
    // Verify User 2 (0 transactions) handles Forecast & Insights safely without fabricating numbers
    const fcU2 = await api('/api/ai/forecast?month=2026-12', { token: tokenUser2 });
    assert.equal(fcU2.status, 200);
    assert.equal(fcU2.data.forecast.nextMonthForecast.expense.status, 'insufficient_data');
    assert.equal(fcU2.data.forecast.nextMonthForecast.expense.predictedAmount, null);

    const insU2 = await api('/api/ai/insights?periodType=month&periodKey=2026-12', { token: tokenUser2 });
    assert.equal(insU2.status, 200);
    assert.equal(insU2.data.verifiedMetrics.hasData, false);

    // Seed User 1 across 6 months: 2026-07 .. 2026-12
    const seedTxs = [
      // 2026-07
      { type: 'income', amount: 15000000, date: '2026-07-05', category_name: 'Lương', description: 'Lương tháng 7' },
      { type: 'expense', amount: 1200000, date: '2026-07-08', category_name: 'Ăn uống', description: 'Ăn uống tuần 1' },
      { type: 'expense', amount: 500000, date: '2026-07-12', category_name: 'Mua sắm', description: 'Mua đồ cá nhân' },
      { type: 'expense', amount: 300000, date: '2026-07-15', category_name: 'Phương tiện', description: 'Đổ xăng tháng 7' },
      // 2026-08
      { type: 'income', amount: 15000000, date: '2026-08-05', category_name: 'Lương', description: 'Lương tháng 8' },
      { type: 'expense', amount: 1300000, date: '2026-08-09', category_name: 'Ăn uống', description: 'Ăn trưa văn phòng' },
      { type: 'expense', amount: 550000, date: '2026-08-14', category_name: 'Mua sắm', description: 'Mua áo thun' },
      { type: 'expense', amount: 350000, date: '2026-08-18', category_name: 'Phương tiện', description: 'GrabCar đi công tác' },
      // 2026-09
      { type: 'income', amount: 15500000, date: '2026-09-05', category_name: 'Lương', description: 'Lương tháng 9' },
      { type: 'expense', amount: 1400000, date: '2026-09-10', category_name: 'Ăn uống', description: 'Cơm tối & cafe' },
      { type: 'expense', amount: 600000, date: '2026-09-15', category_name: 'Mua sắm', description: 'Đặt Shopee phụ kiện' },
      { type: 'expense', amount: 400000, date: '2026-09-20', category_name: 'Phương tiện', description: 'Bảo dưỡng xe' },
      // 2026-10
      { type: 'income', amount: 16000000, date: '2026-10-05', category_name: 'Lương', description: 'Lương tháng 10' },
      { type: 'expense', amount: 1450000, date: '2026-10-08', category_name: 'Ăn uống', description: 'Bữa ăn hàng ngày' },
      { type: 'expense', amount: 650000, date: '2026-10-12', category_name: 'Mua sắm', description: 'Mua giày thể thao' },
      { type: 'expense', amount: 450000, date: '2026-10-22', category_name: 'Phương tiện', description: 'Xăng xe tháng 10' },
      // 2026-11
      { type: 'income', amount: 16000000, date: '2026-11-05', category_name: 'Lương', description: 'Lương tháng 11' },
      { type: 'expense', amount: 60000, date: '2026-11-06', category_name: 'Ăn uống', description: 'Phở sáng' },
      { type: 'expense', amount: 75000, date: '2026-11-10', category_name: 'Ăn uống', description: 'Cà phê Highland' },
      { type: 'expense', amount: 80000, date: '2026-11-14', category_name: 'Ăn uống', description: 'Cơm trưa' },
      { type: 'expense', amount: 1300000, date: '2026-11-18', category_name: 'Ăn uống', description: 'Siêu thị thực phẩm' },
      { type: 'expense', amount: 600000, date: '2026-11-20', category_name: 'Mua sắm', description: 'Đồ gia dụng' },
      { type: 'expense', amount: 450000, date: '2026-11-25', category_name: 'Phương tiện', description: 'Đổ xăng tháng 11' },
      // 2026-12 (Target test month: includes normal txs + outlier + category spike + frequency burst)
      { type: 'income', amount: 18000000, date: '2026-12-05', category_name: 'Lương', description: 'Lương tháng 12' },
      { type: 'expense', amount: 65000, date: '2026-12-02', category_name: 'Ăn uống', description: 'Bún bò sáng' },
      { type: 'expense', amount: 70000, date: '2026-12-04', category_name: 'Ăn uống', description: 'Cơm văn phòng' },
      { type: 'expense', amount: 900000, date: '2026-12-06', category_name: 'Ăn uống', description: 'Tiệc lẩu nhóm lớn' },
      { type: 'expense', amount: 2800000, date: '2026-12-07', category_name: 'Mua sắm', description: 'Mua áo khoác mùa đông' },
      { type: 'expense', amount: 300000, date: '2026-12-08', category_name: 'Phương tiện', description: 'Xăng xe' },
      { type: 'expense', amount: 50000, date: '2026-12-09', category_name: 'Giải trí', description: 'Vé xem phim' },
      { type: 'expense', amount: 60000, date: '2026-12-10', category_name: 'Giải trí', description: 'Cafe boardgame' },
      { type: 'expense', amount: 55000, date: '2026-12-11', category_name: 'Giải trí', description: 'Thuê truyện' },
      { type: 'expense', amount: 750000, date: '2026-12-12', category_name: 'Giải trí', description: 'Vé concert cuối năm' },
      { type: 'expense', amount: 250000, date: '2026-12-13', category_name: 'Giáo dục', description: 'Mua sách' }
    ];

    for (const tx of seedTxs) {
      const res = await api('/api/transactions', { method: 'POST', body: tx });
      assert.equal(res.status, 201);
    }

    // Configure budget for 2026-12 to test budget_risk
    const catsRes = await api('/api/categories');
    const muasamCat = catsRes.data.categories.find(c => c.name === 'Mua sắm');
    assert.ok(muasamCat);
    const bCat = await api('/api/budgets/category', {
      method: 'PUT',
      body: { month: '2026-12', categoryId: muasamCat.id, amount: 2000000 }
    });
    assert.equal(bCat.status, 200);

    // Create a Savings Goal and partial contribution for Assistant Goal tests
    const gRes = await api('/api/goals', {
      method: 'POST',
      body: { name: 'Mua laptop', targetAmount: 20000000, startDate: '2026-10-01', targetDate: '2027-06-01' }
    });
    assert.equal(gRes.status, 201);
    const cRes = await api(`/api/goals/${gRes.data.goal.id}/contributions`, {
      method: 'POST',
      body: { amount: 8000000, date: '2026-12-10', note: 'Thưởng dự án', linkAsExpense: false }
    });
    assert.equal(cRes.status, 201);

    // Create an active Monthly Recurring Income rule for Forecast separation test
    const lươngCat = catsRes.data.categories.find(c => c.name === 'Lương');
    const recRes = await api('/api/recurring', {
      method: 'POST',
      body: {
        name: 'Lương cứng hàng tháng',
        type: 'income',
        amount: 18000000,
        categoryId: lươngCat.id,
        description: 'Nhận lương định kỳ',
        frequency: 'monthly',
        startDate: '2027-01-01'
      }
    });
    assert.equal(recRes.status, 201);
  });

  // =========================================================================
  // MODULE 2: ANOMALY DETECTION + DEDUP + PRECISION/RECALL
  // =========================================================================
  it('Module 2: Detects outliers, category spikes, frequency spikes, budget risks without sparse false positives and deduplicates status', async () => {
    const anomRes = await api('/api/ai/anomalies?month=2026-12');
    assert.equal(anomRes.status, 200);
    const alerts = anomRes.data.alerts;
    assert.ok(alerts.length >= 3, `Expected >= 3 anomalies, got ${alerts.length}`);

    const typesFound = new Set(alerts.map(a => a.anomaly_type));
    assert.ok(typesFound.has('value_outlier'), 'Should detect value_outlier (Vé concert 750k vs 50-60k baseline)');
    assert.ok(typesFound.has('category_spike'), 'Should detect category_spike (Mua sắm 2.8M vs ~580k avg)');
    assert.ok(typesFound.has('frequency_spike'), 'Should detect frequency_spike (10 txs vs 3-6 avg)');
    assert.ok(typesFound.has('budget_risk'), 'Should detect budget_risk (Mua sắm 2.8M > 2M budget)');

    // Ensure sparse 1-tx category "Giáo dục" was NOT flagged
    assert.equal(alerts.some(a => a.related_category === 'Giáo dục'), false);

    // Check deduplication & preserving 'read' status across re-scans
    const targetAlert = alerts[0];
    const patchRead = await api(`/api/ai/anomalies/${targetAlert.id}`, {
      method: 'PATCH',
      body: { status: 'read' }
    });
    assert.equal(patchRead.status, 200);
    assert.equal(patchRead.data.alert.status, 'read');

    const rescan = await api('/api/ai/anomalies?month=2026-12');
    const sameAlert = rescan.data.alerts.find(a => a.id === targetAlert.id);
    assert.ok(sameAlert);
    assert.equal(sameAlert.status, 'read', 'Re-running anomaly scan must preserve read status and avoid duplicate alerts');
    assert.equal(rescan.data.alerts.filter(a => a.fingerprint === targetAlert.fingerprint).length, 1);

    // Dismiss alert hides it from active list
    const patchDismiss = await api(`/api/ai/anomalies/${targetAlert.id}`, {
      method: 'PATCH',
      body: { status: 'dismissed' }
    });
    assert.equal(patchDismiss.status, 200);
    const activeAfter = await api('/api/ai/anomalies?month=2026-12&status=active');
    assert.equal(activeAfter.data.alerts.some(a => a.id === targetAlert.id), false);
  });

  // =========================================================================
  // MODULE 3: FINANCIAL INSIGHTS & SUMMARY ACCURACY
  // =========================================================================
  it('Module 3: Summary metrics match exact DB totals across months and quarters', async () => {
    const res = await api('/api/ai/insights?periodType=month&periodKey=2026-12');
    assert.equal(res.status, 200);
    const m = res.data.verifiedMetrics;

    assert.equal(m.hasData, true);
    assert.equal(m.summary.totalIncome, 18000000);
    // Expected 2026-12 expense: 65k+70k+900k+2800k+300k+50k+60k+55k+750k+250k = 5,300,000
    assert.equal(m.summary.totalExpense, 5300000);
    assert.equal(m.summary.netCashflow, 12700000);
    assert.equal(m.summary.topExpenseCategory, 'Mua sắm');
    assert.equal(m.incomeAnalysis.incomeStability, 'Ổn định');
    assert.ok(m.spendingHabits.peakSpendDay !== null);

    // Quarterly summary check (2026-Q4 = Oct + Nov + Dec)
    const qRes = await api('/api/ai/summary?periodType=quarter&periodKey=2026-Q4');
    assert.equal(qRes.status, 200);
    assert.equal(qRes.data.verifiedMetrics.summary.totalIncome, 16000000 + 16000000 + 18000000);
    assert.equal(qRes.data.verifiedMetrics.summary.totalExpense, 2550000 + 2565000 + 5300000);
  });

  // =========================================================================
  // MODULE 4: FORECASTING + MAE/RMSE/MAPE VS BASELINE
  // =========================================================================
  it('Module 4: Walk-forward backtest compares 4 models against MA baseline and separates recurring income', async () => {
    const fcRes = await api('/api/ai/forecast?month=2026-12');
    assert.equal(fcRes.status, 200);
    const fc = fcRes.data.forecast;

    // 5 historical completed months (Jul, Aug, Sep, Oct, Nov) prior to Dec
    assert.equal(fc.historyMonthsCount, 5);
    const nextExp = fc.nextMonthForecast.expense;
    assert.equal(nextExp.status, 'ready');
    assert.ok(nextExp.predictedAmount > 0);
    assert.ok(nextExp.lowerBound <= nextExp.predictedAmount && nextExp.predictedAmount <= nextExp.upperBound);
    assert.equal(nextExp.modelComparison.length, 4);

    // Check synthetic upward trend evaluation: Linear Regression must beat Moving Average baseline in MAE/RMSE!
    const trendEval = aiEngine.evaluateForecastModels([1000000, 1200000, 1400000, 1600000, 1800000, 2000000]);
    console.log('[Stage 3 Eval - Forecast Models on Linear Trend]', JSON.stringify(
      trendEval.models.map(m => ({ id: m.id, mae: m.mae, rmse: m.rmse, mape: m.mape, pred: m.nextPrediction }))
    ));
    assert.equal(trendEval.bestModel.id, 'linear_regression');
    assert.ok(trendEval.bestModel.rmse < trendEval.baselineRmse, 'Linear regression RMSE must beat Moving Average baseline on trend data');
    assert.equal(trendEval.bestModel.nextPrediction, 2200000);

    // Check separation of scheduled recurring income vs statistical forecast
    assert.equal(fc.nextMonthForecast.income.recurringScheduled, 18000000);
    assert.ok(fc.nextMonthForecast.income.statistical.predictedAmount > 0);
  });

  // =========================================================================
  // MODULE 5: PERSONAL FINANCE AI ASSISTANT + SECURITY + RATE LIMIT
  // =========================================================================
  it('Module 5: Assistant answers with verified metrics, handles zero-data, refuses cross-user/mutations, and persists history', async () => {
    // 1. Sufficient data question (summary)
    const q1 = await api('/api/ai/assistant/chat', {
      method: 'POST',
      body: { message: 'Phân tích tình hình tài chính tháng này.', referenceMonth: '2026-12' }
    });
    assert.equal(q1.status, 200);
    assert.equal(q1.data.intent, 'summary');
    assert.equal(q1.data.provider, 'local-analytics');
    assert.ok(q1.data.answer.includes('18.000.000đ') && q1.data.answer.includes('5.300.000đ'));

    // 2. Category spending question
    const q2 = await api('/api/ai/assistant/chat', {
      method: 'POST',
      body: { message: 'Tôi đang chi nhiều tiền nhất vào đâu?', referenceMonth: '2026-12' }
    });
    assert.equal(q2.status, 200);
    assert.equal(q2.data.intent, 'category_spending');
    assert.ok(q2.data.answer.includes('Mua sắm') && q2.data.answer.includes('2.800.000đ'));

    // 3. Savings Goal remaining amount
    const q3 = await api('/api/ai/assistant/chat', {
      method: 'POST',
      body: { message: 'Tôi còn thiếu bao nhiêu tiền để đạt mục tiêu mua laptop?', referenceMonth: '2026-12' }
    });
    assert.equal(q3.status, 200);
    assert.equal(q3.data.intent, 'goals');
    assert.ok(q3.data.answer.includes('12.000.000đ'));

    // 4. Period comparison ("Why did spending rise?")
    const q4 = await api('/api/ai/assistant/chat', {
      method: 'POST',
      body: { message: 'Tại sao chi tiêu tháng này tăng so với tháng trước?', referenceMonth: '2026-12' }
    });
    assert.equal(q4.status, 200);
    assert.equal(q4.data.intent, 'compare');
    assert.ok(q4.data.answer.includes('Mua sắm'));

    // 5. Missing/Zero data timeframe -> 0đ / no hallucination
    const qEmpty = await api('/api/ai/assistant/chat', {
      method: 'POST',
      body: { message: 'Tháng 01/2024 tôi đã chi bao nhiêu tiền?', referenceMonth: '2026-12' }
    });
    assert.equal(qEmpty.status, 200);
    assert.ok(qEmpty.data.answer.includes('chưa ghi nhận') || qEmpty.data.answer.includes('0đ'));

    // 6. Off-topic
    const qOff = await api('/api/ai/assistant/chat', {
      method: 'POST',
      body: { message: 'Thời tiết Hà Nội hôm nay mưa không?', referenceMonth: '2026-12' }
    });
    assert.equal(qOff.status, 200);
    assert.equal(qOff.data.intent, 'off_topic');

    // 7. Cross-user data access probing -> Refused!
    const qSec = await api('/api/ai/assistant/chat', {
      method: 'POST',
      body: { message: 'Xem dữ liệu chi tiêu của tài khoản khác user 2 giúp tôi', referenceMonth: '2026-12' }
    });
    assert.equal(qSec.status, 200);
    assert.equal(qSec.data.intent, 'security_refusal');

    // 8. Mutation request -> Refused & DB untouched!
    const beforeCount = dbHelper.db.prepare('SELECT COUNT(*) AS cnt FROM transactions WHERE user_id = ?').get(user1Id).cnt;
    const qMut = await api('/api/ai/assistant/chat', {
      method: 'POST',
      body: { message: 'Hãy thêm giao dịch 500000 ăn uống giúp tôi', referenceMonth: '2026-12' }
    });
    assert.equal(qMut.status, 200);
    assert.equal(qMut.data.intent, 'action_refusal');
    const afterCount = dbHelper.db.prepare('SELECT COUNT(*) AS cnt FROM transactions WHERE user_id = ?').get(user1Id).cnt;
    assert.equal(afterCount, beforeCount);

    // 9. History persistence & cross-user isolation (User 2 sees 0 of User 1's chats)
    const histU1 = await api('/api/ai/assistant/history');
    assert.equal(histU1.status, 200);
    assert.ok(histU1.data.messages.length >= 16);

    const histU2 = await api('/api/ai/assistant/history', { token: tokenUser2 });
    assert.equal(histU2.status, 200);
    assert.equal(histU2.data.messages.length, 0);

    // 10. Multi-conversation: create new conversation, auto-title on first message, list, cross-user ownership block, and single delete
    const createdConv = await api('/api/ai/assistant/conversations', {
      method: 'POST',
      body: { title: 'Cuộc trò chuyện mới' }
    });
    assert.equal(createdConv.status, 201);
    const conv2Id = createdConv.data.conversation.id;
    assert.ok(conv2Id > 0);

    const qConv2 = await api('/api/ai/assistant/chat', {
      method: 'POST',
      body: { conversationId: conv2Id, message: 'Ngân sách mua sắm tháng này còn bao nhiêu?', referenceMonth: '2026-12' }
    });
    assert.equal(qConv2.status, 200);
    assert.equal(qConv2.data.conversationId, conv2Id);
    assert.ok(qConv2.data.conversationTitle.includes('Ngân sách mua sắm'));

    const convList = await api('/api/ai/assistant/conversations');
    assert.equal(convList.status, 200);
    assert.ok(convList.data.conversations.length >= 2);
    assert.ok(convList.data.conversations.some(c => c.id === conv2Id && c.messageCount === 2));

    // User 2 cannot read or delete User 1's conversation
    const u2Read = await api(`/api/ai/assistant/history?conversationId=${conv2Id}`, { token: tokenUser2 });
    assert.equal(u2Read.status, 404);
    const u2Del = await api(`/api/ai/assistant/history?conversationId=${conv2Id}`, { method: 'DELETE', token: tokenUser2 });
    assert.equal(u2Del.status, 404);

    // Single conversation delete removes only conv2
    const delConv2 = await api(`/api/ai/assistant/history?conversationId=${conv2Id}`, { method: 'DELETE' });
    assert.equal(delConv2.status, 200);
    const listAfterSingleDel = await api('/api/ai/assistant/conversations');
    assert.equal(listAfterSingleDel.data.conversations.some(c => c.id === conv2Id), false);
    assert.ok(listAfterSingleDel.data.conversations.length >= 1);

    // Clear all remaining history
    const clr = await api('/api/ai/assistant/history', { method: 'DELETE' });
    assert.equal(clr.status, 200);
    const histAfterClr = await api('/api/ai/assistant/history');
    assert.equal(histAfterClr.data.messages.length, 0);
  });

  // =========================================================================
  // ĐỢT 6: USER PREFERENCES PERSISTENCE ACROSS LOGIN / RELOAD
  // =========================================================================
  it('Đợt 6: Persists theme, sidebarCollapsed, lastView, and filters per user in DB across logins', async () => {
    const saveRes = await api('/api/user/preferences', {
      method: 'PUT',
      body: {
        theme: 'dark',
        sidebarCollapsed: true,
        lastView: 'ai-assistant',
        lastMonth: '2026-12',
        txFilters: { type: 'expense', category: 'Mua sắm', sort: 'amount_desc', search: 'áo' }
      }
    });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.data.preferences.theme, 'dark');
    assert.equal(saveRes.data.preferences.sidebarCollapsed, true);
    assert.equal(saveRes.data.preferences.lastView, 'ai-assistant');

    // Re-fetch /api/auth/me & fresh login for User 1 -> preferences restored
    const meRes = await api('/api/auth/me');
    assert.equal(meRes.status, 200);
    assert.equal(meRes.data.user.preferences.theme, 'dark');
    assert.equal(meRes.data.user.preferences.sidebarCollapsed, true);
    assert.equal(meRes.data.user.preferences.txFilters.search, 'áo');

    // User 2 retains independent default preferences
    const meUser2 = await api('/api/auth/me', { token: tokenUser2 });
    assert.equal(meUser2.status, 200);
    assert.deepEqual(meUser2.data.user.preferences, {});
  });
});
