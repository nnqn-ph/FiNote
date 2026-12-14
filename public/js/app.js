// FiNote Frontend Application Logic

function getCurrentMonthStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function getTodayDateStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

const state = {
  currentUser: null,
  activeView: 'dashboard', // 'dashboard' | 'transactions' | 'reports' | 'profile'
  currentMonth: getCurrentMonthStr(),
  fromDate: '',
  toDate: '',
  currentCategoryFilter: 'all',
  currentTypeFilter: 'all', // 'all' | 'expense' | 'income'
  currentSort: 'date_desc', // 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc'
  searchQuery: '',
  loadedTransactions: [],
  txTotalCount: 0,
  txHasMore: false,
  txPageSize: 20,
  categories: [],
  catFilter: 'all',
  selectedCatIcon: 'cart',
  selectedCatColor: '#3b82f6',
  deleteCatTargetId: null,
  dashboardChart: null,
  reportsChart: null,
  deleteTargetId: null,
  editTargetId: null,
  pendingAvatarDataUrl: undefined, // undefined = unchanged, null = remove, string = new base64
  submittingLocks: new Set(),
  sidebarCollapsed: false,
  prefSyncTimer: null
};

const EXCHANGE_RATES = {
  VND: 1,
  USD: 25000,
  EUR: 27000
};

function getCurrency() {
  return (state.currentUser && state.currentUser.currency) ? state.currentUser.currency : 'VND';
}

function formatMoney(amountVnd, overrideCurrency = null) {
  if (amountVnd === undefined || amountVnd === null || isNaN(amountVnd)) {
    const curr = overrideCurrency || getCurrency();
    return curr === 'USD' ? '$0' : (curr === 'EUR' ? '€0' : '0đ');
  }

  const curr = overrideCurrency || getCurrency();
  const rate = EXCHANGE_RATES[curr] || 1;
  const converted = amountVnd / rate;

  if (curr === 'USD') {
    const formatted = converted.toLocaleString('en-US', {
      minimumFractionDigits: (Math.abs(converted % 1) > 0.001 ? 2 : 0),
      maximumFractionDigits: 2
    });
    return '$' + formatted;
  }
  if (curr === 'EUR') {
    const formatted = converted.toLocaleString('de-DE', {
      minimumFractionDigits: (Math.abs(converted % 1) > 0.001 ? 2 : 0),
      maximumFractionDigits: 2
    });
    return '€' + formatted;
  }
  const rounded = Math.round(converted);
  return rounded.toLocaleString('vi-VN') + 'đ';
}

function formatAxisTick(valueInDisplayCurrency) {
  const curr = getCurrency();
  if (curr === 'USD') return '$' + Number(valueInDisplayCurrency).toLocaleString('en-US');
  if (curr === 'EUR') return '€' + Number(valueInDisplayCurrency).toLocaleString('de-DE');
  const v = Number(valueInDisplayCurrency);
  if (Math.abs(v) >= 1_000_000) {
    const millions = Math.round((v / 1_000_000) * 10) / 10;
    return `${millions.toLocaleString('vi-VN')} tr`;
  }
  return Math.round(v).toLocaleString('vi-VN') + 'đ';
}

