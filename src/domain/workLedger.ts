import { sumCents } from './money';
import type { LedgerData, WorkLedgerEntry, WorkStatus } from './types';

export const WORK_STATUSES: Record<WorkStatus, string> = { pending: '待报销', submitted: '已提交', reimbursed: '已报销入账' };
export const WORK_TYPES = { deposit: '单位存款 / 备用金', reimbursement_in: '报销入账', expense: '手工单位支出' };

export function setWorkAdvance(data: LedgerData, id: string, enabled: boolean): LedgerData {
  const target = data.transactions.find(row => row.id === id);
  if (!target || target.type !== 'expense') throw new Error('仅普通消费可划入单位');
  if (Boolean(target.isWorkAdvance) === enabled) return data;
  const transactions = data.transactions.map(row => {
    if (row !== target) return row;
    if (enabled) return { ...row, isWorkAdvance: true, workReimbursementStatus: 'pending' as const };
    const { isWorkAdvance, workReimbursementStatus, ...original } = row;
    return original;
  });
  const next = { ...data, transactions, workEntries: (data.workEntries ?? []).filter(item => item.expenseKey !== `card:${id}`) };
  summarizeWorkLedger(next);
  return next;
}

function workExpenses(data: LedgerData) {
  const cards = data.transactions.filter(row => row.type === 'expense' && row.isWorkAdvance).map(row => ({
    key: `card:${row.id}`, id: row.id, date: row.transactionDate, title: row.merchant, amountCents: row.amountCents,
    status: row.workReimbursementStatus ?? 'pending', cardId: row.cardId, note: row.note,
  }));
  const manual = (data.workEntries ?? []).filter(item => item.type === 'expense').map(item => ({
    key: `manual:${item.id}`, id: item.id, date: item.date, title: item.title, amountCents: item.amountCents,
    status: item.status === 'received' ? 'pending' as const : item.status, cardId: undefined, note: item.note,
  }));
  return [...cards, ...manual].sort((a, b) => b.date.localeCompare(a.date));
}

export function summarizeWorkLedger(data: LedgerData) {
  const expenses = workExpenses(data);
  const receipts = (data.workEntries ?? []).filter(item => item.type !== 'expense');
  const linked = new Set(receipts.map(row => row.linkedIncomeId));
  for (const row of data.incomeRecords ?? []) {
    if (row.incomeType === 'reimbursement' && !linked.has(row.id)) receipts.push({ id: `income:${row.id}`,
      date: row.date, type: 'reimbursement_in', title: row.source, amountCents: row.amountCents, status: 'received', note: row.note });
  }
  for (const row of data.accountTransfers ?? []) {
    if (row.kind === 'work_deposit') receipts.push({ id: `transfer:${row.id}`, date: row.date, type: 'deposit',
      title: '单位备用金划入', amountCents: row.amountCents, status: 'received', note: row.note });
  }
  receipts.sort((a, b) => b.date.localeCompare(a.date));
  const sum = (rows: { amountCents: number }[]) => sumCents(rows.map(row => row.amountCents));
  const depositCents = sum(receipts.filter(item => item.type === 'deposit'));
  const expenseCents = sum(expenses);
  const pendingCents = sum(expenses.filter(row => row.status !== 'reimbursed'));
  // A linked receipt documents the status change; it is not a second inflow.
  const standalone = sum(receipts.filter(item => item.type === 'reimbursement_in' && !item.expenseKey));
  const reimbursedCents = expenseCents - pendingCents + standalone;
  const incomeCents = depositCents + reimbursedCents;
  if (expenses.some(row => !Number.isSafeInteger(row.amountCents) || row.amountCents <= 0)
    || ![expenseCents, incomeCents].every(Number.isSafeInteger)) throw new Error('单位往来金额无效或超出安全范围');
  // Positive opening balance is an amount owed to us; the UI shows available funds (opposite sign).
  const openingCents = data.workOpeningCents ?? 0;
  const balanceCents = incomeCents - expenseCents - openingCents;
  if (!Number.isSafeInteger(balanceCents)) throw new Error('单位期末余额超出安全范围');
  return { expenses, receipts, openingCents, depositCents, expenseCents, reimbursedCents, pendingCents, incomeCents, balanceCents };
}

export function validateWorkEntry(item: WorkLedgerEntry) {
  if (!item || typeof item.id !== 'string' || !item.id || typeof item.title !== 'string' || !item.title.trim()
    || typeof item.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.date) || !Number.isFinite(Date.parse(item.date))
    || new Date(item.date).toISOString().slice(0, 10) !== item.date || !Object.prototype.hasOwnProperty.call(WORK_TYPES, item.type)
    || (item.type === 'expense' ? !Object.prototype.hasOwnProperty.call(WORK_STATUSES, item.status) : item.status !== 'received')
    || (item.note !== undefined && typeof item.note !== 'string')) throw new Error('请检查单位往来日期、名称和状态');
  if (!Number.isSafeInteger(item.amountCents) || item.amountCents <= 0) throw new Error('金额必须为正整数分');
}

// The status action and the receipt form share one full-settlement path.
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
  if (status === 'reimbursed') {
    const payment: WorkLedgerEntry = receipt ?? { id: `receipt:${key}`, type: 'reimbursement_in', expenseKey: key,
      title: `报销 · ${row.title}`, date, amountCents: row.amountCents, status: 'received' };
    validateWorkEntry(payment);
    if (workEntries.some(item => item.id === payment.id)) throw new Error('报销入账编号重复');
    if (payment.type !== 'reimbursement_in' || payment.expenseKey !== key || payment.amountCents !== row.amountCents) throw new Error('报销须与所选垫付全额匹配');
    workEntries.push(payment);
  }
  const next = { ...data, transactions, workEntries };
  summarizeWorkLedger(next);
  return next;
}

export function addWorkEntry(data: LedgerData, item: WorkLedgerEntry): LedgerData {
  validateWorkEntry(item);
  const entries = data.workEntries ?? [];
  if (entries.some(row => row.id === item.id)) throw new Error('该笔往来已记录');
  if (item.expenseKey) return setWorkStatus(data, item.expenseKey, 'reimbursed', item.date, item);
  const next = { ...data, workEntries: [...entries, item] };
  summarizeWorkLedger(next);
  return next;
}
