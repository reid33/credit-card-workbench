import { addTransfer, checkCents, validDate, validateBankDocuments, validatePayment, type PaymentOptions } from './accounts';
import { calculateStatementPaymentStatus, calculateStatementRemaining, daysUntil, withRepaymentsAsOf } from './calculations';
import { withJournal } from './journal';
import { parseMoneyToCents, sumCents } from './money';
import type { Card, LedgerData, RepaymentRecord, Statement, StatementPaymentStatus, Transaction } from './types';

export interface ProjectedStatement {
  period: string;
  startDate: string;
  endDate: string;
  originalDueCents: number;
  deductedRepaymentCents: number;
  remainingCents: number;
  /** Compatibility alias for remainingCents, never the original bank total. */
  balanceCents: number;
  dueDate: string;
  transactionCount: number;
}

export interface StatementOverview {
  statement: Statement;
  payments: RepaymentRecord[];
  originalDueCents: number;
  deductedRepaymentCents: number;
  remainingCents: number;
  paidCents: number;
  paymentStatus: StatementPaymentStatus;
  daysLeft: number;
}

export interface RepaymentCard {
  card: Card;
  openStatements: StatementOverview[];
  settledStatements: StatementOverview[];
  knownRemainingCents: number;
  formalNearestDueDate?: string;
  formalDaysLeft: number | null;
  projectedStatement?: ProjectedStatement;
  projectedDaysLeft: number | null;
  /** Chronological next bill only. Its countdown must not be paired with the card total. */
  nextBill?: StatementOverview | ProjectedStatement;
  totalDueCents: number;
  unbilledSpendCents: number;
  nearestDueDate?: string;
  daysLeft: number | null;
  urgency: 'critical' | 'soon' | 'watch' | 'safe' | 'unset';
  statusLabel: string;
}

