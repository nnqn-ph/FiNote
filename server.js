const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

// Load local .env file automatically (ignored during isolated test DB runs)
if (!process.env.FINOTE_DB_PATH) {
  const envFile = path.join(__dirname, '.env');
  if (fs.existsSync(envFile)) {
    try {
      if (typeof process.loadEnvFile === 'function') {
        process.loadEnvFile(envFile);
      }
    } catch { /* ignore malformed .env */ }
  }
}

const dbHelper = require('./database');
const aiEngine = require('./ai_engine');
const budgetsService = require('./services/budgets');
const goalsService = require('./services/goals');
const recurringService = require('./services/recurring');
const importExportService = require('./services/importExport');
const { createStage2Router } = require('./routes/stage2');
const { createAiRouter } = require('./routes/ai');
const { createReceiptRouter } = require('./routes/receipt');

const app = express();
const PORT = process.env.PORT || 3000;

// Manage server-side JWT secret cleanly (never exposed to client)
function loadJwtSecret() {
  if (process.env.JWT_SECRET) {
    return process.env.JWT_SECRET;
  }
  const secretFile = path.join(__dirname, '.jwt_secret');
  try {
    if (fs.existsSync(secretFile)) {
      const existing = fs.readFileSync(secretFile, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const generated = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(48).toString('hex');
  }
}

const JWT_SECRET = loadJwtSecret();
const JWT_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(str) {
  return Buffer.from(str, 'base64url').toString('utf8');
}

function signToken(userId) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const payload = base64UrlEncode(JSON.stringify({
    sub: userId,
    iat: now,
    exp: now + JWT_TTL_SECONDS
  }));
  const signature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;

  const expectedSig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(base64UrlDecode(payload));
    if (!decoded || !decoded.sub || !decoded.exp) return null;
    if (decoded.exp < Math.floor(Date.now() / 1000)) return null;
    return decoded;
  } catch {
    return null;
  }
}

// Enable CORS for local testing
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// Body parsers (limit 5MB to allow avatar and CSV/XLSX import uploads)
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

// Serve static assets
app.use(express.static(path.join(__dirname, 'public')));

// Validation helpers
function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

function isValidPhone(phone) {
  if (!phone || String(phone).trim() === '') return true; // optional
  const digits = String(phone).replace(/[\s\-().+]/g, '');
  return /^\d{8,15}$/.test(digits);
}

function isValidDateString(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() + 1 === m &&
    dt.getUTCDate() === d
  );
}

function isValidMonthString(monthStr) {
  return typeof monthStr === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(monthStr);
}

function getCurrentMonthStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function sanitizeCsvCell(value) {
  const str = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

// Authentication middleware using signed JWT Bearer token
function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.' });
  }

  const decoded = verifyToken(match[1]);
  if (!decoded) {
    return res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.' });
  }

  const user = dbHelper.getUserById(decoded.sub);
  if (!user) {
    return res.status(401).json({ error: 'Tài khoản không tồn tại.' });
  }

  req.userId = user.id;
  req.user = user;
  next();
}

