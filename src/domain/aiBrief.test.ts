import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEMO_DATA, DEMO_TODAY, emptyLedger } from '../storage/demoData';
import {
  AI_CONFIG_KEY, answerLocalQuestion, askFinancialAdvisor, buildLedgerBriefForAi, buildRepaymentOverview,
  formatCents, isAdvisorQuestion, readAiConfig, saveAiConfig, type AiEngineConfig, type LedgerData, type Transaction,
} from './index';

const today = DEMO_TODAY;
const unpaid = '我还有哪几张卡没还？';
const gemini: AiEngineConfig = { provider: 'gemini', geminiApiKey: 'unit-test-placeholder' };
const input = { question: unpaid, history: [], data: DEMO_DATA, today, config: gemini, privacyHidden: false };

afterEach(() => { vi.unstubAllGlobals(); });

describe('advisor ledger projection', () => {
  it('keeps identifiers, free text, merchants and transaction details out of every topic, even when the question quotes them', () => {
    const data: LedgerData = {
      ...DEMO_DATA,
      workBooks: [{ id: 'private-book-id', name: '单位自定义名称', kind: 'custom' }],
      cards: DEMO_DATA.cards.map(card => ({ ...card, waiverRuleText: `保密规则 ${card.last4}` })),
      subjects: [{ id: 'private-subject', name: '不公开的主体名称' }],
    };
    const report = buildLedgerBriefForAi(data, today, '星光超市 1001 待还、刷免、利息、大额消费、人物与爱车、家庭净资产、单位垫付');
    expect(report.topics).toEqual(['repayment', 'annual_fee', 'fees', 'work', 'assets', 'spending']);
    expect(report.cardRefMap.C01).toBe('星海银行 星海臻享白金卡');
    const overview = buildLedgerBriefForAi(data, today, '综合概览');
    expect(overview.topics).toEqual(['overview']);
    const wire = JSON.stringify([report.brief, overview.brief]);
    expect(wire).toContain('C01');
    expect(wire).toContain('W01');
    const literals = new Set([
      ...data.cards.flatMap(c => [c.last4, c.cardName, c.bankName, c.id, c.waiverRuleText]),
      ...data.bankAccounts!.flatMap(b => [b.last4, b.alias]),
      ...data.transactions.flatMap(t => [t.id, t.merchant, t.note]),
      ...data.statements.map(s => s.sourceNote), ...data.workEntries!.map(w => w.title),
      'private-book-id', '单位自定义名称', '不公开的主体名称', 'transactions', 'merchant', 'last4',
    ]);
    expect([...literals].filter(value => value && wire.includes(value))).toEqual([]);
  });

  it('counts cards rather than statements and separates bank snapshots, partial payments and estimates', () => {
    const data = { ...DEMO_DATA, statements: [...DEMO_DATA.statements, {
      ...DEMO_DATA.statements[1], id: 'second-bill', statementPeriod: '2026-11', dueDate: '2026-11-20',
      statementBalanceCents: 500, remainingAmountAsOfCents: 500,
    }] };
    const result = answerLocalQuestion(data, today, unpaid);
    expect(result.answer).toContain('2 张卡未还清');
    expect(result.answer).toContain('星海银行 星海臻享白金卡：¥1,986.00');
    expect(result.answer).toContain('云帆银行 云帆旅行卡：¥4,705.00');
    expect(result.answer).toContain('2026-11-20');
    expect(result.highlights).toContainEqual({ label: '正式待还', value: '¥6,691.00' });
    const projected = buildRepaymentOverview(data, today).projectedRemainingCents;
    expect(projected).toBeGreaterThan(0);
    expect(result.highlights).toContainEqual({ label: '预估待核对', value: formatCents(projected) });
    expect(result.actions[0].to).toBe('/cards?tab=statements');
    expect(JSON.stringify(buildLedgerBriefForAi(data, today, unpaid).brief)).not.toContain('净资产');
  });

  it('never combines the formal amount with a different, overdue projected cycle', () => {
    const card = { ...DEMO_DATA.cards[0], billingDay: 10, dueDay: 15 };
    const ledger: LedgerData = { ...emptyLedger(), cards: [card], statements: [{
      id: 'formal', cardId: card.id, statementPeriod: '2026-11', dueDate: '2026-12-29',
      statementBalanceCents: 12500, minimumPaymentCents: 0, coverageStatus: 'summary_only',
    }], transactions: [{ ...DEMO_DATA.transactions[0], type: 'expense', cardId: card.id, transactionDate: '2026-12-04', amountCents: 1500 }] };
    const { brief } = buildLedgerBriefForAi(ledger, '2026-12-20', unpaid);
    expect(brief.facts).toContain('正式待还 C01：¥125.00，最近到期日 2026-12-29（还剩 9 天）。');
    expect(brief.facts).toContain('预估待核对 C01：¥15.00，预计到期日 2026-12-15（预计已逾期 5 天）。');
    expect(answerLocalQuestion(ledger, '2026-12-20', unpaid).answer).not.toMatch(/125\.00.*(?:12-15|逾期)/);
  });

  it('prioritizes the next fee month across December, distinguishes yuan from counts, and excludes archived cards', () => {
    const result = answerLocalQuestion(DEMO_DATA, today, '哪张卡快扣年费？刷免还差几笔？');
    expect(result.answer).toMatch(/青栀亲友卡.*下月.*1 月.*还差 1,200 元.*优先核对/);
    expect(result.answer).toMatch(/星海臻享白金卡.*3 月.*还差 4 笔/);
    expect(result.answer).toMatch(/澄湖数码卡.*已达标/);
    expect(result.answer).not.toContain('远岚经典卡');
    expect(result.actions[0].to).toBe('/cards');
  });

  it.each(['年费和刷免进度', '综合概览'])('excludes explicit and inferred free cards from missing months and stale progress for %s', question => {
    const data: LedgerData = { ...emptyLedger(), cards: [
      { ...DEMO_DATA.cards[0], annualFeeMonth: undefined, annualFeePolicy: 'lifetime_free' },
      { ...DEMO_DATA.cards[1], annualFeeMonth: undefined, waiverRuleText: '有效期内免年费', annualFeeCents: 0 },
      { ...DEMO_DATA.cards[2], annualFeeMonth: 1, waiverRuleText: '终免' },
      { ...DEMO_DATA.cards[3], annualFeeMonth: undefined, waiverRuleText: '消费满 12 笔免年费',
        waiverManualProgress: { completed: 10, target: 12, updatedAt: today } },
    ] };
    const { brief } = buildLedgerBriefForAi(data, today, question);
    expect(brief.highlights).toContainEqual({ label: '未设年费月', value: '1 张' });
    const facts = brief.facts.join('\n');
    expect(facts).not.toMatch(/C0[123].*(刷免进度|年费月份未设置|优先核对)/);
    expect(facts).toMatch(/C04.*年费月份未设置.*还差 2 笔/);
    if (question !== '综合概览') {
      expect(brief.highlights).toContainEqual({ label: '本月 / 下月年费节点', value: '0 张' });
      expect(brief.highlights).toContainEqual({ label: '刷免未达标提醒', value: '0 项' });
      expect(facts).toContain('C01 有效期免年费 ✓');
    }
  });

  it('reports zero missing months for a free-only wallet and never sends raw conditional rule text to the model', () => {
    const data: LedgerData = { ...emptyLedger(), cards: [
      { ...DEMO_DATA.cards[0], annualFeeMonth: undefined, waiverRuleText: '无需年费' },
    ] };
    expect(answerLocalQuestion(data, today, '年费').highlights).toContainEqual({ label: '未设年费月', value: '0 张' });
    const rule = '私密备注：消费满 12 笔免年费';
    data.cards.push({ ...DEMO_DATA.cards[1], annualFeeMonth: 1, waiverRuleText: rule, waiverManualProgress: undefined });
    const { brief } = buildLedgerBriefForAi(data, today, '年费');
    expect(brief.highlights).toContainEqual({ label: '本月 / 下月年费节点', value: '1 张' });
    expect(brief.facts.join('\n')).toContain('可刷免，进度待核对');
    expect(JSON.stringify(brief)).not.toContain('私密备注');
  });

  it.each(['年费和刷免进度', '综合概览'])('includes only anonymized manual progress and the active missing-month count for %s', question => {
    const data: LedgerData = { ...DEMO_DATA, cards: [
      { ...DEMO_DATA.cards[0], annualFeeMonth: undefined, waiverManualProgress: { completed: 8, target: 10, updatedAt: today } },
      DEMO_DATA.cards[1],
      { ...DEMO_DATA.cards[2], annualFeeMonth: undefined, waiverManualProgress: undefined },
      DEMO_DATA.cards[3],
      { ...DEMO_DATA.cards[6], annualFeeMonth: undefined, waiverManualProgress: { completed: 0, target: 6, updatedAt: today } },
    ] };
    const { brief } = buildLedgerBriefForAi(data, today, question);
    const wire = JSON.stringify(brief);
    expect(wire).toContain('C01 刷免进度 8/10 笔');
    expect(wire).toContain('C02 刷免进度 8,600 元/12,000 元');
    expect(wire).not.toMatch(/C03 刷免进度 \d/);
    expect(wire).toMatch(/C04 刷免进度 3\/3 笔.*已达标/);
    expect(wire).toContain('C05 刷免进度 0/6 笔（已归档）');
    expect(brief.highlights).toContainEqual({ label: '未设年费月', value: '2 张' });
    for (const card of [...data.cards, ...data.bankAccounts!]) expect(wire).not.toContain(card.last4);
    expect(data.transactions.some(row => wire.includes(row.merchant))).toBe(false);
  });

  it('separates unresolved fees from resolved and refunded charges within the requested window', () => {
    const interest = DEMO_DATA.transactions.find(row => row.type === 'interest')!;
    const data: LedgerData = { ...DEMO_DATA, transactions: [...DEMO_DATA.transactions,
      { ...interest, id: 'returned', amountCents: 300, feeStatus: 'refunded' },
      { ...interest, id: 'old', transactionDate: '2025-10-23', amountCents: 99900 },
    ] };
    const result = answerLocalQuestion(data, today, '最近有哪些利息/违约金异常？');
    expect(result.answer).toContain('利息 2 笔 ¥24.60，待处理 ¥21.60');
    expect(result.answer).toContain('违约金 1 笔 ¥50.00');
    expect(result.answer).toContain('年费 1 笔 ¥88.00，已处理');
    expect(result.highlights).toContainEqual({ label: '待处理费用', value: '¥71.60' });
    expect(result.highlights).toContainEqual({ label: '扣除退回后费用', value: '¥159.60' });
    expect(answerLocalQuestion(DEMO_DATA, today, '本月异常费用').answer).toContain('利息 1 笔 ¥21.60');
  });

  it('shares the three-way fee diagnosis without sending the evidence or treating small amounts as recoverable', () => {
    const card = DEMO_DATA.cards[0];
    const fee = (id: string, type: Transaction['type'], amountCents: number): Transaction => ({
      ...DEMO_DATA.transactions[0], id, type, amountCents, cardId: card.id, merchant: '原始扣费商户', transactionDate: today,
    });
    const data = { ...emptyLedger(), cards: [card], transactions: [
      fee('annual-1', 'annual_fee', 4999), fee('annual-2', 'annual_fee', 5000),
      fee('interest-1', 'interest', 100), fee('interest-2', 'interest', 200),
    ] };
    const { brief, topics } = buildLedgerBriefForAi(data, today, '有哪些连续扣息和短信费？');
    expect(topics).toEqual(['fees']);
    expect(brief.facts.join('\n')).toMatch(/未退回大额年费 1 笔，合计 ¥50.00/);
    expect(brief.facts.join('\n')).toContain('1 笔疑似小额杂费');
    expect(brief.facts.join('\n')).toContain('C01：近 12 个月有 2 笔利息');
    expect(JSON.stringify(brief)).not.toMatch(/原始扣费商户|interest-1|annual-2|星海/);
  });

  const expense = (id: string, amountCents: number, overrides: Partial<Transaction> = {}): Transaction => ({
    ...DEMO_DATA.transactions[0], id, amountCents, transactionDate: '2026-12-02', category: '购物', ...overrides,
  });
  const data: LedgerData = {
    ...emptyLedger(), cards: [DEMO_DATA.cards[0]], transactions: [
      expense('first', 140000, { beneficiary: 'child' }),
      expense('trip', 110000, { transactionDate: '2026-01-01', category: '住宿旅行', subjectId: 'car' }),
      expense('boundary', 140000), expense('refund', 40000, { type: 'refund' }),
      expense('work', 500000, { isWorkAdvance: true, workBookId: 'work-b' }),
      expense('pending', 300000, { reviewStatus: 'pending' }),
    ],
    refundAllocations: [{ id: 'r', expenseTransactionId: 'boundary', refundTransactionId: 'refund', amountCents: 40000, createdAt: today }],
  };

  it('uses the analytics significant tier after refunds, excluding advances, pending rows and the exact threshold', () => {
    const result = answerLocalQuestion(data, today, '今年大额花在哪？');
    expect(result.answer).toContain('净消费 ¥3,500.00');
    expect(result.answer).toContain('大额消费共 2 笔，合计 ¥2,500.00');
    expect(result.answer).toContain('购物 ¥1,400.00（1 笔）、住宿旅行 ¥1,100.00（1 笔）');
    expect(result.answer).toContain('另有 1 笔未核实');
    expect(result.actions[0].to).toMatch(/^\/analytics\?.*view=year.*basis=net/);
  });

  it('answers follow-ups with fresh period-specific figures, including overlapping people and car views', async () => {
    const question = '今年孩子和爱车分别花了多少？';
    const annual = answerLocalQuestion(data, today, question);
    expect(annual.answer).toContain('孩子：¥1,400.00');
    expect(annual.answer).toContain('我的爱车：¥1,100.00');
    const monthly = await askFinancialAdvisor({ ...input, data, config: { provider: 'local' },
      question: '那本月呢？', history: [{ question, answer: annual.answer }] });
    expect(monthly.answer).toContain('2026-12 已确认净消费 ¥2,400.00');
    expect(monthly.answer).toContain('我的爱车：¥0.00');
    const followUp = await askFinancialAdvisor({ ...input, data, config: { provider: 'local' }, question: '那孩子呢？',
      history: [{ question, answer: annual.answer }, { question: '那本月呢？', answer: monthly.answer }] });
    expect(followUp.answer).toContain('2026-12 已确认净消费 ¥2,400.00');
    expect(followUp.answer).not.toContain('我的爱车');
  });

  it('reports current net worth, savings excluding reimbursements, and separate balances per work book', () => {
    const ledger = { ...data, bankAccounts: [{ ...DEMO_DATA.bankAccounts![0], openingBalanceCents: 0 }], incomeRecords: [
      { ...DEMO_DATA.incomeRecords![0], date: today, amountCents: 300000 },
      { ...DEMO_DATA.incomeRecords![0], id: 'reimb', date: today, amountCents: 10000, incomeType: 'reimbursement' as const },
    ] };
    const result = answerLocalQuestion(ledger, today, '家庭净资产、本月储蓄率和各单位垫付账本结余？');
    expect(result.highlights).toEqual(expect.arrayContaining([
      { label: '家庭净资产', value: '¥3,100.00' }, { label: '2026-12 储蓄率', value: '20.0%' },
      { label: '本单位专项账本 结余', value: '¥100.00' }, { label: '外单位垫付账本 结余', value: '-¥5,000.00' },
    ]));
    expect(result.actions.map(action => action.to)).toContain('/entities?tab=work');
    expect(answerLocalQuestion(emptyLedger(), today, '储蓄率').answer).toContain('暂无收入');
  });

  it('distinguishes follow-up questions from rule learning, work transfers and multi-entry commands', () => {
    for (const question of [unpaid, '查本月消费', '还有哪些没还', '那今年呢', '帮我看下', '怎么省钱', '分析一下', '给点建议']) {
      expect(isAdvisorQuestion(question), question).toBe(true);
    }
    for (const command of ['所有亲密付的，都算在老婆头上', '把办公用品采购划入外单位垫付账本', '今天打车花了 35 元', '收到工资3.2万；给爱车加油320元']) {
      expect(isAdvisorQuestion(command), command).toBe(false);
    }
  });
});

