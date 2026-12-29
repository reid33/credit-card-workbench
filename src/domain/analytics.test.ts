import { describe, expect, it } from 'vitest';
import { analyzeSpending, type SpendingOptions } from './analytics';
import { calculateMonthlyMetrics } from './calculations';
import { EMPTY_LEDGER, type LedgerData, type Transaction } from './types';

function expense(id: string, amountCents: number, date = '2026-01-01', overrides: Partial<Transaction> = {}): Transaction {
  return {
    id, amountCents, transactionDate: date, statementPeriod: '2026-02', merchant: id, cardId: 'a',
    type: 'expense', category: '餐饮', reviewStatus: 'confirmed', sourceStatus: 'imported', ...overrides,
  };
}

const options: SpendingOptions = { month: '2026-01', basis: 'gross', view: 'month' };
const analyze = (transactions: Transaction[], changes: Partial<SpendingOptions> = {}) =>
  analyzeSpending({ ...EMPTY_LEDGER, transactions }, { ...options, ...changes });

describe('calendar comparisons', () => {
  it('compares January to December by transaction date and includes quiet days in the daily mean', () => {
    const report = analyze([
      expense('last', 20000, '2025-12-31'), expense('first', 20001),
      expense('auto', 10000, '2026-01-01', { reviewStatus: 'auto_pass' }), expense('next', 1, '2026-02-01'),
    ]);
    expect(report.comparison).toEqual({ amountCents: 30001, previousCents: 20000, changeCents: 10001, changeRate: 10001 / 20000 });
    expect(report.series).toHaveLength(31);
    expect(report.series[0]).toMatchObject({ count: 2, amountCents: 30001 });
    expect(report.series[30]).toMatchObject({ count: 0, previousCents: 20000 });
    expect(report.dailyAverageCents).toBe(968);
    expect(report.highest?.id).toBe('first');
    expect(report.categories).toHaveLength(8);
    expect(report.categories[0]).toMatchObject({ key: '餐饮', share: 1, count: 2, averageCents: 15001, changeCents: 10001 });
  });

  it('aligns all twelve calendar months and compares YTD through the same month of both years', () => {
    const report = analyze([
      expense('a', 200, '2025-02-28'), expense('b', 300, '2025-10-01'),
      expense('c', 100, '2026-01-01'), expense('d', 700, '2026-12-31'), expense('e', 100, '2027-01-01'),
    ], { month: '2026-02', view: 'year' });
    expect(report.series).toHaveLength(12);
    expect(report.series[1]).toMatchObject({ key: '2026-02', amountCents: 0, previousKey: '2025-02', previousCents: 200 });
    expect(report.series[11].amountCents).toBe(700);
    expect(report.comparison).toMatchObject({ amountCents: 800, changeCents: 300, changeRate: 0.6 });
    expect(report.ytd).toEqual({ amountCents: 100, previousCents: 200, changeCents: -100, changeRate: -0.5 });
  });

  it.each([['six', 6, '2025-08', '2025-07-31'], ['twelve', 12, '2025-02', '2025-01-31']] as const)('uses consecutive non-overlapping windows for %s', (view, size, start, priorEnd) => {
    const report = analyze([expense('last', 500, priorEnd), expense('now', 200, `${start}-01`)], { view });
    expect(report.series).toHaveLength(size);
    expect(report.months[0]).toBe(start);
    expect(report.comparison).toMatchObject({ amountCents: 200, previousCents: 500 });
  });

  it('handles leap days, unequal month lengths and a zero comparison base without non-finite values', () => {
    const feb = analyze([], { month: '2024-02' });
    expect(feb.series).toHaveLength(29);
    expect(feb.large.share).toBe(0);
    expect(feb.comparison.changeRate).toBeNull();
    expect(feb.highest).toBeUndefined();
    expect(analyze([expense('new', 1, '2024-03-31')], { month: '2024-03' }).series[30].previousCents).toBeNull();
  });
});

