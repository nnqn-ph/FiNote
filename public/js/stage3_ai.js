// FiNote Stage 3 AI Frontend Module:
// 1. Dashboard Smart Intelligence Previews (Insights + Forecast + Anomaly Alerts)
// 2. AI Insights, Habit Analytics, Anomaly Center & Cashflow Forecast (#viewAiInsights)
// 3. Personal Finance AI Assistant Chat (#viewAiAssistant)

(function () {
  const C = () => window.FiNoteCore;

  const s3State = {
    periodType: 'month',
    periodKey: null,
    anomalyStatusFilter: 'active',
    forecastChart: null,
    conversationId: null,
    conversations: [],
    currentMessages: [],
    convSearchQuery: '',
    floatingOpen: false,
    sendingChat: false
  };

  function populateQuarterOptions() {
    const sel = document.getElementById('aiInsightQuarterSelect');
    if (!sel) return;
    const now = new Date();
    const curYear = now.getFullYear();
    const curQ = Math.floor(now.getMonth() / 3) + 1;
    const opts = [];
    for (let y = curYear; y >= curYear - 1; y--) {
      for (let q = 4; q >= 1; q--) {
        if (y === curYear && q > curQ) continue;
        opts.push(`${y}-Q${q}`);
      }
    }
    sel.innerHTML = opts.map(q => `<option value="${q}">${q.replace('-', ' / ')}</option>`).join('');
  }

  function formatPercentText(val) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return '--';
    return `${val}%`;
  }

  function renderAnomalyCards(alerts, targetEl, { compact = false } = {}) {
    const { formatMoney, escapeHtml } = C();
    if (!targetEl) return;
    if (!alerts || alerts.length === 0) {
      targetEl.innerHTML = '<div class="empty-state-box"><p>Chưa phát hiện cảnh báo chi tiêu bất thường nào trong kỳ này.</p></div>';
      return;
    }

    const list = compact ? alerts.slice(0, 4) : alerts;
    targetEl.innerHTML = list.map(a => {
      const isFreq = a.anomaly_type === 'frequency_spike';
      const valText = isFreq ? `${a.amount} giao dịch` : formatMoney(a.amount);
      const baseText = isFreq ? `${a.baseline_amount} giao dịch` : formatMoney(a.baseline_amount);
      const badgeLabel = a.status === 'unread' ? 'Mới' : (a.status === 'read' ? 'Đã xem' : 'Đã bỏ qua');

      return `
        <div class="ai-anomaly-card ${escapeHtml(a.status)}" data-anomaly-id="${a.id}">
          <div style="flex:1; min-width:0;">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:4px;">
              <strong style="font-size:13.5px;">${escapeHtml(a.title)}</strong>
              <span class="status-pill ${a.status === 'unread' ? 'exceeded' : 'unset'}">${badgeLabel}</span>
            </div>
            <p style="margin:0 0 6px 0; font-size:12.5px; line-height:1.45;">${escapeHtml(a.reason)}</p>
            <div class="text-muted" style="font-size:11.5px;">
              Danh mục: <strong>${escapeHtml(a.related_category || 'Chung')}</strong> •
              Thực tế: <strong>${escapeHtml(valText)}</strong> •
              Mức chuẩn: <strong>${escapeHtml(baseText)}</strong>
              ${a.z_score !== null && a.z_score !== undefined ? ` • Z=${escapeHtml(String(a.z_score))}` : ''}
            </div>
          </div>
          <div class="ai-anomaly-actions">
            ${a.status === 'unread' ? `<button type="button" class="btn-chip-subtle" data-anomaly-action="read" data-id="${a.id}">Đã đọc</button>` : ''}
            ${a.status !== 'dismissed' ? `<button type="button" class="btn-chip-dismiss" data-anomaly-action="dismissed" data-id="${a.id}">Bỏ qua</button>` : `<button type="button" class="btn-chip-subtle" data-anomaly-action="unread" data-id="${a.id}">Mở lại</button>`}
          </div>
        </div>
      `;
    }).join('');
  }

  // ================= DASHBOARD WIDGETS =================
  async function renderDashboardAiWidgets(month) {
    const insContainer = document.getElementById('dashAiInsightsPreview');
    const anomContainer = document.getElementById('dashAiAnomaliesPreview');
    const badgeEl = document.getElementById('dashAnomalyBadge');
    if (!insContainer || !anomContainer) return;

    const { apiRequest, formatMoney, escapeHtml } = C();
    const targetMonth = month || C().getCurrentMonthStr();

    const [insRes, fcRes, anomRes] = await Promise.allSettled([
      apiRequest(`/api/ai/insights?periodType=month&periodKey=${encodeURIComponent(targetMonth)}`),
      apiRequest(`/api/ai/forecast?month=${encodeURIComponent(targetMonth)}`),
      apiRequest(`/api/ai/anomalies?month=${encodeURIComponent(targetMonth)}&status=active`)
    ]);

    if (insRes.status === 'fulfilled') {
      const { verifiedMetrics, aiInterpretation } = insRes.value;
      const fc = fcRes.status === 'fulfilled' ? fcRes.value.forecast : null;
      const pace = fc?.currentMonthPace;
      const nextExp = fc?.nextMonthForecast?.expense;

      const headline = String(aiInterpretation.headline || '').trim();
      let conciseBody = String(aiInterpretation.narrative || '').trim();
      if (headline && conciseBody.startsWith(headline)) {
        conciseBody = conciseBody.slice(headline.length).trim();
      }
      if (!conciseBody && Array.isArray(aiInterpretation.highlights) && aiInterpretation.highlights.length > 0) {
        conciseBody = aiInterpretation.highlights[0];
      }

      const forecastChips = [];
      if (pace && verifiedMetrics.hasData) {
        forecastChips.push(`<span class="ai-data-badge forecast">Ước tính cuối ${escapeHtml(pace.month)}: ~${formatMoney(pace.projectedEndOfMonthExpense)}</span>`);
      }
      if (nextExp && nextExp.predictedAmount !== null) {
        forecastChips.push(`<span class="ai-data-badge analytics">Dự báo ${escapeHtml(fc.forecastMonth)}: ~${formatMoney(nextExp.predictedAmount)}</span>`);
      } else if (nextExp && nextExp.message) {
        forecastChips.push(`<span class="ai-data-badge neutral">${escapeHtml(nextExp.message)}</span>`);
      }

      insContainer.innerHTML = `
        <div class="dash-ai-digest">
          <div class="dash-ai-headline">${escapeHtml(headline)}</div>
          ${conciseBody ? `<p class="text-muted dash-ai-body">${escapeHtml(conciseBody)}</p>` : ''}
          <div class="dash-ai-pills">${forecastChips.join('')}</div>
        </div>
      `;
    } else {
      insContainer.innerHTML = '<p class="text-muted">Không thể tải tổng kết AI lúc này.</p>';
    }

    if (anomRes.status === 'fulfilled') {
      const { alerts, unreadCount } = anomRes.value;
      if (badgeEl) {
        if (unreadCount > 0) {
          badgeEl.style.display = 'inline-block';
          badgeEl.textContent = `${unreadCount} mới`;
        } else {
          badgeEl.style.display = 'none';
        }
      }
      renderAnomalyCards(alerts, anomContainer, { compact: true });
    } else {
      anomContainer.innerHTML = '<p class="text-muted">Không thể kiểm tra cảnh báo bất thường.</p>';
    }
  }

  // ================= VIEW 8: AI INSIGHTS, HABITS, ANOMALIES & FORECAST =================
  async function renderInsightsView() {
    const { apiRequest, state, formatMoney, escapeHtml } = C();
    const monthInput = document.getElementById('aiInsightMonthInput');
    const quarterSel = document.getElementById('aiInsightQuarterSelect');
    const periodTypeSel = document.getElementById('aiPeriodTypeSelect');

    if (!s3State.periodKey) {
      s3State.periodKey = state.currentMonth || C().getCurrentMonthStr();
    }
    if (periodTypeSel) periodTypeSel.value = s3State.periodType;

    if (s3State.periodType === 'month') {
      if (monthInput) {
        monthInput.style.display = 'inline-block';
        if (!/^\d{4}-\d{2}$/.test(s3State.periodKey)) {
          s3State.periodKey = state.currentMonth || C().getCurrentMonthStr();
        }
        monthInput.value = s3State.periodKey;
      }
      if (quarterSel) quarterSel.style.display = 'none';
    } else {
      if (monthInput) monthInput.style.display = 'none';
      if (quarterSel) {
        quarterSel.style.display = 'inline-block';
        if (!/^\d{4}-Q[1-4]$/.test(s3State.periodKey)) {
          s3State.periodKey = quarterSel.value || `${new Date().getFullYear()}-Q${Math.floor(new Date().getMonth() / 3) + 1}`;
        }
        quarterSel.value = s3State.periodKey;
      }
    }

    const forecastMonthParam = s3State.periodType === 'month' ? s3State.periodKey : C().getCurrentMonthStr();

    try {
      const [statusRes, insRes, anomRes, fcRes] = await Promise.all([
        apiRequest('/api/ai/status'),
        apiRequest(`/api/ai/insights?periodType=${encodeURIComponent(s3State.periodType)}&periodKey=${encodeURIComponent(s3State.periodKey)}`),
        apiRequest(`/api/ai/anomalies?month=${encodeURIComponent(forecastMonthParam)}&status=${encodeURIComponent(s3State.anomalyStatusFilter)}`),
        apiRequest(`/api/ai/forecast?month=${encodeURIComponent(forecastMonthParam)}`)
      ]);

      // Provider Badge
      const provBadge = document.getElementById('aiProviderBadge');
      if (provBadge && statusRes.provider) {
        provBadge.textContent = statusRes.provider.configured
          ? `Gemini (${statusRes.provider.model}) + Statistical Engine`
          : 'Statistical & Local Analytics Engine';
      }

      renderSummaryAndInterpretation(insRes);
      renderAnomalyCards(anomRes.alerts, document.getElementById('aiAnomalyList'), { compact: false });
      renderSpendingAndHabits(insRes.verifiedMetrics);
      renderForecastSection(fcRes.forecast);
    } catch (err) {
      C().showToast('Lỗi tải phân tích AI: ' + err.message, true);
    }
  }

  function renderSummaryAndInterpretation({ verifiedMetrics, aiInterpretation }) {
    const { formatMoney, escapeHtml } = C();
    const s = verifiedMetrics.summary;

    document.getElementById('aiSumIncome').textContent = formatMoney(s.totalIncome);
    document.getElementById('aiSumIncomeDelta').textContent = s.incomeChangePercent !== null
      ? `${s.incomeChangePercent >= 0 ? '▲' : '▼'} ${Math.abs(s.incomeChangePercent)}% so với kỳ trước`
      : 'Chưa có kỳ trước để đối chiếu';

    document.getElementById('aiSumExpense').textContent = formatMoney(s.totalExpense);
    document.getElementById('aiSumExpenseDelta').textContent = s.expenseChangePercent !== null
      ? `${s.expenseChangePercent >= 0 ? '▲' : '▼'} ${Math.abs(s.expenseChangePercent)}% so với kỳ trước`
      : 'Chưa có kỳ trước để đối chiếu';

    const netEl = document.getElementById('aiSumNet');
    netEl.textContent = formatMoney(s.netCashflow);
    netEl.className = `kpi-card-value ${s.netCashflow >= 0 ? 'kpi-positive' : 'kpi-negative'}`;
    document.getElementById('aiSumTxCount').textContent = `${verifiedMetrics.transactionCounts.total} giao dịch trong kỳ`;

    document.getElementById('aiSumSavingsRate').textContent = s.savingsRate !== null ? `${s.savingsRate}%` : '--';
    const cap = verifiedMetrics.savingsCapacity;
    document.getElementById('aiSumGoalProgress').textContent = cap.goalsCompletionPercent !== null
      ? `Mục tiêu tích lũy: ${cap.goalsCompletionPercent}% (${formatMoney(cap.totalGoalsSaved)})`
      : 'Chưa có mục tiêu tiết kiệm';

    document.getElementById('aiSumTopCat').textContent = s.topExpenseCategory || 'Chưa có chi tiêu';
    document.getElementById('aiSumTopCatShare').textContent = s.topExpenseCategory
      ? `${formatMoney(s.topExpenseAmount)} (${s.topExpenseSharePercent}%)`
      : '--';

    const srcTag = document.getElementById('aiNarrativeSourceTag');
    if (srcTag) {
      srcTag.textContent = aiInterpretation.isFallback
        ? 'Phân tích nội bộ • 100% số liệu thật'
        : `Diễn giải LLM (${aiInterpretation.provider})`;
    }

    const headline = String(aiInterpretation.headline || '').trim();
    let narrativeBody = String(aiInterpretation.narrative || '').trim();
    if (headline && narrativeBody.startsWith(headline)) {
      narrativeBody = narrativeBody.slice(headline.length).trim();
    }

    document.getElementById('aiNarrativeHeadline').textContent = headline;
    const bodyEl = document.getElementById('aiNarrativeBody');
    bodyEl.textContent = narrativeBody;
    bodyEl.style.display = narrativeBody ? 'block' : 'none';

    const hlEl = document.getElementById('aiHighlightsList');
    const recEl = document.getElementById('aiRecommendationsList');
    if (hlEl) {
      const hList = aiInterpretation.highlights || [];
      hlEl.innerHTML = hList.length
        ? hList.map(h => `<li class="ai-insight-item"><span class="ai-item-dot verified" aria-hidden="true"></span><span>${escapeHtml(h)}</span></li>`).join('')
        : '<li class="text-muted">Chưa có điểm nổi bật đáng chú ý trong kỳ này.</li>';
    }
    if (recEl) {
      const rList = aiInterpretation.recommendations || [];
      recEl.innerHTML = rList.length
        ? rList.map(r => `<li class="ai-insight-item rec"><span class="ai-item-dot tip" aria-hidden="true">💡</span><span>${escapeHtml(r)}</span></li>`).join('')
        : '<li class="text-muted">Tình hình tài chính kỳ này đang cân đối, hãy duy trì thói quen ghi nhận đều đặn.</li>';
    }
  }

  function renderSpendingAndHabits(m) {
    const { formatMoney, escapeHtml } = C();
    const structBox = document.getElementById('aiSpendingStructureBox');
    const habitsBox = document.getElementById('aiHabitsBox');

    if (structBox) {
      if (!m.spendingStructure.categories.length) {
        structBox.innerHTML = '<div class="empty-state-box"><p>Chưa có dữ liệu chi tiêu trong kỳ này.</p></div>';
      } else {
        const catsHtml = m.spendingStructure.categories.slice(0, 6).map(c => {
          const deltaHtml = c.changePercent !== null
            ? `<span class="${c.changePercent > 5 ? 'kpi-negative' : (c.changePercent < -5 ? 'kpi-positive' : 'text-muted')}" style="font-size:11.5px; margin-left:6px;">(${c.changePercent > 0 ? '+' : ''}${c.changePercent}%)</span>`
            : '';
          return `
            <div class="contrib-row">
              <div>
                <strong>${escapeHtml(c.category)}</strong>
                <div class="text-muted" style="font-size:11.5px;">${c.count} giao dịch • Tỷ trọng ${c.sharePercent}%</div>
              </div>
              <div style="text-align:right;">
                <strong>${formatMoney(c.amount)}</strong>${deltaHtml}
              </div>
            </div>
          `;
        }).join('');
        structBox.innerHTML = catsHtml;
      }
    }

    if (habitsBox) {
      const inc = m.incomeAnalysis;
      const hab = m.spendingHabits;
      const rows = [
        {
          label: 'Thu nhập trung bình (lịch sử)',
          val: inc.activeMonthsAnalyzed > 0 ? `${formatMoney(inc.avgMonthlyIncome)}/tháng (${inc.activeMonthsAnalyzed} tháng)` : 'Chưa có dữ liệu'
        },
        {
          label: 'Độ ổn định thu nhập (CV)',
          val: inc.incomeCvPercent !== null ? `${inc.incomeStability} (CV = ${inc.incomeCvPercent}%)` : inc.incomeStability
        },
        {
          label: 'Ngày chi tiêu nhiều nhất',
          val: hab.peakSpendDay ? `${hab.peakSpendDay.day} (${formatMoney(hab.peakSpendDay.amount)} / ${hab.peakSpendDay.count} lần)` : '--'
        },
        {
          label: 'Giai đoạn chi mạnh trong tháng',
          val: hab.peakMonthPhase ? `${hab.peakMonthPhase.label} (${formatMoney(hab.peakMonthPhase.amount)})` : '--'
        },
        {
          label: 'Danh mục phát sinh thường xuyên nhất',
          val: hab.mostFrequentCategory ? `${hab.mostFrequentCategory.category} (${hab.mostFrequentCategory.count} lần)` : '--'
        }
      ];
      habitsBox.innerHTML = rows.map(r => `
        <div class="contrib-row">
          <span class="text-muted">${escapeHtml(r.label)}</span>
          <strong>${escapeHtml(r.val)}</strong>
        </div>
      `).join('');
    }
  }

  function renderForecastSection(fc) {
    const { formatMoney, escapeHtml } = C();
    const sumBox = document.getElementById('aiForecastSummaryBox');
    const modelsBox = document.getElementById('aiForecastModelsBox');
    const catListBox = document.getElementById('aiCategoryForecastList');
    const discEl = document.getElementById('aiForecastDisclaimer');

    if (discEl) discEl.textContent = fc.disclaimer || '';

    const pace = fc.currentMonthPace;
    const nextExp = fc.nextMonthForecast.expense;
    const nextInc = fc.nextMonthForecast.income;

    if (sumBox) {
      const budgetStatusHtml = pace.budgetLimit !== null
        ? `${formatMoney(pace.budgetLimit)} (${pace.isProjectedOverBudget ? `<span class="kpi-negative">nguy cơ vượt ${formatMoney(pace.projectedBudgetVariance)}</span>` : `<span class="kpi-positive">trong hạn mức</span>`})`
        : 'Chưa đặt ngân sách';

      const modelSummaryHtml = nextExp.predictedAmount !== null
        ? `
          <div class="ai-forecast-box forecast">
            <div class="ai-forecast-box-head">
              <span class="ai-data-badge forecast">Ước tính mô hình</span>
              <strong>${escapeHtml(fc.forecastMonth)}</strong>
            </div>
            <div class="ai-forecast-val">${formatMoney(nextExp.predictedAmount)}</div>
            <div class="text-muted" style="font-size:0.76rem;">Khoảng dao động: ${formatMoney(nextExp.lowerBound)} – ${formatMoney(nextExp.upperBound)} • ${escapeHtml(nextExp.selectedModel?.label || 'Thống kê')}</div>
          </div>`
        : `
          <div class="ai-forecast-box neutral">
            <div class="ai-forecast-box-head">
              <span class="ai-data-badge neutral">Chưa đủ dữ liệu</span>
              <strong>${escapeHtml(fc.forecastMonth)}</strong>
            </div>
            <div class="text-muted" style="font-size:0.8rem;">${escapeHtml(nextExp.message)}</div>
          </div>`;

      sumBox.innerHTML = `
        <div class="ai-forecast-trio">
          <div class="ai-forecast-box verified">
            <div class="ai-forecast-box-head">
              <span class="ai-data-badge verified">Dữ liệu thực tế</span>
              <strong>${escapeHtml(pace.month)} (${pace.elapsedDays}/${pace.totalDays} ngày)</strong>
            </div>
            <div class="ai-forecast-val">${formatMoney(pace.actualExpense)}</div>
            <div class="text-muted" style="font-size:0.76rem;">Tốc độ cuối tháng: ~${formatMoney(pace.projectedEndOfMonthExpense)}</div>
          </div>
          ${modelSummaryHtml}
          <div class="ai-forecast-box recurring">
            <div class="ai-forecast-box-head">
              <span class="ai-data-badge analytics">Định kỳ & Ngân sách</span>
              <strong>Tham chiếu</strong>
            </div>
            <div class="ai-forecast-val" style="font-size:0.95rem;">Thu ĐK: ${formatMoney(nextInc.recurringScheduled)}</div>
            <div class="text-muted" style="font-size:0.76rem;">Ngân sách tháng: ${budgetStatusHtml}</div>
          </div>
        </div>
      `;
    }

    renderForecastChart(fc);

    if (modelsBox) {
      const comps = nextExp.modelComparison || [];
      if (!comps.length) {
        modelsBox.innerHTML = `<div class="empty-state-box"><p>${escapeHtml(nextExp.message || 'Cần tối thiểu 3 tháng hoàn chỉnh để hiển thị bảng so sánh MAE / RMSE / MAPE.')}</p></div>`;
      } else {
        const bestId = nextExp.selectedModel?.id;
        modelsBox.innerHTML = `
          <div class="table-wrapper">
            <table class="variance-table" style="width:100%; font-size:12.5px;">
              <thead>
                <tr>
                  <th>Mô hình</th>
                  <th>MAE</th>
                  <th>RMSE</th>
                  <th>MAPE</th>
                  <th>Dự báo ${escapeHtml(fc.forecastMonth)}</th>
                </tr>
              </thead>
              <tbody>
                ${comps.map(m => `
                  <tr style="${m.id === bestId ? 'font-weight:700; background:rgba(37,99,235,0.06);' : ''}">
                    <td>${escapeHtml(m.label)} ${m.id === bestId ? '⭐' : ''}</td>
                    <td>${formatMoney(m.mae)}</td>
                    <td>${formatMoney(m.rmse)}</td>
                    <td>${formatPercentText(m.mape)}</td>
                    <td>${formatMoney(m.nextPrediction)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `;
      }
    }

    if (catListBox) {
      if (!fc.categoryForecasts || !fc.categoryForecasts.length) {
        catListBox.innerHTML = '<p class="text-muted" style="font-size:13px;">Chưa có danh mục nào đủ >= 2 tháng dữ liệu lịch sử để dự báo riêng.</p>';
      } else {
        catListBox.innerHTML = fc.categoryForecasts.slice(0, 6).map(cf => `
          <div class="contrib-row">
            <div>
              <strong>${escapeHtml(cf.category)}</strong>
              <div class="text-muted" style="font-size:11.5px;">TB lịch sử: ${formatMoney(cf.historicalAvg)} (${cf.monthsObserved} tháng)</div>
            </div>
            <div style="text-align:right;">
              <strong>${formatMoney(cf.predictedExpense)}</strong>
              ${cf.budgetAmount !== null ? `<div class="${cf.overBudgetRisk ? 'kpi-negative' : 'text-muted'}" style="font-size:11.5px;">NS: ${formatMoney(cf.budgetAmount)}</div>` : ''}
            </div>
          </div>
        `).join('');
      }
    }
  }

  function renderForecastChart(fc) {
    const canvas = document.getElementById('aiForecastChart');
    if (!canvas || typeof Chart === 'undefined') return;
    if (s3State.forecastChart) {
      s3State.forecastChart.destroy();
      s3State.forecastChart = null;
    }

    const rate = C().EXCHANGE_RATES[C().getCurrency()] || 1;
    const scaleVal = (v) => (v === null || v === undefined ? null : Math.round((Number(v) / rate) * 100) / 100);

    const hist = fc.historicalSeries || [];
    const nextExp = fc.nextMonthForecast?.expense;
    const labels = [...hist.map(h => h.month), fc.forecastMonth];
    const actualRaw = [...hist.map(h => h.expense), null];
    const forecastRaw = [...hist.map((_, i) => (i === hist.length - 1 ? hist[i].expense : null)), nextExp?.predictedAmount ?? null];
    const budgetRef = fc.nextMonthForecast?.budgetReference;
    const budgetRaw = budgetRef ? labels.map(() => budgetRef) : null;

    const actualExpenses = actualRaw.map(scaleVal);
    const forecastPoints = forecastRaw.map(scaleVal);
    const budgetLine = budgetRaw ? budgetRaw.map(scaleVal) : null;

    const isDark = document.body.classList.contains('dark-mode');
    const tickColor = isDark ? '#94a3b8' : '#64748b';
    const gridColor = isDark ? 'rgba(255,255,255,0.06)' : '#f1f5f9';

    const datasets = [
      {
        label: 'Chi tiêu thực tế',
        data: actualExpenses,
        rawSeries: actualRaw,
        borderColor: '#ef4444',
        backgroundColor: 'rgba(239,68,68,0.15)',
        tension: 0.25,
        fill: false,
        pointRadius: 4
      },
      {
        label: 'Dự báo thống kê',
        data: forecastPoints,
        rawSeries: forecastRaw,
        borderColor: '#3b82f6',
        backgroundColor: 'rgba(59,130,246,0.2)',
        borderDash: [6, 4],
        tension: 0.2,
        fill: false,
        pointRadius: 5
      }
    ];

    if (budgetLine) {
      datasets.push({
        label: 'Ngân sách tham chiếu',
        data: budgetLine,
        rawSeries: budgetRaw,
        borderColor: '#f59e0b',
        borderDash: [4, 4],
        pointRadius: 0,
        fill: false
      });
    }

    s3State.forecastChart = new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: tickColor } },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const rawVal = ctx.dataset?.rawSeries?.[ctx.dataIndex];
                const vnd = rawVal !== undefined && rawVal !== null ? rawVal : (ctx.parsed.y * rate);
                return `${ctx.dataset.label}: ${C().formatMoney(vnd)}`;
              }
            }
          }
        },
        scales: {
          x: { ticks: { color: tickColor }, grid: { display: false } },
          y: {
            beginAtZero: true,
            ticks: {
              color: tickColor,
              callback: (v) => C().formatAxisTick(v)
            },
            grid: { color: gridColor }
          }
        }
      }
    });
  }

  // ================= VIEW 9: PERSONAL FINANCE AI ASSISTANT =================
  function formatConvTime(tsStr) {
    if (!tsStr) return '';
    const iso = tsStr.includes('T') ? tsStr : `${tsStr.replace(' ', 'T')}Z`;
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return String(tsStr).slice(0, 16);
    return dt.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  function normSearchText(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .trim();
  }

  function renderConversationList(conversations) {
    const listEl = document.getElementById('aiConversationList');
    const countBadge = document.getElementById('aiConvCountBadge');
    const allConvs = Array.isArray(conversations) ? conversations : [];
    const { escapeHtml } = C();
    if (countBadge) countBadge.textContent = String(allConvs.length);
    if (!listEl) return;

    const qNorm = normSearchText(s3State.convSearchQuery);
    const filtered = qNorm
      ? allConvs.filter(c => {
          const hay = `${normSearchText(c.title)} ${normSearchText(c.lastMessagePreview)}`;
          return hay.includes(qNorm);
        })
      : allConvs;

    if (allConvs.length === 0) {
      listEl.innerHTML = `<div class="ai-conv-empty">
        <p class="text-muted" style="font-size:12.5px;margin:0;">Chưa có hội thoại nào. Hãy gửi câu hỏi đầu tiên hoặc bấm "+ Cuộc trò chuyện mới".</p>
      </div>`;
      return;
    }

    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="ai-conv-empty">
        <p class="text-muted" style="font-size:12.5px;margin:0;">Không tìm thấy cuộc trò chuyện nào khớp với "${escapeHtml(s3State.convSearchQuery)}".</p>
      </div>`;
      return;
    }

    listEl.innerHTML = filtered.map(c => {
      const isActive = Number(c.id) === Number(s3State.conversationId);
      const timeLabel = formatConvTime(c.updatedAt || c.createdAt);
      const countText = `${Number(c.messageCount || 0)} tin nhắn`;
      return `<div class="ai-conv-item ${isActive ? 'active' : ''}" data-conv-id="${c.id}">
        <button type="button" class="ai-conv-select-btn" data-select-conv="${c.id}" aria-current="${isActive ? 'true' : 'false'}">
          <div class="ai-conv-title">${escapeHtml(c.title || 'Cuộc trò chuyện')}</div>
          <div class="ai-conv-meta">
            <span>${escapeHtml(timeLabel)}</span>
            <span>• ${escapeHtml(countText)}</span>
          </div>
        </button>
        <button type="button" class="ai-conv-del-btn" data-delete-conv="${c.id}" data-conv-title="${escapeHtml(c.title || 'Cuộc trò chuyện')}" title="Xóa cuộc trò chuyện" aria-label="Xóa ${escapeHtml(c.title || 'cuộc trò chuyện')}">✕</button>
      </div>`;
    }).join('');
  }

  async function renderAssistantView(explicitConvId = undefined) {
    const mainFeed = document.getElementById('aiChatFeed');
    const floatFeed = document.getElementById('aiFloatFeed');
    const titleEl = document.getElementById('aiActiveConvTitle');
    const floatTitleEl = document.getElementById('aiFloatConvTitle');
    const metaEl = document.getElementById('aiActiveConvMeta');
    if (!mainFeed && !floatFeed) return;

    const targetConvId = explicitConvId !== undefined ? explicitConvId : s3State.conversationId;
    try {
      const [convData, histData] = await Promise.all([
        C().apiRequest('/api/ai/assistant/conversations'),
        C().apiRequest(`/api/ai/assistant/history${targetConvId ? `?conversationId=${encodeURIComponent(targetConvId)}` : ''}`).catch(async (err) => {
          if (targetConvId) {
            return C().apiRequest('/api/ai/assistant/history');
          }
          throw err;
        })
      ]);

      s3State.conversations = Array.isArray(convData.conversations) ? convData.conversations : [];
      s3State.conversationId = histData.conversationId || (s3State.conversations[0]?.id ?? null);
      s3State.currentMessages = Array.isArray(histData.messages) ? histData.messages : [];
      if (typeof C().saveUserPreferences === 'function') {
        C().saveUserPreferences({ aiConversationId: s3State.conversationId });
      }

      const activeTitle = histData.title || 'Trợ lý tài chính FiNote';
      if (titleEl) titleEl.textContent = activeTitle;
      if (floatTitleEl) floatTitleEl.textContent = activeTitle;
      if (metaEl) {
        metaEl.textContent = histData.updatedAt ? `Cập nhật: ${formatConvTime(histData.updatedAt)}` : '';
      }

      renderConversationList(s3State.conversations);
      renderChatMessages(s3State.currentMessages);
    } catch (err) {
      C().showToast('Không thể tải lịch sử chat AI: ' + err.message, true);
    }
  }

  const INTENT_LABELS_VI = {
    summary: 'Tổng kết tài chính',
    category_spending: 'Cơ cấu danh mục',
    budget: 'Theo dõi ngân sách',
    goals: 'Mục tiêu tiết kiệm',
    compare: 'So sánh các kỳ',
    forecast: 'Dự báo cuối kỳ',
    habits_anomalies: 'Thói quen & Bất thường',
    transactions: 'Lịch sử giao dịch',
    security_refusal: 'Bảo mật dữ liệu',
    action_refusal: 'Chế độ chỉ đọc',
    investment_disclaimer: 'Phạm vi hỗ trợ',
    off_topic: 'Ngoài phạm vi'
  };

  function splitStructuredReply(text) {
    const clean = String(text || '').trim();
    if (!clean) return { headline: '', body: '' };
    const lines = clean.split(/\n+/).map(l => l.trim()).filter(Boolean);
    if (lines.length >= 2) {
      return { headline: lines[0], body: lines.slice(1).join('\n') };
    }
    const dotIdx = clean.search(/[.!?]\s+/);
    if (dotIdx > 12 && dotIdx < 130) {
      return {
        headline: clean.slice(0, dotIdx + 1).trim(),
        body: clean.slice(dotIdx + 1).trim()
      };
    }
    return { headline: clean, body: '' };
  }

  function buildChatMessagesHtml(messages, compact = false) {
    const { escapeHtml } = C();
    if (!messages || !messages.length) {
      return `
        <div class="ai-chat-welcome${compact ? ' compact' : ''}">
          <div class="ai-chat-welcome-icon" aria-hidden="true">🤖</div>
          <h3 class="ai-chat-welcome-title">Xin chào! Tôi là Trợ lý Tài chính FiNote</h3>
          <p class="text-muted">Mọi câu trả lời đều trích xuất trực tiếp từ dữ liệu thu/chi, ngân sách và mục tiêu tiết kiệm của bạn.${compact ? ' Bạn có thể mở rộng sang trang AI Assistant để xem lịch sử đầy đủ.' : ' Chọn một câu hỏi gợi ý phía trên hoặc nhập nội dung bên dưới.'}</p>
        </div>
      `;
    }

    return messages.map(m => {
      if (m.role === 'user') {
        return `
          <div class="ai-msg-row user">
            <div class="ai-msg-bubble">
              <div class="ai-msg-role-tag user">Bạn</div>
              <div>${escapeHtml(m.content)}</div>
            </div>
            <div class="ai-avatar-pill user" aria-hidden="true">Tôi</div>
          </div>
        `;
      }

      const vm = m.verifiedMetrics || {};
      const cards = Array.isArray(vm.metricCards) ? vm.metricCards : [];
      const links = Array.isArray(vm.followUpLinks) ? vm.followUpLinks : [];
      const intentLabel = INTENT_LABELS_VI[m.intent || vm.intent] || 'Phân tích dữ liệu';
      const { headline, body } = splitStructuredReply(m.content);
      const sourceNote = m.provider === 'local-analytics'
        ? 'Dữ liệu xác thực FiNote • Chỉ đọc'
        : `FiNote + ${escapeHtml(m.provider || 'AI')} • Chỉ đọc`;

      const cardsHtml = cards.length
        ? `<div class="ai-msg-cards">${cards.map(c => `<div class="ai-metric-chip"><span>${escapeHtml(c.label)}: </span><span class="val ${escapeHtml(c.tone || '')}">${escapeHtml(c.value)}</span></div>`).join('')}</div>`
        : '';
      const linksHtml = links.length
        ? `<div class="ai-msg-links">${links.map(l => `<button type="button" class="btn-chip-subtle" data-ai-nav="${escapeHtml(l.view)}">${escapeHtml(l.label)} →</button>`).join('')}</div>`
        : '';

      return `
        <div class="ai-msg-row assistant">
          <div class="ai-avatar-pill assistant" aria-hidden="true">🤖</div>
          <div class="ai-msg-bubble">
            <div class="ai-chat-card-head">
              <span class="ai-chat-intent-pill">${escapeHtml(intentLabel)}</span>
              <span class="ai-chat-readonly-note">${sourceNote}</span>
            </div>
            ${headline ? `<div class="ai-chat-headline">${escapeHtml(headline)}</div>` : ''}
            ${cardsHtml}
            ${body ? `<div class="ai-chat-commentary">${escapeHtml(body)}</div>` : ''}
            ${linksHtml}
          </div>
        </div>
      `;
    }).join('');
  }

  function renderChatMessages(messages) {
    s3State.currentMessages = Array.isArray(messages) ? messages : [];
    const mainFeed = document.getElementById('aiChatFeed');
    const floatFeed = document.getElementById('aiFloatFeed');
    if (mainFeed) {
      mainFeed.innerHTML = buildChatMessagesHtml(s3State.currentMessages, false);
      mainFeed.scrollTop = mainFeed.scrollHeight;
    }
    if (floatFeed) {
      floatFeed.innerHTML = buildChatMessagesHtml(s3State.currentMessages, true);
      floatFeed.scrollTop = floatFeed.scrollHeight;
    }
  }

  function appendOptimisticNodesToFeeds(text) {
    [document.getElementById('aiChatFeed'), document.getElementById('aiFloatFeed')].forEach(feed => {
      if (!feed) return;
      feed.querySelector('.ai-chat-welcome, .ai-chat-empty')?.remove();
      feed.querySelectorAll('.ai-msg-row.error').forEach(el => el.remove());

      const userNode = document.createElement('div');
      userNode.className = 'ai-msg-row user';
      userNode.innerHTML = `<div class="ai-msg-bubble"><div class="ai-msg-role-tag user">Bạn</div><div>${C().escapeHtml(text)}</div></div><div class="ai-avatar-pill user" aria-hidden="true">Tôi</div>`;
      feed.appendChild(userNode);

      const loadNode = document.createElement('div');
      loadNode.className = 'ai-msg-row assistant ai-loading-row';
      loadNode.setAttribute('aria-live', 'polite');
      loadNode.innerHTML = `<div class="ai-avatar-pill assistant" aria-hidden="true">🤖</div>
        <div class="ai-msg-bubble ai-typing-bubble">
          <span class="ai-typing-dots" aria-hidden="true"><span></span><span></span><span></span></span>
          <span>Đang truy xuất & tính toán số liệu tài chính...</span>
        </div>`;
      feed.appendChild(loadNode);
      feed.scrollTop = feed.scrollHeight;
    });
  }

  async function sendAssistantQuestion(questionText, source = 'main') {
    if (s3State.sendingChat) return;
    const mainInput = document.getElementById('aiChatInput');
    const floatInput = document.getElementById('aiFloatInput');
    const activeInput = source === 'float' ? floatInput : mainInput;
    const sendBtns = [document.getElementById('btnSendAiChat'), document.getElementById('btnSendAiFloat')].filter(Boolean);
    const chipBtns = Array.from(document.querySelectorAll('.ai-prompt-chip, .ai-float-prompt-chip'));

    const rawText = questionText !== undefined
      ? String(questionText || '')
      : String(activeInput ? activeInput.value : '');
    const text = rawText.trim();
    if (!text) {
      if (questionText === undefined) {
        C().showToast('Vui lòng nhập câu hỏi cho Trợ lý AI.', true);
        if (activeInput) activeInput.focus();
      }
      return;
    }

    s3State.sendingChat = true;
    if (source === 'float' && floatInput) floatInput.value = '';
    else if (mainInput) mainInput.value = '';
    sendBtns.forEach(btn => {
      btn.disabled = true;
      btn.dataset.origLabel = btn.textContent;
      btn.textContent = btn.id === 'btnSendAiFloat' ? '...' : 'Đang phân tích...';
    });
    chipBtns.forEach(btn => { btn.disabled = true; });

    appendOptimisticNodesToFeeds(text);

    try {
      const reply = await C().apiRequest('/api/ai/assistant/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: text,
          conversationId: s3State.conversationId,
          referenceMonth: C().state.currentMonth || C().getCurrentMonthStr()
        })
      });
      s3State.conversationId = reply.conversationId;
      await renderAssistantView();
    } catch (err) {
      [document.getElementById('aiChatFeed'), document.getElementById('aiFloatFeed')].forEach(feed => {
        if (!feed) return;
        feed.querySelector('.ai-loading-row')?.remove();
        const errNode = document.createElement('div');
        errNode.className = 'ai-msg-row assistant error';
        errNode.innerHTML = `<div class="ai-avatar-pill assistant" aria-hidden="true">🤖</div>
          <div class="ai-msg-bubble ai-msg-error-card">
            <div class="ai-chat-card-head">
              <span class="ai-chat-intent-pill err">Lỗi xử lý</span>
              <span class="ai-chat-readonly-note">Kết nối gián đoạn</span>
            </div>
            <div class="ai-chat-headline">Không thể phân tích câu hỏi lúc này</div>
            <div class="ai-chat-commentary">${C().escapeHtml(err.message || 'Vui lòng thử lại sau ít phút.')}</div>
            <div class="ai-chat-error-actions">
              <button type="button" class="btn-outline-sm btn-ai-retry" data-retry-question="${C().escapeHtml(text)}">↻ Thử lại câu hỏi</button>
            </div>
          </div>`;
        feed.appendChild(errNode);
        feed.scrollTop = feed.scrollHeight;
      });
      C().showToast(err.message, true);
    } finally {
      s3State.sendingChat = false;
      sendBtns.forEach(btn => {
        btn.disabled = false;
        btn.textContent = btn.dataset.origLabel || (btn.id === 'btnSendAiFloat' ? 'Gửi' : 'Gửi câu hỏi');
      });
      chipBtns.forEach(btn => { btn.disabled = false; });
      if (activeInput) activeInput.focus();
    }
  }

  // ================= EVENT WIRING =================
  async function handleAnomalyActionClick(e) {
    const btn = e.target.closest('[data-anomaly-action]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const nextStatus = btn.dataset.anomalyAction;
    try {
      await C().apiRequest(`/api/ai/anomalies/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus })
      });
      C().showToast(nextStatus === 'read' ? 'Đã đánh dấu đã đọc.' : (nextStatus === 'dismissed' ? 'Đã bỏ qua cảnh báo.' : 'Đã mở lại cảnh báo.'));
      if (C().state.activeView === 'dashboard') {
        await renderDashboardAiWidgets(C().state.currentMonth);
      } else if (C().state.activeView === 'ai-insights') {
        await renderInsightsView();
      }
      if (C().updateHeaderNotifications) {
        await C().updateHeaderNotifications(null, null, C().state.currentMonth || C().getCurrentMonthStr());
      }
    } catch (err) {
      C().showToast(err.message, true);
    }
  }

  function init() {
    populateQuarterOptions();

    document.getElementById('dashAiAnomaliesPreview')?.addEventListener('click', handleAnomalyActionClick);
    document.getElementById('aiAnomalyList')?.addEventListener('click', handleAnomalyActionClick);

    document.getElementById('aiPeriodTypeSelect')?.addEventListener('change', (e) => {
      s3State.periodType = e.target.value;
      s3State.periodKey = s3State.periodType === 'month'
        ? (document.getElementById('aiInsightMonthInput')?.value || C().state.currentMonth || C().getCurrentMonthStr())
        : (document.getElementById('aiInsightQuarterSelect')?.value || `${new Date().getFullYear()}-Q1`);
      renderInsightsView();
    });

    document.getElementById('aiInsightMonthInput')?.addEventListener('change', (e) => {
      if (e.target.value) {
        s3State.periodKey = e.target.value;
        renderInsightsView();
      }
    });

    document.getElementById('aiInsightQuarterSelect')?.addEventListener('change', (e) => {
      if (e.target.value) {
        s3State.periodKey = e.target.value;
        renderInsightsView();
      }
    });

    document.getElementById('aiAnomalyFilterSelect')?.addEventListener('change', (e) => {
      s3State.anomalyStatusFilter = e.target.value;
      renderInsightsView();
    });

    const refreshAllInsightsAndBell = async () => {
      await renderInsightsView();
      if (C().updateHeaderNotifications) {
        await C().updateHeaderNotifications(null, null, C().state.currentMonth || C().getCurrentMonthStr());
      }
    };
    document.getElementById('btnRefreshAiInsights')?.addEventListener('click', refreshAllInsightsAndBell);
    document.getElementById('btnScanAnomalies')?.addEventListener('click', refreshAllInsightsAndBell);
    document.getElementById('btnGoAiAssistantFromInsights')?.addEventListener('click', () => C().switchView('ai-assistant'));

    // Assistant Chat Listeners (IME-safe Enter per modern-web-guidance)
    document.querySelectorAll('.ai-prompt-chip').forEach(btn => {
      btn.addEventListener('click', () => sendAssistantQuestion(btn.dataset.prompt));
    });

    const aiChatInputEl = document.getElementById('aiChatInput');
    if (aiChatInputEl) {
      aiChatInputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) {
          e.preventDefault();
        }
      });
    }

    document.getElementById('aiChatForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      sendAssistantQuestion();
    });

    document.getElementById('aiChatFeed')?.addEventListener('click', (e) => {
      const navBtn = e.target.closest('[data-ai-nav]');
      if (navBtn) {
        C().switchView(navBtn.dataset.aiNav);
        return;
      }
      const retryBtn = e.target.closest('.btn-ai-retry');
      if (retryBtn && retryBtn.dataset.retryQuestion) {
        sendAssistantQuestion(retryBtn.dataset.retryQuestion);
      }
    });

    async function createNewConversation(source = 'main') {
      try {
        const res = await C().apiRequest('/api/ai/assistant/conversations', {
          method: 'POST',
          body: JSON.stringify({ title: 'Cuộc trò chuyện mới' })
        });
        if (res.conversation && res.conversation.id) {
          s3State.conversationId = res.conversation.id;
          s3State.convSearchQuery = '';
          const searchInput = document.getElementById('aiConvSearchInput');
          if (searchInput) searchInput.value = '';
          await renderAssistantView(res.conversation.id);
          const focusTarget = source === 'float'
            ? document.getElementById('aiFloatInput')
            : document.getElementById('aiChatInput');
          focusTarget?.focus();
        }
      } catch (err) {
        C().showToast('Không thể tạo cuộc trò chuyện mới: ' + err.message, true);
      }
    }

    document.getElementById('btnNewAiChat')?.addEventListener('click', () => createNewConversation('main'));
    document.getElementById('btnAiFloatNewChat')?.addEventListener('click', () => createNewConversation('float'));

    document.getElementById('aiConvSearchInput')?.addEventListener('input', (e) => {
      s3State.convSearchQuery = e.target.value || '';
      renderConversationList(s3State.conversations);
    });

    // Floating Hybrid AI Bubble Controls
    async function openFloatingPanel() {
      const panel = document.getElementById('aiFloatingPanel');
      const launcher = document.getElementById('aiFloatingBtn');
      if (!panel || !launcher) return;
      s3State.floatingOpen = true;
      panel.hidden = false;
      launcher.setAttribute('aria-expanded', 'true');
      await renderAssistantView();
      document.getElementById('aiFloatInput')?.focus();
    }

    function closeFloatingPanel({ restoreFocus = false } = {}) {
      const panel = document.getElementById('aiFloatingPanel');
      const launcher = document.getElementById('aiFloatingBtn');
      if (panel) panel.hidden = true;
      if (launcher) {
        launcher.setAttribute('aria-expanded', 'false');
        if (restoreFocus && !launcher.closest('[hidden]')) launcher.focus();
      }
      s3State.floatingOpen = false;
    }

    document.getElementById('aiFloatingBtn')?.addEventListener('click', () => {
      if (s3State.floatingOpen) closeFloatingPanel({ restoreFocus: false });
      else openFloatingPanel();
    });
    document.getElementById('btnAiFloatMinimize')?.addEventListener('click', () => closeFloatingPanel({ restoreFocus: true }));
    document.getElementById('btnAiFloatClose')?.addEventListener('click', () => closeFloatingPanel({ restoreFocus: true }));
    document.getElementById('btnAiFloatExpand')?.addEventListener('click', () => {
      const activeConv = s3State.conversationId;
      closeFloatingPanel({ restoreFocus: false });
      s3State.conversationId = activeConv;
      C().switchView('ai-assistant');
    });

    const aiFloatInputEl = document.getElementById('aiFloatInput');
    if (aiFloatInputEl) {
      aiFloatInputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) {
          e.preventDefault();
        }
      });
    }
    document.getElementById('aiFloatForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      sendAssistantQuestion(undefined, 'float');
    });
    document.getElementById('aiFloatPrompts')?.addEventListener('click', (e) => {
      const chip = e.target.closest('.ai-float-prompt-chip');
      if (chip) sendAssistantQuestion(chip.dataset.prompt, 'float');
    });
    document.getElementById('aiFloatFeed')?.addEventListener('click', (e) => {
      const navBtn = e.target.closest('[data-ai-nav]');
      if (navBtn) {
        closeFloatingPanel({ restoreFocus: false });
        C().switchView(navBtn.dataset.aiNav);
        return;
      }
      const retryBtn = e.target.closest('.btn-ai-retry');
      if (retryBtn && retryBtn.dataset.retryQuestion) {
        sendAssistantQuestion(retryBtn.dataset.retryQuestion, 'float');
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && s3State.floatingOpen) {
        closeFloatingPanel({ restoreFocus: true });
      }
    });

    document.getElementById('aiConversationList')?.addEventListener('click', async (e) => {
      const delBtn = e.target.closest('[data-delete-conv]');
      if (delBtn) {
        const convId = Number(delBtn.dataset.deleteConv);
        const convTitle = delBtn.dataset.convTitle || 'cuộc trò chuyện này';
        const doDelete = async () => {
          try {
            await C().apiRequest(`/api/ai/assistant/history?conversationId=${convId}`, { method: 'DELETE' });
            if (Number(s3State.conversationId) === convId) {
              s3State.conversationId = null;
            }
            await renderAssistantView();
            C().showToast('Đã xóa cuộc trò chuyện.');
          } catch (err) {
            C().showToast('Lỗi xóa cuộc trò chuyện: ' + err.message, true);
          }
        };
        if (typeof C().confirmAction === 'function') {
          C().confirmAction({
            title: 'Xóa cuộc trò chuyện?',
            message: `Toàn bộ tin nhắn trong "${convTitle}" sẽ bị xóa khỏi lịch sử tài khoản của bạn.`,
            confirmLabel: 'Xóa hội thoại',
            onConfirm: doDelete
          });
        } else {
          await doDelete();
        }
        return;
      }

      const selectBtn = e.target.closest('[data-select-conv]');
      if (selectBtn) {
        const convId = Number(selectBtn.dataset.selectConv);
        if (convId && convId !== Number(s3State.conversationId)) {
          await renderAssistantView(convId);
        }
      }
    });

    document.getElementById('btnClearAiChat')?.addEventListener('click', () => {
      const doClearAll = async () => {
        try {
          await C().apiRequest('/api/ai/assistant/history', { method: 'DELETE' });
          s3State.conversationId = null;
          s3State.conversations = [];
          if (typeof C().saveUserPreferences === 'function') {
            C().saveUserPreferences({ aiConversationId: null });
          }
          await renderAssistantView(null);
          C().showToast('Đã xóa toàn bộ lịch sử trò chuyện AI.');
        } catch (err) {
          C().showToast(err.message, true);
        }
      };

      if (typeof C().confirmAction === 'function') {
        C().confirmAction({
          title: 'Xóa toàn bộ lịch sử AI Assistant?',
          message: 'Tất cả các cuộc trò chuyện và tin nhắn đã lưu với Trợ lý AI sẽ bị xóa vĩnh viễn.',
          confirmLabel: 'Xóa tất cả',
          onConfirm: doClearAll
        });
      } else {
        doClearAll();
      }
    });
  }

  function onViewChange(viewName) {
    const floatRoot = document.getElementById('aiFloatingRoot');
    const floatPanel = document.getElementById('aiFloatingPanel');
    const launcher = document.getElementById('aiFloatingBtn');
    const onFullAssistant = viewName === 'ai-assistant';
    if (floatRoot) {
      floatRoot.hidden = onFullAssistant;
    }
    if (onFullAssistant) {
      s3State.floatingOpen = false;
      if (floatPanel) floatPanel.hidden = true;
      if (launcher) launcher.setAttribute('aria-expanded', 'false');
    }
  }

  function setActiveConversationId(id) {
    s3State.conversationId = id ? Number(id) : null;
  }

  function resetSessionState() {
    s3State.conversationId = null;
    s3State.conversations = [];
    s3State.currentMessages = [];
    s3State.convSearchQuery = '';
    s3State.floatingOpen = false;
    const searchInput = document.getElementById('aiConvSearchInput');
    if (searchInput) searchInput.value = '';
    const floatPanel = document.getElementById('aiFloatingPanel');
    const launcher = document.getElementById('aiFloatingBtn');
    if (floatPanel) floatPanel.hidden = true;
    if (launcher) launcher.setAttribute('aria-expanded', 'false');
    renderChatMessages([]);
    const listEl = document.getElementById('aiConversationList');
    if (listEl) listEl.innerHTML = '';
  }

  function onThemeChange(isDark) {
    if (!s3State.forecastChart) return;
    const tickColor = isDark ? '#94a3b8' : '#64748b';
    const gridColor = isDark ? 'rgba(255,255,255,0.06)' : '#f1f5f9';
    s3State.forecastChart.options.scales.x.ticks.color = tickColor;
    s3State.forecastChart.options.scales.y.ticks.color = tickColor;
    s3State.forecastChart.options.scales.y.grid.color = gridColor;
    s3State.forecastChart.options.plugins.legend.labels.color = tickColor;
    s3State.forecastChart.update();
  }

  window.Stage3AI = {
    init,
    renderDashboardAiWidgets,
    renderInsightsView,
    renderAssistantView,
    setActiveConversationId,
    resetSessionState,
    onViewChange,
    onThemeChange
  };
})();
