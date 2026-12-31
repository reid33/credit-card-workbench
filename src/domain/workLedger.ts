import { validDate } from './businessDate';
import { withJournal } from './journal';
import { sumCents } from './money';
import type { IncomeRecord, LedgerData, WorkBook, WorkLedgerEntry, WorkPaymentMethod, WorkStatus } from './types';

export const DEFAULT_WORK_BOOK_ID = 'work-a';
export const DEFAULT_WORK_BOOKS: WorkBook[] = [
  { id: 'work-a', name: '本单位专项账本', kind: 'internal', description: '日常公务备用金、现金/刷卡支出及报销回银行核算' },
  { id: 'work-b', name: '外单位垫付账本', kind: 'external', description: '外单位往来垫付、代付费用与回款核销' },
];

export const WORK_STATUSES: Record<WorkStatus, string> = { pending: '待报销', submitted: '已提交', reimbursed: '已报销入账' };
export const WORK_TYPES = { deposit: '现金收入 / 备用金', expense: '现金或刷卡支出', reimbursement_in: '报销入账 / 回银行' };
export const WORK_PAYMENT_METHODS: Record<WorkPaymentMethod, string> = { cash: '现金', card: '刷卡', bank: '银行账户' };

export function listWorkBooks(data: LedgerData): WorkBook[] {
  const custom = data.workBooks ?? [];
  if (!custom.length) return DEFAULT_WORK_BOOKS;
  const ids = new Set(custom.map(b => b.id));
  return [...custom, ...DEFAULT_WORK_BOOKS.filter(b => !ids.has(b.id))];
}

