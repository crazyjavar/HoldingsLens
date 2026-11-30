import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('港股休市、A股开市时，即使 force=true 刷新，今日收益也不计算港股上周收益', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'holdings-holiday-test-'));
  const testDbPath = join(folder, 'test.db');
  const serverRoot = fileURLToPath(new URL('..', import.meta.url));

  const child = Bun.spawn([process.execPath, '--eval', `
    import assert from 'node:assert/strict';
    const fakeTime = new Date('2026-10-19T06:00:00.000Z').getTime();
    const RealDate = Date;
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [fakeTime])); }
      static now() { return fakeTime; }
    };

    const { db } = await import('./db.js');
    const { refreshHoldings } = await import('./refresh.js');

    // 1. 准备测试基础持仓：一只港股 + 一只 A 股
    db.prepare('DELETE FROM base_holdings').run();
    db.prepare('DELETE FROM holdings').run();
    db.prepare('DELETE FROM daily_summary').run();

    db.prepare(\`
      INSERT INTO base_holdings (code, name, cost, quantity, updated_at) VALUES
      ('01024.HK', '快手-W', 40.0, 1600, '2026-10-16T16:00:00Z'),
      ('512170.SH', '医疗ETF', 0.35, 427900, '2026-10-16T16:00:00Z')
    \`).run();

    // 2. 插入上周五（2026-10-16）的历史持仓快照
    db.prepare(\`
      INSERT INTO holdings (date, code, name, market, cost, prev_close, price, quantity, day_pnl, day_pnl_pct, total_pnl, total_pnl_pct, weight) VALUES
      ('2026-10-16', '01024.HK', '快手-W', 37414.2, 40.0, 28.58, 29.3, 1600, 919.4, '2.519%', -26585.8, '-41.54%', '20.00%'),
      ('2026-10-16', '512170.SH', '医疗ETF', 137783.8, 0.35, 0.329, 0.322, 427900, -2995.3, '-2.127%', -11981.2, '-8.00%', '80.00%')
    \`).run();

    db.prepare(\`
      INSERT INTO daily_summary (date, total_market, total_day_pnl, total_day_pct, total_pnl, total_pnl_pct, updated_at) VALUES
      ('2026-10-16', 175198.0, -2075.9, '-1.171%', -38567.0, '-22.01%', '2026-10-16T16:10:00Z')
    \`).run();

    // 3. Mock 行情接口
    globalThis.fetch = async (urlInput) => {
      const url = String(urlInput);
      if (url.includes('frankfurter.app') || url.includes('api.exchangerate.host')) {
        return new Response(JSON.stringify({ rates: { CNY: 0.88 } }), { status: 200 });
      }
      if (url.includes('qt.gtimg.cn')) {
        let body = '';
        if (url.includes('hk01024')) {
          body += 'v_r_hk01024="100~快手-W~01024~29.300~28.580~29.000~1000~0~0~29.300~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~2026/10/16 16:08:24~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0";\\n';
        }
        if (url.includes('sh000001')) {
          body += 'v_s_sh000001="1~上证指数~000001~3200.00~3180.00~20.00~1000~2000~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261019140000~0";\\n';
        }
        if (url.includes('sh512170')) {
          body += 'v_sh512170="1~医疗ETF~512170~0.328~0.322~0.320~1000~2000~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261019140000~0";\\n';
        }
        return new Response(new TextEncoder().encode(body), { status: 200 });
      }
      return new Response('', { status: 404 });
    };

    // 4. 执行刷新（带 force: true，模拟手动点击立即刷新）
    const result = await refreshHoldings({ force: true });
    assert.equal(result.ok, true);

    const todayHoldings = db.prepare(
      'SELECT code, day_pnl, day_pnl_pct, price FROM holdings WHERE date = ?'
    ).all('2026-10-19');

    const hkRow = todayHoldings.find(h => h.code === '01024.HK');
    const cnRow = todayHoldings.find(h => h.code === '512170.SH');

    assert.equal(hkRow.day_pnl, 0.0);
    assert.equal(hkRow.day_pnl_pct, '0.00%');
    assert.equal(hkRow.price, 29.3);

    assert.equal(cnRow.day_pnl, 2567.4);
    assert.equal(cnRow.day_pnl_pct, '1.863%');

    const summary = db.prepare(
      'SELECT total_day_pnl, total_day_pct FROM daily_summary WHERE date = ?'
    ).get('2026-10-19');

    assert.equal(summary.total_day_pnl, 2567.4);
    console.log('SUCCESS_HOLIDAY_TEST');
  `], {
    cwd: serverRoot,
    env: { ...process.env, HOLDINGS_DB_PATH: testDbPath },
    stdout: 'pipe', stderr: 'pipe',
  });

  try {
    const stdout = await new Response(child.stdout).text();
    const stderr = await new Response(child.stderr).text();
    const exitCode = await child.exited;
    if (exitCode !== 0) {
      throw new Error(`子进程退出码 ${exitCode}: ${stderr}\nstdout: ${stdout}`);
    }
    assert.ok(stdout.includes('SUCCESS_HOLIDAY_TEST'), '测试未正常输出 SUCCESS 标志');
  } finally {
    child.kill();
    rmSync(folder, { recursive: true, force: true });
  }
}, 10000);

