import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

// 执行实际加载函数，替换网络和渲染边界；不访问用户服务或数据库。
function loader(file: string, start: string, end: string, context: Record<string, unknown>, name: string) {
  const source = readFileSync(new URL(`../../public/js/${file}`, import.meta.url), 'utf8');
  const begin = source.indexOf(start);
  const finish = source.indexOf(end, begin);
  assert.ok(begin >= 0 && finish > begin);
  const sandbox = createContext(context);
  runInContext(source.slice(begin, finish).replace(/export /g, '') + `\nglobalThis.run = ${name};`, sandbox);
  return sandbox.run as (silent?: boolean, force?: boolean) => Promise<void>;
}

test('持仓跳过相同数据与时间戳更新，周战报状态变化仍渲染', async () => {
  let payload = { holdings: [{ code: '512170.SH', name: 'ETF', market: 100, price: 1, quantity: 100 }],
    summary: { total_market: 100, updated_at: 'first', week_report_ready: false } };
  let renders = 0;
  const state = {};
  const run = loader('rendering.js', 'let latestRenderSnapshot', '// ── KPI', {
    state, invalidateTransactionDetails: () => {}, fetch: async () => Response.json(payload), render: () => renders++,
    document: { getElementById: () => ({ textContent: '' }) },
    toNum: (v: unknown) => Number(v) || 0, classify: () => 'ETF'
  }, 'loadLatest');
  await run();
  for (let i = 0; i < 10; i++) await run();
  assert.equal(renders, 1);
  payload.summary.updated_at = 'second'; await run(); assert.equal(renders, 1);
  payload.summary.week_report_ready = true; await run(); assert.equal(renders, 2);
  payload.holdings[0].price = 2; await run(); assert.equal(renders, 3);
  await run(false, true); assert.equal(renders, 4);
});

test('历史相同数据跳过渲染，变化、清空、CDN恢复正常更新', async () => {
  let history = [{ date: '2026-10-09', total_day_pnl: 10 }];
  let renders = 0;
  const context: Record<string, unknown> = {
    state: {}, fetch: async () => Response.json({ history }),
    renderHistoryChart: () => renders++, echarts: {}
  };
  const run = loader('history.js', 'let historyRenderSnapshot', '// ── 历史趋势图渲染', context, 'loadHistory');
  await run(); for (let i = 0; i < 10; i++) await run(); assert.equal(renders, 1);
  history[0].total_day_pnl = 20; await run(); assert.equal(renders, 2);
  history = []; await run(); assert.equal(renders, 3);
  delete context.echarts; await run(); assert.equal(renders, 4);
  context.echarts = {}; await run(); assert.equal(renders, 5);
});

test('自选相同列表跳过渲染，价格与拖拽顺序变化触发更新', async () => {
  let list = [{ code: 'A', current_price: 1 }, { code: 'B', current_price: 2 }];
  let renders = 0;
  const context: Record<string, unknown> = { wlList: [], fetch: async () => Response.json({ watchlist: list }) };
  context.renderWatchlist = (next: unknown) => { context.wlList = next; renders++; };
  const run = loader('watchlist.js', 'let watchlistLoaded', 'function pctBadgeValueOnly', context, 'loadWatchlist');
  await run(); for (let i = 0; i < 10; i++) await run(); assert.equal(renders, 1);
  list[0].current_price = 3; await run(); assert.equal(renders, 2);
  context.wlList = [...context.wlList as unknown[]].reverse();
  await run(); assert.equal(renders, 3);
});

test('指数相同数据跳过 DOM 更新，月收益变化仍更新', async () => {
  let changes = 0, comparisons = 0;
  const indexBar = { set innerHTML(_: string) { changes++; } };
  let payload = { indices: [{ name: 'Index', current: 100, changeVal: 1, changePct: 1 }], month_change: { sh000001: 1 } };
  const run = loader('indices.js', 'let indicesRenderSnapshot', '// ── 渲染跑赢', {
    state: {}, fetch: async () => Response.json(payload),
    document: { getElementById: () => indexBar }, escapeHtml: (v: string) => v,
    renderComparePanel: () => comparisons++, console
  }, 'loadIndices');
  await run(); for (let i = 0; i < 10; i++) await run();
  assert.equal(changes, 1); assert.equal(comparisons, 1);
  payload.month_change.sh000001 = 2; await run();
  assert.equal(changes, 2); assert.equal(comparisons, 2);
});

