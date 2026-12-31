import { isOverReviewThreshold } from './calculations';
import { validDate } from './businessDate';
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
  const raw = String(value ?? '').trim();
  // Excel numeric serial date (e.g. 46350 -> 2026-11-24)
  if (/^\d{5}(?:\.\d+)?$/.test(raw)) {
    const serial = Math.floor(Number(raw));
    if (serial > 25569 && serial < 70000) {
      const dt = new Date((serial - 25569) * 86400 * 1000);
      return dt.toISOString().slice(0, 10);
    }
  }
  const text = raw.replace(/[/.年]/g, '-').replace(/月/g, '-').replace(/日/g, '');
  const match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?=$|[T\s])/)
    ?? raw.match(/^(20\d{2})(\d{2})(\d{2})(?=$|[T\s]|\d{6}$)/);
  if (!match) throw new Error('无法识别交易日期');
  const date = `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  if (!validDate(date)) throw new Error('交易日期不是有效日历日期');
  return date;
}

function linkText(value: string): { text: string; url?: string } {
  const match = value.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
  return match ? { text: match[1], url: match[2] } : { text: value };
}

export interface ImportRowFailure {
  batchId: string;
  source: string;
  rowNumber: number;
  reason: string;
}

function readAmount(row: RawImportedRow) {
  const currency = readValue(row, ['币种', '交易币种', '入账币种', 'currency']);
  const cents = readValue(row, ['amountCents']);
  const raw = cents || readValue(row, ['金额', '金额(元)', '金额（元）', '交易金额', '记账金额', '结算金额', '入账金额', '人民币金额', '交易金额/币种', '入账金额/币种', 'amount']);
  const value = raw.replace(/^(?:CNY|RMB|人民币|[¥￥])\s*/i, '').replace(/\s*\/?\s*(?:CNY|RMB|人民币|元)$/i, '');
  if ((currency && !/^(?:CNY|RMB|人民币|元|[¥￥])$/i.test(currency)) || /[a-z/$€£]/i.test(value)) {
    throw new Error('无法确认人民币币种，请使用人民币入账金额');
  }
  if (!/^(?:-?\d+|-?\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$|^\(\d+(?:\.\d{1,2})?\)$/.test(value)) throw new Error('金额格式无效');
  const amount = cents ? Number(value) : parseMoneyToCents(value);
  if (!Number.isSafeInteger(amount) || !amount) throw new Error('金额须为非零且在安全范围内的整数分');
  return Math.abs(amount);
}

/** Parse one source at a time so “同上” never crosses files and row numbers survive skipped blanks. */
export function parseImportSource(rows: RawImportedRow[], _settings: AppSettings, source = 'paste', rules: CategoryRule[] = [],
  batchId = source, firstRow = 1) {
  let previousPeriod = '';
  let previousSource = '';
  function parseRow(row: RawImportedRow): ParsedImportRow {
    const date = normalizeDate(readValue(row, ['交易日期', '交易时间', '交易日', '记账日期', '记账日', '入账日期', '付款时间', '日期', 'date', 'Transaction Date']));
    const amountCents = readAmount(row);
    const periodValue = readValue(row, ['账期', '账单周期', 'statementPeriod']);
    const sourceValue = readValue(row, ['来源', '支付方式', '收/付款方式', '账户', 'source']);
    if (periodValue === '同上') {
      if (!previousPeriod) throw new Error('第一条数据不能使用“同上”账期');
    } else previousPeriod = periodValue || date.slice(0, 7);
    if (sourceValue === '同上') {
      if (!previousSource) throw new Error('第一条数据不能使用“同上”来源');
    } else previousSource = sourceValue || source || '手工导入';
    const rawMerchant = readValue(row, ['商户', '商户名称', '交易对方', '交易描述', '交易说明', '对方名称', '商品', '商品说明', 'merchant', '摘要', 'Description']);
    const rawSubDesc = readValue(row, ['商品', '商品说明', '交易备注', '备注']);
    const combinedMerchant = rawMerchant && rawSubDesc && rawSubDesc !== '/' && rawSubDesc !== rawMerchant && !rawMerchant.includes(rawSubDesc)
      ? `${rawMerchant} · ${rawSubDesc}`.slice(0, 60)
      : (rawMerchant || rawSubDesc);
    const merchantLink = linkText(combinedMerchant);
    const rawType = readValue(row, ['类型', '交易类型', '收/支', '收支类型', 'type']);
    const typeMap: Record<string, TransactionType> = {
      消费: 'expense', 消费类: 'expense', 支出: 'expense', 商户消费: 'expense',
      退款: 'refund', 退货: 'refund', 收入: 'refund',
      还款: 'repayment', 缴费: 'utility_payment',
      年费: 'annual_fee', 利息: 'interest', 违约金: 'late_fee', 分期手续费: 'installment_fee',
      撤销: 'excluded', 不计收支: 'excluded',
    };
    const type = typeMap[rawType]
      ?? (/还款/.test(rawType) || /还款/.test(combinedMerchant) ? 'repayment'
        : /退款|退货/.test(rawType) ? 'refund'
        : /年费/.test(rawType) ? 'annual_fee'
        : /利息/.test(rawType) ? 'interest'
        : 'expense');
    const rawCategory = readValue(row, ['分类', '交易分类', '类别', 'category']);
    const provided = categoryValues.includes(rawCategory as Category) ? rawCategory as Category : '其他';
    const merchant = merchantLink.text || '未命名商户';
    const decision = type === 'expense' ? classifyExpense(merchant, rules, provided) : undefined;
    return {
      transactionDate: date,
      statementPeriod: previousPeriod.slice(0, 7),
      merchant,
      amountCents,
      type,
      category: decision?.category ?? provided,
      categoryConfidence: decision?.categoryConfidence,
      spendingNature: decision?.spendingNature,
      beneficiary: decision?.beneficiary,
      ...(decision?.subjectId && { subjectId: decision.subjectId, carCategory: decision.carCategory }),
      source: previousSource,
      sourceUrl: merchantLink.url,
    };
  }
  const parsedRows: Array<{ raw: RawImportedRow; parsed: ParsedImportRow; batchId: string }> = [];
  const failures: ImportRowFailure[] = [];
  rows.forEach((raw, index) => {
    if (!Object.values(raw).some(value => String(value ?? '').trim())) return;
    try { parsedRows.push({ raw, parsed: parseRow(raw), batchId }); }
    catch (error) {
      failures.push({ batchId, source, rowNumber: firstRow + index, reason: error instanceof Error ? error.message : '解析失败' });
    }
  });
  return { rows: parsedRows, failures };
}

export function parseImportedRows(rows: RawImportedRow[], settings: AppSettings, source = 'paste', rules: CategoryRule[] = []): ParsedImportRow[] {
  const result = parseImportSource(rows, settings, source, rules);
  const [failure] = result.failures;
  if (failure) throw new Error(`第 ${failure.rowNumber} 行：${failure.reason}`);
  return result.rows.map(row => row.parsed);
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
