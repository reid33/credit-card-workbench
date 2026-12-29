import { describe, expect, it } from 'vitest';
import { DEMO_DATA, DEMO_TODAY } from '../storage/demoData';
import { EMPTY_LEDGER } from './types';
import { recommendCards, scenarioMatrix, SCENES } from './recommendation';

const card = DEMO_DATA.cards[0];
const plan = card.rewardPlan!;
const input = { ...SCENES.abroad, scene: 'abroad' as const, channel: '电子钱包' as const };
const ledger = { ...DEMO_DATA, cards: [card] };

describe('purchase recommendations', () => {
  it('uses the same ranking for all six shortcuts and live quotes, excluding archived and unconfigured cards', () => {
    const matrix = scenarioMatrix(DEMO_DATA, DEMO_TODAY);
    expect(matrix).toHaveLength(6);
    expect(matrix.map(row => row.first.card.id)).toEqual(['card-sea', 'card-lake', 'card-morning', 'card-north', 'card-cloud', 'card-grove']);
    for (const row of matrix) {
      expect(row.first.card.id).not.toBe(row.backup.card.id);
      expect(row.backup.reasons.length).toBeGreaterThan(0);
      expect(row.first.netCents).toBe(recommendCards(DEMO_DATA, { scene: row.scene, ...SCENES[row.scene] }, DEMO_TODAY).first.netCents);
    }
    expect(recommendCards({ ...EMPTY_LEDGER, cards: [{ ...card, status: 'archived' }, { ...card, rewardPlan: undefined }] }, input, DEMO_TODAY).first).toBeUndefined();
  });

  it('combines three capped layers, whole-step point earnings, channel fee and FX cost in RMB cents', () => {
    const data = { ...ledger, cards: [{ ...card, rewardPlan: { ...plan, pointsPerYuan: 12 } }] };
    expect(recommendCards(data, input, DEMO_TODAY).first).toMatchObject({ amountRmbCents: 92000, grossRmbCents: 4048,
      earnedPoints: 11040, pointsCents: 2000, feeRmbCents: 2760, fxCostCents: 920, netCents: 2368, netRate: 2368 / 92000 });
    expect(recommendCards(ledger, input, DEMO_TODAY).first.pointsCents).toBe(0);
    expect(recommendCards(ledger, { ...input, channel: '直接刷卡' }, DEMO_TODAY).first)
      .toMatchObject({ grossRmbCents: 2208, feeRmbCents: 0, mobile: undefined });
  });

  it('explains exhausted bonuses, fee inversion and insufficient available credit without recommending over-limit cards', () => {
    const exhausted = { ...card, rewardPlan: { ...plan, world: { ...plan.world, limitCents: 0 }, mobile: { ...plan.mobile, limitCents: 0 } } };
    const result = recommendCards({ ...ledger, cards: [exhausted] }, input, DEMO_TODAY);
    expect(result.first.netCents).toBe(-3312);
    expect(result.first.reasons.join()).toContain('超限');
    expect(result.pitfall).toContain('倒挂');
    const over = recommendCards({ ...ledger, cards: [{ ...card, creditLimitCents: 290599 }] }, input, DEMO_TODAY);
    expect(over.first).toBeUndefined();
    expect(over.ranking[0].reasons.join()).toContain('超出');
  });

  it('rejects fractional cents, non-positive amounts and invalid plan rates', () => {
    for (const amountCents of [0, -1, 1.5]) expect(() => recommendCards(ledger, { ...input, amountCents }, DEMO_TODAY)).toThrow();
    expect(() => recommendCards({ ...ledger, cards: [{ ...card, rewardPlan: { ...plan, fxBps: -1 } }] }, input, DEMO_TODAY)).toThrow();
  });
});
