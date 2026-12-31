import { useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, CreditCard, Layers3, ReceiptText, TrendingUp, Wallet, X,
} from 'lucide-react';
import {
  analyzeSpending, BENEFICIARY_LABELS, CATEGORIES, shanghaiToday, spendingAccounts, SPENDING_TIERS, type Beneficiary, type Category, type SpendingAnalysis, type SpendingView,
} from '../domain';
import { cardLabel, DistributionDonut, Change, colors, Contributions, Meter, percent, SpendingChart } from './analyticsCharts';
import { LargeExpenses } from './LargeExpenses';
import { DiagnosisPanel, FamilyPanel, NaturePanel } from './SpendingInsights';
import { CategoryInbox } from './CategoryTools';
import { CardSurface, EmptyState } from './components';
import { useLedger } from './context';
import { usePrivacy } from './privacy';
import './analytics.css';

const views = { month: '月度视图', year: '年度对比', six: '近 6 个月', twelve: '近 12 个月' };
const comparisons = { month: '环比', year: '同比', six: '较前 6 个月', twelve: '较前 12 个月' };
const bandNames = { under100: '< ¥100', to300: '¥100–¥300', to1000: '¥300–¥1,000', over1000: '> ¥1,000' };

function periodLabel(months: string[], view: SpendingView) {
  if (view === 'month') return months[0].replace('-', ' 年 ') + ' 月';
  if (view === 'year') return months[0].slice(0, 4) + ' 年';
  return `${months[0]} 至 ${months[months.length - 1]}`;
}

function MonthControl({ view, month, onChange }: { view: SpendingView; month: string; onChange: (month: string) => void }) {
  const yearly = view === 'year';
  const shift = (step: number) => {
    const [year, number] = month.split('-').map(Number);
    const date = new Date(Date.UTC(year, number - 1 + step * (yearly ? 12 : 1), 1));
    onChange(date.toISOString().slice(0, 7));
  };
  return <div className="month-control">
    <button aria-label={yearly ? '上一年' : '上个月'} onClick={() => shift(-1)}><ChevronLeft size={16} /></button>
    <label>{yearly ? '累计至' : view !== 'month' && '截至'}
      <input type="month" aria-label="统计月份" min="1000-01" max="9999-12" value={month} onChange={event => {
        if (event.target.value && event.target.validity.valid) onChange(event.target.value);
      }} />
    </label>
    <button aria-label={yearly ? '下一年' : '下个月'} onClick={() => shift(1)}><ChevronRight size={16} /></button>
  </div>;
}

function Metric({ title, value, children, icon: Icon }: { title: string; value: string; children: ReactNode; icon: typeof Wallet }) {
  return <div className="insight-metric">
    <div className="flex items-center justify-between gap-1">{title}<Icon size={17} /></div>
    <strong>{value}</strong>
    <div className="mt-auto flex items-center gap-2 text-xs font-medium">{children}</div>
  </div>;
}

function Overview({ report, view, net }: { report: SpendingAnalysis; view: SpendingView; net: boolean }) {
  const { formatCents } = usePrivacy();
  const { comparison, dailyAverageCents, days, highest, count, large, months } = report;
  return <div className="insight-metrics" aria-live="polite">
    <Metric title={net ? '本期净消费' : '本期消费毛额'} value={formatCents(comparison.amountCents)} icon={Wallet}>
      {periodLabel(months, view)} · {count} 笔
    </Metric>
    <Metric title={`${comparisons[view]}变化`} value={formatCents(comparison.changeCents, true)} icon={TrendingUp}>
      <Change value={comparison} /><span className="truncate" title={formatCents(comparison.previousCents)}>上期 {formatCents(comparison.previousCents)}</span>
    </Metric>
    <Metric title="日均消费" value={formatCents(dailyAverageCents)} icon={CalendarDays}>按 {days} 个自然日计算</Metric>
    <Metric title="单笔最高消费" value={highest ? formatCents(highest.amountCents) : '—'} icon={ReceiptText}>
      {highest ? <Link className="inline-flex min-w-0 items-center gap-1 hover:text-brand" to={`/ledger?transaction=${encodeURIComponent(highest.id)}`}>
        <span className="truncate">{highest.merchant} · {highest.transactionDate.slice(5)}</span><ArrowUpRight className="shrink-0" size={14} />
      </Link> : '暂无已确认消费'}
    </Metric>
    <Metric title="大额消费" value={formatCents(large.amountCents)} icon={Layers3}>
      <button className="inline-flex items-center gap-1 font-semibold text-brand" onClick={() => document.getElementById('large-spending')?.scrollIntoView({ block: 'start' })}>
        {large.count} 笔 · 占 {percent(large.share)} <ChevronRight size={14} />
      </button>
    </Metric>
  </div>;
}

