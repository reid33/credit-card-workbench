import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEMO_DATA } from '../storage/demoData';
import {
  accountBalance,
  addWorkBook,
  addWorkEntry,
  applyCopilotPlan,
  askFinancialAdvisor,
  familyCashFlow,
  listWorkBooks,
  ollamaOrigin,
  parseCopilotCommand,
  parseLocalCopilot,
  setWorkAdvance,
  summarizeWorkLedger,
} from './index';

describe('copilot natural language & multi-book work ledger', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('redacts both sides of Gemini history and restores active-card and work-book references after archived cards', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      candidates: [{ content: { parts: [{ text: 'C01 和 W01 需要复核。' }] } }],
    }));
    vi.stubGlobal('fetch', fetch);
    const data = { ...DEMO_DATA, cards: [DEMO_DATA.cards[6], ...DEMO_DATA.cards.slice(0, 6)],
      workBooks: [{ id: 'private-book-id', name: '内部项目名称', kind: 'custom' as const }],
      transactions: DEMO_DATA.transactions.map(row => ({ ...row, note: '保密交易备注' })) };
    const result = await askFinancialAdvisor({
      config: { provider: 'gemini', geminiApiKey: 'test-only-placeholder' }, privacyHidden: false, data, today: '2026-12-29',
      question: '星海臻享白金卡和内部项目名称呢？星海工资卡、星光超市、保密交易备注、test-only-placeholder',
      history: [
        { source: 'gemini', question: '远岚经典卡 1007 保密交易备注', answer: '星海银行 星海臻享白金卡、内部项目名称' },
        { source: 'local', question: '私密本地提问', answer: '本地结果' },
        { source: 'gemini', question: '失败提问', answer: '', failed: true },
      ],
    });
    const body = String(fetch.mock.calls[0][1]?.body);
    expect(body).not.toMatch(/远岚|1007|星海|星光超市|保密交易备注|内部项目名称|private-book-id|失败提问|私密本地提问|test-only-placeholder/);
    const contents = JSON.parse(body).contents;
    expect(contents).toHaveLength(3);
    expect(contents[1]).toEqual({ role: 'model', parts: [{ text: 'C01、W01' }] });
    expect(contents[2].parts[0].text).toContain('C01和W01');
    expect(result.answer).toBe('星海银行 星海臻享白金卡 和 内部项目名称 需要复核。');
  });

  it('keeps Gemini rule parsing in JSON mode with no advisor profile', async () => {
    const text = JSON.stringify({ kind: 'learn_rule', pattern: '亲密付', beneficiary: 'spouse' });
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ candidates: [{ content: { parts: [{ text }] } }] }));
    vi.stubGlobal('fetch', fetch);
    const plan = await parseCopilotCommand('所有亲密付算在老婆头上', DEMO_DATA, '2026-12-29', {
      provider: 'local', bookingProvider: 'gemini', geminiApiKey: 'test-only-placeholder',
    });
    expect(plan).toMatchObject({ kind: 'learn_rule', source: 'gemini', beneficiary: 'spouse' });
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.systemInstruction).toBeUndefined();
  });

  it('defaults an advisor-only Gemini config to local booking and rule learning', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const command of ['星海工资卡消费35元', '所有亲密付算在老婆头上']) {
      const plan = await parseCopilotCommand(command, DEMO_DATA, '2026-12-29', { provider: 'gemini', geminiApiKey: 'test-only-placeholder' });
      expect(plan.source).toBe('local');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['gemini', 'ollama'] as const)('sends only coded books and redacted booking intent through %s', async bookingProvider => {
    const text = JSON.stringify({ kind: 'work_transfer', workBookId: 'book-1', pattern: 'keyword-1' });
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ response: text, candidates: [{ content: { parts: [{ text }] } }] }));
    vi.stubGlobal('fetch', fetch);
    const data = { ...DEMO_DATA, workBooks: [{ id: 'private-book', name: '虚构专项名称', kind: 'custom' as const }] };
    const plan = await parseCopilotCommand('把办公用品采购划入虚构专项名称，星海工资卡尾号4321，备注甲', data, '2026-12-29', {
      provider: 'local', bookingProvider, geminiApiKey: 'test-only-placeholder', ollamaUrl: 'http://[::1]:11434',
    });
    expect(plan).toMatchObject({ kind: 'work_transfer', workBookId: 'private-book', pattern: '办公用品采购', source: bookingProvider });
    const request = fetch.mock.calls[0][1]!;
    expect(request.body).toContain('book-1');
    expect(request.body).not.toMatch(/虚构专项名称|private-book|外单位垫付账本|办公用品采购|星海|4321|备注甲/);
    if (bookingProvider === 'ollama') expect(request).toMatchObject({ redirect: 'error', signal: expect.any(AbortSignal) });
  });

  it('refuses non-loopback Ollama for both prompts before fetch', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const ollamaUrl of ['https://example.invalid', 'http://localhost.example.invalid', 'http://localhost@other', 'http://127.1', 'file://localhost']) {
      expect(() => ollamaOrigin(ollamaUrl)).toThrow(/回环/);
      const config = { provider: 'ollama', bookingProvider: 'ollama', ollamaUrl } as const;
      const today = '2026-12-29';
      expect((await parseCopilotCommand('消费1元', DEMO_DATA, today, config)).source).toBe('local');
      const reply = await askFinancialAdvisor({ question: '还有哪些没还', data: DEMO_DATA, history: [], today, config, privacyHidden: false });
      expect(reply.source).toBe('local');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['gemini', 'ollama'] as const)('keeps commands and book names local when sharing is disabled (%s)', async provider => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const command = '把办公用品采购划入外单位垫付账本';
    const plan = await parseCopilotCommand(command, DEMO_DATA, '2026-12-29', {
      provider, bookingProvider: provider, allowDataBrief: false, geminiApiKey: 'unit-test-placeholder',
    });
    expect(plan).toEqual(parseLocalCopilot(command, DEMO_DATA, '2026-12-29'));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('parses "所有亲密付的，都算在老婆头上", learns rule and retroactively updates matching history', () => {
    const plan = parseLocalCopilot('所有亲密付的，都算在老婆头上', DEMO_DATA, '2026-12-29');
    expect(plan.kind).toBe('learn_rule');
    if (plan.kind !== 'learn_rule') return;
    expect(plan.pattern).toBe('亲密付');
    expect(plan.beneficiary).toBe('spouse');
    expect(plan.matchedIds.length).toBe(3);

    const { next } = applyCopilotPlan(DEMO_DATA, plan, '2026-12-29');
    const updated = next.transactions.filter(tx => plan.matchedIds.includes(tx.id));
    expect(updated.every(tx => tx.beneficiary === 'spouse')).toBe(true);
    expect(next.categoryRules?.some(r => r.pattern === '亲密付' && r.beneficiary === 'spouse' && r.hitCount === 3)).toBe(true);
  });

  it('answers entity spending queries accurately from local engine', () => {
    const plan = parseLocalCopilot('今年花在孩子和爱车上分别多少钱？', DEMO_DATA, '2026-12-29');
    expect(plan.kind).toBe('query');
    if (plan.kind !== 'query') return;
    expect(plan.highlights.some(h => h.label.includes('孩子'))).toBe(true);
    expect(plan.highlights.some(h => h.label.includes('我的爱车'))).toBe(true);
  });

  it('keeps multiple independent work books strictly isolated and credits bank balance on bank reimbursement without inflating family income', () => {
    const books = listWorkBooks(DEMO_DATA);
    expect(books.length).toBeGreaterThanOrEqual(2);

    const withThird = addWorkBook(DEMO_DATA, { name: '外单位项目 C', kind: 'external' });
    const bookC = listWorkBooks(withThird).find(b => b.name === '外单位项目 C')!;
    expect(bookC).toBeTruthy();

    const moved = setWorkAdvance(withThird, 'tx-03', true, bookC.id);
    const reportA = summarizeWorkLedger(moved, 'work-a');
    const reportC = summarizeWorkLedger(moved, bookC.id);
    expect(reportC.expenseCents).toBe(128800);
    expect(reportA.expenses.some(e => e.id === 'tx-03')).toBe(false);

    const beforeBank = accountBalance(moved, 'bank-sea');
    const beforeIncome = familyCashFlow(moved, '2026-12').incomeCents;
    const reimbursed = addWorkEntry(moved, {
      id: 'reimb-c-1',
      workBookId: bookC.id,
      date: '2026-12-29',
      type: 'reimbursement_in',
      paymentMethod: 'bank',
      targetBankAccountId: 'bank-sea',
      expenseKey: 'card:tx-03',
      title: '外单位报销回星海卡',
      amountCents: 128800,
      status: 'received',
    });
    expect(summarizeWorkLedger(reimbursed, bookC.id).balanceCents).toBe(0);
    expect(accountBalance(reimbursed, 'bank-sea')).toBe(beforeBank + 128800);
    expect(familyCashFlow(reimbursed, '2026-12').incomeCents).toBe(beforeIncome);
  });
});
