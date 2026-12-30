import { describe, expect, it } from 'vitest';
import { parseMoneyToCents } from './money';
import {
  calculateCoverage,
  calculateMonthlyMetrics,
  calculateStatementPaymentStatus,
  calculateStatementRemaining,
  getBatchRevocationDependencies,
  isOverReviewThreshold,
  markPossibleDuplicates,
  merchantSignature,
  validateRefundAllocation,
} from './calculations';
import { parseMarkdownTable, parseImportedRows } from './importers';
import type { LedgerData, RepaymentRecord, Statement, Transaction } from './types';

const transaction = (overrides: Partial<Transaction>): Transaction => ({
  id: overrides.id ?? 't', cardId: 'c1', type: 'expense', merchant: '商户', amountCents: 10000,
  transactionDate: '2026-06-10', statementPeriod: '2026-06', category: '餐饮', sourceStatus: 'imported',
  reviewStatus: 'confirmed', ...overrides,
});

const baseData = (overrides: Partial<LedgerData> = {}): LedgerData => ({
  schemaVersion: 1, cards: [], transactions: [], refundAllocations: [], statements: [], repayments: [], importBatches: [], merchantRules: {},
  settings: { reviewThresholdCents: 30000, thresholdComparison: '>' }, updatedAt: '', ...overrides,
});

describe('money and threshold rules', () => {
  it('uses integer cents for decimal input and formatted values', () => {
    expect(parseMoneyToCents('¥1,288.05')).toBe(128805);
    expect(parseMoneyToCents('(12.30)')).toBe(-1230);
  });

  it('keeps threshold comparison and history independent', () => {
    expect(isOverReviewThreshold(30000, { reviewThresholdCents: 30000, thresholdComparison: '>' })).toBe(false);
    expect(isOverReviewThreshold(30000, { reviewThresholdCents: 30000, thresholdComparison: '>=' })).toBe(true);
    const old = transaction({ reviewStatus: 'auto_pass', amountCents: 30000 });
    expect(old.reviewStatus).toBe('auto_pass');
  });
});

describe('transaction calculations', () => {
  it('separates transaction month from statement period', () => {
    const data = baseData({ transactions: [transaction({ id: 't1', transactionDate: '2026-06-30', statementPeriod: '2026-07' })] });
    expect(calculateMonthlyMetrics(data, '2026-06').grossConfirmedCents).toBe(10000);
    expect(calculateMonthlyMetrics(data, '2026-07').grossConfirmedCents).toBe(0);
  });

  it('keeps pending utility payments out of gross and in pending queue', () => {
    const data = baseData({ transactions: [transaction({ type: 'utility_payment', reviewStatus: 'pending', amountCents: 32000 })] });
    expect(calculateMonthlyMetrics(data, '2026-06')).toMatchObject({ grossConfirmedCents: 0, pendingCents: 32000, pendingCount: 1 });
  });

  it('supports cross-month refund allocation and blocks over-allocation', () => {
    const refund = transaction({ type: 'refund', amountCents: 128800, transactionDate: '2026-07-02' });
    const expense = transaction({ type: 'expense', amountCents: 128800, transactionDate: '2026-06-20' });
    expect(validateRefundAllocation(refund, expense, 128800, 0, 0)).toMatchObject({ valid: true, crossMonth: true });
    expect(validateRefundAllocation(refund, expense, 1, 128800, 0).valid).toBe(false);
    expect(validateRefundAllocation(refund, expense, 1, 0, 128800).valid).toBe(false);
  });

  it('only allows refunds to reduce confirmed expenses', () => {
    const pendingExpense = transaction({ id: 'pending-expense', type: 'expense', reviewStatus: 'pending', amountCents: 5000 });
    const flaggedExpense = transaction({ id: 'flagged-expense', type: 'expense', reviewStatus: 'flagged', amountCents: 5000 });
    const refund = transaction({ id: 'refund-pending', type: 'refund', amountCents: 5000 });
    expect(validateRefundAllocation(refund, pendingExpense, 5000, 0, 0)).toMatchObject({ valid: false, reason: '退款只能关联已确认的普通消费' });
    expect(validateRefundAllocation(refund, flaggedExpense, 5000, 0, 0).valid).toBe(false);

    const confirmedExpense = transaction({ id: 'confirmed-expense', amountCents: 10000 });
    const data = baseData({
      transactions: [confirmedExpense, pendingExpense, refund],
      refundAllocations: [{ id: 'allocation-pending', refundTransactionId: refund.id, expenseTransactionId: pendingExpense.id, amountCents: 5000, createdAt: '' }],
    });
    expect(calculateMonthlyMetrics(data, '2026-06')).toMatchObject({ grossConfirmedCents: 10000, netCents: 10000 });
  });

  it('marks duplicate candidates without discarding either record', () => {
    const a = transaction({ id: 'a' });
    const b = transaction({ id: 'b' });
    expect(merchantSignature(a)).toBe(merchantSignature(b));
    expect(markPossibleDuplicates([a, b])).toEqual(new Set(['b']));
  });

  it('distinguishes refunds from same-day purchases and defaults legacy signatures to expense', () => {
    const expense = transaction({ id: 'purchase', merchant: ' SHOP ' });
    const refund = transaction({ id: 'refund', merchant: 'shop', type: 'refund' });
    const { transactionDate, cardId, merchant, amountCents } = refund;
    expect(merchantSignature({ transactionDate, cardId, merchant, amountCents })).toBe(merchantSignature(expense));
    expect(merchantSignature(refund)).not.toBe(merchantSignature(expense));
    expect(markPossibleDuplicates([expense, refund, { ...refund, id: 'again' }])).toEqual(new Set(['again']));
  });
});

