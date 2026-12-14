const { db } = require('../database');

function formatVndShort(val) {
  return `${Math.round(Number(val) || 0).toLocaleString('vi-VN')}đ`;
}

function getCurrentMonthStr(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function mean(arr) {
  if (!arr.length) return 0;
  return arr.reduce((sum, v) => sum + v, 0) / arr.length;
}

function sampleStdDev(arr, avg = null) {
  if (arr.length < 2) return 0;
  const m = avg !== null ? avg : mean(arr);
  const variance = arr.reduce((acc, v) => acc + (v - m) ** 2, 0) / (arr.length - 1);
  return Math.sqrt(Math.max(0, variance));
}

function median(arr) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

function modifiedZScore(value, baselineValues) {
  if (baselineValues.length < 2) return null;
  const med = median(baselineValues);
  const absDevs = baselineValues.map(v => Math.abs(v - med));
  const madVal = median(absDevs);
  if (madVal <= 0) return null;
  return Number(((0.6745 * (value - med)) / madVal).toFixed(2));
}

/**
 * Detect value outliers using personalized leave-one-out statistics (IQR + Mean/StdDev + Modified Z-score).
 * Requires at least 3 total expense transactions in the category (>= 2 baseline peers).
 */
function detectValueOutliers(userId, targetMonth, { includeAllMonths = false } = {}) {
  const allExpenses = db.prepare(`
    SELECT id, amount, date, category_id, category_name, description, note
    FROM transactions
    WHERE user_id = ? AND type = 'expense'
    ORDER BY date DESC, id DESC
  `).all(userId);

  const byCategory = new Map();
  for (const tx of allExpenses) {
    const key = tx.category_name || 'Khác';
    if (!byCategory.has(key)) byCategory.set(key, []);
    byCategory.get(key).push(tx);
  }

  const findings = [];
  for (const [category, txs] of byCategory.entries()) {
    if (txs.length < 3) continue; // Insufficient category history

    for (const tx of txs) {
      const txMonth = String(tx.date || '').slice(0, 7);
      if (!includeAllMonths && targetMonth && txMonth !== targetMonth) continue;

      // Leave-one-out baseline so the outlier itself does not distort mean/IQR
      const baseline = txs.filter(other => other.id !== tx.id).map(other => Number(other.amount));
      if (baseline.length < 2) continue;

      const sortedBase = [...baseline].sort((a, b) => a - b);
      const baseMean = mean(baseline);
      const baseStd = sampleStdDev(baseline, baseMean);
      const baseMedian = median(sortedBase);
      const q1 = quantile(sortedBase, 0.25);
      const q3 = quantile(sortedBase, 0.75);
      const iqr = Math.max(0, q3 - q1);
      const iqrUpper = q3 + 1.5 * iqr;

      const amount = Number(tx.amount);
      const referenceBase = baseMedian > 0 ? baseMedian : baseMean;
      if (referenceBase <= 0) continue;

      const stdZ = baseStd > 0 ? (amount - baseMean) / baseStd : null;
      const modZ = modifiedZScore(amount, baseline);
      const ratio = amount / referenceBase;
      const meanRatio = baseMean > 0 ? amount / baseMean : 0;
      const diffAbs = amount - referenceBase;

      const iqrTriggered = baseline.length >= 3 && iqr > 0 && amount > iqrUpper;
      const zTriggered = (stdZ !== null && stdZ >= 2.2) || (modZ !== null && modZ >= 3.0);
      const extremeRatioTriggered = (ratio >= 2.3 && diffAbs >= 100000) || (amount >= 200000 && meanRatio >= 2.0 && ratio >= 1.8 && diffAbs >= 100000);

      // Guard against tight small-variance noise
      if (ratio >= 1.5 && diffAbs >= 50000 && (iqrTriggered || zTriggered || extremeRatioTriggered)) {
        const deviationPct = Number((((amount - baseMean) / Math.max(1, baseMean)) * 100).toFixed(1));
        const effectiveZ = modZ !== null && stdZ !== null
          ? Number(Math.max(stdZ, modZ).toFixed(2))
          : (stdZ !== null ? Number(stdZ.toFixed(2)) : Number(ratio.toFixed(2)));

        findings.push({
          anomalyType: 'value_outlier',
          fingerprint: `outlier:tx:${tx.id}`,
          periodKey: txMonth || targetMonth,
          relatedCategory: category,
          relatedTransactionId: tx.id,
          amount,
          baselineAmount: Math.round(baseMedian),
          deviationPercent: deviationPct,
          zScore: effectiveZ,
          title: `Giao dịch "${tx.description}" (${category}) cao bất thường`,
          reason: `Khoản chi ${formatVndShort(amount)} ngày ${tx.date} cao gấp ${ratio.toFixed(1)}x mức trung vị thông thường của bạn ở danh mục ${category} (${formatVndShort(baseMedian)}, dựa trên ${baseline.length} giao dịch khác; IQR/Z=${effectiveZ}).`
        });
      }
    }
  }

  return findings;
}

/**
 * Detect category spending spikes compared against user's prior monthly averages.
 * Requires at least 2 prior months of expenses for that category (or overall).
 */
function detectCategorySpikes(userId, targetMonth) {
  const rows = db.prepare(`
    SELECT substr(date, 1, 7) AS month, category_name, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS tx_count
    FROM transactions
    WHERE user_id = ? AND type = 'expense'
    GROUP BY substr(date, 1, 7), category_name
    ORDER BY month ASC
  `).all(userId);

  const byCat = new Map();
  for (const r of rows) {
    if (!r.month) continue;
    const cat = r.category_name || 'Khác';
    if (!byCat.has(cat)) byCat.set(cat, new Map());
    byCat.get(cat).set(r.month, { total: Number(r.total), count: Number(r.tx_count) });
  }

  const findings = [];
  for (const [category, monthMap] of byCat.entries()) {
    const currentData = monthMap.get(targetMonth);
    if (!currentData || currentData.total <= 0) continue;

    // Prior months up to targetMonth (max 6 most recent prior months)
    const priorTotals = Array.from(monthMap.entries())
      .filter(([m]) => m < targetMonth)
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-6)
      .map(([, d]) => d.total);

    if (priorTotals.length < 2) continue; // Not enough monthly history

    const baseMean = mean(priorTotals);
    if (baseMean <= 0) continue;
    const baseStd = sampleStdDev(priorTotals, baseMean);
    const ratio = currentData.total / baseMean;
    const diff = currentData.total - baseMean;
    const z = baseStd > 0 ? (currentData.total - baseMean) / baseStd : null;

    // Require at least +40% and >= 150,000đ difference, plus statistical signal when >= 3 prior months
    const statOk = priorTotals.length >= 3 && z !== null ? (z >= 1.4 || ratio >= 1.5) : ratio >= 1.45;
    if (ratio >= 1.4 && diff >= 150000 && statOk) {
      const devPct = Number((((currentData.total - baseMean) / baseMean) * 100).toFixed(1));
      findings.push({
        anomalyType: 'category_spike',
        fingerprint: `spike:${targetMonth}:${category}`,
        periodKey: targetMonth,
        relatedCategory: category,
        relatedTransactionId: null,
        amount: Math.round(currentData.total),
        baselineAmount: Math.round(baseMean),
        deviationPercent: devPct,
        zScore: z !== null ? Number(z.toFixed(2)) : null,
        title: `Chi tiêu ${category} tháng ${targetMonth} tăng mạnh`,
        reason: `Bạn đã chi ${formatVndShort(currentData.total)} cho ${category} trong tháng ${targetMonth}, tăng ${devPct}% so với mức trung bình ${priorTotals.length} tháng trước (${formatVndShort(baseMean)}).`
      });
    }
  }

  return findings;
}

