import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Archive, Check, Download, FileSpreadsheet, Filter, FolderOpen, Link2, Plus, RefreshCw, Save, Search, SlidersHorizontal, Trash2, Upload, WandSparkles } from 'lucide-react';
import * as XLSX from 'xlsx';
import { CATEGORIES, TRANSACTION_TYPES, appendTransactions, calculateStatementPaymentStatus, calculateStatementRemaining, categoryRules, getBatchRevocationDependencies, isConfirmedExpense, markPossibleDuplicates, merchantSignature, needsCategory, validateRefundAllocation } from '../domain';
import { CategoryDialog, LedgerTools } from './CategoryTools';
import { BENEFICIARY_LABELS, CAR_CATEGORIES, NATURE_LABELS, physicalSubjects, recurringMerchants, spendingProfile } from '../domain';
import { WorkTransfer } from './WorkLedger';
import { BankOptions } from './QuickBooking';
import { CollectionGuide } from './CollectionGuide';
import { MailBillImporter } from './MailBillImporter';
import { AnnualFeeBanner, BatchCardEditorModal, CardTransactionsModal } from './CardDetailPanel';
import { addTransfer, checkCents, parseMoneyToCents, spendingAccounts } from '../domain';
import type { Card, Category, CoverageStatus, LedgerData, Statement, Transaction } from '../domain';
import { importedReviewStatus, parseImportedRows, parseMarkdownTable, rowsToTransactions, type ParsedImportRow, type RawImportedRow, fileFingerprint } from '../domain/importers';
import { useLedger } from './context';
import { usePrivacy } from './privacy';
import { probeLocalDisk, type BackupDiff, type LocalDiskHealth } from '../storage';
import { ArrowUpRight, Badge, Button, CardIdentity, CardSurface, CoverageBadge, EmptyState, Field, Modal, Money, PaymentStatusBadge, Progress, SectionHeading, StatusBadge, TableWrap, cn, feeLabel as displayFeeLabel, formatTransactionType, inputClass } from './components';

const currentMonth = () => new Date().toISOString().slice(0, 7);
const today = () => new Date().toISOString().slice(0, 10);
const uid = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;

function cardName(data: LedgerData, id: string) { const card = data.cards.find((item) => item.id === id); return card ? `${card.bankName} · ${card.cardName} · ${card.last4}` : '未知卡片'; }

interface CardFormState { bankName: string; cardName: string; last4: string; creditLimit: string; billingDay: string; dueDay: string; annualFeeMonth: string; waiverRuleText: string; tags: string; themeColor: string; }
const blankCard: CardFormState = { bankName: '', cardName: '', last4: '', creditLimit: '20000', billingDay: '', dueDay: '', annualFeeMonth: '', waiverRuleText: '', tags: '', themeColor: '#3655d8' };

function CardForm({ initial, onSave, onClose }: { initial?: Card; onSave: (state: CardFormState) => void; onClose: () => void }) {
  const [form, setForm] = useState<CardFormState>(initial ? { bankName: initial.bankName, cardName: initial.cardName, last4: initial.last4, creditLimit: String(initial.creditLimitCents / 100), billingDay: String(initial.billingDay ?? ''), dueDay: String(initial.dueDay ?? ''), annualFeeMonth: String(initial.annualFeeMonth ?? ''), waiverRuleText: initial.waiverRuleText ?? '', tags: initial.tags.join(', '), themeColor: initial.themeColor } : blankCard);
  const update = (key: keyof CardFormState, value: string) => setForm((old) => ({ ...old, [key]: value }));
  return <Modal title={initial ? '编辑卡片资料' : '新增一张卡片'} onClose={onClose}><div className="grid gap-4 sm:grid-cols-2"><Field label="银行名称"><input className={inputClass} value={form.bankName} onChange={(e) => update('bankName', e.target.value)} placeholder="例如：星海银行" /></Field><Field label="卡片名称"><input className={inputClass} value={form.cardName} onChange={(e) => update('cardName', e.target.value)} placeholder="例如：臻享白金卡" /></Field><Field label="卡尾号"><input className={inputClass} maxLength={4} value={form.last4} onChange={(e) => update('last4', e.target.value.replace(/\D/g, ''))} placeholder="1008" /></Field><Field label="信用额度（元）"><input className={inputClass} type="number" value={form.creditLimit} onChange={(e) => update('creditLimit', e.target.value)} /></Field><Field label="账单日（可选）"><input className={inputClass} type="number" min="1" max="31" value={form.billingDay} onChange={(e) => update('billingDay', e.target.value)} /></Field><Field label="还款日（可选）"><input className={inputClass} type="number" min="1" max="31" value={form.dueDay} onChange={(e) => update('dueDay', e.target.value)} /></Field><Field label="年费预计月份"><input className={inputClass} type="number" min="1" max="12" value={form.annualFeeMonth} onChange={(e) => update('annualFeeMonth', e.target.value)} placeholder="仅填写月份" /></Field><Field label="刷免规则"><input className={inputClass} value={form.waiverRuleText} onChange={(e) => update('waiverRuleText', e.target.value)} placeholder="12 次刷免" /></Field><Field label="标签（逗号分隔）"><input className={inputClass} value={form.tags} onChange={(e) => update('tags', e.target.value)} placeholder="常用, 待换卡" /></Field><Field label="银行主题色"><input className="h-11 w-full cursor-pointer rounded-xl border border-slate-200 bg-white p-1" type="color" value={form.themeColor} onChange={(e) => update('themeColor', e.target.value)} /></Field></div><div className="mt-6 flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>取消</Button><Button onClick={() => onSave(form)} disabled={!form.bankName || !form.cardName || form.last4.length !== 4}><Save size={16} />保存卡片</Button></div></Modal>;
}

