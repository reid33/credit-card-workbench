import { describe, expect, it } from 'vitest';
import { DEMO_DATA, emptyLedger } from '../storage/demoData';
import {
  accountBalance, answerLocalQuestion, commitRepayment, generateTasks, getFinancialFacts, getToday, previewRepayment,
  recordStatementPayment, type Card, type LedgerData, type RepaymentInput, type Statement, type Transaction,
} from './index';

const today = '2026-12-20';
const card: Card = { ...DEMO_DATA.cards[0], id: 'a', billingDay: 10, dueDay: 15, annualFeePolicy: 'lifetime_free' };
const second: Card = { ...card, id: 'b', cardName: '另一张卡' };
const bank = DEMO_DATA.bankAccounts![0];
const base: LedgerData = { ...emptyLedger(), cards: [card], updatedAt: today };
const bill: Statement = { id: 'a/b', cardId: card.id, statementPeriod: '2026-12', dueDate: '2026-12-22',
  statementBalanceCents: 12500, minimumPaymentCents: 1250, coverageStatus: 'summary_only' };
const ledger = { ...base, statements: [bill] };
const tx = (id: string, type: Transaction['type'], amountCents: number, overrides: Partial<Transaction> = {}): Transaction => ({
  id, type, amountCents, cardId: card.id, transactionDate: '2026-12-04', statementPeriod: '2026-12', merchant: '商户',
  category: '其他', sourceStatus: 'imported', reviewStatus: 'auto_pass', ...overrides,
});
const projected = { ...base, transactions: [tx('purchase', 'expense', 1500)] };
const payment = { today, cardId: card.id, amountCents: 5000, paidDate: today };
const formal = { ...payment, statementId: bill.id };
const estimate = { ...payment, period: '2026-12', amountCents: 500 };