function validateTransactionPayload(body) {
  const { type, amount, date, category_name, category_id, description, note } = body || {};

  if (!['expense', 'income'].includes(type)) {
    return { error: 'Loại giao dịch không hợp lệ (chỉ chấp nhận Khoản chi hoặc Khoản thu).' };
  }

  const parsedAmount = Number(amount);
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    return { error: 'Số tiền phải là số hợp lệ và lớn hơn 0.' };
  }
  if (parsedAmount > 1_000_000_000_000) {
    return { error: 'Số tiền vượt quá giới hạn cho phép.' };
  }

  if (!isValidDateString(date)) {
    return { error: 'Ngày giao dịch không hợp lệ (định dạng YYYY-MM-DD).' };
  }

  const trimmedDesc = String(description || '').trim();
  if (!trimmedDesc) {
    return { error: 'Vui lòng nhập mô tả giao dịch.' };
  }
  if (trimmedDesc.length > 200) {
    return { error: 'Mô tả giao dịch không được vượt quá 200 ký tự.' };
  }

  const trimmedNote = String(note || '').trim();
  if (trimmedNote.length > 500) {
    return { error: 'Ghi chú không được vượt quá 500 ký tự.' };
  }

  let cat = null;
  if (category_id !== undefined && category_id !== null && category_id !== '') {
    cat = dbHelper.getCategoryById(parseInt(category_id, 10));
  } else if (category_name && String(category_name).trim()) {
    // Prefer category matching both name and type
    cat = dbHelper.getCategoryByName(String(category_name).trim(), type) || dbHelper.getCategoryByName(String(category_name).trim());
  }

  if (!cat) {
    return { error: 'Danh mục được chọn không tồn tại trong hệ thống.' };
  }

  if (cat.type !== type) {
    return {
      error: `Danh mục "${cat.name}" thuộc nhóm ${cat.type === 'income' ? 'Khoản thu' : 'Khoản chi'}, không khớp với loại giao dịch đã chọn.`
    };
  }

  return {
    data: {
      type,
      amount: Math.round(parsedAmount * 100) / 100,
      date,
      categoryId: cat.id,
      categoryName: cat.name,
      description: trimmedDesc,
      note: trimmedNote
    }
  };
}

// ================= AUTH ROUTES =================
app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !String(email).trim() || !password) {
    return res.status(400).json({ error: 'Vui lòng nhập email/số điện thoại và mật khẩu.' });
  }

  const user = dbHelper.getUserByEmailOrPhone(String(email).trim());
  if (!user || !dbHelper.verifyPassword(String(password), user.password_hash)) {
    return res.status(401).json({ error: 'Email/SĐT hoặc mật khẩu không chính xác.' });
  }

  // Transparently upgrade legacy fixed-salt hash to per-user salted hash
  if (dbHelper.isLegacyHash(user.password_hash)) {
    dbHelper.updatePassword(user.id, dbHelper.hashPassword(String(password)));
  }

  const token = signToken(user.id);
  const { password_hash, ui_preferences, ...restUser } = user;
  const safeUser = { ...restUser, preferences: dbHelper.parseUserPreferences(ui_preferences) };
  return res.json({ message: 'Đăng nhập thành công', token, user: safeUser });
});

app.post('/api/auth/register', (req, res) => {
  const { name, email, phone, password } = req.body || {};
  const trimmedName = String(name || '').trim();
  const trimmedEmail = String(email || '').trim().toLowerCase();
  const trimmedPhone = String(phone || '').trim();

  if (!trimmedName) {
    return res.status(400).json({ error: 'Vui lòng nhập họ và tên.' });
  }
  if (!isValidEmail(trimmedEmail)) {
    return res.status(400).json({ error: 'Địa chỉ email không hợp lệ.' });
  }
  if (!isValidPhone(trimmedPhone)) {
    return res.status(400).json({ error: 'Số điện thoại không hợp lệ (8–15 chữ số).' });
  }
  if (!password || String(password).length < 6) {
    return res.status(400).json({ error: 'Mật khẩu phải có tối thiểu 6 ký tự.' });
  }

  const existing = dbHelper.getUserByEmail(trimmedEmail);
  if (existing) {
    return res.status(400).json({ error: 'Email này đã được sử dụng.' });
  }

  try {
    const passwordHash = dbHelper.hashPassword(String(password));
    const result = dbHelper.createUser(trimmedName, trimmedEmail, trimmedPhone, passwordHash);
    const user = dbHelper.getUserById(result.lastInsertRowid);
    const token = signToken(user.id);
    return res.status(201).json({ message: 'Đăng ký tài khoản thành công', token, user });
  } catch (err) {
    return res.status(500).json({ error: 'Lỗi đăng ký tài khoản.' });
  }
});

