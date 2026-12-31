import { validDate } from './accounts';
import { formatCents, sumCents } from './money';
import { resolveAnnualFeePolicy } from './tasks';
import type { FeeStatus, LedgerData, Transaction } from './types';

const severityOrder = { critical: 0, warn: 1, info: 2 } as const;
const issueSeverity = {
  UNNAMED_MERCHANT_SPIKE: 'critical',
  DUPLICATE_AUTO_CARD: 'warn',
  HIGH_UNCERTAIN_RATIO: 'warn',
  MISSING_BILLING_SCHEDULE: 'info',
} as const;

interface Finding {
  title: string;
  diagnosis: string;
  suggestion: string;
}

export interface DataQualityIssue extends Finding {
  id: string;
  code: keyof typeof issueSeverity;
  severity: keyof typeof severityOrder;
  cardId?: string;
  count: number;
  amountCents?: number;
}

const percent = (count: number, total: number) => `${(100 * count / total).toFixed(1)}%`;

export function analyzeDataQuality(data: LedgerData, today: string): DataQualityIssue[] {
  const issues: DataQualityIssue[] = [];
  function report(issue: Omit<DataQualityIssue, 'id' | 'severity'>) {
    const id = issue.cardId ? `${issue.code}:${issue.cardId}` : issue.code;
    issues.push({ ...issue, id, severity: issueSeverity[issue.code] });
  }

  const cards = data.cards.filter(card => card.status === 'active');
  const byCard = new Map(cards.map(card => [card.id, { total: 0, unnamed: 0, unnamedCents: 0, spending: 0 }]));
  const bankCounts = new Map<string, number>();
  for (const card of cards) {
    const bank = card.bankName.trim();
    if (bank) bankCounts.set(bank, (bankCounts.get(bank) ?? 0) + 1);
  }
  // Bank accounts also fund ordinary expenses, but have no credit-card schedule.
  const accounts = new Set(data.bankAccounts?.map(account => account.id));
  let expenses = 0;
  let uncertain = 0;
  let uncertainCents = 0;
  for (const row of data.transactions) {
    if (row.type === 'excluded' || row.transactionDate > today) continue;
    const stats = byCard.get(row.cardId);
    if (stats) {
      stats.total++;
      const merchant = row.merchant?.trim();
      if (!merchant || merchant === '未命名商户') {
        stats.unnamed++;
        stats.unnamedCents += row.amountCents;
      }
      if (row.type === 'expense' || row.type === 'utility_payment') stats.spending++;
    }
    if (row.type !== 'expense' || row.isWorkAdvance || (!stats && !accounts.has(row.cardId))) continue;
    expenses++;
    if (row.categoryConfidence === 'uncertain') {
      uncertain++;
      uncertainCents += row.amountCents;
    }
  }

  for (const card of cards) {
    const cardId = card.id;
    const { total, unnamed, unnamedCents, spending } = byCard.get(cardId)!;
    // Minimum counts refer to affected rows. Compare before rounding for display.
    if (unnamed >= 5 && unnamed / total >= 0.2) {
      report({ code: 'UNNAMED_MERCHANT_SPIKE', cardId, count: unnamed, amountCents: unnamedCents,
        title: `${card.cardName} · ${unnamed} 笔商户缺失`,
        diagnosis: `该卡账单导入格式未能解析出商户列，${total} 笔中有 ${unnamed} 笔为空或未命名商户（${percent(unnamed, total)}）。`,
        suggestion: '对照原账单，将「交易对方」或「交易描述」映射为商户列，预览并核对重复项后再导入。' });
    }
    if ((bankCounts.get(card.bankName.trim()) ?? 0) > 1 && total <= 20 && card.tags.some(tag => tag.includes('自动建卡'))
      && !card.creditLimitCents && !card.annualFeeMonth && resolveAnnualFeePolicy(card) === 'unknown') {
      report({ code: 'DUPLICATE_AUTO_CARD', cardId, count: total,
        title: `${card.cardName} · 疑似重复建卡`,
        diagnosis: `同银行存在多张在用卡，这张自动创建的卡仅有 ${total} 笔流水，缺少额度和年费配置，可能是副卡或旧尾号。`,
        suggestion: '对照同银行账单的尾号和账期，确认是同一账户后再合并；独立账户请保留。' });
    }
    if (spending && (!card.billingDay || !card.dueDay)) {
      const missing = !card.billingDay && !card.dueDay ? '账单日和还款日' : !card.billingDay ? '账单日' : '还款日';
      report({ code: 'MISSING_BILLING_SCHEDULE', cardId, count: spending,
        title: `${card.cardName} · 缺少${missing}`,
        diagnosis: `已有 ${spending} 笔消费，缺少${missing}会影响账期和还款时间的估算。`,
        suggestion: `从最近一期银行账单中核对并补上${missing}。` });
    }
  }
  if (uncertain >= 20 && uncertain / expenses >= 0.3) {
    report({ code: 'HIGH_UNCERTAIN_RATIO', count: uncertain, amountCents: uncertainCents,
      title: `${uncertain} 笔消费归类不确定`,
      diagnosis: `${expenses} 笔普通消费中有 ${percent(uncertain, expenses)} 的分类不确定，分类支出可能失真。`,
      suggestion: '一键运行智能归类，优先核对重复出现的商户。' });
  }
  return issues.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity] || a.id.localeCompare(b.id));
}

