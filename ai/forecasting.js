const { db } = require('../database');

function getCurrentMonthStr(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function addMonths(monthStr, delta) {
  const [y, m] = monthStr.split('-').map(Number);
  const dt = new Date(y, m - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

function daysInMonth(monthStr) {
  const [y, m] = monthStr.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

// --- Time-series Models ---

function predictMovingAverage(history, windowSize = 3) {
  if (!history.length) return 0;
  const slice = history.slice(-windowSize);
  const avg = slice.reduce((s, v) => s + v, 0) / slice.length;
  return Math.max(0, avg);
}

function predictWeightedMovingAverage(history, windowSize = 3) {
  if (!history.length) return 0;
  const slice = history.slice(-windowSize);
  let weightedSum = 0;
  let weightTotal = 0;
  slice.forEach((val, idx) => {
    const w = idx + 1;
    weightedSum += val * w;
    weightTotal += w;
  });
  return Math.max(0, weightedSum / Math.max(1, weightTotal));
}

function predictExponentialSmoothing(history, alpha = 0.45) {
  if (!history.length) return 0;
  let level = history[0];
  for (let i = 1; i < history.length; i++) {
    level = alpha * history[i] + (1 - alpha) * level;
  }
  return Math.max(0, level);
}

function predictLinearRegression(history) {
  const n = history.length;
  if (!n) return 0;
  if (n === 1) return Math.max(0, history[0]);
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += history[i];
    sumXY += i * history[i];
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return Math.max(0, sumY / n);
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  const forecast = intercept + slope * n;
  return Math.max(0, forecast);
}

const FORECAST_MODELS = [
  { id: 'moving_average', label: 'Moving Average (Baseline)', fn: predictMovingAverage },
  { id: 'weighted_ma', label: 'Weighted Moving Average', fn: predictWeightedMovingAverage },
  { id: 'exponential_smoothing', label: 'Exponential Smoothing (SES)', fn: predictExponentialSmoothing },
  { id: 'linear_regression', label: 'Linear Regression (OLS)', fn: predictLinearRegression }
];

function computeErrorMetrics(pairs) {
  if (!pairs.length) return { mae: null, rmse: null, mape: null, samples: 0 };
  let absErrSum = 0;
  let sqErrSum = 0;
  let apeSum = 0;
  let apeCount = 0;
  for (const { actual, predicted } of pairs) {
    const err = predicted - actual;
    absErrSum += Math.abs(err);
    sqErrSum += err * err;
    if (actual > 0) {
      apeSum += Math.abs(err) / actual;
      apeCount += 1;
    }
  }
  const mae = absErrSum / pairs.length;
  const rmse = Math.sqrt(sqErrSum / pairs.length);
  const mape = apeCount > 0 ? (apeSum / apeCount) * 100 : null;
  return {
    samples: pairs.length,
    mae: Math.round(mae),
    rmse: Math.round(rmse),
    mape: mape !== null ? Number(mape.toFixed(2)) : null
  };
}

/**
 * Walk-forward backtesting over a numeric monthly series.
 * Requires >= 3 data points to run out-of-sample walk-forward evaluation.
 */
function evaluateForecastModels(seriesValues) {
  const values = seriesValues.map(v => Math.max(0, Number(v) || 0));
  if (values.length < 3) {
    return {
      canEvaluate: false,
      reason: 'Cần tối thiểu 3 tháng dữ liệu để chạy kiểm thử Walk-Forward (MAE/RMSE/MAPE).',
      models: [],
      bestModel: null,
      baselineMae: null
    };
  }

  const startOrigin = values.length >= 5 ? 3 : 2;
  const results = [];

  for (const model of FORECAST_MODELS) {
    const pairs = [];
    for (let t = startOrigin; t < values.length; t++) {
      const train = values.slice(0, t);
      const predicted = model.fn(train);
      pairs.push({ actual: values[t], predicted });
    }
    const metrics = computeErrorMetrics(pairs);
    results.push({
      id: model.id,
      label: model.label,
      isBaseline: model.id === 'moving_average',
      ...metrics,
      nextPrediction: Math.round(model.fn(values))
    });
  }

  const baseline = results.find(m => m.id === 'moving_average');
  for (const m of results) {
    if (baseline && baseline.mae > 0) {
      m.maeVsBaselinePercent = Number((((baseline.mae - m.mae) / baseline.mae) * 100).toFixed(1));
    } else {
      m.maeVsBaselinePercent = 0;
    }
  }

  const ranked = [...results].sort((a, b) => {
    if (a.rmse !== b.rmse) return a.rmse - b.rmse;
    if (a.mae !== b.mae) return a.mae - b.mae;
    return a.isBaseline ? -1 : 1;
  });

  return {
    canEvaluate: true,
    models: results,
    bestModel: ranked[0],
    baselineMae: baseline ? baseline.mae : null,
    baselineRmse: baseline ? baseline.rmse : null
  };
}

/**
 * Calculate scheduled active recurring transactions falling inside a target YYYY-MM month.
 */
function estimateRecurringForMonth(userId, targetMonth) {
  const rows = db.prepare(`
    SELECT id, name, type, amount, category_name, frequency, start_date, end_date, status
    FROM recurring_transactions
    WHERE user_id = ? AND status = 'active'
  `).all(userId);

  const monthStart = `${targetMonth}-01`;
  const totalDays = daysInMonth(targetMonth);
  const monthEnd = `${targetMonth}-${String(totalDays).padStart(2, '0')}`;

  let recurringIncome = 0;
  let recurringExpense = 0;
  const items = [];

  for (const r of rows) {
    if (r.start_date > monthEnd) continue;
    if (r.end_date && r.end_date < monthStart) continue;

    let occurrences = 0;
    if (r.frequency === 'monthly') {
      occurrences = 1;
    } else if (r.frequency === 'yearly') {
      if (String(r.start_date).slice(5, 7) === targetMonth.slice(5, 7)) occurrences = 1;
    } else if (r.frequency === 'weekly') {
      const effectiveStart = r.start_date > monthStart ? Number(r.start_date.slice(8, 10)) : 1;
      const effectiveEnd = r.end_date && r.end_date < monthEnd ? Number(r.end_date.slice(8, 10)) : totalDays;
      const spanDays = Math.max(0, effectiveEnd - effectiveStart + 1);
      occurrences = Math.max(1, Math.floor(spanDays / 7) + (spanDays >= 1 ? 0 : 0));
      if (spanDays > 0 && occurrences === 0) occurrences = 1;
    } else if (r.frequency === 'daily') {
      const effectiveStart = r.start_date > monthStart ? Number(r.start_date.slice(8, 10)) : 1;
      const effectiveEnd = r.end_date && r.end_date < monthEnd ? Number(r.end_date.slice(8, 10)) : totalDays;
      occurrences = Math.max(0, effectiveEnd - effectiveStart + 1);
    }

    if (occurrences > 0) {
      const estAmount = Math.round(Number(r.amount) * occurrences);
      if (r.type === 'income') recurringIncome += estAmount;
      else recurringExpense += estAmount;
      items.push({
        id: r.id,
        name: r.name,
        type: r.type,
        category: r.category_name,
        frequency: r.frequency,
        occurrences,
        estimatedAmount: estAmount
      });
    }
  }

  return {
    recurringIncome: Math.round(recurringIncome),
    recurringExpense: Math.round(recurringExpense),
    items
  };
}

/**
 * Full cashflow & budget forecast for a user.
 * Distinguishes actual spent, current-month run-rate, next-month statistical forecast,
 * model backtest errors (MAE/RMSE/MAPE), prediction intervals, and scheduled recurring rules.
 */
function buildFinancialForecast(userId, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const currentMonth = /^\d{4}-\d{2}$/.test(options.currentMonth || '')
    ? options.currentMonth
    : getCurrentMonthStr(now);
  const targetForecastMonth = /^\d{4}-\d{2}$/.test(options.forecastMonth || '')
    ? options.forecastMonth
    : addMonths(currentMonth, 1);

  // 1. Monthly historical aggregation up to currentMonth
  const monthlyRows = db.prepare(`
    SELECT substr(date, 1, 7) AS month,
           COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income,
           COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense,
           COUNT(*) AS tx_count
    FROM transactions
    WHERE user_id = ? AND substr(date, 1, 7) <= ?
    GROUP BY substr(date, 1, 7)
    ORDER BY month ASC
  `).all(userId, currentMonth);

  const currentRow = monthlyRows.find(r => r.month === currentMonth) || { income: 0, expense: 0, tx_count: 0 };

  // Historical completed months strictly prior to currentMonth (unless caller explicitly includes currentMonth as completed)
  const completedMonths = options.includeCurrentMonthInHistory
    ? monthlyRows
    : monthlyRows.filter(r => r.month < currentMonth);

  // 2. Current-month end-of-month pace / run-rate projection
  const totalDays = daysInMonth(currentMonth);
  const actualCurrentMonth = getCurrentMonthStr(now);
  const elapsedDays = currentMonth === actualCurrentMonth
    ? Math.max(1, Math.min(totalDays, now.getDate()))
    : totalDays;

  const actualExpenseSoFar = Math.round(Number(currentRow.expense || 0));
  const actualIncomeSoFar = Math.round(Number(currentRow.income || 0));

  const dailyExpenseRunRate = elapsedDays > 0 ? actualExpenseSoFar / elapsedDays : 0;
  const projectedCurrentMonthExpense = currentMonth === actualCurrentMonth
    ? Math.round(dailyExpenseRunRate * totalDays)
    : actualExpenseSoFar;

  const monthlyBudgetRow = db.prepare(`
    SELECT total_limit FROM monthly_budgets WHERE user_id = ? AND month = ?
  `).get(userId, currentMonth);
  const currentMonthBudget = monthlyBudgetRow ? Math.round(Number(monthlyBudgetRow.total_limit)) : null;

  const currentMonthPace = {
    month: currentMonth,
    elapsedDays,
    totalDays,
    actualExpense: actualExpenseSoFar,
    actualIncome: actualIncomeSoFar,
    projectedEndOfMonthExpense: projectedCurrentMonthExpense,
    dailyBurnRate: Math.round(dailyExpenseRunRate),
    budgetLimit: currentMonthBudget,
    projectedBudgetVariance: currentMonthBudget !== null ? projectedCurrentMonthExpense - currentMonthBudget : null,
    isProjectedOverBudget: currentMonthBudget !== null ? projectedCurrentMonthExpense > currentMonthBudget : false,
    note: currentMonth === actualCurrentMonth && Number(currentRow.tx_count || 0) === 0
      ? 'Chưa có giao dịch trong tháng hiện tại để ước tính tốc độ chi tiêu.'
      : null
  };

  // 3. Next-month statistical forecast (strict data-sufficiency guards)
  const historyCount = completedMonths.length;
  const expenseSeries = completedMonths.map(r => Number(r.expense));
  const incomeSeries = completedMonths.map(r => Number(r.income));

  let expenseForecast = {
    status: 'insufficient_data',
    confidenceLevel: 'none',
    message: `Chưa đủ dữ liệu lịch sử (hiện có ${historyCount} tháng hoàn chỉnh trước ${currentMonth}; cần tối thiểu 2 tháng cho ước tính sơ bộ và >= 3 tháng để đánh giá mô hình).`,
    predictedAmount: null,
    lowerBound: null,
    upperBound: null,
    selectedModel: null,
    modelComparison: []
  };

  let incomeForecastStat = {
    status: 'insufficient_data',
    confidenceLevel: 'none',
    message: `Chưa đủ dữ liệu thu nhập lịch sử (${historyCount} tháng hoàn chỉnh).`,
    predictedAmount: null,
    lowerBound: null,
    upperBound: null,
    selectedModel: null,
    modelComparison: []
  };

  if (historyCount === 2) {
    const expAvg = Math.round(predictMovingAverage(expenseSeries, 2));
    const incAvg = Math.round(predictMovingAverage(incomeSeries, 2));
    const expDiff = Math.abs(expenseSeries[1] - expenseSeries[0]);
    const marginExp = Math.round(Math.max(expAvg * 0.15, expDiff * 0.5));
    const incDiff = Math.abs(incomeSeries[1] - incomeSeries[0]);
    const marginInc = Math.round(Math.max(incAvg * 0.1, incDiff * 0.5));

    expenseForecast = {
      status: 'preliminary',
      confidenceLevel: 'low',
      message: `Ước tính sơ bộ dựa trên Moving Average (mới có 2 tháng dữ liệu lịch sử; cần >= 3 tháng để kiểm chứng sai số MAE/RMSE).`,
      predictedAmount: expAvg,
      lowerBound: Math.max(0, expAvg - marginExp),
      upperBound: expAvg + marginExp,
      selectedModel: { id: 'moving_average', label: 'Moving Average (Sơ bộ 2 tháng)', mae: null, rmse: null, mape: null },
      modelComparison: []
    };

    incomeForecastStat = {
      status: 'preliminary',
      confidenceLevel: 'low',
      message: `Ước tính sơ bộ thu nhập từ 2 tháng lịch sử.`,
      predictedAmount: incAvg,
      lowerBound: Math.max(0, incAvg - marginInc),
      upperBound: incAvg + marginInc,
      selectedModel: { id: 'moving_average', label: 'Moving Average (Sơ bộ 2 tháng)', mae: null, rmse: null, mape: null },
      modelComparison: []
    };
  } else if (historyCount >= 3) {
    const expEval = evaluateForecastModels(expenseSeries);
    const incEval = evaluateForecastModels(incomeSeries);

    const bestExp = expEval.bestModel;
    const expMargin = Math.round(1.28 * (bestExp.rmse || bestExp.mae || bestExp.nextPrediction * 0.15));

    expenseForecast = {
      status: historyCount >= 4 ? 'ready' : 'preliminary',
      confidenceLevel: historyCount >= 5 && (bestExp.mape === null || bestExp.mape <= 25) ? 'high' : 'medium',
      message: historyCount >= 4
        ? `Mô hình "${bestExp.label}" được chọn sau kiểm thử Walk-Forward trên ${historyCount} tháng (MAE=${bestExp.mae.toLocaleString('vi-VN')}đ, RMSE=${bestExp.rmse.toLocaleString('vi-VN')}đ).`
        : `Ước tính sơ bộ trên ${historyCount} tháng bằng mô hình "${bestExp.label}" (cần thêm lịch sử dài hạn để tăng độ ổn định).`,
      predictedAmount: bestExp.nextPrediction,
      lowerBound: Math.max(0, bestExp.nextPrediction - expMargin),
      upperBound: bestExp.nextPrediction + expMargin,
      selectedModel: bestExp,
      baselineMae: expEval.baselineMae,
      modelComparison: expEval.models
    };

    const bestInc = incEval.bestModel;
    const incMargin = Math.round(1.28 * (bestInc.rmse || bestInc.mae || bestInc.nextPrediction * 0.1));
    incomeForecastStat = {
      status: historyCount >= 4 ? 'ready' : 'preliminary',
      confidenceLevel: historyCount >= 5 && (bestInc.mape === null || bestInc.mape <= 20) ? 'high' : 'medium',
      message: `Dự báo thống kê thu nhập chọn "${bestInc.label}" (RMSE=${bestInc.rmse.toLocaleString('vi-VN')}đ).`,
      predictedAmount: bestInc.nextPrediction,
      lowerBound: Math.max(0, bestInc.nextPrediction - incMargin),
      upperBound: bestInc.nextPrediction + incMargin,
      selectedModel: bestInc,
      baselineMae: incEval.baselineMae,
      modelComparison: incEval.models
    };
  }

  // 4. Category Forecasts (only categories with >= 2 prior months)
  const catHistRows = db.prepare(`
    SELECT substr(date, 1, 7) AS month, category_name, COALESCE(SUM(amount), 0) AS total
    FROM transactions
    WHERE user_id = ? AND type = 'expense' AND substr(date, 1, 7) < ?
    GROUP BY substr(date, 1, 7), category_name
    ORDER BY month ASC
  `).all(userId, currentMonth);

  const budgetCatRows = db.prepare(`
    SELECT c.name AS category_name, cb.amount AS limit_amount
    FROM category_budgets cb
    JOIN categories c ON c.id = cb.category_id
    WHERE cb.user_id = ? AND cb.month = ?
  `).all(userId, targetForecastMonth);
  const nextCatBudgetMap = new Map(budgetCatRows.map(r => [r.category_name, Math.round(Number(r.limit_amount))]));

  const catSeriesMap = new Map();
  for (const r of catHistRows) {
    const cat = r.category_name || 'Khác';
    if (!catSeriesMap.has(cat)) catSeriesMap.set(cat, []);
    catSeriesMap.get(cat).push(Number(r.total));
  }

  const categoryForecasts = [];
  for (const [category, vals] of catSeriesMap.entries()) {
    if (vals.length < 2) continue;
    const predicted = Math.round(predictWeightedMovingAverage(vals.slice(-3)));
    const budgetAmount = nextCatBudgetMap.get(category) ?? null;
    categoryForecasts.push({
      category,
      monthsObserved: vals.length,
      historicalAvg: Math.round(vals.reduce((s, v) => s + v, 0) / vals.length),
      predictedExpense: predicted,
      budgetAmount,
      overBudgetRisk: budgetAmount !== null ? predicted > budgetAmount : false
    });
  }
  categoryForecasts.sort((a, b) => b.predictedExpense - a.predictedExpense);

  // 5. Scheduled Recurring Income & Expense for forecastMonth (strictly separated from statistical estimate)
  const recurringPlan = estimateRecurringForMonth(userId, targetForecastMonth);

  // Target forecast month budget
  const nextBudgetRow = db.prepare(`
    SELECT total_limit FROM monthly_budgets WHERE user_id = ? AND month = ?
  `).get(userId, targetForecastMonth);
  const nextMonthBudget = nextBudgetRow ? Math.round(Number(nextBudgetRow.total_limit)) : currentMonthBudget;

  return {
    currentMonth,
    forecastMonth: targetForecastMonth,
    historyMonthsCount: historyCount,
    historicalSeries: completedMonths.map(r => ({
      month: r.month,
      income: Math.round(Number(r.income)),
      expense: Math.round(Number(r.expense))
    })),
    currentMonthPace,
    nextMonthForecast: {
      budgetReference: nextMonthBudget,
      expense: expenseForecast,
      income: {
        statistical: incomeForecastStat,
        recurringScheduled: recurringPlan.recurringIncome,
        recurringItems: recurringPlan.items.filter(i => i.type === 'income')
      },
      recurringExpenseScheduled: recurringPlan.recurringExpense,
      recurringExpenseItems: recurringPlan.items.filter(i => i.type === 'expense')
    },
    categoryForecasts,
    disclaimer: 'Số liệu dự báo mang tính chất ước tính thống kê từ dữ liệu lịch sử cá nhân và lịch định kỳ đã cấu hình, không phải cam kết chắc chắn.'
  };
}

module.exports = {
  predictMovingAverage,
  predictWeightedMovingAverage,
  predictExponentialSmoothing,
  predictLinearRegression,
  evaluateForecastModels,
  estimateRecurringForMonth,
  buildFinancialForecast
};