function TrendPanel({ report, month, view, onMonth }: {
  report: SpendingAnalysis; month: string; view: SpendingView; onMonth: (month: string) => void;
}) {
  const { months, previousMonths, series, ytd } = report;
  const { formatCents } = usePrivacy();
  const daily = view === 'month';
  return <CardSurface className="insight-panel">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2>{daily ? '每日消费节奏' : ytd ? '年度消费对比' : '消费趋势'}</h2>
        <p className="insight-caption">{daily ? '按交易日汇总，对比上月同日' : '点击月份，查看当月消费明细与分布'}</p>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-slate-500">
        <span className="flex items-center gap-1.5"><span className="insight-dot bg-brand" />{periodLabel(months, view)}</span>
        <span className="flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed border-slate-400" />{periodLabel(previousMonths, view)}</span>
      </div>
    </div>
    {ytd && <div className="insight-ytd">
      <span>截至 {Number(month.slice(5))} 月累计（YTD）<b className="text-brand">{formatCents(ytd.amountCents)}</b></span>
      <span>上年同期 {formatCents(ytd.previousCents)}</span>
      <span><b>同比 {formatCents(ytd.changeCents, true)}</b><Change value={ytd} /></span>
    </div>}
    <div className="insight-trend"><SpendingChart series={series} onMonth={daily ? undefined : onMonth} /></div>
  </CardSurface>;
}

function MerchantRows({ rows, frequency = false }: { rows: SpendingAnalysis['merchants']['amount']; frequency?: boolean }) {
  const { formatCents } = usePrivacy();
  if (!rows.length) return <p className="insight-caption">本期暂无商户记录</p>;
  return <ol className="merchant-rows">{rows.map((row, index) => {
    const share = frequency ? row.countShare : row.share;
    return <li key={row.key}>
      <span className="rank">{index + 1}</span>
      <div className="min-w-0"><div className="flex items-center gap-2">
        <b className="truncate" title={row.key}>{row.key}</b>
        <span className="shrink-0 text-xs text-slate-500">{row.category}</span></div>
        <Meter share={share} color={colors[row.category]} />
      </div>
      <div className="text-right"><b>{frequency ? `${row.count} 笔` : formatCents(row.amountCents)}</b>
        <span className="block text-xs text-slate-500">{frequency ? formatCents(row.amountCents) : `${row.count} 笔`}</span>
      </div>
      <span className="text-right text-xs font-semibold text-slate-500">{percent(share)}</span>
    </li>;
  })}</ol>;
}

