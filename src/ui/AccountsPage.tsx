import { useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowDownLeft, ArrowLeftRight, ChevronDown, Landmark, Plus, ScanLine } from 'lucide-react';
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  ACCOUNT_TYPES, accountBalance, accountMovements, addIncome, addTransfer, familyCashFlow, INCOME_TYPES,
  parseMoneyToCents, periodMonths, reconcileAccount, summarizeWorkLedger, TRANSFER_KINDS, validateBankDocuments, WORK_ACCOUNT,
  type AccountTransfer, type BankAccount, type IncomeRecord, type LedgerData,
} from '../domain';
import { chartPalette, percent, tick } from './analyticsCharts';
import { usePrivacy } from './privacy';
import { Badge, Button, CardSurface, cn, EmptyState, Field, inputClass, Modal, Progress } from './components';
import { useLedger } from './context';
import { BankOptions, QuickBooking, StatementOptions } from './QuickBooking';

const titles = { account: '新增银行账户', income: '录收入', transfer: '账户互转 / 还款', snapshot: '录入对账快照' };
type Action = keyof typeof titles;
const options = (labels: Record<string, string>) => Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>);
const rate = (value: number | null) => value === null ? '—' : percent(value);

function AccountDialog({ action, accountId, paymentId, close }: { action: Action; accountId: string; paymentId?: string; close: () => void }) {
  const { formatCents } = usePrivacy();
  const { data, updateData, notify, repository } = useLedger();
  const [bankId, setBankId] = useState(accountId);
  const account = data.bankAccounts?.find(row => row.id === bankId);
  const payment = data.repayments.find(row => row.paymentId === paymentId);
  const [kind, setKind] = useState<AccountTransfer['kind']>(payment ? 'card_repayment' : 'bank_transfer');
  const [incomeType, setIncomeType] = useState<IncomeRecord['incomeType']>('salary');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const today = repository.today;
  const snapshot = action === 'snapshot';
  const work = action === 'transfer' && kind === 'work_deposit';
  const paymentCard = data.cards.find(row => row.id === payment?.cardId);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    const fields = new FormData(event.currentTarget);
    const text = (name: string) => String(fields.get(name) ?? '').trim();
    try {
      const id = crypto.randomUUID();
      const date = payment?.paidDate ?? text('date');
      const amountCents = payment?.amountCents ?? parseMoneyToCents(text('amount'));
      const note = text('note');
      let next: LedgerData;
      if (action === 'account') {
        const bank: BankAccount = { id, bankName: text('bank'), alias: text('alias'), last4: text('last4'), themeColor: text('color'),
          accountType: text('type') as BankAccount['accountType'], openingDate: date, openingBalanceCents: amountCents };
        next = { ...data, bankAccounts: [...data.bankAccounts ?? [], bank] };
      } else if (!account) throw new Error('请选择银行账户');
      else if (snapshot) {
        next = { ...data, bankAccounts: data.bankAccounts?.map(row => row.id === account.id ? { ...row, reconciledBalanceCents: amountCents, reconciledAsOf: date } : row) };
      } else if (action === 'income') {
        next = addIncome(data, { id, accountId: bankId, incomeType, source: text('source'), date, amountCents, note }, text('expense'));
      } else {
        const statement = kind === 'card_repayment' ? data.statements.find(row => row.id === (payment?.statementId ?? text('statement'))) : undefined;
        next = addTransfer(data, { id, date, kind, amountCents, fromAccountId: work ? WORK_ACCOUNT : bankId,
          toAccountId: work ? bankId : statement?.cardId ?? text('target'), linkedStatementId: statement?.id, linkedPaymentId: payment?.paymentId, note }, today);
      }
      validateBankDocuments(next);
      await updateData(next);
      notify(snapshot ? '独立快照已保存，账面余额由单据推导' : '已保存，账户与净资产已更新');
      close();
    } catch (reason) { setError(reason instanceof Error ? reason.message : '保存失败'); }
    finally { setBusy(false); }
  }
  return <Modal title={payment ? '为已记录还款补关联银行扣款' : titles[action]} onClose={close}>
    <form className="space-y-4" onSubmit={submit}>
      {payment && <p className="rounded-xl bg-blue-50 p-3 text-sm">{paymentCard?.cardName} · {payment.paidDate} · {formatCents(payment.amountCents)}<br />仅补记银行扣款，沿用已有还款记录。</p>}
      {action === 'account' ? <div className="grid gap-3 sm:grid-cols-2">
        <Field label="银行 / 机构"><input className={inputClass} name="bank" required /></Field>
        <Field label="账户别名"><input className={inputClass} name="alias" placeholder="例如：星海工资卡" required /></Field>
        <Field label="尾号（4 位）"><input className={inputClass} name="last4" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required /></Field>
        <Field label="账户类型"><select className={inputClass} name="type">{options(ACCOUNT_TYPES)}</select></Field>
        <Field label="主题色"><input type="color" className="h-9 w-16" defaultValue={chartPalette.slate} name="color" /></Field>
      </div> : <>
        {action === 'transfer' && !payment && <Field label="业务类型"><select className={inputClass} value={kind} onChange={e => setKind(e.target.value as typeof kind)}>{options(TRANSFER_KINDS)}</select></Field>}
        <Field label={snapshot ? '对账账户' : action === 'income' || work ? '收款账户' : '转出账户'}>
          <select required className={inputClass} value={bankId} onChange={e => setBankId(e.target.value)}><option value="">请选择银行账户</option><BankOptions /></select></Field>
        {action === 'income' && <>
          <Field label="收入类型"><select className={inputClass} value={incomeType} onChange={e => setIncomeType(e.target.value as typeof incomeType)}>{options(INCOME_TYPES)}</select></Field>
          {incomeType === 'reimbursement' && <Field label="关联单位垫付" hint="关联须全额匹配。独立入账仅用于未登记的历史垫付，均不计家庭收入。">
            <select className={inputClass} name="expense"><option value="">独立入账</option>
              {summarizeWorkLedger(data).expenses.filter(row => row.status !== 'reimbursed').map(row => <option key={row.key} value={row.key}>{row.title} · {formatCents(row.amountCents)}</option>)}
            </select></Field>}
          <Field label="收入来源"><input name="source" className={inputClass} placeholder={INCOME_TYPES[incomeType]} required /></Field>
        </>}
        {action === 'transfer' && !payment && !work && (kind === 'card_repayment'
          ? <Field label="信用卡账单" hint="同步记录还款，不能超过当前待还金额。"><select className={inputClass} name="statement" required><option value="">请选择待还账单</option><StatementOptions /></select></Field>
          : <Field label="转入账户"><select required className={inputClass} name="target"><option value="">请选择银行账户</option><BankOptions /></select></Field>)}
      </>}
      {snapshot && <p className="rounded-xl bg-blue-50 p-3 text-xs leading-5 text-blue-900">请独立抄录银行对账单的截止日期和余额。系统按该日回算差额，不会改写账面余额。
        {account?.reconciledAsOf && account.reconciledBalanceCents !== undefined && <strong className="block">上次：{account.reconciledAsOf} · {formatCents(account.reconciledBalanceCents)}</strong>}</p>}
      {!payment && <div className="grid gap-3 sm:grid-cols-2">
        <Field label={snapshot ? '对账日期' : action === 'account' ? '开户日期' : '日期'}><input className={inputClass} type="date" name="date" required defaultValue={today} max={kind === 'card_repayment' ? today : undefined} /></Field>
        <Field label={snapshot ? '对账单余额（元）' : action === 'account' ? '期初余额（元）' : '金额（元）'}><input className={inputClass} name="amount" inputMode="decimal" required placeholder="0.00" /></Field>
      </div>}
      {(action === 'income' || action === 'transfer') && <Field label="备注（选填）"><input className={inputClass} name="note" /></Field>}
      {error && <p role="alert" className="text-sm font-bold text-red-700">{error}</p>}
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={close}>取消</Button><Button type="submit" disabled={busy}>保存</Button></div>
    </form>
  </Modal>;
}

