const dbHelper = require('../database');
const aiProvider = require('./ai_provider');
const categorization = require('./categorization');

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 3.5 * 1024 * 1024;
const ALLOWED_CURRENCIES = new Set(['VND', 'USD', 'EUR']);

const SUMMARY_LINE_REGEX = /^(tổng(\s+(cộng|tiền|thanh\s*toán|hóa\s*đơn))?|grand\s*total|sub\s*-?\s*total|total|tạm\s*tính|tiền\s*(khách\s*)?(đưa|trả)|tiền\s*thối|tiền\s*thừa|change|cash\s*tendered|vat|thuế(\s*gtgt)?|giảm\s*giá|chiết\s*khấu|discount)$/i;

const RECEIPT_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    isReceipt: { type: 'BOOLEAN' },
    merchant: { type: 'STRING' },
    date: { type: 'STRING' },
    currency: { type: 'STRING', enum: ['VND', 'USD', 'EUR'] },
    subtotal: { type: 'NUMBER' },
    taxAmount: { type: 'NUMBER' },
    discountAmount: { type: 'NUMBER' },
    receiptTotal: { type: 'NUMBER' },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          description: { type: 'STRING' },
          amount: { type: 'NUMBER' },
          category: { type: 'STRING' },
          type: { type: 'STRING', enum: ['expense', 'income'] },
          confidence: { type: 'NUMBER' }
        },
        required: ['description', 'amount', 'category', 'type']
      }
    }
  },
  required: ['isReceipt', 'merchant', 'date', 'currency', 'receiptTotal', 'items']
};

function getLocalTodayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isValidCalendarDateStr(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return false;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function parseFlexibleDateStr(rawDate) {
  const s = String(rawDate || '').trim();
  if (!s) return null;

  const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const cand = `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
    return isValidCalendarDateStr(cand) ? cand : null;
  }

  const vnMatch = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
  if (vnMatch) {
    const year = vnMatch[3].length === 2 ? `20${vnMatch[3]}` : vnMatch[3];
    const cand = `${year}-${vnMatch[2].padStart(2, '0')}-${vnMatch[1].padStart(2, '0')}`;
    return isValidCalendarDateStr(cand) ? cand : null;
  }

  return null;
}

function parseImageInput(imageInput, explicitMime = '') {
  if (typeof imageInput !== 'string' || !imageInput.trim()) {
    return { error: 'Vui lòng chọn ảnh hóa đơn để quét.' };
  }

  let raw = imageInput.trim();
  let detectedMime = String(explicitMime || '').trim().toLowerCase();

  const dataUrlMatch = raw.match(/^data:([^;]+);base64,(.+)$/is);
  if (dataUrlMatch) {
    detectedMime = dataUrlMatch[1].trim().toLowerCase();
    raw = dataUrlMatch[2].trim();
  }

  if (detectedMime === 'image/jpg') detectedMime = 'image/jpeg';
  if (!detectedMime) detectedMime = 'image/jpeg';

  if (!ALLOWED_MIME_TYPES.has(detectedMime)) {
    return { error: 'Định dạng ảnh không hợp lệ. Chỉ hỗ trợ JPEG, PNG hoặc WebP.' };
  }

  const normalizedB64 = raw.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalizedB64) || normalizedB64.length % 4 !== 0) {
    return { error: 'Dữ liệu ảnh Base64 không hợp lệ.' };
  }

  const padding = normalizedB64.endsWith('==') ? 2 : (normalizedB64.endsWith('=') ? 1 : 0);
  const byteLength = (normalizedB64.length * 3) / 4 - padding;
  if (byteLength <= 32) {
    return { error: 'Ảnh hóa đơn bị trống hoặc quá nhỏ.' };
  }
  if (byteLength > MAX_IMAGE_BYTES) {
    return { error: 'Ảnh hóa đơn quá lớn (tối đa 3.5MB). Vui lòng chọn ảnh nhỏ hơn.' };
  }

  return {
    mimeType: detectedMime,
    base64: normalizedB64,
    byteLength
  };
}

function roundMoneyForCurrency(value, currency) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return currency === 'VND' ? Math.round(n) : Math.round(n * 100) / 100;
}

function resolveCategory({ rawCategory, description, merchant, type, userCategories, userId }) {
  const targetType = type === 'income' ? 'income' : 'expense';
  const typeCats = userCategories.filter(c => c.type === targetType);

  const requested = String(rawCategory || '').trim().toLowerCase();
  if (requested) {
    const exact = typeCats.find(c => c.name.trim().toLowerCase() === requested);
    if (exact) return exact;
  }

  const queryText = [description, merchant].filter(Boolean).join(' ').trim();
  if (queryText) {
    const hybrid = categorization.classifyTransactionHybrid(queryText, { userId, type: targetType });
    if (hybrid && hybrid.category) {
      const matched = typeCats.find(c => c.name.trim().toLowerCase() === hybrid.category.trim().toLowerCase());
      if (matched) return matched;
    }
  }

  const fallbackName = targetType === 'income' ? 'Thu nhập khác' : 'Khác';
  return (
    typeCats.find(c => c.name.trim().toLowerCase() === fallbackName.toLowerCase()) ||
    typeCats[0] ||
    { id: null, name: fallbackName, type: targetType }
  );
}

function normalizeScannedReceipt(raw, { userId, userCategories, defaultDate }) {
  const safeDefaultDate = isValidCalendarDateStr(defaultDate) ? defaultDate : getLocalTodayStr();
  const source = raw && typeof raw === 'object' ? raw : {};

  const rawCurrency = String(source.currency || 'VND').trim().toUpperCase();
  const currency = ALLOWED_CURRENCIES.has(rawCurrency) ? rawCurrency : 'VND';
  const merchant = String(source.merchant || '').trim().slice(0, 80);

  const parsedDate = parseFlexibleDateStr(source.date);
  const dateValid = Boolean(parsedDate);
  const date = parsedDate || safeDefaultDate;

  const taxAmount = roundMoneyForCurrency(source.taxAmount, currency);
  const discountAmount = roundMoneyForCurrency(source.discountAmount, currency);
  const receiptTotal = roundMoneyForCurrency(source.receiptTotal, currency);

  const rawItems = Array.isArray(source.items) ? source.items : [];
  const filteredRawItems = rawItems.filter((item, _, arr) => {
    const desc = String(item?.description || '').trim();
    const amt = Number(item?.amount);
    if (!desc || !Number.isFinite(amt) || amt <= 0) return false;
    if (arr.length > 1 && SUMMARY_LINE_REGEX.test(desc)) return false;
    return true;
  });

  const items = filteredRawItems.map(item => {
    const rawType = String(item.type || '').trim().toLowerCase();
    const txType = (rawType === 'income' || rawType === 'thu') ? 'income' : 'expense';
    const cleanDesc = String(item.description || '').trim().slice(0, 200);
    const amount = roundMoneyForCurrency(item.amount, currency);
    const resolvedCat = resolveCategory({
      rawCategory: item.category,
      description: cleanDesc,
      merchant,
      type: txType,
      userCategories,
      userId
    });
    const confNum = Number(item.confidence);
    return {
      type: txType,
      description: cleanDesc,
      amount,
      categoryId: resolvedCat.id,
      category: resolvedCat.name,
      confidence: Number.isFinite(confNum) ? Math.min(1, Math.max(0, Math.round(confNum * 100) / 100)) : 0.85
    };
  }).filter(it => it.amount > 0);

  const isReceipt = source.isReceipt !== false || items.length > 0;
  const itemsSum = roundMoneyForCurrency(
    items.reduce((sum, item) => sum + item.amount, 0),
    currency
  );
  const computedTotal = roundMoneyForCurrency(Math.max(0, itemsSum + taxAmount - discountAmount), currency);
  const discrepancy = receiptTotal > 0
    ? (currency === 'VND' ? Math.round(computedTotal - receiptTotal) : Math.round((computedTotal - receiptTotal) * 100) / 100)
    : 0;
  const tolerance = currency === 'VND' ? 100 : 0.05;

  return {
    isReceipt,
    merchant,
    date,
    dateFallback: !dateValid,
    currency,
    taxAmount,
    discountAmount,
    receiptTotal,
    items,
    reconciliation: {
      itemsSum,
      taxAmount,
      discountAmount,
      computedTotal,
      receiptTotal,
      discrepancy,
      hasDiscrepancy: receiptTotal > 0 && Math.abs(discrepancy) > tolerance
    }
  };
}

function buildScannerPrompt(userCategories, defaultDate) {
  const expenseNames = userCategories.filter(c => c.type === 'expense').map(c => c.name);
  const incomeNames = userCategories.filter(c => c.type === 'income').map(c => c.name);

  const systemInstruction = [
    'Bạn là công cụ OCR tài chính chuẩn xác của ứng dụng FiNote.',
    'Nhiệm vụ: đọc ảnh hóa đơn / biên lai / phiếu thanh toán và bóc tách chính xác từng mặt hàng thành JSON.',
    'Quy tắc bắt buộc:',
    '1. Nếu ảnh KHÔNG phải hóa đơn / biên lai / chứng từ giao dịch, đặt isReceipt=false và items=[].',
    '2. Đọc đúng số tiền VND (lưu ý dấu chấm "." hoặc phẩy "," ngăn cách hàng nghìn ở Việt Nam, ví dụ 100.000 = 100000, 45,000đ = 45000). Chỉ giữ phần thập phân nếu là USD/EUR (ví dụ 12.50).',
    '3. TUYỆT ĐỐI KHÔNG đưa các dòng "Tổng cộng / Total / Tạm tính / Subtotal / Tiền khách đưa / Tiền thừa / Tiền thối / Change" vào mảng items.',
    '4. Nếu hóa đơn có nhiều món giống nhau trong cùng dòng (vd: 2 x Gà rán 100.000), ghi description="2 Gà rán" và amount=100000 (thành tiền dòng đó).',
    '5. Với VAT/phí phục vụ/giảm giá ghi riêng ở cuối hóa đơn (chưa cộng vào đơn giá từng món), đưa vào taxAmount và discountAmount; nếu giá món đã gồm VAT thì đặt taxAmount=0.',
    '6. Chọn category khớp chính xác nhất với danh sách danh mục hợp lệ của người dùng.',
    '7. Định dạng ngày YYYY-MM-DD (nếu hóa đơn ghi DD/MM/YYYY hãy chuyển sang YYYY-MM-DD; nếu không rõ ngày thì trả chuỗi rỗng "").'
  ].join('\n');

  const prompt = [
    `Ngày tham chiếu hiện tại: ${defaultDate}.`,
    `Danh mục Khoản chi (expense) hợp lệ: ${expenseNames.join(', ') || 'Khác'}.`,
    `Danh mục Khoản thu (income) hợp lệ: ${incomeNames.join(', ') || 'Thu nhập khác'}.`,
    'Hãy trích xuất thông tin hóa đơn trong ảnh theo đúng JSON schema.'
  ].join('\n');

  return { systemInstruction, prompt };
}

async function scanReceiptImage(userId, payload = {}, deps = {}) {
  const parsedImg = parseImageInput(payload.imageBase64, payload.mimeType);
  if (parsedImg.error) {
    return { ok: false, status: 400, error: parsedImg.error, fallbackMode: false };
  }

  const userCategories = dbHelper.getCategories(userId);
  const defaultDate = isValidCalendarDateStr(payload.defaultDate) ? payload.defaultDate : getLocalTodayStr();
  const { systemInstruction, prompt } = buildScannerPrompt(userCategories, defaultDate);

  const generateFn = deps.generateMultimodalJson || aiProvider.generateMultimodalJson;
  const llmRes = await generateFn({
    systemInstruction,
    prompt,
    imageBase64: parsedImg.base64,
    mimeType: parsedImg.mimeType,
    responseSchema: RECEIPT_RESPONSE_SCHEMA,
    timeoutMs: 18000,
    maxOutputTokens: 2048,
    temperature: 0.1
  });

  if (!llmRes.ok) {
    const isUnconfigured = llmRes.reason === 'API key not configured';
    return {
      ok: false,
      status: llmRes.status || 502,
      fallbackMode: true,
      reason: llmRes.reason,
      error: isUnconfigured
        ? 'Chưa cấu hình GEMINI_API_KEY trên máy chủ để đọc ảnh tự động. Bạn vẫn có thể tự thêm giao dịch trực tiếp bên dưới.'
        : 'Không thể phân tích ảnh hóa đơn lúc này (AI quá tải hoặc kết nối gián đoạn). Vui lòng thử lại hoặc nhập thủ công.'
    };
  }

  const normalized = normalizeScannedReceipt(llmRes.data, {
    userId,
    userCategories,
    defaultDate
  });

  return {
    ok: true,
    status: 200,
    provider: llmRes.provider || 'gemini',
    model: llmRes.model || 'gemini-2.5-flash',
    ...normalized
  };
}

module.exports = {
  parseImageInput,
  normalizeScannedReceipt,
  scanReceiptImage,
  RECEIPT_RESPONSE_SCHEMA
};
