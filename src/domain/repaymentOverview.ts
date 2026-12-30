import { addTransfer, checkCents, validDate, validateBankDocuments } from './accounts';
import { calculateStatementPaymentStatus, calculateStatementRemaining, daysUntil } from './calculations';
import { withJournal } from './journal';
import { sumCents } from './money';
import type { Card, LedgerData, RepaymentRecord, Statement, StatementPaymentStatus, Transaction } from './types';

export interface ProjectedStatement {
  period: string;
  startDate: string;
  endDate: string;
  balanceCents: number;
  dueDate: string;
  transactionCount: number;
}

export interface StatementOverview {
  statement: Statement;
  payments: RepaymentRecord[];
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
  projectedStatement?: ProjectedStatement;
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

function projectCycle(card: Card, today: string, transactions: Transaction[], statements: StatementOverview[]) {
  const current = statementCycle(card, today.slice(0, 7));
  const cycle = today >= current.endDate ? current : statementCycle(card, shiftDate(current.startDate, -1).slice(0, 7));
  const unbilledSpendCents = Math.max(0, sumCents(transactions
    .filter(tx => tx.transactionDate > cycle.endDate && tx.transactionDate <= today).map(spendChange)));

  // A paid bill still occupies its period. An empty 'missing' placeholder can be filled in place.
  const documented = statements.some(({ statement }) => statement.statementPeriod === cycle.period
    && (statement.coverageStatus !== 'missing' || statement.statementBalanceCents > 0 || statement.remainingAmountAsOfCents !== undefined));
  let projectedStatement: ProjectedStatement | undefined;
  if (!documented) {
    const matches = statementTransactions(transactions, card, cycle.period, today);
    // Imported repayment lines affect the estimate only. RepaymentRecords belong to specific formal bills.
    const balanceCents = Math.max(0, sumCents(matches.map(tx => tx.type === 'repayment' ? -tx.amountCents : spendChange(tx))));
    if (balanceCents > 0) {
      projectedStatement = { ...cycle, balanceCents, dueDate: projectedDueDate(card, cycle.endDate), transactionCount: matches.length };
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

function priority(row: RepaymentCard) {
  if (row.knownRemainingCents > 0 && row.daysLeft !== null) {
    if (row.daysLeft < 0) return 0;
    if (row.daysLeft <= 5) return 1;
    if (row.daysLeft <= 10) return 2;
  }
  return row.projectedStatement ? 3 : row.knownRemainingCents > 0 ? 4 : 5;
}

export function buildRepaymentOverview(data: LedgerData, today: string) {
  if (!validDate(today)) throw new Error('请检查还款概览日期');
  const paymentsByStatement = groupBy(data.repayments, row => row.statementId);
  const statements = data.statements.map(statement => {
    const payments = paymentsByStatement.get(statement.id) ?? [];
    const remainingCents = calculateStatementRemaining(statement, payments);
    return {
      statement, payments, remainingCents,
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
    const nearestDueDate = openStatements[0]?.statement.dueDate ?? projectedStatement?.dueDate;
    const daysLeft = nearestDueDate ? daysUntil(today, nearestDueDate) : null;
    const paid = settledStatements[0]?.paymentStatus === 'user_marked_paid' || settledStatements[0]?.paymentStatus === 'bank_confirmed_paid';
    let urgency: RepaymentCard['urgency'] = 'unset';
    let statusLabel = '无欠款';
    if (knownRemainingCents > 0 && daysLeft !== null) {
      urgency = daysLeft <= 0 ? 'critical' : daysLeft <= 5 ? 'soon' : daysLeft <= 10 ? 'watch' : 'safe';
      statusLabel = daysLeft < 0 ? `已逾期 ${-daysLeft} 天` : daysLeft === 0 ? '今日到期' : '待还';
    } else if (projectedStatement) {
      urgency = 'watch';
      statusLabel = '预估待核对';
    } else if (paid) {
      urgency = 'safe';
      statusLabel = '已还清 ✓';
    }
    cards.push({ card, openStatements, settledStatements, knownRemainingCents, projectedStatement, unbilledSpendCents,
      nearestDueDate, daysLeft, urgency, statusLabel });
  }
  cards.sort((a, b) => priority(a) - priority(b) || (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity));

  return {
    cards,
    // Deliberately sum the entire statement register, just like the liabilities in assets.ts.
    knownRemainingCents: sumCents(statements.map(row => row.remainingCents)),
    projectedRemainingCents: sumCents(cards.map(row => row.projectedStatement?.balanceCents ?? 0)),
    unbilledSpendCents: sumCents(cards.map(row => row.unbilledSpendCents)),
    declaredPaidCents: sumCents(data.repayments.filter(p => p.evidenceType === 'user_declared').map(p => p.amountCents)),
    confirmedPaidCents: sumCents(data.repayments.filter(p => p.evidenceType === 'bank_confirmed').map(p => p.amountCents)),
    projectedCount: cards.filter(row => row.projectedStatement).length,
    urgentCount: cards.filter(row => row.urgency === 'critical' || row.urgency === 'soon').length,
  };
}

interface ConfirmStatementInput {
  cardId: string;
  period: string;
  balanceCents: number;
  dueDate: string;
  minimumPaymentCents?: number;
  note?: string;
}

export function confirmProjectedStatement(data: LedgerData, input: ConfirmStatementInput): LedgerData {
  const { cardId, period, balanceCents, dueDate } = input;
  const card = data.cards.find(row => row.id === cardId);
  if (!card || card.status !== 'active') throw new Error('请选择有效的活跃信用卡');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error('账期须为有效的年和月');
  if (!validDate(dueDate) || dueDate.slice(0, 7) < period) throw new Error('到期日无效或早于账期');
  const existing = data.statements.find(row => row.cardId === cardId && row.statementPeriod === period);
  const minimumPaymentCents = input.minimumPaymentCents ?? existing?.minimumPaymentCents ?? 0;
  if (checkCents(balanceCents) < 0 || checkCents(minimumPaymentCents) < 0 || minimumPaymentCents > balanceCents) {
    throw new Error('请核对本期应还和最低还款额');
  }
  if (existing && (existing.remainingAmountAsOfCents ?? 0) > balanceCents) throw new Error('本期应还不能小于已有银行余额快照');
  const statement: Statement = {
    ...existing, id: existing?.id ?? `statement-${crypto.randomUUID()}`, cardId, statementPeriod: period,
    statementBalanceCents: balanceCents, minimumPaymentCents, dueDate,
    coverageStatus: existing && existing.coverageStatus !== 'missing' ? existing.coverageStatus : 'summary_only',
    sourceNote: input.note?.trim() || existing?.sourceNote,
  };
  return { ...data, statements: existing ? data.statements.map(row => row === existing ? statement : row) : [...data.statements, statement] };
}

export function recordStatementPayment(data: LedgerData, statementId: string, paidDate: string,
  options: { amountCents?: number; bankAccountId?: string; note?: string }): LedgerData {
  const statement = data.statements.find(row => row.id === statementId);
  if (!statement || !data.cards.some(card => card.id === statement.cardId)) throw new Error('找不到对应的信用卡账单');
  const remaining = calculateStatementRemaining(statement, data.repayments);
  if (!remaining) throw new Error('该账单已还清，无需重复登记');
  if (!validDate(paidDate)) throw new Error('请填写有效的还款日期');
  if (statement.remainingAmountAsOfCents !== undefined && statement.balanceAsOf && paidDate <= statement.balanceAsOf) {
    throw new Error('还款日期须晚于账单余额快照，避免重复扣减');
  }
  const amountCents = checkCents(options.amountCents ?? remaining, true);
  if (amountCents > remaining) throw new Error('还款金额超过当前待还');
  const note = options.note?.trim() ?? '';
  if (options.bankAccountId !== undefined) {
    return addTransfer(data, { id: crypto.randomUUID(), date: paidDate, fromAccountId: options.bankAccountId,
      toAccountId: statement.cardId, kind: 'card_repayment', linkedStatementId: statementId, amountCents, note });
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