describe('spending dimensions', () => {
  it('assigns all amount boundaries exactly once and distinguishes count from amount share', () => {
    const cents = [9999, 10000, 30000, 30001, 100000, 100001];
    const { bands, large, comparison } = analyze(cents.map((value, i) => expense(String(i), value)));
    expect(bands.map(row => row.count)).toEqual([1, 2, 2, 1]);
    expect(bands.map(row => row.amountCents)).toEqual([9999, 40000, 130001, 100001]);
    expect(bands[3].countShare).toBe(1 / 6);
    expect(bands[3].share).toBe(100001 / comparison.amountCents);
    expect(large).toMatchObject({ count: 3, amountCents: 230002, share: 230002 / comparison.amountCents });
  });

  it('uses configured inclusive thresholds, groups confirmed large amounts and lists unverified expenses separately from totals', () => {
    const data: LedgerData = {
      ...EMPTY_LEDGER, settings: { reviewThresholdCents: 30000, thresholdComparison: '>=' },
      transactions: [
        expense('small', 10000), expense('equal', 30000),
        expense('trip', 60000, '2026-02-11', { cardId: 'b', category: '住宿旅行' }),
        expense('pending', 90000, undefined, { reviewStatus: 'pending', sourceStatus: 'statement_checked' }),
        expense('flagged', 80000, undefined, { reviewStatus: 'flagged' }),
        expense('utility', 65000, undefined, { type: 'utility_payment', reviewStatus: 'pending' }),
        expense('fee', 80000, undefined, { type: 'annual_fee' }),
      ],
    };
    const { large } = analyzeSpending(data, { ...options, view: 'year' });
    expect(large).toMatchObject({ count: 2, amountCents: 90000, share: 0.9, unverifiedCount: 2 });
    expect(large.transactions.map(row => row.id)).toEqual(['pending', 'flagged', 'trip', 'equal']);
    expect(large.categories[0]).toMatchObject({ key: '住宿旅行', share: 2 / 3 });
    expect(large.cards[1]).toMatchObject({ key: 'a', amountCents: 30000, count: 1 });
    expect(large.months[1].composition).toEqual({ 住宿旅行: 60000 });
    const temporary = analyzeSpending(data, { ...options, threshold: { reviewThresholdCents: 50000, thresholdComparison: '>' } });
    expect(temporary.large.count).toBe(0);
    expect(temporary.large.unverifiedCount).toBe(2);
    expect(data.settings.reviewThresholdCents).toBe(30000);
  });

  it('scopes both periods, category trends, merchants and the review list to the chosen card', () => {
    const report = analyze([
      expense('a', 100), expense('b', 50, '2025-12-03'),
      expense('c', 50000, undefined, { cardId: 'b', reviewStatus: 'pending' }),
      expense('d', 20000, '2025-12-03', { cardId: 'b' }), expense('e', 7000, undefined, { cardId: 'b' }),
      expense('f', 200, undefined, { category: '购物' }),
    ], { cardId: 'a', category: '餐饮' });
    expect(report.cards).toMatchObject([{ key: 'a', count: 2, amountCents: 300 }]);
    expect(report.large.transactions).toHaveLength(0);
    expect(report.categories[1]).toMatchObject({ key: '餐饮', share: 1 / 3, changeRate: 1 });
    expect(report.detail?.series.map(item => item.amountCents)).toEqual([0, 0, 0, 0, 50, 100]);
    expect(report.detail?.merchants).toMatchObject([{ key: 'a', count: 1, share: 1 }]);
  });

  it('ranks merchants by amount or frequency against the entire period, not just the top ten', () => {
    const rows = Array.from({ length: 12 }, (_, i) => expense(String(i), 1000 + i));
    const { merchants } = analyze([...rows, expense('x', 50), expense('y', 70, undefined, { merchant: 'x' })]);
    expect(merchants.amount).toHaveLength(10);
    expect(merchants.amount[0].key).toBe('11');
    expect(merchants.frequency[0]).toMatchObject({ key: 'x', count: 2, amountCents: 120, countShare: 2 / 14 });
  });
});

describe('refund attribution', () => {
  const data: LedgerData = {
    ...EMPTY_LEDGER,
    transactions: [
      expense('purchase', 45000), expense('other', 6000),
      expense('refund', 22000, '2026-02-02', { type: 'refund', cardId: 'b' }),
      expense('unlinked', 10000, '2026-01-10', { type: 'refund' }),
    ],
    refundAllocations: [{ id: 'part', amountCents: 16000, expenseTransactionId: 'purchase', refundTransactionId: 'refund', createdAt: '' }],
  };

  it('re-buckets original purchases in every net dimension without subtracting again in the refund month', () => {
    const net = analyzeSpending(data, { ...options, basis: 'net', cardId: 'a', category: '餐饮' });
    expect(net.comparison.amountCents).toBe(calculateMonthlyMetrics(data, options.month).netCents);
    expect(net.categories[0].amountCents).toBe(35000);
    expect(net.series[0].amountCents).toBe(35000);
    expect(net.cards[0].amountCents).toBe(35000);
    expect(net.detail?.merchants[0].amountCents).toBe(29000);
    expect(net.highest?.amountCents).toBe(29000);
    expect(net.bands[1].count).toBe(1);
    expect(net.large.count).toBe(0);
    const feb = analyzeSpending(data, { ...options, month: '2026-02', basis: 'net' });
    expect(feb.comparison).toMatchObject({ amountCents: 0, previousCents: 35000 });
    expect(analyzeSpending(data, options).large.daily[0].amountCents).toBe(45000);
  });

  it('caps malformed extra allocations on both sides and omits fully refunded purchases from net frequency', () => {
    const allocations = ['other', 'purchase'].map(id => ({ ...data.refundAllocations[0], id, expenseTransactionId: id, amountCents: 90000 }));
    const net = analyzeSpending({ ...data, refundAllocations: allocations }, { ...options, basis: 'net' });
    expect(net.comparison.amountCents).toBe(29000);
    expect(net.count).toBe(1);
    expect(net.merchants.frequency[0].key).toBe('purchase');
  });
});
