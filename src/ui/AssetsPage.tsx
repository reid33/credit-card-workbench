import { useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, Landmark, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  analyzeAssets, ASSET_CATEGORIES, CNY_RATES, LIQUIDITY_LEVELS, parseMoneyToCents, RISK_LEVELS,
  analyzePolicy, POLICY_KEYS, POLICY_LABELS, shanghaiToday, sumCents, wealthAttribution,
  type AssetAnalysis, type AssetItem, type InvestmentPolicy,
} from '../domain';
import { chartPalette, DistributionDonut, Meter, percent, tick } from './analyticsCharts';
import { usePrivacy } from './privacy';
import { Badge, Button, CardSurface, cn, EmptyState, Field, inputClass, Modal, Progress } from './components';
import { useLedger } from './context';

const dimensions = { category: '类别', riskLevel: '风险', liquidity: '流动性' } as const;
type Dimension = keyof typeof dimensions;
const palettes = {
  category: { cash: chartPalette.pine, securities: chartPalette.slate, wealth: chartPalette.sand, fixed_income: chartPalette.sage, other: chartPalette.smoke },
  riskLevel: { low: chartPalette.sage, medium: chartPalette.sand, high: chartPalette.terracotta },
  liquidity: { high: chartPalette.pine, medium: chartPalette.slate, low: chartPalette.bronze },
};
const rate = (value: number | null) => value === null ? '无成本基数' : `${value > 0 ? '+' : ''}${percent(value)}`;

function AssetHero({ report }: { report: AssetAnalysis }) {
  const { formatCents } = usePrivacy();
  return <section className="flex min-w-0 flex-col justify-between rounded-2xl bg-navy p-6 text-white shadow-card sm:p-8">
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold text-brand-soft">
      <span className="inline-flex items-center gap-2"><Landmark size={18} />家庭净资产 · CNY</span>
      <span className="rounded-full bg-white/10 px-3 py-1 text-xs">{report.month} · 实时估值</span>
    </div>
    <div className="my-6">
      <strong className="block break-all text-3xl font-black tracking-tight sm:text-5xl">{formatCents(report.netWorthCents)}</strong>
      <p className="mt-3 text-xs leading-5 text-slate-300">总资产包含银行实时余额，已绑定持仓自动去重 · 负债按账单快照扣减有效还款{report.overdraftCents > 0 && `，含透支 ${formatCents(report.overdraftCents)}`}</p>
    </div>
    <dl className="grid gap-4 border-t border-white/20 pt-5 text-xs text-slate-300 sm:grid-cols-3">
      <div><dt>总资产</dt><dd className="mt-1 break-all text-xl font-bold text-white">{formatCents(report.totalAssetsCents)}</dd></div>
      <div><dt><Link to="/cards?tab=statements" className="inline-flex items-center gap-1 hover:underline">信用卡待还及透支 <ArrowUpRight size={13} /></Link></dt>
        <dd className="mt-1 break-all text-xl font-bold text-white">{formatCents(report.totalLiabilitiesCents)}</dd></div>
      <div><dt>累计浮动盈亏 / 收益率</dt>
        <dd className={cn('mt-1 break-all font-bold', report.profitCents < 0 ? 'text-rose-200' : 'text-emerald-200')}>
          <span className="block text-xl">{formatCents(report.profitCents, true)}</span>{rate(report.returnRate)}
        </dd></div>
    </dl>
  </section>;
}

