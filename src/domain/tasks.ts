import { reconcileAccount, validDate } from './accounts';
import { benefitStatus } from './benefits';
import { shanghaiToday } from './businessDate';
import { calculateStatementPaymentStatus, daysUntil, isOverReviewThreshold, markPossibleDuplicates } from './calculations';
import { needsCategory } from './categoryLearner';
import { formatCents } from './money';
import { valuePoints } from './points';
import type { AnnualFeePolicy, Card, LedgerData } from './types';

export const PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const;
type SupportingKind = 'confirm' | 'missing' | 'reconcile' | 'waiver' | 'points' | 'benefit' | 'category' | 'review' | 'duplicate' | 'valuation';
export interface FinancialTask {
  id: string;
  kind: SupportingKind | 'formal' | 'projected' | 'interest' | 'annual_fee' | 'quality';
  status: 'open' | 'investigating';
  priority: typeof PRIORITIES[number];
  title: string;
  reason: string;
  dueDate?: string;
  amountCents?: number;
  targetRoute: string;
  cardIds?: string[];
  cardId?: string;
}

// Keep the existing public entry point; the facade owns the complete, ordered queue.
export { generateTasks } from './ledgerFacade';

export function resolveAnnualFeePolicy(card: Card): AnnualFeePolicy | 'unknown' {
  if (card.annualFeePolicy) return card.annualFeePolicy;
  const rule = card.waiverRuleText?.normalize('NFKC').trim() ?? '';
  const fee = card.annualFeeCents ?? 0;
  // Legacy imports may put an explicit no-waiver clause in the rule field itself.
  if (fee > 0 && /^刚性|不可(?:刷免|减免)|无刷免规则/.test(rule)) return 'rigid';
  // A zero or missing fee is common on imported cards, including conditional waivers.
  if (/满|刷\s*\d+|笔|次|元|达标|积分抵扣|消费.*免/.test(rule)) return 'waivable';
  if (fee === 0 && /终免|终身免|有效期内免年费|无需年费|无年费|^免年费$/.test(rule)) return 'lifetime_free';
  if (rule || card.waiverManualProgress) return 'waivable';
  return fee > 0 ? 'rigid' : 'unknown';
}

export interface AnnualFeeHeadline {
  status: 'lifetime_free' | 'waived' | 'action_needed' | 'rigid' | 'unknown';
  badge: string;
  detail: string;
  /** Remaining purchases (or yuan for amount-based rules); null when not applicable or not known. */
  gap: number | null;
  staleProgress?: boolean;
}

export function waiverProgressUnit(card: Card) {
  const rule = card.waiverRuleText ?? '';
  return /元|[¥￥]|金额/.test(rule) && !/笔|次/.test(rule) ? '元' : '笔';
}

/** Older ledgers store only the business date of the last manual check. */
export function currentWaiverProgress(card: Card, today: string) {
  const progress = card.waiverManualProgress;
  if (!progress) return;
  const updated = progress.updatedAt?.slice(0, 10);
  const year = card.waiverProgressYear ?? (validDate(updated) ? Number(updated.slice(0, 4)) : undefined);
  return year === Number(today.slice(0, 4)) ? progress : undefined;
}

