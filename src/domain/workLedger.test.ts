import { describe, expect, it } from 'vitest';
import { analyzeSpending } from './analytics';
import { analyzeEntities } from './entities';
import { calculateMonthlyMetrics } from './calculations';
import { analyzeAssets, calculateNetWorth } from './assets';
import { diagnoseSpending } from './diagnostics';
import { buildFinancialProfile } from './financialProfile';
import { formatCents } from './money';
import { EMPTY_LEDGER, type Transaction, type WorkLedgerEntry } from './types';
import { addWorkEntry, listWorkBooks, setWorkAdvance, setWorkStatus, summarizeWorkLedger } from './workLedger';
import { DEMO_DATA } from '../storage/demoData';
import { IndexedDbRepository } from '../storage';

const card: Transaction = { id: 'x', merchant: '模拟差旅', type: 'expense', transactionDate: '2026-12-15', statementPeriod: '2027-01',
  cardId: 'a', category: '出行交通', subjectId: 'car', amountCents: 120000, reviewStatus: 'confirmed', sourceStatus: 'imported' };
const data = { ...EMPTY_LEDGER, transactions: [card] };
const options = { month: '2026-12', view: 'month', basis: 'gross' } as const;
const date = '2026-12-22';
const fund: WorkLedgerEntry = { id: 'fund', title: '周转金', type: 'deposit', amountCents: 150000, date, status: 'received' };

describe('unit advances', () => {
  it('counts external bank reimbursements once across books and moves the entire settled voucher', () => {
    const bank = DEMO_DATA.bankAccounts![0];
    const initial = setWorkAdvance({ ...data, bankAccounts: [bank] }, 'x', true, 'work-b');
    const receipt = { ...fund, type: 'reimbursement_in' as const, workBookId: 'work-b', targetBankAccountId: bank.id };
    const independent = addWorkEntry(initial, receipt);
    const settled = addWorkEntry(independent, { ...receipt, id: 'linked', expenseKey: 'card:x', amountCents: card.amountCents });
    expect(summarizeWorkLedger(settled, 'work-a').incomeCents).toBe(0);
    const moved = setWorkAdvance(settled, 'x', true, 'work-a');
    expect(moved.workEntries![1]).toEqual({ ...settled.workEntries![1], workBookId: 'work-a' });
    expect(moved.incomeRecords).toEqual(settled.incomeRecords);
    expect(moved.transactions[0].workReimbursementStatus).toBe('reimbursed');
    for (const ledger of [settled, moved]) {
      const totals = listWorkBooks(ledger).map(book => summarizeWorkLedger(ledger, book.id).incomeCents);
      expect(totals.reduce((sum, amount) => sum + amount, 0)).toBe(summarizeWorkLedger(ledger).incomeCents);
      expect(summarizeWorkLedger(ledger).incomeCents).toBe(270000);
      expect(buildFinancialProfile(ledger, date).profile.workBooks.map(book => book.income)).toEqual(totals.map(amount => formatCents(amount)));
    }
  });

  it('removes an advance from all personal reports and restores the same capped net amount, dates and states on withdrawal', () => {
    const original = { ...data, transactions: [card, { ...card, id: 'refund', transactionDate: '2027-01-05', type: 'refund' as const, amountCents: 2000 }],
      refundAllocations: [{ id: 'a', expenseTransactionId: 'x', refundTransactionId: 'refund', amountCents: 2000, createdAt: '' }] };
    const next = setWorkAdvance(original, 'x', true);
    expect(calculateMonthlyMetrics(next, options.month)).toMatchObject({ grossConfirmedCents: 0, netCents: 0, categoryTotals: {} });
    for (const basis of ['gross', 'net'] as const) {
      const report = analyzeSpending(next, { ...options, basis });
      expect(report.count).toBe(0);
      expect(report.large.transactions).toHaveLength(0);
      expect(diagnoseSpending(report).rating).toBe('待评估');
      expect(analyzeEntities(next, 2026, basis).entities.every(item => item.lifetimeCents === 0)).toBe(true);
    }
    expect(analyzeAssets(next, options.month).reserveMonths).toBeNull();
    const restored = setWorkAdvance(next, 'x', false);
    expect(restored.transactions).toEqual(original.transactions);
    expect(analyzeSpending(restored, { ...options, basis: 'net' }).comparison.amountCents).toBe(118000);
    expect(() => setWorkAdvance(original, 'refund', true)).toThrow();
  });

  it('excludes unverified work advances from personal queues without changing review or credit card debt', () => {
    const next = setWorkAdvance(DEMO_DATA, 'tx-04', true);
    expect(calculateMonthlyMetrics(next, '2026-12').pendingCount).toBe(1);
    expect(analyzeSpending(next, options).large.transactions.find(row => row.id === 'tx-04')).toBeUndefined();
    expect(calculateNetWorth(next)).toEqual(calculateNetWorth(DEMO_DATA));
    expect(next.transactions.find(row => row.id === 'tx-04')?.reviewStatus).toBe('pending');
  });

  it('settles once, handles both signs of the balance, and reverses the linked receipt when withdrawn', () => {
    let next = addWorkEntry(setWorkAdvance(data, 'x', true), fund);
    next = addWorkEntry(next, { ...fund, id: 'm', type: 'expense', amountCents: 40001, status: 'pending' });
    expect(summarizeWorkLedger(next)).toMatchObject({ depositCents: 150000, expenseCents: 160001, pendingCents: 160001, balanceCents: -10001 });
    next = setWorkStatus(next, 'card:x', 'submitted', date);
    expect(next.transactions[0].workReimbursementStatus).toBe('submitted');
    expect(summarizeWorkLedger(next).pendingCents).toBe(160001);
    next = setWorkStatus(next, 'card:x', 'reimbursed', date);
    next = setWorkStatus(next, 'card:x', 'reimbursed', date);
    expect(summarizeWorkLedger(next)).toMatchObject({ incomeCents: 270000, reimbursedCents: 120000, pendingCents: 40001, balanceCents: 109999 });
    expect(next.workEntries).toHaveLength(3);
    const receipt: WorkLedgerEntry = { ...fund, type: 'reimbursement_in', id: 'r', amountCents: 40001, expenseKey: 'manual:m' };
    expect(() => addWorkEntry(next, { ...receipt, amountCents: 40000 })).toThrow();
    next = addWorkEntry(next, receipt);
    expect(() => addWorkEntry(next, { ...receipt, id: 'r2' })).toThrow();
    expect(summarizeWorkLedger(next)).toMatchObject({ pendingCents: 0, balanceCents: 150000 });
    expect(summarizeWorkLedger(setWorkAdvance(next, 'x', false))).toMatchObject({ reimbursedCents: 40001, balanceCents: 150000 });
    expect(() => addWorkEntry(next, { ...fund, id: 'bad', amountCents: 1.5 })).toThrow();
  });

  it('round-trips the five fictional records and rejects duplicate settlement links', async () => {
    const repo = new IndexedDbRepository('demo');
    const result = await repo.importJson(await repo.exportJson(DEMO_DATA));
    const work = summarizeWorkLedger(result.data);
    expect(work.expenses.length + work.receipts.length).toBe(5);
    expect(work).toMatchObject({ incomeCents: 238000, reimbursedCents: 138000, pendingCents: 110100, balanceCents: -10100 });
    const entries = DEMO_DATA.workEntries!;
    await expect(repo.importJson(JSON.stringify({ ...DEMO_DATA, workEntries: [...entries, { ...entries[1], id: 'copy' }] }))).rejects.toThrow();
  });
});
