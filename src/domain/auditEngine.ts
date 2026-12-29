import { paymentMatches, reconcileAccount, validDate } from './accounts';
import { isOverReviewThreshold, markPossibleDuplicates } from './calculations';
import { needsCategory } from './categoryLearner';
import { bankCode, buildJournal, cardCode } from './journal';
import { formatCents, sumCents } from './money';
import { WORK_ACCOUNT, type LedgerData, type Posting } from './types';
import { summarizeWorkLedger } from './workLedger';

export interface AuditIssue {
  severity: 'error' | 'warning' | 'unverified';
  message: string;
  to: string;
}

const error = (message: string, to: string): AuditIssue => ({ severity: 'error', message, to });
const ledgerLink = (id: string) => `/ledger?transaction=${encodeURIComponent(id)}`;
const bankLink = (id: string) => `/accounts?account=${encodeURIComponent(id)}`;
const workLink = '/entities?tab=work';

function groupLines(lines: Posting[]) {
  const map = new Map<string, Posting[]>();
  for (const line of lines) {
    if (!map.has(line.journalId)) map.set(line.journalId, []);
    map.get(line.journalId)!.push(line);
  }
  return map;
}

function hasPair(lines: Posting[], debit: string, credit: string, amount: number) {
  return lines.length === 2 && debit !== credit
    && lines.some(row => row.accountCode === debit && row.debitCents === amount && row.creditCents === 0)
    && lines.some(row => row.accountCode === credit && row.creditCents === amount && row.debitCents === 0);
}

// Check the stored voucher and its source independently. Merely summing a
// freshly generated balanced pair would miss a dropped or substituted leg.
export function auditJournal(data: LedgerData) {
  const expected = buildJournal(data);
  const documents = new Map(expected.journalEntries.map(row => [row.id, row]));
  const expectedLines = groupLines(expected.postings);
  const actual = groupLines(data.postings ?? []);
  const ids = new Set<string>();
  const sources = new Set<string>();
  const issues: AuditIssue[] = [];
  if (documents.size !== expected.journalEntries.length) issues.push(error('业务单据来源编号重复', '/import'));
  for (const entry of data.journalEntries ?? []) {
    const key = `${entry.sourceType}:${entry.sourceId}`;
    const source = documents.get(key);
    const to = entry.sourceType === 'transaction' ? ledgerLink(entry.sourceId) : entry.sourceType === 'work' ? workLink : '/accounts';
    if (ids.has(entry.id) || sources.has(key)) issues.push(error(`重复分录 · ${key}`, to));
    ids.add(entry.id);
    sources.add(key);
    if (!source) issues.push(error(`孤立分录 · ${key}`, '/import'));
    else if (entry.date !== source.date || entry.status !== 'posted' || entry.id !== source.id) issues.push(error(`分录与来源不符 · ${key}`, to));
    const lines = actual.get(entry.id) ?? [];
    const debit = sumCents(lines.map(row => row.debitCents));
    const credit = sumCents(lines.map(row => row.creditCents));
    const pair = expectedLines.get(key);
    if (debit !== credit || !Number.isSafeInteger(debit) || debit <= 0) issues.push(error(`借贷不平衡 · ${key}`, to));
    else if (pair && !hasPair(lines, pair[0].accountCode, pair[1].accountCode, pair[0].debitCents)) {
      issues.push(error(`科目或金额与原单不符 · ${key}`, to));
    }
  }
  for (const key of documents.keys()) if (!sources.has(key)) issues.push(error(`单据缺少分录 · ${key}`, '/accounts'));
  for (const key of actual.keys()) if (!ids.has(key)) issues.push(error(`孤立过账行 · ${key}`, '/import'));
  return issues;
}