export function cardAnnualFeeHeadline(card: Card, today = shanghaiToday()): AnnualFeeHeadline {
  const policy = resolveAnnualFeePolicy(card);
  if (policy === 'lifetime_free') {
    return { status: policy, badge: '有效期免年费 ✓', detail: '无需刷卡达标。', gap: null };
  }
  if (policy === 'unknown') {
    return { status: policy, badge: '年费政策未知', detail: '核对银行年费条款后再判断是否需要刷免。', gap: null };
  }
  const cents = card.annualFeeCents ?? 0;
  const fee = cents > 0 ? formatCents(cents).replace(/\.00$/, '') : '';
  if (policy === 'rigid') {
    return { status: policy, badge: fee ? `刚性年费 ${fee}` : '刚性年费', detail: '刷卡不能减免这笔年费。', gap: null };
  }
  const rule = card.waiverRuleText?.trim() ?? '';
  const progress = currentWaiverProgress(card, today);
  if (card.waiverManualProgress && !progress) {
    return { status: 'action_needed', badge: '本周期未核对，待更新刷免进度', gap: null, staleProgress: true,
      detail: `请按银行记录更新 ${today.slice(0, 4)} 年刷免进度，往年进度不计入本周期。` };
  }
  if (!progress || progress.target <= 0 || progress.completed < 0) {
    return { status: 'action_needed', badge: '可刷免，进度待核对', detail: rule || '请核对银行显示的刷免进度。', gap: null };
  }
  const { completed, target } = progress;
  const unit = waiverProgressUnit(card);
  const remaining = unit === '元' ? (Math.round(target * 100) - Math.round(completed * 100)) / 100 : target - completed;
  // Label both amounts so the privacy formatter can mask each independently.
  const withUnit = (value: number) => `${value.toLocaleString('zh-CN')} ${unit}`;
  const detail = `人工核定进度：${withUnit(completed)} / ${withUnit(target)}。`;
  if (remaining <= 0) return { status: 'waived', badge: '已刷满免年费 ✓', detail, gap: 0 };
  const badge = `还差 ${withUnit(remaining)}免${fee ? ` ${fee}` : '年费'}`;
  return { status: 'action_needed', badge, detail, gap: remaining };
}

/** One calendar for the banner and advisor. An inapplicable month is not a missing one. */
export function annualFeeOverview(cards: Card[], today: string) {
  const month = Number(today.slice(5, 7));
  const rows = cards.map(card => {
    const headline = cardAnnualFeeHeadline(card, today);
    const applicable = card.status === 'active' && headline.status !== 'lifetime_free';
    const monthsLeft = applicable && card.annualFeeMonth ? (card.annualFeeMonth - month + 12) % 12 : null;
    return { card, headline, monthsLeft, missingMonth: applicable && !card.annualFeeMonth };
  }).sort((a, b) => (a.monthsLeft ?? 12) - (b.monthsLeft ?? 12));
  return {
    rows,
    urgent: rows.filter(row => row.monthsLeft === 0 || row.monthsLeft === 1),
    upcoming: rows.filter(row => row.monthsLeft === 2),
    unset: rows.filter(row => row.missingMonth),
  };
}

export type SupportingTask = FinancialTask & { kind: SupportingKind };

export function waiverReminders(annual: ReturnType<typeof annualFeeOverview>, today: string) {
  const tasks: SupportingTask[] = [];
  const [year, month] = today.split('-').map(Number);
  for (const { card, headline } of annual.rows) {
    const { annualFeeMonth: feeMonth } = card;
    if (card.status !== 'active' || headline.status !== 'action_needed' || (!headline.staleProgress && (headline.gap === null || !feeMonth))) continue;
    // Month start is only a warning threshold, not a bank deadline.
    const start = feeMonth ? `${year + Number(feeMonth < month)}-${String(feeMonth).padStart(2, '0')}-01` : undefined;
    const urgent = start && daysUntil(today, start) <= 30;
    if (urgent || headline.staleProgress) tasks.push({ id: `waiver:${card.id}`, kind: 'waiver', status: 'open', priority: urgent ? 'P1' : 'P2',
      title: `${card.cardName} · ${headline.staleProgress ? headline.badge : `刷免未达标 · ${headline.badge}`}`,
      reason: `${headline.badge}。${feeMonth ? `预计 ${feeMonth} 月收年费，按月初预警。` : '年费月未设置。'}${headline.detail}`,
      cardId: card.id, cardIds: [card.id], amountCents: card.annualFeeCents, targetRoute: `/cards?waiver=${encodeURIComponent(card.id)}` });
  }
  return tasks;
}

