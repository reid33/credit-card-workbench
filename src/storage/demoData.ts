import { calculateNetWorth, toCnyCents, withCurrentSnapshot, type AssetItem } from '../domain/assets';
import { accountBalance, familyCashFlow } from '../domain/accounts';
import { sumCents } from '../domain/money';
import { periodMonths } from '../domain/calculations';
import { withJournal } from '../domain/journal';
import type { RewardPlan } from '../domain/recommendation';
import { EMPTY_LEDGER, type AccountTransfer, type CarCategory, type Category, type IncomeRecord, type LedgerData, type ResolvedProfile, type Transaction } from '../domain/types';

export const DEMO_MONTH = '2026-12';
export const DEMO_TODAY = '2026-12-29';
const demoTimestamp = `${DEMO_TODAY}T09:00:00.000Z`;

const positions: Omit<AssetItem, 'id' | 'updatedAt'>[] = [
  { name: '家庭应急活期', category: 'cash', platform: '晨光银行', costCents: 480000, marketValueCents: 480000, currency: 'CNY', riskLevel: 'low', liquidity: 'high', note: '家庭日常周转', linkedBankAccountId: 'bank-dawn' },
  { name: '三年期定期存款', category: 'cash', platform: '星海银行', costCents: 3000000, marketValueCents: 3112000, currency: 'CNY', riskLevel: 'low', liquidity: 'low' },
  { name: '星辰宽基 ETF（模拟）', category: 'securities', platform: '星海证券', costCents: 4800000, marketValueCents: 5426800, currency: 'CNY', riskLevel: 'high', liquidity: 'high' },
  { name: '全球科技指数 ETF（模拟）', category: 'securities', platform: '星海证券', costCents: 490000, marketValueCents: 566250, currency: 'USD', riskLevel: 'high', liquidity: 'high' },
  { name: '海湾红利组合（模拟）', category: 'securities', platform: '蓝屿证券', costCents: 1600000, marketValueCents: 1432500, currency: 'HKD', riskLevel: 'high', liquidity: 'high' },
  { name: '云帆安心货币基金', category: 'wealth', platform: '云帆财富', costCents: 800000, marketValueCents: 814100, currency: 'CNY', riskLevel: 'low', liquidity: 'high' },
  { name: '青松均衡配置基金', category: 'wealth', platform: '青栀理财', costCents: 1500000, marketValueCents: 1470200, currency: 'CNY', riskLevel: 'medium', liquidity: 'medium' },
  { name: '纯债稳健理财', category: 'fixed_income', platform: '云帆财富', costCents: 2200000, marketValueCents: 2278500, currency: 'CNY', riskLevel: 'low', liquidity: 'medium' },
  { name: '晨星积存金（模拟）', category: 'other', platform: '晨光银行', costCents: 600000, marketValueCents: 695000, currency: 'CNY', riskLevel: 'medium', liquidity: 'medium' },
];

function demoProfile({ merchant, category, amountCents }: Transaction): ResolvedProfile {
  if (merchant === '云杉影音月卡') return { spendingNature: 'recurring', beneficiary: 'family' };
  if (merchant === '像素工坊' && amountCents < 60000) return { spendingNature: 'recurring', beneficiary: 'self' };
  if (category === '医疗教育') return { spendingNature: 'essential', beneficiary: merchant === '蒲公英齿科' ? 'elder' : 'child' };
  if (category === '餐饮') return { spendingNature: 'essential', beneficiary: amountCents < 8000 ? 'self' : 'family' };
  if (category === '出行交通') return { spendingNature: 'essential', beneficiary: merchant === '风铃出行' ? 'spouse' : 'self' };
  if (merchant === '星光超市' && amountCents < 50000) return { spendingNature: 'essential', beneficiary: 'family' };
  if (category === '家庭人情') return { spendingNature: 'occasional', beneficiary: 'elder' };
  return { spendingNature: 'occasional', beneficiary: /衣橱|花房|纸月|洗护/.test(merchant) ? 'spouse' : 'family' };
}

function profileExpense(row: Transaction): Transaction {
  return row.type === 'expense' ? { ...row, ...demoProfile(row) } : row;
}

