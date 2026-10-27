/** 无数据库副作用的路径配置，源码版与 dist 版共享同一根目录。 */
import { resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
const currentDir = dirname(fileURLToPath(import.meta.url));
export const ROOT = basename(currentDir) === 'dist' ? resolve(currentDir, '../..') : resolve(currentDir, '..');
export function resolveDbPath(value = process.env.HOLDINGS_DB_PATH): string {
  return value ? resolve(value) : resolve(ROOT, 'holdings.db');
}
export const DB_PATH = resolveDbPath();
