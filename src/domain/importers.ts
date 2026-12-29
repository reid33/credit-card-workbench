import { isOverReviewThreshold } from './calculations';
import { classifyExpense } from './categoryLearner';
import { parseMoneyToCents } from './money';
import type { AppSettings, Category, CategoryConfidence, CategoryRule, SpendingProfile, Transaction, TransactionType } from './types';

export interface RawImportedRow {
  [key: string]: string;
}

export interface ParsedImportRow extends SpendingProfile {
  transactionDate: string;
  statementPeriod: string;
  merchant: string;
  amountCents: number;
  type: TransactionType;
  category: Category;
  categoryConfidence?: CategoryConfidence;
  source: string;
  sourceUrl?: string;
}

const categoryValues: Category[] = ['餐饮', '出行交通', '购物', '住宿旅行', '订阅数码', '医疗教育', '家庭人情', '其他'];

function readValue(row: RawImportedRow, keys: string[]): string {
  const key = Object.keys(row).find((candidate) => keys.some((wanted) => candidate.trim().toLowerCase() === wanted.toLowerCase()));
  return key ? String(row[key] ?? '').trim() : '';
}

function normalizeDate(value: string): string {
  const text = value.trim().replace(/\//g, '-');
  const match = text.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/);
  if (!match) throw new Error(`无法识别日期：${value}`);
  return `${match[1]}-${match[2].padStart(2, '0')}-${(match[3] ?? '01').padStart(2, '0')}`;
}

function linkText(value: string): { text: string; url?: string } {
  const match = value.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
  return match ? { text: match[1], url: match[2] } : { text: value };
}

export function parseImportedRows(rows: RawImportedRow[], settings: AppSettings, source = 'paste', rules: CategoryRule[] = []): ParsedImportRow[] {
  let previousPeriod = '';
  let previousSource = '';
  return rows.filter((row) => Object.values(row).some(Boolean)).map((row) => {
    const date = normalizeDate(readValue(row, ['交易日期', '日期', 'date']));
    const periodValue = readValue(row, ['账期', '账单周期', 'statementPeriod']) || previousPeriod;
    const sourceValue = readValue(row, ['来源', '账户', 'source']) || previousSource;
    if (periodValue === '同上') {
      if (!previousPeriod) throw new Error('第一条数据不能使用“同上”账期');
    } else previousPeriod = periodValue || date.slice(0, 7);
    if (sourceValue === '同上') {
      if (!previousSource) throw new Error('第一条数据不能使用“同上”来源');
    } else previousSource = sourceValue || '手工导入';
    const merchantLink = linkText(readValue(row, ['商户', '商户名称', 'merchant', '摘要']));
    const rawType = readValue(row, ['类型', '交易类型', 'type']);
    const typeMap: Record<string, TransactionType> = {
      消费: 'expense', 消费类: 'expense', 退款: 'refund', 还款: 'repayment', 缴费: 'utility_payment',
      年费: 'annual_fee', 利息: 'interest', 违约金: 'late_fee', 分期手续费: 'installment_fee', 撤销: 'excluded',
    };
    const type = typeMap[rawType] ?? (Object.keys(typeMap).includes(rawType) ? typeMap[rawType] : 'expense');
    const amountText = readValue(row, ['金额', '交易金额', 'amount', 'amountCents']);
    const amountCents = /cents?$/i.test(Object.keys(row).find((key) => key.toLowerCase().includes('amount')) ?? '')
      ? Number(amountText)
      : parseMoneyToCents(amountText);
    const rawCategory = readValue(row, ['分类', '类别', 'category']);
    const provided = categoryValues.includes(rawCategory as Category) ? rawCategory as Category : '其他';
    const merchant = merchantLink.text || '未命名商户';
    const decision = type === 'expense' ? classifyExpense(merchant, rules, provided) : undefined;
    return {
      transactionDate: date,
      statementPeriod: (periodValue === '同上' ? previousPeriod : periodValue || date.slice(0, 7)).slice(0, 7),
      merchant,
      amountCents: Math.abs(amountCents),
      type,
      category: decision?.category ?? provided,
      categoryConfidence: decision?.categoryConfidence,
      spendingNature: decision?.spendingNature,
      beneficiary: decision?.beneficiary,
      ...(decision?.subjectId && { subjectId: decision.subjectId, carCategory: decision.carCategory }),
      source: sourceValue === '同上' ? previousSource : sourceValue,
      sourceUrl: merchantLink.url,
    };
  });
}

export function importedReviewStatus(row: Pick<ParsedImportRow, 'type' | 'amountCents'>, settings: AppSettings): Transaction['reviewStatus'] {
  return (row.type === 'expense' || row.type === 'utility_payment') && isOverReviewThreshold(row.amountCents, settings) ? 'pending' : 'auto_pass';
}

export function parseMarkdownTable(markdown: string): RawImportedRow[] {
  const lines = markdown.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith('|'));
  if (lines.length < 2) return [];
  const cells = (line: string) => line.replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
  const headers = cells(lines[0]);
  const dataLines = lines.slice(1).filter((line) => !/^\|?\s*:?-{2,}/.test(line));
  return dataLines.map((line) => Object.fromEntries(headers.map((header, index) => [header, cells(line)[index] ?? ''])));
}

export function rowsToTransactions(
  rows: ParsedImportRow[],
  cardId: string,
  batchId: string,
  settings: AppSettings,
  idFactory: () => string = () => crypto.randomUUID(),
): Transaction[] {
  return rows.map((row) => ({
    id: idFactory(),
    cardId,
    type: row.type,
    merchant: row.merchant,
    amountCents: row.amountCents,
    transactionDate: row.transactionDate,
    statementPeriod: row.statementPeriod,
    category: row.category,
    categoryConfidence: row.categoryConfidence,
    spendingNature: row.spendingNature,
    beneficiary: row.beneficiary,
    ...(row.subjectId && { subjectId: row.subjectId, carCategory: row.carCategory }),
    sourceStatus: 'imported',
    reviewStatus: importedReviewStatus(row, settings),
    importBatchId: batchId,
    sourceFingerprint: `${row.transactionDate}|${row.merchant}|${row.amountCents}|${row.source}`,
    note: row.sourceUrl ? `来源链接：${row.sourceUrl}` : undefined,
  }));
}

export function fileFingerprint(content: string): string {
  let hash = 2166136261;
  for (let index = 0; index < content.length; index++) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
