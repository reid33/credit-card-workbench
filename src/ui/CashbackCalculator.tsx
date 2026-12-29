import { useMemo, useState } from 'react';
import { ArrowRightLeft, Sparkles } from 'lucide-react';
import { MOBILE_2027, parseMoneyToCents, PULSE_CLASSIC, recommendCards, scenarioMatrix, SCENE_KEYS, SCENES,
  type Bonus, type Purchase, type RewardPlan, type Scene } from '../domain';
import { Badge, Button, CardSurface, cn, Field, inputClass, Progress, SectionHeading, TableWrap } from './components';
import { AnimatedMoney } from './AnimatedMoney';
import { CardEntry, cents, field, NumberInput } from './CardEntry';
import { ManualExpense } from './CategoryTools';
import { useLedger } from './context';

const channels = ['扫码支付', '电子钱包', '感应支付', '直接刷卡'] as const;
import { usePrivacy } from './privacy';
const rate = (value: number) => `${(value * 100).toFixed(2)}%`;
const sceneOptions = SCENE_KEYS.map(key => <option key={key} value={key}>{SCENES[key].label}</option>);
type Quote = ReturnType<typeof recommendCards>['ranking'][number];

function LayerFields({ layer, name, label }: { layer: Bonus; name: string; label: string }) {
  return <fieldset className="grid gap-3 rounded-xl bg-slate-50 p-3 sm:col-span-2 sm:grid-cols-4">
    <legend className="text-sm font-bold text-brand">{label} · 港元</legend>
    <NumberInput name={`${name}Rate`} label="加码（%）" value={layer.rateBps / 100} />
    <Field label="封顶口径"><select name={`${name}Kind`} defaultValue={layer.capKind} className={inputClass}>
      <option value="spend">签账额</option><option value="reward">回赠额</option></select></Field>
    <NumberInput name={`${name}Limit`} label="上限" value={layer.limitCents / 100} />
    <NumberInput name={`${name}Used`} label="本期已用" value={layer.usedCents / 100} />
  </fieldset>;
}

function PlanEditor({ close }: { close: () => void }) {
  const { data } = useLedger();
  const active = data.cards.filter(card => card.status === 'active');
  const [id, setId] = useState(active[0].id);
  const [preset, setPreset] = useState('saved');
  const card = active.find(item => item.id === id)!;
  const plan: RewardPlan = preset === 'saved' && card.rewardPlan ? card.rewardPlan : {
    scene: 'all', baseBps: PULSE_CLASSIC.baseBps, world: PULSE_CLASSIC.world,
    mobile: preset === 'monthly' ? MOBILE_2027 : PULSE_CLASSIC.mobile, walletFeeBps: 300, fxBps: 0, pointsPerYuan: 0,
  };
  return <CardEntry key={`${id}:${preset}`} title="刷卡规则与额度" close={close} build={form => {
    const layer = (name: string): Bonus => ({ capKind: field(form, `${name}Kind`) as Bonus['capKind'], rateBps: cents(form, `${name}Rate`),
      limitCents: cents(form, `${name}Limit`), usedCents: cents(form, `${name}Used`) });
    const rewardPlan: RewardPlan = { baseBps: cents(form, 'base'), scene: field(form, 'scene') as RewardPlan['scene'], world: layer('world'),
      mobile: layer('mobile'), pointsPerYuan: Number(field(form, 'points')), walletFeeBps: cents(form, 'walletFee'), fxBps: cents(form, 'fxFee') };
    return { ...data, cards: data.cards.map(row => row.id === id ? { ...row, rewardPlan } : row) };
  }}>
    <Field label="选择卡片"><select className={inputClass} value={id} onChange={e => { setId(e.target.value); setPreset('saved'); }}>
      {active.map(row => <option key={row.id} value={row.id}>{row.cardName} · {row.last4}</option>)}
    </select></Field>
    <Field label="参数模板"><select className={inputClass} value={preset} onChange={e => setPreset(e.target.value)}>
      <option value="saved">{card.rewardPlan ? '已存规则' : '未设置 · 经典模拟值'}</option><option value="classic">经典模拟 · 签账封顶</option><option value="monthly">月回赠封顶 · 2.6%</option>
    </select></Field>
    <NumberInput name="base" label="基础返现（%）" value={plan.baseBps / 100} />
    <Field label="适用加码场景"><select name="scene" defaultValue={plan.scene} className={inputClass}><option value="all">全部场景</option>{sceneOptions}</select></Field>
    <LayerFields name="world" label="场景加码" layer={plan.world} />
    <LayerFields name="mobile" label="移动支付加码（直接刷卡除外）" layer={plan.mobile} />
    <NumberInput name="walletFee" label="扫码 / 钱包超 ¥200 整笔费率（%）" value={plan.walletFeeBps / 100} />
    <NumberInput name="fxFee" label="外币成本（%）" value={plan.fxBps / 100} />
    <NumberInput name="points" integer label="每满 1 元积多少分" value={plan.pointsPerYuan} />
    <p className="text-xs leading-5 text-slate-500">按首个关联积分池估值，未关联按零计。额度由个人按活动周期手工更新，测算不消耗额度。无加码可将比例设为零。</p>
  </CardEntry>;
}

