// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { analyzeSpending, EMPTY_LEDGER, type Transaction } from '../domain';
import { chartPalette, SpendingPlot } from './analyticsCharts';
import { Badge } from './components';

it('keeps legacy blues and purples out of the chart palette', () => {
  const legacy = new Set(['#3655d8', '#2157a5', '#405cda', '#4861db']);
  expect(Object.values(chartPalette).filter(color => legacy.has(color.toLowerCase()))).toEqual([]);
});

it('renders distinct color classes for green, blue and purple badges', () => {
  const tones = ['green', 'blue', 'purple'] as const;
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(<>{tones.map(tone => <Badge key={tone} tone={tone}>{tone}</Badge>)}</>);
  const styles = Array.from(container.children, badge =>
    Array.from(badge.classList).filter(name => /^(bg|text)-/.test(name)).sort().join(' '));
  expect(new Set(styles).size).toBe(tones.length);
});

it('draws the ¥1,288 bar above the ¥950 comparator on the same linear yuan tick scale', () => {
  const expense = (transactionDate: string, amountCents: number): Transaction => ({
    id: transactionDate, transactionDate, amountCents, cardId: 'card', statementPeriod: '2026-12',
    category: '购物', type: 'expense', merchant: '模拟商户', sourceStatus: 'imported', reviewStatus: 'confirmed',
  });
  const transactions = [expense('2026-12-04', 128800), expense('2026-11-04', 95000), expense('2026-11-11', 380000)];
  const { series } = analyzeSpending({ ...EMPTY_LEDGER, transactions }, { month: '2026-12', view: 'month', basis: 'gross' });
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(<SpendingPlot series={series} width={800} height={300} />);
  const ticks = Array.from(container.querySelectorAll('.recharts-yAxis text'));
  const zero = Number(ticks[0].getAttribute('y'));
  const top = ticks[ticks.length - 1];
  const maxYuan = Number(top.textContent!.slice(1));
  expect(maxYuan).toBeGreaterThanOrEqual(3800);
  const pixelsPerYuan = (zero - Number(top.getAttribute('y'))) / maxYuan;
  expect(pixelsPerYuan).toBeGreaterThan(0);
  const bar = container.querySelector('.recharts-bar-rectangle path')!;
  const line = container.querySelector('.recharts-line-curve')!.getAttribute('d')!;
  const priorY = line.split(/[ML]/).slice(1).map(point => Number(point.split(',')[1]));
  expect(Number(bar.getAttribute('y'))).toBeCloseTo(zero - 1288 * pixelsPerYuan, 2);
  expect(priorY[3]).toBeCloseTo(zero - 950 * pixelsPerYuan, 2);
  expect(priorY[10]).toBeCloseTo(zero - 3800 * pixelsPerYuan, 2);
  expect(priorY).toHaveLength(30);
});
