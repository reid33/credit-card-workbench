import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { BriefcaseBusiness, Building2, Plus, Trash2, Undo2 } from 'lucide-react';
import {
  addWorkBook,
  addWorkEntry,
  DEFAULT_WORK_BOOK_ID,
  listWorkBooks,
  parseMoneyToCents,
  removeWorkBook,
  setWorkAdvance,
  setWorkStatus,
  spendingAccounts,
  summarizeWorkLedger,
  WORK_PAYMENT_METHODS,
  WORK_STATUSES,
  WORK_TYPES,
  type Transaction,
  type WorkLedgerEntry,
  type WorkPaymentMethod,
  type WorkStatus,
} from '../domain';
import { Badge, Button, CardSurface, cn, Field, inputClass, Modal } from './components';
import { useLedger } from './context';
import { usePrivacy } from './privacy';
import { BankOptions } from './QuickBooking';

export function WorkTransfer({ row }: { row: Pick<Transaction, 'id' | 'isWorkAdvance' | 'workBookId' | 'workReimbursementStatus'> }) {
  const { data, updateData, notify } = useLedger();
  const [saving, setSaving] = useState(false);
  const books = listWorkBooks(data);
  const settled = row.workReimbursementStatus === 'reimbursed';
  const currentBook = books.find(b => b.id === (row.workBookId ?? DEFAULT_WORK_BOOK_ID)) ?? books[0];

  async function transfer(targetBookId = DEFAULT_WORK_BOOK_ID) {
    setSaving(true);
    try {
      const nextEnabled = !row.isWorkAdvance;
      await updateData(setWorkAdvance(data, row.id, nextEnabled, targetBookId));
      const targetName = books.find(b => b.id === targetBookId)?.name ?? '单位账本';
      notify(row.isWorkAdvance ? '已撤回单位划转，恢复个人统计口径' : `已划入【${targetName}】，个人消费已剔除`);
    } catch (error) { notify(error instanceof Error ? error.message : '划转失败', 'error'); }
    finally { setSaving(false); }
  }

  return <button type="button" disabled={saving} onClick={() => void transfer()}
    title={settled ? '撤回将解除关联报销；银行回款保留为独立入账' : `划入或撤回均保留原流水的核实状态（当前默认：${currentBook.name}）`}
    className={cn('inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold disabled:opacity-50',
      row.isWorkAdvance ? 'bg-amber-100 text-amber-900 hover:bg-amber-200' : 'bg-indigo-100 text-indigo-800 hover:bg-indigo-200')}>
    {row.isWorkAdvance ? <><Undo2 size={13} />单位垫付 · 撤回</> : <><BriefcaseBusiness size={13} />划入单位</>}
  </button>;
}

type WorkReport = ReturnType<typeof summarizeWorkLedger>;
const today = () => new Date().toISOString().slice(0, 10);

