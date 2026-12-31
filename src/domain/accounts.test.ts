import { describe, expect, it } from 'vitest';
import { DEMO_DATA, emptyLedger } from '../storage/demoData';
import { IndexedDbRepository } from '../storage/indexedDbRepository';
import { accountBalance, addIncome, addTransfer, familyCashFlow, reconcileAccount } from './accounts';
import { analyzeAssets, calculateNetWorth } from './assets';
import { auditLedger } from './auditEngine';
import { shanghaiToday } from './businessDate';
import { bankCode, cardCode } from './journal';
import { WORK_ACCOUNT, type AccountTransfer, type IncomeRecord } from './types';
import { summarizeWorkLedger } from './workLedger';

const date = '2026-12-29';
const [a, b] = DEMO_DATA.bankAccounts!;
const base = { ...emptyLedger(), bankAccounts: [a, b], cards: DEMO_DATA.cards, statements: DEMO_DATA.statements };
const payment: AccountTransfer = { id: 'pay', date, fromAccountId: a.id, toAccountId: 'card-sea', amountCents: 10001,
  kind: 'card_repayment', linkedStatementId: 'st-01', note: '' };
const salary: IncomeRecord = { id: 'salary', date, accountId: a.id, amountCents: 100000, incomeType: 'salary', source: '虚构工资', note: '' };

describe('bank documents, cash flow and vouchers', () => {
  it('uses Shanghai midnight for the payment cutoff, including when linking a prior declaration', () => {
    const before = shanghaiToday(new Date('2026-12-28T15:59:59Z'));
    const after = shanghaiToday(new Date('2026-12-28T16:00:00Z'));
    expect(before).toBe('2026-12-28');
    expect(after).toBe(date);
    expect(() => addTransfer(base, payment, before)).toThrow(/不能晚于今天/);
    const paid = addTransfer(base, payment, after);
    expect(() => addTransfer({ ...base, repayments: paid.repayments }, paid.accountTransfers![0], before)).toThrow(/不能晚于今天/);
  });

  it('posts one balanced pair per document, including both sides of a bank transfer', () => {
    const data = addTransfer(addIncome(base, salary), { id: 'move', date, fromAccountId: a.id, toAccountId: b.id,
      amountCents: 101, kind: 'bank_transfer', note: '' });
    expect(data.journalEntries).toHaveLength(2);
    expect(data.postings?.map(p => [p.accountCode, p.debitCents, p.creditCents])).toEqual([
      [bankCode(a.id), 100000, 0], ['income:salary', 0, 100000], [bankCode(b.id), 101, 0], [bankCode(a.id), 0, 101],
    ]);
    expect(accountBalance(data, a.id)).toBe(a.openingBalanceCents + 99899);
    expect(accountBalance(data, b.id)).toBe(b.openingBalanceCents + 101);
    expect(() => addIncome(data, salary)).toThrow(/重复/);
    expect(() => addTransfer(data, { ...data.accountTransfers![0], id: 'bad', toAccountId: a.id })).toThrow(/同一/);
  });

  it('reduces bank cash and statement debt exactly once, with no net worth or consumption change', () => {
    const before = calculateNetWorth(base);
    const next = addTransfer(base, payment);
    expect(next.journalEntries).toHaveLength(1);
    expect(next.postings?.map(row => row.accountCode)).toEqual([cardCode('card-sea'), bankCode(a.id)]);
    expect(next.repayments[0].paymentId).toBe(next.accountTransfers![0].linkedPaymentId);
    expect(calculateNetWorth(next)).toEqual({ totalAssetsCents: before.totalAssetsCents - 10001,
      totalLiabilitiesCents: before.totalLiabilitiesCents - 10001, netWorthCents: before.netWorthCents });
    expect(familyCashFlow(next, '2026-12')).toMatchObject({ incomeCents: 0, expenseCents: 0, savingsRate: null });
    expect(() => addTransfer(next, { ...next.accountTransfers![0], id: 'second' })).toThrow(/已关联/);
    expect(() => addTransfer(base, { ...payment, amountCents: 198601 })).toThrow(/超过/);
    expect(() => addTransfer(base, { ...payment, date: '2026-12-12' })).toThrow(/快照/);
  });

  it('attaches an existing credit declaration without creating a second repayment', () => {
    const paid = addTransfer(base, payment);
    const declared = { ...base, repayments: paid.repayments };
    expect(() => addTransfer(declared, { ...payment, id: 'second' })).toThrow(/补关联/);
    const linked = addTransfer(declared, paid.accountTransfers![0]);
    expect(linked.repayments).toHaveLength(1);
    expect(calculateNetWorth(linked)).toEqual(calculateNetWorth(paid));
  });

  it('uses realized income, net personal spending and dated bank cash; work money is separate', () => {
    const personal = { ...DEMO_DATA.transactions[0], cardId: a.id, transactionDate: date, amountCents: 24000 };
    const data = { ...base, transactions: [personal, { ...personal, id: 'refund', type: 'refund' as const, amountCents: 4000 },
      { ...personal, id: 'work', amountCents: 1300, isWorkAdvance: true }],
      refundAllocations: [{ id: 'x', createdAt: date, refundTransactionId: 'refund', expenseTransactionId: personal.id, amountCents: 4000 }],
      assets: [DEMO_DATA.assets![2]] };
    const paid = addIncome(addIncome(data, salary), { ...salary, id: 'work-in', incomeType: 'reimbursement', amountCents: 1300 }, 'card:work');
    const funded = addTransfer(paid, { id: 'fund', fromAccountId: WORK_ACCOUNT, toAccountId: a.id, date, amountCents: 1000, kind: 'work_deposit', note: '' });
    const next = addIncome(funded, { ...salary, id: 'div', date: '2026-11-01', incomeType: 'investment', amountCents: 2000 });
    expect(familyCashFlow(next, '2026-12')).toMatchObject({ incomeCents: 100000, expenseCents: 20000, surplusCents: 80000, savingsRate: 0.8 });
    expect(familyCashFlow(next, '2026').incomeCents).toBe(102000);
    expect(accountBalance(next, a.id)).toBe(a.openingBalanceCents + 83000);
    expect(reconcileAccount(next, { ...a, reconciledBalanceCents: a.openingBalanceCents + 2000 }).status).toBe('pass');
    expect(summarizeWorkLedger(next)).toMatchObject({ pendingCents: 0, reimbursedCents: 1300, balanceCents: 1000 });
    expect(next.postings?.filter(row => row.accountCode === WORK_ACCOUNT && row.creditCents === 1300)).toHaveLength(1);
    expect(auditLedger(next, date).checks.find(row => row.id === 'work')?.issues).toEqual([]);
  });

  it('deduplicates linked assets in totals, liquid reserves and allocations, including a bank-only portfolio', () => {
    const item = { ...DEMO_DATA.assets![0], linkedBankAccountId: a.id };
    const result = analyzeAssets({ ...base, assets: [item, { ...item, id: 'mirror' }] }, '2026-12');
    expect(result.totalAssetsCents).toBe(a.openingBalanceCents + b.openingBalanceCents);
    expect(result.cashCents).toBe(a.openingBalanceCents);
    expect(result.profitCents).toBe(0);
    expect(result.allocations.category[0].amountCents).toBe(result.totalAssetsCents);
    expect(calculateNetWorth(base).netWorthCents).toBe(result.netWorthCents);
  });
});

