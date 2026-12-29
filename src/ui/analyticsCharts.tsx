import { useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import {
  Area, Bar, CartesianGrid, Cell, ComposedChart, Line, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { CATEGORIES, compareSpending, formatCents, type Card, type Category, type SpendingAnalysis } from '../domain';
import { cn } from './components';

export const colors: Record<Category, string> = {
  餐饮: '#ef8461', 出行交通: '#0f9e9a', 购物: '#4861db', 住宿旅行: '#8462d6',
  订阅数码: '#279adc', 医疗教育: '#14a873', 家庭人情: '#d75b90', 其他: '#8493aa',
};
const brand = '#3f56d4';
export const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
export const cardLabel = (card?: Card) => card ? `${card.cardName} · ${card.last4}${card.status === 'archived' ? '（归档）' : ''}` : '未知卡片';

export function Change({ value }: { value: SpendingAnalysis['comparison'] }) {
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

const tick = { fill: '#73819a', fontSize: 11 };
function moneyTick(cents: number) {
  return cents >= 1000000 ? `¥${Number((cents / 1000000).toFixed(1))}万` : `¥${cents / 100}`;
}

export function SpendingChart({ series, stacked, color = brand, onMonth }: {
  series: Point[]; stacked?: boolean; color?: string; onMonth?: (month: string) => void;
}) {
  const daily = series[0].key.length === 10;
  const [width, setWidth] = useState(0);
  const plotWidth = Math.max(140, width - 71);
  const compactMonths = !daily && plotWidth / series.length < 30;
  // A fixed stride avoids Recharts' preserveEnd heuristic dropping a penultimate tick.
  const dayStride = Math.ceil(series.length * 32 / plotWidth);
  const compare = 'previousCents' in series[0];
  const gradientId = compare ? 'spending-trend' : 'category-trend';
  return <ResponsiveContainer width="100%" height="100%" onResize={next => setWidth(Math.round(next))}>
    <ComposedChart data={series} margin={{ top: 10, right: 16, bottom: 0, left: 0 }}
      className={onMonth ? 'cursor-pointer' : ''}
      onClick={state => { if (state?.activeLabel) onMonth?.(String(state.activeLabel)); }}>
      <defs><linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor={color} stopOpacity={0.21} /><stop offset="100%" stopColor={color} stopOpacity={0.01} />
      </linearGradient></defs>
      <CartesianGrid vertical={false} strokeDasharray="4 4" stroke="#e5eaf3" />
      <XAxis dataKey="key" axisLine={false} tickLine={false} tick={compactMonths ? { ...tick, fontSize: 10 } : tick}
        tickMargin={9} interval={daily ? dayStride - 1 : 0}
        tickFormatter={(key: string) => `${Number(key.slice(-2))}${daily ? '日' : compactMonths ? '' : '月'}`} />
      <YAxis width={55} axisLine={false} tickLine={false} tick={tick} tickFormatter={moneyTick} allowDecimals={false} />
      <Tooltip cursor={{ stroke: '#c4ccef', fill: '#eef1fc' }} wrapperStyle={{ zIndex: 5 }}
        content={({ active, payload }) => active && payload?.[0] ? <PointTooltip point={payload[0].payload} /> : null} />
      {stacked ? CATEGORIES.map(name => <Bar key={name} dataKey={`composition.${name}`} stackId="large" fill={colors[name]} maxBarSize={32} animationDuration={350} />)
        : daily ? <Bar dataKey="amountCents" fill={color} radius={[5, 5, 0, 0]} maxBarSize={26} animationDuration={350} />
          : <Area type="monotone" dataKey="amountCents" stroke={color} strokeWidth={3} fill={`url(#${gradientId})`}
            dot={{ r: 3, fill: '#fff', strokeWidth: 2 }} activeDot={{ r: 5 }} animationDuration={400} />}
      {compare && <Line dataKey="previousCents" type="monotone" stroke="#93a4c5" strokeDasharray="5 5" strokeWidth={2}
        dot={false} activeDot={{ r: 4 }} animationDuration={350} />}
    </ComposedChart>
  </ResponsiveContainer>;
}

type CategoryRow = SpendingAnalysis['categories'][number];
export function CategoryDonut({ rows, selected, onSelect }: {
  rows: CategoryRow[]; selected?: Category; onSelect: (key: Category) => void;
}) {
  const [hovered, setHovered] = useState<Category>();
  const focus = hovered ?? selected;
  const center = rows.find(row => row.key === focus) ?? rows[0];
  const slices = rows.filter(row => row.amountCents > 0);
  return <div className="insight-donut">
    {slices.length > 0 && <ResponsiveContainer width="100%" height="100%">
      <PieChart>
        <Pie data={slices} dataKey="amountCents" nameKey="key" innerRadius="70%" outerRadius="96%" startAngle={90} endAngle={-270}
          paddingAngle={2} cornerRadius={5} animationDuration={400} cursor="pointer"
          onMouseEnter={(_, index) => setHovered(slices[index].key)} onMouseLeave={() => setHovered(undefined)}
          onClick={(_, index) => onSelect(slices[index].key)}>
          {slices.map(row => <Cell key={row.key} fill={colors[row.key]} opacity={!focus || focus === row.key ? 1 : 0.52} />)}
        </Pie>
        <Tooltip wrapperStyle={{ zIndex: 5 }} content={({ active, payload }) => {
          const row: CategoryRow | undefined = payload?.[0]?.payload;
          return active && row ? <div className="insight-tooltip">
            <b>{row.key} · {row.count} 笔 · {percent(row.share)}</b>
            <strong>{formatCents(row.amountCents)}</strong>
            <div className="flex items-center justify-between gap-2">较上期 {formatCents(row.changeCents, true)} <Change value={row} /></div>
          </div> : null;
        }} />
      </PieChart>
    </ResponsiveContainer>}
    <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
      {slices.length ? <><span className="text-xs font-bold text-slate-500">{!focus && '占比最高 · '}{center.key}</span>
        <strong className="my-1 text-3xl font-black tracking-tight">{percent(center.share)}</strong>
        <span className="text-sm font-semibold text-slate-600">{formatCents(center.amountCents)}</span></> : '暂无消费'}
    </div>
  </div>;
}

export function Contributions({ rows, cards, onCard }: {
  rows: SpendingAnalysis['cards']; cards?: Card[]; onCard?: (id: string) => void;
}) {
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