const cards = [
  { id: 'card-sea', bankName: '星海银行', cardName: '星海臻享白金卡', last4: '1001', creditLimitCents: 5000000, billingDay: 8, dueDay: 28, annualFeeMonth: 3, waiverRuleText: '12 次刷免', waiverManualProgress: { completed: 8, target: 12, updatedAt: '2026-12-01' }, tags: ['常用'], status: 'active' as const, themeColor: '#0F5C4D' },
  { id: 'card-cloud', bankName: '云帆银行', cardName: '云帆旅行卡', last4: '1002', creditLimitCents: 3000000, billingDay: 15, dueDay: 5, annualFeeMonth: 7, waiverRuleText: '年消费 12,000 元', waiverManualProgress: { completed: 8600, target: 12000, updatedAt: '2026-11-26' }, tags: ['旅行'], status: 'active' as const, themeColor: '#0f9f82' },
  { id: 'card-morning', bankName: '晨光银行', cardName: '晨光生活金卡', last4: '1003', creditLimitCents: 2000000, billingDay: 20, dueDay: 12, annualFeeMonth: 11, waiverRuleText: '6 次刷免', waiverManualProgress: { completed: 4, target: 6, updatedAt: '2026-12-02' }, tags: ['日常'], status: 'active' as const, themeColor: '#e66b5d' },
  { id: 'card-lake', bankName: '澄湖银行', cardName: '澄湖数码卡', last4: '1004', creditLimitCents: 1500000, billingDay: 3, dueDay: 23, annualFeeMonth: 9, waiverRuleText: '3 次刷免', waiverManualProgress: { completed: 3, target: 3, updatedAt: '2026-10-10' }, tags: ['已达标'], status: 'active' as const, themeColor: '#8b5cf6' },
  { id: 'card-north', bankName: '北辰银行', cardName: '北辰悦享卡', last4: '1005', creditLimitCents: 1000000, billingDay: 12, dueDay: 2, annualFeeMonth: 5, waiverRuleText: '12 次刷免', waiverManualProgress: { completed: 2, target: 12, updatedAt: '2026-12-01' }, tags: ['待换卡', '待注销'], status: 'active' as const, themeColor: '#f59e0b' },
  { id: 'card-grove', bankName: '青栀银行', cardName: '青栀亲友卡', last4: '1006', creditLimitCents: 800000, billingDay: 25, dueDay: 15, annualFeeMonth: 1, waiverRuleText: '年消费 6,000 元', tags: ['低频'], status: 'active' as const, themeColor: '#14b8a6' },
  { id: 'card-archived', bankName: '远岚银行', cardName: '远岚经典卡', last4: '1007', creditLimitCents: 800000, billingDay: 10, dueDay: 1, annualFeeMonth: 8, waiverRuleText: '6 次刷免', tags: ['已注销'], status: 'archived' as const, themeColor: '#64748b' },
];

const tx = (item: Omit<Transaction, 'sourceStatus'> & { sourceStatus?: Transaction['sourceStatus'] }) => profileExpense({ sourceStatus: 'statement_checked', ...item });

