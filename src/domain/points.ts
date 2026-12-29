import { checkCents, validDate } from './accounts';
import { daysUntil } from './calculations';
import type { CardReward, LedgerData } from './types';

export interface PointProgram {
  id: string;
  bankName: string;
  programName: string;
  linkedCardIds: string[];
  balancePoints: number;
  valuationPer10kCents: number;
  redeemStepPoints: number;
  expiringPoints30d: number;
  expiringDate?: string;
  updatedAt: string;
}

export function valuePoints(pool: PointProgram, today: string) {
  const { balancePoints, valuationPer10kCents, redeemStepPoints, expiringPoints30d, expiringDate } = pool;
  if (![balancePoints, valuationPer10kCents, redeemStepPoints, expiringPoints30d].every(n => Number.isSafeInteger(n) && n >= 0)
    || !redeemStepPoints || expiringPoints30d > balancePoints || (expiringDate !== undefined && !validDate(expiringDate))) {
    throw new Error('请检查积分余额、估值、兑换步长和到期信息');
  }
  const value = (points: number) => checkCents(Number((BigInt(points) * BigInt(valuationPer10kCents) + 5000n) / 10000n));
  const days = expiringDate ? daysUntil(today, expiringDate) : null;
  // A known expired tranche must not remain available just because the pool has not been refreshed.
  const availablePoints = balancePoints - (days !== null && days < 0 ? expiringPoints30d : 0);
  const redeemablePoints = availablePoints - availablePoints % redeemStepPoints;
  const atRiskPoints = days === null || (days >= 0 && days <= 30) ? expiringPoints30d : 0;
  return { availablePoints, redeemablePoints, atRiskPoints, totalCents: value(availablePoints),
    redeemableCents: value(redeemablePoints), expiringLossCents: value(atRiskPoints) };
}

export function redeemPoints(data: LedgerData, reward: Extract<CardReward, { kind: 'redemption' }>): LedgerData {
  const pool = data.pointPrograms?.find(row => row.id === reward.programId);
  if (!pool?.linkedCardIds.includes(reward.cardId) || !validDate(reward.date) || !Number.isSafeInteger(reward.points)
    || reward.points <= 0 || reward.points % pool.redeemStepPoints || data.cardRewards?.some(row => row.id === reward.id)) {
    throw new Error('请选择关联卡片并按步长兑换，不能重复记录');
  }
  checkCents(reward.amountCents, true);
  const { availablePoints } = valuePoints(pool, reward.date);
  if (reward.points > availablePoints) throw new Error('可用积分不足');
  const expiringPoints30d = Math.max(0, pool.expiringPoints30d - (pool.balancePoints - availablePoints) - reward.points);
  const updated = { ...pool, balancePoints: availablePoints - reward.points, expiringPoints30d,
    expiringDate: expiringPoints30d ? pool.expiringDate : undefined, updatedAt: reward.date };
  return { ...data, pointPrograms: data.pointPrograms?.map(row => row.id === pool.id ? updated : row),
    cardRewards: [...(data.cardRewards ?? []), reward] };
}
