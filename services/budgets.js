const dbHelper = require('../database');
const db = dbHelper.db;

function getPrevMonthStr(monthStr) {
  const [y, m] = monthStr.split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function getBudgetStatus(limit, spent) {
  if (!limit || limit <= 0) return { code: 'unset', label: 'Chưa thiết lập', percent: 0 };
  const percent = Math.round((spent / limit) * 1000) / 10;
  if (percent >= 100) return { code: 'exceeded', label: 'Đã vượt ngân sách', percent };
  if (percent >= 80) return { code: 'warning', label: 'Sắp đạt giới hạn', percent };
  return { code: 'safe', label: 'Chi tiêu trong giới hạn', percent };
}

function reconcileBudgetAlerts(userId, month) {
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return [];

  const monthlyRow = db.prepare('SELECT * FROM monthly_budgets WHERE user_id = ? AND month = ?').get(userId, month);
  const catBudgets = db.prepare(`
    SELECT cb.*, c.name as category_name
    FROM category_budgets cb
    JOIN categories c ON c.id = cb.category_id
    WHERE cb.user_id = ? AND cb.month = ?
  `).all(userId, month);

  const totalSpent = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) as total
    FROM transactions
    WHERE user_id = ? AND type = 'expense' AND substr(date, 1, 7) = ?
  `).get(userId, month).total;

  const spentByCatRows = db.prepare(`
    SELECT category_id, COALESCE(SUM(amount), 0) as total
    FROM transactions
    WHERE user_id = ? AND type = 'expense' AND substr(date, 1, 7) = ?
    GROUP BY category_id
  `).all(userId, month);
  const spentMap = new Map();
  for (const row of spentByCatRows) {
    spentMap.set(row.category_id, row.total);
  }

  const syncThreshold = (categoryId, limit, spent) => {
    const condCat = categoryId === null ? 'category_id IS NULL' : 'category_id = ?';
    const baseParams = categoryId === null ? [userId, month] : [userId, month, categoryId];

    if (!limit || limit <= 0) {
      db.prepare(`DELETE FROM budget_alerts WHERE user_id = ? AND month = ? AND ${condCat}`).run(...baseParams);
      return;
    }

    const pct = Math.round((spent / limit) * 1000) / 10;
    const activeThreshold = pct >= 100 ? 100 : (pct >= 80 ? 80 : null);

    if (activeThreshold === null) {
      db.prepare(`DELETE FROM budget_alerts WHERE user_id = ? AND month = ? AND ${condCat}`).run(...baseParams);
      return;
    }

    const inactiveThreshold = activeThreshold === 100 ? 80 : 100;
    db.prepare(`DELETE FROM budget_alerts WHERE user_id = ? AND month = ? AND ${condCat} AND threshold = ?`).run(...baseParams, inactiveThreshold);

    const existing = db.prepare(`SELECT id FROM budget_alerts WHERE user_id = ? AND month = ? AND ${condCat} AND threshold = ?`).get(...baseParams, activeThreshold);
    if (existing) {
      db.prepare('UPDATE budget_alerts SET usage_percent = ? WHERE id = ?').run(pct, existing.id);
    } else {
      db.prepare(`
        INSERT INTO budget_alerts (user_id, month, category_id, threshold, usage_percent, is_read)
        VALUES (?, ?, ?, ?, ?, 0)
      `).run(userId, month, categoryId, activeThreshold, pct);
    }
  };

  db.exec('BEGIN');
  try {
    syncThreshold(null, monthlyRow ? monthlyRow.total_limit : 0, totalSpent);
    for (const cb of catBudgets) {
      syncThreshold(cb.category_id, cb.amount, spentMap.get(cb.category_id) || 0);
    }
    // Remove orphan alerts for deleted category budgets
    db.prepare(`
      DELETE FROM budget_alerts
      WHERE user_id = ? AND month = ? AND category_id IS NOT NULL
        AND category_id NOT IN (SELECT category_id FROM category_budgets WHERE user_id = ? AND month = ?)
    `).run(userId, month, userId, month);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return getAlertsForMonth(userId, month);
}

function getAlertsForMonth(userId, month) {
  return db.prepare(`
    SELECT ba.*, COALESCE(c.name, 'Tổng ngân sách tháng') as target_name
    FROM budget_alerts ba
    LEFT JOIN categories c ON c.id = ba.category_id
    WHERE ba.user_id = ? AND ba.month = ?
    ORDER BY ba.threshold DESC, ba.usage_percent DESC, ba.id DESC
  `).all(userId, month);
}

function getBudgetOverview(userId, month) {
  reconcileBudgetAlerts(userId, month);

  const monthlyRow = db.prepare('SELECT * FROM monthly_budgets WHERE user_id = ? AND month = ?').get(userId, month);
  const totalLimit = monthlyRow ? monthlyRow.total_limit : 0;

  const totalSpent = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) as total
    FROM transactions
    WHERE user_id = ? AND type = 'expense' AND substr(date, 1, 7) = ?
  `).get(userId, month).total;

  const catBudgets = db.prepare(`
    SELECT cb.id, cb.category_id, cb.amount as limit_amount, cb.month,
           c.name as category_name, c.icon, c.color, c.type
    FROM category_budgets cb
    JOIN categories c ON c.id = cb.category_id
    WHERE cb.user_id = ? AND cb.month = ?
    ORDER BY cb.amount DESC, c.name ASC
  `).all(userId, month);

  const spentRows = db.prepare(`
    SELECT category_id, COALESCE(SUM(amount), 0) as total
    FROM transactions
    WHERE user_id = ? AND type = 'expense' AND substr(date, 1, 7) = ?
    GROUP BY category_id
  `).all(userId, month);
  const spentMap = new Map(spentRows.map(r => [r.category_id, r.total]));

  let allocatedCategoryTotal = 0;
  const categories = catBudgets.map(cb => {
    const spent = spentMap.get(cb.category_id) || 0;
    const remaining = cb.limit_amount - spent;
    const status = getBudgetStatus(cb.limit_amount, spent);
    allocatedCategoryTotal += cb.limit_amount;
    return {
      id: cb.id,
      categoryId: cb.category_id,
      categoryName: cb.category_name,
      icon: cb.icon,
      color: cb.color,
      month: cb.month,
      limitAmount: cb.limit_amount,
      spentAmount: spent,
      remainingAmount: remaining,
      percent: status.percent,
      status: status.code,
      statusLabel: status.label
    };
  });

  // Also list unbudgeted expense categories that have spending this month for visibility
  const budgetedIds = new Set(categories.map(c => c.categoryId));
  const allExpenseCats = db.prepare("SELECT * FROM categories WHERE type = 'expense' ORDER BY id ASC").all();
  const unbudgetedExpenses = [];
  for (const cat of allExpenseCats) {
    const spent = spentMap.get(cat.id) || 0;
    if (!budgetedIds.has(cat.id) && spent > 0) {
      unbudgetedExpenses.push({
        categoryId: cat.id,
        categoryName: cat.name,
        icon: cat.icon,
        color: cat.color,
        spentAmount: spent
      });
    }
  }

  const effectiveMonthlyLimit = totalLimit > 0 ? totalLimit : 0;
  const monthlyStatus = getBudgetStatus(effectiveMonthlyLimit, totalSpent);
  const alerts = getAlertsForMonth(userId, month);

  return {
    month,
    hasMonthlyBudget: Boolean(monthlyRow),
    monthlyBudget: {
      limitAmount: totalLimit,
      spentAmount: totalSpent,
      remainingAmount: totalLimit - totalSpent,
      allocatedCategoryTotal,
      percent: monthlyStatus.percent,
      status: monthlyStatus.code,
      statusLabel: monthlyStatus.label
    },
    categories,
    unbudgetedExpenses,
    alerts,
    unreadAlertCount: alerts.filter(a => a.is_read === 0).length
  };
}