describe('financial advisor provider boundary', () => {
  it('defaults old saved configurations to enabled and remembers an explicit opt-out', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key), setItem: (key: string, value: string) => store.set(key, value) });
    store.set(AI_CONFIG_KEY, JSON.stringify({ provider: 'ollama' }));
    expect(readAiConfig().allowDataBrief).toBe(true);
    saveAiConfig({ ...readAiConfig(), allowDataBrief: false });
    expect(readAiConfig().allowDataBrief).toBe(false);
  });

  it.each([
    [gemini, true], [{ provider: 'ollama' }, true], [{ ...gemini, allowDataBrief: false }, false],
    [{ provider: 'ollama', allowDataBrief: false }, false], [{ provider: 'local' }, false],
  ] as const)('avoids fetch and returns accurate local results when privacy or configuration requires it (%#)', async (config, privacyHidden) => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const result = await askFinancialAdvisor({ ...input, config, privacyHidden });
    expect(fetch).not.toHaveBeenCalled();
    expect(result.source).toBe('local');
    expect(result.answer).toContain('总待还 ¥6,686.00');
    expect(result.hint).toBeTruthy();
  });

  it('sends Gemini at most six sanitized rounds and restores card names only for display', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      candidates: [{ content: { parts: [{ text: '请先核对C02，再看C01。' }] } }],
    }));
    vi.stubGlobal('fetch', fetch);
    const history = Array.from({ length: 7 }, (_, i) => ({ question: `第${i}轮账单`, answer: '星海银行 星海臻享白金卡、云帆旅行卡' }));
    const question = '星光超市、尾号1001的卡还有多少待还？';
    const result = await askFinancialAdvisor({ ...input, history, question });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toMatch(/gemini-2\.5-flash:generateContent$/);
    const request = JSON.parse(String(options!.body));
    expect(request.contents).toHaveLength(13);
    expect(request.contents[0].parts[0].text).toBe('第1轮账单');
    expect(request.contents[1].parts[0].text).toBe('C01、C02');
    const system = request.systemInstruction.parts[0].text;
    expect(system).toContain('¥6,686.00');
    expect(system).toMatch(/中国内地与香港.*私人财务总监.*结论 → 关键数据依据 → 可执行建议/);
    expect(system).toMatch(/只读.*绝不声称已执行/);
    const profile = JSON.parse(system.split('\n').pop());
    expect(profile.cards).toHaveLength(DEMO_DATA.cards.filter(card => card.status === 'active').length);
    expect(profile.spending12m.monthlyNet).toHaveLength(12);
    expect(profile.workBooks[0].ref).toBe('W01');
    expect(profile.coverage.quality).toBeDefined();
    expect(String(options!.body)).not.toMatch(/星海|星光超市|云帆|1001|第0轮|unit-test-placeholder/);
    expect(result.source).toBe('gemini');
    expect(result.answer).toBe('请先核对云帆银行 云帆旅行卡，再看星海银行 星海臻享白金卡。');
    expect(result.highlights).toEqual(answerLocalQuestion(DEMO_DATA, today, question).highlights);
    expect(result.actions[0].to).toBe('/cards?tab=statements');
  });

  it('uses Ollama chat with scoped context and excludes local-only history', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ message: { content: 'W02 结余为零。' } }));
    vi.stubGlobal('fetch', fetch);
    const result = await askFinancialAdvisor({ ...input, question: '单位账本结余是多少？',
      history: [{ question: '本地遮蔽问题', answer: '本地遮蔽回答', source: 'local' }],
      config: { provider: 'ollama', ollamaUrl: 'http://127.0.0.1:11434/', ollamaModel: 'test-model' } });
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:11434/api/chat');
    const body = JSON.parse(String(options!.body));
    expect(body.model).toBe('test-model');
    expect(body.messages[0].content).toContain('W02');
    expect(String(options!.body)).not.toMatch(/遮蔽|本单位专项账本|外单位垫付账本|办公用品采购/);
    expect(result).toMatchObject({ source: 'ollama', answer: '外单位垫付账本 结余为零。' });
  });

  it('keeps Ollama transport failures local without exposing provider errors', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('private provider error'));
    vi.stubGlobal('fetch', fetch);
    const result = await askFinancialAdvisor({ ...input, config: { provider: 'ollama' } });
    expect(result).toMatchObject({ source: 'local', ...answerLocalQuestion(DEMO_DATA, today, unpaid) });
    expect(result.hint).toContain('自动切换');
    expect(result.hint).not.toContain('private');
  });

  it.each([
    ['missing_key', '填写'], ['rate_limited', '额度'], ['network', '网络'], ['empty_response', '未返回'], ['safety_blocked', '拦截'],
  ])('reports Gemini %s explicitly and keeps the local result separate', async (kind, reason) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    if (kind === 'network') fetch.mockRejectedValue(new Error(gemini.geminiApiKey));
    if (kind === 'rate_limited') fetch.mockResolvedValue(new Response(null, { status: 429 }));
    if (kind === 'empty_response') fetch.mockResolvedValue(Response.json({ candidates: [] }));
    if (kind === 'safety_blocked') fetch.mockResolvedValue(Response.json({ candidates: [{ finishReason: 'SAFETY' }] }));
    vi.stubGlobal('fetch', fetch);
    const config = kind === 'missing_key' ? { ...gemini, geminiApiKey: ' ' } : gemini;
    const result = await askFinancialAdvisor({ ...input, config });
    expect(fetch).toHaveBeenCalledTimes(kind === 'missing_key' ? 0 : 1);
    expect(result).toMatchObject({ failed: true, source: 'gemini', errorKind: kind, errorMessage: expect.stringContaining(reason),
      answer: '', actions: [], highlights: [], localFallback: { source: 'local', ...answerLocalQuestion(DEMO_DATA, today, unpaid) } });
    expect(JSON.stringify(result)).not.toContain(gemini.geminiApiKey);
  });
});
