import { WORK_ACCOUNT, type JournalEntry, type LedgerData, type Posting } from './types';

export const bankCode = (id: string) => `bank:${id}`;
export const cardCode = (id: string) => `liability:card:${id}`;

// One voucher per economic event. A paired payment / work receipt is evidence
// for the originating document, never a second posting to the bank account.
export function buildJournal(data: LedgerData) {
  const journalEntries: JournalEntry[] = [];
  const postings: Posting[] = [];
  function post(sourceType: JournalEntry['sourceType'], sourceId: string, date: string,
    amount: number, debit: string, credit: string) {
    const id = `${sourceType}:${sourceId}`;
    journalEntries.push({ id, sourceType, sourceId, date, status: 'posted' });
    postings.push({ journalId: id, accountCode: debit, debitCents: amount, creditCents: 0 },
      { journalId: id, accountCode: credit, debitCents: 0, creditCents: amount });
  }
  const banks = new Set(data.bankAccounts?.map(row => row.id));
  for (const row of data.transactions) {
    // Statement imports can contain an informational repayment line. Only a
    // RepaymentRecord (or its paired transfer) changes the liability.
    if (row.type === 'excluded' || row.type === 'repayment') continue;
    const funding = banks.has(row.cardId) ? bankCode(row.cardId) : cardCode(row.cardId);
    const expense = row.isWorkAdvance ? WORK_ACCOUNT : `expense:${row.category}`;
    const refund = row.type === 'refund';
    post('transaction', row.id, row.transactionDate, row.amountCents, refund ? funding : expense, refund ? expense : funding);
  }
  for (const row of data.workEntries ?? []) {
    if (row.linkedIncomeId) continue;
    const out = row.type === 'expense';
    post('work', row.id, row.date, row.amountCents, out ? WORK_ACCOUNT : 'cash:external', out ? 'cash:external' : WORK_ACCOUNT);
  }
  for (const row of data.incomeRecords ?? []) {
    post('income', row.id, row.date, row.amountCents, bankCode(row.accountId),
      row.incomeType === 'reimbursement' ? WORK_ACCOUNT : `income:${row.incomeType}`);
  }
  const linked = new Set<string>();
  for (const row of data.accountTransfers ?? []) {
    const repayment = row.kind === 'card_repayment';
    if (repayment && row.linkedPaymentId) linked.add(row.linkedPaymentId);
    post('transfer', row.id, row.date, row.amountCents, repayment ? cardCode(row.toAccountId) : bankCode(row.toAccountId),
      row.kind === 'work_deposit' ? WORK_ACCOUNT : bankCode(row.fromAccountId));
  }
  for (const row of data.repayments) {
    if (!linked.has(row.paymentId)) post('repayment', row.paymentId, row.paidDate, row.amountCents, cardCode(row.cardId), 'cash:external');
  }
  return { journalEntries, postings };
}

export function withJournal(data: LedgerData): LedgerData {
  const journal = buildJournal(data);
  if (new Set(journal.journalEntries.map(row => row.id)).size !== journal.journalEntries.length) throw new Error('分录来源重复');
  if (journal.postings.some(row => !Number.isSafeInteger(row.debitCents + row.creditCents) || row.debitCents + row.creditCents <= 0)) {
    throw new Error('分录金额须为正整数分');
  }
  return { ...data, ...journal };
}