function upsertMonthlyBudget(userId, month, totalLimit) {
  db.prepare(`
    INSERT INTO monthly_budgets (user_id, month, total_limit, updated_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id, month) DO UPDATE SET
      total_limit = excluded.total_limit,
      updated_at = CURRENT_TIMESTAMP
  `).run(userId, month, totalLimit);
  return getBudgetOverview(userId, month);
}

function deleteMonthlyBudget(userId, month) {
  db.exec('BEGIN');
  try {
    const res = db.prepare('DELETE FROM monthly_budgets WHERE user_id = ? AND month = ?').run(userId, month);
    db.prepare('DELETE FROM budget_alerts WHERE user_id = ? AND month = ? AND category_id IS NULL').run(userId, month);
    db.exec('COMMIT');
    return res;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function upsertCategoryBudget(userId, month, categoryId, amount) {
  db.prepare(`
    INSERT INTO category_budgets (user_id, month, category_id, amount, updated_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id, month, category_id) DO UPDATE SET
      amount = excluded.amount,
      updated_at = CURRENT_TIMESTAMP
  `).run(userId, month, categoryId, amount);
  return getBudgetOverview(userId, month);
}

function deleteCategoryBudget(userId, budgetId) {
  const row = db.prepare('SELECT * FROM category_budgets WHERE id = ? AND user_id = ?').get(budgetId, userId);
  if (!row) return null;
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM category_budgets WHERE id = ? AND user_id = ?').run(budgetId, userId);
    db.prepare('DELETE FROM budget_alerts WHERE user_id = ? AND month = ? AND category_id = ?').run(userId, row.month, row.category_id);
    db.exec('COMMIT');
    return row;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function copyFromPreviousMonth(userId, targetMonth) {
  const prevMonth = getPrevMonthStr(targetMonth);
  const prevMonthly = db.prepare('SELECT * FROM monthly_budgets WHERE user_id = ? AND month = ?').get(userId, prevMonth);
  const prevCats = db.prepare('SELECT * FROM category_budgets WHERE user_id = ? AND month = ?').all(userId, prevMonth);

  if (!prevMonthly && prevCats.length === 0) {
    return { copied: false, prevMonth, reason: `Không tìm thấy ngân sách nào ở ${prevMonth} để sao chép.` };
  }

  db.exec('BEGIN');
  try {
    if (prevMonthly) {
      db.prepare(`
        INSERT INTO monthly_budgets (user_id, month, total_limit, updated_at)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id, month) DO UPDATE SET
          total_limit = excluded.total_limit,
          updated_at = CURRENT_TIMESTAMP
      `).run(userId, targetMonth, prevMonthly.total_limit);
    }
    const upsertCat = db.prepare(`
      INSERT INTO category_budgets (user_id, month, category_id, amount, updated_at)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id, month, category_id) DO UPDATE SET
        amount = excluded.amount,
        updated_at = CURRENT_TIMESTAMP
    `);
    for (const item of prevCats) {
      upsertCat.run(userId, targetMonth, item.category_id, item.amount);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    copied: true,
    prevMonth,
    overview: getBudgetOverview(userId, targetMonth)
  };
}

function markAlertsRead(userId, month) {
  return db.prepare('UPDATE budget_alerts SET is_read = 1 WHERE user_id = ? AND month = ?').run(userId, month);
}

function getBudgetMonthsHistory(userId) {
  const rows = db.prepare(`
    SELECT month FROM monthly_budgets WHERE user_id = ?
    UNION
    SELECT month FROM category_budgets WHERE user_id = ?
    ORDER BY month DESC
  `).all(userId, userId);
  return rows.map(r => r.month);
}

module.exports = {
  getBudgetOverview,
  reconcileBudgetAlerts,
  upsertMonthlyBudget,
  deleteMonthlyBudget,
  upsertCategoryBudget,
  deleteCategoryBudget,
  copyFromPreviousMonth,
  markAlertsRead,
  getBudgetMonthsHistory
};
