import { analyzeSpending } from './analytics';
import { accountBalance } from './accounts';
import { calculateStatementRemaining, periodMonths } from './calculations';
import { formatCents, sumCents } from './money';
import type { LedgerData } from './types';

export const ASSET_CATEGORIES = { cash: '现金存款', securities: '证券 / ETF', wealth: '基金理财', fixed_income: '固收 / 债券', other: '其他资产' };
export const RISK_LEVELS = { low: '低风险', medium: '中风险', high: '高风险' };
export const LIQUIDITY_LEVELS = { high: '高流动', medium: '中流动', low: '锁定 / 低流动' };
// Fixed reference rates in RMB fen per whole unit of the original currency.
export const CNY_RATES = { CNY: 100, HKD: 92, USD: 720 } as const;

export interface AssetItem {
  id: string;
  linkedBankAccountId?: string;
  name: string;
  category: keyof typeof ASSET_CATEGORIES;
  platform: string;
  costCents: number;
  marketValueCents: number;
  currency: keyof typeof CNY_RATES;
  riskLevel: keyof typeof RISK_LEVELS;
  liquidity: keyof typeof LIQUIDITY_LEVELS;
  updatedAt: string;
  note?: string;
}

export interface NetWorthSnapshot {
  month: string;
  totalAssetsCents: number;
  totalLiabilitiesCents: number;
  netWorthCents: number;
  investments?: Pick<AssetItem, 'id' | 'currency' | 'costCents' | 'marketValueCents'>[];
}

function checkAmount(cents: number) {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('资产金额须为非负整数分且不超过安全范围');
  return cents;
}

export function toCnyCents(cents: number, currency: AssetItem['currency']) {
  const scaled = BigInt(checkAmount(cents)) * BigInt(CNY_RATES[currency]);
  return checkAmount(Number((scaled + 50n) / 100n));
}

export function valueHolding(item: AssetItem) {
  const costCnyCents = toCnyCents(item.costCents, item.currency);
  const valueCnyCents = toCnyCents(item.marketValueCents, item.currency);
  const profitCents = valueCnyCents - costCnyCents;
  return { ...item, costCnyCents, valueCnyCents, profitCents, returnRate: costCnyCents ? profitCents / costCnyCents : null };
}

type Holding = ReturnType<typeof valueHolding>;

// Bank cash is valued at book balance once, even if several old cash positions
// refer to it. Keep editable positions separate from the allocation projection.
function portfolio(data: LedgerData) {
  const banks = data.bankAccounts ?? [];
  const linked = new Set(banks.map(bank => bank.id));
  const holdings = (data.assets ?? []).map(item => ({ ...valueHolding(item), mirrored: linked.has(item.linkedBankAccountId ?? '') }));
  const active: Holding[] = holdings.filter(item => !item.mirrored);
  let overdraftCents = 0;
  for (const bank of banks) {
    const balance = accountBalance(data, bank.id);
    if (balance < 0) overdraftCents = checkAmount(overdraftCents - balance);
    else active.push(valueHolding({ id: bank.id, name: bank.alias, platform: bank.bankName, category: 'cash', currency: 'CNY',
      costCents: balance, marketValueCents: balance, updatedAt: bank.openingDate, riskLevel: 'low',
      liquidity: bank.accountType === 'savings' ? 'low' : 'high' }));
  }
  return { holdings, active, overdraftCents };
}

function totals(data: LedgerData, { active: holdings, overdraftCents }: ReturnType<typeof portfolio>) {
  const totalAssetsCents = checkAmount(sumCents(holdings.map(row => row.valueCnyCents)));
  const totalLiabilitiesCents = checkAmount(overdraftCents + sumCents(data.statements.map(row => calculateStatementRemaining(row, data.repayments))));
  return { totalAssetsCents, totalLiabilitiesCents, netWorthCents: totalAssetsCents - totalLiabilitiesCents };
}

export function calculateNetWorth(data: LedgerData) {
  return totals(data, portfolio(data));
}

