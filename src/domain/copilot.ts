import {
  advisorQuestionInContext, answerLocalQuestion, buildLedgerBriefForAi, localAnswerFromBrief, restoreAdvisorRefs,
} from './aiBrief';
import { matchCategoryRule, planCategoryRule, previewBackfill } from './categoryLearner';
import { analyzeEntities, physicalSubjects } from './entities';
import { buildFinancialProfile } from './financialProfile';
import { callGemini, DEFAULT_GEMINI_MODEL, GeminiRequestError, type GeminiErrorKind } from './geminiClient';
import { formatCents } from './money';
import { parseSpokenEntries, type BookingDraft } from './nlpParser';
import {
  BENEFICIARY_LABELS,
  CATEGORIES,
  NATURE_LABELS,
  type Beneficiary,
  type Category,
  type LedgerData,
  type SpendingNature,
} from './types';
import { DEFAULT_WORK_BOOK_ID, listWorkBooks, setWorkAdvance } from './workLedger';

export interface AiEngineConfig {
  provider: 'local' | 'gemini' | 'ollama';
  bookingProvider?: 'local' | 'gemini' | 'ollama';
  geminiApiKey?: string;
  geminiModel?: string;
  ollamaUrl?: string;
  ollamaModel?: string;
  allowDataBrief?: boolean;
}

export const AI_CONFIG_KEY = 'spendlens.ai.config';
const defaults = {
  provider: 'local', bookingProvider: 'local', geminiModel: DEFAULT_GEMINI_MODEL,
  ollamaUrl: 'http://127.0.0.1:11434', ollamaModel: 'qwen2.5:7b', allowDataBrief: true,
} satisfies AiEngineConfig;

export function readAiConfig(): AiEngineConfig {
  try {
    const raw = localStorage.getItem(AI_CONFIG_KEY);
    if (!raw) return { ...defaults };
    const parsed = JSON.parse(raw) as Partial<AiEngineConfig>;
    return {
      provider: parsed.provider === 'gemini' || parsed.provider === 'ollama' ? parsed.provider : 'local',
      bookingProvider: parsed.bookingProvider === 'gemini' || parsed.bookingProvider === 'ollama' ? parsed.bookingProvider : 'local',
      geminiApiKey: parsed.geminiApiKey ?? '',
      geminiModel: parsed.geminiModel || defaults.geminiModel,
      ollamaUrl: parsed.ollamaUrl || defaults.ollamaUrl,
      ollamaModel: parsed.ollamaModel || defaults.ollamaModel,
      allowDataBrief: parsed.allowDataBrief !== false,
    };
  } catch {
    return { ...defaults };
  }
}

export function saveAiConfig(config: AiEngineConfig) {
  try { localStorage.setItem(AI_CONFIG_KEY, JSON.stringify(config)); } catch { /* ignore */ }
}

export interface AdvisorTurn {
  question: string;
  answer: string;
  source?: AiEngineConfig['provider'];
  failed?: boolean;
}

type AdvisorAnswer = ReturnType<typeof answerLocalQuestion> & {
  source: AiEngineConfig['provider'];
  hint?: string;
};

export type AdvisorReply = AdvisorAnswer & ({ failed?: false } | {
  failed: true;
  source: 'gemini';
  errorKind: GeminiErrorKind;
  errorMessage: string;
  localFallback: AdvisorAnswer & { source: 'local' };
});

interface AdvisorInput {
  question: string;
  history: readonly AdvisorTurn[];
  data: LedgerData;
  today: string;
  config: AiEngineConfig;
  privacyHidden: boolean;
}

type Message = { role: 'user' | 'assistant'; content: string };

export function ollamaOrigin(value = defaults.ollamaUrl) {
  const base = value.trim();
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?\/?$/i.test(base)) {
    throw new Error('Ollama 仅允许本机回环地址 127.0.0.1、localhost 或 [::1]');
  }
  return new URL(base).origin;
}

