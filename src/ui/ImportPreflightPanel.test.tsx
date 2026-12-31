// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { EMPTY_LEDGER, parseImportedRows, rowsToTransactions, runImportPreflight } from '../domain';
import { ImportPreflightPanel, MerchantColumnPicker } from './ImportPreflightPanel';
import { PrivacyContext } from './privacy';

it('displays failed file rows and counts in preflight, even if no row was parsed', () => {
  const report = runImportPreflight(EMPTY_LEDGER, { transactions: [], failures: [
    { source: '明细.csv', batchId: 'file', rowNumber: 12, reason: '无效日历日期' },
  ] }, '2026-03-15');
  const html = renderToStaticMarkup(<ImportPreflightPanel report={report} />);
  expect(html).toContain('明细.csv · 1 行解析失败');
  expect(html).toContain('无效日历日期（1 行）：第 12 行');
});

it('shows a red pause alert for a broken merchant column and a green pass after repair', () => {
  const render = (merchant: string) => {
    const today = '2026-03-15';
    const rows = ['10', '20'].map(金额 => ({ 日期: today, 金额, 商户: merchant }));
    const { settings } = EMPTY_LEDGER;
    const transactions = rowsToTransactions(parseImportedRows(rows, settings), 'card', 'preview', settings);
    const report = runImportPreflight(EMPTY_LEDGER, { transactions }, today);
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(<ImportPreflightPanel report={report} />);
    return container;
  };
  expect(render('').querySelector('[role="alert"] .bg-red-50')?.textContent).toContain('暂停入账');
  const clean = render('示例书店');
  expect(clean.querySelector('[role="alert"]')).toBeNull();
  expect(clean.querySelector('[role="status"].bg-emerald-50')?.textContent).toContain('导入前体检通过 · 2 笔新流水');
});

it('keeps the merchant column selectable without exposing raw samples in privacy mode', () => {
  const render = (hidden: boolean) => renderToStaticMarkup(
    <PrivacyContext.Provider value={hidden}>
      <MerchantColumnPicker rows={[{ 交易对方: '示例咖啡店' }]} column="" onChange={() => {}} />
    </PrivacyContext.Provider>,
  );
  expect(render(false)).toContain('示例咖啡店');
  const hidden = render(true);
  expect(hidden).toContain('交易对方');
  expect(hidden).not.toContain('示例咖啡店');
});