// Fixed seed, invented merchants and integer cents. Keep the hand-crafted review
// and reconciliation cases below independent of the generated spending history.
export function generateDemoExpenses(): Transaction[] {
  let seed = 20250101;
  function between(min: number, max: number) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return min + Math.floor((seed / 2 ** 32) * (max - min + 1));
  }
  const pick = (...names: string[]) => names[between(0, names.length - 1)];
  const result: Transaction[] = [];
  const pad = (n: number) => String(n).padStart(2, '0');
  for (const year of [2025, 2026]) {
    for (let month = 1; month <= 12; month++) {
      const period = `${year}-${pad(month)}`;
      const next = month === 12 ? `${year + 1}-01` : `${year}-${pad(month + 1)}`;
      const festival = month === (year === 2025 ? 1 : 2);
      let index = 0;
      function add(day: number, cardId: string, category: Category, merchant: string, amountCents: number, review?: Transaction['reviewStatus']) {
        const card = cards.find(item => item.id === cardId)!;
        result.push({
          id: `demo-${period}-${++index}`, cardId, category, merchant, amountCents, type: 'expense',
          transactionDate: `${period}-${pad(day)}`, statementPeriod: day > card.billingDay ? next : period,
          reviewStatus: review ?? (amountCents > 30000 ? 'confirmed' : 'auto_pass'),
          categoryConfidence: 'confirmed',
          sourceStatus: period === '2026-12' && day > card.billingDay ? 'imported' : 'statement_checked',
        });
      }

      add(2, 'card-lake', '订阅数码', '云杉影音月卡', 2500);
      add(between(3, 9), 'card-morning', '餐饮', pick('微光咖啡', '晨雾面包房', '小岛早点铺'), between(1650, 5890));
      add(between(10, 24), 'card-sea', '餐饮', pick('松籽小馆', '白帆食集', '溪岸炙屋'), between(8500, 26800));
      add(between(1, 12), 'card-morning', '出行交通', '风铃出行', between(1290, 6580));
      add(between(17, 28), year === 2025 && month <= 4 ? 'card-archived' : 'card-cloud', '出行交通', pick('方舟城际', '风铃出行'), between(3500, 18600));
      add(between(6, 26), 'card-sea', '购物', pick('星光超市', '纸月百货', '沐风生活集'), between(6800, 39800));
      if (festival || month % 2 === 0) {
        add(festival ? 16 : 22, 'card-grove', '家庭人情', pick('青禾礼坊', '松果家宴'), festival ? between(95000, 168000) : between(22800, 86500));
      } else {
        add(between(5, 24), 'card-north', '医疗教育', pick('晨星研习社', '蒲公英齿科'), between(18300, 108800));
      }
      if (month % 2 === 0) add(between(11, 27), 'card-north', '其他', pick('半岛花房', '云角洗护'), between(4500, 16000));
      if (month % 3 === 0) add(12, 'card-lake', '订阅数码', '像素工坊', between(12900, 52800));
      if (festival || [7, 8, 10].includes(month)) {
        add(between(1, 8), 'card-cloud', '住宿旅行', '云端航空', between(128000, 348000));
        add(between(14, 24), 'card-cloud', '住宿旅行', pick('湖湾小筑', '山岚旅舍'), between(67500, 176000));
      }
      if (month === 11) {
        add(11, 'card-sea', '购物', '昼星电器城', between(229900, 429900));
        add(11, 'card-morning', '购物', '初雪衣橱', between(58800, 128000));
      }
      if (month === 12) {
        add(15, 'card-north', '医疗教育', '晨星研习社', between(62500, 127000));
        add(24, 'card-cloud', '住宿旅行', '山岚旅舍', between(109800, 168800));
      }
    }
  }
  return result.map(profileExpense);
}

const ambiguousExpenses: Transaction[] = ([
  ['2026-12-26', '云闪付-特约商户·星澜汇', 12680],
  ['2026-12-20', '快捷支付-平台商户·晨曦', 8640],
  ['2026-12-16', '扫码收款·栖月集', 38800],
  ['2026-12-09', '云闪付-特约商户·星澜汇', 6350],
  ['2026-11-22', '未知商户·栖月集', 17800],
  ['2026-10-15', '快捷支付-平台商户·晨曦', 28600],
  ['2026-08-06', '平台商户·星澜汇南馆', 51600],
] as const).map(([date, merchant, cents], index) => ({
  id: `ambiguous-${index + 1}`, cardId: 'card-morning', type: 'expense', merchant,
  transactionDate: date, statementPeriod: date.slice(0, 7), amountCents: cents,
  category: '其他', categoryConfidence: 'uncertain', sourceStatus: 'imported', spendingNature: 'occasional', beneficiary: 'family',
  reviewStatus: cents > 30000 ? 'confirmed' : 'auto_pass',
}));

