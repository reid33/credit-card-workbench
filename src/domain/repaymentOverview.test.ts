import { describe, expect, it } from 'vitest';
import { DEMO_DATA, emptyLedger } from '../storage/demoData';
import {
  accountBalance, buildRepaymentOverview, calculateNetWorth, calculateStatementRemaining, commitRepayment, confirmProjectedStatement, previewRepayment,
  markStatementPaid, parseStatementSummary, quickRepayStatement, recordStatementPayment, statementTransactions, type LedgerData, type Statement, type Transaction,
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
      originalDueCents: 11500, remainingCents: 10000, balanceCents: 10000, dueDate: '2026-12-29', transactionCount: 5, deductedRepaymentCents: 1500 });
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
    expect(result.urgentCount).toBe(1);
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
    expect(result.cards.map(row => row.card.id)).toEqual(['late', 'now', 'soon', 'watch', 'later', 'projection', 'idle']);
    expect(result.cards[0]).toMatchObject({ knownRemainingCents: 25000, daysLeft: -21, statusLabel: '已逾期 21 天' });
    expect(result.cards[1].statusLabel).toBe('今日到期');
    expect(result.urgentCount).toBe(3);
  });

  it.each([
    [-8, '2026-12-12', 'critical'], [0, today, 'critical'], [1, '2026-12-21', 'critical'], [3, '2026-12-23', 'critical'],
    [4, '2026-12-24', 'soon'], [7, '2026-12-27', 'soon'], [8, '2026-12-28', 'watch'], [15, '2027-01-04', 'watch'],
    [16, '2027-01-05', 'safe'],
  ] as const)('uses the same countdown at %i days for estimates and formal bills', (daysLeft, dueDate, urgency) => {
    const cards = [{ ...card, id: 'projected', dueDay: Number(dueDate.slice(-2)) }, card];
    const result = buildRepaymentOverview({ ...base, cards, statements: [{ ...bill, dueDate }],
      transactions: [{ ...tx('2026-12-01', 321), cardId: 'projected' }] }, today);
    const statusLabel = daysLeft < 0 ? '已逾期 8 天' : daysLeft === 0 ? '今日到期' : `还剩 ${daysLeft} 天`;
    expect(result.cards).toMatchObject([
      { card: { id: card.id }, daysLeft, urgency, statusLabel },
      { card: { id: 'projected' }, daysLeft, urgency, statusLabel: daysLeft < 0 ? `预计${statusLabel}` : statusLabel },
    ]);
    expect(result).toMatchObject({ totalDueCents: 12821, knownRemainingCents: 12500, projectedRemainingCents: 321,
      urgentCount: daysLeft <= 7 ? 2 : 0 });
  });

  it('puts the oldest delinquency first, then orders by band, documentation and days, with paid and idle cards last', () => {
    const dates = { safe: '2027-01-06', late: '2026-12-19', soon: '2026-12-27', three: '2026-12-23',
      now: today, two: '2026-12-22', watch: '2026-12-28', paid: '2026-12-15' };
    const statements = Object.entries(dates).map(([id, dueDate]) => ({ ...bill, id, cardId: id, dueDate }));
    const cards = ['idle', ...Object.keys(dates)].map(id => ({ ...card, id }));
    cards.push({ ...card, id: 'old', dueDay: 12 }, { ...card, id: 'one', dueDay: 21 });
    const transactions = ['one', 'old'].map(cardId => ({ ...tx('2026-12-08', 500), cardId, id: cardId }));
    const data = markStatementPaid({ ...base, cards, statements, transactions }, 'paid', today);
    const result = buildRepaymentOverview(data, today);
    expect(result.cards.map(row => row.card.id)).toEqual(['old', 'late', 'now', 'two', 'three', 'one', 'soon', 'watch', 'safe', 'paid', 'idle']);
    expect(result.cards.slice(-2)).toMatchObject([{ urgency: 'safe', statusLabel: '已还清 ✓' }, { urgency: 'unset', statusLabel: '无欠款' }]);
    expect(result.urgentCount).toBe(7);
  });

  it('targets the nearest bill on a mixed card and excludes unbilled spend from both totals', () => {
    const data = { ...base, cards: [{ ...card, dueDay: 15 }], transactions: [tx('2026-12-04', 1500), tx(today, 300)],
      statements: [{ ...bill, statementPeriod: '2026-11' }] };
    const result = buildRepaymentOverview(data, today);
    expect(result).toMatchObject({ totalDueCents: 14000, unbilledSpendCents: 300, urgentCount: 1,
      cards: [{ totalDueCents: 14000, statusLabel: '预计已逾期 5 天', nextBill: { period: '2026-12' },
        knownRemainingCents: 12500, formalNearestDueDate: '2026-12-29', formalDaysLeft: 9,
        projectedDaysLeft: -5, projectedStatement: { balanceCents: 1500, dueDate: '2026-12-15' } }] });
    const paid = quickRepayStatement(data, card.id, result.cards[0].nextBill!, { amountCents: 1500, paidDate: today });
    expect(buildRepaymentOverview(paid, today)).toMatchObject({ totalDueCents: 12500, projectedCount: 0, urgentCount: 0 });
  });
});

