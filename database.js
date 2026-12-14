const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const path = require('node:path');

const dbPath = process.env.FINOTE_DB_PATH || path.join(__dirname, 'finote.db');
const db = new DatabaseSync(dbPath);

// Enable WAL mode & foreign keys
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    phone TEXT,
    password_hash TEXT NOT NULL,
    avatar TEXT,
    monthly_budget REAL DEFAULT 5000000,
    currency TEXT DEFAULT 'VND',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    type TEXT NOT NULL, -- 'expense' | 'income'
    icon TEXT NOT NULL,
    color TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    type TEXT NOT NULL, -- 'expense' | 'income'
    amount REAL NOT NULL,
    date TEXT NOT NULL, -- YYYY-MM-DD
    category_id INTEGER,
    category_name TEXT NOT NULL,
    description TEXT NOT NULL,
    note TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS password_resets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    otp TEXT NOT NULL,
    expires_at DATETIME NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_transactions_user_date ON transactions(user_id, date);
  CREATE INDEX IF NOT EXISTS idx_transactions_user_cat ON transactions(user_id, category_id);

  -- ================= STAGE 2 TABLES =================
  CREATE TABLE IF NOT EXISTS monthly_budgets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    month TEXT NOT NULL,
    total_limit REAL NOT NULL CHECK (total_limit >= 0),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE (user_id, month)
  );

  CREATE TABLE IF NOT EXISTS category_budgets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    month TEXT NOT NULL,
    category_id INTEGER NOT NULL,
    amount REAL NOT NULL CHECK (amount >= 0),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
    UNIQUE (user_id, month, category_id)
  );

  CREATE INDEX IF NOT EXISTS idx_cat_budgets_user_month
    ON category_budgets(user_id, month);

  CREATE TABLE IF NOT EXISTS budget_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    month TEXT NOT NULL,
    category_id INTEGER,
    threshold INTEGER NOT NULL CHECK (threshold IN (80, 100)),
    usage_percent REAL NOT NULL DEFAULT 0,
    is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
    triggered_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_budget_alerts_unique
    ON budget_alerts(user_id, month, COALESCE(category_id, 0), threshold);

  CREATE TABLE IF NOT EXISTS savings_goals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    target_amount REAL NOT NULL CHECK (target_amount > 0),
    saved_amount REAL NOT NULL DEFAULT 0 CHECK (saved_amount >= 0),
    start_date TEXT NOT NULL,
    target_date TEXT,
    icon TEXT NOT NULL DEFAULT '🎯',
    color TEXT NOT NULL DEFAULT '#3b82f6',
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'completed', 'paused', 'cancelled')),
    completed_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_goals_user_status
    ON savings_goals(user_id, status);

  CREATE TABLE IF NOT EXISTS goal_contributions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    goal_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    amount REAL NOT NULL CHECK (amount > 0),
    date TEXT NOT NULL,
    note TEXT DEFAULT '',
    linked_transaction_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (goal_id) REFERENCES savings_goals(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (linked_transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_goal_contrib_goal
    ON goal_contributions(goal_id, date);
  CREATE INDEX IF NOT EXISTS idx_goal_contrib_user
    ON goal_contributions(user_id);

  CREATE TABLE IF NOT EXISTS recurring_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
    amount REAL NOT NULL CHECK (amount > 0),
    category_id INTEGER NOT NULL,
    category_name TEXT NOT NULL,
    description TEXT NOT NULL,
    note TEXT DEFAULT '',
    frequency TEXT NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly', 'yearly')),
    anchor_day INTEGER NOT NULL CHECK (anchor_day BETWEEN 1 AND 31),
    start_date TEXT NOT NULL,
    end_date TEXT,
    next_run_date TEXT,
    last_run_date TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE RESTRICT
  );

  CREATE INDEX IF NOT EXISTS idx_recurring_due
    ON recurring_transactions(status, next_run_date);
  CREATE INDEX IF NOT EXISTS idx_recurring_user
    ON recurring_transactions(user_id);

  CREATE TABLE IF NOT EXISTS recurring_executions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recurring_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    scheduled_date TEXT NOT NULL,
    transaction_id INTEGER,
    status TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success', 'skipped', 'failed')),
    message TEXT DEFAULT '',
    executed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (recurring_id) REFERENCES recurring_transactions(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL,
    UNIQUE (recurring_id, scheduled_date)
  );

  CREATE INDEX IF NOT EXISTS idx_recurring_exec_user
    ON recurring_executions(user_id, executed_at);

  -- ================= STAGE 3 AI TABLES =================
  CREATE TABLE IF NOT EXISTS ai_classification_feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    description_raw TEXT NOT NULL,
    description_normalized TEXT NOT NULL,
    note_normalized TEXT DEFAULT '',
    tx_type TEXT NOT NULL CHECK (tx_type IN ('income', 'expense')),
    suggested_category TEXT,
    chosen_category TEXT NOT NULL,
    accepted INTEGER NOT NULL DEFAULT 0 CHECK (accepted IN (0, 1)),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_ai_feedback_user_type
    ON ai_classification_feedback(user_id, tx_type);

  CREATE TABLE IF NOT EXISTS anomaly_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    anomaly_type TEXT NOT NULL CHECK (anomaly_type IN ('value_outlier', 'category_spike', 'frequency_spike', 'budget_risk')),
    fingerprint TEXT NOT NULL,
    period_key TEXT NOT NULL,
    related_category TEXT,
    related_transaction_id INTEGER,
    amount REAL NOT NULL DEFAULT 0,
    baseline_amount REAL NOT NULL DEFAULT 0,
    deviation_percent REAL NOT NULL DEFAULT 0,
    z_score REAL,
    title TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'read', 'dismissed')),
    detected_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (related_transaction_id) REFERENCES transactions(id) ON DELETE CASCADE,
    UNIQUE (user_id, fingerprint)
  );

  CREATE INDEX IF NOT EXISTS idx_anomaly_alerts_user_status
    ON anomaly_alerts(user_id, status, detected_at);

  CREATE TABLE IF NOT EXISTS ai_conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT 'Trợ lý tài chính FiNote',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS ai_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    intent TEXT,
    verified_metrics_json TEXT,
    provider TEXT DEFAULT 'local-analytics',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_ai_messages_conv
    ON ai_messages(conversation_id, id);
