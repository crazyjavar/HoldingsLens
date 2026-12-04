// ── 外观：跟随系统 / 浅色 / 深色 + 图表配色读取 ───────────────
// 设计令牌全部定义在 style.css 的 :root 中；这里只负责切换 data-theme，
// 并把当前生效的 CSS 变量读出来供 ECharts（canvas 绘图）使用。
const STORAGE_KEY = 'hl-appearance';
const ORDER = ['auto', 'light', 'dark'];
const ICONS = { auto: 'appearance', light: 'sun', dark: 'moon' };
const LABELS = { auto: '跟随系统', light: '浅色', dark: '深色' };

const listeners = new Set();
let current = 'auto';

function icon(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

function syncButton() {
  const btn = document.getElementById('themeBtn');
  if (!btn) return;
  btn.innerHTML = icon(ICONS[current]);
  btn.title = `外观：${LABELS[current]}`;
  btn.setAttribute('aria-label', `外观：${LABELS[current]}，点击切换`);
}

function notify() {
  listeners.forEach(cb => {
    try { cb(current); } catch (err) { console.error('theme listener error:', err); }
  });
}

function apply(mode) {
  current = ORDER.includes(mode) ? mode : 'auto';
  const root = document.documentElement;
  if (current === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', current);
  try { localStorage.setItem(STORAGE_KEY, current); } catch (_) { /* 隐私模式下忽略 */ }
  syncButton();
  notify();
}

/** 初始化外观：读取本地偏好，绑定切换按钮与系统配色变化 */
export function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem(STORAGE_KEY); } catch (_) { /* ignore */ }
  apply(ORDER.includes(saved) ? saved : 'auto');

  const btn = document.getElementById('themeBtn');
  if (btn) {
    btn.addEventListener('click', () => {
      apply(ORDER[(ORDER.indexOf(current) + 1) % ORDER.length]);
    });
  }

  // 「跟随系统」时，系统外观变化也要通知图表重绘
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onSystemChange = () => { if (current === 'auto') notify(); };
  if (mq.addEventListener) mq.addEventListener('change', onSystemChange);
  else if (mq.addListener) mq.addListener(onSystemChange);
}

/** 注册外观变化回调，返回取消函数 */
export function onThemeChange(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function currentTheme() {
  return current;
}

/** 读取当前生效的 CSS 变量 */
export function cssVar(name, fallback = '') {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

/** 当前外观下图表应使用的配色 */
export function chartTheme() {
  return {
    text: cssVar('--text', '#1d1d1f'),
    muted: cssVar('--muted', '#6e6e73'),
    card: cssVar('--card', '#ffffff'),
    bgBlur: cssVar('--bg-blur', 'rgba(245,245,247,0.92)'),
    line: cssVar('--line', 'rgba(60,60,67,0.12)'),
    red: cssVar('--red', '#ff3b30'),
    green: cssVar('--green', '#34c759'),
    blue: cssVar('--blue', '#0071e3'),
    neutral: cssVar('--chart-neutral', '#e5e5ea'),
    axis: cssVar('--chart-axis', 'rgba(60,60,67,0.22)'),
    split: cssVar('--chart-split', 'rgba(60,60,67,0.1)'),
    font: cssVar('--font-main', '-apple-system, BlinkMacSystemFont, sans-serif'),
  };
}

/** 图表 Tooltip 的统一材质样式 */
export function tooltipStyle(t) {
  return {
    backgroundColor: t.bgBlur,
    borderColor: t.line,
    borderWidth: 1,
    textStyle: { color: t.text, fontSize: 12, fontFamily: t.font },
    extraCssText:
      'backdrop-filter: saturate(180%) blur(20px); -webkit-backdrop-filter: saturate(180%) blur(20px);' +
      'border-radius: 12px; padding: 8px 12px; box-shadow: 0 12px 40px rgba(0,0,0,.16), 0 2px 6px rgba(0,0,0,.08);',
  };
}