// Separate deterministic fixtures keep the original spending and refund cases intact.
function specialExpenses(): Transaction[] {
  const rows: Transaction[] = [];
  const usedIds = new Set<string>();
  function add(date: string, merchant: string, cents: number, category: Category, extra: Partial<Transaction>) {
    const period = date.slice(0, 7);
    let id = `special-${date}`;
    let seq = 2;
    while (usedIds.has(id)) id = `special-${date}-${seq++}`;
    usedIds.add(id);
    rows.push({ id, cardId: 'card-morning', type: 'expense', merchant, amountCents: cents,
      transactionDate: date, statementPeriod: period, sourceStatus: 'statement_checked', reviewStatus: 'confirmed',
      categoryConfidence: 'confirmed', category, spendingNature: 'occasional', beneficiary: 'family', ...extra });
  }
  for (const [index, month] of periodMonths(DEMO_MONTH, 24).entries()) {
    const number = index % 12 + 1;
    const car = (day: string, title: string, cents: number, carCategory: CarCategory) => add(`${month}-${day}`, title, cents, '出行交通', {
      subjectId: 'car', carCategory, spendingNature: carCategory === 'insurance' ? 'recurring' : carCategory === 'other' ? 'occasional' : 'essential',
    });
    if (number % 3) car('06', '沿途加油站', 26800 + index * 345, 'energy');
    else car('06', '公共充电站', 7650 + index * 132, 'energy');
    if (number === 3) car('14', '年度车险服务', index < 12 ? 359000 : 326000, 'insurance');
    if (number === 5 || number === 11) car('10', '常规保养中心', 45800 + index * 610, 'maintenance');
    if (number % 3 === 0) car('18', '高速通行与停车', 8250 + index * 175, 'parking');
    if (number === 9) car('08', '车辆年检服务', 26000, 'other');
    if (number === 12) car('11', '自助洗车站', 3500, 'other');
    if (number % 4 === 0) add(`${month}-13`, number === 8 ? '节日礼品店' : '聚会餐厅', 38600 + index * 1140,
      number === 8 ? '家庭人情' : '餐饮', { beneficiary: 'social' });
    // Richer monthly persona spending across child, spouse, elder, self, and social (2025-01 to 2026-11)
    if (month !== DEMO_MONTH) {
      if (number % 2 === 1) {
        add(`${month}-09`, '启蒙绘本与教具馆', 24800 + (index % 5) * 4200, '医疗教育', { cardId: 'card-north', beneficiary: 'child', spendingNature: 'essential' });
        add(`${month}-19`, '暖阳康养体检药房', 31200 + (index % 4) * 5500, '医疗教育', { cardId: 'card-grove', beneficiary: 'elder', spendingNature: 'essential' });
      } else {
        add(`${month}-17`, '初雪风尚服饰馆', 42600 + (index % 5) * 6800, '购物', { cardId: 'card-morning', beneficiary: 'spouse', spendingNature: 'occasional' });
        add(`${month}-21`, '跃动健身运动馆', 19800 + (index % 3) * 3500, '其他', { cardId: 'card-lake', beneficiary: 'self', spendingNature: 'recurring' });
      }
      if (number % 3 === 1) {
        add(`${month}-25`, '知味商务茶叙', 46800 + (index % 4) * 7200, '餐饮', { cardId: 'card-sea', beneficiary: 'social', spendingNature: 'occasional' });
      }
    }
  }
  // Additional December 2026 major expenses (> ¥1,000) while keeping December credit spending within statement debt + repayments
  add('2026-12-10', '星耀少儿英语课', 118000, '医疗教育', { cardId: 'card-north', beneficiary: 'child', spendingNature: 'recurring' });
  add('2026-12-14', '康宁长辈年度体检', 106000, '医疗教育', { cardId: 'card-grove', beneficiary: 'elder', spendingNature: 'essential' });
  // Fictional "亲密付" samples in Oct/Nov 2026 so user can immediately test Copilot: "所有亲密付的，都算在老婆头上"
  add('2026-10-18', '亲密付-星光超市', 26800, '购物', { cardId: 'card-sea', beneficiary: 'family', spendingNature: 'essential' });
  add('2026-11-08', '亲密付-微光咖啡', 8600, '餐饮', { cardId: 'card-morning', beneficiary: 'family', spendingNature: 'occasional' });
  add('2026-11-23', '亲密付-初雪服饰', 45900, '购物', { cardId: 'card-morning', beneficiary: 'family', spendingNature: 'occasional' });
  add('2026-11-16', '差旅住宿服务', 138000, '住宿旅行', { isWorkAdvance: true, workReimbursementStatus: 'reimbursed' });
  add('2026-12-07', '办公用品采购', 86500, '购物', { isWorkAdvance: true, workReimbursementStatus: 'submitted' });
  return rows;
}

