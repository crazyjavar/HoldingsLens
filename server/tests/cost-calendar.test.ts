import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { replayCost } from '../cost.js';
import { marketSession, isTradingHours, closingWindow } from '../calendar.js';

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
  assert.equal(marketSession('HK', at('2027-01-04', '10:00')).known, false);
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
