import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { BriefcaseBusiness, Plus, Undo2 } from 'lucide-react';
import {
  addWorkEntry, parseMoneyToCents, setWorkAdvance, setWorkStatus, spendingAccounts, summarizeWorkLedger, WORK_STATUSES,
  WORK_TYPES, type Transaction, type WorkLedgerEntry, type WorkStatus,
} from '../domain';
import { Badge, Button, CardSurface, cn, Field, inputClass } from './components';
import { useLedger } from './context';
import { usePrivacy } from './privacy';

export function WorkTransfer({ row }: { row: Pick<Transaction, 'id' | 'isWorkAdvance' | 'workReimbursementStatus'> }) {
  const { data, updateData, notify } = useLedger();
  const [saving, setSaving] = useState(false);
  const settled = row.workReimbursementStatus === 'reimbursed';
  async function transfer() {
    setSaving(true);
    try {
      await updateData(setWorkAdvance(data, row.id, !row.isWorkAdvance));
      notify(row.isWorkAdvance ? '已撤回单位划转，恢复个人统计口径' : '已划入单位往来专项，个人消费已剔除');
    } catch (error) { notify(error instanceof Error ? error.message : '划转失败', 'error'); }
    finally { setSaving(false); }
  }
  return <button type="button" disabled={saving} onClick={() => void transfer()}
    title={settled ? '撤回将解除关联报销；银行回款保留为独立入账' : '划入或撤回均保留原流水的核实状态'}
    className={cn('inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold disabled:opacity-50',
      row.isWorkAdvance ? 'bg-amber-100 text-amber-900 hover:bg-amber-200' : 'bg-indigo-100 text-indigo-800 hover:bg-indigo-200')}>
    {row.isWorkAdvance ? <><Undo2 size={13} />单位垫付 · 撤回</> : <><BriefcaseBusiness size={13} />划入单位</>}
  </button>;
}

type WorkReport = ReturnType<typeof summarizeWorkLedger>;
const today = () => new Date().toISOString().slice(0, 10);

function EntryForm({ report }: { report: WorkReport }) {
  const { formatCents } = usePrivacy();
  const { data, updateData, notify } = useLedger();
  const [type, setType] = useState<WorkLedgerEntry['type']>('deposit');
  const [expenseKey, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const outstanding = report.expenses.filter(row => row.status !== 'reimbursed');
  const linked = type === 'reimbursement_in' ? outstanding.find(row => row.key === expenseKey) : undefined;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const text = (key: string) => String(fields.get(key) ?? '').trim();
    setBusy(true);
    try {
      if (expenseKey && !linked) throw new Error('所选垫付已变更，请重新选择');
      await updateData(addWorkEntry(data, {
        id: crypto.randomUUID(), date: text('date'), type, title: text('title'), note: text('note'),
        status: type === 'expense' ? 'pending' : 'received', expenseKey: linked?.key,
        amountCents: linked?.amountCents ?? parseMoneyToCents(text('amount')),
      }));
      form.reset();
      setKey('');
      notify('单位往来已记录');
    } catch (error) { notify(error instanceof Error ? error.message : '保存失败', 'error'); }
    finally { setBusy(false); }
  }
  return <CardSurface className="insight-panel">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2>登记单位往来</h2>
      <div className="insight-toggle flex-wrap" role="group" aria-label="单位往来类型">
        {(Object.keys(WORK_TYPES) as WorkLedgerEntry['type'][]).map(key => <button key={key} aria-pressed={key === type}
          onClick={() => { setType(key); setKey(''); }}>{WORK_TYPES[key]}</button>)}
      </div>
    </div>
    <form key={type} className="mt-4 grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1.5fr_1fr_1.5fr_auto]" onSubmit={save}>
      {type === 'reimbursement_in' && <div className="col-span-full min-w-0">
        <Field label="关联垫付" hint="选择原支出将全额核销并同步状态。独立入账只用于账外历史支出，不冲销当前待报销明细。">
          <select className={inputClass} value={linked?.key ?? ''} onChange={e => setKey(e.target.value)}>
            <option value="">独立入账 · 无对应历史明细</option>
            {outstanding.map(row => <option key={row.key} value={row.key}>{row.date} · {row.title} · {formatCents(row.amountCents)}</option>)}
          </select>
        </Field>
      </div>}
      <Field label="日期"><input className={cn(inputClass, 'min-w-0')} required type="date" name="date" defaultValue={today()} /></Field>
      <Field label="往来名称"><input className={inputClass} key={linked?.key ?? 'title'} required name="title" placeholder={WORK_TYPES[type]} defaultValue={linked ? `报销 · ${linked.title}` : ''} /></Field>
      <Field label="金额（元）"><input className={inputClass} key={linked?.key ?? 'amount'} required inputMode="decimal" name="amount" placeholder="0.00" readOnly={!!linked} defaultValue={linked ? String(linked.amountCents / 100) : ''} /></Field>
      <Field label="备注（选填）"><input className={inputClass} name="note" /></Field>
      <Button disabled={busy} type="submit"><Plus size={15} />记一笔</Button>
    </form>
  </CardSurface>;
}

