import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import {
  cardAnnualFeeHeadline, commitRepayment, parseMoneyToCents, previewRepayment, repaymentCountdown,
  type Card, type LedgerData, type ProjectedStatement, type RepaymentCard, type StatementOverview,
} from '../domain';
import { Button, cn, Field, inputClass, Modal } from './components';
import { useLedger } from './context';
import { usePrivacy } from './privacy';
import { BankOptions } from './QuickBooking';

const badgeStyles = {
  critical: 'bg-rose-600 text-white',
  soon: 'bg-orange-100 text-orange-800',
  watch: 'bg-blue-100 text-blue-800',
  safe: 'bg-emerald-100 text-emerald-800',
  unset: 'bg-slate-100 text-slate-600',
};

export function RepaymentBadge({ urgency, statusLabel }: Pick<RepaymentCard, 'urgency' | 'statusLabel'>) {
  return <span className={cn('inline-flex shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-extrabold tabular-nums',
    badgeStyles[urgency])}>{statusLabel}</span>;
}

export function PaymentFields() {
  const { data, repository } = useLedger();
  return <>
    <Field label="还款日期"><input className={inputClass} type="date" name="paidDate" required defaultValue={repository.today} max={repository.today} /></Field>
    {!!data.bankAccounts?.length && <>
      <Field label="扣款账户（可选）"><select className={inputClass} name="bankAccountId">
        <option value="">仅声明还款，不扣减账户余额</option><BankOptions />
      </select></Field>
      <p className="text-xs leading-5 text-slate-500 sm:col-span-2">选择储蓄卡会同时记一笔账户划转。核实银行入账后，可在还款记录中升级原声明。</p>
    </>}
  </>;
}

type Bill = StatementOverview | ProjectedStatement;
type Receipt = (statementId: string) => void;

