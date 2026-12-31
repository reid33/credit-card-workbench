import { Link } from 'react-router-dom';
import { ArrowUpRight, HeartPulse, Users, X } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  BENEFICIARY_LABELS, CATEGORIES, NATURE_LABELS, diagnoseSpending, spendingAccounts, type Beneficiary, type SpendingAnalysis,
} from '../domain';
import { cardLabel, Change, chartPalette, DistributionDonut, Meter, percent, tick } from './analyticsCharts';
import { usePrivacy } from './privacy';
import { Badge, CardSurface, cn, TableWrap } from './components';
import { useLedger } from './context';

const natureColors = { essential: chartPalette.pine, recurring: chartPalette.sage, occasional: chartPalette.sand };
const memberColors = {
  self: chartPalette.pine, spouse: chartPalette.sand, child: chartPalette.sage,
  elder: chartPalette.terracotta, family: chartPalette.slate, social: chartPalette.bronze,
};
const tones = { 关注: 'amber', 建议: 'blue', 亮点: 'green' } as const;

export function HealthBadge({ rating }: { rating: string }) {
  return <Badge tone={rating === '待评估' ? 'slate' : rating === '稳健可控' ? 'green' : 'amber'}>{rating}</Badge>;
}

export function DiagnosisPanel({ report }: { report: SpendingAnalysis }) {
  const { rating, summary, advice } = diagnoseSpending(report);
  const { text } = usePrivacy();
  return <CardSurface className="insight-panel">
    <div className="flex flex-wrap items-center gap-2"><HeartPulse className="text-brand" size={21} />
      <h2>智能消费评估与建议</h2><HealthBadge rating={rating} />
    </div>
    <p className="mt-3 text-sm font-semibold leading-6 text-slate-700">{text(summary)}</p>
    <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {advice.map(item => <article key={item.title} className="min-w-0 rounded-xl bg-slate-50 p-4">
        <h3 className="flex flex-wrap items-center gap-2"><Badge tone={tones[item.severity]}>{item.severity}</Badge>{item.title}</h3>
        <p className="mt-2 break-words text-xs leading-5 text-slate-600">{text(item.detail)}</p>
      </article>)}
    </div>
  </CardSurface>;
}

export function NaturePanel({ report }: { report: SpendingAnalysis }) {
  const { formatCents, moneyTick } = usePrivacy();
  const { breakdown, series, baseline, rigidCents, rigidShare, monthlyFixedCents, subscriptions, exceptional } = report.nature;
  const flexible = breakdown.find(row => row.key === 'occasional')!;
  return <CardSurface className="insight-panel">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2>消费性质三维解构</h2>
      <p className="text-xs font-bold text-slate-500">刚性生活底线 = 必需消费 + 长期固定</p>
    </div>
    <div className="mt-4 grid gap-6 lg:grid-cols-2">
      <div className="min-w-0">
        <div className="flex h-4 overflow-hidden rounded-full bg-slate-100" aria-hidden>
          {breakdown.map(row => <span key={row.key} style={{ width: percent(row.share), background: natureColors[row.key] }} />)}
        </div>
        <div className="my-4 grid grid-cols-3 gap-2 text-xs">
          {breakdown.map(row => <div key={row.key} className="space-y-1">
            <span className="flex items-center gap-1"><i className="insight-dot" style={{ background: natureColors[row.key] }} />{NATURE_LABELS[row.key]}</span>
            <b className="block break-all text-base">{percent(row.share)}</b><span className="block break-all text-slate-500">{formatCents(row.amountCents)}</span>
          </div>)}
        </div>
        <div className="space-y-2 rounded-xl bg-indigo-50 p-4 text-sm text-indigo-950">
          <p className="flex flex-wrap justify-between gap-1">刚性生活底线 <b>{formatCents(rigidCents)} · {percent(rigidShare)}</b></p>
          <p className="flex flex-wrap justify-between gap-1">偶然弹性消费 <b>{formatCents(flexible.amountCents)} · {percent(flexible.share)}</b></p>
          <div className="border-t border-indigo-100 pt-3">
            <p className="text-xs font-semibold">日常消费基线 · 剔除 {exceptional.count} 笔偶然大额</p>
            <div className="my-1 flex flex-wrap items-center gap-2"><strong className="break-all text-2xl">{formatCents(baseline.amountCents)}</strong><Change value={baseline} /></div>
            <p className="text-xs">上期同口径 {formatCents(baseline.previousCents)} · 变化 {formatCents(baseline.changeCents, true)}</p>
          </div>
        </div>
      </div>
      <div className="min-w-0">
        <h3>{report.months.length === 1 ? '近 6 个月' : '本期月度'} · 刚性底线与偶然弹性</h3>
        <div className="mt-3 h-60"><ResponsiveContainer width="100%" height="100%">
          <BarChart data={series} margin={{ right: 8, top: 10 }}>
            <CartesianGrid vertical={false} strokeDasharray="4 4" stroke="var(--border-subtle)" />
            <XAxis dataKey="month" tickFormatter={(value: string) => `${Number(value.slice(-2))}月`} tickLine={false} axisLine={false} tick={tick} />
            <YAxis tickFormatter={moneyTick} axisLine={false} tickLine={false} tick={tick} />
            <Tooltip content={({ active, payload }) => {
              const point: typeof series[number] | undefined = payload?.[0]?.payload;
              return active && point ? <div className="insight-tooltip"><b>{point.month}</b>
                <p>刚性底线 {formatCents(point.rigidCents)}</p>
                {breakdown.map(row => <p key={row.key}>{NATURE_LABELS[row.key]} {formatCents(point[row.key])}</p>)}
              </div> : null;
            }} />
            {breakdown.map(row => <Bar key={row.key} dataKey={row.key} stackId="nature" maxBarSize={34} fill={natureColors[row.key]} isAnimationActive={false} />)}
          </BarChart>
        </ResponsiveContainer></div>
      </div>
    </div>
    <div className="mt-5 border-t border-slate-100 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3>长期固定订阅 / 扣款清单</h3><b className="text-sm text-brand">本期月均固定支出 {formatCents(monthlyFixedCents)}</b></div>
      <p className="insight-caption">列出本期有固定支出且近 12 个月内跨月出现的商户；月均按本期全部月份计算。</p>
      {subscriptions.length ? <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {subscriptions.map(item => <div key={item.merchant} className="rounded-xl bg-slate-50 p-3 text-sm">
          <div className="flex flex-wrap justify-between gap-1"><b className="break-all">{item.merchant}</b><b>月均 {formatCents(item.monthlyCents)}</b></div>
          <p className="insight-caption">出现 {item.activeMonths} 个月 · 本期 {formatCents(item.amountCents)}</p>
        </div>)}
      </div> : <p className="insight-caption">未发现符合条件的重复扣款。</p>}
    </div>
  </CardSurface>;
}