app.post('/api/auth/forgot-password', (req, res) => {
  const { email } = req.body || {};
  const trimmedEmail = String(email || '').trim().toLowerCase();
  if (!isValidEmail(trimmedEmail)) {
    return res.status(400).json({ error: 'Vui lòng nhập địa chỉ email hợp lệ.' });
  }

  const user = dbHelper.getUserByEmail(trimmedEmail);
  if (!user) {
    return res.status(404).json({ error: 'Không tìm thấy tài khoản với email này.' });
  }

  // Generate 6-digit OTP and store SHA-256 hash with 10-minute expiration (never return OTP in API response)
  const otp = String(crypto.randomInt(100000, 1000000));
  dbHelper.createPasswordReset(trimmedEmail, otp, 10);

  return res.json({
    message: 'Yêu cầu đặt lại mật khẩu đã được ghi nhận (hiệu lực 10 phút). Lưu ý: môi trường local chưa cấu hình máy chủ gửi email SMTP.'
  });
});

app.post('/api/auth/reset-password', (req, res) => {
  const { email, otp, newPassword } = req.body || {};
  const trimmedEmail = String(email || '').trim().toLowerCase();
  const trimmedOtp = String(otp || '').trim();

  if (!isValidEmail(trimmedEmail)) {
    return res.status(400).json({ error: 'Email không hợp lệ.' });
  }
  if (!trimmedOtp) {
    return res.status(400).json({ error: 'Vui lòng nhập mã xác thực OTP.' });
  }
  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: 'Mật khẩu mới phải có tối thiểu 6 ký tự.' });
  }

  const user = dbHelper.getUserByEmail(trimmedEmail);
  if (!user) {
    return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
  }

  const otpCheck = dbHelper.verifyAndConsumeOtp(trimmedEmail, trimmedOtp);
  if (!otpCheck.valid) {
    return res.status(400).json({ error: otpCheck.reason });
  }

  const passwordHash = dbHelper.hashPassword(String(newPassword));
  dbHelper.updatePassword(user.id, passwordHash);
  return res.json({ message: 'Đổi mật khẩu thành công. Vui lòng đăng nhập lại.' });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  return res.json({ user: req.user });
});

// ================= USER & PROFILE ROUTES =================
app.put('/api/user/profile', requireAuth, (req, res) => {
  const userId = req.userId;
  const { name, email, phone, avatar } = req.body || {};

  const trimmedName = String(name || '').trim();
  const trimmedEmail = String(email || '').trim().toLowerCase();
  const trimmedPhone = String(phone || '').trim();

  if (!trimmedName || trimmedName.length > 100) {
    return res.status(400).json({ error: 'Họ tên không được để trống (tối đa 100 ký tự).' });
  }
  if (!isValidEmail(trimmedEmail)) {
    return res.status(400).json({ error: 'Địa chỉ email không hợp lệ.' });
  }
  if (!isValidPhone(trimmedPhone)) {
    return res.status(400).json({ error: 'Số điện thoại không hợp lệ (8–15 chữ số).' });
  }

  const existing = dbHelper.getUserByEmail(trimmedEmail);
  if (existing && existing.id !== userId) {
    return res.status(400).json({ error: 'Email này đã thuộc về tài khoản khác.' });
  }

  let validatedAvatar = undefined;
  if (avatar === null) {
    validatedAvatar = null;
  } else if (typeof avatar === 'string' && avatar.length > 0) {
    if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(avatar)) {
      return res.status(400).json({ error: 'Định dạng ảnh đại diện không hợp lệ.' });
    }
    if (avatar.length > 750_000) {
      return res.status(400).json({ error: 'Ảnh đại diện quá lớn (vui lòng chọn ảnh nhỏ hơn 500KB).' });
    }
    validatedAvatar = avatar;
  }

  try {
    dbHelper.updateProfile(userId, trimmedName, trimmedEmail, trimmedPhone, validatedAvatar);
    const updated = dbHelper.getUserById(userId);
    return res.json({ message: 'Cập nhật hồ sơ thành công.', user: updated });
  } catch (err) {
    return res.status(500).json({ error: 'Lỗi cập nhật hồ sơ.' });
  }
});