/** The facade supplies the as-of ledger and builds due items from the repayment overview. */
export function supportingTasks(data: LedgerData, today: string): SupportingTask[] {
  const tasks: SupportingTask[] = [];
  const names = new Map(data.cards.map(card => [card.id, card.cardName]));
  for (const row of data.statements) {
    const card = names.get(row.cardId) ?? row.cardId;
    const targetRoute = `/cards?tab=statements&month=${row.statementPeriod}&statement=${encodeURIComponent(row.id)}`;
    const base = { cardId: row.cardId, cardIds: [row.cardId], dueDate: row.dueDate, targetRoute };
    if (calculateStatementPaymentStatus(row, data.repayments) === 'user_marked_paid') {
      tasks.push({ ...base, id: `confirm:${row.id}`, kind: 'confirm', status: 'open', priority: 'P1', title: `${card} · 待银行确认`,
        reason: '已声明还清，核实入账后升级原还款记录。' });
    }
    if (row.coverageStatus === 'missing') tasks.push({ ...base, id: `missing:${row.id}`, kind: 'missing', status: 'open', priority: 'P2',
      title: `${card} · 缺失账单`, reason: `请补录 ${row.statementPeriod} 账单摘要。` });
  }
  for (const account of data.bankAccounts ?? []) {
    if (account.reconciledAsOf && account.reconciledAsOf > today) continue;
    const { differenceCents } = reconcileAccount(data, account);
    if (differenceCents) tasks.push({ id: `reconcile:${account.id}`, kind: 'reconcile', status: 'open', priority: 'P0', title: `${account.alias} · 对账差额`,
      reason: `${account.reconciledAsOf} 账面 − 快照 ${formatCents(differenceCents, true)}，请核对单据与余额。`,
      amountCents: Math.abs(differenceCents), targetRoute: `/accounts?account=${encodeURIComponent(account.id)}&reconcile=1` });
  }
  for (const pool of data.pointPrograms ?? []) {
    const { atRiskPoints, expiringLossCents } = valuePoints(pool, today);
    if (atRiskPoints) tasks.push({ id: `points:${pool.id}`, kind: 'points', status: 'open', priority: 'P2', title: `${pool.programName} · 积分将过期`,
      reason: `30 天内有 ${atRiskPoints.toLocaleString()} 分到期，请核对兑换门槛。`, amountCents: expiringLossCents,
      cardIds: pool.linkedCardIds, dueDate: pool.expiringDate, targetRoute: `/cards?tab=rewards&pool=${encodeURIComponent(pool.id)}` });
  }
  for (const item of data.cardBenefits ?? []) {
    const { reminder, remaining, potentialCents } = benefitStatus(item, today);
    if (reminder && reminder <= 30) tasks.push({ id: `benefit:${item.id}`, kind: 'benefit', status: 'open', priority: 'P2', title: `${item.name} · 权益将失效`,
      reason: `${names.get(item.cardId)} 剩余 ${remaining} 次${item.needBooking ? '，需提前预约' : ''}。`, amountCents: potentialCents,
      cardId: item.cardId, cardIds: [item.cardId], dueDate: item.expiresAt, targetRoute: `/cards?tab=rewards&benefit=${encodeURIComponent(item.id)}` });
  }
  const duplicates = markPossibleDuplicates(data.transactions.filter(row => row.type !== 'excluded'));
  for (const row of data.transactions) {
    if (row.transactionDate > today) continue;
    function add(kind: 'category' | 'review' | 'duplicate', title: string) {
      tasks.push({ id: `${kind}:${row.id}`, kind, status: 'open', priority: 'P3', title: `${title} · ${row.merchant}`, amountCents: row.amountCents,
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
      tasks.push({ id: `valuation:${item.id}`, kind: 'valuation', status: 'open', priority: 'P3', title: `${item.name} · 更新持仓估值`,
        reason: `上次估值 ${updated}，已超过 30 天或日期无效。`, targetRoute: `/assets?value=${encodeURIComponent(item.id)}` });
    }
  }
  return tasks.sort((a, b) => a.priority.localeCompare(b.priority) || (a.dueDate ?? 'z').localeCompare(b.dueDate ?? 'z') || a.id.localeCompare(b.id));
}
