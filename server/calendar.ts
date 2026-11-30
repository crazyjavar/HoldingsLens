/** 交易所日历。周末不按政府调休补班开市；未覆盖年份明确标记 unknown。 */
// 2026 来源：
// https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml
// https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2025/ce_SEHK_CT_075_2025.pdf
import dayjs, { type ConfigType } from 'dayjs';
import utc from 'dayjs/plugin/utc.js';

dayjs.extend(utc);

export { dayjs };

/** 获取北京时间（UTC+8）对应的 dayjs 实例 */
export function beijingDayjs(date?: ConfigType) {
  return dayjs(date ?? Date.now()).utcOffset(8);
}

/** 当前时间 ISO 字符串（UTC） */
export function nowIso(): string {
  return dayjs(Date.now()).toISOString();
}

/** 当前毫秒时间戳 */
export function nowMs(): number {
  return dayjs(Date.now()).valueOf();
}

export function beijingParts(date?: ConfigType) {
  const d = beijingDayjs(date);
  return {
    year: d.year(),
    month: d.month() + 1,
    date: d.date(),
    day: d.day(),
    hours: d.hour(),
    minutes: d.minute(),
    seconds: d.second(),
  };
}

export function beijingDate(date?: ConfigType): string {
  return beijingDayjs(date).format('YYYY-MM-DD');
}

export type Market = 'CN' | 'HK';
const KNOWN_YEARS = new Set([2026, 2027]);
const cnClosed = [
  // 2026
  ['2026-01-01', '2026-01-03'], ['2026-02-15', '2026-02-23'],
  ['2026-04-04', '2026-04-06'], ['2026-05-01', '2026-05-05'],
  ['2026-06-19', '2026-06-21'], ['2026-09-25', '2026-09-27'], ['2026-10-01', '2026-10-07'],
  // 2027
  ['2027-01-01', '2027-01-03'], ['2027-02-05', '2027-02-14'],
  ['2027-04-03', '2027-04-05'], ['2027-05-01', '2027-05-05'],
  ['2027-06-09', '2027-06-09'], ['2027-09-15', '2027-09-15'], ['2027-10-01', '2027-10-07'],
];
const hkClosed = new Set([
  // 2026
  '2026-01-01', '2026-02-17', '2026-02-18', '2026-02-19', '2026-04-03',
  '2026-04-06', '2026-04-07', '2026-05-01', '2026-05-25', '2026-06-19',
  '2026-07-01', '2026-10-01', '2026-10-19', '2026-12-25',
  // 2027
  '2027-01-01', '2027-02-08', '2027-02-09', '2027-03-26', '2027-03-29',
  '2027-04-05', '2027-05-13', '2027-06-09', '2027-07-01', '2027-09-16',
  '2027-10-01', '2027-10-08', '2027-12-27',
]);
const hkHalfDays = new Set([
  '2026-02-16', '2026-12-24', '2026-12-31',
  '2027-02-05', '2027-12-24', '2027-12-31',
]);

export function marketSession(market: Market, date?: ConfigType) {
  const p = beijingParts(date);
  const key = beijingDate(date);
  const known = KNOWN_YEARS.has(p.year);
  const holiday = market === 'CN'
    ? cnClosed.some(([start, end]) => key >= start && key <= end)
    : hkClosed.has(key);
  const open = p.day !== 0 && p.day !== 6 && !holiday;
  const halfDay = market === 'HK' && hkHalfDays.has(key);
  return { known, open, halfDay, closeMinute: market === 'CN' ? 15 * 60 : halfDay ? 12 * 60 + 10 : 16 * 60 + 10 };
}

/** 保留收盘行情缓冲；港股半日市含随机收市竞价缓冲；跳过午间休市时段。 */
export function isTradingHours(date?: ConfigType): boolean {
  const p = beijingParts(date);
  const minute = p.hours * 60 + p.minutes;
  return (['CN', 'HK'] as const).some(market => {
    const s = marketSession(market, date);
    if (!s.open || minute < 9 * 60 + 25 || minute > s.closeMinute) return false;
    // 跳过午间休市（A 股 11:30 休市留 5 分钟缓冲，港股 12:00 休市留 5 分钟缓冲）
    if (market === 'CN' && minute > 11 * 60 + 35 && minute < 13 * 60) return false;
    if (market === 'HK' && !s.halfDay && minute > 12 * 60 + 5 && minute < 13 * 60) return false;
    return true;
  });
}

/** 等当天所有开市市场结束后再推送，半日市/单市场休市也适用。 */
export function closingWindow(date?: ConfigType): boolean {
  const sessions = (['CN', 'HK'] as const).map(m => marketSession(m, date)).filter(s => s.open);
  if (!sessions.length) return false;
  const close = Math.max(...sessions.map(s => s.closeMinute));
  const p = beijingParts(date);
  const minute = p.hours * 60 + p.minutes;
  return minute >= close && minute <= close + 10;
}

/** 交易日晚间基金官方净值补刷窗口（北京时间 22:00–22:15，仅 A 股开市日）。 */
export function fundNavWindow(date?: ConfigType): boolean {
  if (!marketSession('CN', date).open) return false;
  const p = beijingParts(date);
  const minute = p.hours * 60 + p.minutes;
  return minute >= 22 * 60 && minute <= 22 * 60 + 15;
}
