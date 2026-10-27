/** launchd 启动器：沿用 Bun 的本机文件访问权限，转发信号并轮转双流日志。 */
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { ROOT } from './paths.js';

export class RotatingLog {
  constructor(readonly path: string, readonly maxBytes = 1024 * 1024, readonly backups = 3) {
    mkdirSync(dirname(path), { recursive: true });
  }
  write(data: Uint8Array) {
    // 即使一次输出超过上限，每份文件也保持受限。
    for (let offset = 0; offset < data.byteLength; offset += this.maxBytes) {
      const chunk = data.subarray(offset, offset + this.maxBytes);
      if (existsSync(this.path) && statSync(this.path).size + chunk.byteLength > this.maxBytes) {
        const last = `${this.path}.${this.backups}`;
        if (existsSync(last)) unlinkSync(last);
        for (let i = this.backups - 1; i >= 1; i--) {
          if (existsSync(`${this.path}.${i}`)) renameSync(`${this.path}.${i}`, `${this.path}.${i + 1}`);
        }
        renameSync(this.path, `${this.path}.1`);
      }
      appendFileSync(this.path, chunk);
    }
  }
}

export async function runServer(entry = resolve(ROOT, 'server/server.ts'), logDir = resolve(ROOT, 'server')) {
  const out = new RotatingLog(resolve(logDir, 'holdings-server.launchd.out.log'));
  const err = new RotatingLog(resolve(logDir, 'holdings-server.launchd.err.log'));
  const child = Bun.spawn([process.execPath, entry], { cwd: dirname(entry), stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
  const terminate = () => { child.kill('SIGTERM'); };
  const interrupt = () => { child.kill('SIGINT'); };
  process.on('SIGTERM', terminate);
  process.on('SIGINT', interrupt);
  const drain = async (stream: ReadableStream<Uint8Array>, log: RotatingLog) => {
    for await (const chunk of stream) log.write(chunk);
  };
  try {
    await Promise.all([drain(child.stdout, out), drain(child.stderr, err)]);
    return await child.exited;
  } finally {
    process.off('SIGTERM', terminate);
    process.off('SIGINT', interrupt);
    if (child.exitCode === null) { child.kill(); await child.exited; }
  }
}

if (import.meta.main) {
  try { process.exitCode = await runServer(); }
  catch (error) {
    new RotatingLog(resolve(ROOT, 'server/holdings-server.launchd.err.log'))
      .write(new TextEncoder().encode(`[launcher] ${String(error)}\n`));
    process.exitCode = 1;
  }
}
