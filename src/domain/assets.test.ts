import { describe, expect, it } from 'vitest';
import { DEMO_DATA, DEMO_MONTH, emptyLedger } from '../storage/demoData';
import { IndexedDbRepository } from '../storage/indexedDbRepository';
import { analyzeAssets, calculateNetWorth, toCnyCents, withCurrentSnapshot, type AssetItem } from './assets';
import { periodMonths } from './calculations';
import { EMPTY_LEDGER, type Transaction } from './types';

const cash: AssetItem = {
  id: 'cash', category: 'cash', name: '模拟活期', platform: '云帆', currency: 'CNY', costCents: 20000,
  marketValueCents: 20000, riskLevel: 'low', liquidity: 'high', updatedAt: '2026-12-02',
};
const usd: AssetItem = { ...cash, id: 'usd', currency: 'USD', category: 'securities', riskLevel: 'high', costCents: 10000, marketValueCents: 11000 };
const portfolio = { ...EMPTY_LEDGER, assets: [cash, usd] };

describe('asset values in RMB cents', () => {
  it('rounds each currency once, weights returns by cost, and reconciles all allocation views', () => {
    expect(toCnyCents(107, 'HKD')).toBe(98);
    expect(toCnyCents(108, 'HKD')).toBe(99);
    expect(toCnyCents(1, 'USD')).toBe(7);
    expect(() => toCnyCents(0.5, 'CNY')).toThrow();
    expect(() => toCnyCents(Number.MAX_SAFE_INTEGER, 'USD')).toThrow();
    const result = analyzeAssets(portfolio, DEMO_MONTH);
    expect(result).toMatchObject({ totalAssetsCents: 99200, totalCostCents: 92000, netWorthCents: 99200,
      profitCents: 7200, returnRate: 7200 / 92000, highRiskShare: 79200 / 99200 });
    expect(result.riskAdvice).toContain('超过一半');
    for (const rows of Object.values(result.allocations)) {
      expect(rows.reduce((total, row) => total + row.amountCents, 0)).toBe(99200);
      expect(rows.reduce((total, row) => total + row.share, 0)).toBeCloseTo(1);
    }
  });

  it('uses only credit card remaining balances, deducting payments after a snapshot exactly once', () => {
    const data = { ...EMPTY_LEDGER, statements: DEMO_DATA.statements, repayments: DEMO_DATA.repayments };
    expect(calculateNetWorth(data)).toEqual({ totalAssetsCents: 0, totalLiabilitiesCents: 668600, netWorthCents: -668600 });
    const repayments = [...data.repayments, { ...data.repayments[0], paymentId: 'new', amountCents: 10000, paidDate: '2026-12-15' }];
    expect(calculateNetWorth({ ...data, repayments }).netWorthCents).toBe(-658600);
    repayments[2].evidenceType = 'bank_confirmed';
    expect(calculateNetWorth({ ...data, repayments }).netWorthCents).toBe(-658600);
  });

  it('uses liquid cash only and observed monthly net rigid expenses, excluding discretionary and pending expenses', () => {
    const meal: Transaction = { id: 'food', category: '餐饮', cardId: 'demo', amountCents: 12000, merchant: '晨雾',
      reviewStatus: 'confirmed', sourceStatus: 'imported', transactionDate: '2026-12-01', statementPeriod: '2027-01', type: 'expense' };
    const result = analyzeAssets({ ...portfolio, assets: [...portfolio.assets, { ...cash, id: 'locked', liquidity: 'low' }],
      transactions: [meal, { ...meal, id: 'old', transactionDate: '2026-11-02', spendingNature: 'recurring', amountCents: 10000 },
        { ...meal, id: 'refund', transactionDate: '2027-01-02', type: 'refund', amountCents: 2000 },
        { ...meal, id: 'trip', spendingNature: 'occasional' }, { ...meal, id: 'pending', reviewStatus: 'pending' }],
      refundAllocations: [{ id: 'a', refundTransactionId: 'refund', expenseTransactionId: 'food', amountCents: 2000, createdAt: '' }],
    }, DEMO_MONTH);
    expect(result).toMatchObject({ cashCents: 20000, observedMonths: 2, monthlyRigidCents: 10000, reserveMonths: 2, shortfallCents: 10000 });
    expect(result.reserveAdvice).toContain('¥100.00');
  });

  it('handles zero costs, absent spending and unknown historical values without fabricating personal history', () => {
    const result = analyzeAssets(emptyLedger(), DEMO_MONTH);
    expect(result.reserveMonths).toBeNull();
    expect(result.returnRate).toBeNull();
    expect(result.allocations.category.every(row => row.share === 0)).toBe(true);
    expect(result.trend.filter(point => point.netWorthCents !== null)).toHaveLength(1);
    expect(analyzeAssets({ ...portfolio, assets: [{ ...cash, costCents: 0 }] }, DEMO_MONTH).returnRate).toBeNull();
  });

  it('keeps 24 fictional months and only replaces the current snapshot when holdings change', () => {
    const { assets, netWorthSnapshots } = DEMO_DATA;
    expect(assets).toHaveLength(9);
    expect(new Set(assets!.map(item => item.category)).size).toBe(5);
    expect(netWorthSnapshots!.map(point => point.month)).toEqual(periodMonths(DEMO_MONTH, 24));
    expect(netWorthSnapshots!.every(p => p.netWorthCents === p.totalAssetsCents - p.totalLiabilitiesCents)).toBe(true);
    const expenses = DEMO_DATA.transactions.filter(row => row.type === 'expense');
    expect(expenses.every(item => item.spendingNature && item.beneficiary)).toBe(true);
    expect(new Set(expenses.map(row => row.beneficiary)).size).toBe(6);
    expect(new Set(expenses.map(row => row.spendingNature)).size).toBe(3);
    const changed = { ...EMPTY_LEDGER, statements: DEMO_DATA.statements, repayments: DEMO_DATA.repayments, netWorthSnapshots, assets: [cash] };
    const next = withCurrentSnapshot(changed, DEMO_MONTH);
    expect(next.netWorthSnapshots!.slice(0, 23)).toEqual(netWorthSnapshots!.slice(0, 23));
    expect(analyzeAssets(changed, DEMO_MONTH).trend[23]).toEqual({ month: DEMO_MONTH, ...calculateNetWorth(changed) });
    expect(next.netWorthSnapshots![23].netWorthCents).toBe(20000 - 668600);
    expect(netWorthSnapshots![23].totalAssetsCents).toBeGreaterThan(20000);
  });
});

