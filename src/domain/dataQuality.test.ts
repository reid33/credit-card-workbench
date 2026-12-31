import { describe, expect, it } from 'vitest';
import {
  analyzeDataQuality, diagnoseAbnormalFees, EMPTY_LEDGER, generateTasks,
  type Card, type LedgerData, type Transaction,
} from './index';

const today = '2026-03-15';
const card: Card = {
  id: 'card-a', bankName: '星海银行', last4: '1001', cardName: '星海卡', status: 'active',
  creditLimitCents: 100000, billingDay: 10, dueDay: 30, tags: [], themeColor: '#123456',
};
const other: Card = { ...card, id: 'card-b', last4: '1002' };
const auto: Card = { ...other, creditLimitCents: 0, tags: ['邮箱自动建卡', '待补额度与年费'] };

function tx(id: string, patch: Partial<Transaction> = {}): Transaction {
  return { id, cardId: card.id, transactionDate: today, statementPeriod: today.slice(0, 7), type: 'expense',
    merchant: '小店', amountCents: 1200, category: '其他', sourceStatus: 'imported', reviewStatus: 'auto_pass', ...patch };
}

function rows(prefix: string, count: number, patch: Partial<Transaction> = {}) {
  return Array.from({ length: count }, (_, i) => tx(`${prefix}-${i}`, patch));
}

function ledger(transactions: Transaction[], cards: Card[] = [card]): LedgerData {
  return { ...EMPTY_LEDGER, cards, transactions };
}

