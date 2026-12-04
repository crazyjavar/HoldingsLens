// ── 历史趋势图与收益日历 ────────────────────────────────────
import { state } from './state.js';
import {
  toNum, addCalendarDays, weekStartKey, mondayIndex,
  historyValueDisplay
} from './utils.js';
import { chartTheme, tooltipStyle, onThemeChange } from './theme.js';

let historyRenderSnapshot = null;

export async function loadHistory(days = 5000) {
  const resp = await fetch(`/api/holdings/history?days=${days}`);
  if (!resp.ok) throw new Error(`API ${resp.status}`);
  const data = await resp.json();
  const history = data.history || [];
  const snapshot = JSON.stringify(history);
  if (snapshot === historyRenderSnapshot && typeof echarts !== 'undefined') return;
  state.historyData = history;
  renderHistoryChart(history);
  historyRenderSnapshot = typeof echarts !== 'undefined' ? snapshot : null;
}

// ── 历史趋势图渲染 ────────────────────────────────────────
let historyChartInstance = null;
let incomeCalendarInstance = null;
// 切换日历/直角坐标系时替换配置，保留图表实例。
let calendarCoordinateSystem = null;

// 收益日历只处理 YYYY-MM-DD。统一使用 UTC 日历坐标，
// 避免浏览器所在时区将东八区零点解析成前一天。
export function resizeHistoryChart() {
  for (const chart of [historyChartInstance, incomeCalendarInstance]) {
    if (!chart || chart.isDisposed()) continue;
    const dom = chart.getDom();
    if (dom.clientWidth > 0 && dom.clientHeight > 0) chart.resize();
  }
}

function renderIncomeCalendar(history) {
  const calendarDom = document.getElementById('incomeCalendar');
  const summary = document.getElementById('calendarSummary');
  if (!calendarDom || !summary) return;
  if (!history.length) {
    if (incomeCalendarInstance && !incomeCalendarInstance.isDisposed()) incomeCalendarInstance.clear();
    calendarCoordinateSystem = null;
    summary.textContent = '暂无收益数据';
    return;
  }

  const isAmt = state.historyPnlMode !== 'pct';
  const rows = [...history].sort((a, b) => a.date.localeCompare(b.date));
  const granularity = state.historyGranularity;

  // ECharts 依赖公共 CDN，离线/加载失败时给出降级提示而非抛错。
  if (typeof echarts === 'undefined') {
    calendarDom.innerHTML = '';
    summary.textContent = '图表库未加载，请联网后刷新页面';
    return;
  }

  if (!incomeCalendarInstance || incomeCalendarInstance.isDisposed()) {
    calendarDom.innerHTML = '';
    incomeCalendarInstance = echarts.init(calendarDom);
    calendarCoordinateSystem = null;
  }

  if (granularity === 'day') {
    renderDayHeatmap(incomeCalendarInstance, rows, isAmt, summary);
  } else {
    renderPeriodHeatmap(incomeCalendarInstance, rows, isAmt, granularity, summary);
  }
}

