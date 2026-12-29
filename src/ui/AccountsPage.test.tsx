// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { accountBalance, auditLedger, parseImportedRows, type RawImportedRow } from '../domain';
import { IndexedDbRepository } from '../storage';
import { DEMO_DATA } from '../storage/demoData';
import { AccountsPage } from './AccountsPage';
import { AuditPage } from './AuditPage';
import { standardCsv } from './CollectionGuide';
import { LedgerContext } from './context';

vi.mock('recharts', async original => ({ ...await original<typeof import('recharts')>(), ResponsiveContainer: () => null }));

it('follows an audit finding, reconciles independently, blocks an incomplete preview, posts and undoes one batch', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const repository = new IndexedDbRepository('demo');
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  const save = vi.spyOn(repository, 'save');
  function Harness() {
    const [data, setData] = useState(DEMO_DATA);
    return <MemoryRouter initialEntries={['/audit']}><LedgerContext.Provider value={{ data, mode: 'demo', repository, notify: vi.fn(),
      updateData: async next => { await repository.save(next); setData(await repository.load()); },
    }}>
      <Link to="/accounts">账户页</Link><Link to="/audit">稽核页</Link>
      <Routes><Route path="/audit" element={<AuditPage />} /><Route path="/accounts" element={<AccountsPage />} /></Routes>
    </LedgerContext.Provider></MemoryRouter>;
  }
  const button = (text: string) => {
    const found = Array.from(el.querySelectorAll<HTMLElement>('button,a')).find(item => item.textContent?.includes(text));
    expect(found, text).toBeDefined();
    return found!;
  };
  const click = async (text: string) => act(async () => button(text).click());
  try {
    await act(async () => root.render(<Harness />));
    await click('晨光备用卡');
    expect(el.textContent).toContain('晨光备用卡 · 收支与互转明细');
    el.querySelector<HTMLInputElement>('[name="amount"]')!.value = '4800';
    await click('保存');
    const reconciled = await repository.load();
    expect(accountBalance(reconciled, 'bank-dawn')).toBe(480000);
    expect(auditLedger(reconciled, '2026-12-29').errors).toBe(0);
    await click('稽核页');
    await click('重新全面稽核');
    expect(el.textContent).toContain('第 2 次检查');
    expect(el.textContent).not.toContain('晨光备用卡');
    await click('账户页');
    await click('口语记账');
    await click('填入示例');
    const commit = '确认整批入账';
    expect(button(commit).hasAttribute('disabled')).toBe(true);
    expect(el.textContent).toContain('缺少资金账户');
    const account = el.querySelector('[role="alert"]')!.closest('section')!.querySelectorAll('select')[1];
    await act(async () => { account.value = 'bank-dawn'; account.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(button(commit).hasAttribute('disabled')).toBe(false);
    await click(commit);
    expect(save).toHaveBeenCalledTimes(2);
    expect(accountBalance(await repository.load(), 'bank-dawn')).toBe(448000);
    await click('整批撤销');
    expect(save).toHaveBeenCalledTimes(3);
    expect((await repository.load()).postings).toEqual(reconciled.postings);
  } finally {
    await act(async () => root.unmount());
    el.remove(); vi.unstubAllGlobals();
  }
});

it('round-trips the downloadable UTF-8 CSV template through the local spreadsheet reader', () => {
  const file = new TextEncoder().encode(standardCsv);
  const workbook = XLSX.read(file, { type: 'array', raw: true });
  const rows = XLSX.utils.sheet_to_json<RawImportedRow>(workbook.Sheets[workbook.SheetNames[0]], { defval: '' });
  expect(parseImportedRows(rows, DEMO_DATA.settings)).toMatchObject([{ transactionDate: '2026-12-01', statementPeriod: '2026-12',
    merchant: '虚构晨星咖啡', amountCents: 2850, category: '餐饮', type: 'expense' }]);
});
