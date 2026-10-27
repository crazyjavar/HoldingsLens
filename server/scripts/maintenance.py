#!/usr/bin/env python3
"""SQLite 在线备份及已核实的周末静止快照清理；从不单独复制 WAL 主库。"""
from contextlib import closing
import argparse
import hashlib
import json
import os
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[2]


def connect(path, readonly=False):
    path = Path(path).resolve(strict=True)
    if path.stat().st_size == 0:
        raise ValueError('拒绝打开空数据库')
    return sqlite3.connect(path.as_uri() + ('?mode=ro' if readonly else '?mode=rw'), uri=True, timeout=10)


def backup(source, output):
    # 先校验源库存在且非空，再创建输出；避免源库缺失时留下 0 字节“备份”。
    with closing(connect(source, True)) as src:
        output = Path(output).resolve()
        output.parent.mkdir(parents=True, exist_ok=True)
        # 独占创建，防止覆盖既有备份或通过符号链接改写源库。
        fd = os.open(output, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        os.close(fd)
        with closing(sqlite3.connect(output)) as dst:
            src.backup(dst)
            if dst.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
                raise ValueError('备份完整性校验失败')
            tables = [r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
            counts = {t: dst.execute('SELECT COUNT(*) FROM "' + t.replace('"', '""') + '"').fetchone()[0] for t in tables}
        digest = hashlib.sha256(output.read_bytes()).hexdigest()
        print(json.dumps({'backup': str(output), 'sha256': digest, 'integrity': 'ok', 'rows': counts}, ensure_ascii=False))
        return output


def cleanup(path, output):
    with closing(connect(path)) as db:
        db.execute('BEGIN IMMEDIATE')
        # 当前仅授权修复这一个已核实日期，拒绝泛化删除历史数据。
        date = '2026-08-29'
        summary = db.execute('SELECT total_day_pnl FROM daily_summary WHERE date=?', (date,)).fetchall()
        amounts = db.execute('SELECT day_pnl FROM holdings WHERE date=?', (date,)).fetchall()
        if not summary and not amounts:
            print(json.dumps({'removed': 0, 'reason': 'already_clean'}))
            return
        if summary != [(0.0,)] or not amounts or any(r[0] != 0 for r in amounts):
            raise ValueError('周末快照与预期不符，拒绝清理')
        backup(path, output)
        before = db.execute('SELECT COUNT(*),SUM(total_day_pnl) FROM daily_summary').fetchone()
        removed = db.execute('DELETE FROM holdings WHERE date=?', (date,)).rowcount
        db.execute('DELETE FROM daily_summary WHERE date=?', (date,))
        after = db.execute('SELECT COUNT(*),SUM(total_day_pnl) FROM daily_summary').fetchone()
        if after[0] != before[0] - 1 or after[1] != before[1]:
            raise ValueError('清理后汇总核验失败')
        db.commit()
        print(json.dumps({'removed_holdings': removed, 'removed_summaries': 1, 'date': date, 'day_pnl_unchanged': True}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['backup', 'cleanup-weekend', 'checkpoint'])
    parser.add_argument('--db', default=os.environ.get('HOLDINGS_DB_PATH', str(ROOT / 'holdings.db')))
    parser.add_argument('--output')
    args = parser.parse_args()
    if args.action in ('backup', 'cleanup-weekend') and not args.output:
        parser.error('必须指定未存在的 --output 备份路径')
    if args.action == 'backup':
        backup(args.db, args.output)
    elif args.action == 'cleanup-weekend':
        cleanup(args.db, args.output)
    else:
        with closing(connect(args.db)) as db:
            result = db.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()
            print(json.dumps({'busy': result[0], 'wal_pages': result[1], 'checkpointed_pages': result[2]}))
            if result[0]:
                raise SystemExit('仍有读写连接占用，本次未完成收缩')


if __name__ == '__main__':
    main()
