// ── 前端智能轮询控制器 ─────────────────────────────────────
// - 页面切到后台（document.hidden）时暂停轮询，回到前台时立即补检一次
// - 先请求轻量 /api/status：仅在 lastRefresh 变化时拉取持仓/历史/自选
// - 交易时段每 60 秒轮询一次；休市时段自动放慢到每 5 分钟一次

const TRADING_POLL_MS = 60 * 1000;
const IDLE_POLL_MS = 5 * 60 * 1000;

export function createSmartPoller({
  fetchStatus = async () => {
    const resp = await fetch('/api/status');
    if (!resp.ok) throw new Error(`API ${resp.status}`);
    return resp.json();
  },
  onDataChanged,
  onIndicesTick,
  doc = typeof document !== 'undefined' ? document : null,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  tradingIntervalMs = TRADING_POLL_MS,
  idleIntervalMs = IDLE_POLL_MS,
}) {
  let timerId = null;
  let lastSeenRefresh = undefined; // undefined 表示尚未同步过
  let lastTrading = true;
  let running = false;
  let inFlight = false;

  function scheduleNext(delayMs) {
    if (!running) return;
    if (timerId !== null) clearTimer(timerId);
    timerId = setTimer(() => {
      timerId = null;
      tick();
    }, delayMs);
  }

  async function tick({ forceIndices = false } = {}) {
    if (!running || inFlight) return;
    if (doc && doc.hidden) return;
    inFlight = true;
    let nextDelay = lastTrading ? tradingIntervalMs : idleIntervalMs;
    try {
      const status = await fetchStatus();
      const trading = Boolean(status?.tradingHours);
      const serverRefresh = status?.lastRefresh ?? null;
      lastTrading = trading;
      nextDelay = trading ? tradingIntervalMs : idleIntervalMs;

      const changed = lastSeenRefresh !== undefined && serverRefresh !== lastSeenRefresh;
      if (lastSeenRefresh === undefined) {
        // 首次同步记录基线，boot() 已完成首屏加载，不重复拉取
        lastSeenRefresh = serverRefresh;
      } else if (changed) {
        lastSeenRefresh = serverRefresh;
        await onDataChanged();
      }

      if (trading || changed || forceIndices) {
        await onIndicesTick();
      }
    } catch (_) {
      // 忽略临时网络错误，按当前节奏继续调度
    } finally {
      inFlight = false;
      if (running && !(doc && doc.hidden)) {
        scheduleNext(nextDelay);
      }
    }
  }

  function handleVisibilityChange() {
    if (!running || !doc) return;
    if (doc.hidden) {
      if (timerId !== null) {
        clearTimer(timerId);
        timerId = null;
      }
    } else {
      tick({ forceIndices: true });
    }
  }

  return {
    async start() {
      if (running) return;
      running = true;
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', handleVisibilityChange);
      }
      // 先同步一次基线状态，确定当前是否交易时段并安排下一次轮询
      try {
        const status = await fetchStatus();
        lastSeenRefresh = status?.lastRefresh ?? null;
        lastTrading = Boolean(status?.tradingHours);
      } catch (_) {}
      if (running && !(doc && doc.hidden)) {
        scheduleNext(lastTrading ? tradingIntervalMs : idleIntervalMs);
      }
    },
    stop() {
      running = false;
      if (timerId !== null) {
        clearTimer(timerId);
        timerId = null;
      }
      if (doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    },
    /** 手动刷新后同步最新基线，避免下一次轮询重复拉取 */
    async syncBaseline() {
      try {
        const status = await fetchStatus();
        lastSeenRefresh = status?.lastRefresh ?? null;
        lastTrading = Boolean(status?.tradingHours);
      } catch (_) {}
    },
    /** 供测试直接触发一次检查 */
    tick,
  };
}
