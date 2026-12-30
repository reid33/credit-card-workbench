// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { LedgerData } from '../domain';
import { DEMO_DATA, emptyLedger } from '../storage/demoData';
import { IndexedDbRepository } from '../storage';
import { LedgerContext } from './context';
import { PrivacyContext } from './privacy';
import { DashboardPage } from './DashboardPage';

let host: HTMLDivElement;
let root: Root;

const card = { ...DEMO_DATA.cards[0], billingDay: 15, dueDay: 22 };
const projectedOnly: LedgerData = {
  ...emptyLedger(), cards: [card],
  transactions: [{ id: 'purchase', cardId: card.id, type: 'expense', merchant: '测试商户', category: '购物',
    amountCents: 12345, transactionDate: '2026-12-08', statementPeriod: '2026-12', sourceStatus: 'imported', reviewStatus: 'auto_pass' }],
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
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

function expectDueTotals(amount: string) {
  for (const label of ['本期未还款总数', '当前待还']) {
    const heading = Array.from(host.querySelectorAll('div')).find(el => el.textContent === label);
    expect(heading?.nextElementSibling?.textContent, label).toBe(amount);
  }
}

describe('DashboardPage', () => {
  it('renders the 4-layer private wealth overview and toggles net vs gross spending', async () => {
    await renderDashboard();
    expect(host.textContent).toContain('家庭净资产');
    expect(host.textContent).toContain('今日重点待办');
    expect(host.textContent).toContain('本月净消费');
    expect(host.textContent).toContain('本月显著大额（> ¥1,000）');
    expect(host.textContent).toContain('信用卡省心管家');

    const toggle = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('切毛额'))!;
    await act(async () => toggle.click());
    expect(host.textContent).toContain('本月消费毛额');
  });

  it('masks sensitive amounts when privacy mode is enabled', async () => {
    await renderDashboard(DEMO_DATA, true);
    const masks = host.textContent?.match(/¥ •••••/g) ?? [];
    expect(masks.length).toBeGreaterThanOrEqual(4);
  });

  it('shows a red seven-day overdue badge for a formal statement', async () => {
    await renderDashboard({ ...emptyLedger(), cards: [card], statements: [{
      id: 'bill', cardId: card.id, statementPeriod: '2026-12', dueDate: '2026-12-22',
      statementBalanceCents: 8500, minimumPaymentCents: 850, coverageStatus: 'summary_only',
    }] });
    const badge = Array.from(host.querySelectorAll('article span')).find(el => el.textContent === '已逾期 7 天');
    expect(badge?.classList.contains('bg-rose-600')).toBe(true);
    expectDueTotals('¥85.00');
  });

  it('includes an estimate in both due totals when there are no formal statements', async () => {
    await renderDashboard(projectedOnly);
    const badge = Array.from(host.querySelectorAll('article span')).find(el => el.textContent === '预计已逾期 7 天');
    expect(badge?.classList.contains('bg-rose-600')).toBe(true);
    expectDueTotals('¥123.45');
  });

  it('opens quick repayment from the tile, creates and pays the estimate in one save and refreshes both totals', async () => {
    const { saved, notify } = await renderDashboard(projectedOnly);
    const pay = Array.from(host.querySelectorAll('article button')).find(button => button.textContent === '已还 ✓') as HTMLButtonElement;
    await act(async () => pay.click());
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('确认已还清');
    expect(dialog.textContent).toContain(card.cardName);
    expect(dialog.textContent).toContain('2026-12 账单 · 预估待还 ¥123.45');
    expect(dialog.querySelector<HTMLInputElement>('[name="amount"]')?.value).toBe('123.45');
    expect(dialog.querySelector<HTMLInputElement>('[name="paidDate"]')?.value).toBe('2026-12-29');
    expect(saved).toHaveLength(0);

    await act(async () => dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(saved).toHaveLength(1);
    expect(saved[0].statements).toMatchObject([{ cardId: card.id, statementPeriod: '2026-12', statementBalanceCents: 12345 }]);
    expect(saved[0].repayments).toMatchObject([{ statementId: saved[0].statements[0].id, amountCents: 12345, paidDate: '2026-12-29' }]);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector('article')?.textContent).toContain('已还清 ✓');
    expect(host.querySelector('article button')).toBeNull();
    expectDueTotals('¥0.00');
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('已登记还清'));
  });
});
