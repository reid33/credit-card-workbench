import { useState } from 'react';
import { createPortal } from 'react-dom';
import { usePrivacy } from './privacy';
import { Link } from 'react-router-dom';
import { AudioLines, ShieldCheck, Undo2, WandSparkles } from 'lucide-react';
import {
  BENEFICIARY_LABELS, bookingBatches, calculateStatementRemaining, CAR_CATEGORIES, commitDrafts, draftErrors,
  expenseDecision, INCOME_TYPES, NATURE_LABELS, parseSpokenAmount, parseSpokenEntries, physicalSubjects,
  TRANSFER_KINDS, undoBatch, type BookingDraft, type DraftKind,
} from '../domain';
import { Badge, Button, cn, Field, inputClass, Modal } from './components';
import { useLedger } from './context';

export function BankOptions() {
  const { data } = useLedger();
  return <>{data.bankAccounts?.map(bank => <option key={bank.id} value={bank.id}>{bank.alias} · {bank.last4}</option>)}</>;
}

export function StatementOptions() {
  const { formatCents } = usePrivacy();
  const { data } = useLedger();
  return <>{data.statements.map(row => {
    const remaining = calculateStatementRemaining(row, data.repayments);
    const card = data.cards.find(card => card.id === row.cardId);
    return remaining > 0 && <option key={row.id} value={row.id}>{card?.cardName} · {row.statementPeriod} · 待还 {formatCents(remaining)}</option>;
  })}</>;
}

const actions = { unknown: '请选择动作', expense: '消费', income: '收入', ...TRANSFER_KINDS };

