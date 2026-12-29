import { useState } from 'react';
import { AlertTriangle, ArrowRightLeft, Coins, Sparkles } from 'lucide-react';
import {
  compareCashback, formatCents, GENERIC_CARDS, MOBILE_2027, parseMoneyToCents, PULSE_CLASSIC,
  type Bonus, type PaymentChannel, type Purchase,
} from '../domain';
import { Badge, CardSurface, cn, Field, inputClass, Progress } from './components';

const hk = (cents: number) => formatCents(cents).replace('¥', 'HK$');
const channels: PaymentChannel[] = ['云闪付', 'Apple Pay', '微信', '支付宝'];
const presets = { classic: '经典版 +2.0%', reference: '2027 新规参考 +2.6%', custom: '自定义' };
type Quote = ReturnType<typeof compareCashback>[number];

function NumberField({ label, value, onChange, step = '0.01' }: {
  label: string; value: string; onChange: (value: string) => void; step?: string;
}) {
  return <Field label={label}><input type="number" min="0" step={step} className={inputClass} value={value}
    onChange={event => onChange(event.target.value)} /></Field>;
}

function BonusProgress({ layer }: { layer?: Quote['world'] }) {
  if (!layer) return null;
  return <div className="mt-4 space-y-2 text-xs text-slate-500">
    <div className="flex flex-wrap justify-between gap-1"><span>本笔前可用 {hk(layer.availableCents)}</span>
      <b className="text-brand">本笔后剩余 {hk(layer.remainingCents)}</b></div>
    <Progress value={layer.progress * 100} color={layer.capped ? 'bg-amber-500' : 'bg-brand'} />
    <p>{layer.capKind === 'reward' ? '回赠' : '签账'}上限 {hk(layer.limitCents)} · 已用 {(layer.progress * 100).toFixed(1)}%
      {layer.capped && <strong className="ml-2 text-amber-700">超出部分不享此项加码</strong>}</p>
  </div>;
}

function Results({ pulse, ranking, channel }: { pulse: Quote; ranking: Quote[]; channel: PaymentChannel }) {
  const max = Math.max(1, ...ranking.map(item => Math.abs(item.netRmbCents)));
  return <div className="min-w-0 space-y-4 lg:sticky lg:top-32 xl:top-24" aria-live="polite">
    <div className="rounded-2xl bg-gradient-to-br from-[#172d72] via-[#324bc0] to-[#546ce1] p-5 text-white shadow-card sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-bold">
        <span className="flex items-center gap-2"><Sparkles size={17} />Pulse · 预计净收益</span>
        <span className="rounded-full bg-white/15 px-3 py-1 text-xs">净返现率 {(pulse.netRate * 100).toFixed(2)}%</span>
      </div>
      <p className="my-4 break-all text-4xl font-black tracking-tight">{formatCents(pulse.netRmbCents)}</p>
      <div className="grid grid-cols-2 gap-4 border-t border-white/20 pt-4 text-sm">
        <div><p className="text-xs text-indigo-100">毛返现金额</p><b>{formatCents(pulse.grossRmbCents)}</b></div>
        <div><p className="text-xs text-indigo-100">通道手续费 · {pulse.feeBps / 100}%</p><b>{formatCents(pulse.feeRmbCents)}</b></div>
      </div>
    </div>
    {pulse.netRmbCents < 0 && <div role="alert" className="flex gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-700">
      <AlertTriangle size={18} className="shrink-0" />单笔超过 ¥200，{channel}外卡手续费高于返现，建议改用云闪付或 Apple Pay。
    </div>}
    <CardSurface>
      <h3 className="mb-3 font-extrabold">三层回赠拆解</h3>
      <div className="space-y-3 text-sm text-slate-600">
        {([['基础回赠 · 0.4%', pulse.baseHkdCents], ['赏世界 · +2.0%', pulse.world!.rewardHkdCents],
          [`流动支付 · +${pulse.mobile!.rateBps / 100}%`, pulse.mobile!.rewardHkdCents]] as const).map(([label, cents]) =>
          <div key={label} className="flex flex-wrap justify-between gap-1"><span>{label}</span><b>{hk(cents)}</b></div>)}
        <div className="flex flex-wrap justify-between border-t border-slate-100 pt-3 font-bold text-brand"><span>合计</span><span>{hk(pulse.grossHkdCents)}</span></div>
      </div>
    </CardSurface>
    <CardSurface>
      <h3 className="font-extrabold">多卡净收益对比</h3>
      <p className="mt-1 text-xs text-slate-500">同一笔消费、汇率与支付通道 · 人民币</p>
      {ranking.map(item => <div className="mt-4" key={item.name}>
        <div className="mb-2 flex flex-wrap items-center gap-2 text-sm font-bold">
          <span>{item.name}</span>{item.netRmbCents === ranking[0].netRmbCents && <Badge tone="green">最高</Badge>}
          <span className={cn('ml-auto', item.netRmbCents < 0 && 'text-red-600')}>{formatCents(item.netRmbCents, true)}</span>
        </div>
        <Progress value={Math.abs(item.netRmbCents) / max * 100} color={item.netRmbCents < 0 ? 'bg-red-400' : item === ranking[0] ? 'bg-mint' : 'bg-brand'} />
      </div>)}
    </CardSurface>
  </div>;
}