app.put('/api/user/password', requireAuth, (req, res) => {
  const userId = req.userId;
  const { currentPassword, newPassword } = req.body || {};

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Vui lòng nhập đầy đủ mật khẩu hiện tại và mật khẩu mới.' });
  }
  if (String(newPassword).length < 6 || String(newPassword).length > 128) {
    return res.status(400).json({ error: 'Mật khẩu mới phải từ 6 đến 128 ký tự.' });
  }
  if (currentPassword === newPassword) {
    return res.status(400).json({ error: 'Mật khẩu mới không được trùng với mật khẩu hiện tại.' });
  }

  const fullUser = dbHelper.db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!fullUser || !dbHelper.verifyPassword(String(currentPassword), fullUser.password_hash)) {
    return res.status(400).json({ error: 'Mật khẩu hiện tại không chính xác.' });
  }

  const newHash = dbHelper.hashPassword(String(newPassword));
  dbHelper.updatePassword(userId, newHash);
  return res.json({ message: 'Cập nhật mật khẩu thành công.' });
});

app.put('/api/user/financial-settings', requireAuth, (req, res) => {
  const userId = req.userId;
  const { budget, currency } = req.body || {};

  const parsedBudget = Number(budget);
  if (!Number.isFinite(parsedBudget) || parsedBudget < 0 || parsedBudget > 1_000_000_000_000) {
    return res.status(400).json({ error: 'Hạn mức ngân sách tháng phải là số hợp lệ (>= 0).' });
  }

  const allowedCurrencies = ['VND', 'USD', 'EUR'];
  if (!allowedCurrencies.includes(currency)) {
    return res.status(400).json({ error: 'Đơn vị tiền tệ không được hỗ trợ.' });
  }

  dbHelper.updateFinancialSettings(userId, Math.round(parsedBudget), currency);
  budgetsService.upsertMonthlyBudget(userId, getCurrentMonthStr(), Math.round(parsedBudget));
  const user = dbHelper.getUserById(userId);
  return res.json({ message: 'Đã lưu thiết lập tài chính.', user });
});

app.put('/api/user/preferences', requireAuth, (req, res) => {
  const userId = req.userId;
  const body = req.body || {};
  const existingUser = dbHelper.getUserById(userId);
  const current = (existingUser && existingUser.preferences) ? { ...existingUser.preferences } : {};

  if (body.theme === 'light' || body.theme === 'dark') {
    current.theme = body.theme;
  }
  if (typeof body.sidebarCollapsed === 'boolean') {
    current.sidebarCollapsed = body.sidebarCollapsed;
  }
  const allowedViews = ['dashboard', 'transactions', 'budgets', 'goals', 'recurring', 'reports', 'ai-insights', 'ai-assistant', 'profile'];
  if (typeof body.lastView === 'string' && allowedViews.includes(body.lastView)) {
    current.lastView = body.lastView;
  }
  if (typeof body.lastMonth === 'string' && isValidMonthString(body.lastMonth)) {
    current.lastMonth = body.lastMonth;
  }
  if (body.aiConversationId === null || (Number.isInteger(Number(body.aiConversationId)) && Number(body.aiConversationId) > 0)) {
    current.aiConversationId = body.aiConversationId === null ? null : Number(body.aiConversationId);
  }
  if (body.txFilters && typeof body.txFilters === 'object' && !Array.isArray(body.txFilters)) {
    const f = body.txFilters;
    current.txFilters = {
      type: ['all', 'expense', 'income'].includes(f.type) ? f.type : 'all',
      category: typeof f.category === 'string' ? f.category.slice(0, 60) : 'all',
      sort: ['date_desc', 'date_asc', 'amount_desc', 'amount_asc'].includes(f.sort) ? f.sort : 'date_desc',
      search: typeof f.search === 'string' ? f.search.slice(0, 120) : ''
    };
  }

  dbHelper.updateUserPreferences(userId, current);
  const updated = dbHelper.getUserById(userId);
  return res.json({ message: 'Đã lưu tùy chọn giao diện.', preferences: updated.preferences, user: updated });
});

