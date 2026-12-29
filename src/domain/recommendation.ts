import { checkCents } from './accounts';
import { calculateStatementRemaining } from './calculations';
import { calculateCashback, reward, type Bonus, type Purchase } from './cashback';
import { formatCents, sumCents } from './money';
import { valuePoints } from './points';
import type { Category, LedgerData } from './types';

export const SCENES = {
  small: { label: '扫码小额', category: '购物', channel: '扫码支付', currency: 'RMB', amountCents: 8000 },
  large: { label: '钱包大额', category: '购物', channel: '电子钱包', currency: 'RMB', amountCents: 300000 },
  dining: { label: '日常餐饮', category: '餐饮', channel: '扫码支付', currency: 'RMB', amountCents: 15000 },
  energy: { label: '加油充电', category: '出行交通', channel: '感应支付', currency: 'RMB', amountCents: 30000 },
  travel: { label: '酒店旅行', category: '住宿旅行', channel: '直接刷卡', currency: 'RMB', amountCents: 180000 },
  abroad: { label: '跨境 / 港澳消费', category: '购物', channel: '感应支付', currency: 'HKD', amountCents: 100000 },
} as const satisfies Record<string, Purchase & { label: string; category: Category }>;
export type Scene = keyof typeof SCENES;
export const SCENE_KEYS = Object.keys(SCENES) as Scene[];

export interface RewardPlan {
  baseBps: number;
  scene: Scene | 'all';
  world: Bonus;
  mobile: Bonus;
  walletFeeBps: number;
  fxBps: number;
  pointsPerYuan: number;
}

export function recommendCards(data: LedgerData, purchase: Purchase & { scene: Scene }, today: string) {
  checkCents(purchase.amountCents, true);
  const ranking = data.cards.filter(card => card.status === 'active' && card.rewardPlan).map(card => {
    const plan = card.rewardPlan!;
    validateRewardPlan(plan);
    const quote = calculateCashback(purchase, { name: card.cardName, baseBps: plan.baseBps, walletFeeBps: plan.walletFeeBps,
      world: plan.scene === 'all' || plan.scene === purchase.scene ? plan.world : undefined,
      mobile: purchase.channel === '直接刷卡' ? undefined : plan.mobile });
    const { amountRmbCents, grossRmbCents, feeRmbCents } = quote;
    checkCents(amountRmbCents, true);
    const fxCostCents = purchase.currency === 'HKD' ? reward(amountRmbCents, plan.fxBps) : 0;
    // Only count newly earned full steps. Existing balances are already assets, not income on this purchase.
    const pool = data.pointPrograms?.find(row => row.linkedCardIds.includes(card.id));
    const earnedPoints = pool ? Math.floor(amountRmbCents / 100) * plan.pointsPerYuan : 0;
    const pointsCents = pool ? valuePoints({ ...pool, balancePoints: earnedPoints, expiringPoints30d: 0 }, today).redeemableCents : 0;
    const netCents = checkCents(grossRmbCents + pointsCents - feeRmbCents - fxCostCents);
    const debt = sumCents(data.statements.filter(row => row.cardId === card.id).map(row => calculateStatementRemaining(row, data.repayments)));
    const availableCents = Math.max(0, card.creditLimitCents - debt);
    const eligible = amountRmbCents <= availableCents;
    const reasons: string[] = [];
    if (!eligible) reasons.push(`超出估算可用额度 ${formatCents(availableCents)}`);
    if (quote.world?.capped || quote.mobile?.capped) reasons.push('加码额度不足，超限部分无加码');
    if (!quote.world && plan.world.rateBps) reasons.push('场景不享加码');
    if (!quote.mobile && plan.mobile.rateBps) reasons.push('直接刷卡无移动加码');
    if (earnedPoints && !pointsCents) reasons.push('新增积分未达兑换门槛或估值为零');
    if (netCents < 0) reasons.unshift('手续费或外币成本倒挂');
    else if (feeRmbCents) reasons.push('超过 ¥200，整笔计通道费');
    return { ...quote, card, eligible, reasons, earnedPoints, pointsCents, pool, fxCostCents, netCents, netRate: netCents / amountRmbCents };
  }).sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.netCents - a.netCents);
  const [first, backup] = ranking.filter(row => row.eligible);
  for (const row of ranking) {
    if (first && row.eligible && row !== first) row.reasons.push(row.netCents === first.netCents ? '净收益持平' : `少得 ${formatCents(first.netCents - row.netCents)}`);
  }
  const pitfall = !first ? (ranking.length ? '额度不足，请复核余额' : '先设置卡片规则')
    : first.reasons[0] ?? (first.fxCostCents ? `外币成本 ${formatCents(first.fxCostCents)}` : '核实商户资格与可用额度');
  return { ranking, first, backup, pitfall };
}

export function scenarioMatrix(data: LedgerData, today: string, rmbPerHkd = 0.92) {
  return SCENE_KEYS.map(scene => ({ scene, ...SCENES[scene], ...recommendCards(data, { ...SCENES[scene], scene, rmbPerHkd }, today) }));
}

export function validateRewardPlan(plan: RewardPlan) {
  const validAmount = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (!plan || !(plan.scene === 'all' || SCENE_KEYS.includes(plan.scene)) || !validAmount(plan.pointsPerYuan)
    || ![plan.world, plan.mobile].every(layer => layer && ['reward', 'spend'].includes(layer.capKind)
      && validAmount(layer.limitCents) && validAmount(layer.usedCents))
    || ![plan.baseBps, plan.world.rateBps, plan.mobile.rateBps, plan.walletFeeBps, plan.fxBps].every(n => validAmount(n) && n <= 10000)) {
    throw new Error('请检查刷卡比例、积分和额度');
  }
}