function shiftDate(date: string, days: number) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function monthDay(period: string, day: number, offset = 0) {
  const date = new Date(`${period}-01`);
  date.setUTCMonth(date.getUTCMonth() + offset + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return date.toISOString().slice(0, 10);
}

const validDay = (day?: number): day is number => day !== undefined && Number.isInteger(day) && day >= 1 && day <= 31;

// The closing day belongs to the bill. Clamp each month independently (including February).
// Without a billing day, only a completed calendar month can be projected.
export function statementCycle(card: Card, period: string) {
  const day = validDay(card.billingDay) ? card.billingDay : 31;
  const endDate = monthDay(period, day);
  const startDate = shiftDate(monthDay(period, day, -1), 1);
  return { period, startDate, endDate };
}

function projectedDueDate(card: Card, endDate: string) {
  if (!validDay(card.dueDay)) return shiftDate(endDate, 20);
  const period = endDate.slice(0, 7);
  const due = monthDay(period, card.dueDay);
  return due > endDate ? due : monthDay(period, card.dueDay, 1);
}

function spendChange(tx: Transaction) {
  if (tx.type === 'expense' || tx.type === 'utility_payment') return tx.amountCents;
  return tx.type === 'refund' ? -tx.amountCents : 0;
}

export function statementTransactions(transactions: Transaction[], card: Card, period: string, projectedAsOf?: string) {
  const { startDate, endDate } = statementCycle(card, period);
  return transactions.filter(tx => {
    if (tx.cardId !== card.id) return false;
    // In-cycle repayments generally settle the previous bill. Only payments after this
    // close can reduce its estimate. Formal reconciliation shows the original cycle lines.
    if (tx.type === 'repayment' && projectedAsOf) return tx.transactionDate > endDate && tx.transactionDate <= projectedAsOf;
    return tx.transactionDate >= startDate && tx.transactionDate <= endDate && (spendChange(tx) !== 0 || tx.type === 'repayment');
  });
}

function isDocumented(statement: Statement) {
  return statement.coverageStatus !== 'missing' || statement.statementBalanceCents > 0 || statement.remainingAmountAsOfCents !== undefined;
}

export function latestClosedCycle(card: Card, today: string) {
  const current = statementCycle(card, today.slice(0, 7));
  return today >= current.endDate ? current : statementCycle(card, shiftDate(current.startDate, -1).slice(0, 7));
}

function projectCycle(card: Card, today: string, transactions: Transaction[], statements: StatementOverview[]) {
  const cycle = latestClosedCycle(card, today);
  const unbilledSpendCents = Math.max(0, sumCents(transactions
    .filter(tx => tx.transactionDate > cycle.endDate && tx.transactionDate <= today).map(spendChange)));

  // A paid bill still occupies its period. An empty 'missing' placeholder can be filled in place.
  const documented = statements.some(({ statement }) => statement.statementPeriod === cycle.period && isDocumented(statement));
  let projectedStatement: ProjectedStatement | undefined;
  if (!documented) {
    const matches = statementTransactions(transactions, card, cycle.period, today);
    const originalDueCents = Math.max(0, sumCents(matches.map(spendChange)));
    const deductedRepaymentCents = sumCents(matches.filter(tx => tx.type === 'repayment').map(tx => tx.amountCents));
    const remainingCents = Math.max(0, originalDueCents - deductedRepaymentCents);
    if (remainingCents > 0) {
      projectedStatement = { ...cycle, originalDueCents, deductedRepaymentCents, remainingCents, balanceCents: remainingCents,
        dueDate: projectedDueDate(card, cycle.endDate), transactionCount: matches.length };
    }
  }
  return { projectedStatement, unbilledSpendCents };
}

function groupBy<T>(rows: T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

export function repaymentCountdown(daysLeft: number | null, projected = false, paid = false): Pick<RepaymentCard, 'urgency' | 'statusLabel'> {
  if (daysLeft === null) return paid ? { urgency: 'safe', statusLabel: '已还清 ✓' } : { urgency: 'unset', statusLabel: '无欠款' };
  const urgency = daysLeft <= 3 ? 'critical' : daysLeft <= 7 ? 'soon' : daysLeft <= 15 ? 'watch' : 'safe';
  const statusLabel = daysLeft < 0 ? `${projected ? '预计' : ''}已逾期 ${-daysLeft} 天`
    : daysLeft === 0 ? '今日到期' : `还剩 ${daysLeft} 天`;
  return { urgency, statusLabel };
}

function priority({ daysLeft, urgency }: RepaymentCard) {
  if (daysLeft === null) return urgency === 'safe' ? 6 : 7;
  if (daysLeft < 0) return 0;
  if (daysLeft === 0) return 1;
  return urgency === 'critical' ? 2 : urgency === 'soon' ? 3 : urgency === 'watch' ? 4 : 5;
}

function compareCards(a: RepaymentCard, b: RepaymentCard) {
  const band = priority(a) - priority(b);
  if (band || a.daysLeft === null || b.daysLeft === null) return band;
  const days = a.daysLeft - b.daysLeft;
  // An older delinquency always comes first, even when it is an estimate.
  if (a.daysLeft < 0 && days) return days;
  return Number(a.nextBill === a.projectedStatement) - Number(b.nextBill === b.projectedStatement) || days;
}

export function buildRepaymentOverview(data: LedgerData, today: string) {
  if (!validDate(today)) throw new Error('请检查还款概览日期');
  const occurred = withRepaymentsAsOf(data, today).repayments;
  const paymentsByStatement = groupBy(occurred, row => row.statementId);
  const statements = data.statements.map(statement => {
    const payments = paymentsByStatement.get(statement.id) ?? [];
    const remainingCents = calculateStatementRemaining(statement, payments);
    return {
      statement, payments, remainingCents, originalDueCents: statement.statementBalanceCents,
      deductedRepaymentCents: statement.deductedRepaymentCents ?? 0,
      paidCents: Math.max(0, statement.statementBalanceCents - remainingCents),
      paymentStatus: calculateStatementPaymentStatus(statement, payments),
      daysLeft: daysUntil(today, statement.dueDate),
    };
  });
  const statementsByCard = groupBy(statements, row => row.statement.cardId);
  const transactionsByCard = groupBy(data.transactions, tx => tx.cardId);
  const cards: RepaymentCard[] = [];
  for (const card of data.cards) {
    const rows = statementsByCard.get(card.id) ?? [];
    const openStatements = rows.filter(row => row.remainingCents > 0).sort((a, b) => a.daysLeft - b.daysLeft);
    const settledStatements = rows.filter(row => !row.remainingCents)
      .sort((a, b) => b.statement.statementPeriod.localeCompare(a.statement.statementPeriod));
    const active = card.status === 'active';
    // Keep the confirmation action reachable after paying off an archived card.
    if (!active && !openStatements.length && !rows.some(row => row.payments.some(p => p.evidenceType === 'user_declared'))) continue;
    const { projectedStatement, unbilledSpendCents } = active
      ? projectCycle(card, today, transactionsByCard.get(card.id) ?? [], rows)
      : { projectedStatement: undefined, unbilledSpendCents: 0 };
    const knownRemainingCents = sumCents(openStatements.map(row => row.remainingCents));
    const totalDueCents = knownRemainingCents + (projectedStatement?.balanceCents ?? 0);
    const first = openStatements[0];
    const projectedFirst = !!projectedStatement && (!first || projectedStatement.dueDate < first.statement.dueDate);
    const nextBill = projectedFirst ? projectedStatement : first;
    const nearestDueDate = projectedFirst ? projectedStatement.dueDate : first?.statement.dueDate;
    const daysLeft = nearestDueDate ? daysUntil(today, nearestDueDate) : null;
    const paid = settledStatements[0]?.paymentStatus === 'user_marked_paid' || settledStatements[0]?.paymentStatus === 'bank_confirmed_paid';
    cards.push({ card, openStatements, settledStatements, knownRemainingCents, projectedStatement, unbilledSpendCents,
      formalNearestDueDate: first?.statement.dueDate, formalDaysLeft: first?.daysLeft ?? null,
      projectedDaysLeft: projectedStatement ? daysUntil(today, projectedStatement.dueDate) : null,
      nextBill, totalDueCents, nearestDueDate, daysLeft, ...repaymentCountdown(daysLeft, projectedFirst, paid) });
  }
  cards.sort(compareCards);

  // Sum the entire statement register, just like the liabilities in assets.ts.
  const knownRemainingCents = sumCents(statements.map(row => row.remainingCents));
  const projectedRemainingCents = sumCents(cards.map(row => row.projectedStatement?.balanceCents ?? 0));
  return {
    cards, knownRemainingCents, projectedRemainingCents,
    totalDueCents: knownRemainingCents + projectedRemainingCents,
    unbilledSpendCents: sumCents(cards.map(row => row.unbilledSpendCents)),
    declaredPaidCents: sumCents(occurred.filter(p => p.evidenceType === 'user_declared').map(p => p.amountCents)),
    confirmedPaidCents: sumCents(occurred.filter(p => p.evidenceType === 'bank_confirmed').map(p => p.amountCents)),
    projectedCount: cards.filter(row => row.projectedStatement).length,
    urgentCount: cards.filter(row => row.urgency === 'critical' || row.urgency === 'soon').length,
  };
}

interface BankSnapshot {
  remainingAmountAsOfCents?: number;
  balanceAsOf?: string;
}

interface ConfirmStatementInput extends BankSnapshot {
  newStatementId?: string;
  cardId: string;
  period: string;
  balanceCents: number;
  originalDueCents?: number;
  deductedRepaymentCents?: number;
  importBatchId?: string;
  /** Business date for a summary imported directly, without a projection object. */
  today?: string;
  dueDate?: string;
  minimumPaymentCents?: number;
  note?: string;
}

/** Mail and PDF parsers report the bank's total in yuan, independently of detail rows. */
export function parseStatementSummary({ billingMonth, statementTotal, dueDate }: {
  billingMonth: string; statementTotal?: number | null; dueDate?: string;
}) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(billingMonth) || statementTotal == null || !Number.isFinite(statementTotal)) return;
  const balanceCents = parseMoneyToCents(statementTotal);
  if (balanceCents <= 0) return;
  return { period: billingMonth, balanceCents,
    dueDate: dueDate && validDate(dueDate) && dueDate.slice(0, 7) >= billingMonth ? dueDate : undefined };
}

