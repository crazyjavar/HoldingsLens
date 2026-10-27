import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

async function isolated(script: string) {
  const folder = mkdtempSync(join(tmpdir(), 'holdings-maintenance-'));
  const child = Bun.spawn([process.execPath, '--eval', `import assert from 'node:assert/strict';\n${script}`], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, HOLDINGS_DB_PATH: join(folder, 'test.db'), TEST_FOLDER: folder }, stdout: 'pipe', stderr: 'pipe',
  });
  try {
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    assert.equal(code, 0, stdout + stderr);
  } finally { child.kill(); await child.exited; rmSync(folder, { recursive: true, force: true }); }
}

test('校准源码和编译版：环境路径、只读预览、历史汇总、写前备份、缺表与缺库拒绝', async () => {
  await isolated(`
    import { existsSync } from 'node:fs';
    import { DatabaseSync } from 'node:sqlite';
    const { db, DB_PATH } = await import('./db.ts');
    const { DB_PATH: compiledPath } = await import('./dist/paths.js');
    assert.equal(DB_PATH, process.env.HOLDINGS_DB_PATH);
    assert.equal(compiledPath, DB_PATH);
    db.exec("DELETE FROM base_holdings; DELETE FROM opening_holdings;");
    db.prepare('INSERT INTO base_holdings VALUES (?,?,?,?,?)').run('TEST.HK','test',99,200,'old');
    db.prepare('INSERT INTO opening_holdings VALUES (?,?,?,?,?)').run('TEST.HK','test',10,100,'old');
    db.prepare('INSERT INTO transactions (code,type,trade_date,price,quantity,amount_cny,fx_rate,note,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run('TEST.HK','buy','2026-10-20',99,100,3000,.9,'fixture','old');
    db.prepare('INSERT INTO holdings (date,code,name,market,cost,price,quantity,total_pnl) VALUES (?,?,?,?,?,?,?,?)')
      .run('2026-10-21','TEST.HK','test',5000,99,25,200,-100);
    db.prepare('INSERT INTO daily_summary (date,total_pnl,total_pnl_pct) VALUES (?,?,?)').run('2026-10-21',-100,'bad');
    const dump = () => JSON.stringify(['base_holdings','holdings','daily_summary'].map(t=>db.prepare('SELECT * FROM '+t).all()));
    const before = dump();
    const { recalibrate } = await import('./scripts/recalibrate_hk_costs.ts');
    const { recalibrate: compiled } = await import('./dist/scripts/recalibrate_hk_costs.js');
    const plan = recalibrate(DB_PATH);
    assert.equal(plan.mode,'dry-run');
    assert.equal(plan.bases[0].cost,20);
    assert.equal(dump(),before);
    assert.deepEqual(compiled(DB_PATH),plan);
    assert.equal(dump(),before);
    const result = recalibrate(DB_PATH,true,process.env.TEST_FOLDER+'/backups');
    assert.ok(result.backup);
    const backup = new DatabaseSync(result.backup,{readOnly:true});
    assert.equal(backup.prepare('SELECT cost FROM base_holdings').get().cost,99);
    backup.close();
    assert.equal(db.prepare('SELECT cost FROM base_holdings').get().cost,20);
    assert.equal(db.prepare('SELECT total_pnl FROM holdings').get().total_pnl,1000);
    assert.equal(db.prepare('SELECT total_pnl FROM daily_summary').get().total_pnl,1000);
    const missing=process.env.TEST_FOLDER+'/missing.db';
    assert.throws(()=>recalibrate(missing),/不存在或为空/);
    assert.equal(existsSync(missing),false);
    const empty=process.env.TEST_FOLDER+'/empty.db'; new DatabaseSync(empty).close();
    assert.throws(()=>recalibrate(empty),/不存在或为空/);
    const wrong=process.env.TEST_FOLDER+'/wrong.db'; const wrongDb=new DatabaseSync(wrong); wrongDb.exec('CREATE TABLE other(id)'); wrongDb.close();
    assert.throws(()=>recalibrate(wrong,true),/缺少/);
    db.close();
  `);
}, 10000);

