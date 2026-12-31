// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { generateTasks, type LedgerData, type Transaction } from '../domain';
import { IndexedDbRepository, resetLocalDiskProbe } from '../storage';
import { DEMO_DATA, DEMO_TODAY, emptyLedger } from '../storage/demoData';
import { App } from './App';

vi.mock('recharts', async original => ({ ...await original<typeof import('recharts')>(), ResponsiveContainer: () => null }));

let root: ReturnType<typeof createRoot>;
const host = document.createElement('div');
const button = (text: string, parent: ParentNode = document) => {
  const found = Array.from(parent.querySelectorAll<HTMLElement>('button,a')).find(node => node.textContent?.includes(text));
  expect(found, text).toBeDefined();
  return found!;
};
const click = async (text: string, parent?: ParentNode) => act(async () => button(text, parent).click());
const fill = async (name: string, value: string) => {
  const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const bell = () => host.querySelector<HTMLButtonElement>('button[title="财务待办"]')!;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('scrollTo', vi.fn());
  window.history.replaceState(null, '', '/#/cards');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<App />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetLocalDiskProbe();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('refreshes cards on SQLite revisions and ignores an old reload after switching ledgers', async () => {
  const snapshot = (cardName: string, revision: number) => Response.json({ ...emptyLedger(),
    cards: [{ ...DEMO_DATA.cards[0], cardName }] }, { headers: { 'X-Ledger-Revision': String(revision) } });
  let finish!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { finish = resolve; });
  const demo = Object.assign(new EventTarget(), { close: vi.fn() });
  const personal = Object.assign(new EventTarget(), { close: vi.fn() });
  const open = vi.fn().mockReturnValueOnce(demo).mockReturnValueOnce(personal);
  vi.stubGlobal('EventSource', open);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ ok: true, storage: 'sqlite' }))
    .mockResolvedValueOnce(snapshot('初始演示卡', 1)).mockResolvedValueOnce(snapshot('远端更新卡', 2))
    .mockReturnValueOnce(delayed).mockResolvedValueOnce(snapshot('个人专用卡', 1)));
  resetLocalDiskProbe();
  await act(async () => root.render(<App key="sqlite" />));
  expect(host.textContent).toContain('初始演示卡');
  const send = (revision: number) => act(async () => {
    demo.dispatchEvent(new MessageEvent('revision', { data: JSON.stringify({ mode: 'demo', revision }) }));
  });
  await send(2);
  expect(host.textContent).toContain('远端更新卡');
  await send(3);
  await click('SpendLens', host);
  await click('个人模式', host);
  expect(demo.close).toHaveBeenCalledOnce();
  expect(open.mock.calls).toEqual([['/api/v2/demo/events'], ['/api/v2/personal/events']]);
  await act(async () => finish(snapshot('迟到的演示卡', 3)));
  expect(host.textContent).toContain('个人专用卡');
  expect(host.textContent).not.toContain('迟到的演示卡');
  await act(async () => root.render(null));
  expect(personal.close).toHaveBeenCalledOnce();
});

it('shows only identity, repayment and fee headline until the user opens the card detail', async () => {
  vi.spyOn(IndexedDbRepository.prototype, 'load').mockResolvedValue({ ...DEMO_DATA, cards: [
    { ...DEMO_DATA.cards[0], annualFeeMonth: undefined, annualFeePolicy: 'lifetime_free',
      tags: ['待补年费规则', '常用', '邮箱自动建卡', '后台自动建卡', '待补额度与年费'] },
    { ...DEMO_DATA.cards[1], annualFeeMonth: 1, waiverRuleText: '终身免' },
  ] });
  await act(async () => root.render(<App key="free-cards" />));
  expect(host.textContent).not.toMatch(/年费与刷免提醒|待设年费月|自动建卡|待补|人工刷免进度|信用额度|常用|已录消费/);
  expect(host.textContent?.match(/有效期免年费 ✓/g)).toHaveLength(2);
  const tile = button('星海臻享白金卡', host).closest('article')!;
  expect(tile.textContent).toContain('已逾期 1 天');
  expect(tile.textContent).toContain('¥1,986.00');
  await click('登记还款', tile);
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain('默认全额，可改为部分还款');
  await click('取消', host);
  await click('星海臻享白金卡', tile);
  const detail = document.querySelector('[role="dialog"]')!;
  expect(detail.textContent).toContain('信用额度');
  expect(detail.textContent).toContain('筛选消费合计');
  expect(detail.textContent).toContain('有效期免年费 ✓');
  expect(detail.textContent).not.toMatch(/待补充|刷免规则/);
  await act(async () => host.querySelector<HTMLElement>('[aria-label="财富总览"]')!.click());
  expect(host.textContent).toContain('家庭净资产');
  expect(host.textContent).not.toMatch(/年费与刷免提醒|自动建卡|待补年费规则|待补额度与年费/);
});

