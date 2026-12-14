const dbHelper = require('../database');
const budgetsService = require('./budgets');
const db = dbHelper.db;

function recomputeGoalTotals(goalId, { resumeIfPaused = false } = {}) {
  const goal = db.prepare('SELECT * FROM savings_goals WHERE id = ?').get(goalId);
  if (!goal) return null;

  const totalSaved = db.prepare('SELECT COALESCE(SUM(amount), 0) as total FROM goal_contributions WHERE goal_id = ?').get(goalId).total;
  let newStatus = goal.status;
  let completedAt = goal.completed_at;
  let justCompleted = false;

  const canTransition = goal.status !== 'cancelled' && (goal.status !== 'paused' || resumeIfPaused);
  if (canTransition) {
    if (totalSaved >= goal.target_amount) {
      if (goal.status !== 'completed') {
        justCompleted = true;
        completedAt = new Date().toISOString();
      }
      newStatus = 'completed';
    } else {
      newStatus = 'active';
      completedAt = null;
    }
  }

  db.prepare(`
    UPDATE savings_goals
    SET saved_amount = ?, status = ?, completed_at = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(totalSaved, newStatus, completedAt, goalId);

  return {
    goal: db.prepare('SELECT * FROM savings_goals WHERE id = ?').get(goalId),
    justCompleted
  };
}

function enrichGoal(goal) {
  const internalSaved = db.prepare('SELECT COALESCE(SUM(amount), 0) as total FROM goal_contributions WHERE goal_id = ? AND linked_transaction_id IS NULL').get(goal.id).total;
  const linkedSaved = db.prepare('SELECT COALESCE(SUM(amount), 0) as total FROM goal_contributions WHERE goal_id = ? AND linked_transaction_id IS NOT NULL').get(goal.id).total;
  const contribCount = db.prepare('SELECT COUNT(*) as cnt FROM goal_contributions WHERE goal_id = ?').get(goal.id).cnt;

  const remainingAmount = Math.max(0, goal.target_amount - goal.saved_amount);
  const progressPercent = goal.target_amount > 0
    ? Math.min(100, Math.round((goal.saved_amount / goal.target_amount) * 1000) / 10)
    : 0;

  let daysRemaining = null;
  if (goal.target_date) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(goal.target_date + 'T00:00:00');
    daysRemaining = Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  }

  return {
    ...goal,
    remainingAmount,
    progressPercent,
    daysRemaining,
    internalSaved,
    linkedSaved,
    contribCount
  };
}

function getGoalsOverview(userId, statusFilter = 'all') {
  let sql = 'SELECT * FROM savings_goals WHERE user_id = ?';
  const params = [userId];
  if (statusFilter && statusFilter !== 'all') {
    sql += ' AND status = ?';
    params.push(statusFilter);
  }
  sql += ' ORDER BY CASE status WHEN \'active\' THEN 1 WHEN \'paused\' THEN 2 WHEN \'completed\' THEN 3 ELSE 4 END, id DESC';

  const goals = db.prepare(sql).all(...params).map(enrichGoal);
  const balance = dbHelper.getBalanceOverview(userId);

  return {
    goals,
    balance
  };
}

function getGoalDetail(userId, goalId) {
  const goal = db.prepare('SELECT * FROM savings_goals WHERE id = ? AND user_id = ?').get(goalId, userId);
  if (!goal) return null;

  const contributions = db.prepare(`
    SELECT gc.*, t.category_name as linked_category_name, t.description as linked_description
    FROM goal_contributions gc
    LEFT JOIN transactions t ON t.id = gc.linked_transaction_id
    WHERE gc.goal_id = ? AND gc.user_id = ?
    ORDER BY gc.date DESC, gc.id DESC
  `).all(goalId, userId);

  return {
    goal: enrichGoal(goal),
    contributions,
    balance: dbHelper.getBalanceOverview(userId)
  };
}

function createGoal(userId, { name, description, targetAmount, initialSavedAmount, startDate, targetDate, icon, color }) {
  const initialSaved = Number(initialSavedAmount) || 0;
  const isCompleted = initialSaved >= targetAmount;

  let newGoalId;
  db.exec('BEGIN');
  try {
    const res = db.prepare(`
      INSERT INTO savings_goals (
        user_id, name, description, target_amount, saved_amount,
        start_date, target_date, icon, color, status, completed_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      userId,
      name,
      description || '',
      targetAmount,
      initialSaved,
      startDate,
      targetDate || null,
      icon || '🎯',
      color || '#3b82f6',
      isCompleted ? 'completed' : 'active',
      isCompleted ? new Date().toISOString() : null
    );
    newGoalId = res.lastInsertRowid;

    if (initialSaved > 0) {
      db.prepare(`
        INSERT INTO goal_contributions (goal_id, user_id, amount, date, note, linked_transaction_id)
        VALUES (?, ?, ?, ?, ?, NULL)
      `).run(newGoalId, userId, initialSaved, startDate, 'Số dư khởi tạo mục tiêu');
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    goal: enrichGoal(db.prepare('SELECT * FROM savings_goals WHERE id = ?').get(newGoalId)),
    balance: dbHelper.getBalanceOverview(userId)
  };
}

function updateGoal(userId, goalId, { name, description, targetAmount, startDate, targetDate, icon, color, status }) {
  const existing = db.prepare('SELECT * FROM savings_goals WHERE id = ? AND user_id = ?').get(goalId, userId);
  if (!existing) return null;

  const nextTarget = targetAmount !== undefined ? targetAmount : existing.target_amount;
  const nextStatus = status || existing.status;

  let finalStatus = nextStatus;
  let completedAt = existing.completed_at;
  let justCompleted = false;
  let reopenedFromCompleted = false;

  if (nextStatus === 'active' && existing.saved_amount >= nextTarget) {
    finalStatus = 'completed';
    completedAt = existing.completed_at || new Date().toISOString();
    justCompleted = existing.status !== 'completed';
  } else if (existing.status === 'completed' && nextStatus === 'completed' && existing.saved_amount < nextTarget) {
    finalStatus = 'active';
    completedAt = null;
    reopenedFromCompleted = true;
  } else if (nextStatus === 'completed' && !completedAt) {
    completedAt = new Date().toISOString();
    justCompleted = existing.status !== 'completed';
  } else if (nextStatus !== 'completed') {
    completedAt = null;
  }

  db.prepare(`
    UPDATE savings_goals
    SET name = ?, description = ?, target_amount = ?, start_date = ?, target_date = ?,
        icon = ?, color = ?, status = ?, completed_at = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND user_id = ?
  `).run(
    name !== undefined ? name : existing.name,
    description !== undefined ? description : existing.description,
    nextTarget,
    startDate !== undefined ? startDate : existing.start_date,
    targetDate !== undefined ? (targetDate || null) : existing.target_date,
    icon !== undefined ? icon : existing.icon,
    color !== undefined ? color : existing.color,
    finalStatus,
    completedAt,
    goalId,
    userId
  );

  return {
    goal: enrichGoal(db.prepare('SELECT * FROM savings_goals WHERE id = ?').get(goalId)),
    justCompleted,
    reopenedFromCompleted,
    balance: dbHelper.getBalanceOverview(userId)
  };
}

function deleteGoal(userId, goalId) {
  const existing = db.prepare('SELECT * FROM savings_goals WHERE id = ? AND user_id = ?').get(goalId, userId);
  if (!existing) return null;
  db.prepare('DELETE FROM savings_goals WHERE id = ? AND user_id = ?').run(goalId, userId);
  return { deleted: true, balance: dbHelper.getBalanceOverview(userId) };
}

function resolveSavingsExpenseCategory(categoryName) {
  if (categoryName) {
    const found = db.prepare("SELECT * FROM categories WHERE LOWER(name) = LOWER(?) AND type = 'expense'").get(categoryName.trim());
    if (found) return found;
  }
  return (
    db.prepare("SELECT * FROM categories WHERE LOWER(name) = LOWER('Tiết kiệm') AND type = 'expense'").get() ||
    db.prepare("SELECT * FROM categories WHERE LOWER(name) = LOWER('Khác') AND type = 'expense'").get()
  );
}

function addContribution(userId, goalId, { amount, date, note, linkAsExpense, categoryName }) {
  const goal = db.prepare('SELECT * FROM savings_goals WHERE id = ? AND user_id = ?').get(goalId, userId);
  if (!goal) return { error: 'Không tìm thấy mục tiêu tiết kiệm.', status: 404 };
  if (goal.status === 'cancelled') {
    return { error: 'Không thể đóng góp vào mục tiêu đã hủy.', status: 400 };
  }
  if (goal.status === 'completed') {
    return { error: 'Mục tiêu đã hoàn thành, không thể đóng góp thêm. Hãy tăng số tiền mục tiêu nếu muốn tiếp tục.', status: 400 };
  }

  const wasPaused = goal.status === 'paused';
  let linkedTxId = null;
  let resultInfo;

  db.exec('BEGIN');
  try {
    if (linkAsExpense) {
      const cat = resolveSavingsExpenseCategory(categoryName);
      if (!cat) {
        throw new Error('Không tìm thấy danh mục chi tiêu hợp lệ để liên kết.');
      }
      const txRes = dbHelper.createTransaction(
        userId,
        'expense',
        amount,
        date,
        cat.id,
        cat.name,
        `Đóng góp mục tiêu: ${goal.name}`,
        note || `Liên kết mục tiêu #${goal.id}`
      );
      linkedTxId = txRes.lastInsertRowid;
    }

    const contribRes = db.prepare(`
      INSERT INTO goal_contributions (goal_id, user_id, amount, date, note, linked_transaction_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(goalId, userId, amount, date, note || '', linkedTxId);

    resultInfo = recomputeGoalTotals(goalId, { resumeIfPaused: true });
    db.exec('COMMIT');

    if (linkAsExpense) {
      budgetsService.reconcileBudgetAlerts(userId, date.slice(0, 7));
    }

    const contribution = db.prepare('SELECT * FROM goal_contributions WHERE id = ?').get(contribRes.lastInsertRowid);
    return {
      contribution,
      goal: enrichGoal(resultInfo.goal),
      justCompleted: resultInfo.justCompleted,
      resumedFromPaused: wasPaused && resultInfo.goal.status === 'active',
      balance: dbHelper.getBalanceOverview(userId)
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function updateContribution(userId, contribId, { amount, date, note, linkAsExpense, categoryName }) {
  const existing = db.prepare('SELECT * FROM goal_contributions WHERE id = ? AND user_id = ?').get(contribId, userId);
  if (!existing) return { error: 'Không tìm thấy khoản đóng góp.', status: 404 };

  const goal = db.prepare('SELECT * FROM savings_goals WHERE id = ? AND user_id = ?').get(existing.goal_id, userId);
  if (!goal) return { error: 'Không tìm thấy mục tiêu.', status: 404 };

  const affectedMonths = new Set();
  if (existing.linked_transaction_id) {
    const oldTx = dbHelper.getTransactionById(existing.linked_transaction_id, userId);
    if (oldTx) affectedMonths.add(oldTx.date.slice(0, 7));
  }

  let nextLinkedTxId = existing.linked_transaction_id;
  let resultInfo;

  db.exec('BEGIN');
  try {
    const shouldLink = linkAsExpense !== undefined ? Boolean(linkAsExpense) : Boolean(existing.linked_transaction_id);

    if (shouldLink && nextLinkedTxId) {
      const cat = resolveSavingsExpenseCategory(categoryName);
      const oldTx = dbHelper.getTransactionById(nextLinkedTxId, userId);
      if (oldTx && cat) {
        dbHelper.updateTransaction(
          nextLinkedTxId,
          userId,
          'expense',
          amount,
          date,
          cat.id,
          cat.name,
          `Đóng góp mục tiêu: ${goal.name}`,
          note || oldTx.note
        );
        affectedMonths.add(date.slice(0, 7));
      }
    } else if (shouldLink && !nextLinkedTxId) {
      const cat = resolveSavingsExpenseCategory(categoryName);
      const txRes = dbHelper.createTransaction(
        userId,
        'expense',
        amount,
        date,
        cat.id,
        cat.name,
        `Đóng góp mục tiêu: ${goal.name}`,
        note || `Liên kết mục tiêu #${goal.id}`
      );
      nextLinkedTxId = txRes.lastInsertRowid;
      affectedMonths.add(date.slice(0, 7));
    } else if (!shouldLink && nextLinkedTxId) {
      dbHelper.deleteTransaction(nextLinkedTxId, userId);
      nextLinkedTxId = null;
    }

    db.prepare(`
      UPDATE goal_contributions
      SET amount = ?, date = ?, note = ?, linked_transaction_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND user_id = ?
    `).run(amount, date, note || '', nextLinkedTxId, contribId, userId);

    resultInfo = recomputeGoalTotals(existing.goal_id);
    db.exec('COMMIT');

    for (const m of affectedMonths) {
      budgetsService.reconcileBudgetAlerts(userId, m);
    }

    return {
      contribution: db.prepare('SELECT * FROM goal_contributions WHERE id = ?').get(contribId),
      goal: enrichGoal(resultInfo.goal),
      justCompleted: resultInfo.justCompleted,
      balance: dbHelper.getBalanceOverview(userId)
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function deleteContribution(userId, contribId) {
  const existing = db.prepare('SELECT * FROM goal_contributions WHERE id = ? AND user_id = ?').get(contribId, userId);
  if (!existing) return { error: 'Không tìm thấy khoản đóng góp.', status: 404 };

  let linkedMonth = null;
  db.exec('BEGIN');
  try {
    if (existing.linked_transaction_id) {
      const linkedTx = dbHelper.getTransactionById(existing.linked_transaction_id, userId);
      if (linkedTx) linkedMonth = linkedTx.date.slice(0, 7);
      dbHelper.deleteTransaction(existing.linked_transaction_id, userId);
    }

    db.prepare('DELETE FROM goal_contributions WHERE id = ? AND user_id = ?').run(contribId, userId);
    const resultInfo = recomputeGoalTotals(existing.goal_id);
    db.exec('COMMIT');

    if (linkedMonth) {
      budgetsService.reconcileBudgetAlerts(userId, linkedMonth);
    }

    return {
      goal: enrichGoal(resultInfo.goal),
      balance: dbHelper.getBalanceOverview(userId)
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = {
  getGoalsOverview,
  getGoalDetail,
  createGoal,
  updateGoal,
  deleteGoal,
  addContribution,
  updateContribution,
  deleteContribution
};