export function CardsPage() {
  const { formatCents } = usePrivacy();
  const { data, updateData, notify } = useLedger();
  const [showForm, setShowForm] = useState(false);
  const [showBatchEdit, setShowBatchEdit] = useState(false);
  const [editing, setEditing] = useState<Card>();
  const [inspecting, setInspecting] = useState<Card>();
  const [showArchived, setShowArchived] = useState(false);
  const fees = data.transactions.filter((item) => ['annual_fee', 'interest', 'late_fee', 'installment_fee'].includes(item.type));
  const saveCard = (form: CardFormState) => { const card: Card = { ...editing, id: editing?.id ?? uid('card'), bankName: form.bankName, cardName: form.cardName, last4: form.last4, creditLimitCents: Math.round(Number(form.creditLimit || 0) * 100), billingDay: Number(form.billingDay) || undefined, dueDay: Number(form.dueDay) || undefined, annualFeeMonth: Number(form.annualFeeMonth) || undefined, waiverRuleText: form.waiverRuleText || undefined, waiverManualProgress: editing?.waiverManualProgress, tags: form.tags.split(',').map((tag) => tag.trim()).filter(Boolean), status: editing?.status ?? 'active', themeColor: form.themeColor }; void updateData({ ...data, cards: editing ? data.cards.map((item) => item.id === card.id ? card : item) : [...data.cards, card] }); setShowForm(false); setEditing(undefined); notify(editing ? '卡片资料已更新' : '卡片已新增'); };
  const archive = async (card: Card) => { await updateData({ ...data, cards: data.cards.map((item) => item.id === card.id ? { ...item, status: item.status === 'archived' ? 'active' : 'archived' } : item) }); notify(card.status === 'archived' ? '卡片已恢复' : '卡片已归档，历史流水仍保留'); };
  const visible = data.cards.filter((card) => showArchived || card.status === 'active');
  return <div className="space-y-6">
    <SectionHeading
      eyebrow="cards & annual fees"
      title="卡片与年费管理"
      description="点击任意一张卡片即可查看该卡近期及全部消费记录；支持一次性批量补全所有卡片的额度、还款日与年费节点。"
      action={<div className="flex flex-wrap gap-2">
        <Button variant="soft" onClick={() => setShowBatchEdit(true)}><SlidersHorizontal size={15} />批量补全卡片信息</Button>
        <Button variant="soft" onClick={() => setShowArchived((value) => !value)}>{showArchived ? '隐藏已归档' : '显示已归档'}</Button>
        <Button onClick={() => { setEditing(undefined); setShowForm(true); }}><Plus size={17} />新增卡片</Button>
      </div>}
    />
    <AnnualFeeBanner onBatchEdit={() => setShowBatchEdit(true)} />
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{visible.map((card) => {
      const progress = card.waiverManualProgress;
      const cardTxs = data.transactions.filter((item) => item.cardId === card.id);
      const expenseTxs = cardTxs.filter((item) => item.type === 'expense');
      const systemCount = expenseTxs.length;
      const totalExpenseCents = expenseTxs.reduce((sum, item) => sum + item.amountCents, 0);
      return <CardSurface key={card.id} className={cn('cursor-pointer transition hover:border-brand/50 hover:shadow-md', card.status === 'archived' && 'opacity-70')}>
        <div onClick={() => setInspecting(card)}>
          <div className="-mx-5 -mt-5 mb-5 h-2 rounded-t-2xl" style={{ backgroundColor: card.themeColor }} />
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-slate-400">{card.bankName}</p>
              <h3 className="mt-1 font-extrabold text-ink">{card.cardName}</h3>
              <p className="mt-1 text-xs font-bold tracking-widest text-slate-400">•••• {card.last4}</p>
            </div>
            <Badge tone={card.status === 'active' ? 'green' : 'slate'}>{card.status === 'active' ? '使用中' : '已归档'}</Badge>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3">
            <div><p className="text-[11px] text-slate-400">信用额度</p><p className="mt-1 text-xs font-black">{card.creditLimitCents > 0 ? formatCents(card.creditLimitCents) : '待补充'}</p></div>
            <div><p className="text-[11px] text-slate-400">账单/还款日</p><p className="mt-1 text-xs font-black">{card.billingDay || card.dueDay ? `${card.billingDay ?? '-'} / ${card.dueDay ?? '-'}日` : '待补充'}</p></div>
            <div><p className="text-[11px] text-slate-400">年费节点</p><p className="mt-1 text-xs font-black">{card.annualFeeMonth ? `预计 ${card.annualFeeMonth} 月` : '待补充'}</p></div>
          </div>
          <div className="mt-3 flex items-center justify-between rounded-lg bg-brand/5 px-3 py-2 text-xs">
            <span className="font-semibold text-slate-600">已录消费 {systemCount} 笔 · 合计 {formatCents(totalExpenseCents)}</span>
            <span className="font-bold text-brand">查看明细 →</span>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">{card.tags.map((tag) => <Badge key={tag} tone={tag.includes('待') ? 'amber' : 'slate'}>{tag}</Badge>)}</div>
          {progress && <div className="mt-4"><div className="mb-2 flex justify-between text-xs font-bold text-slate-500"><span>人工刷免进度</span><span>{progress.completed.toLocaleString()} / {progress.target.toLocaleString()}</span></div><Progress value={progress.completed / progress.target * 100} color="bg-mint" /><p className="mt-2 text-xs text-slate-400">系统内消费笔数参考：{systemCount} 笔（不替代人工核定）</p></div>}
          {!progress && card.waiverRuleText && <p className="mt-3 text-xs text-slate-500">刷免规则：{card.waiverRuleText}</p>}
        </div>
        <div className="mt-4 flex justify-between border-t border-slate-100 pt-3">
          <Button variant="soft" className="px-2.5 py-1 text-xs" onClick={() => setInspecting(card)}>消费记录 ({cardTxs.length})</Button>
          <div className="flex gap-1">
            <Button variant="ghost" className="px-2 text-xs" onClick={() => { setEditing(card); setShowForm(true); }}>编辑</Button>
            <Button variant="ghost" className="px-2 text-xs" onClick={() => void archive(card)}>{card.status === 'archived' ? '恢复' : '归档'}<Archive size={14} /></Button>
          </div>
        </div>
      </CardSurface>;
    })}</div>{!visible.length && <EmptyState title="还没有卡片" detail="添加第一张卡片，开始建立本地账本。" />}
    <CardSurface><SectionHeading eyebrow="fee register" title="异常费用跟踪台账" description="仅跟踪真实年费、利息、违约金等费用项；状态流转后不会重复告警。" />{fees.length ? <TableWrap><table className="w-full min-w-[680px] text-left text-sm"><thead className="border-b border-slate-100 text-xs text-slate-400"><tr><th className="pb-3">费用项目</th><th className="pb-3">卡片</th><th className="pb-3">日期</th><th className="pb-3">金额</th><th className="pb-3">状态流转</th></tr></thead><tbody className="divide-y divide-slate-100">{fees.map((item) => <tr key={item.id}><td className="py-3 font-bold">{displayFeeLabel(item.type)}</td><td className="py-3"><CardIdentity card={data.cards.find((card) => card.id === item.cardId)} /></td><td className="py-3 text-slate-500">{item.transactionDate}</td><td className="py-3"><Money cents={item.amountCents} /></td><td className="py-3"><select value={item.feeStatus ?? 'discovered'} onChange={(event) => void updateData({ ...data, transactions: data.transactions.map((tx) => tx.id === item.id ? { ...tx, feeStatus: event.target.value as Transaction['feeStatus'] } : tx) })} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-bold"><option value="discovered">已发现</option><option value="pending_check">待核实</option><option value="resolved">已解决</option><option value="refunded">已退回</option></select></td></tr>)}</tbody></table></TableWrap> : <EmptyState title="没有异常费用" detail="导入年费、利息或违约金后，状态台账会出现在这里。" />}</CardSurface>
    {showForm && <CardForm initial={editing} onSave={saveCard} onClose={() => { setShowForm(false); setEditing(undefined); }} />}
    {showBatchEdit && <BatchCardEditorModal onClose={() => setShowBatchEdit(false)} />}
    {inspecting && <CardTransactionsModal card={inspecting} transactions={data.transactions} onEditCard={() => { setEditing(inspecting); setShowForm(true); }} onClose={() => setInspecting(undefined)} />}
  </div>;
}

interface StatementFormState { cardId: string; period: string; balance: string; minimum: string; dueDate: string; coverage: CoverageStatus; remaining: string; balanceAsOf: string; note: string; }

function StatementForm({ cards, onSave, onClose }: { cards: Card[]; onSave: (state: StatementFormState) => void; onClose: () => void }) {
  const [form, setForm] = useState<StatementFormState>({ cardId: cards[0]?.id ?? '', period: currentMonth(), balance: '', minimum: '', dueDate: today(), coverage: 'summary_only', remaining: '', balanceAsOf: '', note: '' });
  const set = (key: keyof StatementFormState, value: string) => setForm((old) => ({ ...old, [key]: value }));
  return <Modal title="新增账单摘要" onClose={onClose}><div className="grid gap-4 sm:grid-cols-2"><Field label="卡片"><select className={inputClass} value={form.cardId} onChange={(e) => set('cardId', e.target.value)}>{cards.map((card) => <option key={card.id} value={card.id}>{cardName({ cards } as LedgerData, card.id)}</option>)}</select></Field><Field label="账单周期"><input type="month" className={inputClass} value={form.period} onChange={(e) => set('period', e.target.value)} /></Field><Field label="本期应还（元）"><input type="number" className={inputClass} value={form.balance} onChange={(e) => set('balance', e.target.value)} /></Field><Field label="最低还款（元）"><input type="number" className={inputClass} value={form.minimum} onChange={(e) => set('minimum', e.target.value)} /></Field><Field label="到期日"><input type="date" className={inputClass} value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} /></Field><Field label="明细覆盖状态"><select className={inputClass} value={form.coverage} onChange={(e) => set('coverage', e.target.value)}><option value="complete_details">完整明细</option><option value="partial_details">部分明细</option><option value="summary_only">仅摘要</option><option value="missing">缺失</option></select></Field><Field label="银行快照剩余应还（可选）"><input type="number" className={inputClass} value={form.remaining} onChange={(e) => set('remaining', e.target.value)} placeholder="录入后优先按快照计算" /></Field><Field label="快照日期（可选）"><input type="date" className={inputClass} value={form.balanceAsOf} onChange={(e) => set('balanceAsOf', e.target.value)} /></Field><div className="sm:col-span-2"><Field label="备注"><textarea className={cn(inputClass, 'min-h-20')} value={form.note} onChange={(e) => set('note', e.target.value)} placeholder="例如：仅从银行页面抄录摘要" /></Field></div></div><div className="mt-6 flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>取消</Button><Button onClick={() => onSave(form)} disabled={!form.cardId || !form.balance || !form.dueDate}><Plus size={16} />保存账单</Button></div></Modal>;
}

function RepaymentForm({ statement, onSave, onClose }: { statement: Statement; onSave: (amount: string, date: string, note: string) => void; onClose: () => void }) {
  const { formatCents } = usePrivacy();
  const { data, mode, notify, updateData } = useLedger();
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(mode === 'demo' ? '2026-12-29' : today());
  const [note, setNote] = useState('');
  const [bank, setBank] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      const amountCents = checkCents(parseMoneyToCents(amount), true);
      if (!bank) { onSave(amount, date, note); return; }
      await updateData(addTransfer(data, { id: crypto.randomUUID(), date, fromAccountId: bank, toAccountId: statement.cardId,
        amountCents, kind: 'card_repayment', linkedStatementId: statement.id, note }));
      notify('银行扣款与还款已同步记录'); onClose();
    } catch (reason) { notify(reason instanceof Error ? reason.message : '保存失败', 'error'); }
    finally { setBusy(false); }
  }
  return <Modal title="声明一笔还款" onClose={onClose}><div className="space-y-4">
    <div className="rounded-xl bg-slate-50 p-3 text-sm"><p className="font-bold">{statement.statementPeriod} · 当前待还 {formatCents(calculateStatementRemaining(statement, data.repayments))}</p><p className="mt-1 text-xs text-slate-500">选择扣款账户将同步生成一笔划转。银行确认时升级原记录。</p></div>
    <Field label="扣款账户"><select className={inputClass} value={bank} onChange={e => setBank(e.target.value)}><option value="">仅声明还款 · 待稽核补关联</option><BankOptions /></select></Field>
    <Field label="还款金额（元）"><input className={inputClass} inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} /></Field>
    <Field label="还款日期"><input className={inputClass} type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>
    <Field label="备注"><input className={inputClass} value={note} onChange={e => setNote(e.target.value)} placeholder="选填" /></Field>
  </div><div className="mt-6 flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>取消</Button><Button onClick={() => void save()} disabled={busy || !date || !amount}>记录用户声明</Button></div></Modal>;
}

