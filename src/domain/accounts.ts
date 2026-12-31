import { personalExpenses } from './analytics';
import { shanghaiToday, validDate } from './businessDate';
import { calculateStatementRemaining } from './calculations';
import { withJournal } from './journal';
import { sumCents } from './money';
import { addWorkEntry } from './workLedger';
import {
  ACCOUNT_TYPES, INCOME_TYPES, TRANSFER_KINDS, WORK_ACCOUNT,
  type AccountTransfer, type BankAccount, type IncomeRecord, type LedgerData, type RepaymentRecord,
} from './types';

export { validDate };

export function checkCents(amount: number, positive = false) {
  if (!Number.isSafeInteger(amount) || (positive && amount <= 0)) throw new Error('请检查金额：须为有效整数分，发生额须大于零');
  return amount;
}

// The existing transaction key is also used for debit accounts, so all
// spending views and duplicate checks operate on the same instrument ID.
export function spendingAccounts(data: LedgerData) {
  return [...data.cards, ...(data.bankAccounts ?? []).map(row => ({
    id: row.id, bankName: row.bankName, cardName: row.alias, last4: row.last4, themeColor: row.themeColor, status: 'active' as const,
  }))];
}

export interface AccountMovement {
  id: string;
  date: string;
  title: string;
  note?: string;
  changeCents: number;
  transactionId?: string;
}

export function accountMovements(data: LedgerData, accountId: string) {
  const rows: AccountMovement[] = [];
  for (const item of data.incomeRecords ?? []) {
    if (item.accountId === accountId) rows.push({ id: `income:${item.id}`, date: item.date,
      title: `${INCOME_TYPES[item.incomeType]} · ${item.source}`, note: item.note, changeCents: item.amountCents });
  }
  for (const item of data.transactions) {
    if (item.cardId !== accountId || item.type === 'repayment' || item.type === 'excluded') continue;
    rows.push({ id: `transaction:${item.id}`, transactionId: item.id, date: item.transactionDate, title: item.merchant,
      note: item.note, changeCents: item.type === 'refund' ? item.amountCents : -item.amountCents });
  }
  const names = new Map(spendingAccounts(data).map(item => [item.id, item.cardName]));
  for (const item of data.accountTransfers ?? []) {
    const incoming = item.toAccountId === accountId;
    if (!incoming && item.fromAccountId !== accountId) continue;
    const other = incoming ? item.fromAccountId : item.toAccountId;
    rows.push({ id: `transfer:${item.id}`, date: item.date, note: item.note, changeCents: incoming ? item.amountCents : -item.amountCents,
      title: `${TRANSFER_KINDS[item.kind]} · ${incoming ? '来自' : '转至'} ${other === WORK_ACCOUNT ? '单位' : names.get(other) ?? '未知账户'}` });
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date));
}

export function accountBalance(data: LedgerData, accountId: string, asOf?: string) {
  const account = data.bankAccounts?.find(row => row.id === accountId);
  if (!account) throw new Error('找不到资金账户');
  if (asOf && asOf < account.openingDate) return 0;
  return accountMovements(data, accountId).reduce((balance, row) =>
    asOf && row.date > asOf ? balance : checkCents(balance + row.changeCents), account.openingBalanceCents);
}

export function reconcileAccount(data: LedgerData, account: BankAccount) {
  const bookCents = accountBalance(data, account.id, account.reconciledAsOf);
  if (account.reconciledBalanceCents === undefined || !account.reconciledAsOf) {
    return { status: 'unverified' as const, bookCents, differenceCents: null };
  }
  const differenceCents = checkCents(bookCents - account.reconciledBalanceCents);
  return { status: differenceCents ? 'error' as const : 'pass' as const, bookCents, differenceCents };
}

export function familyCashFlow(data: LedgerData, period: string) {
  const income = (data.incomeRecords ?? []).filter(row => row.incomeType !== 'reimbursement' && row.date.startsWith(period));
  const incomeCents = checkCents(sumCents(income.map(row => row.amountCents)));
  const expenseCents = checkCents(sumCents(personalExpenses(data, 'net').effective
    .filter(row => row.transactionDate.startsWith(period)).map(row => row.amountCents)));
  const surplusCents = incomeCents - expenseCents;
  const structure = Object.entries(INCOME_TYPES).filter(([key]) => key !== 'reimbursement').map(([key, label]) => ({
    key, label, amountCents: sumCents(income.filter(row => row.incomeType === key).map(row => row.amountCents)),
  }));
  return { incomeCents, expenseCents, surplusCents, savingsRate: incomeCents ? surplusCents / incomeCents : null, structure };
}