test('隐私：两处流水正文与属性移除，切换时等待中的响应不能恢复金额', async () => {
  const state = { hideValues: true, holdings: [] };
  const card = { innerHTML: '', isConnected: true, querySelector: () => null, querySelectorAll: () => [] };
  let calls = 0;
  let finish!: (value: unknown) => void;
  const fixture = { base: { name: 'fixture', cost: 42.125, quantity: 171 }, transactions: [{
    id: 1, type: 'buy', code: 'TEST.SH', trade_date: '2026-10-27', quantity: 171,
    price: 42.125, amount_cny: 98765.43, fx_rate: 1, note: '', is_initial: 0,
  }] };
  const context = {
    state, toNum: Number, getTransactionDetail: () => { calls++; return new Promise(resolve => { finish = resolve; }); },
    hideTxTooltip: () => {}, escapeHtml: (s: unknown) => String(s ?? ''),
    numberFormatter: new Intl.NumberFormat(), priceFormatter: new Intl.NumberFormat(), moneyFormatter: new Intl.NumberFormat(),
  };
  const load = loader('rendering.js', 'function maskHoldingDetail', 'export function render', context, 'loadHoldingDetail') as unknown as
    (code: string, name: string, element: typeof card) => Promise<void>;
  await load('TEST.SH', 'fixture', card);
  assert.equal(calls, 0);
  assert.match(card.innerHTML, /隐私模式/);
  state.hideValues = false;
  const pending = load('TEST.SH', 'fixture', card);
  state.hideValues = true;
  finish(fixture);
  await pending;
  assert.doesNotMatch(card.innerHTML, /98765|42\.125|data-amount|data-profit|171/);
  state.hideValues = false;
  const normal = load('TEST.SH', 'fixture', card); finish(fixture); await normal;
  assert.match(card.innerHTML, /data-amount-cny="98765.43"/);
  state.hideValues = true;
  await load('TEST.SH', 'fixture', card);
  assert.doesNotMatch(card.innerHTML, /98765|data-price|data-quantity/);

  const tbody = { innerHTML: '' }, empty = { hidden: false };
  const draw = loader('transactions.js', 'function renderTxList', '// 供内联', {
    state, document: { getElementById: (id: string) => id === 'txTableBody' ? tbody : empty },
    mgmtHoldingsList: [], escapeHtml: String, formatDayPercent: String, moneyFormatter: new Intl.NumberFormat(),
  }, 'renderTxList') as unknown as (list: unknown[]) => void;
  draw(fixture.transactions);
  assert.match(tbody.innerHTML, /隐私模式/);
  assert.doesNotMatch(tbody.innerHTML, /98765|42\.125|171/);
  state.hideValues = false; draw(fixture.transactions);
  assert.match(tbody.innerHTML, /title="¥98765.43"/);
});

test('交易详情：并发合并、重复搜索缓存命中、写入失效及旧响应不回填', async () => {
  let calls = 0;
  const finishes: ((r: Response) => void)[] = [];
  const source = readFileSync(new URL('../../public/js/transaction-cache.js', import.meta.url), 'utf8');
  const sandbox = createContext({ Date, fetch: () => { calls++; return new Promise<Response>(resolve => finishes.push(resolve)); } });
  runInContext(source.replace(/export /g, '') + '\nglobalThis.get = getTransactionDetail; globalThis.clear = invalidateTransactionDetails;', sandbox);
  const first = sandbox.get('A'), second = sandbox.get('A');
  assert.equal(calls, 1);
  finishes.shift()!(Response.json({ version: 1 }));
  await Promise.all([first, second]);
  await sandbox.get('A'); assert.equal(calls, 1);
  sandbox.clear();
  const old = sandbox.get('A');
  sandbox.clear();
  const fresh = sandbox.get('A');
  assert.equal(calls, 3);
  finishes[1](Response.json({ version: 3 })); await fresh;
  finishes[0](Response.json({ version: 2 })); await old;
  assert.equal((await sandbox.get('A')).version, 3);
});