export function FamilyPanel({ members, selected, onSelect }: {
  members: SpendingAnalysis['members']; selected?: Beneficiary; onSelect: (key?: Beneficiary) => void;
}) {
  const { data } = useLedger();
  const { formatCents } = usePrivacy();
  const active = members.find(row => row.key === selected);
  const toggle = (key: Beneficiary) => onSelect(key === selected ? undefined : key);
  return <CardSurface className="insight-panel">
    <h2 className="flex items-center gap-2"><Users className="text-brand" size={20} />家庭人物消费看板</h2>
    <p className="insight-caption">点击环形图、排行或交叉表中的人物，查看本期已确认消费明细。</p>
    <div className="category-layout">
      <DistributionDonut rows={members.map(row => ({ ...row, label: BENEFICIARY_LABELS[row.key] }))} selected={selected} palette={memberColors} onSelect={toggle} />
      <div className="min-w-0 space-y-1">
        {members.map(row => <button key={row.key} aria-pressed={selected === row.key} onClick={() => toggle(row.key)}
          className={cn('block w-full rounded-lg p-2 text-left text-sm hover:bg-slate-50', selected === row.key && 'bg-indigo-50')}>
          <span className="mb-2 flex flex-wrap items-center gap-2"><i className="insight-dot" style={{ background: memberColors[row.key] }} />
            <b>{BENEFICIARY_LABELS[row.key]}</b><span className="text-xs text-slate-500">{row.count} 笔</span>
            <b className="ml-auto">{formatCents(row.amountCents)}</b><span className="text-xs text-slate-500">{percent(row.share)}</span></span>
          <Meter share={row.share} color={memberColors[row.key]} />
        </button>)}
      </div>
    </div>
    {active && <div className="category-detail">
      <div className="mb-2 flex flex-wrap justify-between gap-2"><h3>{BENEFICIARY_LABELS[active.key]} · {active.count} 笔 · {formatCents(active.amountCents)}</h3>
        <button className="flex items-center gap-1 text-xs font-bold text-brand" onClick={() => onSelect()}>收起 <X size={14} /></button></div>
      {!active.count && <p className="insight-caption">本期暂无该成员的消费</p>}
      <div className="max-h-72 divide-y divide-indigo-100 overflow-auto" key={active.key}>
        {active.transactions.map(row => <Link key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm hover:text-brand" to={`/ledger?transaction=${encodeURIComponent(row.id)}`}>
          <div className="min-w-0"><b className="break-all">{row.merchant}</b><p className="insight-caption">{row.transactionDate} · {row.category} · {NATURE_LABELS[row.spendingNature]} · {cardLabel(spendingAccounts(data).find(card => card.id === row.cardId))}</p></div>
          <b className="flex items-center gap-1">{formatCents(row.amountCents)}<ArrowUpRight size={15} /></b>
        </Link>)}
      </div>
    </div>}
    <h3 className="mb-2 mt-5">成员 × 类别</h3>
    <TableWrap><table className="w-full whitespace-nowrap text-right text-xs">
      <thead className="bg-slate-50 text-slate-500"><tr><th className="p-2 text-left">成员</th>{CATEGORIES.map(key => <th className="p-2" key={key}>{key}</th>)}</tr></thead>
      <tbody className="divide-y divide-slate-100">{members.map(row => <tr key={row.key} className={cn(selected === row.key && 'bg-indigo-50')}>
        <th className="sticky left-0 bg-white text-left"><button className="p-2 text-brand" onClick={() => toggle(row.key)}>{BENEFICIARY_LABELS[row.key]}</button></th>
        {row.categories.map(col => <td key={col.key} className={cn('p-2', col.share >= 0.5 && 'font-bold text-brand')}>{col.count ? formatCents(col.amountCents) : '—'}</td>)}
      </tr>)}</tbody>
    </table></TableWrap>
  </CardSurface>;
}
