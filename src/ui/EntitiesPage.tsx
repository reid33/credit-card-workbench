import { useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, Baby, Box, Gift, Heart, House, Plus, UserRound, UsersRound } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { addSubject, analyzeEntities, BENEFICIARY_LABELS, CAR_CATEGORIES, formatCents, NATURE_LABELS, spendingAccounts, type Beneficiary } from '../domain';
import { cardLabel, Change, Meter, moneyTick, percent, tick } from './analyticsCharts';
import { Badge, Button, CardSurface, cn, Field, inputClass, Modal, StatusBadge } from './components';
import { useLedger } from './context';
import { WorkLedger } from './WorkLedger';

type Entity = ReturnType<typeof analyzeEntities>['entities'][number];
const peopleIcons = { self: UserRound, spouse: Heart, child: Baby, elder: UsersRound, family: House, social: Gift };
const colors = ['#4d6de3', '#19ad96', '#eaa149', '#9b72db', '#e67683', '#298ec1', '#778eaa', '#516273'];
const carColors: Record<string, string> = { '油费/充电': '#39c6b5', 车险: '#648afa', 保养维修: '#f6b654', 停车过路: '#ac8df5', '洗车/其他': '#f07d91' };
const segmentColor = (label: string, index: number) => carColors[label] ?? colors[index];

function CarIllustration() {
  return <svg viewBox="0 0 420 154" className="mx-auto w-full max-w-[390px]" role="img" aria-label="银蓝色家用车侧面插画">
    <defs>
      <linearGradient id="car-body" x2="0" y2="1"><stop stopColor="#fff" /><stop offset=".49" stopColor="#bad9ff" /><stop offset=".55" stopColor="#78a4e1" /><stop offset="1" stopColor="#d2eaff" /></linearGradient>
      <linearGradient id="car-glass" x2="1" y2=".6"><stop stopColor="#6590c1" /><stop offset="1" stopColor="#0d2247" /></linearGradient>
      <g id="car-wheel"><circle r="28" fill="#121f37" stroke="#435a76" strokeWidth="2" /><circle r="19" fill="#354d6b" stroke="#c4dbf7" strokeWidth="3" />
        {[0, 45, 90, 135].map(angle => <path key={angle} d="M-2 -17L2 -17L1 17H-1Z" fill="#a4c1e0" transform={`rotate(${angle})`} />)}<circle r="6" fill="#dbeafe" /></g>
    </defs>
    <ellipse cx="210" cy="139" rx="194" ry="9" fill="#07192e" opacity=".55" />
    <path d="M24 105L30 67Q32 57 52 53L98 27Q113 18 170 17L212 18Q244 20 302 60L366 70Q394 74 399 93L398 111Q386 120 356 120H47Q22 119 24 105Z" fill="url(#car-body)" />
    <path d="M58 56L111 29Q120 24 170 24L177 59Z M184 24L212 25Q240 27 286 60L191 59Z" fill="url(#car-glass)" stroke="#1d365c" strokeWidth="3" />
    <path d="M117 28L107 56M182 61L184 105M274 62L276 101M83 65L125 103L286 101" fill="none" stroke="#507bb3" opacity=".8" strokeWidth="1.5" />
    <path d="M34 75Q222 69 374 77M123 110H290" fill="none" stroke="#eff9ff" strokeWidth="2" />
    <path d="M32 66L72 68L58 80H29" fill="#fc7181" /><path d="M351 74L385 79L393 89L370 87Z" fill="#f2fdff" />
    <path d="M40 112H364L397 102V114L366 123H50Z" fill="#284065" /><path d="M111 70H129M201 70H219" stroke="#4e79a7" strokeWidth="4" strokeLinecap="round" />
    <path d="M254 56Q271 45 281 56L279 63H261Z" fill="#abcdf4" stroke="#44648e" />
    <use href="#car-wheel" x="88" y="111" /><use href="#car-wheel" x="328" y="111" />
  </svg>;
}

function CarCard({ item, year, active, select }: { item: Entity; year: number; active: boolean; select: () => void }) {
  return <button onClick={select} aria-pressed={active} className={cn('flex min-w-0 flex-col justify-between rounded-2xl bg-gradient-to-br from-[#122040] via-[#1e3971] to-[#1e587c] p-5 text-left text-white shadow-card', active && 'ring-2 ring-brand ring-offset-2')}>
    <span className="flex items-center justify-between text-lg font-black">我的爱车 <ArrowUpRight size={18} /></span>
    <CarIllustration />
    <span className="text-xs text-blue-100">{year} 年养车花费 · 占全年 {percent(item.share)}</span>
    <strong className="my-1 block break-all text-3xl font-black">{formatCents(item.amountCents)}</strong>
    <span className="text-xs text-blue-100">历年累计 {formatCents(item.lifetimeCents)}</span>
    <span className="mb-2 mt-4 flex h-2 w-full overflow-hidden rounded-full bg-white/15">
      {item.categories.map((row, i) => <span key={row.label} style={{ width: `${row.share * 100}%`, backgroundColor: segmentColor(row.label, i) }} />)}
    </span>
    <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs">{item.categories.map((row, i) => <span key={row.label} className="flex items-center gap-1">
      <i className="insight-dot" style={{ background: segmentColor(row.label, i) }} />{row.label} {percent(row.share)}
    </span>)}</span>
  </button>;
}