function CategoryPanel({ report, view, onSelect }: { report: SpendingAnalysis; view: SpendingView; onSelect: (category?: Category) => void }) {
  const { categories, detail } = report;
  const { formatCents } = usePrivacy();
  const toggle = (key: Category) => onSelect(detail?.category === key ? undefined : key);
  return <CardSurface className="insight-panel">
    <h2>分类消费分析</h2>
    <p className="insight-caption">选择环形图或分类行，展开月度走势和本期核心商户。</p>
    <div className="category-layout">
      <DistributionDonut rows={categories} selected={detail?.category} palette={colors} onSelect={toggle} />
      <div>
        <div className="category-row category-header"><span>消费分类</span><span>消费金额</span><span>占比</span><span>笔数</span><span>笔均金额</span><span>{comparisons[view]}</span></div>
        {categories.map(row => <button className="category-row" key={row.key} onClick={() => toggle(row.key)} aria-expanded={detail?.category === row.key}>
          <span className="flex items-center gap-2"><span className="insight-dot" style={{ background: colors[row.key] }} />{row.key}</span>
          <span><b>{formatCents(row.amountCents)}</b><Meter share={row.share} color={colors[row.key]} /></span>
          <span>{percent(row.share)}</span>
          <span>{row.count} 笔</span>
          <span><span className="md:hidden">笔均 </span>{row.count ? formatCents(row.averageCents) : '—'}</span>
          <span><Change value={row} /></span>
        </button>)}
      </div>
    </div>
    {detail && <div className="category-detail" key={detail.category}>
      <div className="mb-3 flex items-center justify-between">
        <h3 className="flex items-center gap-2"><span className="insight-dot" style={{ background: colors[detail.category] }} />{detail.category} · 消费详情</h3>
        <button onClick={() => onSelect()} className="flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-brand">收起 <X size={15} /></button>
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        <div><h3>{view === 'month' ? '近 6 个月走势' : '月度走势'}</h3><div className="h-48"><SpendingChart series={detail.series} color={colors[detail.category]} /></div></div>
        <div><h3>本期核心商户</h3><MerchantRows rows={detail.merchants.slice(0, 5)} /></div>
      </div>
    </div>}
  </CardSurface>;
}

function TicketAndMerchantPanels({ report }: { report: SpendingAnalysis }) {
  const { formatCents } = usePrivacy();
  const [frequency, setFrequency] = useState(false);
  return <div className="insight-pair">
    <CardSurface className="insight-panel">
      <h2>金额区间分布</h2>
      <p className="insight-caption">每笔 ¥300 计入第二档，¥1,000 计入第三档。</p>
      <div className="mt-4 flex gap-4 text-xs font-semibold text-slate-500">
        <span className="flex items-center gap-1.5"><span className="insight-dot bg-brand" />笔数占比</span>
        <span className="flex items-center gap-1.5"><span className="insight-dot bg-mint" />金额占比</span>
      </div>
      {report.bands.map(row => <div className="ticket-band" key={row.key}>
        <b>{bandNames[row.key]}</b>
        <div><Meter share={row.countShare} /><span>{row.count} 笔</span><b>{percent(row.countShare)}</b></div>
        <div><Meter share={row.share} color="var(--dot-emerald)" /><span>{formatCents(row.amountCents)}</span><b>{percent(row.share)}</b></div>
      </div>)}
    </CardSurface>
    <CardSurface className="insight-panel">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h2>Top 10 商户排行</h2>
        <div className="insight-toggle" role="group" aria-label="商户排名方式">
          <button aria-pressed={!frequency} onClick={() => setFrequency(false)}>按金额</button>
          <button aria-pressed={frequency} onClick={() => setFrequency(true)}>按频次</button>
        </div>
      </div>
      <MerchantRows rows={frequency ? report.merchants.frequency : report.merchants.amount} frequency={frequency} />
    </CardSurface>
  </div>;
}

