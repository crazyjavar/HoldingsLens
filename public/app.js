// app.js — 入口模块：负责跨模块的页面调度（页签 / 刷新 / 隐私 / 外观 / 启动轮询）
// 按职责拆分的功能模块位于 js/ 目录：
//   state.js / utils.js / theme.js / effects.js / indices.js / history.js
//   rendering.js / transactions.js / watchlist.js
import { state } from './js/state.js';
import { icon } from './js/utils.js';
import { initTheme } from './js/theme.js';
import { loadLatest, render } from './js/rendering.js';
import { loadHistory, renderHistoryChart, resizeHistoryChart } from './js/history.js';
import { loadIndices } from './js/indices.js';
import { loadMgmt, reRenderTransactions } from './js/transactions.js';
import { loadWatchlist, reRenderWatchlist, adjustWatchlistPosition } from './js/watchlist.js';
import { createSmartPoller } from './js/poller.js';

// 外观（跟随系统 / 浅色 / 深色）需在首屏渲染前就位
initTheme();

const poller = createSmartPoller({
  onDataChanged: async () => {
    await Promise.all([
      loadLatest(true),
      loadHistory(state.historyDays),
      loadWatchlist(true),
    ]);
  },
  onIndicesTick: async () => {
    await loadIndices();
  },
});

// ── 按钮文案工具（保留图标，仅替换文字） ───────────────────────
function setButtonLabel(btn, label) {
  const labelEl = btn.querySelector('.btn-label');
  if (labelEl) labelEl.textContent = label;
  else btn.textContent = label;
}

// ── 手动刷新按钮 ─────────────────────────────────────────
const refreshBtn = document.getElementById('refreshBtn');
refreshBtn.addEventListener('click', async () => {
  refreshBtn.classList.add('loading');
  refreshBtn.setAttribute('aria-busy', 'true');
  setButtonLabel(refreshBtn, '刷新中…');
  try {
    await fetch('/api/holdings/refresh', { method: 'POST' });
    await Promise.all([
      loadLatest(),
      loadWatchlist(),            // 服务端刷新同时会更新自选行情快照，这里一并重新拉取自选
      loadHistory(state.historyDays),
      loadIndices()
    ]);
    await poller.syncBaseline();
  } finally {
    refreshBtn.classList.remove('loading');
    refreshBtn.removeAttribute('aria-busy');
    setButtonLabel(refreshBtn, '刷新');
  }
});

// ── 标签页 (Tab) 切换控制 ─────────────────────────────────
const tabButtons = [...document.querySelectorAll('.tab-btn')];
tabButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    const tabName = btn.dataset.tab;
    if (btn.classList.contains('active')) return;

    // 激活按钮样式与无障碍状态
    tabButtons.forEach(b => {
      b.classList.remove('active');
      b.setAttribute('aria-selected', 'false');
    });
    btn.classList.add('active');
    btn.setAttribute('aria-selected', 'true');

    // 激活内容展示
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    const activeTab = document.getElementById(`tab-${tabName}`);
    activeTab.classList.add('active');

    // 执行 GPU 友好的平滑淡入动效，使用 requestAnimationFrame 避免与 display 变更同一帧触发强制同步重排 (Forced Reflow)
    if (typeof gsap !== 'undefined') {
      requestAnimationFrame(() => {
        gsap.fromTo(activeTab,
          { opacity: 0 },
          { opacity: 1, duration: 0.2, ease: "power2.out", clearProps: "opacity" }
        );
      });
    }

    // 如果切回 overview 重新 resize 图表以防 canvas 宽度变为 0
    if (tabName === 'overview') {
      setTimeout(() => {
        resizeHistoryChart();
      }, 50);
    }
    // 如果切到交易记录页，按需加载/刷新数据
    if (tabName === 'transactions') {
      loadMgmt();
    }
  });
});

// ── 窗口尺寸变化 ─────────────────────────────────────────
window.addEventListener('resize', adjustWatchlistPosition);
window.addEventListener('resize', () => {
  resizeHistoryChart();
});

// ── 隐私数值显示与隐藏控制 ────────────────────────────────────
function syncPrivacyButton() {
  const btn = document.getElementById('privacyBtn');
  btn.innerHTML = state.hideValues
    ? `${icon('eye-slash')}<span class="btn-label">显示数值</span>`
    : `${icon('eye')}<span class="btn-label">隐藏数值</span>`;
  btn.title = state.hideValues ? '显示敏感数值' : '隐藏敏感数值';
  btn.setAttribute('aria-pressed', String(state.hideValues));
}

document.getElementById('privacyBtn').addEventListener('click', () => {
  state.hideValues = !state.hideValues;
  syncPrivacyButton();
  // 重绘页面，采用静默刷新避免数字动画闪烁
  render(true);
  reRenderTransactions();
  reRenderWatchlist(true);
  if (state.historyData) renderHistoryChart(state.historyData);
});

syncPrivacyButton();

// ── 启动 ──────────────────────────────────────────────────
async function boot() {
  adjustWatchlistPosition();
  try {
    await Promise.all([
      loadLatest(false),
      loadHistory(state.historyDays),
      loadWatchlist(false),
      loadIndices(),
    ]);
    return true;
  } catch (err) {
    document.getElementById('sourceState').textContent = `加载失败: ${err.message}`;
    document.getElementById('subtitle').textContent = '无法连接到数据服务，请确认后端服务已启动';
    return false;
  }
}

boot().then((ok) => {
  poller.start({ initialLoaded: ok });
});
