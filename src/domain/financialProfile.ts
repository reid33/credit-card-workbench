import { validDate } from './accounts';
import { analyzeSpending, SPENDING_TIERS } from './analytics';
import { annualCardValues } from './cardValue';
import type { Bonus } from './cashback';
import { analyzeEntities } from './entities';
import { getToday, summarizeDecisions } from './ledgerFacade';
import { formatCents, sumCents } from './money';
import { SCENES, type RewardPlan } from './recommendation';
import { resolveAnnualFeePolicy } from './tasks';
import type { LedgerData } from './types';
import { listWorkBooks, summarizeWorkLedger } from './workLedger';

const reference = (prefix: 'C' | 'W', index: number) => `${prefix}${String(index + 1).padStart(2, '0')}`;

function cashbackSummary(plan?: RewardPlan) {
  if (!plan) return null;
  const rate = (bps: number) => `${bps / 100}%`;
  const hkd = (cents: number) => formatCents(cents).replace('¥', 'HK$');
  const bonus = (rule: Bonus) => rule.rateBps
    ? `${rate(rule.rateBps)}（${rule.capKind === 'spend' ? '消费' : '奖励'}已用/上限 ${hkd(rule.usedCents)}/${hkd(rule.limitCents)}）`
    : '无';
  return {
    base: rate(plan.baseBps), scene: plan.scene === 'all' ? '全部' : SCENES[plan.scene]?.label,
    sceneBonus: bonus(plan.world), mobileBonus: bonus(plan.mobile), walletFee: rate(plan.walletFeeBps), fxFee: rate(plan.fxBps),
  };
}

/** Only `profile` goes on the wire. Project aggregates explicitly: even a diagnostic title,
 * waiver detail, or a chart series' composition can contain private ledger text. */