export function StatementsPage() {
  const { formatCents } = usePrivacy();
  const { data, mode, updateData, notify } = useLedger();
  const location = useLocation();
  const [period, setPeriod] = useState(() => new URLSearchParams(location.search).get('month') || (mode === 'demo' ? '2026-12' : currentMonth()));
  const [showForm, setShowForm] = useState(false);
  const [repayFor, setRepayFor] = useState<Statement>();
  const saveStatement = async (form: StatementFormState) => {
    try {
      const cents = (value: string) => {
        const amount = checkCents(parseMoneyToCents(value));
        if (amount < 0) throw new Error('账单金额不能为负');
        return amount;
      };
      const statement: Statement = { id: uid('statement'), cardId: form.cardId, statementPeriod: form.period,
        statementBalanceCents: cents(form.balance), minimumPaymentCents: cents(form.minimum || '0'), dueDate: form.dueDate,
        coverageStatus: form.coverage, remainingAmountAsOfCents: form.remaining ? cents(form.remaining) : undefined,
        balanceAsOf: form.balanceAsOf || undefined, sourceNote: form.note || undefined };
      await updateData({ ...data, statements: [...data.statements, statement] });
      setShowForm(false); notify('账单摘要已建档');
    } catch (reason) { notify(reason instanceof Error ? reason.message : '账单保存失败', 'error'); }
  };
  const saveRepayment = (statement: Statement, amount: string, date: string, note: string) => { const payment = { paymentId: uid('payment'), statementId: statement.id, cardId: statement.cardId, amountCents: parseMoneyToCents(amount), paidDate: date, evidenceType: 'user_declared' as const, note: note || undefined }; void updateData({ ...data, repayments: [...data.repayments, payment] }); setRepayFor(undefined); notify('已记录用户声明，还可在列表中升级银行入账'); };
  const upgrade = (paymentId: string) => { void updateData({ ...data, repayments: data.repayments.map((payment) => payment.paymentId === paymentId ? { ...payment, evidenceType: 'bank_confirmed' as const } : payment) }); notify('同一 paymentId 已升级为银行已入账，金额未重复累加'); };
  const target = new URLSearchParams(location.search).get('statement');
  const statements = data.statements.filter((statement) => statement.statementPeriod === period)
    .sort((a, b) => Number(b.id === target) - Number(a.id === target));
  return <div className="space-y-6"><SectionHeading eyebrow="statements & repayment" title="账单与还款跟踪" description="摘要可以先建档，明细覆盖率和银行余额快照各自独立记录。" action={<div className="flex gap-2"><input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-bold" /><Button onClick={() => setShowForm(true)}><Plus size={17} />新增摘要</Button></div>} /><div className="grid gap-4 sm:grid-cols-3"><CardSurface><p className="text-xs font-bold text-slate-400">本期账单张数</p><p className="mt-2 text-3xl font-black">{statements.length}</p><p className="mt-1 text-xs text-slate-400">当前筛选账期</p></CardSurface><CardSurface><p className="text-xs font-bold text-slate-400">动态待还</p><p className="mt-2 text-3xl font-black text-red-500">{formatCents(statements.reduce((sum, item) => sum + calculateStatementRemaining(item, data.repayments), 0))}</p><p className="mt-1 text-xs text-slate-400">快照优先，扣减有效还款</p></CardSurface><CardSurface><p className="text-xs font-bold text-slate-400">用户声明待入账</p><p className="mt-2 text-3xl font-black text-amber-500">{data.repayments.filter((payment) => payment.evidenceType === 'user_declared').length}</p><p className="mt-1 text-xs text-slate-400">升级不会新建第二笔</p></CardSurface></div>{statements.length ? <div className="space-y-4">{statements.map((statement) => { const status = calculateStatementPaymentStatus(statement, data.repayments); const relatedPayments = data.repayments.filter((payment) => payment.statementId === statement.id); return <CardSurface key={statement.id}><div className="flex flex-wrap items-start justify-between gap-4"><div><div className="flex flex-wrap items-center gap-2"><h3 className="font-extrabold">{cardName(data, statement.cardId)}</h3><CoverageBadge status={statement.coverageStatus} /><PaymentStatusBadge status={status} /></div><p className="mt-2 text-sm text-slate-500">{statement.statementPeriod} 账单 · 到期日 {statement.dueDate} · 最低还款 {formatCents(statement.minimumPaymentCents)}</p></div><div className="text-right"><p className="text-xs font-bold text-slate-400">动态剩余应还</p><p className="mt-1 text-2xl font-black text-ink">{formatCents(calculateStatementRemaining(statement, data.repayments))}</p></div></div><div className="mt-5 grid gap-3 rounded-xl bg-slate-50 p-4 text-sm sm:grid-cols-3"><div><p className="text-xs text-slate-400">账单本期应还</p><p className="mt-1 font-black">{formatCents(statement.statementBalanceCents)}</p></div><div><p className="text-xs text-slate-400">银行余额快照</p><p className="mt-1 font-black">{statement.remainingAmountAsOfCents !== undefined ? `${formatCents(statement.remainingAmountAsOfCents)} · ${statement.balanceAsOf}` : '未录入'}</p></div><div><p className="text-xs text-slate-400">覆盖说明</p><p className="mt-1 font-medium text-slate-600">{statement.sourceNote || '暂无备注'}</p></div></div><div className="mt-4 flex flex-wrap items-center gap-2"><Button variant="soft" onClick={() => setRepayFor(statement)}><ArrowUpRight size={15} />声明还款</Button>{relatedPayments.filter((payment) => payment.evidenceType === 'user_declared').map((payment) => <Button key={payment.paymentId} variant="ghost" onClick={() => upgrade(payment.paymentId)}><Check size={15} />将 {formatCents(payment.amountCents)} 升级为银行已入账</Button>)}</div>{relatedPayments.length > 0 && <div className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-400">还款记录：{relatedPayments.map((payment) => <span key={payment.paymentId} className="ml-3 font-semibold">{payment.paidDate} {formatCents(payment.amountCents)} · {payment.evidenceType === 'bank_confirmed' ? '银行已确认' : '用户声明'}</span>)}</div>}</CardSurface>; })}</div> : <EmptyState title="这个账期没有账单摘要" detail="可以先录入一张摘要，不需要等待逐笔流水导入。" />}{showForm && <StatementForm cards={data.cards.filter((card) => card.status === 'active')} onSave={saveStatement} onClose={() => setShowForm(false)} />}{repayFor && <RepaymentForm statement={repayFor} onSave={(amount, date, note) => saveRepayment(repayFor, amount, date, note)} onClose={() => setRepayFor(undefined)} />}</div>;
}

