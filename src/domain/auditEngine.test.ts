import { describe, expect, it } from 'vitest';
import { DEMO_DATA, emptyLedger } from '../storage/demoData';
import { auditLedger } from './auditEngine';
import type { LedgerData } from './types';

const date = '2026-12-29';
const issues = (id: string, data: LedgerData) => auditLedger(data, date).checks.find(row => row.id === id)!.issues;

describe('independent audit', () => {
  it('has six dimensions and exactly one deliberate bank difference in the fictional ledger', () => {
    const result = auditLedger(DEMO_DATA, date);
    expect(result.checks).toHaveLength(6);
    expect(result).toMatchObject({ errors: 1, passed: 4, unverified: 0 });
    expect(issues('banks', DEMO_DATA)[0].message).toContain('+¥0.50');
  });

  it('detects duplicated, unbalanced and orphaned journal lines and missing document vouchers', () => {
    const data = structuredClone(DEMO_DATA);
    const rows = data.journalEntries!;
    rows.push({ ...rows[0] });
    rows[1].sourceId = 'orphan';
    data.postings![0].debitCents++;
    data.postings!.push({ ...data.postings![0], journalId: 'other' });
    const messages = issues('journal', data).map(row => row.message).join(' ');
    for (const word of ['重复', '孤立分录', '借贷不平衡', '缺少分录', '孤立过账行']) expect(messages).toContain(word);
  });

  it('never gives full marks without a dated snapshot and accepts an independently recorded zero', () => {
    const bank = { ...DEMO_DATA.bankAccounts![0], openingBalanceCents: 0, reconciledBalanceCents: undefined };
    const ledger = { ...emptyLedger(), bankAccounts: [bank] };
    expect(auditLedger(ledger, date)).toMatchObject({ passed: 5, unverified: 1, errors: 0 });
    expect(auditLedger({ ...ledger, bankAccounts: [{ ...bank, reconciledBalanceCents: 0 }] }, date).passed).toBe(6);
    expect(auditLedger(emptyLedger(), date).unverified).toBe(1);
  });

  it('detects self-transfers, unknown endpoints and incorrect or missing posting legs', () => {
    const data = structuredClone(DEMO_DATA);
    const transfers = data.accountTransfers!;
    transfers[0].toAccountId = transfers[0].fromAccountId;
    transfers[1].fromAccountId = 'unknown';
    transfers[2].amountCents++;
    data.postings = data.postings!.filter(row => row.journalId !== `transfer:${transfers[3].id}` || row.debitCents);
    expect(issues('transfers', data)).toHaveLength(4);
  });

  it('matches repayment in both directions, including date, amount and unique association', () => {
    const data = structuredClone(DEMO_DATA);
    data.repayments.pop();
    data.accountTransfers = data.accountTransfers!.filter(row => row.linkedPaymentId !== 'pay-01');
    const problems = issues('payments', data);
    expect(problems[0].message).toContain('未记还款');
    expect(problems[1].message).toContain('缺少银行扣款');
    const mismatched = structuredClone(DEMO_DATA);
    mismatched.repayments[0].paidDate = date;
    mismatched.repayments[1].amountCents++;
    mismatched.accountTransfers!.push({ ...mismatched.accountTransfers!.slice(-1)[0], id: 'again' });
    expect(issues('payments', mismatched)).toHaveLength(3);
  });

  it('cross-checks unit opening plus advances against receipts and the posted receivable', () => {
    const data = { ...structuredClone(DEMO_DATA), workOpeningCents: 1000 };
    expect(issues('work', data)).toEqual([]);
    data.workEntries![0].amountCents++;
    expect(issues('work', data)[0].message).toContain('差额');
    data.workEntries!.splice(1, 1);
    expect(issues('work', data).some(issue => issue.message.includes('缺少入账单'))).toBe(true);
  });

  it('links each cleanup item to the correct document and uses an exclusive thirty-day limit', () => {
    const data = structuredClone(DEMO_DATA);
    data.assets![1].updatedAt = '2026-11-29';
    data.assets![2].updatedAt = '2026-11-28';
    const rows = issues('quality', data);
    expect(rows.filter(row => row.to.startsWith('/assets'))).toEqual([expect.objectContaining({ to: '/assets?value=holding-3' })]);
    for (const [label, id] of [['疑似重复', 'tx-07'], ['待核实大额', 'tx-04'], ['模糊未归类', 'ambiguous-1']]) {
      expect(rows.some(row => row.message.includes(label) && row.to === `/ledger?transaction=${id}`)).toBe(true);
    }
  });
});