function AssetHealth({ report }: { report: AssetAnalysis }) {
  const { formatCents, text } = usePrivacy();
  const { data } = useLedger();
  const target = data.investmentPolicy?.reserveMonths;
  const gap = data.investmentPolicy ? analyzePolicy(report, data.investmentPolicy).reserveGapCents : null;
  const { reserveMonths, monthlyRigidCents, cashCents, observedMonths, highRiskShare } = report;
  return <CardSurface className="insight-panel">
    <h2 className="flex items-center gap-2"><ShieldCheck size={20} className="text-mint" />应急储备金体检</h2>
    <div className="mb-3 mt-4 flex flex-wrap items-baseline justify-between gap-2">
      <strong className={cn('text-3xl font-black', reserveMonths !== null && reserveMonths < (target ?? 3) ? 'text-amber-700' : 'text-emerald-700')}>
        {reserveMonths === null ? '待评估' : `${reserveMonths.toFixed(1)} 个月`}
      </strong><span className="text-xs text-slate-500">{target ? `个人目标 ${target} 个月` : '参考 3–6 个月'}</span>
    </div>
    <Progress value={(reserveMonths ?? 0) / (target ?? 6) * 100} color={(gap ?? report.shortfallCents) ? 'bg-amber-500' : 'bg-mint'} />
    <p className="mt-3 text-sm font-bold leading-6">{gap === null ? text(report.reserveAdvice) : gap ? `距离个人目标还差 ${formatCents(gap)} 高流动现金。` : '高流动现金已覆盖个人应急目标。'}</p>
    <p className="insight-caption">高流动性现金 {formatCents(cashCents)} ÷ 月均刚性底线 {formatCents(monthlyRigidCents)}<br />
      <Link className="font-semibold text-brand hover:underline" to={`/analytics?month=${report.month}&view=six&basis=net`}>近 6 个月有净消费的 {observedMonths} 个月 · 必需 + 长期固定 →</Link></p>
    <div className="mt-4 rounded-xl bg-slate-50 p-3">
      <h3>高风险持仓占比 <span className={highRiskShare > 0.5 ? 'text-amber-700' : 'text-brand'}>{percent(highRiskShare)}</span></h3>
      <p className="insight-caption">{report.riskAdvice}</p>
    </div>
  </CardSurface>;
}

function WealthBridge({ month }: { month: string }) {
  const { formatCents } = usePrivacy();
  const { data } = useLedger();
  const bridge = useMemo(() => wealthAttribution(data, month), [data, month]);
  const items = [['期初净资产', bridge.openingCents], ['真实收支结余', bridge.surplusCents], ['持仓估值变动', bridge.investmentChangeCents],
    ['其他 / 待解释变动', bridge.unexplainedCents], ['期末净资产', bridge.closingCents]] as const;
  return <CardSurface className="insight-panel">
    <h2>本月净资产变化归因</h2>
    <dl className="my-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-5">{items.map(([label, amount], index) =>
      <div key={label} className={cn('rounded-xl p-4', index === 3 ? 'bg-amber-50 text-amber-900' : index === 4 ? 'bg-brand-soft text-brand' : 'bg-slate-50')}>
        <dt className="text-xs font-semibold">{label}</dt><dd className="mt-2 break-all text-lg font-black">{amount === null ? '缺少上月快照' : formatCents(amount, index > 0 && index < 4)}</dd>
      </div>)}</dl>
    <p className="insight-caption">期初 + 收支结余 + 估值变动 + 待解释变动 = 期末。结余沿用家庭收支口径，排除划转和报销。
      {bridge.comparableCount ? `估值仅比较 ${bridge.comparableCount} 笔同币种、同投入成本的非现金持仓。` : '缺少可比持仓，已确认估值变动按零列示。'}
      {bridge.openingCents === null ? '无上月快照，暂不计算差额。' : '新增或移除持仓、成本变化及其他未匹配差额保留待解释。'}</p>
  </CardSurface>;
}

const draftPolicy: InvestmentPolicy = { targetBps: { cash: 2000, fixed_income: 3000, securities: 5000, wealth: 0, other: 0 }, reserveMonths: 6, principles: [] };

