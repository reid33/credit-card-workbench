import { expect, it } from 'vitest';
import { formatCents, parseMoneyToCents } from '../domain/money';
import { MASK, maskAmounts, moneyDisplay } from './privacy';

it('masks signs, zero, foreign values, labels and chart ticks without changing ledger numbers', () => {
  const value = parseMoneyToCents('-12345.67');
  expect(moneyDisplay(true).formatCents(value, true)).toBe(MASK);
  expect(moneyDisplay(true).formatCents(0)).toBe(MASK);
  expect(moneyDisplay(true).moneyTick(12345000)).toBe('•••');
  expect(moneyDisplay(false).moneyTick(12345000)).toBe('¥12.3万');
  expect(moneyDisplay(false).formatCents(value)).toBe('-¥12,345.67');
  expect(formatCents(value)).toBe('-¥12,345.67');
});

it('redacts embedded currency amounts while leaving dates, counts and relative changes legible', () => {
  const text = '2026-12-28 · 3 笔 +¥1,288.05 −￥0.50 HK$320.00 USD 20.5，支出500元 · 12.3%';
  expect(maskAmounts(text)).toBe(`2026-12-28 · 3 笔 ${MASK} ${MASK} ${MASK} ${MASK}，支出${MASK}元 · 12.3%`);
  expect(moneyDisplay(false).text(text)).toBe(text);
});
