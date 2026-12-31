import { describe, expect, it } from 'vitest';
import { DEMO_DATA } from '../storage/demoData';
import { accountBalance } from './accounts';
import { auditJournal } from './auditEngine';
import { commitDrafts, draftErrors, parseSpokenEntries, undoBatch } from './nlpParser';

const date = '2026-12-29';
const data = { ...DEMO_DATA, categoryRules: [{ id: 'learned', pattern: '海岛小馆', category: '餐饮' as const, matchType: 'exact' as const,
  hitCount: 2, spendingNature: 'recurring' as const, beneficiary: 'child' as const, createdAt: date }] };

describe('local multi-clause booking', () => {
  it('rejects a future repayment in both the spoken preview and the entire commit', () => {
    const rows = parseSpokenEntries('星海工资卡工资5000，星海工资卡还星海臻享白金卡50', data, date);
    rows[1].date = '2026-12-30';
    expect(draftErrors(data, rows, date)[1].join()).toMatch(/不能晚于今天/);
    expect(() => commitDrafts(data, rows, 'future', date)).toThrow(/不能晚于今天/);
  });

  it('parses individual actions and decimal 万, including transfer direction and a specific credit bill', () => {
    const rows = parseSpokenEntries('星海工资卡收到工资3.2万，星海工资卡转账5000到云帆储蓄卡。晨光备用卡收到分红320元;父母给晨光备用卡800\n星海工资卡还星海臻享白金卡50.09', data, date);
    expect(rows.map(row => row.amountCents)).toEqual([3200000, 500000, 32000, 80000, 5009]);
    expect(rows.filter(row => row.kind === 'income').map(row => row.incomeType)).toEqual(['salary', 'investment', 'family_gift']);
    expect(rows[1]).toMatchObject({ kind: 'bank_transfer', accountId: 'bank-sea', toAccountId: 'bank-sail' });
    expect(rows[4]).toMatchObject({ kind: 'card_repayment', statementId: 'st-01' });
    expect(draftErrors(data, rows).flat()).toEqual([]);
  });

  it('blocks a whole batch without inheriting accounts and permits an explicitly corrected preview', () => {
    const rows = parseSpokenEntries('星海工资卡工资5000,给爱车加油320；转给云帆储蓄卡10', data, date);
    expect(rows.map(row => row.accountId)).toEqual(['bank-sea', '', '']);
    expect(() => commitDrafts(data, rows, 'test')).toThrow(/资金账户/);
    rows[1].accountId = rows[2].accountId = 'bank-sea';
    const next = commitDrafts(data, rows, 'test');
    expect(next.transactions[next.transactions.length - 1]).toMatchObject({ subjectId: 'car', carCategory: 'energy', category: '出行交通', amountCents: 32000 });
    expect(accountBalance(next, 'bank-sea') - accountBalance(data, 'bank-sea')).toBe(467000);
    expect(() => commitDrafts(next, rows, 'test')).toThrow(/已入账/);
  });

  it('prefers the longest alias but blocks duplicate names, extra accounts and invalid amounts', () => {
    const bank = data.bankAccounts![0];
    const ledger = { ...data, bankAccounts: [...data.bankAccounts!, { ...bank, id: 'short', alias: '工资卡' }, { ...bank, id: 'second', alias: '工资卡' }] };
    const rows = parseSpokenEntries('星海工资卡消费12，工资卡消费10，星海工资卡晨光备用卡消费50，星海工资卡消费-1，星海工资卡消费1.234，星海工资卡消费10元20元，星海工资卡消费0，星海工资卡消费999999999999999999万', ledger, date);
    expect(rows[0].accountId).toBe('bank-sea');
    expect(rows[1].ambiguous).toBe(true);
    expect(draftErrors(ledger, rows).map(errors => !!errors.length)).toEqual([false, true, true, true, true, true, true, true]);
  });

  it('counts learned rules only on commit; undo removes payments, transfers, expenses, hits and income together', () => {
    const rows = parseSpokenEntries('晨光备用卡消费海岛小馆30元，星海工资卡还云帆旅行卡200，星海工资卡收到工资5000', data, date);
    const next = commitDrafts(data, rows, 'quick');
    expect(next.transactions[next.transactions.length - 1]).toMatchObject({ category: '餐饮', spendingNature: 'recurring', beneficiary: 'child' });
    expect(next.categoryRules?.[0].hitCount).toBe(3);
    expect(data.categoryRules[0].hitCount).toBe(2);
    expect(next.repayments.length).toBe(data.repayments.length + 1);
    expect(auditJournal(next)).toEqual([]);
    const restored = undoBatch(next, 'quick');
    for (const key of ['transactions', 'repayments', 'accountTransfers', 'incomeRecords', 'postings'] as const) expect(restored[key]).toEqual(data[key]);
    expect(restored.categoryRules?.[0].hitCount).toBe(2);
  });

  it('rejects two repayments whose combined amount exceeds outstanding debt', () => {
    const rows = parseSpokenEntries('星海工资卡还星海臻享白金卡1000，晨光备用卡还星海臻享白金卡1000', data, date);
    expect(draftErrors(data, rows)[1]).toContain('累计还款超过待还');
    expect(() => commitDrafts(data, rows, 'over')).toThrow(/超过/);
  });
});