export function confirmProjectedStatement(data: LedgerData, input: ConfirmStatementInput): LedgerData {
  const { cardId, period, remainingAmountAsOfCents, balanceAsOf } = input;
  // A spread projection carries both the original and the net. Bank summaries supply only the original.
  const balanceCents = input.originalDueCents ?? input.balanceCents;
  const card = data.cards.find(row => row.id === cardId);
  if (!card || card.status !== 'active') throw new Error('请选择有效的活跃信用卡');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error('账期须为有效的年和月');
  const existing = data.statements.find(row => row.cardId === cardId && row.statementPeriod === period);
  if (!existing && input.newStatementId !== undefined && (!input.newStatementId || data.statements.some(row => row.id === input.newStatementId))) {
    throw new Error('账单编号无效或重复');
  }
  const dueDate = input.dueDate ?? (existing && isDocumented(existing) ? existing.dueDate : projectedDueDate(card, statementCycle(card, period).endDate));
  if (!validDate(dueDate) || dueDate.slice(0, 7) < period) throw new Error('到期日无效或早于账期');
  const minimumPaymentCents = input.minimumPaymentCents ?? existing?.minimumPaymentCents ?? 0;
  if (checkCents(balanceCents) < 0 || checkCents(minimumPaymentCents) < 0 || minimumPaymentCents > balanceCents) {
    throw new Error('请核对本期应还和最低还款额');
  }
  // Manual summaries and file imports can bypass the projection form. Carry only the
  // current closed cycle's estimate, never apply today's imports to an older summary.
  let deducted = input.deductedRepaymentCents ?? existing?.deductedRepaymentCents;
  if (input.today !== undefined) {
    if (!validDate(input.today) || (balanceAsOf && balanceAsOf > input.today)) throw new Error('请核对建档或快照日期');
    if (deducted === undefined && (!existing || !isDocumented(existing)) && latestClosedCycle(card, input.today).period === period) {
      const rows = data.transactions.filter(row => row.cardId === cardId);
      deducted = projectCycle(card, input.today, rows, []).projectedStatement?.deductedRepaymentCents;
    }
  }
  if (deducted !== undefined && (checkCents(deducted) < 0 || deducted > balanceCents)) throw new Error('请核对导入还款抵扣金额');
  if ((remainingAmountAsOfCents !== undefined) !== (balanceAsOf !== undefined) || (balanceAsOf !== undefined && !validDate(balanceAsOf))) {
    throw new Error('请同时填写银行快照剩余应还和快照日期');
  }
  const snapshot = remainingAmountAsOfCents ?? existing?.remainingAmountAsOfCents;
  if (snapshot !== undefined && (checkCents(snapshot) < 0 || snapshot > balanceCents)) throw new Error('银行快照剩余应还须介于零和本期应还之间');
  const statement: Statement = {
    ...existing, id: existing?.id ?? input.newStatementId ?? `statement-${crypto.randomUUID()}`, cardId, statementPeriod: period,
    statementBalanceCents: balanceCents, minimumPaymentCents, dueDate,
    ...(deducted !== undefined && { deductedRepaymentCents: deducted }),
    ...(balanceAsOf && { remainingAmountAsOfCents, balanceAsOf }),
    ...(input.importBatchId && { importBatchId: input.importBatchId }),
    coverageStatus: existing && existing.coverageStatus !== 'missing' ? existing.coverageStatus : 'summary_only',
    sourceNote: input.note?.trim() || existing?.sourceNote,
  };
  return { ...data, statements: existing ? data.statements.map(row => row === existing ? statement : row) : [...data.statements, statement] };
}

