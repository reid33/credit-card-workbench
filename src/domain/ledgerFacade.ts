import { familyCashFlow, validDate } from './accounts';
import { analyzeAssets } from './assets';
import { daysUntil, withRepaymentsAsOf } from './calculations';
import { analyzeDataQuality, diagnoseAbnormalFees, feeState, groupFees } from './dataQuality';
import { formatCents, sumCents } from './money';
import {
  buildRepaymentOverview, latestClosedCycle, prepareQuickRepayment, recordStatementPayment, repaymentCountdown, statementCycle,
  type ProjectedStatement, type QuickPaymentInput, type StatementOverview,
} from './repaymentOverview';
import { annualFeeOverview, supportingTasks, waiverReminders, type FinancialTask, type SupportingTask } from './tasks';
import type { Card, LedgerData, Transaction } from './types';

// A local edit (updatedAt) is not evidence of a bank sync. Allow one billing cycle
// plus a few days for delivery, and check each active card independently.
function ledgerCoverage(data: LedgerData, today: string) {
  const latestByCard = new Map<string, string>();
  const noteDate = (id: string, date: string) => {
    if (validDate(date) && date <= today && date > (latestByCard.get(id) ?? '')) latestByCard.set(id, date);
  };
  for (const row of data.transactions) if (row.type !== 'excluded') noteDate(row.cardId, row.transactionDate);
  const cards = new Map(data.cards.map(card => [card.id, card]));
  const active = data.cards.filter(card => card.status === 'active');
  const expected = new Map(active.map(card => [card.id, latestClosedCycle(card, today).period]));
  let missingCount = 0;
  for (const row of data.statements) {
    const card = cards.get(row.cardId);
    if (!card || row.coverageStatus === 'missing' || !validDate(row.dueDate)) { missingCount++; continue; }
    if (row.statementPeriod === expected.get(card.id)) expected.delete(card.id);
    if (row.balanceAsOf) noteDate(card.id, row.balanceAsOf);
    if (validDate(`${row.statementPeriod}-01`)) noteDate(card.id, statementCycle(card, row.statementPeriod).endDate);
  }
  const uncoveredCardIds = [...expected.keys()];
  const staleCardIds = active.filter(card => {
    const date = latestByCard.get(card.id);
    return date && daysUntil(date, today) > 35;
  }).map(card => card.id);
  const latestDate = [...latestByCard.values()].sort().pop();
  const empty = !data.cards.length && !data.statements.length && !data.transactions.length && !data.bankAccounts?.length
    && !data.assets?.length && !data.incomeRecords?.length && !data.workEntries?.length;
  const stale = staleCardIds.length > 0 || (!!latestDate && daysUntil(latestDate, today) > 35);
  const incomplete = !empty && (!latestDate || !!missingCount || !!uncoveredCardIds.length);
  return { empty, stale, incomplete, latestDate, staleCardIds, uncoveredCardIds, missingCount };
}

/** Local projection. Only the allow-listed, anonymized fields in aiBrief may leave the device. */
export function getFinancialFacts(data: LedgerData, today: string) {
  data = withRepaymentsAsOf(data, today);
  const repayment = buildRepaymentOverview(data, today);
  const month = today.slice(0, 7);
  const annualFees = annualFeeOverview(data.cards, today);
  const feeRows = data.transactions.filter(row => ['annual_fee', 'interest', 'late_fee', 'installment_fee'].includes(row.type)
    && validDate(row.transactionDate) && row.transactionDate <= today && row.amountCents > 0);
  const diagnosed = diagnoseAbnormalFees(data, today);
  const byId = new Map(feeRows.map(row => [row.id, row]));
  // The risk total also includes late fees. Keep the interest-only subtotal explicit.
  const fees = { ...diagnosed, recurringInterestRisks: diagnosed.recurringInterestRisks.map(risk => {
    const rows = risk.transactionIds.map(id => byId.get(id)!);
    return { ...risk, interestCents: sumCents(rows.filter(row => row.type === 'interest').map(row => row.amountCents)),
      status: pendingStatus(rows) };
  }) };
  const dataQuality = analyzeDataQuality(data, today);
  return {
    asOf: today, assets: analyzeAssets(data, month), cashFlow: familyCashFlow(data, month), repayment,
    annualFees, waiverReminders: waiverReminders(annualFees, today), feeRows, feeGroups: groupFees(feeRows), fees, dataQuality, coverage: ledgerCoverage(data, today),
  };
}

