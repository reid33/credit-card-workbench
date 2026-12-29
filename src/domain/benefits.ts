import { checkCents, validDate } from './accounts';
import { daysUntil } from './calculations';
import type { CardReward, LedgerData } from './types';

export const BENEFIT_CATEGORIES = ['出行', '酒店', '健康', '生活', '影音'] as const;
export const RESET_CYCLES = ['年', '季', '月'] as const;

export interface CardBenefit {
  id: string;
  cardId: string;
  name: string;
  category: typeof BENEFIT_CATEGORIES[number];
  totalCount: number;
  usedCount: number;
  resetCycle: typeof RESET_CYCLES[number];
  expiresAt: string;
  officialValueCents: number;
  perceivedValueCents: number;
  needBooking: boolean;
  note: string;
}

export function benefitStatus(item: CardBenefit, today: string) {
  if (![item.totalCount, item.usedCount, item.officialValueCents, item.perceivedValueCents].every(n => Number.isSafeInteger(n) && n >= 0)
    || !item.totalCount || item.usedCount > item.totalCount || !validDate(item.expiresAt)) throw new Error('请检查权益次数、金额和到期日');
  const days = daysUntil(today, item.expiresAt);
  const remaining = days < 0 ? 0 : item.totalCount - item.usedCount;
  const reminder = remaining ? [7, 30, 90].find(limit => days <= limit) : undefined;
  return { days, remaining, reminder, potentialCents: checkCents(remaining * item.perceivedValueCents) };
}

// Freeze the replacement value on the usage date, including when a later cycle changes price.
export function useBenefit(data: LedgerData, benefitId: string, date: string, id: string): LedgerData {
  const item = data.cardBenefits?.find(row => row.id === benefitId);
  if (!item || !validDate(date) || !benefitStatus(item, date).remaining) throw new Error('权益不存在、已过期或次数已用完');
  if (data.cardRewards?.some(row => row.id === id)) throw new Error('权益使用记录重复');
  const reward: CardReward = { id, date, cardId: item.cardId, kind: 'benefit', benefitId, amountCents: item.perceivedValueCents };
  return { ...data, cardBenefits: data.cardBenefits?.map(row => row.id === benefitId ? { ...row, usedCount: row.usedCount + 1 } : row),
    cardRewards: [...(data.cardRewards ?? []), reward] };
}
