// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { formatCents, getFinancialFacts, type LedgerData, type Statement } from '../domain';
import { DEMO_DATA, DEMO_TODAY, emptyLedger } from '../storage/demoData';
import { IndexedDbRepository, probeLocalDisk } from '../storage';
import { LedgerContext } from './context';
import { PrivacyContext } from './privacy';
import { DashboardPage } from './DashboardPage';

vi.mock('../storage', async original => ({ ...await original<typeof import('../storage')>(), probeLocalDisk: vi.fn(async () => null) }));
vi.mock('recharts', async original => ({ ...await original<typeof import('recharts')>(), ResponsiveContainer: () => null }));

let host: HTMLDivElement;
let root: Root;

const card = { ...DEMO_DATA.cards[0], billingDay: 15, dueDay: 22 };
const bill: Statement = { id: 'bill/one', cardId: card.id, statementPeriod: '2026-12', dueDate: '2026-12-22',
  statementBalanceCents: 12500, minimumPaymentCents: 1250, coverageStatus: 'summary_only' };
const projectedOnly: LedgerData = {
  ...emptyLedger(), cards: [card],
  transactions: [{ id: 'purchase', cardId: card.id, type: 'expense', merchant: '测试商户', category: '购物',
    amountCents: 12345, transactionDate: '2026-12-08', statementPeriod: '2026-12', sourceStatus: 'imported', reviewStatus: 'auto_pass' }],
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function renderDashboard(initial: LedgerData = DEMO_DATA, hidden = false) {
  const repository = new IndexedDbRepository('demo');
  const saved: LedgerData[] = [];
  const notify = vi.fn();
  function TestLedger() {
    const [data, setData] = useState(initial);
    const updateData = async (next: LedgerData) => {
      saved.push(next);
      setData(next);
    };
    return <LedgerContext.Provider value={{ data, mode: 'demo', repository, updateData, notify }}>
      <DashboardPage />
    </LedgerContext.Provider>;
  }
  await act(async () => {
    root.render(
      <PrivacyContext.Provider value={hidden}>
        <MemoryRouter>
          <TestLedger />
        </MemoryRouter>
      </PrivacyContext.Provider>,
    );
  });
  return { saved, notify };
}

const focus = () => host.querySelector<HTMLElement>('[aria-label="今日重点决策"]')!;
const numbers = () => host.querySelector<HTMLElement>('[aria-label="实时财务全景"]')!;
const repaymentMetric = () => numbers().querySelector<HTMLAnchorElement>('a[href="/cards?tab=statements"]')!;
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]')!;
async function click(label: string, parent: ParentNode = host) {
  const button = Array.from(parent.querySelectorAll('button')).find(el => el.textContent?.includes(label));
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}
async function fill(name: string, value: string) {
  const field = dialog().querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('DashboardPage', () => {
  it('leads with consolidated overdue decisions and keeps a single live overview, chart and drilldowns', async () => {
    await renderDashboard();
    const facts = getFinancialFacts(DEMO_DATA, DEMO_TODAY);
    expect(focus().textContent).toContain('2 张卡 · 2 期正式账单逾期');
    expect(focus().textContent).toContain('合计 ¥6,686.00 · 最早到期 2026-12-20');
    expect(focus().querySelector('a[href*="statement=st-02"]')).not.toBeNull();
    expect(focus().querySelector('a[href*="statement=st-01"]')).toBeNull();
    await click('展开全部', focus());
    expect(focus().querySelectorAll('a[href*="statement=st-01"]')).toHaveLength(1);
    expect(focus().querySelector('a[href*="waiver=card-grove"]')).not.toBeNull();
    expect(numbers().textContent).toContain(`家庭净资产${formatCents(facts.assets.netWorthCents)}`);
    expect(numbers().textContent).toContain(`本月净消费${formatCents(facts.cashFlow.expenseCents)}`);
    expect(numbers().textContent).toContain(`本月净结余${formatCents(facts.cashFlow.surplusCents)}`);
    expect(host.textContent).not.toMatch(/财务待办|今日重点待办|信用卡省心管家|年费与刷免提醒|本期未还款总数/);
    expect(host.textContent).toContain('近 12 个月收支趋势');
    expect(host.textContent).toContain('人物与爱车 · 大额分布');
    await click('看全部消费');
    expect(host.querySelector('a[href*="subject=car"]')).not.toBeNull();
  });

  it('masks sensitive amounts when privacy mode is enabled', async () => {
    await renderDashboard(DEMO_DATA, true);
    const masks = host.textContent?.match(/¥ •••••/g) ?? [];
    expect(masks.length).toBeGreaterThanOrEqual(4);
    await click('展开全部', focus());
    expect(host.textContent).not.toMatch(/¥\d|1,200 元|4,800 元|6,000 元/);
  });

  it('keeps a zero-balance card with a waiver gap visible while folding quiet cards', async () => {
    await renderDashboard({ ...emptyLedger(), cards: [card, { ...card, id: 'quiet', annualFeePolicy: 'lifetime_free' }],
      statements: [{ ...bill, statementBalanceCents: 0, minimumPaymentCents: 0 }] });
    const grid = host.querySelector('[aria-label="信用卡全景"]')!;
    expect(grid.querySelectorAll('article')).toHaveLength(1);
    expect(grid.querySelector('article')?.textContent).toContain('还差 4 笔免年费');
    expect(grid.textContent).not.toContain('状态正常');
    expect(grid.textContent).toContain('展开其余 1 张无事卡');
  });

  it('summarizes an entirely quiet portfolio above the disclosure without expanding it', async () => {
    const free = { ...card, annualFeePolicy: 'lifetime_free' as const };
    await renderDashboard({ ...emptyLedger(), cards: [free, { ...free, id: 'blank' }],
      statements: [{ ...bill, remainingAmountAsOfCents: 0, balanceAsOf: DEMO_TODAY }] });
    const grid = host.querySelector('[aria-label="信用卡全景"]')!;
    expect(grid.querySelector('button')?.previousElementSibling?.textContent).toBe('全部 2 张卡状态正常，暂无待还或异常');
    expect(grid.querySelector('article')).toBeNull();
    await click('展开其余', grid);
    expect(grid.querySelectorAll('article')).toHaveLength(2);
  });

  it('folds paid and unbilled cards separately from expired waivers and data issues', async () => {
    const free = { ...card, annualFeePolicy: 'lifetime_free' as const };
    await renderDashboard({ ...emptyLedger(), cards: [
      { ...free, cardName: '清偿卡' }, { ...free, id: 'blank', cardName: '空白卡' },
      { ...free, id: 'incomplete', cardName: '待补卡', dueDay: undefined },
      { ...card, id: 'expired', cardName: '跨年卡', waiverProgressYear: 2025 },
    ], statements: [{ ...bill, remainingAmountAsOfCents: 0, balanceAsOf: DEMO_TODAY }],
      transactions: [{ ...projectedOnly.transactions[0], cardId: 'incomplete', transactionDate: DEMO_TODAY }] });
    const grid = host.querySelector('[aria-label="信用卡全景"]')!;
    expect(grid.querySelectorAll('article')).toHaveLength(2);
    expect(grid.textContent).toContain('跨年卡');
    expect(grid.textContent).toContain('待补卡');
    expect(grid.textContent).not.toMatch(/清偿卡|空白卡/);
    expect(grid.querySelector('a[href="/cards?edit=incomplete"]')).not.toBeNull();
    expect(grid.textContent).toContain('本周期未核对');
    await click('展开其余 2 张无事卡', grid);
    const cards = Array.from(grid.querySelectorAll('article')).map(node => node.textContent);
    expect(cards).toEqual(expect.arrayContaining([expect.stringMatching(/清偿卡.*已还清 ✓/), expect.stringMatching(/空白卡.*暂无账单/)]));
    await click('收起其余 2 张无事卡', grid);
    expect(grid.querySelectorAll('article')).toHaveLength(2);
  });

  it('sums only remaining formal periods on the card and overview but pays just the nearest bill', async () => {
    await renderDashboard({ ...projectedOnly, statements: [
      { ...bill, statementPeriod: '2026-11', dueDate: '2026-12-18' },
      { ...bill, id: 'old', statementPeriod: '2026-10', dueDate: '2026-11-08', statementBalanceCents: 10000, deductedRepaymentCents: 1000 },
    ] });
    const tile = host.querySelector('article')!;
    const summary = '共 2 期累计待还 ¥215.00（最近一期 11-8 到期）';
    expect(tile.textContent).toContain(summary);
    expect(numbers().textContent).toContain(summary);
    expect(repaymentMetric().querySelector('h2')?.textContent).toBe('正式待还');
    expect(repaymentMetric().querySelector('.overview-amount')?.textContent).toBe('¥215.00');
    expect(repaymentMetric().textContent).toContain('预估待核对 ¥123.45 · 含预估合计 ¥338.45');
    await click('登记还款', tile);
    expect(dialog().textContent).toContain('2026-10 账单 · 剩余待还 ¥90.00');
    expect(dialog().querySelector<HTMLInputElement>('[name="amount"]')?.value).toBe('90.00');
  });

  it('previews and registers a partial payment in place, leaving the original total and a precise receipt link', async () => {
    const { saved, notify } = await renderDashboard({ ...emptyLedger(), cards: [{ ...card, annualFeePolicy: 'lifetime_free' }], statements: [bill] });
    const badge = Array.from(host.querySelectorAll('article span')).find(el => el.textContent === '已逾期 7 天');
    expect(badge?.getAttribute('data-urgency')).toBe('critical');
    await click('登记还款', focus());
    expect(dialog().querySelector<HTMLInputElement>('[name="amount"]')!.value).toBe('125.00');
    expect(dialog().querySelector('[name="balance"]')).toBeNull();
    await fill('amount', '126');
    expect(dialog().querySelector<HTMLButtonElement>('[type="submit"]')!.disabled).toBe(true);
    await fill('amount', '50');
    expect(dialog().textContent).toContain('部分还款 · 本次 ¥50.00 · 登记后剩余待还 ¥75.00');
    expect(saved).toHaveLength(0);
    await click('确认登记还款', dialog());
    expect(saved).toHaveLength(1);
    expect(saved[0].statements).toEqual([bill]);
    expect(saved[0].repayments).toMatchObject([{ statementId: bill.id, amountCents: 5000 }]);
    expect(focus().textContent).toContain('待还 ¥75.00');
    expect(focus().textContent).toContain('已扣除还款 ¥50.00');
    expect(repaymentMetric().textContent).toBe('正式待还¥75.00预估待核对 ¥0.00');
    expect(host.querySelector('a[href="/cards?tab=statements&statement=bill%2Fone"]')).not.toBeNull();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('已登记部分还款 ¥50.00，本期还剩 ¥75.00'));
    expect(host.querySelector('[role="status"]')?.textContent).toContain('已登记部分还款 ¥50.00，本期还剩 ¥75.00');
    await click('登记还款', focus());
    await click('确认登记还款', dialog());
    expect(focus().textContent).not.toContain('逾期');
    expect(host.querySelector('[role="status"]')?.textContent).toContain('已声明还清 ¥75.00，等待银行确认');
    expect(host.textContent).not.toContain('本期还剩');
    expect(host.querySelector('article')).toBeNull();
    await click('展开其余');
    expect(host.querySelector('article')?.textContent).toContain('已还清 ✓');
  });

  it('receipts the actual bank transfer without treating it as bank confirmation', async () => {
    const account = DEMO_DATA.bankAccounts![0];
    const { saved } = await renderDashboard({ ...emptyLedger(), cards: [card], statements: [bill], bankAccounts: [account] });
    await click('登记还款', focus());
    const select = dialog().querySelector<HTMLSelectElement>('[name="bankAccountId"]')!;
    await act(async () => { select.value = account.id; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await click('确认登记还款', dialog());
    expect(saved[0].accountTransfers).toMatchObject([{ fromAccountId: account.id, linkedPaymentId: saved[0].repayments[0].paymentId }]);
    expect(saved[0].repayments[0].evidenceType).toBe('user_declared');
    expect(host.querySelector('[role="status"]')?.textContent).toContain('已关联银行扣款，账实一致');
    expect(host.textContent).not.toContain('银行已确认还清');
  });

  it('shows separate dates, sources and actions when an earlier estimate coexists with a formal bill', async () => {
    await renderDashboard({ ...projectedOnly, cards: [card, { ...card, id: 'other', dueDay: 26 }],
      transactions: [...projectedOnly.transactions, { ...projectedOnly.transactions[0], id: 'other-tx', cardId: 'other', amountCents: 1000 }],
      statements: [{ ...bill, statementPeriod: '2026-11', dueDate: '2026-12-31' }] });
    expect(focus().querySelector('h2')?.textContent).toContain('还剩 2 天，待还 ¥125.00');
    expect(focus().textContent).toContain('2 张卡预估账单预计已逾期 · 预计合计 ¥133.45（请先核对银行账单）');
    expect(host.querySelector('article')?.textContent).toContain('还剩 2 天正式待还¥125.00');
    expect(host.querySelector('article')?.textContent).toContain('预计已逾期 7 天预估待核对¥123.45');
    expect(repaymentMetric().querySelector('.overview-amount')?.textContent).toBe('¥125.00');
    expect(repaymentMetric().textContent).toContain('预估待核对 ¥133.45 · 含预估合计 ¥258.45');
  });

  it('verifies an estimate and creates a payment in a single save from the card', async () => {
    const { saved, notify } = await renderDashboard(projectedOnly);
    expect(focus().textContent).toContain('预估待核对 ¥123.45');
    expect(repaymentMetric().querySelector('.overview-amount')?.textContent).toBe('¥0.00');
    expect(repaymentMetric().textContent).toContain('预估待核对 ¥123.45 · 含预估合计 ¥123.45');
    await click('核对账单', host.querySelector('article')!);
    expect(dialog().textContent).toContain('核对预估账单并登记还款');
    expect(dialog().textContent).toContain('2026-12 账单 · 预估待还 ¥123.45');
    expect(dialog().querySelector<HTMLInputElement>('[name="amount"]')?.value).toBe('123.45');
    expect(dialog().querySelector<HTMLInputElement>('[name="paidDate"]')?.value).toBe('2026-12-29');
    await fill('balance', '125');
    await fill('amount', '50');
    expect(dialog().textContent).toContain('登记后剩余待还 ¥75.00');
    expect(saved).toHaveLength(0);
    await click('确认建档并登记', dialog());
    expect(saved).toHaveLength(1);
    expect(saved[0].statements).toMatchObject([{ cardId: card.id, statementPeriod: '2026-12', statementBalanceCents: 12500 }]);
    expect(saved[0].repayments).toMatchObject([{ statementId: saved[0].statements[0].id, amountCents: 5000, paidDate: '2026-12-29' }]);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(repaymentMetric().textContent).toBe('正式待还¥75.00预估待核对 ¥0.00');
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('已登记部分还款 ¥50.00，本期还剩 ¥75.00'));
  });

  it('keeps original, imported and snapshot amounts separate in the quick confirmation form', async () => {
    const purchase = { ...projectedOnly.transactions[0], amountCents: 10000 };
    const { saved } = await renderDashboard({ ...projectedOnly, transactions: [purchase,
      { ...purchase, id: 'imported', type: 'repayment', transactionDate: '2026-12-18', amountCents: 4000 }] });
    await click('核对账单', focus());
    expect(dialog().querySelector<HTMLInputElement>('[name="balance"]')?.value).toBe('100.00');
    expect(dialog().querySelector<HTMLInputElement>('[name="amount"]')?.value).toBe('60.00');
    expect(dialog().textContent).toContain('已抵扣导入还款 ¥40.00');
    await fill('remaining', '55');
    expect(dialog().querySelector<HTMLButtonElement>('[type="submit"]')!.disabled).toBe(true);
    await fill('balanceAsOf', '2026-12-28');
    await fill('amount', '20');
    expect(dialog().textContent).toContain('登记后剩余待还 ¥35.00');
    await click('确认建档并登记', dialog());
    expect(saved[0].statements).toMatchObject([{ statementBalanceCents: 10000, deductedRepaymentCents: 4000,
      remainingAmountAsOfCents: 5500, balanceAsOf: '2026-12-28' }]);
    expect(repaymentMetric().querySelector('.overview-amount')?.textContent).toBe('¥35.00');
  });

  it('offers import in an empty ledger and avoids an all-clear when a bank source is stale', async () => {
    await renderDashboard(emptyLedger());
    expect(focus().textContent).toContain('导入第一份账单');
    expect(focus().querySelector('a[href="/import"]')).not.toBeNull();
    expect(focus().textContent).not.toContain('无需处理');
    expect(host.textContent).not.toContain('状态正常');
  });

  it('reloads and recalculates after local mail sync and honours its missing-card signal', async () => {
    vi.mocked(probeLocalDisk).mockResolvedValueOnce({ mailSync: true } as Awaited<ReturnType<typeof probeLocalDisk>>);
    const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ staleCards: [card] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, mail: { added: 2 }, status: { staleCards: [] } }) });
    vi.stubGlobal('fetch', fetch);
    vi.spyOn(IndexedDbRepository.prototype, 'reload').mockResolvedValue({ ...emptyLedger(), cards: [card], statements: [bill] });
    const { notify } = await renderDashboard({ ...emptyLedger(), cards: [card], statements: [{ ...bill, dueDate: '2027-01-20' }] });
    expect(focus().textContent).toContain('1 张卡的账单需要更新');
    await click('立即同步新账单');
    expect(fetch).toHaveBeenCalledWith('/api/sync/run', { method: 'POST' });
    expect(focus().textContent).toContain('待还 ¥125.00');
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('新增 2 笔'));
  });

  it('opens fee evidence in place and dismisses a refunded charge from the next decision', async () => {
    const { saved } = await renderDashboard({ ...projectedOnly, transactions: [{ ...projectedOnly.transactions[0], type: 'annual_fee', amountCents: 8800 }] });
    expect(focus().textContent).toContain('大额年费 ¥88.00');
    await click('展开扣费证据', focus());
    expect(focus().querySelector('a[href="/ledger?transaction=purchase"]')).not.toBeNull();
    const status = focus().querySelector('select')!;
    await act(async () => { status.value = 'refunded'; status.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(saved[0].transactions[0].feeStatus).toBe('refunded');
    expect(focus().textContent).not.toContain('大额年费');
  });
});