describe('ledger quality checks', () => {
  it('stays quiet for an empty ledger and cards without purchases', () => {
    expect(analyzeDataQuality(EMPTY_LEDGER, today)).toEqual([]);
    const noSchedule = { ...card, billingDay: undefined, dueDay: undefined };
    expect(analyzeDataQuality(ledger([
      tx('repayment', { type: 'repayment' }), tx('refund', { type: 'refund' }), tx('cost', { type: 'annual_fee' }),
      tx('excluded', { type: 'excluded' }), tx('future', { transactionDate: '2026-03-16' }),
    ], [noSchedule]), today)).toEqual([]);
  });

  it('counts blank, whitespace and placeholder merchants on one active card at exactly 5 of 25', () => {
    const data = ledger([
      ...rows('blank', 2, { merchant: '' }), tx('spaces', { merchant: '　 ' }),
      ...rows('placeholder', 2, { merchant: ' 未命名商户 ' }), ...rows('known', 20),
      tx('future', { transactionDate: '2026-03-16' }), tx('excluded', { type: 'excluded' }),
      ...rows('other', 40, { cardId: other.id }), ...rows('old', 8, { cardId: 'old', merchant: '' }),
    ], [card, other, { ...card, id: 'old', status: 'archived', dueDay: undefined }]);
    const issues = analyzeDataQuality(data, today);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: 'UNNAMED_MERCHANT_SPIKE', severity: 'critical', cardId: card.id,
      count: 5, amountCents: 6000, diagnosis: expect.stringContaining('该卡账单导入格式未能解析出商户列'),
      suggestion: expect.stringContaining('映射') });
  });

  it('requires five missing merchants on the same card and at least 20% before rounding', () => {
    const data = ledger([
      ...rows('four', 4, { merchant: '' }), ...rows('five', 5, { cardId: other.id, merchant: '未命名商户' }),
      ...rows('known', 21, { cardId: other.id }),
    ], [card, other]);
    expect(analyzeDataQuality(data, today)).toEqual([]);
  });

  it.each([0, 20])('flags a sparse auto-created card with %i transactions at an existing bank', count => {
    const data = ledger(rows('auto', count, { cardId: auto.id }), [card, { ...auto, bankName: ` ${card.bankName} ` }]);
    expect(analyzeDataQuality(data, today)).toMatchObject([{
      code: 'DUPLICATE_AUTO_CARD', severity: 'warn', cardId: auto.id, count,
      diagnosis: expect.stringMatching(/副卡.*旧尾号/), suggestion: expect.stringContaining('合并'),
    }]);
  });

  it('never infers a duplicate just from a shared bank or from an import tag alone', () => {
    expect(analyzeDataQuality(ledger([], [auto]), today)).toEqual([]);
    expect(analyzeDataQuality(ledger([], [auto, { ...card, status: 'archived' }]), today)).toEqual([]);
    expect(analyzeDataQuality(ledger([], [auto, { ...card, bankName: '云帆银行' }]), today)).toEqual([]);
    expect(analyzeDataQuality(ledger(rows('many', 21, { cardId: auto.id }), [card, auto]), today)).toEqual([]);
    const configured: Partial<Card>[] = [
      { tags: ['待补额度与年费'] }, { creditLimitCents: 100 }, { annualFeeMonth: 2 }, { annualFeeCents: 5000 },
      { annualFeePolicy: 'lifetime_free' }, { waiverRuleText: '终免' }, { waiverRuleText: '6 次刷免' },
    ];
    for (const patch of configured) {
      expect(analyzeDataQuality(ledger([], [card, { ...auto, ...patch }]), today)).toEqual([]);
    }
  });

  it('uses the whole active ordinary spending population for the 30% threshold', () => {
    const data = ledger([
      ...rows('a', 10, { categoryConfidence: 'uncertain' }),
      ...rows('b', 10, { categoryConfidence: 'uncertain', cardId: other.id, reviewStatus: 'pending' }),
      tx('bank', { cardId: 'debit', categoryConfidence: 'uncertain' }), ...rows('clear', 49),
      ...rows('work', 8, { isWorkAdvance: true }), ...rows('archived', 8, { cardId: 'old' }),
      tx('fee', { type: 'interest' }), tx('bill', { type: 'utility_payment' }), tx('unknown', { cardId: 'unknown' }),
      tx('later', { transactionDate: '2026-03-16' }),
    ], [card, other, { ...card, id: 'old', status: 'archived' }]);
    data.bankAccounts = [{ id: 'debit', bankName: '星海银行', alias: '工资卡', last4: '1111', accountType: 'checking',
      openingDate: '2025-01-01', openingBalanceCents: 0, themeColor: '#123456' }];
    const issues = analyzeDataQuality(data, today);
    expect(issues).toMatchObject([{ code: 'HIGH_UNCERTAIN_RATIO', count: 21, amountCents: 25200,
      suggestion: expect.stringContaining('一键运行智能归类') }]);
    expect(issues[0].cardId).toBeUndefined();
  });

  it('requires at least 20 explicitly uncertain expenses and never includes work advances or fees', () => {
    const uncertain = rows('uncertain', 20, { categoryConfidence: 'uncertain' });
    expect(analyzeDataQuality(ledger(uncertain), today)[0].count).toBe(20);
    expect(analyzeDataQuality(ledger([...uncertain, ...rows('clear', 47)]), today)).toEqual([]);
    expect(analyzeDataQuality(ledger([
      ...uncertain.slice(0, 19), tx('ambiguous', { merchant: '特约商户' }),
      tx('fee', { type: 'late_fee', categoryConfidence: 'uncertain' }),
      tx('work', { isWorkAdvance: true, categoryConfidence: 'uncertain' }),
    ]), today)).toEqual([]);
  });

  it('does not turn missing fee months or stale waiver progress into tasks for lifetime-free cards', () => {
    const data = ledger([tx('purchase')], [
      { ...card, annualFeeCents: 0, waiverRuleText: '有效期内免年费', annualFeeMonth: 4,
        waiverManualProgress: { completed: 1, target: 6, updatedAt: today } },
      { ...other, annualFeePolicy: 'lifetime_free', annualFeeMonth: undefined },
    ]);
    expect(generateTasks(data, today)).toEqual([]);
    expect(analyzeDataQuality(data, today)).toEqual([]);
  });

  it.each([
    { billingDay: undefined, dueDay: 20, missing: '账单日' },
    { billingDay: 10, dueDay: undefined, missing: '还款日' },
    { billingDay: undefined, dueDay: undefined, missing: '账单日和还款日' },
  ])('asks only for $missing when a free card has spending', ({ billingDay, dueDay, missing }) => {
    const data = ledger([tx('utility', { type: 'utility_payment' }), tx('expense')], [
      { ...card, billingDay, dueDay, annualFeePolicy: 'lifetime_free' },
    ]);
    const issues = analyzeDataQuality(data, today);
    expect(issues).toMatchObject([{ code: 'MISSING_BILLING_SCHEDULE', cardId: card.id, count: 2,
      title: `${card.cardName} · 缺少${missing}` }]);
    expect(issues[0].diagnosis + issues[0].suggestion).not.toContain('年费');
  });

  it('returns stable issue identities in severity order without writing to the ledger', () => {
    const data = ledger([
      ...rows('bad', 20, { merchant: '', cardId: auto.id, categoryConfidence: 'uncertain' }),
      ...rows('also-bad', 5, { merchant: '' }),
    ], [{ ...auto, dueDay: undefined }, card]);
    const before = structuredClone(data);
    const issues = analyzeDataQuality(data, today);
    expect(issues.map(item => item.severity)).toEqual(['critical', 'critical', 'warn', 'warn', 'info']);
    expect(new Set(issues.map(item => item.id)).size).toBe(issues.length);
    expect(analyzeDataQuality(ledger([...data.transactions].reverse(), [...data.cards].reverse()), today)).toEqual(issues);
    expect(data).toEqual(before);
  });
});

