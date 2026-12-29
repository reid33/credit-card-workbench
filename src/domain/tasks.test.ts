import { describe, expect, it } from 'vitest';
import { DEMO_DATA, DEMO_TODAY } from '../storage/demoData';
import { generateTasks } from './tasks';
import { EMPTY_LEDGER, type LedgerData } from './types';

const today = DEMO_TODAY;
const statement = DEMO_DATA.statements[1];
const ids = (data: LedgerData) => generateTasks(data, today).map(row => row.id);

describe('unified task queue', () => {
  it('orders by priority, links exact targets and treats even a half-yuan mismatch as P0', () => {
    const tasks = generateTasks(DEMO_DATA, today);
    expect(tasks.map(row => row.priority)).toEqual(tasks.map(row => row.priority).sort());
    expect(new Set(tasks.map(row => row.id)).size).toBe(tasks.length);
    expect(tasks.filter(row => row.priority === 'P0').map(row => row.amountCents)).toEqual([470000, 198600, 50]);
    expect(tasks.find(row => row.id === 'reconcile:bank-dawn')).toMatchObject({ targetRoute: '/accounts?account=bank-dawn&reconcile=1' });
    expect(tasks.find(row => row.id === 'missing:st-04')).toMatchObject({ priority: 'P2', targetRoute: '/cards?tab=statements&month=2026-12&statement=st-04' });
    expect(ids(EMPTY_LEDGER)).toEqual([]);
  });

  it('distinguishes day zero, day seven, partial debt and a declared vs confirmed payoff', () => {
    const due = (dueDate: string) => generateTasks({ ...EMPTY_LEDGER, statements: [{ ...statement, dueDate }] }, today);
    expect(due('2026-12-28')[0].priority).toBe('P0');
    expect(due(today)[0].priority).toBe('P1');
    expect(due('2027-01-05')[0].priority).toBe('P1');
    expect(due('2027-01-06')).toEqual([]);
    const payment = { ...DEMO_DATA.repayments[0], cardId: statement.cardId, statementId: statement.id, paidDate: today, amountCents: 470000 };
    const data = { ...EMPTY_LEDGER, statements: [statement], repayments: [payment] };
    expect(ids(data)).toEqual(['confirm:st-02']);
    expect(ids({ ...data, repayments: [{ ...payment, evidenceType: 'bank_confirmed' }] })).toEqual([]);
    expect(generateTasks({ ...data, repayments: [{ ...payment, amountCents: 469999 }] }, today)[0].amountCents).toBe(1);
  });

  it('handles the year boundary for waiver progress, and restricts expiry tasks to 30 days', () => {
    const reminders = ids(DEMO_DATA);
    expect(reminders).toEqual(expect.arrayContaining(['waiver:card-grove', 'points:pool-sea', 'benefit:lounge', 'benefit:ride']));
    expect(reminders).not.toContain('benefit:hotel');
    const card = DEMO_DATA.cards[5];
    expect(ids({ ...EMPTY_LEDGER, cards: [{ ...card, status: 'archived' }, { ...card, waiverManualProgress: { completed: 6, target: 6, updatedAt: today } }] })).toEqual([]);
    expect(generateTasks({ ...EMPTY_LEDGER, cards: [card] }, '2026-12-01')).toHaveLength(0);
    expect(generateTasks({ ...EMPTY_LEDGER, cards: [card] }, '2026-12-02')).toHaveLength(1);
  });

  it('keeps independent review actions, ignores checked duplicates, mirrors and valuations exactly 30 days old', () => {
    const rows = DEMO_DATA.transactions.filter(row => ['tx-06', 'tx-07', 'tx-04', 'ambiguous-1'].includes(row.id));
    const data = { ...EMPTY_LEDGER, transactions: rows, assets: DEMO_DATA.assets!.slice(0, 3).map((item, i) => ({ ...item,
      updatedAt: i === 2 ? '2026-11-29' : '2026-11-28' })) };
    expect(ids(data)).toEqual(['category:ambiguous-1', 'duplicate:tx-07', 'review:tx-04', 'valuation:holding-2']);
    expect(ids({ ...data, transactions: rows.map(row => ({ ...row, duplicateReviewed: true })) })).not.toContain('duplicate:tx-07');
    expect(generateTasks(data, today)[3].targetRoute).toBe('/assets?value=holding-2');
  });
});