test('旧库升级：幂等建表索引及期初标记，修改备注不绕过保护，新交易备注不冒充期初', async () => {
  await isolated(`
    import { DatabaseSync } from 'node:sqlite';
    const old = new DatabaseSync(process.env.HOLDINGS_DB_PATH);
    old.exec("CREATE TABLE transactions(id INTEGER PRIMARY KEY,code TEXT,type TEXT,trade_date TEXT,price REAL,quantity REAL,amount_cny REAL,fx_rate REAL,note TEXT,created_at TEXT);");
    old.prepare('INSERT INTO transactions VALUES (1,?,?,?,?,?,?,?,?,?)').run('512170.SH','buy','2026-01-01',1,1,1,1,'初始持仓','old');
    old.close();
    const {db} = await import('./db.ts');
    assert.equal(db.prepare('SELECT is_initial FROM transactions WHERE id=1').get().is_initial,1);
    db.prepare('UPDATE transactions SET note=? WHERE id=1').run('备注已改');
    const {default:tx} = await import('./routes/transactions.ts');
    assert.equal((await tx.request('/1',{method:'DELETE'})).status,400);
    const created=await tx.request('/',{method:'POST',body:JSON.stringify({code:'512170.SH',type:'buy',trade_date:'2026-10-27',quantity:1,amount_cny:1,note:'初始持仓'})});
    assert.equal(created.status,200);
    const row=db.prepare('SELECT * FROM transactions ORDER BY id DESC LIMIT 1').get();
    assert.equal(row.is_initial,0);
    assert.equal((await tx.request('/'+row.id,{method:'DELETE'})).status,200);
    assert.ok(db.prepare("PRAGMA index_list('transactions')").all().some(r=>r.name==='idx_transactions_trade_date'));
    const plan=db.prepare('EXPLAIN QUERY PLAN SELECT * FROM transactions ORDER BY trade_date DESC,id DESC LIMIT 50').all();
    assert.ok(plan.every(r=>!r.detail.includes('TEMP B-TREE')));
    db.close();
  `);
},10000);

test('自选写接口：新增、重复、排序、删除级联及失败返回', async () => {
  await isolated(`
    const {db} = await import('./db.ts');
    globalThis.fetch = async () => new Response('v_sh600000="1~Test~600000~10~9";');
    const {default:watchlist} = await import('./routes/watchlist.ts');
    const request=(method,path,body)=>watchlist.request(path,{method,body:JSON.stringify(body)});
    assert.equal((await request('POST','/',{code:'600000.SH'})).status,200);
    assert.equal((await request('POST','/',{code:'600000.SH'})).status,409);
    assert.equal((await request('PATCH','/reorder',{codes:['600000.SH']})).status,200);
    assert.equal(db.prepare('SELECT sort_order FROM watchlist').get().sort_order,0);
    assert.equal((await watchlist.request('/600000.SH',{method:'DELETE'})).status,200);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM watchlist_price').get().n,0);
    assert.equal((await watchlist.request('/600000.SH',{method:'DELETE'})).status,404);
    assert.equal((await request('POST','/',{})).status,400);
    db.close();
  `);
},10000);

test('Bun 启动器：双流轮转、单次大输出、子进程退出码保留', async () => {
  await isolated(`
    import {writeFileSync,readdirSync,statSync} from 'node:fs';
    const { runServer,RotatingLog } = await import('./launcher.ts');
    const folder=process.env.TEST_FOLDER;
    const entry=folder+'/fixture.ts';
    writeFileSync(entry, 'for(let i=0;i<400;i++){console.log("x".repeat(8000));console.error("y".repeat(8000));} process.exit(7);');
    assert.equal(await runServer(entry,folder),7);
    for(const suffix of ['out','err']) {
      const files=readdirSync(folder).filter(p=>p.startsWith('holdings-server.launchd.'+suffix+'.log'));
      assert.ok(files.length>=3 && files.length<=4);
      assert.ok(files.every(p=>statSync(folder+'/'+p).size<=1024*1024));
    }
    const log=new RotatingLog(folder+'/large.log',100,3);
    log.write(new Uint8Array(550));
    assert.ok(readdirSync(folder).filter(p=>p.startsWith('large.log')).every(p=>statSync(folder+'/'+p).size<=100));
  `);
},10000);