/**
 * Detect unusual transaction frequency bursts (monthly count vs prior months' baseline).
 */
function detectFrequencySpikes(userId, targetMonth) {
  const monthCounts = db.prepare(`
    SELECT substr(date, 1, 7) AS month, COUNT(*) AS tx_count, COALESCE(SUM(amount), 0) AS total
    FROM transactions
    WHERE user_id = ? AND type = 'expense'
    GROUP BY substr(date, 1, 7)
    ORDER BY month ASC
  `).all(userId);

  const currentRow = monthCounts.find(r => r.month === targetMonth);
  const priorRows = monthCounts.filter(r => r.month && r.month < targetMonth).slice(-6);

  const findings = [];
  if (currentRow && priorRows.length >= 2) {
    const priorCounts = priorRows.map(r => Number(r.tx_count));
    const avgCount = mean(priorCounts);
    const stdCount = sampleStdDev(priorCounts, avgCount);
    const currentCount = Number(currentRow.tx_count);
    const zCount = stdCount > 0 ? (currentCount - avgCount) / stdCount : null;

    if (currentCount >= 5 && avgCount > 0 && currentCount >= avgCount * 1.6 && (currentCount - avgCount) >= 3) {
      const devPct = Number((((currentCount - avgCount) / avgCount) * 100).toFixed(1));
      findings.push({
        anomalyType: 'frequency_spike',
        fingerprint: `freq:${targetMonth}:OVERALL`,
        periodKey: targetMonth,
        relatedCategory: 'Tất cả danh mục',
        relatedTransactionId: null,
        amount: currentCount,
        baselineAmount: Number(avgCount.toFixed(1)),
        deviationPercent: devPct,
        zScore: zCount !== null ? Number(zCount.toFixed(2)) : null,
        title: `Tần suất chi tiêu tháng ${targetMonth} tăng bất thường`,
        reason: `Số lượt giao dịch chi tháng ${targetMonth} là ${currentCount} lần, cao hơn ${devPct}% so với mức trung bình ${avgCount.toFixed(1)} lần/tháng trong ${priorRows.length} tháng trước.`
      });
    }
  }

  // Also check per-category frequency burst
  const catMonthRows = db.prepare(`
    SELECT substr(date, 1, 7) AS month, category_name, COUNT(*) AS tx_count
    FROM transactions
    WHERE user_id = ? AND type = 'expense'
    GROUP BY substr(date, 1, 7), category_name
    ORDER BY month ASC
  `).all(userId);

  const byCat = new Map();
  for (const r of catMonthRows) {
    if (!r.month) continue;
    const cat = r.category_name || 'Khác';
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat).push({ month: r.month, count: Number(r.tx_count) });
  }

  for (const [cat, items] of byCat.entries()) {
    const curr = items.find(i => i.month === targetMonth);
    const prior = items.filter(i => i.month < targetMonth).slice(-6);
    if (!curr || prior.length < 2) continue;
    const avgC = mean(prior.map(i => i.count));
    const stdC = sampleStdDev(prior.map(i => i.count), avgC);
    const zC = stdC > 0 ? (curr.count - avgC) / stdC : null;

    if (curr.count >= 5 && avgC > 0 && curr.count >= avgC * 1.75 && (curr.count - avgC) >= 3) {
      const devPct = Number((((curr.count - avgC) / avgC) * 100).toFixed(1));
      findings.push({
        anomalyType: 'frequency_spike',
        fingerprint: `freq:${targetMonth}:cat:${cat}`,
        periodKey: targetMonth,
        relatedCategory: cat,
        relatedTransactionId: null,
        amount: curr.count,
        baselineAmount: Number(avgC.toFixed(1)),
        deviationPercent: devPct,
        zScore: zC !== null ? Number(zC.toFixed(2)) : null,
        title: `Tần suất giao dịch "${cat}" tăng cao`,
        reason: `Danh mục ${cat} phát sinh ${curr.count} giao dịch trong tháng ${targetMonth}, tăng ${devPct}% so với mức trung bình ${avgC.toFixed(1)} lần/tháng trước đó.`
      });
    }
  }

  return findings;
}

