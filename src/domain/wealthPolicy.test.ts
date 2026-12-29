import { describe, expect, it } from 'vitest';
import { DEMO_DATA, DEMO_MONTH } from '../storage/demoData';
import { analyzeAssets, toCnyCents, withCurrentSnapshot } from './assets';
import { accountBalance, familyCashFlow } from './accounts';
import { EMPTY_LEDGER } from './types';
import { analyzePolicy, validatePolicy, wealthAttribution } from './wealthPolicy';

const policy = DEMO_DATA.investmentPolicy!;
const stock = { ...DEMO_DATA.assets![3], costCents: 10000, marketValueCents: 10000 };
const old = withCurrentSnapshot({ ...EMPTY_LEDGER, assets: [stock] }, '2026-11');

describe('wealth attribution', () => {
  it('includes month-end bank balances exactly once across all 24 demo snapshots and bridges December without a discontinuity', () => {
    const history = DEMO_DATA.netWorthSnapshots!;
    expect(history).toHaveLength(24);
    for (const [index, point] of history.entries()) {
      const banks = DEMO_DATA.bankAccounts!.reduce((sum, row) => sum + accountBalance(DEMO_DATA, row.id, `${point.month}-31`), 0);
      const market = point.investments!.reduce((sum, item) => sum + toCnyCents(item.marketValueCents, item.currency), 0);
      expect(point.totalAssetsCents).toBe(banks + 3112000 + market);
      expect(point.totalLiabilitiesCents).toBeGreaterThanOrEqual(0);
      expect(point.netWorthCents).toBe(point.totalAssetsCents - point.totalLiabilitiesCents);
      if (index) {
        const change = point.netWorthCents - history[index - 1].netWorthCents;
        expect(change).toBeGreaterThan(0);
        expect(change).toBeLessThan(2200000);
      }
    }
    expect(wealthAttribution(DEMO_DATA, DEMO_MONTH).unexplainedCents).toBe(0);
  });

  it('counts matched foreign holdings at constant cost, keeping new money in the residual', () => {
    const assets = [{ ...stock, marketValueCents: 9900 }, { ...stock, id: 'added' }];
    expect(wealthAttribution({ ...old, assets }, DEMO_MONTH)).toEqual({ openingCents: 72000, closingCents: 143280,
      investmentChangeCents: -720, unexplainedCents: 72000, comparableCount: 1, surplusCents: 0 });
    expect(wealthAttribution({ ...old, assets: [{ ...stock, costCents: 9900, marketValueCents: 9900 }] }, DEMO_MONTH))
      .toMatchObject({ investmentChangeCents: 0, unexplainedCents: -720 });
  });

  it('does not invent openings, interpolate missing months or treat legacy differences as yield', () => {
    expect(wealthAttribution(old, '2027-01')).toMatchObject({ openingCents: null, unexplainedCents: null });
    const history = [{ month: '2026-11', totalAssetsCents: 10, netWorthCents: 10, totalLiabilitiesCents: 0 }];
    expect(wealthAttribution({ ...old, netWorthSnapshots: history }, DEMO_MONTH))
      .toMatchObject({ openingCents: 10, investmentChangeCents: 0, unexplainedCents: 71990 });
  });

  it('balances the bridge with the existing family net cash flow excluding internal transfers', () => {
    const result = wealthAttribution(DEMO_DATA, DEMO_MONTH);
    expect(result.surplusCents).toBe(familyCashFlow(DEMO_DATA, DEMO_MONTH).surplusCents);
    expect(result.comparableCount).toBe(7);
    expect(result.openingCents! + result.surplusCents + result.investmentChangeCents + result.unexplainedCents!).toBe(result.closingCents);
  });
});

describe('investment policy', () => {
  it('uses percentage points for each bucket including zero targets and suppresses meaningless empty deviations', () => {
    const assets = [{ ...stock, currency: 'CNY' as const, marketValueCents: 4000 },
      { ...DEMO_DATA.assets![1], marketValueCents: 2800 }, { ...DEMO_DATA.assets![7], marketValueCents: 3200 }];
    const result = analyzePolicy(analyzeAssets({ ...EMPTY_LEDGER, assets }, DEMO_MONTH), policy);
    expect(result.rows.map(row => row.deviation)).toEqual([8, -10, 0, 2, 0]);
    expect(result.advice).toContain('权益');
    expect(result.reserveGapCents).toBeNull();
    expect(analyzePolicy(analyzeAssets(EMPTY_LEDGER, DEMO_MONTH), policy).rows.every(row => row.deviation === null)).toBe(true);
  });
  it('validates exact totals, units, reserve and principles', () => {
    for (const patch of [{ reserveMonths: 0 }, { principles: [' '] }, { targetBps: { ...policy.targetBps, cash: 1999 } },
      { targetBps: { ...policy.targetBps, cash: -100, other: 2100 } }]) expect(() => validatePolicy({ ...policy, ...patch })).toThrow();
    const report = analyzeAssets(DEMO_DATA, DEMO_MONTH);
    expect(analyzePolicy({ ...report, cashCents: 1000, monthlyRigidCents: 800 }, policy).reserveGapCents).toBe(3800);
  });
});