function auditBanks(data: LedgerData) {
  const issues: AuditIssue[] = [];
  if (!data.bankAccounts?.length) issues.push({ severity: 'unverified', message: '尚无银行账户及对账快照', to: '/accounts' });
  for (const account of data.bankAccounts ?? []) {
    const check = reconcileAccount(data, account);
    const to = `${bankLink(account.id)}&reconcile=1`;
    if (check.differenceCents === null) issues.push({ severity: 'unverified', message: `${account.alias} · 未验证，缺少对账快照或日期`, to });
    else if (check.differenceCents !== 0) issues.push(error(`${account.alias} · ${account.reconciledAsOf} 账面 − 对账单 ${formatCents(check.differenceCents, true)}`, to));
  }
  return issues;
}

function auditTransfers(data: LedgerData) {
  const banks = new Set(data.bankAccounts?.map(item => item.id));
  const cards = new Set(data.cards.map(item => item.id));
  const lines = groupLines(data.postings ?? []);
  const issues: AuditIssue[] = [];
  for (const row of data.accountTransfers ?? []) {
    const { fromAccountId: from, toAccountId: to, kind } = row;
    const destination = kind === 'card_repayment' ? cards : banks;
    const debit = kind === 'card_repayment' ? cardCode(to) : bankCode(to);
    const credit = kind === 'work_deposit' ? WORK_ACCOUNT : bankCode(from);
    const link = bankLink(banks.has(from) ? from : to);
    if (from === to) issues.push(error(`${row.date} · 自转 ${row.id}`, link));
    else if (!destination.has(to) || (kind === 'work_deposit' ? from !== WORK_ACCOUNT : !banks.has(from))) {
      issues.push(error(`${row.date} · 转账单边账户缺失 ${row.id}`, link));
    } else if (!Number.isSafeInteger(row.amountCents) || row.amountCents <= 0
      || !hasPair(lines.get(`transfer:${row.id}`) ?? [], debit, credit, row.amountCents)) {
      issues.push(error(`${row.date} · 转账单边缺失或金额不匹配 ${row.id}`, link));
    }
  }
  return issues;
}

function auditPayments(data: LedgerData) {
  const issues: AuditIssue[] = [];
  const matched = new Set<string>();
  const banks = new Set(data.bankAccounts?.map(item => item.id));
  for (const row of data.accountTransfers ?? []) {
    if (row.kind !== 'card_repayment') continue;
    const payment = data.repayments.find(item => item.paymentId === row.linkedPaymentId);
    const bill = data.statements.find(item => item.id === row.linkedStatementId);
    const to = bankLink(row.fromAccountId);
    if (!payment) issues.push(error(`${row.date} · 银行扣款 ${formatCents(row.amountCents)}，信用卡未记还款`, to));
    else {
      if (matched.has(payment.paymentId) || !banks.has(row.fromAccountId) || !bill || bill.cardId !== row.toAccountId || !paymentMatches(row, payment)) {
        issues.push(error(`${row.date} · 还款关联重复或卡片、账单、日期、金额不一致 · ${payment.paymentId}`, to));
      }
      matched.add(payment.paymentId);
    }
  }
  const ids = new Set<string>();
  for (const payment of data.repayments) {
    if (ids.has(payment.paymentId)) issues.push(error(`还款编号重复 · ${payment.paymentId}`, '/cards?tab=statements'));
    ids.add(payment.paymentId);
    if (!matched.has(payment.paymentId)) issues.push(error(`${payment.paidDate} · 信用卡还款 ${formatCents(payment.amountCents)}，缺少银行扣款`,
      `/accounts?payment=${encodeURIComponent(payment.paymentId)}`));
  }
  return issues;
}

