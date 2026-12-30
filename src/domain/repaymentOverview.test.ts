import { describe, expect, it } from 'vitest';
import { DEMO_DATA, emptyLedger } from '../storage/demoData';
import {
  accountBalance, buildRepaymentOverview, calculateNetWorth, calculateStatementRemaining, confirmProjectedStatement,
  markStatementPaid, recordStatementPayment, statementTransactions, type LedgerData, type Statement, type Transaction,
} from './index';

const today = '2026-12-20';
const card = { ...DEMO_DATA.cards[0], billingDay: 10, dueDay: 29 };
const account = DEMO_DATA.bankAccounts![0];
const bill: Statement = { id: 'bill', cardId: card.id, statementPeriod: '2026-12', dueDate: '2026-12-29',
  statementBalanceCents: 12500, minimumPaymentCents: 1250, coverageStatus: 'summary_only' };
const base: LedgerData = { ...emptyLedger(), cards: [card], bankAccounts: [account] };

function tx(transactionDate: string, amountCents: number, type: Transaction['type'] = 'expense'): Transaction {
  return { id: `${transactionDate}:${type}:${amountCents}`, cardId: card.id, merchant: '测试商户', type, transactionDate,
    amountCents, statementPeriod: transactionDate.slice(0, 7), category: '购物', sourceStatus: 'imported', reviewStatus: 'auto_pass' };
}

