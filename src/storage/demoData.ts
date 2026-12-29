import type { Category, LedgerData, Transaction } from '../domain/types';

const cards = [
  { id: 'card-sea', bankName: '星海银行', cardName: '星海臻享白金卡', last4: '1001', creditLimitCents: 5000000, billingDay: 8, dueDay: 28, annualFeeMonth: 3, waiverRuleText: '12 次刷免', waiverManualProgress: { completed: 8, target: 12, updatedAt: '2026-12-01' }, tags: ['常用'], status: 'active' as const, themeColor: '#3655d8' },
  { id: 'card-cloud', bankName: '云帆银行', cardName: '云帆旅行卡', last4: '1002', creditLimitCents: 3000000, billingDay: 15, dueDay: 5, annualFeeMonth: 7, waiverRuleText: '年消费 12,000 元', waiverManualProgress: { completed: 8600, target: 12000, updatedAt: '2026-11-26' }, tags: ['旅行'], status: 'active' as const, themeColor: '#0f9f82' },
  { id: 'card-morning', bankName: '晨光银行', cardName: '晨光生活金卡', last4: '1003', creditLimitCents: 2000000, billingDay: 20, dueDay: 12, annualFeeMonth: 11, waiverRuleText: '6 次刷免', waiverManualProgress: { completed: 4, target: 6, updatedAt: '2026-12-02' }, tags: ['日常'], status: 'active' as const, themeColor: '#e66b5d' },
  { id: 'card-lake', bankName: '澄湖银行', cardName: '澄湖数码卡', last4: '1004', creditLimitCents: 1500000, billingDay: 3, dueDay: 23, annualFeeMonth: 9, waiverRuleText: '3 次刷免', waiverManualProgress: { completed: 3, target: 3, updatedAt: '2026-10-10' }, tags: ['已达标'], status: 'active' as const, themeColor: '#8b5cf6' },
  { id: 'card-north', bankName: '北辰银行', cardName: '北辰悦享卡', last4: '1005', creditLimitCents: 1000000, billingDay: 12, dueDay: 2, annualFeeMonth: 5, waiverRuleText: '12 次刷免', waiverManualProgress: { completed: 2, target: 12, updatedAt: '2026-12-01' }, tags: ['待换卡', '待注销'], status: 'active' as const, themeColor: '#f59e0b' },
  { id: 'card-grove', bankName: '青栀银行', cardName: '青栀亲友卡', last4: '1006', creditLimitCents: 800000, billingDay: 25, dueDay: 15, annualFeeMonth: 1, waiverRuleText: '年消费 6,000 元', tags: ['低频'], status: 'active' as const, themeColor: '#14b8a6' },
  { id: 'card-archived', bankName: '远岚银行', cardName: '远岚经典卡', last4: '1007', creditLimitCents: 800000, billingDay: 10, dueDay: 1, annualFeeMonth: 8, waiverRuleText: '6 次刷免', tags: ['已注销'], status: 'archived' as const, themeColor: '#64748b' },
];

const tx = (item: Omit<LedgerData['transactions'][number], 'sourceStatus'> & { sourceStatus?: 'imported' | 'statement_checked' }) => ({ sourceStatus: 'statement_checked' as const, ...item });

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
  return result;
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
  category: '其他', categoryConfidence: 'uncertain', sourceStatus: 'imported',
  reviewStatus: cents > 30000 ? 'confirmed' : 'auto_pass',
}));

export const DEMO_DATA: LedgerData = {
  schemaVersion: 1,
  cards,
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
  updatedAt: '2026-12-29T09:00:00.000Z',
};

export function emptyLedger(): LedgerData {
  return { ...DEMO_DATA, schemaVersion: 1, cards: [], transactions: [], refundAllocations: [], statements: [], repayments: [], importBatches: [], merchantRules: {}, updatedAt: new Date().toISOString() };
}
