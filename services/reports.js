const dbHelper = require('../database');
const db = dbHelper.db;

function formatUtcDate(dt) {
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function resolvePeriodDates(period, { month, year, fromDate, toDate } = {}) {
  const now = new Date();
  const curY = now.getFullYear();
  const curM = now.getMonth() + 1;
  const curD = now.getDate();

  if (period === 'custom' && fromDate && toDate) {
    const start = new Date(`${fromDate}T00:00:00Z`);
    const end = new Date(`${toDate}T00:00:00Z`);
    const diffDays = Math.max(1, Math.round((end - start) / 86400000) + 1);
    const prevEnd = new Date(start.getTime() - 86400000);
    const prevStart = new Date(prevEnd.getTime() - (diffDays - 1) * 86400000);
    return {
      period: 'custom',
      label: `Từ ${fromDate} đến ${toDate}`,
      fromDate,
      toDate,
      prevFromDate: formatUtcDate(prevStart),
      prevToDate: formatUtcDate(prevEnd),
      groupBy: diffDays > 60 ? 'month' : 'day'
    };
  }

  if (period === 'week') {
    const utcNow = new Date(Date.UTC(curY, curM - 1, curD));
    const dayOfWeek = utcNow.getUTCDay() === 0 ? 7 : utcNow.getUTCDay(); // Mon=1..Sun=7
    const start = new Date(Date.UTC(curY, curM - 1, curD - dayOfWeek + 1));
    const end = new Date(start.getTime() + 6 * 86400000);
    const prevStart = new Date(start.getTime() - 7 * 86400000);
    const prevEnd = new Date(start.getTime() - 86400000);
    return {
      period: 'week',
      label: `Tuần này (${formatUtcDate(start)} → ${formatUtcDate(end)})`,
      fromDate: formatUtcDate(start),
      toDate: formatUtcDate(end),
      prevFromDate: formatUtcDate(prevStart),
      prevToDate: formatUtcDate(prevEnd),
      groupBy: 'day'
    };
  }

  if (period === 'quarter') {
    const targetY = parseInt(year, 10) || curY;
    const targetQ = Math.floor((curM - 1) / 3) + 1;
    const startM = (targetQ - 1) * 3 + 1;
    const endM = startM + 2;
    const endDay = new Date(Date.UTC(targetY, endM, 0)).getUTCDate();
    const startStr = `${targetY}-${String(startM).padStart(2, '0')}-01`;
    const endStr = `${targetY}-${String(endM).padStart(2, '0')}-${String(endDay).padStart(2, '0')}`;

    const prevQ = targetQ === 1 ? 4 : targetQ - 1;
    const prevY = targetQ === 1 ? targetY - 1 : targetY;
    const pStartM = (prevQ - 1) * 3 + 1;
    const pEndM = pStartM + 2;
    const pEndDay = new Date(Date.UTC(prevY, pEndM, 0)).getUTCDate();

    return {
      period: 'quarter',
      label: `Quý ${targetQ}/${targetY}`,
      fromDate: startStr,
      toDate: endStr,
      prevFromDate: `${prevY}-${String(pStartM).padStart(2, '0')}-01`,
      prevToDate: `${prevY}-${String(pEndM).padStart(2, '0')}-${String(pEndDay).padStart(2, '0')}`,
      groupBy: 'month'
    };
  }

  if (period === 'year') {
    const targetY = parseInt(year, 10) || curY;
    return {
      period: 'year',
      label: `Năm ${targetY}`,
      fromDate: `${targetY}-01-01`,
      toDate: `${targetY}-12-31`,
      prevFromDate: `${targetY - 1}-01-01`,
      prevToDate: `${targetY - 1}-12-31`,
      groupBy: 'month'
    };
  }

  // Default: month
  const targetMonth = (month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    ? month
    : `${curY}-${String(curM).padStart(2, '0')}`;
  const [y, m] = targetMonth.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();

  const prevDt = new Date(Date.UTC(y, m - 2, 1));
  const prevY = prevDt.getUTCFullYear();
  const prevM = prevDt.getUTCMonth() + 1;
  const prevLastDay = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate();

  return {
    period: 'month',
    month: targetMonth,
    label: `Tháng ${m}/${y}`,
    fromDate: `${targetMonth}-01`,
    toDate: `${targetMonth}-${String(lastDay).padStart(2, '0')}`,
    prevFromDate: `${prevY}-${String(prevM).padStart(2, '0')}-01`,
    prevToDate: `${prevY}-${String(prevM).padStart(2, '0')}-${String(prevLastDay).padStart(2, '0')}`,
    groupBy: 'day'
  };
}

function getAdvancedReport(userId, query = {}) {
  const resolved = resolvePeriodDates(query.period || 'month', query);
  const { fromDate, toDate, prevFromDate, prevToDate, groupBy } = resolved;

  const totalsRow = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) as totalIncome,
      COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) as totalExpense,
      COUNT(*) as transactionCount
    FROM transactions
    WHERE user_id = ? AND date >= ? AND date <= ?
  `).get(userId, fromDate, toDate);

  const prevTotalsRow = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) as totalIncome,
      COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) as totalExpense,
      COUNT(*) as transactionCount
    FROM transactions
    WHERE user_id = ? AND date >= ? AND date <= ?
  `).get(userId, prevFromDate, prevToDate);

  const totalIncome = totalsRow.totalIncome;
  const totalExpense = totalsRow.totalExpense;
  const netCashflow = totalIncome - totalExpense;
  const savingsRate = totalIncome > 0
    ? Math.round(((totalIncome - totalExpense) / totalIncome) * 1000) / 10
    : null;

  const balanceOverview = dbHelper.getBalanceOverview(userId);

  // Category breakdown for Expenses (Donut chart)
  const catExpenseRows = db.prepare(`
    SELECT
      COALESCE(c.id, 0) as categoryId,
      t.category_name as categoryName,
      COALESCE(c.color, '#64748b') as color,
      COALESCE(c.icon, 'tag') as icon,
      SUM(t.amount) as totalAmount,
      COUNT(*) as txCount
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.user_id = ? AND t.type = 'expense' AND t.date >= ? AND t.date <= ?
    GROUP BY t.category_name
    ORDER BY totalAmount DESC
  `).all(userId, fromDate, toDate);

  const categoryBreakdown = catExpenseRows.map(row => ({
    ...row,
    percent: totalExpense > 0 ? Math.round((row.totalAmount / totalExpense) * 1000) / 10 : 0
  }));

  // Time series within selected range (grouped by day or month)
  const bucketExpr = groupBy === 'month' ? 'substr(date, 1, 7)' : 'date';
  const timeSeriesRows = db.prepare(`
    SELECT
      ${bucketExpr} as bucket,
      SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) as totalIncome,
      SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) as totalExpense
    FROM transactions
    WHERE user_id = ? AND date >= ? AND date <= ?
    GROUP BY ${bucketExpr}
    ORDER BY bucket ASC
  `).all(userId, fromDate, toDate);

  // Trend Analysis Insights (strictly computed from real data, never fabricated)
  const insights = [];
  if (totalsRow.transactionCount === 0) {
    insights.push({
      level: 'info',
      text: `Chưa có dữ liệu giao dịch trong ${resolved.label} để phân tích xu hướng.`
    });
  } else {
    if (prevTotalsRow.transactionCount === 0) {
      insights.push({
        level: 'info',
        text: `Chưa đủ dữ liệu kỳ trước (${prevFromDate} → ${prevToDate}) để so sánh biến động chi tiêu và thu nhập.`
      });
    } else {
      if (prevTotalsRow.totalExpense > 0) {
        const diffExp = totalExpense - prevTotalsRow.totalExpense;
        const pctExp = Math.round((diffExp / prevTotalsRow.totalExpense) * 1000) / 10;
        if (diffExp > 0) {
          insights.push({ level: 'warn', text: `Tổng chi tiêu kỳ này tăng ${pctExp}% (+${Math.round(diffExp).toLocaleString('vi-VN')}đ) so với kỳ trước.` });
        } else if (diffExp < 0) {
          insights.push({ level: 'ok', text: `Tổng chi tiêu kỳ này giảm ${Math.abs(pctExp)}% (-${Math.round(Math.abs(diffExp)).toLocaleString('vi-VN')}đ) so với kỳ trước.` });
        } else {
          insights.push({ level: 'info', text: 'Tổng chi tiêu kỳ này giữ nguyên so với kỳ trước.' });
        }
      }
      if (prevTotalsRow.totalIncome > 0) {
        const diffInc = totalIncome - prevTotalsRow.totalIncome;
        const pctInc = Math.round((diffInc / prevTotalsRow.totalIncome) * 1000) / 10;
        if (diffInc > 0) {
          insights.push({ level: 'ok', text: `Thu nhập kỳ này cao hơn ${pctInc}% so với kỳ trước.` });
        } else if (diffInc < 0) {
          insights.push({ level: 'warn', text: `Thu nhập kỳ này giảm ${Math.abs(pctInc)}% so với kỳ trước.` });
        }
      }
    }

    if (categoryBreakdown.length > 0) {
      const topCat = categoryBreakdown[0];
      insights.push({
        level: topCat.percent >= 45 ? 'warn' : 'info',
        text: `Danh mục "${topCat.categoryName}" chiếm tỷ trọng chi tiêu lớn nhất (${topCat.percent}%, tương đương ${Math.round(topCat.totalAmount).toLocaleString('vi-VN')}đ).`
      });
    }

    if (savingsRate !== null) {
      if (savingsRate >= 20) {
        insights.push({ level: 'ok', text: `Tỷ lệ tiết kiệm kỳ này đạt ${savingsRate}% tổng thu nhập (mức tích cực).` });
      } else if (savingsRate < 0) {
        insights.push({ level: 'warn', text: `Chi tiêu đang vượt thu nhập trong kỳ (${savingsRate}% tỷ lệ tiết kiệm).` });
      } else {
        insights.push({ level: 'info', text: `Tỷ lệ tiết kiệm kỳ này là ${savingsRate}% tổng thu nhập.` });
      }
    }

    // Check monthly budget usage if viewing a single month
    if (resolved.period === 'month' && resolved.month) {
      const mb = db.prepare('SELECT total_limit FROM monthly_budgets WHERE user_id = ? AND month = ?').get(userId, resolved.month);
      if (mb && mb.total_limit > 0) {
        const pct = Math.round((totalExpense / mb.total_limit) * 1000) / 10;
        if (pct >= 100) {
          insights.push({ level: 'warn', text: `Chi tiêu ${resolved.label} đã vượt ngân sách tháng (${pct}% / ${Math.round(mb.total_limit).toLocaleString('vi-VN')}đ).` });
        } else if (pct >= 80) {
          insights.push({ level: 'warn', text: `Tổng chi tiêu đang tiến gần hạn mức ngân sách tháng (${pct}%).` });
        }
      }
    }
  }

  return {
    range: resolved,
    summary: {
      totalIncome,
      totalExpense,
      netCashflow,
      savingsRate,
      transactionCount: totalsRow.transactionCount,
      ...balanceOverview
    },
    previousSummary: {
      totalIncome: prevTotalsRow.totalIncome,
      totalExpense: prevTotalsRow.totalExpense,
      transactionCount: prevTotalsRow.transactionCount
    },
    categoryBreakdown,
    timeSeries: timeSeriesRows,
    insights,
    varianceHistory: dbHelper.getMonthlyVariance(userId)
  };
}

module.exports = {
  resolvePeriodDates,
  getAdvancedReport
};