export function buildFinancialProfile(data: LedgerData, today: string) {
  const month = today.slice(0, 7);
  const year = today.slice(0, 4);
  const { decisions, facts: { assets, cashFlow, repayment, annualFees, fees, feeGroups, coverage, dataQuality } } = getToday(data, today);
  const bills = new Map(repayment.cards.map(row => [row.card.id, row]));
  const values = new Map(annualCardValues(data, year, today, 'netCents', decisions).map(row => [row.card.id, row]));
  const headlines = new Map(annualFees.rows.map(row => [row.card.id, row.headline.badge]));
  const cardRefMap: Record<string, string> = {};
  const workRefMap: Record<string, string> = {};
  const refs = new Map<string, string>();

  // Currency amounts use grouped digits. Avoid a literal four-digit suffix even if it coincides with a year.
  const suffixes = new Set([...data.cards, ...(data.bankAccounts ?? [])].map(row => row.last4));
  const date = (value: string) => suffixes.has(value.slice(0, 4))
    ? value.slice(0, 4).replace(/\d/g, n => '〇一二三四五六七八九'[Number(n)]) + value.slice(4) : value;

  function registerCard(card: LedgerData['cards'][number], index: number) {
    const ref = reference('C', index);
    refs.set(card.id, ref);
    const name = `${card.bankName} ${card.cardName}`.trim();
    cardRefMap[ref] = (card.last4 ? name.split(card.last4).join('').trim() : name) || ref;
    return ref;
  }
  const cards = data.cards.filter(card => card.status === 'active').map((card, index) => {
    const ref = registerCard(card, index);
    const bill = bills.get(card.id)!;
    const estimate = bill.projectedStatement;
    const value = values.get(card.id)!;
    return {
      ref, currency: 'CNY', creditLimit: formatCents(card.creditLimitCents),
      formalRemaining: formatCents(bill.knownRemainingCents),
      formalDueDate: bill.formalNearestDueDate && validDate(bill.formalNearestDueDate) ? date(bill.formalNearestDueDate) : null,
      nearestBillAmount: bill.openStatements.length > 1 ? formatCents(bill.openStatements[0].remainingCents) : undefined,
      projectedRemaining: formatCents(estimate?.balanceCents ?? 0), projectedDueDate: estimate ? date(estimate.dueDate) : null,
      billingDay: card.billingDay ?? null, dueDay: card.dueDay ?? null,
      annualFeePolicy: resolveAnnualFeePolicy(card), annualFeeMonth: card.annualFeeMonth ?? null,
      annualFee: card.annualFeeCents === undefined ? null : formatCents(card.annualFeeCents), waiver: headlines.get(card.id),
      annualNet: formatCents(value.netCents), potentialValue: formatCents(value.potentialCents),
      cashback: cashbackSummary(card.rewardPlan),
    };
  });

  const archivedDebtRisks = data.cards.filter(card => card.status === 'archived' && bills.get(card.id)?.knownRemainingCents)
    .map((card, index) => {
      const bill = bills.get(card.id)!;
      return { ref: registerCard(card, cards.length + index), formalRemaining: formatCents(bill.knownRemainingCents),
        formalDueDate: bill.formalNearestDueDate && validDate(bill.formalNearestDueDate) ? date(bill.formalNearestDueDate) : null,
        statementCount: bill.openStatements.length };
    });

  const rolling = analyzeSpending(data, { month, view: 'twelve', basis: 'net' });
  const annual = analyzeSpending(data, { month, view: 'year', basis: 'net',
    threshold: { reviewThresholdCents: SPENDING_TIERS.significant, thresholdComparison: '>' } });
  const { entities } = analyzeEntities(data, Number(year), 'net');
  const entityAmount = (id: string) => formatCents(entities.find(row => row.id === id)!.amountCents);
  const workBooks = listWorkBooks(data).map((book, index) => {
    const ref = reference('W', index);
    workRefMap[ref] = book.name;
    const report = summarizeWorkLedger(data, book.id);
    return { ref, opening: formatCents(report.openingCents), income: formatCents(report.incomeCents),
      expense: formatCents(report.expenseCents), pending: formatCents(report.pendingCents), balance: formatCents(report.balanceCents) };
  });
  const quality = { critical: 0, warn: 0, info: 0, codes: [...new Set(dataQuality.map(row => row.code))] };
  for (const issue of dataQuality) quality[issue.severity]++;

  const profile = {
    asOf: date(today),
    assetsAndCashFlow: {
      netWorth: formatCents(assets.netWorthCents), totalAssets: formatCents(assets.totalAssetsCents),
      totalLiabilities: formatCents(assets.totalLiabilitiesCents), cash: formatCents(assets.cashCents), reserveAdvice: assets.reserveAdvice,
      month: date(month), income: formatCents(cashFlow.incomeCents), netSpending: formatCents(cashFlow.expenseCents),
      surplus: formatCents(cashFlow.surplusCents), savingsRate: cashFlow.savingsRate === null ? null
        : cashFlow.savingsRate.toLocaleString('zh-CN', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }),
      formalRemaining: formatCents(repayment.knownRemainingCents), projectedRemaining: formatCents(repayment.projectedRemainingCents),
    },
    cards, archivedDebtRisks,
    decisions: { total: decisions.length, byPriority: summarizeDecisions(decisions),
      primary: decisions.length ? { kind: decisions[0].kind, priority: decisions[0].priority, status: decisions[0].status,
        amount: decisions[0].amountCents === undefined ? null : formatCents(decisions[0].amountCents),
        dueDate: decisions[0].dueDate && validDate(decisions[0].dueDate) ? date(decisions[0].dueDate) : null } : null },
    spending12m: {
      monthlyNet: rolling.series.map(row => ({ month: date(row.key), net: formatCents(row.amountCents) })),
      yearTop5: annual.categories.filter(row => row.count).slice(0, 5)
        .map(row => ({ category: row.key, net: formatCents(row.amountCents) })),
      yearLarge: { over: formatCents(SPENDING_TIERS.significant), count: annual.large.count, total: formatCents(annual.large.amountCents) },
    },
    entities: {
      本人: entityAmount('self'), 配偶: entityAmount('spouse'), 孩子: entityAmount('child'), 长辈: entityAmount('elder'),
      家庭: entityAmount('family'), 应酬: entityAmount('social'), 爱车: entityAmount('car'),
      basis: '本年净消费，爱车与人物口径有重叠，请勿相加。',
    },
    abnormalFees: {
      pending: formatCents(sumCents(feeGroups.pending.map(row => row.amountCents))),
      resolvedWithoutRefund: formatCents(sumCents(feeGroups.history.map(row => row.amountCents))),
      recovered: formatCents(sumCents(feeGroups.recovered.map(row => row.amountCents))),
      recoverableAnnualFees: { count: fees.recoverableAnnualFees.length,
        total: formatCents(sumCents(fees.recoverableAnnualFees.map(row => row.amountCents))) },
      recurringInterestRisks: fees.recurringInterestRisks.map(row => ({
        ref: refs.get(row.cardId) ?? null, interestCount: row.interestCount, interest: formatCents(row.interestCents),
        lateFeeCount: row.lateFeeCount, total: formatCents(row.amountCents), status: row.status,
      })),
      suspectedMiscCount: fees.suspectedMiscFees.length,
    },
    workBooks,
    coverage: {
      empty: coverage.empty, stale: coverage.stale, incomplete: coverage.incomplete,
      latestDate: coverage.latestDate ? date(coverage.latestDate) : null, missingCount: coverage.missingCount,
      staleCards: coverage.staleCardIds.map(id => refs.get(id)), uncoveredCards: coverage.uncoveredCardIds.map(id => refs.get(id)), quality,
    },
  };
  return { profile, cardRefMap, workRefMap };
}