export function CashbackCalculator() {
  const [amount, setAmount] = useState('1000');
  const [currency, setCurrency] = useState<Purchase['currency']>('RMB');
  const [fx, setFx] = useState('0.92');
  const [channel, setChannel] = useState<PaymentChannel>('云闪付');
  const [worldUsed, setWorldUsed] = useState('0');
  const [worldLimit, setWorldLimit] = useState('100000');
  const [preset, setPreset] = useState<keyof typeof presets>('classic');
  const [spendUsed, setSpendUsed] = useState('0');
  const [rewardUsed, setRewardUsed] = useState('0');
  const [customRate, setCustomRate] = useState('2');
  const [customLimit, setCustomLimit] = useState('80000');
  const [customKind, setCustomKind] = useState<Bonus['capKind']>('spend');
  const [rates, setRates] = useState(GENERIC_CARDS.map(card => String(card.baseBps / 100)));
  const rewardCap = preset === 'reference' || (preset === 'custom' && customKind === 'reward');
  let ranking: Quote[] = [];
  let error = '';
  try {
    const mobile = preset === 'classic' ? PULSE_CLASSIC.mobile : preset === 'reference' ? MOBILE_2027 : {
      capKind: customKind, rateBps: parseMoneyToCents(customRate), limitCents: parseMoneyToCents(customLimit),
    };
    const pulse = {
      ...PULSE_CLASSIC,
      world: { ...PULSE_CLASSIC.world, usedCents: parseMoneyToCents(worldUsed), limitCents: parseMoneyToCents(worldLimit) },
      mobile: { ...mobile, usedCents: parseMoneyToCents(rewardCap ? rewardUsed : spendUsed) },
    };
    ranking = compareCashback({ amountCents: parseMoneyToCents(amount), currency, rmbPerHkd: Number(fx), channel }, [
      pulse, ...GENERIC_CARDS.map((card, index) => ({ ...card, baseBps: parseMoneyToCents(rates[index]) })),
    ]);
  } catch (reason) {
    error = reason instanceof Error ? reason.message : '请检查测算参数';
  }
  const pulse = ranking.find(item => item.name === PULSE_CLASSIC.name);
  return <div className="grid items-start gap-5 lg:grid-cols-[1.2fr_1fr]">
    <div className="min-w-0 space-y-4">
      <CardSurface>
        <div className="mb-4 flex flex-wrap items-center gap-2"><Coins className="text-brand" size={20} /><h2 className="font-extrabold">返现计算器</h2><Badge tone="blue">内地 / 澳门</Badge></div>
        <div className="grid gap-3 sm:grid-cols-[1fr_105px_1fr]">
          <NumberField label="消费金额" value={amount} onChange={setAmount} />
          <Field label="币种"><select className={inputClass} value={currency} onChange={e => setCurrency(e.target.value as Purchase['currency'])}><option>RMB</option><option>HKD</option></select></Field>
          <NumberField label="汇率 · 1 HKD 兑 RMB" value={fx} onChange={setFx} step="0.0001" />
        </div>
        <input className="mt-4 w-full accent-brand" aria-label="调整消费金额" type="range" min="0" max="20000" step="1" value={Math.min(20000, Number(amount) || 0)} onChange={e => setAmount(e.target.value)} />
        {pulse && <p className="my-2 flex flex-wrap items-center gap-2 text-sm font-bold text-brand">{formatCents(pulse.amountRmbCents)} <ArrowRightLeft size={15} /> {hk(pulse.amountHkdCents)}</p>}
        <p className="mb-2 mt-4 text-xs font-bold text-slate-600">支付通道</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{channels.map(name => <button key={name} onClick={() => setChannel(name)} aria-pressed={channel === name}
          className={cn('rounded-xl border px-1 py-2 text-sm font-bold transition', channel === name ? 'border-brand bg-brand/5 text-brand' : 'border-slate-200 text-slate-600 hover:bg-slate-50')}>
          {name}<span className="block text-[11px] font-medium">{name === '微信' || name === '支付宝' ? '> ¥200 收 3%' : '免手续费'}</span>
        </button>)}</div>
      </CardSurface>
      <CardSurface>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h3 className="font-extrabold">{PULSE_CLASSIC.name}</h3>{preset === 'classic' && <Badge tone="purple">4.4% 经典版</Badge>}</div>
        <p className="mb-3 text-xs text-slate-500">基础回赠 0.4% 无上限，两项额外回赠分别计算额度。</p>
        <p className="mb-3 text-sm font-bold text-brand">最红自主奖赏 · 赏世界 5X</p>
        <div className="grid grid-cols-2 gap-3">
          <NumberField label="年度签账上限（HK$）" value={worldLimit} onChange={setWorldLimit} />
          <NumberField label="本年已用额度（HK$）" value={worldUsed} onChange={setWorldUsed} />
        </div>
        <BonusProgress layer={pulse?.world} />
        <p className="mb-3 mt-5 border-t border-slate-100 pt-4 text-sm font-bold text-brand">内地及澳门二维码 / 流动支付</p>
        <div className="mb-3 flex flex-wrap gap-2">{(Object.keys(presets) as Array<keyof typeof presets>).map(key =>
          <button key={key} aria-pressed={preset === key} onClick={() => setPreset(key)} className={cn('rounded-lg px-3 py-2 text-xs font-bold', preset === key ? 'bg-brand text-white' : 'bg-slate-100 text-slate-600')}>{presets[key]}</button>)}</div>
        {preset === 'custom' && <div className="mb-3 grid grid-cols-2 gap-3">
          <NumberField label="自定义加码（%）" value={customRate} onChange={setCustomRate} />
          <Field label="封顶口径"><select className={inputClass} value={customKind} onChange={e => setCustomKind(e.target.value as Bonus['capKind'])}><option value="spend">签账金额</option><option value="reward">回赠金额</option></select></Field>
        </div>}
        <div className="grid grid-cols-2 items-end gap-3">
          {preset === 'custom' ? <NumberField label="自定义上限（HK$）" value={customLimit} onChange={setCustomLimit} /> :
            <div className="rounded-xl bg-slate-50 px-3 py-3 text-sm font-bold text-slate-600">{rewardCap ? '每月回赠上限 HK$100' : '签账上限 HK$80,000'}</div>}
          <NumberField label={rewardCap ? '本月已获回赠（HK$）' : '本期已用额度（HK$）'} value={rewardCap ? rewardUsed : spendUsed} onChange={rewardCap ? setRewardUsed : setSpendUsed} />
        </div>
        <BonusProgress layer={pulse?.mobile} />
      </CardSurface>
      <CardSurface><h3 className="mb-3 font-extrabold">通用虚拟卡 · 自定义比例</h3>
        <div className="grid grid-cols-2 gap-3">{GENERIC_CARDS.map((card, i) => <NumberField key={card.name} label={`${card.name}（%）`} value={rates[i]} onChange={value => setRates(rates.map((old, j) => i === j ? value : old))} />)}</div>
        <p className="mt-3 text-xs leading-5 text-slate-500">按输入条件测算合资格消费，通用卡按固定比例计算。参数仅用于本次比较，不写入账本。</p>
      </CardSurface>
    </div>
    {pulse ? <Results pulse={pulse} ranking={ranking} channel={channel} /> : <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-700">{error}</p>}
  </div>;
}