describe('abnormal fee diagnoses', () => {
  it('keeps small charges strictly separate from unrefunded annual fees, including the ¥50 boundary', () => {
    const data = ledger([
      tx('small', { type: 'annual_fee', amountCents: 4999, feeStatus: 'discovered' }),
      tx('exact', { type: 'annual_fee', amountCents: 5000 }),
      tx('large', { type: 'annual_fee', amountCents: 88000, feeStatus: 'pending_check', transactionDate: '2024-05-01' }),
      tx('resolved', { type: 'annual_fee', amountCents: 58000, feeStatus: 'resolved' }),
      tx('waived', { type: 'annual_fee', amountCents: 38000, feeStatus: 'waived' }),
      tx('checking', { type: 'annual_fee', amountCents: 5000, feeStatus: 'investigating' }),
      tx('returned', { type: 'annual_fee', amountCents: 88000, feeStatus: 'refunded' }),
      tx('installment', { type: 'installment_fee', amountCents: 5000 }),
      tx('expense', { amountCents: 6000, merchant: '年费' }),
    ]);
    const before = structuredClone(data);
    const { recoverableAnnualFees, suspectedMiscFees, recurringInterestRisks } = diagnoseAbnormalFees(data, today);
    expect(recoverableAnnualFees.map(item => item.transactionId)).toEqual(['exact', 'large', 'checking']);
    expect(recoverableAnnualFees[0]).toMatchObject({ amountCents: 5000, cardId: card.id, transactionDate: today,
      suggestion: expect.stringMatching(/致电银行.*补刷.*申诉退回/) });
    expect(suspectedMiscFees).toMatchObject([{ transactionId: 'small', amountCents: 4999,
      title: expect.stringMatching(/疑似短信费.*制卡费.*误判/) }]);
    expect(recurringInterestRisks).toEqual([]);
    expect(data).toEqual(before);
  });

  it('ignores zero, negative, refunded, invalid and future charges', () => {
    const data = ledger([
      tx('zero', { type: 'annual_fee', amountCents: 0 }), tx('negative', { type: 'annual_fee', amountCents: -100 }),
      tx('returned', { type: 'annual_fee', feeStatus: 'refunded' }),
      tx('invalid', { type: 'annual_fee', transactionDate: '2026-02-30' }),
      tx('future', { type: 'annual_fee', transactionDate: '2026-03-16', amountCents: 5000 }),
    ]);
    expect(diagnoseAbnormalFees(data, today)).toEqual({ recoverableAnnualFees: [], recurringInterestRisks: [], suspectedMiscFees: [] });
  });

  it('groups actual interest by card, including related late charges without moving the last interest date', () => {
    const data = ledger([
      tx('a-late', { type: 'late_fee', amountCents: 700 }),
      tx('a-new', { type: 'interest', amountCents: 321, transactionDate: '2026-03-10' }),
      tx('b-new', { type: 'interest', cardId: other.id }),
      tx('a-old', { type: 'interest', amountCents: 123, transactionDate: '2025-03-16' }),
      tx('b-old', { type: 'interest', cardId: other.id, transactionDate: '2026-03-01' }),
      tx('a-outside', { type: 'interest', transactionDate: '2025-03-15' }),
      tx('a-older', { type: 'late_fee', transactionDate: '2025-03-01' }),
      tx('b-future', { type: 'interest', cardId: other.id, transactionDate: '2026-03-16' }),
    ], [card, other]);
    const { recurringInterestRisks: risks } = diagnoseAbnormalFees(data, today);
    expect(risks).toHaveLength(2);
    expect(risks.find(item => item.cardId === card.id)).toMatchObject({
      count: 3, interestCount: 2, lateFeeCount: 1, amountCents: 1144, latestInterestDate: '2026-03-10',
      transactionIds: expect.arrayContaining(['a-new', 'a-old', 'a-late']), title: '连续循环利息风险',
      diagnosis: expect.stringMatching(/未全额还款.*最低还款/),
    });
    expect(risks.find(item => item.cardId === other.id)).toMatchObject({
      count: 2, interestCount: 2, lateFeeCount: 0, amountCents: 2400, latestInterestDate: today,
    });
  });

  it('does not combine isolated interest across cards or count late fees and refunded interest toward the trigger', () => {
    const data = ledger([
      tx('a', { type: 'interest' }), tx('b', { type: 'interest', cardId: other.id }),
      ...rows('late', 3, { type: 'late_fee' }), tx('returned', { type: 'interest', feeStatus: 'refunded' }),
      tx('old', { type: 'interest', transactionDate: '2025-03-15' }),
    ], [card, other]);
    expect(diagnoseAbnormalFees(data, today).recurringInterestRisks).toEqual([]);
  });

  it('uses calendar months even when the rolling year spans February 29', () => {
    const data = ledger([
      tx('old', { type: 'interest', transactionDate: '2023-03-01' }),
      tx('first', { type: 'interest', transactionDate: '2023-03-02' }),
      tx('leap', { type: 'interest', transactionDate: '2024-02-29' }),
    ]);
    expect(diagnoseAbnormalFees(data, '2024-03-01').recurringInterestRisks).toMatchObject([
      { count: 2, latestInterestDate: '2024-02-29', transactionIds: ['first', 'leap'] },
    ]);
  });
});