function QuoteDetail({ quote, book }: { quote: Quote; book: () => void }) {
  const { formatCents } = usePrivacy();
  const hk = (cents: number) => formatCents(cents).replace('¥', 'HK$');
  return <div className="space-y-4">
    <div className="rounded-2xl bg-navy p-5 text-white shadow-card">
      <div className="flex flex-wrap justify-between gap-2 text-sm font-bold"><span className="flex items-center gap-2"><Sparkles size={17} />{quote.netCents < 0 ? '损失较低' : '首选'} · {quote.name}</span><span>{rate(quote.netRate)}</span></div>
      <p className="my-4 break-all text-3xl font-black"><AnimatedMoney cents={quote.netCents} signed /></p>
      <div className="grid grid-cols-2 gap-3 border-t border-white/20 pt-4 text-xs sm:grid-cols-4">
        {([['返现', quote.grossRmbCents], ['可兑积分', quote.pointsCents], ['通道费', -quote.feeRmbCents], ['外币成本', -quote.fxCostCents]] as const).map(([label, amount]) =>
          <div key={label}>{label}<b className="mt-1 block break-all text-sm">{formatCents(amount, true)}</b></div>)}
      </div>
      {quote.netCents < 0 && <p role="alert" className="mt-3 text-sm font-bold text-amber-100">可用卡片均为负收益，可复核支付渠道和手续费。</p>}
      <button className="mt-5 rounded-xl bg-white px-4 py-2 text-sm font-bold text-brand" onClick={book}>记下本次消费</button>
    </div>
    <CardSurface className="space-y-3 text-sm">
      <h3 className="font-extrabold">为什么选这张卡 · 三层返现与积分</h3>
      <div className="flex justify-between gap-2"><span>基础回赠 · {quote.card.rewardPlan!.baseBps / 100}%</span><b>{hk(quote.baseHkdCents)}</b></div>
      {([['场景加码', quote.world], ['移动加码', quote.mobile]] as const).map(([label, layer]) => <div key={label} className="space-y-2">
        <div className="flex justify-between gap-2"><span>{label} · {layer ? `${layer.rateBps / 100}%` : '不适用'}</span><b>{hk(layer?.rewardHkdCents ?? 0)}</b></div>
        {layer && !!layer.rateBps && <><Progress value={layer.progress * 100} color={layer.capped ? 'bg-amber-500' : 'bg-mint'} />
          <p className="text-xs text-slate-500">{layer.capKind === 'reward' ? '回赠' : '签账'}可用 {hk(layer.availableCents)} → 剩余 {hk(layer.remainingCents)} {layer.capped && '· 超限部分无加码'}</p></>}
      </div>)}
      <p className="border-t border-slate-100 pt-3 text-xs leading-5 text-slate-600">{quote.pool ? `${quote.pool.programName} · 新增 ${quote.earnedPoints} 分，按每 ${quote.pool.redeemStepPoints} 分整步折算，零散积分与旧余额不计入本笔。` : '未关联积分池，本笔积分按零估算。'}</p>
    </CardSurface>
  </div>;
}

