import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { annualCardValues, BENEFIT_CATEGORIES, benefitStatus, redeemPoints, RESET_CYCLES, sumCents,
  useBenefit as recordBenefit, valuePoints, type CardBenefit, type PointProgram, type ValueSort } from '../domain';
import { Badge, Button, CardSurface, cn, EmptyState, Field, inputClass, Progress, SectionHeading, TableWrap } from './components';
import { CardEntry, cents, field, NumberInput } from './CardEntry';
import { useLedger } from './context';
import { usePrivacy } from './privacy';

type Dialog = { kind: 'pool'; item?: PointProgram } | { kind: 'benefit'; item?: CardBenefit }
  | { kind: 'redeem'; item: PointProgram } | { kind: 'cashback' };

function RewardEntry({ dialog, close }: { dialog: Dialog; close: () => void }) {
  const { data, repository } = useLedger();
  const today = repository.today;
  const cards = data.cards.map(card => <option key={card.id} value={card.id}>{card.cardName} · {card.last4}</option>);
  if (dialog.kind === 'cashback') return <CardEntry title="登记实际返现" close={close} build={form => ({ ...data,
    cardRewards: [...(data.cardRewards ?? []), { id: crypto.randomUUID(), cardId: field(form, 'card'), date: field(form, 'date'),
      kind: 'cashback', amountCents: cents(form, 'amount') }] })}>
    <Field label="卡片"><select required className={inputClass} name="card">{cards}</select></Field>
    <Field label="到账日期"><input type="date" name="date" className={inputClass} required max={today} defaultValue={today} /></Field>
    <NumberInput name="amount" label="实际到账（元）" min={0.01} />
    <p className="text-xs leading-5 text-slate-500">仅登记已到账回赠，用于年度报告。此处不重复增加账户余额。</p>
  </CardEntry>;
  if (dialog.kind === 'redeem') {
    const pool = dialog.item;
    return <CardEntry title={`兑换积分 · ${pool.programName}`} close={close} build={form => redeemPoints(data, {
      id: crypto.randomUUID(), date: today, programId: pool.id, kind: 'redemption', cardId: field(form, 'card'),
      points: Number(field(form, 'points')), amountCents: cents(form, 'value'),
    })}>
      <Field label="收益归属卡片"><select name="card" className={inputClass} required>
        {data.cards.filter(card => pool.linkedCardIds.includes(card.id)).map(card => <option key={card.id} value={card.id}>{card.cardName} · {card.last4}</option>)}
      </select></Field>
      <NumberInput name="points" label="兑换积分" integer min={pool.redeemStepPoints} value={pool.redeemStepPoints} />
      <NumberInput name="value" label="实际兑换价值（元）" min={0.01} />
      <p className="text-xs leading-5 text-slate-500">按 {pool.redeemStepPoints.toLocaleString()} 分的整数倍兑换。优先扣减临期积分，实际价值计入 {today} 的持卡收益。</p>
    </CardEntry>;
  }
  if (dialog.kind === 'pool') {
    const pool = dialog.item;
    return <CardEntry title={pool ? '更新积分池' : '新增积分池'} close={close} build={form => {
      const item: PointProgram = { id: pool?.id ?? crypto.randomUUID(), bankName: field(form, 'bank'), programName: field(form, 'name'),
        linkedCardIds: form.getAll('linked').map(String), balancePoints: Number(field(form, 'balance')), valuationPer10kCents: cents(form, 'value'),
        redeemStepPoints: Number(field(form, 'step')), expiringPoints30d: Number(field(form, 'expiring')),
        expiringDate: field(form, 'expiry') || undefined, updatedAt: today };
      if (item.expiringPoints30d && item.expiringDate && item.expiringDate < today) throw new Error('请先核对已过期积分和余额');
      const pools = data.pointPrograms ?? [];
      return { ...data, pointPrograms: pool ? pools.map(row => row.id === item.id ? item : row) : [...pools, item] };
    }}>
      <Field label="机构名称"><input className={inputClass} name="bank" required defaultValue={pool?.bankName} /></Field>
      <Field label="积分池名称"><input className={inputClass} name="name" required defaultValue={pool?.programName} /></Field>
      <NumberInput name="balance" label="当前积分余额" integer value={pool?.balancePoints} />
      <NumberInput name="value" label="每万分认可估值（元）" value={pool && pool.valuationPer10kCents / 100} />
      <NumberInput name="step" label="兑换步长（分）" integer min={1} value={pool?.redeemStepPoints ?? 10000} />
      <NumberInput name="expiring" label="30 天内到期积分" integer value={pool?.expiringPoints30d ?? 0} />
      <Field label="到期日（选填）"><input className={inputClass} type="date" name="expiry" defaultValue={pool?.expiringDate} /></Field>
      <fieldset className="space-y-2 text-xs"><legend className="mb-1 font-bold">关联卡片 · 可多选</legend>
        {data.cards.map(card => <label key={card.id} className="flex items-center gap-2"><input type="checkbox" name="linked" value={card.id}
          defaultChecked={pool?.linkedCardIds.includes(card.id)} />{card.cardName} · {card.last4}</label>)}
      </fieldset>
    </CardEntry>;
  }
  const benefit = dialog.item;
  return <CardEntry title={benefit ? '更新权益' : '新增权益'} close={close} build={form => {
    const item: CardBenefit = { id: benefit?.id ?? crypto.randomUUID(), cardId: benefit?.cardId ?? field(form, 'card'), name: field(form, 'name'),
      category: field(form, 'category') as CardBenefit['category'], resetCycle: field(form, 'cycle') as CardBenefit['resetCycle'],
      totalCount: Number(field(form, 'total')), usedCount: Number(field(form, 'used')), expiresAt: field(form, 'expiry'),
      officialValueCents: cents(form, 'price'), perceivedValueCents: cents(form, 'value'), needBooking: form.has('booking'), note: field(form, 'note') };
    const benefits = data.cardBenefits ?? [];
    return { ...data, cardBenefits: benefit ? benefits.map(row => row.id === item.id ? item : row) : [...benefits, item] };
  }}>
    <Field label="所属卡片"><select className={inputClass} required name="card" disabled={!!benefit} defaultValue={benefit?.cardId}>{cards}</select></Field>
    <Field label="权益名称"><input className={inputClass} name="name" required defaultValue={benefit?.name} /></Field>
    <Field label="类别"><select className={inputClass} name="category" defaultValue={benefit?.category}>{BENEFIT_CATEGORIES.map(key => <option key={key}>{key}</option>)}</select></Field>
    <Field label="重置周期"><select className={inputClass} name="cycle" defaultValue={benefit?.resetCycle}>{RESET_CYCLES.map(key => <option key={key}>{key}</option>)}</select></Field>
    <NumberInput name="total" label="本期总次数" integer min={1} value={benefit?.totalCount ?? 1} />
    <NumberInput name="used" label="本期已用（校准次数不补记节省）" integer value={benefit?.usedCount ?? 0} />
    <NumberInput name="price" label="单次官方标价（元）" value={benefit && benefit.officialValueCents / 100} />
    <NumberInput name="value" label="单次认可价值（元）" value={benefit && benefit.perceivedValueCents / 100} />
    <Field label="本期到期日"><input className={inputClass} name="expiry" type="date" required defaultValue={benefit?.expiresAt} /></Field>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="booking" defaultChecked={benefit?.needBooking} />需提前预约</label>
    <div className="sm:col-span-2"><Field label="备注"><input className={inputClass} name="note" defaultValue={benefit?.note} /></Field></div>
  </CardEntry>;
}

