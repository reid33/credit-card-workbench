import { useState, type FormEvent } from 'react';
import { quickRepayStatement, type Card, type ProjectedStatement, type RepaymentCard, type StatementOverview } from '../domain';
import { cents, field } from './CardEntry';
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

export function QuickRepayment({ card, bill, onPaid }: { card: Card; bill: Bill; onPaid?: (statementId: string) => void }) {
  const { data, updateData, notify } = useLedger();
  const { formatCents } = usePrivacy();
  const [target, setTarget] = useState<Bill>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = () => { setError(''); setTarget(bill); };
  const close = () => { if (!busy) setTarget(undefined); };
  const trigger = <Button type="button" className="flex-1 whitespace-nowrap sm:max-w-44" onClick={open}>已还 ✓</Button>;
  if (!target) return trigger;

  const formal = 'statement' in target;
  const period = formal ? target.statement.statementPeriod : target.period;
  const amount = formal ? target.remainingCents : target.balanceCents;
  const locked = formal && (card.status === 'archived' || target.statement.remainingAmountAsOfCents !== undefined);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !target) return;
    setBusy(true);
    setError('');
    try {
      const form = new FormData(event.currentTarget);
      const next = quickRepayStatement(data, card.id, target, {
        amountCents: cents(form, 'amount'), paidDate: field(form, 'paidDate'),
        dueDate: field(form, 'dueDate') || undefined, bankAccountId: field(form, 'bankAccountId') || undefined,
      });
      await updateData(next);
      setTarget(undefined);
      notify(`${card.cardName} · ${period} 已登记还清，可在账单页核对`);
      onPaid?.(next.repayments[next.repayments.length - 1].statementId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '还款保存失败，请重试');
    } finally { setBusy(false); }
  }

  return <>{trigger}
    <Modal title="确认已还清" onClose={close}>
      <form onSubmit={save} className="space-y-4">
        <div className="rounded-xl bg-slate-50 p-3 text-sm">
          <p className="font-extrabold text-ink">{card.bankName} · {card.cardName} · {card.last4}</p>
          <p className="mt-1 text-slate-600">{period} 账单 · {formal ? '剩余待还' : '预估待还'} {formatCents(amount)}</p>
          <p className="mt-2 text-xs leading-5 text-slate-500">{!formal ? '请按银行账单核对金额与到期日。确认后将同时建档并登记还清。'
            : locked ? '按当前账单余额登记还清。' : '调整金额将同时修正本期应还。仅还一部分时，请在账单页登记部分还款。'}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="应还金额（元）"><input className={inputClass} name="amount" type="number" required min="0.01" step="0.01"
            defaultValue={(amount / 100).toFixed(2)} readOnly={locked} /></Field>
          {!formal && <Field label="到期日"><input className={inputClass} name="dueDate" type="date" required defaultValue={target.dueDate} /></Field>}
          <PaymentFields />
        </div>
        {error && <p role="alert" className="text-sm font-bold text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>取消</Button>
          <Button type="submit" disabled={busy}>{busy ? '保存中…' : '确认已还清 ✓'}</Button>
        </div>
      </form>
    </Modal>
  </>;
}