export function recordStatementPayment(data: LedgerData, statementId: string, paidDate: string, options: PaymentOptions): LedgerData {
  const { statement, amountCents } = validatePayment(data, statementId, paidDate, options);
  const note = options.note?.trim() ?? '';
  if (options.bankAccountId !== undefined) {
    return addTransfer(data, { id: crypto.randomUUID(), date: paidDate, fromAccountId: options.bankAccountId,
      toAccountId: statement.cardId, kind: 'card_repayment', linkedStatementId: statementId, amountCents, note }, options.today);
  }
  const payment: RepaymentRecord = { paymentId: `payment-${crypto.randomUUID()}`, cardId: statement.cardId,
    statementId, paidDate, amountCents, evidenceType: 'user_declared', note };
  const next = { ...data, repayments: [...data.repayments, payment] };
  validateBankDocuments(next);
  return withJournal(next);
}

export function markStatementPaid(data: LedgerData, statementId: string, paidDate: string, bankAccountId?: string): LedgerData {
  return recordStatementPayment(data, statementId, paidDate, { bankAccountId, note: '标记已还清' });
}

export interface QuickPaymentInput extends PaymentOptions, BankSnapshot {
  amountCents: number;
  paidDate: string;
  balanceCents?: number;
  dueDate?: string;
}

