import contextlib
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'


def module(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / (name + '.py'))
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


class OperationsTest(unittest.TestCase):
    def test_online_backup_and_scoped_cleanup(self):
        maintenance = module('maintenance')
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'test.db'
            with contextlib.closing(sqlite3.connect(path)) as db:
                db.executescript('''PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
                    CREATE TABLE holdings(date TEXT,day_pnl REAL);
                    CREATE TABLE daily_summary(date TEXT,total_day_pnl REAL);
                    INSERT INTO holdings VALUES ('2026-08-29',0),('2026-08-28',12);
                    INSERT INTO daily_summary VALUES ('2026-08-29',0),('2026-08-28',12);''')
                db.commit()
                self.assertGreater(Path(str(path) + '-wal').stat().st_size, 0)
                backup = Path(folder) / 'before.db'
                maintenance.backup(path, backup)
                with contextlib.closing(sqlite3.connect(backup)) as copy:
                    self.assertEqual(copy.execute('SELECT * FROM holdings').fetchall(), db.execute('SELECT * FROM holdings').fetchall())
                with self.assertRaises(FileExistsError):
                    maintenance.backup(path, backup)
                maintenance.cleanup(path, Path(folder) / 'cleanup.db')
                self.assertEqual(db.execute('SELECT * FROM holdings').fetchall(), [('2026-08-28', 12.0)])
                self.assertEqual(db.execute('SELECT * FROM daily_summary').fetchall(), [('2026-08-28', 12.0)])
                maintenance.cleanup(path, Path(folder) / 'unused.db')
                self.assertFalse((Path(folder) / 'unused.db').exists())

    def test_cleanup_rejects_unexpected_profit(self):
        maintenance = module('maintenance')
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'test.db'
            with contextlib.closing(sqlite3.connect(path)) as db:
                db.executescript("CREATE TABLE holdings(date TEXT,day_pnl REAL); CREATE TABLE daily_summary(date TEXT,total_day_pnl REAL); INSERT INTO holdings VALUES ('2026-08-29',1); INSERT INTO daily_summary VALUES ('2026-08-29',1);")
            with self.assertRaises(ValueError):
                maintenance.cleanup(path, Path(folder) / 'backup.db')



if __name__ == '__main__':
    unittest.main()
