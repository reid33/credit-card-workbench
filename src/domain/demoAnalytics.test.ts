import { describe, expect, it } from 'vitest';
import { DEMO_DATA, generateDemoExpenses } from '../storage/demoData';
import { analyzeSpending, calculateMonthlyMetrics, calculateStatementRemaining, CATEGORIES, markPossibleDuplicates, periodMonths } from './index';

describe('fictional two-year spending history', () => {
  const { transactions, cards } = DEMO_DATA;
  const expenses = transactions.filter(row => row.type === 'expense');
  const months = periodMonths('2026-12', 24);

  it('aligns every December bar and November comparator by transaction day in cents, without carrying over totals', () => {
    const options = { view: 'month', month: '2026-12', basis: 'gross' } as const;
    const { series } = analyzeSpending(DEMO_DATA, options);
    const daily = (date: string) => expenses.filter(row => !row.isWorkAdvance && row.transactionDate === date && ['confirmed', 'auto_pass'].includes(row.reviewStatus))
      .reduce((sum, row) => sum + row.amountCents, 0);
    for (let index = 0; index < 31; index++) {
      const day = String(index + 1).padStart(2, '0');
      expect(series[index].amountCents).toBe(daily(`2026-12-${day}`));
      expect(series[index].previousCents).toBe(index === 30 ? null : daily(`2026-11-${day}`));
    }
    expect(series[3]).toMatchObject({ key: '2026-12-04', amountCents: 128800, previousKey: '2026-11-04' });
    expect(analyzeSpending(DEMO_DATA, { ...options, basis: 'net' }).series[3].amountCents).toBe(125800);
  });

  it('is reproducible, uses distinct IDs and covers the full range with recurring and seasonal spending', () => {
    expect(generateDemoExpenses()).toEqual(generateDemoExpenses());
    expect(expenses.length).toBeGreaterThanOrEqual(180);
    expect(expenses.filter(row => !row.id.startsWith('special-')).length).toBeLessThanOrEqual(240);
    expect(expenses.filter(row => row.subjectId === 'car').length).toBeGreaterThanOrEqual(24);
    expect(new Set(transactions.map(row => row.id)).size).toBe(transactions.length);
    expect(expenses.every(row => Number.isInteger(row.amountCents) && row.amountCents > 0 && cards.some(card => card.id === row.cardId))).toBe(true);
    expect(new Set(expenses.map(row => row.transactionDate.slice(0, 7)))).toEqual(new Set(months));
    for (const month of months) {
      const rows = expenses.filter(row => row.transactionDate.startsWith(month));
      expect(rows.some(row => row.category === '订阅数码' && row.amountCents === 2500)).toBe(true);
      if (month.endsWith('-11')) expect(rows.filter(row => row.category === '购物' && row.amountCents > 50000).length).toBeGreaterThanOrEqual(2);
      if (month.endsWith('-07')) expect(rows.some(row => row.category === '住宿旅行' && row.amountCents > 100000)).toBe(true);
    }
  });

  it('keeps the dashboard, all category totals and annual comparisons in sync in both bases', () => {
    for (const basis of ['gross', 'net'] as const) {
      const year = analyzeSpending(DEMO_DATA, { view: 'year', month: '2026-12', basis });
      expect(year.categories.every(row => row.count > 0)).toBe(true);
      expect(year.categories).toHaveLength(CATEGORIES.length);
      for (const month of months) {
        const metrics = calculateMonthlyMetrics(DEMO_DATA, month);
        const expected = basis === 'gross' ? metrics.grossConfirmedCents : metrics.netCents;
        const point = year.series[Number(month.slice(5)) - 1];
        expect(month.startsWith('2025') ? point.previousCents : point.amountCents).toBe(expected);
        const report = analyzeSpending(DEMO_DATA, { view: 'month', month, basis });
        expect(report.categories.reduce((sum, category) => sum + category.amountCents, 0)).toBe(expected);
      }
    }
  });

  it('retains review, duplicate, fee, refund and repayment fixtures alongside archived card history', () => {
    expect(markPossibleDuplicates(transactions)).toContain('tx-07');
    expect(transactions.filter(row => row.reviewStatus === 'pending').map(row => row.type)).toEqual(['expense', 'utility_payment']);
    expect(transactions.filter(row => row.feeStatus).map(row => row.type)).toEqual(['interest', 'late_fee', 'annual_fee']);
    expect(calculateMonthlyMetrics(DEMO_DATA, '2026-12').refundCents).toBe(131800);
    expect(calculateStatementRemaining(DEMO_DATA.statements[0], DEMO_DATA.repayments)).toBe(198600);
    expect(cards.some(card => card.tags.length > 1)).toBe(true);
    expect(cards.some(card => card.status === 'archived' && expenses.some(row => row.cardId === card.id))).toBe(true);
  });
});
