import { checkCents, validateBankDocuments, validatePaymentDate } from './accounts';
import { ASSET_CATEGORIES, CNY_RATES, LIQUIDITY_LEVELS, RISK_LEVELS, toCnyCents, valueHolding } from './assets';
import { auditJournal } from './auditEngine';
import { BENEFIT_CATEGORIES, benefitStatus, RESET_CYCLES } from './benefits';
import { shanghaiToday, validDate } from './businessDate';
import { validateRefundAllocation } from './calculations';
import { withJournal } from './journal';
import { valuePoints } from './points';
import { validateRewardPlan } from './recommendation';
import { BENEFICIARY_LABELS, CAR_CATEGORIES, EMPTY_LEDGER, NATURE_LABELS, type LedgerData } from './types';
import { validatePolicy } from './wealthPolicy';
import { DEFAULT_WORK_BOOK_ID, listWorkBooks, summarizeWorkLedger, validateWorkEntry, WORK_STATUSES } from './workLedger';

const includesKey = (labels: object, key: string) => Object.prototype.hasOwnProperty.call(labels, key);
const text = (value: string) => typeof value === 'string' && !!value.trim();

function checkIds(rows: { id: string }[]) {
  if (!Array.isArray(rows) || rows.some(row => !row || !text(row.id)) || new Set(rows.map(row => row.id)).size !== rows.length) {
    throw new Error('明细缺失或编号重复');
  }
}

function validateWealth(data: LedgerData) {
  const cards = new Set(data.cards.map(row => row.id));
  const pools = data.pointPrograms ?? [];
  const benefits = data.cardBenefits ?? [];
  const rewards = data.cardRewards ?? [];
  for (const rows of [pools, benefits, rewards]) checkIds(rows);
  for (const card of data.cards) if (card.rewardPlan !== undefined) validateRewardPlan(card.rewardPlan);
  for (const pool of pools) {
    if (!text(pool.bankName) || !text(pool.programName) || !text(pool.updatedAt) || !validDate(pool.updatedAt.slice(0, 10))
      || !Array.isArray(pool.linkedCardIds) || pool.linkedCardIds.some(id => !cards.has(id))
      || new Set(pool.linkedCardIds).size !== pool.linkedCardIds.length) throw new Error('积分池字段或关联卡片无效');
    valuePoints(pool, pool.updatedAt);
  }
  for (const item of benefits) {
    if (!text(item.name) || !cards.has(item.cardId) || !BENEFIT_CATEGORIES.includes(item.category) || !RESET_CYCLES.includes(item.resetCycle)
      || typeof item.needBooking !== 'boolean' || typeof item.note !== 'string') throw new Error('权益字段或所属卡片无效');
    benefitStatus(item, item.expiresAt);
  }
  for (const row of rewards) {
    if (!cards.has(row.cardId) || !validDate(row.date) || !Number.isSafeInteger(row.amountCents) || row.amountCents < 0
      || !['cashback', 'redemption', 'benefit'].includes(row.kind) || (row.kind !== 'benefit' && !row.amountCents)
      || (row.kind === 'benefit' && !benefits.some(item => item.id === row.benefitId && item.cardId === row.cardId))
      || (row.kind === 'redemption' && (!Number.isSafeInteger(row.points) || row.points <= 0 || !pools.some(pool => pool.id === row.programId)))) {
      throw new Error('实际收益金额、日期或来源无效');
    }
  }
  if (data.investmentPolicy !== undefined) validatePolicy(data.investmentPolicy);
}