function DraftCard({ row, errors, patch, index }: {
  row: BookingDraft; errors: string[]; patch: (change: Partial<BookingDraft>) => void; index: number;
}) {
  const { data } = useLedger();
  const transfer = row.kind === 'bank_transfer' || row.kind === 'brokerage_transfer';
  const { hidden } = usePrivacy();
  const decision = row.kind === 'expense' ? expenseDecision(data, row.description) : undefined;
  return <section className={cn('space-y-3 rounded-2xl border p-4', errors.length ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-slate-50')}>
    <div className="flex items-start justify-between gap-2 text-sm font-bold"><span className="break-all">{index + 1}. {hidden ? '•••••' : row.raw}</span>
      <span className="shrink-0"><Badge tone={errors.length ? 'amber' : 'green'}>{errors.length ? '待补齐' : '可入账'}</Badge></span></div>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      <Field label="动作"><select className={inputClass} value={row.kind} onChange={e => patch({ kind: e.target.value as DraftKind, accountId: '', toAccountId: '', statementId: '' })}>
        {Object.entries(actions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
      <Field label="金额（元）"><input className={inputClass} inputMode="decimal" placeholder="请填写金额"
        defaultValue={row.amountCents ? row.amountCents / 100 : ''} onChange={e => patch({ amountCents: parseSpokenAmount(e.target.value) })} /></Field>
      <Field label="日期"><input className={cn(inputClass, 'min-w-0')} type="date" value={row.date} onChange={e => patch({ date: e.target.value })} /></Field>
      <Field label={transfer ? '转出账户' : row.kind === 'income' || row.kind === 'work_deposit' ? '收款账户' : '资金账户'}>
        <select className={inputClass} value={row.accountId} onChange={e => patch({ accountId: e.target.value })}>
          <option value="">请选择账户</option><BankOptions />
          {row.kind === 'expense' && data.cards.filter(card => card.status === 'active').map(card => <option key={card.id} value={card.id}>{card.cardName} · {card.last4}</option>)}
        </select></Field>
      {transfer && <Field label="转入账户"><select className={inputClass} value={row.toAccountId} onChange={e => patch({ toAccountId: e.target.value })}>
        <option value="">请选择账户</option><BankOptions /></select></Field>}
      {row.kind === 'card_repayment' && <div className="col-span-2"><Field label="信用卡账单"><select className={inputClass} value={row.statementId} onChange={e => patch({ statementId: e.target.value })}>
        <option value="">请选择待还账单</option><StatementOptions /></select></Field></div>}
      {row.kind === 'income' && <Field label="收入类型"><select className={inputClass} value={row.incomeType} onChange={e => patch({ incomeType: e.target.value as BookingDraft['incomeType'] })}>
        {Object.entries(INCOME_TYPES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>}
      {(row.kind === 'income' || row.kind === 'expense') && <Field label={decision ? '商户 / 摘要' : '来源'}><input className={inputClass} value={row.description} onChange={e => patch({ description: e.target.value })} /></Field>}
    </div>
    {decision && <div className="flex flex-wrap gap-1"><Badge tone="blue">{decision.ruleId && '已学习 · '}{decision.category}</Badge>
      {decision.spendingNature && <Badge>{NATURE_LABELS[decision.spendingNature]}</Badge>}
      {decision.beneficiary && <Badge>{BENEFICIARY_LABELS[decision.beneficiary]}</Badge>}
      {decision.subjectId && <Badge tone="purple">{physicalSubjects(data).find(item => item.id === decision.subjectId)?.name} {decision.carCategory && CAR_CATEGORIES[decision.carCategory]}</Badge>}
    </div>}
    {row.kind === 'income' && row.incomeType === 'reimbursement' && <p className="text-xs text-slate-600">独立报销入账，不计家庭收入。如需核销具体垫付，请在银行账户页使用「录收入」。</p>}
    {!!errors.length && <p role="alert" className="text-xs font-bold text-amber-900">{errors.join(' · ')}</p>}
  </section>;
}

function QuickDialog({ close }: { close: () => void }) {
  const { data, mode, updateData, notify } = useLedger();
  const [text, setText] = useState('');
  const [drafts, setDrafts] = useState<BookingDraft[]>([]);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const batches = bookingBatches(data).sort().reverse();
  const [selected, setSelected] = useState('');
  const batch = batches.includes(selected) ? selected : batches[0];
  const problems = draftErrors(data, drafts);
  const today = mode === 'demo' ? '2026-12-29' : new Date().toISOString().slice(0, 10);
  const preview = (input: string) => {
    setText(input);
    setRevision(value => value + 1);
    setDrafts(parseSpokenEntries(input, data, today));
    setError(''); setSuccess('');
  };
  const example = () => {
    const first = data.bankAccounts?.[0]?.alias || '星海工资卡';
    const second = data.bankAccounts?.[1]?.alias || '云帆储蓄卡';
    preview(`${first}收到工资3.2万，${first}转5000到${second}；给爱车加油320元`);
  };
  async function save(undo: boolean) {
    if (busy) return;
    setBusy(true); setError(''); setSuccess('');
    try {
      const id = undo ? batch : `quick-${Date.now()}-${crypto.randomUUID()}`;
      await updateData(undo ? undoBatch(data, id) : commitDrafts(data, drafts, id));
      const message = undo ? '整批已撤销，关联还款同步撤回' : `${drafts.length} 笔已一次入账，可在下方整批撤销`;
      notify(message); setSuccess(message); setSelected(undo ? '' : id);
      setText(''); setDrafts([]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '保存失败'); }
    finally { setBusy(false); }
  }
  return <Modal title="口语记账" onClose={close} wide>
    <div className="space-y-4">
      <p className="flex gap-2 rounded-xl bg-emerald-50 p-3 text-xs font-medium leading-5 text-emerald-800"><ShieldCheck className="shrink-0" size={17} />优先推荐使用本地键盘/系统语音输入法，纯本地解析不上传云端。每句单独写明账户，用逗号、句号、分号或换行分隔。</p>
      {!data.bankAccounts?.length && <Link to="/accounts" onClick={close} className="block text-sm font-bold text-brand">先添加银行账户，才能登记收入和转账 →</Link>}
      <textarea className={cn(inputClass, 'min-h-24')} aria-label="口语内容" placeholder="如：星海工资卡收到工资5000，晨光备用卡给爱车加油320" value={text}
        onChange={e => { setText(e.target.value); setDrafts([]); setSuccess(''); setError(''); }} />
      <div className="flex flex-wrap justify-between gap-2"><Button variant="soft" onClick={example}>填入示例</Button>
        <Button onClick={() => preview(text)} disabled={!text.trim()}><WandSparkles size={16} />解析预览</Button></div>
      {drafts.map((row, i) => <DraftCard key={`${revision}:${i}`} row={row} index={i} errors={problems[i]}
        patch={change => setDrafts(old => old.map((item, index) => index === i ? { ...item, ...change } : item))} />)}
      {drafts.length > 0 && <Button className="w-full" disabled={busy || problems.some(row => row.length)} onClick={() => void save(false)}>确认整批入账 · {drafts.length} 笔</Button>}
      {success && <p role="status" className="text-sm font-bold text-emerald-700">{success}</p>}
      {error && <p role="alert" className="text-sm font-bold text-red-700">{error}</p>}
      {batches.length > 0 && <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <select aria-label="口语记账批次" className={cn(inputClass, 'min-w-0 flex-1')} value={batch} onChange={e => setSelected(e.target.value)}>
          {batches.map(id => <option key={id} value={id}>{id.startsWith('quick-') ? new Date(Number(id.split('-')[1])).toLocaleString('zh-CN') : '记账批次'} · {id.slice(-6)}</option>)}</select>
        <Button variant="danger" disabled={busy || !!drafts.length} onClick={() => void save(true)}><Undo2 size={16} />整批撤销</Button>
      </div>}
    </div>
  </Modal>;
}

export function QuickBooking({ toolbar = false }: { toolbar?: boolean }) {
  const [open, setOpen] = useState(false);
  if (toolbar) return <><button className="wealth-tool" aria-label="快速记账" title="快速记账" onClick={() => setOpen(true)}>
    <AudioLines size={18} /><span>快速记账</span></button>
    {open && createPortal(<QuickDialog close={() => setOpen(false)} />, document.body)}</>;
  return <><Button onClick={() => setOpen(true)}><AudioLines size={18} />口语记账</Button>
    {open && <QuickDialog close={() => setOpen(false)} />}</>;
}
