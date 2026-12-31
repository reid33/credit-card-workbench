import { describe, expect, it } from 'vitest';
import { DEMO_DATA, DEMO_TODAY, emptyLedger } from '../storage/demoData';
import {
  analyzeEntities, analyzeSpending, annualCardValues, buildFinancialProfile, cardAnnualFeeHeadline, formatCents,
  answerLocalQuestion, getFinancialFacts, getToday, listWorkBooks, summarizeWorkLedger, type LedgerData, type Transaction,
} from './index';

const today = DEMO_TODAY;
const first = DEMO_DATA.cards[0];
const transaction = (id: string, amountCents: number, overrides: Partial<Transaction> = {}): Transaction => ({
  ...DEMO_DATA.transactions[0], id, cardId: first.id, amountCents, transactionDate: '2026-12-02',
  type: 'expense', category: '购物', reviewStatus: 'confirmed', merchant: `隐私商户${id}`, ...overrides,
});

describe('full financial profile', () => {
  it('numbers all 11 active cards in ledger order, projecting only safe fields regardless of free text or issue titles', () => {
    const cards = Array.from({ length: 11 }, (_, index) => ({
      ...first, id: `private-id-${index}`, cardName: `私人卡名${index}`, last4: String(8000 + index),
      creditLimitCents: 8000123, tags: ['私人标签'], waiverManualProgress: undefined, waiverRuleText: '私人条款：满12笔免',
    }));
    const data: LedgerData = {
      ...DEMO_DATA, cards: [DEMO_DATA.cards[6], ...cards],
      subjects: [{ id: 'private-subject', name: '自定义人物' }],
      workBooks: [{ id: 'private-book', name: '保密项目名称', kind: 'custom' }],
      transactions: [...DEMO_DATA.transactions, ...cards.slice(0, 5).map((_, i) => transaction(`private-${i}`, 10000, {
        cardId: cards[0].id, merchant: '未命名商户', note: '私人交易备注',
      }))],
    };
    const { profile, cardRefMap, workRefMap } = buildFinancialProfile(data, today);
    const refs = ['C01', 'C02', 'C03', 'C04', 'C05', 'C06', 'C07', 'C08', 'C09', 'C10', 'C11'];
    expect(profile.cards.map(row => row.ref)).toEqual(refs);
    expect(Object.keys(cardRefMap)).toEqual(refs);
    expect(cardRefMap.C11).toBe(`${first.bankName} 私人卡名10`);
    expect(workRefMap.W01).toBe('保密项目名称');
    expect(profile.cards[0].waiver).toBe('可刷免，进度待核对');
    expect(profile.coverage.quality.critical).toBe(1);
    const wire = JSON.stringify(profile);
    expect(wire.length).toBeLessThan(10000);
    const literals = new Set([
      ...data.cards.flatMap(row => [row.last4, row.id, row.cardName, row.bankName, row.waiverRuleText]),
      ...data.bankAccounts!.flatMap(row => [row.alias, row.last4, row.bankName]),
      ...data.transactions.flatMap(row => [row.merchant, row.note, row.id]),
      ...listWorkBooks(data).flatMap(row => [row.id, row.name]),
      ...data.workEntries!.map(row => row.title), ...data.statements.map(row => row.sourceNote),
      '私人条款', '私人标签', '自定义人物', 'private-subject', 'last4', 'merchant', 'transactions',
    ]);
    expect([...literals].filter(literal => literal && wire.includes(literal))).toEqual([]);
  });

  it('matches the facade, card values, annual fee decisions, monthly spending and each independent work book', () => {
    const { profile, workRefMap } = buildFinancialProfile(DEMO_DATA, today);
    const { assets, cashFlow, repayment, coverage } = getFinancialFacts(DEMO_DATA, today);
    expect(profile.assetsAndCashFlow).toMatchObject({
      netWorth: formatCents(assets.netWorthCents), cash: formatCents(assets.cashCents), reserveAdvice: assets.reserveAdvice,
      totalAssets: formatCents(assets.totalAssetsCents), totalLiabilities: formatCents(assets.totalLiabilitiesCents),
      income: formatCents(cashFlow.incomeCents), netSpending: formatCents(cashFlow.expenseCents), surplus: formatCents(cashFlow.surplusCents),
      savingsRate: `${(cashFlow.savingsRate! * 100).toFixed(1)}%`, formalRemaining: formatCents(repayment.knownRemainingCents),
      projectedRemaining: formatCents(repayment.projectedRemainingCents),
    });
    expect(profile.decisions.byPriority.P0).toEqual({ 正式账单待还: 2, 银行对账差额: 1 });
    expect(profile.decisions.byPriority.P2).toMatchObject({ 积分到期: 1, 权益到期: 3 });
    const values = annualCardValues(DEMO_DATA, '2026', today);
    const active = DEMO_DATA.cards.filter(card => card.status === 'active');
    active.forEach((card, i) => {
      const value = values.find(row => row.card.id === card.id)!;
      const bill = repayment.cards.find(row => row.card.id === card.id)!;
      expect(profile.cards[i]).toMatchObject({
        creditLimit: formatCents(card.creditLimitCents), billingDay: card.billingDay, dueDay: card.dueDay,
        formalRemaining: formatCents(bill.knownRemainingCents), formalDueDate: bill.formalNearestDueDate ?? null,
        projectedRemaining: formatCents(bill.projectedStatement?.balanceCents ?? 0), projectedDueDate: bill.projectedStatement?.dueDate ?? null,
        waiver: cardAnnualFeeHeadline(card, today).badge, annualNet: formatCents(value.netCents), potentialValue: formatCents(value.potentialCents),
      });
      expect(!!profile.cards[i].cashback).toBe(!!card.rewardPlan);
    });
    expect(profile.coverage.latestDate).toBe(coverage.latestDate);
    expect(profile.coverage.uncoveredCards).toHaveLength(coverage.uncoveredCardIds.length);
    const annual = analyzeSpending(DEMO_DATA, { month: '2026-12', view: 'year', basis: 'net' });
    expect(profile.spending12m.yearTop5).toEqual(annual.categories.slice(0, 5).map(row => ({ category: row.key, net: formatCents(row.amountCents) })));
    expect(profile.spending12m.monthlyNet.map(row => row.net)).toEqual(annual.series.map(row => formatCents(row.amountCents)));
    const { entities } = analyzeEntities(DEMO_DATA, 2026, 'net');
    expect(profile.entities.爱车).toBe(formatCents(entities.find(row => row.id === 'car')!.amountCents));
    expect(profile.entities.basis).toMatch(/重叠.*勿相加/);
    listWorkBooks(DEMO_DATA).forEach((book, i) => {
      const summary = summarizeWorkLedger(DEMO_DATA, book.id);
      expect(workRefMap[profile.workBooks[i].ref]).toBe(book.name);
      expect(profile.workBooks[i]).toMatchObject({ income: formatCents(summary.incomeCents), expense: formatCents(summary.expenseCents),
        balance: formatCents(summary.balanceCents), pending: formatCents(summary.pendingCents) });
    });
  });

  it('keeps distinct deadlines for simultaneous formal and projected balances', () => {
    const { profile } = buildFinancialProfile({ ...emptyLedger(), cards: [{ ...first, billingDay: 10, dueDay: 15 }],
      statements: [{ ...DEMO_DATA.statements[0], cardId: first.id, statementPeriod: '2026-11', dueDate: '2026-12-29',
        statementBalanceCents: 12500, remainingAmountAsOfCents: undefined }], transactions: [transaction('estimate', 1500)],
    }, '2026-12-20');
    expect(profile.cards[0]).toMatchObject({ formalRemaining: '¥125.00', formalDueDate: '2026-12-29',
      projectedRemaining: '¥15.00', projectedDueDate: '2026-12-15' });
  });

  it('separates rolling months from current-year net tiers, excluding advances, pending rows and the exact threshold', () => {
    const { profile } = buildFinancialProfile({ ...emptyLedger(), cards: [first], transactions: [
      transaction('prior', 300000), transaction('large', 100001, { transactionDate: '2027-01-01', beneficiary: 'child', subjectId: 'car' }),
      transaction('boundary', 140000, { transactionDate: '2027-01-02' }), transaction('return', 40000, { type: 'refund', transactionDate: '2027-01-03' }),
      transaction('pending', 200000, { transactionDate: '2027-01-04', reviewStatus: 'pending' }),
      transaction('work', 500000, { transactionDate: '2027-01-05', isWorkAdvance: true }),
    ], refundAllocations: [{ id: 'refund', expenseTransactionId: 'boundary', refundTransactionId: 'return', amountCents: 40000, createdAt: '2027-01-03' }] }, '2027-01-31');
    expect(profile.spending12m.monthlyNet).toHaveLength(12);
    expect(profile.spending12m.monthlyNet.slice(-2)).toEqual([{ month: '2026-12', net: '¥3,000.00' }, { month: '2027-01', net: '¥2,000.01' }]);
    expect(profile.spending12m.yearLarge).toEqual({ count: 1, total: '¥1,000.01', over: '¥1,000.00' });
    expect(profile.entities).toMatchObject({ 孩子: '¥1,000.01', 爱车: '¥1,000.01' });
    expect(profile.assetsAndCashFlow.savingsRate).toBeNull();
  });

  it('uses diagnosed annual fees and card-level interest including late fees, without exposing evidence', () => {
    const { profile } = buildFinancialProfile({ ...emptyLedger(), cards: [{ ...first, last4: '2026' }, DEMO_DATA.cards[1]], transactions: [
      transaction('fee', 5000, { type: 'annual_fee' }), transaction('small', 4999, { type: 'annual_fee' }),
      transaction('returned', 10000, { type: 'annual_fee', feeStatus: 'refunded' }),
      transaction('interest1', 102, { type: 'interest' }), transaction('interest2', 203, { type: 'interest' }),
      transaction('other', 500, { type: 'interest', cardId: DEMO_DATA.cards[1].id }), transaction('late', 300, { type: 'late_fee' }),
    ] }, today);
    expect(profile.abnormalFees).toEqual({ recoverableAnnualFees: { count: 1, total: '¥50.00' }, suspectedMiscCount: 1,
      pending: '¥111.04', recovered: '¥100.00', resolvedWithoutRefund: '¥0.00',
      recurringInterestRisks: [{ ref: 'C01', interestCount: 2, interest: '¥3.05', lateFeeCount: 1, total: '¥6.05', status: 'open' }] });
    expect(JSON.stringify(profile)).not.toMatch(/2026|隐私商户|interest1|card-sea/);
  });

  it('keeps archived debt visible and closed fees out of both advisor and dashboard actions', () => {
    const data: LedgerData = { ...emptyLedger(), cards: [{ ...first, status: 'archived' }], statements: [DEMO_DATA.statements[0]],
      transactions: [transaction('closed', 8800, { type: 'annual_fee', feeStatus: 'resolved' }),
        transaction('waived', 6600, { type: 'annual_fee', feeStatus: 'waived' })] };
    const { profile, cardRefMap } = buildFinancialProfile(data, today);
    expect(profile.cards).toHaveLength(0);
    expect(profile.archivedDebtRisks).toEqual([{ ref: 'C01', formalRemaining: '¥1,986.00', formalDueDate: '2026-12-28', statementCount: 1 }]);
    expect(cardRefMap.C01).toContain(first.cardName);
    expect(JSON.stringify(profile)).not.toContain(first.cardName);
    expect(profile.abnormalFees).toMatchObject({ recoverableAnnualFees: { count: 0, total: '¥0.00' },
      pending: '¥0.00', resolvedWithoutRefund: '¥88.00', recovered: '¥66.00' });
    expect(getToday(data, today).decisions.map(item => item.kind)).toEqual(['formal']);
    expect(answerLocalQuestion(data, today, '综合概览').answer).toContain('已归档卡');
    expect(answerLocalQuestion(data, today, '异常费用').answer).not.toContain('未退回大额年费');
  });
});
