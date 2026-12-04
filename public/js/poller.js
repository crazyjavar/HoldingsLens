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
  let needsRetry = false;          // 首屏加载失败或基线未建立时标记需要重试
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

      const changed = needsRetry || lastSeenRefresh === undefined || serverRefresh !== lastSeenRefresh;
      if (changed) {
        // 先确保数据拉取成功再推进基线，避免一次网络错误后丢失重试机会
        await onDataChanged();
        lastSeenRefresh = serverRefresh;
        needsRetry = false;
      }

      if (trading || changed || forceIndices) {
        await onIndicesTick();
      }
    } catch (_) {
      // 忽略临时网络错误，保留旧基线以便下次轮询自动重试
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
    async start({ initialLoaded = true } = {}) {
      if (running) return;
      running = true;
      needsRetry = !initialLoaded;
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', handleVisibilityChange);
      }
      // 先同步一次基线状态，确定当前是否交易时段并安排下一次轮询
      try {
        const status = await fetchStatus();
        lastTrading = Boolean(status?.tradingHours);
        if (initialLoaded) {
          lastSeenRefresh = status?.lastRefresh ?? null;
        }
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