function PolicyPanel({ report }: { report: AssetAnalysis }) {
  const { formatCents, text } = usePrivacy();
  const { data, updateData, notify } = useLedger();
  const saved = data.investmentPolicy;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [months, setMonths] = useState('');
  const [principles, setPrinciples] = useState('');
  function start() {
    const initial = saved ?? draftPolicy;
    setValues(Object.fromEntries(POLICY_KEYS.map(key => [key, String(initial.targetBps[key] / 100)])));
    setMonths(String(initial.reserveMonths));
    setPrinciples(initial.principles.join('\n'));
    setEditing(true);
  }
  let candidate = saved;
  let preview: ReturnType<typeof analyzePolicy> | undefined;
  let error = '';
  let total: number | undefined;
  try {
    if (editing) {
      const targetBps = Object.fromEntries(POLICY_KEYS.map(key => [key, parseMoneyToCents(values[key])])) as InvestmentPolicy['targetBps'];
      total = sumCents(Object.values(targetBps)) / 100;
      candidate = { targetBps, reserveMonths: Number(months), principles: principles.split('\n').map(text => text.trim()).filter(Boolean) };
    }
    if (candidate) preview = analyzePolicy(report, candidate);
  } catch (reason) { error = reason instanceof Error ? reason.message : '请检查目标比例'; }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !preview || !candidate) return;
    setBusy(true);
    try {
      await updateData({ ...data, investmentPolicy: candidate });
      setEditing(false);
      notify('投资目标已保存');
    } catch (reason) { notify(reason instanceof Error ? reason.message : '保存失败', 'error'); }
    finally { setBusy(false); }
  }
  return <CardSurface className="insight-panel">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2>投资配置目标与偏离</h2>
      {!editing && <Button variant="soft" onClick={start}>{saved ? '编辑目标' : '设置投资目标'}</Button>}</div>
    {editing && <form className="my-4 space-y-4 rounded-xl bg-slate-50 p-4" onSubmit={save}>
      <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {POLICY_KEYS.map(key => <Field key={key} label={`${POLICY_LABELS[key]}（%）`}><input type="number" className={inputClass} name={key}
          step="0.01" min="0" max="100" required value={values[key]} onChange={e => setValues({ ...values, [key]: e.target.value })} /></Field>)}
        <Field label="应急储备（月）"><input type="number" className={inputClass} min="1" step="1" name="months" required value={months} onChange={e => setMonths(e.target.value)} /></Field>
      </div>
      <Field label="个人投资原则（每行一条）"><textarea className={inputClass} name="principles" value={principles} onChange={e => setPrinciples(e.target.value)} /></Field>
      <div className="flex flex-wrap items-center gap-3 text-sm"><b>合计 {total ?? '—'}%</b>
        {error && <span role="alert" className="text-red-700">{error}</span>}
        <Button className="ml-auto" type="button" variant="ghost" onClick={() => setEditing(false)}>取消</Button>
        <Button disabled={busy || !preview} type="submit">保存目标</Button></div>
    </form>}
    {preview && candidate ? <div className="mt-4 grid gap-5 lg:grid-cols-[1.5fr_1fr]">
      <table className="w-full text-right text-xs sm:text-sm"><thead className="text-slate-500"><tr><th className="text-left">类别</th><th>当前</th><th>目标</th><th>偏离（百分点）</th></tr></thead>
        <tbody>{preview.rows.map(row => <tr key={row.key} className="border-t border-slate-100">
          <td className="py-3 text-left font-semibold">{row.label}</td><td>{row.currentPercent.toFixed(1)}%</td><td>{row.targetPercent}%</td>
          <td className={cn('font-bold', (row.deviation ?? 0) < 0 ? 'text-amber-700' : 'text-brand')}>{row.deviation === null ? '—' : `${row.deviation > 0 ? '+' : ''}${row.deviation.toFixed(1)}`}</td>
        </tr>)}</tbody></table>
      <div className="space-y-3 rounded-xl bg-brand-soft/70 p-4 text-sm leading-6">
        <p className="font-bold text-brand">{editing ? '调整预览' : '再平衡参考'} · 应急目标 {candidate.reserveMonths} 个月</p>
        <p>{preview.advice}</p>
        {!!preview.reserveGapCents && <p>距应急目标还差 {formatCents(preview.reserveGapCents)}。</p>}
        <h3>个人投资原则</h3><ul className="list-inside list-disc break-words">{candidate.principles.map((line, i) => <li key={i}>{text(line)}</li>)}</ul>
        {!candidate.principles.length && <p className="text-slate-500">尚未填写个人原则。</p>}
      </div>
    </div> : !editing && <p className="insight-caption">设置目标比例、应急储备月数和投资原则后，可对照当前持仓查看偏离。</p>}
  </CardSurface>;
}

