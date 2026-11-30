import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { replayCost } from '../cost.js';
import { marketSession, isTradingHours, closingWindow, fundNavWindow } from '../calendar.js';

const tx = (type: string, quantity: number, amount: number, price = 0, fx = 1) =>
  ({ type, quantity, amount_cny: amount, price, fx_rate: fx });

test('人民币成本：港股结算金额优先、卖出不改单位成本、分红冲减、清仓再买', () => {
  const opening = { cost: 10, quantity: 100 };
  assert.deepEqual(replayCost(opening, [tx('buy', 100, 3000, 99, .9)], true), { cost: 20, quantity: 200 });
  assert.deepEqual(replayCost(opening, [tx('buy', 100, 0, 20, .9)], true), { cost: 14, quantity: 200 });
  assert.deepEqual(replayCost(opening, [tx('sell', 40, 800), tx('dividend', 0, 120)], true), { cost: 8, quantity: 60 });
  assert.deepEqual(replayCost(opening, [tx('sell', 100, 2000), tx('buy', 50, 1500)], true), { cost: 30, quantity: 50 });
  assert.deepEqual(replayCost(opening, [tx('dividend', 0, 2000)], true), { cost: 0, quantity: 100 });
  assert.deepEqual(replayCost(opening, [tx('buy', 100, 9999, 30)], false), { cost: 20, quantity: 200 });
  assert.deepEqual(replayCost({ cost: 0, quantity: 0 }, [tx('dividend', 0, 10)], true), { cost: 0, quantity: 0 });
});

const at = (date: string, time: string) => new Date(`${date}T${time}:00+08:00`);
test('节假日、调休周末与半日市按各市场独立判断', () => {
  assert.equal(isTradingHours(at('2026-10-01', '10:00')), false);
  assert.equal(isTradingHours(at('2026-10-10', '10:00')), false);
  assert.equal(marketSession('HK', at('2026-10-19', '10:00')).open, false);
  assert.equal(marketSession('CN', at('2026-10-19', '10:00')).open, true);
  assert.equal(isTradingHours(at('2026-02-16', '12:10')), true);
  assert.equal(isTradingHours(at('2026-02-16', '12:11')), false);
  assert.equal(isTradingHours(at('2026-12-24', '14:00')), true); // A股仍开市
  assert.equal(isTradingHours(at('2026-12-24', '15:01')), false);
  // 2027 年日历覆盖
  assert.equal(marketSession('HK', at('2027-01-04', '10:00')).known, true);
  assert.equal(isTradingHours(at('2027-01-01', '10:00')), false); // 2027 元旦两市休市
  assert.equal(marketSession('CN', at('2027-02-05', '10:00')).open, false); // 2027 除夕 A 股休市
  assert.equal(marketSession('HK', at('2027-02-05', '10:00')).halfDay, true); // 2027 除夕港股半日市
  assert.equal(isTradingHours(at('2027-02-05', '12:10')), true);
  assert.equal(isTradingHours(at('2027-02-05', '12:11')), false);
  assert.equal(marketSession('HK', at('2027-10-08', '10:00')).open, false); // 2027 重阳港股休市
  assert.equal(marketSession('CN', at('2027-10-08', '10:00')).open, true);  // 2027-10-08 A 股开市
  // 午休时段按各市场独立跳过
  assert.equal(isTradingHours(at('2026-11-30', '11:50')), true);  // 港股仍在早盘
  assert.equal(isTradingHours(at('2026-11-30', '12:05')), true);  // 港股早盘缓冲
  assert.equal(isTradingHours(at('2026-11-30', '12:06')), false); // 两市午休重叠
  assert.equal(isTradingHours(at('2026-11-30', '12:59')), false);
  assert.equal(isTradingHours(at('2026-11-30', '13:00')), true);
  assert.equal(isTradingHours(at('2026-10-19', '11:35')), true);  // 仅 A 股开市，早盘缓冲
  assert.equal(isTradingHours(at('2026-10-19', '11:36')), false); // 仅 A 股开市，午休跳过
  assert.equal(isTradingHours(at('2026-10-19', '13:00')), true);
  // 未覆盖年份明确标记 unknown
  assert.equal(marketSession('HK', at('2028-01-03', '10:00')).known, false);
});

test('收盘通知窗口：两市休市不发送、半日市及单市场收盘、窗口边界', () => {
  assert.equal(closingWindow(at('2026-10-01', '16:10')), false);
  assert.equal(closingWindow(at('2026-02-16', '12:09')), false);
  assert.equal(closingWindow(at('2026-02-16', '12:10')), true);
  assert.equal(closingWindow(at('2026-02-16', '12:20')), true);
  assert.equal(closingWindow(at('2026-02-16', '12:21')), false);
  assert.equal(closingWindow(at('2026-10-19', '15:00')), true);
  assert.equal(closingWindow(at('2026-12-24', '15:00')), true);
  assert.equal(closingWindow(at('2026-10-27', '16:10')), true);
});

test('晚间基金官方净值补刷窗口：仅 A 股交易日 22:00-22:15', () => {
  assert.equal(fundNavWindow(at('2026-11-30', '21:59')), false);
  assert.equal(fundNavWindow(at('2026-11-30', '22:00')), true);
  assert.equal(fundNavWindow(at('2026-11-30', '22:15')), true);
  assert.equal(fundNavWindow(at('2026-11-30', '22:16')), false);
  assert.equal(fundNavWindow(at('2026-10-01', '22:05')), false); // 国庆休市
  assert.equal(fundNavWindow(at('2026-11-29', '22:05')), false); // 周日
});