function BankDetails({ bank }: { bank: BankAccount }) {
  const { formatCents, text } = usePrivacy();
  const { data } = useLedger();
  const rows = accountMovements(data, bank.id);
  const check = reconcileAccount(data, bank);
  return <CardSurface>
    <h2 className="font-extrabold">{bank.alias} · 收支与互转明细</h2>
    <p className="my-2 text-xs leading-5 text-slate-500">{bank.openingDate} 期初 {formatCents(bank.openingBalanceCents)} · {rows.length} 笔
      {check.status !== 'unverified' && <>　{bank.reconciledAsOf} 账面 {formatCents(check.bookCents)} / 对账单 {formatCents(bank.reconciledBalanceCents!)}</>}</p>
    <ul className="max-h-80 divide-y divide-slate-100 overflow-auto pr-2">
      {rows.map(row => <li className="flex items-center gap-3 py-3 text-sm" key={row.id}>
        <div className="min-w-0 flex-1"><div className="break-words font-bold">{row.transactionId
          ? <Link className="text-brand" to={`/ledger?transaction=${encodeURIComponent(row.transactionId)}`}>{row.title} ↗</Link> : row.title}</div>
          <p className="mt-1 text-xs text-slate-500">{row.date} {text(row.note ?? '')}</p></div>
        <strong className={row.changeCents > 0 ? 'text-emerald-700' : 'text-slate-800'}>{formatCents(row.changeCents, true)}</strong>
      </li>)}
    </ul>
  </CardSurface>;
}