function validatePortfolio(data: LedgerData) {
  const ids = new Set<string>();
  let totalValue = 0;
  let totalCost = 0;
  for (const item of data.assets ?? []) {
    if (!item || ![item.id, item.name, item.platform, item.updatedAt].every(field => typeof field === 'string' && field.trim())
      || ids.has(item.id) || (item.note !== undefined && typeof item.note !== 'string')
      || !includesKey(ASSET_CATEGORIES, item.category) || !includesKey(CNY_RATES, item.currency)
      || !includesKey(RISK_LEVELS, item.riskLevel) || !includesKey(LIQUIDITY_LEVELS, item.liquidity)) throw new Error('备份中的持仓字段无效或编号重复');
    ids.add(item.id);
    if (item.linkedBankAccountId !== undefined && !data.bankAccounts?.some(row => row.id === item.linkedBankAccountId)) {
      throw new Error('持仓绑定的银行账户不存在');
    }
    const holding = valueHolding(item);
    totalValue += holding.valueCnyCents;
    totalCost += holding.costCnyCents;
  }
  if (!Number.isSafeInteger(totalValue) || !Number.isSafeInteger(totalCost)) throw new Error('备份中的资产金额超出安全范围');
  const months = new Set<string>();
  for (const point of data.netWorthSnapshots ?? []) {
    if (!point || !/^\d{4}-(0[1-9]|1[0-2])$/.test(point.month) || months.has(point.month)
      || ![point.totalAssetsCents, point.totalLiabilitiesCents].every(value => Number.isSafeInteger(value) && value >= 0)
      || point.netWorthCents !== point.totalAssetsCents - point.totalLiabilitiesCents) throw new Error('备份中的净资产快照无效或月份重复');
    months.add(point.month);
    if (point.investments !== undefined) {
      checkIds(point.investments);
      for (const item of point.investments) {
        if (!includesKey(CNY_RATES, item.currency)) throw new Error('持仓快照币种无效');
        toCnyCents(item.costCents, item.currency);
        toCnyCents(item.marketValueCents, item.currency);
      }
    }
  }
}

function validateStatements(data: LedgerData, today: string) {
  const cards = new Set(data.cards.map(row => row.id));
  const statements = new Map(data.statements.map(row => [row.id, row]));
  for (const row of data.statements) {
    if (!cards.has(row.cardId)) throw new Error('账单关联的信用卡不存在');
    checkCents(row.statementBalanceCents);
    if (row.deductedRepaymentCents !== undefined && (checkCents(row.deductedRepaymentCents) < 0
      || row.deductedRepaymentCents > row.statementBalanceCents)) throw new Error('账单导入还款抵扣金额无效');
    checkCents(row.minimumPaymentCents);
    if (row.remainingAmountAsOfCents !== undefined) checkCents(row.remainingAmountAsOfCents);
    if (!validDate(row.dueDate) || !validDate(`${row.statementPeriod}-01`)
      || (row.balanceAsOf !== undefined && !validDate(row.balanceAsOf))) throw new Error('账单日期无效');
  }
  for (const payment of data.repayments) {
    validatePaymentDate(payment.paidDate, today);
    if (statements.get(payment.statementId)?.cardId !== payment.cardId) throw new Error('还款与信用卡账单不匹配');
  }
}

function validateTransactions(data: LedgerData) {
  const subjects = new Set(['car']);
  for (const item of data.subjects ?? []) {
    if (!item || typeof item.id !== 'string' || !item.id || subjects.has(item.id) || includesKey(BENEFICIARY_LABELS, item.id)
      || typeof item.name !== 'string' || !item.name.trim()) throw new Error('备份中的实物主体无效或重复');
    subjects.add(item.id);
  }
  for (const item of [...data.transactions, ...(data.categoryRules ?? [])]) {
    if ((item.beneficiary !== undefined && !includesKey(BENEFICIARY_LABELS, item.beneficiary))
      || (item.subjectId !== undefined && !subjects.has(item.subjectId))
      || (item.carCategory !== undefined && (item.subjectId !== 'car' || !includesKey(CAR_CATEGORIES, item.carCategory)))
      || (item.spendingNature !== undefined && !includesKey(NATURE_LABELS, item.spendingNature))) throw new Error('备份中的消费归属无效');
  }
  checkIds(data.transactions);
  const transactions = new Map(data.transactions.map(row => [row.id, row]));
  for (const row of data.transactions) {
    if (!validDate(row.transactionDate)) throw new Error('交易日期无效');
    checkCents(row.amountCents, row.type !== 'excluded');
  }
  const allocated = new Map<string, number>();
  for (const row of data.refundAllocations) {
    const refund = transactions.get(row.refundTransactionId);
    const expense = transactions.get(row.expenseTransactionId);
    if (!refund || !expense) throw new Error('退款分配关联的流水不存在');
    const used = allocated.get(refund.id) ?? 0;
    const deducted = allocated.get(expense.id) ?? 0;
    const result = validateRefundAllocation(refund, expense, checkCents(row.amountCents, true), used, deducted);
    if (!result.valid) throw new Error(result.reason);
    allocated.set(refund.id, used + row.amountCents);
    allocated.set(expense.id, deducted + row.amountCents);
  }
}