describe('asset backup and mode isolation', () => {
  it('round-trips updated valuations, keeps the recovery snapshot, and defaults old backups to empty arrays', async () => {
    const demo = new IndexedDbRepository('demo');
    const personal = new IndexedDbRepository('personal');
    await demo.save(portfolio);
    const raw = await demo.exportJson();
    const restored = await demo.importJson(raw, DEMO_DATA);
    expect(restored.diff).toMatchObject({ assetsAdded: 2, assetsRemoved: 9, snapshotCount: 1 });
    expect(restored.data.assets).toEqual(portfolio.assets);
    expect(restored.data.netWorthSnapshots?.[0].netWorthCents).toBe(99200);
    expect(JSON.parse((await demo.getRecoverySnapshot())!).assets).toHaveLength(9);
    const legacy = JSON.stringify({ ...EMPTY_LEDGER, assets: undefined, netWorthSnapshots: undefined });
    expect((await demo.importJson(legacy)).data).toMatchObject({ assets: [], netWorthSnapshots: [] });
    await demo.resetDemo();
    expect((await demo.load()).assets).toHaveLength(9);
    expect(await personal.load()).toMatchObject({ assets: [], netWorthSnapshots: [], transactions: [], merchantRules: {} });
    await expect(personal.resetDemo()).rejects.toThrow();
  });

  it('rejects invalid amounts, duplicate positions and inconsistent snapshots before restore', async () => {
    const repo = new IndexedDbRepository('personal');
    for (const changes of [{ assets: [{ ...cash, marketValueCents: 10.5 }] }, { assets: [cash, cash] },
      { netWorthSnapshots: [{ month: DEMO_MONTH, totalAssetsCents: 100, totalLiabilitiesCents: 0, netWorthCents: 90 }] }]) {
      await expect(repo.importJson(JSON.stringify({ ...portfolio, ...changes }))).rejects.toThrow();
    }
    expect((await repo.load()).assets).toEqual([]);
  });
});