function updateModalCurrencyLabel() {
  const curr = getCurrency();
  const label = document.getElementById('txModalAmountLabel');
  const input = document.getElementById('txModalAmount');
  if (label) {
    const suffix = '<span aria-hidden="true">*</span>';
    if (curr === 'USD') {
      label.innerHTML = `Số tiền (USD - $) ${suffix}`;
      if (input) input.placeholder = 'Ví dụ: 10 hoặc 25.5';
    } else if (curr === 'EUR') {
      label.innerHTML = `Số tiền (EUR - €) ${suffix}`;
      if (input) input.placeholder = 'Ví dụ: 10 hoặc 20';
    } else {
      label.innerHTML = `Số tiền (VNĐ) ${suffix}`;
      if (input) input.placeholder = 'Ví dụ: 125000';
    }
  }
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateDisplay(dateStr) {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return dateStr;
}

function formatMonthLabel(monthStr) {
  if (!monthStr || !monthStr.includes('-')) return monthStr;
  const [y, m] = monthStr.split('-');
  return `Tháng ${parseInt(m, 10)}/${y}`;
}

const ICON_IMG_MAP = {
  cutlery: { img: 'icons FiNote/cutlery.png', emoji: '🍽️' },
  vehicles: { img: 'icons FiNote/vehicles.png', emoji: '🚗' },
  car: { img: 'icons FiNote/vehicles.png', emoji: '🚗' },
  cart: { img: 'icons FiNote/cart.png', emoji: '🛒' },
  wage: { img: 'icons FiNote/wage.png', emoji: '💰' },
  wallet: { img: 'icons FiNote/wallet.png', emoji: '💰' },
  building: { img: 'icons FiNote/building.png', emoji: '🏠' },
  home: { img: 'icons FiNote/building.png', emoji: '🏠' },
  'growth-graph': { img: 'icons FiNote/growth-graph.png', emoji: '📈' },
  chart: { img: 'icons FiNote/growth-graph.png', emoji: '📈' },
  gift: { img: 'icons FiNote/wage.png', emoji: '🎁' },
  film: { emoji: '🎮' },
  receipt: { emoji: '📄' },
  tag: { emoji: '🏷️' }
};

const COLOR_MAP = {
  '#f97316': 'orange',
  '#eab308': 'yellow',
  '#3b82f6': 'blue',
  '#8b5cf6': 'purple',
  '#10b981': 'green',
  '#ec4899': 'pink',
  '#64748b': 'slate',
  '#06b6d4': 'blue',
  '#94a3b8': 'slate',
  '#ef4444': 'pink'
};

function getCategoryMeta(catName) {
  if (state.categories && state.categories.length > 0) {
    const found = state.categories.find(c => c.name.toLowerCase() === (catName || '').toLowerCase());
    if (found) {
      let iconHtml = '';
      let emoji = '🏷️';
      if (ICON_IMG_MAP[found.icon]) {
        if (ICON_IMG_MAP[found.icon].img) {
          iconHtml = `<img src="${ICON_IMG_MAP[found.icon].img}" alt="" style="width: 20px; height: 20px; object-fit: contain;">`;
        } else {
          iconHtml = `<span style="font-size: 18px; line-height: 1;">${ICON_IMG_MAP[found.icon].emoji}</span>`;
        }
        emoji = ICON_IMG_MAP[found.icon].emoji;
      } else if (found.icon) {
        emoji = found.icon;
        iconHtml = `<span style="font-size: 18px; line-height: 1;">${escapeHtml(found.icon)}</span>`;
      } else {
        iconHtml = '<img src="icons FiNote/cart.png" alt="" style="width: 20px; height: 20px; object-fit: contain;">';
      }

      const colorClass = COLOR_MAP[found.color] || 'blue';
      const avatarStyle = (!COLOR_MAP[found.color] && found.color)
        ? `background-color: ${found.color}25; color: ${found.color};`
        : '';

      return {
        icon: iconHtml,
        emoji,
        colorClass,
        avatarStyle,
        colorHex: found.color,
        type: found.type
      };
    }
  }

  return {
    icon: '<img src="icons FiNote/cart.png" alt="" style="width: 20px; height: 20px; object-fit: contain;">',
    emoji: '🏷️',
    colorClass: 'slate',
    type: 'expense'
  };
}

// Toast Notification
function showToast(message, isError = false) {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = 'toast-custom';
  if (isError) {
    toast.style.background = '#dc2626';
  }
  toast.innerHTML = `<span aria-hidden="true">${isError ? '⚠️' : '✓'}</span> <span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 260);
  }, 3200);
}

// Form Validation Helpers
function setFieldError(inputEl, errorId, message) {
  const errEl = document.getElementById(errorId);
  if (errEl) errEl.textContent = message || '';
  if (inputEl) {
    if (message) {
      inputEl.classList.add('is-invalid');
      inputEl.setAttribute('aria-invalid', 'true');
    } else {
      inputEl.classList.remove('is-invalid');
      inputEl.removeAttribute('aria-invalid');
    }
  }
}

function clearFormErrors(formEl) {
  if (!formEl) return;
  formEl.querySelectorAll('.field-error').forEach(el => { el.textContent = ''; });
  formEl.querySelectorAll('.is-invalid').forEach(el => {
    el.classList.remove('is-invalid');
    el.removeAttribute('aria-invalid');
  });
}

function attachClearErrorOnInput(formEl) {
  if (!formEl) return;
  formEl.querySelectorAll('input, select, textarea').forEach(ctrl => {
    const clear = () => {
      ctrl.classList.remove('is-invalid');
      ctrl.removeAttribute('aria-invalid');
      const errId = ctrl.getAttribute('aria-describedby');
      if (errId) {
        const errEl = document.getElementById(errId);
        if (errEl) errEl.textContent = '';
      }
    };
    ctrl.addEventListener('input', clear);
    ctrl.addEventListener('change', clear);
  });
}

function isValidEmailFormat(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || '').trim());
}

function isValidCalendarDate(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

// Dialog helpers with Safari closedby fallback
function openDialog(id) {
  const dlg = document.getElementById(id);
  if (dlg && !dlg.open) {
    dlg.showModal();
  }
}

function closeDialog(id) {
  const dlg = document.getElementById(id);
  if (dlg && dlg.open) {
    dlg.close();
  }
}

function initDialogFallbacks() {
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    document.querySelectorAll('dialog[closedby="any"]').forEach(dialog => {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => { pressedOutside = isOutside(e, dialog); });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e, dialog)) dialog.close();
      });
    });
  }

  document.querySelectorAll('[data-close-dialog]').forEach(btn => {
    btn.addEventListener('click', () => {
      closeDialog(btn.dataset.closeDialog);
    });
  });
}

// API Base & Request Helper (JWT Bearer persisted across browser reopen, cleared on Logout)
const API_BASE = (window.location.protocol === 'file:') ? 'http://localhost:3000' : '';

function getAuthToken() {
  return localStorage.getItem('finote_token') || sessionStorage.getItem('finote_token');
}

function setAuthSession(token, user) {
  if (token) {
    localStorage.setItem('finote_token', token);
    sessionStorage.setItem('finote_token', token);
  }
  state.currentUser = user;
}

function clearAuthSession() {
  localStorage.removeItem('finote_token');
  sessionStorage.removeItem('finote_token');
  sessionStorage.removeItem('finote_user_id');
  localStorage.removeItem('finote_user_id');
  state.currentUser = null;
  state.activeView = 'dashboard';
  state.loadedTransactions = [];
  state.txTotalCount = 0;
  state.txHasMore = false;
  state.categories = [];
  state.lastActiveGoalsPreview = [];
  state.currentMonth = getCurrentMonthStr();
  state.fromDate = '';
  state.toDate = '';
  state.currentCategoryFilter = 'all';
  state.currentTypeFilter = 'all';
  state.currentSort = 'date_desc';
  state.searchQuery = '';
  state.editTargetId = null;
  state.deleteTargetId = null;
  state.lastAiSuggestion = null;
  clearTimeout(state.prefSyncTimer);
  if (state.dashboardChart) { try { state.dashboardChart.destroy(); } catch {} state.dashboardChart = null; }
  if (state.reportsChart) { try { state.reportsChart.destroy(); } catch {} state.reportsChart = null; }
  const bellDot = document.getElementById('bellBadgeDot');
  if (bellDot) { bellDot.textContent = ''; bellDot.hidden = true; bellDot.style.display = 'none'; }
  const notifList = document.getElementById('headerNotificationList');
  if (notifList) notifList.innerHTML = '';
  if (window.Stage2 && typeof window.Stage2.resetSessionState === 'function') {
    window.Stage2.resetSessionState();
  }
  if (window.Stage3AI && typeof window.Stage3AI.resetSessionState === 'function') {
    window.Stage3AI.resetSessionState();
  }
}

let pendingActionConfirmFn = null;
function confirmAction({ title = 'Xác nhận thao tác?', message = '', confirmLabel = 'Xác nhận', onConfirm }) {
  const titleEl = document.getElementById('actionConfirmTitle');
  const textEl = document.getElementById('actionConfirmText');
  const okBtn = document.getElementById('btnOkActionConfirm');
  if (titleEl) titleEl.textContent = title;
  if (textEl) textEl.textContent = message;
  if (okBtn) okBtn.textContent = confirmLabel;
  pendingActionConfirmFn = typeof onConfirm === 'function' ? onConfirm : null;
  openDialog('actionConfirmModal');
}

async function apiRequest(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = getAuthToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  if (!(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  const fullUrl = url.startsWith('http') ? url : (API_BASE + url);
  try {
    const res = await fetch(fullUrl, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && !url.includes('/api/auth/login') && !url.includes('/api/auth/register')) {
        clearAuthSession();
        showAuthScreen();
      }
      throw new Error(data.error || 'Có lỗi xảy ra từ máy chủ.');
    }
    return data;
  } catch (err) {
    if (err.message === 'Failed to fetch' || err.name === 'TypeError') {
      throw new Error('Không thể kết nối máy chủ. Hãy đảm bảo server đang chạy tại http://localhost:3000');
    }
    throw err;
  }
}

async function runLocked(lockKey, btnEl, asyncFn, loadingLabel = 'Đang xử lý...') {
  if (state.submittingLocks.has(lockKey)) return;
  state.submittingLocks.add(lockKey);
  const originalText = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = loadingLabel;
  }
  try {
    return await asyncFn();
  } finally {
    state.submittingLocks.delete(lockKey);
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = originalText;
    }
  }
}

// ================= USER PREFERENCES, THEME & SIDEBAR =================
function saveUserPreferences(patch = {}) {
  if (!patch || typeof patch !== 'object') return;
  if (patch.theme === 'light' || patch.theme === 'dark') {
    localStorage.setItem('finote_theme', patch.theme);
  }
  if (typeof patch.sidebarCollapsed === 'boolean') {
    localStorage.setItem('finote_sidebar_collapsed', patch.sidebarCollapsed ? 'true' : 'false');
  }
  if (!state.currentUser || !getAuthToken()) return;

  state.currentUser.preferences = {
    ...(state.currentUser.preferences || {}),
    ...patch
  };

  clearTimeout(state.prefSyncTimer);
  const payloadToSave = { ...state.currentUser.preferences };
  state.prefSyncTimer = setTimeout(() => {
    if (!getAuthToken()) return;
    apiRequest('/api/user/preferences', {
      method: 'PUT',
      body: JSON.stringify(payloadToSave)
    }).catch(() => {});
  }, 220);
}

function applyUserPreferences(prefs = {}) {
  if (!prefs || typeof prefs !== 'object') return;
  if (prefs.theme === 'light' || prefs.theme === 'dark') {
    applyTheme(prefs.theme, false, false);
  }
  if (typeof prefs.sidebarCollapsed === 'boolean') {
    setSidebarCollapsed(prefs.sidebarCollapsed, false);
  }
  if (typeof prefs.lastMonth === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(prefs.lastMonth)) {
    state.currentMonth = prefs.lastMonth;
  }
  if (prefs.txFilters && typeof prefs.txFilters === 'object') {
    const f = prefs.txFilters;
    state.currentTypeFilter = ['all', 'expense', 'income'].includes(f.type) ? f.type : 'all';
    state.currentCategoryFilter = typeof f.category === 'string' ? f.category : 'all';
    state.currentSort = ['date_desc', 'date_asc', 'amount_desc', 'amount_asc'].includes(f.sort) ? f.sort : 'date_desc';
    state.searchQuery = typeof f.search === 'string' ? f.search : '';

    const typeSel = document.getElementById('txTypeFilterSelect');
    const catSel = document.getElementById('txCategoryFilter');
    const sortSel = document.getElementById('txSortSelect');
    const searchInput = document.getElementById('txSearchInput');
    if (typeSel) typeSel.value = state.currentTypeFilter;
    if (catSel) catSel.value = state.currentCategoryFilter;
    if (sortSel) sortSel.value = state.currentSort;
    if (searchInput) searchInput.value = state.searchQuery;
  }
  if (prefs.aiConversationId && window.Stage3AI && typeof window.Stage3AI.setActiveConversationId === 'function') {
    window.Stage3AI.setActiveConversationId(prefs.aiConversationId);
  }
}

function initTheme() {
  const saved = localStorage.getItem('finote_theme') || 'light';
  applyTheme(saved, false, false);
}

function applyTheme(theme, notify = true, persist = true) {
  const isDark = theme === 'dark';
  document.body.classList.toggle('dark-mode', isDark);
  localStorage.setItem('finote_theme', theme);

  const cardLight = document.getElementById('themeOptionLight');
  const cardDark = document.getElementById('themeOptionDark');
  if (cardLight && cardDark) {
    cardDark.classList.toggle('active', isDark);
    cardLight.classList.toggle('active', !isDark);
  }

  const btnHeaderTheme = document.getElementById('btnHeaderThemeToggle');
  if (btnHeaderTheme) {
    btnHeaderTheme.textContent = isDark ? '☀️' : '🌙';
    btnHeaderTheme.title = isDark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối';
  }

  if (state.dashboardChart) updateChartTheme(state.dashboardChart, isDark);
  if (state.reportsChart) updateChartTheme(state.reportsChart, isDark);
  if (window.Stage3AI && typeof window.Stage3AI.onThemeChange === 'function') {
    window.Stage3AI.onThemeChange(isDark);
  }

  if (persist) {
    saveUserPreferences({ theme });
  }
  if (notify) {
    showToast(`Đã chuyển sang ${isDark ? 'Giao diện tối (Dark Mode)' : 'Giao diện sáng (Light Mode)'}`);
  }
}

function updateChartTheme(chart, isDark) {
  if (!chart || !chart.options) return;
  const gridColor = isDark ? '#334155' : '#e2e8f0';
  const tickColor = isDark ? '#94a3b8' : '#64748b';
  if (chart.options.scales?.y) {
    chart.options.scales.y.grid.color = gridColor;
    chart.options.scales.y.ticks.color = tickColor;
  }
  if (chart.options.scales?.x) {
    chart.options.scales.x.ticks.color = tickColor;
  }
  if (chart.options.plugins?.legend?.labels) {
    chart.options.plugins.legend.labels.color = tickColor;
  }
  chart.update();
}

// Sidebar Collapse & Mobile Drawer Controller (modern-web-guidance: navigation-drawer)
const mobileDrawerMq = window.matchMedia('(max-width: 767px)');

function setSidebarCollapsed(collapsed, persist = true) {
  state.sidebarCollapsed = Boolean(collapsed);
  const sidebar = document.getElementById('appSidebarDrawer');
  const toggleBtn = document.getElementById('btnSidebarToggle');
  if (sidebar) {
    sidebar.classList.toggle('collapsed', state.sidebarCollapsed);
    sidebar.classList.toggle('expanded', !state.sidebarCollapsed);
  }
  if (toggleBtn) {
    toggleBtn.setAttribute('aria-expanded', state.sidebarCollapsed ? 'false' : 'true');
    toggleBtn.title = state.sidebarCollapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên';
    toggleBtn.setAttribute('aria-label', toggleBtn.title);
    const chevron = toggleBtn.querySelector('.sidebar-toggle-chevron');
    if (chevron) chevron.textContent = state.sidebarCollapsed ? '▶' : '◀';
  }
  localStorage.setItem('finote_sidebar_collapsed', state.sidebarCollapsed ? 'true' : 'false');
  if (persist) {
    saveUserPreferences({ sidebarCollapsed: state.sidebarCollapsed });
  }
}

function syncSidebarDrawerMode() {
  const sidebar = document.getElementById('appSidebarDrawer');
  const openBtn = document.getElementById('btnMobileDrawerOpen');
  if (!sidebar) return;

  if (mobileDrawerMq.matches) {
    sidebar.setAttribute('popover', 'manual');
    sidebar.setAttribute('role', 'dialog');
    sidebar.classList.remove('collapsed');
    sidebar.classList.add('expanded');
  } else {
    closeMobileDrawer({ restoreFocus: false });
    sidebar.removeAttribute('popover');
    sidebar.removeAttribute('role');
    sidebar.removeAttribute('aria-modal');
    setSidebarCollapsed(state.sidebarCollapsed, false);
    if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
  }
}

function openMobileDrawer() {
  const sidebar = document.getElementById('appSidebarDrawer');
  const openBtn = document.getElementById('btnMobileDrawerOpen');
  const closeBtn = document.getElementById('btnMobileDrawerClose');
  const mainEl = document.querySelector('.app-main');
  const headerEl = document.querySelector('.app-header');
  if (!sidebar || !mobileDrawerMq.matches) return;

  if (typeof sidebar.showPopover === 'function' && sidebar.hasAttribute('popover')) {
    try { sidebar.showPopover(); } catch { sidebar.classList.add('drawer-open'); }
  } else {
    sidebar.classList.add('drawer-open');
  }
  sidebar.setAttribute('aria-modal', 'true');
  if (mainEl) mainEl.inert = true;
  if (headerEl) headerEl.inert = true;
  if (openBtn) openBtn.setAttribute('aria-expanded', 'true');
  if (closeBtn) closeBtn.focus({ preventScroll: true });
}

function closeMobileDrawer({ restoreFocus = true } = {}) {
  const sidebar = document.getElementById('appSidebarDrawer');
  const openBtn = document.getElementById('btnMobileDrawerOpen');
  const mainEl = document.querySelector('.app-main');
  const headerEl = document.querySelector('.app-header');
  if (!sidebar) return;

  const wasOpen = sidebar.hasAttribute('aria-modal') || sidebar.classList.contains('drawer-open');
  if (typeof sidebar.hidePopover === 'function' && sidebar.hasAttribute('popover')) {
    try {
      if (sidebar.matches(':popover-open')) sidebar.hidePopover();
    } catch { /* ignore */ }
  }
  sidebar.classList.remove('drawer-open');
  sidebar.removeAttribute('aria-modal');
  if (mainEl) mainEl.inert = false;
  if (headerEl) headerEl.inert = false;
  if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
  if (restoreFocus && wasOpen && openBtn && mobileDrawerMq.matches) {
    openBtn.focus();
  }
}

function initSidebar() {
  const savedCollapsed = localStorage.getItem('finote_sidebar_collapsed') === 'true';
  setSidebarCollapsed(savedCollapsed, false);
  syncSidebarDrawerMode();
  if (typeof mobileDrawerMq.addEventListener === 'function') {
    mobileDrawerMq.addEventListener('change', syncSidebarDrawerMode);
  }
}

// ================= INITIALIZATION =================
document.addEventListener('DOMContentLoaded', async () => {
  initTheme();
  initDialogFallbacks();
  initSidebar();
  setupEventListeners();
  initCatPickers();
  if (window.Stage2 && typeof window.Stage2.init === 'function') {
    window.Stage2.init();
  }
  if (window.Stage3AI && typeof window.Stage3AI.init === 'function') {
    window.Stage3AI.init();
  }

  const token = getAuthToken();
  if (token) {
    try {
      const data = await apiRequest('/api/auth/me');
      state.currentUser = data.user;
      applyUserPreferences(data.user.preferences || {});
      updateUserBadge();
      await loadCategories();
      if (state.currentUser?.preferences?.txFilters) {
        const catSel = document.getElementById('txCategoryFilter');
        if (catSel) catSel.value = state.currentCategoryFilter || 'all';
      }
      showAppScreen();
      const restoredView = data.user?.preferences?.lastView || 'dashboard';
      switchView(restoredView, false);
      return;
    } catch {
      clearAuthSession();
    }
  }

  showAuthScreen();
});

function showAuthScreen() {
  document.getElementById('authScreen').style.display = 'flex';
  document.getElementById('appScreen').style.display = 'none';
}

function showAppScreen() {
  document.getElementById('authScreen').style.display = 'none';
  document.getElementById('appScreen').style.display = 'flex';
}

function switchView(viewName, persist = true) {
  state.activeView = viewName;
  closeMobileDrawer({ restoreFocus: true });

  document.querySelectorAll('.sidebar-nav-btn').forEach(btn => {
    const isActive = btn.dataset.view === viewName;
    btn.classList.toggle('active', isActive);
    if (isActive) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  });

  ['viewDashboard', 'viewTransactions', 'viewProfile', 'viewReports', 'viewBudgets', 'viewGoals', 'viewRecurring', 'viewAiInsights', 'viewAiAssistant']
    .forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });

  if (viewName === 'dashboard') {
    document.getElementById('viewDashboard').style.display = 'block';
    renderDashboard();
  } else if (viewName === 'transactions') {
    document.getElementById('viewTransactions').style.display = 'block';
    renderTransactions(true);
  } else if (viewName === 'budgets') {
    document.getElementById('viewBudgets').style.display = 'block';
    if (window.Stage2) window.Stage2.renderBudgets();
  } else if (viewName === 'goals') {
    document.getElementById('viewGoals').style.display = 'block';
    if (window.Stage2) window.Stage2.renderGoals();
  } else if (viewName === 'recurring') {
    document.getElementById('viewRecurring').style.display = 'block';
    if (window.Stage2) window.Stage2.renderRecurring();
  } else if (viewName === 'ai-insights') {
    document.getElementById('viewAiInsights').style.display = 'block';
    if (window.Stage3AI) window.Stage3AI.renderInsightsView();
  } else if (viewName === 'ai-assistant') {
    document.getElementById('viewAiAssistant').style.display = 'block';
    if (window.Stage3AI) window.Stage3AI.renderAssistantView();
  } else if (viewName === 'profile') {
    document.getElementById('viewProfile').style.display = 'block';
    renderProfile();
  } else if (viewName === 'reports') {
    document.getElementById('viewReports').style.display = 'block';
    renderReports();
  }

  if (window.Stage3AI && typeof window.Stage3AI.onViewChange === 'function') {
    window.Stage3AI.onViewChange(viewName);
  }
  if (persist) {
    saveUserPreferences({ lastView: viewName });
  }
}

function renderAvatarInto(el, user) {
  if (!el) return;
  if (user && user.avatar) {
    el.innerHTML = `<img src="${escapeHtml(user.avatar)}" alt="Ảnh đại diện">`;
  } else {
    const initial = (user && user.name) ? user.name.trim().charAt(0).toUpperCase() : 'U';
    el.textContent = initial;
  }
}

function updateUserBadge() {
  if (!state.currentUser) return;
  document.querySelectorAll('.user-name-text').forEach(el => {
    el.textContent = state.currentUser.name || 'User';
  });
  renderAvatarInto(document.getElementById('headerUserAvatar'), state.currentUser);
}

// ================= CATEGORIES LOADING & FILTER SYNC =================
async function loadCategories() {
  try {
    const data = await apiRequest('/api/categories');
    state.categories = data.categories || [];
    populateTransactionCategoryFilter();
    const txCatSel = document.getElementById('txModalCategory');
    populateCategoryDropdown(txCatSel ? txCatSel.value : null, modalActiveType);
  } catch (err) {
    console.error('Error loading categories:', err);
  }
}

function populateTransactionCategoryFilter() {
  const filterSelect = document.getElementById('txCategoryFilter');
  if (!filterSelect) return;
  const prev = state.currentCategoryFilter || 'all';
  filterSelect.innerHTML = '<option value="all">Danh mục: Tất cả</option>';
  let matchedPrev = prev === 'all';
  state.categories.forEach(cat => {
    const opt = document.createElement('option');
    opt.value = cat.name;
    const meta = getCategoryMeta(cat.name);
    opt.textContent = `${meta.emoji} ${cat.name} (${cat.type === 'income' ? 'Thu' : 'Chi'})`;
    if (cat.name.toLowerCase() === prev.toLowerCase()) {
      opt.selected = true;
      matchedPrev = true;
    }
    filterSelect.appendChild(opt);
  });
  if (!matchedPrev) {
    state.currentCategoryFilter = 'all';
    filterSelect.value = 'all';
  }
}

function populateCategoryDropdown(selectedCat = null, filterType = modalActiveType) {
  const select = document.getElementById('txModalCategory');
  if (!select) return;
  select.innerHTML = '';

  const matchingCats = state.categories.filter(c => !filterType || c.type === filterType);
  const listToUse = matchingCats.length > 0 ? matchingCats : state.categories;

  listToUse.forEach(cat => {
    const opt = document.createElement('option');
    opt.value = cat.name;
    const meta = getCategoryMeta(cat.name);
    opt.textContent = `${meta.emoji}  ${cat.name}`;
    if (selectedCat && selectedCat.toLowerCase() === cat.name.toLowerCase()) {
      opt.selected = true;
    }
    select.appendChild(opt);
  });
}

// ================= RENDER DASHBOARD =================
async function renderDashboard() {
  const monthLabel = formatMonthLabel(state.currentMonth);
  const dashMonthEl = document.getElementById('dashMonthDisplay');
  if (dashMonthEl) dashMonthEl.textContent = monthLabel;

  document.getElementById('kpiIncomeLabel').textContent = `Tổng thu ${monthLabel.toLowerCase()}`;
  document.getElementById('kpiExpenseLabel').textContent = `Tổng chi ${monthLabel.toLowerCase()}`;
  document.getElementById('kpiIncomeMonthHint').textContent = `Tính trong ${monthLabel}`;

  const cashflowList = document.getElementById('dashboardRecentCashflow');
  cashflowList.innerHTML = '<p class="loading-text">Đang tải dòng tiền...</p>';

  try {
    const data = await apiRequest(`/api/dashboard/summary?month=${encodeURIComponent(state.currentMonth)}`);

    document.getElementById('kpiCurrentBalance').textContent = formatMoney(data.currentBalance);
    const availEl = document.getElementById('kpiAvailableBalance');
    const goalHintEl = document.getElementById('kpiGoalSavedHint');
    if (availEl) availEl.textContent = formatMoney(data.availableBalance ?? data.currentBalance);
    if (goalHintEl) goalHintEl.textContent = formatMoney(data.totalGoalSaved ?? 0);

    document.getElementById('kpiMonthIncome').textContent = formatMoney(data.monthIncome);
    document.getElementById('kpiMonthExpense').textContent = formatMoney(data.monthExpense);

    // Budget progress bar
    const budgetWrap = document.getElementById('kpiBudgetWrap');
    const budgetBarFill = document.getElementById('kpiBudgetBarFill');
    const budgetText = document.getElementById('kpiBudgetText');
    if (data.budgetAlert && data.budgetAlert.monthlyBudget > 0) {
      budgetWrap.style.display = 'block';
      const pct = data.budgetAlert.usagePercent;
      budgetBarFill.style.width = `${Math.min(100, pct)}%`;
      budgetBarFill.className = 'kpi-budget-bar-fill' + (pct >= 100 ? ' danger' : (pct >= 80 ? ' warn' : ''));
      budgetText.textContent = `Đã dùng ${pct}% hạn mức (${formatMoney(data.budgetAlert.monthlyBudget)})`;
    } else {
      budgetWrap.style.display = 'none';
    }

    // Recent Cashflow
    cashflowList.innerHTML = '';
    if (!data.recentTransactions || data.recentTransactions.length === 0) {
      cashflowList.innerHTML = `
        <div class="empty-state-box">
          <p>Chưa có giao dịch nào. Hãy thêm giao dịch đầu tiên!</p>
        </div>`;
    } else {
      data.recentTransactions.forEach(tx => {
        const meta = getCategoryMeta(tx.category_name);
        const isExp = tx.type === 'expense';
        const sign = isExp ? '-' : '+';
        const colorClass = isExp ? 'negative' : 'positive';

        const row = document.createElement('div');
        row.className = 'cashflow-item';
        row.innerHTML = `
          <div class="cashflow-item-left">
            <div class="cat-avatar ${meta.colorClass}" style="${meta.avatarStyle || ''}">
              ${meta.icon}
            </div>
            <div class="cashflow-info">
              <span class="cashflow-name">${escapeHtml(tx.description)}</span>
              <span class="cashflow-date">${escapeHtml(tx.category_name)} • ${formatDateDisplay(tx.date)}</span>
            </div>
          </div>
          <div class="cashflow-amount ${colorClass}">
            ${sign}${formatMoney(tx.amount)}
          </div>
        `;
        cashflowList.appendChild(row);
      });
    }

    renderDashboardChart(data.chartData);
    updateHeaderNotifications(data.budgetAlert, data.activeGoalsPreview);
    if (window.Stage2 && typeof window.Stage2.renderDashboardPreviews === 'function') {
      window.Stage2.renderDashboardPreviews(data);
    }
    if (window.Stage3AI && typeof window.Stage3AI.renderDashboardAiWidgets === 'function') {
      window.Stage3AI.renderDashboardAiWidgets(state.currentMonth);
    }
  } catch (err) {
    cashflowList.innerHTML = `<p class="field-error" style="text-align:center;">${escapeHtml(err.message)}</p>`;
    showToast('Lỗi tải dữ liệu Dashboard: ' + err.message, true);
  }
}

function toHeaderBudgetAlert(source) {
  if (!source) return null;
  if (source.monthlyBudget && typeof source.monthlyBudget === 'object') {
    const mb = source.monthlyBudget;
    const limit = Number(mb.limitAmount) || 0;
    const spent = Number(mb.spentAmount) || 0;
    return {
      monthlyBudget: limit,
      monthExpense: spent,
      overBudget: limit > 0 && spent > limit,
      usagePercent: Number(mb.percent) || 0,
      alerts: Array.isArray(source.alerts) ? source.alerts : []
    };
  }
  return source;
}

async function updateHeaderNotifications(budgetAlert, activeGoalsPreview, targetMonth = null) {
  const badge = document.getElementById('bellBadgeDot');
  const listEl = document.getElementById('headerNotificationList');
  const markAllBtn = document.getElementById('btnMarkAllNotifsRead');
  if (!listEl) return;

  const notifMonth = targetMonth || state.currentMonth || getCurrentMonthStr();
  let resolvedBudget = toHeaderBudgetAlert(budgetAlert);
  if (!resolvedBudget) {
    try {
      const overview = await apiRequest(`/api/budgets?month=${encodeURIComponent(notifMonth)}`);
      resolvedBudget = toHeaderBudgetAlert(overview);
    } catch {
      resolvedBudget = null;
    }
  }

  if (Array.isArray(activeGoalsPreview)) {
    state.lastActiveGoalsPreview = activeGoalsPreview;
  }
  const resolvedGoals = Array.isArray(activeGoalsPreview)
    ? activeGoalsPreview
    : (state.lastActiveGoalsPreview || []);

  const groups = {
    budget: [],
    goals: [],
    anomalies: []
  };

  if (resolvedBudget && Array.isArray(resolvedBudget.alerts) && resolvedBudget.alerts.length > 0) {
    resolvedBudget.alerts.forEach(a => {
      const pct = Number(a.usage_percent || 0);
      const isRead = a.is_read === true || a.is_read === 1;
      groups.budget.push({
        kind: 'budget',
        id: a.id || a.budget_id || 'budget-cat',
        warn: pct >= 100,
        unread: !isRead,
        text: `${a.target_name} (${formatMonthLabel(a.month)}): đã dùng ${pct}% hạn mức (ngưỡng ${a.threshold}%).`,
        navView: 'budgets'
      });
    });
  } else if (resolvedBudget && resolvedBudget.monthlyBudget > 0) {
    if (resolvedBudget.overBudget) {
      groups.budget.push({
        kind: 'budget',
        id: 'budget-global',
        warn: true,
        unread: true,
        text: `Chi tiêu ${formatMonthLabel(notifMonth)} (${formatMoney(resolvedBudget.monthExpense)}) đã vượt hạn mức ${formatMoney(resolvedBudget.monthlyBudget)} (${resolvedBudget.usagePercent}%).`,
        navView: 'budgets'
      });
    } else if (resolvedBudget.usagePercent >= 80) {
      groups.budget.push({
        kind: 'budget',
        id: 'budget-global',
        warn: true,
        unread: true,
        text: `Chi tiêu đã đạt ${resolvedBudget.usagePercent}% hạn mức tháng (${formatMoney(resolvedBudget.monthlyBudget)}).`,
        navView: 'budgets'
      });
    } else {
      groups.budget.push({
        kind: 'budget',
        id: 'budget-global-ok',
        warn: false,
        unread: false,
        text: `Ngân sách ${formatMonthLabel(notifMonth)} đang ổn định (đã dùng ${resolvedBudget.usagePercent}% hạn mức).`,
        navView: 'budgets'
      });
    }
  }

  if (Array.isArray(resolvedGoals) && resolvedGoals.length > 0) {
    resolvedGoals.slice(0, 3).forEach(g => {
      const target = Number(g.target_amount || 0);
      const saved = Number(g.saved_amount || 0);
      const pct = g.progress_percent != null
        ? Number(g.progress_percent)
        : (target > 0 ? Math.round((saved / target) * 100) : 0);
      if (pct >= 80 && g.status === 'active') {
        groups.goals.push({
          kind: 'goal',
          id: g.id,
          warn: false,
          unread: false,
          text: `Mục tiêu "${g.name}" đạt ${pct}% (${formatMoney(saved)} / ${formatMoney(target)}).`,
          navView: 'goals'
        });
      }
    });
  }

  try {
    const anom = await apiRequest(`/api/ai/anomalies?month=${encodeURIComponent(notifMonth)}&status=unread`);
    if (anom.alerts && anom.alerts.length > 0) {
      anom.alerts.slice(0, 5).forEach(al => {
        groups.anomalies.push({
          kind: 'anomaly',
          id: al.id,
          warn: al.anomaly_type === 'value_outlier' || al.anomaly_type === 'budget_risk' || Number(al.deviation_percent) >= 50,
          unread: true,
          text: al.reason ? `${al.title}: ${al.reason}` : al.title,
          navView: 'ai-insights'
        });
      });
    }
  } catch {
    // Ignore secondary check failure
  }

  const allItems = [...groups.budget, ...groups.goals, ...groups.anomalies];
  const unreadCount = allItems.filter(i => i.unread).length;

  if (badge) {
    if (unreadCount > 0) {
      badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
      badge.hidden = false;
      badge.style.display = 'inline-flex';
    } else {
      badge.textContent = '';
      badge.hidden = true;
      badge.style.display = 'none';
    }
  }

  if (markAllBtn) {
    markAllBtn.hidden = unreadCount === 0;
    markAllBtn.style.display = unreadCount > 0 ? 'inline-block' : 'none';
  }

  if (allItems.length === 0) {
    listEl.innerHTML = `<div class="notif-empty">
      <div style="font-size:20px;margin-bottom:4px;">🔔</div>
      <div>Chưa có thông báo mới. Tình hình tài chính đang ổn định.</div>
    </div>`;
    return;
  }

  const renderGroup = (title, items) => {
    if (!items.length) return '';
    return `<div class="notif-group-heading"><span>${escapeHtml(title)}</span><span>${items.length}</span></div>` +
      items.map(it => {
        const cls = ['notif-item', it.unread ? 'unread' : 'read', it.warn ? 'warn' : ''].filter(Boolean).join(' ');
        const markBtn = it.unread
          ? (it.kind === 'anomaly'
              ? `<button type="button" class="notif-action-btn" data-notif-read-anomaly="${escapeHtml(String(it.id))}">Đã đọc</button>`
              : (it.kind === 'budget'
                  ? `<button type="button" class="notif-action-btn" data-notif-read-budget="1">Đã đọc</button>`
                  : ''))
          : '';
        return `<div class="${cls}">
          <div class="notif-item-top">
            <span>${escapeHtml(it.text)}</span>
            ${it.unread ? '<span class="notif-unread-dot" aria-label="Chưa đọc"></span>' : ''}
          </div>
          <div class="notif-item-actions">
            ${markBtn}
            <button type="button" class="notif-action-btn" data-notif-nav="${escapeHtml(it.navView)}">Xem chi tiết →</button>
          </div>
        </div>`;
      }).join('');
  };

  listEl.innerHTML =
    renderGroup('Ngân sách tháng', groups.budget) +
    renderGroup('Mục tiêu tiết kiệm', groups.goals) +
    renderGroup('Cảnh báo bất thường AI', groups.anomalies);
}

async function refreshNotificationsAfterRead() {
  const month = state.currentMonth || getCurrentMonthStr();
  if (state.activeView === 'dashboard') {
    await renderDashboard();
  } else {
    if (state.activeView === 'budgets' && window.Stage2) {
      await window.Stage2.renderBudgets();
    } else if (state.activeView === 'ai-insights' && window.Stage3AI) {
      await window.Stage3AI.renderInsightsView();
    }
    await updateHeaderNotifications(null, null, month);
  }
}

async function markAllHeaderNotificationsRead() {
  try {
    const month = state.currentMonth || getCurrentMonthStr();
    const calls = [
      apiRequest('/api/budgets/alerts/read', {
        method: 'POST',
        body: JSON.stringify({ month })
      }).catch(() => {})
    ];
    document.querySelectorAll('#headerNotificationList [data-notif-read-anomaly]').forEach(btn => {
      const id = Number(btn.dataset.notifReadAnomaly);
      if (id > 0) {
        calls.push(apiRequest(`/api/ai/anomalies/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'read' })
        }).catch(() => {}));
      }
    });
    await Promise.all(calls);
    showToast('Đã đánh dấu tất cả thông báo là đã đọc.');
    await refreshNotificationsAfterRead();
  } catch (err) {
    showToast('Lỗi cập nhật thông báo: ' + err.message, true);
  }
}