export function BankBalanceFields({ quick = false }: { quick?: boolean }) {
  const { repository } = useLedger();
  const { hidden } = usePrivacy();
  return <>
    <Field label="银行快照剩余应还（可选）"><input className={inputClass} type={hidden ? 'password' : 'number'} inputMode="decimal"
      name="remaining" min="0" step="0.01" placeholder="银行显示的剩余余额" /></Field>
    <Field label="快照日期（可选）"><input className={inputClass} type="date" name="balanceAsOf" max={repository.today} /></Field>
    <p className="text-xs text-slate-500 sm:col-span-2">银行提供剩余余额时，请同时填写快照日期。快照优先，已含导入还款。{quick && '本次还款日期须晚于快照日期。'}</p>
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

export function QuickRepayment({ card, bill, onPaid }: { card: Card; bill: Bill; onPaid?: Receipt }) {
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
  const trigger = <Button type="button" className="shrink-0 whitespace-nowrap" onClick={open} aria-haspopup="dialog">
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
      notify(`${card.cardName} · ${period} 已登记${remainingCents ? `部分还款，剩余待还 ${formatCents(remainingCents)}` : '还清'}，待银行确认`);
      onPaid?.(statementId);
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
        <div className="rounded-xl bg-slate-50 p-3 text-sm">
          <p className="font-extrabold text-ink">{card.bankName} · {card.cardName} · {card.last4}</p>
          <p className="mt-1 text-slate-600">{period} 账单 · {formal ? '剩余待还' : '预估待还'} {formatCents(amount)}</p>
          {!!target.deductedRepaymentCents && <p className="mt-2 text-xs font-bold text-amber-800">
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
        {preview && <p aria-live="polite" className="rounded-xl bg-blue-50 p-3 font-bold text-blue-900">
          {!formal && <>登记前待还 {formatCents(preview.beforeCents)} · </>}
          {preview.isPartial ? '部分还款' : '全额还款'} · 本次 {formatCents(preview.amountCents)} · 登记后剩余待还 {formatCents(preview.remainingCents)}
        </p>}
        {(error || problem) && <p role="alert" className="text-sm font-bold text-red-700">{text(error || problem || '')}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>取消</Button>
          <Button type="submit" disabled={busy || !preview}>{busy ? '保存中…' : formal ? '确认登记还款' : '确认建档并登记'}</Button>
        </div>
      </form>
    </Modal>
  </>;
}

/** Each countdown travels with its own source, amount and payment target. */
export function RepaymentLines({ row, actions, onPaid }: { row: RepaymentCard; actions?: boolean; onPaid?: Receipt }) {
  const { formatCents } = usePrivacy();
  const { card, openStatements, projectedStatement, formalDaysLeft, projectedDaysLeft } = row;
  const first = openStatements[0];
  const line = (bill: Bill, days: number | null) => {
    const formal = 'statement' in bill;
    return <span className="flex flex-wrap items-center justify-between gap-2">
      <span className="flex flex-wrap items-center gap-2">
        <RepaymentBadge {...repaymentCountdown(days, !formal)} />
        <span className="text-xs font-semibold text-slate-600">{formal ? openStatements.length > 1 ? `${openStatements.length} 期·最近` : '正式待还' : '预估待核对'}
          <strong className="ml-1 text-base font-extrabold tabular-nums text-ink">{formatCents(bill.remainingCents)}</strong>
        </span>
      </span>
      {actions && <QuickRepayment card={card} bill={bill} onPaid={onPaid} />}
    </span>;
  };
  return <span className="block space-y-2">
    {first && line(first, formalDaysLeft)}
    {projectedStatement && line(projectedStatement, projectedDaysLeft)}
    {!first && !projectedStatement && <RepaymentBadge urgency={row.urgency}
      statusLabel={row.settledStatements[0]?.statement.coverageStatus === 'missing' ? '账单待核对'
        : row.settledStatements.length ? row.statusLabel : '暂无已知待还'} />}
  </span>;
}

export function CardSnapshot({ card, row, onInspect, onPaid }: {
  card: Card; row?: RepaymentCard; onInspect?: () => void; onPaid?: Receipt;
}) {
  const { text } = usePrivacy();
  const { repository } = useLedger();
  const headline = cardAnnualFeeHeadline(card, repository.today);
  const gap = card.status === 'active' && headline.status === 'action_needed';
  const identity = <><span className="min-w-0 break-words border-l-4 pl-2.5" style={{ borderColor: card.themeColor }}>
    {card.bankName} · {card.cardName} <span className="whitespace-nowrap text-slate-500">· {card.last4}{card.status === 'archived' && ' · 已归档'}</span>
  </span><ChevronRight size={16} className="shrink-0 text-slate-400" /></>;
  const identityStyle = 'flex w-full items-center justify-between gap-1 text-left text-sm font-extrabold text-ink hover:text-brand';
  return <article className={cn('flex min-w-0 flex-col gap-3 rounded-2xl border bg-white p-4 shadow-sm',
    row?.urgency === 'critical' ? 'border-rose-200' : row?.urgency === 'soon' ? 'border-orange-200' : 'border-slate-200')}>
    <h3>{onInspect ? <button type="button" className={identityStyle} onClick={onInspect} aria-haspopup="dialog">{identity}</button>
      : <Link className={identityStyle} to={`/cards?tab=statements&card=${encodeURIComponent(card.id)}`}>{identity}</Link>}</h3>
    {row ? <RepaymentLines row={row} actions onPaid={onPaid} /> : <span className="text-xs text-slate-500">无待还账单</span>}
    <div className="mt-auto border-t border-slate-100 pt-2 text-xs">
      {gap ? <Link className="font-extrabold text-amber-800 hover:underline" to={`/cards?waiver=${encodeURIComponent(card.id)}`}>
        {text(headline.badge)} →</Link> : <span className="font-medium text-slate-500">{text(headline.badge)}</span>}
    </div>
  </article>;
}
