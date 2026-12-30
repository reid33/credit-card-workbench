import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEMO_DATA } from '../storage/demoData';
import {
  accountBalance,
  addWorkBook,
  addWorkEntry,
  applyCopilotPlan,
  familyCashFlow,
  listWorkBooks,
  parseCopilotCommand,
  parseLocalCopilot,
  setWorkAdvance,
  summarizeWorkLedger,
} from './index';

describe('copilot natural language & multi-book work ledger', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['gemini', 'ollama'] as const)('keeps commands and book names local when sharing is disabled (%s)', async provider => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const command = '把办公用品采购划入外单位垫付账本';
    const plan = await parseCopilotCommand(command, DEMO_DATA, '2026-12-29', {
      provider, allowDataBrief: false, geminiApiKey: 'unit-test-placeholder',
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