function auditWork(data: LedgerData) {
  const issues: AuditIssue[] = [];
  const report = summarizeWorkLedger(data);
  const posted = new Set(data.journalEntries?.filter(row => row.status === 'posted').map(row => row.id));
  const closing = (data.postings ?? []).filter(row => row.accountCode === WORK_ACCOUNT && posted.has(row.journalId))
    .reduce((net, row) => net + row.debitCents - row.creditCents, report.openingCents);
  const expected = report.openingCents + report.expenseCents - report.depositCents - report.reimbursedCents;
  if (closing !== expected) issues.push(error(`期末往来净额 ${formatCents(closing)}，专项应为 ${formatCents(expected)}，差额 ${formatCents(closing - expected, true)}`, workLink));
  const settled = new Set<string>();
  const linked = new Set<string>();
  for (const receipt of report.receipts) {
    if (receipt.linkedIncomeId) {
      const income = data.incomeRecords?.find(item => item.id === receipt.linkedIncomeId);
      if (!income || linked.has(income.id) || income.incomeType !== 'reimbursement' || income.date !== receipt.date
        || income.amountCents !== receipt.amountCents) issues.push(error(`报销与银行入账不符 · ${receipt.title}`, workLink));
      linked.add(receipt.linkedIncomeId);
    }
    if (!receipt.expenseKey) continue;
    const expense = report.expenses.find(row => row.key === receipt.expenseKey);
    if (!expense || receipt.type !== 'reimbursement_in' || expense.status !== 'reimbursed' || receipt.amountCents !== expense.amountCents
      || settled.has(receipt.expenseKey)) issues.push(error(`报销关联缺失、重复或金额不符 · ${receipt.title}`, workLink));
    settled.add(receipt.expenseKey);
  }
  for (const item of report.expenses) if (item.status === 'reimbursed' && !settled.has(item.key)) issues.push(error(`已报销但缺少入账单 · ${item.title}`, workLink));
  return issues;
}

function auditQuality(data: LedgerData, asOf: string) {
  const issues: AuditIssue[] = [];
  const duplicates = markPossibleDuplicates(data.transactions.filter(row => row.type !== 'excluded'));
  for (const row of data.transactions) {
    const flag = (label: string) => issues.push({ severity: 'warning', message: `${label} · ${row.transactionDate} ${row.merchant} ${formatCents(row.amountCents)}`, to: ledgerLink(row.id) });
    if (needsCategory(row)) flag('模糊未归类');
    if (['expense', 'utility_payment'].includes(row.type) && ['pending', 'flagged'].includes(row.reviewStatus)
      && isOverReviewThreshold(row.amountCents, data.settings)) flag('待核实大额');
    if (duplicates.has(row.id) && !row.duplicateReviewed) flag('疑似重复');
  }
  for (const item of data.assets ?? []) {
    if (item.linkedBankAccountId) continue;
    const date = item.updatedAt.slice(0, 10);
    if (!validDate(date) || Date.parse(asOf) - Date.parse(date) > 30 * 86400000) issues.push({ severity: 'warning',
      message: `估值超过 30 天或日期无效 · ${item.name}（${date}）`, to: `/assets?value=${encodeURIComponent(item.id)}` });
  }
  return issues;
}

export function auditLedger(data: LedgerData, asOf: string) {
  const checks = [
    { id: 'journal', title: '复式分录借贷平衡', detail: `${data.journalEntries?.length ?? 0} 笔分录 · 来源唯一、双边金额与科目`, issues: auditJournal(data) },
    { id: 'banks', title: '银行余额与独立快照', detail: `${data.bankAccounts?.length ?? 0} 个账户 · 按各对账日回算`, issues: auditBanks(data) },
    { id: 'transfers', title: '账户互转完整性', detail: '核对转出、转入及双边过账金额', issues: auditTransfers(data) },
    { id: 'payments', title: '信用卡还款勾稽', detail: '银行扣款与信用卡还款逐笔双向匹配', issues: auditPayments(data) },
    { id: 'work', title: '单位垫付往来平衡', detail: '期初 + 垫付 − 备用金 − 报销 = 期末应收', issues: auditWork(data) },
    { id: 'quality', title: '待清理数据质量', detail: '未归类、待核实大额、疑似重复及过期估值', issues: auditQuality(data, asOf) },
  ];
  const issues = checks.flatMap(check => check.issues);
  const count = (severity: AuditIssue['severity']) => issues.filter(issue => issue.severity === severity).length;
  return { checks, passed: checks.filter(check => !check.issues.length).length, errors: count('error'), warnings: count('warning'), unverified: count('unverified') };
}
