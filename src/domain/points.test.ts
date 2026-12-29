import { describe, expect, it } from 'vitest';
import { DEMO_DATA, DEMO_TODAY } from '../storage/demoData';
import { calculateNetWorth } from './assets';
import { redeemPoints, valuePoints } from './points';

const pool = DEMO_DATA.pointPrograms![0];
const redemption = { kind: 'redemption' as const, id: 'exchange', programId: pool.id, cardId: pool.linkedCardIds[0],
  date: DEMO_TODAY, amountCents: 1750, points: 10000 };

describe('independent point assets', () => {
  it('rounds the full balance, counts whole steps only and leaves official wealth unchanged', () => {
    expect(valuePoints(pool, DEMO_TODAY)).toMatchObject({ totalCents: 11364, redeemableCents: 10000, expiringLossCents: 2400 });
    expect(valuePoints({ ...pool, balancePoints: 5, valuationPer10kCents: 1000, expiringPoints30d: 0 }, DEMO_TODAY))
      .toMatchObject({ totalCents: 1, redeemableCents: 0 });
    expect(calculateNetWorth(DEMO_DATA)).toEqual(calculateNetWorth({ ...DEMO_DATA, pointPrograms: [] }));
  });

  it('handles undated 30-day estimates, the inclusive expiry day and past tranches', () => {
    expect(valuePoints({ ...pool, expiringDate: undefined }, DEMO_TODAY).atRiskPoints).toBe(12000);
    expect(valuePoints(pool, '2026-12-10').atRiskPoints).toBe(0);
    expect(valuePoints(pool, '2026-12-11').atRiskPoints).toBe(12000);
    expect(valuePoints(pool, '2027-01-10').atRiskPoints).toBe(12000);
    expect(valuePoints(pool, '2027-01-11')).toMatchObject({ availablePoints: 44820, redeemableCents: 8000, expiringLossCents: 0 });
  });

  it('consumes the expiring tranche first and records actual value exactly once', () => {
    const next = redeemPoints(DEMO_DATA, redemption);
    expect(next.pointPrograms![0]).toMatchObject({ balancePoints: 46820, expiringPoints30d: 2000 });
    expect(next.cardRewards?.slice(-1)).toEqual([redemption]);
    expect(pool.balancePoints).toBe(56820);
    expect(() => redeemPoints(next, redemption)).toThrow();
    for (const patch of [{ points: 5000 }, { points: 60000 }, { cardId: 'other' }, { amountCents: 1.2 }]) {
      expect(() => redeemPoints(DEMO_DATA, { ...redemption, ...patch })).toThrow();
    }
  });

  it('rejects invalid steps, impossible expiries and overflow', () => {
    for (const patch of [{ redeemStepPoints: 0 }, { balancePoints: 1 }, { expiringDate: '2027-02-30' },
      { valuationPer10kCents: Number.MAX_SAFE_INTEGER }, { balancePoints: 50000.5 }]) {
      expect(() => valuePoints({ ...pool, ...patch }, DEMO_TODAY)).toThrow();
    }
  });
});