export function CardRewards() {
  const { formatCents, text } = usePrivacy();
  const { data, updateData, notify, repository } = useLedger();
  const [params] = useSearchParams();
  const [dialog, setDialog] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => { target.current?.scrollIntoView?.({ block: 'center' }); }, []);
  const today = repository.today;
  const saved = sumCents((data.cardRewards ?? []).filter(row => row.kind === 'benefit' && row.date.slice(0, 4) === today.slice(0, 4) && row.date <= today).map(row => row.amountCents));
  const pools = (data.pointPrograms ?? []).map(item => ({ item, ...valuePoints(item, today) }));
  const benefits = (data.cardBenefits ?? []).map(item => ({ item, ...benefitStatus(item, today) }))
    .sort((a, b) => Number(!!b.remaining) - Number(!!a.remaining) || a.days - b.days);
  const cardName = (id: string) => data.cards.find(card => card.id === id)?.cardName;
  const focus = (matched: boolean) => matched ? { ref: target, className: 'rounded-2xl ring-2 ring-brand' } : {};
  async function useOne(item: CardBenefit) {
    if (busy) return;
    setBusy(true);
    try {
      await updateData(recordBenefit(data, item.id, today, crypto.randomUUID()));
      notify(`使用成功，认可节省 ${formatCents(item.perceivedValueCents)}`);
    } catch (error) { notify(error instanceof Error ? error.message : '使用失败', 'error'); }
    finally { setBusy(false); }
  }
  return <div className="space-y-5">
    <SectionHeading title="积分资产" description="按积分池独立估值，不并入家庭净资产。兑换记录按实际价值计入年度报告。"
      action={<Button onClick={() => setDialog({ kind: 'pool' })}>新增积分池</Button>} />
    <dl className="grid gap-3 rounded-2xl bg-navy p-5 text-white sm:grid-cols-3">
      {([['常用总估值', 'totalCents'], ['当前可兑现', 'redeemableCents'], ['30 天预计过期损失', 'expiringLossCents']] as const).map(([label, key]) =>
        <div key={key}><dt className="text-xs text-indigo-100">{label}</dt><dd className={cn('mt-1 break-all text-2xl font-black', key === 'expiringLossCents' && 'text-amber-200')}>{formatCents(sumCents(pools.map(row => row[key])))}</dd></div>)}
    </dl>
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {pools.map(({ item, availablePoints, totalCents, redeemableCents, atRiskPoints, expiringLossCents }) => <div key={item.id} {...focus(params.get('pool') === item.id)}>
        <CardSurface className="h-full space-y-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-base font-extrabold">{item.programName}</h3><Badge tone="blue">{item.bankName}</Badge></div>
          <p className="text-xs text-slate-500">{item.linkedCardIds.map(cardName).join('、') || '独立账户'} · {item.updatedAt.slice(0, 10)} 更新</p>
          <strong className="block break-all text-2xl text-brand">{availablePoints.toLocaleString()} 分</strong>
          <p className="text-xs text-slate-500">每万分 {formatCents(item.valuationPer10kCents)} · 每 {item.redeemStepPoints.toLocaleString()} 分可兑</p>
          <p>估值 <b>{formatCents(totalCents)}</b> · 可兑现 <b>{formatCents(redeemableCents)}</b></p>
          {!!atRiskPoints && <p className="rounded-xl bg-amber-50 p-3 text-xs font-bold text-amber-800">{item.expiringDate ?? '30 天内'} 到期 {atRiskPoints.toLocaleString()} 分 · 预计损失 {formatCents(expiringLossCents)}</p>}
          <div className="flex flex-wrap gap-2"><Button variant="soft" onClick={() => setDialog({ kind: 'pool', item })}>更新积分</Button>
            <Button variant="secondary" disabled={availablePoints < item.redeemStepPoints || !item.linkedCardIds.length} onClick={() => setDialog({ kind: 'redeem', item })}>登记兑换</Button></div>
        </CardSurface>
      </div>)}
    </div>
    <SectionHeading title="权益台账" description="按剩余 7 / 30 / 90 天提醒。仅按使用当日的个人认可价值累计节省，新周期可更新次数及到期日。"
      action={<div className="flex flex-wrap items-center gap-3"><Badge tone="green">本年累计已使用权益节省 {formatCents(saved)}</Badge>
        <Button disabled={!data.cards.length} onClick={() => setDialog({ kind: 'benefit' })}>新增权益</Button></div>} />
    {!benefits.length && <EmptyState title="还没有权益" detail="添加信用卡后可登记每期可用次数和认可价值。" />}
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {benefits.map(({ item, remaining, days, reminder, potentialCents }) => <div key={item.id} {...focus(params.get('benefit') === item.id)}>
        <CardSurface className="h-full space-y-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-base font-extrabold">{item.name}</h3>
            <Badge tone={reminder === 7 ? 'red' : reminder === 30 ? 'amber' : reminder ? 'blue' : 'slate'}>
              {days < 0 ? '已过期' : !remaining ? '已用完' : reminder ? `${reminder} 天内到期` : '有效'}</Badge></div>
          <p className="text-xs text-slate-500">{cardName(item.cardId)} · {item.category} · 每{item.resetCycle}重置 · {item.expiresAt} 到期</p>
          <div className="flex justify-between gap-2"><strong>剩余 {remaining} / {item.totalCount} 次</strong><b className="text-emerald-700">可节省 {formatCents(potentialCents)}</b></div>
          <Progress value={remaining / item.totalCount * 100} color="bg-mint" />
          <p className="text-xs">单次标价 {formatCents(item.officialValueCents)} · 认可 <b>{formatCents(item.perceivedValueCents)}</b></p>
          <p className="text-xs text-slate-500">{item.needBooking && <Badge tone="amber">需预约</Badge>} {text(item.note)}</p>
          <div className="flex gap-2"><Button disabled={!remaining || busy} onClick={() => void useOne(item)}>使用 1 次</Button>
            <Button variant="secondary" onClick={() => setDialog({ kind: 'benefit', item })}>更新权益</Button></div>
        </CardSurface>
      </div>)}
    </div>
    {dialog && <RewardEntry dialog={dialog} close={() => setDialog(undefined)} />}
  </div>;
}

