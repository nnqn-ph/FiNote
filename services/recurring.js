const dbHelper = require('../database');
const budgetsService = require('./budgets');
const anomalyDetection = require('../ai/anomaly_detection');
const db = dbHelper.db;

function getTodayDateStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function daysInMonth(year, month1to12) {
  return new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
}

function formatUtcDate(dt) {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function computeNextRunDate(currentDateStr, frequency, anchorDay) {
  const [y, m, d] = currentDateStr.split('-').map(Number);

  if (frequency === 'daily') {
    return formatUtcDate(new Date(Date.UTC(y, m - 1, d + 1)));
  }
  if (frequency === 'weekly') {
    return formatUtcDate(new Date(Date.UTC(y, m - 1, d + 7)));
  }
  if (frequency === 'monthly') {
    let nextY = y;
    let nextM = m + 1;
    if (nextM > 12) {
      nextM = 1;
      nextY += 1;
    }
    const clampedDay = Math.min(anchorDay, daysInMonth(nextY, nextM));
    return `${nextY}-${String(nextM).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
  }
  if (frequency === 'yearly') {
    const nextY = y + 1;
    const clampedDay = Math.min(anchorDay, daysInMonth(nextY, m));
    return `${nextY}-${String(m).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
  }
  return null;
}

function processDueRecurring(userId = null, asOfDateStr = null) {
  const targetDate = asOfDateStr || getTodayDateStr();
  let sql = "SELECT * FROM recurring_transactions WHERE status = 'active' AND next_run_date IS NOT NULL AND next_run_date <= ?";
  const params = [targetDate];
  if (userId !== null && userId !== undefined) {
    sql += ' AND user_id = ?';
    params.push(userId);
  }

  const dueRules = db.prepare(sql).all(...params);
  const generated = [];
  const affectedBudgetMonths = new Set();

  for (const initialRule of dueRules) {
    let currentNext = initialRule.next_run_date;
    let iterations = 0;

    while (currentNext && currentNext <= targetDate && iterations < 500) {
      iterations++;

      if (initialRule.end_date && currentNext > initialRule.end_date) {
        db.prepare('UPDATE recurring_transactions SET next_run_date = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(initialRule.id);
        currentNext = null;
        break;
      }

      const scheduledDate = currentNext;
      let followingDate = computeNextRunDate(scheduledDate, initialRule.frequency, initialRule.anchor_day);
      if (initialRule.end_date && followingDate && followingDate > initialRule.end_date) {
        followingDate = null;
      }

      db.exec('BEGIN');
      try {
        const existingExec = db.prepare(
          'SELECT id FROM recurring_executions WHERE recurring_id = ? AND scheduled_date = ?'
        ).get(initialRule.id, scheduledDate);

        if (!existingExec) {
          const txRes = dbHelper.createTransaction(
            initialRule.user_id,
            initialRule.type,
            initialRule.amount,
            scheduledDate,
            initialRule.category_id,
            initialRule.category_name,
            initialRule.description || initialRule.name,
            initialRule.note ? `${initialRule.note} (Tự động định kỳ)` : `Giao dịch định kỳ: ${initialRule.name}`,
            initialRule.id
          );

          db.prepare(`
            INSERT INTO recurring_executions (recurring_id, user_id, scheduled_date, transaction_id, status, message)
            VALUES (?, ?, ?, ?, 'success', ?)
          `).run(initialRule.id, initialRule.user_id, scheduledDate, txRes.lastInsertRowid, 'Tạo giao dịch tự động thành công');

          generated.push({
            recurringId: initialRule.id,
            scheduledDate,
            transactionId: txRes.lastInsertRowid
          });

          if (initialRule.type === 'expense') {
            affectedBudgetMonths.add(`${initialRule.user_id}::${scheduledDate.slice(0, 7)}`);
          }
        }

        db.prepare(`
          UPDATE recurring_transactions
          SET last_run_date = ?, next_run_date = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(scheduledDate, followingDate, initialRule.id);

        db.exec('COMMIT');
        currentNext = followingDate;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  for (const key of affectedBudgetMonths) {
    const [uidStr, month] = key.split('::');
    const uid = parseInt(uidStr, 10);
    budgetsService.reconcileBudgetAlerts(uid, month);
    try {
      anomalyDetection.runAnomalyDetection(uid, { month });
    } catch (_) {
      // Non-fatal: anomaly detection failure must not break recurring transaction generation
    }
  }

  return { generatedCount: generated.length, generated };
}

function getRecurringOverview(userId, syncAsOfDate = null) {
  processDueRecurring(userId, syncAsOfDate || getTodayDateStr());

  const schedules = db.prepare(`
    SELECT rt.*,
      (SELECT COUNT(*) FROM recurring_executions re WHERE re.recurring_id = rt.id AND re.status = 'success') as execution_count
    FROM recurring_transactions rt
    WHERE rt.user_id = ?
    ORDER BY CASE rt.status WHEN 'active' THEN 1 ELSE 2 END, rt.id DESC
  `).all(userId);

  const history = db.prepare(`
    SELECT re.*, rt.name as recurring_name, rt.type, rt.amount, rt.category_name
    FROM recurring_executions re
    JOIN recurring_transactions rt ON rt.id = re.recurring_id
    WHERE re.user_id = ?
    ORDER BY re.scheduled_date DESC, re.id DESC
    LIMIT 30
  `).all(userId);

  return { schedules, history };
}

function createRecurring(userId, payload, syncAsOfDate = null) {
  const { name, type, amount, categoryId, categoryName, description, note, frequency, startDate, endDate } = payload;
  const anchorDay = parseInt(startDate.split('-')[2], 10);

  const res = db.prepare(`
    INSERT INTO recurring_transactions (
      user_id, name, type, amount, category_id, category_name,
      description, note, frequency, anchor_day, start_date, end_date,
      next_run_date, status
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
  `).run(
    userId,
    name,
    type,
    amount,
    categoryId,
    categoryName,
    description || name,
    note || '',
    frequency,
    anchorDay,
    startDate,
    endDate || null,
    startDate
  );

  const newId = res.lastInsertRowid;
  // Run catch-up immediately if start_date <= today (or test asOfDate)
  processDueRecurring(userId, syncAsOfDate || getTodayDateStr());

  return {
    schedule: db.prepare('SELECT * FROM recurring_transactions WHERE id = ?').get(newId)
  };
}

function updateRecurring(userId, id, payload) {
  const existing = db.prepare('SELECT * FROM recurring_transactions WHERE id = ? AND user_id = ?').get(id, userId);
  if (!existing) return null;

  const { name, type, amount, categoryId, categoryName, description, note, frequency, startDate, endDate, status } = payload;
  const nextFreq = frequency || existing.frequency;
  const nextStart = startDate || existing.start_date;
  const anchorDay = parseInt(nextStart.split('-')[2], 10);
  const nextEnd = endDate !== undefined ? (endDate || null) : existing.end_date;

  // Preserve forward next_run_date unless schedule cadence/start changed; never rewind past skipped paused periods
  let nextRun = existing.next_run_date;
  const scheduleChanged = nextFreq !== existing.frequency || nextStart !== existing.start_date;
  if (!existing.last_run_date && !existing.next_run_date) {
    nextRun = nextStart;
  } else if (!existing.last_run_date) {
    nextRun = scheduleChanged ? nextStart : existing.next_run_date;
  } else if (scheduleChanged) {
    nextRun = computeNextRunDate(existing.last_run_date, nextFreq, anchorDay);
    if (existing.next_run_date && nextRun && nextRun < existing.next_run_date) {
      let guard = 0;
      while (nextRun && nextRun < existing.next_run_date && guard < 1000) {
        guard++;
        nextRun = computeNextRunDate(nextRun, nextFreq, anchorDay);
      }
    }
  } else if (nextRun === null && existing.last_run_date) {
    const candidate = computeNextRunDate(existing.last_run_date, nextFreq, anchorDay);
    if (!nextEnd || (candidate && candidate <= nextEnd)) {
      nextRun = candidate;
    }
  }

  if (nextEnd && nextRun && nextRun > nextEnd) {
    nextRun = null;
  }

  db.prepare(`
    UPDATE recurring_transactions
    SET name = ?, type = ?, amount = ?, category_id = ?, category_name = ?,
        description = ?, note = ?, frequency = ?, anchor_day = ?,
        start_date = ?, end_date = ?, next_run_date = ?, status = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND user_id = ?
  `).run(
    name ?? existing.name,
    type ?? existing.type,
    amount ?? existing.amount,
    categoryId ?? existing.category_id,
    categoryName ?? existing.category_name,
    description ?? existing.description,
    note !== undefined ? note : existing.note,
    nextFreq,
    anchorDay,
    nextStart,
    nextEnd,
    nextRun,
    status ?? existing.status,
    id,
    userId
  );

  return db.prepare('SELECT * FROM recurring_transactions WHERE id = ?').get(id);
}

function toggleRecurringStatus(userId, id, status, syncAsOfDate = null) {
  const existing = db.prepare('SELECT * FROM recurring_transactions WHERE id = ? AND user_id = ?').get(id, userId);
  if (!existing) return null;

  const effectiveDate = syncAsOfDate || getTodayDateStr();
  let nextRunDate = existing.next_run_date;

  // Skip missed periods that elapsed while paused so resuming never backfills old transactions
  if (status === 'active' && existing.status === 'paused' && nextRunDate) {
    let guard = 0;
    while (nextRunDate && nextRunDate < effectiveDate && guard < 1000) {
      guard++;
      nextRunDate = computeNextRunDate(nextRunDate, existing.frequency, existing.anchor_day);
      if (existing.end_date && nextRunDate && nextRunDate > existing.end_date) {
        nextRunDate = null;
        break;
      }
    }
  }

  db.prepare(
    'UPDATE recurring_transactions SET status = ?, next_run_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?'
  ).run(status, nextRunDate, id, userId);

  if (status === 'active') {
    processDueRecurring(userId, effectiveDate);
  }

  return db.prepare('SELECT * FROM recurring_transactions WHERE id = ?').get(id);
}

function deleteRecurring(userId, id) {
  const existing = db.prepare('SELECT * FROM recurring_transactions WHERE id = ? AND user_id = ?').get(id, userId);
  if (!existing) return null;
  return db.prepare('DELETE FROM recurring_transactions WHERE id = ? AND user_id = ?').run(id, userId);
}

function getRecurringExecutions(userId, recurringId) {
  const schedule = db.prepare('SELECT * FROM recurring_transactions WHERE id = ? AND user_id = ?').get(recurringId, userId);
  if (!schedule) return null;
  const executions = db.prepare(`
    SELECT * FROM recurring_executions
    WHERE recurring_id = ? AND user_id = ?
    ORDER BY scheduled_date DESC, id DESC
  `).all(recurringId, userId);
  return { schedule, executions };
}

module.exports = {
  computeNextRunDate,
  processDueRecurring,
  getRecurringOverview,
  createRecurring,
  updateRecurring,
  toggleRecurringStatus,
  deleteRecurring,
  getRecurringExecutions
};
