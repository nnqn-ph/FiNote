// FiNote Stage 2 Frontend Modules:
// 1. Budgets (Monthly & Category Budgets + Alerts)
// 2. Savings Goals & Contributions (Internal vs Linked Expense)
// 3. Recurring Transactions (Schedules + Execution History)
// 4. Advanced Financial Reports (Time Periods + Category Donut + Drilldown + Trend Insights)
// 5. Export (CSV, Excel .xlsx, PDF) & Import (Preview + Duplicate Detection + Commit)

(function () {
  const C = () => window.FiNoteCore;

  const s2State = {
    budgetMonth: null,
    budgetChart: null,
    goalFilterStatus: 'all',
    activeGoalId: null,
    recurringType: 'expense',
    reportPeriod: 'month',
    reportMonth: null,
    reportFromDate: '',
    reportToDate: '',
    donutChart: null,
    pendingDeleteFn: null,
    importPreviewData: null
  };

  function confirmStage2Delete(title, message, onConfirm) {
    document.getElementById('stage2DelTitle').textContent = title;
    document.getElementById('stage2DelText').textContent = message;
    s2State.pendingDeleteFn = onConfirm;
    C().openDialog('stage2DeleteModal');
  }

  // ================= DASHBOARD PREVIEWS =================
  function renderDashboardPreviews(dashData) {
    const budgetsEl = document.getElementById('dashBudgetsPreview');
    const goalsEl = document.getElementById('dashGoalsPreview');
    const { formatMoney, escapeHtml } = C();

    if (budgetsEl) {
      const list = dashData.categoryBudgetsPreview || [];
      if (list.length === 0) {
        budgetsEl.innerHTML = '<p class="text-muted" style="font-size:13px;">Chưa thiết lập ngân sách danh mục cho tháng này.</p>';
      } else {
        budgetsEl.innerHTML = list.map(b => {
          const barCls = b.status === 'exceeded' ? 'danger' : (b.status === 'warning' ? 'warn' : '');
          return `
            <div class="budget-item-card" style="padding: 10px 12px;">
              <div class="budget-item-top" style="margin-bottom: 4px;">
                <span style="font-weight:700; font-size:13px;">${escapeHtml(b.categoryName)}</span>
                <span class="status-pill ${b.status}">${b.percent}%</span>
              </div>
              <div class="kpi-budget-bar-track">
                <div class="kpi-budget-bar-fill ${barCls}" style="width: ${Math.min(100, b.percent)}%;"></div>
              </div>
              <div class="budget-item-numbers">
                <span>Đã chi: ${formatMoney(b.spentAmount)}</span>
                <span>Hạn mức: ${formatMoney(b.limitAmount)}</span>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    if (goalsEl) {
      const goals = dashData.activeGoalsPreview || [];
      if (goals.length === 0) {
        goalsEl.innerHTML = '<p class="text-muted" style="font-size:13px;">Chưa có mục tiêu tiết kiệm đang thực hiện.</p>';
      } else {
        goalsEl.innerHTML = goals.map(g => `
          <div class="budget-item-card" style="padding: 10px 12px;">
            <div class="budget-item-top" style="margin-bottom: 4px;">
              <span style="font-weight:700; font-size:13px;">${escapeHtml(g.icon)} ${escapeHtml(g.name)}</span>
              <span class="status-pill ${g.status}">${g.progressPercent}%</span>
            </div>
            <div class="kpi-budget-bar-track">
              <div class="kpi-budget-bar-fill" style="width: ${Math.min(100, g.progressPercent)}%;"></div>
            </div>
            <div class="budget-item-numbers">
              <span>${formatMoney(g.saved_amount)} / ${formatMoney(g.target_amount)}</span>
              <span>Còn thiếu: ${formatMoney(g.remainingAmount)}</span>
            </div>
          </div>
        `).join('');
      }
    }
  }

  // ================= 1. BUDGETS MODULE =================
  function shiftMonthStr(monthStr, delta) {
    const [y, m] = monthStr.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  async function renderBudgets() {
    const core = C();
    if (!s2State.budgetMonth) s2State.budgetMonth = core.state.currentMonth || core.getCurrentMonthStr();
    const month = s2State.budgetMonth;
    document.getElementById('budgetMonthDisplay').textContent = core.formatMonthLabel(month);

    const catContainer = document.getElementById('categoryBudgetsContainer');
    catContainer.innerHTML = '<p class="loading-text">Đang tải dữ liệu ngân sách...</p>';

    try {
      const data = await core.apiRequest(`/api/budgets?month=${encodeURIComponent(month)}`);
      renderBudgetSummaryUI(data);
    } catch (err) {
      catContainer.innerHTML = `<p class="field-error">${core.escapeHtml(err.message)}</p>`;
      core.showToast(err.message, true);
    }
  }

  function renderBudgetSummaryUI(data) {
    const { formatMoney, escapeHtml, getCategoryMeta } = C();
    const mb = data.monthlyBudget;

    // Alerts banner
    const alertBanner = document.getElementById('budgetAlertsBanner');
    const alertList = document.getElementById('budgetAlertsList');
    const markBannerBtn = document.getElementById('btnMarkAlertsRead');
    if (data.alerts && data.alerts.length > 0) {
      alertBanner.style.display = 'block';
      alertList.innerHTML = data.alerts.map(a => `
        <div class="notif-item warn">
          <strong>${escapeHtml(a.target_name)}</strong>: Đã sử dụng <strong>${a.usage_percent}%</strong> (đạt ngưỡng cảnh báo ${a.threshold}%).
        </div>
      `).join('');
      if (markBannerBtn) {
        const hasUnread = Number(data.unreadAlertCount || 0) > 0;
        markBannerBtn.disabled = !hasUnread;
        markBannerBtn.textContent = hasUnread ? 'Đánh dấu đã xem' : 'Đã xem ✓';
      }
    } else {
      alertBanner.style.display = 'none';
    }

    // Monthly KPI cards
    document.getElementById('budgetTotalLimitVal').textContent = data.hasMonthlyBudget
      ? formatMoney(mb.limitAmount)
      : 'Chưa thiết lập';
    document.getElementById('budgetAllocatedHint').textContent =
      `Tổng phân bổ theo danh mục: ${formatMoney(mb.allocatedCategoryTotal)}`;
    document.getElementById('budgetMonthlyActions').style.display = data.hasMonthlyBudget ? 'block' : 'none';

    document.getElementById('budgetTotalSpentVal').textContent = formatMoney(mb.spentAmount);
    document.getElementById('budgetMonthlyStatusBadge').innerHTML =
      `<span class="status-pill ${mb.status}">${escapeHtml(mb.statusLabel)}</span>`;

    const remEl = document.getElementById('budgetTotalRemainingVal');
    const mainBarWrap = document.getElementById('budgetMainBarWrap');
    if (data.hasMonthlyBudget && mb.limitAmount > 0) {
      remEl.textContent = formatMoney(mb.remainingAmount);
      remEl.className = 'kpi-card-value ' + (mb.remainingAmount < 0 ? 'kpi-negative' : 'kpi-positive');
      mainBarWrap.style.display = 'block';
      const fill = document.getElementById('budgetMainBarFill');
      fill.style.width = `${Math.min(100, mb.percent)}%`;
      fill.className = 'kpi-budget-bar-fill' + (mb.status === 'exceeded' ? ' danger' : (mb.status === 'warning' ? ' warn' : ''));
      document.getElementById('budgetMainBarText').textContent = `${mb.percent}% tổng ngân sách tháng`;
    } else {
      remEl.textContent = '—';
      remEl.className = 'kpi-card-value';
      mainBarWrap.style.display = 'none';
    }

    // Category Budgets List
    const container = document.getElementById('categoryBudgetsContainer');
    if (!data.categories || data.categories.length === 0) {
      container.innerHTML = `
        <div class="empty-state-box">
          <div style="font-size: 1.75rem; margin-bottom: 6px;" aria-hidden="true">📊</div>
          <p><strong>Chưa có ngân sách danh mục nào cho ${C().formatMonthLabel(data.month)}</strong></p>
          <p>Thiết lập hạn mức từng danh mục hoặc sao chép nhanh từ tháng trước để theo dõi chi tiêu.</p>
          <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
            <button type="button" class="btn-chip-subtle" id="btnEmptyCopyPrevBudget">📋 Sao chép tháng trước</button>
            <button type="button" class="btn-add-transaction" id="btnEmptyAddCatBudget">+ Thêm ngân sách</button>
          </div>
        </div>`;
      document.getElementById('btnEmptyCopyPrevBudget')?.addEventListener('click', () => document.getElementById('btnCopyPrevBudget')?.click());
      document.getElementById('btnEmptyAddCatBudget')?.addEventListener('click', () => openBudgetModal('category'));
    } else {
      container.innerHTML = data.categories.map(cb => {
        const meta = getCategoryMeta(cb.categoryName);
        const stateCls = cb.status === 'exceeded' ? 'exceeded' : (cb.status === 'warning' ? 'warning' : 'safe');
        const clampedVal = Math.max(0, Math.min(100, Number(cb.percent) || 0));
        return `
          <article class="budget-item-card budget-item-card--${stateCls}">
            <div class="budget-item-top">
              <div class="budget-item-left">
                <div class="cat-avatar ${meta.colorClass}" style="${meta.avatarStyle || ''} width:34px; height:34px; font-size:15px;">
                  ${meta.icon}
                </div>
                <div>
                  <div style="font-weight:700;">${escapeHtml(cb.categoryName)}</div>
                  <span class="status-pill ${cb.status}">${escapeHtml(cb.statusLabel)} • ${cb.percent}%</span>
                </div>
              </div>
              <div style="display:flex; gap:6px;">
                <button type="button" class="btn-chip-subtle" data-edit-cat-budget="${cb.categoryId}" data-limit="${cb.limitAmount}">Sửa</button>
                <button type="button" class="btn-chip-subtle" style="color:var(--color-red);" data-del-cat-budget="${cb.id}" data-name="${escapeHtml(cb.categoryName)}">Xóa</button>
              </div>
            </div>
            <progress class="finote-progress ${stateCls}" max="100" value="${clampedVal}" aria-label="Tiến độ ngân sách ${escapeHtml(cb.categoryName)}: ${cb.percent}%"></progress>
            <div class="budget-item-numbers">
              <span>Đã chi: <strong>${formatMoney(cb.spentAmount)}</strong></span>
              <span>Hạn mức: <strong>${formatMoney(cb.limitAmount)}</strong></span>
              <span style="color: ${cb.remainingAmount < 0 ? 'var(--color-red)' : 'var(--color-green)'}; font-weight:700;">
                ${cb.remainingAmount < 0 ? 'Vượt:' : 'Còn lại:'} ${formatMoney(Math.abs(cb.remainingAmount))}
              </span>
            </div>
          </article>
        `;
      }).join('');
    }

    // Unbudgeted spending section
    const unbudSec = document.getElementById('unbudgetedExpensesSection');
    const unbudList = document.getElementById('unbudgetedExpensesList');
    if (data.unbudgetedExpenses && data.unbudgetedExpenses.length > 0) {
      unbudSec.style.display = 'block';
      unbudList.innerHTML = data.unbudgetedExpenses.map(u => `
        <div class="budget-item-card" style="padding: 10px 14px; display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <div>
            <strong>${escapeHtml(u.categoryName)}</strong>
            <span style="font-size:12.5px; color:var(--text-muted); margin-left:8px;">Đã chi ${formatMoney(u.spentAmount)}</span>
          </div>
          <button type="button" class="btn-chip-subtle" data-quick-cat-budget="${u.categoryId}">+ Đặt ngân sách</button>
        </div>
      `).join('');
    } else {
      unbudSec.style.display = 'none';
    }

    renderBudgetChart(data.categories || []);

    const core = C();
    const curMonth = core.state.currentMonth || core.getCurrentMonthStr();
    if (data.month === curMonth && typeof core.updateHeaderNotifications === 'function') {
      core.updateHeaderNotifications(data, null, data.month);
    }
  }

  function renderBudgetChart(categories) {
    const canvas = document.getElementById('budgetProgressChart');
    const emptyBox = document.getElementById('budgetChartEmpty');
    if (!canvas) return;
    if (s2State.budgetChart) {
      s2State.budgetChart.destroy();
      s2State.budgetChart = null;
    }
    if (!categories || categories.length === 0) {
      canvas.style.display = 'none';
      if (emptyBox) emptyBox.style.display = 'block';
      return;
    }
    canvas.style.display = 'block';
    if (emptyBox) emptyBox.style.display = 'none';

    const core = C();
    const isDark = document.body.classList.contains('dark-mode');
    const gridColor = isDark ? '#334155' : '#e2e8f0';
    const tickColor = isDark ? '#94a3b8' : '#64748b';
    const curr = core.getCurrency();
    const rate = core.EXCHANGE_RATES[curr] || 1;

    s2State.budgetChart = new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: categories.map(c => c.categoryName),
        datasets: [
          {
            label: 'Ngân sách',
            data: categories.map(c => Math.round((c.limitAmount / rate) * 100) / 100),
            backgroundColor: '#94a3b8',
            borderRadius: 6
          },
          {
            label: 'Thực chi',
            data: categories.map(c => Math.round((c.spentAmount / rate) * 100) / 100),
            backgroundColor: categories.map(c => c.status === 'exceeded' ? '#ef4444' : (c.status === 'warning' ? '#f59e0b' : '#22c55e')),
            borderRadius: 6
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: tickColor, font: { size: 12 } } },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const cat = categories[ctx.dataIndex];
                const rawVnd = ctx.datasetIndex === 0 ? cat.limitAmount : cat.spentAmount;
                return ` ${ctx.dataset.label}: ${core.formatMoney(rawVnd)}`;
              }
            }
          }
        },
        scales: {
          y: {
            beginAtZero: true,
            grid: { color: gridColor },
            ticks: { color: tickColor, callback: v => core.formatAxisTick(v) }
          },
          x: {
            grid: { display: false },
            ticks: { color: tickColor }
          }
        }
      }
    });
  }

  function openBudgetModal(mode, categoryId = null, initialAmount = '') {
    const core = C();
    core.clearFormErrors(document.getElementById('budgetForm'));
    document.getElementById('budgetFormMode').value = mode;
    const catGroup = document.getElementById('budgetCatSelectGroup');
    const catSelect = document.getElementById('budgetCategorySelect');

    if (mode === 'monthly') {
      document.getElementById('budgetModalTitle').textContent = `Tổng ngân sách ${core.formatMonthLabel(s2State.budgetMonth)}`;
      catGroup.style.display = 'none';
    } else {
      document.getElementById('budgetModalTitle').textContent = `Ngân sách danh mục (${core.formatMonthLabel(s2State.budgetMonth)})`;
      catGroup.style.display = 'block';
      const expenseCats = core.state.categories.filter(c => c.type === 'expense');
      catSelect.innerHTML = expenseCats.map(c => `<option value="${c.id}">${core.escapeHtml(c.name)}</option>`).join('');
      if (categoryId) catSelect.value = String(categoryId);
    }

    document.getElementById('budgetAmountInput').value = initialAmount !== '' ? initialAmount : '';
    core.openDialog('budgetModal');
  }

  // ================= 2. SAVINGS GOALS MODULE =================
  const GOAL_STATUS_LABELS = {
    active: 'Đang thực hiện',
    completed: 'Hoàn thành',
    paused: 'Tạm dừng',
    cancelled: 'Đã hủy'
  };

  function syncGoalFilterTab(newStatus) {
    if (!newStatus || s2State.goalFilterStatus === 'all' || s2State.goalFilterStatus === newStatus) return;
    s2State.goalFilterStatus = newStatus;
    document.querySelectorAll('.goal-filter-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.goalStatus === newStatus);
    });
  }

  async function renderGoals() {
    const core = C();
    const grid = document.getElementById('goalsCardsGrid');
    grid.innerHTML = '<p class="loading-text">Đang tải mục tiêu tiết kiệm...</p>';

    try {
      const data = await core.apiRequest(`/api/goals?status=${encodeURIComponent(s2State.goalFilterStatus)}`);
      const b = data.balance;
      document.getElementById('goalBalTotal').textContent = core.formatMoney(b.currentBalance);
      document.getElementById('goalBalSaved').textContent = core.formatMoney(b.totalGoalSaved);
      document.getElementById('goalBalSplitHint').textContent =
        `Nội bộ: ${core.formatMoney(b.internalAllocatedSavings)} • Đã ghi chi: ${core.formatMoney(b.linkedExpenseSavings)}`;
      document.getElementById('goalBalAvailable').textContent = core.formatMoney(b.availableBalance);

      if (!data.goals || data.goals.length === 0) {
        grid.innerHTML = `
          <div class="dash-card empty-state-box" style="grid-column: 1 / -1;">
            <div style="font-size: 2rem; margin-bottom: 8px;" aria-hidden="true">🎯</div>
            <p><strong>Chưa có mục tiêu tiết kiệm nào trong nhóm này</strong></p>
            <p>Tạo mục tiêu như Quỹ dự phòng, Mua laptop hoặc Du lịch để theo dõi tiến độ tích lũy mỗi tháng.</p>
            <button type="button" class="btn-add-transaction" id="btnEmptyCreateGoal">+ Tạo mục tiêu mới</button>
          </div>`;
        document.getElementById('btnEmptyCreateGoal')?.addEventListener('click', () => openGoalModal());
        return;
      }

      grid.innerHTML = data.goals.map(g => {
        const deadlineText = g.target_date
          ? (g.daysRemaining >= 0 ? `Còn ${g.daysRemaining} ngày (${core.formatDateDisplay(g.target_date)})` : `Quá hạn ${Math.abs(g.daysRemaining)} ngày`)
          : 'Không giới hạn ngày';
        const pctVal = Math.max(0, Math.min(100, Number(g.progressPercent) || 0));
        const progClass = g.status === 'completed' ? 'completed' : (g.status === 'cancelled' ? 'cancelled' : (g.status === 'paused' ? 'paused' : 'safe'));

        return `
          <article class="goal-card goal-card--${core.escapeHtml(g.status)}">
            <div class="goal-card-header">
              <div class="goal-icon-title">
                <div class="goal-emoji-badge">${core.escapeHtml(g.icon)}</div>
                <div style="min-width:0;">
                  <div class="goal-card-title">${core.escapeHtml(g.name)}</div>
                  ${g.description ? `<div class="goal-card-desc">${core.escapeHtml(g.description)}</div>` : ''}
                </div>
              </div>
              <span class="status-pill ${g.status}">${GOAL_STATUS_LABELS[g.status] || g.status}</span>
            </div>

            <div class="goal-highlight-stats">
              <div>
                <div class="goal-stat-label">Đã tích lũy</div>
                <div class="goal-stat-val saved">${core.formatMoney(g.saved_amount)}</div>
              </div>
              <div>
                <div class="goal-stat-label">Mục tiêu</div>
                <div class="goal-stat-val">${core.formatMoney(g.target_amount)}</div>
              </div>
              <div style="text-align:right;">
                <div class="goal-stat-label">Hoàn thành</div>
                <div class="goal-stat-pct ${g.status}">${g.progressPercent}%</div>
              </div>
            </div>

            <progress class="finote-progress ${progClass}" max="100" value="${pctVal}" aria-label="Tiến độ mục tiêu ${core.escapeHtml(g.name)}: ${g.progressPercent}%"></progress>

            <div class="goal-meta-row">
              <span>Còn thiếu: <strong>${core.formatMoney(g.remainingAmount)}</strong></span>
              <span>${deadlineText}</span>
            </div>

            <div class="goal-actions-row">
              ${g.status !== 'cancelled' && g.status !== 'completed' ? `<button type="button" class="btn-open-cat-form" style="padding:6px 14px;" data-goal-contrib="${g.id}">💰 Đóng góp</button>` : ''}
              <button type="button" class="btn-chip-subtle" data-goal-detail="${g.id}">Chi tiết (${g.contribCount})</button>
              <button type="button" class="btn-chip-subtle" data-goal-edit="${g.id}">Sửa</button>
              <button type="button" class="btn-chip-subtle" style="color:var(--color-red);" data-goal-del="${g.id}" data-name="${core.escapeHtml(g.name)}">Xóa</button>
            </div>
          </article>
        `;
      }).join('');
    } catch (err) {
      grid.innerHTML = `<p class="field-error">${core.escapeHtml(err.message)}</p>`;
      core.showToast(err.message, true);
    }
  }

  function openGoalModal(goal = null) {
    const core = C();
    core.clearFormErrors(document.getElementById('goalForm'));
    document.getElementById('goalFormId').value = goal ? goal.id : '';
    document.getElementById('goalModalTitle').textContent = goal ? 'Chỉnh sửa mục tiêu tiết kiệm' : 'Tạo mục tiêu tiết kiệm';
    document.getElementById('goalNameInput').value = goal ? goal.name : '';
    document.getElementById('goalDescInput').value = goal ? (goal.description || '') : '';
    document.getElementById('goalTargetInput').value = goal ? goal.target_amount : '';
    document.getElementById('goalStartDateInput').value = goal ? goal.start_date : core.getTodayDateStr();
    document.getElementById('goalTargetDateInput').value = goal ? (goal.target_date || '') : '';
    document.getElementById('goalIconSelect').value = goal ? goal.icon : '🎯';

    document.getElementById('goalInitialSavedGroup').style.display = goal ? 'none' : 'block';
    document.getElementById('goalInitialSavedInput').value = '0';
    document.getElementById('goalStatusGroup').style.display = goal ? 'block' : 'none';
    if (goal) document.getElementById('goalStatusSelect').value = goal.status;

    core.openDialog('goalModal');
  }

  async function openGoalDetail(goalId) {
    const core = C();
    s2State.activeGoalId = goalId;
    try {
      const data = await core.apiRequest(`/api/goals/${goalId}`);
      const g = data.goal;
      document.getElementById('goalDetailTitle').textContent = `${g.icon} ${g.name}`;
      document.getElementById('goalDetailSub').textContent = g.description || `Bắt đầu: ${core.formatDateDisplay(g.start_date)}`;

      const pctVal = Math.max(0, Math.min(100, Number(g.progressPercent) || 0));
      const progCls = g.status === 'completed' ? 'completed' : (g.status === 'cancelled' ? 'cancelled' : (g.status === 'paused' ? 'paused' : 'safe'));
      document.getElementById('goalDetailProgressBox').innerHTML = `
        <div class="goal-amounts-row" style="margin-bottom:8px;">
          <span>Đã tích lũy: <strong>${core.formatMoney(g.saved_amount)}</strong> / ${core.formatMoney(g.target_amount)}</span>
          <span class="status-pill ${g.status}">${GOAL_STATUS_LABELS[g.status]} (${g.progressPercent}%)</span>
        </div>
        <progress class="finote-progress ${progCls}" max="100" value="${pctVal}" style="margin-bottom:8px;" aria-label="Tiến độ mục tiêu ${g.progressPercent}%"></progress>
        <div class="goal-meta-row">
          <span>Nội bộ: ${core.formatMoney(g.internalSaved)} • Đã ghi chi: ${core.formatMoney(g.linkedSaved)}</span>
          <span>Còn thiếu: <strong>${core.formatMoney(g.remainingAmount)}</strong></span>
        </div>
      `;

      document.getElementById('btnAddContribFromDetail').style.display = (g.status === 'cancelled' || g.status === 'completed') ? 'none' : 'inline-flex';

      const listEl = document.getElementById('goalContributionsList');
      if (!data.contributions || data.contributions.length === 0) {
        listEl.innerHTML = '<div class="empty-state-box"><p>Chưa có khoản đóng góp nào cho mục tiêu này.</p></div>';
      } else {
        listEl.innerHTML = data.contributions.map(c => `
          <div class="contrib-row">
            <div>
              <div style="font-weight:700; color: var(--color-green); font-variant-numeric: tabular-nums;">+${core.formatMoney(c.amount)}</div>
              <div style="font-size:12px; color:var(--text-muted);">
                ${core.formatDateDisplay(c.date)} ${c.note ? '• ' + core.escapeHtml(c.note) : ''}
              </div>
              <span class="tx-cat-badge" style="margin-top:4px;">
                ${c.linked_transaction_id ? `🔗 Đã ghi chi tiêu (#${c.linked_transaction_id})` : '💼 Phân bổ nội bộ'}
              </span>
            </div>
            <div style="display:flex; gap:6px;">
              <button type="button" class="btn-chip-subtle" data-edit-contrib="${c.id}" data-goal-id="${g.id}" data-amount="${c.amount}" data-date="${c.date}" data-note="${core.escapeHtml(c.note || '')}" data-linked="${c.linked_transaction_id ? '1' : '0'}">Sửa</button>
              <button type="button" class="btn-chip-subtle" style="color:var(--color-red);" data-del-contrib="${c.id}" data-goal-id="${g.id}">Xóa</button>
            </div>
          </div>
        `).join('');
      }

      core.openDialog('goalDetailModal');
    } catch (err) {
      core.showToast(err.message, true);
    }
  }

  function openContributionModal(goalId, contrib = null) {
    const core = C();
    core.clearFormErrors(document.getElementById('contributionForm'));
    document.getElementById('contribGoalId').value = goalId;
    document.getElementById('contribEditId').value = contrib ? contrib.id : '';
    document.getElementById('contribModalTitle').textContent = contrib ? 'Chỉnh sửa khoản đóng góp' : 'Thêm khoản đóng góp';
    document.getElementById('contribAmountInput').value = contrib ? contrib.amount : '';
    document.getElementById('contribDateInput').value = contrib ? contrib.date : core.getTodayDateStr();
    document.getElementById('contribNoteInput').value = contrib ? (contrib.note || '') : '';

    const linkCheck = document.getElementById('contribLinkExpenseCheck');
    const linkCatGroup = document.getElementById('contribLinkCatGroup');
    const linkCatSelect = document.getElementById('contribLinkCatSelect');
    const expenseCats = core.state.categories.filter(c => c.type === 'expense');
    linkCatSelect.innerHTML = expenseCats.map(c => `<option value="${core.escapeHtml(c.name)}">${core.escapeHtml(c.name)}</option>`).join('');
    const defaultSavings = expenseCats.find(c => c.name.toLowerCase() === 'tiết kiệm');
    if (defaultSavings) linkCatSelect.value = defaultSavings.name;

    linkCheck.checked = contrib ? Boolean(contrib.linked) : false;
    linkCatGroup.style.display = linkCheck.checked ? 'block' : 'none';
    core.openDialog('contributionModal');
  }

  // ================= 3. RECURRING TRANSACTIONS MODULE =================
  const FREQ_LABELS = {
    daily: 'Hằng ngày',
    weekly: 'Hằng tuần',
    monthly: 'Hằng tháng',
    yearly: 'Hằng năm'
  };

  async function renderRecurring() {
    const core = C();
    const tbody = document.getElementById('recurringTableBody');
    const emptyBox = document.getElementById('recurringEmptyBox');
    tbody.innerHTML = '<tr><td colspan="7" class="loading-text">Đang đồng bộ lịch định kỳ...</td></tr>';

    try {
      const data = await core.apiRequest('/api/recurring');
      tbody.innerHTML = '';
      if (!data.schedules || data.schedules.length === 0) {
        emptyBox.style.display = 'block';
      } else {
        emptyBox.style.display = 'none';
        data.schedules.forEach(s => {
          const isExp = s.type === 'expense';
          const tr = document.createElement('tr');
          tr.innerHTML = `
            <td data-label="Tên lịch">
              <strong>${core.escapeHtml(s.name)}</strong>
              <span class="tx-note-sub">${core.escapeHtml(s.category_name)} • Đã chạy ${s.execution_count || 0} lần</span>
            </td>
            <td data-label="Loại"><span class="cat-badge-type ${s.type}">${isExp ? 'Khoản chi' : 'Khoản thu'}</span></td>
            <td data-label="Số tiền" style="font-weight:700; color:${isExp ? 'var(--color-red)' : 'var(--color-green)'};">${isExp ? '-' : '+'}${core.formatMoney(s.amount)}</td>
            <td data-label="Chu kỳ">${FREQ_LABELS[s.frequency] || s.frequency}</td>
            <td data-label="Kỳ tiếp theo">${s.next_run_date ? core.formatDateDisplay(s.next_run_date) : 'Đã kết thúc'}</td>
            <td data-label="Trạng thái"><span class="status-pill ${s.status}">${s.status === 'active' ? 'Đang chạy' : 'Tạm dừng'}</span></td>
            <td class="col-actions" style="width:auto;">
              <button type="button" class="btn-chip-subtle" data-rec-toggle="${s.id}" data-status="${s.status === 'active' ? 'paused' : 'active'}">
                ${s.status === 'active' ? 'Tạm dừng' : 'Tiếp tục'}
              </button>
              <button type="button" class="btn-chip-subtle" data-rec-history="${s.id}">Lịch sử</button>
              <button type="button" class="btn-chip-subtle" data-rec-edit="${s.id}">Sửa</button>
              <button type="button" class="btn-chip-subtle" style="color:#ef4444;" data-rec-del="${s.id}" data-name="${core.escapeHtml(s.name)}">Xóa</button>
            </td>
          `;
          tbody.appendChild(tr);
        });
      }

      const histEl = document.getElementById('recurringRecentHistory');
      if (!data.history || data.history.length === 0) {
        histEl.innerHTML = '<p class="text-muted" style="font-size:13px;">Chưa có lần tạo giao dịch tự động nào.</p>';
      } else {
        histEl.innerHTML = data.history.slice(0, 10).map(h => `
          <div class="contrib-row">
            <div>
              <strong>${core.escapeHtml(h.recurring_name)}</strong>
              <span class="tx-cat-badge" style="margin-left:6px;">${core.escapeHtml(h.category_name)}</span>
              <div style="font-size:12px; color:var(--text-muted);">Kỳ ngày ${core.formatDateDisplay(h.scheduled_date)} • Tạo giao dịch #${h.transaction_id || '—'}</div>
            </div>
            <span style="font-weight:700; color:${h.type === 'expense' ? 'var(--color-red)' : 'var(--color-green)'};">
              ${h.type === 'expense' ? '-' : '+'}${core.formatMoney(h.amount)}
            </span>
          </div>
        `).join('');
      }
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="7" class="field-error">${core.escapeHtml(err.message)}</td></tr>`;
      core.showToast(err.message, true);
    }
  }

  function setRecurringModalType(type, selectedCatName = null) {
    s2State.recurringType = type;
    document.getElementById('btnRecTypeExpense').classList.toggle('active', type === 'expense');
    document.getElementById('btnRecTypeIncome').classList.toggle('active', type === 'income');

    const sel = document.getElementById('recurringCategorySelect');
    const cats = C().state.categories.filter(c => c.type === type);
    sel.innerHTML = cats.map(c => `<option value="${C().escapeHtml(c.name)}">${C().escapeHtml(c.name)}</option>`).join('');
    if (selectedCatName) sel.value = selectedCatName;
  }

  function openRecurringModal(schedule = null) {
    const core = C();
    core.clearFormErrors(document.getElementById('recurringForm'));
    document.getElementById('recurringFormId').value = schedule ? schedule.id : '';
    document.getElementById('recurringModalTitle').textContent = schedule ? 'Chỉnh sửa lịch định kỳ' : 'Tạo lịch giao dịch định kỳ';
    document.getElementById('recurringNameInput').value = schedule ? schedule.name : '';
    document.getElementById('recurringAmountInput').value = schedule ? schedule.amount : '';
    document.getElementById('recurringFrequencySelect').value = schedule ? schedule.frequency : 'monthly';
    document.getElementById('recurringStartDateInput').value = schedule ? schedule.start_date : core.getTodayDateStr();
    document.getElementById('recurringEndDateInput').value = schedule ? (schedule.end_date || '') : '';
    document.getElementById('recurringNoteInput').value = schedule ? (schedule.note || '') : '';

    setRecurringModalType(schedule ? schedule.type : 'expense', schedule ? schedule.category_name : null);
    core.openDialog('recurringModal');
  }

  // ================= 4. ADVANCED REPORTS MODULE =================
  async function renderReports() {
    const core = C();
    if (!s2State.reportMonth) s2State.reportMonth = core.state.currentMonth || core.getCurrentMonthStr();

    document.getElementById('reportMonthDisplay').textContent = core.formatMonthLabel(s2State.reportMonth);
    document.getElementById('reportMonthControl').style.display = s2State.reportPeriod === 'month' ? 'inline-flex' : 'none';
    document.getElementById('reportCustomRangeControl').style.display = s2State.reportPeriod === 'custom' ? 'inline-flex' : 'none';

    const params = new URLSearchParams({ period: s2State.reportPeriod });
    if (s2State.reportPeriod === 'month') params.set('month', s2State.reportMonth);
    if (s2State.reportPeriod === 'custom' && s2State.reportFromDate && s2State.reportToDate) {
      params.set('fromDate', s2State.reportFromDate);
      params.set('toDate', s2State.reportToDate);
    }

    try {
      const data = await core.apiRequest(`/api/reports/overview?${params.toString()}`);
      const s = data.summary;

      document.getElementById('repPeriodLabelBadge').textContent = data.range.label;
      document.getElementById('repTotalIncome').textContent = core.formatMoney(s.totalIncome);
      document.getElementById('repTotalExpense').textContent = core.formatMoney(s.totalExpense);

      const netEl = document.getElementById('repNetCashflow');
      netEl.textContent = (s.netCashflow >= 0 ? '+' : '-') + core.formatMoney(Math.abs(s.netCashflow));
      netEl.className = 'kpi-card-value ' + (s.netCashflow >= 0 ? 'kpi-positive' : 'kpi-negative');

      document.getElementById('repSavingsRate').textContent = s.savingsRate !== null ? `${s.savingsRate}%` : '—';
      document.getElementById('repAvailableBalance').textContent = core.formatMoney(s.availableBalance);

      // Insights
      const insightsEl = document.getElementById('reportInsightsList');
      insightsEl.innerHTML = (data.insights || []).map(ins =>
        `<div class="notif-item ${ins.level === 'warn' ? 'warn' : (ins.level === 'ok' ? 'ok' : '')}">${core.escapeHtml(ins.text)}</div>`
      ).join('');

      // Time-series chart
      renderReportTimeChart(data.timeSeries || []);
      // Category Donut + Breakdown list
      renderCategoryDonut(data.categoryBreakdown || [], data.range);

      // Monthly variance history table
      const tbody = document.getElementById('varianceTableBody');
      const stats = data.varianceHistory || [];
      if (stats.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" class="empty-state-box">Chưa có dữ liệu giao dịch.</td></tr>';
      } else {
        tbody.innerHTML = stats.map(item => {
          const [y, m] = item.month.split('-');
          const inc = item.deltaExpense > 0;
          const color = inc ? '#ef4444' : '#22c55e';
          const arrow = inc ? '↑' : (item.deltaExpense < 0 ? '↓' : '—');
          return `
            <tr>
              <td data-label="Tháng"><strong>Tháng ${parseInt(m, 10)}/${y}</strong></td>
              <td data-label="Tổng thu" style="color: var(--color-green); font-weight:700;">+${core.formatMoney(item.totalIncome)}</td>
              <td data-label="Tổng chi" style="color: var(--color-red); font-weight:700;">-${core.formatMoney(item.totalExpense)}</td>
              <td data-label="Sai lệch" style="color: ${color}; font-weight:700;">${arrow} ${core.formatMoney(Math.abs(item.deltaExpense))} (${item.percentExpense}%)</td>
            </tr>
          `;
        }).join('');
      }

      // Anomalies
      const anomMonthParam = (s2State.reportPeriod === 'month' && s2State.reportMonth)
        ? `?month=${encodeURIComponent(s2State.reportMonth)}`
        : '';
      const anomData = await core.apiRequest(`/api/ai/anomalies${anomMonthParam}`);
      const anomBox = document.getElementById('anomalyNoticeBox');
      const anomItems = anomData.anomalies || anomData.alerts || [];
      if (anomItems.length > 0) {
        anomBox.style.display = 'block';
        document.getElementById('anomalyListContent').innerHTML =
          '<ul style="padding-left:18px; display:flex; flex-direction:column; gap:6px;">' +
          anomItems.map(a => {
            const title = core.escapeHtml(a.title || a.description || 'Cảnh báo chi tiêu bất thường');
            const fallbackPct = a.deviation_percent != null
              ? ` (${Math.round(Number(a.deviation_percent))}% so với mức chuẩn ${core.formatMoney(a.baseline_amount)})`
              : '';
            const detail = core.escapeHtml(
              a.reason ||
              `${a.related_category ? `${a.related_category}: ` : ''}${core.formatMoney(a.amount)}${fallbackPct}`
            );
            return `<li><strong>${title}:</strong> ${detail}</li>`;
          }).join('') + '</ul>';
      } else {
        anomBox.style.display = 'none';
      }
    } catch (err) {
      core.showToast('Lỗi tải báo cáo: ' + err.message, true);
    }
  }

  function renderReportTimeChart(timeSeries) {
    const core = C();
    const canvas = document.getElementById('varianceReportChart');
    if (!canvas) return;
    if (core.state.reportsChart) core.state.reportsChart.destroy();

    const isDark = document.body.classList.contains('dark-mode');
    const gridColor = isDark ? '#334155' : '#e2e8f0';
    const tickColor = isDark ? '#94a3b8' : '#64748b';
    const rate = core.EXCHANGE_RATES[core.getCurrency()] || 1;

    core.state.reportsChart = new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: timeSeries.map(t => t.bucket.length === 10 ? core.formatDateDisplay(t.bucket) : t.bucket),
        datasets: [
          {
            label: 'Tổng thu',
            data: timeSeries.map(t => Math.round((t.totalIncome / rate) * 100) / 100),
            backgroundColor: '#22c55e',
            borderRadius: 5
          },
          {
            label: 'Tổng chi',
            data: timeSeries.map(t => Math.round((t.totalExpense / rate) * 100) / 100),
            backgroundColor: '#40c4d8',
            borderRadius: 5
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: { color: tickColor } },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const row = timeSeries[ctx.dataIndex];
                const raw = ctx.datasetIndex === 0 ? row.totalIncome : row.totalExpense;
                return ` ${ctx.dataset.label}: ${core.formatMoney(raw)}`;
              }
            }
          }
        },
        scales: {
          y: { beginAtZero: true, grid: { color: gridColor }, ticks: { color: tickColor, callback: v => core.formatAxisTick(v) } },
          x: { grid: { display: false }, ticks: { color: tickColor } }
        }
      }
    });
  }

  function renderCategoryDonut(breakdown, rangeInfo) {
    const core = C();
    const canvas = document.getElementById('categoryDonutChart');
    const emptyBox = document.getElementById('donutChartEmpty');
    const listEl = document.getElementById('reportCategoryBreakdownList');
    if (!canvas) return;

    if (s2State.donutChart) {
      s2State.donutChart.destroy();
      s2State.donutChart = null;
    }

    if (!breakdown || breakdown.length === 0) {
      canvas.style.display = 'none';
      if (emptyBox) emptyBox.style.display = 'block';
      listEl.innerHTML = '';
      return;
    }

    canvas.style.display = 'block';
    if (emptyBox) emptyBox.style.display = 'none';

    const palette = breakdown.map(b => b.color || '#3b82f6');
    const rate = core.EXCHANGE_RATES[core.getCurrency()] || 1;

    s2State.donutChart = new Chart(canvas.getContext('2d'), {
      type: 'doughnut',
      data: {
        labels: breakdown.map(b => b.categoryName),
        datasets: [{
          data: breakdown.map(b => Math.round((b.totalAmount / rate) * 100) / 100),
          backgroundColor: palette,
          borderWidth: 2
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        onClick: (_, elements) => {
          if (elements && elements.length > 0) {
            const cat = breakdown[elements[0].index];
            openReportCategoryDrilldown(cat.categoryName, rangeInfo);
          }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const b = breakdown[ctx.dataIndex];
                return ` ${b.categoryName}: ${core.formatMoney(b.totalAmount)} (${b.percent}%)`;
              }
            }
          }
        }
      }
    });

    listEl.innerHTML = breakdown.map(b => `
      <button type="button" class="breakdown-row-btn" data-drill-cat="${core.escapeHtml(b.categoryName)}">
        <span><span class="breakdown-dot" style="background:${core.escapeHtml(b.color)};"></span><strong>${core.escapeHtml(b.categoryName)}</strong> (${b.txCount})</span>
        <span><strong>${core.formatMoney(b.totalAmount)}</strong> • ${b.percent}%</span>
      </button>
    `).join('');

    listEl.querySelectorAll('[data-drill-cat]').forEach(btn => {
      btn.addEventListener('click', () => openReportCategoryDrilldown(btn.dataset.drillCat, rangeInfo));
    });
  }

  async function openReportCategoryDrilldown(categoryName, rangeInfo) {
    const core = C();
    const box = document.getElementById('reportDrilldownBox');
    const body = document.getElementById('reportDrilldownBody');
    document.getElementById('reportDrilldownTitle').textContent = `Chi tiết chi tiêu "${categoryName}" (${rangeInfo.label})`;
    box.style.display = 'block';
    body.innerHTML = '<p class="loading-text">Đang tải giao dịch...</p>';

    try {
      const q = new URLSearchParams({
        fromDate: rangeInfo.fromDate,
        toDate: rangeInfo.toDate,
        type: 'expense',
        category: categoryName,
        limit: '100'
      });
      const res = await core.apiRequest(`/api/transactions?${q.toString()}`);
      if (!res.transactions || res.transactions.length === 0) {
        body.innerHTML = '<p class="text-muted">Không có giao dịch.</p>';
        return;
      }
      body.innerHTML = res.transactions.map(t => `
        <div class="contrib-row">
          <div>
            <strong>${core.escapeHtml(t.description)}</strong>
            <div style="font-size:12px; color:var(--text-muted);">${core.formatDateDisplay(t.date)} ${t.note ? '• ' + core.escapeHtml(t.note) : ''}</div>
          </div>
          <span style="font-weight:700; color:var(--color-red);">-${core.formatMoney(t.amount)}</span>
        </div>
      `).join('');
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (err) {
      body.innerHTML = `<p class="field-error">${core.escapeHtml(err.message)}</p>`;
    }
  }

  // ================= 5. EXPORT & IMPORT =================
  function buildReportExportQuery() {
    const params = new URLSearchParams({ period: s2State.reportPeriod });
    if (s2State.reportPeriod === 'month') params.set('month', s2State.reportMonth || C().getCurrentMonthStr());
    if (s2State.reportPeriod === 'custom' && s2State.reportFromDate && s2State.reportToDate) {
      params.set('fromDate', s2State.reportFromDate);
      params.set('toDate', s2State.reportToDate);
    }
    return params.toString();
  }

  async function downloadAuthenticatedFile(url, fallbackFilename) {
    const core = C();
    const token = core.getAuthToken();
    try {
      const sep = url.includes('?') ? '&' : '?';
      const fetchUrl = `${core.API_BASE}${url}${sep}mode=blob`;
      const res = await fetch(fetchUrl, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      if (!res.ok || res.status === 204) {
        if (res.status === 401 && core.clearAuthSession && core.showAuthScreen) {
          core.clearAuthSession();
          core.showAuthScreen();
        }
        const err = res.status === 204 ? {} : await res.json().catch(() => ({}));
        throw new Error(err.error || 'Không thể xuất tệp dữ liệu.');
      }
      const xFilename = res.headers.get('x-suggested-filename');
      const disp = res.headers.get('content-disposition') || '';
      const match = disp.match(/filename=([^;]+)/i);
      const filename = (xFilename && xFilename.trim()) || (match ? match[1].replace(/["']/g, '').trim() : fallbackFilename);

      const blob = await res.blob();
      if (!blob || blob.size === 0) {
        throw new Error('Tệp xuất ra bị rỗng (0 bytes). Vui lòng thử lại.');
      }
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
      core.showToast(`Đã xuất tệp ${filename}`);
    } catch (err) {
      core.showToast(err.message, true);
    }
  }

  function renderImportPreviewTable(preview) {
    const core = C();
    s2State.importPreviewData = preview;
    document.getElementById('importPreviewArea').style.display = 'block';
    document.getElementById('importPreviewStats').innerHTML = `
      <span>Tổng dòng: ${preview.totalRows}</span>
      <span style="color:var(--color-green);">Hợp lệ: ${preview.validCount}</span>
      <span style="color:var(--color-red);">Lỗi: ${preview.invalidCount}</span>
      <span style="color:#d97706;">Nghi ngờ trùng: ${preview.duplicateCount}</span>
    `;

    const tbody = document.getElementById('importPreviewTableBody');
    tbody.innerHTML = preview.rows.map((r, idx) => {
      const statusHtml = !r.isValid
        ? `<span class="status-pill exceeded">${core.escapeHtml(r.errors.join(', '))}</span>`
        : (r.isDuplicate
          ? `<span class="status-pill warning">Nghi ngờ trùng lặp</span>`
          : `<span class="status-pill safe">Hợp lệ</span>`);
      return `
        <tr>
          <td><input type="checkbox" class="import-row-check" data-row-idx="${idx}" ${r.selected ? 'checked' : ''} ${!r.isValid ? 'disabled' : ''}></td>
          <td>${core.escapeHtml(r.date)}</td>
          <td>${r.type === 'income' ? 'Thu' : (r.type === 'expense' ? 'Chi' : core.escapeHtml(r.type))}</td>
          <td>${core.escapeHtml(r.categoryName)}</td>
          <td>${core.escapeHtml(r.description)}</td>
          <td>${typeof r.amount === 'number' ? core.formatMoney(r.amount) : core.escapeHtml(r.amount)}</td>
          <td>${statusHtml}</td>
        </tr>
      `;
    }).join('');
  }

  // ================= INIT & EVENT WIRING =================
  function init() {
    const core = C();
    s2State.budgetMonth = core.getCurrentMonthStr();
    s2State.reportMonth = core.getCurrentMonthStr();

    // Shared Stage 2 delete confirmation modal
    document.getElementById('btnCancelStage2Del').addEventListener('click', () => core.closeDialog('stage2DeleteModal'));
    document.getElementById('btnConfirmStage2Del').addEventListener('click', async () => {
      if (typeof s2State.pendingDeleteFn === 'function') {
        await s2State.pendingDeleteFn();
        s2State.pendingDeleteFn = null;
      }
      core.closeDialog('stage2DeleteModal');
    });

    // Budgets listeners
    document.getElementById('btnBudgetMonthPrev').addEventListener('click', () => {
      s2State.budgetMonth = shiftMonthStr(s2State.budgetMonth, -1);
      renderBudgets();
    });
    document.getElementById('btnBudgetMonthNext').addEventListener('click', () => {
      s2State.budgetMonth = shiftMonthStr(s2State.budgetMonth, 1);
      renderBudgets();
    });
    document.getElementById('btnSetMonthlyBudget').addEventListener('click', async () => {
      const data = await core.apiRequest(`/api/budgets?month=${encodeURIComponent(s2State.budgetMonth)}`);
      openBudgetModal('monthly', null, data.hasMonthlyBudget ? data.monthlyBudget.limitAmount : '');
    });
    document.getElementById('btnAddCategoryBudget').addEventListener('click', () => openBudgetModal('category'));
    document.getElementById('btnDeleteMonthlyBudget').addEventListener('click', () => {
      confirmStage2Delete('Xóa tổng ngân sách tháng?', `Xóa tổng ngân sách của ${core.formatMonthLabel(s2State.budgetMonth)}?`, async () => {
        await core.apiRequest(`/api/budgets/monthly?month=${encodeURIComponent(s2State.budgetMonth)}`, { method: 'DELETE' });
        core.showToast('Đã xóa tổng ngân sách tháng.');
        renderBudgets();
      });
    });
    document.getElementById('btnCopyPrevBudget').addEventListener('click', async () => {
      try {
        const res = await core.apiRequest('/api/budgets/copy', {
          method: 'POST',
          body: JSON.stringify({ month: s2State.budgetMonth })
        });
        core.showToast(res.message);
        renderBudgetSummaryUI(res);
      } catch (err) {
        core.showToast(err.message, true);
      }
    });
    document.getElementById('btnMarkAlertsRead').addEventListener('click', async () => {
      try {
        await core.apiRequest('/api/budgets/alerts/read', {
          method: 'POST',
          body: JSON.stringify({ month: s2State.budgetMonth })
        });
        core.showToast('Đã đánh dấu đã xem cảnh báo.');
        await renderBudgets();
      } catch (err) {
        core.showToast(err.message, true);
      }
    });

    document.getElementById('budgetForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const mode = document.getElementById('budgetFormMode').value;
      const amountEl = document.getElementById('budgetAmountInput');
      const amt = Number(amountEl.value.trim());
      core.clearFormErrors(e.target);

      if (amountEl.value.trim() === '' || !Number.isFinite(amt) || (mode === 'category' ? amt <= 0 : amt < 0)) {
        core.setFieldError(amountEl, 'budgetAmountError', mode === 'category' ? 'Ngân sách danh mục phải lớn hơn 0.' : 'Tổng ngân sách phải >= 0.');
        amountEl.focus();
        return;
      }

      await core.runLocked('saveBudget', document.getElementById('btnSubmitBudget'), async () => {
        try {
          if (mode === 'monthly') {
            await core.apiRequest('/api/budgets/monthly', {
              method: 'PUT',
              body: JSON.stringify({ month: s2State.budgetMonth, totalLimit: amt })
            });
          } else {
            const categoryId = parseInt(document.getElementById('budgetCategorySelect').value, 10);
            await core.apiRequest('/api/budgets/category', {
              method: 'PUT',
              body: JSON.stringify({ month: s2State.budgetMonth, categoryId, amount: amt })
            });
          }
          core.closeDialog('budgetModal');
          core.showToast('Đã lưu ngân sách thành công!');
          renderBudgets();
        } catch (err) {
          core.showToast(err.message, true);
        }
      }, 'Đang lưu...');
    });

    document.getElementById('viewBudgets').addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-cat-budget]');
      if (editBtn) {
        openBudgetModal('category', editBtn.dataset.editCatBudget, editBtn.dataset.limit);
        return;
      }
      const quickBtn = e.target.closest('[data-quick-cat-budget]');
      if (quickBtn) {
        openBudgetModal('category', quickBtn.dataset.quickCatBudget, '');
        return;
      }
      const delBtn = e.target.closest('[data-del-cat-budget]');
      if (delBtn) {
        confirmStage2Delete('Xóa ngân sách danh mục?', `Xóa ngân sách cho "${delBtn.dataset.name}"?`, async () => {
          await core.apiRequest(`/api/budgets/category/${delBtn.dataset.delCatBudget}`, { method: 'DELETE' });
          core.showToast('Đã xóa ngân sách danh mục.');
          renderBudgets();
        });
      }
    });

    // Goals listeners
    document.querySelectorAll('.goal-filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.goal-filter-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        s2State.goalFilterStatus = btn.dataset.goalStatus;
        renderGoals();
      });
    });
    document.getElementById('btnAddGoal').addEventListener('click', () => openGoalModal(null));
    document.getElementById('btnAddContribFromDetail').addEventListener('click', () => {
      if (s2State.activeGoalId) openContributionModal(s2State.activeGoalId);
    });
    document.getElementById('contribLinkExpenseCheck').addEventListener('change', (e) => {
      document.getElementById('contribLinkCatGroup').style.display = e.target.checked ? 'block' : 'none';
    });

    document.getElementById('goalForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      core.clearFormErrors(form);
      const id = document.getElementById('goalFormId').value;
      const nameEl = document.getElementById('goalNameInput');
      const targetEl = document.getElementById('goalTargetInput');
      const startEl = document.getElementById('goalStartDateInput');
      const targetDateEl = document.getElementById('goalTargetDateInput');

      const name = nameEl.value.trim();
      const targetAmount = Number(targetEl.value);
      const initialSavedAmount = Number(document.getElementById('goalInitialSavedInput').value || 0);
      const startDate = startEl.value;
      const targetDate = targetDateEl.value;

      let invalid = null;
      if (!name) { core.setFieldError(nameEl, 'goalNameError', 'Vui lòng nhập tên mục tiêu.'); invalid = invalid || nameEl; }
      if (!Number.isFinite(targetAmount) || targetAmount <= 0) { core.setFieldError(targetEl, 'goalTargetError', 'Số tiền mục tiêu phải > 0.'); invalid = invalid || targetEl; }
      if (!core.isValidCalendarDate(startDate)) { core.setFieldError(startEl, 'goalStartError', 'Ngày bắt đầu không hợp lệ.'); invalid = invalid || startEl; }
      if (targetDate && (!core.isValidCalendarDate(targetDate) || targetDate < startDate)) {
        core.setFieldError(targetDateEl, 'goalTargetDateError', 'Ngày hoàn thành phải sau hoặc bằng ngày bắt đầu.');
        invalid = invalid || targetDateEl;
      }
      if (invalid) { invalid.focus(); return; }

      const payload = {
        name,
        description: document.getElementById('goalDescInput').value.trim(),
        targetAmount,
        initialSavedAmount: id ? undefined : initialSavedAmount,
        startDate,
        targetDate: targetDate || null,
        icon: document.getElementById('goalIconSelect').value,
        status: id ? document.getElementById('goalStatusSelect').value : undefined
      };

      await core.runLocked('saveGoal', document.getElementById('btnSubmitGoal'), async () => {
        try {
          const res = id
            ? await core.apiRequest(`/api/goals/${id}`, { method: 'PUT', body: JSON.stringify(payload) })
            : await core.apiRequest('/api/goals', { method: 'POST', body: JSON.stringify(payload) });
          core.closeDialog('goalModal');
          core.showToast(res.justCompleted ? `🎉 Chúc mừng! Mục tiêu "${res.goal.name}" đã hoàn thành!` : res.message);
          syncGoalFilterTab(res.goal?.status);
          renderGoals();
        } catch (err) {
          core.showToast(err.message, true);
        }
      }, 'Đang lưu...');
    });

    document.getElementById('contributionForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      core.clearFormErrors(e.target);
      const goalId = document.getElementById('contribGoalId').value;
      const editId = document.getElementById('contribEditId').value;
      const amountEl = document.getElementById('contribAmountInput');
      const dateEl = document.getElementById('contribDateInput');
      const amount = Number(amountEl.value);
      const date = dateEl.value;

      let invalid = null;
      if (!Number.isFinite(amount) || amount <= 0) { core.setFieldError(amountEl, 'contribAmountError', 'Số tiền đóng góp phải > 0.'); invalid = invalid || amountEl; }
      if (!core.isValidCalendarDate(date)) { core.setFieldError(dateEl, 'contribDateError', 'Ngày đóng góp không hợp lệ.'); invalid = invalid || dateEl; }
      if (invalid) { invalid.focus(); return; }

      const linkAsExpense = document.getElementById('contribLinkExpenseCheck').checked;
      const payload = {
        amount,
        date,
        note: document.getElementById('contribNoteInput').value.trim(),
        linkAsExpense,
        categoryName: linkAsExpense ? document.getElementById('contribLinkCatSelect').value : undefined
      };

      await core.runLocked('saveContrib', document.getElementById('btnSubmitContrib'), async () => {
        try {
          const res = editId
            ? await core.apiRequest(`/api/goals/contributions/${editId}`, { method: 'PUT', body: JSON.stringify(payload) })
            : await core.apiRequest(`/api/goals/${goalId}/contributions`, { method: 'POST', body: JSON.stringify(payload) });
          core.closeDialog('contributionModal');
          core.showToast(res.message);
          syncGoalFilterTab(res.goal?.status);
          renderGoals();
          if (document.getElementById('goalDetailModal').open) openGoalDetail(goalId);
        } catch (err) {
          core.showToast(err.message, true);
        }
      }, 'Đang lưu...');
    });

    document.getElementById('goalsCardsGrid').addEventListener('click', async (e) => {
      const cBtn = e.target.closest('[data-goal-contrib]');
      if (cBtn) { openContributionModal(cBtn.dataset.goalContrib); return; }
      const dBtn = e.target.closest('[data-goal-detail]');
      if (dBtn) { openGoalDetail(dBtn.dataset.goalDetail); return; }
      const eBtn = e.target.closest('[data-goal-edit]');
      if (eBtn) {
        const res = await core.apiRequest(`/api/goals/${eBtn.dataset.goalEdit}`);
        openGoalModal(res.goal);
        return;
      }
      const delBtn = e.target.closest('[data-goal-del]');
      if (delBtn) {
        confirmStage2Delete('Xóa mục tiêu tiết kiệm?', `Xóa mục tiêu "${delBtn.dataset.name}" và lịch sử đóng góp?`, async () => {
          await core.apiRequest(`/api/goals/${delBtn.dataset.goalDel}`, { method: 'DELETE' });
          core.showToast('Đã xóa mục tiêu.');
          renderGoals();
        });
      }
    });

    document.getElementById('goalContributionsList').addEventListener('click', (e) => {
      const eBtn = e.target.closest('[data-edit-contrib]');
      if (eBtn) {
        openContributionModal(eBtn.dataset.goalId, {
          id: eBtn.dataset.editContrib,
          amount: eBtn.dataset.amount,
          date: eBtn.dataset.date,
          note: eBtn.dataset.note,
          linked: eBtn.dataset.linked === '1'
        });
        return;
      }
      const delBtn = e.target.closest('[data-del-contrib]');
      if (delBtn) {
        confirmStage2Delete('Xóa khoản đóng góp?', 'Số tiền đã tích lũy (và giao dịch chi liên kết nếu có) sẽ được cập nhật lại.', async () => {
          const delRes = await core.apiRequest(`/api/goals/contributions/${delBtn.dataset.delContrib}`, { method: 'DELETE' });
          core.showToast('Đã xóa khoản đóng góp.');
          syncGoalFilterTab(delRes.goal?.status);
          renderGoals();
          openGoalDetail(delBtn.dataset.goalId);
        });
      }
    });

    // Recurring listeners
    document.getElementById('btnAddRecurring').addEventListener('click', () => openRecurringModal(null));
    document.getElementById('btnRecTypeExpense').addEventListener('click', () => setRecurringModalType('expense'));
    document.getElementById('btnRecTypeIncome').addEventListener('click', () => setRecurringModalType('income'));
    document.getElementById('btnRunRecurringNow').addEventListener('click', async () => {
      try {
        const res = await core.apiRequest('/api/recurring/process', { method: 'POST', body: '{}' });
        core.showToast(res.message);
        await renderRecurring();
        if (core.updateHeaderNotifications) await core.updateHeaderNotifications();
      } catch (err) {
        core.showToast(err.message, true);
      }
    });

    document.getElementById('recurringForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      core.clearFormErrors(e.target);
      const id = document.getElementById('recurringFormId').value;
      const nameEl = document.getElementById('recurringNameInput');
      const amtEl = document.getElementById('recurringAmountInput');
      const startEl = document.getElementById('recurringStartDateInput');
      const endEl = document.getElementById('recurringEndDateInput');

      const name = nameEl.value.trim();
      const amount = Number(amtEl.value);
      const startDate = startEl.value;
      const endDate = endEl.value;

      let invalid = null;
      if (!name) { core.setFieldError(nameEl, 'recurringNameError', 'Vui lòng nhập tên lịch.'); invalid = invalid || nameEl; }
      if (!Number.isFinite(amount) || amount <= 0) { core.setFieldError(amtEl, 'recurringAmountError', 'Số tiền phải > 0.'); invalid = invalid || amtEl; }
      if (!core.isValidCalendarDate(startDate)) { core.setFieldError(startEl, 'recurringStartError', 'Ngày bắt đầu không hợp lệ.'); invalid = invalid || startEl; }
      if (endDate && (!core.isValidCalendarDate(endDate) || endDate < startDate)) {
        core.setFieldError(endEl, 'recurringEndError', 'Ngày kết thúc phải sau hoặc bằng ngày bắt đầu.');
        invalid = invalid || endEl;
      }
      if (invalid) { invalid.focus(); return; }

      const payload = {
        name,
        type: s2State.recurringType,
        amount,
        categoryName: document.getElementById('recurringCategorySelect').value,
        frequency: document.getElementById('recurringFrequencySelect').value,
        startDate,
        endDate: endDate || null,
        note: document.getElementById('recurringNoteInput').value.trim()
      };

      await core.runLocked('saveRecurring', document.getElementById('btnSubmitRecurring'), async () => {
        try {
          const res = id
            ? await core.apiRequest(`/api/recurring/${id}`, { method: 'PUT', body: JSON.stringify(payload) })
            : await core.apiRequest('/api/recurring', { method: 'POST', body: JSON.stringify(payload) });
          core.closeDialog('recurringModal');
          core.showToast(res.message);
          await renderRecurring();
          if (core.updateHeaderNotifications) await core.updateHeaderNotifications();
        } catch (err) {
          core.showToast(err.message, true);
        }
      }, 'Đang lưu...');
    });

    document.getElementById('recurringTableBody').addEventListener('click', async (e) => {
      const tBtn = e.target.closest('[data-rec-toggle]');
      if (tBtn) {
        try {
          const res = await core.apiRequest(`/api/recurring/${tBtn.dataset.recToggle}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: tBtn.dataset.status })
          });
          core.showToast(res.message);
          await renderRecurring();
          if (core.updateHeaderNotifications) await core.updateHeaderNotifications();
        } catch (err) {
          core.showToast(err.message, true);
        }
        return;
      }
      const hBtn = e.target.closest('[data-rec-history]');
      if (hBtn) {
        const res = await core.apiRequest(`/api/recurring/${hBtn.dataset.recHistory}/executions`);
        document.getElementById('recHistorySub').textContent = `${res.schedule.name} (${FREQ_LABELS[res.schedule.frequency]})`;
        const body = document.getElementById('recHistoryBody');
        body.innerHTML = (!res.executions || res.executions.length === 0)
          ? '<p class="text-muted">Chưa có lần tạo tự động nào.</p>'
          : res.executions.map(ex => `
            <div class="contrib-row">
              <div>
                <strong>Kỳ ${core.formatDateDisplay(ex.scheduled_date)}</strong>
                <div style="font-size:12px; color:var(--text-muted);">Giao dịch #${ex.transaction_id || '—'} • ${core.escapeHtml(ex.message)}</div>
              </div>
              <span class="status-pill safe">${ex.status}</span>
            </div>
          `).join('');
        core.openDialog('recurringHistoryModal');
        return;
      }
      const eBtn = e.target.closest('[data-rec-edit]');
      if (eBtn) {
        const res = await core.apiRequest(`/api/recurring/${eBtn.dataset.recEdit}/executions`);
        openRecurringModal(res.schedule);
        return;
      }
      const delBtn = e.target.closest('[data-rec-del]');
      if (delBtn) {
        confirmStage2Delete('Xóa lịch định kỳ?', `Xóa lịch "${delBtn.dataset.name}"? Các giao dịch đã tạo trước đó vẫn được giữ nguyên.`, async () => {
          await core.apiRequest(`/api/recurring/${delBtn.dataset.recDel}`, { method: 'DELETE' });
          core.showToast('Đã xóa lịch định kỳ.');
          renderRecurring();
        });
      }
    });

    // Reports period & export listeners
    document.querySelectorAll('.report-period-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.report-period-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        s2State.reportPeriod = btn.dataset.period;
        document.getElementById('reportDrilldownBox').style.display = 'none';
        if (s2State.reportPeriod !== 'custom') renderReports();
        else {
          document.getElementById('reportMonthControl').style.display = 'none';
          document.getElementById('reportCustomRangeControl').style.display = 'inline-flex';
        }
      });
    });

    document.getElementById('btnReportMonthPrev').addEventListener('click', () => {
      s2State.reportMonth = shiftMonthStr(s2State.reportMonth, -1);
      renderReports();
    });
    document.getElementById('btnReportMonthNext').addEventListener('click', () => {
      s2State.reportMonth = shiftMonthStr(s2State.reportMonth, 1);
      renderReports();
    });
    document.getElementById('btnApplyReportRange').addEventListener('click', () => {
      const f = document.getElementById('reportFromDate').value;
      const t = document.getElementById('reportToDate').value;
      if (!f || !t || f > t) {
        core.showToast('Vui lòng chọn khoảng ngày hợp lệ (Từ ngày <= Đến ngày).', true);
        return;
      }
      s2State.reportFromDate = f;
      s2State.reportToDate = t;
      renderReports();
    });
    document.getElementById('btnCloseReportDrilldown').addEventListener('click', () => {
      document.getElementById('reportDrilldownBox').style.display = 'none';
    });

    document.getElementById('btnExportCsv').addEventListener('click', () => {
      downloadAuthenticatedFile(`/api/export/csv?${buildReportExportQuery()}`, 'finote_report.csv');
    });
    document.getElementById('btnExportExcel').addEventListener('click', () => {
      downloadAuthenticatedFile(`/api/export/excel?${buildReportExportQuery()}`, 'finote_report.xlsx');
    });
    document.getElementById('btnExportPdf').addEventListener('click', () => {
      downloadAuthenticatedFile(`/api/export/pdf?${buildReportExportQuery()}`, 'finote_report.pdf');
    });
    document.getElementById('btnExportTxExcel').addEventListener('click', () => {
      const q = new URLSearchParams({
        type: core.state.currentTypeFilter,
        category: core.state.currentCategoryFilter,
        search: core.state.searchQuery,
        sort: core.state.currentSort
      });
      if (core.state.fromDate || core.state.toDate) {
        if (core.state.fromDate) q.set('fromDate', core.state.fromDate);
        if (core.state.toDate) q.set('toDate', core.state.toDate);
      } else {
        q.set('month', core.state.currentMonth);
      }
      downloadAuthenticatedFile(`/api/export/excel?${q.toString()}`, 'finote_transactions.xlsx');
    });

    // Import CSV/Excel listeners
    document.getElementById('btnOpenImportModal').addEventListener('click', () => {
      document.getElementById('importFileInput').value = '';
      document.getElementById('importPreviewArea').style.display = 'none';
      s2State.importPreviewData = null;
      core.openDialog('importModal');
    });

    document.getElementById('btnDownloadSampleCsv').addEventListener('click', () => {
      const sample = '\uFEFFNgày,Loại,Danh mục,Mô tả,Số tiền,Ghi chú\n' +
        `${core.getTodayDateStr()},Chi,Ăn uống,Cơm trưa văn phòng,55000,Mẫu nhập liệu\n` +
        `${core.getTodayDateStr()},Thu,Thưởng,Thưởng hoàn thành dự án,1500000,Mẫu nhập liệu\n`;
      const blob = new Blob([sample], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'finote_import_sample.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });

    document.getElementById('importFileInput').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const base64 = String(reader.result).split(',')[1] || '';
          const preview = await core.apiRequest('/api/import/preview', {
            method: 'POST',
            body: JSON.stringify({ fileName: file.name, fileBase64: base64 })
          });
          renderImportPreviewTable(preview);
        } catch (err) {
          core.showToast(err.message, true);
          document.getElementById('importPreviewArea').style.display = 'none';
        }
      };
      reader.readAsDataURL(file);
    });

    document.getElementById('btnCommitImport').addEventListener('click', async () => {
      if (!s2State.importPreviewData) return;
      const checkedIndices = Array.from(document.querySelectorAll('.import-row-check:checked')).map(cb => parseInt(cb.dataset.rowIdx, 10));
      const selectedRows = checkedIndices.map(i => s2State.importPreviewData.rows[i]).filter(Boolean);
      if (selectedRows.length === 0) {
        core.showToast('Vui lòng chọn ít nhất 1 dòng hợp lệ để nhập.', true);
        return;
      }

      await core.runLocked('commitImport', document.getElementById('btnCommitImport'), async () => {
        try {
          const res = await core.apiRequest('/api/import/commit', {
            method: 'POST',
            body: JSON.stringify({ rows: selectedRows })
          });
          core.closeDialog('importModal');
          core.showToast(res.message);
          await core.loadCategories();
          if (core.state.activeView === 'dashboard') {
            await core.renderDashboard();
          } else {
            if (core.state.activeView === 'transactions') await core.renderTransactions(true);
            else if (core.state.activeView === 'reports') await renderReports();
            if (core.updateHeaderNotifications) await core.updateHeaderNotifications(null, null, core.state.currentMonth);
          }
        } catch (err) {
          core.showToast(err.message, true);
        }
      }, 'Đang nhập...');
    });
  }

  function resetSessionState() {
    s2State.budgetMonth = C().getCurrentMonthStr();
    s2State.goalFilterStatus = 'all';
    s2State.activeGoalId = null;
    s2State.recurringType = 'expense';
    s2State.reportPeriod = 'month';
    s2State.reportMonth = C().getCurrentMonthStr();
    s2State.reportFromDate = '';
    s2State.reportToDate = '';
    s2State.pendingDeleteFn = null;
    s2State.importPreviewData = null;
    if (s2State.budgetChart) { try { s2State.budgetChart.destroy(); } catch {} s2State.budgetChart = null; }
    if (s2State.donutChart) { try { s2State.donutChart.destroy(); } catch {} s2State.donutChart = null; }
    const prevArea = document.getElementById('importPreviewArea');
    if (prevArea) prevArea.style.display = 'none';
  }

  window.Stage2 = {
    init,
    resetSessionState,
    renderDashboardPreviews,
    renderBudgets,
    renderGoals,
    renderRecurring,
    renderReports
  };
})();
