import { useState, type FormEvent, type ReactNode } from 'react';
import NumberFlow from '@number-flow/react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import {
  cardAnnualFeeHeadline, commitRepayment, latestClosedCycle, parseMoneyToCents, previewRepayment, repaymentCountdown,
  type Card, type FinancialFacts, type LedgerData, type ProjectedStatement, type RepaymentCard, type StatementOverview,
} from '../domain';
import { AnimatedMoney } from './AnimatedMoney';
import { Button, cn, Field, inputClass, Modal } from './components';
import { useLedger } from './context';
import { usePrivacy } from './privacy';
import { BankOptions } from './QuickBooking';

const animateDays = typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';

function RepaymentBadge({ urgency, children }: { urgency: RepaymentCard['urgency']; children: ReactNode }) {
  return <span className="repayment-status" data-urgency={urgency}>{children}</span>;
}

export function Countdown({ days, projected, paid, badge }: {
  days: number | null; projected?: boolean; paid?: boolean; badge?: boolean;
}) {
  const { urgency, statusLabel } = repaymentCountdown(days, projected, paid);
  let label: ReactNode = statusLabel;
  if (animateDays && days !== null && days !== 0) {
    const value = Math.abs(days);
    const [prefix, suffix] = statusLabel.split(String(value));
    label = <NumberFlow value={value} prefix={prefix} suffix={suffix} format={{ useGrouping: false }}
      transformTiming={{ duration: 360, easing: 'ease-out' }} spinTiming={{ duration: 360, easing: 'ease-out' }} />;
  }
  return badge ? <RepaymentBadge urgency={urgency}>{label}</RepaymentBadge> : <span className="whitespace-nowrap tabular-nums">{label}</span>;
}

export function PaymentFields() {
  const { data, repository } = useLedger();
  return <>
    <Field label="还款日期"><input className={inputClass} type="date" name="paidDate" required defaultValue={repository.today} max={repository.today} /></Field>
    {!!data.bankAccounts?.length && <>
      <Field label="扣款账户（可选）"><select className={inputClass} name="bankAccountId">
        <option value="">仅声明还款，不扣减账户余额</option><BankOptions />
      </select></Field>
      <p className="text-xs font-medium leading-5 text-slate-500 sm:col-span-2">选择储蓄卡会同时记一笔账户划转。核实银行入账后，可在还款记录中升级原声明。</p>
    </>}
  </>;
}

type Bill = StatementOverview | ProjectedStatement;
export type PaymentReceipt = {
  statementId: string; cardName: string; period: string; amountCents: number; remainingCents: number; linked: boolean;
};
type Receipt = (receipt: PaymentReceipt) => void;

function receiptMessage(receipt: PaymentReceipt, format: (cents: number) => string) {
  const { amountCents, remainingCents, linked } = receipt;
  const transfer = '已关联银行扣款，账实一致';
  if (remainingCents > 0) return `已登记部分还款 ${format(amountCents)}，本期还剩 ${format(remainingCents)}${linked ? ` · ${transfer}` : ''}`;
  return linked ? transfer : `已声明还清 ${format(amountCents)}，等待银行确认`;
}

export function ReceiptLink({ receipt }: { receipt: PaymentReceipt }) {
  const { formatCents, text } = usePrivacy();
  return <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm tabular-nums">
    <div><span className="mr-2 text-xs text-slate-500">{text(receipt.cardName)} · {receipt.period}</span>
      <strong className="font-semibold text-emerald-700">{receiptMessage(receipt, formatCents)}</strong></div>
    <Link className="font-semibold text-brand hover:underline" to={`/cards?tab=statements&statement=${encodeURIComponent(receipt.statementId)}`}>核对刚登记的还款 →</Link>
  </div>;
}