// Fictional pay slips, quarterly distributions and standing orders. Statement
// balances below are independent fixtures, never copied from the book balance.
const incomeRecords: IncomeRecord[] = [];
const accountTransfers: AccountTransfer[] = [];
for (const [index, month] of periodMonths(DEMO_MONTH, 24).entries()) {
  incomeRecords.push({ id: `salary-${month}`, date: `${month}-08`, accountId: 'bank-sea', incomeType: 'salary',
    source: '星际科技月薪', amountCents: index < 12 ? 1250000 : 1380000, note: '模拟税后工资' });
  if (index % 3 === 2) incomeRecords.push({ id: `dividend-${month}`, date: `${month}-18`, accountId: 'bank-sail',
    incomeType: 'investment', source: '宽基指数分红', amountCents: 32800, note: '模拟现金分红' });
  if (index === 0 || index === 13) incomeRecords.push({ id: `gift-${month}`, date: `${month}-16`, accountId: 'bank-dawn',
    incomeType: 'family_gift', source: '长辈新春赠与', amountCents: 200000, note: '虚构节日红包' });
  accountTransfers.push({ id: `saving-${month}`, date: `${month}-10`, fromAccountId: 'bank-sea', toAccountId: 'bank-sail',
    amountCents: 450000, kind: 'bank_transfer', note: '每月定额转存' });
}
accountTransfers.push(
  { id: 'transfer-pay-01', date: '2026-12-05', fromAccountId: 'bank-sea', toAccountId: 'card-sea', amountCents: 127800,
    kind: 'card_repayment', linkedStatementId: 'st-01', linkedPaymentId: 'pay-01', note: '星海还款' },
  { id: 'transfer-pay-02', date: '2026-12-08', fromAccountId: 'bank-dawn', toAccountId: 'card-morning', amountCents: 120000,
    kind: 'card_repayment', linkedStatementId: 'st-03', linkedPaymentId: 'pay-02', note: '晨光还款' },
);

function plan(scene: RewardPlan['scene'], baseBps: number, sceneBps: number, mobileBps: number,
  pointsPerYuan = 0, walletFeeBps = 0, fxBps = 150): RewardPlan {
  return { scene, baseBps, pointsPerYuan, walletFeeBps, fxBps,
    world: { capKind: 'spend', limitCents: 10000000, usedCents: 0, rateBps: sceneBps },
    mobile: { capKind: 'spend', limitCents: 8000000, usedCents: 0, rateBps: mobileBps } };
}
const plans: Record<string, RewardPlan> = {
  'card-sea': plan('all', 40, 200, 200, 1, 300, 100),
  'card-cloud': plan('travel', 100, 350, 100, 3, 0, 0),
  'card-morning': plan('dining', 80, 400, 50, 2),
  'card-lake': plan('large', 110, 150, 40),
  'card-north': plan('energy', 40, 460, 0),
  'card-grove': plan('abroad', 80, 300, 0, 0, 0, 20),
};