function mergeSnapshot(history: NetWorthSnapshot[], current: NetWorthSnapshot) {
  return [...history.filter(row => row.month !== current.month), current].sort((a, b) => a.month.localeCompare(b.month));
}

export function withCurrentSnapshot(data: LedgerData, month: string): LedgerData {
  const positions = portfolio(data);
  const investments = positions.active.filter(item => item.category !== 'cash')
    .map(({ id, currency, costCents, marketValueCents }) => ({ id, currency, costCents, marketValueCents }));
  const current = { month, ...totals(data, positions), investments };
  return { ...data, netWorthSnapshots: mergeSnapshot(data.netWorthSnapshots ?? [], current) };
}

function allocation<K extends string>(holdings: Holding[], total: number, labels: Record<K, string>, keyOf: (item: AssetItem) => K) {
  return (Object.keys(labels) as K[]).map(key => {
    const amountCents = sumCents(holdings.filter(item => keyOf(item) === key).map(item => item.valueCnyCents));
    return { key, label: labels[key], amountCents, share: total ? amountCents / total : 0 };
  });
}

export function analyzeAssets(data: LedgerData, month: string) {
  const positions = portfolio(data);
  const holdings = positions.active;
  const current = { month, ...totals(data, positions) };
  const totalCostCents = checkAmount(sumCents(holdings.map(item => item.costCnyCents)));
  const profitCents = current.totalAssetsCents - totalCostCents;
  const allocations = {
    category: allocation(holdings, current.totalAssetsCents, ASSET_CATEGORIES, item => item.category),
    riskLevel: allocation(holdings, current.totalAssetsCents, RISK_LEVELS, item => item.riskLevel),
    liquidity: allocation(holdings, current.totalAssetsCents, LIQUIDITY_LEVELS, item => item.liquidity),
  };
  const snapshots = mergeSnapshot(data.netWorthSnapshots ?? [], current);
  const trend = periodMonths(month, 24).map(key => snapshots.find(row => row.month === key) ?? { month: key, netWorthCents: null });
  const cashCents = sumCents(holdings.filter(item => item.category === 'cash' && item.liquidity === 'high').map(item => item.valueCnyCents));
  const { nature } = analyzeSpending(data, { month, basis: 'net', view: 'six' });
  const observedMonths = nature.series.filter(point => point.rigidCents + point.occasional > 0).length;
  const monthlyRigidCents = observedMonths ? Math.round(nature.rigidCents / observedMonths) : 0;
  const reserveMonths = monthlyRigidCents ? cashCents / monthlyRigidCents : null;
  const shortfallCents = Math.max(0, 3 * monthlyRigidCents - cashCents);
  const highRiskShare = allocations.riskLevel.find(row => row.key === 'high')!.share;
  const reserveAdvice = reserveMonths === null ? '暂无刚性支出基数，先补录必需消费和长期扣款。'
    : reserveMonths < 3 ? `储备不足 3 个月，优先补足 ${formatCents(shortfallCents)} 高流动现金。`
    : reserveMonths < 6 ? '已守住 3 个月底线，可逐月补到 6 个月。' : '已覆盖 6 个月生活底线，保留应急金后再安排长期资金。';
  const riskAdvice = highRiskShare > 0.5 ? '高风险资产超过一半，先核对权益仓位，避免将短期用款投入高波动品种。'
    : current.totalAssetsCents ? '高风险持仓未过半，按季度复核风险比例和近期到期资金。' : '录入持仓后可评估风险集中度。';
  return {
    ...current, totalCostCents, profitCents, returnRate: totalCostCents ? profitCents / totalCostCents : null,
    holdings: positions.holdings.sort((a, b) => b.valueCnyCents - a.valueCnyCents), overdraftCents: positions.overdraftCents,
    allocations, trend, cashCents, observedMonths, monthlyRigidCents, reserveMonths, shortfallCents,
    highRiskShare, reserveAdvice, riskAdvice,
  };
}

export type AssetAnalysis = ReturnType<typeof analyzeAssets>;