describe('today decisions and common facts', () => {
  it('shares the only P0 reconciliation discrepancy with the bell and the financial advisor', () => {
    const data = { ...ledger, statements: [{ ...bill, statementBalanceCents: 0, minimumPaymentCents: 0 }],
      bankAccounts: [{ ...bank, reconciledAsOf: today, reconciledBalanceCents: bank.openingBalanceCents - 50 }] };
    const { primary, secondary, decisions, coverage } = getToday(data, today);
    expect(primary).toMatchObject({ kind: 'reconcile', priority: 'P0', amountCents: 50, status: 'open', id: `reconcile:${bank.id}` });
    expect(coverage.stable).toBe(false);
    expect(secondary).toEqual([]);
    expect(generateTasks(data, today)).toEqual([primary]);
    expect(decisions).toEqual([primary]);
    expect(answerLocalQuestion(data, today, '综合概览').answer).toContain('P0 银行对账差额 1 项');
  });

  it('keeps historical bank cash, liabilities and repayment decisions together before a later payment', () => {
    const before = { ...ledger, bankAccounts: [bank] };
    const after = recordStatementPayment(before, bill.id, '2026-12-21', { today: '2026-12-21', bankAccountId: bank.id });
    const { facts, primary } = getToday(after, today);
    expect(primary).toMatchObject({ kind: 'formal', amountCents: 12500 });
    expect(facts.repayment).toMatchObject({ knownRemainingCents: 12500, declaredPaidCents: 0 });
    expect(facts.assets).toMatchObject({ totalLiabilitiesCents: 12500, totalAssetsCents: bank.openingBalanceCents });
  });

  it('sorts formal bills first, counting overdue cards separately from their statements and keeping distinct cycles', () => {
    const data = { ...base, cards: [card, second], statements: [
      { ...bill, id: 'next', cardId: 'b', dueDate: '2026-12-27' },
      { ...bill, id: 'today', statementPeriod: '2026-11', dueDate: today },
      { ...bill, id: 'older', statementPeriod: '2026-10', dueDate: '2026-11-03' },
      { ...bill, id: 'late', statementPeriod: '2026-09', dueDate: '2026-10-19' },
      { ...bill, id: 'other', cardId: 'b', statementPeriod: '2026-11', dueDate: '2026-12-19' },
      { ...bill, id: 'later', cardId: 'b', statementPeriod: '2027-01', dueDate: '2026-12-28' },
    ], transactions: projected.transactions };
    const partial = recordStatementPayment(data, 'late', today, { amountCents: 5000 });
    const result = getToday(partial, today);
    expect(result.asOf).toBe(today);
    expect(result.primary).toMatchObject({ kind: 'formal', statementId: 'late', amountCents: 7500 });
    expect(result.overdue).toEqual({ cardCount: 2, statementCount: 3, totalCents: 32500, earliestDueDate: '2026-10-19' });
    expect(result.secondary.map(item => item.id)).toEqual(['due:older', 'due:other', 'due:today', 'due:next', 'projected:a:2026-12']);
    expect(result.secondary[4]).toMatchObject({ kind: 'projected', dueDate: '2026-12-15', amountCents: 1500 });
    expect(result.secondary[4].title).toContain('预估待核对');
  });

  it('summarizes overdue estimates by card, excluding estimates due today and formal balances', () => {
    const data = { ...base, cards: [card, { ...second, dueDay: 12 }, { ...card, id: 'c', dueDay: 20 }],
      transactions: [tx('one', 'expense', 1500), tx('two', 'expense', 2500, { cardId: 'b' }), tx('today', 'expense', 900, { cardId: 'c' })] };
    const summary = { cardCount: 2, totalCents: 4000, earliestDueDate: '2026-12-12' };
    expect(getToday(data, today).projectedOverdue).toEqual(summary);
    const mixed = getToday({ ...data, statements: [{ ...bill, statementPeriod: '2026-11', dueDate: '2026-12-19' }] }, today);
    expect(mixed.projectedOverdue).toEqual(summary);
    expect(mixed.overdue).toMatchObject({ statementCount: 1, totalCents: 12500 });
  });

  it('does not repeat the statement task or confuse an earlier estimate with a formal date', () => {
    const data = { ...projected, statements: [{ ...bill, statementPeriod: '2026-11' }] };
    const { primary, secondary, facts } = getToday(data, today);
    expect(primary).toMatchObject({ id: 'due:a/b', dueDate: bill.dueDate, amountCents: 12500, daysLeft: 2 });
    expect(primary.targetRoute).toContain('statement=a%2Fb');
    expect(secondary).toHaveLength(1);
    expect(facts.repayment).toMatchObject({ knownRemainingCents: 12500, projectedRemainingCents: 1500, totalDueCents: 14000 });
    expect(facts.assets).toMatchObject({ totalLiabilitiesCents: 12500, netWorthCents: -12500 });
    expect(facts.cashFlow).toMatchObject({ expenseCents: 1500, surplusCents: -1500 });
    expect(answerLocalQuestion(data, today, '账单概览').answer).toContain('本期待还合计（含预估）¥140.00');
  });

  it.each([ [27, 'projected'], [28, 'coverage'] ] as const)('checks the 7-day estimate boundary on day %i', (dueDay, kind) => {
    const result = getToday({ ...projected, cards: [{ ...card, dueDay }] }, today);
    expect(result.primary.kind).toBe(kind);
    expect(result.overdue.statementCount).toBe(0);
  });

  it('prioritizes manual waiver gaps ahead of grouped fees and critical issues, never treating the warning date as a deadline', () => {
    const waiver: Card = { ...card, annualFeePolicy: 'waivable', annualFeeMonth: 1, annualFeeCents: 58000,
      waiverRuleText: '消费满 5000 元', waiverManualProgress: { target: 5000, completed: 3500.5, updatedAt: today } };
    const data = { ...ledger, cards: [waiver], statements: [{ ...bill, dueDate: '2026-12-29' }], transactions: [
      tx('one', 'annual_fee', 5000), tx('two', 'annual_fee', 8000), tx('small', 'annual_fee', 4999),
      tx('returned', 'annual_fee', 9999, { feeStatus: 'refunded' }), tx('handled', 'annual_fee', 9000, { feeStatus: 'resolved' }),
      tx('interest', 'interest', 250), tx('second', 'interest', 750), tx('lateFee', 'late_fee', 100),
      ...Array.from({ length: 5 }, (_, i) => tx(`unknown-${i}`, 'expense', 400, { merchant: '未命名商户' })),
    ] };
    const { primary, secondary, facts } = getToday(data, today);
    expect(primary).toMatchObject({ kind: 'waiver', targetRoute: '/cards?waiver=a' });
    expect(primary.title).toContain('还差 1,499.5 元免 ¥580');
    expect(primary.dueDate).toBeUndefined();
    expect(secondary.filter(item => item.priority === 'P1').map(item => item.kind)).toEqual(['annual_fee', 'interest', 'quality']);
    expect(secondary.filter(item => item.priority === 'P3')).toHaveLength(9);
    expect(secondary[0]).toMatchObject({ amountCents: 13000, transactionIds: ['one', 'two'] });
    expect(secondary[1]).toMatchObject({ amountCents: 1100, transactionIds: ['interest', 'second', 'lateFee'] });
    expect(facts.fees.suspectedMiscFees.map(row => row.transactionId)).toEqual(['small']);
    expect(facts.fees.recoverableAnnualFees).toHaveLength(2);
    expect(facts.fees.recurringInterestRisks[0]).toMatchObject({ interestCents: 1000, amountCents: 1100 });
    expect(facts.dataQuality[0].severity).toBe('critical');
    expect(getToday({ ...data, cards: [card] }, today).primary.kind).toBe('annual_fee');
    expect(getToday({ ...data, cards: [card], transactions: data.transactions.slice(-5) }, today).primary.kind).toBe('quality');
    expect(getToday({ ...data, statements: [], cards: [waiver] }, today).primary.kind).toBe('projected');
  });

  it('distinguishes empty, stale, partial, and fresh ledgers and does not mistake local edits for bank data', () => {
    expect(getToday(emptyLedger(), today)).toMatchObject({ primary: { kind: 'empty' }, coverage: { empty: true, stable: false } });
    expect(getToday(base, today)).toMatchObject({ primary: { kind: 'coverage' }, coverage: { incomplete: true } });
    const zero = { ...bill, statementBalanceCents: 0, minimumPaymentCents: 0 };
    const healthy = { ...base, statements: [zero] };
    expect(getToday(healthy, today)).toMatchObject({ primary: { kind: 'stable' }, secondary: [],
      coverage: { stable: true, latestDate: '2026-12-10', stale: false } });
    expect(getToday({ ...healthy, statements: [{ ...zero, coverageStatus: 'missing' }] }, today).coverage).toMatchObject({ missingCount: 1, stable: false });
    const stale = { ...healthy, cards: [card, second], transactions: [tx('future', 'expense', 100, { transactionDate: '2026-12-30' })],
      statements: [zero, { ...zero, id: 'old', cardId: 'b', statementPeriod: '2026-09' }] };
    expect(getToday(stale, today)).toMatchObject({ primary: { kind: 'coverage' }, coverage: { staleCardIds: ['b'], stable: false } });
    const newSpend = { ...base, statements: [{ ...zero, statementPeriod: '2026-10' }],
      transactions: [tx('unbilled', 'expense', 100, { transactionDate: today })] };
    expect(getToday(newSpend, today)).toMatchObject({ primary: { kind: 'coverage' },
      coverage: { latestDate: today, uncoveredCardIds: ['a'], stable: false } });
    expect(() => getFinancialFacts(ledger, '2026-02-29')).toThrow(/日期/);
  });

  it('keeps settled bills out of decisions and diagnoses actual fees even for a lifetime-free card', () => {
    const declared = recordStatementPayment(ledger, bill.id, today, {});
    expect(getToday(declared, today).primary).toMatchObject({ kind: 'confirm', priority: 'P1' });
    const paid = { ...declared, repayments: declared.repayments.map(row => ({ ...row, evidenceType: 'bank_confirmed' as const })) };
    expect(getToday(paid, today).primary.kind).toBe('stable');
    const charges = [tx('a', 'interest', 500), tx('b', 'interest', 600), tx('misc', 'annual_fee', 400)];
    const result = getToday({ ...paid, transactions: charges }, today);
    expect(result.primary).toMatchObject({ kind: 'interest', transactionIds: ['a', 'b'] });
    expect(result.secondary).toEqual([]);
    expect(result.facts.annualFees.unset).toEqual([]);
    expect(getToday({ ...paid, transactions: charges.map(row => ({ ...row, feeStatus: 'resolved' })) }, today).primary.kind).toBe('stable');
  });
});

