import { expect, it } from 'vitest';
import { DEMO_DATA, emptyLedger } from './demoData';
import { IndexedDbRepository } from './indexedDbRepository';

it('migrates a v2 journal without changing bank documents, snapshots, reviews, allocations or work history', async () => {
  const { pointPrograms, cardBenefits, investmentPolicy, cardRewards, ...v2 } = structuredClone(DEMO_DATA);
  v2.schemaVersion = 2;
  for (const card of v2.cards) delete card.rewardPlan;
  for (const snapshot of v2.netWorthSnapshots!) delete snapshot.investments;
  const repo = new IndexedDbRepository('demo');
  const result = await repo.importJson(JSON.stringify(v2));
  expect(result.data).toEqual({ ...v2, schemaVersion: 3, pointPrograms: [], cardBenefits: [], cardRewards: [] });
  expect(result.diff).toMatchObject({ pointProgramCount: 0, benefitCount: 0, investmentPolicyCount: 0 });
  expect(JSON.parse(result.beforeSnapshot)).toMatchObject({ pointPrograms, cardBenefits, investmentPolicy, cardRewards });
  expect(JSON.parse(await repo.exportJson())).toEqual(result.data);
  await expect(repo.importJson(JSON.stringify({ ...v2, postings: undefined }))).rejects.toThrow('过账行');
});

it('previews v3 counts and round-trips all new records without adding samples to personal ledgers', async () => {
  const repo = new IndexedDbRepository('personal');
  const raw = await repo.exportJson(DEMO_DATA);
  expect(await repo.diffBackup(raw)).toMatchObject({ pointProgramCount: 3, benefitCount: 6, investmentPolicyCount: 1, rewardCount: 4 });
  expect(await repo.load()).toMatchObject({ pointPrograms: [], cardBenefits: [], cardRewards: [] });
  expect((await repo.importJson(raw)).data).toEqual(JSON.parse(raw));
  expect(await repo.exportJson()).toBe(raw);
});

it('rejects inconsistent rewards, references, targets and snapshots before touching the active ledger or recovery copy', async () => {
  const repo = new IndexedDbRepository('personal');
  const pool = DEMO_DATA.pointPrograms![0];
  const benefit = DEMO_DATA.cardBenefits![0];
  const initial = emptyLedger();
  await repo.save(initial);
  for (const changes of [{ pointPrograms: [pool, pool] }, { pointPrograms: [{ ...pool, linkedCardIds: ['missing'] }] },
    { cardBenefits: [{ ...benefit, usedCount: 8 }] }, { cardRewards: [{ ...DEMO_DATA.cardRewards![0], amountCents: -1 }] },
    { cardBenefits: null }, { investmentPolicy: { targetBps: {} } },
    { netWorthSnapshots: [{ ...DEMO_DATA.netWorthSnapshots![0], investments: [{ id: 'item', currency: 'CNY', costCents: 1.25 }] }] }]) {
    await expect(repo.importJson(JSON.stringify({ ...DEMO_DATA, ...changes }))).rejects.toThrow();
  }
  expect((await repo.load()).cards).toEqual([]);
  expect(await repo.getRecoverySnapshot()).toBeUndefined();
});
