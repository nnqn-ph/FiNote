const { db } = require('../database');
const { generateGroundedExplanation, getProviderStatus } = require('./ai_provider');

function formatVnd(amount) {
  return `${Math.round(Number(amount) || 0).toLocaleString('vi-VN')}đ`;
}

function getCurrentMonthStr(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function resolvePeriodRange(periodType = 'month', periodKey = null) {
  if (periodType === 'quarter') {
    const now = new Date();
    const defaultQuarter = `${now.getFullYear()}-Q${Math.floor(now.getMonth() / 3) + 1}`;
    const key = /^\d{4}-Q[1-4]$/.test(periodKey || '') ? periodKey : defaultQuarter;
    const year = Number(key.slice(0, 4));
    const q = Number(key.slice(6, 7));
    const startMonth = (q - 1) * 3 + 1;
    const endMonth = startMonth + 2;
    const lastDay = new Date(year, endMonth, 0).getDate();

    const prevQ = q === 1 ? 4 : q - 1;
    const prevYear = q === 1 ? year - 1 : year;
    const prevStartM = (prevQ - 1) * 3 + 1;
    const prevEndM = prevStartM + 2;
    const prevLastDay = new Date(prevYear, prevEndM, 0).getDate();

    return {
      periodType: 'quarter',
      periodKey: key,
      label: `Quý ${q}/${year}`,
      fromDate: `${year}-${String(startMonth).padStart(2, '0')}-01`,
      toDate: `${year}-${String(endMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
      prevPeriodKey: `${prevYear}-Q${prevQ}`,
      prevLabel: `Quý ${prevQ}/${prevYear}`,
      prevFromDate: `${prevYear}-${String(prevStartM).padStart(2, '0')}-01`,
      prevToDate: `${prevYear}-${String(prevEndM).padStart(2, '0')}-${String(prevLastDay).padStart(2, '0')}`
    };
  }

  const key = /^\d{4}-\d{2}$/.test(periodKey || '') ? periodKey : getCurrentMonthStr();
  const [y, m] = key.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  const prevDate = new Date(y, m - 2, 1);
  const py = prevDate.getFullYear();
  const pm = prevDate.getMonth() + 1;
  const prevLastDay = new Date(py, pm, 0).getDate();
  const prevKey = `${py}-${String(pm).padStart(2, '0')}`;

  return {
    periodType: 'month',
    periodKey: key,
    label: `Tháng ${String(m).padStart(2, '0')}/${y}`,
    fromDate: `${key}-01`,
    toDate: `${key}-${String(lastDay).padStart(2, '0')}`,
    prevPeriodKey: prevKey,
    prevLabel: `Tháng ${String(pm).padStart(2, '0')}/${py}`,
    prevFromDate: `${prevKey}-01`,
    prevToDate: `${prevKey}-${String(prevLastDay).padStart(2, '0')}`
  };
}

const WEEKDAY_NAMES_VI = [
  'Chủ nhật',
  'Thứ 2',
  'Thứ 3',
  'Thứ 4',
  'Thứ 5',
  'Thứ 6',
  'Thứ 7'
];

/**
 * Pure verified DB computation for all 4 personal finance insight dimensions + summary metrics.
 */
function computeFinancialInsightsData(userId, options = {}) {
  const period = resolvePeriodRange(options.periodType || 'month', options.periodKey || options.month);

  const currentTxs = db.prepare(`
    SELECT id, type, amount, date, category_id, category_name, description, note
    FROM transactions
    WHERE user_id = ? AND date BETWEEN ? AND ?
    ORDER BY date DESC, id DESC
  `).all(userId, period.fromDate, period.toDate);

  const prevTxs = db.prepare(`
    SELECT id, type, amount, date, category_id, category_name, description
    FROM transactions
    WHERE user_id = ? AND date BETWEEN ? AND ?
  `).all(userId, period.prevFromDate, period.prevToDate);

  // Totals in period & previous period
  let totalIncome = 0;
  let totalExpense = 0;
  let incomeCount = 0;
  let expenseCount = 0;
  const expenseCatMap = new Map();
  const incomeCatMap = new Map();

  for (const tx of currentTxs) {
    const amt = Number(tx.amount) || 0;
    const cat = tx.category_name || 'Khác';
    if (tx.type === 'income') {
      totalIncome += amt;
      incomeCount += 1;
      incomeCatMap.set(cat, (incomeCatMap.get(cat) || 0) + amt);
    } else if (tx.type === 'expense') {
      totalExpense += amt;
      expenseCount += 1;
      if (!expenseCatMap.has(cat)) expenseCatMap.set(cat, { category: cat, amount: 0, count: 0 });
      const entry = expenseCatMap.get(cat);
      entry.amount += amt;
      entry.count += 1;
    }
  }

  let prevIncome = 0;
  let prevExpense = 0;
  const prevExpenseCatMap = new Map();
  for (const tx of prevTxs) {
    const amt = Number(tx.amount) || 0;
    if (tx.type === 'income') {
      prevIncome += amt;
    } else if (tx.type === 'expense') {
      prevExpense += amt;
      const cat = tx.category_name || 'Khác';
      prevExpenseCatMap.set(cat, (prevExpenseCatMap.get(cat) || 0) + amt);
    }
  }

  const netCashflow = totalIncome - totalExpense;
  const savingsRate = totalIncome > 0
    ? Number((((totalIncome - totalExpense) / totalIncome) * 100).toFixed(2))
    : null;
  const prevSavingsRate = prevIncome > 0
    ? Number((((prevIncome - prevExpense) / prevIncome) * 100).toFixed(2))
    : null;

  const expenseChangePercent = prevExpense > 0
    ? Number((((totalExpense - prevExpense) / prevExpense) * 100).toFixed(1))
    : null;
  const incomeChangePercent = prevIncome > 0
    ? Number((((totalIncome - prevIncome) / prevIncome) * 100).toFixed(1))
    : null;

  // A. Spending Structure
  const categoriesSorted = Array.from(expenseCatMap.values())
    .map(item => {
      const prevAmt = prevExpenseCatMap.get(item.category) || 0;
      const changePct = prevAmt > 0 ? Number((((item.amount - prevAmt) / prevAmt) * 100).toFixed(1)) : null;
      return {
        category: item.category,
        amount: Math.round(item.amount),
        count: item.count,
        sharePercent: totalExpense > 0 ? Number(((item.amount / totalExpense) * 100).toFixed(1)) : 0,
        prevAmount: Math.round(prevAmt),
        changePercent: changePct
      };
    })
    .sort((a, b) => b.amount - a.amount);

  const risingCategories = categoriesSorted
    .filter(c => c.changePercent !== null && c.changePercent > 5)
    .sort((a, b) => b.changePercent - a.changePercent);
  const fallingCategories = categoriesSorted
    .filter(c => c.changePercent !== null && c.changePercent < -5)
    .sort((a, b) => a.changePercent - b.changePercent);

  // B. Income Analysis across last 6 active months up to period.toDate
  const monthlyIncomeRows = db.prepare(`
    SELECT substr(date, 1, 7) AS month, COALESCE(SUM(amount), 0) AS total
    FROM transactions
    WHERE user_id = ? AND type = 'income' AND date <= ?
    GROUP BY substr(date, 1, 7)
    ORDER BY month DESC
    LIMIT 6
  `).all(userId, period.toDate).reverse();

  let avgMonthlyIncome = 0;
  let incomeStability = 'Chưa đủ dữ liệu';
  let incomeCvPercent = null;
  if (monthlyIncomeRows.length >= 1) {
    const vals = monthlyIncomeRows.map(r => Number(r.total));
    avgMonthlyIncome = vals.reduce((s, v) => s + v, 0) / vals.length;
    if (vals.length >= 2 && avgMonthlyIncome > 0) {
      const variance = vals.reduce((acc, v) => acc + (v - avgMonthlyIncome) ** 2, 0) / (vals.length - 1);
      const sd = Math.sqrt(Math.max(0, variance));
      incomeCvPercent = Number(((sd / avgMonthlyIncome) * 100).toFixed(1));
      if (incomeCvPercent <= 15) incomeStability = 'Ổn định';
      else if (incomeCvPercent <= 35) incomeStability = 'Khá ổn định';
      else incomeStability = 'Biến động cao';
    }
  }

  const incomeSources = Array.from(incomeCatMap.entries())
    .map(([category, amount]) => ({
      category,
      amount: Math.round(amount),
      sharePercent: totalIncome > 0 ? Number(((amount / totalIncome) * 100).toFixed(1)) : 0
    }))
    .sort((a, b) => b.amount - a.amount);

  // C. Savings Capacity & Goals progress
  const goalsRows = db.prepare(`
    SELECT status, COUNT(*) AS cnt, COALESCE(SUM(target_amount), 0) AS total_target,
           COALESCE(SUM(saved_amount), 0) AS total_saved
    FROM savings_goals
    WHERE user_id = ? AND status != 'cancelled'
    GROUP BY status
  `).all(userId);

  let activeGoalsCount = 0;
  let completedGoalsCount = 0;
  let totalGoalsTarget = 0;
  let totalGoalsSaved = 0;
  for (const r of goalsRows) {
    if (r.status === 'completed') completedGoalsCount += Number(r.cnt);
    else activeGoalsCount += Number(r.cnt);
    totalGoalsTarget += Number(r.total_target || 0);
    totalGoalsSaved += Number(r.total_saved || 0);
  }
  const goalsCompletionPercent = totalGoalsTarget > 0
    ? Number(Math.min(100, (totalGoalsSaved / totalGoalsTarget) * 100).toFixed(1))
    : null;

  // D. Spending Habits across user's last 90 days up to period.toDate (plus current period)
  const habitExpenses = db.prepare(`
    SELECT amount, date, category_name
    FROM transactions
    WHERE user_id = ? AND type = 'expense' AND date BETWEEN ? AND ?
  `).all(userId, period.fromDate, period.toDate);

  const weekdayMap = new Map();
  for (let i = 0; i < 7; i++) weekdayMap.set(i, { day: WEEKDAY_NAMES_VI[i], amount: 0, count: 0 });
  const phaseMap = {
    early: { label: 'Đầu tháng (1–10)', amount: 0, count: 0 },
    mid: { label: 'Giữa tháng (11–20)', amount: 0, count: 0 },
    late: { label: 'Cuối tháng (21–31)', amount: 0, count: 0 }
  };

  for (const tx of habitExpenses) {
    const dt = new Date(`${tx.date}T00:00:00`);
    if (!Number.isNaN(dt.getTime())) {
      const wd = weekdayMap.get(dt.getDay());
      wd.amount += Number(tx.amount) || 0;
      wd.count += 1;

      const dayNum = dt.getDate();
      const phase = dayNum <= 10 ? phaseMap.early : (dayNum <= 20 ? phaseMap.mid : phaseMap.late);
      phase.amount += Number(tx.amount) || 0;
      phase.count += 1;
    }
  }

  const weekdayBreakdown = Array.from(weekdayMap.values()).map(d => ({
    ...d,
    amount: Math.round(d.amount)
  }));
  const peakSpendDay = [...weekdayBreakdown]
    .filter(d => d.count > 0)
    .sort((a, b) => b.amount - a.amount)[0] || null;
  const mostFrequentCategory = [...categoriesSorted].sort((a, b) => b.count - a.count)[0] || null;
  const peakMonthPhase = Object.values(phaseMap)
    .filter(p => p.count > 0)
    .sort((a, b) => b.amount - a.amount)[0] || null;

  const hasData = currentTxs.length > 0;
  const hasPrevData = prevTxs.length > 0;

  const verifiedMetrics = {
    period,
    hasData,
    hasPrevData,
    transactionCounts: {
      total: currentTxs.length,
      income: incomeCount,
      expense: expenseCount,
      prevTotal: prevTxs.length
    },
    summary: {
      totalIncome: Math.round(totalIncome),
      totalExpense: Math.round(totalExpense),
      netCashflow: Math.round(netCashflow),
      savingsRate,
      prevTotalIncome: Math.round(prevIncome),
      prevTotalExpense: Math.round(prevExpense),
      prevSavingsRate,
      expenseChangePercent,
      incomeChangePercent,
      topExpenseCategory: categoriesSorted[0] ? categoriesSorted[0].category : null,
      topExpenseAmount: categoriesSorted[0] ? categoriesSorted[0].amount : 0,
      topExpenseSharePercent: categoriesSorted[0] ? categoriesSorted[0].sharePercent : 0
    },
    spendingStructure: {
      categories: categoriesSorted,
      risingCategories: risingCategories.slice(0, 3),
      fallingCategories: fallingCategories.slice(0, 3)
    },
    incomeAnalysis: {
      avgMonthlyIncome: Math.round(avgMonthlyIncome),
      activeMonthsAnalyzed: monthlyIncomeRows.length,
      incomeStability,
      incomeCvPercent,
      primarySources: incomeSources.slice(0, 3)
    },
    savingsCapacity: {
      savingsRate,
      savingsRateDelta: (savingsRate !== null && prevSavingsRate !== null)
        ? Number((savingsRate - prevSavingsRate).toFixed(2))
        : null,
      activeGoalsCount,
      completedGoalsCount,
      totalGoalsSaved: Math.round(totalGoalsSaved),
      totalGoalsTarget: Math.round(totalGoalsTarget),
      goalsCompletionPercent
    },
    spendingHabits: {
      peakSpendDay,
      mostFrequentCategory,
      peakMonthPhase,
      monthPhases: Object.values(phaseMap).map(p => ({ ...p, amount: Math.round(p.amount) })),
      weekdayBreakdown
    }
  };

  return verifiedMetrics;
}

/**
 * Deterministic, purely data-grounded insights generator (no hallucination).
 */
function buildDeterministicInsights(metrics) {
  const highlights = [];
  const recommendations = [];

  if (!metrics.hasData) {
    return {
      headline: `Chưa có giao dịch nào trong ${metrics.period.label} để phân tích.`,
      highlights: [`Không tìm thấy giao dịch thu hoặc chi trong ${metrics.period.label}.`],
      recommendations: ['Hãy ghi nhận các khoản thu/chi thực tế trong kỳ này để FiNote bắt đầu phân tích thói quen tài chính cho bạn.'],
      narrative: `Trong ${metrics.period.label}, tài khoản chưa có dữ liệu giao dịch nên hệ thống không đưa ra nhận định về cơ cấu chi tiêu hay tỷ lệ tiết kiệm.`,
      provider: 'local-analytics',
      isFallback: true
    };
  }

  const s = metrics.summary;
  const topCat = s.topExpenseCategory;

  if (s.totalExpense > 0 && topCat) {
    highlights.push(
      `${topCat} là danh mục chi lớn nhất (${formatVnd(s.topExpenseAmount)}, chiếm ${s.topExpenseSharePercent}% tổng chi).`
    );
  }

  if (s.expenseChangePercent !== null) {
    const dir = s.expenseChangePercent >= 0 ? 'tăng' : 'giảm';
    highlights.push(
      `Tổng chi ${metrics.period.label} ${dir} ${Math.abs(s.expenseChangePercent)}% so với ${metrics.period.prevLabel} (${formatVnd(s.prevTotalExpense)}).`
    );
  } else {
    highlights.push(`Chưa có dữ liệu chi tiêu của ${metrics.period.prevLabel} để so sánh biến động theo kỳ.`);
  }

  if (s.savingsRate !== null) {
    if (s.savingsRate >= 20) {
      highlights.push(`Tỷ lệ tiết kiệm đạt ${s.savingsRate}% (dư ${formatVnd(s.netCashflow)}), ở mức tích cực.`);
    } else if (s.savingsRate >= 0) {
      highlights.push(`Tỷ lệ tiết kiệm đạt ${s.savingsRate}% (dư ${formatVnd(s.netCashflow)}), còn dư địa tối ưu thêm.`);
      recommendations.push('Mức tiết kiệm hiện dưới 20% thu nhập; bạn có thể rà soát các khoản chi không thiết yếu để tăng quỹ dự phòng.');
    } else {
      highlights.push(`Chi tiêu đang vượt thu nhập ${formatVnd(Math.abs(s.netCashflow))} (tỷ lệ tiết kiệm ${s.savingsRate}%).`);
      recommendations.push(`Cần kiểm soát ngay nhóm chi lớn nhất (${topCat || 'chi tiêu chung'}) để đưa dòng tiền về mức dương.`);
    }
  } else if (s.totalExpense > 0 && s.totalIncome === 0) {
    highlights.push(`Trong kỳ này có ${formatVnd(s.totalExpense)} tiền chi nhưng chưa ghi nhận khoản thu nhập nào nên chưa tính được tỷ lệ tiết kiệm.`);
  }

  if (metrics.spendingStructure.risingCategories.length > 0) {
    const topRise = metrics.spendingStructure.risingCategories[0];
    recommendations.push(
      `Danh mục "${topRise.category}" tăng ${topRise.changePercent}% so với kỳ trước (từ ${formatVnd(topRise.prevAmount)} lên ${formatVnd(topRise.amount)}); nên đặt ngân sách riêng nếu khoản tăng này lặp lại.`
    );
  }

  if (metrics.spendingHabits.peakSpendDay) {
    const d = metrics.spendingHabits.peakSpendDay;
    highlights.push(`Ngày chi tiêu nhiều nhất trong tuần là ${d.day} (${formatVnd(d.amount)} qua ${d.count} giao dịch).`);
  }

  if (metrics.incomeAnalysis.activeMonthsAnalyzed >= 2) {
    highlights.push(
      `Thu nhập ${metrics.incomeAnalysis.activeMonthsAnalyzed} tháng gần nhất ở mức "${metrics.incomeAnalysis.incomeStability}" (trung bình ${formatVnd(metrics.incomeAnalysis.avgMonthlyIncome)}/tháng).`
    );
  }

  if (recommendations.length === 0 && topCat) {
    recommendations.push(
      `Tiếp tục theo dõi danh mục "${topCat}" và duy trì tỷ lệ tiết kiệm ổn định qua các mục tiêu tích lũy của bạn.`
    );
  }

  const headline = s.totalIncome > 0
    ? `${metrics.period.label}: Thu ${formatVnd(s.totalIncome)}, Chi ${formatVnd(s.totalExpense)} (tiết kiệm ${s.savingsRate}%).`
    : `${metrics.period.label}: Đã ghi nhận tổng chi ${formatVnd(s.totalExpense)}.`;

  const narrativeParts = [headline, ...highlights.slice(0, 2), recommendations[0] || ''].filter(Boolean);

  return {
    headline,
    highlights,
    recommendations,
    narrative: narrativeParts.join(' '),
    provider: 'local-analytics',
    isFallback: true
  };
}

/**
 * Generate full Financial Insights + Summary, with optional LLM narrative grounded solely on verifiedMetrics.
 */
async function getFinancialInsightsReport(userId, options = {}) {
  const verifiedMetrics = computeFinancialInsightsData(userId, options);
  const localInterpretation = buildDeterministicInsights(verifiedMetrics);

  let aiInterpretation = localInterpretation;
  if (options.useLlm !== false && verifiedMetrics.hasData && getProviderStatus().configured) {
    const llmPrompt = [
      'Hãy viết một đoạn nhận xét tổng kết tài chính cá nhân ngắn gọn (3-4 câu tiếng Việt tự nhiên, chuyên nghiệp) CHỈ DỰA TRÊN số liệu JSON đã xác minh dưới đây.',
      'TUYỆT ĐỐI KHÔNG tự thêm số liệu, KHÔNG suy diễn giao dịch hoặc danh mục không có trong JSON.',
      JSON.stringify({
        period: verifiedMetrics.period.label,
        summary: verifiedMetrics.summary,
        topCategories: verifiedMetrics.spendingStructure.categories.slice(0, 3),
        risingCategories: verifiedMetrics.spendingStructure.risingCategories.slice(0, 2),
        incomeStability: verifiedMetrics.incomeAnalysis.incomeStability,
        peakSpendDay: verifiedMetrics.spendingHabits.peakSpendDay
      })
    ].join('\n');

    const llmRes = await generateGroundedExplanation({
      systemInstruction: 'Bạn là chuyên gia phân tích tài chính cá nhân FiNote. Chỉ diễn giải chính xác dựa trên số liệu được cung cấp, không bịa đặt số liệu và không khuyến nghị đầu tư.',
      prompt: llmPrompt,
      maxOutputTokens: 320
    });

    if (llmRes.ok && llmRes.text) {
      aiInterpretation = {
        ...localInterpretation,
        narrative: llmRes.text,
        provider: llmRes.provider,
        isFallback: false
      };
    }
  }

  return {
    verifiedMetrics,
    aiInterpretation
  };
}

module.exports = {
  resolvePeriodRange,
  computeFinancialInsightsData,
  buildDeterministicInsights,
  getFinancialInsightsReport
};