describe('statement confirmation and payment', () => {
  it.each([false, true])('carries imported repayments through conversion, partial payment and original summary sync (snapshot: %s)', snapshot => {
    const data = { ...base, transactions: [tx('2026-12-04', 10000), tx('2026-12-12', 4000, 'repayment')] };
    const estimate = buildRepaymentOverview(data, today).cards[0].projectedStatement!;
    expect(estimate).toMatchObject({ originalDueCents: 10000, deductedRepaymentCents: 4000, remainingCents: 6000, balanceCents: 6000 });
    const bank = snapshot ? { remainingAmountAsOfCents: 6000, balanceAsOf: '2026-12-18' } : {};
    const documented = confirmProjectedStatement(data, { ...estimate, cardId: card.id, ...bank });
    expect(buildRepaymentOverview(documented, today).knownRemainingCents).toBe(6000);
    const payment = { cardId: card.id, period: estimate.period, amountCents: 2000, paidDate: '2026-12-19', today, ...bank };
    expect(() => previewRepayment(data, { ...payment, balanceCents: 6000 })).toThrow(/银行原始账单/);
    const plan = previewRepayment(data, payment);
    expect(plan).toMatchObject({ originalDueCents: 10000, deductedRepaymentCents: 4000, beforeCents: 6000, remainingCents: 4000 });
    const { next, statementId } = commitRepayment(data, plan);
    expect(next.statements[0]).toMatchObject({ statementBalanceCents: 10000, ...bank });
    expect(calculateNetWorth(next).totalLiabilitiesCents).toBe(4000);
    const paid = markStatementPaid(next, statementId, today);
    expect(paid.repayments.map(p => p.amountCents)).toEqual([2000, 4000]);
    const synced = confirmProjectedStatement(paid, { cardId: card.id, period: estimate.period, balanceCents: 10000, importBatchId: 'new' });
    expect(synced.statements).toMatchObject([{ id: statementId, importBatchId: 'new', statementBalanceCents: 10000, ...bank }]);
    expect(buildRepaymentOverview(synced, today).totalDueCents).toBe(0);
  });

  const input = { cardId: card.id, period: '2026-12', balanceCents: 10101, dueDate: bill.dueDate };

  it('carries the current projection into a direct bank import without assigning repayments to an earlier cycle', () => {
    const data = { ...base, transactions: [tx('2026-12-04', 10000), tx('2026-12-12', 4000, 'repayment')] };
    const summary = { ...input, balanceCents: 10000, today, importBatchId: 'bank' };
    const imported = confirmProjectedStatement(data, summary);
    expect(imported.statements[0]).toMatchObject({ statementBalanceCents: 10000, deductedRepaymentCents: 4000, importBatchId: 'bank' });
    expect(buildRepaymentOverview(imported, today).knownRemainingCents).toBe(6000);
    const prior = confirmProjectedStatement(imported, { ...summary, period: '2026-11' });
    expect(buildRepaymentOverview(prior, today).knownRemainingCents).toBe(16000);
  });

  it('imports a summary without details and updates it even after all detail rows have already been recorded', () => {
    const summary = parseStatementSummary({ billingMonth: '2026-12', statementTotal: 45.67, dueDate: '2027-01-02' })!;
    const first = confirmProjectedStatement(base, { ...summary, cardId: card.id });
    expect(first.statements).toMatchObject([{ statementBalanceCents: 4567, dueDate: '2027-01-02', coverageStatus: 'summary_only' }]);
    const transactions = [tx('2026-12-04', 4567)];
    const imported = recordStatementPayment({ ...first, transactions }, first.statements[0].id, today, { amountCents: 100 });
    const corrected = parseStatementSummary({ billingMonth: '2026-12', statementTotal: 50 })!;
    const next = confirmProjectedStatement(imported, { ...corrected, cardId: card.id });
    expect(next.statements).toMatchObject([{ id: first.statements[0].id, statementBalanceCents: 5000, dueDate: '2027-01-02' }]);
    expect(next.transactions).toEqual(transactions);
    expect(buildRepaymentOverview(next, today)).toMatchObject({ projectedCount: 0, totalDueCents: 4900 });
  });

  it('falls back to a clamped due day or close plus 20 days, ignoring unusable summaries', () => {
    const mail = { billingMonth: '2026-12', statementTotal: 12, dueDate: 'invalid' };
    for (const patch of [{ billingMonth: '2026-13' }, { billingMonth: '' }, { statementTotal: 0 },
      { statementTotal: null }, { statementTotal: -1 }, { statementTotal: NaN }]) {
      expect(parseStatementSummary({ ...mail, ...patch })).toBeUndefined();
    }
    for (const [billingDay, dueDay, expected] of [[10, 29, '2026-12-29'], [20, 3, '2027-01-03'],
      [15, undefined, '2027-01-04'], [undefined, undefined, '2027-01-20']] as const) {
      const data = { ...base, cards: [{ ...card, billingDay, dueDay }] };
      const result = confirmProjectedStatement(data, { ...parseStatementSummary(mail)!, cardId: card.id });
      expect(result.statements[0].dueDate).toBe(expected);
    }
    const february = { ...base, cards: [{ ...card, dueDay: 31 }] };
    const result = confirmProjectedStatement(february, { ...parseStatementSummary({ ...mail, billingMonth: '2024-02' })!, cardId: card.id });
    expect(result.statements[0].dueDate).toBe('2024-02-29');
  });

  it('confirms an adjusted estimate and pays it in one operation without duplicate payments or partial saves', () => {
    const data = { ...base, transactions: [tx('2026-12-04', 10000)] };
    const projection = buildRepaymentOverview(data, today).cards[0].projectedStatement!;
    const payment = { balanceCents: 10101, amountCents: 10101, paidDate: today, dueDate: '2026-12-28' };
    expect(() => quickRepayStatement(data, card.id, projection, { ...payment, paidDate: 'invalid' })).toThrow(/日期/);
    const paid = quickRepayStatement(data, card.id, projection, payment);
    expect(data.statements).toHaveLength(0);
    expect(paid.statements).toMatchObject([{ statementPeriod: '2026-12', dueDate: payment.dueDate, statementBalanceCents: 10101 }]);
    expect(paid.repayments).toMatchObject([{ statementId: paid.statements[0].id, amountCents: 10101, paidDate: today }]);
    expect(buildRepaymentOverview(paid, today)).toMatchObject({ totalDueCents: 0, projectedCount: 0, cards: [{ statusLabel: '已还清 ✓' }] });
    expect(() => quickRepayStatement(paid, card.id, projection, payment)).toThrow(/已建档/);
  });

  it('records a partial payment without correcting a formal bill, including a bank snapshot', () => {
    for (const statement of [bill, { ...bill, balanceAsOf: '2026-12-19', remainingAmountAsOfCents: 12500 }]) {
      const data = { ...base, statements: [statement] };
      const row = buildRepaymentOverview(data, today).cards[0].openStatements[0];
      const payment = { amountCents: 5000, paidDate: today };
      const partial = quickRepayStatement(data, card.id, row, payment);
      expect(partial.statements).toEqual([statement]);
      expect(partial.statements[0].statementBalanceCents).toBe(12500);
      const current = buildRepaymentOverview(partial, today).cards[0].openStatements[0];
      expect(current).toMatchObject({ remainingCents: 7500, paymentStatus: 'partial' });
      expect(() => quickRepayStatement(partial, card.id, row, payment)).toThrow(/已变化/);
      expect(() => quickRepayStatement(partial, card.id, current, { ...payment, amountCents: 7501 })).toThrow(/超过/);
      const paid = quickRepayStatement(partial, card.id, current, { ...payment, amountCents: 7500 });
      expect(paid.repayments.map(p => p.amountCents)).toEqual([5000, 7500]);
      expect(buildRepaymentOverview(paid, today).totalDueCents).toBe(0);
    }
  });

  it('uses the estimated balance, not the payment amount, when documenting a partial repayment', () => {
    const data = { ...base, transactions: [tx('2026-12-04', 12500)] };
    const projection = buildRepaymentOverview(data, today).cards[0].projectedStatement!;
    const partial = quickRepayStatement(data, card.id, projection, { amountCents: 5000, paidDate: today });
    expect(partial.statements[0].statementBalanceCents).toBe(12500);
    expect(buildRepaymentOverview(partial, today)).toMatchObject({ knownRemainingCents: 7500, projectedCount: 0 });
  });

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
