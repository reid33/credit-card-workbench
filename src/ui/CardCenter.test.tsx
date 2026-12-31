// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { generateTasks, type LedgerData, type Transaction } from '../domain';
import { IndexedDbRepository, resetLocalDiskProbe } from '../storage';
import { DEMO_DATA, DEMO_TODAY, emptyLedger } from '../storage/demoData';
import { App } from './App';
import * as ledgerContext from './context';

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

it('blocks editing on a disconnected personal SQLite cold start and reconnects in place', async () => {
  const storage = new Map([['spendlens.storage.mode', 'personal'], ['spendlens:personal-sqlite-bound', '1']]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: vi.fn() });
  const request = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({ ok: true, ledgerOk: true, storage: 'sqlite' }))
    .mockResolvedValueOnce(Response.json({ ...emptyLedger(), cards: [DEMO_DATA.cards[0]] }, { headers: { 'X-Ledger-Revision': '0' } }));
  vi.stubGlobal('fetch', request);
  resetLocalDiskProbe();
  await act(async () => root.render(<App key="cold" />));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('SQLite');
  expect(host.querySelector('[aria-label="快速记账"]')).toBeNull();
  expect(host.textContent).not.toContain('新增卡片');
  await click('重新连接');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain(DEMO_DATA.cards[0].cardName);
  expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/health', '/api/health', '/api/ledger/personal']);
});

it('defaults an old updateData closure to its rendered revision after SSE advances the repository', async () => {
  const stream = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal('EventSource', vi.fn(() => stream));
  const remote = { ...emptyLedger(), cards: [DEMO_DATA.cards[0]] };
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ ok: true, storage: 'sqlite' }))
    .mockResolvedValueOnce(Response.json(emptyLedger(), { headers: { 'X-Ledger-Revision': '0' } }))
    .mockResolvedValueOnce(Response.json(remote, { headers: { 'X-Ledger-Revision': '1' } }))
    .mockResolvedValueOnce(Response.json({ code: 'REVISION_CONFLICT', currentRevision: 1 }, { status: 409 }));
  vi.stubGlobal('fetch', request);
  resetLocalDiskProbe();
  const views = vi.spyOn(ledgerContext, 'useLedger');
  await act(async () => root.render(<App key="default-revision" />));
  const original = views.mock.results[0].value;
  expect(original.dataRevision).toBe(0);
  const edit = { ...original.data, cards: [DEMO_DATA.cards[1]] };
  await act(async () => {
    stream.dispatchEvent(new MessageEvent('revision', { data: JSON.stringify({ mode: 'demo', revision: 1 }) }));
  });
  expect(original.repository.getRevision()).toBe(1);
  await act(async () => { await expect(original.updateData(edit)).rejects.toThrow('其他窗口'); });
  const [url, put] = request.mock.calls[3];
  expect([url, put?.method]).toEqual(['/api/ledger/demo', 'PUT']);
  expect(new Headers(put?.headers).get('X-Expected-Revision')).toBe('0');
  expect(original.repository.getSnapshot()).toEqual({ data: remote, revision: 1 });
  expect(host.textContent).toContain(remote.cards[0].cardName);
});