export function originalStatementBalance(bill: ProjectedStatement, balanceCents = bill.originalDueCents) {
  if (bill.deductedRepaymentCents && balanceCents === bill.remainingCents) {
    throw new Error('请填写银行原始账单应还金额，当前剩余余额请填入快照');
  }
  return balanceCents;
}

// A corrected bank total is only accepted when documenting an estimate for the first time.
// The candidate ledger stays local to the preview/commit operation; never persist it separately.
export function prepareQuickRepayment(data: LedgerData, cardId: string, bill: StatementOverview | ProjectedStatement,
  input: QuickPaymentInput, newStatementId?: string) {
  checkCents(input.amountCents, true);
  if ('statement' in bill) {
    if (input.balanceCents !== undefined || input.dueDate !== undefined || input.balanceAsOf !== undefined
      || input.remainingAmountAsOfCents !== undefined) throw new Error('登记还款不能修正正式账单');
    const current = data.statements.find(row => row.id === bill.statement.id && row.cardId === cardId);
    if (!current || calculateStatementRemaining(current, data.repayments) !== bill.remainingCents) {
      throw new Error('账单余额已变化，请重新核对');
    }
    return { ledger: data, ...validatePayment(data, current.id, input.paidDate, input) };
  }
  const matches = (row: Statement) => row.cardId === cardId && row.statementPeriod === bill.period;
  const existing = data.statements.filter(matches);
  if (existing.length > 1 || existing.some(isDocumented)) throw new Error('该账期已建档，请核对正式账单');
  const ledger = confirmProjectedStatement(data, { cardId, period: bill.period, newStatementId, balanceCents: originalStatementBalance(bill, input.balanceCents),
    deductedRepaymentCents: bill.deductedRepaymentCents, remainingAmountAsOfCents: input.remainingAmountAsOfCents, balanceAsOf: input.balanceAsOf,
    dueDate: input.dueDate ?? bill.dueDate, note: '按账单周期与流水核对建档' });
  return { ledger, ...validatePayment(ledger, ledger.statements.find(matches)!.id, input.paidDate, input) };
}

export function quickRepayStatement(data: LedgerData, cardId: string, bill: StatementOverview | ProjectedStatement,
  input: QuickPaymentInput): LedgerData {
  const { ledger, statement } = prepareQuickRepayment(data, cardId, bill, input);
  return recordStatementPayment(ledger, statement.id, input.paidDate, input);
}
