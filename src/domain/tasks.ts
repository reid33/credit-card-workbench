import { reconcileAccount, validDate } from './accounts';
import { benefitStatus } from './benefits';
import { calculateStatementPaymentStatus, calculateStatementRemaining, daysUntil, isOverReviewThreshold, markPossibleDuplicates } from './calculations';
import { needsCategory } from './categoryLearner';
import { formatCents } from './money';
import { valuePoints } from './points';
import type { LedgerData } from './types';

export const PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export interface FinancialTask {
  id: string;
  priority: typeof PRIORITIES[number];
  title: string;
  reason: string;
  dueDate?: string;
  amountCents?: number;
  targetRoute: string;
  cardIds?: string[];
}

export function generateTasks(data: LedgerData, today: string): FinancialTask[] {
  const tasks: FinancialTask[] = [];
  const names = new Map(data.cards.map(card => [card.id, card.cardName]));
  for (const row of data.statements) {
    const card = names.get(row.cardId) ?? row.cardId;
    const targetRoute = `/cards?tab=statements&month=${row.statementPeriod}&statement=${encodeURIComponent(row.id)}`;
    const base = { cardIds: [row.cardId], dueDate: row.dueDate, targetRoute };
    const amountCents = calculateStatementRemaining(row, data.repayments);
    const days = daysUntil(today, row.dueDate);
    if (amountCents > 0 && days <= 7) {
      tasks.push({ ...base, id: `due:${row.id}`, priority: days < 0 ? 'P0' : 'P1', amountCents,
        title: `${card} · ${days < 0 ? '账单逾期' : days === 0 ? '今日到期' : `${days} 天后到期`}`,
        reason: `${row.statementPeriod} 账单仍有待还余额，请核对还款。` });
    } else if (calculateStatementPaymentStatus(row, data.repayments) === 'user_marked_paid') {
      tasks.push({ ...base, id: `confirm:${row.id}`, priority: 'P1', title: `${card} · 待银行确认`,
        reason: '已声明还清，核实入账后升级原还款记录。' });
    }
    if (row.coverageStatus === 'missing') tasks.push({ ...base, id: `missing:${row.id}`, priority: 'P2',
      title: `${card} · 缺失账单`, reason: `请补录 ${row.statementPeriod} 账单摘要。` });
  }
  for (const account of data.bankAccounts ?? []) {
    const { differenceCents } = reconcileAccount(data, account);
    if (differenceCents) tasks.push({ id: `reconcile:${account.id}`, priority: 'P0', title: `${account.alias} · 对账差额`,
      reason: `${account.reconciledAsOf} 账面 − 快照 ${formatCents(differenceCents, true)}，请核对单据与余额。`,
      amountCents: Math.abs(differenceCents), targetRoute: `/accounts?account=${encodeURIComponent(account.id)}&reconcile=1` });
  }
  const [year, month] = today.split('-').map(Number);
  for (const card of data.cards) {
    const { annualFeeMonth: feeMonth, waiverManualProgress: progress } = card;
    if (card.status !== 'active' || !feeMonth || !progress || progress.completed >= progress.target) continue;
    // The legacy card knows only the month. Remind from 30 days before it starts and throughout that month.
    const dueDate = `${year + Number(feeMonth < month)}-${String(feeMonth).padStart(2, '0')}-01`;
    if (daysUntil(today, dueDate) <= 30) tasks.push({ id: `waiver:${card.id}`, priority: 'P1', title: `${card.cardName} · 刷免未达标`,
      reason: `预计 ${feeMonth} 月收年费，按月初预警。已完成 ${progress.completed} / ${progress.target}，请复核进度。`,
      cardIds: [card.id], dueDate, targetRoute: `/cards?waiver=${encodeURIComponent(card.id)}` });
  }
  for (const pool of data.pointPrograms ?? []) {
    const { atRiskPoints, expiringLossCents } = valuePoints(pool, today);
    if (atRiskPoints) tasks.push({ id: `points:${pool.id}`, priority: 'P2', title: `${pool.programName} · 积分将过期`,
      reason: `30 天内有 ${atRiskPoints.toLocaleString()} 分到期，请核对兑换门槛。`, amountCents: expiringLossCents,
      cardIds: pool.linkedCardIds, dueDate: pool.expiringDate, targetRoute: `/cards?tab=rewards&pool=${encodeURIComponent(pool.id)}` });
  }
  for (const item of data.cardBenefits ?? []) {
    const { reminder, remaining, potentialCents } = benefitStatus(item, today);
    if (reminder && reminder <= 30) tasks.push({ id: `benefit:${item.id}`, priority: 'P2', title: `${item.name} · 权益将失效`,
      reason: `${names.get(item.cardId)} 剩余 ${remaining} 次${item.needBooking ? '，需提前预约' : ''}。`, amountCents: potentialCents,
      cardIds: [item.cardId], dueDate: item.expiresAt, targetRoute: `/cards?tab=rewards&benefit=${encodeURIComponent(item.id)}` });
  }
  const duplicates = markPossibleDuplicates(data.transactions.filter(row => row.type !== 'excluded'));
  for (const row of data.transactions) {
    function add(kind: string, title: string) {
      tasks.push({ id: `${kind}:${row.id}`, priority: 'P3', title: `${title} · ${row.merchant}`, amountCents: row.amountCents,
        reason: `${row.transactionDate} · ${names.get(row.cardId) ?? '账户流水'}`, cardIds: names.has(row.cardId) ? [row.cardId] : [],
        targetRoute: `/ledger?transaction=${encodeURIComponent(row.id)}` });
    }
    if (needsCategory(row)) add('category', '模糊待归类');
    if (['expense', 'utility_payment'].includes(row.type) && ['pending', 'flagged'].includes(row.reviewStatus)
      && isOverReviewThreshold(row.amountCents, data.settings)) add('review', '待核实大额');
    if (duplicates.has(row.id) && !row.duplicateReviewed) add('duplicate', '疑似重复');
  }
  for (const item of data.assets ?? []) {
    const updated = item.updatedAt.slice(0, 10);
    if (!item.linkedBankAccountId && (!validDate(updated) || daysUntil(updated, today) > 30)) {
      tasks.push({ id: `valuation:${item.id}`, priority: 'P3', title: `${item.name} · 更新持仓估值`,
        reason: `上次估值 ${updated}，已超过 30 天或日期无效。`, targetRoute: `/assets?value=${encodeURIComponent(item.id)}` });
    }
  }
  return tasks.sort((a, b) => a.priority.localeCompare(b.priority) || (a.dueDate ?? 'z').localeCompare(b.dueDate ?? 'z') || a.id.localeCompare(b.id));
}
