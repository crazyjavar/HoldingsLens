// ── 格式化工具 ─────────────────────────────────────────
import { state } from './state.js';
import dayjs from './vendor/dayjs.js';

export const numberFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const rawMoneyFormatter = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * 格式化金额：
 * 当绝对值大于等于 100,000 时，以“万”为单位显示并保留 2 位小数，如 149300 => "¥14.93 万"
 * 否则按标准货币格式展示，如 9898.6 => "¥9,898.60"
 */
export function formatMoney(value, options = {}) {
  const num = typeof value === 'string' ? toNum(value) : Number(value);
  if (isNaN(num)) return options.noSymbol ? '0.00' : '¥0.00';
  const abs = Math.abs(num);
  const sign = num < 0 ? '-' : '';

  if (abs >= 100000) {
    const wan = (abs / 10000).toLocaleString('zh-CN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const prefix = options.noSymbol ? sign : (num < 0 ? '-¥' : '¥');
    return `${prefix}${wan} 万`;
  }

  if (options.noSymbol) {
    return `${sign}${abs.toLocaleString('zh-CN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  return rawMoneyFormatter.format(num);
}

export const moneyFormatter = {
  format: (value, options) => formatMoney(value, options),
  resolvedOptions: () => rawMoneyFormatter.resolvedOptions(),
};

export const priceFormatter  = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 2, maximumFractionDigits: 4 });

export function formatPercent(value) {
  return `${Number(value).toFixed(2)}%`;
}

export function formatDayPercent(value) {
  const num = typeof value === 'string' ? toNum(value) : Number(value);
  const factor = 1000;
  const truncated = Math.trunc(num * factor) / factor;
  return `${truncated.toFixed(3)}%`;
}

export function toNum(str) {
  if (!str || str === '-') return 0;
  return parseFloat(String(str).replace(/[%,]/g, '')) || 0;
}

// 所有写入 innerHTML 的外部数据必须先转义，同时适用于文本和引号包裹的属性值。
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  })[char]);
}

export function classify(name, code) {
  if (name.includes('医疗') || name.includes('医药')) return '医药健康';
  if (name.includes('互联') || name.includes('互联网') || name.includes('恒指科技')) return '互联网科技ETF';
  if (code.endsWith('.HK') || name.includes('-W')) return '港股个股';
  if (name.includes('证券')) return '金融ETF';
  return '其他';
}

// ── 图标：引用 index.html 内的 SVG 精灵（#i-*），统一线性风格 ─────
export function icon(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

// ── 历史日期工具（基于 dayjs + utc 插件，收益日历只处理 YYYY-MM-DD）──
// 统一使用 UTC 日历坐标，避免浏览器所在时区将东八区零点解析成前一天。
export function addCalendarDays(dateText, days) {
  return dayjs.utc(dateText).add(days, 'day').format('YYYY-MM-DD');
}

export function mondayIndex(dateText) {
  return (dayjs.utc(dateText).day() + 6) % 7;
}

export function weekStartKey(dateText) {
  return addCalendarDays(dateText, -mondayIndex(dateText));
}

export function monthEndKey(monthKey) {
  return dayjs.utc(`${monthKey}-01`).endOf('month').format('YYYY-MM-DD');
}

export function beijingTodayYmd() {
  return dayjs().utcOffset(8).format('YYYY-MM-DD');
}

export function historyValueDisplay(value, isAmt) {
  if (isAmt && state.hideValues) return '¥****';
  if (!isAmt) return `${value >= 0 ? '+' : ''}${Number(value).toFixed(2)}%`;
  const num = typeof value === 'string' ? toNum(value) : Number(value);
  const abs = Math.abs(num);
  const sign = num >= 0 ? '+' : '-';
  if (abs >= 100000) {
    const wan = (abs / 10000).toLocaleString('zh-CN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return `${sign}${wan} 万`;
  }
  return `${sign}${Math.round(abs).toLocaleString('zh-CN')}`;
}

export function historyValueTitle(label, value, isAmt, prefix = '盈亏') {
  if (isAmt && state.hideValues) return `${label} ${prefix} ¥****`;
  const display = historyValueDisplay(value, isAmt);
  return `${label} ${isAmt ? `${prefix} ${display}元` : `收益率 ${display}`}`;
}