const demoLedger: LedgerData = {
  schemaVersion: 3,
  pointPrograms: [
    { id: 'pool-sea', bankName: '星海银行', programName: '星海积分池', linkedCardIds: ['card-sea'], balancePoints: 56820,
      valuationPer10kCents: 2000, redeemStepPoints: 10000, expiringPoints30d: 12000, expiringDate: '2027-01-10', updatedAt: demoTimestamp },
    { id: 'pool-cloud', bankName: '云帆银行', programName: '云帆里程积分', linkedCardIds: ['card-cloud'], balancePoints: 32150,
      valuationPer10kCents: 4800, redeemStepPoints: 5000, expiringPoints30d: 0, updatedAt: demoTimestamp },
    { id: 'pool-morning', bankName: '晨光银行', programName: '晨光生活分', linkedCardIds: ['card-morning'], balancePoints: 860,
      valuationPer10kCents: 1200, redeemStepPoints: 1000, expiringPoints30d: 0, updatedAt: demoTimestamp },
  ],
  cardBenefits: [
    { id: 'lounge', cardId: 'card-sea', name: '机场贵宾厅', category: '出行', totalCount: 4, usedCount: 1, resetCycle: '年',
      expiresAt: '2026-12-31', officialValueCents: 26800, perceivedValueCents: 6500, needBooking: false, note: '出示当日登机凭证' },
    { id: 'ride', cardId: 'card-cloud', name: '专车接送机', category: '出行', totalCount: 2, usedCount: 0, resetCycle: '季',
      expiresAt: '2027-01-15', officialValueCents: 32000, perceivedValueCents: 10500, needBooking: true, note: '提前两天预约' },
    { id: 'hotel', cardId: 'card-cloud', name: '山湾酒店礼遇', category: '酒店', totalCount: 1, usedCount: 0, resetCycle: '年',
      expiresAt: '2027-03-12', officialValueCents: 68000, perceivedValueCents: 24000, needBooking: true, note: '含双人早餐' },
    { id: 'film', cardId: 'card-lake', name: '全年影音会员', category: '影音', totalCount: 1, usedCount: 1, resetCycle: '年',
      expiresAt: '2026-12-31', officialValueCents: 19800, perceivedValueCents: 8000, needBooking: false, note: '激活后一年有效' },
    { id: 'wash', cardId: 'card-morning', name: '免费洗车', category: '生活', totalCount: 2, usedCount: 0, resetCycle: '月',
      expiresAt: '2027-01-02', officialValueCents: 5800, perceivedValueCents: 2000, needBooking: false, note: '限基础清洗' },
    { id: 'health', cardId: 'card-sea', name: '年度口腔检查', category: '健康', totalCount: 1, usedCount: 0, resetCycle: '年',
      expiresAt: '2027-08-31', officialValueCents: 38000, perceivedValueCents: 9600, needBooking: true, note: '工作日可用' },
  ],
  cardRewards: [
    { id: 'reward-1', cardId: 'card-sea', kind: 'cashback', date: '2026-11-06', amountCents: 12680 },
    { id: 'reward-2', cardId: 'card-cloud', kind: 'redemption', programId: 'pool-cloud', points: 10000, date: '2026-10-10', amountCents: 4500 },
    { id: 'reward-3', cardId: 'card-sea', kind: 'benefit', benefitId: 'lounge', date: '2026-09-20', amountCents: 6500 },
    { id: 'reward-4', cardId: 'card-lake', kind: 'benefit', benefitId: 'film', date: '2026-05-02', amountCents: 8000 },
  ],
  investmentPolicy: { targetBps: { cash: 2000, fixed_income: 3000, securities: 5000, wealth: 0, other: 0 },
    reserveMonths: 6, principles: ['单类权益不超过 60%', '保留 6 个月应急现金'] },
  bankAccounts: [
    { id: 'bank-sea', bankName: '星海银行', alias: '星海工资卡', last4: '6001', accountType: 'checking', openingDate: '2025-01-01',
      openingBalanceCents: 320000, reconciledAsOf: '2026-12-28', reconciledBalanceCents: 20952200, themeColor: '#3B6E7C' },
    { id: 'bank-sail', bankName: '云帆银行', alias: '云帆储蓄卡', last4: '6002', accountType: 'savings', openingDate: '2025-01-01',
      openingBalanceCents: 1000000, reconciledAsOf: '2026-12-28', reconciledBalanceCents: 12062400, themeColor: '#047965' },
    { id: 'bank-dawn', bankName: '晨光银行', alias: '晨光备用卡', last4: '6003', accountType: 'checking', openingDate: '2025-01-01',
      openingBalanceCents: 200000, reconciledAsOf: '2026-12-28', reconciledBalanceCents: 479950, themeColor: '#a64c34' },
  ],
  incomeRecords, accountTransfers,
  subjects: [],
  workEntries: [
    { id: 'work-fund', type: 'deposit', title: '单位周转备用金', amountCents: 100000, date: '2026-11-01', status: 'received' },
    { id: 'work-receipt', type: 'reimbursement_in', title: '差旅费报销', amountCents: 138000, date: '2026-11-25', status: 'received', expenseKey: 'card:special-2026-11-16' },
    { id: 'work-print', type: 'expense', title: '会议资料印制', amountCents: 23600, date: '2026-12-12', status: 'pending' },
  ],
  assets: positions.map((item, index) => ({ ...item, id: `holding-${index + 1}`, updatedAt: demoTimestamp })),
  cards: cards.map(card => ({ ...card, rewardPlan: plans[card.id],
    waiverManualProgress: card.id === 'card-grove' ? { completed: 4800, target: 6000, updatedAt: DEMO_TODAY } : card.waiverManualProgress })),
  transactions: [
    tx({ id: 'tx-01', cardId: 'card-sea', type: 'expense', merchant: '星光超市', amountCents: 128800, transactionDate: '2026-11-27', statementPeriod: '2026-12', category: '购物', reviewStatus: 'confirmed' }),
    tx({ id: 'tx-02', cardId: 'card-sea', type: 'refund', merchant: '星光超市退款', amountCents: 128800, transactionDate: '2026-12-04', statementPeriod: '2026-12', category: '购物', reviewStatus: 'auto_pass', note: '跨月退款，待关联上月消费' }),
    tx({ id: 'tx-03', cardId: 'card-sea', type: 'expense', merchant: '星光超市', amountCents: 128800, transactionDate: '2026-12-04', statementPeriod: '2026-12', category: '购物', reviewStatus: 'confirmed' }),
    tx({ id: 'tx-12', cardId: 'card-sea', type: 'refund', merchant: '星光超市部分退款', amountCents: 3000, transactionDate: '2026-12-08', statementPeriod: '2026-12', category: '购物', reviewStatus: 'auto_pass', note: '当月部分退款，已手动关联同月消费' }),
    tx({ id: 'tx-04', cardId: 'card-cloud', type: 'expense', merchant: '云端航空', amountCents: 258000, transactionDate: '2026-12-02', statementPeriod: '2026-12', category: '住宿旅行', reviewStatus: 'pending' }),
    tx({ id: 'tx-05', cardId: 'card-cloud', type: 'utility_payment', merchant: '城市能源缴费', amountCents: 36800, transactionDate: '2026-12-03', statementPeriod: '2026-12', category: '家庭人情', reviewStatus: 'pending' }),
    tx({ id: 'tx-06', cardId: 'card-morning', type: 'expense', merchant: '微光咖啡', amountCents: 6800, transactionDate: '2026-12-01', statementPeriod: '2026-12', category: '餐饮', reviewStatus: 'auto_pass' }),
    tx({ id: 'tx-07', cardId: 'card-morning', type: 'expense', merchant: '微光咖啡', amountCents: 6800, transactionDate: '2026-12-01', statementPeriod: '2026-12', category: '餐饮', reviewStatus: 'auto_pass', note: '同日同卡同商户同金额，保留并提示疑似重复' }),
    tx({ id: 'tx-08', cardId: 'card-lake', type: 'expense', merchant: '像素工坊', amountCents: 89900, transactionDate: '2026-11-18', statementPeriod: '2026-11', category: '订阅数码', reviewStatus: 'confirmed' }),
    tx({ id: 'tx-09', cardId: 'card-sea', type: 'interest', merchant: '星海银行利息', amountCents: 2160, transactionDate: '2026-12-08', statementPeriod: '2026-12', category: '其他', reviewStatus: 'auto_pass', feeStatus: 'pending_check' }),
    tx({ id: 'tx-10', cardId: 'card-cloud', type: 'late_fee', merchant: '云帆银行违约金', amountCents: 5000, transactionDate: '2026-11-26', statementPeriod: '2026-11', category: '其他', reviewStatus: 'auto_pass', feeStatus: 'discovered' }),
    tx({ id: 'tx-11', cardId: 'card-morning', type: 'annual_fee', merchant: '晨光银行年费', amountCents: 8800, transactionDate: '2026-11-20', statementPeriod: '2026-11', category: '其他', reviewStatus: 'auto_pass', feeStatus: 'resolved' }),
    tx({ id: 'tx-13', cardId: 'card-lake', type: 'expense', merchant: '光屿数码集', amountCents: 79800, transactionDate: '2026-12-19', statementPeriod: '2027-01', category: '订阅数码', reviewStatus: 'flagged', sourceStatus: 'imported' }),
    tx({ id: 'tx-14', cardId: 'card-sea', type: 'expense', merchant: '纸月百货', amountCents: 52900, transactionDate: '2025-12-28', statementPeriod: '2026-01', category: '购物', reviewStatus: 'confirmed' }),
    tx({ id: 'tx-15', cardId: 'card-sea', type: 'refund', merchant: '纸月百货退货', amountCents: 25000, transactionDate: '2026-01-06', statementPeriod: '2026-01', category: '购物', reviewStatus: 'auto_pass' }),
    ...generateDemoExpenses(),
    ...specialExpenses(),
    ...ambiguousExpenses,
  ],
  refundAllocations: [
    { id: 'allocation-demo', refundTransactionId: 'tx-12', expenseTransactionId: 'tx-03', amountCents: 3000, createdAt: '2026-12-09T09:00:00.000Z', note: '同月部分退款' },
    { id: 'allocation-year', refundTransactionId: 'tx-15', expenseTransactionId: 'tx-14', amountCents: 25000, createdAt: '2026-01-07T09:00:00.000Z', note: '跨年退货，回溯至上年 12 月' },
  ],
  statements: [
    { id: 'st-01', cardId: 'card-sea', statementPeriod: '2026-12', statementBalanceCents: 326400, minimumPaymentCents: 32640, dueDate: '2026-12-28', remainingAmountAsOfCents: 198600, balanceAsOf: '2026-12-12', coverageStatus: 'partial_details', sourceNote: '已导入部分明细，余额快照来自银行页面' },
    { id: 'st-02', cardId: 'card-cloud', statementPeriod: '2026-12', statementBalanceCents: 470000, minimumPaymentCents: 47000, dueDate: '2026-12-20', remainingAmountAsOfCents: 470000, balanceAsOf: '2026-12-10', coverageStatus: 'summary_only', sourceNote: '仅手工建档摘要，等待明细' },
    { id: 'st-03', cardId: 'card-morning', statementPeriod: '2026-11', statementBalanceCents: 120000, minimumPaymentCents: 12000, dueDate: '2026-12-12', coverageStatus: 'complete_details', sourceNote: '账单已核对' },
    { id: 'st-04', cardId: 'card-lake', statementPeriod: '2026-12', statementBalanceCents: 0, minimumPaymentCents: 0, dueDate: '2026-12-23', coverageStatus: 'missing', sourceNote: '尚未收到本期账单' },
  ],
  repayments: [
    { paymentId: 'pay-01', statementId: 'st-01', cardId: 'card-sea', amountCents: 127800, paidDate: '2026-12-05', evidenceType: 'user_declared', note: '用户已操作还款，等待银行入账' },
    { paymentId: 'pay-02', statementId: 'st-03', cardId: 'card-morning', amountCents: 120000, paidDate: '2026-12-08', evidenceType: 'bank_confirmed' },
  ],
  importBatches: [{ id: 'batch-demo', createdAt: '2026-12-01T09:00:00.000Z', sourceName: '虚构演示银行流水.xlsx', fingerprint: 'demo-2026', transactionIds: ['tx-01', 'tx-02', 'tx-03'], status: 'active' }],
  merchantRules: { 微光咖啡: '餐饮', 星光超市: '购物' },
  settings: { reviewThresholdCents: 30000, thresholdComparison: '>' },
  updatedAt: demoTimestamp,
};

