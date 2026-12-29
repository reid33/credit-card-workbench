import { addIncome, addTransfer, hasUnpairedPayment, validDate, validateBankDocuments } from './accounts';
import { calculateStatementRemaining } from './calculations';
import { appendTransactions, categoryRules, classifyExpense } from './categoryLearner';
import { withJournal } from './journal';
import { parseMoneyToCents } from './money';
import { INCOME_TYPES, TRANSFER_KINDS, WORK_ACCOUNT, type AccountTransfer, type IncomeRecord, type LedgerData, type Transaction } from './types';

export type DraftKind = 'unknown' | 'expense' | 'income' | AccountTransfer['kind'];
export interface BookingDraft {
  raw: string;
  date: string;
  kind: DraftKind;
  accountId: string;
  toAccountId: string;
  statementId: string;
  amountCents: number | null;
  description: string;
  incomeType: IncomeRecord['incomeType'];
  ambiguous?: boolean;
}

export function parseSpokenAmount(input: string) {
  const value = input.normalize('NFKC').trim().replace(/[元块]$/, '').trim();
  if (!/^\d+(?:\.\d{1,2})?万?$/.test(value)) return null;
  const amount = parseMoneyToCents(value.replace(/万$/, '')) * (value.endsWith('万') ? 10000 : 1);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

// Scan each clause independently. Consume the longest alias at a position
// before looking for amounts or verbs (e.g. 工资卡 is not a salary payment).
function instruments(text: string, data: LedgerData) {
  const names = [
    ...(data.bankAccounts ?? []).map(row => ({ id: row.id, name: row.alias, last4: row.last4, card: false })),
    ...data.cards.filter(row => row.status === 'active').map(row => ({ id: row.id, name: row.cardName, last4: row.last4, card: true })),
  ].flatMap(row => [row.name, `尾号${row.last4}`].map(name => ({ ...row, name: name.normalize('NFKC').trim() })))
    .filter(row => row.name).sort((a, b) => b.name.length - a.name.length);
  const matches: { id: string; card: boolean; index: number }[] = [];
  let rest = '';
  for (let i = 0; i < text.length;) {
    const first = names.find(item => text.startsWith(item.name, i));
    if (!first) { rest += text[i++]; continue; }
    const ambiguous = names.some(item => item.name === first.name && item.id !== first.id);
    matches.push({ id: ambiguous ? '' : first.id, card: first.card, index: i });
    rest += ' '.repeat(first.name.length);
    i += first.name.length;
  }
  return { matches, rest };
}

function action(text: string): DraftKind {
  if (/还/.test(text)) return 'card_repayment';
  if (/备用金/.test(text)) return 'work_deposit';
  if (/转/.test(text)) return /理财|券商/.test(text) ? 'brokerage_transfer' : 'bank_transfer';
  if (/收到|入账|到账|工资|月薪|薪水|分红|股息|报销|赠与|赠予|(?:爸妈|父母|长辈|爸爸|妈妈)给/.test(text)) return 'income';
  if (/消费|加油|充电|停车|买了|买|花了|支付|付款|吃饭|打车|购物|喝了|车险|保养/.test(text)) return 'expense';
  return 'unknown';
}

function incomeType(text: string): IncomeRecord['incomeType'] {
  if (/报销/.test(text)) return 'reimbursement';
  if (/工资|月薪|薪水/.test(text)) return 'salary';
  if (/分红|股息/.test(text)) return 'investment';
  if (/赠与|赠予|父母|爸妈|长辈|爸爸|妈妈/.test(text)) return 'family_gift';
  return 'other';
}

export function parseSpokenEntries(text: string, data: LedgerData, date: string): BookingDraft[] {
  return text.normalize('NFKC').split(/[,。;\r\n]+|\.(?!\d)/).map(part => part.trim()).filter(Boolean).map(raw => {
    const { matches, rest } = instruments(raw, data);
    const kind = action(rest);
    const amounts = rest.match(/[+负\-]?\s*[\d.]+\s*万?\s*[元块]?/g) ?? [];
    const unsupported = /\d\s*(?:十|百|千|亿|角|毛|分(?!红)|[kKwW])|(?:负|[-+−])\s*[¥￥]?\s*\d/.test(rest);
    const amountCents = amounts.length === 1 && !unsupported ? parseSpokenAmount(amounts[0].replace(/\s/g, '')) : null;
    const description = rest.replace(amounts[0] ?? '', '').replace(/^(?:\s|用|从|在|通过|收到|买了|消费|支付|付款|花了)+/, '').trim() || raw;
    const banks = matches.filter(item => !item.card);
    const cards = matches.filter(item => item.card);
    let accountId = matches.length === 1 ? matches[0].id : '';
    let toAccountId = '';
    let statementId = '';
    let ambiguous = matches.some(item => !item.id);
    if (kind === 'card_repayment') {
      accountId = banks.length === 1 ? banks[0].id : '';
      const statements = cards.length === 1 ? data.statements.filter(row => row.cardId === cards[0].id
        && calculateStatementRemaining(row, data.repayments) > 0) : [];
      if (statements.length === 1) statementId = statements[0].id;
      ambiguous ||= banks.length > 1 || cards.length > 1 || statements.length > 1;
    } else if (kind === 'bank_transfer' || kind === 'brokerage_transfer') {
      const verb = rest.indexOf('转');
      ambiguous ||= matches.length > 2 || cards.length > 0;
      accountId = '';
      if (!ambiguous && banks.length === 2) {
        // “B 从 A 转入” / “往 B 从 A 转” explicitly name the source second.
        const reverse = rest.slice(banks[0].index, banks[1].index).includes('从');
        accountId = banks[reverse ? 1 : 0].id;
        toAccountId = banks[reverse ? 0 : 1].id;
      } else if (!ambiguous && banks.length === 1) {
        if ((banks[0].index < verb && !/转入/.test(rest)) || /转出|从/.test(rest)) accountId = banks[0].id;
        else toAccountId = banks[0].id;
      }
    } else {
      ambiguous ||= matches.length > 1;
      if (cards.length && kind !== 'expense') accountId = '';
    }
    return { raw, date, kind, accountId, toAccountId, statementId, amountCents, description, incomeType: incomeType(rest), ambiguous };
  });
}

export function expenseDecision(data: LedgerData, merchant: string) {
  const decision = classifyExpense(merchant, categoryRules(data));
  if (decision.subjectId || !/加油|充电|爱车|车险|保养|停车/.test(merchant)) return decision;
  const carCategory = /加油|充电/.test(merchant) ? 'energy' : /停车/.test(merchant) ? 'parking'
    : /车险/.test(merchant) ? 'insurance' : /保养/.test(merchant) ? 'maintenance' : 'other';
  return { ...decision, subjectId: 'car', carCategory, spendingNature: decision.spendingNature ?? 'essential' } as typeof decision;
}

// This is also the commit gate. Reserve statement debt across the entire
// preview so two individually valid payments cannot overpay the same bill.
export function draftErrors(data: LedgerData, drafts: BookingDraft[]) {
  const reserved = new Map<string, number>();
  return drafts.map(row => {
    const errors: string[] = [];
    const bank = data.bankAccounts?.find(account => account.id === row.accountId);
    if (row.kind === 'unknown') errors.push('请确认动作');
    if (!row.description.trim()) errors.push('请补充摘要');
    if (!validDate(row.date)) errors.push('日期无效');
    if (!row.amountCents || row.amountCents < 0 || !Number.isSafeInteger(row.amountCents)) errors.push('金额异常或不唯一');
    if (!bank && !(row.kind === 'expense' && data.cards.some(card => card.id === row.accountId))) {
      errors.push(row.ambiguous ? '资金账户有歧义，请选择' : '缺少资金账户');
    } else if (bank && row.date < bank.openingDate) errors.push('早于开户日期');
    if (row.kind === 'income' && !Object.prototype.hasOwnProperty.call(INCOME_TYPES, row.incomeType)) errors.push('请确认收入类型');
    if (row.kind === 'bank_transfer' || row.kind === 'brokerage_transfer') {
      const target = data.bankAccounts?.find(item => item.id === row.toAccountId);
      if (!target) errors.push('请选择转入账户');
      else if (target.id === row.accountId) errors.push('不能自转');
      else if (target.openingDate > row.date) errors.push('早于转入账户开户日期');
    }
    if (row.kind === 'card_repayment') {
      const bill = data.statements.find(item => item.id === row.statementId);
      if (!bill) errors.push('请选择信用卡账单');
      else if (row.amountCents && hasUnpairedPayment(data, bill.id, row.date, row.amountCents)) errors.push('已有同日同额还款，请在稽核页补关联');
      else if (bill.balanceAsOf && bill.remainingAmountAsOfCents !== undefined && row.date <= bill.balanceAsOf) errors.push('还款须晚于账单快照');
      else if (row.amountCents && row.amountCents > 0) {
        const total = (reserved.get(bill.id) ?? 0) + row.amountCents;
        if (total > calculateStatementRemaining(bill, data.repayments)) errors.push('累计还款超过待还');
        reserved.set(bill.id, total);
      }
    }
    return errors;
  });
}

export function bookingBatches(data: LedgerData) {
  return [...new Set([...data.transactions, ...data.incomeRecords ?? [], ...data.accountTransfers ?? []]
    .flatMap(row => row.batchId ? [row.batchId] : []))];
}

export function commitDrafts(data: LedgerData, drafts: BookingDraft[], batchId: string): LedgerData {
  if (!batchId || !drafts.length || bookingBatches(data).includes(batchId)) throw new Error('批次为空或已入账');
  const errors = draftErrors(data, drafts).flat();
  if (errors.length) throw new Error(errors.join('；'));
  let next = data;
  const expenses: Transaction[] = [];
  drafts.forEach((row, index) => {
    const id = `${batchId}:${index}`;
    const amountCents = row.amountCents!;
    const common = { id, date: row.date, amountCents, batchId, note: row.raw };
    if (row.kind === 'income') {
      next = addIncome(next, { ...common, accountId: row.accountId, incomeType: row.incomeType, source: row.description });
    } else if (row.kind === 'expense') {
      const { ruleId, ...decision } = expenseDecision(data, row.description);
      expenses.push({ ...decision, id, batchId, learnedRuleId: ruleId, cardId: row.accountId, merchant: row.description, amountCents,
        transactionDate: row.date, statementPeriod: row.date.slice(0, 7), type: 'expense', reviewStatus: 'confirmed', sourceStatus: 'imported' });
    } else if (row.kind !== 'unknown' && Object.prototype.hasOwnProperty.call(TRANSFER_KINDS, row.kind)) {
      const statement = row.kind === 'card_repayment' ? data.statements.find(item => item.id === row.statementId) : undefined;
      next = addTransfer(next, { ...common, kind: row.kind, fromAccountId: row.kind === 'work_deposit' ? WORK_ACCOUNT : row.accountId,
        toAccountId: statement?.cardId ?? (row.kind === 'work_deposit' ? row.accountId : row.toAccountId), linkedStatementId: statement?.id });
    } else throw new Error('请确认动作');
  });
  if (expenses.length) next = appendTransactions(next, expenses);
  validateBankDocuments(next);
  return withJournal(next);
}

export function undoBatch(data: LedgerData, batchId: string): LedgerData {
  if (!batchId || !bookingBatches(data).includes(batchId)) throw new Error('找不到该批次');
  const rows = data.transactions.filter(row => row.batchId === batchId);
  const ids = new Set(rows.map(row => row.id));
  if (data.refundAllocations.some(item => ids.has(item.expenseTransactionId) || ids.has(item.refundTransactionId))
    || rows.some(row => row.isWorkAdvance)) throw new Error('请先解除关联退款或撤回单位垫付');
  const hits = new Map<string, number>();
  for (const row of rows) if (row.learnedRuleId) hits.set(row.learnedRuleId, (hits.get(row.learnedRuleId) ?? 0) + 1);
  const next = { ...data, transactions: data.transactions.filter(item => item.batchId !== batchId),
    categoryRules: data.categoryRules?.map(rule => ({ ...rule, hitCount: Math.max(0, rule.hitCount - (hits.get(rule.id) ?? 0)) })),
    incomeRecords: data.incomeRecords?.filter(item => item.batchId !== batchId),
    accountTransfers: data.accountTransfers?.filter(item => item.batchId !== batchId),
    repayments: data.repayments.filter(item => item.batchId !== batchId) };
  validateBankDocuments(next);
  return withJournal(next);
}
