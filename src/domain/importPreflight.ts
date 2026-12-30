import { spendingAccounts } from './accounts';
import { merchantSignature } from './calculations';
import { parseImportedRows, type ParsedImportRow, type RawImportedRow } from './importers';
import { formatCents } from './money';
import type { AppSettings, Card, CategoryRule, LedgerData, Transaction } from './types';

export interface ImportStatement {
  cardId: string;
  period: string;
  balanceCents: number;
  dueDate?: string;
}

export interface ImportCandidate {
  transactions: Transaction[];
  newCards?: Card[];
  statements?: ImportStatement[];
}

export interface PreflightIssue {
  id: string;
  code: 'BATCH_UNNAMED_MERCHANTS' | 'POTENTIAL_DUPLICATE_CARD' | 'BATCH_SUSPECTED_MISC_FEE' | 'STATEMENT_AMOUNT_DIFF';
  severity: 'critical' | 'warn' | 'info';
  blocking: boolean;
  cardId: string;
  batchId?: string;
  count: number;
  title: string;
  diagnosis: string;
  suggestion: string;
  samples?: Pick<Transaction, 'id' | 'transactionDate' | 'merchant' | 'amountCents'>[];
  existingCards?: Array<Pick<Card, 'id' | 'cardName' | 'last4'> & { rowCount: number }>;
  period?: string;
  previousBalanceCents?: number;
  balanceCents?: number;
  withinBatch?: boolean;
}

export interface ImportPreflight {
  okToCommit: boolean;
  hasBlocking: boolean;
  issues: PreflightIssue[];
  summary: { totalRows: number; newRows: number; duplicateRows: number; unnamedRows: number; statementCount: number };
}

export interface ImportDocument {
  batchId: string;
  transactions: Transaction[];
  statement?: ImportStatement;
  creditLimitCents?: number;
}

/** Keep the entire source out of a partial commit, including its summary and card. */
export function documentNeedsReview(document: ImportDocument, issues: PreflightIssue[]) {
  const { batchId, transactions, statement } = document;
  return issues.some(issue => {
    if (issue.blocking) return issue.batchId === batchId;
    if (issue.code === 'POTENTIAL_DUPLICATE_CARD') {
      return statement?.cardId === issue.cardId || transactions.some(row => row.cardId === issue.cardId);
    }
    return issue.code === 'STATEMENT_AMOUNT_DIFF' && statement?.cardId === issue.cardId && statement.period === issue.period
      && (issue.withinBatch || statement.balanceCents === issue.balanceCents);
  });
}

export const importBankKey = (name: string) => (name ?? '').trim().replace(/银行$/, '');

export function isUnnamedExpense(row: Pick<Transaction, 'type' | 'merchant' | 'isWorkAdvance'>) {
  const name = row.merchant?.trim();
  return row.type === 'expense' && !row.isWorkAdvance && (!name || name === '未命名商户');
}

export const isSuspectedMiscFee = (row: Transaction) => row.type === 'annual_fee' && row.amountCents < 5000;

// Repair only the empty expense cells. Reuse the importer for links and learned
// categories, keeping resolved dates, amounts and “同上” values from the first pass.
export function remapMerchant(row: ParsedImportRow, raw: RawImportedRow, column: string, settings: AppSettings, rules: CategoryRule[]) {
  if (!column || !isUnnamedExpense(row) || !String(raw[column] ?? '').trim()) return row;
  return parseImportedRows([{
    日期: row.transactionDate, 账期: row.statementPeriod, 商户: raw[column], amountCents: String(row.amountCents),
    类型: '消费', 分类: row.category,
  }], settings, row.source, rules)[0];
}

// Imported and older records can have an absent merchant even before normalization.
export function importSignature(row: Parameters<typeof merchantSignature>[0]) {
  return merchantSignature(row.merchant == null ? { ...row, merchant: '' } : row);
}