function Advances({ report }: { report: WorkReport }) {
  const { formatCents, text } = usePrivacy();
  const { data, updateData, notify } = useLedger();
  const [busy, setBusy] = useState(false);
  async function change(key: string, status: WorkStatus) {
    setBusy(true);
    try {
      await updateData(setWorkStatus(data, key, status, today()));
      notify(status === 'reimbursed' ? '已全额报销并生成一笔关联入账' : '已更新报销状态');
    } catch (error) { notify(error instanceof Error ? error.message : '状态更新失败', 'error'); }
    finally { setBusy(false); }
  }
  return <CardSurface className="insight-panel">
    <h2>垫付明细 · {report.expenses.length} 笔</h2>
    <p className="insight-caption">按原消费金额记录。切至已报销仅在专项入账；如需同时增加银行余额，请在<Link className="font-bold text-brand" to="/accounts">银行账户 → 录收入</Link>关联垫付。撤回核销后银行回款保留为独立入账。</p>
    {!report.expenses.length && <p className="mt-4 text-sm text-slate-500">可从 <Link className="font-bold text-brand" to="/ledger">消费流水</Link> 划入单位，或在上方添加手工单位支出。</p>}
    <div className="mt-3 divide-y divide-slate-100">{report.expenses.map(row => {
      const card = spendingAccounts(data).find(item => item.id === row.cardId);
      return <div key={row.key} className="grid items-center gap-3 py-3 text-sm md:grid-cols-[minmax(0,1fr)_auto_auto_148px]">
        <div className="min-w-0"><div className="flex flex-wrap items-center gap-2">
          <Badge tone={row.cardId ? 'blue' : 'purple'}>{row.cardId ? '流水划入' : '手工支出'}</Badge>
          {row.cardId ? <Link to={`/ledger?transaction=${encodeURIComponent(row.id)}`} className="break-all font-bold text-brand">{row.title} ↗</Link> : <b className="break-all">{row.title}</b>}
        </div><p className="insight-caption break-words">{row.date}{card && ` · ${card.cardName} ${card.last4}`}{row.note && ` · ${text(row.note)}`}</p></div>
        <strong>{formatCents(row.amountCents)}</strong>
        <select aria-label={`${row.title} 报销状态`} className={cn(inputClass, 'md:w-40')} disabled={busy} value={row.status}
          onChange={e => void change(row.key, e.target.value as WorkStatus)}>
          {Object.entries(WORK_STATUSES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <div>{row.cardId && <WorkTransfer row={{ id: row.id, isWorkAdvance: true, workReimbursementStatus: row.status }} />}</div>
      </div>;
    })}</div>
  </CardSurface>;
}

export function WorkLedger() {
  const { formatCents, text } = usePrivacy();
  const { data } = useLedger();
  const report = summarizeWorkLedger(data);
  const { balanceCents, incomeCents, depositCents, expenseCents, reimbursedCents, pendingCents } = report;
  return <>
    <section className="grid items-center gap-5 rounded-2xl bg-navy p-6 text-white lg:grid-cols-[1fr_2fr]">
      <div><p className="text-sm font-bold text-teal-100">单位账户结余 / 净垫付差额</p>
        <strong className="my-2 block break-all text-3xl font-black">{formatCents(balanceCents, true)}</strong>
        <p className="text-sm text-teal-100">{balanceCents < 0 ? `单位尚欠我 ${formatCents(-balanceCents)}` : balanceCents > 0 ? '备用金有结余' : '单位收支已平衡'}</p>
      </div>
      <div><dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {([['单位专项收入', incomeCents], ['垫付支出总额', expenseCents], ['已报销入账', reimbursedCents], ['待报销（含已提交）', pendingCents]] as const).map(([title, cents]) =>
          <div key={title}><dt className="text-xs text-teal-100">{title}</dt><dd className="mt-2 break-all text-lg font-bold">{formatCents(cents)}</dd></div>)}
      </dl><p className="mt-4 text-xs leading-5 text-teal-100">结余 = 备用金 {formatCents(depositCents)} + 报销入账 − 垫付支出 − 期初应收 {formatCents(report.openingCents)}。信用卡账单按实际待还计算。</p></div>
    </section>
    <EntryForm report={report} />
    <Advances report={report} />
    <CardSurface className="insight-panel"><h2>备用金与报销入账 · {report.receipts.length} 笔</h2>
      <div className="mt-3 divide-y divide-slate-100">{report.receipts.map(row => <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm" key={row.id}>
        <div className="min-w-0"><Badge tone="green">{WORK_TYPES[row.type]}</Badge> <b className="break-all">{row.title}</b>
          <p className="insight-caption break-words">{row.date}{row.expenseKey && ' · 已关联垫付'}{row.note && ` · ${text(row.note)}`}</p></div>
        <strong className="text-emerald-700">{formatCents(row.amountCents, true)}</strong>
      </div>)}</div>
    </CardSurface>
  </>;
}
