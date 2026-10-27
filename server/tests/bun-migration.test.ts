import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { request } from 'node:http';
import { connect } from 'node:net';

// 本机 HTTP 验收不经过系统代理；同时允许精确控制原始 Host。
function localFetch(url: string, init: RequestInit = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: init.method || 'GET', headers: Object.fromEntries(new Headers(init.headers)) }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(Buffer.from(chunk)));
      res.on('end', () => resolve(new Response(Buffer.concat(chunks), {
        status: res.statusCode, headers: res.headers as Record<string, string>,
      })));
    });
    req.on('error', reject);
    req.end(init.body || undefined);
  });
}

// 原始 socket 可发送无 Host 的 HTTP/1.0 请求，验证中间件不会把非法 URL 抛成 500。
function rawHttp(port: string, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(Number(port), '127.0.0.1');
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => { data += chunk; });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
    socket.write(text);
    socket.end();
  });
}


for (const entry of ['app.ts', 'dist/app.js']) {
  test(`Bun HTTP 验收 (${entry})：静态文件、SQLite 写入与撤销`, async () => {
    const folder = mkdtempSync(join(tmpdir(), 'holdings-bun-'));
    const serverRoot = fileURLToPath(new URL('..', import.meta.url));
    const child = Bun.spawn([process.execPath, '--eval', `
      import app from ${JSON.stringify('./' + entry)};
      const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch });
      console.log('BUN_CHECK_PORT=' + server.port);
    `], {
      cwd: serverRoot,
      env: { ...process.env, HOLDINGS_DB_PATH: join(folder, 'test.db') },
      stdout: 'pipe', stderr: 'pipe',
    });
    try {
      const reader = child.stdout.getReader();
      let output = '';
      let port = '';
      while (!port) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error('验收服务器提前退出: ' + await new Response(child.stderr).text());
        output += new TextDecoder().decode(chunk.value);
        port = output.match(/BUN_CHECK_PORT=(\d+)/)?.[1] || '';
      }
      reader.releaseLock();
      const url = `http://127.0.0.1:${port}`;
      const home = await localFetch(url);
      assert.equal(home.status, 200);
      assert.match(home.headers.get('content-type') || '', /text\/html/);
      assert.match(await home.text(), /HoldingsLens/);
      for (const path of ['/app.js', '/js/history.js', '/style.css', '/favicon.svg', '/' + encodeURIComponent('持仓明细展示.html')]) {
        const response = await localFetch(url + path);
        assert.equal(response.status, 200, path);
        assert.ok((await response.arrayBuffer()).byteLength > 0, path);
      }
      assert.equal((await localFetch(url + '/missing-file')).status, 404);
      assert.equal((await (await localFetch(url + '/api/status')).json()).status, 'ok');
      // 所有入口必须在解析请求、写库、行情请求和通知之前拒绝跨站调用。
      for (const [method, path] of [['POST', '/api/transactions'], ['DELETE', '/api/transactions/1'],
        ['POST', '/api/watchlist'], ['DELETE', '/api/watchlist/TEST'], ['PATCH', '/api/watchlist/reorder'],
        ['POST', '/api/holdings/refresh'], ['POST', '/api/holdings/push-test']]) {
        for (const headers of [{}, { Origin: 'https://evil.example' }, { Origin: 'null' },
          { Origin: url, 'Sec-Fetch-Site': 'cross-site' }, { Origin: url, Host: 'evil.example' },
          { Origin: url + '.evil.example' }, { Origin: 'http://localhost:' + port }]) {
          const denied = await localFetch(url + path, { method, headers: headers as Record<string, string> });
          assert.equal(denied.status, 403, method + ' ' + path + JSON.stringify(headers));
        }
      }
      const rebound = await localFetch(url + '/api/status', { headers: { Host: 'evil.example' } });
      assert.equal(rebound.status, 403);
      assert.equal((await localFetch(url + '/api/status', { headers: { Host: 'localhost.evil.example' } })).status, 403);
      // 无 Host 的 HTTP/1.0 请求必须被显式拒绝，而不是在 new URL 处抛 500。
      const noHost = await rawHttp(port, 'GET /api/status HTTP/1.0\r\n\r\n');
      assert.match(noHost, /^HTTP\/1\.[01] 400/, noHost.split('\r\n')[0]);
      const initial = await (await localFetch(url + '/api/base-holdings')).json();
      const original = initial.holdings.find((h: { code: string }) => h.code === '512170.SH');
      const created = await localFetch(url + '/api/transactions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url },
        body: JSON.stringify({ code: original.code, type: 'buy', trade_date: '2026-10-10', quantity: 100, amount_cny: 40, note: '验收模拟交易' }),
      });
      assert.equal(created.status, 200);
      assert.equal((await created.json()).new_quantity, original.quantity + 100);
      const list = await (await localFetch(url + '/api/transactions?limit=50')).json();
      assert.equal(list.transactions.length, 1);
      assert.equal(list.transactions[0].note, '验收模拟交易');
      const undone = await localFetch(url + '/api/transactions/' + list.transactions[0].id, { method: 'DELETE', headers: { Origin: url } });
      assert.equal(undone.status, 200);
      assert.equal((await undone.json()).new_quantity, original.quantity);
      assert.equal((await (await localFetch(url + '/api/transactions?limit=50')).json()).transactions.length, 0);
    } finally {
      child.kill();
      await child.exited;
      rmSync(folder, { recursive: true, force: true });
    }
  }, 10000);
}

test('GBK 中文行情解码兼容', () => {
  assert.equal(new TextDecoder('gbk').decode(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])), '中文');
});

test('macOS 通知使用的子进程回调接口兼容（不发送通知）', async () => {
  await new Promise<void>((resolve, reject) => execFile('/usr/bin/true', [], err => err ? reject(err) : resolve()));
});