export function AnalyticsPage() {
  const { formatCents } = usePrivacy();
  const { data } = useLedger();
  const [params, setParams] = useSearchParams();
  // Keep the current lens when opening a single ledger entry and returning with Back.
  function update(values: Record<string, string | undefined>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: true });
  }
  const [initialMonth] = useState(() => data.transactions.reduce((latest, row) =>
    row.type === 'expense' && !row.isWorkAdvance && row.transactionDate > latest ? row.transactionDate : latest, '').slice(0, 7) || shanghaiToday().slice(0, 7));
  const queryMonth = params.get('month') ?? '';
  const month = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(queryMonth) ? queryMonth : initialMonth;
  const view = (Object.keys(views) as SpendingView[]).find(key => key === params.get('view')) ?? 'month';
  const instruments = spendingAccounts(data);
  const cardId = instruments.find(card => card.id === params.get('card'))?.id;
  const category = CATEGORIES.find(name => name === params.get('category'));
  const member = (Object.keys(BENEFICIARY_LABELS) as Beneficiary[]).find(key => key === params.get('member'));
  const net = params.get('basis') === 'net';
  const threshold = params.get('threshold') === String(SPENDING_TIERS.attention) ? SPENDING_TIERS.attention : SPENDING_TIERS.significant;
  const report = useMemo(() => analyzeSpending(data, {
    month, view, cardId, category, basis: net ? 'net' : 'gross',
    threshold: { reviewThresholdCents: threshold, thresholdComparison: '>' },
  }), [data, month, view, cardId, category, net, threshold]);

  return <div className="insights">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="mb-1 text-[11px] font-extrabold uppercase tracking-[.18em] text-brand">Spending Insights</p>
        <h1 className="text-3xl font-black tracking-tight">深度消费分析</h1>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <CategoryInbox />
        <div className="insight-toggle basis-toggle" role="group" aria-label="消费统计口径">
        <button aria-pressed={!net} onClick={() => update({ basis: 'gross' })}>已确认消费毛额</button>
        <button aria-pressed={net} onClick={() => update({ basis: 'net' })}>退款后净消费</button>
        </div>
      </div>
    </div>
    <div className="insight-toolbar">
      <div className="insight-toggle" role="group" aria-label="对比周期">
        {Object.entries(views).map(([key, name]) => <button key={key} aria-pressed={view === key} onClick={() => update({ view: key })}>{name}</button>)}
      </div>
      <MonthControl view={view} month={month} onChange={month => update({ month })} />
      <label className="insight-card-filter"><CreditCard size={16} />
        <select aria-label="按卡片筛选" value={cardId ?? ''} onChange={event => update({ card: event.target.value })}>
          <option value="">全部卡片</option>
          {instruments.map(card => <option key={card.id} value={card.id}>{cardLabel(card)}</option>)}
        </select>
      </label>
    </div>
    <Overview report={report} view={view} net={net} />
    <p className="insight-caption">按交易日统计已确认和自动通过的普通消费，剔除单位垫付。{net ? '已关联退款回溯至原消费，按剩余金额分档，全额退回不计笔数。' : '不扣除退款，不含缴费、还款和费用。'}当前大额档：&gt; {formatCents(threshold)}。</p>
    {!report.count && <EmptyState title="本期暂无已确认消费" detail="切换时间或卡片，或前往消费流水核实交易。" />}
    {report.count > 0 && <DiagnosisPanel report={report} />}
    <div className="insight-pair trend-pair">
      <TrendPanel report={report} month={month} view={view} onMonth={month => update({ month, view: 'month' })} />
      <CardSurface className="insight-panel">
        <div className="flex items-center justify-between gap-2"><h2>卡片消费对比</h2>
          {cardId && <button className="text-xs font-bold text-brand" onClick={() => update({ card: '' })}>全部卡片</button>}
        </div>
        <p className="insight-caption">{cardId ? '已筛选单张卡片' : '按消费贡献排序，点击卡片筛选全页'}</p>
        <Contributions rows={report.cards} cards={instruments} onCard={id => update({ card: id === cardId ? '' : id })} />
      </CardSurface>
    </div>
    <NaturePanel report={report} />
    <div id="large-spending">
      <LargeExpenses large={report.large} months={report.months} cardId={cardId} threshold={threshold} onThreshold={value => update({ threshold: String(value) })} />
    </div>
    <FamilyPanel members={report.members} selected={member} onSelect={member => update({ member })} />
    <CategoryPanel report={report} view={view} onSelect={category => update({ category })} />
    <TicketAndMerchantPanels report={report} />
  </div>;
}
