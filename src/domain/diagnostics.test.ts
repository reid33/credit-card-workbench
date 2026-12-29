import { describe, expect, it } from 'vitest';
import { analyzeSpending, type SpendingOptions } from './analytics';
import { diagnoseSpending } from './diagnostics';
import { EMPTY_LEDGER, type SpendingNature, type Transaction } from './types';

function row(id: string, amountCents: number, spendingNature: SpendingNature, extra: Partial<Transaction> = {}): Transaction {
  return {
    id, merchant: id, cardId: 'a', amountCents, spendingNature, category: '餐饮', type: 'expense',
    transactionDate: '2026-02-09', statementPeriod: '2026-03', reviewStatus: 'confirmed', sourceStatus: 'imported', ...extra,
  };
}
const options: SpendingOptions = { month: '2026-02', basis: 'gross', view: 'month' };
const prior = { transactionDate: '2026-01-09' };
const report = (...transactions: Transaction[]) => analyzeSpending({ ...EMPTY_LEDGER, transactions }, options);

describe('spending diagnosis', () => {
  it('compares like months and the last 24 observed calendar months without work, future or older spend', () => {
    const current = report(row('now', 30000, 'essential'), row('last', 20000, 'essential', prior),
      row('year', 15000, 'essential', { transactionDate: '2025-02-01' }), row('old', 90000, 'essential', { transactionDate: '2024-01-31' }),
      row('future', 80000, 'essential', { transactionDate: '2026-03-01' }), row('work', 90000, 'essential', { ...prior, isWorkAdvance: true }));
    expect(current.history).toMatchObject({ observedMonths: 2, monthly: { previousCents: 17500 }, yearOverYear: { changeRate: 1 } });
    const diagnosis = diagnoseSpending(current);
    expect(diagnosis.summary).toContain('环比 +50.0%');
    expect(diagnosis.summary).toContain('同比 +100.0%');
    expect(diagnosis.advice.some(item => item.detail.includes('¥175.00'))).toBe(true);
  });

  it('keeps the two strict perception thresholds independent of import verification', () => {
    const current = report(...[30000, 30001, 100000, 100001].map(n => row(String(n), n, 'essential')));
    expect(current.large).toMatchObject({ significantCount: 1, attentionCount: 3 });
    expect(current.large.transactions.map(item => item.significant)).toEqual([true, false, false]);
  });

  it('compares both stripped baselines and attributes only confirmed top purchases and family shares', () => {
    const data = report(row('last', 10000, 'essential', prior), row('old trip', 41000, 'occasional', prior),
      row('meal', 10100, 'essential'), row('small', 500, 'occasional'),
      row('trip', 80000, 'occasional', { category: '住宿旅行', beneficiary: 'child' }),
      row('unverified', 200000, 'occasional', { reviewStatus: 'pending' }));
    expect(data.nature.baseline).toMatchObject({ amountCents: 10600, previousCents: 10000, changeRate: 0.06 });
    expect(data.nature.exceptional).toMatchObject({ count: 1, amountCents: 80000 });
    expect(data.nature.series[5]).toMatchObject({ rigidCents: 10100, occasional: 80500 });
    expect(data.members).toHaveLength(6);
    expect(data.members[0]).toMatchObject({ key: 'child', amountCents: 80000, previousShare: 0 });
    expect(data.members[0].categories.find(item => item.key === '住宿旅行')?.amountCents).toBe(80000);
    expect(data.large.top).toMatchObject({ count: 1, category: '住宿旅行', beneficiary: 'child', share: 80000 / 90600 });
    expect(data.large.transactions.map(item => item.share)).toEqual([null, 80000 / 90600]);
    const result = diagnoseSpending(data);
    expect(result.rating).toBe('偶发拉高');
    expect(result.summary).toContain('+6.0%');
    expect(result.advice).toHaveLength(4);
    expect(result.advice.some(item => item.detail.includes('孩子') && item.severity === '关注')).toBe(true);
  });

  it('uses the same refund caps, card and inclusive threshold for member drilldown and the exceptional baseline', () => {
    const data = { ...EMPTY_LEDGER, transactions: [row('x', 50000, 'occasional', { beneficiary: 'elder' }),
      row('y', 10000, 'essential', { cardId: 'b' }), row('r', 20000, 'essential', { type: 'refund', transactionDate: '2026-03-04' })],
      refundAllocations: [{ id: 'a', refundTransactionId: 'r', expenseTransactionId: 'x', amountCents: 99999, createdAt: '' }] };
    const net = { ...options, basis: 'net', cardId: 'a' } as const;
    const current = analyzeSpending(data, net);
    expect(current.members[0].transactions.map(r => r.amountCents)).toEqual([30000]);
    expect(current.nature.baseline.amountCents).toBe(30000);
    expect(analyzeSpending(data, { ...net, threshold: { reviewThresholdCents: 30000, thresholdComparison: '>=' } }).nature.baseline.amountCents).toBe(0);
  });

  it('distinguishes multiple charges in one month from subscriptions and computes monthly costs across gaps', () => {
    const transactions = [row('月卡', 2500, 'recurring'), row('续订', 2500, 'recurring', { ...prior, merchant: '月卡' }),
      row('服务', 500, 'recurring'), row('第二次', 500, 'recurring', { merchant: '服务' })];
    const month = report(...transactions);
    expect(month.nature.subscriptions).toEqual([{ merchant: '月卡', activeMonths: 2, amountCents: 2500, monthlyCents: 2500 }]);
    expect(diagnoseSpending(month).rating).toBe('固定负担偏重');
    const six = analyzeSpending({ ...EMPTY_LEDGER, transactions }, { ...options, view: 'six' });
    expect(six.nature.monthlyFixedCents).toBe(1000);
    expect(six.nature.subscriptions[0].monthlyCents).toBe(833);
  });

  it('avoids a healthy rating or fake percentage with no data, and detects routine increases independently', () => {
    expect(diagnoseSpending(report()).rating).toBe('待评估');
    expect(diagnoseSpending(report(row('a', 20000, 'essential'))).summary).toContain('上期无基数');
    expect(diagnoseSpending(report(row('a', 20000, 'essential'))).rating).toBe('稳健可控');
    expect(diagnoseSpending(report(row('b', 20000, 'occasional'))).rating).toBe('弹性偏高');
    expect(diagnoseSpending(report(row('a', 20000, 'essential'), row('b', 10000, 'essential', prior))).rating).toBe('日常增长偏快');
  });
});