test('隐私：残留悬浮层清空，盈利金额遮罩，动画回调不能重新写入', () => {
  const tip = { innerHTML: '98765.43', classList: { remove: () => {} } };
  const hide = loader('rendering.js', 'function hideTxTooltip', 'function updateBannerActive', {
    document: { getElementById: () => tip },
  }, 'hideTxTooltip');
  hide(); assert.equal(tip.innerHTML, '');
  const state = { hideValues: false, holdings: [{ name: 'fixture', pnl: 98765.43 }] };
  const pnl = { innerHTML: '' };
  const draw = loader('rendering.js', 'function renderPnl', '// ── 表格渲染', {
    state, document: { getElementById: () => pnl }, escapeHtml: String, moneyFormatter: new Intl.NumberFormat(),
  }, 'renderPnl');
  state.hideValues = true; draw(); assert.doesNotMatch(pnl.innerHTML, /98,765|98765/);
  const el = { textContent: '' };
  let callback!: () => void;
  const animate = loader('effects.js', 'export function animateNumericKpi', '// ── AI', {
    state, document: { getElementById: () => el }, formatPercent: String, formatDayPercent: String,
    moneyFormatter: new Intl.NumberFormat(), gsap: { to: (_: unknown, opts: { onUpdate: () => void }) => { callback = opts.onUpdate; } },
  }, 'animateNumericKpi') as unknown as (id: string, value: number) => void;
  state.hideValues = false; animate('test', 98765.43);
  state.hideValues = true; el.textContent = '****'; callback();
  assert.equal(el.textContent, '****');
});

test('隐私：交易草稿移出 DOM、禁止隐藏状态提交并可恢复', () => {
  const state = { hideValues: false };
  const elements: Record<string, { value: string; textContent: string; disabled: boolean; addEventListener: () => void }> = {};
  for (const id of ['mgmtCode','mgmtQty','mgmtAmt','mgmtNote','mgmtHint','mgmtErr','mgmtSubmit']) {
    elements[id] = { value: '', textContent: '', disabled: false, addEventListener: () => {} };
  }
  elements.mgmtCode.value = 'TEST.SH'; elements.mgmtQty.value = '171'; elements.mgmtAmt.value = '98765.43';
  const sync = loader('transactions.js', 'let hiddenTransactionDraft', '// 默认日期', {
    state, document: { getElementById: (id: string) => elements[id] }, cachedFxRateFE: .9,
  }, 'syncTransactionPrivacy');
  state.hideValues = true; sync();
  assert.equal(elements.mgmtQty.value, ''); assert.equal(elements.mgmtAmt.value, '');
  assert.equal(elements.mgmtHint.textContent, ''); assert.equal(elements.mgmtSubmit.disabled, true);
  state.hideValues = false; sync();
  assert.equal(elements.mgmtQty.value, '171'); assert.equal(elements.mgmtAmt.value, '98765.43');
  assert.match(elements.mgmtHint.textContent, /577\.576/); assert.equal(elements.mgmtSubmit.disabled, false);
});

test('隐私：从周报切到日视图后清空隐藏节点中的旧金额', () => {
  const elements: Record<string, any> = {};
  const element = (id: string) => elements[id] ||= { hidden: false, textContent: '', style: {},
    classList: { add: () => {}, remove: () => {} }, querySelectorAll: () => [] };
  const state = { hideValues: false, effectMode: 'weekly', weekModeInitialized: true };
  const draw = loader('effects.js', 'const cutePhrases', "document.getElementById('effectSwitch').addEventListener", {
    state, document: { getElementById: element }, moneyFormatter: new Intl.NumberFormat(), formatPercent: String,
    toNum: Number, setInterval: () => 1, clearInterval: () => {}, cancelAnimationFrame: () => {},
  }, 'renderEffect') as unknown as (rate: number, day: number, summary: unknown) => void;
  const summary = { week_report_ready: true, week_pnl: 98765.43, week_pnl_pct: '10%', week_start: '2026-10-19', week_end: '2026-10-23' };
  draw(1, 1, summary);
  assert.match(element('weeklyReportValue').textContent, /98,765/);
  state.effectMode = 'daily'; draw(1, 1, summary);
  state.hideValues = true; draw(1, 1, summary);
  assert.equal(element('weeklyReportValue').textContent, '');
  assert.equal(element('weeklyReportRate').textContent, '');
});