function EntryForm({ report, workBookId, bookName }: { report: WorkReport; workBookId: string; bookName: string }) {
  const { formatCents } = usePrivacy();
  const { data, updateData, notify } = useLedger();
  const [type, setType] = useState<WorkLedgerEntry['type']>('deposit');
  const [paymentMethod, setPaymentMethod] = useState<WorkPaymentMethod>('cash');
  const [targetBankAccountId, setTargetBank] = useState('');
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
        id: crypto.randomUUID(),
        workBookId,
        date: text('date'),
        type,
        paymentMethod: type === 'reimbursement_in' ? (targetBankAccountId ? 'bank' : 'cash') : paymentMethod,
        targetBankAccountId: type === 'reimbursement_in' && targetBankAccountId ? targetBankAccountId : undefined,
        title: text('title'),
        note: text('note'),
        status: type === 'expense' ? 'pending' : 'received',
        expenseKey: linked?.key,
        amountCents: linked?.amountCents ?? parseMoneyToCents(text('amount')),
      }));
      form.reset();
      setKey('');
      setTargetBank('');
      notify(type === 'reimbursement_in' && targetBankAccountId ? `已登记报销并同步回款至所选银行账户` : `已记入【${bookName}】`);
    } catch (error) { notify(error instanceof Error ? error.message : '保存失败', 'error'); }
    finally { setBusy(false); }
  }

  return <CardSurface className="insight-panel">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2>登记【{bookName}】往来</h2>
      <div className="insight-toggle flex-wrap" role="group" aria-label="单位往来类型">
        {(Object.keys(WORK_TYPES) as WorkLedgerEntry['type'][]).map(key => <button key={key} aria-pressed={key === type}
          onClick={() => { setType(key); setKey(''); setTargetBank(''); }}>{WORK_TYPES[key]}</button>)}
      </div>
    </div>
    <form key={type} className="mt-4 grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1.4fr_1fr_1.2fr_1.3fr_auto]" onSubmit={save}>
      {type === 'reimbursement_in' && <div className="col-span-full grid gap-3 sm:grid-cols-2">
        <Field label="关联垫付支出" hint="选择原垫付将全额核销并同步状态；也可独立入账。">
          <select className={inputClass} value={linked?.key ?? ''} onChange={e => setKey(e.target.value)}>
            <option value="">独立入账 · 无对应历史明细</option>
            {outstanding.map(row => <option key={row.key} value={row.key}>{row.date} · {row.title} · {formatCents(row.amountCents)}</option>)}
          </select>
        </Field>
        <Field label="报销打回至个人银行账户（可选）" hint="选择银行卡后将自动增加该银行余额，且绝不计入个人真实收入。">
          <select className={inputClass} value={targetBankAccountId} onChange={e => setTargetBank(e.target.value)}>
            <option value="">仅记入本单位现金/内部往来（不入个人银行）</option>
            <BankOptions />
          </select>
        </Field>
      </div>}
      <Field label="日期"><input className={cn(inputClass, 'min-w-0')} required type="date" name="date" defaultValue={today()} /></Field>
      <Field label="往来名称"><input className={inputClass} key={linked?.key ?? 'title'} required name="title" placeholder={WORK_TYPES[type]} defaultValue={linked ? `报销 · ${linked.title}` : ''} /></Field>
      <Field label="金额（元）"><input className={inputClass} key={linked?.key ?? 'amount'} required inputMode="decimal" name="amount" placeholder="0.00" readOnly={!!linked} defaultValue={linked ? String(linked.amountCents / 100) : ''} /></Field>
      {type !== 'reimbursement_in' ? (
        <Field label="收付方式">
          <select className={inputClass} value={paymentMethod} onChange={e => setPaymentMethod(e.target.value as WorkPaymentMethod)}>
            <option value="cash">现金</option>
            <option value="card">刷卡</option>
            <option value="bank">银行转账</option>
          </select>
        </Field>
      ) : (
        <Field label="入账通道">
          <input className={inputClass} readOnly value={targetBankAccountId ? '报销回个人银行' : '现金 / 内部往来'} />
        </Field>
      )}
      <Field label="备注（选填）"><input className={inputClass} name="note" /></Field>
      <Button disabled={busy} type="submit"><Plus size={15} />记一笔</Button>
    </form>
  </CardSurface>;
}