function renderDashboardChart(chartData) {
  const canvas = document.getElementById('dashOverviewChart');
  const emptyBox = document.getElementById('dashChartEmpty');
  if (!canvas) return;

  if (state.dashboardChart) {
    state.dashboardChart.destroy();
    state.dashboardChart = null;
  }

  const hasData = chartData && chartData.labels && chartData.labels.length > 0;
  if (!hasData) {
    canvas.style.display = 'none';
    if (emptyBox) emptyBox.style.display = 'block';
    return;
  }

  canvas.style.display = 'block';
  if (emptyBox) emptyBox.style.display = 'none';

  const ctx = canvas.getContext('2d');
  const isDark = document.body.classList.contains('dark-mode');
  const gridColor = isDark ? '#334155' : '#e2e8f0';
  const tickColor = isDark ? '#94a3b8' : '#64748b';
  const curr = getCurrency();
  const rate = EXCHANGE_RATES[curr] || 1;

  state.dashboardChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: chartData.labels,
      datasets: [
        {
          label: 'Khoản thu',
          data: chartData.fullIncomes.map(v => Math.round((v / rate) * 100) / 100),
          backgroundColor: '#22c55e',
          borderRadius: 6,
          maxBarThickness: 28
        },
        {
          label: 'Khoản chi',
          data: chartData.fullExpenses.map(v => Math.round((v / rate) * 100) / 100),
          backgroundColor: '#ef4444',
          borderRadius: 6,
          maxBarThickness: 28
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          display: true,
          position: 'top',
          labels: { color: tickColor, font: { size: 12, weight: '600' }, usePointStyle: true }
        },
        tooltip: {
          callbacks: {
            label: function (context) {
              const idx = context.dataIndex;
              const rawVnd = context.datasetIndex === 0
                ? chartData.fullIncomes[idx]
                : chartData.fullExpenses[idx];
              return ` ${context.dataset.label}: ${formatMoney(rawVnd)}`;
            }
          }
        }
      },
      scales: {
        y: {
          beginAtZero: true,
          grid: { color: gridColor },
          ticks: {
            color: tickColor,
            font: { size: 11 },
            callback: (value) => formatAxisTick(value)
          }
        },
        x: {
          grid: { display: false },
          ticks: { color: tickColor, font: { size: 12 } }
        }
      }
    }
  });
}