export type FinancialFacts = ReturnType<typeof getFinancialFacts>;

type BillDecision = FinancialTask & {
  cardId: string; card: Card; dueDate: string; daysLeft: number; amountCents: number;
} & ({ kind: 'formal'; statementId: string; bill: StatementOverview } | { kind: 'projected'; bill: ProjectedStatement });

export type Decision = BillDecision | SupportingTask
  | (FinancialTask & { kind: 'quality' })
  | (FinancialTask & { kind: 'interest' | 'annual_fee'; cardId: string; transactionIds: string[] });

type EmptyFocus = Omit<FinancialTask, 'kind' | 'priority' | 'status'> & { kind: 'empty' | 'coverage' | 'stable' };
export type TodayItem = Decision | EmptyFocus;

const cardName = (card: Card) => `${card.bankName} ${card.cardName} · ${card.last4}`;
const byDeadline = (a: BillDecision, b: BillDecision) => a.daysLeft - b.daysLeft || a.id.localeCompare(b.id);

function billDecisions({ repayment }: FinancialFacts) {
  const formal = new Map<string, BillDecision>();
  const projected = new Map<string, BillDecision>();
  for (const { card, openStatements, projectedStatement: estimate, projectedDaysLeft } of repayment.cards) {
    const cardId = card.id;
    for (const bill of openStatements) {
      const { statement, daysLeft, remainingCents, paidCents } = bill;
      if (daysLeft > 7 || !validDate(statement.dueDate)) continue;
      const statementId = statement.id;
      const source = statement.balanceAsOf ? `按 ${statement.balanceAsOf} 银行余额快照及后续还款计算`
        : paidCents ? `已扣除还款 ${formatCents(paidCents)}` : '按银行账单应还金额计算';
      formal.set(statementId, {
        id: `due:${statementId}`, kind: 'formal', cardId, card, statementId, bill, daysLeft,
        priority: daysLeft < 0 ? 'P0' : 'P1', status: 'open', cardIds: [cardId],
        dueDate: statement.dueDate, amountCents: remainingCents,
        title: `${cardName(card)} · ${repaymentCountdown(daysLeft).statusLabel}，待还 ${formatCents(remainingCents)}`,
        reason: `${statement.statementPeriod} 正式账单 · ${statement.dueDate} 到期 · ${source}`,
        targetRoute: `/cards?tab=statements&month=${statement.statementPeriod}&statement=${encodeURIComponent(statementId)}`,
      });
    }
    if (!estimate || projectedDaysLeft === null || projectedDaysLeft > 7) continue;
    projected.set(cardId, {
      id: `projected:${cardId}:${estimate.period}`, kind: 'projected', cardId, card, bill: estimate,
      priority: 'P1', status: 'open', cardIds: [cardId],
      daysLeft: projectedDaysLeft, dueDate: estimate.dueDate, amountCents: estimate.balanceCents,
      title: `${cardName(card)} · 预估待核对 ${formatCents(estimate.balanceCents)}，${repaymentCountdown(projectedDaysLeft, true).statusLabel}`,
      reason: `${estimate.period} 账期 · 按 ${estimate.transactionCount} 笔流水推算，预计 ${estimate.dueDate} 到期，请先核对银行账单`,
      targetRoute: `/cards?tab=statements&card=${encodeURIComponent(cardId)}&month=${estimate.period}`,
    });
  }
  const bills = [...formal.values()].sort(byDeadline);
  const overdue = bills.filter(bill => bill.daysLeft < 0);
  const estimates = [...projected.values()].sort(byDeadline);
  const overdueEstimates = estimates.filter(bill => bill.daysLeft < 0);
  return {
    items: [...bills, ...estimates],
    overdue: {
      cardCount: new Set(overdue.map(item => item.cardId)).size, statementCount: overdue.length,
      totalCents: sumCents(overdue.map(item => item.amountCents)), earliestDueDate: overdue[0]?.dueDate,
    },
    projectedOverdue: {
      cardCount: overdueEstimates.length, totalCents: sumCents(overdueEstimates.map(item => item.amountCents)),
      earliestDueDate: overdueEstimates[0]?.dueDate,
    },
  };
}

