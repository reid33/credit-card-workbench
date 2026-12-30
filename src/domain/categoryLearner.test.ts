import { describe, expect, it } from 'vitest';
import { analyzeSpending } from './analytics';
import { autoClassifyAllExpenses } from './index';
import { appendTransactions, categoryRules, classifyExpense, confirmCategory, deleteCategoryRule, needsCategory, recurringMerchants, saveCategoryRule, spendingProfile } from './categoryLearner';
import { parseImportedRows, parseMarkdownTable, rowsToTransactions } from './importers';
import { EMPTY_LEDGER, type CategoryRule, type Transaction } from './types';
import { DEMO_DATA, emptyLedger } from '../storage/demoData';

const rule: CategoryRule = { id: 'keyword', matchType: 'keyword', pattern: '星澜', category: '餐饮', createdAt: '2026-12-01', hitCount: 0 };
const expense: Transaction = {
  id: 'a', cardId: 'c', type: 'expense', merchant: '特约商户·星澜汇', category: '其他',
  amountCents: 32500, reviewStatus: 'pending', sourceStatus: 'imported', transactionDate: '2026-12-20', statementPeriod: '2027-01',
};
const data = { ...EMPTY_LEDGER, transactions: [expense, { ...expense, id: 'b' }, { ...expense, id: 'c', merchant: '扫码收款·星澜南馆' }] };

