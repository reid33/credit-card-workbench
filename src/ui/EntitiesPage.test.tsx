// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { DEMO_DATA } from '../storage/demoData';
import { IndexedDbRepository } from '../storage';
import { summarizeWorkLedger } from '../domain';
import { LedgerContext } from './context';
import { AnalyticsPage } from './AnalyticsPage';
import { EntitiesPage } from './EntitiesPage';

// This test exercises navigation and forms. SVG geometry is covered separately.
vi.mock('recharts', async importOriginal => ({ ...await importOriginal<typeof import('recharts')>(), ResponsiveContainer: () => null }));

it('transfers a large purchase, settles and withdraws it, then filters the subject ledger by month', async () => {
  const repository = new IndexedDbRepository('demo');
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
  function Harness() {
    const [data, setData] = useState(DEMO_DATA);
    return <MemoryRouter initialEntries={['/analytics?month=2026-12']}><LedgerContext.Provider value={{ data, mode: 'demo', repository, notify: vi.fn(),
      updateData: async next => { await repository.save(next); setData(await repository.load()); },
    }}>
      <Link to="/entities?tab=work">打开专项</Link>
      <Routes><Route path="/analytics" element={<AnalyticsPage />} /><Route path="/entities" element={<EntitiesPage />} /></Routes>
    </LedgerContext.Provider></MemoryRouter>;
  }
  const click = async (text: string, parent: Element = element) => {
    const button = Array.from(parent.querySelectorAll<HTMLElement>('a,button')).find(node => node.textContent?.includes(text));
    expect(button, text).toBeDefined();
    await act(async () => button!.click());
  };
  const select = async (label: string, value: string) => {
    const input = element.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!;
    await act(async () => { input.value = value; input.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  try {
    await act(async () => root.render(<Harness />));
    expect(element.querySelector('.insight-card-filter .lucide-chevron-down')).toBeNull();
    expect(element.querySelector('#large-spending [aria-pressed=true]')?.textContent).toContain('显著大额');
    await click('全部关注');
    expect(element.querySelector('.large-list li:not(.significant)')).not.toBeNull();
    const purchase = element.querySelector('.large-list a[href*="tx-03"]')!.closest('li')!;
    await click('划入单位', purchase);
    expect(element.querySelector('.large-list a[href*="tx-03"]')).toBeNull();
    await click('打开专项');
    await select('星光超市 报销状态', 'submitted');
    await click('报销入账');
    const form = element.querySelector('form')!;
    const link = form.querySelector('select')!;
    await act(async () => { link.value = 'card:tx-03'; link.dispatchEvent(new Event('change', { bubbles: true })); });
    await click('记一笔', form);
    expect(summarizeWorkLedger(await repository.load()).reimbursedCents).toBe(138000 + 128800);
    const advance = element.querySelector('[aria-label="星光超市 报销状态"]')!.parentElement!;
    await click('撤回', advance);
    expect(summarizeWorkLedger(await repository.load())).toEqual(summarizeWorkLedger(DEMO_DATA));
    await click('人物与实物');
    expect(element.querySelector('#entity-detail h2')?.textContent).toContain('我的爱车');
    element.querySelector<HTMLElement>('#entity-detail')!.scrollIntoView = vi.fn();
    await click('应酬人情');
    await select('筛选明细月份', '2026-12');
    expect(element.querySelectorAll('#entity-detail a')).toHaveLength(1);
    expect(element.querySelector('#entity-detail a')?.textContent).toContain('聚会餐厅');
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.unstubAllGlobals();
  }
});
