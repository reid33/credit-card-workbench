import { useState } from 'react';
import { spendingAccounts } from '../domain';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Check, ChevronDown, ScanLine } from 'lucide-react';
import { BENEFICIARY_LABELS, CATEGORIES, isConfirmedExpense, NATURE_LABELS, SPENDING_TIERS, type SpendingAnalysis } from '../domain';
import { usePrivacy } from './privacy';
import { WorkTransfer } from './WorkLedger';
import { Badge, Button, CardSurface, StatusBadge } from './components';
import { cardLabel, colors, Contributions, percent, SpendingChart } from './analyticsCharts';
import { useLedger } from './context';

type Large = SpendingAnalysis['large'];

function LargeList({ large }: { large: Large }) {
  const { formatCents } = usePrivacy();
  const { data, updateData, notify } = useLedger();
  const [expanded, setExpanded] = useState(false);
  const [reviewOnly, setReviewOnly] = useState(false);
  const [saving, setSaving] = useState(false);
  const filtered = reviewOnly && large.unverifiedCount > 0;
  const rows = filtered ? large.transactions.filter(row => !isConfirmedExpense(row)) : large.transactions;

  async function confirm(id: string) {
    setSaving(true);
    try {
      await updateData({ ...data, transactions: data.transactions.map(row =>
        row.id === id && row.reviewStatus === 'pending' ? { ...row, reviewStatus: 'confirmed' } : row,
      ) });
      notify('已确认消费，分析已更新');
    } catch {
      notify('确认失败，请重试', 'error');
    } finally {
      setSaving(false);
    }
  }

  return <div className="mt-5 border-t border-slate-100 pt-5">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div><h3>大额消费清单</h3>
        <p className="insight-caption">按金额降序，待核实和疑似异常仅列示，未计入统计。</p>
      </div>
      {large.unverifiedCount > 0 && <button className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800 transition hover:bg-amber-100"
        aria-pressed={filtered} onClick={() => { setReviewOnly(!filtered); setExpanded(false); }}>
        {filtered ? '查看全部' : `仅看待核实 / 异常 · ${large.unverifiedCount} 笔`}
      </button>}
    </div>
    <ol className="large-list">
      {(expanded ? rows : rows.slice(0, 6)).map(row => <li key={row.id} className={row.significant ? 'significant' : undefined}>
        <div className="min-w-0"><b className="block break-all">{row.merchant}</b>
          <span className="text-xs text-slate-500">{row.transactionDate} · {row.category}</span>
        </div>
        <div className="min-w-0">
          <div className="mb-1 flex flex-wrap gap-1">
            <Badge tone={row.spendingNature === 'occasional' ? 'amber' : row.spendingNature === 'recurring' ? 'purple' : 'green'}>{NATURE_LABELS[row.spendingNature]}</Badge>
            <Badge tone="blue">{BENEFICIARY_LABELS[row.beneficiary]}</Badge>
          </div>
          <span className="break-words text-xs text-slate-600">{cardLabel(spendingAccounts(data).find(card => card.id === row.cardId))}</span>
        </div>
        <div><StatusBadge status={row.reviewStatus} /><p className="mt-1 text-xs font-bold text-brand">{row.significant ? '显著大额' : '关注消费'}</p></div>
        <strong className="text-right text-base">{formatCents(row.amountCents)}
          <span className="block text-xs font-semibold text-slate-500">{row.share === null ? '未计入本期' : `占本期 ${percent(row.share)}`}</span>
        </strong>
        <div className="flex flex-nowrap items-center justify-end gap-1.5 whitespace-nowrap">
          <WorkTransfer row={row} />
          {row.reviewStatus === 'pending' && <Button disabled={saving} variant="soft" onClick={() => void confirm(row.id)}><Check size={14} />确认</Button>}
          <Link to={`/ledger?transaction=${encodeURIComponent(row.id)}`} className="inline-flex items-center gap-1 text-xs font-bold text-brand hover:underline" aria-label={`查看 ${row.merchant} 流水`}>流水<ArrowUpRight size={14} /></Link>
        </div>
      </li>)}
    </ol>
    {rows.length > 6 && <button className="mx-auto mt-3 flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-bold text-brand hover:bg-indigo-50" onClick={() => setExpanded(!expanded)}>
      {expanded ? '收起清单' : `查看全部 ${rows.length} 笔`} <ChevronDown size={15} className={expanded ? 'rotate-180' : ''} />
    </button>}
  </div>;
}