// Materialize only the approved sources. Re-run de-duplication here: the first
// occurrence of a signature (or a card limit) may belong to a paused document.
export function selectImportDocuments(existing: LedgerData, newCards: Card[], documents: ImportDocument[]) {
  const seen = new Set(existing.transactions.map(importSignature));
  const limits = new Map<string, number>();
  const transactions: Transaction[] = [];
  const statements: ImportStatement[] = [];
  let duplicateRows = 0;
  for (const doc of documents) {
    const includeCard = (id: string) => {
      if (!limits.get(id)) limits.set(id, doc.creditLimitCents ?? 0);
    };
    if (doc.statement) {
      includeCard(doc.statement.cardId);
      statements.push(doc.statement);
    }
    for (const row of doc.transactions) {
      includeCard(row.cardId);
      const signature = importSignature(row);
      if (seen.has(signature)) {
        duplicateRows++;
        continue;
      }
      seen.add(signature);
      transactions.push(row);
    }
  }
  const created = newCards.filter(card => limits.has(card.id));
  const cards = [...existing.cards, ...created].map(card => {
    const limit = limits.get(card.id);
    if (!limit || card.creditLimitCents) return card;
    const tags = created.includes(card) ? card.tags.map(tag => tag === '待补额度与年费' ? '待补年费规则' : tag) : card.tags;
    return { ...card, creditLimitCents: limit, tags };
  });
  return { cards, createdCount: created.length, transactions, statements, duplicateRows };
}

function samples(rows: Transaction[]) {
  return rows.slice(0, 3).map(({ id, transactionDate, amountCents, merchant }) => ({ id, transactionDate, amountCents, merchant }));
}