function calendarCellLabel(value, isAmt, compact) {
  if (isAmt && state.hideValues) return '****';
  if (!isAmt) {
    const num = Number(value) || 0;
    const sign = num >= 0 ? '+' : '';
    return `${sign}${num.toFixed(compact ? 1 : 2)}%`;
  }
  if (!compact) return historyValueDisplay(value, true);
  const num = toNum(value);
  const abs = Math.abs(num);
  const sign = num >= 0 ? '+' : '-';
  if (abs >= 10000) return `${sign}${(abs / 10000).toFixed(1)}万`;
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(1)}k`;
  return `${sign}${Math.round(abs)}`;
}

// 单元格文字颜色：色块足够深时用白字，浅色块用正文色，保证可读性。
// 用富文本（rich）而不是 label.color 回调：heatmap 的 label.color 回调在部分版本不生效。
function heatmapLabel(value, maxAbs, isAmt, compact) {
  const strong = Math.abs(value) / maxAbs > 0.45;
  return `{${strong ? 'strong' : 'weak'}|${calendarCellLabel(value, isAmt, compact)}}`;
}

function heatmapRich(t, fontSize) {
  const base = { fontSize, fontWeight: 600, fontFamily: t.font };
  return {
    strong: { ...base, color: '#ffffff' },
    weak: { ...base, color: t.text },
  };
}

function renderDayHeatmap(chart, rows, isAmt, summary) {
  const t = chartTheme();
  const latestDate = rows.at(-1)?.date || '';
  const firstDate = rows[0]?.date || latestDate;
  // 根据容器宽度动态限制周数，保证每个日历格子有足够宽度直接展示金额或收益率。
  const domWidth = chart.getDom()?.clientWidth || 800;
  const maxWeeks = Math.max(5, Math.floor(Math.max(240, domWidth - 64) / 42));
  const idealStart = latestDate ? addCalendarDays(latestDate, -(maxWeeks * 7 - 1)) : firstDate;
  const startDate = firstDate > idealStart ? firstDate : idealStart;
  const endDate = latestDate;
  const windowRows = rows.filter(row => row.date >= startDate && row.date <= endDate);

  const data = windowRows.map(row => [
    row.date,
    isAmt ? toNum(row.total_day_pnl) : toNum(row.total_day_pct)
  ]);
  const values = data.map(d => d[1]);
  const maxAbs = Math.max(...values.map(Math.abs), 0.0001);

  summary.textContent = `${startDate.slice(0, 7)} — ${endDate.slice(0, 7)} 收益热力图`;

  chart.setOption({
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'item',
      ...tooltipStyle(t),
      formatter: params => {
        const date = params.data[0];
        const value = params.data[1];
        if (isAmt && state.hideValues) return `${date}<br/>当日盈亏：¥****`;
        const display = historyValueDisplay(value, isAmt);
        return `${date}<br/>${isAmt ? '当日盈亏' : '收益率'}：${display}${isAmt ? ' 元' : ''}`;
      }
    },
    visualMap: {
      show: false,
      min: -maxAbs,
      max: maxAbs,
      calculable: false,
      inRange: { color: [t.green, t.neutral, t.red] }
    },
    calendar: {
      top: 18,
      left: 44,
      right: 20,
      bottom: 10,
      cellSize: ['auto', 28],
      range: startDate && endDate ? [startDate, endDate] : latestDate,
      itemStyle: {
        color: t.neutral,
        borderColor: t.card,
        borderWidth: 2,
        borderRadius: 5
      },
      splitLine: { show: false },
      yearLabel: { show: false },
      monthLabel: { color: t.muted, fontSize: 11, nameMap: 'cn', fontFamily: t.font },
      dayLabel: { color: t.muted, fontSize: 10, firstDay: 1, nameMap: 'cn', fontFamily: t.font }
    },
    series: {
      type: 'heatmap',
      coordinateSystem: 'calendar',
      data: data,
      itemStyle: { borderRadius: 5 },
      label: {
        show: true,
        fontSize: 10,
        fontWeight: 600,
        fontFamily: t.font,
        rich: heatmapRich(t, 10),
        formatter: params => heatmapLabel(params.data[1], maxAbs, isAmt, true)
      }
    }
  }, { notMerge: calendarCoordinateSystem !== 'calendar' });
  calendarCoordinateSystem = 'calendar';
}

function renderPeriodHeatmap(chart, rows, isAmt, granularity, summary) {
  const t = chartTheme();
  const grouped = new Map();
  rows.forEach(row => {
    const key = granularity === 'year' ? row.date.slice(0, 4)
      : granularity === 'month' ? row.date.slice(0, 7)
      : weekStartKey(row.date);
    const current = grouped.get(key) || { total_day_pnl: 0, total_day_pct_factor: 1 };
    current.total_day_pnl += toNum(row.total_day_pnl);
    current.total_day_pct_factor *= 1 + toNum(row.total_day_pct) / 100;
    grouped.set(key, current);
  });

  const points = [...grouped.entries()].map(([key, row]) => {
    const value = isAmt ? row.total_day_pnl : (row.total_day_pct_factor - 1) * 100;
    const label = granularity === 'week'
      ? `${key.slice(5)}—${addCalendarDays(key, 4).slice(5)}`
      : granularity === 'month'
        ? `${Number(key.slice(5, 7))}月`
        : key;
    return { key, label, value };
  });

  const values = points.map(p => p.value);
  const maxAbs = Math.max(...values.map(Math.abs), 0.0001);
  const periodText = granularity === 'week' ? '周' : granularity === 'month' ? '月' : '年';
  summary.textContent = `${points[0]?.key || ''} — ${points.at(-1)?.key || ''} · 共${points.length}${periodText}`;

  chart.setOption({
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'item',
      ...tooltipStyle(t),
      formatter: params => {
        const point = points[params.data[0]];
        if (!point) return '';
        if (isAmt && state.hideValues) return `${point.label}<br/>盈亏：¥****`;
        const display = historyValueDisplay(point.value, isAmt);
        return `${point.label}<br/>${isAmt ? '盈亏' : '收益率'}：${display}${isAmt ? ' 元' : ''}`;
      }
    },
    grid: { top: 10, left: 0, right: 20, bottom: 30, containLabel: true },
    xAxis: {
      type: 'category',
      data: points.map((_, i) => i),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: t.muted,
        fontSize: 11,
        fontFamily: t.font,
        interval: 0,
        formatter: value => points[value]?.label || ''
      }
    },
    yAxis: {
      type: 'category',
      data: ['盈亏'],
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { show: false },
      splitLine: { show: false }
    },
    visualMap: {
      show: false,
      min: -maxAbs,
      max: maxAbs,
      inRange: { color: [t.green, t.neutral, t.red] }
    },
    series: {
      type: 'heatmap',
      data: points.map((p, i) => [i, 0, p.value]),
      itemStyle: {
        borderRadius: 6,
        borderColor: t.card,
        borderWidth: 2
      },
      label: {
        show: true,
        fontSize: points.length > 16 ? 10 : 11,
        fontWeight: 600,
        fontFamily: t.font,
        rich: heatmapRich(t, points.length > 16 ? 10 : 11),
        formatter: params => heatmapLabel(params.data[2], maxAbs, isAmt, points.length > 16)
      }
    }
  }, { notMerge: calendarCoordinateSystem !== 'cartesian2d' });
  calendarCoordinateSystem = 'cartesian2d';
}

export function renderHistoryChart(history) {
  const isAmt = state.historyPnlMode !== 'pct';
  const granularity = state.historyGranularity;
  const sortedHistory = [...history].sort((a, b) => a.date.localeCompare(b.date));
  const latestDate = sortedHistory.at(-1)?.date || '';

  // 日视图日历按滚动窗口展示；柱状图保持原有切片逻辑
  const recentWeekStart = latestDate ? weekStartKey(addCalendarDays(latestDate, -29)) : '';
  const barHistory = granularity === 'day' && latestDate
    ? sortedHistory.filter(row => row.date.slice(0, 7) === latestDate.slice(0, 7))
    : granularity === 'week' && recentWeekStart
      ? sortedHistory.filter(row => row.date >= recentWeekStart && mondayIndex(row.date) <= 4)
      : sortedHistory;
  const calendarHistory = sortedHistory;

  const chartView = document.getElementById('historyChartView');
  const calendarView = document.getElementById('incomeCalendarView');
  if (chartView) chartView.hidden = state.historyViewMode !== 'bar';
  if (calendarView) calendarView.hidden = state.historyViewMode !== 'calendar';

  if (state.historyViewMode === 'calendar') {
    renderIncomeCalendar(calendarHistory);
  } else {
    renderHistoryBarChart(barHistory);
  }
  resizeHistoryChart();
}

function renderHistoryBarChart(history) {
  const t = chartTheme();
  const isAmt = state.historyPnlMode !== 'pct';
  const granularity = state.historyGranularity;

  const grouped = new Map();
  history.forEach(row => {
    const key = granularity === 'year' ? row.date.slice(0, 4)
      : granularity === 'month' ? row.date.slice(0, 7)
      : granularity === 'week' ? weekStartKey(row.date)
      : row.date;
    const current = grouped.get(key) || { total_day_pnl: 0, total_day_pct_factor: 1 };
    current.total_day_pnl += toNum(row.total_day_pnl);
    current.total_day_pct_factor *= 1 + toNum(row.total_day_pct) / 100;
    grouped.set(key, current);
  });

  const points = [...grouped.entries()].map(([key, row]) => {
    const value = isAmt ? row.total_day_pnl : (row.total_day_pct_factor - 1) * 100;
    const label = granularity === 'week'
      ? `${key.slice(5)}—${addCalendarDays(key, 4).slice(5)}`
      : key;
    return { key, label, value };
  });

  const labels = points.map(p => p.label);
  const values = points.map(p => p.value);

  const chartDom = document.getElementById('historyChart');
  if (!chartDom) return;

  // ECharts 依赖公共 CDN，离线/加载失败时给出降级提示而非抛错。
  if (typeof echarts === 'undefined') {
    chartDom.innerHTML = '<div style="padding:24px;color:var(--muted);text-align:center;font-size:13px;">图表库未加载，请联网后刷新页面</div>';
    return;
  }

  if (!historyChartInstance || historyChartInstance.isDisposed()) {
    chartDom.innerHTML = '';
    historyChartInstance = echarts.init(chartDom);
  }

  historyChartInstance.setOption({
    backgroundColor: 'transparent',
    animationDuration: 500,
    animationEasing: 'cubicOut',
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: t.split } },
      ...tooltipStyle(t),
      formatter: params => {
        const p = params[0];
        const val = p.value;
        if (isAmt && state.hideValues) return `${p.name}<br/>盈亏：¥****`;
        const display = historyValueDisplay(val, isAmt);
        return `${p.name}<br/>${isAmt ? '盈亏' : '收益率'}：${display}${isAmt ? ' 元' : ''}`;
      }
    },
    grid: { top: 30, left: 12, right: 12, bottom: 24, containLabel: true },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: t.axis } },
      axisTick: { show: false },
      axisLabel: {
        color: t.muted,
        fontSize: 11,
        fontFamily: t.font,
        interval: 'auto',
        rotate: labels.length > 12 ? 45 : 0
      }
    },
    yAxis: {
      type: 'value',
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: t.muted,
        fontSize: 11,
        fontFamily: t.font,
        formatter: v => {
          if (isAmt && state.hideValues) return '****';
          return isAmt
            ? (v >= 0 ? '+' : '') + (v / 10000).toFixed(1) + 'w'
            : (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
        }
      },
      splitLine: { lineStyle: { color: t.split } }
    },
    series: {
      type: 'bar',
      data: values,
      barWidth: '58%',
      barMaxWidth: 44,
      itemStyle: {
        borderRadius: params => {
          const v = params.value;
          return v >= 0 ? [5, 5, 0, 0] : [0, 0, 5, 5];
        },
        color: params => (params.value >= 0 ? t.red : t.green)
      }
    }
  });
}

// 历史粒度切换（日 / 周 / 月 / 年）
document.querySelectorAll('.history-controls .segmented[aria-label="时间粒度"] button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.history-controls .segmented[aria-label="时间粒度"] button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.historyGranularity = btn.dataset.granularity;
    if (state.historyData) {
      renderHistoryChart(state.historyData);
    } else {
      loadHistory(state.historyDays);
    }
  });
});

// 盈亏模式切换 (金额 / 百分比)
document.querySelectorAll('.history-controls .segmented[aria-label="展示模式"] button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.history-controls .segmented[aria-label="展示模式"] button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.historyPnlMode = btn.dataset.mode;
    if (state.historyData) {
      renderHistoryChart(state.historyData);
    } else {
      loadHistory(state.historyDays);
    }
  });
});

// 历史展示方式切换（日历 / 柱状图）
document.querySelectorAll('.history-controls .segmented[aria-label="视图"] button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.history-controls .segmented[aria-label="视图"] button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.historyViewMode = btn.dataset.view;
    if (state.historyData) renderHistoryChart(state.historyData);
  });
});

// 外观切换后按新配色重绘图表（canvas 内的颜色不会跟随 CSS 变量）
onThemeChange(() => {
  if (state.historyData) renderHistoryChart(state.historyData);
});