function SubjectCard({ item, active, select }: { item: Entity; active: boolean; select: () => void }) {
  const Icon = item.physical ? Box : peopleIcons[item.id as Beneficiary];
  return <button onClick={select} aria-pressed={active} className={cn('flex min-w-0 flex-col justify-between gap-3 rounded-2xl border p-4 text-left shadow-card transition hover:border-brand',
    active ? 'border-brand bg-indigo-50' : 'border-slate-200 bg-white')}>
    <span className="flex items-center gap-2 text-sm font-bold"><Icon size={17} className="shrink-0 text-brand" /><span className="break-all">{item.name}</span></span>
    <strong className="break-all text-lg font-black sm:text-xl">{formatCents(item.amountCents)}</strong>
    <span className="w-full"><span className="mb-2 flex flex-wrap justify-between gap-1 text-xs text-slate-500"><span>{item.transactions.length} 笔</span>{percent(item.share)}</span>
      <Meter share={item.share} color={item.physical ? '#149d84' : '#4861db'} /></span>
    <span className="break-all text-xs text-slate-500">累计 {formatCents(item.lifetimeCents)}</span>
  </button>;
}

function SubjectDetails({ item, year }: { item: Entity; year: number }) {
  const { data } = useLedger();
  const [month, setMonth] = useState('');
  const rows = item.transactions.filter(row => row.transactionDate.startsWith(month));
  return <div id="entity-detail" className="min-w-0 scroll-mt-36 space-y-5">
    <CardSurface className="insight-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="break-all">{item.name} · 年度对比</h2>
        <div className="flex flex-wrap items-center gap-3 text-sm"><b className="text-brand">{year} 年 {formatCents(item.amountCents)}</b><span className="text-slate-500">{year - 1} 年 {formatCents(item.previousCents)}</span>
          <b>同比 {formatCents(item.changeCents, true)}</b><Change value={item} /></div>
      </div>
      <div className="mt-5 grid gap-6 lg:grid-cols-[minmax(0,1.8fr)_minmax(280px,1fr)]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600"><h3>分月消费</h3>
            <span><i className="insight-dot bg-brand" /> {year}</span><span><i className="insight-dot bg-slate-300" /> {year - 1}</span>点击月份筛选明细</div>
          <div className="mt-4 h-64"><ResponsiveContainer width="100%" height="100%">
            <BarChart data={item.series} className="cursor-pointer" onClick={state => { if (state?.activeLabel) setMonth(state.activeLabel === month ? '' : String(state.activeLabel)); }}>
              <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#e5eaf3" />
              <XAxis dataKey="month" interval={0} tick={tick} axisLine={false} tickLine={false} tickFormatter={(key: string) => String(Number(key.slice(-2)))} />
              <YAxis tick={tick} width={54} tickFormatter={moneyTick} axisLine={false} tickLine={false} />
              <Tooltip formatter={value => formatCents(Number(value))} />
              <Bar dataKey="amountCents" name={`${year} 年`} fill="#3655d8" maxBarSize={26} radius={[3, 3, 0, 0]} isAnimationActive={false} />
              <Bar dataKey="previousCents" name={`${year - 1} 年`} fill="#cbd5e1" maxBarSize={26} radius={[3, 3, 0, 0]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer></div>
        </div>
        <div><h3>{year} 年 · {item.id === 'car' ? '养车细分' : '消费分类'}占比</h3>
          {item.categories.map((row, i) => <div key={row.label} className="mt-4 text-xs">
            <p className="mb-2 flex flex-wrap gap-2"><b>{row.label}</b><b className="ml-auto">{formatCents(row.amountCents)}</b>{percent(row.share)}</p>
            <Meter share={row.share} color={segmentColor(row.label, i)} />
          </div>)}
          {!item.categories.length && <p className="insight-caption">本年暂无已确认消费。</p>}
        </div>
      </div>
    </CardSurface>
    <CardSurface className="insight-panel">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2>明细流水 · {rows.length} 笔</h2>
        <select aria-label="筛选明细月份" className="rounded-lg border border-slate-200 p-2 text-sm" value={month} onChange={e => setMonth(e.target.value)}>
          <option value="">{year} 年全部月份</option>{item.series.map(point => <option key={point.month}>{point.month}</option>)}
        </select>
      </div>
      <div className="mt-3 divide-y divide-slate-100">{rows.map(row => <Link key={row.id} to={`/ledger?transaction=${encodeURIComponent(row.id)}`}
        className="flex flex-wrap items-center gap-3 py-3 text-sm hover:text-brand">
        <div className="min-w-0"><b className="break-all">{row.merchant}</b><p className="insight-caption">{row.transactionDate} · {cardLabel(spendingAccounts(data).find(card => card.id === row.cardId))}</p></div>
        <Badge>{row.category}</Badge>{row.carCategory && <Badge tone="blue">{CAR_CATEGORIES[row.carCategory]}</Badge>}
        <span className="text-xs text-slate-500">{BENEFICIARY_LABELS[row.beneficiary]} · {NATURE_LABELS[row.spendingNature]}</span>
        <StatusBadge status={row.reviewStatus} /><strong className="ml-auto flex items-center gap-1">{formatCents(row.amountCents)}<ArrowUpRight size={15} /></strong>
      </Link>)}</div>
      {!rows.length && <p className="insight-caption">暂无匹配流水，可在<Link className="font-bold text-brand" to="/ledger">消费流水</Link>中指认人物或实物主体。</p>}
    </CardSurface>
  </div>;
}

function PersonalSubjects() {
  const { data, repository, updateData, notify } = useLedger();
  const [params, setParams] = useSearchParams();
  const currentYear = Number(repository.currentMonth.slice(0, 4));
  const years = [...new Set([currentYear, currentYear - 1, ...data.transactions.filter(row => row.type === 'expense' && !row.isWorkAdvance)
    .map(row => Number(row.transactionDate.slice(0, 4)))])].sort((a, b) => b - a);
  const year = years.find(key => String(key) === params.get('year')) ?? currentYear;
  const basis = params.get('basis') === 'net' ? 'net' : 'gross';
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const { entities, annualCents } = useMemo(() => analyzeEntities(data, year, basis), [data, year, basis]);
  const car = entities.find(item => item.id === 'car')!;
  const selected = entities.find(item => item.id === params.get('subject')) ?? car;
  function update(key: string, value: string) {
    const next = new URLSearchParams(params);
    next.set(key, value);
    setParams(next, { replace: true });
    if (key === 'subject') requestAnimationFrame(() => document.getElementById('entity-detail')?.scrollIntoView({ block: 'start' }));
  }
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '');
    setBusy(true);
    try {
      const id = crypto.randomUUID();
      await updateData(addSubject(data, { name, id }));
      setCreating(false);
      update('subject', id);
      notify('已新增实物主体，可在消费流水中指认');
    } catch (error) { notify(error instanceof Error ? error.message : '保存失败', 'error'); }
    finally { setBusy(false); }
  }
  return <>
    <div className="insight-toolbar">
      <select className="rounded-lg border border-slate-200 p-2" aria-label="统计年份" value={year} onChange={e => update('year', e.target.value)}>
        {years.map(value => <option key={value} value={value}>{value} 年</option>)}
      </select>
      <div className="insight-toggle"><button aria-pressed={basis === 'gross'} onClick={() => update('basis', 'gross')}>消费毛额</button><button aria-pressed={basis === 'net'} onClick={() => update('basis', 'net')}>退款后净额</button></div>
      <span className="text-slate-600">全年个人及家庭消费 <b className="text-brand">{formatCents(annualCents)}</b></span>
      <Button className="ml-auto" onClick={() => setCreating(true)}><Plus size={16} />新增实物主体</Button>
    </div>
    <p className="insight-caption">按交易日统计，剔除单位垫付。实物主体可与人物重叠，占比均以所选年度消费为分母；累计覆盖账本全部年份。点击卡片下钻。</p>
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <CarCard item={car} year={year} active={selected === car} select={() => update('subject', 'car')} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{entities.filter(item => !item.physical).map(item =>
        <SubjectCard key={item.id} item={item} active={item === selected} select={() => update('subject', item.id)} />)}</div>
    </div>
    {!!data.subjects?.length && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{entities.filter(item => item.physical && item !== car).map(item =>
      <SubjectCard key={item.id} item={item} active={item === selected} select={() => update('subject', item.id)} />)}</div>}
    <SubjectDetails key={`${selected.id}-${year}`} item={selected} year={year} />
    {creating && <Modal title="新增实物主体" onClose={() => setCreating(false)}><form onSubmit={create} className="space-y-4">
      <Field label="主体名称" hint="添加后，可在新增、指认消费或分类学习规则中选择。"><input className={inputClass} name="name" required maxLength={30} placeholder="例如：通勤自行车" /></Field>
      <Button disabled={busy} type="submit">保存主体</Button>
    </form></Modal>}
  </>;
}

export function EntitiesPage() {
  const [params] = useSearchParams();
  const work = params.get('tab') === 'work';
  return <div className="insights">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="mb-1 text-[11px] font-extrabold uppercase tracking-[.18em] text-brand">People &amp; projects</p><h1 className="text-3xl font-black tracking-tight">主体账本</h1></div>
      <nav className="flex rounded-xl bg-slate-200/70 p-1 text-sm font-bold text-slate-600" aria-label="主体账本">
        <Link to="/entities" aria-current={!work ? 'page' : undefined} className={cn('rounded-lg px-3 py-2', !work && 'bg-white text-brand shadow-sm')}>人物与实物</Link>
        <Link to="/entities?tab=work" aria-current={work ? 'page' : undefined} className={cn('rounded-lg px-3 py-2', work && 'bg-white text-brand shadow-sm')}>单位往来专项</Link>
      </nav>
    </div>
    {work ? <WorkLedger /> : <PersonalSubjects />}
  </div>;
}