describe('repayment overview', () => {
  it('keeps a settled period at zero despite billed and unbilled purchases in the current month', () => {
    const data = { ...base, statements: [bill], transactions: [tx('2026-12-05', 12500), tx('2026-12-15', 8900)] };
    const paid = markStatementPaid(data, bill.id, today);
    const result = buildRepaymentOverview(paid, today);
    expect(result).toMatchObject({ knownRemainingCents: 0, projectedRemainingCents: 0, projectedCount: 0,
      unbilledSpendCents: 8900, declaredPaidCents: 12500, urgentCount: 0 });
    expect(result.cards[0]).toMatchObject({ openStatements: [], daysLeft: null, statusLabel: '已还清 ✓' });
    expect(result.cards[0].settledStatements[0].paymentStatus).toBe('user_marked_paid');
    const confirmed = { ...paid, repayments: paid.repayments.map(p => ({ ...p, evidenceType: 'bank_confirmed' as const })) };
    expect(buildRepaymentOverview(confirmed, today)).toMatchObject({ knownRemainingCents: 0, declaredPaidCents: 0, confirmedPaidCents: 12500 });
    expect(() => markStatementPaid(paid, bill.id, today, account.id)).toThrow(/已还清/);
    expect(data.repayments).toEqual([]);
  });

  it('uses cycle purchases and refunds but only subtracts repayments AFTER closing through today', () => {
    const transactions = [
      tx('2026-11-10', 111), tx('2026-11-11', 10000), tx('2026-11-29', 9000, 'repayment'),
      tx('2026-12-01', 500, 'refund'), tx('2026-12-10', 2000, 'utility_payment'), tx('2026-12-10', 3000, 'repayment'),
      tx('2026-12-11', 700, 'repayment'), tx('2026-12-20', 800, 'repayment'), tx('2026-12-21', 9999, 'repayment'),
      tx('2026-12-11', 6000), tx('2026-12-20', 500, 'refund'), tx('2026-12-21', 9000), tx('2026-12-08', 555, 'excluded'),
    ];
    const data = { ...base, transactions };
    expect(buildRepaymentOverview(data, '2026-12-10').projectedRemainingCents).toBe(11500);
    const result = buildRepaymentOverview(data, today);
    expect(result).toMatchObject({ knownRemainingCents: 0, projectedCount: 1, projectedRemainingCents: 10000, unbilledSpendCents: 5500 });
    expect(result.cards[0].projectedStatement).toEqual({ period: '2026-12', startDate: '2026-11-11', endDate: '2026-12-10',
      balanceCents: 10000, dueDate: '2026-12-29', transactionCount: 5 });
    expect(statementTransactions(transactions, card, '2026-12', today).map(t => t.amountCents)).toEqual([10000, 500, 2000, 700, 800]);
    expect(statementTransactions(transactions, card, '2026-12').map(t => t.amountCents)).toEqual([10000, 9000, 500, 2000, 3000]);
    const excess = { ...data, transactions: [...transactions, tx('2026-12-20', 15000, 'repayment')] };
    expect(buildRepaymentOverview(excess, today).projectedRemainingCents).toBe(0);
  });

  it('clamps month-end cycles in leap years and separates unbilled spend before the next close', () => {
    const data = { ...base, cards: [{ ...card, billingDay: 31, dueDay: 5 }],
      transactions: [tx('2024-01-31', 100), tx('2024-02-01', 1000), tx('2024-02-29', 2000), tx('2024-03-02', 500)] };
    const result = buildRepaymentOverview(data, '2024-03-03');
    expect(result.cards[0].projectedStatement).toMatchObject({ period: '2024-02', startDate: '2024-02-01', endDate: '2024-02-29',
      dueDate: '2024-03-05', balanceCents: 3000 });
    expect(result.unbilledSpendCents).toBe(500);
    expect(result.urgentCount).toBe(0);
  });

  it('uses the last complete calendar month for cards without billing days, including across a year boundary', () => {
    const data = { ...base, cards: [{ ...card, billingDay: undefined, dueDay: undefined }],
      transactions: [tx('2026-12-04', 1200), tx('2027-01-01', 3400)] };
    expect(buildRepaymentOverview(data, '2027-01-02')).toMatchObject({ knownRemainingCents: 0, projectedRemainingCents: 1200,
      unbilledSpendCents: 3400, cards: [{ projectedStatement: { period: '2026-12', dueDate: '2027-01-20' } }] });
  });

  it('includes all outstanding archived bills and orders real deadlines before estimates and inactive balances', () => {
    const cards = ['idle', 'later', 'projection', 'watch', 'soon', 'now', 'late'].map(id => ({ ...card, id }));
    cards[6].status = 'archived';
    const statements = ['later', 'watch', 'soon', 'now', 'late'].map((cardId, index) => ({ ...bill, id: cardId, cardId,
      dueDate: ['2026-12-31', '2026-12-30', '2026-12-25', today, '2026-12-19'][index] }));
    statements.push({ ...bill, id: 'older', cardId: 'late', statementPeriod: '2026-11', dueDate: '2026-11-29' });
    const data = { ...base, cards, statements, transactions: [{ ...tx('2026-12-03', 1000), cardId: 'projection' }] };
    const result = buildRepaymentOverview(data, today);
    expect(result.knownRemainingCents).toBe(75000);
    expect(result.knownRemainingCents).toBe(calculateNetWorth(data).totalLiabilitiesCents);
    expect(result.cards.map(row => row.card.id)).toEqual(['late', 'now', 'soon', 'watch', 'projection', 'later', 'idle']);
    expect(result.cards[0]).toMatchObject({ knownRemainingCents: 25000, daysLeft: -21, statusLabel: '已逾期 21 天' });
    expect(result.cards[1].statusLabel).toBe('今日到期');
    expect(result.urgentCount).toBe(3);
  });
});