export function addWorkBook(data: LedgerData, book: { name: string; kind?: WorkBook['kind']; description?: string }): LedgerData {
  const name = book.name.trim();
  if (!name) throw new Error('请填写单位账本名称');
  const existing = listWorkBooks(data);
  if (existing.some(b => b.name === name)) throw new Error('已存在同名单位账本');
  const nextBook: WorkBook = {
    id: `work-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    kind: book.kind ?? 'custom',
    description: book.description?.trim() || undefined,
  };
  return { ...data, workBooks: [...existing, nextBook] };
}

export function removeWorkBook(data: LedgerData, id: string): LedgerData {
  if (id === 'work-a' || id === 'work-b') throw new Error('默认预置的 2 个单位账本不可删除');
  const hasTx = data.transactions.some(t => t.isWorkAdvance && (t.workBookId ?? DEFAULT_WORK_BOOK_ID) === id);
  const hasEntries = (data.workEntries ?? []).some(e => (e.workBookId ?? DEFAULT_WORK_BOOK_ID) === id);
  if (hasTx || hasEntries) throw new Error('该单位账本下仍有流水或往来记录，请先清理后再删除');
  return { ...data, workBooks: listWorkBooks(data).filter(b => b.id !== id) };
}

export function setWorkAdvance(data: LedgerData, id: string, enabled: boolean, workBookId = DEFAULT_WORK_BOOK_ID): LedgerData {
  const target = data.transactions.find(row => row.id === id);
  if (!target || target.type !== 'expense') throw new Error('仅普通消费可划入单位');
  if (enabled && !listWorkBooks(data).some(book => book.id === workBookId)) throw new Error('所选单位账本不存在');
  if (Boolean(target.isWorkAdvance) === enabled && (!enabled || (target.workBookId ?? DEFAULT_WORK_BOOK_ID) === workBookId)) return data;
  const transactions = data.transactions.map(row => {
    if (row !== target) return row;
    if (enabled) return { ...row, isWorkAdvance: true, workBookId, workReimbursementStatus: row.workReimbursementStatus ?? ('pending' as const) };
    const { isWorkAdvance, workBookId: _wb, workReimbursementStatus, ...original } = row;
    return original;
  });
  const entries = data.workEntries ?? [];
  const key = `card:${id}`;
  const workEntries = enabled
    ? entries.map(item => item.expenseKey === key ? { ...item, workBookId } : item)
    : entries.filter(item => item.expenseKey !== key);
  const next = { ...data, transactions, workEntries };
  summarizeWorkLedger(next);
  return withJournal(next);
}

function workExpenses(data: LedgerData, workBookId?: string) {
  const matchBook = (id?: string) => !workBookId || (id ?? DEFAULT_WORK_BOOK_ID) === workBookId;
  const cards = data.transactions
    .filter(row => row.type === 'expense' && row.isWorkAdvance && matchBook(row.workBookId))
    .map(row => ({
      key: `card:${row.id}`, id: row.id, workBookId: row.workBookId ?? DEFAULT_WORK_BOOK_ID,
      date: row.transactionDate, title: row.merchant, amountCents: row.amountCents,
      status: row.workReimbursementStatus ?? 'pending', paymentMethod: 'card' as WorkPaymentMethod,
      cardId: row.cardId, note: row.note,
    }));
  const manual = (data.workEntries ?? [])
    .filter(item => item.type === 'expense' && matchBook(item.workBookId))
    .map(item => ({
      key: `manual:${item.id}`, id: item.id, workBookId: item.workBookId ?? DEFAULT_WORK_BOOK_ID,
      date: item.date, title: item.title, amountCents: item.amountCents,
      status: item.status === 'received' ? 'pending' as const : item.status,
      paymentMethod: item.paymentMethod ?? ('cash' as WorkPaymentMethod),
      cardId: undefined, note: item.note,
    }));
  return [...cards, ...manual].sort((a, b) => b.date.localeCompare(a.date));
}

export function summarizeWorkLedger(data: LedgerData, workBookId?: string) {
  // A bank receipt already assigned to any book must not fall back to work-a.
  const entries = data.workEntries ?? [];
  const linked = new Set(entries.map(row => row.linkedIncomeId));
  const matchBook = (id?: string) => !workBookId || (id ?? DEFAULT_WORK_BOOK_ID) === workBookId;
  const expenses = workExpenses(data, workBookId);
  const receipts = entries.filter(item => item.type !== 'expense' && matchBook(item.workBookId));
  // Bank-level standalone reimbursement/deposit rows default to work-a when scoped.
  if (!workBookId || workBookId === DEFAULT_WORK_BOOK_ID) {
    for (const row of data.incomeRecords ?? []) {
      if (row.incomeType === 'reimbursement' && !linked.has(row.id)) receipts.push({
        id: `income:${row.id}`, workBookId: DEFAULT_WORK_BOOK_ID, date: row.date, type: 'reimbursement_in',
        paymentMethod: 'bank', targetBankAccountId: row.accountId, title: row.source, amountCents: row.amountCents, status: 'received', note: row.note,
      });
    }
    for (const row of data.accountTransfers ?? []) {
      if (row.kind === 'work_deposit') receipts.push({
        id: `transfer:${row.id}`, workBookId: DEFAULT_WORK_BOOK_ID, date: row.date, type: 'deposit',
        paymentMethod: 'bank', title: '单位备用金划入', amountCents: row.amountCents, status: 'received', note: row.note,
      });
    }
  }
  receipts.sort((a, b) => b.date.localeCompare(a.date));
  const sum = (rows: { amountCents: number }[]) => sumCents(rows.map(row => row.amountCents));
  const depositCents = sum(receipts.filter(item => item.type === 'deposit'));
  const expenseCents = sum(expenses);
  const cashExpenseCents = sum(expenses.filter(row => row.paymentMethod === 'cash'));
  const cardExpenseCents = sum(expenses.filter(row => row.paymentMethod !== 'cash'));
  const pendingCents = sum(expenses.filter(row => row.status !== 'reimbursed'));
  const standalone = sum(receipts.filter(item => item.type === 'reimbursement_in' && !item.expenseKey));
  const reimbursedCents = expenseCents - pendingCents + standalone;
  const incomeCents = depositCents + reimbursedCents;
  if (expenses.some(row => !Number.isSafeInteger(row.amountCents) || row.amountCents <= 0)
    || ![expenseCents, incomeCents].every(Number.isSafeInteger)) throw new Error('单位往来金额无效或超出安全范围');
  const openingCents = (!workBookId || workBookId === DEFAULT_WORK_BOOK_ID) ? (data.workOpeningCents ?? 0) : 0;
  const balanceCents = incomeCents - expenseCents - openingCents;
  if (!Number.isSafeInteger(balanceCents)) throw new Error('单位期末余额超出安全范围');
  return {
    expenses, receipts, openingCents, depositCents, expenseCents, cashExpenseCents, cardExpenseCents,
    reimbursedCents, pendingCents, incomeCents, balanceCents,
  };
}

export function validateWorkEntry(item: WorkLedgerEntry) {
  if (!item || typeof item.id !== 'string' || !item.id || typeof item.title !== 'string' || !item.title.trim()
    || !validDate(item.date) || !Object.prototype.hasOwnProperty.call(WORK_TYPES, item.type)
    || (item.type === 'expense' ? !Object.prototype.hasOwnProperty.call(WORK_STATUSES, item.status) : item.status !== 'received')
    || (item.note !== undefined && typeof item.note !== 'string')) throw new Error('请检查单位往来日期、名称和状态');
  if (!Number.isSafeInteger(item.amountCents) || item.amountCents <= 0) throw new Error('金额必须为正整数分');
}

export function setWorkStatus(data: LedgerData, key: string, status: WorkStatus, date: string, receipt?: WorkLedgerEntry): LedgerData {
  const row = workExpenses(data).find(item => item.key === key);
  if (!row) throw new Error('未找到单位垫付记录');
  if (row.status === status) {
    if (receipt) throw new Error('该笔垫付已报销');
    return data;
  }
  const transactions = data.transactions.map(item => key === `card:${item.id}` ? { ...item, workReimbursementStatus: status } : item);
  const workEntries = (data.workEntries ?? []).filter(item => item.expenseKey !== key)
    .map(item => key === `manual:${item.id}` ? { ...item, status } : item);
  let incomeRecords = data.incomeRecords ?? [];
  if (status === 'reimbursed') {
    let linkedIncomeId = receipt?.linkedIncomeId;
    if (receipt?.targetBankAccountId && !linkedIncomeId) {
      const bank = data.bankAccounts?.find(b => b.id === receipt.targetBankAccountId);
      if (!bank) throw new Error('所选回款银行账户不存在');
      linkedIncomeId = `reimb-${receipt.id}`;
      const bankIncome: IncomeRecord = {
        id: linkedIncomeId,
        date: receipt.date,
        accountId: bank.id,
        incomeType: 'reimbursement',
        source: receipt.title,
        amountCents: receipt.amountCents,
        note: `单位报销回银行（不计入家庭真实收入）${receipt.note ? ` · ${receipt.note}` : ''}`,
      };
      incomeRecords = [...incomeRecords, bankIncome];
    }
    const payment: WorkLedgerEntry = receipt
      ? { ...receipt, workBookId: row.workBookId, linkedIncomeId }
      : { id: `receipt:${key}`, workBookId: row.workBookId, type: 'reimbursement_in', expenseKey: key,
          title: `报销 · ${row.title}`, date, amountCents: row.amountCents, status: 'received' };
    validateWorkEntry(payment);
    if (workEntries.some(item => item.id === payment.id)) throw new Error('报销入账编号重复');
    if (payment.type !== 'reimbursement_in' || payment.expenseKey !== key || payment.amountCents !== row.amountCents) throw new Error('报销须与所选垫付全额匹配');
    workEntries.push(payment);
  }
  const next = { ...data, transactions, workEntries, incomeRecords };
  summarizeWorkLedger(next);
  return withJournal(next);
}

export function addWorkEntry(data: LedgerData, item: WorkLedgerEntry): LedgerData {
  validateWorkEntry(item);
  const entries = data.workEntries ?? [];
  if (entries.some(row => row.id === item.id)) throw new Error('该笔往来已记录');
  if (item.expenseKey) return setWorkStatus(data, item.expenseKey, 'reimbursed', item.date, item);
  let incomeRecords = data.incomeRecords ?? [];
  let savedItem = item;
  if (item.type === 'reimbursement_in' && item.targetBankAccountId && !item.linkedIncomeId) {
    const bank = data.bankAccounts?.find(b => b.id === item.targetBankAccountId);
    if (!bank) throw new Error('所选回款银行账户不存在');
    const linkedIncomeId = `reimb-${item.id}`;
    incomeRecords = [...incomeRecords, {
      id: linkedIncomeId,
      date: item.date,
      accountId: bank.id,
      incomeType: 'reimbursement',
      source: item.title,
      amountCents: item.amountCents,
      note: `单位报销回银行（不计入家庭真实收入）${item.note ? ` · ${item.note}` : ''}`,
    }];
    savedItem = { ...item, linkedIncomeId };
  }
  const next = { ...data, workEntries: [...entries, savedItem], incomeRecords };
  summarizeWorkLedger(next);
  return withJournal(next);
}