// ================= RENDER TRANSACTIONS (GROUPED + FILTERED + PAGINATED) =================
function buildTransactionsQuery(offset = 0) {
  const params = new URLSearchParams({
    type: state.currentTypeFilter,
    category: state.currentCategoryFilter,
    sort: state.currentSort,
    search: state.searchQuery,
    limit: String(state.txPageSize),
    offset: String(offset)
  });

  if (state.fromDate || state.toDate) {
    if (state.fromDate) params.set('fromDate', state.fromDate);
    if (state.toDate) params.set('toDate', state.toDate);
  } else {
    params.set('month', state.currentMonth);
  }
  return params.toString();
}

function groupClientTransactions(items) {
  const grouped = {};
  for (const tx of items) {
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

async function renderTransactions(resetPage = true) {
  const container = document.getElementById('transactionsGroupContainer');
  const loadMoreBtn = document.getElementById('btnLoadMoreTx');
  const monthWrap = document.getElementById('txMonthSelectorWrap');

  // Visual sync for month selector vs date range
  const hasRange = Boolean(state.fromDate || state.toDate);
  if (monthWrap) {
    monthWrap.style.opacity = hasRange ? '0.5' : '1';
    monthWrap.title = hasRange ? 'Đang lọc theo khoảng ngày (xóa ngày để dùng chọn tháng)' : 'Chọn tháng';
  }

  document.getElementById('currentMonthDisplay').textContent = formatMonthLabel(state.currentMonth);
  document.getElementById('txListMonthTitle').textContent = hasRange
    ? `Giao dịch (${state.fromDate ? formatDateDisplay(state.fromDate) : '...'} → ${state.toDate ? formatDateDisplay(state.toDate) : '...'})`
    : `Danh sách giao dịch ${formatMonthLabel(state.currentMonth).toLowerCase()}`;

  const reqSeq = (state.txFetchSeq = (state.txFetchSeq || 0) + 1);
  if (resetPage) {
    state.loadedTransactions = [];
    container.innerHTML = '<p class="loading-text">Đang tải danh sách giao dịch...</p>';
    if (loadMoreBtn) loadMoreBtn.style.display = 'none';
  }

  try {
    const offset = resetPage ? 0 : state.loadedTransactions.length;
    const data = await apiRequest(`/api/transactions?${buildTransactionsQuery(offset)}`);
    if (reqSeq !== state.txFetchSeq) return;

    const incoming = data.transactions || [];
    if (resetPage) {
      state.loadedTransactions = incoming;
    } else {
      const seenIds = new Set(state.loadedTransactions.map(item => item.id));
      const uniqueNext = incoming.filter(item => !seenIds.has(item.id));
      state.loadedTransactions = state.loadedTransactions.concat(uniqueNext);
    }

    state.txTotalCount = data.totalCount || 0;
    state.txHasMore = Boolean(data.hasMore);

    // Update summary header
    const summaryEl = document.getElementById('txFilterSummaryText');
    const totalsEl = document.getElementById('txFilteredTotals');
    if (summaryEl) {
      summaryEl.textContent = `Hiển thị ${state.loadedTransactions.length} / ${state.txTotalCount} giao dịch`;
    }
    if (totalsEl && data.summary) {
      const net = Number(data.summary.net ?? (data.summary.totalIncome - data.summary.totalExpense));
      const netColor = net >= 0 ? 'var(--color-green)' : 'var(--color-red)';
      totalsEl.innerHTML = `
        <span class="tx-sum-pill income">+ Thu: ${formatMoney(data.summary.totalIncome)}</span>
        <span class="tx-sum-pill expense">− Chi: ${formatMoney(data.summary.totalExpense)}</span>
        <span class="tx-sum-pill net" style="color: ${netColor};">Chênh lệch: ${net >= 0 ? '+' : ''}${formatMoney(net)}</span>
      `;
    }

    container.innerHTML = '';
    if (state.loadedTransactions.length === 0) {
      container.innerHTML = `
        <div class="empty-state-box">
          <div style="font-size: 2rem; margin-bottom: 8px;" aria-hidden="true">🧾</div>
          <p><strong>Chưa có giao dịch phù hợp</strong></p>
          <p>Không tìm thấy giao dịch nào trong khoảng lọc hiện tại. Bạn có thể đặt lại bộ lọc hoặc thêm giao dịch mới.</p>
          <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
            <button type="button" class="btn-chip-subtle" id="btnEmptyResetFilter">↺ Xóa bộ lọc</button>
            <button type="button" class="btn-add-transaction" id="btnEmptyAddTx">+ Thêm giao dịch</button>
          </div>
        </div>`;
      document.getElementById('btnEmptyResetFilter')?.addEventListener('click', resetAllTransactionFilters);
      document.getElementById('btnEmptyAddTx')?.addEventListener('click', openAddTransactionModal);
      if (loadMoreBtn) loadMoreBtn.style.display = 'none';
      return;
    }

    const grouped = groupClientTransactions(state.loadedTransactions);
    grouped.forEach((group, groupIdx) => {
      const meta = getCategoryMeta(group.categoryName);
      const isExp = group.type === 'expense';
      const groupSign = isExp ? '−' : '+';
      const groupColor = isExp ? 'var(--color-red)' : 'var(--color-green)';
      const groupTypeLabel = isExp ? 'Chi' : 'Thu';
      const captionId = `txGroupCap_${groupIdx}`;

      const block = document.createElement('div');
      block.className = 'category-group-block';

      let rowsHtml = '';
      group.items.forEach(item => {
        const itemExp = item.type === 'expense';
        const sign = itemExp ? '−' : '+';
        const amountColor = itemExp ? 'color: var(--color-red);' : 'color: var(--color-green);';
        const rowClass = itemExp ? 'tx-row-expense' : 'tx-row-income';
        const typeText = itemExp ? 'Khoản chi' : 'Khoản thu';
        const typeCls = itemExp ? 'expense' : 'income';

        rowsHtml += `
          <tr class="${rowClass}" data-id="${item.id}">
            <td class="col-cat" data-label="Danh mục">
              <div class="col-icon-name">
                <div class="cat-avatar ${meta.colorClass}" style="${meta.avatarStyle || ''} width:34px; height:34px; font-size:16px;">
                  ${meta.icon}
                </div>
                <div style="min-width:0;">
                  <span class="tx-cat-badge">${escapeHtml(item.category_name)}</span>
                  <span class="tx-type-pill ${typeCls}">${typeText}</span>
                </div>
              </div>
            </td>
            <td class="col-date" data-label="Ngày">${formatDateDisplay(item.date)}</td>
            <td class="col-desc" data-label="Mô tả" title="${escapeHtml(item.description)}">
              <strong>${escapeHtml(item.description)}</strong>
              ${item.note ? `<span class="tx-note-sub">${escapeHtml(item.note)}</span>` : ''}
            </td>
            <td class="col-amount" data-label="Số tiền" style="${amountColor}">${sign}${formatMoney(item.amount)}</td>
            <td class="col-actions">
              <button type="button" class="btn-action-icon btn-edit" data-edit-tx="${item.id}" title="Chỉnh sửa giao dịch" aria-label="Sửa giao dịch ${escapeHtml(item.description)}">
                <img src="icons FiNote/edit.png" alt="" style="width: 15px; height: 15px; object-fit: contain;">
              </button>
              <button type="button" class="btn-action-icon btn-delete" data-delete-tx="${item.id}" title="Xóa giao dịch" aria-label="Xóa giao dịch ${escapeHtml(item.description)}">
                <img src="icons FiNote/delete.png" alt="" style="width: 15px; height: 15px; object-fit: contain;">
              </button>
            </td>
          </tr>
        `;
      });

      block.innerHTML = `
        <div class="category-group-header ${isExp ? 'expense' : 'income'}">
          <span>${meta.icon} ${escapeHtml(group.categoryName)} <span class="tx-type-pill ${isExp ? 'expense' : 'income'}">${groupTypeLabel}</span> (${group.items.length})</span>
          <span style="color: ${groupColor}; font-variant-numeric: tabular-nums;">${groupSign}${formatMoney(group.totalAmount)}</span>
        </div>
        <div class="table-wrapper" tabindex="0" role="region" aria-labelledby="${captionId}">
          <table class="tx-table-custom">
            <caption id="${captionId}" class="visually-hidden">Giao dịch thuộc danh mục ${escapeHtml(group.categoryName)}</caption>
            <colgroup>
              <col style="width: 225px;">
              <col style="width: 118px;">
              <col>
              <col style="width: 165px;">
              <col style="width: 90px;">
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Danh mục & Loại</th>
                <th scope="col">Ngày</th>
                <th scope="col">Mô tả</th>
                <th scope="col" style="text-align:right;">Số tiền</th>
                <th scope="col" style="text-align:right;">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </div>
      `;
      container.appendChild(block);
    });

    if (loadMoreBtn) {
      loadMoreBtn.style.display = state.txHasMore ? 'block' : 'none';
      loadMoreBtn.textContent = `Xem thêm (${state.txTotalCount - state.loadedTransactions.length} còn lại)`;
    }
  } catch (err) {
    container.innerHTML = `<p class="field-error" style="text-align:center; padding: 24px;">${escapeHtml(err.message)}</p>`;
    showToast('Lỗi tải danh sách giao dịch: ' + err.message, true);
  }
}

function resetAllTransactionFilters() {
  state.currentMonth = getCurrentMonthStr();
  state.fromDate = '';
  state.toDate = '';
  state.currentCategoryFilter = 'all';
  state.currentTypeFilter = 'all';
  state.currentSort = 'date_desc';
  state.searchQuery = '';

  const searchInput = document.getElementById('txSearchInput');
  const catSelect = document.getElementById('txCategoryFilter');
  const typeSelect = document.getElementById('txTypeFilterSelect');
  const sortSelect = document.getElementById('txSortSelect');
  const fromInput = document.getElementById('txFromDate');
  const toInput = document.getElementById('txToDate');

  if (searchInput) searchInput.value = '';
  if (catSelect) catSelect.value = 'all';
  if (typeSelect) typeSelect.value = 'all';
  if (sortSelect) sortSelect.value = 'date_desc';
  if (fromInput) fromInput.value = '';
  if (toInput) toInput.value = '';

  saveUserPreferences({
    lastMonth: state.currentMonth,
    txFilters: { type: 'all', category: 'all', sort: 'date_desc', search: '' }
  });
  renderTransactions(true);
}

// ================= RENDER PROFILE & SETTINGS =================
async function renderProfile() {
  if (!state.currentUser) return;
  state.pendingAvatarDataUrl = undefined;

  document.getElementById('profileNameInput').value = state.currentUser.name || '';
  document.getElementById('profileEmailInput').value = state.currentUser.email || '';
  document.getElementById('profilePhoneInput').value = state.currentUser.phone || '';

  renderAvatarInto(document.getElementById('profileAvatarPreview'), state.currentUser);
  const removeBtn = document.getElementById('btnAvatarRemove');
  if (removeBtn) {
    removeBtn.style.display = state.currentUser.avatar ? 'inline-block' : 'none';
  }

  const curr = state.currentUser.currency || 'VND';
  const rate = EXCHANGE_RATES[curr] || 1;
  const rawBudget = state.currentUser.monthly_budget ?? 5000000;
  const displayBudget = (curr === 'USD' || curr === 'EUR') ? Math.round(rawBudget / rate) : rawBudget;
  document.getElementById('settingsBudgetInput').value = displayBudget;
  document.getElementById('settingsCurrencySelect').value = curr;

  const isDark = document.body.classList.contains('dark-mode');
  const cardLight = document.getElementById('themeOptionLight');
  const cardDark = document.getElementById('themeOptionDark');
  if (cardLight && cardDark) {
    cardDark.classList.toggle('active', isDark);
    cardLight.classList.toggle('active', !isDark);
  }
}

function setupSettingsTabs() {
  const tablist = document.querySelector('.settings-tabs-nav[role="tablist"]');
  if (!tablist) return;
  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));

  function selectTab(tab, moveFocus = false) {
    tabs.forEach(t => {
      const selected = t === tab;
      t.setAttribute('aria-selected', selected ? 'true' : 'false');
      t.tabIndex = selected ? 0 : -1;
      const panel = document.getElementById(t.dataset.tabTarget);
      if (panel) panel.hidden = !selected;
    });
    if (moveFocus) tab.focus();
  }

  tabs.forEach((tab, index) => {
    tab.tabIndex = tab.getAttribute('aria-selected') === 'true' ? 0 : -1;
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', (e) => {
      let nextIndex = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIndex = (index + 1) % tabs.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIndex = (index - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') nextIndex = 0;
      else if (e.key === 'End') nextIndex = tabs.length - 1;

      if (nextIndex !== null) {
        e.preventDefault();
        selectTab(tabs[nextIndex], true);
      }
    });
  });
}

