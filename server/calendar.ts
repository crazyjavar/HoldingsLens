/** 交易所日历。周末不按政府调休补班开市；未覆盖年份明确标记 unknown。 */
// 2026 来源：
// https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml
// https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2025/ce_SEHK_CT_075_2025.pdf
export function beijingParts(date: Date = new Date()) {
  const t = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, date: t.getUTCDate(),
    day: t.getUTCDay(), hours: t.getUTCHours(), minutes: t.getUTCMinutes(), seconds: t.getUTCSeconds() };
}

export function beijingDate(date: Date = new Date()): string {
  const p = beijingParts(date);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.date).padStart(2, '0')}`;
}

export type Market = 'CN' | 'HK';
const cnClosed = [
  ['2026-01-01', '2026-01-03'], ['2026-02-15', '2026-02-23'],
  ['2026-04-04', '2026-04-06'], ['2026-05-01', '2026-05-05'],
  ['2026-06-19', '2026-06-21'], ['2026-09-25', '2026-09-27'], ['2026-10-01', '2026-10-07'],
];
const hkClosed = new Set([
  '2026-01-01', '2026-02-17', '2026-02-18', '2026-02-19', '2026-04-03',
  '2026-04-06', '2026-04-07', '2026-05-01', '2026-05-25', '2026-06-19',
  '2026-07-01', '2026-10-01', '2026-10-19', '2026-12-25',
]);
const hkHalfDays = new Set(['2026-02-16', '2026-12-24', '2026-12-31']);

export function marketSession(market: Market, date: Date = new Date()) {
  const p = beijingParts(date);
  const key = beijingDate(date);
  const known = p.year === 2026;
  const holiday = market === 'CN'
    ? cnClosed.some(([start, end]) => key >= start && key <= end)
    : hkClosed.has(key);
  const open = p.day !== 0 && p.day !== 6 && !holiday;
  const halfDay = market === 'HK' && hkHalfDays.has(key);
  return { known, open, halfDay, closeMinute: market === 'CN' ? 15 * 60 : halfDay ? 12 * 60 + 10 : 16 * 60 + 10 };
}

/** 保留收盘行情缓冲；港股半日市含随机收市竞价缓冲。 */
export function isTradingHours(date: Date = new Date()): boolean {
  const p = beijingParts(date);
  const minute = p.hours * 60 + p.minutes;
  return (['CN', 'HK'] as const).some(market => {
    const s = marketSession(market, date);
    return s.open && minute >= 9 * 60 + 25 && minute <= s.closeMinute;
  });
}

/** 等当天所有开市市场结束后再推送，半日市/单市场休市也适用。 */
export function closingWindow(date: Date = new Date()): boolean {
  const sessions = (['CN', 'HK'] as const).map(m => marketSession(m, date)).filter(s => s.open);
  if (!sessions.length) return false;
  const close = Math.max(...sessions.map(s => s.closeMinute));
  const p = beijingParts(date);
  const minute = p.hours * 60 + p.minutes;
  return minute >= close && minute <= close + 10;
}
