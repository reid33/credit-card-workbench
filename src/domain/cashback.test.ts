import { describe, expect, it } from 'vitest';
import { calculateCashback, compareCashback, GENERIC_CARDS, MOBILE_2027, PULSE_CLASSIC, type Purchase } from './cashback';

const purchase: Purchase = { amountCents: 92000, currency: 'RMB', channel: '云闪付' };
const exhausted = { ...PULSE_CLASSIC, world: { ...PULSE_CLASSIC.world, usedCents: 10000000 }, mobile: { ...PULSE_CLASSIC.mobile, usedCents: 8000001 } };

describe('Pulse cashback in integer cents', () => {
  it('converts RMB to HKD and stacks 0.4%, 2% and 2% before converting back', () => {
    expect(calculateCashback(purchase)).toMatchObject({ amountHkdCents: 100000, baseHkdCents: 400,
      world: { rewardHkdCents: 2000 }, mobile: { rewardHkdCents: 2000 }, grossHkdCents: 4400,
      grossRmbCents: 4048, netRmbCents: 4048, feeRmbCents: 0, netRate: 0.044 });
  });

  it('clips each spend bonus independently, preserving base rewards on the excess', () => {
    const card = { ...PULSE_CLASSIC, world: { ...PULSE_CLASSIC.world, usedCents: 9970000 }, mobile: { ...PULSE_CLASSIC.mobile, usedCents: 7990000 } };
    expect(calculateCashback(purchase, card)).toMatchObject({ grossHkdCents: 1200,
      world: { availableCents: 30000, remainingCents: 0, rewardHkdCents: 600, progress: 1, capped: true },
      mobile: { availableCents: 10000, remainingCents: 0, rewardHkdCents: 200 } });
    expect(calculateCashback(purchase, exhausted).grossHkdCents).toBe(400);
    expect(card.mobile.usedCents).toBe(7990000);
  });

  it('caps the 2027 mobile reward rather than its eligible purchase amount', () => {
    const card = { ...PULSE_CLASSIC, mobile: MOBILE_2027 };
    expect(calculateCashback(purchase, card).mobile).toMatchObject({ rewardHkdCents: 2600, remainingCents: 7400, progress: 0.26 });
    expect(calculateCashback({ ...purchase, amountCents: 920000 }, card).mobile?.rewardHkdCents).toBe(10000);
    expect(calculateCashback(purchase, { ...card, mobile: { ...MOBILE_2027, usedCents: 9900 } }).mobile?.rewardHkdCents).toBe(100);
  });

  it('honors custom rates, zero limits and half-cent rounding', () => {
    const result = calculateCashback({ ...purchase, amountCents: 125, rmbPerHkd: 1 }, {
      ...PULSE_CLASSIC, world: { ...PULSE_CLASSIC.world, limitCents: 0 }, mobile: { ...PULSE_CLASSIC.mobile, rateBps: 400 },
    });
    expect(result).toMatchObject({ baseHkdCents: 1, grossHkdCents: 6, world: { progress: 1 }, mobile: { rewardHkdCents: 5 } });
  });

  it.each(['微信', '支付宝'] as const)('charges the entire %s transaction only above ¥200 and exposes losses', channel => {
    expect(calculateCashback({ ...purchase, channel, amountCents: 20000 }).feeRmbCents).toBe(0);
    expect(calculateCashback({ ...purchase, channel, amountCents: 20001 }).feeRmbCents).toBe(600);
    const result = calculateCashback({ ...purchase, channel }, exhausted);
    expect(result.feeRmbCents).toBe(2760);
    expect(result.netRmbCents).toBe(-2392);
    expect(result.netRate).toBe(-0.026);
  });

  it('uses the converted RMB amount at a custom rate when checking the channel fee', () => {
    const hkd: Purchase = { ...purchase, currency: 'HKD', channel: '微信', amountCents: 25000, rmbPerHkd: 0.8 };
    expect(calculateCashback(hkd)).toMatchObject({ amountRmbCents: 20000, feeRmbCents: 0 });
    expect(calculateCashback({ ...hkd, amountCents: 25001 }).feeRmbCents).toBe(600);
    expect(calculateCashback({ ...hkd, amountCents: 25001, channel: 'Apple Pay' }).feeRmbCents).toBe(0);
  });

  it('reorders custom cards by net proceeds after running out of bonuses', () => {
    const cards = [exhausted, ...GENERIC_CARDS];
    expect(compareCashback(purchase, cards).map(row => row.netRmbCents)).toEqual([1380, 920, 368]);
    expect(compareCashback(purchase, [...cards, { name: '自定义', baseBps: 330 }])[0].name).toBe('自定义');
  });

  it('rejects invalid exchange rates, fractional cents and negative usage while keeping zero spend finite', () => {
    expect(calculateCashback({ ...purchase, amountCents: 0 }).netRate).toBe(0);
    for (const rmbPerHkd of [0, -1, NaN, Infinity]) expect(() => calculateCashback({ ...purchase, rmbPerHkd })).toThrow();
    expect(() => calculateCashback({ ...purchase, amountCents: 0.5 })).toThrow();
    expect(() => calculateCashback(purchase, { ...PULSE_CLASSIC, mobile: { ...MOBILE_2027, usedCents: -1 } })).toThrow();
  });
});