describe('statement confirmation and payment', () => {
  const input = { cardId: card.id, period: '2026-12', balanceCents: 10101, dueDate: bill.dueDate };

  it('converts the projection once, preserves the statement ID and links a single debit for the remainder', () => {
    const data = { ...base, transactions: [tx('2026-12-04', 10000)] };
    const projected = buildRepaymentOverview(data, today).cards[0].projectedStatement!;
    const first = confirmProjectedStatement(data, { ...projected, cardId: card.id });
    const adjusted = confirmProjectedStatement(first, { ...input, minimumPaymentCents: 1000, note: '已核对' });
    expect(data.statements).toEqual([]);
    expect(first.statements[0].statementBalanceCents).toBe(10000);
    expect(adjusted.statements).toHaveLength(1);
    const id = first.statements[0].id;
    expect(adjusted.statements[0]).toMatchObject({ id, statementBalanceCents: 10101, minimumPaymentCents: 1000, sourceNote: '已核对' });
    expect(buildRepaymentOverview(adjusted, today)).toMatchObject({ projectedCount: 0, knownRemainingCents: 10101 });
    const partial = recordStatementPayment(adjusted, id, '2026-12-19', { amountCents: 3000 });
    const paid = markStatementPaid(partial, id, today, account.id);
    expect(partial.repayments).toHaveLength(1);
    expect(paid.repayments).toHaveLength(2);
    expect(paid.repayments[1]).toMatchObject({ statementId: id, amountCents: 7101, paidDate: today, evidenceType: 'user_declared' });
    expect(paid.accountTransfers).toMatchObject([{ kind: 'card_repayment', linkedPaymentId: paid.repayments[1].paymentId,
      linkedStatementId: id, amountCents: 7101, fromAccountId: account.id, toAccountId: card.id }]);
    expect(accountBalance(paid, account.id)).toBe(accountBalance(partial, account.id) - 7101);
    expect(calculateStatementRemaining(paid.statements[0], paid.repayments)).toBe(0);
    expect(buildRepaymentOverview(paid, today)).toMatchObject({ knownRemainingCents: 0, projectedCount: 0, declaredPaidCents: 10101 });
    expect(paid.journalEntries?.map(row => row.sourceType)).toEqual(['transaction', 'transfer', 'repayment']);
  });

  it('fills a missing placeholder in place and retains its import link', () => {
    const missing: Statement = { ...bill, statementBalanceCents: 0, minimumPaymentCents: 0, coverageStatus: 'missing', importBatchId: 'batch' };
    const data = { ...base, transactions: [tx('2026-12-04', 10000)], statements: [missing] };
    expect(buildRepaymentOverview(data, today).projectedCount).toBe(1);
    expect(confirmProjectedStatement(data, input).statements).toMatchObject([{ id: bill.id, importBatchId: 'batch', coverageStatus: 'summary_only' }]);
  });

  it('honors snapshots and rejects payments that cannot reduce debt by the specified amount', () => {
    const data = { ...base, statements: [{ ...bill, remainingAmountAsOfCents: 4200, balanceAsOf: '2026-12-18' }] };
    expect(() => markStatementPaid(data, bill.id, '2026-12-18')).toThrow(/快照/);
    expect(() => markStatementPaid(data, bill.id, '2026-02-30')).toThrow(/日期/);
    expect(() => markStatementPaid(data, bill.id, today, 'missing')).toThrow(/银行账户/);
    expect(() => markStatementPaid(data, 'missing', today)).toThrow(/账单/);
    expect(() => recordStatementPayment(data, bill.id, today, { amountCents: 4201 })).toThrow(/超过/);
    expect(() => recordStatementPayment(data, bill.id, today, { amountCents: 0 })).toThrow(/金额/);
    const paid = markStatementPaid(data, bill.id, today);
    expect(paid.repayments[0].amountCents).toBe(4200);
    expect(buildRepaymentOverview(paid, today).knownRemainingCents).toBe(0);
  });

  it('rejects invalid cards, periods, due dates and non-integral or inconsistent amounts', () => {
    for (const patch of [{ cardId: 'missing' }, { period: '2026-13' }, { dueDate: '2026-11-30' }, { dueDate: '2026-12-32' },
      { balanceCents: -1 }, { balanceCents: 1.5 }, { balanceCents: Number.MAX_SAFE_INTEGER + 1 }, { minimumPaymentCents: 10102 }]) {
      expect(() => confirmProjectedStatement(base, { ...input, ...patch })).toThrow();
    }
  });
});