/**
 * Detect budget threshold breaches and pace overruns for configured budgets only.
 */
function detectBudgetRisks(userId, targetMonth) {
  const findings = [];
  const monthlyBudget = db.prepare(`
    SELECT total_limit FROM monthly_budgets WHERE user_id = ? AND month = ?
  `).get(userId, targetMonth);

  const spentOverallRow = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS total
    FROM transactions
    WHERE user_id = ? AND type = 'expense' AND substr(date, 1, 7) = ?
  `).get(userId, targetMonth);
  const totalSpent = Number(spentOverallRow?.total || 0);

  if (monthlyBudget && Number(monthlyBudget.total_limit) > 0) {
    const limit = Number(monthlyBudget.total_limit);
    const pct = Number(((totalSpent / limit) * 100).toFixed(1));
    if (pct >= 100) {
      findings.push({
        anomalyType: 'budget_risk',
        fingerprint: `budget:${targetMonth}:TOTAL:100`,
        periodKey: targetMonth,
        relatedCategory: 'Tổng ngân sách tháng',
        relatedTransactionId: null,
        amount: Math.round(totalSpent),
        baselineAmount: Math.round(limit),
        deviationPercent: Number((pct - 100).toFixed(1)),
        zScore: null,
        title: `Đã vượt tổng ngân sách tháng ${targetMonth}`,
        reason: `Tổng chi tiêu đạt ${formatVndShort(totalSpent)} (${pct}% hạn mức ${formatVndShort(limit)}), vượt ${formatVndShort(totalSpent - limit)}.`
      });
    } else if (pct >= 80) {
      findings.push({
        anomalyType: 'budget_risk',
        fingerprint: `budget:${targetMonth}:TOTAL:80`,
        periodKey: targetMonth,
        relatedCategory: 'Tổng ngân sách tháng',
        relatedTransactionId: null,
        amount: Math.round(totalSpent),
        baselineAmount: Math.round(limit),
        deviationPercent: pct,
        zScore: null,
        title: `Tổng ngân sách tháng ${targetMonth} sắp đạt giới hạn (${pct}%)`,
        reason: `Bạn đã dùng ${formatVndShort(totalSpent)} trên hạn mức ${formatVndShort(limit)}, chỉ còn ${formatVndShort(limit - totalSpent)}.`
      });
    }
  }

  const catBudgets = db.prepare(`
    SELECT cb.category_id, cb.amount AS limit_amount, c.name AS category_name
    FROM category_budgets cb
    JOIN categories c ON c.id = cb.category_id
    WHERE cb.user_id = ? AND cb.month = ? AND cb.amount > 0
  `).all(userId, targetMonth);

  const spentByCatRows = db.prepare(`
    SELECT category_id, category_name, COALESCE(SUM(amount), 0) AS spent
    FROM transactions
    WHERE user_id = ? AND type = 'expense' AND substr(date, 1, 7) = ?
    GROUP BY category_id, category_name
  `).all(userId, targetMonth);

  const spentByCatId = new Map();
  for (const r of spentByCatRows) {
    if (r.category_id) {
      spentByCatId.set(r.category_id, (spentByCatId.get(r.category_id) || 0) + Number(r.spent));
    }
  }

  for (const cb of catBudgets) {
    const spent = Number(spentByCatId.get(cb.category_id) || 0);
    const limit = Number(cb.limit_amount);
    if (limit <= 0) continue;
    const pct = Number(((spent / limit) * 100).toFixed(1));
    if (pct >= 100) {
      findings.push({
        anomalyType: 'budget_risk',
        fingerprint: `budget:${targetMonth}:cat:${cb.category_id}:100`,
        periodKey: targetMonth,
        relatedCategory: cb.category_name,
        relatedTransactionId: null,
        amount: Math.round(spent),
        baselineAmount: Math.round(limit),
        deviationPercent: Number((pct - 100).toFixed(1)),
        zScore: null,
        title: `Danh mục "${cb.category_name}" đã vượt ngân sách`,
        reason: `Chi tiêu ${cb.category_name} tháng ${targetMonth} là ${formatVndShort(spent)} / ${formatVndShort(limit)} (${pct}%).`
      });
    } else if (pct >= 80) {
      findings.push({
        anomalyType: 'budget_risk',
        fingerprint: `budget:${targetMonth}:cat:${cb.category_id}:80`,
        periodKey: targetMonth,
        relatedCategory: cb.category_name,
        relatedTransactionId: null,
        amount: Math.round(spent),
        baselineAmount: Math.round(limit),
        deviationPercent: pct,
        zScore: null,
        title: `Danh mục "${cb.category_name}" sắp chạm trần ngân sách (${pct}%)`,
        reason: `Đã chi ${formatVndShort(spent)} trong hạn mức ${formatVndShort(limit)} (${pct}%).`
      });
    }
  }

  return findings;
}

const upsertAlertStmt = db.prepare(`
  INSERT INTO anomaly_alerts (
    user_id, anomaly_type, fingerprint, period_key,
    related_category, related_transaction_id, amount,
    baseline_amount, deviation_percent, z_score, title, reason, status
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unread')
  ON CONFLICT(user_id, fingerprint) DO UPDATE SET
    period_key = excluded.period_key,
    related_category = excluded.related_category,
    related_transaction_id = excluded.related_transaction_id,
    amount = excluded.amount,
    baseline_amount = excluded.baseline_amount,
    deviation_percent = excluded.deviation_percent,
    z_score = excluded.z_score,
    title = excluded.title,
    reason = excluded.reason
`);

/**
 * Run all anomaly detectors for a user & month, persist/deduplicate alerts,
 * clean up stale non-applicable alerts for the recomputed month if conditions resolved,
 * and return active alerts + summary.
 */
function runAnomalyDetection(userId, options = {}) {
  const targetMonth = /^\d{4}-\d{2}$/.test(options.month || '')
    ? options.month
    : getCurrentMonthStr();

  const includeAllOutliers = options.includeAllMonths === true;
  const detected = [
    ...detectValueOutliers(userId, targetMonth, { includeAllMonths: includeAllOutliers }),
    ...detectCategorySpikes(userId, targetMonth),
    ...detectFrequencySpikes(userId, targetMonth),
    ...detectBudgetRisks(userId, targetMonth)
  ];

  // Upsert detected alerts (preserving existing read/dismissed status)
  const activeFingerprints = new Set();
  db.exec('BEGIN');
  try {
    for (const item of detected) {
      activeFingerprints.add(item.fingerprint);
      upsertAlertStmt.run(
        userId,
        item.anomalyType,
        item.fingerprint,
        item.periodKey,
        item.relatedCategory || null,
        item.relatedTransactionId || null,
        item.amount,
        item.baselineAmount,
        item.deviationPercent,
        item.zScore,
        item.title,
        item.reason
      );
    }

    // Remove alerts belonging strictly to targetMonth that are no longer anomalous (e.g., tx edited/deleted)
    const existingPeriodRows = db.prepare(`
      SELECT id, fingerprint FROM anomaly_alerts
      WHERE user_id = ? AND period_key = ?
    `).all(userId, targetMonth);

    const deleteStmt = db.prepare(`DELETE FROM anomaly_alerts WHERE id = ? AND user_id = ?`);
    for (const row of existingPeriodRows) {
      if (!activeFingerprints.has(row.fingerprint)) {
        deleteStmt.run(row.id, userId);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return listAnomalyAlerts(userId, { month: targetMonth, status: options.status });
}

function listAnomalyAlerts(userId, { month, status, limit = 50 } = {}) {
  let sql = `
    SELECT id, anomaly_type, fingerprint, period_key, related_category,
           related_transaction_id, amount, baseline_amount, deviation_percent,
           z_score, title, reason, status, detected_at
    FROM anomaly_alerts
    WHERE user_id = ?
  `;
  const params = [userId];

  if (month && /^\d{4}-\d{2}$/.test(month)) {
    sql += ` AND period_key = ?`;
    params.push(month);
  }
  if (status && ['unread', 'read', 'dismissed', 'active'].includes(status)) {
    if (status === 'active') {
      sql += ` AND status != 'dismissed'`;
    } else {
      sql += ` AND status = ?`;
      params.push(status);
    }
  } else {
    sql += ` AND status != 'dismissed'`;
  }

  sql += ` ORDER BY CASE status WHEN 'unread' THEN 0 WHEN 'read' THEN 1 ELSE 2 END, detected_at DESC, id DESC LIMIT ?`;
  params.push(Math.max(1, Math.min(200, Number(limit) || 50)));

  const alerts = db.prepare(sql).all(...params);
  const unreadCountRow = db.prepare(`
    SELECT COUNT(*) AS cnt FROM anomaly_alerts WHERE user_id = ? AND status = 'unread'
  `).get(userId);

  return {
    alerts,
    unreadCount: Number(unreadCountRow?.cnt || 0)
  };
}

function updateAnomalyAlertStatus(userId, alertId, nextStatus) {
  if (!['unread', 'read', 'dismissed'].includes(nextStatus)) {
    throw new Error('Trạng thái cảnh báo không hợp lệ.');
  }
  const existing = db.prepare(`SELECT id FROM anomaly_alerts WHERE id = ? AND user_id = ?`).get(alertId, userId);
  if (!existing) return null;

  db.prepare(`UPDATE anomaly_alerts SET status = ? WHERE id = ? AND user_id = ?`).run(nextStatus, alertId, userId);
  return db.prepare(`SELECT * FROM anomaly_alerts WHERE id = ? AND user_id = ?`).get(alertId, userId);
}

/**
 * Evaluate anomaly detector against labeled test sequences for Precision / Recall / FP / FN.
 */
function evaluateAnomalyDetector(userId, targetMonth, expectedFingerprints = []) {
  const result = runAnomalyDetection(userId, { month: targetMonth, status: 'active' });
  const predicted = new Set(result.alerts.map(a => a.fingerprint));
  const expected = new Set(expectedFingerprints);

  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const p of predicted) {
    if (expected.has(p)) tp += 1;
    else fp += 1;
  }
  for (const e of expected) {
    if (!predicted.has(e)) fn += 1;
  }

  const precision = tp + fp > 0 ? Number((tp / (tp + fp)).toFixed(4)) : 1;
  const recall = tp + fn > 0 ? Number((tp / (tp + fn)).toFixed(4)) : 1;
  const f1 = precision + recall > 0 ? Number(((2 * precision * recall) / (precision + recall)).toFixed(4)) : 0;

  return { tp, fp, fn, precision, recall, f1, detectedCount: predicted.size };
}

module.exports = {
  runAnomalyDetection,
  listAnomalyAlerts,
  updateAnomalyAlertStatus,
  detectValueOutliers,
  detectCategorySpikes,
  detectFrequencySpikes,
  detectBudgetRisks,
  evaluateAnomalyDetector
};