describe('backup schema', () => {
  it('migrates a real v1 shape without bank fields, preserving legacy rows and exporting v3', async () => {
    const repo = new IndexedDbRepository('personal');
    const legacy = { schemaVersion: 1, cards: [base.cards[0]], transactions: [DEMO_DATA.transactions[0]], statements: [], repayments: [],
      refundAllocations: [], merchantRules: {}, importBatches: [], settings: base.settings, updatedAt: date };
    const { data } = await repo.importJson(JSON.stringify(legacy));
    expect(data).toMatchObject({ schemaVersion: 3, bankAccounts: [], incomeRecords: [], accountTransfers: [], transactions: legacy.transactions });
    expect(JSON.parse(await repo.exportJson())).toEqual(data);
    const restored = await repo.importJson(await repo.exportJson(DEMO_DATA));
    expect(restored.data.accountTransfers).toEqual(DEMO_DATA.accountTransfers);
    expect(restored.data.postings).toEqual(DEMO_DATA.postings);
  });

  it('rejects malformed money, broken vouchers and unknown versions before replacing user data', async () => {
    const repo = new IndexedDbRepository('personal');
    const ok = addIncome(base, salary);
    for (const patch of [{ schemaVersion: 4 }, { incomeRecords: [{ ...salary, amountCents: 1.5 }] },
      { bankAccounts: [{ ...a, openingBalanceCents: Number.MAX_SAFE_INTEGER }] }, { postings: ok.postings!.slice(1) }]) {
      await expect(repo.importJson(JSON.stringify({ ...ok, ...patch }))).rejects.toThrow();
    }
    expect((await repo.load()).bankAccounts).toEqual([]);
  });
});
