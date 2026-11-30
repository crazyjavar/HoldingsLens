/** 默认只读预览。--apply 才写入；修改前自动在线备份并验证完整性。 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, realpathSync, statSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { DB_PATH, ROOT } from '../paths.js';
import { nowIso, nowMs } from '../calendar.js';
import { replayCost } from '../cost.js';
import type { Transaction } from '../types.js';

export function recalibrate(dbPath: string, apply = false, backupDir = resolve(ROOT, 'backups')) {
  if (!existsSync(dbPath) || !statSync(dbPath).isFile() || statSync(dbPath).size === 0) {
    throw new Error(`目标数据库不存在或为空，拒绝创建: ${dbPath}`);
  }
  const target = realpathSync(dbPath);
  const db = new DatabaseSync(target, { readOnly: !apply });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec(apply ? 'BEGIN IMMEDIATE' : 'BEGIN');
    const tables = db.prepare<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'").all().map(t => t.name);
    for (const name of ['base_holdings', 'opening_holdings', 'transactions', 'holdings', 'daily_summary']) {
      if (!tables.includes(name)) throw new Error(`目标库缺少 ${name} 表，拒绝校准`);
    }
    const holdings = db.prepare<{ code: string }>("SELECT code FROM base_holdings WHERE code LIKE '%.HK' ORDER BY code").all();
    const bases: { code: string; cost: number; quantity: number }[] = [];
    const snapshots: { date: string; code: string; cost: number; total_pnl: number; total_pnl_pct: string }[] = [];
    for (const { code } of holdings) {
      const opening = db.prepare<{ cost: number; quantity: number }>('SELECT cost,quantity FROM opening_holdings WHERE code=?').get(code);
      if (!opening) throw new Error(`${code} 缺少期初基线，拒绝推测成本`);
      const txs = db.prepare<Transaction>('SELECT * FROM transactions WHERE code=? ORDER BY trade_date,created_at,id').all(code);
      bases.push({ code, ...replayCost(opening, txs, true) });
      for (const snap of db.prepare<{ date: string; market: number; quantity: number }>('SELECT date,market,quantity FROM holdings WHERE code=? ORDER BY date').all(code)) {
        const { cost } = replayCost(opening, txs.filter(t => t.trade_date <= snap.date), true);
        const costValue = Math.round(cost * snap.quantity * 100) / 100;
        const pnl = Math.round((snap.market - costValue) * 100) / 100;
        snapshots.push({ date: snap.date, code, cost, total_pnl: pnl,
          total_pnl_pct: costValue > 0 ? `${(pnl / costValue * 100).toFixed(2)}%` : '0.00%' });
      }
    }
    for (const row of [...bases, ...snapshots]) {
      if (!Number.isFinite(row.cost) || row.cost < 0) throw new Error('成本校验失败');
    }
    const summaries = db.prepare<{ date: string }>('SELECT date FROM daily_summary ORDER BY date').all().map(({ date }) => {
      const rows = db.prepare<{ code: string; cost: number; quantity: number; total_pnl: number }>('SELECT code,cost,quantity,total_pnl FROM holdings WHERE date=?').all(date);
      let cost = 0, pnl = 0;
      for (const row of rows) {
        const replacement = snapshots.find(s => s.date === date && s.code === row.code);
        cost += (replacement?.cost ?? row.cost) * row.quantity;
        pnl += replacement?.total_pnl ?? row.total_pnl;
      }
      return { date, total_pnl: Math.round(pnl * 100) / 100, total_pnl_pct: cost > 0 ? `${(pnl / cost * 100).toFixed(2)}%` : '0.00%' };
    });
    let backup: string | null = null;
    if (apply) {
      mkdirSync(backupDir, { recursive: true });
      backup = resolve(backupDir, `before-recalibrate-${nowMs()}.db`);
      // 写事务尚无改动，独立只读连接备份的是同一份提交状态。
      execFileSync('/usr/bin/python3', [resolve(ROOT, 'server/scripts/maintenance.py'), 'backup', '--db', target, '--output', backup], { stdio: 'inherit' });
      const baseStmt = db.prepare('UPDATE base_holdings SET cost=?,quantity=?,updated_at=? WHERE code=?');
      for (const row of bases) baseStmt.run(row.cost, row.quantity, nowIso(), row.code);
      const snapStmt = db.prepare('UPDATE holdings SET cost=?,total_pnl=?,total_pnl_pct=? WHERE date=? AND code=?');
      for (const row of snapshots) snapStmt.run(row.cost, row.total_pnl, row.total_pnl_pct, row.date, row.code);
      const sumStmt = db.prepare('UPDATE daily_summary SET total_pnl=?,total_pnl_pct=? WHERE date=?');
      for (const row of summaries) sumStmt.run(row.total_pnl, row.total_pnl_pct, row.date);
    }
    db.exec(apply ? 'COMMIT' : 'ROLLBACK');
    return { mode: apply ? 'apply' : 'dry-run', database: target, backup, bases, snapshotCount: snapshots.length, summaryCount: summaries.length };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* BEGIN 前失败 */ }
    throw err;
  } finally { db.close(); }
}

// 兼容 Bun 源码与编译版，导入函数不会产生写入或进程退出。
const invoked = process.argv[1] && realpathSync(process.argv[1]);
if (invoked === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const args = process.argv.slice(2);
    if (args.some(a => !['--apply', '--dry-run'].includes(a)) || (args.includes('--apply') && args.includes('--dry-run'))) {
      throw new Error('用法: bun scripts/recalibrate_hk_costs.ts [--dry-run | --apply]，数据库由 HOLDINGS_DB_PATH 指定');
    }
    console.log(JSON.stringify(recalibrate(DB_PATH, args.includes('--apply')), null, 2));
  } catch (err) { console.error((err as Error).message); process.exitCode = 1; }
}