function AllocationPanel({ report }: { report: AssetAnalysis }) {
  const { formatCents } = usePrivacy();
  const [dimension, setDimension] = useState<Dimension>('category');
  const rows = report.allocations[dimension];
  const palette: Record<string, string> = palettes[dimension];
  return <CardSurface className="insight-panel">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2>资产配置</h2>
      <div className="insight-toggle" role="group" aria-label="配置维度">
        {(Object.keys(dimensions) as Dimension[]).map(key => <button key={key} aria-pressed={key === dimension} onClick={() => setDimension(key)}>{dimensions[key]}</button>)}
      </div>
    </div>
    <div className="mt-5 grid items-center gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
      <DistributionDonut<string> key={dimension} rows={rows} palette={palette} />
      <ul className="space-y-3">
        {rows.map(row => <li key={row.key} className="text-xs font-semibold">
          <div className="mb-1 flex flex-wrap items-center gap-1"><i className="insight-dot" style={{ background: palette[row.key] }} />{row.label}
            <b className="ml-auto">{formatCents(row.amountCents)}</b><span className="w-12 text-right text-slate-500">{percent(row.share)}</span></div>
          <Meter share={row.share} color={palette[row.key]} />
        </li>)}
      </ul>
    </div>
  </CardSurface>;
}

function WorthTrend({ report }: { report: AssetAnalysis }) {
  const { formatCents, moneyTick } = usePrivacy();
  const points = report.trend.filter(point => point.netWorthCents !== null);
  const first = points[0];
  return <CardSurface className="insight-panel">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2>近 24 个月净资产趋势</h2>
      {first.netWorthCents !== null && points.length > 1 && <Badge tone="blue">较 {first.month} {formatCents(report.netWorthCents - first.netWorthCents, true)}</Badge>}
    </div>
    <p className="insight-caption">{report.trend[0].month} 至 {report.month} · 本月实时更新，缺少历史快照的月份留空</p>
    <div className="mt-4 h-64"><ResponsiveContainer width="100%" height="100%">
      <AreaChart data={report.trend} margin={{ top: 10, right: 18, bottom: 0, left: 0 }}>
        <defs><linearGradient id="net-worth-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--brand-primary)" stopOpacity={0.28} /><stop offset="100%" stopColor="var(--brand-primary)" stopOpacity={0.02} /></linearGradient></defs>
        <CartesianGrid vertical={false} strokeDasharray="4 4" stroke="var(--border-subtle)" />
        <XAxis dataKey="month" axisLine={false} tickLine={false} tick={tick} tickMargin={8} minTickGap={20} tickFormatter={(month: string) => month.slice(2).replace('-', '/')} />
        <YAxis width={65} tick={tick} axisLine={false} tickLine={false} tickFormatter={moneyTick} domain={['auto', 'auto']} allowDecimals={false} />
        <Tooltip content={({ active, payload }) => {
          const point: AssetAnalysis['trend'][number] | undefined = payload?.[0]?.payload;
          return active && point && point.netWorthCents !== null ? <div className="insight-tooltip">
            <b>{point.month} · 净资产</b><strong>{formatCents(point.netWorthCents)}</strong>
            总资产 {formatCents(point.totalAssetsCents)}<br />待还 {formatCents(point.totalLiabilitiesCents)}
          </div> : null;
        }} />
        <Area dataKey="netWorthCents" type="monotone" stroke="var(--brand-primary)" strokeWidth={2.5} fill="url(#net-worth-fill)" isAnimationActive={false} dot={{ r: 2.5, fill: '#fff' }} activeDot={{ r: 4 }} />
      </AreaChart>
    </ResponsiveContainer></div>
  </CardSurface>;
}