it('keeps the batch draft and its original revision across an SSE update and a rejected save', async () => {
  const stream = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal('EventSource', vi.fn(() => stream));
  const state = (revision: number) => Response.json({ ...emptyLedger(), cards: DEMO_DATA.cards.slice(0, revision) },
    { headers: { 'X-Ledger-Revision': String(revision) } });
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ ok: true, storage: 'sqlite' }))
    .mockResolvedValueOnce(state(1)).mockResolvedValueOnce(state(2))
    .mockResolvedValueOnce(Response.json({ code: 'REVISION_CONFLICT', currentRevision: 2 }, { status: 409 }));
  vi.stubGlobal('fetch', request);
  resetLocalDiskProbe();
  await act(async () => root.render(<App key="batch-conflict" />));
  await click('批量编辑');
  const draft = host.querySelector<HTMLInputElement>('input[placeholder="卡片全称"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(draft, '尚未保存的卡名');
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    stream.dispatchEvent(new MessageEvent('revision', { data: JSON.stringify({ mode: 'demo', revision: 2 }) }));
  });
  expect(host.textContent).toContain(DEMO_DATA.cards[1].cardName);
  await click('保存全部卡片设置');
  expect(new Headers(request.mock.calls[3][1]?.headers).get('X-Expected-Revision')).toBe('1');
  expect(host.contains(draft)).toBe(true);
  expect(draft.value).toBe('尚未保存的卡名');
  expect(host.textContent).toContain('其他窗口');
  expect(host.textContent).not.toContain('已批量更新');
});

it('keeps an edited card open until a real write succeeds, even on a failed first attempt', async () => {
  const save = vi.spyOn(IndexedDbRepository.prototype, 'save').mockRejectedValueOnce(new Error('磁盘写入失败'));
  await click(DEMO_DATA.cards[0].cardName, host);
  await click('编辑', host.querySelector('[role="dialog"]')!);
  const draft = host.querySelector<HTMLInputElement>('input[placeholder="例如：臻享白金卡"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(draft, '保留的草稿');
    draft.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('保存', host.querySelector('[role="dialog"]')!);
  expect(save).toHaveBeenCalledOnce();
  expect(host.querySelector('[role="dialog"]')?.contains(draft)).toBe(true);
  expect(draft.value).toBe('保留的草稿');
  expect(host.textContent).toContain('磁盘写入失败');
  expect(host.textContent).not.toContain('卡片资料已更新');
  await click('保存', host.querySelector('[role="dialog"]')!);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(host.textContent).toContain('卡片资料已更新');
  expect(host.textContent).toContain('保留的草稿');
});

it('shows SQLite capabilities and requires a new recovery preview after another write', async () => {
  const stream = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal('EventSource', vi.fn(() => stream));
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ ok: true, ledgerOk: true, storage: 'sqlite',
    capabilities: { revisionEvents: true, serverBackup: true } }))
    .mockResolvedValueOnce(Response.json(emptyLedger(), { headers: { 'X-Ledger-Revision': '0' } }))
    .mockResolvedValueOnce(Response.json({ ok: true, revision: 0, fileName: 'demo-copy.db', sizeBytes: 8192, createdAt: DEMO_DATA.updatedAt }))
    .mockResolvedValueOnce(Response.json(emptyLedger()))
    .mockResolvedValueOnce(Response.json(DEMO_DATA, { headers: { 'X-Ledger-Revision': '1' } }));
  vi.stubGlobal('fetch', request);
  resetLocalDiskProbe();
  window.history.replaceState(null, '', '/#/import?tab=backup');
  await act(async () => root.render(<App key="backup" />));
  expect(host.textContent).toContain('SQLite · 虚构演示 · 版本 0');
  expect(host.textContent).not.toMatch(/demo-ledger.json|每日自动备份/);
  await click('创建服务端 SQLite 备份');
  expect(request.mock.calls[2]).toEqual(['/api/v2/demo/backup', { method: 'POST' }]);
  expect(host.textContent).toContain('demo-copy.db');
  await click('预览上次恢复前快照');
  expect(host.textContent).toContain('确认恢复');
  await act(async () => { stream.dispatchEvent(new MessageEvent('revision', { data: JSON.stringify({ mode: 'demo', revision: 1 }) })); });
  expect(host.textContent).toContain('预览后账本已变化');
  expect(host.textContent).not.toContain('确认恢复');
  await click('重新预览');
  expect(host.textContent).toContain(`账单变化 ${DEMO_DATA.statements.length}`);
  expect(request).toHaveBeenCalledTimes(5);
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