// ================= RENDER REPORTS =================
async function renderReports() {
  if (window.Stage2 && typeof window.Stage2.renderReports === 'function') {
    return window.Stage2.renderReports();
  }
  const tableBody = document.getElementById('varianceTableBody');
  tableBody.innerHTML = '<tr><td colspan="4" class="loading-text">Đang tải dữ liệu thống kê...</td></tr>';

  try {
    const data = await apiRequest('/api/reports/variance');
    const stats = data.stats || [];
    tableBody.innerHTML = '';

    if (stats.length === 0) {
      tableBody.innerHTML = '<tr><td colspan="4" class="empty-state-box">Chưa có dữ liệu giao dịch để thống kê.</td></tr>';
    }

    const labels = [];
    const incomes = [];
    const expenses = [];
    const curr = getCurrency();
    const rate = EXCHANGE_RATES[curr] || 1;

    stats.forEach(item => {
      const [y, m] = item.month.split('-');
      labels.push(`T${parseInt(m, 10)}/${y}`);
      incomes.push(item.totalIncome);
      expenses.push(item.totalExpense);

      const tr = document.createElement('tr');
      const isIncreased = item.deltaExpense > 0;
      const deltaColor = isIncreased ? '#ef4444' : '#22c55e';
      const arrow = isIncreased ? '↑' : (item.deltaExpense < 0 ? '↓' : '—');

      tr.innerHTML = `
        <td data-label="Tháng"><strong>Tháng ${parseInt(m, 10)}/${y}</strong></td>
        <td data-label="Tổng thu" style="color: var(--color-green); font-weight: 700;">+${formatMoney(item.totalIncome)}</td>
        <td data-label="Tổng chi" style="color: var(--color-red); font-weight: 700;">-${formatMoney(item.totalExpense)}</td>
        <td data-label="Sai lệch" style="color: ${deltaColor}; font-weight: 700;">
          ${arrow} ${formatMoney(Math.abs(item.deltaExpense))} (${item.percentExpense}%)
        </td>
      `;
      tableBody.appendChild(tr);
    });

    const canvas = document.getElementById('varianceReportChart');
    if (canvas) {
      if (state.reportsChart) state.reportsChart.destroy();
      const isDark = document.body.classList.contains('dark-mode');
      const gridColor = isDark ? '#334155' : '#e2e8f0';
      const tickColor = isDark ? '#94a3b8' : '#64748b';

      state.reportsChart = new Chart(canvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: 'Tổng thu',
              data: incomes.map(v => Math.round((v / rate) * 100) / 100),
              backgroundColor: '#22c55e',
              borderRadius: 6
            },
            {
              label: 'Tổng chi',
              data: expenses.map(v => Math.round((v / rate) * 100) / 100),
              backgroundColor: '#40c4d8',
              borderRadius: 6
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: {
              display: true,
              position: 'top',
              labels: { color: tickColor, font: { size: 12, weight: '600' } }
            },
            tooltip: {
              callbacks: {
                label: (ctx) => {
                  const rawVnd = ctx.datasetIndex === 0 ? incomes[ctx.dataIndex] : expenses[ctx.dataIndex];
                  return ` ${ctx.dataset.label}: ${formatMoney(rawVnd)}`;
                }
              }
            }
          },
          scales: {
            y: {
              beginAtZero: true,
              grid: { color: gridColor },
              ticks: {
                color: tickColor,
                font: { size: 11 },
                callback: (v) => formatAxisTick(v)
              }
            },
            x: {
              grid: { display: false },
              ticks: { color: tickColor, font: { size: 12 } }
            }
          }
        }
      });
    }

    const anomaliesData = await apiRequest('/api/ai/anomalies');
    const anomalyBox = document.getElementById('anomalyNoticeBox');
    if (anomaliesData.anomalies && anomaliesData.anomalies.length > 0) {
      anomalyBox.style.display = 'block';
      let listHtml = '<ul style="padding-left: 18px;">';
      anomaliesData.anomalies.forEach(a => {
        listHtml += `<li>Khoản chi <strong>${escapeHtml(a.description)}</strong> (${formatMoney(a.amount)}) ngày ${formatDateDisplay(a.date)} cao hơn ${a.spikeRatio}% so với mức trung bình của nhóm ${escapeHtml(a.category_name)}.</li>`;
      });
      listHtml += '</ul>';
      document.getElementById('anomalyListContent').innerHTML = listHtml;
    } else {
      anomalyBox.style.display = 'none';
    }
  } catch (err) {
    tableBody.innerHTML = `<tr><td colspan="4" class="field-error">${escapeHtml(err.message)}</td></tr>`;
    showToast('Lỗi tải báo cáo: ' + err.message, true);
  }
}

// ================= MODAL THÊM / SỬA GIAO DỊCH =================
let modalActiveType = 'expense';

function openAddTransactionModal() {
  state.editTargetId = null;
  state.lastAiSuggestion = null;
  const form = document.getElementById('transactionForm');
  clearFormErrors(form);

  document.getElementById('txModalTitle').textContent = 'Thêm giao dịch mới';
  document.getElementById('txModalSubmitBtn').textContent = 'Lưu giao dịch';

  document.getElementById('txModalAmount').value = '';
  document.getElementById('txModalDate').value = getTodayDateStr();
  document.getElementById('txModalDesc').value = '';
  document.getElementById('txModalNote').value = '';
  const suggestWrap = document.getElementById('aiSuggestWrap');
  if (suggestWrap) suggestWrap.style.display = 'none';

  updateModalCurrencyLabel();
  setModalType('expense');
  openDialog('addTransactionModal');
}

function setModalType(type, selectedCat = null) {
  modalActiveType = type;
  const btnExp = document.getElementById('btnTypeExpense');
  const btnInc = document.getElementById('btnTypeIncome');

  btnExp.classList.toggle('active', type === 'expense');
  btnExp.setAttribute('aria-pressed', type === 'expense' ? 'true' : 'false');
  btnInc.classList.toggle('active', type === 'income');
  btnInc.setAttribute('aria-pressed', type === 'income' ? 'true' : 'false');

  if (!selectedCat) {
    state.lastAiSuggestion = null;
    const wrap = document.getElementById('aiSuggestWrap');
    if (wrap) wrap.style.display = 'none';
  }

  populateCategoryDropdown(selectedCat, type);
  if (!selectedCat && document.getElementById('txModalDesc')?.value.trim().length >= 2) {
    handleDescriptionInput();
  }
}

async function handleEditTransaction(id) {
  try {
    const data = await apiRequest(`/api/transactions/${id}`);
    const tx = data.transaction;
    state.editTargetId = id;
    state.lastAiSuggestion = null;

    clearFormErrors(document.getElementById('transactionForm'));
    document.getElementById('txModalTitle').textContent = 'Chỉnh sửa giao dịch';
    document.getElementById('txModalSubmitBtn').textContent = 'Cập nhật giao dịch';

    const curr = getCurrency();
    const rate = EXCHANGE_RATES[curr] || 1;
    const displayAmount = (curr === 'USD' || curr === 'EUR')
      ? Math.round((tx.amount / rate) * 100) / 100
      : tx.amount;

    document.getElementById('txModalAmount').value = displayAmount;
    document.getElementById('txModalDate').value = tx.date;
    document.getElementById('txModalDesc').value = tx.description;
    document.getElementById('txModalNote').value = tx.note || '';
    const suggestWrap = document.getElementById('aiSuggestWrap');
    if (suggestWrap) suggestWrap.style.display = 'none';

    updateModalCurrencyLabel();
    setModalType(tx.type, tx.category_name);
    openDialog('addTransactionModal');
  } catch (err) {
    showToast('Lỗi khi mở giao dịch: ' + err.message, true);
  }
}

// AI Auto Categorization Listener (Hybrid keywords + user history + learned feedback)
let typingTimeout = null;
function handleDescriptionInput() {
  clearTimeout(typingTimeout);
  const text = document.getElementById('txModalDesc').value.trim();
  const note = (document.getElementById('txModalNote')?.value || '').trim();
  const wrap = document.getElementById('aiSuggestWrap');
  const chip = document.getElementById('aiSuggestChip');
  const reasonEl = document.getElementById('aiSuggestReason');

  if (text.length < 2) {
    if (wrap) wrap.style.display = 'none';
    state.lastAiSuggestion = null;
    return;
  }

  typingTimeout = setTimeout(async () => {
    try {
      const qs = `description=${encodeURIComponent(text)}&type=${encodeURIComponent(modalActiveType)}&note=${encodeURIComponent(note)}`;
      const res = await apiRequest(`/api/ai/classify?${qs}`);
      if (res.result) {
        const matchedCat = state.categories.find(c => c.name.toLowerCase() === res.result.category.toLowerCase());
        if (matchedCat && matchedCat.type === modalActiveType) {
          if (wrap) wrap.style.display = 'flex';
          chip.style.display = 'inline-flex';
          chip.innerHTML = `✨ Gợi ý AI: <strong>${escapeHtml(matchedCat.name)}</strong> (${res.result.confidence}%) — Áp dụng`;
          chip.dataset.suggestedCategory = matchedCat.name;
          if (reasonEl) {
            reasonEl.textContent = res.result.reason || 'Phân loại theo ngữ nghĩa & thói quen cá nhân';
          }
          state.lastAiSuggestion = {
            suggestedCategory: matchedCat.name,
            description: text,
            note,
            type: modalActiveType,
            dismissed: false
          };
          return;
        }
      }
      if (wrap) wrap.style.display = 'none';
      state.lastAiSuggestion = null;
    } catch {
      if (wrap) wrap.style.display = 'none';
    }
  }, 260);
}

function applyAiSuggestion() {
  const chip = document.getElementById('aiSuggestChip');
  const wrap = document.getElementById('aiSuggestWrap');
  const cat = chip.dataset.suggestedCategory;
  if (cat) {
    document.getElementById('txModalCategory').value = cat;
    showToast(`Đã áp dụng gợi ý AI: ${cat}`);
    if (wrap) wrap.style.display = 'none';
  }
}

function dismissAiSuggestion() {
  const wrap = document.getElementById('aiSuggestWrap');
  if (wrap) wrap.style.display = 'none';
  if (state.lastAiSuggestion) {
    state.lastAiSuggestion.dismissed = true;
  }
}

