const dbHelper = require('../database');
const db = dbHelper.db;

function stripVietnameseAccents(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(text) {
  const norm = normalizeText(text);
  const plain = stripVietnameseAccents(norm);
  const words = norm ? norm.split(' ') : [];
  const plainWords = plain ? plain.split(' ') : [];

  const tokens = new Set([...words, ...plainWords]);
  for (let i = 0; i < words.length - 1; i++) {
    tokens.add(`${words[i]} ${words[i + 1]}`);
  }
  for (let i = 0; i < plainWords.length - 1; i++) {
    tokens.add(`${plainWords[i]} ${plainWords[i + 1]}`);
  }
  return tokens;
}

// Weighted semantic & merchant rules for Vietnamese personal finance
// Specific phrases have higher weights than generic verbs like "mua" or "tien"
const DOMAIN_RULES = [
  {
    category: 'Ăn uống',
    type: 'expense',
    phrases: [
      { kw: 'cà phê', w: 2.3 }, { kw: 'ca phe', w: 2.3 }, { kw: 'cafe', w: 2.2 }, { kw: 'coffee', w: 2.2 },
      { kw: 'highlands', w: 2.4 }, { kw: 'phúc long', w: 2.4 }, { kw: 'starbucks', w: 2.4 }, { kw: 'trà sữa', w: 2.3 },
      { kw: 'ăn sáng', w: 2.4 }, { kw: 'ăn trưa', w: 2.4 }, { kw: 'ăn tối', w: 2.4 }, { kw: 'ăn vặt', w: 2.5 },
      { kw: 'đồ ăn', w: 2.6 }, { kw: 'tiền ăn', w: 2.5 }, { kw: 'thực phẩm', w: 2.4 },
      { kw: 'circle k', w: 1.7 }, { kw: 'ministop', w: 1.7 }, { kw: 'gs25', w: 1.7 }, { kw: '7-eleven', w: 1.7 },
      { kw: 'bún', w: 1.8 }, { kw: 'phở', w: 1.9 }, { kw: 'cơm', w: 1.8 }, { kw: 'bánh mì', w: 1.9 },
      { kw: 'kfc', w: 2.3 }, { kw: 'lotteria', w: 2.3 }, { kw: 'jollibee', w: 2.3 }, { kw: 'pizza', w: 2.1 },
      { kw: 'lẩu', w: 2.1 }, { kw: 'nướng', w: 1.9 }, { kw: 'buffet', w: 2.2 }, { kw: 'nhà hàng', w: 2.2 },
      { kw: 'quán ăn', w: 2.1 }, { kw: 'liên hoan', w: 2.2 }, { kw: 'nhậu', w: 1.9 }, { kw: 'trái cây', w: 1.8 },
      { kw: 'snack', w: 1.7 }, { kw: 'nước ngọt', w: 1.8 }, { kw: 'nước suối', w: 1.8 }, { kw: 'bữa', w: 1.5 }, { kw: 'ăn', w: 1.4 }
    ]
  },
  {
    category: 'Phương tiện',
    type: 'expense',
    phrases: [
      { kw: 'đổ xăng', w: 2.6 }, { kw: 'do xang', w: 2.6 }, { kw: 'xăng', w: 2.2 },
      { kw: 'gửi xe', w: 2.5 }, { kw: 'gui xe', w: 2.5 }, { kw: 'vé xe', w: 2.2 }, { kw: 'xe buýt', w: 2.3 },
      { kw: 'grabcar', w: 2.5 }, { kw: 'grabbike', w: 2.5 }, { kw: 'grab', w: 2.3 }, { kw: 'be ', w: 1.8 },
      { kw: 'xanh sm', w: 2.4 }, { kw: 'gojek', w: 2.2 }, { kw: 'taxi', w: 2.4 },
      { kw: 'rửa xe', w: 2.3 }, { kw: 'thay dầu', w: 2.3 }, { kw: 'thay nhớt', w: 2.3 },
      { kw: 'bảo dưỡng xe', w: 2.5 }, { kw: 'sửa xe', w: 2.4 }, { kw: 'vé máy bay', w: 2.5 },
      { kw: 'phí cầu đường', w: 2.3 }, { kw: 'etc', w: 1.8 }, { kw: 'xe máy', w: 1.8 }
    ]
  },
  {
    category: 'Giáo dục',
    type: 'expense',
    phrases: [
      { kw: 'học phí', w: 2.7 }, { kw: 'khóa học', w: 2.6 }, { kw: 'sách lập trình', w: 2.7 },
      { kw: 'giáo trình', w: 2.5 }, { kw: 'tài liệu học', w: 2.4 }, { kw: 'udemy', w: 2.5 },
      { kw: 'coursera', w: 2.5 }, { kw: 'ielts', w: 2.6 }, { kw: 'tiếng anh', w: 2.3 },
      { kw: 'học tập', w: 2.2 }, { kw: 'đại học', w: 2.1 }, { kw: 'vở', w: 1.5 }, { kw: 'bút', w: 1.4 }
    ]
  },
  {
    category: 'Sức khỏe',
    type: 'expense',
    phrases: [
      { kw: 'khám răng', w: 2.6 }, { kw: 'khám bệnh', w: 2.6 }, { kw: 'mua thuốc', w: 2.6 },
      { kw: 'nhà thuốc', w: 2.4 }, { kw: 'bệnh viện', w: 2.5 }, { kw: 'phòng khám', w: 2.4 },
      { kw: 'gym', w: 2.2 }, { kw: 'bảo hiểm y tế', w: 2.5 }
    ]
  },
  {
    category: 'Mua sắm',
    type: 'expense',
    phrases: [
      { kw: 'quần áo', w: 2.4 }, { kw: 'áo sơ mi', w: 2.5 }, { kw: 'giày dép', w: 2.3 },
      { kw: 'áo', w: 1.7 }, { kw: 'quần', w: 1.7 }, { kw: 'giày', w: 1.8 }, { kw: 'dép', w: 1.7 },
      { kw: 'túi xách', w: 2.1 }, { kw: 'shopee', w: 2.2 }, { kw: 'lazada', w: 2.2 }, { kw: 'tiki', w: 2.1 },
      { kw: 'tiktok shop', w: 2.2 }, { kw: 'siêu thị', w: 1.7 }, { kw: 'coopmart', w: 1.8 }, { kw: 'winmart', w: 1.8 },
      { kw: 'mỹ phẩm', w: 2.2 }, { kw: 'đồ gia dụng', w: 2.4 }, { kw: 'điện thoại', w: 2.0 },
      { kw: 'tai nghe', w: 2.1 }, { kw: 'bàn phím', w: 2.1 }, { kw: 'chuột', w: 1.7 },
      { kw: 'sách', w: 1.5 }, { kw: 'mua sắm', w: 2.2 }, { kw: 'mua', w: 0.4 }
    ]
  },
  {
    category: 'Nhà ở',
    type: 'expense',
    phrases: [
      { kw: 'tiền nhà', w: 2.6 }, { kw: 'tiền trọ', w: 2.6 }, { kw: 'thuê nhà', w: 2.6 }, { kw: 'thuê phòng', w: 2.6 },
      { kw: 'chung cư', w: 2.3 }, { kw: 'phí quản lý', w: 2.2 }, { kw: 'nội thất', w: 2.2 },
      { kw: 'sửa nhà', w: 2.3 }, { kw: 'phòng trọ', w: 2.6 }
    ]
  },
  {
    category: 'Hóa đơn',
    type: 'expense',
    phrases: [
      { kw: 'tiền điện', w: 2.7 }, { kw: 'tiền nước', w: 2.7 }, { kw: 'hóa đơn', w: 2.4 },
      { kw: 'internet', w: 2.6 }, { kw: 'wifi', w: 2.6 }, { kw: '4g', w: 2.2 }, { kw: '5g', w: 2.2 },
      { kw: 'cước điện thoại', w: 2.4 }, { kw: 'nạp thẻ', w: 2.1 }, { kw: 'truyền hình', w: 2.2 },
      { kw: 'tiền rác', w: 2.3 }, { kw: 'thanh toán', w: 1.0 }, { kw: 'điện', w: 1.5 }, { kw: 'nước', w: 1.2 }
    ]
  },
  {
    category: 'Giải trí',
    type: 'expense',
    phrases: [
      { kw: 'xem phim', w: 2.6 }, { kw: 'cgv', w: 2.6 }, { kw: 'lotte cinema', w: 2.6 }, { kw: 'bhd', w: 2.3 },
      { kw: 'vé phim', w: 2.5 }, { kw: 'netflix', w: 2.5 }, { kw: 'spotify', w: 2.5 },
      { kw: 'game', w: 2.1 }, { kw: 'steam', w: 2.3 }, { kw: 'du lịch', w: 2.4 },
      { kw: 'khách sạn', w: 2.3 }, { kw: 'resort', w: 2.3 }, { kw: 'karaoke', w: 2.4 }, { kw: 'concert', w: 2.4 }
    ]
  },
  {
    category: 'Tiết kiệm',
    type: 'expense',
    phrases: [
      { kw: 'đóng góp mục tiêu', w: 2.7 }, { kw: 'gửi tiết kiệm', w: 2.5 }, { kw: 'quỹ dự phòng', w: 2.4 },
      { kw: 'tích lũy', w: 2.1 }
    ]
  },
  {
    category: 'Lương',
    type: 'income',
    phrases: [
      { kw: 'nhận lương', w: 2.7 }, { kw: 'lương tháng', w: 2.7 }, { kw: 'chuyển khoản lương', w: 2.7 },
      { kw: 'salary', w: 2.6 }, { kw: 'lương', w: 2.3 }, { kw: 'luong', w: 2.0 }, { kw: 'ứng lương', w: 2.4 }
    ]
  },
  {
    category: 'Thưởng',
    type: 'income',
    phrases: [
      { kw: 'thưởng tết', w: 2.7 }, { kw: 'thưởng dự án', w: 2.7 }, { kw: 'tiền thưởng', w: 2.6 },
      { kw: 'bonus', w: 2.5 }, { kw: 'hoa hồng', w: 2.4 }, { kw: 'thưởng', w: 2.3 }, { kw: 'kpi', w: 1.9 }
    ]
  },
  {
    category: 'Thu nhập khác',
    type: 'income',
    phrases: [
      { kw: 'bán đồ', w: 2.0 }, { kw: 'hoàn tiền', w: 2.2 }, { kw: 'cashback', w: 2.2 },
      { kw: 'lãi tiết kiệm', w: 2.5 }, { kw: 'tiền lãi', w: 2.4 }, { kw: 'tặng tiền', w: 2.4 },
      { kw: 'quà tặng', w: 2.3 }, { kw: 'mừng tuổi', w: 2.3 }, { kw: 'freelance', w: 2.2 }, { kw: 'làm thêm', w: 2.1 }
    ]
  }
];

function jaccardAndContainmentSimilarity(tokensA, tokensB) {
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection++;
  }
  if (intersection === 0) return 0;
  const union = tokensA.size + tokensB.size - intersection;
  const jaccard = intersection / union;
  const containment = intersection / Math.min(tokensA.size, tokensB.size);
  return 0.55 * jaccard + 0.45 * containment;
}