export function CashbackCalculator() {
  const { formatCents, text } = usePrivacy();
  const hk = (cents: number) => formatCents(cents).replace('¥', 'HK$');
  const { data, repository } = useLedger();
  const today = repository.today;
  const [amount, setAmount] = useState('80');
  const [scene, setScene] = useState<Scene>('small');
  const [currency, setCurrency] = useState<Purchase['currency']>('RMB');
  const [fx, setFx] = useState('0.92');
  const [channel, setChannel] = useState<Purchase['channel']>('扫码支付');
  const [editing, setEditing] = useState(false);
  const [booking, setBooking] = useState(false);
  const active = data.cards.filter(card => card.status === 'active');
  const matrix = useMemo(() => scenarioMatrix(data, today), [data, today]);
  let result: ReturnType<typeof recommendCards> | undefined;
  let error = '';
  try {
    result = recommendCards(data, { amountCents: parseMoneyToCents(amount), scene, currency, channel, rmbPerHkd: Number(fx) }, today);
  } catch (reason) { error = reason instanceof Error ? reason.message : '请检查金额和汇率'; }
  const best = result?.first;
  return <div className="space-y-5">
    <CardSurface>
      <SectionHeading title="场景刷卡推荐矩阵" description="按示例金额及 1 HKD = ¥0.92 速查，点击场景带入下方测算。只比较已设置规则的在用卡。"
        action={<Button disabled={!active.length} onClick={() => setEditing(true)}>设置规则与额度</Button>} />
      <TableWrap><table className="w-full min-w-[800px] text-left text-sm"><thead className="text-xs text-slate-500"><tr>
        {['场景 / 示例金额', '首选卡', '预计净收益率', '备选卡', '避坑提示'].map(label => <th key={label} className="pb-2">{label}</th>)}
      </tr></thead><tbody className="divide-y divide-slate-100">{matrix.map(row => <tr className={cn(scene === row.scene && 'bg-indigo-50/70')} key={row.scene}>
        <td className="py-3"><button className="text-left font-bold text-brand" onClick={() => {
          setScene(row.scene); setCurrency(row.currency); setChannel(row.channel); setAmount(String(row.amountCents / 100)); setFx('0.92');
        }}>{row.label} ↘<span className="mt-1 block text-xs font-normal text-slate-500">{row.channel} · {row.currency === 'HKD' ? hk(row.amountCents) : formatCents(row.amountCents)}</span></button></td>
        <td className="font-bold">{row.first?.name ?? '—'}</td><td className={cn('font-black', row.first?.netCents < 0 ? 'text-red-700' : 'text-emerald-700')}>{row.first ? rate(row.first.netRate) : '—'}</td>
        <td>{row.backup?.name ?? '—'}</td><td className="max-w-48 text-xs text-amber-800">{text(row.pitfall)}</td>
      </tr>)}</tbody></table></TableWrap>
      {active.length !== matrix[0].ranking.length && <p className="mt-3 text-xs text-amber-700">{active.length - matrix[0].ranking.length} 张卡尚未设置规则，暂未参与推荐。</p>}
    </CardSurface>
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <div className="min-w-0 space-y-4">
        <CardSurface>
          <h2 className="mb-4 font-extrabold">单笔实时测算</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="消费金额"><input className={inputClass} type="number" min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} /></Field>
            <Field label="币种"><select className={inputClass} value={currency} onChange={e => setCurrency(e.target.value as Purchase['currency'])}><option>RMB</option><option>HKD</option></select></Field>
            <Field label="支付渠道"><select className={inputClass} value={channel} onChange={e => setChannel(e.target.value as Purchase['channel'])}>{channels.map(name => <option key={name}>{name}</option>)}</select></Field>
            <Field label="消费场景"><select className={inputClass} value={scene} onChange={e => setScene(e.target.value as Scene)}>{sceneOptions}</select></Field>
            <Field label="汇率 · 1 HKD 兑 RMB"><input type="number" min="0.000001" step="0.000001" className={inputClass} value={fx} onChange={e => setFx(e.target.value)} /></Field>
            {best && <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-brand">{formatCents(best.amountRmbCents)} <ArrowRightLeft size={15} /> {hk(best.amountHkdCents)}</p>}
          </div>
          <p className="mt-4 text-xs leading-5 text-slate-500">预计净收益 = 返现 + 可兑现积分估值 − 通道手续费 − 外币成本。可用额度按信用额度减已知待还款估算。</p>
        </CardSurface>
        {result && !!result.ranking.length && <CardSurface><h3 className="font-extrabold">逐卡比较 · 入选与落选原因</h3>
          {result.ranking.map(row => <div key={row.card.id} className="mt-3 border-t border-slate-100 pt-3 text-sm">
            <div className="flex flex-wrap items-center gap-2"><b>{row.name}</b>{row === best && <Badge tone="green">净收益最高</Badge>}
              <b className={cn('ml-auto', row.netCents < 0 && 'text-red-700')}>{formatCents(row.netCents, true)}</b></div>
            <p className="mt-1 text-xs leading-5 text-slate-500">{text(row.reasons.join(' · ')) || '满足条件，按净收益排序'} · 费用 {formatCents(row.feeRmbCents + row.fxCostCents)}</p>
          </div>)}
        </CardSurface>}
      </div>
      <div className="min-w-0" aria-live="polite">{best ? <QuoteDetail quote={best} book={() => setBooking(true)} />
        : <CardSurface><p role="alert" className="text-sm text-amber-800">{error || (!active.length ? '请先新增信用卡。' : result?.pitfall)}</p></CardSurface>}</div>
    </div>
    {editing && <PlanEditor close={() => setEditing(false)} />}
    {booking && best && <ManualExpense onClose={() => setBooking(false)} initial={{ cardId: best.card.id, amountCents: best.amountRmbCents,
      category: SCENES[scene].category, scene: SCENES[scene].label, date: today, note: `${SCENES[scene].label} · ${channel} · ${currency} ${amount}` }} />}
  </div>;
}