export function runImportPreflight(existing: LedgerData, candidate: ImportCandidate, today: string): ImportPreflight {
  const { transactions, newCards = [], statements = [] } = candidate;
  const issues: PreflightIssue[] = [];
  const cards = new Map([...spendingAccounts(existing), ...newCards].map(card => [card.id, card]));
  const label = (id: string) => {
    const card = cards.get(id);
    return card ? `${card.cardName} · 尾号 ${card.last4}` : id || '待选账户';
  };

  // Compare only incoming signatures, cards and statement keys to their baseline.
  // A broken column can collapse several distinct purchases to the same signature,
  // so inspect the source rows BEFORE removing repeats within the new batch.
  const posted = new Set<string>();
  const historyCounts = new Map<string, number>();
  for (const row of existing.transactions) {
    posted.add(importSignature(row));
    if (newCards.length && row.type !== 'excluded' && row.transactionDate <= today) {
      historyCounts.set(row.cardId, (historyCounts.get(row.cardId) ?? 0) + 1);
    }
  }
  const additions = new Set<string>();
  const incomingCounts = new Map<string, number>();
  const byBatch = new Map<string, { cardId: string; batchId?: string; expenses: number; unnamed: Transaction[]; fees: Transaction[] }>();
  let unnamedRows = 0;
  for (const row of transactions) {
    const signature = importSignature(row);
    if (posted.has(signature)) continue;
    // Each source document is a separate parsing batch, even for the same card.
    const { cardId, importBatchId: batchId } = row;
    const key = JSON.stringify([cardId, batchId]);
    const stats = byBatch.get(key) ?? { cardId, batchId, expenses: 0, unnamed: [], fees: [] };
    byBatch.set(key, stats);
    incomingCounts.set(cardId, (incomingCounts.get(cardId) ?? 0) + 1);
    if (row.type === 'expense' && !row.isWorkAdvance) stats.expenses++;
    if (isUnnamedExpense(row)) {
      stats.unnamed.push(row);
      unnamedRows++;
    }
    if (!additions.has(signature) && isSuspectedMiscFee(row)) stats.fees.push(row);
    additions.add(signature);
  }

  for (const [key, { cardId, batchId, expenses, unnamed, fees }] of byBatch) {
    const count = unnamed.length;
    if ((count >= 2 && count * 2 >= expenses) || (count >= 5 && count * 5 >= expenses)) {
      issues.push({ id: `BATCH_UNNAMED_MERCHANTS:${key}`, code: 'BATCH_UNNAMED_MERCHANTS',
        severity: 'critical', blocking: true, cardId, batchId, count, samples: samples(unnamed),
        title: `${label(cardId)} · ${count} 笔商户缺失`,
        diagnosis: `本批该卡的商户列疑似解析失败或错位，${expenses} 笔普通消费中有 ${count} 笔为空或未命名商户。`,
        suggestion: '请对照原始行，将「交易对方」或「交易描述」重新映射为商户列，复检后再入账。' });
    }
    if (fees.length) {
      issues.push({ id: `BATCH_SUSPECTED_MISC_FEE:${key}`, code: 'BATCH_SUSPECTED_MISC_FEE',
        severity: 'info', blocking: false, cardId, batchId, count: fees.length, samples: samples(fees),
        title: `${label(cardId)} · ${fees.length} 笔疑似短信费或杂费`,
        diagnosis: '标为年费的金额低于 ¥50，可能是短信费、制卡费等小额杂费。',
        suggestion: '请核对原账单的费用名称，确认后再调整类型。' });
    }
  }

  for (const card of newCards) {
    const bank = importBankKey(card.bankName);
    if (!bank || card.status !== 'active' || !card.tags.some(tag => tag.includes('自动建卡'))
      || existing.cards.some(old => old.id === card.id)) continue;
    const existingCards = existing.cards.filter(old => old.status === 'active' && importBankKey(old.bankName) === bank)
      .map(({ id, cardName, last4 }) => ({ id, cardName, last4, rowCount: historyCounts.get(id) ?? 0 }));
    if (!existingCards.length) continue;
    const count = incomingCounts.get(card.id) ?? 0;
    issues.push({ id: `POTENTIAL_DUPLICATE_CARD:${card.id}`, code: 'POTENTIAL_DUPLICATE_CARD',
      severity: 'warn', blocking: false, cardId: card.id, count, existingCards,
      title: `${label(card.id)} · 疑似重复建卡`,
      diagnosis: `本批拟自动建卡（${count} 笔流水），${card.bankName}已有在用卡：${existingCards.map(c => `${c.cardName} · ${c.last4}（${c.rowCount} 笔）`).join('、')}。`,
      suggestion: '确认是同一账户后可并入已有卡；若是独立账户，请保留为独立新卡。' });
  }

  // Match the documented-statement rule used by repaymentOverview. A missing
  // placeholder without an amount or snapshot is not a bank-confirmed zero.
  const balances = new Map<string, number>();
  for (const old of existing.statements) {
    if (old.coverageStatus !== 'missing' || old.statementBalanceCents > 0 || old.remainingAmountAsOfCents !== undefined) {
      balances.set(`${old.cardId}:${old.statementPeriod}`, old.statementBalanceCents);
    }
  }
  const incomingBalances = new Map<string, number>();
  const conflicts = new Set<string>();
  for (const { cardId, period, balanceCents } of statements) {
    const key = `${cardId}:${period}`;
    const previousBalanceCents = balances.get(key) ?? incomingBalances.get(key);
    const withinBatch = !balances.has(key);
    const id = `STATEMENT_AMOUNT_DIFF:${key}:${previousBalanceCents}:${balanceCents}`;
    if (previousBalanceCents !== undefined && previousBalanceCents !== balanceCents && !conflicts.has(id)) {
      conflicts.add(id);
      issues.push({ id, code: 'STATEMENT_AMOUNT_DIFF',
        severity: 'warn', blocking: false, cardId, count: 1, period, previousBalanceCents, balanceCents, withinBatch,
        title: `${label(cardId)} · ${period} 账单金额不一致`,
        diagnosis: `${withinBatch ? '本批首份应还' : '原应还'} ${formatCents(previousBalanceCents)}，新应还 ${formatCents(balanceCents)}，相差 ${formatCents(Math.abs(balanceCents - previousBalanceCents))}。`,
        suggestion: '请核对账期与本期应还，同一账期确认导入时将采用最后一份摘要。' });
    }
    if (!incomingBalances.has(key)) incomingBalances.set(key, balanceCents);
  }

  const order = { critical: 0, warn: 1, info: 2 };
  issues.sort((a, b) => order[a.severity] - order[b.severity]);
  const hasBlocking = issues.some(issue => issue.blocking);
  return { okToCommit: !hasBlocking, hasBlocking, issues, summary: {
    totalRows: transactions.length, newRows: additions.size, duplicateRows: transactions.length - additions.size,
    unnamedRows, statementCount: incomingBalances.size,
  } };
}