export function BankBalanceFields({ quick = false }: { quick?: boolean }) {
  const { repository } = useLedger();
  const { hidden } = usePrivacy();
  return <>
    <Field label="银行快照剩余应还（可选）"><input className={inputClass} type={hidden ? 'password' : 'number'} inputMode="decimal"
      name="remaining" min="0" step="0.01" placeholder="银行显示的剩余余额" /></Field>
    <Field label="快照日期（可选）"><input className={inputClass} type="date" name="balanceAsOf" max={repository.today} /></Field>
    <p className="text-xs font-medium leading-5 text-slate-500 sm:col-span-2">银行提供剩余余额时，请同时填写快照日期。快照优先，已含导入还款。{quick && '本次还款日期须晚于快照日期。'}</p>
  </>;
}

function previewDraft(ledger: LedgerData, cardId: string, today: string, bill: Bill, values: Record<string, string>) {
  const draft = { ledger, cardId, today, bill, values };
  try {
    const common = { today, cardId, paidDate: values.paidDate, amountCents: parseMoneyToCents(values.amount),
      bankAccountId: values.bankAccountId || undefined, note: values.note };
    const preview = previewRepayment(ledger, 'statement' in bill ? { ...common, statementId: bill.statement.id }
      : { ...common, period: bill.period, balanceCents: parseMoneyToCents(values.balance), dueDate: values.dueDate,
        remainingAmountAsOfCents: values.remaining ? parseMoneyToCents(values.remaining) : undefined, balanceAsOf: values.balanceAsOf || undefined });
    return { ...draft, preview, problem: undefined };
  } catch (reason) {
    return { ...draft, preview: undefined, problem: reason instanceof Error ? reason.message : '请检查还款信息' };
  }
}

function readFields(form: HTMLFormElement) {
  const values: Record<string, string> = {};
  new FormData(form).forEach((value, name) => { values[name] = String(value); });
  return values;
}