// ================= CATEGORIES CRUD =================
app.get('/api/categories', requireAuth, (req, res) => {
  const categories = dbHelper.getCategories(req.userId);
  res.json({ categories });
});

app.post('/api/categories', requireAuth, (req, res) => {
  const { name, type, icon, color } = req.body || {};
  const trimmedName = String(name || '').trim();
  if (!trimmedName || trimmedName.length > 50) {
    return res.status(400).json({ error: 'Tên danh mục không hợp lệ (1–50 ký tự).' });
  }

  if (!['expense', 'income'].includes(type)) {
    return res.status(400).json({ error: 'Loại danh mục không hợp lệ.' });
  }

  const existing = dbHelper.getCategoryByName(trimmedName, type) || dbHelper.getCategoryByName(trimmedName);
  if (existing) {
    return res.status(400).json({ error: 'Tên danh mục này đã tồn tại.' });
  }

  const catIcon = String(icon || 'cart').trim() || 'cart';
  const catColor = /^#[0-9a-fA-F]{6}$/.test(String(color || '')) ? color : '#3b82f6';

  try {
    const result = dbHelper.createCategory(trimmedName, type, catIcon, catColor);
    const newCat = dbHelper.getCategoryById(result.lastInsertRowid);
    return res.status(201).json({ message: 'Thêm danh mục mới thành công.', category: { ...newCat, usage_count: 0 } });
  } catch (err) {
    return res.status(500).json({ error: 'Lỗi tạo danh mục.' });
  }
});

app.put('/api/categories/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id) || id <= 0) {
    return res.status(400).json({ error: 'ID danh mục không hợp lệ.' });
  }

  const cat = dbHelper.getCategoryById(id);
  if (!cat) {
    return res.status(404).json({ error: 'Không tìm thấy danh mục.' });
  }

  const { name, type, icon, color } = req.body || {};
  const trimmedName = String(name || '').trim();
  if (!trimmedName || trimmedName.length > 50) {
    return res.status(400).json({ error: 'Tên danh mục không hợp lệ (1–50 ký tự).' });
  }

  if (type && !['expense', 'income'].includes(type)) {
    return res.status(400).json({ error: 'Loại danh mục không hợp lệ.' });
  }

  const existing = dbHelper.getCategoryByName(trimmedName);
  if (existing && existing.id !== id) {
    return res.status(400).json({ error: 'Tên danh mục này đã được sử dụng.' });
  }

  const catType = type || cat.type;
  // Prevent changing category type if user already has transactions of the old type referencing this category
  if (catType !== cat.type) {
    const txUsing = dbHelper.db.prepare('SELECT COUNT(*) as cnt FROM transactions WHERE category_id = ?').get(id).cnt;
    if (txUsing > 0) {
      return res.status(400).json({ error: 'Không thể đổi loại (Thu/Chi) của danh mục đang có giao dịch sử dụng.' });
    }
  }

  const catIcon = String(icon || cat.icon).trim();
  const catColor = /^#[0-9a-fA-F]{6}$/.test(String(color || '')) ? color : cat.color;

  try {
    dbHelper.updateCategory(id, trimmedName, catType, catIcon, catColor);
    const updated = dbHelper.getCategoryById(id);
    return res.json({ message: 'Cập nhật danh mục thành công.', category: updated });
  } catch (err) {
    return res.status(500).json({ error: 'Lỗi cập nhật danh mục.' });
  }
});