export interface AnnualFeeFinding extends Finding, Pick<Transaction, 'cardId' | 'transactionDate' | 'amountCents' | 'feeStatus'> {
  transactionId: string;
}

export interface RecurringInterestRisk extends Finding {
  cardId: string;
  transactionIds: string[];
  count: number;
  interestCount: number;
  lateFeeCount: number;
  amountCents: number;
  latestInterestDate: string;
}

const ANNUAL_FEE_THRESHOLD_CENTS = 5000;

/** Accept historical storage values without rewriting the original fee evidence. */
export function feeState(status?: FeeStatus) {
  if (!status || status === 'discovered') return 'open';
  return status === 'pending_check' ? 'investigating' : status;
}

export function feeBucket(status?: FeeStatus) {
  const state = feeState(status);
  if (state === 'refunded' || state === 'waived') return 'recovered';
  return state === 'resolved' ? 'history' : 'pending';
}

export function groupFees(rows: Transaction[]) {
  const groups: Record<ReturnType<typeof feeBucket>, Transaction[]> = { pending: [], history: [], recovered: [] };
  for (const row of rows) groups[feeBucket(row.feeStatus)].push(row);
  return groups;
}

export function diagnoseAbnormalFees(data: LedgerData, today: string) {
  const recoverableAnnualFees: AnnualFeeFinding[] = [];
  const suspectedMiscFees: AnnualFeeFinding[] = [];
  const recurringInterestRisks: RecurringInterestRisk[] = [];
  const charges = new Map<string, Transaction[]>();
  // Rolling calendar year (same date last year, today], not a fixed 365-day approximation.
  const after = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;

  for (const row of data.transactions) {
    if (row.type !== 'annual_fee' && row.type !== 'interest' && row.type !== 'late_fee') continue;
    const { cardId, transactionDate, amountCents, feeStatus } = row;
    if (transactionDate > today || !validDate(transactionDate) || amountCents <= 0 || feeBucket(feeStatus) !== 'pending') continue;
    if (row.type === 'annual_fee') {
      const fee = { transactionId: row.id, cardId, transactionDate, amountCents, feeStatus };
      if (amountCents >= ANNUAL_FEE_THRESHOLD_CENTS) {
        recoverableAnnualFees.push({ ...fee, title: '年费可尝试追回',
          diagnosis: `${transactionDate} 扣收年费 ${formatCents(amountCents)}，尚无退回记录。`,
          suggestion: '致电银行核对刷免条件，询问能否补刷达标或申诉退回年费。' });
      } else {
        suspectedMiscFees.push({ ...fee, title: '疑似短信费/制卡费等小额杂费误判',
          diagnosis: `${formatCents(amountCents)} 低于 ¥50，可能是短信费、制卡费等小额杂费。`,
          suggestion: '核对原账单的费用名称，确认后再调整分类。' });
      }
    } else if (transactionDate > after) {
      const rows = charges.get(cardId) ?? [];
      rows.push(row);
      charges.set(cardId, rows);
    }
  }

  for (const [cardId, rows] of charges) {
    // Late fees contribute to the loss, but cannot establish repeated interest or move its last date.
    const interest = rows.filter(row => row.type === 'interest');
    if (interest.length < 2) continue;
    const latestInterestDate = interest.reduce((date, row) => row.transactionDate > date ? row.transactionDate : date, '');
    const amountCents = sumCents(rows.map(row => row.amountCents));
    const lateFeeCount = rows.length - interest.length;
    recurringInterestRisks.push({ cardId, transactionIds: rows.map(row => row.id), count: rows.length,
      interestCount: interest.length, lateFeeCount, amountCents, latestInterestDate, title: '连续循环利息风险',
      diagnosis: `近 12 个月有 ${interest.length} 笔利息、${lateFeeCount} 笔违约金，共 ${formatCents(amountCents)}。可能未全额还款或触发最低还款。`,
      suggestion: '对照扣息日前的账单和还款记录，核对自动还款是否设为全额、还款账户余额是否充足。' });
  }
  return { recoverableAnnualFees, recurringInterestRisks, suspectedMiscFees };
}