function Advances({ report, workBookId }: { report: WorkReport; workBookId: string }) {
  const { formatCents, text } = usePrivacy();
  const { data, updateData, notify } = useLedger();
  const [busy, setBusy] = useState(false);
  const books = listWorkBooks(data);

  async function change(key: string, status: WorkStatus) {
    setBusy(true);
    try {
      await updateData(setWorkStatus(data, key, status, today()));
      notify(status === 'reimbursed' ? '已全额报销并生成一笔关联入账' : '已更新报销状态');
    } catch (error) { notify(error instanceof Error ? error.message : '状态更新失败', 'error'); }
    finally { setBusy(false); }
  }

  async function moveBook(txId: string, nextBookId: string) {
    if (nextBookId === workBookId) return;
    setBusy(true);
    try {
      await updateData(setWorkAdvance(data, txId, true, nextBookId));
      const target = books.find(b => b.id === nextBookId)?.name ?? '目标账本';
      notify(`已调拨至【${target}】`);
    } catch (error) { notify(error instanceof Error ? error.message : '调拨失败', 'error'); }
    finally { setBusy(false); }
  }

  return <CardSurface className="insight-panel">
    <h2>垫付 / 支出明细 · {report.expenses.length} 笔</h2>
    <p className="insight-caption">支持现金支出与信用卡/储蓄卡划入支出。如需把报销款同时打入个人银行余额，请在上方「报销回银行 / 入账」中关联该笔垫付并选择目标银行账户。</p>
    {!report.expenses.length && <p className="mt-4 text-sm text-slate-500">本单位账本暂无支出明细，可从 <Link className="font-bold text-brand" to="/ledger">全部流水</Link> 一键「划入单位」，或在上方直接记一笔现金/刷卡支出。</p>}
    <div className="mt-3 divide-y divide-slate-100">{report.expenses.map(row => {
      const card = spendingAccounts(data).find(item => item.id === row.cardId);
      return <div key={row.key} className="grid items-center gap-3 py-3 text-sm md:grid-cols-[minmax(0,1fr)_auto_auto]">
        <div className="min-w-0"><div className="flex flex-wrap items-center gap-2">
          <Badge tone={row.cardId ? 'blue' : 'purple'}>{row.cardId ? '刷卡划入' : `${WORK_PAYMENT_METHODS[row.paymentMethod]}支出`}</Badge>
          {row.cardId ? <Link to={`/ledger?transaction=${encodeURIComponent(row.id)}`} className="break-all font-bold text-brand">{row.title} ↗</Link> : <b className="break-all">{row.title}</b>}
        </div><p className="insight-caption break-words">{row.date}{card && ` · ${card.cardName} ${card.last4}`}{row.note && ` · ${text(row.note)}`}</p></div>
        <strong>{formatCents(row.amountCents)}</strong>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={`${row.title} 报销状态`} className={cn(inputClass, 'w-36')} disabled={busy} value={row.status}
            onChange={e => void change(row.key, e.target.value as WorkStatus)}>
            {Object.entries(WORK_STATUSES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          {row.cardId && books.length > 1 && (
            <select aria-label={`${row.title} 所属单位账本`} className={cn(inputClass, 'w-36')} disabled={busy} value={workBookId}
              onChange={e => void moveBook(row.id, e.target.value)}>
              {books.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          {row.cardId && <WorkTransfer row={{ id: row.id, isWorkAdvance: true, workBookId, workReimbursementStatus: row.status }} />}
        </div>
      </div>;
    })}</div>
  </CardSurface>;
}

export function WorkLedger() {
  const { formatCents, text } = usePrivacy();
  const { data, updateData, notify } = useLedger();
  const books = listWorkBooks(data);
  const [activeBookId, setActiveBookId] = useState(books[0]?.id ?? DEFAULT_WORK_BOOK_ID);
  const [creatingBook, setCreatingBook] = useState(false);
  const [busy, setBusy] = useState(false);

  const activeBook = books.find(b => b.id === activeBookId) ?? books[0];
  const report = summarizeWorkLedger(data, activeBook.id);
  const { balanceCents, depositCents, expenseCents, cashExpenseCents, cardExpenseCents, reimbursedCents, pendingCents } = report;

  async function handleCreateBook(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get('name') ?? '').trim();
    const kind = (String(fields.get('kind') ?? 'custom') as 'internal' | 'external' | 'custom');
    const description = String(fields.get('description') ?? '').trim();
    setBusy(true);
    try {
      const next = addWorkBook(data, { name, kind, description });
      await updateData(next);
      const created = listWorkBooks(next).find(b => b.name === name);
      if (created) setActiveBookId(created.id);
      setCreatingBook(false);
      notify(`已新增独立单位账本「${name}」`);
    } catch (error) {
      notify(error instanceof Error ? error.message : '创建失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteBook(id: string) {
    setBusy(true);
    try {
      await updateData(removeWorkBook(data, id));
      setActiveBookId(DEFAULT_WORK_BOOK_ID);
      notify('已删除自定义单位账本');
    } catch (error) {
      notify(error instanceof Error ? error.message : '无法删除', 'error');
    } finally {
      setBusy(false);
    }
  }

  return <>
    {/* Independent Multi-Book Selector (NO combined grand total across different organizations) */}
    <CardSurface className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#2157A5]">Independent Work Ledgers</div>
          <p className="mt-0.5 text-xs text-[#596779]">各单位/专项账本完全独立核算、互不混算总账，可按需自由新增。</p>
        </div>
        <Button variant="soft" onClick={() => setCreatingBook(true)}><Plus size={15} />新增单位账本</Button>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {books.map(book => {
          const stats = summarizeWorkLedger(data, book.id);
          const selected = book.id === activeBook.id;
          return (
            <div key={book.id} className={cn('relative rounded-2xl border p-4 transition', selected ? 'border-[#101D2E] bg-[#101D2E] text-white' : 'border-[#E5E9EF] bg-[#FAFBFC] text-[#152334] hover:border-[#2157A5]/40')}>
              <button type="button" onClick={() => setActiveBookId(book.id)} className="block w-full text-left">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-sm font-extrabold">
                    <Building2 size={15} />{book.name}
                  </span>
                  <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-bold', book.kind === 'custom' && 'mr-7', selected ? 'bg-white/15 text-amber-200' : 'bg-slate-200/70 text-slate-600')}>
                    {book.kind === 'internal' ? '本单位' : book.kind === 'external' ? '外单位' : '自定义'}
                  </span>
                </div>
                {book.description && <p className={cn('mt-1 truncate text-xs', selected ? 'text-slate-300' : 'text-[#596779]')}>{book.description}</p>}
                <div className="mt-3 flex items-baseline justify-between border-t border-current/10 pt-2.5 text-xs">
                  <span className={selected ? 'text-slate-300' : 'text-[#596779]'}>独立结余 / 净垫付</span>
                  <strong className="text-base font-extrabold tabular-nums">{formatCents(stats.balanceCents, true)}</strong>
                </div>
              </button>
              {book.kind === 'custom' && (
                <button type="button" aria-label={`删除 ${book.name}`} disabled={busy} onClick={() => void handleDeleteBook(book.id)}
                  className={cn('absolute right-2.5 top-2.5 rounded-lg p-1.5 text-xs', selected ? 'text-slate-300 hover:bg-white/10' : 'text-slate-400 hover:bg-red-50 hover:text-red-600')}>
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </CardSurface>

    {/* Single Active Book Independent Summary */}
    <section className="grid items-center gap-5 rounded-2xl bg-navy p-6 text-white lg:grid-cols-[1fr_2fr]">
      <div>
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#B89A62]">{activeBook.name} · 独立核算</p>
        <strong className="my-2 block break-all text-3xl font-black tabular-nums">{formatCents(balanceCents, true)}</strong>
        <p className="text-sm text-slate-300">{balanceCents < 0 ? `对方尚欠我垫付款 ${formatCents(-balanceCents)}` : balanceCents > 0 ? '本账本备用金有结余' : '本账本往来已结清'}</p>
      </div>
      <div>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {([
            ['现金/备用金收入', depositCents],
            ['现金/刷卡总支出', expenseCents],
            ['已报销回款', reimbursedCents],
            ['待报销（含已提交）', pendingCents],
          ] as const).map(([title, cents]) =>
            <div key={title}><dt className="text-xs text-slate-300">{title}</dt><dd className="mt-2 break-all text-lg font-bold tabular-nums">{formatCents(cents)}</dd></div>)}
        </dl>
        <p className="mt-4 text-xs leading-5 text-slate-300">
          本账本支出构成：刷卡支出 {formatCents(cardExpenseCents)} · 现金支出 {formatCents(cashExpenseCents)}。各单位账本独立核算，不与个人消费混算。
        </p>
      </div>
    </section>

    <EntryForm report={report} workBookId={activeBook.id} bookName={activeBook.name} />
    <Advances report={report} workBookId={activeBook.id} />

    <CardSurface className="insight-panel">
      <h2>【{activeBook.name}】现金收入与报销回款 · {report.receipts.length} 笔</h2>
      <div className="mt-3 divide-y divide-slate-100">
        {!report.receipts.length && <p className="py-4 text-sm text-slate-500">本账本暂无备用金或报销回款记录。</p>}
        {report.receipts.map(row => {
          const bank = data.bankAccounts?.find(b => b.id === row.targetBankAccountId);
          return <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm" key={row.id}>
            <div className="min-w-0">
              <Badge tone="green">{WORK_TYPES[row.type]}</Badge>{' '}
              {row.paymentMethod && <Badge tone="slate">{WORK_PAYMENT_METHODS[row.paymentMethod]}</Badge>}{' '}
              <b className="break-all">{row.title}</b>
              <p className="insight-caption break-words">
                {row.date}
                {row.expenseKey && ' · 已关联核销垫付'}
                {bank && ` · 已回款至 ${bank.alias} ${bank.last4}`}
                {row.note && ` · ${text(row.note)}`}
              </p>
            </div>
            <strong className="text-emerald-700 tabular-nums">{formatCents(row.amountCents, true)}</strong>
          </div>;
        })}
      </div>
    </CardSurface>

    {creatingBook && (
      <Modal title="新增独立单位 / 专项账本" onClose={() => setCreatingBook(false)}>
        <form onSubmit={handleCreateBook} className="space-y-4">
          <Field label="账本名称"><input className={inputClass} required name="name" maxLength={24} placeholder="例如：专项合作单位 C / 协会往来" /></Field>
          <Field label="账本性质">
            <select className={inputClass} name="kind" defaultValue="external">
              <option value="external">外单位垫付往来</option>
              <option value="internal">内部专项</option>
              <option value="custom">自定义专项</option>
            </select>
          </Field>
          <Field label="说明（选填）"><input className={inputClass} name="description" maxLength={60} placeholder="简要说明该账本记录哪类现金/刷卡/报销往来" /></Field>
          <Button disabled={busy} type="submit" className="w-full">创建独立账本</Button>
        </form>
      </Modal>
    )}
  </>;
}