describe('repayment preview and commit', () => {
  it('commits partial and full payments without changing the formal statement or deducting twice', () => {
    const data = { ...ledger, bankAccounts: [bank] };
    const preview = previewRepayment(data, { ...formal, bankAccountId: bank.id });
    expect(preview).toMatchObject({ statementId: bill.id, originalDueCents: 12500, beforeCents: 12500,
      amountCents: 5000, remainingCents: 7500, isPartial: true });
    expect(data.repayments).toEqual([]);
    const { next, remainingCents, statementId } = commitRepayment(data, preview);
    expect(remainingCents).toBe(7500);
    expect(statementId).toBe(bill.id);
    expect(next.statements).toEqual([bill]);
    expect(next.repayments).toMatchObject([{ amountCents: 5000, evidenceType: 'user_declared' }]);
    expect(accountBalance(next, bank.id)).toBe(accountBalance(data, bank.id) - 5000);
    expect(() => commitRepayment(next, preview)).toThrow(/变化/);
    const full = previewRepayment(next, { ...formal, amountCents: 7500 });
    expect(full).toMatchObject({ isPartial: false, beforeCents: 7500, originalDueCents: 12500, remainingCents: 0 });
    const paid = commitRepayment(next, full);
    expect(paid.next.repayments).toHaveLength(2);
    expect(() => commitRepayment(paid.next, full)).toThrow(/已还清/);
  });

  it('checks snapshots and supports partial payments against archived outstanding bills', () => {
    const data: LedgerData = { ...base, cards: [{ ...card, status: 'archived' }],
      statements: [{ ...bill, balanceAsOf: '2026-12-18', remainingAmountAsOfCents: 6000 }] };
    expect(() => previewRepayment(data, { ...formal, paidDate: '2026-12-18' })).toThrow(/快照/);
    const preview = previewRepayment(data, formal);
    expect(preview).toMatchObject({ beforeCents: 6000, remainingCents: 1000 });
    expect(commitRepayment(data, preview).next.statements).toEqual(data.statements);
    expect(() => commitRepayment({ ...data, statements: [{ ...data.statements[0], balanceAsOf: '2026-12-19' }] }, preview)).toThrow(/变化/);
  });

  it.each([0, -300, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 12501])('rejects invalid or excessive cents %s', amountCents => {
    expect(() => previewRepayment(ledger, { ...formal, amountCents })).toThrow(/金额/);
  });

  it('rejects ambiguous targets, corrections, wrong account, mismatched cards, invalid dates and stale previews', () => {
    for (const patch of [{ cardId: 'missing' }, { statementId: 'other' }, { period: '2026-12' }, { balanceCents: 7000 },
      { dueDate: today }, { bankAccountId: 'invalid' }, { paidDate: '2026-02-31' }, { paidDate: '2026-12-21' }, { today: '' }]) {
      expect(() => previewRepayment(ledger, { ...formal, ...patch } as RepaymentInput)).toThrow();
    }
    const plan = previewRepayment(ledger, formal);
    expect(() => commitRepayment(ledger, { ...plan, remainingCents: 0 })).toThrow(/变化/);
    expect(() => commitRepayment({ ...ledger, updatedAt: `${today}T20:00:00Z` }, plan)).toThrow(/变化/);
    expect(() => commitRepayment({ ...ledger, statements: [{ ...bill, dueDate: '2026-12-25' }] }, plan)).toThrow(/变化/);
    expect(ledger.repayments).toEqual([]);
  });

  it('reserves a new statement ID and commits the verified total separately from the payment in one write', () => {
    const plan = previewRepayment(projected, { ...estimate, balanceCents: 1800, dueDate: '2026-12-28' });
    expect(plan).toMatchObject({ originalDueCents: 1800, remainingCents: 1300, isPartial: true });
    expect(projected.statements).toEqual([]);
    const { next, statementId } = commitRepayment(projected, plan);
    expect(statementId).toBe(plan.statementId);
    expect(next.statements).toMatchObject([{ id: statementId, statementBalanceCents: 1800, dueDate: '2026-12-28' }]);
    expect(next.repayments).toMatchObject([{ amountCents: 500, statementId }]);
    expect(getFinancialFacts(next, today).repayment).toMatchObject({ knownRemainingCents: 1300, projectedCount: 0 });
    expect(() => commitRepayment(next, plan)).toThrow(/已建档/);
    expect(() => commitRepayment({ ...projected, transactions: [...projected.transactions, tx('new', 'expense', 10)] }, plan)).toThrow(/变化/);
  });

  it('reuses a missing placeholder and rejects wrong periods, impossible estimates or invalid due dates without writing', () => {
    const data: LedgerData = { ...projected, statements: [{ ...bill, statementBalanceCents: 0, minimumPaymentCents: 0,
      coverageStatus: 'missing', importBatchId: 'batch' }] };
    for (const patch of [{ period: '2026-11' }, { period: '2026-13' }, { amountCents: 1501 }, { balanceCents: 0 },
      { dueDate: '2026-11-30' }, { dueDate: '2026-12-32' }, { bankAccountId: 'missing' }]) {
      expect(() => previewRepayment(data, { ...estimate, ...patch })).toThrow();
    }
    expect(() => previewRepayment(base, estimate)).toThrow(/预估账期/);
    const plan = previewRepayment(data, { ...estimate, amountCents: 1500 });
    expect(plan.statementId).toBe(bill.id);
    expect(commitRepayment(data, plan).next.statements).toMatchObject([{ id: bill.id, importBatchId: 'batch', coverageStatus: 'summary_only' }]);
    expect(data.statements[0].coverageStatus).toBe('missing');
    expect(data.repayments).toEqual([]);
  });
});