function RefundModal({ refund, data, onSave, onClose }: { refund: Transaction; data: LedgerData; onSave: (expenseId: string, amount: string) => void; onClose: () => void }) {
  const { formatCents } = usePrivacy();
  const [expenseId, setExpenseId] = useState(data.transactions.find(isConfirmedExpense)?.id ?? '');
  const [amount, setAmount] = useState(String(refund.amountCents / 100));
  const expense = data.transactions.find((item) => item.id === expenseId);
  const existingRefund = data.refundAllocations.filter((item) => item.refundTransactionId === refund.id).reduce((sum, item) => sum + item.amountCents, 0);
  const existingExpense = data.refundAllocations.filter((item) => item.expenseTransactionId === expenseId).reduce((sum, item) => sum + item.amountCents, 0);
  let cents = 0;
  try { cents = checkCents(parseMoneyToCents(amount)); } catch { /* Incomplete amount keeps confirmation disabled. */ }
  const check = expense ? validateRefundAllocation(refund, expense, cents, existingRefund, existingExpense) : undefined;
  return <Modal title="关联退款到原消费" onClose={onClose}><div className="space-y-4"><div className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800"><p className="font-bold">退款 {formatCents(refund.amountCents)} · {refund.transactionDate}</p><p className="mt-1 text-xs">净消费将回溯扣减原消费月份，退款流水仍保留实际发生日期。</p></div><Field label="原消费（仅可选择已确认消费）"><select className={inputClass} value={expenseId} onChange={(e) => setExpenseId(e.target.value)}>{data.transactions.filter(isConfirmedExpense).map((item) => <option key={item.id} value={item.id}>{item.transactionDate} · {item.merchant} · {formatCents(item.amountCents)}</option>)}</select></Field><Field label="本次关联金额（元）"><input className={inputClass} type="number" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>{check && <div className={cn('rounded-xl p-3 text-xs font-bold', check.valid ? 'bg-blue-50 text-blue-700' : 'bg-red-50 text-red-700')}>{check.valid ? check.crossMonth ? '✓ 校验通过 · 检测到跨月回溯' : '✓ 校验通过' : `无法关联：${check.reason}`}</div>}</div><div className="mt-6 flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>取消</Button><Button onClick={() => onSave(expenseId, amount)} disabled={!check?.valid}><Link2 size={16} />确认关联</Button></div></Modal>;
}

export function LedgerPage() {
  const location = useLocation();
  return <LedgerResults key={location.key} params={new URLSearchParams(location.search)} />;
}

