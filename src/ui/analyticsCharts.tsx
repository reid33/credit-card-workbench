import { useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import {
  Area, Bar, CartesianGrid, Cell, ComposedChart, Line, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { CATEGORIES, compareSpending, type Card, type Category, type SpendingAnalysis } from '../domain';
import { usePrivacy } from './privacy';
import { cn } from './components';

export const chartPalette = {
  pine: '#0F5C4D', slate: '#3B6E7C', sage: '#4E8A78', sand: '#C28B37',
  terracotta: '#C66A4B', smoke: '#5B7387', moss: '#73936E', bronze: '#9B7E5E',
} as const;
export const colors: Record<Category, string> = {
  餐饮: chartPalette.sand, 出行交通: chartPalette.sage, 购物: chartPalette.pine, 住宿旅行: chartPalette.terracotta,
  订阅数码: chartPalette.slate, 医疗教育: chartPalette.moss, 家庭人情: chartPalette.bronze, 其他: chartPalette.smoke,
};
const brand = chartPalette.pine;
export const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
type Instrument = Pick<Card, 'id' | 'cardName' | 'last4' | 'status' | 'themeColor'>;
export const cardLabel = (card?: Instrument) => card ? `${card.cardName} · ${card.last4}${card.status === 'archived' ? '（归档）' : ''}` : '未知卡片';

export function Change({ value }: { value: SpendingAnalysis['comparison'] }) {
  const { formatCents } = usePrivacy();
  const { changeRate, changeCents } = value;
  const Icon = changeCents > 0 ? ArrowUpRight : changeCents < 0 ? ArrowDownRight : Minus;
  return <span className={cn('change-badge', changeCents > 0 ? 'increase' : changeCents < 0 ? 'decrease' : '')}
    title={`上期 ${formatCents(value.previousCents)}，变化 ${formatCents(changeCents, true)}`}>
    <Icon size={13} aria-hidden />
    <span className="sr-only">{changeCents > 0 ? '增加' : changeCents < 0 ? '减少' : ''}</span>
    {changeRate === null ? changeCents ? '新增' : '无基数' : percent(Math.abs(changeRate))}
  </span>;
}

export function Meter({ share, color = brand }: { share: number; color?: string }) {
  return <span className="insight-meter" aria-hidden><span style={{ width: `${share * 100}%`, backgroundColor: color }} /></span>;
}

type Point = SpendingAnalysis['large']['months'][number] & { previousKey?: string; previousCents?: number | null };

function PointTooltip({ point }: { point: Point }) {
  const { formatCents } = usePrivacy();
  const { key, count, amountCents, share, previousCents, previousKey, composition } = point;
  const delta = previousCents == null ? undefined : compareSpending(amountCents, previousCents);
  return <div className="insight-tooltip">
    <div className="flex items-center justify-between gap-4"><b>{key}</b><span>{count} 笔 · 占 {percent(share)}</span></div>
    <strong>{formatCents(amountCents)}</strong>
    {CATEGORIES.filter(name => composition[name]).map(name => <div key={name} className="flex items-center gap-2">
      <span className="insight-dot" style={{ background: colors[name] }} />{name}
      <b className="ml-auto">{formatCents(composition[name])}</b>
    </div>)}
    {delta && <div className="mt-2 border-t border-slate-100 pt-2">
      <p>{previousKey} · {formatCents(delta.previousCents)}</p>
      <div className="mt-1 flex items-center justify-between gap-2"><b>{formatCents(delta.changeCents, true)}</b><Change value={delta} /></div>
    </div>}
  </div>;
}

export const tick = { fill: 'var(--text-secondary)', fontSize: 11 };

interface PlotProps {
  series: Point[]; stacked?: boolean; color?: string; onMonth?: (month: string) => void;
}

export function SpendingChart(props: PlotProps) {
  return <ResponsiveContainer width="100%" height="100%"><SpendingPlot {...props} /></ResponsiveContainer>;
}

// ResponsiveContainer injects the measured dimensions. Use the same linear
// scale for both series; only axis/tooltip labels convert fen to yuan.
export function SpendingPlot({ series, stacked, color = brand, onMonth, width = 0, height }: PlotProps & { width?: number; height?: number }) {
  const { moneyTick } = usePrivacy();
  const daily = series[0].key.length === 10;
  const plotWidth = Math.max(140, width - 71);
  const compactMonths = !daily && plotWidth / series.length < 30;
  // A fixed stride avoids Recharts' preserveEnd heuristic dropping a penultimate tick.
  const dayStride = Math.ceil(series.length * 32 / plotWidth);
  const compare = 'previousCents' in series[0];
  const gradientId = compare ? 'spending-trend' : 'category-trend';
  const peak = series.reduce((max, point) => Math.max(max, point.amountCents, point.previousCents ?? 0), 1);
  const unit = Math.max(1, 10 ** Math.floor(Math.log10(peak / 4)));
  const step = Math.ceil(peak / (4 * unit)) * unit;
  return <ComposedChart width={width} height={height} data={series} margin={{ top: 10, right: 16, bottom: 0, left: 0 }}
      className={onMonth ? 'cursor-pointer' : ''}
      onClick={state => { if (state?.activeLabel) onMonth?.(String(state.activeLabel)); }}>
      <defs><linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor={color} stopOpacity={0.21} /><stop offset="100%" stopColor={color} stopOpacity={0.01} />
      </linearGradient></defs>
      <CartesianGrid vertical={false} strokeDasharray="4 4" stroke="var(--border-subtle)" />
      <XAxis dataKey="key" axisLine={false} tickLine={false} tick={compactMonths ? { ...tick, fontSize: 10 } : tick}
        tickMargin={9} interval={daily ? dayStride - 1 : 0}
        tickFormatter={(key: string) => `${Number(key.slice(-2))}${daily ? '日' : compactMonths ? '' : '月'}`} />
      <YAxis yAxisId={0} type="number" scale="linear" domain={[0, 4 * step]} ticks={[0, step, 2 * step, 3 * step, 4 * step]}
        width={55} axisLine={false} tickLine={false} tick={tick} tickFormatter={moneyTick} allowDecimals={false} />
      <Tooltip cursor={{ stroke: 'var(--chart-neutral)', fill: 'var(--bg-fog-active)' }} wrapperStyle={{ zIndex: 5 }}
        content={({ active, payload }) => active && payload?.[0] ? <PointTooltip point={payload[0].payload} /> : null} />
      {stacked ? CATEGORIES.map(name => <Bar key={name} dataKey={`composition.${name}`} stackId="large" fill={colors[name]} maxBarSize={32} animationDuration={350} />)
        : daily ? <Bar yAxisId={0} dataKey="amountCents" fill={color} radius={[5, 5, 0, 0]} maxBarSize={26} isAnimationActive={false} />
          : <Area type="monotone" dataKey="amountCents" stroke={color} strokeWidth={3} fill={`url(#${gradientId})`}
            dot={{ r: 3, fill: '#fff', strokeWidth: 2 }} activeDot={{ r: 5 }} animationDuration={400} />}
      {compare && <Line yAxisId={0} dataKey="previousCents" type={daily ? 'linear' : 'monotone'} stroke="var(--text-muted)" strokeDasharray="5 5" strokeWidth={2}
        dot={false} activeDot={{ r: 4 }} isAnimationActive={!daily} animationDuration={350} />}
    </ComposedChart>;
}

type Slice<K> = { key: K; amountCents: number; share: number; label?: string; count?: number; previousCents?: number };
export function DistributionDonut<K extends string>({ rows, selected, onSelect, palette }: {
  rows: Slice<K>[]; selected?: K; onSelect?: (key: K) => void; palette: Record<K, string>;
}) {
  const { formatCents } = usePrivacy();
  const [hovered, setHovered] = useState<K>();
  const focus = hovered ?? selected;
  const center = rows.find(row => row.key === focus) ?? rows.reduce((a, b) => a.amountCents >= b.amountCents ? a : b);
  const slices = rows.filter(row => row.amountCents > 0);
  return <div className="insight-donut">
    {slices.length > 0 && <ResponsiveContainer width="100%" height="100%">
      <PieChart>
        <Pie data={slices} dataKey="amountCents" nameKey="key" innerRadius="70%" outerRadius="96%" startAngle={90} endAngle={-270}
          paddingAngle={2} cornerRadius={5} isAnimationActive={false} cursor={onSelect ? 'pointer' : 'default'}
          onMouseEnter={(_, index) => setHovered(slices[index].key)} onMouseLeave={() => setHovered(undefined)}
          onClick={(_, index) => onSelect?.(slices[index].key)}>
          {slices.map(row => <Cell key={row.key} fill={palette[row.key]} opacity={!focus || focus === row.key ? 1 : 0.52} />)}
        </Pie>
        <Tooltip wrapperStyle={{ zIndex: 5 }} content={({ active, payload }) => {
          const row: Slice<K> | undefined = payload?.[0]?.payload;
          return active && row ? <div className="insight-tooltip">
            <b>{row.label ?? row.key} · {row.count !== undefined && `${row.count} 笔 · `}{percent(row.share)}</b>
            <strong>{formatCents(row.amountCents)}</strong>
            {row.previousCents !== undefined && <div className="flex items-center justify-between gap-2">较上期 {formatCents(row.amountCents - row.previousCents, true)} <Change value={compareSpending(row.amountCents, row.previousCents)} /></div>}
          </div> : null;
        }} />
      </PieChart>
    </ResponsiveContainer>}
    <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
      {slices.length ? <><span className="text-xs font-bold text-slate-500">{!focus && '占比最高 · '}{center.label ?? center.key}</span>
        <strong className="my-1 text-3xl font-black tracking-tight">{percent(center.share)}</strong>
        <span className="text-sm font-semibold text-slate-600">{formatCents(center.amountCents)}</span></> : '暂无数据'}
    </div>
  </div>;
}

export function Contributions({ rows, cards, onCard }: {
  rows: SpendingAnalysis['cards']; cards?: Instrument[]; onCard?: (id: string) => void;
}) {
  const { formatCents } = usePrivacy();
  if (!rows.length) return <p className="py-8 text-center text-sm text-slate-500">本期暂无已确认消费</p>;
  return <div className="contributions">{rows.map(row => {
    const card = cards?.find(item => item.id === row.key);
    const color = cards ? card?.themeColor : colors[row.key as Category];
    const content = <>
      <span className="flex items-center gap-2">
        <span className="insight-dot" style={{ background: color }} />
        <b className="truncate">{cards ? cardLabel(card) : row.key}</b>
        <span className="shrink-0 text-xs text-slate-500">{row.count} 笔</span>
        <b className="ml-auto">{formatCents(row.amountCents)}</b>
      </span>
      <span className="mt-1 flex items-center gap-3"><Meter share={row.share} color={color} /><span className="text-xs font-semibold text-slate-500">{percent(row.share)}</span></span>
    </>;
    return onCard ? <button key={row.key} onClick={() => onCard(row.key)} className="w-full rounded-lg text-left transition hover:bg-slate-50" title="切换卡片筛选">{content}</button>
      : <div key={row.key}>{content}</div>;
  })}</div>;
}