function validateWork(data: LedgerData) {
  const books = listWorkBooks(data);
  checkIds(books);
  const bookIds = new Set(books.map(book => book.id));
  for (const row of data.transactions) {
    if ((row.isWorkAdvance !== undefined && typeof row.isWorkAdvance !== 'boolean')
      || (row.isWorkAdvance && (row.type !== 'expense' || !bookIds.has(row.workBookId ?? DEFAULT_WORK_BOOK_ID)))
      || (row.workReimbursementStatus !== undefined && (!row.isWorkAdvance || !includesKey(WORK_STATUSES, row.workReimbursementStatus)))) throw new Error('备份中的单位垫付状态无效');
  }
  const entries = data.workEntries ?? [];
  checkIds(entries);
  for (const entry of entries) validateWorkEntry(entry);
  const expenses = new Map(summarizeWorkLedger(data).expenses.map(row => [row.key, row]));
  const incomes = new Map(data.incomeRecords?.map(row => [row.id, row]));
  const settled = new Set<string>();
  const linkedIncomes = new Set<string>();
  for (const item of entries) {
    const book = item.workBookId ?? DEFAULT_WORK_BOOK_ID;
    if (!bookIds.has(book)) throw new Error('单位账本不存在');
    // Bank settlement and matching a historical advance are independent links.
    if (item.linkedIncomeId !== undefined || item.targetBankAccountId !== undefined) {
      const income = item.linkedIncomeId && incomes.get(item.linkedIncomeId);
      if (!income || item.type !== 'reimbursement_in' || income.incomeType !== 'reimbursement'
        || (item.targetBankAccountId !== undefined && item.targetBankAccountId !== income.accountId)
        || income.amountCents !== item.amountCents || income.date !== item.date || linkedIncomes.has(income.id)) {
        throw new Error('银行报销关联无效或重复');
      }
      linkedIncomes.add(income.id);
    }
    if (item.expenseKey === undefined) continue;
    const expense = expenses.get(item.expenseKey);
    if (item.type !== 'reimbursement_in' || !expense || expense.workBookId !== book || expense.status !== 'reimbursed'
      || item.amountCents !== expense.amountCents || settled.has(item.expenseKey)) throw new Error('报销关联无效或重复');
    settled.add(item.expenseKey);
  }
  for (const expense of expenses.values()) {
    if (expense.status === 'reimbursed' && !settled.has(expense.key)) throw new Error('已报销支出缺少对应的报销入账单');
  }
}

/** Validate the exact journal to be persisted, including restored historical postings. */
export function validateLedger(data: LedgerData, today = shanghaiToday()) {
  if (!data || ![1, 2, 3].includes(data.schemaVersion)) throw new Error('备份版本不受支持，仅支持 schemaVersion 1、2、3');
  for (const key of ['cards', 'transactions', 'statements', 'repayments', 'refundAllocations', 'importBatches'] as const) {
    if (!Array.isArray(data[key])) throw new Error(`备份缺少数组字段：${key}`);
  }
  for (const key of ['assets', 'netWorthSnapshots', 'categoryRules', 'subjects', 'workBooks', 'workEntries',
    'bankAccounts', 'incomeRecords', 'accountTransfers', 'journalEntries', 'postings', 'pointPrograms', 'cardBenefits', 'cardRewards'] as const) {
    if (data[key] !== undefined && !Array.isArray(data[key])) throw new Error(`备份字段须为数组：${key}`);
  }
  if (!data.journalEntries || !data.postings) throw new Error('备份缺少分录或过账行');
  validateBankDocuments(data);
  validateStatements(data, today);
  validateTransactions(data);
  validateWork(data);
  validateWealth(data);
  validatePortfolio(data);
  const [problem] = auditJournal(data);
  if (problem) throw new Error(`备份分录校验失败：${problem.message}`);
}

/** Only v1 predates the journal. Never repair a damaged v2/v3 backup by regenerating it. */
export function normalizeSnapshot(input: LedgerData, today = shanghaiToday()): LedgerData {
  if (!input || ![1, 2, 3].includes(input.schemaVersion)) throw new Error('备份版本不受支持，仅支持 schemaVersion 1、2、3');
  const data = input.schemaVersion === 1 ? withJournal(input) : input;
  validateLedger(data, today);
  // Keep existing key order so export → restore → export is byte-stable.
  const missing = Object.fromEntries(Object.entries(EMPTY_LEDGER).filter(([key]) => !includesKey(data, key)));
  return { ...data, ...missing, schemaVersion: 3 };
}
