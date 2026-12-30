import { analyzeAssets } from './assets';
import { familyCashFlow } from './accounts';
import {
  advisorQuestionInContext, answerLocalQuestion, buildLedgerBriefForAi, localAnswerFromBrief, restoreAdvisorRefs,
} from './aiBrief';
import { saveCategoryRule } from './categoryLearner';
import { analyzeEntities, physicalSubjects } from './entities';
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
  geminiApiKey?: string;
  geminiModel?: string;
  ollamaUrl?: string;
  ollamaModel?: string;
  allowDataBrief?: boolean;
}

export const AI_CONFIG_KEY = 'spendlens.ai.config';
const defaults = {
  provider: 'local', geminiModel: 'gemini-2.5-flash', ollamaUrl: 'http://127.0.0.1:11434', ollamaModel: 'qwen2.5:7b', allowDataBrief: true,
} satisfies AiEngineConfig;

export function readAiConfig(): AiEngineConfig {
  try {
    const raw = localStorage.getItem(AI_CONFIG_KEY);
    if (!raw) return { ...defaults };
    const parsed = JSON.parse(raw) as Partial<AiEngineConfig>;
    return {
      provider: parsed.provider === 'gemini' || parsed.provider === 'ollama' ? parsed.provider : 'local',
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
}

export type AdvisorReply = ReturnType<typeof answerLocalQuestion> & {
  source: AiEngineConfig['provider'];
  hint?: string;
};

interface AdvisorInput {
  question: string;
  history: readonly AdvisorTurn[];
  data: LedgerData;
  today: string;
  config: AiEngineConfig;
  privacyHidden: boolean;
}

type Message = { role: 'user' | 'assistant'; content: string };

async function requestGemini(config: AiEngineConfig, messages: Message[], system?: string): Promise<string> {
  const model = encodeURIComponent(config.geminiModel?.trim() || defaults.geminiModel);
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST', signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiApiKey!.trim() },
    body: JSON.stringify({
      systemInstruction: system ? { parts: [{ text: system }] } : undefined,
      contents: messages.map(({ role, content }) => ({ role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }] })),
      generationConfig: system ? { temperature: 0.1 } : { responseMimeType: 'application/json', temperature: 0 },
    }),
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const json = await res.json();
  return json?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
}

async function requestOllama(config: AiEngineConfig, messages: Message[], system: string): Promise<string> {
  const base = (config.ollamaUrl || defaults.ollamaUrl).replace(/\/$/, '');
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST', signal: AbortSignal.timeout(30000), headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: config.ollamaModel || defaults.ollamaModel, stream: false, options: { temperature: 0.1 },
      messages: [{ role: 'system', content: system }, ...messages],
    }),
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
  const json = await res.json();
  return json?.message?.content ?? '';
}