export function QuickRepayment({ card, bill, onPaid, prominent }: { card: Card; bill: Bill; onPaid?: Receipt; prominent?: boolean }) {
  const { data, repository, updateData, notify } = useLedger();
  const { formatCents, hidden, text } = usePrivacy();
  const [draft, setDraft] = useState<ReturnType<typeof previewDraft>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = () => {
    const amount = (bill.remainingCents / 100).toFixed(2);
    setError('');
    const balance = 'period' in bill ? (bill.originalDueCents / 100).toFixed(2) : amount;
    setDraft(previewDraft(data, card.id, repository.today, bill, { amount, balance, paidDate: repository.today,
      dueDate: 'statement' in bill ? bill.statement.dueDate : bill.dueDate }));
  };
  const close = () => { if (!busy) setDraft(undefined); };
  const trigger = <Button type="button" variant={prominent ? 'primary' : 'soft'} className="shrink-0 whitespace-nowrap" onClick={open} aria-haspopup="dialog">
    {'statement' in bill ? '登记还款' : '核对账单'}
  </Button>;
  if (!draft) return trigger;

  const { bill: target, values, ledger, cardId, today, preview, problem } = draft;
  const formal = 'statement' in target;
  const period = formal ? target.statement.statementPeriod : target.period;
  const amount = target.remainingCents;
  // Keep the opening snapshot while editing. Commit checks the live ledger against this preview.
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !preview) return;
    const submitted = readFields(event.currentTarget);
    if (Object.entries(submitted).some(([name, value]) => value !== (values[name] ?? ''))) {
      setDraft(previewDraft(ledger, cardId, today, target, submitted));
      setError('登记信息已变化，请核对新预览后再确认');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const { next, statementId, remainingCents } = commitRepayment(data, preview);
      await updateData(next);
      setDraft(undefined);
      const receipt = { statementId, cardName: card.cardName, period, amountCents: preview.amountCents,
        remainingCents, linked: !!preview.input.bankAccountId };
      notify(`${card.cardName} · ${period} ${receiptMessage(receipt, formatCents)}`);
      onPaid?.(receipt);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '还款保存失败，请重试');
    } finally { setBusy(false); }
  }

  return <>{trigger}
    <Modal title={formal ? '登记还款' : '核对预估账单并登记还款'} onClose={close}>
      <form onSubmit={save} autoComplete="off" className="space-y-4 text-left text-sm font-normal text-ink" onChange={event => {
        setError('');
        setDraft(previewDraft(ledger, cardId, today, target, readFields(event.currentTarget)));
      }}>
        <div className="rounded-xl bg-slate-50 p-4 text-sm font-medium leading-6">
          <p className="font-semibold text-ink">{card.bankName} · {card.cardName} · {card.last4}</p>
          <p className="mt-1 tabular-nums text-slate-600">{period} 账单 · {formal ? '剩余待还' : '预估待还'} {formatCents(amount)}</p>
          {!!target.deductedRepaymentCents && <p className="mt-2 text-xs font-semibold leading-5 text-amber-700">
            原始应还 {formatCents(target.originalDueCents)}，已抵扣导入还款 {formatCents(target.deductedRepaymentCents)}。本次只登记新增还款。</p>}
          <p className="mt-2 text-xs leading-5 text-slate-500">{formal ? '默认全额，可改为部分还款。账单总额保持不变。'
            : '请对照银行账单核对应还总额与到期日，确认后先建档再登记还款。'}仅登记已发生的还款，不发起转账。</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {!formal && <>
            <Field label="出账时原始应还（元）"><input className={inputClass} name="balance" type={hidden ? 'password' : 'number'} inputMode="decimal"
              required min="0.01" step="0.01" defaultValue={values.balance} /></Field>
            <Field label="到期日"><input className={inputClass} name="dueDate" type="date" required defaultValue={target.dueDate} /></Field>
            <BankBalanceFields quick />
          </>}
          <Field label="本次登记金额（元）"><input className={inputClass} name="amount" type={hidden ? 'password' : 'number'} inputMode="decimal"
            required min="0.01" step="0.01" defaultValue={values.amount} /></Field>
          <PaymentFields />
          <Field label="备注（可选）"><input name="note" className={inputClass} /></Field>
        </div>
        {preview && <p aria-live="polite" className="rounded-xl bg-brand-soft p-3 font-semibold tabular-nums leading-6 text-brand">
          {!formal && <>登记前待还 {formatCents(preview.beforeCents)} · </>}
          {preview.isPartial ? '部分还款' : '全额还款'} · 本次 {formatCents(preview.amountCents)} · 登记后剩余待还 {formatCents(preview.remainingCents)}
        </p>}
        {(error || problem) && <p role="alert" className="text-sm font-semibold text-rose-700">{text(error || problem || '')}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>取消</Button>
          <Button type="submit" disabled={busy || !preview}>{busy ? '保存中…' : formal ? '确认登记还款' : '确认建档并登记'}</Button>
        </div>
      </form>
    </Modal>
  </>;
}

function CumulativeDue({ row }: { row: RepaymentCard }) {
  const [, month, day] = row.openStatements[0].statement.dueDate.split('-');
  return <span className="tabular-nums">共 {row.openStatements.length} 期累计待还 <AnimatedMoney cents={row.knownRemainingCents} className="font-semibold tracking-tight text-ink" />（最近一期 {Number(month)}-{Number(day)} 到期）</span>;
}

export function RepaymentBreakdown({ overview, primary = 'total' }: {
  overview: FinancialFacts['repayment']; primary?: 'formal' | 'total';
}) {
  const multiple = overview.cards.filter(row => row.openStatements.length > 1);
  return <>
    {primary === 'total' && <>正式 <AnimatedMoney cents={overview.knownRemainingCents} /> · </>}
    预估待核对 <AnimatedMoney cents={overview.projectedRemainingCents} />
    {primary === 'formal' && overview.projectedRemainingCents > 0 && <> · 含预估合计 <AnimatedMoney cents={overview.totalDueCents} /></>}
    {multiple.map(row => <span key={row.card.id} className="mt-1 block">{row.card.bankName} · {row.card.last4} <CumulativeDue row={row} /></span>)}
  </>;
}