function classifyTransactionHybrid(description, { userId = null, type = null, note = '' } = {}) {
  const combinedRaw = `${description || ''} ${note || ''}`.trim();
  const normText = normalizeText(combinedRaw);
  const plainText = stripVietnameseAccents(normText);

  if (!normText) return null;

  // Load actual DB categories so we only ever recommend valid existing categories
  const allCategories = db.prepare('SELECT * FROM categories ORDER BY id ASC').all();
  const candidateCats = type
    ? allCategories.filter(c => c.type === type)
    : allCategories;

  if (candidateCats.length === 0) return null;

  const scores = new Map(); // categoryName -> { score, reasons: Set, matchedKeywords }
  for (const cat of candidateCats) {
    scores.set(cat.name, { cat, score: 0, reasons: new Set(), matchedKeywords: 0 });
  }

  // Signal 1: Semantic Keyword / Merchant Phrase Matching
  for (const rule of DOMAIN_RULES) {
    if (type && rule.type !== type) continue;
    const entry = scores.get(rule.category);
    if (!entry) continue;

    for (const { kw, w } of rule.phrases) {
      const kwNorm = normalizeText(kw);
      const kwPlain = stripVietnameseAccents(kwNorm);
      // Match with word boundary awareness for short tokens like "ăn", "mua"
      const escaped = kwNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedPlain = kwPlain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const reNorm = kwNorm.length <= 3 ? new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`) : new RegExp(escaped);
      const rePlain = kwPlain.length <= 3 ? new RegExp(`(?:^|\\s)${escapedPlain}(?:$|\\s)`) : new RegExp(escapedPlain);

      if (reNorm.test(normText) || rePlain.test(plainText)) {
        entry.score += w;
        entry.matchedKeywords += 1;
        entry.reasons.add(`từ khóa "${kw.trim()}"`);
      }
    }
  }

  // Signal 2: Direct category name match in description (e.g. custom user category "Cà phê", "Giáo dục")
  for (const cat of candidateCats) {
    const catNorm = normalizeText(cat.name);
    const catPlain = stripVietnameseAccents(catNorm);
    if (catNorm && (normText.includes(catNorm) || plainText.includes(catPlain))) {
      const entry = scores.get(cat.name);
      entry.score += 2.2;
      entry.matchedKeywords += 1;
      entry.reasons.add(`trùng tên danh mục "${cat.name}"`);
    }
  }

  const inputTokens = tokenize(combinedRaw);

  // Signal 3: Personalized Online Feedback Memory (ai_classification_feedback)
  if (userId) {
    const feedbackRows = db.prepare(`
      SELECT description_normalized, note_normalized, chosen_category, accepted
      FROM ai_classification_feedback
      WHERE user_id = ? ${type ? 'AND tx_type = ?' : ''}
      ORDER BY id DESC
      LIMIT 200
    `).all(...(type ? [userId, type] : [userId]));

    for (const fb of feedbackRows) {
      const entry = scores.get(fb.chosen_category);
      if (!entry) continue;

      if (fb.description_normalized === normText) {
        entry.score += fb.accepted ? 3.2 : 3.8; // User explicit correction/confirmation weighs strongly
        entry.reasons.add('lịch sử phản hồi của bạn');
      } else {
        const fbTokens = tokenize(`${fb.description_normalized} ${fb.note_normalized}`);
        const sim = jaccardAndContainmentSimilarity(inputTokens, fbTokens);
        if (sim >= 0.45) {
          entry.score += sim * 2.6;
          entry.reasons.add('tương tự giao dịch bạn từng phân loại');
        }
      }
    }

    // Signal 4: User's past confirmed transactions & category frequency prior
    const pastTxs = db.prepare(`
      SELECT category_name, description, note
      FROM transactions
      WHERE user_id = ? ${type ? 'AND type = ?' : ''}
      ORDER BY id DESC
      LIMIT 250
    `).all(...(type ? [userId, type] : [userId]));

    const catFreq = new Map();
    for (const tx of pastTxs) {
      catFreq.set(tx.category_name, (catFreq.get(tx.category_name) || 0) + 1);
      const entry = scores.get(tx.category_name);
      if (!entry) continue;

      const txTokens = tokenize(`${tx.description} ${tx.note || ''}`);
      const sim = jaccardAndContainmentSimilarity(inputTokens, txTokens);
      if (sim >= 0.5) {
        entry.score += sim * 1.4;
        entry.reasons.add('lịch sử giao dịch trước đây');
      }
    }

    const totalPast = pastTxs.length;
    if (totalPast > 0) {
      for (const [catName, count] of catFreq.entries()) {
        const entry = scores.get(catName);
        if (entry && entry.score > 0) {
          entry.score += 0.25 * (count / totalPast);
        }
      }
    }
  }

  // Rank candidates
  const ranked = Array.from(scores.values())
    .filter(item => item.score > 0.2)
    .sort((a, b) => b.score - a.score);

  if (ranked.length === 0) return null;

  const best = ranked[0];
  const secondScore = ranked[1] ? ranked[1].score : 0;
  const margin = best.score - secondScore;

  // Calibrate confidence 55%..99% based on absolute signal strength and separation margin
  const rawConf = 0.58 + Math.min(0.28, best.score * 0.085) + Math.min(0.13, margin * 0.06);
  const confidence = Math.max(50, Math.min(99, Math.round(rawConf * 100)));

  const reasonsArr = Array.from(best.reasons).slice(0, 2);
  let source = 'semantic_rules';
  if (best.reasons.has('lịch sử phản hồi của bạn') || best.reasons.has('tương tự giao dịch bạn từng phân loại')) {
    source = 'feedback_history';
  } else if (best.reasons.has('lịch sử giao dịch trước đây')) {
    source = 'user_history';
  }

  return {
    category: best.cat.name,
    categoryId: best.cat.id,
    type: best.cat.type,
    confidence,
    matchedKeywords: best.matchedKeywords,
    source,
    reason: reasonsArr.length > 0 ? `Dựa trên ${reasonsArr.join(' & ')}` : 'Phân tích ngữ nghĩa giao dịch',
    alternatives: ranked.slice(1, 3).map(r => ({
      category: r.cat.name,
      categoryId: r.cat.id,
      confidence: Math.max(35, Math.min(90, Math.round((0.5 + Math.min(0.3, r.score * 0.08)) * 100)))
    }))
  };
}

function recordFeedback(userId, { description, note = '', type, suggestedCategory = null, chosenCategory }) {
  const normDesc = normalizeText(description);
  const normNote = normalizeText(note);
  if (!normDesc || !chosenCategory || !['income', 'expense'].includes(type)) {
    return null;
  }

  const accepted = suggestedCategory && suggestedCategory.toLowerCase() === chosenCategory.toLowerCase() ? 1 : 0;

  // Avoid inserting identical duplicate feedback consecutively
  const last = db.prepare(`
    SELECT id, chosen_category, accepted
    FROM ai_classification_feedback
    WHERE user_id = ? AND description_normalized = ? AND tx_type = ?
    ORDER BY id DESC LIMIT 1
  `).get(userId, normDesc, type);

  if (last && last.chosen_category === chosenCategory && last.accepted === accepted) {
    return last;
  }

  const res = db.prepare(`
    INSERT INTO ai_classification_feedback (
      user_id, description_raw, description_normalized, note_normalized,
      tx_type, suggested_category, chosen_category, accepted
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(userId, String(description).trim(), normDesc, normNote, type, suggestedCategory, chosenCategory, accepted);

  return db.prepare('SELECT * FROM ai_classification_feedback WHERE id = ?').get(res.lastInsertRowid);
}

// Evaluation helper for measuring Accuracy, Precision, Recall, F1-score
function evaluateClassificationModel(samples, { userId = null } = {}) {
  const confusion = new Map();
  const labels = new Set();
  let correct = 0;

  for (const s of samples) {
    labels.add(s.expectedCategory);
    const pred = classifyTransactionHybrid(s.description, { userId, type: s.type, note: s.note || '' });
    const predicted = pred ? pred.category : '__UNCLASSIFIED__';
    labels.add(predicted);
    if (predicted === s.expectedCategory) correct++;
    const key = `${s.expectedCategory}::${predicted}`;
    confusion.set(key, (confusion.get(key) || 0) + 1);
  }

  const evalLabels = Array.from(new Set(samples.map(s => s.expectedCategory)));
  let macroPrecision = 0;
  let macroRecall = 0;
  let macroF1 = 0;

  const perClass = {};
  for (const cls of evalLabels) {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (const [k, count] of confusion.entries()) {
      const [actual, pred] = k.split('::');
      if (actual === cls && pred === cls) tp += count;
      else if (actual !== cls && pred === cls) fp += count;
      else if (actual === cls && pred !== cls) fn += count;
    }
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    perClass[cls] = {
      tp, fp, fn,
      precision: Math.round(precision * 1000) / 1000,
      recall: Math.round(recall * 1000) / 1000,
      f1: Math.round(f1 * 1000) / 1000
    };
    macroPrecision += precision;
    macroRecall += recall;
    macroF1 += f1;
  }

  const n = evalLabels.length || 1;
  return {
    totalSamples: samples.length,
    correctPredictions: correct,
    accuracy: samples.length > 0 ? Math.round((correct / samples.length) * 1000) / 1000 : 0,
    macroPrecision: Math.round((macroPrecision / n) * 1000) / 1000,
    macroRecall: Math.round((macroRecall / n) * 1000) / 1000,
    macroF1: Math.round((macroF1 / n) * 1000) / 1000,
    perClass
  };
}

module.exports = {
  normalizeText,
  stripVietnameseAccents,
  classifyTransactionHybrid,
  recordFeedback,
  evaluateClassificationModel
};