app.delete('/api/categories/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id) || id <= 0) {
    return res.status(400).json({ error: 'ID danh mục không hợp lệ.' });
  }

  const cat = dbHelper.getCategoryById(id);
  if (!cat) {
    return res.status(404).json({ error: 'Không tìm thấy danh mục.' });
  }

  if (cat.name === 'Khác' || cat.name === 'Thu nhập khác') {
    return res.status(400).json({ error: `Không thể xóa danh mục mặc định "${cat.name}".` });
  }

  try {
    dbHelper.deleteCategory(id);
    const fallbackName = cat.type === 'income' ? 'Thu nhập khác' : 'Khác';
    return res.json({
      message: `Đã xóa danh mục "${cat.name}". Các giao dịch liên quan đã được chuyển sang "${fallbackName}".`
    });
  } catch (err) {
    return res.status(500).json({ error: 'Lỗi xóa danh mục.' });
  }
});

// ================= TRANSACTIONS =================
function groupTransactionsByCategory(transactions) {
  const grouped = {};
  for (const tx of transactions) {
    const key = `${tx.type}::${tx.category_name}`;
    if (!grouped[key]) {
      grouped[key] = {
        categoryName: tx.category_name,
        type: tx.type,
        totalAmount: 0,
        items: []
      };
    }
    grouped[key].totalAmount += tx.amount;
    grouped[key].items.push(tx);
  }
  return Object.values(grouped);
}

app.get('/api/transactions', requireAuth, (req, res) => {
  const userId = req.userId;
  const { month, fromDate, toDate, category, type, search, sort, limit, offset } = req.query;

  if (month && month !== 'all' && !isValidMonthString(month)) {
    return res.status(400).json({ error: 'Tham số tháng không hợp lệ (YYYY-MM).' });
  }
  if (fromDate && !isValidDateString(fromDate)) {
    return res.status(400).json({ error: 'Ngày bắt đầu không hợp lệ.' });
  }
  if (toDate && !isValidDateString(toDate)) {
    return res.status(400).json({ error: 'Ngày kết thúc không hợp lệ.' });
  }
  if (fromDate && toDate && fromDate > toDate) {
    return res.status(400).json({ error: 'Ngày bắt đầu không được lớn hơn ngày kết thúc.' });
  }

  const effectiveMonth = (fromDate || toDate) ? undefined : (month || getCurrentMonthStr());

  const result = dbHelper.getTransactions(userId, {
    month: effectiveMonth,
    fromDate,
    toDate,
    category,
    type,
    search,
    sort: sort || 'date_desc',
    limit: limit !== undefined ? limit : 50,
    offset: offset !== undefined ? offset : 0
  });

  const transactions = result.items;
  let totalIncome = 0;
  let totalExpense = 0;
  for (const tx of result.allFilteredItems) {
    if (tx.type === 'income') totalIncome += tx.amount;
    else totalExpense += tx.amount;
  }

  return res.json({
    transactions,
    grouped: groupTransactionsByCategory(transactions),
    totalCount: result.totalCount,
    hasMore: result.hasMore,
    summary: {
      totalIncome,
      totalExpense,
      net: totalIncome - totalExpense
    },
    month: effectiveMonth || 'range'
  });
});

app.get('/api/transactions/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id) || id <= 0) {
    return res.status(400).json({ error: 'ID giao dịch không hợp lệ.' });
  }

  const tx = dbHelper.getTransactionById(id, req.userId);
  if (!tx) {
    return res.status(404).json({ error: 'Không tìm thấy giao dịch.' });
  }
  return res.json({ transaction: tx });
});