function CashFlowCharts() {
  const { formatCents, moneyTick } = usePrivacy();
  const { data, repository } = useLedger();
  const [month, setMonth] = useState(repository.currentMonth);
  const [annual, setAnnual] = useState(false);
  const period = annual ? month.slice(0, 4) : month;
  const report = useMemo(() => familyCashFlow(data, period), [data, period]);
  const series = useMemo(() => periodMonths(annual ? `${period}-12` : month, 12).map(key => {
    const row = familyCashFlow(data, key);
    return { ...row, month: key, ratePercent: row.savingsRate === null ? null : row.savingsRate * 100 };
  }), [data, month, annual, period]);
  return <CardSurface className="min-w-0">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-extrabold">{period} · 家庭收支</h2>
      <div className="flex flex-wrap gap-2"><div className="insight-toggle"><button aria-pressed={!annual} onClick={() => setAnnual(false)}>月度</button><button aria-pressed={annual} onClick={() => setAnnual(true)}>年度</button></div>
        <input type="month" aria-label="收支月份" className="rounded-xl border px-3 text-sm" value={month} onChange={e => e.target.value && setMonth(e.target.value)} /></div></div>
    <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 lg:grid-cols-4">
      {[['真实家庭收入', formatCents(report.incomeCents)], ['家庭净消费', formatCents(report.expenseCents)], ['净结余', formatCents(report.surplusCents, true)], ['储蓄率', rate(report.savingsRate)]].map(([name, value]) =>
        <div key={name}><dt className="text-xs font-bold text-slate-500">{name}</dt><dd className="mt-1 break-all text-lg font-black sm:text-xl">{value}</dd></div>)}
    </dl>
    <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2.4fr)]">
      <div><h3 className="font-bold">收入结构</h3>
        {report.structure.map(row => <div className="mt-4" key={row.key}><div className="mb-1.5 flex justify-between gap-2 text-xs"><span>{row.label}</span><b>{formatCents(row.amountCents)}</b></div>
          <Progress value={report.incomeCents ? 100 * (row.amountCents / report.incomeCents) : 0} /></div>)}
      </div>
      <div className="min-w-0"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold">月度收支对比</h3>
        <div className="flex flex-wrap gap-3 text-xs font-bold text-slate-600">
          <span><span className="text-brand">■</span> 收入</span>
          <span><span className="text-[color:var(--chart-graphite)]">■</span> 消费</span>
          <span><span className="text-amber-700">■</span> 结余</span>
          <span><span style={{ color: chartPalette.slate }}>━</span> 储蓄率</span>
        </div></div>
        <div className="mt-3 h-60"><ResponsiveContainer width="100%" height="100%"><ComposedChart data={series}>
          <CartesianGrid vertical={false} strokeDasharray="4 4" stroke="var(--border-subtle)" />
          <XAxis dataKey="month" tick={tick} tickFormatter={(key: string) => key.slice(2).replace('-', '/')} axisLine={false} tickLine={false} />
          <YAxis width={58} tick={tick} tickFormatter={moneyTick} axisLine={false} tickLine={false} />
          <YAxis width={45} yAxisId="rate" orientation="right" tick={tick} tickFormatter={value => `${value}%`} axisLine={false} tickLine={false} />
          <Tooltip content={({ active, payload }) => {
            const point: typeof series[number] | undefined = payload?.[0]?.payload;
            return active && point ? <div className="insight-tooltip"><b>{point.month}</b>收入 {formatCents(point.incomeCents)}<br />消费 {formatCents(point.expenseCents)}<br />结余 {formatCents(point.surplusCents)}<br />储蓄率 {rate(point.savingsRate)}</div> : null;
          }} />
          <Bar dataKey="incomeCents" fill="var(--brand-primary)" isAnimationActive={false} />
          <Bar dataKey="expenseCents" fill="var(--chart-graphite)" isAnimationActive={false} />
          <Bar dataKey="surplusCents" fill="var(--accent-amber)" isAnimationActive={false} />
          <Line yAxisId="rate" dataKey="ratePercent" stroke={chartPalette.slate} strokeWidth={2} dot={{ r: 2 }} isAnimationActive={false} />
        </ComposedChart></ResponsiveContainer></div>
      </div>
    </div>
    <p className="mt-4 text-xs leading-5 text-slate-500">净结余 = 真实收入 − 已确认家庭净消费。收入包含已实现分红，不含备用金、报销、账户互转与持仓浮盈。无收入时储蓄率显示为 —。</p>
  </CardSurface>;
}