function pendingStatus(rows: Pick<Transaction, 'feeStatus'>[]): FinancialTask['status'] {
  return rows.some(row => feeState(row.feeStatus) === 'investigating') ? 'investigating' : 'open';
}

function feeDecisions({ annualFees, fees }: FinancialFacts): Decision[] {
  const names = new Map(annualFees.rows.map(({ card }) => [card.id, cardName(card)]));
  const items: Decision[] = [];
  for (const risk of fees.recurringInterestRisks) {
    const { cardId, transactionIds, amountCents } = risk;
    items.push({ id: `interest:${cardId}`, kind: 'interest', cardId, transactionIds, amountCents,
      priority: 'P1', status: risk.status, cardIds: [cardId],
      title: `${names.get(cardId) ?? '信用卡'} · 近 12 个月扣息 ${risk.interestCount} 次`,
      reason: risk.diagnosis, targetRoute: `/ledger?transaction=${encodeURIComponent(transactionIds[0])}` });
  }
  const annual = new Map<string, typeof fees.recoverableAnnualFees>();
  for (const fee of fees.recoverableAnnualFees) {
    const group = annual.get(fee.cardId) ?? [];
    group.push(fee);
    annual.set(fee.cardId, group);
  }
  for (const [cardId, group] of annual) {
    const amountCents = sumCents(group.map(fee => fee.amountCents));
    items.push({ id: `annual_fee:${cardId}`, kind: 'annual_fee', cardId, transactionIds: group.map(fee => fee.transactionId), amountCents,
      priority: 'P1', status: pendingStatus(group), cardIds: [cardId],
      title: `${names.get(cardId) ?? '信用卡'} · ${group.length} 笔大额年费 ${formatCents(amountCents)} 尚未退回`,
      reason: group[0].suggestion, targetRoute: `/ledger?transaction=${encodeURIComponent(group[0].transactionId)}` });
  }
  return items.sort((a, b) => (b.amountCents ?? 0) - (a.amountCents ?? 0) || a.id.localeCompare(b.id));
}

function fallback(coverage: FinancialFacts['coverage']): EmptyFocus {
  if (coverage.empty) return { id: 'empty', kind: 'empty', title: '导入第一份账单',
    reason: '账本还是空的，导入后即可核对待还与扣费。', targetRoute: '/import' };
  if (coverage.stale || coverage.incomplete) return { id: 'coverage', kind: 'coverage',
    title: coverage.stale ? '部分账单数据已过期' : '账单覆盖不完整',
    reason: coverage.stale ? '部分记录已超过 35 天，请更新后再判断还款情况。' : '缺少正式账单，请补充银行摘要或同步最新账单。', targetRoute: '/import' };
  return { id: 'stable', kind: 'stable', title: '未来 7 天已知账单无需处理',
    reason: '暂无临期还款、刷免缺口或高优先级费用提醒。', targetRoute: '/cards?tab=statements' };
}

/** Bills are unique by statement, projections and each kind of card action by card.
 * Do not merge different periods or hide a waiver behind a payment on the same card. */
export function buildTodayBrief(data: LedgerData, today: string) {
  const facts = getFinancialFacts(data, today);
  const { items, overdue, projectedOverdue } = billDecisions(facts);
  const candidates = new Map<string, Decision>(items.map(item => [item.id, item]));
  for (const task of facts.waiverReminders) candidates.set(task.id, task);
  for (const item of feeDecisions(facts)) candidates.set(item.id, item);
  for (const issue of facts.dataQuality) {
    candidates.set(issue.id, { id: issue.id, kind: 'quality', cardId: issue.cardId,
      priority: issue.severity === 'critical' ? 'P1' : issue.severity === 'warn' ? 'P2' : 'P3', status: 'open',
      cardIds: issue.cardId ? [issue.cardId] : [], amountCents: issue.amountCents,
      title: issue.title, reason: `${issue.diagnosis}${issue.suggestion}`,
      targetRoute: issue.code === 'UNNAMED_MERCHANT_SPIKE' ? '/import' : issue.code === 'HIGH_UNCERTAIN_RATIO' ? '/ledger' : '/cards' });
  }
  for (const task of supportingTasks(withRepaymentsAsOf(data, today), today)) candidates.set(task.id, task);
  // Stable sort keeps formal deadlines ahead of estimates and orders P0 before every P1 action.
  const decisions = [...candidates.values()].sort((a, b) => a.priority.localeCompare(b.priority));
  const [primary = fallback(facts.coverage), ...secondary] = decisions;
  return { asOf: today, decisions, primary, secondary, overdue, projectedOverdue, coverage: { ...facts.coverage, stable: primary.kind === 'stable' }, facts };
}

