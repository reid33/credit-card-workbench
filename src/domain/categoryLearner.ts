import { isConfirmedExpense } from './calculations';
import type { CarCategory, Category, CategoryConfidence, CategoryRule, LedgerData, ResolvedProfile, SpendingNature, SpendingProfile, Transaction } from './types';

const normalize = (text: string) => text.normalize('NFKC').trim().toLowerCase();
// Keep the bank's original description for display, fingerprints and explicit rules.
const channelPrefix = /^(?:(?:网上消费|网上支付|网络消费|快捷支付|支付宝|财付通|微信支付|多多支付|京东支付|云闪付|\(消费\)|消费)[\s,、:;./*·_—|\-]*)+/;
const merchantName = (text: string) => normalize(text).replace(channelPrefix, '');
const ambiguous = /^(?:特约商户|平台商户|未知商户|扫码收款|聚合支付|扫码支付|未命名商户|个人收款|$)/;

const heuristics: [Category, RegExp, SpendingNature, CarCategory?][] = [
  ['出行交通', /中石化|中石油|中国石化|中国石油|加油|充电桩/, 'essential', 'energy'],
  ['出行交通', /静态交通|停车|高速|过路费|通行费|\betc\b/, 'essential', 'parking'],
  ['出行交通', /车险|机动车保险|财产保险/, 'recurring', 'insurance'],
  ['出行交通', /途虎|汽修|汽车维修|汽车保养|养车|4s店|\b4s\b/, 'essential', 'maintenance'],
  ['出行交通', /轨道交通|地铁|公交|滴滴|嘀嘀|12306|铁路|高铁|打车|出租车|出行/, 'essential'],
  ['住宿旅行', /携程|去哪儿|飞猪|航司|酒店|宾馆|民宿|航空|旅行|机票|旅舍/, 'occasional'],
  ['订阅数码', /中国移动|中移动|联通|电信|宽带|话费|apple|icloud|腾讯视频|爱奇艺|知网|openai|openrouter|anthropic|cursor|wps|订阅|影音|云存储|自动续费/, 'recurring'],
  ['医疗教育', /医院|药房|药店|体检|学校|诊所|医疗|教育|培训|书店|学费/, 'essential'],
  ['家庭人情', /物业|水电|水费|电费|燃气/, 'recurring'],
  ['家庭人情', /家政|家宴|礼品|鲜花|礼金/, 'occasional'],
  ['餐饮', /拉扎斯|饿了么|三快|美团|星巴克|瑞幸|喜茶|海底捞|肯德基|麦当劳|叮咚|壹佰米|餐饮|生鲜|餐厅|咖啡|面包|饭店|外卖|火锅|小吃|茶饮/, 'essential'],
  ['购物', /沃尔玛|山姆|麦德龙|盒马|物美|永辉|超市|便利店|菜场/, 'essential'],
  ['购物', /拼多多|淘宝|天猫|京东|网银在线|小红书|格物致品|快团团|购物|商场|商城|百货|服饰|电器/, 'occasional'],
  ['订阅数码', /会员|软件|数码/, 'recurring'],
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
  const cleaned = merchantName(merchant);
  let exact: CategoryRule | undefined;
  let best: CategoryRule | undefined;
  let length = 0;
  for (const rule of rules) {
    const pattern = normalize(rule.pattern);
    if (!pattern) continue;
    if (rule.matchType === 'exact' && pattern === name) return rule;
    if (rule.matchType === 'exact' && cleaned && !exact && merchantName(pattern) === cleaned) exact = rule;
    if (rule.matchType === 'keyword' && pattern.length > length && name.includes(pattern)) {
      best = rule;
      length = pattern.length;
    }
  }
  return exact ?? best;
}

type CategoryDecision = SpendingProfile & { category: Category; categoryConfidence: CategoryConfidence; ruleId?: string };

export function classifyExpense(merchant: string, rules: CategoryRule[], provided: Category = '其他'): CategoryDecision {
  const rule = matchCategoryRule(merchant, rules);
  if (rule) return { category: rule.category, categoryConfidence: 'learned', ruleId: rule.id, ...ruleProfile(rule) };
  const name = merchantName(merchant);
  const match = heuristics.find(([, re]) => re.test(name));
  const category = provided !== '其他' ? provided : match?.[0] ?? '其他';
  const categoryConfidence = ambiguous.test(name) ? 'uncertain' : 'inferred';
  if (!match || match[0] !== category || categoryConfidence === 'uncertain') return { category, categoryConfidence };
  const [, , spendingNature, carCategory] = match;
  return { category, categoryConfidence, spendingNature, ...(carCategory && { subjectId: 'car', carCategory }) };
}

export function needsCategory(row: Transaction) {
  if (row.type !== 'expense' || row.isWorkAdvance) return false;
  return row.categoryConfidence ? row.categoryConfidence === 'uncertain' : ambiguous.test(merchantName(row.merchant));
}

function countHits(rules: CategoryRule[], hits: Map<string, number>) {
  return rules.map(rule => ({ ...rule, hitCount: rule.hitCount + (hits.get(rule.id) ?? 0) }));
}

export function autoClassifyAllExpenses(data: LedgerData): { next: LedgerData; classifiedCount: number; carTaggedCount: number } {
  const rules = categoryRules(data);
  const hits = new Map<string, number>();
  let classifiedCount = 0;
  let carTaggedCount = 0;
  let changed = false;
  const transactions = data.transactions.map(row => {
    if (row.type !== 'expense' || row.isWorkAdvance || row.categoryConfidence === 'confirmed') return row;
    // Re-evaluate old inferred labels, but don't discard an imported label when no rule matches.
    const { ruleId, ...decision } = classifyExpense(row.merchant, rules);
    if (!ruleId && decision.category === '其他') decision.category = row.category;
    const updated = { ...row, ...decision };
    if (updated.category === row.category && updated.categoryConfidence === row.categoryConfidence
      && updated.spendingNature === row.spendingNature && updated.beneficiary === row.beneficiary
      && updated.subjectId === row.subjectId && updated.carCategory === row.carCategory) return row;
    changed = true;
    if (ruleId) hits.set(ruleId, (hits.get(ruleId) ?? 0) + 1);
    if (ruleId || (decision.categoryConfidence === 'inferred' && decision.category !== '其他')) classifiedCount++;
    if (updated.subjectId === 'car' && (row.subjectId !== 'car' || row.carCategory !== updated.carCategory)) carTaggedCount++;
    return updated;
  });
  let next = changed ? { ...data, transactions } : data;
  if (hits.size) next = withRules(next, countHits(rules, hits));
  return { next, classifiedCount, carTaggedCount };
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
