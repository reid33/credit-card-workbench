import { familyCashFlow, validDate } from './accounts';
import { analyzeAssets } from './assets';
import { daysUntil } from './calculations';
import { analyzeDataQuality, diagnoseAbnormalFees } from './dataQuality';
import { formatCents, sumCents } from './money';
import {
  buildRepaymentOverview, latestClosedCycle, prepareQuickRepayment, recordStatementPayment, repaymentCountdown, statementCycle,
  type ProjectedStatement, type QuickPaymentInput, type StatementOverview,
} from './repaymentOverview';
import { annualFeeOverview, generateTasks } from './tasks';
import type { Card, LedgerData } from './types';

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
  const repayment = buildRepaymentOverview(data, today);
  const month = today.slice(0, 7);
  const annualFees = annualFeeOverview(data.cards, today);
  const waiverReminders = generateTasks(data, today).filter(task => task.id.startsWith('waiver:'));
  const feeRows = data.transactions.filter(row => ['annual_fee', 'interest', 'late_fee', 'installment_fee'].includes(row.type));
  const diagnosed = diagnoseAbnormalFees(data, today);
  const byId = new Map(feeRows.map(row => [row.id, row]));
  // The risk total also includes late fees. Keep the interest-only subtotal explicit.
  const fees = { ...diagnosed, recurringInterestRisks: diagnosed.recurringInterestRisks.map(risk => {
    const rows = risk.transactionIds.map(id => byId.get(id)!);
    return { ...risk, interestCents: sumCents(rows.filter(row => row.type === 'interest').map(row => row.amountCents)),
      resolved: rows.every(row => row.feeStatus === 'resolved') };
  }) };
  const dataQuality = analyzeDataQuality(data, today);
  return {
    asOf: today, assets: analyzeAssets(data, month), cashFlow: familyCashFlow(data, month), repayment,
    annualFees, waiverReminders, feeRows, fees, dataQuality, coverage: ledgerCoverage(data, today),
  };
}

export type FinancialFacts = ReturnType<typeof getFinancialFacts>;

type Decision = {
  id: string;
  title: string;
  reason: string;
  targetRoute: string;
  cardId?: string;
  amountCents?: number;
  dueDate?: string;
};

type BillDecision = Decision & {
  cardId: string; card: Card; dueDate: string; daysLeft: number; amountCents: number;
} & ({ kind: 'formal'; statementId: string; bill: StatementOverview } | { kind: 'projected'; bill: ProjectedStatement });

export type TodayItem = BillDecision
  | (Decision & { kind: 'waiver' | 'quality' })
  | (Decision & { kind: 'interest' | 'annual_fee'; cardId: string; transactionIds: string[] })
  | (Decision & { kind: 'empty' | 'coverage' | 'stable' });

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
        dueDate: statement.dueDate, amountCents: remainingCents,
        title: `${cardName(card)} · ${repaymentCountdown(daysLeft).statusLabel}，待还 ${formatCents(remainingCents)}`,
        reason: `${statement.statementPeriod} 正式账单 · ${statement.dueDate} 到期 · ${source}`,
        targetRoute: `/cards?tab=statements&month=${statement.statementPeriod}&statement=${encodeURIComponent(statementId)}`,
      });
    }
    if (!estimate || projectedDaysLeft === null || projectedDaysLeft > 7) continue;
    projected.set(cardId, {
      id: `projected:${cardId}:${estimate.period}`, kind: 'projected', cardId, card, bill: estimate,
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

function feeDecisions({ annualFees, fees }: FinancialFacts): TodayItem[] {
  const names = new Map(annualFees.rows.map(({ card }) => [card.id, cardName(card)]));
  const items: TodayItem[] = [];
  for (const risk of fees.recurringInterestRisks) {
    const { cardId, transactionIds, amountCents } = risk;
    if (risk.resolved) continue;
    items.push({ id: `interest:${cardId}`, kind: 'interest', cardId, transactionIds, amountCents,
      title: `${names.get(cardId) ?? '信用卡'} · 近 12 个月扣息 ${risk.interestCount} 次`,
      reason: risk.diagnosis, targetRoute: `/ledger?transaction=${encodeURIComponent(transactionIds[0])}` });
  }
  const annual = new Map<string, typeof fees.recoverableAnnualFees>();
  for (const fee of fees.recoverableAnnualFees) {
    if (fee.feeStatus === 'resolved') continue;
    const group = annual.get(fee.cardId) ?? [];
    group.push(fee);
    annual.set(fee.cardId, group);
  }
  for (const [cardId, group] of annual) {
    const amountCents = sumCents(group.map(fee => fee.amountCents));
    items.push({ id: `annual_fee:${cardId}`, kind: 'annual_fee', cardId, transactionIds: group.map(fee => fee.transactionId), amountCents,
      title: `${names.get(cardId) ?? '信用卡'} · ${group.length} 笔大额年费 ${formatCents(amountCents)} 尚未退回`,
      reason: group[0].suggestion, targetRoute: `/ledger?transaction=${encodeURIComponent(group[0].transactionId)}` });
  }
  return items.sort((a, b) => (b.amountCents ?? 0) - (a.amountCents ?? 0) || a.id.localeCompare(b.id));
}

function fallback(coverage: FinancialFacts['coverage']): TodayItem {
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
  const candidates = new Map<string, TodayItem>(items.map(item => [item.id, item]));
  const annual = new Map(facts.annualFees.rows.map(row => [row.card.id, row]));
  for (const task of facts.waiverReminders) {
    const cardId = task.cardIds?.[0];
    const row = cardId && annual.get(cardId);
    if (!row || !row.card.waiverManualProgress) continue;
    const { card, headline } = row;
    candidates.set(task.id, { id: task.id, kind: 'waiver', cardId, title: `${cardName(card)} · ${headline.badge}`,
      reason: `预计 ${card.annualFeeMonth} 月收年费 · ${headline.detail} 更新于 ${row.card.waiverManualProgress.updatedAt.slice(0, 10)}`,
      targetRoute: task.targetRoute });
  }
  for (const item of feeDecisions(facts)) candidates.set(item.id, item);
  for (const issue of facts.dataQuality) {
    if (issue.severity !== 'critical') continue;
    candidates.set(issue.id, { id: issue.id, kind: 'quality', cardId: issue.cardId,
      title: issue.title, reason: `${issue.diagnosis}${issue.suggestion}`, targetRoute: '/import' });
  }
  const [primary = fallback(facts.coverage), ...secondary] = candidates.values();
  return { asOf: today, primary, secondary, overdue, projectedOverdue, coverage: { ...facts.coverage, stable: primary.kind === 'stable' }, facts };
}

export const getToday = buildTodayBrief;

export type RepaymentInput = QuickPaymentInput & { today: string; cardId: string } & (
  | { statementId: string; period?: never; balanceCents?: never; dueDate?: never }
  | { statementId?: never; period: string }
);

function prepareRepayment(data: LedgerData, input: RepaymentInput, reservedId?: string) {
  const { cardId, today, paidDate, statementId, period } = input;
  if (!validDate(today) || !validDate(paidDate) || paidDate > today) throw new Error('请检查还款日期，不能晚于今天');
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
    originalDueCents: statement.statementBalanceCents, beforeCents: remaining, amountCents,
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