type Editor = { action: 'add'; item?: undefined } | { action: 'edit' | 'value' | 'delete'; item: AssetItem };
const titles = { add: '新增持仓', edit: '编辑持仓', value: '更新市值', delete: '删除持仓' };
const currencyLabels = { CNY: 'CNY · 人民币', HKD: 'HKD · 港元', USD: 'USD · 美元' };
const choices = (labels: Record<string, string>) => Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>);

function HoldingDialog({ editor: { action, item }, onClose }: { editor: Editor; onClose: () => void }) {
  const { formatCents } = usePrivacy();
  const { data, updateData, notify, repository } = useLedger();
  const [currency, setCurrency] = useState(item?.currency ?? 'CNY');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const full = action === 'add' || action === 'edit';
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const form = new FormData(event.currentTarget);
    const text = (key: string) => String(form.get(key) ?? '').trim();
    try {
      const assets = [...(data.assets ?? [])];
      const index = assets.findIndex(row => row.id === item?.id);
      if (item && index < 0) throw new Error('该持仓已不存在，请关闭后重试');
      if (action === 'delete') assets.splice(index, 1);
      else {
        const updatedAt = repository.mode === 'demo' ? repository.today : shanghaiToday();
        const marketValueCents = parseMoneyToCents(text('value'));
        const updated: AssetItem = action === 'value' ? { ...assets[index], marketValueCents, updatedAt } : {
          id: item?.id ?? crypto.randomUUID(), name: text('name'), platform: text('platform'), currency,
          costCents: parseMoneyToCents(text('cost')), marketValueCents, category: text('category') as AssetItem['category'],
          riskLevel: text('risk') as AssetItem['riskLevel'], liquidity: text('liquidity') as AssetItem['liquidity'],
          updatedAt, note: text('note'), linkedBankAccountId: text('bank') || undefined,
        };
        if (!updated.name || !updated.platform) throw new Error('请填写持仓名称和托管平台');
        if (updated.linkedBankAccountId && (updated.category !== 'cash' || updated.currency !== 'CNY')) throw new Error('仅人民币现金存款可绑定银行账户');
        if (item) assets[index] = updated;
        else assets.push(updated);
      }
      const next = { ...data, assets };
      analyzeAssets(next, repository.currentMonth); // Validate original and aggregate amounts before persisting.
      await updateData(next);
      notify(`${titles[action]}成功，净资产已更新`);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败，请重试');
    } finally { setBusy(false); }
  };
  return <Modal title={titles[action]} onClose={onClose}>
    <form onSubmit={submit} className="space-y-4">
      {!full && item && <p className="break-words rounded-xl bg-slate-50 p-4 text-sm font-bold">{item.name} · {item.platform}<br />当前市值 {item.currency} {formatCents(item.marketValueCents).slice(1)}</p>}
      {action === 'delete' ? <p className="text-sm">确认删除该持仓？本月净资产将重新计算，历史月份保留。</p> : <>
        <div className="grid gap-4 sm:grid-cols-2">
          {full && <>
            <Field label="持仓名称"><input className={inputClass} required name="name" defaultValue={item?.name} /></Field>
            <Field label="托管平台"><input className={inputClass} required name="platform" defaultValue={item?.platform} /></Field>
            <Field label="资产类别"><select className={inputClass} name="category" defaultValue={item?.category}>{choices(ASSET_CATEGORIES)}</select></Field>
            <Field label="原币币种"><select className={inputClass} value={currency} onChange={e => setCurrency(e.target.value as AssetItem['currency'])}>{choices(currencyLabels)}</select></Field>
            <Field label="风险等级"><select className={inputClass} name="risk" defaultValue={item?.riskLevel}>{choices(RISK_LEVELS)}</select></Field>
            <Field label="流动性"><select className={inputClass} name="liquidity" defaultValue={item?.liquidity}>{choices(LIQUIDITY_LEVELS)}</select></Field>
            <Field label={`投入成本（${currency}）`}><input className={inputClass} required name="cost" inputMode="decimal" defaultValue={item ? item.costCents / 100 : ''} /></Field>
          </>}
          <Field label={`当前市值（${currency}）`}><input className={inputClass} required name="value" inputMode="decimal" defaultValue={item ? item.marketValueCents / 100 : ''} /></Field>
        </div>
        <p className="insight-caption">按原币填写，最多两位小数。固定折算：1 {currency} = {formatCents(CNY_RATES[currency])} 人民币。</p>
        {full && !!data.bankAccounts?.length && <Field label="绑定银行账户（仅人民币现金）" hint="绑定后仅使用银行实时余额参与汇总，该持仓的手工估值不再叠加。">
          <select name="bank" className={inputClass} defaultValue={item?.linkedBankAccountId ?? ''}><option value="">独立持仓</option>
            {data.bankAccounts.map(bank => <option key={bank.id} value={bank.id}>{bank.alias} · {bank.last4}</option>)}</select></Field>}
        {full && <Field label="备注（选填）"><textarea name="note" className={inputClass} defaultValue={item?.note} /></Field>}
      </>}
      {error && <p role="alert" className="break-all text-sm font-bold text-red-600">{error}</p>}
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>取消</Button>
        <Button type="submit" disabled={busy} variant={action === 'delete' ? 'danger' : 'primary'}>{action === 'delete' ? '确认删除' : '保存'}</Button>
      </div>
    </form>
  </Modal>;
}

