import { isConfirmedExpense } from './calculations';
import type { Category, CategoryConfidence, CategoryRule, LedgerData, ResolvedProfile, SpendingNature, SpendingProfile, Transaction } from './types';

const normalize = (text: string) => text.normalize('NFKC').trim().toLowerCase();
const ambiguous = /特约商户|快捷支付|平台商户|未知商户|扫码收款|聚合支付|扫码支付|未命名商户|个人收款|财付通|云闪付|支付宝|微信支付/;
const heuristics: [Category, RegExp][] = [
  ['餐饮', /餐饮|餐厅|咖啡|面包|饭店|外卖|火锅|小吃|茶饮/],
  ['出行交通', /打车|出租车|地铁|公交|出行|加油|停车|铁路|高铁/],
  ['住宿旅行', /酒店|宾馆|民宿|航空|旅行|机票|旅舍/],
  ['订阅数码', /订阅|影音|会员|软件|数码|云存储/],
  ['医疗教育', /医院|药房|诊所|医疗|教育|培训|书店|学费/],
  ['家庭人情', /家政|家宴|礼品|鲜花|礼金/],
  ['购物', /购物|商场|商城|百货|超市|便利店|服饰|电器/],
];

// A repeated café visit alone is weak evidence of a subscription. Look for a
// recurring service or the same ticket in different transaction months.
export function recurringMerchants(rows: Transaction[]) {
  const firstMonth = new Map<string, string>();
  const recurring = new Set<string>();
  for (const row of rows) {
    if (!isConfirmedExpense(row) || row.isWorkAdvance) continue;
    const name = normalize(row.merchant);
    const signature = row.category === '订阅数码' || /订阅|月卡|会员|租金|宽带|月费/.test(name)
      ? name : `${name}|${row.amountCents}`;
    const month = row.transactionDate.slice(0, 7);
    if (firstMonth.has(signature) && firstMonth.get(signature) !== month) recurring.add(name);
    else firstMonth.set(signature, month);
  }
  return recurring;
}

export function inferSpendingNature(row: Transaction, recurring: ReadonlySet<string>): SpendingNature {
  if (row.spendingNature) return row.spendingNature;
  if (recurring.has(normalize(row.merchant)) || /订阅|月卡|月费|自动续费|房租|宽带/.test(row.merchant)) return 'recurring';
  if (['餐饮', '出行交通', '医疗教育'].includes(row.category) || /超市|菜场/.test(row.merchant)) return 'essential';
  return 'occasional';
}

export function spendingProfile(row: Transaction, recurring: ReadonlySet<string>): ResolvedProfile {
  return { ...ruleProfile(row), spendingNature: inferSpendingNature(row, recurring), beneficiary: row.beneficiary ?? 'family' };
}

function ruleProfile(profile: SpendingProfile): SpendingProfile {
  const { spendingNature, beneficiary, subjectId, carCategory } = profile;
  return { ...(spendingNature && { spendingNature }), ...(beneficiary && { beneficiary }),
    ...('subjectId' in profile && { subjectId: subjectId || undefined, carCategory: subjectId === 'car' ? carCategory ?? 'other' : undefined }) };
}

// Read old schemaVersion 1 backups without rewriting transactions on load.
export function categoryRules(data: Pick<LedgerData, 'merchantRules' | 'categoryRules'>): CategoryRule[] {
  const rules = [...(data.categoryRules ?? [])];
  const exact = new Set(rules.filter(rule => rule.matchType === 'exact').map(rule => normalize(rule.pattern)));
  for (const [pattern, category] of Object.entries(data.merchantRules ?? {})) {
    const key = normalize(pattern);
    if (!key || exact.has(key)) continue;
    exact.add(key);
    rules.push({ id: `legacy:${key}`, pattern, matchType: 'exact', category, createdAt: '', hitCount: 0 });
  }
  return rules;
}

function withRules(data: LedgerData, rules: CategoryRule[]): LedgerData {
  const merchantRules = Object.fromEntries(rules.filter(rule => rule.matchType === 'exact').map(rule => [rule.pattern, rule.category]));
  return { ...data, categoryRules: rules, merchantRules };
}

export function deleteCategoryRule(data: LedgerData, id: string) {
  return withRules(data, categoryRules(data).filter(rule => rule.id !== id));
}

export function matchCategoryRule(merchant: string, rules: CategoryRule[]) {
  const name = normalize(merchant);
  let best: CategoryRule | undefined;
  let length = 0;
  for (const rule of rules) {
    const pattern = normalize(rule.pattern);
    if (!pattern) continue;
    if (rule.matchType === 'exact' && pattern === name) return rule;
    if (rule.matchType === 'keyword' && pattern.length > length && name.includes(pattern)) {
      best = rule;
      length = pattern.length;
    }
  }
  return best;
}