app.post('/api/transactions', requireAuth, (req, res) => {
  const validation = validateTransactionPayload(req.body);
  if (validation.error) {
    return res.status(400).json({ error: validation.error });
  }

  const { type, amount, date, categoryId, categoryName, description, note } = validation.data;
  try {
    const result = dbHelper.createTransaction(
      req.userId,
      type,
      amount,
      date,
      categoryId,
      categoryName,
      description,
      note
    );
    const created = dbHelper.getTransactionById(result.lastInsertRowid, req.userId);
    if (type === 'expense') {
      budgetsService.reconcileBudgetAlerts(req.userId, date.slice(0, 7));
    }
    try { aiEngine.runAnomalyDetection(req.userId, { month: date.slice(0, 7) }); } catch (_) { /* non-fatal */ }
    return res.status(201).json({ message: 'Thêm giao dịch thành công.', transaction: created });
  } catch (err) {
    return res.status(500).json({ error: 'Lỗi khi lưu giao dịch.' });
  }
});

app.put('/api/transactions/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id) || id <= 0) {
    return res.status(400).json({ error: 'ID giao dịch không hợp lệ.' });
  }

  const existing = dbHelper.getTransactionById(id, req.userId);
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy giao dịch cần sửa.' });
  }

  const validation = validateTransactionPayload(req.body);
  if (validation.error) {
    return res.status(400).json({ error: validation.error });
  }

  const { type, amount, date, categoryId, categoryName, description, note } = validation.data;
  try {
    dbHelper.updateTransaction(
      id,
      req.userId,
      type,
      amount,
      date,
      categoryId,
      categoryName,
      description,
      note
    );
    const updated = dbHelper.getTransactionById(id, req.userId);
    budgetsService.reconcileBudgetAlerts(req.userId, existing.date.slice(0, 7));
    try { aiEngine.runAnomalyDetection(req.userId, { month: existing.date.slice(0, 7) }); } catch (_) { /* non-fatal */ }
    if (date.slice(0, 7) !== existing.date.slice(0, 7)) {
      budgetsService.reconcileBudgetAlerts(req.userId, date.slice(0, 7));
      try { aiEngine.runAnomalyDetection(req.userId, { month: date.slice(0, 7) }); } catch (_) { /* non-fatal */ }
    }
    return res.json({ message: 'Cập nhật giao dịch thành công.', transaction: updated });
  } catch (err) {
    return res.status(500).json({ error: 'Lỗi khi cập nhật giao dịch.' });
  }
});

app.delete('/api/transactions/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id) || id <= 0) {
    return res.status(400).json({ error: 'ID giao dịch không hợp lệ.' });
  }

  const existing = dbHelper.getTransactionById(id, req.userId);
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy giao dịch cần xóa.' });
  }

  const result = dbHelper.deleteTransaction(id, req.userId);
  if (!result || result.changes === 0) {
    return res.status(404).json({ error: 'Không tìm thấy giao dịch cần xóa.' });
  }
  budgetsService.reconcileBudgetAlerts(req.userId, existing.date.slice(0, 7));
  try { aiEngine.runAnomalyDetection(req.userId, { month: existing.date.slice(0, 7) }); } catch (_) { /* non-fatal */ }
  return res.json({ message: 'Xóa giao dịch thành công.' });
});

