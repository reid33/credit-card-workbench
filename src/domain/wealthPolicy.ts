import { checkCents, familyCashFlow } from './accounts';
import { ASSET_CATEGORIES, calculateNetWorth, toCnyCents, type AssetAnalysis, type AssetItem } from './assets';
import { periodMonths } from './calculations';
import { sumCents } from './money';
import type { LedgerData } from './types';

export interface InvestmentPolicy {
  targetBps: Record<AssetItem['category'], number>;
  reserveMonths: number;
  principles: string[];
}

export const POLICY_LABELS = { ...ASSET_CATEGORIES, cash: '现金', securities: '权益', fixed_income: '固收' };
export const POLICY_KEYS = Object.keys(POLICY_LABELS) as AssetItem['category'][];

export function validatePolicy(policy: InvestmentPolicy) {
  const targets = POLICY_KEYS.map(key => policy?.targetBps?.[key]);
  if (!targets.every(n => Number.isInteger(n) && n >= 0 && n <= 10000) || sumCents(targets) !== 10000
    || Object.keys(policy.targetBps).length !== targets.length) throw new Error('配置比例须为非负数，合计 100%');
  if (!Number.isSafeInteger(policy.reserveMonths) || policy.reserveMonths <= 0) throw new Error('应急储备月数须为正整数');
  if (!Array.isArray(policy.principles) || !policy.principles.every(p => typeof p === 'string' && p.trim())) throw new Error('投资原则须为非空文字');
}

export function analyzePolicy(report: AssetAnalysis, policy: InvestmentPolicy) {
  validatePolicy(policy);
  const rows = report.allocations.category.map(({ key, share, amountCents }) => {
    const targetPercent = policy.targetBps[key] / 100;
    const deviation = report.totalAssetsCents ? Math.round(share * 10000 - policy.targetBps[key]) / 100 : null;
    return { key, label: POLICY_LABELS[key], amountCents, currentPercent: share * 100, targetPercent, deviation };
  });
  const lowest = rows.reduce((a, b) => (a.deviation ?? 0) < (b.deviation ?? 0) ? a : b);
  const advice = lowest.deviation === null ? '录入资产后可比较配置比例。' : lowest.deviation < -0.1
    ? `可结合流动性需求，复核${lowest.label}低于目标的部分，优先考虑用新增结余调整。` : '当前配置接近目标，可定期复核。';
  const reserveGapCents = report.reserveMonths === null ? null : Math.max(0, checkCents(policy.reserveMonths * report.monthlyRigidCents) - report.cashCents);
  return { rows, advice, reserveGapCents };
}

export function wealthAttribution(data: LedgerData, month: string) {
  const [previous] = periodMonths(month, 2);
  const opening = data.netWorthSnapshots?.find(row => row.month === previous);
  const openingCents = opening?.netWorthCents ?? null;
  const closingCents = calculateNetWorth(data).netWorthCents;
  const { surplusCents } = familyCashFlow(data, month);
  const baseline = new Map(opening?.investments?.map(item => [item.id, item]));
  let comparableCount = 0;
  let investmentChangeCents = 0;
  for (const item of data.assets ?? []) {
    const old = baseline.get(item.id);
    // Additions, disposals and changes in invested capital are not evidence of market returns.
    if (item.category === 'cash' || item.linkedBankAccountId || !old || item.currency !== old.currency || item.costCents !== old.costCents) continue;
    comparableCount++;
    investmentChangeCents += toCnyCents(item.marketValueCents, item.currency) - toCnyCents(old.marketValueCents, old.currency);
  }
  const unexplainedCents = openingCents === null ? null : checkCents(closingCents - openingCents - surplusCents - investmentChangeCents);
  return { openingCents, surplusCents, investmentChangeCents, comparableCount, unexplainedCents, closingCents };
}
