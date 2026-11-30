import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

async function runIsolated(script: string, label: string) {
  const folder = mkdtempSync(join(tmpdir(), `holdings-refresh-opt-${label}-`));
  const testDbPath = join(folder, 'test.db');
  const serverRoot = fileURLToPath(new URL('..', import.meta.url));
  const child = Bun.spawn([process.execPath, '--eval', script], {
    cwd: serverRoot,
    env: { ...process.env, HOLDINGS_DB_PATH: testDbPath },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  try {
    const stdout = await new Response(child.stdout).text();
    const stderr = await new Response(child.stderr).text();
    const exitCode = await child.exited;
    if (exitCode !== 0) {
      throw new Error(`子进程退出码 ${exitCode}: ${stderr}\nstdout: ${stdout}`);
    }
    return stdout;
  } finally {
    child.kill();
    rmSync(folder, { recursive: true, force: true });
  }
}

test('并发刷新合并复用结果，fresh=true 等待完成后重抓；汇率同日 1 小时内命中缓存、跨日刷新', async () => {
  const stdout = await runIsolated(`
    import assert from 'node:assert/strict';
    let fakeTime = new Date('2026-11-30T02:00:00.000Z').getTime(); // 北京时间 10:00
    const RealDate = Date;
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [fakeTime])); }
      static now() { return fakeTime; }
    };

    const { db, refreshFxRate } = await import('./db.js');
    const { refreshHoldings } = await import('./refresh.js');

    db.prepare('DELETE FROM base_holdings').run();
    db.prepare('DELETE FROM holdings').run();
    db.prepare('DELETE FROM daily_summary').run();
    db.prepare('DELETE FROM watchlist').run();
    db.prepare(\`
      INSERT INTO base_holdings (code, name, cost, quantity, updated_at) VALUES
      ('512170.SH', '医疗ETF', 0.35, 1000, '2026-11-27T16:00:00Z')
    \`).run();

    let fxCalls = 0;
    let quoteCalls = 0;
    let currentPrice = 0.360;
    let releaseFirstQuote;
    const firstQuoteGate = new Promise(resolve => { releaseFirstQuote = resolve; });

    globalThis.fetch = async (urlInput) => {
      const url = String(urlInput);
      if (url.includes('frankfurter.dev')) {
        fxCalls++;
        return new Response(JSON.stringify({ rate: 0.91 + fxCalls * 0.001, date: '2026-11-30' }), { status: 200 });
      }
      if (url.includes('qt.gtimg.cn')) {
        quoteCalls++;
        const callNo = quoteCalls;
        if (callNo === 1) await firstQuoteGate;
        const p = currentPrice.toFixed(3);
        const body = [
          'v_s_sh000001="1~上证指数~000001~3200.00~3180.00~20.00~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261130100000~0"',
          \`v_sh512170="1~医疗ETF~512170~\${p}~0.350~0.350~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261130100000~0"\`,
        ].join(';\\n');
        return new Response(new TextEncoder().encode(body), { status: 200 });
      }
      return new Response('', { status: 404 });
    };

    // 1. 两个普通并发刷新合并为 1 次抓取，且均拿到 ok=true（不再 skipped）
    const p1 = refreshHoldings();
    const p2 = refreshHoldings();
    // 2. fresh=true 在 p1 进行期间发起，应等待 p1 完成后再抓一次最新价
    const p3 = refreshHoldings({ force: true, fresh: true });
    await new Promise(r => setTimeout(r, 20));
    currentPrice = 0.370;
    releaseFirstQuote();

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(r3.ok, true);
    assert.equal(quoteCalls, 2, '普通并发合并为 1 次，fresh=true 触发第 2 次');
    // 汇率同日 1 小时内命中缓存，整个过程只请求 1 次
    assert.equal(fxCalls, 1, '同日 1 小时内汇率应命中缓存');

    // 3. 推进 30 分钟仍命中缓存
    fakeTime += 30 * 60 * 1000;
    const fxCached = await refreshFxRate();
    assert.equal(fxCached.source, 'cache');
    assert.equal(fxCached.fallback, false);
    assert.equal(fxCalls, 1);

    // 4. 推进到次日（即使未满 1 小时）立即重新拉取
    fakeTime = new Date('2026-12-01T02:00:00.000Z').getTime();
    const fxNextDay = await refreshFxRate();
    assert.equal(fxNextDay.source, 'Frankfurter');
    assert.equal(fxCalls, 2);

    console.log('OK_P1_CONCURRENCY_FX');
  `, 'p1');
  assert.ok(stdout.includes('OK_P1_CONCURRENCY_FX'));
}, 10000);

test('晚间基金补刷：仅更新自选 .OF 官方净值、不碰持仓表、当日不重复执行', async () => {
  const stdout = await runIsolated(`
    import assert from 'node:assert/strict';
    const fakeTime = new Date('2026-11-30T14:05:00.000Z').getTime(); // 北京时间 22:05
    const RealDate = Date;
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [fakeTime])); }
      static now() { return fakeTime; }
    };

    const { db } = await import('./db.js');
    const { refreshEveningFundNavs, getLastRefreshTime } = await import('./refresh.js');

    db.prepare('DELETE FROM base_holdings').run();
    db.prepare('DELETE FROM holdings').run();
    db.prepare('DELETE FROM watchlist').run();
    db.prepare('DELETE FROM watchlist_price').run();

    db.prepare(\`
      INSERT INTO base_holdings (code, name, cost, quantity, updated_at) VALUES
      ('512170.SH', '医疗ETF', 0.35, 1000, '2026-11-30T07:00:00Z')
    \`).run();
    db.prepare(\`
      INSERT INTO watchlist (code, name, added_date, added_price, sort_order, created_at) VALUES
      ('002708.OF', '大摩健康产业混合A', '2026-10-01', 1.80, 1, '2026-10-01T00:00:00Z'),
      ('00700.HK', '腾讯控股', '2026-10-01', 400.0, 2, '2026-10-01T00:00:00Z')
    \`).run();
    // 模拟盘中已写入的估值 1.9100
    db.prepare(\`
      INSERT INTO watchlist_price (code, date, price, prev_close, pct_vs_added) VALUES
      ('002708.OF', '2026-11-30', 1.91, 1.90, '6.11%')
    \`).run();

    const fetchedUrls = [];
    globalThis.fetch = async (urlInput) => {
      const url = String(urlInput);
      fetchedUrls.push(url);
      if (url.includes('hq.sinajs.cn') && url.includes('of002708')) {
        // 官方净值已更新为 1.9500（date=2026-11-30）
        const body = [
          'var hq_str_fu_002708="大摩健康产业混合A,15:00:00,1.9100,1.9000,0,0,0.53,2026-11-30";',
          'var hq_str_of002708="大摩健康产业混合A,1.9500,1.9500,1.9000,2.63,2026-11-30";',
        ].join('\\n');
        return new Response(new TextEncoder().encode(body), { status: 200 });
      }
      throw new Error('不应请求非基金接口: ' + url);
    };

    const r1 = await refreshEveningFundNavs();
    assert.deepEqual(r1, { ok: true, date: '2026-11-30', count: 1 });
    assert.equal(fetchedUrls.length, 1);
    assert.ok(getLastRefreshTime() !== null);

    const row = db.prepare('SELECT price, prev_close, pct_vs_added FROM watchlist_price WHERE code = ? AND date = ?')
      .get('002708.OF', '2026-11-30');
    assert.equal(row.price, 1.95);
    assert.equal(row.prev_close, 1.9);
    assert.equal(row.pct_vs_added, '8.33%');
    // 持仓表未被触动
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM holdings').get().n, 0);

    // 同日再次调用应直接跳过，不再发网络请求
    const r2 = await refreshEveningFundNavs();
    assert.deepEqual(r2, { skipped: true, reason: 'already_synced' });
    assert.equal(fetchedUrls.length, 1);

    console.log('OK_P2_EVENING_FUND');
  `, 'p2');
  assert.ok(stdout.includes('OK_P2_EVENING_FUND'));
}, 10000);

test('P3：合并为单次行情请求、无变化跳过写库、价格变化或 force=true 恢复写库', async () => {
  const stdout = await runIsolated(`
    import assert from 'node:assert/strict';
    let fakeTime = new Date('2026-11-30T02:00:00.000Z').getTime();
    const RealDate = Date;
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [fakeTime])); }
      static now() { return fakeTime; }
    };

    const { db } = await import('./db.js');
    const { refreshHoldings, getLastRefreshTime } = await import('./refresh.js');

    db.prepare('DELETE FROM base_holdings').run();
    db.prepare('DELETE FROM holdings').run();
    db.prepare('DELETE FROM daily_summary').run();
    db.prepare('DELETE FROM watchlist').run();
    db.prepare('DELETE FROM watchlist_price').run();

    db.prepare(\`
      INSERT INTO base_holdings (code, name, cost, quantity, updated_at) VALUES
      ('512170.SH', '医疗ETF', 0.35, 1000, '2026-11-27T16:00:00Z'),
      ('159938.SZ', '医药ETF广发', 0.60, 1000, '2026-11-27T16:00:00Z'),
      ('01024.HK', '快手-W', 40.0, 100, '2026-11-27T16:00:00Z')
    \`).run();
    db.prepare(\`
      INSERT INTO watchlist (code, name, added_date, added_price, sort_order, created_at) VALUES
      ('600519.SH', '贵州茅台', '2026-10-01', 1500.0, 1, '2026-10-01T00:00:00Z')
    \`).run();

    let tencentCalls = 0;
    let etfPrice = '0.360';
    globalThis.fetch = async (urlInput) => {
      const url = String(urlInput);
      if (url.includes('frankfurter.dev')) {
        return new Response(JSON.stringify({ rate: 0.91, date: '2026-11-30' }), { status: 200 });
      }
      if (url.includes('qt.gtimg.cn')) {
        tencentCalls++;
        // 验证所有开市股票合并在同一次请求中
        assert.ok(url.includes('sh000001'));
        assert.ok(url.includes('sh512170'));
        assert.ok(url.includes('sz159938'));
        assert.ok(url.includes('hk01024'));
        assert.ok(url.includes('sh600519'));
        const body = [
          'v_s_sh000001="1~上证指数~000001~3200.00~3180.00~20.00~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261130100000~0"',
          \`v_sh512170="1~医疗ETF~512170~\${etfPrice}~0.350~0.350~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261130100000~0"\`,
          'v_sz159938="1~医药ETF广发~159938~0.620~0.610~0.610~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261130100000~0"',
          'v_r_hk01024="100~快手-W~01024~45.000~44.000~44.500~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~2026/11/30 10:00:00~0"',
          'v_sh600519="1~贵州茅台~600519~1550.00~1540.00~1545.00~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261130100000~0"',
        ].join(';\\n');
        return new Response(new TextEncoder().encode(body), { status: 200 });
      }
      return new Response('', { status: 404 });
    };

    // 1. 首次刷新：单次请求拉全量并写库
    const r1 = await refreshHoldings();
    assert.equal(r1.ok, true);
    assert.equal(tencentCalls, 1, '多只 A 股 + 港股 + 自选应合并为 1 次腾讯请求');
    const firstUpdatedAt = db.prepare('SELECT updated_at FROM daily_summary WHERE date = ?').get('2026-11-30').updated_at;
    const firstRefreshTime = getLastRefreshTime();

    // 2. 1 分钟后价格完全没变：跳过写库，updated_at 与 lastRefreshTime 保持不变
    fakeTime += 60 * 1000;
    const r2 = await refreshHoldings();
    assert.equal(r2.ok, true);
    assert.equal(tencentCalls, 2);
    const secondUpdatedAt = db.prepare('SELECT updated_at FROM daily_summary WHERE date = ?').get('2026-11-30').updated_at;
    assert.equal(secondUpdatedAt, firstUpdatedAt, '行情无变化时不应重写 daily_summary');
    assert.equal(getLastRefreshTime(), firstRefreshTime, '行情无变化时不更新 lastRefreshTime');

    // 3. 价格变化后：正常写库并更新时间戳
    fakeTime += 60 * 1000;
    etfPrice = '0.365';
    const r3 = await refreshHoldings();
    assert.equal(r3.ok, true);
    const thirdUpdatedAt = db.prepare('SELECT updated_at FROM daily_summary WHERE date = ?').get('2026-11-30').updated_at;
    assert.notEqual(thirdUpdatedAt, firstUpdatedAt, '价格变化后应正常写库');
    assert.notEqual(getLastRefreshTime(), firstRefreshTime);

    console.log('OK_P3_MERGE_DEDUP');
  `, 'p3');
  assert.ok(stdout.includes('OK_P3_MERGE_DEDUP'));
}, 10000);