it('links the conditional waiver headline directly to the matching progress form without a second banner', async () => {
  vi.spyOn(IndexedDbRepository.prototype, 'load').mockResolvedValue({ ...DEMO_DATA, cards: [
    { ...DEMO_DATA.cards[0], annualFeeMonth: 1, waiverRuleText: '消费满 12 笔免年费' },
    { ...DEMO_DATA.cards[1], annualFeeMonth: undefined, waiverRuleText: '无年费' },
    { ...DEMO_DATA.cards[2], annualFeeMonth: undefined },
  ] });
  await act(async () => root.render(<App key="mixed-cards" />));
  expect(host.textContent).not.toMatch(/待设年费月|年费与刷免提醒/);
  await click('还差 4 笔免年费', host);
  expect(host.querySelector<HTMLFormElement>('form select')?.value).toBe(DEMO_DATA.cards[0].id);
  expect(host.querySelector<HTMLInputElement>('[name="completed"]')?.value).toBe('8');
});

it('triages fees by amount and per-card interest, expands health and evidence, and preserves the complete register', async () => {
  const card = DEMO_DATA.cards[0];
  const tx = (id: string, type: Transaction['type'], amountCents: number, patch: Partial<Transaction> = {}): Transaction => ({
    ...DEMO_DATA.transactions[0], id, cardId: card.id, merchant: id, type, amountCents,
    transactionDate: '2026-12-15', statementPeriod: '2026-12', ...patch,
  });
  let ledger: LedgerData = { ...emptyLedger(), cards: [card, DEMO_DATA.cards[1]], transactions: [
    tx('annual/one', 'annual_fee', 5000), tx('small', 'annual_fee', 4999), tx('returned', 'annual_fee', 88000, { feeStatus: 'refunded' }),
    tx('first', 'interest', 1200), tx('second', 'interest', 650, { transactionDate: '2026-05-02' }),
    tx('other', 'interest', 800, { cardId: DEMO_DATA.cards[1].id }), tx('late', 'late_fee', 2000),
    tx('old', 'interest', 2000, { transactionDate: '2025-12-29' }), tx('installment', 'installment_fee', 320),
    ...Array.from({ length: 5 }, (_, i) => tx(`unnamed-${i}`, 'expense', 500, { merchant: '未命名商户' })),
  ] };
  vi.spyOn(IndexedDbRepository.prototype, 'load').mockImplementation(async () => ledger);
  vi.spyOn(IndexedDbRepository.prototype, 'save').mockImplementation(async next => { ledger = next; });
  await act(async () => root.render(<App key="fees" />));
  expect(host.textContent).not.toMatch(/异常费用跟踪台账|¥49.99|¥880.00|annual\/one|installment/);
  expect(host.querySelectorAll('select')).toHaveLength(0);
  expect(host.textContent).toContain('大额年费 · 1 笔 · ¥50.00');
  expect(host.textContent).toContain('近 12 个月扣息 2 笔，合计 ¥18.50');
  expect(host.textContent).toContain('含违约金共 ¥38.50');
  await click('数据质量体检', host);
  expect(host.textContent).toContain('5 笔商户缺失');
  await click('可致电争取退回', host);
  expect(host.querySelector('a[href$="/ledger?transaction=annual%2Fone"]')).not.toBeNull();
  const status = host.querySelector('select')!;
  await act(async () => { status.value = 'refunded'; status.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(ledger.transactions[0].feeStatus).toBe('refunded');
  expect(host.textContent).not.toContain('可致电争取退回');
  await click('连续扣息风险预警', host);
  expect(host.querySelectorAll('select')).toHaveLength(3);
  expect(host.textContent).toContain('2026-05-02');
  await click('疑似小额杂费', host);
  expect(host.textContent).toContain('¥49.99');
  await click('展开全部原始费用流水', host);
  expect(host.textContent).toContain('分期手续费');
  expect(host.textContent).toContain('¥880.00');
  expect(host.querySelectorAll('select')).toHaveLength(13);
});

it('shares the task count across the bell, card center and dashboard and resolves tasks in place', async () => {
  const count = generateTasks(DEMO_DATA, DEMO_TODAY).length;
  expect(bell().textContent).toBe(String(count));
  expect(button('财务待办', host).textContent).toContain(`${count} 项`);
  await act(async () => bell().click());
  await click('刷免未达标');
  await fill('completed', '6000');
  await click('保存', host.querySelector('form')!);
  expect(bell().textContent).toBe(String(count - 1));
  await click('财务待办', host);
  await click('缺失账单');
  await fill('balance', '99');
  await click('保存', host.querySelector('form')!);
  // The newly documented balance is already overdue: P2 is replaced by P0.
  expect(bell().textContent).toBe(String(count - 1));
  await act(async () => host.querySelector<HTMLElement>('[aria-label="财富总览"]')!.click());
  expect(button('财务待办', host).textContent).toContain(`${count - 1} 项`);
  await click('财务待办', host);
  expect(document.body.textContent).not.toContain('缺失账单');
  expect(button('澄湖数码卡 · 账单逾期').textContent).toContain('¥99.00');
  await click('晨光备用卡 · 对账差额');
  expect(host.querySelector('[name="amount"]')).not.toBeNull();
});

it('records redemption, usage and cashback and carries actual savings through to the annual report', async () => {
  await click('积分与权益');
  await click('登记兑换');
  await fill('value', '18');
  await click('保存', host.querySelector('form')!);
  expect(host.textContent).toContain('46,820 分');
  const lounge = Array.from(host.querySelectorAll('h3')).find(node => node.textContent === '机场贵宾厅')!.closest('section')!;
  await click('使用 1 次', lounge);
  expect(lounge.textContent).toContain('剩余 2 / 4 次');
  await click('年度价值');
  await click('登记实际返现');
  await fill('amount', '12.34');
  await click('保存', host.querySelector('form')!);
  const report = host.querySelector('tbody tr')!;
  expect(report.textContent).toContain('¥139.14');
  expect(report.textContent).toContain('¥265.54');
});

it('prefills a foreign purchase, books RMB through normal review and keeps estimates out of the reward ledger', async () => {
  const save = vi.spyOn(IndexedDbRepository.prototype, 'save');
  await click('刷卡策略');
  await click('跨境 / 港澳消费');
  await click('记下本次消费');
  expect(save).not.toHaveBeenCalled();
  await click('保存消费');
  expect(save).toHaveBeenCalledOnce();
  const next = save.mock.calls[0][0];
  expect(next.transactions.slice(-1)[0]).toMatchObject({ cardId: 'card-grove', amountCents: 92000, category: '购物',
    merchant: '跨境 / 港澳消费', reviewStatus: 'pending', statementPeriod: '2027-01', transactionDate: DEMO_TODAY });
  expect(next.cardRewards).toEqual(DEMO_DATA.cardRewards);
  await click('设置规则与额度');
  await fill('base', '1.25');
  await click('保存', host.querySelector('form')!);
  expect(save.mock.calls[1][0].cards[0].rewardPlan?.baseBps).toBe(125);
});

it('previews allocation deviations, enforces a 100% total and persists revised targets and principles', async () => {
  await act(async () => host.querySelector<HTMLElement>('[aria-label="资产与财富"]')!.click());
  await click('投资与配置');
  expect(host.textContent).toContain('其他 / 待解释变动');
  await click('编辑目标');
  await fill('cash', '25');
  expect(button('保存目标').hasAttribute('disabled')).toBe(true);
  await fill('securities', '45');
  await fill('months', '9');
  await fill('principles', '每季复核\n保持流动性');
  expect(host.textContent).toContain('调整预览');
  await click('保存目标');
  await click('账目稽核');
  await click('投资与配置');
  expect(host.textContent).toContain('个人目标 9 个月');
  expect(host.textContent).toContain('保持流动性');
  await click('编辑目标');
  expect(host.querySelector<HTMLInputElement>('[name="cash"]')?.value).toBe('25');
});