type CategoryDecision = SpendingProfile & { category: Category; categoryConfidence: CategoryConfidence; ruleId?: string };

export function classifyExpense(merchant: string, rules: CategoryRule[], provided: Category = '其他'): CategoryDecision {
  const rule = matchCategoryRule(merchant, rules);
  if (rule) return { category: rule.category, categoryConfidence: 'learned', ruleId: rule.id, ...ruleProfile(rule) };
  const category = provided !== '其他' ? provided : heuristics.find(([, re]) => re.test(merchant))?.[0] ?? '其他';
  return { category, categoryConfidence: ambiguous.test(merchant) || category === '其他' ? 'uncertain' : 'inferred' };
}

export function needsCategory(row: Transaction) {
  if (row.type !== 'expense' || row.isWorkAdvance) return false;
  return row.categoryConfidence ? row.categoryConfidence === 'uncertain' : ambiguous.test(row.merchant) || row.category === '其他';
}

function countHits(rules: CategoryRule[], hits: Map<string, number>) {
  return rules.map(rule => ({ ...rule, hitCount: rule.hitCount + (hits.get(rule.id) ?? 0) }));
}

// Only committed, retained rows count as hits. Preview and re-rendering are read-only.
export function appendTransactions(data: LedgerData, incoming: Transaction[]): LedgerData {
  const rules = categoryRules(data);
  const hits = new Map<string, number>();
  const additions = incoming.map(row => {
    if (row.type !== 'expense' || row.categoryConfidence === 'confirmed') return row;
    const { ruleId, ...decision } = classifyExpense(row.merchant, rules, row.category);
    if (ruleId) hits.set(ruleId, (hits.get(ruleId) ?? 0) + 1);
    return { ...row, ...decision, ...ruleProfile(row) };
  });
  return withRules({ ...data, transactions: [...data.transactions, ...additions] }, countHits(rules, hits));
}

export type NewCategoryRule = Omit<CategoryRule, 'hitCount'>;

export function canBackfill(row: Transaction, rule: CategoryRule, rules: CategoryRule[]) {
  if (row.type !== 'expense' || row.isWorkAdvance || row.categoryConfidence === 'confirmed') return false;
  if (matchCategoryRule(row.merchant, rules)?.id !== rule.id) return false;
  if (needsCategory(row)) return true;
  // Category-only rules retain the original uncertain-only behaviour.
  if (!rule.spendingNature && !rule.beneficiary && !rule.subjectId) return false;
  return row.category !== rule.category || Boolean((rule.spendingNature && rule.spendingNature !== row.spendingNature)
    || (rule.subjectId && (rule.subjectId !== row.subjectId || rule.carCategory !== row.carCategory))
    || (rule.beneficiary && rule.beneficiary !== row.beneficiary));
}

export function saveCategoryRule(data: LedgerData, input: NewCategoryRule, backfill = false): LedgerData {
  const pattern = input.pattern.trim();
  if (!pattern) throw new Error('请填写商户全名或关键词');
  const existing = categoryRules(data);
  const prior = existing.find(rule => rule.matchType === input.matchType && normalize(rule.pattern) === normalize(pattern));
  const rule: CategoryRule = prior ? { ...prior, category: input.category, ...ruleProfile(input) } : { ...input, ...ruleProfile(input), pattern, hitCount: 0 };
  const rules = [rule, ...existing.filter(item => item.id !== rule.id)];
  if (!backfill) return withRules(data, rules);
  let hits = 0;
  const transactions = data.transactions.map(row => {
    if (!canBackfill(row, rule, rules)) return row;
    hits++;
    return { ...row, category: rule.category, ...ruleProfile(rule), categoryConfidence: 'learned' as const };
  });
  return withRules({ ...data, transactions }, countHits(rules, new Map([[rule.id, hits]])));
}

export function confirmCategory(data: LedgerData, id: string, category: Category,
  learn?: Omit<NewCategoryRule, 'category'>, backfill = false, profile: SpendingProfile = {}): LedgerData {
  const target = data.transactions.find(row => row.id === id);
  if (!target || target.type !== 'expense') throw new Error('只能指认普通消费');
  const fields = { ...ruleProfile(learn ?? {}), ...ruleProfile(profile) };
  const transactions = data.transactions.map(row => row.id === id ? { ...row, category, ...fields, categoryConfidence: 'confirmed' as const } : row);
  const next = { ...data, transactions };
  if (!learn) return next;
  const pattern = learn.matchType === 'exact' ? target.merchant : learn.pattern.trim();
  if (!pattern || !normalize(target.merchant).includes(normalize(pattern))) throw new Error('关键词须包含在当前商户名中');
  return saveCategoryRule(next, { ...learn, pattern, category, ...fields }, backfill);
}