export const getToday = buildTodayBrief;

// Advisor projections use only fixed labels and counts, never free text or navigation targets.
const decisionLabels: Record<Decision['kind'], string> = {
  formal: '正式账单待还', projected: '预估账单待核对', confirm: '还清待确认', missing: '账单缺失', reconcile: '银行对账差额',
  annual_fee: '年费待追回', interest: '连续扣息', waiver: '刷免待核对', quality: '数据质量', points: '积分到期', benefit: '权益到期',
  category: '归类', review: '大额核实', duplicate: '疑似重复', valuation: '持仓估值',
};

export function summarizeDecisions(decisions: Decision[]) {
  const groups: Record<FinancialTask['priority'], Record<string, number>> = { P0: {}, P1: {}, P2: {}, P3: {} };
  for (const { kind, priority } of decisions) {
    const label = decisionLabels[kind];
    groups[priority][label] = (groups[priority][label] ?? 0) + 1;
  }
  return groups;
}

export function generateTasks(data: LedgerData, today: string): FinancialTask[] {
  return getToday(data, today).decisions;
}

export type RepaymentInput = QuickPaymentInput & { today: string; cardId: string } & (
  | { statementId: string; period?: never; balanceCents?: never; dueDate?: never; remainingAmountAsOfCents?: never; balanceAsOf?: never }
  | { statementId?: never; period: string }
);

function prepareRepayment(data: LedgerData, input: RepaymentInput, reservedId?: string) {
  const { cardId, today, statementId, period } = input;
  const row = buildRepaymentOverview(data, today).cards.find(item => item.card.id === cardId);
  if (!row) throw new Error('找不到对应的信用卡');
  const formal = statementId !== undefined;
  if (formal === (period !== undefined)) throw new Error('请选择唯一的正式账单或预估账期');
  const bill = formal ? row.openStatements.find(item => item.statement.id === statementId) : row.projectedStatement;
  if (!bill || ('period' in bill && bill.period !== period)) {
    throw new Error(formal ? '账单不存在、已还清或卡片不匹配' : '预估账期已变化或已建档，请重新核对');
  }
  const { ledger, statement, amountCents, remaining } = prepareQuickRepayment(data, cardId, bill, input, reservedId);
  const preview = {
    input: { ...input }, statementId: statement.id, period: statement.statementPeriod, dueDate: statement.dueDate,
    originalDueCents: statement.statementBalanceCents, deductedRepaymentCents: statement.deductedRepaymentCents ?? 0,
    beforeCents: remaining, amountCents,
    remainingCents: remaining - amountCents, isPartial: amountCents < remaining,
    // Even if a user overrode the estimate, a changed source still requires reconfirmation.
    source: 'period' in bill ? { ...bill } : { balanceAsOf: statement.balanceAsOf, snapshotCents: statement.remainingAmountAsOfCents },
    revision: data.updatedAt,
  };
  return { ledger, preview };
}

export function previewRepayment(data: LedgerData, input: RepaymentInput) {
  return prepareRepayment(data, input).preview;
}

export type RepaymentPreview = ReturnType<typeof previewRepayment>;

export function commitRepayment(data: LedgerData, preview: RepaymentPreview) {
  const { ledger, preview: current } = prepareRepayment(data, preview.input, preview.statementId);
  if (JSON.stringify(current) !== JSON.stringify(preview)) throw new Error('账单或余额已变化，请重新预览');
  const { input, statementId, remainingCents } = current;
  const next = recordStatementPayment(ledger, statementId, input.paidDate, input);
  return { next, statementId, remainingCents };
}
