import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowUpRight, Car, ChevronDown, CreditCard, RefreshCw, Sparkles, Users } from 'lucide-react';
import {
  analyzeEntities, cardAnnualFeeHeadline, familyCashFlow, getToday, periodMonths, SPENDING_TIERS, sumCents,
  type FinancialFacts, type TodayItem,
} from '../domain';
import { probeLocalDisk } from '../storage';
import { AnimatedMoney } from './AnimatedMoney';
import { CardSurface, cn } from './components';
import { useLedger } from './context';
import { FeeEvidence } from './FeeFindings';
import { usePrivacy } from './privacy';
import { CardSnapshot, QuickRepayment } from './QuickRepayment';
import { TaskCenter } from './TaskCenter';

type SyncStatus = {
  enabled: boolean;
  intervalHours: number;
  lastMailSyncAt: string | null;
  lastMailAdded: number;
  staleCards: Array<{ bankName: string; cardName: string; last4: string; latestDate: string }>;
};

function useMailSync() {
  const { data, repository, notify, onRestored, updateData } = useLedger();
  const [status, setStatus] = useState<SyncStatus>();
  const [syncing, setSyncing] = useState(false);
  useEffect(() => {
    let alive = true;
    void probeLocalDisk().then(async health => {
      if (!health?.mailSync || !alive) return;
      try {
        const res = await fetch('/api/sync/status', { cache: 'no-store' });
        if (!res.ok) return;
        const result: SyncStatus = await res.json();
        if (alive) setStatus(result);
      } catch { /* The local service is optional. */ }
    });
    return () => { alive = false; };
  }, [data.transactions.length]);

  async function syncNow() {
    setSyncing(true);
    try {
      const res = await fetch('/api/sync/run', { method: 'POST' });
      const json = (await res.json()) as { ok?: boolean; mail?: { added?: number }; inbox?: { added?: number }; status?: SyncStatus; error?: string };
      if (!res.ok || !json.ok) throw new Error(json.error || '同步失败');
      if (json.status) setStatus(json.status);
      const added = (json.mail?.added ?? 0) + (json.inbox?.added ?? 0);
      const fresh = await repository.reload();
      if (onRestored) onRestored(fresh);
      else await updateData(fresh);
      notify(added > 0 ? `自动同步完成：新增 ${added} 笔真实账单流水` : '自动同步完成：当前已是最新账单');
    } catch (err) {
      notify(err instanceof Error ? err.message : '同步失败', 'error');
    } finally { setSyncing(false); }
  }
  return { status, syncing, syncNow };
}