const text = (value: string) => typeof value === 'string' && value.trim().length > 0;
const hasKey = (labels: object, key: string) => Object.prototype.hasOwnProperty.call(labels, key);

function checkUnique(rows: { id: string }[]) {
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row || !text(row.id) || ids.has(row.id)) throw new Error('账户或单据编号缺失或重复');
    ids.add(row.id);
  }
}

export function validateBankDocuments(data: LedgerData) {
  const accounts = data.bankAccounts ?? [];
  const incomes = data.incomeRecords ?? [];
  const transfers = data.accountTransfers ?? [];
  checkUnique([...accounts, ...data.cards, { id: WORK_ACCOUNT }]);
  checkUnique(incomes);
  checkUnique(transfers);
  checkUnique(data.statements);
  checkUnique(data.repayments.map(row => ({ id: row.paymentId })));
  for (const payment of data.repayments) checkCents(payment.amountCents, true);
  checkCents(data.workOpeningCents ?? 0);
  const banks = new Map(accounts.map(row => [row.id, row]));
  const requireBank = (id: string, date: string) => {
    const bank = banks.get(id);
    if (!bank) throw new Error('请选择有效的银行账户');
    if (!validDate(date) || date < bank.openingDate) throw new Error('交易日期无效或早于开户日期');
  };
  for (const row of accounts) {
    if (!text(row.alias) || !text(row.bankName) || !/^#[\da-f]{6}$/i.test(row.themeColor) || typeof row.last4 !== 'string' || !/^\d{4}$/.test(row.last4)
      || !hasKey(ACCOUNT_TYPES, row.accountType) || !validDate(row.openingDate)) throw new Error('请检查账户名称、尾号、类型和开户日期');
    checkCents(row.openingBalanceCents);
    if (row.reconciledBalanceCents !== undefined) checkCents(row.reconciledBalanceCents);
    if (row.reconciledAsOf !== undefined) requireBank(row.id, row.reconciledAsOf);
  }
  for (const row of data.transactions) if (banks.has(row.cardId)) requireBank(row.cardId, row.transactionDate);
  for (const row of [...incomes, ...transfers]) {
    checkCents(row.amountCents, true);
    if (typeof row.note !== 'string' || (row.batchId !== undefined && !text(row.batchId))) throw new Error('请检查单据备注和批次');
  }
  for (const row of incomes) {
    requireBank(row.accountId, row.date);
    if (!text(row.source) || !hasKey(INCOME_TYPES, row.incomeType)) throw new Error('请填写收入类型与来源');
  }
  const linked = new Set<string>();
  for (const row of transfers) {
    if (!hasKey(TRANSFER_KINDS, row.kind)) throw new Error('划转类型无效');
    if (row.fromAccountId === row.toAccountId) throw new Error('不允许转给同一账户');
    if (row.kind === 'work_deposit') {
      if (row.fromAccountId !== WORK_ACCOUNT) throw new Error('备用金应由单位划入');
    } else requireBank(row.fromAccountId, row.date);
    if (row.kind === 'card_repayment') {
      const statement = data.statements.find(item => item.id === row.linkedStatementId);
      const payment = data.repayments.find(item => item.paymentId === row.linkedPaymentId);
      if (!statement || statement.cardId !== row.toAccountId || !data.cards.some(card => card.id === row.toAccountId) || !payment || !paymentMatches(row, payment)
        || linked.has(payment.paymentId)) throw new Error('还款与账单或扣款不一致，或已关联其他扣款');
      linked.add(payment.paymentId);
    } else {
      requireBank(row.toAccountId, row.date);
      if (row.linkedPaymentId || row.linkedStatementId) throw new Error('只有信用卡还款可关联账单');
    }
  }
  for (const row of accounts) {
    accountBalance(data, row.id);
    if (row.reconciledBalanceCents !== undefined) reconcileAccount(data, row);
  }
}