it('opens an expired waiver with zero completed and saves the current assessment year', async () => {
  let ledger: LedgerData = { ...emptyLedger(), cards: [{ ...DEMO_DATA.cards[0], waiverProgressYear: 2025,
    waiverManualProgress: { completed: 12, target: 12, updatedAt: '2025-12-15' } }] };
  vi.spyOn(IndexedDbRepository.prototype, 'load').mockImplementation(async () => ledger);
  vi.spyOn(IndexedDbRepository.prototype, 'save').mockImplementation(async next => { ledger = next; });
  await act(async () => root.render(<App key="expired-waiver" />));
  expect(host.textContent).not.toContain('已刷满免年费');
  await click('本周期未核对', host);
  expect(host.querySelector<HTMLInputElement>('[name="completed"]')?.value).toBe('0');
  await fill('completed', '3');
  await click('保存', host.querySelector('form')!);
  expect(ledger.cards[0]).toMatchObject({ waiverProgressYear: 2026, waiverManualProgress: { completed: 3, target: 12 } });
  expect(host.textContent).toContain('还差 9 笔免年费');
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
  expect(host.textContent).not.toMatch(/异常费用跟踪台账|¥49.99|annual\/one|installment/);
  expect(host.textContent).toContain('已追回成果 · 1 笔 · ¥880.00');
  expect(host.querySelectorAll('select')).toHaveLength(0);
  expect(host.textContent).toContain('大额年费 · 1 笔 · ¥50.00');
  expect(host.textContent).toContain('近 12 个月扣息 2 笔，合计 ¥18.50');
  expect(host.textContent).toContain('含违约金共 ¥38.50');
  await click('数据质量体检', host);
  expect(host.textContent).toContain('5 笔商户缺失');
  await click('可致电争取退回', host);
  expect(host.querySelector('a[href$="/ledger?transaction=annual%2Fone"]')).not.toBeNull();
  const status = host.querySelector('select')!;
  await act(async () => { status.value = 'resolved'; status.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(ledger.transactions[0].feeStatus).toBe('resolved');
  expect(host.textContent).not.toContain('可致电争取退回');
  expect(host.textContent).toContain('已处理历史（未退款） · 1 笔 · ¥50.00');
  expect(host.textContent).toContain('待处理费用 · 7 笔');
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

it('shows a lone reconciliation discrepancy as the same P0 action on the dashboard and bell', async () => {
  const bank = DEMO_DATA.bankAccounts![0];
  const data = { ...emptyLedger(), bankAccounts: [{ ...bank, reconciledBalanceCents: bank.openingBalanceCents + 50 }] };
  vi.spyOn(IndexedDbRepository.prototype, 'load').mockResolvedValue(data);
  await act(async () => root.render(<App key="difference" />));
  await act(async () => host.querySelector<HTMLElement>('[aria-label="财富总览"]')!.click());
  const focus = host.querySelector('[aria-label="今日重点决策"]')!;
  expect(focus.textContent).toMatch(/P0.*对账差额/);
  expect(focus.textContent).not.toContain('无需处理');
  expect(bell().textContent).toBe('1');
  await act(async () => bell().click());
  const link = button('对账差额', document.querySelector('[role="dialog"]')!);
  expect(link.textContent).toContain('P0');
  expect(link.getAttribute('href')).toBe(button('核对差额', focus).getAttribute('href'));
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
  // The formal P0 replaces both the missing summary and its projection.
  expect(bell().textContent).toBe(String(count - 2));
  await act(async () => host.querySelector<HTMLElement>('[aria-label="财富总览"]')!.click());
  expect(button('财务待办', host).textContent).toContain(`${count - 2} 项`);
  await click('财务待办', host);
  expect(document.body.textContent).not.toContain('缺失账单');
  expect(document.querySelector('[role="dialog"] a[href*="statement=st-04"]')?.textContent).toMatch(/澄湖数码卡.*逾期.*¥99.00/);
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