const sorts = { netCents: '实际净收益', potentialCents: '潜在价值', taskCount: '待办数量', netCostCents: '净成本', waiverDifficulty: '刷免缺口比例' };

export function AnnualValue() {
  const { formatCents, hidden } = usePrivacy();
  const { data, repository, tasks } = useLedger();
  const today = repository.today;
  const [year, setYear] = useState(today.slice(0, 4));
  const [sort, setSort] = useState<ValueSort>('netCents');
  const [entry, setEntry] = useState(false);
  const years = new Set([today.slice(0, 4), ...data.transactions.map(row => row.transactionDate.slice(0, 4)), ...(data.cardRewards ?? []).map(row => row.date.slice(0, 4))]);
  const rows = annualCardValues(data, year, today, sort, tasks);
  const rewards = (data.cardRewards ?? []).filter(row => row.date.startsWith(year) && row.date <= today).sort((a, b) => b.date.localeCompare(a.date));
  return <div className="space-y-5">
    <SectionHeading title="年度持卡净收益报告" description="实际返现 + 已兑积分价值 + 权益认可节省 − 持卡净成本。估算回赠和未用权益不计入实际收益。"
      action={<Button disabled={!rows.length} onClick={() => setEntry(true)}>登记实际返现</Button>} />
    <CardSurface>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
        <div><p className="text-xs text-slate-500">{year} 年实际净收益 · 全部卡片</p><b className="text-2xl text-brand">{formatCents(sumCents(rows.map(row => row.netCents)), true)}</b></div>
        <div className="ml-auto flex max-w-full flex-nowrap justify-end gap-2"><select aria-label="报告年份" className={cn(inputClass, '!w-auto !py-2')} value={year} onChange={e => setYear(e.target.value)}>
          {[...years].sort().reverse().map(value => <option key={value}>{value}</option>)}</select>
          <select aria-label="年度价值排序" className={cn(inputClass, '!w-auto min-w-0 !py-2')} value={sort} onChange={e => setSort(e.target.value as ValueSort)}>
            {Object.entries(sorts).map(([key, label]) => <option key={key} value={key}>{label} ↓</option>)}</select></div>
      </div>
      <TableWrap><table className="w-full min-w-[990px] text-left text-sm"><thead className="text-xs text-slate-500"><tr>
        {['卡片', '实际返现', '已兑积分', '认可节省', '净成本 / 已追回', '年度实际净收益', '当前潜在未兑', '管理负担'].map(label => <th key={label} className="pb-3">{label}</th>)}
      </tr></thead><tbody className="divide-y divide-slate-100">{rows.map(row => <tr key={row.card.id}>
        <td className="py-4"><b>{row.card.cardName}</b>{row.card.status === 'archived' && <Badge>归档</Badge>}
          {row.review && <p className="mt-1 text-xs font-bold text-amber-700">建议复核是否保留</p>}</td>
        <td>{formatCents(row.cashbackCents)}</td><td>{formatCents(row.redeemedCents)}</td><td>{formatCents(row.savedCents)}</td>
        <td>{formatCents(row.netCostCents)}<p className="text-xs text-slate-500">追回 {formatCents(row.recoveredCents)}</p></td>
        <td className={cn('font-black', row.netCents < 0 ? 'text-red-600' : 'text-emerald-700')}>{formatCents(row.netCents, true)}</td>
        <td>{formatCents(row.potentialCents)}<p className="text-xs text-slate-500">含权益 {formatCents(row.unusedCents)}</p></td>
        <td>{row.taskCount} 项待办<p className="text-xs text-slate-500">{row.staleProgress ? '本周期刷免进度待更新' : row.waiverGap === null ? '刷免未设置' : row.waiverGap ? `刷免尚差 ${hidden ? '•••••' : row.waiverGap}（${(row.waiverDifficulty * 100).toFixed(1)}%）` : '刷免已达标'}</p></td>
      </tr>)}</tbody></table></TableWrap>
      <p className="mt-4 text-xs leading-6 text-slate-500">成本按年费、利息和违约金扣除已退回金额。当前可兑现积分在关联卡间均分，管理负担按当前待办与人工进度展示。使用中卡片若净收益为负，或为零且同时有待办和刷免缺口，则提示复核。</p>
    </CardSurface>
    <CardSurface><div className="mb-3 flex flex-wrap justify-between gap-2"><h3 className="font-bold">已实现收益记录 · {rewards.length} 笔</h3><Link className="text-sm font-bold text-brand" to="/cards?tab=rewards">登记兑换或使用权益 →</Link></div>
      {rewards.map(row => <div className="flex flex-wrap justify-between gap-2 border-t border-slate-100 py-3 text-sm" key={row.id}>
        <span>{row.date} · {data.cards.find(card => card.id === row.cardId)?.cardName} · {row.kind === 'cashback' ? '返现' : row.kind === 'redemption' ? `兑换 ${row.points} 分` : data.cardBenefits?.find(item => item.id === row.benefitId)?.name}</span><b>{formatCents(row.amountCents)}</b>
      </div>)}
    </CardSurface>
    {entry && <RewardEntry dialog={{ kind: 'cashback' }} close={() => setEntry(false)} />}
  </div>;
}