export function paymentMatches(row: AccountTransfer, payment: RepaymentRecord) {
  return row.linkedPaymentId === payment.paymentId && row.linkedStatementId === payment.statementId
    && row.toAccountId === payment.cardId && row.date === payment.paidDate && row.amountCents === payment.amountCents;
}

export function hasUnpairedPayment(data: LedgerData, statementId: string, date: string, amountCents: number) {
  return data.repayments.some(payment => payment.statementId === statementId && payment.paidDate === date && payment.amountCents === amountCents
    && !data.accountTransfers?.some(row => row.linkedPaymentId === payment.paymentId));
}

export function addIncome(data: LedgerData, row: IncomeRecord, expenseKey?: string): LedgerData {
  let next: LedgerData = { ...data, incomeRecords: [...(data.incomeRecords ?? []), row] };
  validateBankDocuments(next);
  if (expenseKey) {
    if (row.incomeType !== 'reimbursement') throw new Error('只有报销可核销垫付');
    next = addWorkEntry(next, { id: `receipt:${row.id}`, date: row.date, title: row.source, amountCents: row.amountCents,
      type: 'reimbursement_in', status: 'received', expenseKey, linkedIncomeId: row.id, note: row.note });
  }
  return withJournal(next);
}

export interface PaymentOptions { amountCents?: number; bankAccountId?: string; note?: string; today?: string }

export function validatePaymentDate(paidDate: string, today = shanghaiToday()) {
  if (!validDate(today) || !validDate(paidDate) || paidDate > today) throw new Error('请检查还款日期，不能晚于今天');
}

export function validatePayment(data: LedgerData, statementId: string, paidDate: string, options: PaymentOptions, reservedCents = 0) {
  validatePaymentDate(paidDate, options.today);
  const statement = data.statements.find(row => row.id === statementId);
  if (!statement || !data.cards.some(card => card.id === statement.cardId)) throw new Error('找不到对应的信用卡账单');
  const remaining = calculateStatementRemaining(statement, data.repayments);
  if (!remaining) throw new Error('该账单已还清，无需重复登记');
  if (statement.remainingAmountAsOfCents !== undefined && statement.balanceAsOf && paidDate <= statement.balanceAsOf) {
    throw new Error('还款日期须晚于账单余额快照，避免重复扣减');
  }
  const amountCents = checkCents(options.amountCents ?? remaining, true);
  if (amountCents > remaining - reservedCents) throw new Error(reservedCents ? '累计还款超过待还' : '还款金额超过当前待还');
  if (options.bankAccountId !== undefined) {
    const bank = data.bankAccounts?.find(row => row.id === options.bankAccountId);
    if (!bank) throw new Error('请选择有效的银行账户');
    if (paidDate < bank.openingDate) throw new Error('还款日期早于开户日期');
    if (hasUnpairedPayment(data, statementId, paidDate, amountCents)) throw new Error('存在同日同额的还款声明，请从账目稽核员补关联扣款');
  }
  return { statement, amountCents, remaining };
}

export function addTransfer(data: LedgerData, transfer: AccountTransfer, today = shanghaiToday()): LedgerData {
  let repayments = data.repayments;
  let row = transfer;
  if (row.kind === 'card_repayment') {
    const statement = data.statements.find(item => item.id === row.linkedStatementId);
    if (!statement || statement.cardId !== row.toAccountId) throw new Error('请选择对应信用卡账单');
    // Link an existing declaration without paying it a second time. New
    // payments must affect the outstanding debt by exactly the amount paid.
    if (row.linkedPaymentId) validatePaymentDate(row.date, today);
    else {
      validatePayment(data, statement.id, row.date, { amountCents: row.amountCents, bankAccountId: row.fromAccountId, today });
      const paymentId = `payment:${row.id}`;
      if (repayments.some(item => item.paymentId === paymentId)) throw new Error('还款编号重复');
      repayments = [...repayments, { paymentId, statementId: statement.id, cardId: statement.cardId, amountCents: row.amountCents,
        paidDate: row.date, evidenceType: 'user_declared', note: row.note, batchId: row.batchId }];
      row = { ...row, linkedPaymentId: paymentId };
    }
  }
  const next = { ...data, repayments, accountTransfers: [...(data.accountTransfers ?? []), row] };
  validateBankDocuments(next);
  return withJournal(next);
}