// Previous replies contain display names restored on this device. Re-encode
// them and remove known ledger literals even when pasted into a follow-up.
function advisorMessages(data: LedgerData, cardRefMap: Record<string, string>, history: AdvisorTurn[], question: string) {
  const replacements = new Map<string, string>();
  function hide(value?: string, replacement = '【已隐藏】') {
    if (value?.trim()) replacements.set(value.trim(), replacement);
  }
  Object.entries(cardRefMap).forEach(([ref, name], index) => {
    const card = data.cards[index];
    hide(name, ref);
    hide(card.cardName, ref);
    hide(card.last4, ref);
    hide(card.bankName);
  });
  for (const bank of data.bankAccounts ?? []) {
    hide(bank.alias); hide(bank.bankName); hide(bank.last4);
  }
  listWorkBooks(data).forEach((book, i) => hide(book.name, `W${String(i + 1).padStart(2, '0')}`));
  for (const row of data.transactions) { hide(row.merchant); hide(row.note); }
  for (const row of data.statements) hide(row.sourceNote);
  for (const row of data.repayments) hide(row.note);
  for (const row of data.workEntries ?? []) { hide(row.title); hide(row.note); }
  for (const row of data.incomeRecords ?? []) { hide(row.source); hide(row.note); }
  for (const row of data.accountTransfers ?? []) hide(row.note);
  const literals = [...replacements].sort(([a], [b]) => b.length - a.length);
  function clean(text: string) {
    for (const [value, replacement] of literals) {
      if (text.includes(value)) text = text.split(value).join(replacement);
    }
    return text.replace(/尾号\s*\d{4}|\d{12,}/g, '【数字已隐藏】');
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
  const history = input.history.slice(-6);
  const contextual = advisorQuestionInContext(question, history);
  const local = (hint: string): AdvisorReply => ({ ...answerLocalQuestion(data, today, contextual), source: 'local', hint });
  if (privacyHidden) return local('隐私遮蔽已开启，本次仅在本机核算。');
  if (config.allowDataBrief === false) return local('已关闭脱敏汇总分享，本次仅在本机核算。');
  if (config.provider === 'local') return local('已使用本机实时账本核算。');
  if (config.provider === 'gemini' && !config.geminiApiKey?.trim()) return local('未配置 Gemini API Key，已自动使用本地核算。');

  const result = buildLedgerBriefForAi(data, today, contextual);
  const fallback = localAnswerFromBrief(data, result);
  try {
    const system = [
      '你是私人财务顾问。请用简洁、专业的中文纯文本回答当前问题，先给结论，再给可操作的核对建议。',
      '仅以下最新账本事实可作为依据，历史对话只用于理解追问。不得编造数字、交易、原因或声称已执行操作；信息不足请明确说明。',
      '金额为人民币。预估金额与正式待还必须分开；保留 C01 等卡片代号及 W01 等单位账本代号，不猜测真实名称。',
      JSON.stringify(result.brief),
    ].join('\n');
    const messages = advisorMessages(data, result.cardRefMap, history.filter(turn => !turn.source || turn.source === config.provider), question);
    const text = config.provider === 'gemini'
      ? await requestGemini(config, messages, system) : await requestOllama(config, messages, system);
    if (!text.trim()) throw new Error('顾问未返回回答');
    return { ...fallback, answer: restoreAdvisorRefs(text.trim(), result.cardRefMap, data), source: config.provider };
  } catch {
    const name = config.provider === 'gemini' ? 'Gemini' : 'Ollama';
    return { ...fallback, source: 'local', hint: `${name} 暂时无法回答，已自动切换到本地精确核算。` };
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

function matchTransactionsByKeyword(data: LedgerData, pattern: string): string[] {
  const needle = pattern.trim().toLowerCase();
  if (!needle) return [];
  return data.transactions
    .filter(tx => tx.type === 'expense' && `${tx.merchant} ${tx.note ?? ''}`.toLowerCase().includes(needle))
    .map(tx => tx.id);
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

export function parseLocalCopilot(input: string, data: LedgerData, today: string): CopilotPlan {
  const trimmed = input.trim();
  const year = Number(today.slice(0, 4));
  const month = today.slice(0, 7);

  // 1. Work advance transfer intent: "把办公用品划入外单位账本"
  if (/划入|划到|转入|计入/.test(trimmed) && /单位|外单位|专项账本|垫付/.test(trimmed)) {
    const books = listWorkBooks(data);
    const targetBook = books.find(b => trimmed.includes(b.name))
      ?? (/外单位/.test(trimmed) ? books.find(b => b.kind === 'external') : undefined)
      ?? books[0];
    const pattern = extractKeyword(trimmed);
    const matchedIds = pattern ? matchTransactionsByKeyword(data, pattern) : [];
    const bookId = targetBook?.id ?? DEFAULT_WORK_BOOK_ID;
    const bookName = targetBook?.name ?? '本单位专项账本';
    return {
      kind: 'work_transfer',
      source: 'local',
      pattern,
      workBookId: bookId,
      workBookName: bookName,
      matchedIds,
      summary: pattern
        ? `将匹配「${pattern}」的 ${matchedIds.length} 笔消费划入【${bookName}】（自动剔除个人消费统计）`
        : `未识别出要划入【${bookName}】的商户关键词，请写明例如“把办公用品划入${bookName}”`,
    };
  }

  // 2. Rule learning & batch categorization intent: "所有亲密付的，都算在老婆头上"
  if (/所有|全部|以后|凡是|算在|算到|归到|归为|算作|头上|名下/.test(trimmed) && !/\d+(?:\.\d+)?\s*(?:元|块|万)/.test(trimmed)) {
    const pattern = extractKeyword(trimmed);
    const beneficiary = detectBeneficiary(trimmed);
    const spendingNature = detectNature(trimmed);
    const category = detectCategory(trimmed);
    const subjectId = detectSubject(data, trimmed);
    if (pattern && (beneficiary || spendingNature || category || subjectId)) {
      const matchedIds = matchTransactionsByKeyword(data, pattern);
      const parts: string[] = [];
      if (category) parts.push(`分类「${category}」`);
      if (beneficiary) parts.push(`人物「${BENEFICIARY_LABELS[beneficiary]}」`);
      if (spendingNature) parts.push(`性质「${NATURE_LABELS[spendingNature]}」`);
      if (subjectId) {
        const subName = physicalSubjects(data).find(s => s.id === subjectId)?.name ?? subjectId;
        parts.push(`主体「${subName}」`);
      }
      return {
        kind: 'learn_rule',
        source: 'local',
        pattern,
        category,
        beneficiary,
        spendingNature,
        subjectId,
        matchedIds,
        summary: `新增关键词学习规则「${pattern}」→ ${parts.join(' + ')}，并同步回溯更新历史 ${matchedIds.length} 笔流水`,
      };
    }
  }

  // 3. Query intent: "今年花在孩子和爱车上多少钱？" / "本月净消费和储蓄率是多少？"
  if (/[？?]|多少|汇总|总结|花在|净资产|储蓄率/.test(trimmed) && !/转\d|收到\d|花了\d|加油\d/.test(trimmed)) {
    const entities = analyzeEntities(data, year, 'net');
    const cashFlow = familyCashFlow(data, month);
    const assets = analyzeAssets(data, today);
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
    highlights.push(
      { label: '家庭净资产', value: formatCents(assets.netWorthCents) },
      { label: `${month} 真实收入`, value: formatCents(cashFlow.incomeCents) },
      { label: `${month} 家庭净消费`, value: formatCents(cashFlow.expenseCents) },
      { label: `${month} 储蓄率`, value: cashFlow.savingsRate === null ? '—' : `${(cashFlow.savingsRate * 100).toFixed(1)}%` },
    );
    return {
      kind: 'query',
      source: 'local',
      answer: `以下是基于你本机账本实时算出的 ${month} 核心财务摘要：`,
      highlights,
    };
  }

  // 4. Default: spoken booking drafts
  return {
    kind: 'booking',
    source: 'local',
    drafts: parseSpokenEntries(trimmed, data, today),
  };
}

/**
 * Privacy-preserving cloud/local LLM parser:
 * ONLY sends the user's single instruction + enum labels (NEVER balances, assets, or transaction history).
 */
export async function parseCopilotCommand(
  input: string,
  data: LedgerData,
  today: string,
  config: AiEngineConfig,
): Promise<CopilotPlan> {
  if (config.provider === 'local' || (config.provider === 'gemini' && !config.geminiApiKey?.trim())) {
    return parseLocalCopilot(input, data, today);
  }
  const books = listWorkBooks(data).map(b => ({ id: b.id, name: b.name }));
  const prompt = [
    '你是个人本地财务软件的意图解析器。请严格只输出一个 JSON 对象，不要输出任何额外文字或 markdown 代码块。',
    '可用枚举：',
    `- category: ${CATEGORIES.join(', ')}`,
    `- beneficiary: ${Object.entries(BENEFICIARY_LABELS).map(([k, v]) => `${k}(${v})`).join(', ')}`,
    `- spendingNature: ${Object.entries(NATURE_LABELS).map(([k, v]) => `${k}(${v})`).join(', ')}`,
    `- workBooks: ${books.map(b => `${b.id}(${b.name})`).join(', ')}`,
    '输出 Schema（4 选 1）：',
    '1) 教导规则/批量归类: {"kind":"learn_rule","pattern":"关键词","category?":"...","beneficiary?":"...","spendingNature?":"...","subjectId?":"car"}',
    '2) 划入单位账本: {"kind":"work_transfer","pattern":"关键词","workBookId":"work-a"}',
    '3) 查账提问: {"kind":"query"}',
    '4) 记账/转账/还款: {"kind":"booking"}',
    `用户指令：${input}`,
  ].join('\n');

  try {
    let text = '';
    if (config.provider === 'gemini' && config.geminiApiKey) {
      text = await requestGemini(config, [{ role: 'user', content: prompt }]);
    } else if (config.provider === 'ollama') {
      const base = (config.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/$/, '');
      const res = await fetch(`${base}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: config.ollamaModel || 'qwen2.5:7b', prompt, stream: false, format: 'json' }),
      });
      if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
      const json = await res.json();
      text = json?.response ?? '';
    }
    const parsed = JSON.parse(text.trim());
    if (parsed?.kind === 'learn_rule' && typeof parsed.pattern === 'string' && parsed.pattern.trim()) {
      const pattern = parsed.pattern.trim();
      const matchedIds = matchTransactionsByKeyword(data, pattern);
      const category = CATEGORIES.includes(parsed.category) ? (parsed.category as Category) : undefined;
      const beneficiary = Object.prototype.hasOwnProperty.call(BENEFICIARY_LABELS, parsed.beneficiary)
        ? (parsed.beneficiary as Beneficiary)
        : undefined;
      const spendingNature = Object.prototype.hasOwnProperty.call(NATURE_LABELS, parsed.spendingNature)
        ? (parsed.spendingNature as SpendingNature)
        : undefined;
      const subjectId = typeof parsed.subjectId === 'string' ? parsed.subjectId : undefined;
      const parts: string[] = [];
      if (category) parts.push(`分类「${category}」`);
      if (beneficiary) parts.push(`人物「${BENEFICIARY_LABELS[beneficiary]}」`);
      if (spendingNature) parts.push(`性质「${NATURE_LABELS[spendingNature]}」`);
      if (subjectId) parts.push(`主体「${physicalSubjects(data).find(s => s.id === subjectId)?.name ?? subjectId}」`);
      return {
        kind: 'learn_rule',
        source: config.provider,
        pattern,
        category,
        beneficiary,
        spendingNature,
        subjectId,
        matchedIds,
        summary: `AI 解析：新增关键词规则「${pattern}」→ ${parts.join(' + ')}，并回溯更新历史 ${matchedIds.length} 笔流水`,
      };
    }
    if (parsed?.kind === 'work_transfer' && typeof parsed.pattern === 'string' && parsed.pattern.trim()) {
      const pattern = parsed.pattern.trim();
      const book = listWorkBooks(data).find(b => b.id === parsed.workBookId) ?? listWorkBooks(data)[0];
      const matchedIds = matchTransactionsByKeyword(data, pattern);
      return {
        kind: 'work_transfer',
        source: config.provider,
        pattern,
        workBookId: book.id,
        workBookName: book.name,
        matchedIds,
        summary: `AI 解析：将匹配「${pattern}」的 ${matchedIds.length} 笔消费划入【${book.name}】`,
      };
    }
    if (parsed?.kind === 'query') {
      return { ...parseLocalCopilot(`${input}？`, data, today), source: config.provider };
    }
    return { kind: 'booking', source: config.provider, drafts: parseSpokenEntries(input, data, today) };
  } catch {
    return parseLocalCopilot(input, data, today);
  }
}

export function applyCopilotPlan(data: LedgerData, plan: CopilotPlan, today: string): { next: LedgerData; message: string } {
  if (plan.kind === 'learn_rule') {
    const matched = data.transactions.filter(t => plan.matchedIds.includes(t.id));
    const fallbackCategory: Category = plan.category ?? matched[0]?.category ?? '其他';
    const ruleId = `rule-copilot-${Date.now().toString(36)}`;
    // Learn rule via existing learner engine
    const saved = saveCategoryRule(data, {
      id: ruleId,
      pattern: plan.pattern,
      matchType: 'keyword',
      category: fallbackCategory,
      spendingNature: plan.spendingNature,
      beneficiary: plan.beneficiary,
      subjectId: plan.subjectId,
      createdAt: `${today}T12:00:00.000Z`,
    }, false);
    const savedRule = (saved.categoryRules ?? []).find(r => r.matchType === 'keyword' && r.pattern.toLowerCase() === plan.pattern.toLowerCase());
    const effectiveRuleId = savedRule?.id ?? ruleId;
    let updatedCount = 0;
    const transactions = saved.transactions.map(tx => {
      if (!plan.matchedIds.includes(tx.id)) return tx;
      updatedCount++;
      return {
        ...tx,
        ...(plan.category ? { category: plan.category, categoryConfidence: 'confirmed' as const } : {}),
        ...(plan.beneficiary ? { beneficiary: plan.beneficiary } : {}),
        ...(plan.spendingNature ? { spendingNature: plan.spendingNature } : {}),
        ...(plan.subjectId ? { subjectId: plan.subjectId } : {}),
      };
    });
    const categoryRules = (saved.categoryRules ?? []).map(r =>
      r.id === effectiveRuleId ? { ...r, hitCount: r.hitCount + updatedCount } : r,
    );
    return {
      next: { ...saved, transactions, categoryRules },
      message: `已保存学习规则「${plan.pattern}」，并同步更新 ${updatedCount} 笔历史流水`,
    };
  }
  if (plan.kind === 'work_transfer') {
    let next = data;
    for (const id of plan.matchedIds) {
      next = setWorkAdvance(next, id, true, plan.workBookId);
    }
    return {
      next,
      message: `已将 ${plan.matchedIds.length} 笔消费划入【${plan.workBookName}】，已自动剔除出个人消费统计`,
    };
  }
  return { next: data, message: '无需修改数据' };
}
