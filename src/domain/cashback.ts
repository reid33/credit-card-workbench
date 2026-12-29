export type PaymentChannel = '云闪付' | 'Apple Pay' | '微信' | '支付宝';
export interface Purchase {
  amountCents: number;
  currency: 'RMB' | 'HKD';
  channel: PaymentChannel | '扫码支付' | '电子钱包' | '感应支付' | '直接刷卡';
  rmbPerHkd?: number;
}

// Limits and usage are HK cents, either eligible spend or actual bonus earned.
export interface Bonus {
  rateBps: number;
  capKind: 'spend' | 'reward';
  limitCents: number;
  usedCents: number;
}

export interface CashbackCard {
  name: string;
  baseBps: number;
  world?: Bonus;
  mobile?: Bonus;
  walletFeeBps?: number;
}

export const PULSE_CLASSIC = {
  name: '星海双币卡（模拟）', baseBps: 40,
  world: { rateBps: 200, capKind: 'spend', limitCents: 10000000, usedCents: 0 },
  mobile: { rateBps: 200, capKind: 'spend', limitCents: 8000000, usedCents: 0 },
} satisfies CashbackCard;
export const MOBILE_2027: Bonus = { rateBps: 260, capKind: 'reward', limitCents: 10000, usedCents: 0 };
export const GENERIC_CARDS: CashbackCard[] = [
  { name: '常规返现卡', baseBps: 100 }, { name: '高倍积分折算卡', baseBps: 150 },
];

function check(value: number, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new Error('请检查金额、比例和额度范围');
  return value;
}

// Round half up once per layer. Integer intermediates also cover large FX products.
function scale(cents: number, numerator: number, denominator: number) {
  const divisor = BigInt(denominator);
  return check(Number((BigInt(cents) * BigInt(numerator) + divisor / 2n) / divisor));
}

export function reward(cents: number, bps: number) {
  return scale(cents, check(bps, 10000), 10000);
}

function calculateBonus(amountHkdCents: number, bonus: Bonus) {
  const { capKind, rateBps, limitCents, usedCents } = bonus;
  const availableCents = Math.max(0, check(limitCents) - check(usedCents));
  const spendCap = capKind === 'spend';
  const requested = spendCap ? amountHkdCents : reward(amountHkdCents, rateBps);
  const appliedCents = Math.min(availableCents, requested);
  const remainingCents = availableCents - appliedCents;
  return {
    ...bonus, availableCents, remainingCents,
    rewardHkdCents: spendCap ? reward(appliedCents, rateBps) : appliedCents,
    progress: limitCents ? (limitCents - remainingCents) / limitCents : 1,
    capped: appliedCents < requested,
  };
}

export function calculateCashback(purchase: Purchase, card: CashbackCard = PULSE_CLASSIC) {
  const { currency, channel, amountCents, rmbPerHkd = 0.92 } = purchase;
  check(amountCents);
  const fx = Math.round(rmbPerHkd * 1000000);
  if (!Number.isSafeInteger(fx) || fx <= 0) throw new Error('汇率须大于 0，最多保留六位小数');
  const toRmb = (cents: number) => scale(cents, fx, 1000000);
  const amountHkdCents = currency === 'HKD' ? amountCents : scale(amountCents, 1000000, fx);
  const amountRmbCents = currency === 'RMB' ? amountCents : toRmb(amountCents);
  const wallet = channel === '微信' || channel === '支付宝' || channel === '扫码支付' || channel === '电子钱包';
  const feeBps = wallet && amountRmbCents > 20000 ? card.walletFeeBps ?? 300 : 0;
  const feeRmbCents = reward(amountRmbCents, feeBps);
  const baseHkdCents = reward(amountHkdCents, card.baseBps);
  const world = card.world && calculateBonus(amountHkdCents, card.world);
  const mobile = card.mobile && calculateBonus(amountHkdCents, card.mobile);
  const grossHkdCents = check(baseHkdCents + (world?.rewardHkdCents ?? 0) + (mobile?.rewardHkdCents ?? 0));
  const grossRmbCents = toRmb(grossHkdCents);
  const netRmbCents = grossRmbCents - feeRmbCents;
  return {
    name: card.name, amountHkdCents, amountRmbCents, baseHkdCents, world, mobile,
    grossHkdCents, grossRmbCents, feeBps, feeRmbCents, netRmbCents,
    netRate: amountRmbCents ? netRmbCents / amountRmbCents : 0,
  };
}

export function compareCashback(purchase: Purchase, cards: CashbackCard[]) {
  return cards.map(card => calculateCashback(purchase, card)).sort((a, b) => b.netRmbCents - a.netRmbCents);
}
