import { expect, it } from 'vitest';
import { DEMO_DATA, DEMO_TODAY } from '../storage/demoData';
import { annualCardValues } from './cardValue';
import { EMPTY_LEDGER } from './types';
import { useBenefit } from './benefits';

it('counts only actual annual reward events, keeps potential separate and never reprices historical savings', () => {
  const used = useBenefit(DEMO_DATA, 'lounge', DEMO_TODAY, 'today');
  const data = { ...used, cardBenefits: used.cardBenefits!.map(row => ({ ...row, perceivedValueCents: 1 })) };
  const rows = annualCardValues(data, '2026', DEMO_TODAY);
  expect(rows[0]).toMatchObject({ card: { id: 'card-sea' }, cashbackCents: 12680, savedCents: 13000, netCostCents: 2160,
    netCents: 23520, potentialCents: 10003, waiverGap: 4 });
  expect(rows.find(row => row.card.id === 'card-cloud')).toMatchObject({ redeemedCents: 4500, netCents: -500, review: true });
  expect(annualCardValues(data, '2025', DEMO_TODAY).every(row => row.netCents === 0)).toBe(true);
});

it('deducts recovered charges once, preserves resolved costs and sorts by cost or management burden', () => {
  const data = { ...DEMO_DATA, transactions: DEMO_DATA.transactions.map(row => row.type === 'late_fee' ? { ...row, feeStatus: 'refunded' as const } : row) };
  const costs = annualCardValues(data, '2026', DEMO_TODAY, 'netCostCents');
  expect(costs[0]).toMatchObject({ netCostCents: 8800, netCents: -8800, review: true });
  expect(costs.find(row => row.card.id === 'card-cloud')).toMatchObject({ grossCostCents: 5000, recoveredCents: 5000, netCostCents: 0 });
  const tasks = annualCardValues(data, '2026', DEMO_TODAY, 'taskCount');
  expect(tasks[0].card.id).toBe('card-morning');
  expect(tasks[0].taskCount).toBeGreaterThan(6);
  expect(annualCardValues(data, '2026', DEMO_TODAY, 'waiverDifficulty')[0]).toMatchObject({ card: { id: 'card-north' }, waiverDifficulty: 10 / 12 });
});

it('does not double count a shared point pool, even when splitting odd cents', () => {
  const cards = DEMO_DATA.cards.slice(0, 3);
  const pool = { ...DEMO_DATA.pointPrograms![0], linkedCardIds: cards.map(row => row.id) };
  const rows = annualCardValues({ ...EMPTY_LEDGER, cards, pointPrograms: [pool] }, '2026', DEMO_TODAY, 'potentialCents');
  expect(rows.map(row => row.potentialCents)).toEqual([3334, 3333, 3333]);
  expect(rows.every(row => row.netCents === 0)).toBe(true);
});