`);

// Password hashing helper: unique per-user random salt with scrypt
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 32).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof password !== 'string') return false;

  // Modern salted format: scrypt:<salt>:<hex>
  if (storedHash.startsWith('scrypt:')) {
    const parts = storedHash.split(':');
    if (parts.length !== 3) return false;
    const [, salt, hashHex] = parts;
    const derivedBuf = crypto.scryptSync(password, salt, 32);
    const storedBuf = Buffer.from(hashHex, 'hex');
    if (derivedBuf.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(derivedBuf, storedBuf);
  }

  // Backward compatibility with legacy fixed-salt hashes in existing finote.db
  const legacySalt = 'finote_salt_secure_2026';
  const legacyDerived = crypto.scryptSync(password, legacySalt, 32);
  const legacyStored = Buffer.from(storedHash, 'hex');
  if (legacyDerived.length !== legacyStored.length) return false;
  return crypto.timingSafeEqual(legacyDerived, legacyStored);
}

function isLegacyHash(storedHash) {
  return typeof storedHash === 'string' && !storedHash.startsWith('scrypt:');
}

function hashOtp(otp) {
  return crypto.createHash('sha256').update(String(otp)).digest('hex');
}

// Seed initial data if empty & run safe non-destructive migrations
function seedAndMigrateDatabase() {
  const catCount = db.prepare('SELECT COUNT(*) as count FROM categories').get().count;
  if (catCount === 0) {
    const insertCat = db.prepare('INSERT INTO categories (name, type, icon, color) VALUES (?, ?, ?, ?)');
    insertCat.run('Mua sắm', 'expense', 'cart', '#3b82f6');
    insertCat.run('Ăn uống', 'expense', 'cutlery', '#f97316');
    insertCat.run('Phương tiện', 'expense', 'car', '#eab308');
    insertCat.run('Lương', 'income', 'wallet', '#8b5cf6');
    insertCat.run('Thưởng', 'income', 'gift', '#10b981');
    insertCat.run('Nhà ở', 'expense', 'home', '#ec4899');
    insertCat.run('Giải trí', 'expense', 'film', '#06b6d4');
    insertCat.run('Hóa đơn', 'expense', 'receipt', '#64748b');
    insertCat.run('Khác', 'expense', 'tag', '#94a3b8');
    insertCat.run('Thu nhập khác', 'income', 'wage', '#10b981');
  } else {
    // Ensure default fallback categories exist for both expense and income
    const khacExp = db.prepare("SELECT id FROM categories WHERE LOWER(name) = LOWER('Khác') AND type = 'expense'").get();
    if (!khacExp) {
      db.prepare("INSERT INTO categories (name, type, icon, color) VALUES ('Khác', 'expense', 'tag', '#94a3b8')").run();
    }
    const khacInc = db.prepare("SELECT id FROM categories WHERE LOWER(name) = LOWER('Thu nhập khác') AND type = 'income'").get();
    if (!khacInc) {
      db.prepare("INSERT INTO categories (name, type, icon, color) VALUES ('Thu nhập khác', 'income', 'wage', '#10b981')").run();
    }
  }

  // Ensure 'Tiết kiệm' expense category exists for linked goal contributions
  const savingsCat = db.prepare("SELECT id FROM categories WHERE LOWER(name) = LOWER('Tiết kiệm') AND type = 'expense'").get();
  if (!savingsCat) {
    db.prepare("INSERT INTO categories (name, type, icon, color) VALUES ('Tiết kiệm', 'expense', 'growth-graph', '#10b981')").run();
  }

  // Safe non-destructive migration: add recurring_id column to transactions if missing
  const txCols = db.prepare('PRAGMA table_info(transactions)').all();
  if (!txCols.some(col => col.name === 'recurring_id')) {
    db.exec('ALTER TABLE transactions ADD COLUMN recurring_id INTEGER REFERENCES recurring_transactions(id) ON DELETE SET NULL;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_transactions_recurring ON transactions(recurring_id);');

  // Safe non-destructive migration: add ui_preferences JSON column to users if missing
  const userCols = db.prepare('PRAGMA table_info(users)').all();
  if (!userCols.some(col => col.name === 'ui_preferences')) {
    db.exec("ALTER TABLE users ADD COLUMN ui_preferences TEXT DEFAULT '{}';");
  }

  // Backfill category_id for any existing transactions missing it
  const missingCatTxs = db.prepare('SELECT id, type, category_name FROM transactions WHERE category_id IS NULL').all();
  if (missingCatTxs.length > 0) {
    const allCats = db.prepare('SELECT id, name, type FROM categories').all();
    const updateTxCat = db.prepare('UPDATE transactions SET category_id = ?, category_name = ? WHERE id = ?');

    for (const tx of missingCatTxs) {
      let matched = allCats.find(
        c => c.name.toLowerCase() === (tx.category_name || '').toLowerCase() && c.type === tx.type
      );
      if (!matched) {
        matched = allCats.find(c => c.name.toLowerCase() === (tx.category_name || '').toLowerCase());
      }
      if (!matched) {
        const fallbackName = tx.type === 'income' ? 'Thu nhập khác' : 'Khác';
        matched = allCats.find(c => c.name === fallbackName);
      }
      if (matched) {
        updateTxCat.run(matched.id, matched.name, tx.id);
      }
    }
  }

  // Seed default user and sample transactions only if users table is empty
  const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get().count;
  if (userCount === 0) {
    const insertUser = db.prepare(`
      INSERT INTO users (name, email, phone, password_hash, monthly_budget, currency)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const result = insertUser.run(
      'Người dùng FiNote',
      'user@finote.vn',
      '0987 654 321',
      hashPassword('123456'),
      5000000,
      'VND'
    );
    const userId = result.lastInsertRowid;

    const txCount = db.prepare('SELECT COUNT(*) as count FROM transactions WHERE user_id = ?').get(userId).count;
    if (txCount === 0) {
      const catByName = {};
      for (const c of db.prepare('SELECT id, name FROM categories').all()) {
        catByName[c.name] = c.id;
      }

      const insertTx = db.prepare(`
        INSERT INTO transactions (user_id, type, amount, date, category_id, category_name, description, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const now = new Date();
      const curY = now.getFullYear();
      const curM = now.getMonth() + 1;
      const ym = (offsetMonths) => {
        const d = new Date(curY, curM - 1 + offsetMonths, 1);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      };

      const m0 = ym(0);
      const m1 = ym(-1);
      const m2 = ym(-2);
      const m3 = ym(-3);

      // Current month
      insertTx.run(userId, 'expense', 125000, `${m0}-10`, catByName['Mua sắm'], 'Mua sắm', 'Quần áo', 'Mua áo sơ mi mới');
      insertTx.run(userId, 'expense', 50000, `${m0}-10`, catByName['Ăn uống'], 'Ăn uống', 'Ăn trưa', 'Ăn bún chả với đồng nghiệp');
      insertTx.run(userId, 'expense', 3000, `${m0}-11`, catByName['Phương tiện'], 'Phương tiện', 'Gửi xe', 'Vé xe bãi đỗ công ty');
      insertTx.run(userId, 'expense', 250000, `${m0}-08`, catByName['Ăn uống'], 'Ăn uống', 'Ăn tối nhà hàng', 'Buffet lẩu');
      insertTx.run(userId, 'expense', 150000, `${m0}-05`, catByName['Phương tiện'], 'Phương tiện', 'Đổ xăng', 'Xăng xe máy');
      insertTx.run(userId, 'expense', 422000, `${m0}-02`, catByName['Mua sắm'], 'Mua sắm', 'Đồ gia dụng', 'Siêu thị cuối tuần');
      insertTx.run(userId, 'income', 10000000, `${m0}-05`, catByName['Lương'], 'Lương', 'Lương tháng này', 'Lương công ty chuyển khoản');
      insertTx.run(userId, 'income', 3000000, `${m0}-09`, catByName['Thưởng'], 'Thưởng', 'Thưởng dự án', 'Thưởng hoàn thành tiến độ');

      // Previous months
      insertTx.run(userId, 'expense', 850000, `${m1}-20`, catByName['Ăn uống'], 'Ăn uống', 'Ăn uống tháng trước', 'Tiền ăn cả tháng');
      insertTx.run(userId, 'expense', 400000, `${m1}-15`, catByName['Mua sắm'], 'Mua sắm', 'Mua sách vở', 'Đồ dùng học tập');
      insertTx.run(userId, 'expense', 200000, `${m1}-10`, catByName['Phương tiện'], 'Phương tiện', 'Xăng xe', 'Đi lại');
      insertTx.run(userId, 'income', 10000000, `${m1}-25`, catByName['Lương'], 'Lương', 'Lương định kỳ', 'Lương công ty');

      insertTx.run(userId, 'expense', 1200000, `${m2}-18`, catByName['Ăn uống'], 'Ăn uống', 'Liên hoan', 'Ăn uống');
      insertTx.run(userId, 'expense', 500000, `${m2}-12`, catByName['Mua sắm'], 'Mua sắm', 'Mua sắm quần áo', 'Mua đồ sale');
      insertTx.run(userId, 'income', 9500000, `${m2}-25`, catByName['Lương'], 'Lương', 'Lương tháng', 'Lương');

      insertTx.run(userId, 'expense', 900000, `${m3}-20`, catByName['Ăn uống'], 'Ăn uống', 'Tiền ăn', 'Ăn uống');
      insertTx.run(userId, 'expense', 300000, `${m3}-15`, catByName['Phương tiện'], 'Phương tiện', 'Bảo dưỡng xe', 'Thay dầu xe máy');
      insertTx.run(userId, 'income', 9500000, `${m3}-25`, catByName['Lương'], 'Lương', 'Lương tháng', 'Lương');
    }
  }
}

seedAndMigrateDatabase();

function normalizeText(str) {
  return String(str || '').normalize('NFC').toLowerCase().trim();
}

module.exports = {
  db,
  hashPassword,
  verifyPassword,
  isLegacyHash,

  // User queries
  getUserByEmailOrPhone: (identifier) => {
    const trimmed = String(identifier || '').trim();
    const digits = trimmed.replace(/[\s\-().+]/g, '');
    if (/^\d{8,15}$/.test(digits)) {
      return db.prepare(`
        SELECT * FROM users
        WHERE LOWER(email) = LOWER(?)
           OR (phone IS NOT NULL AND phone != '' AND (phone = ? OR REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(phone, ' ', ''), '-', ''), '(', ''), ')', ''), '+', '') = ?))
      `).get(trimmed, trimmed, digits);
    }
    return db.prepare("SELECT * FROM users WHERE LOWER(email) = LOWER(?) OR (phone IS NOT NULL AND phone != '' AND phone = ?)").get(trimmed, trimmed);
  },
  getUserByEmail: (email) => db.prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)').get(String(email || '').trim()),
  parseUserPreferences: (raw) => {
    if (!raw || typeof raw !== 'string') return {};
    try {
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch {
      return {};
    }
  },
  getUserById: (id) => {
    const row = db.prepare('SELECT id, name, email, phone, avatar, monthly_budget, currency, ui_preferences, created_at FROM users WHERE id = ?').get(id);
    if (!row) return undefined;
    let preferences = {};
    if (row.ui_preferences) {
      try {
        const parsed = JSON.parse(row.ui_preferences);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) preferences = parsed;
      } catch { /* ignore */ }
    }
    const { ui_preferences, ...rest } = row;
    return { ...rest, preferences };
  },
  updateUserPreferences: (id, preferencesObj) => {
    const json = JSON.stringify(preferencesObj && typeof preferencesObj === 'object' ? preferencesObj : {});
    return db.prepare('UPDATE users SET ui_preferences = ? WHERE id = ?').run(json, id);
  },
  createUser: (name, email, phone, passwordHash) => {
    return db.prepare('INSERT INTO users (name, email, phone, password_hash) VALUES (?, ?, ?, ?)').run(name, email, phone, passwordHash);
  },
  updateProfile: (id, name, email, phone, avatar) => {
    if (avatar === null) {
      return db.prepare('UPDATE users SET name = ?, email = ?, phone = ?, avatar = NULL WHERE id = ?').run(name, email, phone, id);
    }
    if (avatar !== undefined) {
      return db.prepare('UPDATE users SET name = ?, email = ?, phone = ?, avatar = ? WHERE id = ?').run(name, email, phone, avatar, id);
    }
    return db.prepare('UPDATE users SET name = ?, email = ?, phone = ? WHERE id = ?').run(name, email, phone, id);
  },
  updatePassword: (id, passwordHash) => {
    return db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, id);
  },
  updateFinancialSettings: (id, budget, currency) => {
    return db.prepare('UPDATE users SET monthly_budget = ?, currency = ? WHERE id = ?').run(budget, currency, id);
  },

  // Password reset OTP helpers
  createPasswordReset: (email, otpPlain, ttlMinutes = 10) => {
    const normalizedEmail = String(email).trim().toLowerCase();
    const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000).toISOString();
    db.prepare('DELETE FROM password_resets WHERE LOWER(email) = ?').run(normalizedEmail);
    return db.prepare('INSERT INTO password_resets (email, otp, expires_at) VALUES (?, ?, ?)').run(
      normalizedEmail,
      hashOtp(otpPlain),
      expiresAt
    );
  },
  verifyAndConsumeOtp: (email, otpPlain) => {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const row = db.prepare('SELECT * FROM password_resets WHERE LOWER(email) = ? ORDER BY id DESC LIMIT 1').get(normalizedEmail);
    if (!row) return { valid: false, reason: 'Chưa có yêu cầu đặt lại mật khẩu cho email này.' };
    if (new Date(row.expires_at).getTime() < Date.now()) {
      db.prepare('DELETE FROM password_resets WHERE LOWER(email) = ?').run(normalizedEmail);
      return { valid: false, reason: 'Mã OTP đã hết hạn. Vui lòng yêu cầu mã mới.' };
    }
    if (row.otp !== hashOtp(otpPlain)) {
      return { valid: false, reason: 'Mã OTP không chính xác.' };
    }
    db.prepare('DELETE FROM password_resets WHERE LOWER(email) = ?').run(normalizedEmail);
    return { valid: true };
  },

  // Categories CRUD (usage_count strictly scoped to current user!)
  getCategories: (userId = null) => {
    const categories = db.prepare('SELECT * FROM categories ORDER BY id ASC').all();
    return categories.map(cat => {
      const usage = userId
        ? db.prepare('SELECT COUNT(*) as count FROM transactions WHERE user_id = ? AND category_id = ?').get(userId, cat.id)
        : { count: 0 };
      return { ...cat, usage_count: usage ? usage.count : 0 };
    });
  },
  getCategoryById: (id) => db.prepare('SELECT * FROM categories WHERE id = ?').get(id),
  getCategoryByName: (name, type = null) => {
    const trimmed = String(name || '').trim();
    if (type) {
      return db.prepare('SELECT * FROM categories WHERE LOWER(name) = LOWER(?) AND type = ?').get(trimmed, type);
    }
    return db.prepare('SELECT * FROM categories WHERE LOWER(name) = LOWER(?)').get(trimmed);
  },
  createCategory: (name, type, icon, color) => {
    return db.prepare('INSERT INTO categories (name, type, icon, color) VALUES (?, ?, ?, ?)').run(name, type, icon, color);
  },
  updateCategory: (id, name, type, icon, color) => {
    const old = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
    db.exec('BEGIN');
    try {
      const res = db.prepare('UPDATE categories SET name = ?, type = ?, icon = ?, color = ? WHERE id = ?').run(name, type, icon, color, id);
      if (old && old.name !== name) {
        db.prepare('UPDATE transactions SET category_name = ? WHERE category_id = ? OR category_name = ?').run(name, id, old.name);
        db.prepare('UPDATE recurring_transactions SET category_name = ? WHERE category_id = ?').run(name, id);
      }
      db.exec('COMMIT');
      return res;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  },
  deleteCategory: (id) => {
    const old = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
    if (!old) return { changes: 0 };

    const fallbackName = old.type === 'income' ? 'Thu nhập khác' : 'Khác';
    let fallbackCat = db.prepare('SELECT * FROM categories WHERE name = ? AND type = ?').get(fallbackName, old.type);
    if (!fallbackCat) {
      db.prepare("INSERT INTO categories (name, type, icon, color) VALUES (?, ?, 'tag', '#94a3b8')").run(fallbackName, old.type);
      fallbackCat = db.prepare('SELECT * FROM categories WHERE name = ? AND type = ?').get(fallbackName, old.type);
    }

    db.exec('BEGIN');
    try {
      db.prepare('UPDATE transactions SET category_name = ?, category_id = ? WHERE category_id = ? OR (category_id IS NULL AND category_name = ?)').run(
        fallbackCat.name,
        fallbackCat.id,
        id,
        old.name
      );
      db.prepare('UPDATE recurring_transactions SET category_name = ?, category_id = ? WHERE category_id = ?').run(
        fallbackCat.name,
        fallbackCat.id,
        id
      );
      const res = db.prepare('DELETE FROM categories WHERE id = ?').run(id);
      db.exec('COMMIT');
      return res;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  },

  // Transactions CRUD with filtering, Unicode search, sorting, and pagination
  getTransactions: (userId, { month, fromDate, toDate, category, type, search, sort, limit, offset } = {}) => {
    let sql = 'SELECT * FROM transactions WHERE user_id = ?';
    const params = [userId];

    if (fromDate || toDate) {
      if (fromDate) {
        sql += ' AND date >= ?';
        params.push(fromDate);
      }
      if (toDate) {
        sql += ' AND date <= ?';
        params.push(toDate);
      }
    } else if (month && month !== 'all') {
      sql += ' AND substr(date, 1, 7) = ?';
      params.push(month);
    }

    if (category && category !== 'all') {
      sql += ' AND LOWER(category_name) = LOWER(?)';
      params.push(category);
    }

    if (type && type !== 'all') {
      sql += ' AND type = ?';
      params.push(type);
    }

    if (sort === 'amount_asc' || sort === 'asc') {
      sql += ' ORDER BY amount ASC, date DESC, id DESC';
    } else if (sort === 'amount_desc' || sort === 'desc') {
      sql += ' ORDER BY amount DESC, date DESC, id DESC';
    } else if (sort === 'date_asc') {
      sql += ' ORDER BY date ASC, id ASC';
    } else {
      // Default: newest first
      sql += ' ORDER BY date DESC, id DESC';
    }

    let rows = db.prepare(sql).all(...params);

    // Unicode-aware case-insensitive search (SQLite LIKE is case-sensitive for non-ASCII Vietnamese)
    if (search && String(search).trim() !== '') {
      const term = normalizeText(search);
      rows = rows.filter(tx => {
        return (
          normalizeText(tx.description).includes(term) ||
          normalizeText(tx.note).includes(term) ||
          normalizeText(tx.category_name).includes(term) ||
          String(tx.amount).includes(term)
        );
      });
    }

    if (limit !== undefined && limit !== null) {
      const lim = Math.max(1, parseInt(limit, 10) || 50);
      const off = Math.max(0, parseInt(offset, 10) || 0);
      return {
        items: rows.slice(off, off + lim),
        totalCount: rows.length,
        hasMore: off + lim < rows.length,
        allFilteredItems: rows
      };
    }

    return rows;
  },

  getTransactionById: (id, userId) => {
    return db.prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ?').get(id, userId);
  },

  createTransaction: (userId, type, amount, date, categoryId, categoryName, description, note, recurringId = null) => {
    return db.prepare(`
      INSERT INTO transactions (user_id, type, amount, date, category_id, category_name, description, note, recurring_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, type, amount, date, categoryId, categoryName, description, note || '', recurringId);
  },

  updateTransaction: (id, userId, type, amount, date, categoryId, categoryName, description, note) => {
    return db.prepare(`
      UPDATE transactions
      SET type = ?, amount = ?, date = ?, category_id = ?, category_name = ?, description = ?, note = ?
      WHERE id = ? AND user_id = ?
    `).run(type, amount, date, categoryId, categoryName, description, note || '', id, userId);
  },

  deleteTransaction: (id, userId) => {
    return db.prepare('DELETE FROM transactions WHERE id = ? AND user_id = ?').run(id, userId);
  },

  // Exact balance overview distinguishing internal goal allocations vs linked expense transactions
  getBalanceOverview: (userId) => {
    const allIncome = db.prepare("SELECT COALESCE(SUM(amount), 0) as total FROM transactions WHERE user_id = ? AND type = 'income'").get(userId).total;
    const allExpense = db.prepare("SELECT COALESCE(SUM(amount), 0) as total FROM transactions WHERE user_id = ? AND type = 'expense'").get(userId).total;
    const currentBalance = allIncome - allExpense;

    const internalAllocatedSavings = db.prepare(`
      SELECT COALESCE(SUM(gc.amount), 0) as total
      FROM goal_contributions gc
      JOIN savings_goals sg ON gc.goal_id = sg.id
      WHERE gc.user_id = ? AND sg.status != 'cancelled' AND gc.linked_transaction_id IS NULL
    `).get(userId).total;

    const linkedExpenseSavings = db.prepare(`
      SELECT COALESCE(SUM(gc.amount), 0) as total
      FROM goal_contributions gc
      JOIN savings_goals sg ON gc.goal_id = sg.id
      WHERE gc.user_id = ? AND sg.status != 'cancelled' AND gc.linked_transaction_id IS NOT NULL
    `).get(userId).total;

    const totalGoalSaved = internalAllocatedSavings + linkedExpenseSavings;
    const availableBalance = currentBalance - internalAllocatedSavings;

    return {
      allIncome,
      allExpense,
      currentBalance,
      internalAllocatedSavings,
      linkedExpenseSavings,
      totalGoalSaved,
      availableBalance
    };
  },

  // Summary statistics for Dashboard
  getMonthlySummary: (userId, month) => {
    const incomeRow = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total
      FROM transactions
      WHERE user_id = ? AND type = 'income' AND substr(date, 1, 7) = ?
    `).get(userId, month);

    const expenseRow = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total
      FROM transactions
      WHERE user_id = ? AND type = 'expense' AND substr(date, 1, 7) = ?
    `).get(userId, month);

    const balanceInfo = module.exports.getBalanceOverview(userId);

    return {
      ...balanceInfo,
      monthIncome: incomeRow.total,
      monthExpense: expenseRow.total
    };
  },

  // Monthly statistical variance for Dashboard & Reports
  getMonthlyVariance: (userId) => {
    const rows = db.prepare(`
      SELECT
        substr(date, 1, 7) as month,
        SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) as total_income,
        SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) as total_expense
      FROM transactions
      WHERE user_id = ?
      GROUP BY substr(date, 1, 7)
      ORDER BY month ASC
    `).all(userId);

    const results = [];
    for (let i = 0; i < rows.length; i++) {
      const cur = rows[i];
      let deltaExpense = 0;
      let percentExpense = 0;
      if (i > 0) {
        const prev = rows[i - 1];
        deltaExpense = cur.total_expense - prev.total_expense;
        percentExpense = prev.total_expense > 0 ? (deltaExpense / prev.total_expense) * 100 : 0;
      }
      results.push({
        month: cur.month,
        totalIncome: cur.total_income,
        totalExpense: cur.total_expense,
        deltaExpense,
        percentExpense: Math.round(percentExpense * 10) / 10
      });
    }
    return results;
  },

  // Anomaly Detection Algorithm (preserved existing feature)
  detectAnomalies: (userId) => {
    const categoryStats = db.prepare(`
      SELECT category_name, AVG(amount) as avg_amount, MAX(amount) as max_amount, COUNT(*) as cnt
      FROM transactions
      WHERE user_id = ? AND type = 'expense'
      GROUP BY category_name
      HAVING cnt >= 2
    `).all(userId);

    const statsMap = {};
    for (const stat of categoryStats) {
      statsMap[stat.category_name] = stat.avg_amount;
    }

    const expenses = db.prepare(`
      SELECT * FROM transactions
      WHERE user_id = ? AND type = 'expense'
      ORDER BY date DESC
    `).all(userId);

    const anomalies = [];
    for (const tx of expenses) {
      const avg = statsMap[tx.category_name];
      if (avg && tx.amount >= avg * 2.0 && tx.amount >= 200000) {
        anomalies.push({
          ...tx,
          avgAmount: Math.round(avg),
          spikeRatio: Math.round((tx.amount / avg) * 100)
        });
      }
    }
    return anomalies;
  }
};