async function handleSaveTransaction(e) {
  if (e) e.preventDefault();
  const form = document.getElementById('transactionForm');
  const amountEl = document.getElementById('txModalAmount');
  const dateEl = document.getElementById('txModalDate');
  const descEl = document.getElementById('txModalDesc');
  const catEl = document.getElementById('txModalCategory');
  const noteEl = document.getElementById('txModalNote');
  const submitBtn = document.getElementById('txModalSubmitBtn');

  clearFormErrors(form);

  const rawAmountStr = amountEl.value.trim();
  const inputAmount = Number(rawAmountStr);
  const date = dateEl.value;
  const description = descEl.value.trim();
  const category_name = catEl.value;
  const note = noteEl.value.trim();

  let firstInvalid = null;

  if (!rawAmountStr || !Number.isFinite(inputAmount) || inputAmount <= 0) {
    setFieldError(amountEl, 'txModalAmountError', 'Vui lòng nhập số tiền hợp lệ lớn hơn 0.');
    firstInvalid = firstInvalid || amountEl;
  }

  if (!isValidCalendarDate(date)) {
    setFieldError(dateEl, 'txModalDateError', 'Vui lòng chọn ngày giao dịch hợp lệ.');
    firstInvalid = firstInvalid || dateEl;
  }

  if (!description) {
    setFieldError(descEl, 'txModalDescError', 'Vui lòng nhập mô tả giao dịch.');
    firstInvalid = firstInvalid || descEl;
  }

  if (!category_name) {
    setFieldError(catEl, 'txModalCategoryError', 'Vui lòng chọn danh mục.');
    firstInvalid = firstInvalid || catEl;
  }

  if (firstInvalid) {
    firstInvalid.focus();
    return;
  }

  const curr = getCurrency();
  const rate = EXCHANGE_RATES[curr] || 1;
  const amount = (curr === 'USD' || curr === 'EUR') ? Math.round(inputAmount * rate) : Math.round(inputAmount);

  const payload = {
    type: modalActiveType,
    amount,
    date,
    category_name,
    description,
    note
  };

  const isEdit = Boolean(state.editTargetId);
  await runLocked('saveTx', submitBtn, async () => {
    try {
      if (isEdit) {
        await apiRequest(`/api/transactions/${state.editTargetId}`, {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
        state.editTargetId = null;
        showToast('Cập nhật giao dịch thành công!');
      } else {
        await apiRequest('/api/transactions', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        showToast('Thêm giao dịch mới thành công!');

        // Record AI classification feedback for continual personalization
        const aiSug = state.lastAiSuggestion;
        if (aiSug && aiSug.description) {
          await apiRequest('/api/ai/classify/feedback', {
            method: 'POST',
            body: JSON.stringify({
              description,
              note,
              type: modalActiveType,
              suggestedCategory: aiSug.suggestedCategory,
              chosenCategory: category_name
            })
          }).catch(() => {});
        }
      }
      state.lastAiSuggestion = null;

      closeDialog('addTransactionModal');

      // When adding a new transaction, jump to its month; when editing an existing one, stay on the current viewing month so moved items disappear cleanly from it
      const txMonth = date.slice(0, 7);
      if (!isEdit && !state.fromDate && !state.toDate) {
        state.currentMonth = txMonth;
      }

      await loadCategories();
      if (state.activeView === 'dashboard') {
        renderDashboard();
      } else {
        if (state.activeView === 'transactions') {
          renderTransactions(true);
        } else if (state.activeView === 'budgets' && window.Stage2) {
          window.Stage2.renderBudgets();
        } else if (state.activeView === 'reports') {
          renderReports();
        }
        updateHeaderNotifications(null, null, state.currentMonth);
      }
    } catch (err) {
      showToast(err.message, true);
    }
  }, 'Đang lưu...');
}

// Delete Transaction Confirmation
function handleOpenDeleteModal(id) {
  state.deleteTargetId = id;
  openDialog('deleteConfirmModal');
}

async function handleConfirmDelete() {
  if (!state.deleteTargetId) return;
  const btn = document.getElementById('btnConfirmDelete');
  await runLocked('deleteTx', btn, async () => {
    try {
      await apiRequest(`/api/transactions/${state.deleteTargetId}`, { method: 'DELETE' });
      showToast('Đã xóa giao dịch thành công.');
      closeDialog('deleteConfirmModal');
      state.deleteTargetId = null;

      await loadCategories();
      if (state.activeView === 'dashboard') {
        renderDashboard();
      } else {
        if (state.activeView === 'transactions') {
          renderTransactions(true);
        } else if (state.activeView === 'budgets' && window.Stage2) {
          window.Stage2.renderBudgets();
        } else if (state.activeView === 'reports') {
          renderReports();
        }
        updateHeaderNotifications(null, null, state.currentMonth);
      }
    } catch (err) {
      showToast('Lỗi xóa giao dịch: ' + err.message, true);
    }
  }, 'Đang xóa...');
}

// ================= SETUP EVENT LISTENERS =================
function setupEventListeners() {
  // Attach auto-clear validation errors on all forms
  document.querySelectorAll('form').forEach(attachClearErrorOnInput);

  // Password visibility toggles
  document.querySelectorAll('.btn-pwd-toggle').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.target);
      if (!target) return;
      const isHidden = target.type === 'password';
      target.type = isHidden ? 'text' : 'password';
      btn.setAttribute('aria-pressed', isHidden ? 'true' : 'false');
      btn.setAttribute('aria-label', isHidden ? 'Ẩn mật khẩu' : 'Hiện mật khẩu');
      btn.textContent = isHidden ? '🙈' : '👁';
    });
  });

  // Sidebar collapse toggle & Mobile Drawer controls
  document.getElementById('btnSidebarToggle')?.addEventListener('click', () => {
    setSidebarCollapsed(!state.sidebarCollapsed, true);
  });
  document.getElementById('btnMobileDrawerOpen')?.addEventListener('click', openMobileDrawer);
  document.getElementById('btnMobileDrawerClose')?.addEventListener('click', () => closeMobileDrawer({ restoreFocus: true }));
  document.getElementById('appSidebarDrawer')?.addEventListener('click', (e) => {
    // Tapping dimmed ::backdrop outside drawer content on mobile closes drawer
    const rect = e.currentTarget.getBoundingClientRect();
    if (mobileDrawerMq.matches && (e.clientX > rect.right || e.clientX < rect.left)) {
      closeMobileDrawer({ restoreFocus: true });
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const drawer = document.getElementById('appSidebarDrawer');
      if (drawer && (drawer.hasAttribute('aria-modal') || drawer.classList.contains('drawer-open'))) {
        closeMobileDrawer({ restoreFocus: true });
      }
    }
  });

  // Generic actionConfirmModal buttons
  document.getElementById('btnCancelActionConfirm')?.addEventListener('click', () => {
    pendingActionConfirmFn = null;
    closeDialog('actionConfirmModal');
  });
  document.getElementById('btnOkActionConfirm')?.addEventListener('click', async () => {
    const fn = pendingActionConfirmFn;
    pendingActionConfirmFn = null;
    closeDialog('actionConfirmModal');
    if (fn) await fn();
  });

  // Sidebar navigation
  document.querySelectorAll('.sidebar-nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.view;
      if (view === 'logout') openLogoutConfirmModal();
      else if (view) switchView(view);
    });
  });

  document.getElementById('btnHeaderBack').addEventListener('click', () => switchView('dashboard'));

  // Header User Dropdown
  const userBadge = document.getElementById('userBadgeDropdown');
  const userMenu = document.getElementById('userDropdownMenu');
  userBadge.addEventListener('click', (e) => {
    e.stopPropagation();
    const isShown = userMenu.classList.toggle('show');
    userBadge.setAttribute('aria-expanded', isShown ? 'true' : 'false');
  });
  userBadge.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      userBadge.click();
    }
  });

  // Header Bell Notification Popover & Action Delegation
  const btnBell = document.getElementById('btnHeaderBell');
  const notifPanel = document.getElementById('headerNotificationPanel');
  if (btnBell && notifPanel) {
    btnBell.addEventListener('click', (e) => {
      e.stopPropagation();
      const willShow = notifPanel.hidden;
      notifPanel.hidden = !willShow;
      btnBell.setAttribute('aria-expanded', willShow ? 'true' : 'false');
    });
    notifPanel.addEventListener('click', async (e) => {
      e.stopPropagation();
      const markAll = e.target.closest('#btnMarkAllNotifsRead');
      if (markAll) {
        await markAllHeaderNotificationsRead();
        return;
      }
      const readBudget = e.target.closest('[data-notif-read-budget]');
      if (readBudget) {
        try {
          const month = state.currentMonth || getCurrentMonthStr();
          await apiRequest('/api/budgets/alerts/read', {
            method: 'POST',
            body: JSON.stringify({ month })
          });
          showToast('Đã đánh dấu cảnh báo ngân sách là đã đọc.');
          await refreshNotificationsAfterRead();
        } catch (err) {
          showToast(err.message, true);
        }
        return;
      }
      const readAnomaly = e.target.closest('[data-notif-read-anomaly]');
      if (readAnomaly) {
        try {
          await apiRequest(`/api/ai/anomalies/${Number(readAnomaly.dataset.notifReadAnomaly)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'read' })
          });
          showToast('Đã đánh dấu cảnh báo là đã đọc.');
          await refreshNotificationsAfterRead();
        } catch (err) {
          showToast(err.message, true);
        }
        return;
      }
      const navBtn = e.target.closest('[data-notif-nav]');
      if (navBtn) {
        notifPanel.hidden = true;
        btnBell.setAttribute('aria-expanded', 'false');
        switchView(navBtn.dataset.notifNav);
      }
    });
  }

  document.addEventListener('click', () => {
    userMenu.classList.remove('show');
    userBadge.setAttribute('aria-expanded', 'false');
    if (notifPanel) {
      notifPanel.hidden = true;
      btnBell.setAttribute('aria-expanded', 'false');
    }
  });

  document.getElementById('menuItemBudgets').addEventListener('click', () => switchView('budgets'));
  document.getElementById('menuItemGoals').addEventListener('click', () => switchView('goals'));
  document.getElementById('menuItemRecurring').addEventListener('click', () => switchView('recurring'));
  document.getElementById('menuItemAiInsights')?.addEventListener('click', () => switchView('ai-insights'));
  document.getElementById('menuItemAiAssistant')?.addEventListener('click', () => switchView('ai-assistant'));
  document.getElementById('menuItemProfile').addEventListener('click', () => switchView('profile'));
  document.getElementById('menuItemReports').addEventListener('click', () => switchView('reports'));
  document.getElementById('menuItemLogout').addEventListener('click', openLogoutConfirmModal);
  document.getElementById('btnSettingsLogout')?.addEventListener('click', openLogoutConfirmModal);
  document.getElementById('btnCancelLogout')?.addEventListener('click', () => closeDialog('logoutConfirmModal'));
  document.getElementById('btnConfirmLogout')?.addEventListener('click', confirmLogout);

  // Dashboard Month Controls & View All Link
  document.getElementById('btnDashMonthPrev').addEventListener('click', () => changeMonth(-1));
  document.getElementById('btnDashMonthNext').addEventListener('click', () => changeMonth(1));
  document.getElementById('btnDashCurrentMonth').addEventListener('click', () => {
    state.currentMonth = getCurrentMonthStr();
    renderDashboard();
  });
  document.getElementById('btnViewAllTransactions').addEventListener('click', () => switchView('transactions'));
  document.getElementById('btnDashGoBudgets').addEventListener('click', () => switchView('budgets'));
  document.getElementById('btnDashGoGoals').addEventListener('click', () => switchView('goals'));
  document.getElementById('btnDashGoAiAssistant')?.addEventListener('click', () => switchView('ai-assistant'));
  document.getElementById('btnDashGoAiInsights')?.addEventListener('click', () => switchView('ai-insights'));
  document.getElementById('btnDashViewAnomalies')?.addEventListener('click', () => switchView('ai-insights'));

  // Add Transaction Buttons
  document.querySelectorAll('.btn-add-transaction-trigger').forEach(btn => {
    btn.addEventListener('click', openAddTransactionModal);
  });

  // Transaction Form & Modal Actions
  document.getElementById('btnTypeExpense').addEventListener('click', () => setModalType('expense'));
  document.getElementById('btnTypeIncome').addEventListener('click', () => setModalType('income'));
  document.getElementById('txModalDesc').addEventListener('input', handleDescriptionInput);
  document.getElementById('txModalNote').addEventListener('input', handleDescriptionInput);
  document.getElementById('aiSuggestChip').addEventListener('click', applyAiSuggestion);
  document.getElementById('btnDismissAiSuggest')?.addEventListener('click', dismissAiSuggestion);
  document.getElementById('transactionForm').addEventListener('submit', handleSaveTransaction);

  // Event delegation for Edit/Delete buttons in Transactions list
  document.getElementById('transactionsGroupContainer').addEventListener('click', (e) => {
    const editBtn = e.target.closest('[data-edit-tx]');
    if (editBtn) {
      handleEditTransaction(parseInt(editBtn.dataset.editTx, 10));
      return;
    }
    const delBtn = e.target.closest('[data-delete-tx]');
    if (delBtn) {
      handleOpenDeleteModal(parseInt(delBtn.dataset.deleteTx, 10));
    }
  });

  document.getElementById('btnCancelDelete').addEventListener('click', () => closeDialog('deleteConfirmModal'));
  document.getElementById('btnConfirmDelete').addEventListener('click', handleConfirmDelete);

  // Load More Pagination Button
  const btnLoadMore = document.getElementById('btnLoadMoreTx');
  btnLoadMore.addEventListener('click', () => runLocked('loadMoreTx', btnLoadMore, () => renderTransactions(false), 'Đang tải thêm...'));

  // Transactions Filters
  const persistTxFilters = () => saveUserPreferences({
    txFilters: {
      type: state.currentTypeFilter,
      category: state.currentCategoryFilter,
      sort: state.currentSort,
      search: state.searchQuery
    }
  });

  let searchDebounce = null;
  document.getElementById('txSearchInput').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      persistTxFilters();
      renderTransactions(true);
    }, 220);
  });

  document.getElementById('txFilterForm').addEventListener('submit', (e) => {
    e.preventDefault();
    persistTxFilters();
    renderTransactions(true);
  });

  document.getElementById('txCategoryFilter').addEventListener('change', (e) => {
    state.currentCategoryFilter = e.target.value;
    persistTxFilters();
    renderTransactions(true);
  });

  document.getElementById('txTypeFilterSelect').addEventListener('change', (e) => {
    state.currentTypeFilter = e.target.value;
    persistTxFilters();
    renderTransactions(true);
  });

  document.getElementById('txSortSelect').addEventListener('change', (e) => {
    state.currentSort = e.target.value;
    persistTxFilters();
    renderTransactions(true);
  });

  document.getElementById('txFromDate').addEventListener('change', (e) => {
    state.fromDate = e.target.value;
    if (state.fromDate && state.toDate && state.fromDate > state.toDate) {
      showToast('Ngày bắt đầu không được lớn hơn ngày kết thúc.', true);
      return;
    }
    renderTransactions(true);
  });

  document.getElementById('txToDate').addEventListener('change', (e) => {
    state.toDate = e.target.value;
    if (state.fromDate && state.toDate && state.fromDate > state.toDate) {
      showToast('Ngày kết thúc phải sau hoặc bằng ngày bắt đầu.', true);
      return;
    }
    renderTransactions(true);
  });

  document.getElementById('btnResetFilters').addEventListener('click', resetAllTransactionFilters);
  document.getElementById('btnMonthPrev').addEventListener('click', () => changeMonth(-1));
  document.getElementById('btnMonthNext').addEventListener('click', () => changeMonth(1));

  // Category Management Modal Listeners
  document.getElementById('btnOpenCategoryModal').addEventListener('click', openCategoryManageModal);
  document.getElementById('btnManageCatFromTxModal').addEventListener('click', () => {
    closeDialog('addTransactionModal');
    openCategoryManageModal();
  });
  document.getElementById('btnCloseCatModal').addEventListener('click', closeCategoryManageModal);
  document.getElementById('btnToggleAddCatForm').addEventListener('click', openAddCategoryForm);
  document.getElementById('btnCancelCatForm').addEventListener('click', closeCatForm);
  document.getElementById('btnResetCatForm').addEventListener('click', closeCatForm);
  document.getElementById('catForm').addEventListener('submit', handleSaveCategory);

  document.querySelectorAll('.cat-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.cat-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.catFilter = btn.dataset.catFilter;
      renderCategoryList();
    });
  });

  document.getElementById('catFormName').addEventListener('input', updateCatFormPreview);
  document.getElementById('catFormType').addEventListener('change', updateCatFormPreview);
  document.getElementById('btnCancelDeleteCat').addEventListener('click', () => closeDialog('deleteCatConfirmModal'));
  document.getElementById('btnConfirmDeleteCat').addEventListener('click', handleConfirmDeleteCategory);

  // Event delegation for Category list Edit/Delete
  document.getElementById('catListContainer').addEventListener('click', (e) => {
    const editBtn = e.target.closest('[data-edit-cat]');
    if (editBtn) {
      handleEditCategory(parseInt(editBtn.dataset.editCat, 10));
      return;
    }
    const delBtn = e.target.closest('[data-delete-cat]');
    if (delBtn) {
      handleOpenDeleteCatModal(parseInt(delBtn.dataset.deleteCat, 10));
    }
  });

  // Settings Tabs & Forms
  setupSettingsTabs();

  // Avatar Upload & Remove (Resizes cleanly on canvas to compact base64)
  const avatarInput = document.getElementById('avatarFileInput');
  const btnAvatarUpload = document.getElementById('btnAvatarUpload');
  const btnAvatarRemove = document.getElementById('btnAvatarRemove');

  btnAvatarUpload.addEventListener('click', () => avatarInput.click());
  avatarInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
      showToast('Vui lòng chọn tệp hình ảnh hợp lệ (PNG, JPG, WebP, GIF).', true);
      avatarInput.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => {
        showToast('Không thể đọc tệp hình ảnh. Vui lòng thử ảnh khác.', true);
      };
      img.onload = () => {
        const maxDim = 200;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const compressed = canvas.toDataURL('image/jpeg', 0.85);
        if (compressed.length > 750_000) {
          showToast('Ảnh đại diện sau nén vượt quá 500KB. Vui lòng chọn ảnh nhỏ hơn.', true);
          return;
        }
        state.pendingAvatarDataUrl = compressed;
        renderAvatarInto(document.getElementById('profileAvatarPreview'), { avatar: compressed });
        btnAvatarRemove.style.display = 'inline-block';
        showToast('Đã chọn ảnh đại diện. Nhấn "Lưu thông tin" để áp dụng.');
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
    avatarInput.value = '';
  });

  btnAvatarRemove.addEventListener('click', () => {
    state.pendingAvatarDataUrl = null;
    renderAvatarInto(document.getElementById('profileAvatarPreview'), { ...state.currentUser, avatar: null });
    btnAvatarRemove.style.display = 'none';
    showToast('Ảnh sẽ được gỡ bỏ sau khi bạn nhấn "Lưu thông tin".');
  });

  // Profile Save Form
  document.getElementById('profileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const nameEl = document.getElementById('profileNameInput');
    const emailEl = document.getElementById('profileEmailInput');
    const phoneEl = document.getElementById('profilePhoneInput');
    const submitBtn = document.getElementById('btnSaveProfile');

    clearFormErrors(form);
    const name = nameEl.value.trim();
    const email = emailEl.value.trim();
    const phone = phoneEl.value.trim();

    let firstInvalid = null;
    if (!name) {
      setFieldError(nameEl, 'profileNameError', 'Họ tên không được để trống.');
      firstInvalid = firstInvalid || nameEl;
    }
    if (!isValidEmailFormat(email)) {
      setFieldError(emailEl, 'profileEmailError', 'Địa chỉ email không hợp lệ.');
      firstInvalid = firstInvalid || emailEl;
    }
    if (phone && !/^\d{8,15}$/.test(phone.replace(/[\s\-().+]/g, ''))) {
      setFieldError(phoneEl, 'profilePhoneError', 'Số điện thoại không hợp lệ (8–15 chữ số).');
      firstInvalid = firstInvalid || phoneEl;
    }
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    const body = { name, email, phone };
    if (state.pendingAvatarDataUrl !== undefined) {
      body.avatar = state.pendingAvatarDataUrl;
    }

    await runLocked('saveProfile', submitBtn, async () => {
      try {
        const res = await apiRequest('/api/user/profile', {
          method: 'PUT',
          body: JSON.stringify(body)
        });
        state.currentUser = res.user;
        state.pendingAvatarDataUrl = undefined;
        updateUserBadge();
        renderProfile();
        showToast('Cập nhật hồ sơ thành công!');
      } catch (err) {
        showToast(err.message, true);
      }
    }, 'Đang lưu...');
  });

  // Security Password Form
  document.getElementById('passwordForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const curEl = document.getElementById('pwdCurrentInput');
    const newEl = document.getElementById('pwdNewInput');
    const confirmEl = document.getElementById('pwdConfirmInput');
    const submitBtn = document.getElementById('btnUpdatePassword');

    clearFormErrors(form);
    const currentPassword = curEl.value;
    const newPassword = newEl.value;
    const confirmPassword = confirmEl.value;

    let firstInvalid = null;
    if (!currentPassword) {
      setFieldError(curEl, 'pwdCurrentError', 'Vui lòng nhập mật khẩu hiện tại.');
      firstInvalid = firstInvalid || curEl;
    }
    if (!newPassword || newPassword.length < 6) {
      setFieldError(newEl, 'pwdNewError', 'Mật khẩu mới phải có tối thiểu 6 ký tự.');
      firstInvalid = firstInvalid || newEl;
    }
    if (newPassword !== confirmPassword) {
      setFieldError(confirmEl, 'pwdConfirmError', 'Xác nhận mật khẩu mới không trùng khớp.');
      firstInvalid = firstInvalid || confirmEl;
    }
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    await runLocked('updatePwd', submitBtn, async () => {
      try {
        await apiRequest('/api/user/password', {
          method: 'PUT',
          body: JSON.stringify({ currentPassword, newPassword })
        });
        showToast('Cập nhật mật khẩu thành công!');
        form.reset();
      } catch (err) {
        showToast(err.message, true);
      }
    }, 'Đang cập nhật...');
  });

  // Financial Settings Form
  document.getElementById('financialSettingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const budgetEl = document.getElementById('settingsBudgetInput');
    const currencyEl = document.getElementById('settingsCurrencySelect');
    const submitBtn = document.getElementById('btnSaveFinancialSettings');

    clearFormErrors(form);
    const rawBudgetStr = budgetEl.value.trim();
    const rawInputBudget = Number(rawBudgetStr);
    const currency = currencyEl.value;

    if (rawBudgetStr === '' || !Number.isFinite(rawInputBudget) || rawInputBudget < 0) {
      setFieldError(budgetEl, 'settingsBudgetError', 'Hạn mức ngân sách phải là số không âm.');
      budgetEl.focus();
      return;
    }

    const rate = EXCHANGE_RATES[currency] || 1;
    const budget = (currency === 'USD' || currency === 'EUR') ? Math.round(rawInputBudget * rate) : Math.round(rawInputBudget);

    await runLocked('saveFin', submitBtn, async () => {
      try {
        const res = await apiRequest('/api/user/financial-settings', {
          method: 'PUT',
          body: JSON.stringify({ budget, currency })
        });
        state.currentUser = res.user;
        updateModalCurrencyLabel();
        renderProfile();
        showToast(`Đã lưu thiết lập! Đơn vị tiền tệ: ${currency}`);
      } catch (err) {
        showToast(err.message, true);
      }
    }, 'Đang lưu...');
  });

  document.getElementById('settingsCurrencySelect').addEventListener('change', (e) => {
    const newCurr = e.target.value;
    const rate = EXCHANGE_RATES[newCurr] || 1;
    const baseBudget = state.currentUser?.monthly_budget ?? 5000000;
    const displayBudget = (newCurr === 'USD' || newCurr === 'EUR') ? Math.round((baseBudget / rate) * 100) / 100 : baseBudget;
    document.getElementById('settingsBudgetInput').value = displayBudget;
  });

  // Theme Toggles
  document.getElementById('themeOptionLight').addEventListener('click', () => applyTheme('light'));
  document.getElementById('themeOptionDark').addEventListener('click', () => applyTheme('dark'));
  document.getElementById('btnHeaderThemeToggle').addEventListener('click', () => {
    applyTheme(document.body.classList.contains('dark-mode') ? 'light' : 'dark');
  });

  // Auth Forms
  document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const emailEl = document.getElementById('loginEmailInput');
    const pwdEl = document.getElementById('loginPasswordInput');
    const submitBtn = document.getElementById('btnLogin');

    clearFormErrors(form);
    const email = emailEl.value.trim();
    const password = pwdEl.value;

    let firstInvalid = null;
    if (!email) {
      setFieldError(emailEl, 'loginEmailError', 'Vui lòng nhập email hoặc số điện thoại.');
      firstInvalid = firstInvalid || emailEl;
    }
    if (!password) {
      setFieldError(pwdEl, 'loginPasswordError', 'Vui lòng nhập mật khẩu.');
      firstInvalid = firstInvalid || pwdEl;
    }
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    await runLocked('login', submitBtn, async () => {
      try {
        const data = await apiRequest('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password })
        });
        setAuthSession(data.token, data.user);
        applyUserPreferences(data.user.preferences || {});
        updateUserBadge();
        await loadCategories();
        if (state.currentUser?.preferences?.txFilters) {
          const catSel = document.getElementById('txCategoryFilter');
          if (catSel) catSel.value = state.currentCategoryFilter || 'all';
        }
        showAppScreen();
        showToast('Đăng nhập thành công! Chào mừng bạn đến với FiNote.');
        const targetView = data.user?.preferences?.lastView || 'dashboard';
        switchView(targetView, false);
      } catch (err) {
        showToast(err.message, true);
      }
    }, 'Đang đăng nhập...');
  });

  document.getElementById('linkRegister').addEventListener('click', () => {
    clearFormErrors(document.getElementById('registerForm'));
    openDialog('registerModal');
  });

  document.getElementById('linkForgotPassword').addEventListener('click', () => {
    clearFormErrors(document.getElementById('forgotStep1Form'));
    clearFormErrors(document.getElementById('forgotStep2Form'));
    document.getElementById('forgotStep1Form').style.display = 'block';
    document.getElementById('forgotStep2Form').style.display = 'none';
    openDialog('forgotModal');
  });

  document.getElementById('registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const nameEl = document.getElementById('regName');
    const emailEl = document.getElementById('regEmail');
    const phoneEl = document.getElementById('regPhone');
    const pwdEl = document.getElementById('regPassword');
    const submitBtn = document.getElementById('btnRegisterSubmit');

    clearFormErrors(form);
    const name = nameEl.value.trim();
    const email = emailEl.value.trim();
    const phone = phoneEl.value.trim();
    const password = pwdEl.value;

    let firstInvalid = null;
    if (!name) {
      setFieldError(nameEl, 'regNameError', 'Vui lòng nhập họ và tên.');
      firstInvalid = firstInvalid || nameEl;
    }
    if (!isValidEmailFormat(email)) {
      setFieldError(emailEl, 'regEmailError', 'Địa chỉ email không hợp lệ.');
      firstInvalid = firstInvalid || emailEl;
    }
    if (phone && !/^\d{8,15}$/.test(phone.replace(/[\s\-().+]/g, ''))) {
      setFieldError(phoneEl, 'regPhoneError', 'Số điện thoại không hợp lệ.');
      firstInvalid = firstInvalid || phoneEl;
    }
    if (!password || password.length < 6) {
      setFieldError(pwdEl, 'regPasswordError', 'Mật khẩu phải có tối thiểu 6 ký tự.');
      firstInvalid = firstInvalid || pwdEl;
    }
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    await runLocked('register', submitBtn, async () => {
      try {
        const res = await apiRequest('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({ name, email, phone, password })
        });
        closeDialog('registerModal');
        showToast('Đăng ký tài khoản thành công!');
        setAuthSession(res.token, res.user);
        saveUserPreferences({
          theme: document.body.classList.contains('dark-mode') ? 'dark' : 'light',
          sidebarCollapsed: state.sidebarCollapsed
        });
        updateUserBadge();
        await loadCategories();
        showAppScreen();
        switchView('dashboard');
      } catch (err) {
        showToast(err.message, true);
      }
    }, 'Đang đăng ký...');
  });

  document.getElementById('forgotStep1Form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const emailEl = document.getElementById('forgotEmail');
    const submitBtn = document.getElementById('btnSendForgotOtp');
    clearFormErrors(e.target);

    const email = emailEl.value.trim();
    if (!isValidEmailFormat(email)) {
      setFieldError(emailEl, 'forgotEmailError', 'Vui lòng nhập địa chỉ email hợp lệ.');
      emailEl.focus();
      return;
    }

    await runLocked('forgot1', submitBtn, async () => {
      try {
        const res = await apiRequest('/api/auth/forgot-password', {
          method: 'POST',
          body: JSON.stringify({ email })
        });
        document.getElementById('forgotStep1Form').style.display = 'none';
        document.getElementById('forgotStep2Form').style.display = 'block';
        showToast(res.message);
      } catch (err) {
        showToast(err.message, true);
      }
    }, 'Đang gửi...');
  });

  document.getElementById('forgotStep2Form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('forgotEmail').value.trim();
    const otpEl = document.getElementById('forgotOtp');
    const pwdEl = document.getElementById('forgotNewPassword');
    const submitBtn = document.getElementById('btnResetPasswordSubmit');
    clearFormErrors(e.target);

    const otp = otpEl.value.trim();
    const newPassword = pwdEl.value;
    let firstInvalid = null;

    if (!otp) {
      setFieldError(otpEl, 'forgotOtpError', 'Vui lòng nhập mã OTP.');
      firstInvalid = firstInvalid || otpEl;
    }
    if (!newPassword || newPassword.length < 6) {
      setFieldError(pwdEl, 'forgotNewPasswordError', 'Mật khẩu mới phải có tối thiểu 6 ký tự.');
      firstInvalid = firstInvalid || pwdEl;
    }
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    await runLocked('forgot2', submitBtn, async () => {
      try {
        const res = await apiRequest('/api/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({ email, otp, newPassword })
        });
        closeDialog('forgotModal');
        showToast(res.message);
      } catch (err) {
        showToast(err.message, true);
      }
    }, 'Đang đổi mật khẩu...');
  });
}

function changeMonth(delta) {
  const parts = state.currentMonth.split('-');
  let year = parseInt(parts[0], 10);
  let month = parseInt(parts[1], 10) + delta;

  if (month > 12) {
    month = 1;
    year++;
  } else if (month < 1) {
    month = 12;
    year--;
  }

  state.currentMonth = `${year}-${String(month).padStart(2, '0')}`;
  saveUserPreferences({ lastMonth: state.currentMonth });
  if (state.activeView === 'transactions') {
    state.fromDate = '';
    state.toDate = '';
    document.getElementById('txFromDate').value = '';
    document.getElementById('txToDate').value = '';
    renderTransactions(true);
  } else if (state.activeView === 'dashboard') {
    renderDashboard();
  }
}

function openLogoutConfirmModal() {
  const modal = document.getElementById('logoutConfirmModal');
  if (!modal) {
    confirmLogout();
    return;
  }
  openDialog('logoutConfirmModal');
}

function confirmLogout() {
  closeDialog('logoutConfirmModal');
  handleLogout();
}

function handleLogout() {
  clearAuthSession();
  showAuthScreen();
  showToast('Đã đăng xuất khỏi FiNote.');
}

// ================= QUẢN LÝ DANH MỤC (THÊM, XÓA, SỬA) =================
const PRESET_ICONS = [
  { id: 'cart', label: 'Mua sắm', html: '<img src="icons FiNote/cart.png" alt="" style="width: 20px; height: 20px; object-fit: contain;">', emoji: '🛒' },
  { id: 'cutlery', label: 'Ăn uống', html: '<img src="icons FiNote/cutlery.png" alt="" style="width: 20px; height: 20px; object-fit: contain;">', emoji: '🍽️' },
  { id: 'vehicles', label: 'Phương tiện', html: '<img src="icons FiNote/vehicles.png" alt="" style="width: 20px; height: 20px; object-fit: contain;">', emoji: '🚗' },
  { id: 'wage', label: 'Lương / Thu nhập', html: '<img src="icons FiNote/wage.png" alt="" style="width: 20px; height: 20px; object-fit: contain;">', emoji: '💰' },
  { id: 'building', label: 'Nhà ở', html: '<img src="icons FiNote/building.png" alt="" style="width: 20px; height: 20px; object-fit: contain;">', emoji: '🏠' },
  { id: 'growth-graph', label: 'Đầu tư', html: '<img src="icons FiNote/growth-graph.png" alt="" style="width: 20px; height: 20px; object-fit: contain;">', emoji: '📈' },
  { id: '☕', label: 'Cà phê', html: '<span>☕</span>', emoji: '☕' },
  { id: '🎁', label: 'Thưởng / Quà', html: '<span>🎁</span>', emoji: '🎁' },
  { id: '🎮', label: 'Giải trí', html: '<span>🎮</span>', emoji: '🎮' },
  { id: '📄', label: 'Hóa đơn', html: '<span>📄</span>', emoji: '📄' },
  { id: '🏥', label: 'Sức khỏe', html: '<span>🏥</span>', emoji: '🏥' },
  { id: '📚', label: 'Giáo dục', html: '<span>📚</span>', emoji: '📚' },
  { id: '✈️', label: 'Du lịch', html: '<span>✈️</span>', emoji: '✈️' },
  { id: '🛍️', label: 'Thời trang', html: '<span>🛍️</span>', emoji: '🛍️' }
];

const PRESET_COLORS = [
  '#3b82f6', '#f97316', '#eab308', '#8b5cf6', '#10b981', '#ec4899', '#06b6d4', '#64748b', '#ef4444'
];

function initCatPickers() {
  const iconPicker = document.getElementById('catIconPicker');
  const colorPicker = document.getElementById('catColorPicker');

  if (iconPicker) {
    iconPicker.innerHTML = '';
    PRESET_ICONS.forEach(item => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cat-icon-choice ${state.selectedCatIcon === item.id ? 'active' : ''}`;
      btn.dataset.iconId = item.id;
      btn.title = item.label;
      btn.innerHTML = item.html;
      btn.addEventListener('click', () => {
        document.querySelectorAll('.cat-icon-choice').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.selectedCatIcon = item.id;
        updateCatFormPreview();
      });
      iconPicker.appendChild(btn);
    });
  }

  if (colorPicker) {
    colorPicker.innerHTML = '';
    PRESET_COLORS.forEach(color => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = `cat-color-choice ${state.selectedCatColor === color ? 'active' : ''}`;
      dot.dataset.color = color;
      dot.style.backgroundColor = color;
      dot.title = color;
      dot.setAttribute('aria-label', `Màu ${color}`);
      dot.addEventListener('click', () => {
        document.querySelectorAll('.cat-color-choice').forEach(d => d.classList.remove('active'));
        dot.classList.add('active');
        state.selectedCatColor = color;
        updateCatFormPreview();
      });
      colorPicker.appendChild(dot);
    });
  }
}

function updateCatFormPreview() {
  const nameInput = document.getElementById('catFormName');
  const previewBadge = document.getElementById('catFormPreviewBadge');
  const previewIcon = document.getElementById('catPreviewIcon');
  const previewName = document.getElementById('catPreviewName');
  if (!previewBadge || !nameInput) return;

  previewName.textContent = nameInput.value.trim() || 'Tên danh mục';
  const iconItem = PRESET_ICONS.find(i => i.id === state.selectedCatIcon);
  previewIcon.innerHTML = iconItem ? iconItem.html : '🏷️';

  const color = state.selectedCatColor || '#3b82f6';
  previewBadge.style.backgroundColor = `${color}25`;
  previewBadge.style.color = color;
  previewBadge.style.border = `1px solid ${color}60`;
}

function openCategoryManageModal() {
  closeCatForm();
  renderCategoryList();
  openDialog('categoryManageModal');
}

function closeCategoryManageModal() {
  closeDialog('categoryManageModal');
}

function openAddCategoryForm() {
  const formBox = document.getElementById('catFormContainer');
  clearFormErrors(document.getElementById('catForm'));
  document.getElementById('catFormTitleText').textContent = 'Thêm danh mục mới';
  document.getElementById('catFormEditId').value = '';
  document.getElementById('catFormName').value = '';
  document.getElementById('catFormType').value = 'expense';

  state.selectedCatIcon = 'cart';
  state.selectedCatColor = '#3b82f6';

  document.querySelectorAll('.cat-icon-choice').forEach(b => b.classList.toggle('active', b.dataset.iconId === 'cart'));
  document.querySelectorAll('.cat-color-choice').forEach(d => d.classList.toggle('active', d.dataset.color === '#3b82f6'));

  updateCatFormPreview();
  formBox.style.display = 'block';
  document.getElementById('catFormName').focus();
}

function closeCatForm() {
  const formBox = document.getElementById('catFormContainer');
  if (formBox) formBox.style.display = 'none';
}

function handleEditCategory(catId) {
  const cat = state.categories.find(c => c.id === catId);
  if (!cat) return;

  clearFormErrors(document.getElementById('catForm'));
  document.getElementById('catFormTitleText').textContent = `Chỉnh sửa danh mục "${cat.name}"`;
  document.getElementById('catFormEditId').value = cat.id;
  document.getElementById('catFormName').value = cat.name;
  document.getElementById('catFormType').value = cat.type;

  state.selectedCatIcon = cat.icon || 'cart';
  state.selectedCatColor = cat.color || '#3b82f6';

  document.querySelectorAll('.cat-icon-choice').forEach(b => b.classList.toggle('active', b.dataset.iconId === state.selectedCatIcon));
  document.querySelectorAll('.cat-color-choice').forEach(d => d.classList.toggle('active', d.dataset.color === state.selectedCatColor));

  updateCatFormPreview();
  document.getElementById('catFormContainer').style.display = 'block';
  document.getElementById('catFormName').focus();
}

async function handleSaveCategory(e) {
  if (e) e.preventDefault();
  const form = document.getElementById('catForm');
  const nameInput = document.getElementById('catFormName');
  const submitBtn = document.getElementById('btnSubmitCatForm');
  clearFormErrors(form);

  const name = nameInput.value.trim();
  const type = document.getElementById('catFormType').value;
  const editId = document.getElementById('catFormEditId').value;
  const icon = state.selectedCatIcon || 'cart';
  const color = state.selectedCatColor || '#3b82f6';

  if (!name) {
    setFieldError(nameInput, 'catFormNameError', 'Vui lòng nhập tên danh mục.');
    nameInput.focus();
    return;
  }

  await runLocked('saveCat', submitBtn, async () => {
    try {
      const oldCat = editId ? state.categories.find(c => String(c.id) === String(editId)) : null;
      if (editId) {
        const res = await apiRequest(`/api/categories/${editId}`, {
          method: 'PUT',
          body: JSON.stringify({ name, type, icon, color })
        });
        if (oldCat && state.currentCategoryFilter && state.currentCategoryFilter.toLowerCase() === oldCat.name.toLowerCase()) {
          state.currentCategoryFilter = name;
        }
        showToast(res.message || 'Đã cập nhật danh mục.');
      } else {
        const res = await apiRequest('/api/categories', {
          method: 'POST',
          body: JSON.stringify({ name, type, icon, color })
        });
        showToast(res.message || 'Đã thêm danh mục mới.');
      }

      closeCatForm();
      await loadCategories();
      renderCategoryList();

      if (state.activeView === 'transactions') renderTransactions(true);
      else if (state.activeView === 'dashboard') renderDashboard();
      else if (state.activeView === 'recurring' && window.Stage2) window.Stage2.renderRecurring();
    } catch (err) {
      showToast(err.message, true);
    }
  }, 'Đang lưu...');
}

function handleOpenDeleteCatModal(catId) {
  const cat = state.categories.find(c => c.id === catId);
  if (!cat) return;

  if (cat.name === 'Khác' || cat.name === 'Thu nhập khác') {
    showToast(`Không thể xóa danh mục mặc định "${cat.name}".`, true);
    return;
  }

  state.deleteCatTargetId = catId;
  const fallbackName = cat.type === 'income' ? 'Thu nhập khác' : 'Khác';
  const usageCount = cat.usage_count || 0;
  document.getElementById('deleteCatConfirmText').textContent =
    `Bạn có chắc chắn muốn xóa danh mục "${cat.name}"? ${usageCount > 0 ? `(${usageCount} giao dịch của bạn sẽ được chuyển sang danh mục "${fallbackName}")` : ''}`;
  openDialog('deleteCatConfirmModal');
}

async function handleConfirmDeleteCategory() {
  if (!state.deleteCatTargetId) return;
  const btn = document.getElementById('btnConfirmDeleteCat');
  await runLocked('deleteCat', btn, async () => {
    try {
      const delCat = state.categories.find(c => c.id === state.deleteCatTargetId);
      const res = await apiRequest(`/api/categories/${state.deleteCatTargetId}`, { method: 'DELETE' });
      if (delCat && state.currentCategoryFilter && state.currentCategoryFilter.toLowerCase() === delCat.name.toLowerCase()) {
        state.currentCategoryFilter = 'all';
      }
      showToast(res.message || 'Đã xóa danh mục thành công.');
      closeDialog('deleteCatConfirmModal');
      state.deleteCatTargetId = null;

      await loadCategories();
      renderCategoryList();

      if (state.activeView === 'transactions') renderTransactions(true);
      else if (state.activeView === 'dashboard') renderDashboard();
      else if (state.activeView === 'recurring' && window.Stage2) window.Stage2.renderRecurring();
    } catch (err) {
      showToast(err.message, true);
    }
  }, 'Đang xóa...');
}

function renderCategoryList() {
  const container = document.getElementById('catListContainer');
  if (!container) return;

  const filter = state.catFilter || 'all';
  const list = state.categories.filter(cat => filter === 'all' || cat.type === filter);

  if (list.length === 0) {
    container.innerHTML = '<p class="text-muted" style="text-align: center; padding: 24px 0;">Chưa có danh mục nào trong nhóm này.</p>';
    return;
  }

  let html = '<div style="display: flex; flex-direction: column; gap: 6px;">';
  list.forEach(cat => {
    const meta = getCategoryMeta(cat.name);
    const isExpense = cat.type === 'expense';
    const typeLabel = isExpense ? 'Khoản chi' : 'Khoản thu';
    const typeClass = isExpense ? 'expense' : 'income';
    const usage = cat.usage_count || 0;
    const isProtected = cat.name === 'Khác' || cat.name === 'Thu nhập khác';

    html += `
      <div class="cat-list-item-row" data-cat-id="${cat.id}">
        <div class="cat-item-left">
          <div class="cat-avatar ${meta.colorClass}" style="${meta.avatarStyle || ''} width: 36px; height: 36px; font-size: 16px;">
            ${meta.icon}
          </div>
          <div>
            <div style="font-weight: 700; font-size: 14px;">
              ${escapeHtml(cat.name)}
              <span class="cat-badge-type ${typeClass}">${typeLabel}</span>
            </div>
            <div class="cat-usage-text">${usage} giao dịch của bạn đang dùng</div>
          </div>
        </div>
        <div class="cat-item-actions">
          <button type="button" class="btn-action-icon" data-edit-cat="${cat.id}" title="Chỉnh sửa danh mục" aria-label="Sửa ${escapeHtml(cat.name)}">
            <img src="icons FiNote/edit.png" alt="" style="width: 15px; height: 15px; object-fit: contain;">
          </button>
          ${isProtected ? '' : `
            <button type="button" class="btn-action-icon btn-delete" data-delete-cat="${cat.id}" title="Xóa danh mục" aria-label="Xóa ${escapeHtml(cat.name)}">
              <img src="icons FiNote/delete.png" alt="" style="width: 15px; height: 15px; object-fit: contain;">
            </button>
          `}
        </div>
      </div>
    `;
  });
  html += '</div>';
  container.innerHTML = html;
}

window.FiNoteCore = {
  state,
  EXCHANGE_RATES,
  API_BASE,
  getAuthToken,
  apiRequest,
  formatMoney,
  formatAxisTick,
  formatDateDisplay,
  formatMonthLabel,
  getCurrency,
  getCurrentMonthStr,
  getTodayDateStr,
  getCategoryMeta,
  escapeHtml,
  showToast,
  confirmAction,
  saveUserPreferences,
  openDialog,
  closeDialog,
  setFieldError,
  clearFormErrors,
  runLocked,
  isValidCalendarDate,
  loadCategories,
  switchView,
  renderDashboard,
  renderTransactions,
  updateHeaderNotifications,
  clearAuthSession,
  showAuthScreen
};