/** Each countdown travels with its own source, amount and payment target. */
export function RepaymentLines({ row, actions, onPaid }: { row: RepaymentCard; actions?: boolean; onPaid?: Receipt }) {
  const { repository } = useLedger();
  const { card, openStatements, projectedStatement, formalDaysLeft, projectedDaysLeft } = row;
  const first = openStatements[0];
  if (!first && !projectedStatement) {
    const latest = row.settledStatements[0]?.statement;
    if (latest?.coverageStatus === 'missing') return <RepaymentBadge urgency="soon">账单待核对</RepaymentBadge>;
    if (!latest || latest.statementPeriod < latestClosedCycle(card, repository.today).period) {
      return <RepaymentBadge urgency="unset">暂无账单</RepaymentBadge>;
    }
    return <RepaymentBadge urgency={row.urgency}>{row.statusLabel}</RepaymentBadge>;
  }
  const line = (bill: Bill, days: number | null) => {
    const formal = 'statement' in bill;
    return <span className="flex flex-wrap items-center justify-between gap-3">
      <span className={cn('flex gap-2', actions ? 'flex-col items-start' : 'flex-wrap items-center')}>
        <Countdown badge days={days} projected={!formal} />
        <span className="text-xs font-medium text-slate-600">{formal ? openStatements.length > 1 ? '最近一期' : '正式待还' : '预估待核对'}
          <strong className="ml-1.5 inline-block text-base font-semibold tabular-nums tracking-tight text-ink"><AnimatedMoney cents={bill.remainingCents} /></strong>
        </span>
      </span>
      {actions && <QuickRepayment card={card} bill={bill} onPaid={onPaid} />}
    </span>;
  };
  return <span className="block space-y-3">
    {openStatements.length > 1 && <span className="block text-xs font-medium leading-5 text-slate-600"><CumulativeDue row={row} /></span>}
    {first && line(first, formalDaysLeft)}
    {projectedStatement && line(projectedStatement, projectedDaysLeft)}
  </span>;
}

export function CardSnapshot({ card, row, onInspect, onPaid, attention }: {
  card: Card; row?: RepaymentCard; onInspect?: () => void; onPaid?: Receipt;
  attention?: { to: string; label: string };
}) {
  const { text } = usePrivacy();
  const { repository } = useLedger();
  const headline = cardAnnualFeeHeadline(card, repository.today);
  const gap = card.status === 'active' && headline.status === 'action_needed';
  const identity = <><span className="min-w-0 break-words border-l-2 pl-2.5" style={{ borderColor: card.themeColor }}>
    {card.bankName} · {card.cardName} <span className="whitespace-nowrap text-sm font-medium tabular-nums text-slate-500">· {card.last4}{card.status === 'archived' && ' · 已归档'}</span>
  </span><ChevronRight size={16} className="shrink-0 text-slate-400" /></>;
  const identityStyle = 'flex w-full items-center justify-between gap-2 text-left text-[15px] font-semibold tracking-tight text-ink transition-colors hover:text-brand';
  return <article className="surface card-snapshot flex min-w-0 flex-col gap-5 rounded-2xl p-5 sm:p-6">
    <h3>{onInspect ? <button type="button" className={identityStyle} onClick={onInspect} aria-haspopup="dialog">{identity}</button>
      : <Link className={identityStyle} to={`/cards?tab=statements&card=${encodeURIComponent(card.id)}`}>{identity}</Link>}</h3>
    {row ? <RepaymentLines row={row} actions onPaid={onPaid} /> : <span className="text-xs font-medium text-slate-500">无待还账单</span>}
    <div className="mt-auto flex flex-wrap justify-between gap-2 border-t border-slate-200 pt-4 text-xs leading-5">
      {gap ? <Link className="font-semibold text-amber-700 hover:underline" to={`/cards?waiver=${encodeURIComponent(card.id)}`}>
        {text(headline.badge)} →</Link> : <span className="font-medium text-slate-500">{text(headline.badge)}</span>}
      {attention && <Link className="font-semibold text-brand hover:underline" to={attention.to}>{attention.label} →</Link>}
    </div>
  </article>;
}
