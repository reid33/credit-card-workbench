// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { DEMO_DATA } from '../storage/demoData';
import { IndexedDbRepository } from '../storage';
import { LedgerContext } from './context';
import { PrivacyContext } from './privacy';
import { DashboardPage } from './DashboardPage';

let host: HTMLDivElement;
let root: Root;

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

async function renderDashboard(hidden = false) {
  const repository = new IndexedDbRepository('demo');
  await act(async () => {
    root.render(
      <PrivacyContext.Provider value={hidden}>
        <MemoryRouter>
          <LedgerContext.Provider
            value={{
              data: DEMO_DATA,
              mode: 'demo',
              repository,
              updateData: async () => {},
              notify: () => {},
            }}
          >
            <DashboardPage />
          </LedgerContext.Provider>
        </MemoryRouter>
      </PrivacyContext.Provider>,
    );
  });
}

describe('DashboardPage', () => {
  it('renders the 4-layer private wealth overview and toggles net vs gross spending', async () => {
    await renderDashboard(false);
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
    await renderDashboard(true);
    const masks = host.textContent?.match(/¥ •••••/g) ?? [];
    expect(masks.length).toBeGreaterThanOrEqual(4);
  });
});