export function AccountsPage() {
  const { formatCents } = usePrivacy();
  const { data } = useLedger();
  const [params, setParams] = useSearchParams();
  const banks = data.bankAccounts ?? [];
  const selected = banks.find(row => row.id === params.get('account'));
  const paymentId = params.get('payment') ?? undefined;
  const [dialog, setDialog] = useState<Action | undefined>(() => banks.length && paymentId ? 'transfer' : selected && params.has('reconcile') ? 'snapshot' : undefined);
  function close() {
    setDialog(undefined);
    if (paymentId || params.has('reconcile')) setParams(selected ? { account: selected.id } : {}, { replace: true });
  }
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-[11px] font-bold uppercase tracking-[.18em] text-brand">Banking & cash flow</p><h1 className="mt-1 text-2xl font-black">银行分账户与收支</h1></div>
      <div className="flex flex-wrap gap-2"><Button variant="ghost" onClick={() => setDialog('account')}><Plus size={16} />新增账户</Button>
        <Button variant="soft" disabled={!banks.length} onClick={() => setDialog('income')}><ArrowDownLeft size={16} />录收入</Button>
        <Button variant="soft" disabled={!banks.length} onClick={() => setDialog('transfer')}><ArrowLeftRight size={16} />互转 / 还款</Button>
        <Button variant="soft" disabled={!banks.length} onClick={() => setDialog('snapshot')}><ScanLine size={16} />对账快照</Button><QuickBooking /></div>
    </div>
    {banks.length ? <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{banks.map(bank => {
      const check = reconcileAccount(data, bank);
      const open = selected === bank;
      return <button key={bank.id} aria-expanded={open} onClick={() => setParams(open ? {} : { account: bank.id }, { replace: true })}
        className={cn('rounded-2xl border bg-white p-5 text-left text-ink shadow-card transition hover:border-brand', open && 'ring-2 ring-brand ring-offset-2')}
        style={{ borderTop: `3px solid ${bank.themeColor}` }}>
        <span className="flex items-center justify-between gap-2"><b className="flex items-center gap-2"><Landmark size={18} />{bank.alias}</b><span className="text-xs tracking-widest">•••• {bank.last4}</span></span>
        <span className="mt-2 block text-xs text-slate-500">{bank.bankName} · {ACCOUNT_TYPES[bank.accountType]}</span>
        <strong className="my-5 block break-all text-3xl font-black tracking-tight">{formatCents(accountBalance(data, bank.id))}</strong>
        <span className="flex flex-wrap items-center justify-between gap-2">
          <Badge tone={check.status === 'pass' ? 'green' : check.status === 'error' ? 'red' : 'amber'}>
            {check.differenceCents === null ? '未验证' : `${bank.reconciledAsOf} · ${check.differenceCents ? `差额 ${formatCents(check.differenceCents, true)}` : '已对平'}`}</Badge>
          <span className="inline-flex items-center gap-1 text-xs font-bold">{open ? '收起明细' : '查看明细'}<ChevronDown size={15} className={open ? 'rotate-180' : ''} /></span>
        </span>
      </button>;
    })}</div> : <EmptyState icon={Landmark} title="先添加一个资金账户" detail="登记期初余额后，收入、消费和划转将自动更新账面余额。" />}
    {selected && <BankDetails bank={selected} />}
    <CashFlowCharts />
    {dialog && <AccountDialog action={dialog} accountId={selected?.id ?? ''} paymentId={dialog === 'transfer' ? paymentId : undefined} close={close} />}
  </div>;
}
