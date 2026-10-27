// 同一标的的重复展开/搜索共用请求；交易变更后失效，旧请求不得回填新缓存。
const details = new Map();
const TTL_MS = 30_000;
export function invalidateTransactionDetails() {
  details.clear();
}
export async function getTransactionDetail(code) {
  const existing = details.get(code);
  if (existing && (existing.pending || Date.now() < existing.expiresAt)) return existing.promise;
  const entry = { pending: true, expiresAt: 0, promise: null };
  entry.promise = (async () => {
    try {
      const resp = await fetch(`/api/transactions/${encodeURIComponent(code)}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      entry.expiresAt = Date.now() + TTL_MS;
      return data;
    } catch (err) {
      if (details.get(code) === entry) details.delete(code);
      throw err;
    } finally { entry.pending = false; }
  })();
  details.set(code, entry);
  return entry.promise;
}