describe('category confidence and learning', () => {
  it('infers legacy profiles from distinct confirmed months, never from same-day duplicates or pending rows', () => {
    const meal = { ...expense, category: '餐饮', reviewStatus: 'auto_pass' } as const;
    const prior = { ...meal, transactionDate: '2026-11-20' };
    const none = recurringMerchants([meal, meal, { ...prior, reviewStatus: 'pending' }]);
    expect(spendingProfile(meal, none)).toEqual({ spendingNature: 'essential', beneficiary: 'family' });
    const repeats = recurringMerchants([prior, meal]);
    expect(spendingProfile(meal, repeats).spendingNature).toBe('recurring');
    expect(spendingProfile({ ...meal, spendingNature: 'occasional', beneficiary: 'self' }, repeats))
      .toEqual({ spendingNature: 'occasional', beneficiary: 'self' });
  });

  it('learns all three fields for history, preview, import and new entries while preserving manual decisions', () => {
    const profile = { spendingNature: 'recurring', beneficiary: 'child' } as const;
    const manual = confirmCategory(data, 'c', '餐饮', undefined, false, { beneficiary: 'elder' });
    const learned = confirmCategory(manual, 'a', '医疗教育', { ...rule, ...profile }, true);
    expect(learned.transactions.slice(0, 2)).toMatchObject([profile, { ...profile, reviewStatus: 'pending', statementPeriod: '2027-01' }]);
    expect(learned.transactions[2].beneficiary).toBe('elder');
    const preview = parseImportedRows([{ 日期: '2026-12-01', 商户: '星澜学堂', 金额: '72' }], learned.settings, 'paste', categoryRules(learned));
    expect(preview[0]).toMatchObject({ category: '医疗教育', ...profile });
    const imported = rowsToTransactions(preview, 'c', 'batch', learned.settings, () => 'import');
    expect(imported[0]).toMatchObject(profile);
    const next = appendTransactions(learned, [...imported, { ...expense, id: 'new' }]);
    expect(next.transactions.slice(-2)).toMatchObject([profile, profile]);
    expect(categoryRules(next)[0].hitCount).toBe(3);
    const updated = saveCategoryRule(next, { ...rule, beneficiary: 'spouse' }, true);
    expect(updated.transactions[0].beneficiary).toBe('child');
    expect(updated.transactions[1]).toMatchObject({ beneficiary: 'spouse', spendingNature: 'recurring' });
  });

  it('flags genuinely ambiguous descriptions after stripping channels, even with a suggested category', () => {
    for (const prefix of ['特约商户', '平台商户', '未知商户', '扫码收款', '聚合支付', '个人收款', '未命名商户']) {
      expect(classifyExpense(prefix + '·咖啡', [])).toMatchObject({ category: '餐饮', categoryConfidence: 'uncertain' });
      expect(classifyExpense(`网上消费 支付宝，${prefix}`, [], '购物').categoryConfidence).toBe('uncertain');
    }
    for (const channel of ['', '支付宝', '网上消费 财付通，', '（消费）微信支付-', '云闪付']) {
      expect(classifyExpense(channel, [], '购物').categoryConfidence).toBe('uncertain');
    }
    expect(classifyExpense('星澜汇', [])).toEqual({ category: '其他', categoryConfidence: 'inferred' });
    expect(classifyExpense('星澜地铁', [])).toMatchObject({ category: '出行交通', categoryConfidence: 'inferred' });
    expect(classifyExpense('星澜汇', [], '家庭人情').category).toBe('家庭人情');
    expect(needsCategory({ ...expense, type: 'refund' })).toBe(false);
  });

  it('strips stacked consumption and payment prefixes before exact matching and ambiguity checks', () => {
    for (const name of ['拼多多平台商户', '沃尔玛']) {
      const merchant = `支付宝-消费-${name}`;
      expect(classifyExpense(merchant, [])).toMatchObject({ category: '购物', categoryConfidence: 'inferred' });
      expect(classifyExpense(merchant, [{ ...rule, matchType: 'exact', pattern: name }])).toMatchObject({ categoryConfidence: 'learned', ruleId: rule.id });
    }
    expect(classifyExpense('消费 京东支付-个人收款', [])).toEqual({ category: '其他', categoryConfidence: 'uncertain' });
    expect(classifyExpense('消费 京东支付-星澜', [{ ...rule, matchType: 'exact' }]).ruleId).toBe(rule.id);
  });

  it('recognizes mobile and software subscriptions, group shopping and car insurance', () => {
    for (const merchant of ['中移动', 'OpenRouter', 'ANTHROPIC', 'Cursor']) {
      expect(classifyExpense(`消费 京东支付-${merchant}`, [])).toEqual({ category: '订阅数码', categoryConfidence: 'inferred', spendingNature: 'recurring' });
    }
    for (const merchant of ['格物致品', '快团团']) {
      expect(classifyExpense(merchant, [])).toEqual({ category: '购物', categoryConfidence: 'inferred', spendingNature: 'occasional' });
    }
    expect(classifyExpense('支付宝-消费-财产保险股份有限公司', [])).toEqual({ category: '出行交通', categoryConfidence: 'inferred',
      spendingNature: 'recurring', subjectId: 'car', carCategory: 'insurance' });
  });

  it.each([
    ['网上消费 支付宝，淘宝天猫', '购物', 'occasional'], ['多多支付-拼多多', '购物', 'occasional'],
    ['(消费)财付通，山姆会员商店', '购物', 'essential'], ['微信支付·永辉超市', '购物', 'essential'],
    ['网上消费 支付宝，上海拉扎斯信息科技有限公司', '餐饮', 'essential'], ['财付通，三快科技', '餐饮', 'essential'],
    ['（消费）云闪付-壹佰米', '餐饮', 'essential'], ['快捷支付·咖啡', '餐饮', 'essential'],
    ['财付通，嘀嘀出行', '出行交通', 'essential'], ['支付宝-铁路12306', '出行交通', 'essential'],
    ['微信支付*携程', '住宿旅行', 'occasional'], ['支付宝，飞猪', '住宿旅行', 'occasional'],
    ['财付通，腾讯视频', '订阅数码', 'recurring'], ['云闪付：OpenAI', '订阅数码', 'recurring'],
    ['网上消费 Apple iCloud', '订阅数码', 'recurring'], ['支付宝-中国移动话费', '订阅数码', 'recurring'],
    ['财付通，体检中心', '医疗教育', 'essential'], ['支付宝，学校', '医疗教育', 'essential'],
    ['财付通，物业水电燃气', '家庭人情', 'recurring'], ['微信支付-鲜花礼品', '家庭人情', 'occasional'],
  ] as const)('recognizes %s without mistaking its channel for a merchant', (merchant, category, spendingNature) => {
    expect(classifyExpense(merchant, [])).toEqual({ category, spendingNature, categoryConfidence: 'inferred' });
    expect(needsCategory({ ...expense, category, merchant })).toBe(false);
  });

  it.each([
    ['中石化', 'energy'], ['中石油加油站', 'energy'], ['静态交通', 'parking'], ['停车场', 'parking'], ['高速', 'parking'],
    ['ETC', 'parking'], ['平安车险', 'insurance'], ['途虎养车', 'maintenance'], ['汽车4S店', 'maintenance'], ['汽修保养', 'maintenance'],
  ] as const)('keeps %s car tags through preview and import', (name, carCategory) => {
    const merchant = `网上消费 财付通，${name}`;
    const rows = parseImportedRows([{ 日期: '2026-12-01', 商户: merchant, 金额: '12' }], data.settings);
    const next = appendTransactions(EMPTY_LEDGER, rowsToTransactions(rows, 'c', 'batch', data.settings));
    const expected = { merchant, category: '出行交通', categoryConfidence: 'inferred', subjectId: 'car', carCategory };
    expect(rows[0]).toMatchObject(expected);
    expect(next.transactions[0]).toMatchObject(expected);
  });

  it('reclassifies history once, honoring learned rules across channels and preserving manual and non-personal rows', () => {
    const learned = { ...rule, matchType: 'exact' as const, pattern: '财付通，星澜', category: '医疗教育' as const, beneficiary: 'child' as const };
    const fuel = { ...expense, merchant: '网上消费 支付宝，中石化', category: '购物' as const, categoryConfidence: 'inferred' as const };
    const rows: Transaction[] = [fuel, { ...expense, id: 'b', merchant: '财付通，瑞幸', categoryConfidence: 'uncertain' },
      { ...expense, id: 'c', merchant: '微信支付-星澜' }, { ...fuel, id: 'd', categoryConfidence: 'confirmed' },
      { ...fuel, id: 'e', type: 'repayment' }, { ...fuel, id: 'f', type: 'refund' }, { ...fuel, id: 'g', isWorkAdvance: true },
      { ...expense, id: 'h', merchant: '支付宝，特约商户', categoryConfidence: 'uncertain' }];
    const ledger = { ...data, categoryRules: [learned], transactions: rows };
    const before = structuredClone(ledger);
    const { next, classifiedCount, carTaggedCount } = autoClassifyAllExpenses(ledger);
    expect(ledger).toEqual(before);
    expect([classifiedCount, carTaggedCount]).toEqual([3, 1]);
    expect(next.transactions.slice(0, 3)).toMatchObject([
      { category: '出行交通', categoryConfidence: 'inferred', subjectId: 'car', carCategory: 'energy', reviewStatus: 'pending' },
      { category: '餐饮', spendingNature: 'essential', categoryConfidence: 'inferred' },
      { category: '医疗教育', categoryConfidence: 'learned', beneficiary: 'child' },
    ]);
    expect(next.transactions.slice(3)).toEqual(rows.slice(3));
    expect(categoryRules(next)[0].hitCount).toBe(1);
    expect(autoClassifyAllExpenses(next)).toEqual({ next, classifiedCount: 0, carTaggedCount: 0 });
  });

  it('prioritizes normalized exact matches over the longest keyword, built-ins and imported labels', () => {
    const rules: CategoryRule[] = [rule, { ...rule, pattern: '星澜咖啡', category: '购物' },
      { ...rule, matchType: 'exact', pattern: '星澜咖啡A', category: '订阅数码' }];
    expect(classifyExpense(' 星澜咖啡ａ ', rules, '医疗教育').category).toBe('订阅数码');
    expect(classifyExpense('星澜咖啡B', rules)).toMatchObject({ category: '购物', categoryConfidence: 'learned' });
  });

  it('confirms just the selected row when history is unchecked, including explicit 其他', () => {
    const next = confirmCategory(data, 'a', '其他', { ...rule, matchType: 'exact' });
    expect(next.transactions.filter(needsCategory).map(row => row.id)).toEqual(['b', 'c']);
    expect(next.transactions[0]).toEqual({ ...expense, categoryConfidence: 'confirmed' });
    expect(next.merchantRules[expense.merchant]).toBe('其他');
    expect(data.transactions[0]).toEqual(expense);
  });

  it('learns only matching uncertain expenses, preserving manual, learned, review and source states', () => {
    const base = { ...data, transactions: [...data.transactions,
      { ...expense, id: 'd', categoryConfidence: 'confirmed' as const }, { ...expense, id: 'e', type: 'refund' as const },
      { ...expense, id: 'f', categoryConfidence: 'learned' as const }] };
    const result = confirmCategory(base, 'a', '购物', rule, true);
    expect(result.transactions.map(row => row.category)).toEqual(['购物', '购物', '购物', '其他', '其他', '其他']);
    expect(result.transactions[1]).toEqual({ ...expense, id: 'b', category: '购物', categoryConfidence: 'learned' });
    expect(categoryRules(result)[0].hitCount).toBe(2);
    expect(categoryRules(saveCategoryRule(result, rule, true))[0].hitCount).toBe(2);
  });

  it('never lets keyword backfill override a more specific rule', () => {
    const next = saveCategoryRule({ ...data, merchantRules: { [expense.merchant]: '购物' as const } }, rule, true);
    expect(next.transactions.filter(needsCategory)).toHaveLength(2);
    expect(next.transactions[2].category).toBe('餐饮');
  });

  it('updates and deletes legacy rules without resurrecting them on reload', () => {
    const old = { ...data, merchantRules: { 星澜: '购物' as const } };
    const next = saveCategoryRule(old, { ...rule, matchType: 'exact' });
    expect(categoryRules(next)).toHaveLength(1);
    expect(next.merchantRules).toEqual({ 星澜: '餐饮' });
    const removed = deleteCategoryRule(next, categoryRules(next)[0].id);
    expect(categoryRules(JSON.parse(JSON.stringify(removed)))).toHaveLength(0);
  });

  it('does not count previews, skipped duplicates or non-expenses; imported and manual expenses share rules', () => {
    const ledger = saveCategoryRule(EMPTY_LEDGER, rule);
    const raw = parseMarkdownTable('| 日期 | 账期 | 商户 | 金额 | 类型 |\n| --- | --- | --- | --- | --- |\n| 2026-12-20 | 2027-01 | 星澜汇 | 325 | 消费 |\n| 2026-12-20 | 同上 | 星澜汇 | 325 | 消费 |');
    const preview = parseImportedRows(raw, ledger.settings, 'demo', categoryRules(ledger));
    expect(preview[0]).toMatchObject({ category: '餐饮', categoryConfidence: 'learned' });
    expect(categoryRules(ledger)[0].hitCount).toBe(0);
    const rows = rowsToTransactions(preview.slice(0, 1), 'c', 'batch', ledger.settings, () => 'imported');
    const next = appendTransactions(ledger, [...rows, expense, { ...expense, id: 'u', type: 'utility_payment' }]);
    expect(next.transactions[0]).toMatchObject({ categoryConfidence: 'learned', reviewStatus: 'pending', statementPeriod: '2027-01' });
    expect(next.transactions[1].category).toBe('餐饮');
    expect(next.transactions[2].category).toBe('其他');
    expect(categoryRules(next)[0].hitCount).toBe(2);
  });

  it('rejects empty rules and unrelated keywords', () => {
    expect(() => saveCategoryRule(data, { ...rule, pattern: ' ' })).toThrow();
    expect(() => confirmCategory(data, 'a', '购物', { ...rule, pattern: '无关' })).toThrow();
  });

  it('reconciles demo drill-down totals after a backfill and keeps personal mode empty', () => {
    const queue = DEMO_DATA.transactions.filter(needsCategory);
    expect(queue).toHaveLength(7);
    const next = confirmCategory(DEMO_DATA, queue[0].id, '餐饮', rule, true);
    expect(next.transactions.filter(needsCategory)).toHaveLength(4);
    const options = { month: '2026-12', view: 'month', basis: 'net' } as const;
    const before = analyzeSpending(DEMO_DATA, options);
    const after = analyzeSpending(next, options);
    expect(after.comparison).toEqual(before.comparison);
    expect(after.categories.find(row => row.key === '餐饮')!.amountCents - before.categories.find(row => row.key === '餐饮')!.amountCents).toBe(19030);
    expect(categoryRules(emptyLedger())).toEqual([]);
  });
});