export function LargeExpenses({ large, months, cardId, threshold, onThreshold }: {
  large: Large; months: string[]; cardId?: string; threshold: number; onThreshold: (value: number) => void;
}) {
  const { data } = useLedger();
  const { formatCents } = usePrivacy();
  const advances = data.transactions.filter(row => row.type === 'expense' && row.isWorkAdvance && row.amountCents > threshold
    && months.includes(row.transactionDate.slice(0, 7)) && (!cardId || row.cardId === cardId));
  const daily = large.daily.length > 0;
  const { top } = large;
  return <CardSurface className="insight-panel large-panel">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="flex items-center gap-2"><ScanLine size={21} className="text-brand" />大额消费分布与透视</h2>
      <div className="insight-toggle" role="group" aria-label="大额消费档位">
        <button aria-pressed={threshold === SPENDING_TIERS.significant} onClick={() => onThreshold(SPENDING_TIERS.significant)}>显著大额 &gt; ¥1,000 · {large.significantCount} 笔</button>
        <button aria-pressed={threshold === SPENDING_TIERS.attention} onClick={() => onThreshold(SPENDING_TIERS.attention)}>全部关注 &gt; ¥300 · {large.attentionCount} 笔</button>
      </div>
    </div>
    {top.count > 0 && <p className="mt-3 text-sm font-semibold leading-6 text-indigo-900">
      前 {top.count} 笔已确认大额贡献本期 <strong className="text-lg text-brand">{percent(top.share)}</strong> 的支出，其中【{top.category} · {BENEFICIARY_LABELS[top.beneficiary]}】金额最高。
    </p>}
    <dl className="large-stats">
      <div><dt>大额消费总额</dt><dd>{formatCents(large.amountCents)}</dd></div>
      <div><dt>已确认笔数</dt><dd>{large.count} 笔</dd></div>
      <div><dt>占本期消费</dt><dd>{percent(large.share)}</dd></div>
    </dl>
    {large.transactions.length > 0 && <LargeList large={large} />}
    {advances.length > 0 && <details className="mt-3 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
      <summary className="cursor-pointer font-semibold">已剔除单位垫付 · {advances.length} 笔（按原金额列示，可撤回）</summary>
      {advances.map(row => <div key={row.id} className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span>{row.transactionDate} · {row.merchant} · {formatCents(row.amountCents)}</span><WorkTransfer row={row} />
      </div>)}
    </details>}
    {large.count > 0 ? <div className="large-charts mt-6 border-t border-slate-100 pt-5">
      <div><h3>按类别分布</h3><Contributions rows={large.categories} /></div>
      <div><h3>按卡片分布</h3><Contributions rows={large.cards} cards={spendingAccounts(data)} /></div>
      <div><h3>按{daily ? '日期' : '月份'}分布 <span className="text-xs font-normal text-slate-500">· 分类别堆叠</span></h3>
        <ul aria-label="大额消费分类图例" className="my-3 flex flex-wrap gap-x-3 gap-y-1.5 text-xs font-medium text-slate-600">
          {CATEGORIES.filter(name => large.categories.some(row => row.key === name)).map(name =>
            <li key={name} className="flex items-center gap-1.5"><span className="insight-dot" style={{ background: colors[name] }} />{name}</li>)}
        </ul>
        <div className="h-48"><SpendingChart stacked series={daily ? large.daily : large.months} /></div>
      </div>
    </div> : <p className="insight-caption">本期没有达到此阈值的已确认消费，可切换时间或阈值查看。</p>}
  </CardSurface>;
}
