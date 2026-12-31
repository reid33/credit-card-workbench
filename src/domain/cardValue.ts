import { benefitStatus } from './benefits';
import { feeBucket } from './dataQuality';
import { sumCents } from './money';
import { valuePoints } from './points';
import { cardAnnualFeeHeadline, generateTasks } from './tasks';
import type { CardReward, LedgerData } from './types';

export type ValueSort = 'netCents' | 'potentialCents' | 'taskCount' | 'netCostCents' | 'waiverDifficulty';

export function annualCardValues(data: LedgerData, year: string, today: string, sort: ValueSort = 'netCents', tasks = generateTasks(data, today)) {
  const rewards = (data.cardRewards ?? []).filter(row => row.date.startsWith(`${year}-`) && row.date <= today);
  const costs = data.transactions.filter(row => row.transactionDate.startsWith(`${year}-`) && row.transactionDate <= today
    && ['annual_fee', 'interest', 'late_fee'].includes(row.type));
  const pointShares = new Map<string, number>();
  for (const pool of data.pointPrograms ?? []) {
    const { redeemableCents } = valuePoints(pool, today);
    const ids = pool.linkedCardIds;
    // Split a shared pool exactly once; assign rounding cents in link order.
    ids.forEach((id, i) => pointShares.set(id, (pointShares.get(id) ?? 0) + Math.floor(redeemableCents / ids.length)
      + Number(i < redeemableCents % ids.length)));
  }
  return data.cards.map(card => {
    const actual = (kind: CardReward['kind']) => sumCents(rewards.filter(row => row.cardId === card.id && row.kind === kind).map(row => row.amountCents));
    const cashbackCents = actual('cashback');
    const redeemedCents = actual('redemption');
    const savedCents = actual('benefit');
    const fees = costs.filter(row => row.cardId === card.id);
    const grossCostCents = sumCents(fees.map(row => row.amountCents));
    const recoveredCents = sumCents(fees.filter(row => feeBucket(row.feeStatus) === 'recovered').map(row => row.amountCents));
    const netCostCents = grossCostCents - recoveredCents;
    const netCents = cashbackCents + redeemedCents + savedCents - netCostCents;
    const unusedCents = sumCents((data.cardBenefits ?? []).filter(item => item.cardId === card.id).map(item => benefitStatus(item, today).potentialCents));
    const potentialCents = unusedCents + (pointShares.get(card.id) ?? 0);
    const taskCount = tasks.filter(task => task.cardIds?.includes(card.id)).length;
    const progress = card.waiverManualProgress;
    const { gap: waiverGap, staleProgress } = cardAnnualFeeHeadline(card, today);
    const waiverDifficulty = progress && progress.target > 0 && waiverGap ? waiverGap / progress.target : 0;
    const review = card.status === 'active' && (netCents < 0 || (netCents === 0 && taskCount > 0 && !!waiverGap));
    return { card, cashbackCents, redeemedCents, savedCents, grossCostCents, recoveredCents, netCostCents,
      netCents, potentialCents, unusedCents, taskCount, waiverGap, staleProgress, waiverDifficulty, review };
  }).sort((a, b) => b[sort] - a[sort]);
}