test('未覆盖年份两市休市无今日成交时，即使 force=true 也跳过写入', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'holdings-unknown-holiday-test-'));
  const testDbPath = join(folder, 'test.db');
  const serverRoot = fileURLToPath(new URL('..', import.meta.url));

  const child = Bun.spawn([process.execPath, '--eval', `
    import assert from 'node:assert/strict';
    // 2028-01-03 为周一（未录入日历），模拟两市休市且行情日期停留在 2027-12-31
    const fakeTime = new Date('2028-01-03T06:00:00.000Z').getTime();
    const RealDate = Date;
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [fakeTime])); }
      static now() { return fakeTime; }
    };

    const { db } = await import('./db.js');
    const { refreshHoldings } = await import('./refresh.js');

    db.prepare('DELETE FROM base_holdings').run();
    db.prepare('DELETE FROM holdings').run();
    db.prepare('DELETE FROM daily_summary').run();

    db.prepare(\`
      INSERT INTO base_holdings (code, name, cost, quantity, updated_at) VALUES
      ('01024.HK', '快手-W', 40.0, 1600, '2027-12-31T16:00:00Z'),
      ('512170.SH', '医疗ETF', 0.35, 427900, '2027-12-31T16:00:00Z')
    \`).run();

    globalThis.fetch = async (urlInput) => {
      const url = String(urlInput);
      if (url.includes('frankfurter.dev')) {
        return new Response(JSON.stringify({ rate: 0.90, date: '2027-12-31' }), { status: 200 });
      }
      if (url.includes('qt.gtimg.cn')) {
        let body = '';
        if (url.includes('hk01024')) {
          body += 'v_r_hk01024="100~快手-W~01024~29.300~28.580~29.000~1000~0~0~29.300~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~2027/12/31 12:08:24~0";\\n';
        }
        if (url.includes('sh000001')) {
          body += 'v_s_sh000001="1~上证指数~000001~3200.00~3180.00~20.00~1000~2000~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20271231150000~0";\\n';
        }
        if (url.includes('sh512170')) {
          body += 'v_sh512170="1~医疗ETF~512170~0.328~0.322~0.320~1000~2000~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20271231150000~0";\\n';
        }
        return new Response(new TextEncoder().encode(body), { status: 200 });
      }
      return new Response('', { status: 404 });
    };

    const result = await refreshHoldings({ force: true });
    assert.deepEqual(result, { skipped: true, reason: 'no_market_open' });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM holdings WHERE date = ?').get('2028-01-03').n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_summary WHERE date = ?').get('2028-01-03').n, 0);
    console.log('SUCCESS_UNKNOWN_HOLIDAY_TEST');
  `], {
    cwd: serverRoot,
    env: { ...process.env, HOLDINGS_DB_PATH: testDbPath },
    stdout: 'pipe', stderr: 'pipe',
  });

  try {
    const stdout = await new Response(child.stdout).text();
    const stderr = await new Response(child.stderr).text();
    const exitCode = await child.exited;
    if (exitCode !== 0) {
      throw new Error(`子进程退出码 ${exitCode}: ${stderr}\nstdout: ${stdout}`);
    }
    assert.ok(stdout.includes('SUCCESS_UNKNOWN_HOLIDAY_TEST'), '测试未正常输出 SUCCESS 标志');
  } finally {
    child.kill();
    rmSync(folder, { recursive: true, force: true });
  }
}, 10000);
