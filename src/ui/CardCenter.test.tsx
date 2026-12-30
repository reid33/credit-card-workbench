// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { generateTasks } from '../domain';
import { IndexedDbRepository } from '../storage';
import { DEMO_DATA, DEMO_TODAY } from '../storage/demoData';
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps lifetime-free cards out of both banners and shows the policy in the card list and detail', async () => {
  vi.spyOn(IndexedDbRepository.prototype, 'load').mockResolvedValue({ ...DEMO_DATA, cards: [
    { ...DEMO_DATA.cards[0], annualFeeMonth: undefined, annualFeePolicy: 'lifetime_free', tags: ['待补年费规则', '常用'] },
    { ...DEMO_DATA.cards[1], annualFeeMonth: 1, waiverRuleText: '终身免' },
  ] });
  await act(async () => root.render(<App key="free-cards" />));
  expect(host.textContent).not.toMatch(/年费与刷免提醒|待设年费月|待补年费规则|人工刷免进度|待补充/);
  expect(host.textContent?.match(/有效期免年费 ✓/g)).toHaveLength(2);
  expect(host.textContent).toContain('常用');
  await click('消费记录 (', host);
  const detail = document.querySelector('[role="dialog"]')!;
  expect(detail.textContent).toContain('有效期免年费 ✓');
  expect(detail.textContent).not.toMatch(/待补充|刷免规则/);
  await act(async () => host.querySelector<HTMLElement>('[aria-label="财富总览"]')!.click());
  expect(host.textContent).toContain('家庭净资产');
  expect(host.textContent).not.toContain('年费与刷免提醒');
});

it('still warns about a conditional waiver and counts only applicable missing months', async () => {
  vi.spyOn(IndexedDbRepository.prototype, 'load').mockResolvedValue({ ...DEMO_DATA, cards: [
    { ...DEMO_DATA.cards[0], annualFeeMonth: 1, waiverRuleText: '消费满 12 笔免年费' },
    { ...DEMO_DATA.cards[1], annualFeeMonth: undefined, waiverRuleText: '无年费' },
    { ...DEMO_DATA.cards[2], annualFeeMonth: undefined },
  ] });
  await act(async () => root.render(<App key="mixed-cards" />));
  expect(host.textContent).toContain('1 张待设年费月');
  expect(host.textContent).toContain('下月 · 还差 4 笔免年费');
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
