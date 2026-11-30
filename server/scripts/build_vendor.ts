/** 将后端依赖的 dayjs + utc 插件打包为浏览器可直接 import 的单文件 ESM。 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from '../paths.js';

const outDir = resolve(ROOT, 'public/js/vendor');
const outFile = resolve(outDir, 'dayjs.js');

mkdirSync(outDir, { recursive: true });

const res = await Bun.build({
  entrypoints: ['dayjs-entry.js'],
  files: {
    'dayjs-entry.js': "import dayjs from 'dayjs'; import utc from 'dayjs/plugin/utc.js'; dayjs.extend(utc); export default dayjs;",
  },
  format: 'esm',
  target: 'browser',
  minify: true,
});

if (!res.success) {
  console.error('[build:vendor] 打包失败:', res.logs);
  process.exit(1);
}

const code = await res.outputs[0].text();
await Bun.write(outFile, code);
console.log(`[build:vendor] 已生成 ${outFile} (${code.length} bytes)`);
