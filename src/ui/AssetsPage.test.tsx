// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { emptyLedger } from '../storage/demoData';
import { IndexedDbRepository } from '../storage';
import { AssetsPage } from './AssetsPage';
import { LedgerContext } from './context';

it('adds, revalues, edits, filters and removes a holding, keeping cost and the monthly snapshot in sync', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom has no layout, so supply the chart containers with a fixed viewport.
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('recharts-responsive-container') ? new DOMRect(0, 0, 480, 260) : new DOMRect();
  });
  const repository = new IndexedDbRepository('personal');
  const rootElement = document.createElement('div');
  document.body.appendChild(rootElement);
  const root = createRoot(rootElement);
  function Harness() {
    const [data, setData] = useState(emptyLedger);
    return <MemoryRouter><LedgerContext.Provider value={{ data, mode: 'personal', repository, notify: vi.fn(),
      updateData: async next => { await repository.save(next); setData(await repository.load()); },
    }}><AssetsPage /></LedgerContext.Provider></MemoryRouter>;
  }
  const click = async (name: string) => {
    const button = Array.from(rootElement.querySelectorAll('button')).find(item => item.textContent === name);
    expect(button, name).toBeDefined();
    await act(async () => button!.click());
  };
  const fill = (name: string, value: string) => {
    rootElement.querySelector<HTMLInputElement>(`[name="${name}"]`)!.value = value;
  };
  const select = async (label: string, value: string) => {
    const field = rootElement.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!;
    await act(async () => {
      field.value = value;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };
  try {
    await act(async () => root.render(<Harness />));
    await click('新增持仓');
    fill('name', '模拟应急存款');
    fill('platform', '云帆');
    fill('cost', '1500.30');
    fill('value', '-1');
    await click('保存');
    expect(rootElement.querySelector('[role="alert"]')?.textContent).toContain('非负');
    expect((await repository.load()).assets).toHaveLength(0);
    fill('value', '1500.30');
    await click('保存');
    await click('更新市值');
    fill('value', '1530.32');
    await click('保存');
    const saved = await repository.load();
    expect(saved.assets?.[0]).toMatchObject({ marketValueCents: 153032, costCents: 150030 });
    expect(saved.assets?.[0]).not.toHaveProperty('profitCents');
    expect(saved.netWorthSnapshots).toMatchObject([{ netWorthCents: 153032 }]);
    expect(rootElement.textContent).toContain('+¥30.02');
    await click('风险');
    expect(rootElement.querySelector('.recharts-pie')).not.toBeNull();
    await click('流动性');
    expect(rootElement.textContent).toContain('锁定 / 低流动');
    await click('编辑');
    fill('platform', '星海');
    await click('保存');
    expect(rootElement.textContent).toContain('星海');
    await select('筛选类别', 'wealth');
    expect(rootElement.textContent).toContain('没有匹配的持仓');
    await select('筛选类别', 'cash');
    await click('删除');
    await click('确认删除');
    expect(await repository.load()).toMatchObject({ assets: [], netWorthSnapshots: [{ netWorthCents: 0 }] });
  } finally {
    await act(async () => root.unmount());
    rootElement.remove();
    bounds.mockRestore();
    vi.unstubAllGlobals();
  }
});