// ================= DASHBOARD SUMMARY =================
app.get('/api/dashboard/summary', requireAuth, (req, res) => {
  const userId = req.userId;
  const month = req.query.month || getCurrentMonthStr();
  if (!isValidMonthString(month)) {
    return res.status(400).json({ error: 'Tham số tháng không hợp lệ (YYYY-MM).' });
  }

  // Catch-up due recurring transactions safely before aggregating dashboard
  recurringService.processDueRecurring(userId);

  const summary = dbHelper.getMonthlySummary(userId, month);
  const recent = dbHelper.getTransactions(userId, { sort: 'date_desc', month: 'all' }).slice(0, 5);
  const budgetOverview = budgetsService.getBudgetOverview(userId, month);
  const goalsOverview = goalsService.getGoalsOverview(userId, 'active');

  const monthlyStats = dbHelper.getMonthlyVariance(userId);
  const upToSelected = monthlyStats.filter(m => m.month <= month);
  const chartSource = upToSelected.length > 0 ? upToSelected.slice(-6) : monthlyStats.slice(-6);

  const effectiveLimit = budgetOverview.hasMonthlyBudget
    ? budgetOverview.monthlyBudget.limitAmount
    : (Number(req.user.monthly_budget) || 0);
  const budgetAlert = {
    monthlyBudget: effectiveLimit,
    hasMonthlyBudget: budgetOverview.hasMonthlyBudget,
    monthExpense: summary.monthExpense,
    overBudget: effectiveLimit > 0 && summary.monthExpense > effectiveLimit,
    usagePercent: effectiveLimit > 0 ? Math.round((summary.monthExpense / effectiveLimit) * 100) : 0,
    alerts: budgetOverview.alerts
  };

  return res.json({
    month,
    currentBalance: summary.currentBalance,
    availableBalance: summary.availableBalance,
    totalGoalSaved: summary.totalGoalSaved,
    internalAllocatedSavings: summary.internalAllocatedSavings,
    linkedExpenseSavings: summary.linkedExpenseSavings,
    monthIncome: summary.monthIncome,
    monthExpense: summary.monthExpense,
    recentTransactions: recent,
    budgetAlert,
    budgetSummary: budgetOverview.monthlyBudget,
    categoryBudgetsPreview: budgetOverview.categories.slice(0, 4),
    activeGoalsPreview: goalsOverview.goals.slice(0, 3),
    chartData: {
      months: chartSource.map(m => m.month),
      labels: chartSource.map(m => {
        const [y, mm] = m.month.split('-');
        return `T${parseInt(mm, 10)}/${y}`;
      }),
      fullIncomes: chartSource.map(m => m.totalIncome),
      fullExpenses: chartSource.map(m => m.totalExpense)
    }
  });
});

// ================= REPORTS & MONTHLY VARIANCE =================
app.get('/api/reports/variance', requireAuth, (req, res) => {
  const stats = dbHelper.getMonthlyVariance(req.userId);
  return res.json({ stats });
});

// ================= STAGE 3 AI ROUTES =================
app.use('/api/ai', createAiRouter({
  requireAuth,
  isValidMonthString,
  getCurrentMonthStr
}));

// ================= RECEIPT SCANNER & BATCH TRANSACTIONS =================
app.use('/api', createReceiptRouter({
  requireAuth,
  validateTransactionPayload
}));

// ================= EXPORT CSV =================
app.get('/api/export/csv', requireAuth, (req, res) => {
  const csv = importExportService.buildCsvExport(req.userId, req.query);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `finote_export_${stamp}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('X-Suggested-Filename', filename);
  if (req.query.mode !== 'blob') {
    res.setHeader('Content-Disposition', `attachment; filename=${filename}`);
  }
  return res.send(csv);
});

// ================= STAGE 2 ROUTES (Budgets, Goals, Recurring, Advanced Reports, Import/Export) =================
app.use('/api', createStage2Router({
  requireAuth,
  isValidDateString,
  isValidMonthString,
  getCurrentMonthStr
}));

// Fallback to SPA index.html
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API endpoint not found' });
  }
  if (req.path === '/favicon.ico') {
    return res.status(204).end();
  }
  res.sendFile(path.resolve(__dirname, 'public', 'index.html'));
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('Server error:', err.message);
  if (!res.headersSent) {
    res.status(500).json({ error: 'Lỗi máy chủ nội bộ.' });
  }
});

if (require.main === module) {
  // Run recurring catch-up on server boot and schedule periodic background check (every 5 minutes)
  try {
    recurringService.processDueRecurring();
  } catch (err) {
    console.error('Initial recurring check failed:', err.message);
  }
  setInterval(() => {
    try {
      recurringService.processDueRecurring();
    } catch (err) {
      console.error('Scheduled recurring check failed:', err.message);
    }
  }, 5 * 60 * 1000).unref();

  app.listen(PORT, () => {
    console.log(`FiNote Web Server running at http://localhost:${PORT}`);
  });
}

module.exports = { app, signToken, verifyToken };
