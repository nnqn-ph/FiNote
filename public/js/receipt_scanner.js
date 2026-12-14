(function () {
  function getCore() {
    return window.FiNoteCore || null;
  }

  const scannerState = {
    imageDataUrl: '',
    mimeType: 'image/jpeg',
    imageMetaText: '',
    merchant: '',
    date: '',
    currency: 'VND',
    taxAmount: 0,
    discountAmount: 0,
    receiptTotal: 0,
    mode: 'split', // 'split' | 'merge'
    items: [],
    mergeCategory: '',
    mergeDesc: '',
    mergeNote: '',
    mergeAmount: 0
  };

  function getCategoriesForType(type) {
    const core = getCore();
    const list = core?.state?.categories || [];
    return list.filter(c => c.type === type);
  }

  function getDefaultCategoryName(type) {
    const cats = getCategoriesForType(type);
    const fallback = type === 'income' ? 'Thu nhập khác' : 'Khác';
    const match = cats.find(c => c.name.toLowerCase() === fallback.toLowerCase()) || cats[0];
    return match ? match.name : fallback;
  }

  function formatBillCurrency(amount, currency) {
    const n = Number(amount || 0);
    if (currency === 'USD') {
      return '$' + n.toLocaleString('en-US', {
        minimumFractionDigits: Math.abs(n % 1) > 0.001 ? 2 : 0,
        maximumFractionDigits: 2
      });
    }
    if (currency === 'EUR') {
      return '€' + n.toLocaleString('de-DE', {
        minimumFractionDigits: Math.abs(n % 1) > 0.001 ? 2 : 0,
        maximumFractionDigits: 2
      });
    }
    return Math.round(n).toLocaleString('vi-VN') + 'đ';
  }

  function convertBillAmountToVnd(amount, currency) {
    const core = getCore();
    const rates = core?.EXCHANGE_RATES || { VND: 1, USD: 25000, EUR: 27000 };
    const rate = rates[currency] || 1;
    return Math.round(Number(amount || 0) * rate);
  }

  async function compressReceiptImage(file, maxDim = 1200) {
    if (!file || !file.type || !file.type.startsWith('image/')) {
      throw new Error('Vui lòng chọn tệp hình ảnh hợp lệ (JPG, PNG, WebP).');
    }

    let bitmap = null;
    let width = 0;
    let height = 0;

    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(file);
        width = bitmap.width;
        height = bitmap.height;
      } catch (_) {
        bitmap = null;
      }
    }

    let fallbackImg = null;
    let objectUrl = '';
    if (!bitmap) {
      objectUrl = URL.createObjectURL(file);
      fallbackImg = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Không thể đọc dữ liệu ảnh này.'));
        img.src = objectUrl;
      });
      width = fallbackImg.naturalWidth || fallbackImg.width;
      height = fallbackImg.naturalHeight || fallbackImg.height;
    }

    try {
      const scale = Math.min(1, maxDim / Math.max(width, height, 1));
      const targetW = Math.max(1, Math.round(width * scale));
      const targetH = Math.max(1, Math.round(height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(bitmap || fallbackImg, 0, 0, targetW, targetH);

      let dataUrl = canvas.toDataURL('image/jpeg', 0.82);
      if (dataUrl.length > 480000) {
        dataUrl = canvas.toDataURL('image/jpeg', 0.68);
      }

      const approxKb = Math.max(1, Math.round((dataUrl.length * 0.75) / 1024));
      return {
        dataUrl,
        mimeType: 'image/jpeg',
        metaText: `${targetW} × ${targetH} · ~${approxKb} KB`
      };
    } finally {
      if (bitmap && typeof bitmap.close === 'function') bitmap.close();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }

  function showStage(stage) {
    const uploadEl = document.getElementById('receiptUploadStage');
    const loadingEl = document.getElementById('receiptLoadingStage');
    const workspaceEl = document.getElementById('receiptWorkspace');
    if (!uploadEl || !loadingEl || !workspaceEl) return;

    uploadEl.style.display = stage === 'upload' ? 'block' : 'none';
    loadingEl.style.display = stage === 'loading' ? 'flex' : 'none';
    workspaceEl.style.display = stage === 'workspace' ? 'block' : 'none';
  }

  function setAlertBanner(message = '', variant = 'error') {
    const el = document.getElementById('receiptScanAlert');
    if (!el) return;
    if (!message) {
      el.style.display = 'none';
      el.textContent = '';
      el.className = 'receipt-alert-banner';
      return;
    }
    el.textContent = message;
    el.className = `receipt-alert-banner ${variant === 'warn' ? 'warn' : (variant === 'ok' ? 'ok' : '')}`;
    el.style.display = 'block';
  }

  function createEmptyItem(type = 'expense') {
    return {
      type,
      description: '',
      category: getDefaultCategoryName(type),
      amount: '',
      note: scannerState.merchant ? `Cửa hàng: ${scannerState.merchant}` : ''
    };
  }

  function computeItemsSum() {
    return scannerState.items.reduce((sum, item) => {
      const amt = Number(item.amount);
      return Number.isFinite(amt) && amt > 0 ? sum + amt : sum;
    }, 0);
  }

  function refreshSummaryAndReconciliation() {
    const curr = scannerState.currency;
    const itemsSum = computeItemsSum();

    const billTotalEl = document.getElementById('receiptBillTotalVal');
    const itemsTotalEl = document.getElementById('receiptItemsTotalVal');
    const reconcileEl = document.getElementById('receiptReconcileBar');
    const saveBtn = document.getElementById('btnSaveReceiptBatch');
    const footerHint = document.getElementById('receiptFooterHint');

    if (billTotalEl) {
      billTotalEl.textContent = scannerState.receiptTotal > 0
        ? formatBillCurrency(scannerState.receiptTotal, curr)
        : '—';
    }

    const effectiveTotal = scannerState.mode === 'merge'
      ? Math.max(0, Number(scannerState.mergeAmount || 0))
      : itemsSum;

    if (itemsTotalEl) {
      itemsTotalEl.textContent = formatBillCurrency(effectiveTotal, curr);
    }

    if (reconcileEl) {
      if (scannerState.receiptTotal > 0) {
        const expected = Math.max(0, itemsSum + (scannerState.taxAmount || 0) - (scannerState.discountAmount || 0));
        const diff = expected - scannerState.receiptTotal;
        const tol = curr === 'VND' ? 100 : 0.05;
        if (Math.abs(diff) > tol && scannerState.mode === 'split') {
          reconcileEl.className = 'receipt-alert-banner warn';
          reconcileEl.style.display = 'block';
          reconcileEl.textContent = `Tổng các món (+ VAT - giảm giá = ${formatBillCurrency(expected, curr)}) đang lệch ${formatBillCurrency(Math.abs(diff), curr)} so với tổng in trên bill (${formatBillCurrency(scannerState.receiptTotal, curr)}). Vui lòng rà soát lại số 0 hoặc thêm/bớt dòng.`;
        } else {
          reconcileEl.className = 'receipt-alert-banner ok';
          reconcileEl.style.display = 'block';
          const extras = [];
          if (scannerState.taxAmount > 0) extras.push(`Thuế/Phí: ${formatBillCurrency(scannerState.taxAmount, curr)}`);
          if (scannerState.discountAmount > 0) extras.push(`Giảm giá: -${formatBillCurrency(scannerState.discountAmount, curr)}`);
          reconcileEl.textContent = extras.length > 0
            ? `Số liệu khớp với tổng hóa đơn (${extras.join(' · ')}).`
            : 'Tổng các món khớp với tổng hóa đơn.';
        }
      } else {
        reconcileEl.style.display = 'none';
      }
    }

    const validCount = scannerState.mode === 'merge' ? 1 : scannerState.items.length;
    if (saveBtn) {
      saveBtn.disabled = scannerState.mode === 'split' && validCount === 0;
      saveBtn.textContent = scannerState.mode === 'merge'
        ? '✓ Lưu 1 giao dịch gộp'
        : `✓ Lưu ${validCount} giao dịch`;
    }

    if (footerHint) {
      const core = getCore();
      const userCurr = core?.getCurrency ? core.getCurrency() : 'VND';
      if (curr !== 'VND') {
        const vndPreview = convertBillAmountToVnd(effectiveTotal, curr);
        footerHint.textContent = `Sẽ quy đổi từ ${curr} sang ${vndPreview.toLocaleString('vi-VN')}đ khi lưu vào FiNote.`;
      } else if (userCurr !== 'VND') {
        footerHint.textContent = `Hệ thống tự quy đổi chuẩn sang đơn vị hiển thị ${userCurr} của bạn.`;
      } else {
        footerHint.textContent = 'Kiểm tra lại mô tả, danh mục và số tiền trước khi bấm lưu.';
      }
    }
  }

  function syncMergeFieldsFromItems() {
    const itemsSum = computeItemsSum();
    const netBill = scannerState.receiptTotal > 0 ? scannerState.receiptTotal : itemsSum;
    scannerState.mergeAmount = netBill;
    scannerState.mergeDesc = scannerState.merchant
      ? `Hóa đơn ${scannerState.merchant}`
      : (scannerState.items[0]?.description || 'Chi tiêu theo hóa đơn');
    scannerState.mergeCategory = scannerState.items[0]?.category || getDefaultCategoryName('expense');

    const details = scannerState.items
      .filter(it => it.description && Number(it.amount) > 0)
      .map(it => `${it.description} (${formatBillCurrency(it.amount, scannerState.currency)})`)
      .join(', ');
    scannerState.mergeNote = details.slice(0, 500);
  }

  function renderSplitTable() {
    const core = getCore();
    const esc = core?.escapeHtml || (s => String(s ?? ''));
    const tbody = document.getElementById('receiptItemsTbody');
    if (!tbody) return;

    if (scannerState.items.length === 0) {
      tbody.innerHTML = `
        <tr class="receipt-empty-row">
          <td colspan="6" style="text-align: center; padding: 18px; color: var(--text-muted); font-size: 13px;">
            Chưa có dòng giao dịch nào. Bấm <strong>+ Thêm dòng</strong> để thêm mới.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = scannerState.items.map((item, idx) => {
      const typeCats = getCategoriesForType(item.type);
      const hasCurrentCat = typeCats.some(c => c.name === item.category);
      const effectiveCat = hasCurrentCat ? item.category : getDefaultCategoryName(item.type);
      item.category = effectiveCat;

      const catOptions = typeCats.map(c =>
        `<option value="${esc(c.name)}" ${c.name === effectiveCat ? 'selected' : ''}>${esc(c.name)}</option>`
      ).join('');

      return `
        <tr data-row-idx="${idx}">
          <td style="width: 78px; min-width: 74px;">
            <select class="receipt-cell-select receipt-row-type" data-idx="${idx}" aria-label="Loại giao dịch dòng ${idx + 1}">
              <option value="expense" ${item.type === 'expense' ? 'selected' : ''}>Chi</option>
              <option value="income" ${item.type === 'income' ? 'selected' : ''}>Thu</option>
            </select>
          </td>
          <td style="min-width: 195px;">
            <input type="text" class="receipt-cell-input receipt-row-desc" data-idx="${idx}" value="${esc(item.description)}" maxlength="200" placeholder="Tên món / dịch vụ...">
          </td>
          <td style="min-width: 145px;">
            <select class="receipt-cell-select receipt-row-cat" data-idx="${idx}" aria-label="Danh mục dòng ${idx + 1}">
              ${catOptions}
            </select>
          </td>
          <td style="width: 120px; min-width: 110px;">
            <input type="number" class="receipt-cell-input receipt-cell-num receipt-row-amt" data-idx="${idx}" value="${esc(item.amount)}" min="0.01" step="any" placeholder="0">
          </td>
          <td style="min-width: 135px;">
            <input type="text" class="receipt-cell-input receipt-row-note" data-idx="${idx}" value="${esc(item.note)}" maxlength="500" placeholder="Ghi chú...">
          </td>
          <td style="width: 38px; text-align: center;">
            <button type="button" class="receipt-row-del-btn" data-idx="${idx}" title="Xóa dòng" aria-label="Xóa dòng ${idx + 1}">✕</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderMergePanel() {
    const core = getCore();
    const esc = core?.escapeHtml || (s => String(s ?? ''));
    const catEl = document.getElementById('receiptMergeCategory');
    const descEl = document.getElementById('receiptMergeDesc');
    const amtEl = document.getElementById('receiptMergeAmount');
    const noteEl = document.getElementById('receiptMergeNote');

    const expenseCats = getCategoriesForType('expense');
    if (catEl) {
      if (!expenseCats.some(c => c.name === scannerState.mergeCategory)) {
        scannerState.mergeCategory = getDefaultCategoryName('expense');
      }
      catEl.innerHTML = expenseCats.map(c =>
        `<option value="${esc(c.name)}" ${c.name === scannerState.mergeCategory ? 'selected' : ''}>${esc(c.name)}</option>`
      ).join('');
    }
    if (descEl) descEl.value = scannerState.mergeDesc || '';
    if (amtEl) amtEl.value = scannerState.mergeAmount || '';
    if (noteEl) noteEl.value = scannerState.mergeNote || '';
  }

  function renderWorkspace() {
    const grid = document.getElementById('receiptWorkspaceGrid');
    const previewPane = document.getElementById('receiptPreviewPane');
    const previewImg = document.getElementById('receiptPreviewImg');
    const metaEl = document.getElementById('receiptImageMeta');
    const merchantInput = document.getElementById('receiptMerchantInput');
    const dateInput = document.getElementById('receiptDateInput');
    const currSelect = document.getElementById('receiptCurrencySelect');
    const splitPanel = document.getElementById('receiptSplitPanel');
    const mergePanel = document.getElementById('receiptMergePanel');
    const btnSplit = document.getElementById('btnModeSplit');
    const btnMerge = document.getElementById('btnModeMerge');
    const btnRescan = document.getElementById('btnRescanReceipt');

    if (grid && previewPane) {
      const hasImage = Boolean(scannerState.imageDataUrl);
      previewPane.style.display = hasImage ? 'flex' : 'none';
      grid.classList.toggle('no-image', !hasImage);
      if (btnRescan) btnRescan.style.display = hasImage ? 'inline-block' : 'none';
      if (hasImage && previewImg) previewImg.src = scannerState.imageDataUrl;
      if (metaEl) metaEl.textContent = scannerState.imageMetaText || '';
    }

    if (merchantInput) merchantInput.value = scannerState.merchant || '';
    if (dateInput) dateInput.value = scannerState.date || getCore()?.getTodayDateStr?.() || '';
    if (currSelect) currSelect.value = scannerState.currency || 'VND';

    const isMerge = scannerState.mode === 'merge';
    if (btnSplit) btnSplit.classList.toggle('active', !isMerge);
    if (btnMerge) btnMerge.classList.toggle('active', isMerge);
    if (splitPanel) splitPanel.style.display = isMerge ? 'none' : 'block';
    if (mergePanel) mergePanel.style.display = isMerge ? 'grid' : 'none';

    if (isMerge) renderMergePanel();
    else renderSplitTable();

    refreshSummaryAndReconciliation();
    showStage('workspace');
  }

  async function scanCurrentImage() {
    const core = getCore();
    if (!core || !scannerState.imageDataUrl) return;

    setAlertBanner('');
    showStage('loading');

    try {
      const today = core.getTodayDateStr ? core.getTodayDateStr() : undefined;
      const res = await core.apiRequest('/api/ai/scan-receipt', {
        method: 'POST',
        body: JSON.stringify({
          imageBase64: scannerState.imageDataUrl,
          mimeType: scannerState.mimeType,
          defaultDate: today
        })
      });

      scannerState.merchant = res.merchant || '';
      scannerState.date = res.date || today || '';
      scannerState.currency = res.currency || 'VND';
      scannerState.taxAmount = Number(res.taxAmount || 0);
      scannerState.discountAmount = Number(res.discountAmount || 0);
      scannerState.receiptTotal = Number(res.receiptTotal || 0);
      scannerState.mode = 'split';

      const defaultNote = scannerState.merchant ? `Cửa hàng: ${scannerState.merchant}` : '';
      scannerState.items = Array.isArray(res.items) && res.items.length > 0
        ? res.items.map(it => ({
            type: it.type === 'income' ? 'income' : 'expense',
            description: it.description || '',
            category: it.category || getDefaultCategoryName(it.type),
            amount: it.amount || '',
            note: defaultNote
          }))
        : [createEmptyItem('expense')];

      syncMergeFieldsFromItems();
      renderWorkspace();

      if (res.isReceipt === false) {
        setAlertBanner('Ảnh này không giống hóa đơn/biên lai rõ ràng. Bạn có thể chọn ảnh khác hoặc tự điền bên dưới.', 'warn');
      } else if (res.dateFallback) {
        setAlertBanner('Không đọc rõ ngày trên hóa đơn nên tạm đặt theo hôm nay. Vui lòng kiểm tra lại ngày.', 'warn');
      }
    } catch (err) {
      scannerState.merchant = '';
      scannerState.date = core.getTodayDateStr ? core.getTodayDateStr() : '';
      scannerState.currency = core.getCurrency ? core.getCurrency() : 'VND';
      scannerState.taxAmount = 0;
      scannerState.discountAmount = 0;
      scannerState.receiptTotal = 0;
      scannerState.mode = 'split';
      scannerState.items = [createEmptyItem('expense')];
      syncMergeFieldsFromItems();
      renderWorkspace();
      setAlertBanner(err.message || 'Không thể quét hóa đơn tự động. Bạn vẫn có thể nhập thủ công ngay ở bảng bên cạnh.', 'warn');
    }
  }

  function resetScannerState({ clearFileInputs = true } = {}) {
    const core = getCore();
    scannerState.imageDataUrl = '';
    scannerState.imageMetaText = '';
    scannerState.merchant = '';
    scannerState.date = core?.getTodayDateStr ? core.getTodayDateStr() : '';
    scannerState.currency = core?.getCurrency ? core.getCurrency() : 'VND';
    scannerState.taxAmount = 0;
    scannerState.discountAmount = 0;
    scannerState.receiptTotal = 0;
    scannerState.mode = 'split';
    scannerState.items = [];
    scannerState.mergeCategory = '';
    scannerState.mergeDesc = '';
    scannerState.mergeNote = '';
    scannerState.mergeAmount = 0;

    if (clearFileInputs) {
      const fileInput = document.getElementById('receiptFileInput');
      const camInput = document.getElementById('receiptCameraInput');
      if (fileInput) fileInput.value = '';
      if (camInput) camInput.value = '';
    }

    const merchantInput = document.getElementById('receiptMerchantInput');
    const dateInput = document.getElementById('receiptDateInput');
    const currSelect = document.getElementById('receiptCurrencySelect');
    const previewImg = document.getElementById('receiptPreviewImg');
    const metaEl = document.getElementById('receiptImageMeta');
    const tbody = document.getElementById('receiptItemsTbody');
    const reconcileEl = document.getElementById('receiptReconcileBar');

    if (merchantInput) merchantInput.value = '';
    if (dateInput) dateInput.value = scannerState.date;
    if (currSelect) currSelect.value = scannerState.currency;
    if (previewImg) previewImg.removeAttribute('src');
    if (metaEl) metaEl.textContent = '';
    if (tbody) tbody.innerHTML = '';
    if (reconcileEl) reconcileEl.style.display = 'none';
  }

  async function handleSelectedFile(file) {
    const core = getCore();
    if (!file) return;
    resetScannerState({ clearFileInputs: false });
    setAlertBanner('');
    showStage('loading');
    const loadingText = document.getElementById('receiptLoadingText');
    if (loadingText) loadingText.textContent = 'Đang nén ảnh và phân tích hóa đơn bằng Gemini AI...';

    try {
      const compressed = await compressReceiptImage(file);
      scannerState.imageDataUrl = compressed.dataUrl;
      scannerState.mimeType = compressed.mimeType;
      scannerState.imageMetaText = compressed.metaText;
      await scanCurrentImage();
    } catch (err) {
      showStage('upload');
      setAlertBanner(err.message || 'Không đọc được ảnh đã chọn.');
      core?.showToast?.(err.message || 'Không đọc được ảnh đã chọn.', true);
    }
  }

  function openReceiptModalFresh() {
    const core = getCore();
    resetScannerState({ clearFileInputs: true });
    setAlertBanner('');
    showStage('upload');
    core?.openDialog?.('receiptScanModal');
  }

  async function saveBatchTransactions() {
    const core = getCore();
    if (!core) return;

    const dateVal = document.getElementById('receiptDateInput')?.value || '';
    if (!core.isValidCalendarDate(dateVal)) {
      setAlertBanner('Vui lòng chọn ngày hóa đơn hợp lệ (YYYY-MM-DD).');
      return;
    }

    const billCurrency = scannerState.currency || 'VND';
    let payloadItems = [];

    if (scannerState.mode === 'merge') {
      const desc = String(document.getElementById('receiptMergeDesc')?.value || '').trim();
      const rawAmt = Number(document.getElementById('receiptMergeAmount')?.value);
      const category = document.getElementById('receiptMergeCategory')?.value || getDefaultCategoryName('expense');
      const note = String(document.getElementById('receiptMergeNote')?.value || '').trim();

      if (!desc) {
        setAlertBanner('Vui lòng nhập mô tả cho giao dịch gộp.');
        return;
      }
      if (!Number.isFinite(rawAmt) || rawAmt <= 0) {
        setAlertBanner('Số tiền giao dịch phải lớn hơn 0.');
        return;
      }

      payloadItems = [{
        type: 'expense',
        amount: convertBillAmountToVnd(rawAmt, billCurrency),
        date: dateVal,
        category_name: category,
        description: desc,
        note
      }];
    } else {
      if (scannerState.items.length === 0) {
        setAlertBanner('Cần ít nhất 1 dòng giao dịch để lưu.');
        return;
      }

      for (let i = 0; i < scannerState.items.length; i++) {
        const it = scannerState.items[i];
        const desc = String(it.description || '').trim();
        const rawAmt = Number(it.amount);
        if (!desc) {
          setAlertBanner(`Dòng ${i + 1}: Vui lòng nhập mô tả giao dịch.`);
          return;
        }
        if (!Number.isFinite(rawAmt) || rawAmt <= 0) {
          setAlertBanner(`Dòng ${i + 1}: Số tiền phải lớn hơn 0.`);
          return;
        }
        const vndAmount = convertBillAmountToVnd(rawAmt, billCurrency);
        if (vndAmount <= 0) {
          setAlertBanner(`Dòng ${i + 1}: Số tiền sau quy đổi quá nhỏ.`);
          return;
        }
        payloadItems.push({
          type: it.type === 'income' ? 'income' : 'expense',
          amount: vndAmount,
          date: dateVal,
          category_name: it.category || getDefaultCategoryName(it.type),
          description: desc,
          note: String(it.note || '').trim()
        });
      }
    }

    const saveBtn = document.getElementById('btnSaveReceiptBatch');
    await core.runLocked('saveReceiptBatch', saveBtn, async () => {
      try {
        const res = await core.apiRequest('/api/transactions/batch', {
          method: 'POST',
          body: JSON.stringify({ items: payloadItems })
        });

        core.closeDialog('receiptScanModal');
        core.showToast(res.message || `Đã lưu thành công ${payloadItems.length} giao dịch!`);

        const txMonth = dateVal.slice(0, 7);
        if (!core.state.fromDate && !core.state.toDate) {
          core.state.currentMonth = txMonth;
        }

        await core.loadCategories();
        if (core.state.activeView === 'dashboard') {
          await core.renderDashboard();
        } else {
          if (core.state.activeView === 'transactions') {
            await core.renderTransactions(true);
          } else if (core.state.activeView === 'budgets' && window.Stage2) {
            await window.Stage2.renderBudgets();
          }
          core.updateHeaderNotifications(null, null, core.state.currentMonth);
        }
      } catch (err) {
        setAlertBanner(err.message || 'Không thể lưu danh sách giao dịch.');
        core.showToast(err.message || 'Lưu giao dịch thất bại.', true);
      }
    }, 'Đang lưu...');
  }

  function initReceiptScanner() {
    const openBtn = document.getElementById('btnOpenReceiptScanModal');
    const modal = document.getElementById('receiptScanModal');
    if (!openBtn || !modal) return;

    openBtn.addEventListener('click', openReceiptModalFresh);

    const fileInput = document.getElementById('receiptFileInput');
    const camInput = document.getElementById('receiptCameraInput');
    const dropzone = document.getElementById('receiptDropzone');

    document.getElementById('btnPickReceiptFile')?.addEventListener('click', () => fileInput?.click());
    document.getElementById('btnTakeReceiptPhoto')?.addEventListener('click', () => camInput?.click());
    document.getElementById('btnChangeReceiptImage')?.addEventListener('click', () => {
      resetScannerState({ clearFileInputs: true });
      setAlertBanner('');
      showStage('upload');
    });
    document.getElementById('btnRescanReceipt')?.addEventListener('click', scanCurrentImage);

    document.getElementById('btnManualBatchMode')?.addEventListener('click', () => {
      resetScannerState({ clearFileInputs: true });
      scannerState.items = [createEmptyItem('expense')];
      setAlertBanner('');
      renderWorkspace();
    });

    fileInput?.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (f) handleSelectedFile(f);
    });
    camInput?.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (f) handleSelectedFile(f);
    });

    if (dropzone) {
      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
        const f = e.dataTransfer?.files?.[0];
        if (f) handleSelectedFile(f);
      });
    }

    // Paste receipt image directly when modal is open
    document.addEventListener('paste', (e) => {
      if (!modal.open) return;
      const items = e.clipboardData?.items || [];
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) {
            e.preventDefault();
            handleSelectedFile(f);
          }
          break;
        }
      }
    });

    document.getElementById('receiptMerchantInput')?.addEventListener('input', (e) => {
      scannerState.merchant = e.target.value;
    });
    document.getElementById('receiptDateInput')?.addEventListener('change', (e) => {
      scannerState.date = e.target.value;
    });
    document.getElementById('receiptCurrencySelect')?.addEventListener('change', (e) => {
      scannerState.currency = e.target.value;
      refreshSummaryAndReconciliation();
    });

    document.getElementById('btnModeSplit')?.addEventListener('click', () => {
      scannerState.mode = 'split';
      renderWorkspace();
    });
    document.getElementById('btnModeMerge')?.addEventListener('click', () => {
      scannerState.mode = 'merge';
      syncMergeFieldsFromItems();
      renderWorkspace();
    });

    document.getElementById('receiptMergeDesc')?.addEventListener('input', (e) => {
      scannerState.mergeDesc = e.target.value;
    });
    document.getElementById('receiptMergeCategory')?.addEventListener('change', (e) => {
      scannerState.mergeCategory = e.target.value;
    });
    document.getElementById('receiptMergeAmount')?.addEventListener('input', (e) => {
      scannerState.mergeAmount = e.target.value;
      refreshSummaryAndReconciliation();
    });
    document.getElementById('receiptMergeNote')?.addEventListener('input', (e) => {
      scannerState.mergeNote = e.target.value;
    });

    document.getElementById('btnAddReceiptRow')?.addEventListener('click', () => {
      scannerState.items.push(createEmptyItem('expense'));
      renderSplitTable();
      refreshSummaryAndReconciliation();
    });

    const tbody = document.getElementById('receiptItemsTbody');
    if (tbody) {
      tbody.addEventListener('change', (e) => {
        const idx = Number(e.target.dataset.idx);
        if (!Number.isInteger(idx) || !scannerState.items[idx]) return;

        if (e.target.classList.contains('receipt-row-type')) {
          const newType = e.target.value === 'income' ? 'income' : 'expense';
          scannerState.items[idx].type = newType;
          scannerState.items[idx].category = getDefaultCategoryName(newType);
          renderSplitTable();
          refreshSummaryAndReconciliation();
        } else if (e.target.classList.contains('receipt-row-cat')) {
          scannerState.items[idx].category = e.target.value;
        }
      });

      tbody.addEventListener('input', (e) => {
        const idx = Number(e.target.dataset.idx);
        if (!Number.isInteger(idx) || !scannerState.items[idx]) return;

        if (e.target.classList.contains('receipt-row-desc')) {
          scannerState.items[idx].description = e.target.value;
        } else if (e.target.classList.contains('receipt-row-amt')) {
          scannerState.items[idx].amount = e.target.value;
          refreshSummaryAndReconciliation();
        } else if (e.target.classList.contains('receipt-row-note')) {
          scannerState.items[idx].note = e.target.value;
        }
      });

      tbody.addEventListener('click', (e) => {
        const btn = e.target.closest('.receipt-row-del-btn');
        if (!btn) return;
        const idx = Number(btn.dataset.idx);
        if (!Number.isInteger(idx)) return;
        scannerState.items.splice(idx, 1);
        renderSplitTable();
        refreshSummaryAndReconciliation();
      });
    }

    document.getElementById('btnSaveReceiptBatch')?.addEventListener('click', saveBatchTransactions);
  }

  document.addEventListener('DOMContentLoaded', initReceiptScanner);

  window.FiNoteReceiptScanner = {
    compressReceiptImage,
    openReceiptModalFresh
  };
})();
