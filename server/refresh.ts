import { marketSession, nowIso } from './calendar.js';
import { db, getFxRate, refreshFxRate, toSymbol, beijingParts, beijingDate } from './db.js';
import { fetchPrices, sinaSymbol } from './fetcher.js';
import type { AppMetadata, BaseHolding, QuoteResult, RefreshResult, HoldingSnapshotRow, WatchlistItem } from './types.js';

/** 核心：拉取行情并写入 SQLite */
let lastRefreshTime: string | null = null;
let activeRefresh: Promise<RefreshResult> | null = null;
let lastHoldingsSignature: string | null = null;
let lastWatchlistSignature: string | null = null;

export function getLastRefreshTime(): string | null {
  return lastRefreshTime;
}

export async function refreshHoldings(options: { force?: boolean; fresh?: boolean } = {}): Promise<RefreshResult> {
  const { force = false, fresh = false } = options;
  // 周末没有行情数据，无论是否手动强制刷新都直接跳过，防止写入周末静止快照。
  const day = beijingParts().day; // 0=周日, 6=周六
  if (day === 0 || day === 6) {
    console.log('[refresh] 周末不开盘，跳过行情抓取');
    return { skipped: true, reason: 'weekend' };
  }

  const cnSession = marketSession('CN');
  const hkSession = marketSession('HK');
  // force 仅强制重算开市日，不能在已知两市休市日制造历史快照。
  if (!cnSession.open && !hkSession.open) return { skipped: true, reason: 'holiday' };

  if (activeRefresh) {
    if (!fresh) {
      console.log('[refresh] 上一次抓取仍在进行，等待并复用其结果');
      return activeRefresh;
    }
    console.log('[refresh] 上一次抓取仍在进行，等待其完成后重新抓取最新数据');
    while (activeRefresh) {
      await activeRefresh.catch(() => undefined);
    }
  }

  const run = executeRefresh(force, cnSession.open, hkSession.open);
  activeRefresh = run;
  try {
    return await run;
  } finally {
    if (activeRefresh === run) activeRefresh = null;
  }
}