function demoHistory(data: LedgerData) {
  const holdings = (data.assets ?? []).filter(item => !item.linkedBankAccountId);
  const deposits = sumCents(holdings.filter(item => item.category === 'cash').map(item => toCnyCents(item.marketValueCents, item.currency)));
  // In this fixture December's net purchases are on credit. Reconstruct November's
  // closing debt from outstanding bills and actual repayments, independently of valuations.
  const repaid = sumCents(data.repayments.filter(row => row.paidDate.startsWith(DEMO_MONTH)).map(row => row.amountCents));
  const openingDebt = calculateNetWorth(data).totalLiabilitiesCents + repaid - familyCashFlow(data, DEMO_MONTH).expenseCents;
  const months = periodMonths(DEMO_MONTH, 24).slice(0, -1);
  return months.map((month, index) => {
    const age = months.length - index;
    const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
    const banks = sumCents((data.bankAccounts ?? []).map(account => accountBalance(data, account.id, end)));
    const investments = holdings.filter(item => item.category !== 'cash').map(({ id, costCents, currency, marketValueCents }, i) => {
      const driftBps = age * (18 + i * 4) + [0, 12, -20, 35, -12, 8][age % 6];
      return { id, currency, costCents, marketValueCents: Math.round(marketValueCents * (10000 - driftBps) / 10000) };
    });
    const totalAssetsCents = banks + deposits + sumCents(investments.map(row => toCnyCents(row.marketValueCents, row.currency)));
    const totalLiabilitiesCents = age === 1 ? openingDebt : 138000 + (index * 79100) % 453000;
    return { month, totalAssetsCents, totalLiabilitiesCents, netWorthCents: totalAssetsCents - totalLiabilitiesCents, investments };
  });
}

export const DEMO_DATA = withCurrentSnapshot(withJournal({ ...demoLedger, netWorthSnapshots: demoHistory(demoLedger) }), DEMO_MONTH);

export function emptyLedger(): LedgerData {
  return { ...structuredClone(EMPTY_LEDGER), updatedAt: new Date().toISOString() };
}