describe('statements and repayment state machine', () => {
  const statement: Statement = { id: 's1', cardId: 'c1', statementPeriod: '2026-06', statementBalanceCents: 50000, minimumPaymentCents: 5000, dueDate: '2026-07-25', coverageStatus: 'complete_details' };
  const repayment = (overrides: Partial<RepaymentRecord>): RepaymentRecord => ({ paymentId: 'p1', statementId: 's1', cardId: 'c1', amountCents: 20000, paidDate: '2026-07-01', evidenceType: 'user_declared', ...overrides });

  it('prevents duplicate accumulation when evidence is upgraded', () => {
    const upgraded = repayment({ evidenceType: 'bank_confirmed' });
    expect(calculateStatementRemaining(statement, [upgraded])).toBe(30000);
    expect(calculateStatementPaymentStatus(statement, [upgraded])).toBe('partial');
  });

  it('uses a bank snapshot and only subtracts payments after snapshot date', () => {
    const withSnapshot = { ...statement, remainingAmountAsOfCents: 30000, balanceAsOf: '2026-07-05' };
    const payments = [repayment({ paymentId: 'before', paidDate: '2026-07-04', amountCents: 10000 }), repayment({ paymentId: 'after', paidDate: '2026-07-06', amountCents: 5000 })];
    expect(calculateStatementRemaining(withSnapshot, payments)).toBe(25000);
  });

  it('returns the five meaningful repayment statuses', () => {
    expect(calculateStatementPaymentStatus(statement, [])).toBe('unpaid');
    expect(calculateStatementPaymentStatus(statement, [repayment({ amountCents: 1000 })])).toBe('partial');
    expect(calculateStatementPaymentStatus(statement, [repayment({ amountCents: 50000 })])).toBe('user_marked_paid');
    expect(calculateStatementPaymentStatus(statement, [repayment({ amountCents: 50000, evidenceType: 'bank_confirmed' })])).toBe('bank_confirmed_paid');
  });

  it('does not treat a partly bank-confirmed payment plus user declaration as bank paid', () => {
    const bankPart = repayment({ paymentId: 'bank-part', amountCents: 10000, evidenceType: 'bank_confirmed' });
    const userRemainder = repayment({ paymentId: 'user-remainder', amountCents: 40000, evidenceType: 'user_declared' });
    expect(calculateStatementPaymentStatus(statement, [bankPart, userRemainder])).toBe('user_marked_paid');
    expect(calculateStatementPaymentStatus(statement, [bankPart, { ...userRemainder, evidenceType: 'bank_confirmed' }])).toBe('bank_confirmed_paid');
  });

  it('treats a zero bank balance snapshot as bank-confirmed paid', () => {
    const snapshotStatement = { ...statement, remainingAmountAsOfCents: 0, balanceAsOf: '2026-07-05' };
    expect(calculateStatementPaymentStatus(snapshotStatement, [])).toBe('bank_confirmed_paid');
  });
});

describe('import, rollback and coverage', () => {
  it('parses Markdown 同上 inheritance and extracts link text', () => {
    const rows = parseMarkdownTable('| 日期 | 账期 | 来源 | 商户 | 金额 |\n| --- | --- | --- | --- | --- |\n| 2026-06-01 | 2026-06 | 银行A | [星光超市](https://example.invalid/a) | 12.30 |\n| 2026-06-02 | 同上 | 同上 | 书店 | 8 |');
    const parsed = parseImportedRows(rows, { reviewThresholdCents: 30000, thresholdComparison: '>' });
    expect(parsed[1]).toMatchObject({ statementPeriod: '2026-06', source: '银行A' });
    expect(parsed[0]).toMatchObject({ merchant: '星光超市', sourceUrl: 'https://example.invalid/a', amountCents: 1230 });
  });

  it('checks dependencies before an entire batch can be revoked', () => {
    const data = baseData({ transactions: [transaction({ id: 't1', importBatchId: 'b1', reviewStatus: 'confirmed' })], importBatches: [{ id: 'b1', createdAt: '', sourceName: 'x', fingerprint: 'f', transactionIds: ['t1'], status: 'active' }] });
    expect(getBatchRevocationDependencies(data, 'b1')).toMatchObject({ transactionCount: 1, confirmedCount: 1, canRevoke: false });
  });

  it('computes coverage counts and ratio', () => {
    const statements = (['complete_details', 'partial_details', 'summary_only', 'missing'] as const).map((coverageStatus, index) => ({ id: `s${index}`, cardId: 'c1', statementPeriod: '2026-06', statementBalanceCents: 50000, minimumPaymentCents: 5000, dueDate: '2026-07-25', coverageStatus }));
    expect(calculateCoverage(statements)).toMatchObject({ total: 4, complete: 1, partial: 1, summaryOnly: 1, missing: 1, ratio: 25 });
  });
});
