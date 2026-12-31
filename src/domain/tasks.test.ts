import { describe, expect, it } from 'vitest';
import { DEMO_DATA, DEMO_TODAY } from '../storage/demoData';
import { annualCardValues } from './cardValue';
import { annualFeeOverview, cardAnnualFeeHeadline, generateTasks, resolveAnnualFeePolicy } from './tasks';
import { EMPTY_LEDGER, type Card, type LedgerData } from './types';

const today = DEMO_TODAY;
const statement = DEMO_DATA.statements[1];
const ids = (data: LedgerData) => generateTasks(data, today).map(row => row.id);

describe('annual fee policy and headline', () => {
  const card: Card = { id: 'test', bankName: '星海银行', cardName: '星海卡', last4: '1234', creditLimitCents: 0,
    status: 'active', tags: [], themeColor: '#000', annualFeeMonth: 1 };
  const progress = { target: 6, completed: 4, updatedAt: today };

  it.each([2025, undefined])('expires completed progress in a new year (stored year: %s)', waiverProgressYear => {
    const tracked = { ...card, waiverProgressYear, waiverManualProgress: { completed: 12, target: 12, updatedAt: '2025-12-31' } };
    expect(cardAnnualFeeHeadline(tracked, '2025-12-31').status).toBe('waived');
    const nextYear = '2026-01-01';
    expect(annualFeeOverview([tracked], nextYear).urgent[0].headline).toMatchObject({ status: 'action_needed',
      gap: null, badge: expect.stringContaining('本周期未核对') });
    const ledger = { ...EMPTY_LEDGER, cards: [tracked] };
    expect(generateTasks(ledger, nextYear)).toMatchObject([{ id: 'waiver:test', title: expect.stringContaining('待更新') }]);
    expect(annualCardValues(ledger, '2026', nextYear)[0].waiverGap).toBeNull();
  });

  it.each(['终免', '终身免', '有效期内免年费', '免年费', '无需年费', '无年费'])('recognizes legacy free text: %s', waiverRuleText => {
    const legacy = { ...card, waiverRuleText: `  ${waiverRuleText}  ` };
    expect(resolveAnnualFeePolicy(legacy)).toBe('lifetime_free');
    expect(cardAnnualFeeHeadline({ ...legacy, annualFeeCents: 0 })).toMatchObject({
      status: 'lifetime_free', badge: '有效期免年费 ✓', gap: null,
    });
  });

  it.each(['消费满 12 笔免年费', '刷 6 次免次年', '刷 ６ 享终免', '达标后终身免', '年消费 5000 元免年费',
    '积分抵扣年费，达标无需年费', '消费后有效期内免年费', '首年免年费'])('keeps conditional waivers actionable: %s', waiverRuleText => {
    for (const annualFeeCents of [undefined, 0]) {
      const legacy = { ...card, annualFeeCents, waiverRuleText };
      expect(resolveAnnualFeePolicy(legacy)).toBe('waivable');
      const tracked = { ...legacy, waiverManualProgress: progress };
      expect(cardAnnualFeeHeadline(tracked, today)).toMatchObject({ status: 'action_needed', gap: 2 });
      expect(ids({ ...EMPTY_LEDGER, cards: [tracked] })).toEqual(['waiver:test']);
    }
  });

  it('honors an explicit policy even when an unpriced legacy rule looks conditional', () => {
    const legacy = { ...card, waiverRuleText: '消费满 12 笔免年费', waiverManualProgress: progress };
    expect(resolveAnnualFeePolicy({ ...legacy, annualFeePolicy: 'rigid' })).toBe('rigid');
    const free: Card = { ...legacy, annualFeePolicy: 'lifetime_free' };
    expect(cardAnnualFeeHeadline(free).status).toBe('lifetime_free');
    expect(ids({ ...EMPTY_LEDGER, cards: [free] })).toEqual([]);
  });

  it('never infers a free card from just a zero fee, a month or whitespace', () => {
    expect(resolveAnnualFeePolicy(card)).toBe('unknown');
    expect(cardAnnualFeeHeadline({ ...card, annualFeeCents: 0, waiverRuleText: '  ' })).toMatchObject({ status: 'unknown', gap: null });
    expect(resolveAnnualFeePolicy({ ...card, waiverManualProgress: progress })).toBe('waivable');
    expect(resolveAnnualFeePolicy({ ...card, annualFeeCents: 58000, waiverRuleText: '刷满 6 笔免年费' })).toBe('waivable');
  });

  it('distinguishes a fixed charge from a waivable fee without known progress', () => {
    expect(cardAnnualFeeHeadline({ ...card, annualFeeCents: 88000 })).toMatchObject({
      status: 'rigid', badge: '刚性年费 ¥880', gap: null,
    });
    expect(resolveAnnualFeePolicy({ ...card, annualFeeCents: 88000, waiverRuleText: '刚性年费' })).toBe('rigid');
    expect(cardAnnualFeeHeadline({ ...card, annualFeePolicy: 'rigid' }).badge).toBe('刚性年费');
    const waivable = { ...card, waiverRuleText: '刷满 6 笔' };
    expect(cardAnnualFeeHeadline(waivable)).toMatchObject({ status: 'action_needed', detail: '刷满 6 笔', gap: null });
    expect(cardAnnualFeeHeadline({ ...waivable, waiverManualProgress: { ...progress, target: 0 } }).gap).toBeNull();
    expect(ids({ ...EMPTY_LEDGER, cards: [waivable] })).toEqual([]);
  });

  it('uses the explicit policy over legacy wording and keeps the task consistent with the numeric gap', () => {
    const waivable: Card = { ...card, waiverRuleText: '消费满 6 笔免年费', annualFeePolicy: 'waivable', waiverManualProgress: progress };
    expect(resolveAnnualFeePolicy(waivable)).toBe('waivable');
    expect(cardAnnualFeeHeadline(waivable, today).badge).toBe('还差 2 笔免年费');
    const priced = { ...waivable, annualFeeCents: 58000 };
    expect(cardAnnualFeeHeadline(priced, today)).toMatchObject({ status: 'action_needed', badge: '还差 2 笔免 ¥580', gap: 2 });
    const [task] = generateTasks({ ...EMPTY_LEDGER, cards: [priced] }, today);
    expect(task).toMatchObject({ id: 'waiver:test', reason: expect.stringContaining('还差 2 笔免 ¥580') });
    for (const completed of [6, 7]) {
      const done = { ...priced, waiverManualProgress: { ...progress, completed } };
      expect(cardAnnualFeeHeadline(done, today)).toMatchObject({ status: 'waived', badge: '已刷满免年费 ✓', gap: 0 });
      expect(ids({ ...EMPTY_LEDGER, cards: [done] })).toEqual([]);
    }
  });

  it('keeps amount-based progress in yuan and the fee in cents', () => {
    const amount = { ...card, waiverRuleText: '年消费满 100 元', annualFeeCents: 58050,
      waiverManualProgress: { ...progress, target: 100, completed: 98.8 } };
    expect(cardAnnualFeeHeadline(amount, today)).toMatchObject({ gap: 1.2, badge: '还差 1.2 元免 ¥580.50',
      detail: expect.stringContaining('98.8 元 / 100 元') });
  });

  it.each(['lifetime_free', 'rigid'] as const)('ignores stale progress for %s without suppressing real costs or debt', annualFeePolicy => {
    const updated = { ...card, annualFeePolicy, annualFeeCents: 58000, waiverRuleText: '6 次刷免', waiverManualProgress: progress };
    const data: LedgerData = { ...EMPTY_LEDGER, cards: [updated], statements: [{ ...statement, cardId: card.id, dueDate: today }],
      transactions: [{ ...DEMO_DATA.transactions[0], cardId: card.id, type: 'annual_fee', transactionDate: today, amountCents: 58000 }] };
    expect(resolveAnnualFeePolicy(updated)).toBe(annualFeePolicy);
    expect(ids(data)).toEqual([`due:${statement.id}`, `annual_fee:${card.id}`]);
    expect(annualCardValues(data, '2026', today)[0]).toMatchObject({ waiverGap: null, waiverDifficulty: 0, netCostCents: 58000 });
  });
});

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
    const cards = [{ ...DEMO_DATA.cards[1], annualFeePolicy: 'lifetime_free' as const }];
    const due = (dueDate: string) => generateTasks({ ...EMPTY_LEDGER, cards, statements: [{ ...statement, dueDate }] }, today);
    expect(due('2026-12-28')[0].priority).toBe('P0');
    expect(due(today)[0].priority).toBe('P1');
    expect(due('2027-01-05')[0].priority).toBe('P1');
    expect(due('2027-01-06')).toEqual([]);
    const payment = { ...DEMO_DATA.repayments[0], cardId: statement.cardId, statementId: statement.id, paidDate: today, amountCents: 470000 };
    const data = { ...EMPTY_LEDGER, cards, statements: [statement], repayments: [payment] };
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