type OllamaRequest = { messages: Array<Message | { role: 'system'; content: string }> } | { prompt: string; format: 'json' };

async function requestOllama(config: AiEngineConfig, request: OllamaRequest): Promise<string> {
  const endpoint = 'messages' in request ? 'chat' : 'generate';
  const res = await fetch(`${ollamaOrigin(config.ollamaUrl)}/api/${endpoint}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: config.ollamaModel || defaults.ollamaModel, stream: false, options: { temperature: 0.1 }, ...request }),
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
  const json = await res.json();
  return ('messages' in request ? json?.message?.content : json?.response) ?? '';
}

// Previous replies contain display names restored on this device. Re-encode
// them and remove known ledger literals even when pasted into a follow-up.
function advisorMessages(data: LedgerData, context: ReturnType<typeof buildFinancialProfile> | ReturnType<typeof buildLedgerBriefForAi>,
  history: AdvisorTurn[], question: string, apiKey?: string) {
  const replacements = new Map<string, string>();
  function hide(value?: string, replacement = '【已隐藏】') {
    if (value?.trim()) replacements.set(value.trim(), replacement);
  }
  for (const card of data.cards) {
    hide(card.bankName); hide(card.cardName); hide(card.last4); hide(card.waiverRuleText);
  }
  for (const bank of data.bankAccounts ?? []) {
    hide(bank.alias); hide(bank.bankName); hide(bank.last4);
  }
  for (const row of data.transactions) { hide(row.merchant); hide(row.note); }
  for (const row of data.refundAllocations) hide(row.note);
  for (const row of data.statements) hide(row.sourceNote);
  for (const row of data.repayments) hide(row.note);
  for (const row of data.workEntries ?? []) { hide(row.title); hide(row.note); }
  for (const row of data.incomeRecords ?? []) { hide(row.source); hide(row.note); }
  for (const row of data.accountTransfers ?? []) hide(row.note);
  for (const row of data.subjects ?? []) hide(row.name);
  for (const row of data.assets ?? []) { hide(row.name); hide(row.platform); hide(row.note); }
  // The profile appends archived debt risks after active cards. Their names are already masked above.
  const cards = 'profile' in context ? data.cards.filter(card => card.status === 'active') : data.cards;
  Object.entries(context.cardRefMap).forEach(([ref, name], index) => {
    hide(name, ref); hide(cards[index]?.cardName, ref); hide(cards[index]?.last4, ref);
  });
  if ('workRefMap' in context) {
    for (const [ref, name] of Object.entries(context.workRefMap)) hide(name, ref);
  } else {
    listWorkBooks(data).forEach((book, i) => hide(book.name, `W${String(i + 1).padStart(2, '0')}`));
  }
  const literals = [...replacements].sort(([a], [b]) => b.length - a.length);
  function clean(text: string) {
    if (apiKey?.trim()) text = text.split(apiKey.trim()).join('【已隐藏】');
    text = text.replace(/(?:\d[ -]?){11,}\d/g, '【数字已隐藏】');
    for (const [value, replacement] of literals) {
      if (text.includes(value)) text = text.split(value).join(replacement);
    }
    return text.replace(/尾号\s*\d{4}/g, '【数字已隐藏】');
  }
  const messages: Message[] = [];
  for (const turn of history) {
    messages.push({ role: 'user', content: clean(turn.question) }, { role: 'assistant', content: clean(turn.answer) });
  }
  messages.push({ role: 'user', content: clean(question) });
  return messages;
}

export async function askFinancialAdvisor(input: AdvisorInput): Promise<AdvisorReply> {
  const { question, data, today, config, privacyHidden } = input;
  const history = input.history.filter(turn => !turn.failed);
  const contextual = advisorQuestionInContext(question, history.slice(-6));
  const local = (hint: string): AdvisorReply => ({ ...answerLocalQuestion(data, today, contextual), source: 'local', hint });
  if (privacyHidden) return local('隐私遮蔽已开启，本次仅在本机核算。');
  if (config.allowDataBrief === false) return local('已关闭脱敏汇总分享，本次仅在本机核算。');
  if (config.provider === 'local') return local('已使用本机实时账本核算。');

  const result = buildLedgerBriefForAi(data, today, contextual);
  const fallback = localAnswerFromBrief(data, result);
  const context = config.provider === 'gemini' ? buildFinancialProfile(data, today) : result;
  const recent = history.filter(turn => !turn.source || turn.source === config.provider).slice(-6);
  const messages = advisorMessages(data, context, recent, question, config.geminiApiKey);
  const system = [
    '你是专业、客观、熟悉中国内地与香港信用卡体系的私人财务总监。用中文纯文本按「结论 → 关键数据依据 → 可执行建议」回答。',
    '仅以以下最新账本事实为依据，历史只用于理解追问。主动指出风险、覆盖缺口和缺失数据，不编造数字、汇率、权益或银行条款。',
    '只读分析，绝不声称已执行记账、还款、销卡或其他写账操作。保留 C01、W01 等代号，由本机恢复真实名称。',
    '¥ 和 CNY 是人民币账本口径，不代表发卡币种。严格区分正式待还与预估待核对金额和各自到期日，预估不代表已出账或实际逾期。',
    '正式待还总额覆盖全部账单，逐卡正式到期日为最近一期。潜在权益不算已实现收益，连续扣息风险为近 12 个月口径。',
    '家庭净消费已扣除关联退款、剔除单位垫付，报销不算家庭收入。各单位账本独立核算，缺少的返现规则不能当作零返现。',
    JSON.stringify('profile' in context ? context.profile : context.brief),
  ].join('\n');
  try {
    const text = config.provider === 'gemini'
      ? await callGemini(config, messages, system) : await requestOllama(config, { messages: [{ role: 'system', content: system }, ...messages] });
    if (!text.trim()) throw new Error('顾问未返回回答');
    return { ...fallback, answer: restoreAdvisorRefs(text.trim(), context.cardRefMap, data), source: config.provider };
  } catch (error) {
    if (config.provider === 'gemini') {
      const failure = error instanceof GeminiRequestError ? error : new GeminiRequestError('unknown');
      return {
        source: 'gemini', failed: true, errorKind: failure.kind, errorMessage: failure.message,
        answer: '', highlights: [], actions: [], localFallback: { ...fallback, source: 'local' },
      };
    }
    return { ...fallback, source: 'local', hint: 'Ollama 暂时无法回答，已自动切换到本地精确核算。' };
  }
}

export type CopilotPlan =
  | {
      kind: 'learn_rule';
      source: 'local' | 'gemini' | 'ollama';
      pattern: string;
      category?: Category;
      beneficiary?: Beneficiary;
      spendingNature?: SpendingNature;
      subjectId?: string;
      matchedIds: string[];
      summary: string;
    }
  | {
      kind: 'work_transfer';
      source: 'local' | 'gemini' | 'ollama';
      pattern: string;
      workBookId: string;
      workBookName: string;
      matchedIds: string[];
      summary: string;
    }
  | {
      kind: 'query';
      source: 'local' | 'gemini' | 'ollama';
      answer: string;
      highlights: Array<{ label: string; value: string }>;
    }
  | {
      kind: 'booking';
      source: 'local' | 'gemini' | 'ollama';
      drafts: BookingDraft[];
    };

const BENEFICIARY_SYNONYMS: Array<[RegExp, Beneficiary]> = [
  [/老婆|妻子|太太|媳妇|爱人|配偶/, 'spouse'],
  [/孩子|小孩|娃|宝宝|儿子|女儿|小朋友/, 'child'],
  [/长辈|父母|爸妈|爸爸|妈妈|老人|家里老人/, 'elder'],
  [/自己|本人|我自己/, 'self'],
  [/应酬|人情|请客|送礼|商务/, 'social'],
  [/家庭共用|家庭|家用|全家|共同/, 'family'],
];

const NATURE_SYNONYMS: Array<[RegExp, SpendingNature]> = [
  [/长期固定|长期|固定支出|固定|订阅|周期/, 'recurring'],
  [/必需消费|必需|刚需|日常刚需/, 'essential'],
  [/偶然消费|偶然|弹性|偶发|非必需/, 'occasional'],
];

const CATEGORY_SYNONYMS: Array<[RegExp, Category]> = [
  [/餐饮|吃饭|美食|外卖|咖啡|聚餐/, '餐饮'],
  [/出行交通|出行|交通|打车|地铁|加油|停车/, '出行交通'],
  [/购物|买东西|网购|超市|服饰|日用/, '购物'],
  [/住宿旅行|旅行|旅游|酒店|机票/, '住宿旅行'],
  [/订阅数码|订阅|数码|会员|软件|话费/, '订阅数码'],
  [/医疗教育|医疗|教育|看病|体检|学费|培训|课程/, '医疗教育'],
  [/家庭人情|人情|送礼|礼金|红包/, '家庭人情'],
];

function matchTransactionsByKeyword(data: LedgerData, pattern: string, includeNotes = false): string[] {
  const keyword = { id: 'preview', matchType: 'keyword' as const, pattern, hitCount: 0, createdAt: '' };
  return data.transactions.filter(tx => tx.type === 'expense' && matchCategoryRule(
    includeNotes ? `${tx.merchant} ${tx.note ?? ''}` : tx.merchant, [keyword])).map(tx => tx.id);
}

function extractKeyword(input: string): string {
  const patterns = [
    /(?:所有|全部|凡是|以后看到|以后|把|将)\s*[「“"'【]?([^，。；,;"'”」】\s]{2,18}?)[」”"'】]?(?:的消费|的流水|的支出|的账单|的)?[\s，,、]*(?:都|全部|统一|一律|全)?(?:算在|算到|归到|归为|划入|划到|标记为|设为|改为|算作|计入)/,
    /([「“"'【][^」”"'】]{2,18}[」”"'】])/,
  ];
  for (const re of patterns) {
    const m = input.match(re);
    if (m?.[1]) return m[1].replace(/[「」“”"'【】]/g, '').trim();
  }
  return '';
}

function detectBeneficiary(text: string): Beneficiary | undefined {
  for (const [re, value] of BENEFICIARY_SYNONYMS) if (re.test(text)) return value;
  return undefined;
}

function detectNature(text: string): SpendingNature | undefined {
  for (const [re, value] of NATURE_SYNONYMS) if (re.test(text)) return value;
  return undefined;
}

function detectCategory(text: string): Category | undefined {
  for (const [re, value] of CATEGORY_SYNONYMS) if (re.test(text)) return value;
  return undefined;
}

function detectSubject(data: LedgerData, text: string): string | undefined {
  if (/爱车|养车|汽车|车上/.test(text)) return 'car';
  const match = physicalSubjects(data).find(s => text.includes(s.name));
  return match?.id;
}

type RulePlan = Extract<CopilotPlan, { kind: 'learn_rule' }>;

function learningPlan(data: LedgerData, source: RulePlan['source'], pattern: string,
  fields: Pick<RulePlan, 'category' | 'beneficiary' | 'spendingNature' | 'subjectId'>): RulePlan {
  const { category, beneficiary, spendingNature, subjectId } = fields;
  const parts: string[] = [];
  if (category) parts.push(`分类「${category}」`);
  if (beneficiary) parts.push(`人物「${BENEFICIARY_LABELS[beneficiary]}」`);
  if (spendingNature) parts.push(`性质「${NATURE_LABELS[spendingNature]}」`);
  if (subjectId) parts.push(`主体「${physicalSubjects(data).find(s => s.id === subjectId)?.name ?? subjectId}」`);
  if (!parts.length) throw new Error('请指定要学习的分类、人物、性质或主体');
  return { kind: 'learn_rule', source, pattern, ...fields, matchedIds: matchTransactionsByKeyword(data, pattern),
    summary: `学习关键词规则「${pattern}」→ ${parts.join(' + ')}` };
}

export function parseLocalCopilot(input: string, data: LedgerData, today: string): CopilotPlan {
  const trimmed = input.trim();
  const year = Number(today.slice(0, 4));

  // 1. Work advance transfer intent: "把办公用品划入外单位账本"
  if (/划入|划到|转入|计入/.test(trimmed) && /单位|外单位|专项账本|垫付/.test(trimmed)) {
    const books = listWorkBooks(data);
    const targetBook = books.find(b => trimmed.includes(b.name))
      ?? (/外单位/.test(trimmed) ? books.find(b => b.kind === 'external')
        : /本单位/.test(trimmed) ? books.find(b => b.kind === 'internal') : undefined);
    if (!targetBook) throw new Error('未找到对应单位账本，请写明现有账本名称');
    const pattern = extractKeyword(trimmed);
    const matchedIds = pattern ? matchTransactionsByKeyword(data, pattern, true) : [];
    const { id: bookId, name: bookName } = targetBook;
    return {
      kind: 'work_transfer',
      source: 'local',
      pattern,
      workBookId: bookId,
      workBookName: bookName,
      matchedIds,
      summary: pattern
        ? `将「${pattern}」消费划入【${bookName}】（自动剔除个人消费统计）`
        : `未识别出要划入【${bookName}】的商户关键词，请写明例如“把办公用品划入${bookName}”`,
    };
  }

  // 2. Rule learning & batch categorization intent: "所有亲密付的，都算在老婆头上"
  if (/所有|全部|以后|凡是|算在|算到|归到|归为|算作|头上|名下/.test(trimmed) && !/\d+(?:\.\d+)?\s*(?:元|块|万)/.test(trimmed)) {
    const pattern = extractKeyword(trimmed);
    // Merchant vocabulary (e.g. 咖啡、超市) is not an instruction to teach a category.
    const target = trimmed.slice(trimmed.indexOf(pattern) + pattern.length);
    const beneficiary = detectBeneficiary(target);
    const spendingNature = detectNature(target);
    const category = detectCategory(target);
    const subjectId = detectSubject(data, target);
    if (pattern && (beneficiary || spendingNature || category || subjectId)) {
      return learningPlan(data, 'local', pattern, { category, beneficiary, spendingNature, subjectId });
    }
  }

  // 3. Query intent: "今年花在孩子和爱车上多少钱？" / "本月净消费和储蓄率是多少？"
  if (/[？?]|多少|汇总|总结|花在|净资产|储蓄率/.test(trimmed) && !/转\d|收到\d|花了\d|加油\d/.test(trimmed)) {
    const entities = analyzeEntities(data, year, 'net');
    const highlights: Array<{ label: string; value: string }> = [];
    const mentionedPeople = entities.entities.filter(e =>
      trimmed.includes(e.name)
      || (e.id === 'spouse' && /老婆|妻子|太太/.test(trimmed))
      || (e.id === 'child' && /孩子|娃|宝宝/.test(trimmed))
      || (e.id === 'elder' && /长辈|父母|爸妈/.test(trimmed))
      || (e.id === 'car' && /爱车|养车|车/.test(trimmed)),
    );
    if (mentionedPeople.length > 0) {
      for (const e of mentionedPeople) {
        const diff = e.previousCents > 0 ? `（较上年 ${e.changeCents >= 0 ? '+' : ''}${formatCents(e.changeCents)}）` : '';
        highlights.push({ label: `${year} 年 · ${e.name}`, value: `${formatCents(e.amountCents)}${diff}` });
      }
      return {
        kind: 'query',
        source: 'local',
        answer: `已按本地实时账本（退款后净消费口径）为你核算出 ${year} 年对应主体支出：`,
        highlights,
      };
    }
    const answer = answerLocalQuestion(data, today, trimmed);
    return { kind: 'query', source: 'local', answer: answer.answer, highlights: answer.highlights };
  }

  // 4. Default: spoken booking drafts
  return {
    kind: 'booking',
    source: 'local',
    drafts: parseSpokenEntries(trimmed, data, today),
  };
}

// Only intent vocabulary crosses the boundary. Names, amounts, merchant keywords and
// unknown free text stay local; a returned token is resolved against this request only.
function bookingInstruction(input: string, data: LedgerData) {
  const books = listWorkBooks(data).map((book, index) => ({ book, ref: `book-${index + 1}` }));
  const keyword = extractKeyword(input);
  const aliases = new Map<string, string>();
  if (keyword) aliases.set(keyword, 'keyword-1');
  for (const { book, ref } of books) {
    aliases.set(book.name, ref);
    aliases.set(book.id, ref);
  }
  for (const card of data.cards) aliases.set(card.cardName, '信用卡');
  for (const bank of data.bankAccounts ?? []) aliases.set(bank.alias, '银行账户');
  const names = [...aliases.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
  const vocabulary = /所有|全部|以后|凡是|把|将|都|的|算在|算到|归到|归为|划入|划到|转入|转出|计入|标记为|设为|改为|算作|头上|名下|老婆|妻子|老公|孩子|儿子|女儿|爸妈|父母|本人|配偶|长辈|家庭|应酬|爱车|汽车|餐饮|出行交通|购物|住宿旅行|订阅数码|医疗教育|家庭人情|其他|长期|固定|订阅|偶发|刚需|消费|支付|还款|转账|收入|工资|报销|垫付|收到|花了|今天|今年|本月|多少|查询|[？?，。；]/y;
  let instruction = '';
  for (let i = 0; i < input.length;) {
    const name = names.find(value => input.startsWith(value, i));
    if (name) { instruction += aliases.get(name); i += name.length; continue; }
    vocabulary.lastIndex = i;
    const token = vocabulary.exec(input)?.[0];
    if (token) { instruction += token; i += token.length; continue; }
    if (!instruction.endsWith('【已隐藏】')) instruction += '【已隐藏】';
    i++;
  }
  return { books, keyword, instruction };
}

export async function parseCopilotCommand(
  input: string,
  data: LedgerData,
  today: string,
  config: AiEngineConfig,
): Promise<CopilotPlan> {
  const provider = config.bookingProvider ?? 'local';
  if (config.allowDataBrief === false || provider === 'local' || (provider === 'gemini' && !config.geminiApiKey?.trim())) {
    return parseLocalCopilot(input, data, today);
  }
  const { books, keyword, instruction } = bookingInstruction(input, data);
  const prompt = [
    '你是个人本地财务软件的意图解析器。请严格只输出一个 JSON 对象，不要输出任何额外文字或 markdown 代码块。',
    '可用枚举：',
    `- category: ${CATEGORIES.join(', ')}`,
    `- beneficiary: ${Object.entries(BENEFICIARY_LABELS).map(([k, v]) => `${k}(${v})`).join(', ')}`,
    `- spendingNature: ${Object.entries(NATURE_LABELS).map(([k, v]) => `${k}(${v})`).join(', ')}`,
    `- workBooks: ${books.map(b => b.ref).join(', ')}`,
    '商户关键词使用代号 keyword-1，原样返回代号，不推测隐藏内容。',
    '输出 Schema（4 选 1）：',
    '1) 教导规则/批量归类: {"kind":"learn_rule","pattern":"关键词","category?":"...","beneficiary?":"...","spendingNature?":"...","subjectId?":"car"}',
    '2) 划入单位账本: {"kind":"work_transfer","pattern":"keyword-1","workBookId":"book-1"}',
    '3) 查账提问: {"kind":"query"}',
    '4) 记账/转账/还款: {"kind":"booking"}',
    `脱敏指令：${instruction}`,
  ].join('\n');

  let parsed;
  try {
    const text = provider === 'gemini' ? await callGemini(config, [{ role: 'user', content: prompt }])
      : await requestOllama(config, { prompt, format: 'json' });
    parsed = JSON.parse(text.trim());
  } catch {
    return parseLocalCopilot(input, data, today);
  }
  const pattern = parsed?.pattern === 'keyword-1' || parsed?.pattern === keyword ? keyword : '';
  if (parsed?.kind === 'work_transfer') {
    const book = books.find(b => b.ref === parsed.workBookId)?.book;
    if (!book) throw new Error('AI 返回的单位账本不存在，请选择真实存在的账本');
    if (!pattern) throw new Error('未识别出商户关键词，请重新指定');
    return { kind: 'work_transfer', source: provider, pattern, workBookId: book.id, workBookName: book.name,
      matchedIds: matchTransactionsByKeyword(data, pattern, true), summary: `AI 解析：将「${pattern}」消费划入【${book.name}】` };
  }
  if (parsed?.kind === 'learn_rule' && pattern) {
    return learningPlan(data, provider, pattern, {
      category: CATEGORIES.includes(parsed.category) ? parsed.category : undefined,
      beneficiary: Object.prototype.hasOwnProperty.call(BENEFICIARY_LABELS, parsed.beneficiary) ? parsed.beneficiary : undefined,
      spendingNature: Object.prototype.hasOwnProperty.call(NATURE_LABELS, parsed.spendingNature) ? parsed.spendingNature : undefined,
      subjectId: parsed.subjectId === 'car' ? 'car' : undefined,
    });
  }
  if (parsed?.kind === 'query') return { ...parseLocalCopilot(`${input}？`, data, today), source: provider };
  if (parsed?.kind !== 'booking') return parseLocalCopilot(input, data, today);
  return { kind: 'booking', source: provider, drafts: parseSpokenEntries(input, data, today) };
}

type EditPlan = Extract<CopilotPlan, { kind: 'learn_rule' | 'work_transfer' }>;

export function previewCopilotPlan(data: LedgerData, plan: EditPlan, today: string, overrideManual = false, ruleId = 'preview:copilot') {
  const limitTo = new Set(plan.matchedIds);
  if (plan.kind === 'work_transfer') {
    return { next: data, ...previewBackfill(data.transactions, row => limitTo.has(row.id),
      row => !row.isWorkAdvance || (row.workBookId ?? DEFAULT_WORK_BOOK_ID) !== plan.workBookId, overrideManual) };
  }
  return planCategoryRule(data, { id: ruleId, pattern: plan.pattern, matchType: 'keyword', createdAt: `${today}T12:00:00.000Z`,
    category: plan.category, spendingNature: plan.spendingNature, beneficiary: plan.beneficiary, subjectId: plan.subjectId },
  { backfill: true, all: true, overrideManual, limitTo });
}

export function applyCopilotPlan(data: LedgerData, plan: CopilotPlan, today: string, overrideManual = false) {
  if (plan.kind !== 'learn_rule' && plan.kind !== 'work_transfer') return { next: data, message: '无需修改数据' };
  const { next, changedIds } = previewCopilotPlan(data, plan, today, overrideManual, `rule-copilot-${crypto.randomUUID()}`);
  if (plan.kind === 'learn_rule') {
    return { next, message: `已保存学习规则「${plan.pattern}」，并同步更新 ${changedIds.length} 笔历史流水` };
  }
  if (!listWorkBooks(data).some(book => book.id === plan.workBookId)) throw new Error('所选单位账本不存在');
  const moved = changedIds.reduce((ledger, id) => setWorkAdvance(ledger, id, true, plan.workBookId), data);
  return { next: moved, message: `已将 ${changedIds.length} 笔消费划入【${plan.workBookName}】，已自动剔除出个人消费统计` };
}