function DecisionRow({ item, facts, onPaid, primary = false }: {
  item: TodayItem; facts: FinancialFacts; onPaid: (id: string) => void; primary?: boolean;
}) {
  const { text } = usePrivacy();
  const [expanded, setExpanded] = useState(false);
  const bill = item.kind === 'formal' || item.kind === 'projected';
  const fee = item.kind === 'interest' || item.kind === 'annual_fee';
  const label = bill ? '查看依据' : item.kind === 'waiver' ? '更新刷免进度' : item.kind === 'stable' ? '查看账单'
    : item.kind === 'reconcile' ? '核对差额' : item.kind === 'confirm' ? '核实还款' : item.kind === 'empty' ? '去导入'
    : item.kind === 'coverage' ? '更新账单' : '去处理';
  const actionClass = cn('inline-flex items-center justify-center gap-1 rounded-xl px-3 py-2 text-sm font-bold',
    bill ? 'text-blue-100 hover:bg-white/10' : 'bg-white text-brand hover:bg-blue-50');
  return <div>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1 basis-72">
        <h2 className={cn('break-words font-extrabold leading-snug tabular-nums', primary ? 'text-xl sm:text-2xl' : 'text-base')}>{text(item.title)}</h2>
        <p className="mt-1.5 text-sm leading-6 text-slate-300">{text(item.reason)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {bill && <div className="text-ink"><QuickRepayment card={item.card} bill={item.bill} onPaid={onPaid} /></div>}
        {fee ? <button type="button" className={actionClass} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起证据' : '展开扣费证据'}<ChevronDown size={15} className={cn(expanded && 'rotate-180')} />
        </button> : <Link className={actionClass} to={item.targetRoute}>{label}<ArrowUpRight size={15} /></Link>}
      </div>
    </div>
    {fee && expanded && <div className="mt-3">
      {item.kind === 'interest' && <p className="mb-2 text-sm text-orange-100">
        {facts.fees.recurringInterestRisks.find(risk => risk.cardId === item.cardId)?.suggestion}
      </p>}
      <FeeEvidence rows={facts.feeRows.filter(row => item.transactionIds.includes(row.id))} />
    </div>}
  </div>;
}

function TodayFocus({ brief, staleSources, onPaid }: {
  brief: ReturnType<typeof getToday>; staleSources: number; onPaid: (id: string) => void;
}) {
  const { formatCents } = usePrivacy();
  const [expanded, setExpanded] = useState(false);
  const { secondary, overdue, projectedOverdue, facts, coverage, asOf } = brief;
  const primary: TodayItem = staleSources && coverage.stable ? {
    kind: 'coverage', id: 'sync', title: `${staleSources} 张卡的账单需要更新`, reason: '后台同步提示账单缺口，请先核对最新一期。', targetRoute: '/import',
  } : brief.primary;
  const multiple = overdue.statementCount > 1;
  return <section aria-label="今日重点决策" className="rounded-2xl bg-gradient-to-br from-[#101D2E] to-[#1b385b] px-5 py-5 text-white shadow-sm sm:px-7 sm:py-6">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs">
      <h1 className="flex items-center gap-2 font-extrabold tracking-widest text-[#E8CC95]"><Sparkles size={16} />今日重点决策</h1>
      {'priority' in primary && <span className="font-bold">{primary.priority}</span>}
      <div className="flex flex-wrap items-center gap-2 text-slate-300">
        <span>截至 {asOf}{coverage.latestDate && ` · 最新记录 ${coverage.latestDate}`}</span>
        {primary.kind !== 'coverage' && (coverage.stale || coverage.incomplete || !!staleSources) &&
          <Link className="font-bold text-amber-200 hover:underline" to="/import">{coverage.stale ? '数据已过期' : '账单覆盖不完整'} · 更新 →</Link>}
      </div>
    </div>
    {multiple && <p className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-bold text-rose-100">
      <span className="rounded-lg bg-rose-600 px-2 py-1 text-white">{overdue.cardCount} 张卡 · {overdue.statementCount} 期正式账单逾期</span>
      <span>合计 {formatCents(overdue.totalCents)} · 最早到期 {overdue.earliestDueDate}</span>
    </p>}
    {!multiple && projectedOverdue.cardCount > 1 && <p className="mb-3 text-sm font-bold leading-6 text-amber-200">
      {projectedOverdue.cardCount} 张卡预估账单预计已逾期 · 预计合计 {formatCents(projectedOverdue.totalCents)}（请先核对银行账单）
    </p>}
    <DecisionRow key={primary.id} item={primary} facts={facts} onPaid={onPaid} primary />
    {!!secondary.length && <div className="mt-4 border-t border-white/15 pt-3">
      <button type="button" className="flex w-full items-center gap-3 text-left text-xs text-blue-100 sm:text-sm" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>
        <strong className="flex-1">另有 {secondary.length} 项待处理</strong>
        <span className="flex shrink-0 items-center gap-1 font-bold">{expanded ? '收起' : '展开全部'}<ChevronDown size={15} className={cn(expanded && 'rotate-180')} /></span>
      </button>
      {expanded && <ul className="mt-2 divide-y divide-white/15">{secondary.map(item => <li key={item.id} className="py-3">
        <DecisionRow item={item} facts={facts} onPaid={onPaid} />
      </li>)}</ul>}
    </div>}
  </section>;
}

function LiveNumbers({ facts }: { facts: FinancialFacts }) {
  const { formatCents } = usePrivacy();
  const { repayment, assets, cashFlow } = facts;
  const numbers = [
    { label: '家庭净资产', cents: assets.netWorthCents, to: '/assets', detail: `负债 ${formatCents(assets.totalLiabilitiesCents)}` },
    { label: '本期待还合计（含预估）', cents: repayment.totalDueCents, to: '/cards?tab=statements',
      detail: `正式 ${formatCents(repayment.knownRemainingCents)} · 预估待核对 ${formatCents(repayment.projectedRemainingCents)}` },
    { label: '本月净消费', cents: cashFlow.expenseCents, to: `/analytics?month=${facts.asOf.slice(0, 7)}&view=month&basis=net`, detail: '已扣关联退款，剔除单位垫付' },
    { label: '本月净结余', cents: cashFlow.surplusCents, to: '/accounts', detail: `真实收入 ${formatCents(cashFlow.incomeCents)}` },
  ];
  return <section aria-label="实时财务全景" className="surface grid grid-cols-2 gap-px overflow-hidden rounded-2xl bg-slate-100 lg:grid-cols-[1fr_1.35fr_1fr_1fr]">
    {numbers.map(({ label, cents, to, detail }) => <Link key={label} to={to} className="min-w-0 bg-white p-4 hover:bg-slate-50 sm:p-5">
      <h2 className="flex items-center justify-between gap-1 text-xs font-bold text-slate-600">{label}<ArrowUpRight size={14} /></h2>
      <p className={cn('mt-2 break-all text-xl font-extrabold tracking-tight tabular-nums sm:text-2xl', cents < 0 && 'text-rose-700')}>
        <AnimatedMoney cents={cents} />
      </p>
      <p className="mt-1.5 text-xs leading-5 text-slate-500">{detail}</p>
    </Link>)}
  </section>;
}

function CardGrid({ facts, onPaid }: { facts: FinancialFacts; onPaid: (id: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const { cards } = facts.repayment;
  const active = cards.filter(row => row.totalDueCents > 0 || row.settledStatements[0]?.statement.coverageStatus === 'missing'
    || cardAnnualFeeHeadline(row.card, facts.asOf).status === 'action_needed');
  const quiet = cards.length - active.length;
  return <section aria-label="信用卡全景" className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 font-extrabold text-ink"><CreditCard size={18} className="text-brand" />信用卡全景</h2>
      <div className="flex flex-wrap items-center gap-4 text-xs font-bold text-brand">
        {quiet > 0 && <button className="hover:underline" type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起' : '展开'}已还清 / 无欠款（{quiet} 张）</button>}
        <Link to="/cards" className="hover:underline">卡片与费用诊断 →</Link>
      </div>
    </div>
    {(active.length > 0 || expanded) && <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      {(expanded ? [...active, ...cards.filter(row => !active.includes(row))] : active).map(row =>
        <CardSnapshot key={row.card.id} card={row.card} row={row} onPaid={onPaid} />)}
    </div>}
    {!cards.length && <Link className="block rounded-2xl border border-dashed border-slate-300 p-4 text-center text-sm text-brand" to="/cards">添加信用卡 →</Link>}
  </section>;
}

function Trends({ facts }: { facts: FinancialFacts }) {
  const { data } = useLedger();
  const { formatCents, moneyTick, text } = usePrivacy();
  const [largeOnly, setLargeOnly] = useState(true);
  const month = facts.asOf.slice(0, 7);
  const year = Number(month.slice(0, 4));
  const trend = useMemo(() => periodMonths(month, 12).map(key => {
    const flow = key === month ? facts.cashFlow : familyCashFlow(data, key);
    return { month: key.slice(2).replace('-', '/'), income: flow.incomeCents, expense: flow.expenseCents, surplus: flow.surplusCents };
  }), [month, facts.cashFlow, data]);
  const entities = useMemo(() => analyzeEntities(data, year, 'net').entities, [data, year]);
  const distribution = entities.map(row => ({ ...row, amountCents: sumCents(row.transactions
    .filter(tx => tx.transactionDate <= facts.asOf && (!largeOnly || tx.amountCents > SPENDING_TIERS.significant)).map(tx => tx.amountCents)) }))
    .filter(row => row.amountCents > 0).sort((a, b) => b.amountCents - a.amountCents);
  const max = distribution[0]?.amountCents || 1;
  return <div className="grid gap-4 lg:grid-cols-12">
    <CardSurface className="min-w-0 lg:col-span-7">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-extrabold text-ink">近 12 个月收支趋势</h2>
        <Link className="text-xs font-semibold text-brand" to="/accounts">查看收支 →</Link>
      </div>
      <div className="my-4 flex flex-wrap gap-4 text-xs text-slate-600">
        <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-brand" />真实收入</span>
        <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-slate-300" />家庭净消费</span>
        <span><i className="mr-1 inline-block h-0.5 w-3.5 align-middle bg-emerald-700" />净结余</span>
      </div>
      <div className="h-60 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={trend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#E5E9EF" vertical={false} strokeDasharray="3 4" />
            <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#596779' }} axisLine={false} tickLine={false} />
            <YAxis tickFormatter={moneyTick} tick={{ fontSize: 11, fill: '#596779' }} axisLine={false} tickLine={false} width={66} />
            <Tooltip formatter={(value: number) => formatCents(value)} contentStyle={{ borderRadius: 12, border: '1px solid #E5E9EF' }} />
            <Bar dataKey="income" name="真实收入" fill="#2157A5" radius={[4, 4, 0, 0]} maxBarSize={14} isAnimationActive={false} />
            <Bar dataKey="expense" name="家庭净消费" fill="#CBD5E1" radius={[4, 4, 0, 0]} maxBarSize={14} isAnimationActive={false} />
            <Line type="monotone" dataKey="surplus" name="净结余" stroke="#087B68" strokeWidth={2.2} dot={false} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </CardSurface>
    <CardSurface className="min-w-0 lg:col-span-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-extrabold text-ink">{year} 年人物与爱车 · {largeOnly ? '大额分布' : '净消费分布'}</h2>
        <button type="button" className="rounded-lg bg-blue-50 px-2 py-1 text-xs font-bold text-brand" onClick={() => setLargeOnly(!largeOnly)}>
          {largeOnly ? '看全部消费' : '只看大额'}</button>
      </div>
      <p className="mt-2 text-xs leading-5 text-slate-500">{largeOnly && text('单笔净消费超过 ¥1,000 · ')}爱车与人物口径有重叠，请勿相加。</p>
      <div className="mt-4 space-y-3">
        {distribution.map(row => <Link key={row.id} to={`/entities?year=${year}&basis=net&subject=${encodeURIComponent(row.id)}`} className="group block">
          <div className="flex items-center justify-between gap-2 text-xs font-bold group-hover:text-brand">
            <span className="flex items-center gap-1.5">{row.physical ? <Car size={14} /> : <Users size={14} />}{text(row.name)}</span>
            <span className="tabular-nums">{formatCents(row.amountCents)}</span>
          </div>
          <div className="mt-1.5 h-2 rounded-full bg-slate-100">
            <div className={cn('h-full rounded-full transition-all', row.physical ? 'bg-[#B89A62]' : 'bg-brand')}
              style={{ width: `${100 * row.amountCents / max}%` }} />
          </div>
        </Link>)}
        {!distribution.length && <p className="rounded-xl bg-slate-50 p-5 text-center text-sm text-slate-500">暂无已确认的{largeOnly ? '大额' : '主体'}消费</p>}
      </div>
      <Link className="mt-4 inline-block text-xs font-bold text-brand" to={`/analytics?month=${month}&view=year&basis=net&threshold=${SPENDING_TIERS.significant}`}>查看消费分析 →</Link>
    </CardSurface>
  </div>;
}

export function DashboardPage() {
  const { data, repository, todayBrief } = useLedger();
  const { status, syncing, syncNow } = useMailSync();
  const [paidStatementId, setPaidStatementId] = useState<string>();
  const today = repository.today;
  const brief = useMemo(() => todayBrief ?? getToday(data, today), [todayBrief, data, today]);
  return <div className="space-y-5">
    <TodayFocus brief={brief} staleSources={status?.staleCards.length ?? 0} onPaid={setPaidStatementId} />
    {paidStatementId && <Link className="block text-sm font-bold text-brand" to={`/cards?tab=statements&statement=${encodeURIComponent(paidStatementId)}`}>
      已登记，待银行确认 · 核对刚登记的还款 →</Link>}
    <LiveNumbers facts={brief.facts} />
    <CardGrid facts={brief.facts} onPaid={setPaidStatementId} />
    <Trends facts={brief.facts} />
    <div className="flex flex-wrap items-center gap-4 text-xs font-bold text-slate-600">
      <TaskCenter decisions={brief.decisions} />
      <Link to="/audit" className="hover:text-brand">账目稽核 →</Link>
      <Link to="/cards?tab=rewards" className="hover:text-brand">积分与权益 →</Link>
      <Link to="/ledger" className="hover:text-brand">全部流水 →</Link>
      {status && <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
        <span>{status.lastMailSyncAt ? `上次同步 ${status.lastMailSyncAt}（+${status.lastMailAdded} 笔）` : '尚无同步记录'}</span>
        {status.staleCards.length > 0 && <Link className="text-amber-800" to="/import">{status.staleCards.length} 张卡待补账单 →</Link>}
        <button type="button" disabled={syncing} onClick={() => void syncNow()} className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-brand shadow-sm ring-1 ring-slate-200 disabled:opacity-50">
          <RefreshCw size={13} className={cn(syncing && 'animate-spin')} />{syncing ? '正在抓取…' : '立即同步新账单'}
        </button>
      </div>}
    </div>
  </div>;
}