function Holdings({ report, open }: { report: AssetAnalysis; open: (editor: Editor) => void }) {
  const { formatCents, text } = usePrivacy();
  const originalMoney = (cents: number) => formatCents(cents).slice(1);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [risk, setRisk] = useState('');
  const [liquidity, setLiquidity] = useState('');
  const rows = report.holdings.filter(item => (!category || item.category === category) && (!risk || item.riskLevel === risk)
    && (!liquidity || item.liquidity === liquidity) && `${item.name} ${item.platform} ${item.currency}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <CardSurface className="insight-panel">
    <div className="flex flex-wrap items-baseline justify-between gap-2"><h2>持仓明细 · {rows.length} / {report.holdings.length}</h2>
      <p className="text-xs font-semibold text-slate-500">独立持仓筛选市值 {formatCents(rows.reduce((sum, row) => sum + (row.mirrored ? 0 : row.valueCnyCents), 0))} · 含银行全部成本 {formatCents(report.totalCostCents)}</p></div>
    <div className="my-4 grid grid-cols-2 gap-2 md:grid-cols-5">
      <input type="search" className={cn(inputClass, 'col-span-2')} aria-label="搜索持仓" placeholder="名称、平台或币种" value={query} onChange={e => setQuery(e.target.value)} />
      <select className={inputClass} aria-label="筛选类别" value={category} onChange={e => setCategory(e.target.value)}><option value="">全部类别</option>{choices(ASSET_CATEGORIES)}</select>
      <select className={inputClass} aria-label="筛选风险" value={risk} onChange={e => setRisk(e.target.value)}><option value="">全部风险</option>{choices(RISK_LEVELS)}</select>
      <select className={inputClass} aria-label="筛选流动性" value={liquidity} onChange={e => setLiquidity(e.target.value)}><option value="">全部流动性</option>{choices(LIQUIDITY_LEVELS)}</select>
      <button className="text-xs font-semibold text-brand md:hidden" onClick={() => { setQuery(''); setCategory(''); setRisk(''); setLiquidity(''); }}>清空筛选</button>
    </div>
    {rows.length ? <table className="holding-table w-full text-left text-sm">
      <thead className="bg-slate-50 text-xs text-slate-500"><tr><th>持仓 / 托管平台</th><th>类别 / 风险与流动性</th><th>成本 / 市值（原币）</th><th>折合市值 / 占比</th><th>浮动盈亏 / 收益率</th><th>更新与管理</th></tr></thead>
      <tbody className="divide-y divide-slate-100">{rows.map(item => <tr key={item.id} className="hover:bg-slate-50/60">
        <td><b>{item.name}</b><p className="insight-caption">{item.platform} · {item.currency}</p>{item.note && <p className="insight-caption">{text(item.note)}</p>}</td>
        <td><Badge tone="blue">{ASSET_CATEGORIES[item.category]}</Badge><p className="insight-caption">{RISK_LEVELS[item.riskLevel]} · {LIQUIDITY_LEVELS[item.liquidity]}</p></td>
        <td><span className="text-xs text-slate-500">成本 {originalMoney(item.costCents)}</span><p>市值 {originalMoney(item.marketValueCents)}</p></td>
        <td>{item.mirrored ? <Link to={`/accounts?account=${encodeURIComponent(item.linkedBankAccountId!)}`} className="font-bold text-brand">银行已计入 ↗</Link> : <><b>{formatCents(item.valueCnyCents)}</b><p className="insight-caption">占比 {percent(report.totalAssetsCents ? item.valueCnyCents / report.totalAssetsCents : 0)}</p></>}</td>
        <td className={item.profitCents < 0 ? 'text-rose-700' : 'text-emerald-700'}><span className="block text-xs lg:hidden">浮动盈亏</span><b>{formatCents(item.profitCents, true)}</b><p className="text-xs">{rate(item.returnRate)}</p></td>
        <td><p className="mb-1 text-xs text-slate-500">更新于 {item.updatedAt.slice(0, 10)}</p>
          <div className="flex flex-wrap items-center gap-3 text-xs font-bold">
            <button className="text-brand" onClick={() => open({ action: 'value', item })}>更新市值</button>
            <button onClick={() => open({ action: 'edit', item })}>编辑</button>
            <button className="flex items-center gap-1 text-red-600" onClick={() => open({ action: 'delete', item })}><Trash2 size={13} />删除</button>
          </div></td>
      </tr>)}</tbody>
    </table> : <EmptyState title={report.holdings.length ? '没有匹配的持仓' : '还没有持仓'} detail="调整筛选条件或点击新增持仓，记录存款、证券和理财。" />}
    <p className="insight-caption">折合市值及盈亏统一按固定参考汇率计算：1 USD = {formatCents(CNY_RATES.USD)}，1 HKD = {formatCents(CNY_RATES.HKD)}。收益率 = 浮动盈亏 ÷ 投入成本。</p>
  </CardSurface>;
}

export function AssetsPage() {
  const { data, repository } = useLedger();
  const [params] = useSearchParams();
  const [editor, setEditor] = useState<Editor | undefined>(() => {
    const item = data.assets?.find(row => row.id === params.get('value'));
    return item ? { action: 'value', item } : undefined;
  });
  const month = repository.currentMonth;
  const report = useMemo(() => analyzeAssets(data, month), [data, month]);
  return <div className="insights">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="mb-1 text-[11px] font-extrabold uppercase tracking-[.18em] text-brand">Family portfolio</p><h1 className="text-3xl font-black tracking-tight">资产与净资产</h1></div>
      <Button onClick={() => setEditor({ action: 'add' })}><Plus size={16} />新增持仓</Button>
    </div>
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(340px,1fr)]"><AssetHero report={report} /><AssetHealth report={report} /></div>
    <WealthBridge month={month} />
    <div className="insight-pair"><AllocationPanel report={report} /><WorthTrend report={report} /></div>
    <PolicyPanel report={report} />
    <Holdings report={report} open={setEditor} />
    {editor && <HoldingDialog editor={editor} onClose={() => setEditor(undefined)} />}
  </div>;
}