async function executeRefresh(force: boolean, cnSessionOpen: boolean, hkSessionOpen: boolean): Promise<RefreshResult> {
  const startedAt = nowIso();
  console.log(`[refresh] 开始抓取行情 ${startedAt}${force ? ' (手动/强制执行)' : ''}`);

  try {
    // 从 DB 读取当前仍有持仓数量的标的（quantity > 0）
    const baseHoldings = db.prepare<BaseHolding>('SELECT * FROM base_holdings WHERE quantity > 0').all();
    const today = beijingDate(); // YYYY-MM-DD

    // 区分港股与 A 股标的
    const hkHoldings = baseHoldings.filter(h => h.code.endsWith('.HK'));
    const cnHoldings = baseHoldings.filter(h => !h.code.endsWith('.HK'));

    // 自选股按市场分组
    const wlRows = db.prepare<{ code: string }>('SELECT code FROM watchlist').all();
    const hkWlSymbols = wlRows.filter(r => r.code.endsWith('.HK')).map(r => sinaSymbol(r.code));
    const cnWlSymbols = wlRows.filter(r => !r.code.endsWith('.HK')).map(r => sinaSymbol(r.code));

    // 港股所有标的（持仓 + 自选）
    const hkSymbols = hkSessionOpen ? [...new Set([
      ...hkHoldings.map(h => toSymbol(h.code)),
      ...hkWlSymbols,
    ])] : [];

    // A 股所有标的（上证指数权威探针 + 持仓 + 自选 + 公募基金）
    const cnProbeSymbols = cnSessionOpen ? [
      'sh000001',
      ...(cnHoldings.length > 0 ? [toSymbol(cnHoldings[0].code)] : []),
    ] : [];
    const cnSymbols = cnSessionOpen ? [...new Set([
      ...cnProbeSymbols,
      ...cnHoldings.map(h => toSymbol(h.code)),
      ...cnWlSymbols,
    ])] : [];

    // 合并所有开市市场标的，一次性并发拉取（fetchPrices 内部自动将股票/ETF 与公募基金并发抓取）
    const allSymbols = [...new Set([...hkSymbols, ...cnSymbols])];
    const [quotes] = await Promise.all([
      fetchPrices(allSymbols),
      refreshFxRate(),
    ]);

    // 判定港股与 A 股开市状态
    // 港股开市：港股标的中有任意一个的 lastTradeDate === today
    const isHkOpen = hkSessionOpen && hkSymbols.some(s => quotes[s]?.lastTradeDate === today);
    // A 股开市：A 股探针标的中任意一个的 lastTradeDate === today
    const isCnOpen = cnSessionOpen && cnProbeSymbols.some(s => quotes[s]?.lastTradeDate === today);

    console.log(`[refresh] 市场开市状态探测: 港股开市=${isHkOpen}, A股开市=${isCnOpen} (今日: ${today})`);

    // 若两市均未开盘（如早盘 09:15 盘前，或未录入日历的节假日两市同休），
    // 即使 force=true 也绝不写入全平盘快照，防止污染历史记录或触发误推送。
    if (!isHkOpen && !isCnOpen) {
      console.log(`[refresh] 当前港股与 A 股均未开盘（今日 ${today}），跳过写入`);
      return { skipped: true, reason: 'no_market_open' };
    }

    // 确定当前更新模式：
    // 'HK_ONLY': 大 A 关门，港股开盘 -> 仅更新港股
    // 'CN_ONLY': 大 A 开盘，港股关门 -> 仅更新 A 股
    // 'ALL': 两市均开盘
    let updateMode: 'HK_ONLY' | 'CN_ONLY' | 'ALL' = 'ALL';

    if (!isCnOpen && isHkOpen) {
      updateMode = 'HK_ONLY';
      console.log('[refresh] 命中状态：大 A 闭市，港股开市。仅更新港股的个股与自选。');
    } else if (isCnOpen && !isHkOpen) {
      updateMode = 'CN_ONLY';
      console.log('[refresh] 命中状态：大 A 开市，港股休市。仅更新 A 股标的。');
    }

    // 单次批量查询所有标的在今日之前的最新历史记录，避免循环内 N+1 查库
    const prevRows = db.prepare<{ code: string; market: number; price: number; quantity: number }>(`
      SELECT h.code, h.market, h.price, h.quantity
      FROM holdings h
      JOIN (
        SELECT code, MAX(date) AS max_date
        FROM holdings
        WHERE date < ?
        GROUP BY code
      ) latest ON h.code = latest.code AND h.date = latest.max_date
    `).all(today);
    const prevRowMap = new Map(prevRows.map(r => [r.code, r]));

    let totalMarket = 0;
    let totalCostValue = 0;
    let totalDayPnl = 0;
    let totalPrevMarket = 0;
    let totalPnl = 0;

    const rows: HoldingSnapshotRow[] = [];

    for (const holding of baseHoldings) {
      const code = holding.code;
      const name = holding.name;
      const cost = holding.cost;
      const quantity = holding.quantity;
      const isHK = code.endsWith('.HK');
      const sym = toSymbol(code);
      const quote = quotes[sym];
      const latestRow = prevRowMap.get(code);

      const fx = isHK ? getFxRate() : 1.0;

      // 判定该标的今天是否参与实时行情更新并产生当日盈亏：
      // 1. 港股：港股市场必须开市（isHkOpen），行情必须存在，且行情日期不能是历史日期（防止休市或停牌标的按旧行情算盈亏）
      // 2. A股：A股市场必须开市（isCnOpen），行情必须存在，且行情日期不能是历史日期（防止休市或停牌标的按旧行情算盈亏）
      // 重要规则：休市市场的标的绝不参与当日行情波动更新（即使 force=true 也是如此），当日盈亏严格为 0。
      const isMarketOpen = isHK ? isHkOpen : isCnOpen;
      const hasFreshQuote = !!quote && (!quote.lastTradeDate || quote.lastTradeDate === today);
      const shouldUpdate = isMarketOpen && hasFreshQuote;

      let market: number, prevMkt: number, dayPnl: number, dayRate: string;
      let effectivePrice: number, prevCloseToUse: number;

      if (!shouldUpdate) {
        // 休市、停牌或跳过更新的标的：平盘处理，当日盈亏归零，现价与市值沿用上一交易日收盘
        const fallbackPrice = (latestRow && latestRow.price > 0)
          ? latestRow.price
          : (quote?.previousClose || quote?.current || cost);
        effectivePrice = fallbackPrice;
        prevCloseToUse = fallbackPrice;

        market = Math.round(fallbackPrice * quantity * fx * 100) / 100;
        prevMkt = market;
        dayPnl = 0.0;
        dayRate = '0.00%';
        const reason = !isMarketOpen ? '市场休市' : (!hasFreshQuote ? '标的停牌/无今日成交' : '无行情数据');
        console.log(`[refresh] 标的 ${name} (${code}) ${reason}，保持上一交易日收盘价 ${fallbackPrice}，计算市值 ${market}，当日盈亏归零`);
      } else {
        // 正常更新标的
        const { current, previousClose } = quote!;
        effectivePrice = current;
        prevCloseToUse = previousClose > 0 ? previousClose : (latestRow?.price || current);

        market = Math.round(current * quantity * fx * 100) / 100;
        prevMkt = prevCloseToUse > 0 ? Math.round(prevCloseToUse * quantity * fx * 100) / 100 : market;
        dayPnl = Math.round((market - prevMkt) * 100) / 100;
        dayRate = prevCloseToUse > 0
          ? `${(Math.trunc(((current - prevCloseToUse) / prevCloseToUse * 100) * 1000) / 1000).toFixed(3)}%`
          : '0.000%';
      }

      // base_holdings 中的 cost 为每股人民币成本（RMB/股），因此成本直接为 cost * quantity
      const costVal = Math.round(cost * quantity * 100) / 100;
      const pnl = Math.round((market - costVal) * 100) / 100;
      const pnlRate = costVal > 0 ? `${(pnl / costVal * 100).toFixed(2)}%` : '0.00%';

      totalMarket += market;
      totalCostValue += costVal;
      totalDayPnl += dayPnl;
      totalPrevMarket += prevMkt; // 休市标的与开市标的的基准市值均计入组合总昨收市值
      totalPnl += pnl;

      rows.push({
        date: today, code, name, market, cost, prev_close: prevCloseToUse,
        price: effectivePrice, quantity, day_pnl: dayPnl, day_pnl_pct: dayRate,
        total_pnl: pnl, total_pnl_pct: pnlRate, weight: null, change_pct: '-'
      });
    }

    // 计算仓位占比
    for (const row of rows) {
      row.weight = totalMarket > 0
        ? `${(row.market / totalMarket * 100).toFixed(2)}%`
        : '0.00%';
    }

    // 汇总指标
    const roundedTotalMarket = Math.round(totalMarket * 100) / 100;
    const roundedTotalDayPnl = Math.round(totalDayPnl * 100) / 100;
    const roundedTotalPnl = Math.round(totalPnl * 100) / 100;
    const totalDayRate = totalPrevMarket > 0
      ? `${(Math.trunc((totalDayPnl / totalPrevMarket * 100) * 1000) / 1000).toFixed(3)}%`
      : '0.000%';
    const totalPnlRate = totalCostValue > 0
      ? `${(totalPnl / totalCostValue * 100).toFixed(2)}%`
      : '0.00%';

    // 若非手动强制刷新，且本次计算结果与上一次写入完全一致，跳过无意义写库
    const holdingsSignature = JSON.stringify([
      today, rows, roundedTotalMarket, roundedTotalDayPnl, totalDayRate, roundedTotalPnl, totalPnlRate,
    ]);
    let holdingsWritten = false;

    if (force || holdingsSignature !== lastHoldingsSignature) {
      // 合并 holdings 与 daily_summary 到同一事务写入，保证原子性并减少 fsync
      const upsert = db.prepare(`
        INSERT INTO holdings
          (date, code, name, market, cost, prev_close, price, quantity,
           day_pnl, day_pnl_pct, total_pnl, total_pnl_pct, weight, change_pct)
        VALUES
          (:date, :code, :name, :market, :cost, :prev_close, :price, :quantity,
           :day_pnl, :day_pnl_pct, :total_pnl, :total_pnl_pct, :weight, :change_pct)
        ON CONFLICT(date, code) DO UPDATE SET
          market=excluded.market, cost=excluded.cost, prev_close=excluded.prev_close,
          price=excluded.price, quantity=excluded.quantity,
          day_pnl=excluded.day_pnl, day_pnl_pct=excluded.day_pnl_pct,
          total_pnl=excluded.total_pnl, total_pnl_pct=excluded.total_pnl_pct,
          weight=excluded.weight
      `);
      const upsertSummary = db.prepare(`
        INSERT INTO daily_summary (date, total_market, total_day_pnl, total_day_pct, total_pnl, total_pnl_pct, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(date) DO UPDATE SET
          total_market=excluded.total_market,
          total_day_pnl=excluded.total_day_pnl,
          total_day_pct=excluded.total_day_pct,
          total_pnl=excluded.total_pnl,
          total_pnl_pct=excluded.total_pnl_pct,
          updated_at=excluded.updated_at
      `);

      db.exec('BEGIN');
      try {
        if (baseHoldings.length === 0) {
          db.prepare('DELETE FROM holdings WHERE date = ?').run(today);
        } else {
          const placeholders = baseHoldings.map(() => '?').join(', ');
          db.prepare(
            `DELETE FROM holdings WHERE date = ? AND (quantity = 0 OR code NOT IN (${placeholders}))`
          ).run(today, ...baseHoldings.map(b => b.code));
        }
        for (const row of rows) upsert.run(row);
        upsertSummary.run(
          today, roundedTotalMarket, roundedTotalDayPnl,
          totalDayRate, roundedTotalPnl, totalPnlRate, nowIso()
        );
        db.exec('COMMIT');
      } catch (txErr: unknown) {
        db.exec('ROLLBACK');
        throw txErr;
      }

      lastHoldingsSignature = holdingsSignature;
      holdingsWritten = true;
      console.log(`[refresh] 完成，${rows.length} 条持仓写入 SQLite (模式: ${updateMode})`);
    } else {
      console.log(`[refresh] 行情无变化，跳过持仓写库 (模式: ${updateMode})`);
    }

    // 自选股快照写入：仅更新今日开市市场的自选股（同样支持无变化跳过写库）
    const watchlistWritten = await refreshWatchlistPrices(today, quotes, isHkOpen, isCnOpen, force).catch((e: unknown) => {
      console.warn('[watchlist] 快照写入失败:', (e as Error).message);
      return false;
    });

    if (holdingsWritten || watchlistWritten || force) {
      lastRefreshTime = nowIso();
    }

    return { ok: true, date: today, count: rows.length };
  } catch (err: unknown) {
    console.error('[refresh] 抓取失败:', (err as Error).message);
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * 写入自选股行情快照（watchlist_price）。
 * 行情复用 refreshHoldings 主流程已抓取的 quotes（同一时刻同一份数据），不再二次联网抓取。
 * @param {string} today - YYYY-MM-DD
 * @param {Record<string, QuoteResult>} quotes - 主流程已抓取的行情
 * @param {boolean} isHkOpen - 港股今日是否开市
 * @param {boolean} isCnOpen - A 股今日是否开市
 */
async function refreshWatchlistPrices(
  today: string,
  quotes: Record<string, QuoteResult>,
  isHkOpen: boolean,
  isCnOpen: boolean,
  force = false,
): Promise<boolean> {
  const items = db.prepare<WatchlistItem>('SELECT code, added_price FROM watchlist').all();
  if (items.length === 0) return false;

  // 仅更新今日开市市场的自选股
  const targetItems = items.filter(it => {
    const isHK = it.code.endsWith('.HK');
    return isHK ? isHkOpen : isCnOpen;
  });
  if (targetItems.length === 0) return false;

  const updates: { code: string; date: string; price: number; prev_close: number; pct_vs_added: string }[] = [];
  for (const item of targetItems) {
    const sym = sinaSymbol(item.code);
    const q = quotes[sym];
    // 必须有行情，且如果带日期不能是历史旧日期
    if (!q || (q.lastTradeDate && q.lastTradeDate !== today)) continue;
    const addedPrice = item.added_price;
    const pct = addedPrice > 0
      ? `${((q.current - addedPrice) / addedPrice * 100).toFixed(2)}%`
      : '0.00%';
    updates.push({
      code: item.code,
      date: today,
      price: q.current,
      prev_close: q.previousClose,
      pct_vs_added: pct,
    });
  }
  if (updates.length === 0) return false;

  const signature = JSON.stringify([today, updates]);
  if (!force && signature === lastWatchlistSignature) return false;

  const upsert = db.prepare(`
    INSERT INTO watchlist_price (code, date, price, prev_close, pct_vs_added)
    VALUES (:code, :date, :price, :prev_close, :pct_vs_added)
    ON CONFLICT(code, date) DO UPDATE SET
      price=excluded.price,
      prev_close=excluded.prev_close,
      pct_vs_added=excluded.pct_vs_added
  `);

  db.exec('BEGIN');
  try {
    for (const row of updates) upsert.run(row);
    db.exec('COMMIT');
    lastWatchlistSignature = signature;
    return true;
  } catch (e: unknown) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/**
 * 交易日晚间补刷场外公募基金（.OF）官方清算净值。
 * 仅在 A 股开市日执行；若当日已补刷过且非强制则跳过。
 */
export async function refreshEveningFundNavs(options: { force?: boolean } = {}): Promise<RefreshResult> {
  const { force = false } = options;
  const day = beijingParts().day;
  if (day === 0 || day === 6) return { skipped: true, reason: 'weekend' };
  if (!marketSession('CN').open) return { skipped: true, reason: 'holiday' };

  const today = beijingDate();
  if (!force) {
    const synced = db.prepare<AppMetadata>(
      "SELECT value FROM app_metadata WHERE key = 'last_fund_nav_sync_date'"
    ).get();
    if (synced?.value === today) return { skipped: true, reason: 'already_synced' };
  }

  // 若持仓本身包含场外基金，则走完整刷新重算组合快照
  const holdingFunds = db.prepare<{ code: string }>(
    "SELECT code FROM base_holdings WHERE quantity > 0 AND code LIKE '%.OF'"
  ).all();
  if (holdingFunds.length > 0) {
    const res = await refreshHoldings({ force: true, fresh: true });
    if (res.ok) markFundNavSynced(today);
    return res;
  }

  const fundItems = db.prepare<WatchlistItem>(
    "SELECT code, added_price FROM watchlist WHERE code LIKE '%.OF'"
  ).all();
  if (fundItems.length === 0) {
    markFundNavSynced(today);
    return { skipped: true, reason: 'no_funds' };
  }

  try {
    const symbols = [...new Set(fundItems.map(it => sinaSymbol(it.code)))];
    const quotes = await fetchPrices(symbols);
    const updatedCount = writeWatchlistFundPrices(today, fundItems, quotes);
    if (updatedCount > 0) {
      lastRefreshTime = nowIso();
      markFundNavSynced(today);
      console.log(`[refresh] 晚间基金官方净值补刷完成，更新 ${updatedCount}/${fundItems.length} 只基金`);
      return { ok: true, date: today, count: updatedCount };
    }
    console.log(`[refresh] 晚间基金官方净值尚未公布（今日 ${today}），本次跳过标记以便重试`);
    return { skipped: true, reason: 'nav_not_ready' };
  } catch (err: unknown) {
    console.warn('[refresh] 晚间基金官方净值补刷失败:', (err as Error).message);
    return { ok: false, error: (err as Error).message };
  }
}

function writeWatchlistFundPrices(
  today: string,
  items: WatchlistItem[],
  quotes: Record<string, QuoteResult>,
): number {
  const upsert = db.prepare(`
    INSERT INTO watchlist_price (code, date, price, prev_close, pct_vs_added)
    VALUES (:code, :date, :price, :prev_close, :pct_vs_added)
    ON CONFLICT(code, date) DO UPDATE SET
      price=excluded.price,
      prev_close=excluded.prev_close,
      pct_vs_added=excluded.pct_vs_added
  `);
  let updated = 0;
  db.exec('BEGIN');
  try {
    for (const item of items) {
      const q = quotes[sinaSymbol(item.code)];
      if (!q || q.lastTradeDate !== today) continue;
      const pct = item.added_price > 0
        ? `${((q.current - item.added_price) / item.added_price * 100).toFixed(2)}%`
        : '0.00%';
      upsert.run({
        code: item.code,
        date: today,
        price: q.current,
        prev_close: q.previousClose,
        pct_vs_added: pct,
      });
      updated++;
    }
    db.exec('COMMIT');
    return updated;
  } catch (e: unknown) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function markFundNavSynced(today: string): void {
  db.prepare(`
    INSERT INTO app_metadata (key, value, updated_at) VALUES ('last_fund_nav_sync_date', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at
  `).run(today, nowIso());
}