function LedgerResults({ params }: { params: URLSearchParams }) {
  const { formatCents } = usePrivacy();
  const { data, updateData, notify } = useLedger();
  const transactionId = params.get('transaction');
  const [month, setMonth] = useState(params.get('month') || 'all');
  const [review, setReview] = useState(params.get('review') || 'all');
  const [cardId, setCardId] = useState('all');
  const [category, setCategory] = useState('all');
  const [type, setType] = useState('all');
  const [source, setSource] = useState('all');
  const [search, setSearch] = useState('');
  const [refund, setRefund] = useState<Transaction>();
  const [identifying, setIdentifying] = useState<Transaction>();
  const [uncertain, setUncertain] = useState(false);
  const [nature, setNature] = useState('');
  const [member, setMember] = useState('');
  const subjects = physicalSubjects(data);
  const [scope, setScope] = useState('');
  const instruments = spendingAccounts(data);
  const duplicateIds = useMemo(() => markPossibleDuplicates(data.transactions.filter(row => row.type !== 'excluded')), [data.transactions]);
  const rows = useMemo(() => {
    const recurring = recurringMerchants(data.transactions);
    return data.transactions.map(item => item.type === 'expense' ? { ...item, ...spendingProfile(item, recurring) } : item);
  }, [data.transactions]);
  const filtered = rows.filter(item => (!transactionId || item.id === transactionId)
    && (!scope || (scope === 'work' ? item.isWorkAdvance : scope === 'personal' ? !item.isWorkAdvance : item.subjectId === scope))
    && (!nature || item.spendingNature === nature) && (!member || item.beneficiary === member)
    && (!uncertain || needsCategory(item))
    && (month === 'all' || item.transactionDate.startsWith(month)) && (cardId === 'all' || item.cardId === cardId)
    && (category === 'all' || item.category === category) && (type === 'all' || item.type === type)
    && (review === 'all' || item.reviewStatus === review) && (source === 'all' || item.sourceStatus === source)
    && (!search || `${item.merchant} ${item.note ?? ''}`.toLowerCase().includes(search.toLowerCase()))
  ).sort((a, b) => b.transactionDate.localeCompare(a.transactionDate));
  const updateTransaction = (id: string, patch: Partial<Transaction>) => void updateData({ ...data, transactions: data.transactions.map((item) => item.id === id ? { ...item, ...patch } : item) });
  const confirm = (item: Transaction) => updateTransaction(item.id, { reviewStatus: 'confirmed' });
  const addRefundAllocation = (expenseId: string, amount: string) => { if (!refund) return; const amountCents = parseMoneyToCents(amount); const expense = data.transactions.find((item) => item.id === expenseId); if (!expense) return; const check = validateRefundAllocation(refund, expense, amountCents, data.refundAllocations.filter((item) => item.refundTransactionId === refund.id).reduce((sum, item) => sum + item.amountCents, 0), data.refundAllocations.filter((item) => item.expenseTransactionId === expenseId).reduce((sum, item) => sum + item.amountCents, 0)); if (!check.valid) { notify(check.reason ?? '关联失败', 'error'); return; } void updateData({ ...data, refundAllocations: [...data.refundAllocations, { id: uid('allocation'), refundTransactionId: refund.id, expenseTransactionId: expenseId, amountCents, createdAt: new Date().toISOString(), note: check.crossMonth ? '跨月回溯' : undefined }] }); setRefund(undefined); notify('退款关联已保存，净消费将扣减原消费月份'); };
  const rule = `${data.settings.thresholdComparison} ${formatCents(data.settings.reviewThresholdCents)}`;
  return <div className="space-y-5">
    <SectionHeading eyebrow="ledger & verification" title="消费流水"
      description={`当前动态规则：新导入的消费和缴费，金额 ${rule} 时进入待核实。`}
      action={<Link to="/ledger?review=pending"><Badge tone="amber">待核实交易（{rule}） {data.transactions.filter(item => item.reviewStatus === 'pending').length}</Badge></Link>} />
    <LedgerTools />
    <CardSurface className="p-4">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm font-extrabold"><Filter size={16} className="text-brand" />{transactionId ? '已定位指定流水' : '多维筛选'}</div>
        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-600">
          <label className="flex cursor-pointer items-center gap-1"><input type="checkbox" className="accent-brand" checked={uncertain} onChange={e => setUncertain(e.target.checked)} />仅待归类</label>
          <Link to="/ledger" replace className="rounded-lg px-2 py-2 hover:bg-slate-100">清除筛选</Link>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-6">
        <label className="relative col-span-2"><Search size={16} className="absolute left-3 top-3 text-slate-400" />
          <input className={cn(inputClass, 'pl-9')} value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索商户或备注" />
        </label>
        <input aria-label="交易月份" className={cn(inputClass, 'min-w-0')} type="month" value={month === 'all' ? '' : month} onChange={e => setMonth(e.target.value || 'all')} />
        <select aria-label="卡片" className={inputClass} value={cardId} onChange={e => setCardId(e.target.value)}><option value="all">所有账户</option>{instruments.map(card => <option key={card.id} value={card.id}>{card.last4} · {card.cardName}</option>)}</select>
        <select aria-label="分类" className={inputClass} value={category} onChange={e => setCategory(e.target.value)}><option value="all">所有分类</option>{CATEGORIES.map(value => <option key={value}>{value}</option>)}</select>
        <select aria-label="消费性质筛选" className={inputClass} value={nature} onChange={e => setNature(e.target.value)}><option value="">所有消费性质</option>{Object.entries(NATURE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
        <select aria-label="人物归属筛选" className={inputClass} value={member} onChange={e => setMember(e.target.value)}><option value="">所有人物</option>{Object.entries(BENEFICIARY_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
        <select aria-label="主体与专项筛选" className={inputClass} value={scope} onChange={e => setScope(e.target.value)}><option value="">全部账本</option><option value="personal">个人家庭</option><option value="work">单位垫付</option>{subjects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        <select aria-label="类型" className={inputClass} value={type} onChange={e => setType(e.target.value)}><option value="all">所有类型</option>{TRANSACTION_TYPES.map(value => <option key={value} value={value}>{formatTransactionType(value)}</option>)}</select>
        <select aria-label="核实状态" className={inputClass} value={review} onChange={e => setReview(e.target.value)}><option value="all">所有核实状态</option><option value="pending">待核实</option><option value="confirmed">已确认</option><option value="flagged">疑似异常</option><option value="auto_pass">自动通过</option></select>
        <select aria-label="来源状态" className={inputClass} value={source} onChange={e => setSource(e.target.value)}><option value="all">所有来源状态</option><option value="imported">已导入</option><option value="statement_checked">账单已核对</option></select>
      </div>
    </CardSurface>
    <CardSurface className="overflow-hidden !p-0">
      <div className="flex flex-wrap items-center justify-between gap-1 border-b border-slate-100 px-4 py-4">
        <p className="text-sm font-extrabold">流水明细 <span className="ml-1 text-slate-400">{filtered.length} 笔</span></p>
        <p className="text-xs text-slate-500">重复只提示，不会自动丢弃</p>
      </div>
      {filtered.length ? <table className="ledger-table w-full text-left text-sm">
        <thead className="bg-slate-50 text-xs font-bold text-slate-500"><tr>
          <th>日期 / 账期</th><th>商户 / 卡片</th><th>金额 / 类型</th><th>分类</th><th>状态</th><th className="text-right">操作</th>
        </tr></thead>
        <tbody className="divide-y divide-slate-100">{filtered.map(item => <tr key={item.id} className="hover:bg-slate-50/70">
          <td><p className="font-bold">{item.transactionDate}</p><p className="text-xs text-slate-500">账期 {item.statementPeriod}</p></td>
          <td><p className="font-bold">{item.merchant} {duplicateIds.has(item.id) && !item.duplicateReviewed && <Badge tone="amber">疑似重复</Badge>}</p>
            <div className="mt-1 text-xs text-slate-500"><CardIdentity card={instruments.find(card => card.id === item.cardId)} /></div></td>
          <td><Money cents={item.amountCents} /><p className="text-xs text-slate-500">{formatTransactionType(item.type)}</p></td>
          <td><select aria-label={`${item.merchant} 分类`} className="rounded-lg border border-transparent bg-transparent py-1 text-xs font-bold hover:border-slate-200" value={item.category} onChange={e => updateTransaction(item.id, { category: e.target.value as Category, categoryConfidence: 'confirmed' })}>
            {CATEGORIES.map(value => <option key={value}>{value}</option>)}
          </select>{item.spendingNature && item.beneficiary && <p className="text-[11px] text-slate-500">{NATURE_LABELS[item.spendingNature]} · {BENEFICIARY_LABELS[item.beneficiary]}</p>}
          {item.subjectId && <p className="max-w-32 truncate text-[11px] text-indigo-700">{subjects.find(subject => subject.id === item.subjectId)?.name} {item.carCategory && CAR_CATEGORIES[item.carCategory]}</p>}
          {item.type === 'expense' && <button className={cn('block text-[11px] font-bold', needsCategory(item) ? 'text-amber-700' : 'text-brand')} onClick={() => setIdentifying(item)}>
            {needsCategory(item) ? '待归类 · 指认' : item.categoryConfidence === 'learned' ? '已学习 · 调整' : '指认与学习'}
          </button>}</td>
          <td><StatusBadge status={item.reviewStatus} /><p className="mt-1 text-[11px] text-slate-500">{item.sourceStatus === 'imported' ? '已导入' : '账单已核对'}</p></td>
          <td><div className="flex flex-wrap justify-end gap-1">
            {item.type === 'expense' && <WorkTransfer row={item} />}
            {['pending', 'flagged'].includes(item.reviewStatus) && <Button variant="soft" onClick={() => confirm(item)}><Check size={14} />确认</Button>}
            {duplicateIds.has(item.id) && !item.duplicateReviewed && <Button variant="ghost" onClick={() => updateTransaction(item.id, { duplicateReviewed: true })}>确认非重复</Button>}
            {duplicateIds.has(item.id) && !item.duplicateReviewed && !item.isWorkAdvance && !data.refundAllocations.some(row => row.expenseTransactionId === item.id || row.refundTransactionId === item.id) &&
              <Button variant="danger" onClick={() => { if (window.confirm('确认排除这笔重复流水？将同步更新余额和统计。')) updateTransaction(item.id, { type: 'excluded' }); }}>排除重复</Button>}
            {item.reviewStatus !== 'flagged' && item.reviewStatus !== 'confirmed' && <Button variant="danger" onClick={() => updateTransaction(item.id, { reviewStatus: 'flagged' })}>标异常</Button>}
            {item.type === 'refund' && <Button variant="ghost" onClick={() => setRefund(item)}><Link2 size={14} />关联</Button>}
          </div></td>
        </tr>)}</tbody>
      </table> : <EmptyState icon={Search} title="没有匹配流水" detail="调整筛选条件，或从导入与备份页添加数据。" />}
    </CardSurface>
    {identifying && <CategoryDialog target={identifying} onClose={() => setIdentifying(undefined)} />}
    {refund && <RefundModal refund={refund} data={data} onSave={addRefundAllocation} onClose={() => setRefund(undefined)} />}
  </div>;
}

export function ImportPage() {
  const [params] = useSearchParams();
  const backup = params.get('tab') === 'backup';
  const { data, mode, updateData, repository, notify, onRestored } = useLedger();
  type BackupPreview = BackupDiff & { raw: string };
  const [paste, setPaste] = useState('');
  const [sourceRows, setSourceRows] = useState<ParsedImportRow[]>([]);
  const [rawContent, setRawContent] = useState('');
  const [sourceName, setSourceName] = useState('粘贴导入');
  const [cardId, setCardId] = useState(spendingAccounts(data).find(card => card.status === 'active')?.id ?? '');
  const [duplicatePolicy, setDuplicatePolicy] = useState<Record<number, boolean>>({});
  const [backupDiff, setBackupDiff] = useState<BackupPreview>();
  const [showSettings, setShowSettings] = useState(false);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [batchParsing, setBatchParsing] = useState(false);
  const [pdfPassword, setPdfPassword] = useState('');
  const [fileReports, setFileReports] = useState<Array<{ name: string; count: number; error?: string }>>([]);
  const [diskHealth, setDiskHealth] = useState<LocalDiskHealth | null>(null);
  useEffect(() => { void probeLocalDisk().then(setDiskHealth); }, []);
  const duplicateIndexes = useMemo(() => {
    const seen = new Set(data.transactions.map(merchantSignature));
    const duplicates = new Set<number>();
    sourceRows.forEach((row, index) => {
      const signature = merchantSignature({ ...row, cardId });
      if (seen.has(signature)) duplicates.add(index);
      else seen.add(signature);
    });
    return duplicates;
  }, [data.transactions, sourceRows, cardId]);
  // The table receives decorated cells; signatures and persistence use the original parsed values.
  const parsedRows = useMemo(() => sourceRows.map(row => ({
    ...row,
    category: <>{row.category} {row.categoryConfidence === 'learned' && <Badge tone="green">已按学习规则归类</Badge>}
      {row.spendingNature && <Badge>{NATURE_LABELS[row.spendingNature]}</Badge>}
      {row.beneficiary && <Badge tone="purple">{BENEFICIARY_LABELS[row.beneficiary]}</Badge>}
      {row.subjectId && <Badge tone="blue">{physicalSubjects(data).find(item => item.id === row.subjectId)?.name} {row.carCategory && CAR_CATEGORIES[row.carCategory]}</Badge>}
      {row.categoryConfidence === 'uncertain' && <Badge tone="amber">待归类</Badge>}</>,
  })), [sourceRows, data.subjects]);
  const readRows = (rows: RawImportedRow[], name: string, content: string) => {
    try {
      const parsed = parseImportedRows(rows, data.settings, name, categoryRules(data));
      setSourceRows(parsed); setRawContent(content); setSourceName(name); setDuplicatePolicy({});
      notify(`已解析 ${parsed.length} 行，请检查映射与疑似重复`);
    } catch (error) { notify(error instanceof Error ? error.message : '解析失败', 'error'); }
  };
  const parsePaste = () => { try { const rows = paste.trim().startsWith('|') ? parseMarkdownTable(paste) : paste.trim().split(/\r?\n/).map((line) => line.split(/\t|,/)).map((cells) => Object.fromEntries(['日期', '账期', '商户', '金额', '类型', '分类', '来源'].map((key, index) => [key, cells[index] ?? '']))); readRows(rows, '表格粘贴', paste); } catch (error) { notify(error instanceof Error ? error.message : '粘贴解析失败', 'error'); } };
  const parseSpreadsheetToRows = async (file: File): Promise<RawImportedRow[]> => {
    const buffer = await file.arrayBuffer();
    let workbook: XLSX.WorkBook;
    if (/\.csv$/i.test(file.name)) {
      const utf8 = new TextDecoder('utf-8').decode(buffer);
      const text = utf8.includes('\uFFFD') ? new TextDecoder('gb18030').decode(buffer) : utf8;
      workbook = XLSX.read(text, { type: 'string', raw: true });
    } else {
      workbook = XLSX.read(buffer, { type: 'array', raw: true });
    }
    const first = workbook.Sheets[workbook.SheetNames[0]];
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(first, { header: 1, defval: '' });
    // 自动跳过微信/支付宝/银行账单前 0~40 行汇总说明，精准定位真正的表头行
    let headerIdx = 0;
    for (let i = 0; i < Math.min(40, matrix.length); i++) {
      const joined = matrix[i].map(c => String(c ?? '').trim()).join(' ');
      const hasDate = /(交易日期|交易时间|交易日|记账日期|记账日|入账日期|付款时间|日期|Transaction Date|\bDate\b)/i.test(joined);
      const hasAmtOrMerchant = /(金额|商户|交易对方|交易描述|摘要|Amount|Description)/i.test(joined);
      if (hasDate && hasAmtOrMerchant) {
        headerIdx = i;
        break;
      }
    }
    const headers = (matrix[headerIdx] ?? []).map(h => String(h ?? '').trim());
    const out: RawImportedRow[] = [];
    for (let i = headerIdx + 1; i < matrix.length; i++) {
      const cells = matrix[i];
      if (!cells || !cells.some(c => String(c ?? '').trim())) continue;
      const obj: RawImportedRow = {};
      headers.forEach((h, idx) => { if (h) obj[h] = String(cells[idx] ?? '').trim(); });
      out.push(obj);
    }
    return out;
  };

  const parseFilesBatch = async (files: File[]) => {
    const supported = files.filter(f => /\.(csv|xlsx|xls|eml|pdf)$/i.test(f.name) && !f.name.startsWith('~$'));
    if (!supported.length) {
      notify('未发现可解析的文件（支持 CSV / XLSX / XLS / EML / PDF，自动跳过临时文件）', 'error');
      return;
    }
    setBatchParsing(true);
    const reports: Array<{ name: string; count: number; error?: string }> = [];
    const mergedParsed: ParsedImportRow[] = [];
    const rules = categoryRules(data);
    try {
      for (const file of supported) {
        try {
          let rawRows: RawImportedRow[] = [];
          if (/\.eml$/i.test(file.name)) {
            const res = await fetch('/api/mail/parse-eml', {
              method: 'POST',
              headers: { 'X-File-Name': encodeURIComponent(file.name) },
              body: await file.arrayBuffer(),
            });
            const json = (await res.json()) as { ok?: boolean; bill?: { rows: RawImportedRow[]; note?: string }; error?: string };
            if (!res.ok || !json.ok) throw new Error(json.error || 'EML 解析失败');
            rawRows = json.bill?.rows ?? [];
            if (!rawRows.length) throw new Error(json.bill?.note || '未提取到消费明细表');
          } else if (/\.pdf$/i.test(file.name)) {
            const res = await fetch('/api/mail/parse-pdf', {
              method: 'POST',
              headers: {
                'X-File-Name': encodeURIComponent(file.name),
                ...(pdfPassword ? { 'X-Pdf-Password': encodeURIComponent(pdfPassword) } : {}),
              },
              body: await file.arrayBuffer(),
            });
            const json = (await res.json()) as { ok?: boolean; bill?: { rows: RawImportedRow[]; note?: string }; error?: string };
            if (!res.ok || !json.ok) throw new Error(json.error || 'PDF 解析失败');
            rawRows = json.bill?.rows ?? [];
            if (!rawRows.length) throw new Error(json.bill?.note || '未能从 PDF 提取到明细');
          } else {
            rawRows = await parseSpreadsheetToRows(file);
          }
          // 逐行容错解析，跳过汇总/注脚等非明细行，不因单行格式异常导致整份文件失败
          let fileOk = 0;
          for (const single of rawRows) {
            try {
              const items = parseImportedRows([single], data.settings, file.name, rules);
              if (items.length && items[0].amountCents > 0) {
                mergedParsed.push(...items);
                fileOk += items.length;
              }
            } catch {
              /* skip non-transaction footer/summary line */
            }
          }
          if (fileOk === 0) reports.push({ name: file.name, count: 0, error: '未识别到有效明细行' });
          else reports.push({ name: file.name, count: fileOk });
        } catch (err) {
          reports.push({ name: file.name, count: 0, error: err instanceof Error ? err.message : '解析失败' });
        }
      }
      setFileReports(reports);
      setSourceRows(mergedParsed);
      setRawContent(supported.map(f => `${f.name}:${f.size}:${f.lastModified}`).join('|'));
      setSourceName(supported.length === 1 ? supported[0].name : `批量文件（${supported.length} 个）`);
      setDuplicatePolicy({});
      setFileInputKey(v => v + 1);
      const okFiles = reports.filter(r => r.count > 0).length;
      if (mergedParsed.length > 0) {
        notify(`批量解析完成：${okFiles}/${supported.length} 个文件成功，共提取 ${mergedParsed.length} 笔明细，请在下方确认并导入`);
      } else {
        notify(`未能从 ${supported.length} 个文件中提取有效明细，请查看下方逐文件提示`, 'error');
      }
    } finally {
      setBatchParsing(false);
    }
  };

  const collectDroppedFiles = async (dt: DataTransfer): Promise<File[]> => {
    const out: File[] = [];
    const readEntry = (entry: FileSystemEntry): Promise<void> => new Promise(resolve => {
      if (entry.isFile) {
        (entry as FileSystemFileEntry).file(f => { out.push(f); resolve(); }, () => resolve());
      } else if (entry.isDirectory) {
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        const readAll = () => {
          reader.readEntries(async entries => {
            if (!entries.length) { resolve(); return; }
            for (const child of entries) await readEntry(child);
            readAll();
          }, () => resolve());
        };
        readAll();
      } else {
        resolve();
      }
    });
    const items = Array.from(dt.items ?? []);
    const entries = items.map(it => it.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => Boolean(e));
    if (entries.length) {
      for (const entry of entries) await readEntry(entry);
      return out;
    }
    return Array.from(dt.files ?? []);
  };
  const importRows = async () => {
    const kept = sourceRows.filter((_, index) => duplicatePolicy[index] ?? !duplicateIndexes.has(index));
    if (!kept.length || !cardId) { notify('请选择卡片并勾选需要保留的流水', 'error'); return; }
    const batchId = uid('batch');
    const transactions = rowsToTransactions(kept, cardId, batchId, data.settings);
    const batch = { id: batchId, createdAt: new Date().toISOString(), sourceName, fingerprint: fileFingerprint(rawContent), transactionIds: transactions.map(item => item.id), status: 'active' as const };
    try {
      await updateData({ ...appendTransactions(data, transactions), importBatches: [...data.importBatches, batch] });
      setSourceRows([]); setPaste(''); setFileInputKey(value => value + 1);
      notify(`已导入 ${transactions.length} 笔，批次 ${batchId.slice(-8)}`);
    } catch (reason) { notify(reason instanceof Error ? reason.message : '导入保存失败，请重试', 'error'); }
  };
  const exportBackup = async () => { const json = await repository.exportJson(data); const url = URL.createObjectURL(new Blob([json], { type: 'application/json' })); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `credit-card-workbench-${new Date().toISOString().slice(0, 10)}.json`; anchor.click(); URL.revokeObjectURL(url); notify('JSON 备份已生成'); };
  const loadBackup = async (file: File) => {
    try {
      const raw = await file.text();
      const diff = await repository.diffBackup(raw, data);
      setBackupDiff({ ...diff, raw });
      notify(`持仓 +${diff.assetsAdded} / −${diff.assetsRemoved}，备份含 ${diff.snapshotCount} 个月净资产快照`);
    } catch (error) { notify(error instanceof Error ? error.message : '备份文件不可用', 'error'); }
  };
  const restore = async () => {
    if (!backupDiff) return;
    try {
      const result = await repository.importJson(backupDiff.raw, data);
      if (onRestored) onRestored(result.data);
      else await updateData(result.data);
      setBackupDiff(undefined); setSourceRows([]);
      setCardId(spendingAccounts(result.data).find(card => card.status === 'active')?.id ?? '');
      notify('备份已恢复，恢复前快照已在内存中保留至本次页面会话');
    } catch (error) { notify(error instanceof Error ? error.message : '恢复失败', 'error'); }
  };
  const revoke = async (batchId: string) => { const deps = getBatchRevocationDependencies(data, batchId); if (!deps.canRevoke) { notify(`无法整批撤销：${deps.confirmedCount} 笔已确认、${deps.refundAllocationCount} 个退款关联或 ${deps.repaymentCount} 个还款挂载需要先处理`, 'error'); return; } const batch = data.importBatches.find((item) => item.id === batchId); if (!batch || !window.confirm(`确认撤销批次“${batch.sourceName}”吗？`)) return; await updateData({ ...data, transactions: data.transactions.filter((item) => item.importBatchId !== batchId), importBatches: data.importBatches.map((item) => item.id === batchId ? { ...item, status: 'revoked' as const } : item) }); notify('批次已撤销'); };
  const saveSettings = async (threshold: string, comparison: '>' | '>=') => { await updateData({ ...data, settings: { reviewThresholdCents: Math.round(Number(threshold) * 100), thresholdComparison: comparison } }); setShowSettings(false); notify('阈值设置已保存，仅影响后续新导入流水'); };
  return <div className="space-y-6">
    <SectionHeading title={backup ? '备份与学习规则' : '多平台采集与导入'} description={backup ? '管理本机备份、消费归类和核实规则。' : '支持表格文件、粘贴和 Markdown；每次导入都可追溯到批次。'}
      action={<Button variant="soft" onClick={() => setShowSettings(true)}><SlidersHorizontal size={16} />导入规则设置</Button>} />
    {!backup && <CollectionGuide />}
    {!backup && (
      <MailBillImporter
        onLoadRows={(rows, name, seed, suggestedCardId) => {
          if (suggestedCardId) setCardId(suggestedCardId);
          readRows(rows, name, seed);
        }}
      />
    )}
    {!backup ?
      <CardSurface><SectionHeading eyebrow="step 1" title="导入流水（支持批量多选 · 拖拽文件 · 整个文件夹）" description="自动兼容微信/支付宝/各银行 GBK 编码与前置说明行；先解析预览并高亮重复，再由你确认入账。" />
        <div className="grid gap-3 lg:grid-cols-[1.6fr_1fr]">
          <div
            onDragOver={e => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={e => {
              e.preventDefault();
              setDragging(false);
              void collectDroppedFiles(e.dataTransfer).then(files => parseFilesBatch(files));
            }}
            className={cn(
              'flex flex-col justify-between gap-3 rounded-2xl border-2 border-dashed p-4 transition',
              dragging ? 'border-brand bg-brand/10 shadow-inner' : 'border-brand/30 bg-brand/5 hover:border-brand/60',
            )}
          >
            <div className="flex items-start gap-3">
              <Upload size={22} className="mt-0.5 shrink-0 text-brand" />
              <div>
                <p className="text-sm font-extrabold text-brand">
                  {batchParsing ? '正在批量解析账单文件…' : dragging ? '松手即可批量解析全部账单！' : '把多个账单文件或整个文件夹直接拖到这里'}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  支持一次拖入多个 CSV / XLSX / XLS / PDF / EML 或整个目录（自动递归扫描、自动识别 GBK 编码与微信/支付宝/银行 PDF 表头）
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-brand px-3.5 py-2 text-xs font-bold text-white hover:opacity-90">
                <Upload size={14} />批量选择文件（多选）
                <input key={`f-${fileInputKey}`} type="file" multiple accept=".csv,.xlsx,.xls,.eml,.pdf" className="hidden"
                  onChange={e => e.target.files?.length && void parseFilesBatch(Array.from(e.target.files))} />
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-brand/30 bg-white px-3.5 py-2 text-xs font-bold text-brand hover:bg-brand/5">
                <FolderOpen size={14} />选择整个文件夹
                <input
                  key={`d-${fileInputKey}`}
                  type="file"
                  multiple
                  {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
                  className="hidden"
                  onChange={e => e.target.files?.length && void parseFilesBatch(Array.from(e.target.files))}
                />
              </label>
            </div>
          </div>
          <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <Field label="当前导入目标账户">
              <select className={inputClass} value={cardId} onChange={e => { setCardId(e.target.value); setDuplicatePolicy({}); }}>
                {spendingAccounts(data).filter(card => card.status === 'active').map(card => <option key={card.id} value={card.id}>{card.cardName} · {card.last4}</option>)}
              </select>
            </Field>
            <Field label="PDF 解密密码（仅加密 PDF 需填写）">
              <input className={inputClass} type="password" value={pdfPassword} onChange={e => setPdfPassword(e.target.value)} placeholder="未加密留空；加密通常为身份证后6位" />
            </Field>
          </div>
        </div>
        {fileReports.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs">
            {fileReports.map((rep, idx) => (
              <span key={`${rep.name}-${idx}`} className={cn('inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-semibold', rep.count > 0 ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-amber-50 text-amber-800 border border-amber-200')}>
                <span>{rep.name}</span>
                <strong>{rep.count > 0 ? `+${rep.count} 笔` : rep.error}</strong>
              </span>
            ))}
          </div>
        )}
        <div className="mt-4"><textarea className={cn(inputClass, 'min-h-36 font-mono text-xs')} value={paste} onChange={e => setPaste(e.target.value)} placeholder={'表格或 Markdown：\n| 日期 | 账期 | 商户 | 金额 | 类型 |\n| --- | --- | --- | --- | --- |\n| 2026-12-01 | 2026-12 | 示例商户 | 88.00 | 消费 |'} />
          <div className="mt-2 flex justify-end"><Button onClick={parsePaste} disabled={!paste.trim()}><WandSparkles size={16} />解析粘贴内容</Button></div></div>
      </CardSurface> : <div className="grid items-start gap-5 lg:grid-cols-2">
      <CardSurface><SectionHeading title="本地数据保护" description={diskHealth ? '当前已启用本地硬盘直存模式，数据直接落盘为标准 JSON 文件，不存入浏览器缓存。' : '演示库与个人库使用不同 IndexedDB 数据库。'} />
        <div className="space-y-3">
          <div className="rounded-xl bg-emerald-50 p-4">
            <p className="text-sm font-extrabold text-emerald-800">
              {diskHealth
                ? `硬盘直存：${mode === 'demo' ? 'demo-ledger.json · 虚构演示' : 'personal-ledger.json · 个人真实账本'}`
                : `当前库：${mode === 'demo' ? 'cc_demo_db · 虚构演示' : 'cc_personal_db · 个人账本'}`}
            </p>
            {diskHealth ? (
              <p className="mt-1 break-all text-xs leading-5 text-emerald-700/90">
                数据目录：<code>{diskHealth.dataDir}</code><br />
                每日自动备份：<code>{diskHealth.backupDir}</code>（跨 Windows / Mac 拷贝整个目录即可完整迁移）
              </p>
            ) : (
              <p className="mt-1 text-xs leading-5 text-emerald-700/80">切换模式不会覆盖另一套数据。JSON 全量备份使用 schemaVersion 3，支持恢复 v1、v2 备份。</p>
            )}
          </div>
          <Button className="w-full" variant="soft" onClick={() => void exportBackup()}><Download size={16} />导出 JSON 全量备份</Button>
          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-200 px-3.5 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50"><FileSpreadsheet size={16} />选择 JSON 并预览 diff
            <input type="file" accept=".json,application/json" className="hidden" onChange={e => e.target.files?.[0] && void loadBackup(e.target.files[0])} /></label>
          {backupDiff && <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm"><p className="font-extrabold text-amber-900">恢复前 diff 预览</p>
            <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-amber-800"><span>新增卡片 {backupDiff.cardsAdded}</span><span>移除卡片 {backupDiff.cardsRemoved}</span>
              <span>新增流水 {backupDiff.transactionsAdded}</span><span>移除流水 {backupDiff.transactionsRemoved}</span><span>账单变化 {backupDiff.statementsChanged}</span>
              <span>银行账户 {backupDiff.bankCount}</span><span>收入 {backupDiff.incomeCount}</span><span>划转 {backupDiff.transferCount}</span>
              <span>积分池 {backupDiff.pointProgramCount}</span><span>权益 {backupDiff.benefitCount}</span>
              <span>实际收益 {backupDiff.rewardCount}</span><span>投资目标 {backupDiff.investmentPolicyCount} 套</span></div>
            <div className="mt-3 flex gap-2"><Button onClick={() => void restore()}>确认恢复</Button><Button variant="ghost" onClick={() => setBackupDiff(undefined)}>取消</Button></div></div>}
        </div>
      </CardSurface>
      <CardSurface><SectionHeading title="分类学习" description={`已有 ${categoryRules(data).length} 条规则，可指认消费并回溯匹配历史流水。`} /><LedgerTools rulesOnly /></CardSurface>
    </div>}
    {!backup && parsedRows.length > 0 && <CardSurface><SectionHeading eyebrow="step 2" title="预览、映射与去重确认" description={`已解析 ${parsedRows.length} 行 · 文件指纹 ${fileFingerprint(rawContent)} · 仅高亮疑似重复，不会自动删除。`} action={<Button onClick={importRows}><Save size={16} />导入已勾选数据</Button>} />
      <TableWrap><table className="w-full min-w-[850px] text-left text-sm"><thead className="border-b border-slate-100 text-xs text-slate-400"><tr>
        {['保留', '日期 / 账期', '商户', '金额', '类型', '分类', '导入后状态'].map(label => <th key={label} className="pb-3">{label}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">{parsedRows.map((row, index) => {
          const duplicate = duplicateIndexes.has(index);
          const keep = duplicatePolicy[index] ?? !duplicate;
          return <tr key={`${row.transactionDate}-${index}`} className={cn(duplicate && 'bg-amber-50')}>
            <td className="py-3"><input type="checkbox" checked={keep} onChange={e => setDuplicatePolicy(old => ({ ...old, [index]: e.target.checked }))} /></td>
            <td className="py-3"><p className="font-bold">{row.transactionDate}</p><p className="text-xs text-slate-400">{row.statementPeriod}</p></td>
            <td className="py-3 font-bold">{row.merchant}{duplicate && <Badge tone="amber">疑似重复</Badge>}</td><td className="py-3"><Money cents={row.amountCents} /></td>
            <td className="py-3">{formatTransactionType(row.type)}</td><td className="py-3">{row.category}</td><td className="py-3"><StatusBadge status={importedReviewStatus(row, data.settings)} /></td>
          </tr>;
        })}</tbody></table></TableWrap></CardSurface>}
    {!backup && data.importBatches.length > 0 && <CardSurface><SectionHeading eyebrow="import history" title="导入批次" description="整批撤销前会检查人工确认、退款关联和还款挂载依赖。" />
      <div className="space-y-2">{data.importBatches.map(batch => {
        const deps = getBatchRevocationDependencies(data, batch.id);
        return <div key={batch.id} className="flex flex-wrap items-center gap-3 rounded-xl bg-slate-50 p-3">
          <div className="min-w-0 flex-1"><p className="truncate text-sm font-bold">{batch.sourceName}</p><p className="text-xs text-slate-400">{new Date(batch.createdAt).toLocaleString('zh-CN')} · {batch.transactionIds.length} 笔 · 指纹 {batch.fingerprint}</p></div>
          <Badge tone={batch.status === 'active' ? 'blue' : 'slate'}>{batch.status === 'active' ? '生效中' : '已撤销'}</Badge>
          {batch.status === 'active' && <Button variant="danger" className="text-xs" onClick={() => void revoke(batch.id)} disabled={!deps.canRevoke}><Trash2 size={14} />整批撤销</Button>}
        </div>;
      })}</div></CardSurface>}
    {showSettings && <SettingsModal settings={data.settings} onSave={saveSettings} onClose={() => setShowSettings(false)} />}
  </div>;
}

function SettingsModal({ settings, onSave, onClose }: { settings: LedgerData['settings']; onSave: (threshold: string, comparison: '>' | '>=') => void; onClose: () => void }) {
  const { hidden } = usePrivacy();
  const [threshold, setThreshold] = useState(String(settings.reviewThresholdCents / 100)); const [comparison, setComparison] = useState<'>' | '>='>(settings.thresholdComparison);
  return <Modal title="大额核实规则" onClose={onClose}><div className="space-y-4"><div className="rounded-xl bg-blue-50 p-3 text-xs leading-5 text-blue-700">修改阈值只影响后续新导入交易，不会改写历史记录。需要时可以在流水页显式逐笔处理。</div><Field label="金额阈值（元）"><input className={inputClass} type="number" min="0" value={threshold} onChange={(e) => setThreshold(e.target.value)} /></Field><Field label="比较符"><select className={inputClass} value={comparison} onChange={(e) => setComparison(e.target.value as '>' | '>=')}><option value=">">大于（&gt;）</option><option value=">=">大于等于（&gt;=）</option></select></Field><p className="text-sm text-slate-500">当前按钮文案将显示：待核实交易（{comparison} ¥{hidden ? '•••••' : threshold}）</p></div><div className="mt-6 flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>取消</Button><Button onClick={() => onSave(threshold, comparison)}>保存规则</Button></div></Modal>;
}
