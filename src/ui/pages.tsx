import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Archive, Check, ChevronDown, Download, FileSpreadsheet, Filter, FolderOpen, Link2, Plus, RefreshCw, Save, Search, SlidersHorizontal, Trash2, Upload, WandSparkles } from 'lucide-react';
import * as XLSX from 'xlsx';
import { CATEGORIES, TRANSACTION_TYPES, appendTransactions, categoryRules, getBatchRevocationDependencies, isConfirmedExpense, markPossibleDuplicates, needsCategory, validateRefundAllocation } from '../domain';
import { CategoryDialog, LedgerTools } from './CategoryTools';
import { BENEFICIARY_LABELS, CAR_CATEGORIES, NATURE_LABELS, physicalSubjects, recurringMerchants, spendingProfile } from '../domain';
import { WorkTransfer } from './WorkLedger';
import { BankBalanceFields, CardSnapshot, Countdown, QuickRepayment, ReceiptLink, RepaymentBreakdown, RepaymentLines, type PaymentReceipt } from './QuickRepayment';
import { AnimatedMoney } from './AnimatedMoney';
import { FeeFindings } from './FeeFindings';
import { CardEntry, NumberInput, cents, field } from './CardEntry';
import { CollectionGuide } from './CollectionGuide';
import { billLast4, MailBillImporter, type ParsedMailBill } from './MailBillImporter';
import { ImportPreflightPanel, MerchantColumnPicker } from './ImportPreflightPanel';
import { BatchCardEditorModal, CardTransactionsModal } from './CardDetailPanel';
import {
  buildRepaymentOverview, calculateStatementPaymentStatus, getFinancialFacts, checkCents, confirmProjectedStatement, daysUntil, parseMoneyToCents,
  importBankKey, importImpact, importSignature, isUnnamedExpense, remapMerchant, runImportPreflight, type ImportPreflight,
  importStatementSummary, originalStatementBalance, spendingAccounts, statementCycle, statementTransactions, withJournal,
} from '../domain';
import type { Card, Category, CoverageStatus, LedgerData, ProjectedStatement, RepaymentCard, Statement, StatementOverview, Transaction } from '../domain';
import { importedReviewStatus, parseImportSource, parseMarkdownTable, rowsToTransactions, type ImportRowFailure, type ParsedImportRow, type RawImportedRow, fileFingerprint } from '../domain/importers';
import { useLedger } from './context';
import { usePrivacy } from './privacy';
import { createServerBackup, probeLocalDisk, type BackupDiff, type LocalDiskHealth } from '../storage';
import { Badge, Button, CardIdentity, CardSurface, CoverageBadge, EmptyState, Field, Modal, Money, PaymentStatusBadge, SectionHeading, StatusBadge, TableWrap, cn, formatTransactionType, inputClass } from './components';

const uid = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
const saveError = (reason: unknown) => reason instanceof Error ? `保存失败：${reason.message}` : '保存失败，请重试';

function cardName(data: LedgerData, id: string) { const card = data.cards.find((item) => item.id === id); return card ? `${card.bankName} · ${card.cardName} · ${card.last4}` : '未知卡片'; }

interface CardFormState { bankName: string; cardName: string; last4: string; creditLimit: string; billingDay: string; dueDay: string; annualFeeMonth: string; waiverRuleText: string; tags: string; themeColor: string; }
const blankCard: CardFormState = { bankName: '', cardName: '', last4: '', creditLimit: '20000', billingDay: '', dueDay: '', annualFeeMonth: '', waiverRuleText: '', tags: '', themeColor: '#0F5C4D' };

function CardForm({ initial, onSave, onClose }: { initial?: Card; onSave: (state: CardFormState) => void; onClose: () => void }) {
  const [form, setForm] = useState<CardFormState>(initial ? { bankName: initial.bankName, cardName: initial.cardName, last4: initial.last4, creditLimit: String(initial.creditLimitCents / 100), billingDay: String(initial.billingDay ?? ''), dueDay: String(initial.dueDay ?? ''), annualFeeMonth: String(initial.annualFeeMonth ?? ''), waiverRuleText: initial.waiverRuleText ?? '', tags: initial.tags.join(', '), themeColor: initial.themeColor } : blankCard);
  const update = (key: keyof CardFormState, value: string) => setForm((old) => ({ ...old, [key]: value }));
  return <Modal title={initial ? '编辑卡片资料' : '新增一张卡片'} onClose={onClose}><div className="grid gap-4 sm:grid-cols-2"><Field label="银行名称"><input className={inputClass} value={form.bankName} onChange={(e) => update('bankName', e.target.value)} placeholder="例如：星海银行" /></Field><Field label="卡片名称"><input className={inputClass} value={form.cardName} onChange={(e) => update('cardName', e.target.value)} placeholder="例如：臻享白金卡" /></Field><Field label="卡尾号"><input className={inputClass} maxLength={4} value={form.last4} onChange={(e) => update('last4', e.target.value.replace(/\D/g, ''))} placeholder="1008" /></Field><Field label="信用额度（元）"><input className={inputClass} type="number" value={form.creditLimit} onChange={(e) => update('creditLimit', e.target.value)} /></Field><Field label="账单日（可选）"><input className={inputClass} type="number" min="1" max="31" value={form.billingDay} onChange={(e) => update('billingDay', e.target.value)} /></Field><Field label="还款日（可选）"><input className={inputClass} type="number" min="1" max="31" value={form.dueDay} onChange={(e) => update('dueDay', e.target.value)} /></Field><Field label="年费预计月份"><input className={inputClass} type="number" min="1" max="12" value={form.annualFeeMonth} onChange={(e) => update('annualFeeMonth', e.target.value)} placeholder="仅填写月份" /></Field><Field label="刷免规则"><input className={inputClass} value={form.waiverRuleText} onChange={(e) => update('waiverRuleText', e.target.value)} placeholder="12 次刷免" /></Field><Field label="标签（逗号分隔）"><input className={inputClass} value={form.tags} onChange={(e) => update('tags', e.target.value)} placeholder="常用, 待换卡" /></Field><Field label="银行主题色"><input className="h-11 w-full cursor-pointer rounded-xl border border-slate-200 bg-white p-1" type="color" value={form.themeColor} onChange={(e) => update('themeColor', e.target.value)} /></Field></div><div className="mt-6 flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>取消</Button><Button onClick={() => onSave(form)} disabled={!form.bankName || !form.cardName || form.last4.length !== 4}><Save size={16} />保存卡片</Button></div></Modal>;
}

export function CardsPage() {
  const { data, dataRevision, updateData, notify, repository } = useLedger();
  const [params, setParams] = useSearchParams();
  const [editor, setEditor] = useState<{ card?: Card; baseRevision?: number } | undefined>(() => {
    const card = data.cards.find(item => item.id === params.get('edit'));
    return card && { card, baseRevision: dataRevision };
  });
  function closeEditor() {
    setEditor(undefined);
    if (params.has('edit')) {
      const query = new URLSearchParams(params);
      query.delete('edit');
      setParams(query, { replace: true });
    }
  }
  const [saving, setSaving] = useState(false);
  const [showBatchEdit, setShowBatchEdit] = useState(false);
  const [inspectingId, setInspectingId] = useState<string>();
  const inspecting = data.cards.find(card => card.id === inspectingId);
  const [showArchived, setShowArchived] = useState(false);
  const facts = useMemo(() => getFinancialFacts(data, repository.today), [data, repository.today]);
  const [receipt, setReceipt] = useState<PaymentReceipt>();
  const saveCard = async (form: CardFormState) => {
    if (!editor || saving) return;
    const editing = editor.card;
    setSaving(true);
    try {
      const card: Card = { ...editing, id: editing?.id ?? uid('card'), bankName: form.bankName, cardName: form.cardName,
        last4: form.last4, creditLimitCents: Math.round(Number(form.creditLimit || 0) * 100),
        billingDay: Number(form.billingDay) || undefined, dueDay: Number(form.dueDay) || undefined,
        annualFeeMonth: Number(form.annualFeeMonth) || undefined, waiverRuleText: form.waiverRuleText || undefined,
        tags: form.tags.split(',').map(tag => tag.trim()).filter(Boolean), status: editing?.status ?? 'active', themeColor: form.themeColor };
      const cards = editing ? data.cards.map(item => item.id === card.id ? card : item) : [...data.cards, card];
      await updateData({ ...data, cards }, editor.baseRevision);
      closeEditor();
      notify(editing ? '卡片资料已更新' : '卡片已新增');
    } catch (error) { notify(saveError(error), 'error'); }
    finally { setSaving(false); }
  };
  const archive = async (card: Card) => {
    try {
      await updateData({ ...data, cards: data.cards.map(item => item.id === card.id
        ? { ...item, status: item.status === 'archived' ? 'active' : 'archived' } : item) }, dataRevision);
      notify(card.status === 'archived' ? '卡片已恢复' : '卡片已归档，历史流水仍保留');
    } catch (error) { notify(saveError(error), 'error'); }
  };
  const visible = facts.repayment.cards.filter(row => showArchived || row.card.status === 'active' || row.totalDueCents > 0);
  const archived = showArchived ? data.cards.filter(card => card.status === 'archived' && !visible.some(row => row.card.id === card.id)) : [];
  const compare = data.cards.find(card => card.id === params.get('compare') && card.status === 'active');
  const peers = compare ? visible.filter(({ card }) => card.status === 'active' && card.bankName.trim() === compare.bankName.trim()) : [];
  const comparison = useRef<HTMLElement>(null);
  useEffect(() => { comparison.current?.scrollIntoView?.({ block: 'start' }); }, [compare?.id]);
  const renderCard = (row: RepaymentCard) => <CardSnapshot key={row.card.id} card={row.card} row={row}
    onInspect={() => setInspectingId(row.card.id)} onPaid={setReceipt} />;
  return <div className="space-y-6">
    <SectionHeading
      eyebrow="cards & annual fees"
      title="卡片与年费管理"
      description="点击卡名查看额度、账期与消费明细。"
      action={<div className="flex flex-wrap gap-2">
        <Button variant="soft" onClick={() => setShowBatchEdit(true)}><SlidersHorizontal size={15} />批量编辑</Button>
        <Button variant="soft" onClick={() => setShowArchived((value) => !value)}>{showArchived ? '隐藏已归档' : '显示已归档'}</Button>
        <Button onClick={() => setEditor({ baseRevision: dataRevision })}><Plus size={17} />新增卡片</Button>
      </div>}
    />
    {receipt && <ReceiptLink receipt={receipt} />}
    {compare && <section ref={comparison} aria-label="同银行卡片核对" className="scroll-mt-28 rounded-2xl border border-amber-200 bg-amber-50/50 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
        <h3 className="font-bold text-amber-900">{compare.bankName} · 核对疑似重复卡 {compare.last4}</h3>
        <Link to="/cards" className="text-xs font-semibold text-brand">结束对比</Link>
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{peers.map(row => <div key={row.card.id}>
        {renderCard(row)}
        <p className="mt-2 text-xs text-slate-600">{row.card.id === compare.id && <strong className="text-amber-800">疑似重复 · </strong>}
          账单日 {row.card.billingDay ?? '未设'} · 还款日 {row.card.dueDay ?? '未设'}</p>
      </div>)}</div>
    </section>}
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {visible.filter(row => !peers.includes(row)).map(renderCard)}
      {archived.map(card => <CardSnapshot key={card.id} card={card} onInspect={() => setInspectingId(card.id)} />)}
    </div>
    {!visible.length && !archived.length && <EmptyState title="还没有卡片" detail="添加第一张卡片，开始建立本地账本。" />}
    <FeeFindings facts={facts} />
    {!!data.cards.length && <details className="text-sm text-slate-600">
      <summary className="cursor-pointer font-semibold">管理归档与恢复</summary>
      <div className="mt-2 flex flex-wrap gap-2">{data.cards.map(card => <Button key={card.id} variant="secondary" onClick={() => void archive(card)}>
        <Archive size={14} />{card.status === 'archived' ? '恢复' : '归档'} · {card.cardName} · {card.last4}
      </Button>)}</div>
    </details>}
    {editor && <CardForm initial={editor.card} onSave={saveCard} onClose={() => { if (!saving) closeEditor(); }} />}
    {showBatchEdit && <BatchCardEditorModal onClose={() => setShowBatchEdit(false)} />}
    {inspecting && <CardTransactionsModal card={inspecting} transactions={data.transactions}
      onEditCard={() => setEditor({ card: inspecting, baseRevision: dataRevision })} onClose={() => setInspectingId(undefined)} />}
  </div>;
}

function StatementForm({ cardId, projection, close }: {
  cardId: string; projection?: ProjectedStatement; close: () => void;
}) {
  const { data, repository } = useLedger();
  const { formatCents } = usePrivacy();
  const [params] = useSearchParams();
  const title = projection ? '确认生成本期账单' : '手工新增账单摘要';
  return <CardEntry title={title} close={close} build={form => {
    const id = projection ? cardId : field(form, 'cardId');
    const period = projection?.period ?? field(form, 'period');
    const matches = (row: Statement) => row.cardId === id && row.statementPeriod === period;
    const existing = data.statements.find(matches);
    if (existing && existing.coverageStatus !== 'missing') throw new Error('该卡本期账单已建档，请核对卡片和账期');
    const balanceCents = projection ? originalStatementBalance(projection, cents(form, 'balance')) : cents(form, 'balance');
    const next = confirmProjectedStatement(data, {
      cardId: id, period, balanceCents, dueDate: field(form, 'dueDate'), today: repository.today,
      deductedRepaymentCents: projection?.deductedRepaymentCents,
      remainingAmountAsOfCents: field(form, 'remaining') ? cents(form, 'remaining') : undefined, balanceAsOf: field(form, 'balanceAsOf') || undefined,
      minimumPaymentCents: field(form, 'minimum') ? cents(form, 'minimum') : 0,
      note: field(form, 'note') || (projection ? '按账单周期与流水核对建档' : undefined),
    });
    if (projection) return next;
    const coverageStatus = field(form, 'coverage') as CoverageStatus;
    return { ...next, statements: next.statements.map(row => matches(row)
      ? { ...row, coverageStatus } : row) };
  }}>
    {projection ? <div className="rounded-xl bg-blue-50 p-3 text-sm sm:col-span-2">
      <p className="font-bold">{cardName(data, cardId)} · {projection.period} 账单</p>
      <p className="mt-1 text-xs leading-5 text-slate-600">{projection.transactionCount} 笔流水预估待还 {formatCents(projection.balanceCents)}，请按银行 App 核对金额与到期日。</p>
      {!!projection.deductedRepaymentCents && <p className="text-xs font-bold text-amber-800">原始应还 {formatCents(projection.originalDueCents)}，已抵扣导入还款 {formatCents(projection.deductedRepaymentCents)}，建档后无需重复登记。</p>}
    </div> : <>
      <Field label="卡片"><select className={inputClass} name="cardId" required defaultValue={cardId}>
        {data.cards.filter(card => card.status === 'active').map(card => <option key={card.id} value={card.id}>{cardName(data, card.id)}</option>)}
      </select></Field>
      <Field label="账单周期"><input className={inputClass} type="month" name="period" required defaultValue={params.get('month') || repository.today.slice(0, 7)} /></Field>
    </>}
    <NumberInput name="balance" label="出账时原始应还（元）" value={projection && projection.originalDueCents / 100} />
    <Field label="到期日"><input className={inputClass} type="date" name="dueDate" required defaultValue={projection?.dueDate ?? repository.today} /></Field>
    <BankBalanceFields />
    {!projection && <>
      <Field label="最低还款（元）"><input type="number" min="0" step="0.01" className={inputClass} name="minimum" /></Field>
      <Field label="明细覆盖状态"><select className={inputClass} name="coverage" defaultValue="summary_only">
        <option value="complete_details">完整明细</option><option value="partial_details">部分明细</option>
        <option value="summary_only">仅摘要</option><option value="missing">缺失</option>
      </select></Field>
      <div className="sm:col-span-2"><Field label="备注"><textarea className={inputClass} name="note" /></Field></div>
    </>}
  </CardEntry>;
}

function StatementFlow({ card, period, projected }: { card: Card; period: string; projected?: boolean }) {
  const { data, repository } = useLedger();
  const { formatCents } = usePrivacy();
  const { startDate, endDate } = statementCycle(card, period);
  const rows = statementTransactions(data.transactions, card, period, projected ? repository.today : undefined)
    .sort((a, b) => b.transactionDate.localeCompare(a.transactionDate));
  return <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs">
    <p className="font-bold text-slate-600">{startDate} 至 {endDate} · 共 {rows.length} 笔</p>
    <p className="mt-1 leading-5 text-slate-500">{projected
      ? `消费、缴费和退款按账单周期统计；还款仅扣减出账日之后至 ${repository.today} 的入账流水。`
      : '以下为账期内的流水。正式待还按原始应还扣除建档时确认的导入还款和新增还款；有银行快照时只从快照扣除后续还款。'}</p>
    {rows.length ? <ul className="mt-2 max-h-72 divide-y divide-slate-100 overflow-auto">
      {rows.map(tx => <li key={tx.id}>
        <Link className="flex flex-wrap items-center gap-2 py-2 hover:text-brand" to={`/ledger?transaction=${encodeURIComponent(tx.id)}`}>
          <span className="tabular-nums text-slate-500">{tx.transactionDate}</span>
          <Badge tone={tx.type === 'repayment' || tx.type === 'refund' ? 'green' : 'slate'}>{formatTransactionType(tx.type)}</Badge>
          <span className="min-w-20 flex-1 truncate">{tx.merchant}</span>
          <strong className="tabular-nums">{formatCents(tx.amountCents)}</strong>
        </Link>
      </li>)}
    </ul> : <p className="mt-2 text-slate-500">该账期暂无匹配流水，可导入明细后再核对。</p>}
  </div>;
}

function PaymentRecords({ statement, payments }: Pick<StatementOverview, 'statement' | 'payments'>) {
  const { data, updateData, notify } = useLedger();
  const { formatCents, text } = usePrivacy();
  const [busy, setBusy] = useState(false);
  async function upgrade(paymentId: string) {
    setBusy(true);
    try {
      const confirm = (payment: StatementOverview['payments'][number]) => payment.paymentId === paymentId
        ? { ...payment, evidenceType: 'bank_confirmed' as const } : payment;
      await updateData({ ...data, repayments: data.repayments.map(confirm) });
      const paid = calculateStatementPaymentStatus(statement, payments.map(confirm)) === 'bank_confirmed_paid';
      notify(paid ? '银行已确认还清' : '银行已确认本笔还款');
    } catch (reason) {
      notify(reason instanceof Error ? reason.message : '银行确认保存失败', 'error');
    } finally { setBusy(false); }
  }
  return <div className="border-t border-slate-100 pt-3">
    <h5 className="text-xs font-bold text-slate-500">已登记还款记录</h5>
    <ul className="mt-1 divide-y divide-slate-100">
      {payments.map(payment => {
        const transfer = data.accountTransfers?.find(row => row.linkedPaymentId === payment.paymentId);
        const bank = transfer && data.bankAccounts?.find(row => row.id === transfer.fromAccountId);
        const confirmed = payment.evidenceType === 'bank_confirmed';
        return <li key={payment.paymentId} className="flex flex-wrap items-center gap-2 py-1.5 text-xs">
          <span className="text-slate-500">{payment.paidDate}</span>
          <strong className="tabular-nums">{formatCents(payment.amountCents)}</strong>
          <Badge tone={confirmed ? 'green' : 'amber'}>{confirmed ? '银行已确认' : '已声明 · 待银行确认'}</Badge>
          {bank && <span>{bank.alias} · {bank.last4}</span>}
          {payment.note && <span className="text-slate-500">{text(payment.note)}</span>}
          {!confirmed && <Button variant="soft" className="ml-auto text-xs" disabled={busy} onClick={() => void upgrade(payment.paymentId)}>
            <Check size={14} />升级为银行确认
          </Button>}
        </li>;
      })}
    </ul>
  </div>;
}

function FormalBill({ card, row, targeted }: { card: Card; row: StatementOverview; targeted: boolean }) {
  const { formatCents, text } = usePrivacy();
  const [showFlow, setShowFlow] = useState(false);
  const { statement, payments, paidCents, remainingCents, daysLeft, paymentStatus } = row;
  return <article className={cn('space-y-3 rounded-xl border p-4', targeted ? 'border-brand/60' : 'border-slate-200')}>
    <div className="flex flex-wrap items-center gap-2">
      <h4 className="font-extrabold">{statement.statementPeriod} 账单</h4>
      <CoverageBadge status={statement.coverageStatus} />
      {paymentStatus !== 'unpaid' && <PaymentStatusBadge status={paymentStatus} />}
      <span className="text-xs text-slate-500 sm:ml-auto">到期日 {statement.dueDate}</span>
      <Countdown badge days={remainingCents ? daysLeft : null} paid={paymentStatus !== 'unknown'} />
    </div>
    <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-xs text-slate-500 sm:grid-cols-3">
      <div><dt>本期应还</dt><dd className="mt-1 text-base font-bold tabular-nums text-ink">{formatCents(statement.statementBalanceCents)}</dd></div>
      <div><dt>已还</dt><dd className="mt-1 text-base font-bold tabular-nums text-emerald-700">{formatCents(paidCents)}</dd></div>
      <div><dt>剩余待还</dt><dd className="mt-1 text-lg font-black tabular-nums text-ink"><AnimatedMoney cents={remainingCents} /></dd></div>
    </dl>
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
      <span>最低还款 {formatCents(statement.minimumPaymentCents)}</span>
      {!!statement.deductedRepaymentCents && <span>已识别导入还款 {formatCents(statement.deductedRepaymentCents)}</span>}
      {statement.remainingAmountAsOfCents !== undefined && <span>银行余额快照 {formatCents(statement.remainingAmountAsOfCents)} · {statement.balanceAsOf}</span>}
      {statement.sourceNote && <span>{text(statement.sourceNote)}</span>}
    </div>
    <div className="flex flex-wrap gap-2">
      {remainingCents > 0 && <QuickRepayment card={card} bill={row} />}
      <Button variant="ghost" aria-expanded={showFlow} onClick={() => setShowFlow(!showFlow)}>
        {showFlow ? '收起本期流水' : '核对本期流水'}<ChevronDown size={15} className={cn(showFlow && 'rotate-180')} />
      </Button>
    </div>
    {showFlow && <StatementFlow card={card} period={statement.statementPeriod} />}
    {payments.length > 0 && <PaymentRecords statement={statement} payments={payments} />}
  </article>;
}

function ProjectedBill({ card, projection }: { card: Card; projection: ProjectedStatement }) {
  const { formatCents } = usePrivacy();
  const { repository } = useLedger();
  const days = daysUntil(repository.today, projection.dueDate);
  const [confirming, setConfirming] = useState(false);
  const [showFlow, setShowFlow] = useState(false);
  return <article className="space-y-3 rounded-xl border border-dashed border-slate-300 bg-slate-50/50 p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h4 className="flex flex-wrap items-center gap-2 text-sm font-extrabold">预估账单 · 待核对
          <Countdown badge days={days} projected />
        </h4>
        <p className="mt-2 text-sm font-bold">{projection.period} 账单 · {projection.transactionCount} 笔流水</p>
        <p className="mt-1 text-xs text-slate-600">{projection.startDate} 至 {projection.endDate} · 预计到期 {projection.dueDate}</p>
        {(!card.billingDay || !card.dueDay) && <p className="mt-1 text-xs text-slate-500">
          {!card.billingDay && '未设账单日，按自然月末估算。'}{!card.dueDay && '未设还款日，暂按出账后 20 天估算。'}
        </p>}
      </div>
      <div><p className="text-xs text-slate-600">预估待还</p><strong className="text-xl font-black tabular-nums text-ink">{formatCents(projection.balanceCents)}</strong></div>
    </div>
    <div className="flex flex-wrap gap-2">
      <QuickRepayment card={card} bill={projection} />
      <Button variant="secondary" onClick={() => setConfirming(true)}>确认生成本期账单</Button>
      <Button variant="ghost" aria-expanded={showFlow} onClick={() => setShowFlow(!showFlow)}>
        {showFlow ? '收起推算流水' : '核对推算流水'}<ChevronDown size={15} className={cn(showFlow && 'rotate-180')} />
      </Button>
    </div>
    {showFlow && <StatementFlow card={card} period={projection.period} projected />}
    {confirming && <StatementForm cardId={card.id} projection={projection} close={() => setConfirming(false)} />}
  </article>;
}

function RepaymentCardPanel({ row, selected, target }: { row: RepaymentCard; selected: boolean; target: string | null }) {
  const { formatCents } = usePrivacy();
  const { card, openStatements, settledStatements, projectedStatement, unbilledSpendCents } = row;
  const header = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(selected || !!openStatements.length || !!projectedStatement
    || settledStatements.some(bill => bill.payments.some(p => p.evidenceType === 'user_declared')));
  const [history, setHistory] = useState(false);
  useEffect(() => {
    if (selected) {
      setExpanded(true);
      header.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [selected]);
  const settled = settledStatements.filter(bill => bill.statement.statementPeriod !== projectedStatement?.period);
  const recent = settled.filter((bill, index) => bill.statement.id === target || bill.payments.some(p => p.evidenceType === 'user_declared')
    || (index === 0 && !openStatements.length && !projectedStatement));
  const renderBill = (bill: StatementOverview) => <FormalBill key={bill.statement.id} card={card} row={bill} targeted={bill.statement.id === target} />;
  return <CardSurface className={cn(selected && 'outline outline-2 outline-brand outline-offset-2')}>
    <h3>
      <button type="button" aria-expanded={expanded} aria-current={selected || undefined} onClick={() => setExpanded(!expanded)} ref={header}
        className="flex w-full scroll-mt-28 items-center gap-3 text-left">
        <span className="h-10 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: card.themeColor }} />
        <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
          <span>
            <span className="flex flex-wrap items-center gap-2 font-extrabold">{card.bankName} · {card.cardName} · {card.last4}
              {card.status === 'archived' && <Badge>已归档</Badge>}
            </span>
            <span className="mt-1 block text-xs text-slate-500">
              账单日 {card.billingDay ? `${card.billingDay} 日` : '未设置'} · 还款日 {card.dueDay ? `${card.dueDay} 日` : '未设置'}
              {unbilledSpendCents > 0 && ` · 未出账消费 ${formatCents(unbilledSpendCents)}`}
            </span>
          </span>
          <RepaymentLines row={row} />
        </span>
        <ChevronDown size={18} className={cn('shrink-0 text-slate-500 transition-transform', expanded && 'rotate-180')} />
      </button>
    </h3>
    {expanded && <div className="mt-4 space-y-3">
      {openStatements.map(renderBill)}
      {projectedStatement && <ProjectedBill card={card} projection={projectedStatement} />}
      {(history ? settled : recent).map(renderBill)}
      {settled.length > recent.length && <Button variant="ghost" aria-expanded={history} onClick={() => setHistory(!history)}>
        {history ? '收起历史账单' : `查看历史账单（${settled.length - recent.length}）`}
      </Button>}
      {!openStatements.length && !projectedStatement && !settled.length && <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">
        本期无欠款。{unbilledSpendCents > 0 ? '未出账消费将在账单日后按周期推算。' : '导入消费流水或手工新增账单摘要后，可在这里核对还款。'}
      </p>}
    </div>}
  </CardSurface>;
}

export function StatementsPage() {
  const { data, repository } = useLedger();
  const { formatCents } = usePrivacy();
  const [params] = useSearchParams();
  const [showForm, setShowForm] = useState(false);
  const today = repository.today;
  const overview = useMemo(() => buildRepaymentOverview(data, today), [data, today]);
  const target = params.get('statement');
  const cardId = params.get('card') ?? data.statements.find(row => row.id === target)?.cardId;
  const active = data.cards.filter(card => card.status === 'active');
  return <div className="space-y-5">
    <SectionHeading eyebrow="statements & repayment" title="账单与还款" description="按到期紧迫度排列，待还合计包含预估账单。请按银行账单核对后登记。"
      action={<Button onClick={() => setShowForm(true)} disabled={!active.length}><Plus size={16} />手工新增账单摘要</Button>} />
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <CardSurface>
        <p className="text-sm font-bold text-slate-600">待还合计（含预估）</p>
        <p className={cn('mt-2 text-2xl font-black tabular-nums', overview.totalDueCents ? 'text-ink' : 'text-emerald-700')}><AnimatedMoney cents={overview.totalDueCents} /></p>
        <p className="mt-2 text-xs leading-5 text-slate-500"><RepaymentBreakdown overview={overview} />
          <span className="block">未出账 {formatCents(overview.unbilledSpendCents)}</span></p>
      </CardSurface>
      <CardSurface>
        <p className="text-sm font-bold text-slate-600">已还总额</p>
        <p className="mt-2 text-2xl font-black tabular-nums text-emerald-700">{formatCents(overview.declaredPaidCents + overview.confirmedPaidCents)}</p>
        <p className="mt-2 text-xs text-slate-500">已声明 {formatCents(overview.declaredPaidCents)} · 已确认 {formatCents(overview.confirmedPaidCents)}</p>
      </CardSurface>
      <CardSurface>
        <p className="text-sm font-bold text-slate-600">待核对预估账单数</p>
        <p className="mt-2 text-2xl font-black text-brand">{overview.projectedCount} 张</p>
        <p className="mt-2 text-xs text-slate-500">预估待还 {formatCents(overview.projectedRemainingCents)}</p>
      </CardSurface>
      <CardSurface>
        <p className="text-sm font-bold text-slate-600">紧急到期卡数</p>
        <p className="mt-2 text-2xl font-black text-amber-700">{overview.urgentCount} 张</p>
        <p className="mt-2 text-xs text-slate-500">已逾期或 7 天内到期，含预估账单</p>
      </CardSurface>
    </div>
    {overview.cards.length ? overview.cards.map(row => <RepaymentCardPanel key={row.card.id} row={row}
      selected={cardId === row.card.id} target={target} />)
      : <EmptyState title="暂无可核对的信用卡" detail="请先在「卡片与年费」添加信用卡，或在「数据管理」导入账单流水。" />}
    {showForm && <StatementForm cardId={active.find(card => card.id === cardId)?.id ?? active[0]?.id} close={() => setShowForm(false)} />}
  </div>;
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
  const { data, dataRevision, updateData, notify } = useLedger();
  const transactionId = params.get('transaction');
  const [month, setMonth] = useState(params.get('month') || 'all');
  const [review, setReview] = useState(params.get('review') || 'all');
  const [cardId, setCardId] = useState('all');
  const [category, setCategory] = useState('all');
  const [type, setType] = useState('all');
  const [source, setSource] = useState('all');
  const [search, setSearch] = useState('');
  const [refundEditor, setRefundEditor] = useState<{ refund: Transaction; baseRevision?: number }>();
  const [allocating, setAllocating] = useState(false);
  const [identifying, setIdentifying] = useState<Transaction>();
  const [uncertain, setUncertain] = useState(params.get('uncertain') === '1');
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
  const updateTransaction = async (id: string, patch: Partial<Transaction>) => {
    try {
      const next = { ...data, transactions: data.transactions.map(item => item.id === id ? { ...item, ...patch } : item) };
      await updateData(patch.category || patch.type ? withJournal(next) : next, dataRevision);
    } catch (error) { notify(saveError(error), 'error'); }
  };
  const confirm = (item: Transaction) => updateTransaction(item.id, { reviewStatus: 'confirmed' });
  const addRefundAllocation = async (expenseId: string, amount: string) => {
    if (!refundEditor || allocating) return;
    const { refund, baseRevision } = refundEditor;
    setAllocating(true);
    try {
      const amountCents = parseMoneyToCents(amount);
      const expense = data.transactions.find(item => item.id === expenseId);
      if (!expense) throw new Error('原消费已不存在，请重新核对');
      const check = validateRefundAllocation(refund, expense, amountCents,
        data.refundAllocations.filter(item => item.refundTransactionId === refund.id).reduce((sum, item) => sum + item.amountCents, 0),
        data.refundAllocations.filter(item => item.expenseTransactionId === expenseId).reduce((sum, item) => sum + item.amountCents, 0));
      if (!check.valid) throw new Error(check.reason ?? '关联失败');
      await updateData({ ...data, refundAllocations: [...data.refundAllocations, { id: uid('allocation'),
        refundTransactionId: refund.id, expenseTransactionId: expenseId, amountCents, createdAt: new Date().toISOString(),
        note: check.crossMonth ? '跨月回溯' : undefined }] }, baseRevision);
      setRefundEditor(undefined);
      notify('退款关联已保存，净消费将扣减原消费月份');
    } catch (error) { notify(saveError(error), 'error'); }
    finally { setAllocating(false); }
  };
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
        <p className="text-sm font-extrabold">流水明细 <span className="ml-1 text-slate-500">{filtered.length} 笔</span></p>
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
            {item.type === 'refund' && <Button variant="ghost" onClick={() => setRefundEditor({ refund: item, baseRevision: dataRevision })}><Link2 size={14} />关联</Button>}
          </div></td>
        </tr>)}</tbody>
      </table> : <EmptyState icon={Search} title="没有匹配流水" detail="调整筛选条件，或从导入与备份页添加数据。" />}
    </CardSurface>
    {identifying && <CategoryDialog target={identifying} onClose={() => setIdentifying(undefined)} />}
    {refundEditor && <RefundModal refund={refundEditor.refund} data={data} onSave={addRefundAllocation}
      onClose={() => { if (!allocating) setRefundEditor(undefined); }} />}
  </div>;
}

type PreviewRow = { raw: RawImportedRow; parsed: ParsedImportRow; batchId: string };

function unnamedMerchantBatches(data: LedgerData, cardId: string, today: string) {
  const rows = data.transactions.filter(row => row.cardId === cardId && row.type !== 'excluded' && row.transactionDate <= today
    && (!row.merchant?.trim() || row.merchant.trim() === '未命名商户'));
  const ids = new Set(rows.map(row => row.id));
  const batchIds = new Set(rows.map(row => row.importBatchId));
  const batches = data.importBatches.filter(batch => batch.status === 'active'
    && (batchIds.has(batch.id) || batch.transactionIds.some(id => ids.has(id))));
  return { rows, batches };
}

export function ImportPage() {
  const [params] = useSearchParams();
  const backup = params.get('tab') === 'backup';
  const { data, dataRevision, mode, updateData, repository, notify, onRestored } = useLedger();
  const { formatCents, text } = usePrivacy();
  const unnamedCard = backup ? undefined : data.cards.find(card => card.id === params.get('unnamed') && card.status === 'active');
  const affected = useMemo(() => unnamedCard && unnamedMerchantBatches(data, unnamedCard.id, repository.today), [data, unnamedCard, repository.today]);
  type BackupPreview = BackupDiff & { raw: string; baseRevision?: number };
  const [paste, setPaste] = useState('');
  const [preview, setPreview] = useState<PreviewRow[]>([]);
  const [failures, setFailures] = useState<ImportRowFailure[]>([]);
  const [merchantColumn, setMerchantColumn] = useState('');
  const [acknowledged, setAcknowledged] = useState<ImportPreflight>();
  const [importing, setImporting] = useState(false);
  const [summaries, setSummaries] = useState<Array<NonNullable<ReturnType<typeof importStatementSummary>> & { last4?: string }>>([]);
  const [rawContent, setRawContent] = useState('');
  const [sourceName, setSourceName] = useState('粘贴导入');
  const [cardId, setCardId] = useState(unnamedCard?.id ?? spendingAccounts(data).find(card => card.status === 'active')?.id ?? '');
  const [duplicatePolicy, setDuplicatePolicy] = useState<Record<number, boolean>>({});
  const [backupDiff, setBackupDiff] = useState<BackupPreview>();
  const [backupBusy, setBackupBusy] = useState(false);
  const [lastBackup, setLastBackup] = useState<Awaited<ReturnType<typeof createServerBackup>>>();
  const [settingsEditor, setSettingsEditor] = useState<{ baseRevision?: number }>();
  const [fileInputKey, setFileInputKey] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [batchParsing, setBatchParsing] = useState(false);
  const [pdfPassword, setPdfPassword] = useState('');
  const [fileReports, setFileReports] = useState<Array<{ name: string; count: number; error?: string }>>([]);
  const [diskHealth, setDiskHealth] = useState<LocalDiskHealth | null>();
  useEffect(() => { void probeLocalDisk().then(setDiskHealth); }, []);
  const sqlite = diskHealth?.storage === 'sqlite';
  const serverBackup = sqlite && diskHealth.ok && diskHealth.ledgerOk !== false && diskHealth.capabilities?.serverBackup;
  const stalePreview = backupDiff && backupDiff.baseRevision !== dataRevision;
  const repairRows = useMemo(() => preview.filter(row => isUnnamedExpense(row.parsed)).map(row => row.raw), [preview]);
  const sourceRows = useMemo(() => {
    const rules = categoryRules(data);
    return preview.map(({ raw, parsed }) => remapMerchant(parsed, raw, merchantColumn, data.settings, rules));
  }, [preview, merchantColumn, data]);
  const duplicateIndexes = useMemo(() => {
    const seen = new Set(data.transactions.map(importSignature));
    const duplicates = new Set<number>();
    sourceRows.forEach((row, index) => {
      const signature = importSignature({ ...row, cardId });
      if (seen.has(signature)) duplicates.add(index);
      else seen.add(signature);
    });
    return duplicates;
  }, [data.transactions, sourceRows, cardId]);
  const kept = useMemo(() => sourceRows.filter((_, i) => duplicatePolicy[i] ?? !duplicateIndexes.has(i)),
    [sourceRows, duplicatePolicy, duplicateIndexes]);
  const preflight = useMemo(() => {
    // A failed merchant mapping can itself cause duplicate signatures. Include
    // automatic matches for diagnosis, but honour explicit exclusions immediately.
    const transactions = sourceRows.flatMap((row, i) => duplicatePolicy[i] === false ? []
      : rowsToTransactions([row], cardId, preview[i].batchId, data.settings, () => `preview-${i}`));
    return runImportPreflight(data, {
      transactions, failures,
      statements: summaries.map(item => ({ ...item, cardId })),
    }, repository.today);
  }, [data, cardId, preview, sourceRows, duplicatePolicy, summaries, failures, repository.today]);
  const needsConfirmation = preflight.hasBlocking || preflight.issues.some(issue => issue.severity === 'warn');
  const incompleteBill = !!(summaries.length && preflight.summary.failedRows) || preflight.issues.some(issue => issue.code === 'INVALID_STATEMENT_DATE');
  const canImport = !importing && !batchParsing && !!cardId && !!(kept.length || summaries.length)
    && !incompleteBill && (!needsConfirmation || acknowledged === preflight);
  function resetPreview(rows: PreviewRow[] = [], errors: ImportRowFailure[] = []) {
    setPreview(rows);
    setFailures(errors);
    setMerchantColumn('');
    setDuplicatePolicy({});
    setAcknowledged(undefined);
  }
  // The table receives decorated cells; signatures and persistence use the original parsed values.
  const parsedRows = useMemo(() => sourceRows.map(row => ({
    ...row,
    category: <>{row.category} {row.categoryConfidence === 'learned' && <Badge tone="green">已按学习规则归类</Badge>}
      {row.spendingNature && <Badge>{NATURE_LABELS[row.spendingNature]}</Badge>}
      {row.beneficiary && <Badge tone="purple">{BENEFICIARY_LABELS[row.beneficiary]}</Badge>}
      {row.subjectId && <Badge tone="blue">{physicalSubjects(data).find(item => item.id === row.subjectId)?.name} {row.carCategory && CAR_CATEGORIES[row.carCategory]}</Badge>}
      {row.categoryConfidence === 'uncertain' && <Badge tone="amber">待归类</Badge>}</>,
  })), [sourceRows, data.subjects]);
  function previewBills(bills: ParsedMailBill[]) {
    const drafts = bills.flatMap(bill => {
      const summary = importStatementSummary(bill);
      return summary ? [{ ...summary, last4: billLast4(bill) }] : [];
    });
    setSummaries(drafts);
    if (bills.length) {
      const last4 = billLast4(bills[0]);
      const bank = importBankKey(bills[0].bankName);
      const matches = data.cards.filter(card => card.status === 'active' && last4 && card.last4 === last4
        && bank && importBankKey(card.bankName) === bank);
      setCardId(matches.length === 1 ? matches[0].id : '');
    }
    return drafts.length;
  }
  const readRows = (rows: RawImportedRow[], name: string, content: string, bills: ParsedMailBill[] = [], firstRow = 1) => {
    try {
      const rules = categoryRules(data);
      const sources = bills.length ? bills.map(bill => bill.rows) : [rows];
      const results = sources.map((source, index) => parseImportSource(source, data.settings,
        bills.length ? `${name} · 第 ${index + 1} 份` : name, rules, `preview-${index}`, firstRow));
      const parsed = results.flatMap(result => result.rows);
      const count = previewBills(bills);
      resetPreview(parsed, results.flatMap(result => result.failures));
      setFileReports([]);
      setRawContent(content); setSourceName(name);
      notify(`已解析 ${parsed.length} 行${count ? `、${count} 份账单摘要` : ''}，请检查映射与疑似重复`);
    } catch (error) { notify(error instanceof Error ? error.message : '解析失败', 'error'); }
  };
  const parsePaste = () => {
    if (paste.trim().startsWith('|')) return readRows(parseMarkdownTable(paste), '表格粘贴', paste, [], 3);
    const lines = paste.trim().split(/\r?\n/).map(line => line.split(/\t|,/));
    const hasHeaders = lines[0].some(cell => /日期|交易时间|交易日|付款时间|date/i.test(cell))
      && lines[0].some(cell => /金额|amount/i.test(cell));
    const headers = hasHeaders ? lines.shift()!.map(key => key.trim()) : ['日期', '账期', '商户', '金额', '类型', '分类', '来源'];
    const rows = lines.map(cells => Object.fromEntries(cells.map((cell, i) => [headers[i] || `第 ${i + 1} 列`, cell])));
    readRows(rows, '表格粘贴', paste, [], hasHeaders ? 2 : 1);
  };
  const parseSpreadsheetToRows = async (file: File) => {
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
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(first, { header: 1, defval: '', blankrows: true });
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
      const obj: RawImportedRow = {};
      headers.forEach((h, idx) => { if (h) obj[h] = String(cells[idx] ?? '').trim(); });
      out.push(obj);
    }
    const start = first['!ref'] ? XLSX.utils.decode_range(first['!ref']).s.r : 0;
    return { rows: out, firstRow: start + headerIdx + 2 };
  };

  const parseFilesBatch = async (files: File[]) => {
    const supported = files.filter(f => /\.(csv|xlsx|xls|eml|pdf)$/i.test(f.name) && !f.name.startsWith('~$'));
    if (!supported.length) {
      notify('未发现可解析的文件（支持 CSV / XLSX / XLS / EML / PDF，自动跳过临时文件）', 'error');
      return;
    }
    setBatchParsing(true);
    const reports: Array<{ name: string; count: number; error?: string }> = [];
    const mergedParsed: PreviewRow[] = [];
    const errors: ImportRowFailure[] = [];
    const bills: ParsedMailBill[] = [];
    const rules = categoryRules(data);
    try {
      for (const [index, file] of supported.entries()) {
        try {
          let rawRows: RawImportedRow[] = [];
          let firstRow = 1;
          let hasSummary = false;
          if (/\.(eml|pdf)$/i.test(file.name)) {
            const pdf = /\.pdf$/i.test(file.name);
            const res = await fetch(pdf ? '/api/mail/parse-pdf' : '/api/mail/parse-eml', {
              method: 'POST',
              headers: {
                'X-File-Name': encodeURIComponent(file.name),
                ...(pdf && pdfPassword ? { 'X-Pdf-Password': encodeURIComponent(pdfPassword) } : {}),
              },
              body: await file.arrayBuffer(),
            });
            const json = (await res.json()) as { ok?: boolean; bill?: ParsedMailBill; error?: string };
            if (!res.ok || !json.ok || !json.bill) throw new Error(json.error || '账单解析失败');
            rawRows = json.bill.rows ?? [];
            hasSummary = !!importStatementSummary(json.bill);
            if (!rawRows.length && !hasSummary) throw new Error(json.bill.note || '未提取到账单金额或明细');
            if (hasSummary) bills.push({ ...json.bill, rows: rawRows });
          } else {
            ({ rows: rawRows, firstRow } = await parseSpreadsheetToRows(file));
          }
          const result = parseImportSource(rawRows, data.settings, file.name, rules, `file-${index}`, firstRow);
          for (const row of result.rows) mergedParsed.push(row);
          for (const failure of result.failures) errors.push(failure);
          reports.push({ name: file.name, count: result.rows.length, error: result.failures.length
            ? `${result.rows.length} 行成功，${result.failures.length} 行失败，详见预检` : !result.rows.length && !hasSummary ? '未识别到有效明细行' : undefined });
        } catch (err) {
          reports.push({ name: file.name, count: 0, error: err instanceof Error ? err.message : '解析失败' });
        }
      }
      setFileReports(reports);
      const summaryCount = previewBills(bills);
      resetPreview(mergedParsed, errors);
      setRawContent(supported.map(f => `${f.name}:${f.size}:${f.lastModified}`).join('|'));
      setSourceName(supported.length === 1 ? supported[0].name : `批量文件（${supported.length} 个）`);
      setFileInputKey(v => v + 1);
      const okFiles = reports.filter(r => !r.error).length;
      if (mergedParsed.length > 0 || summaryCount) {
        notify(`批量解析完成：${okFiles}/${supported.length} 个文件成功，提取 ${mergedParsed.length} 笔明细、${summaryCount} 份摘要，请确认导入`);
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
    if (!canImport) return;
    if (summaries.length) {
      const card = data.cards.find(item => item.id === cardId && item.status === 'active');
      if (!card || summaries.some(item => item.last4 && item.last4 !== card.last4)) {
        notify('请选择与账单尾号对应的信用卡，多卡账单请分卡预览或使用邮箱一键导入', 'error');
        return;
      }
    }
    const batchId = uid('batch');
    const transactions = rowsToTransactions(kept, cardId, batchId, data.settings);
    const batch = { id: batchId, createdAt: new Date().toISOString(), sourceName, fingerprint: fileFingerprint(rawContent), transactionIds: transactions.map(item => item.id), status: 'active' as const };
    setImporting(true);
    try {
      let next = transactions.length ? appendTransactions(data, transactions) : data;
      for (const summary of summaries) next = confirmProjectedStatement(next, { ...summary, cardId, importBatchId: batchId, today: repository.today });
      const impact = importImpact(data, next);
      await updateData({ ...next, importBatches: [...data.importBatches, { ...batch, impact }] }, dataRevision);
      resetPreview(); setFileReports([]); setSummaries([]); setPaste(''); setFileInputKey(value => value + 1);
      notify(`已导入 ${transactions.length} 笔${summaries.length ? `，同步 ${summaries.length} 份正式账单` : `，批次 ${batchId.slice(-8)}`}`);
    } catch (reason) { notify(reason instanceof Error ? reason.message : '导入保存失败，请重试', 'error'); }
    finally { setImporting(false); }
  };
  const exportBackup = async () => {
    try {
      const json = await repository.exportJson(data);
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `credit-card-workbench-${repository.today}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      notify('JSON 备份已生成');
    } catch (error) { notify(error instanceof Error ? error.message : '导出备份失败', 'error'); }
  };
  const backupOnServer = async () => {
    if (backupBusy || !serverBackup) return;
    setBackupBusy(true);
    try {
      const receipt = await createServerBackup(mode);
      setLastBackup(receipt);
      notify(`SQLite 版本 ${receipt.revision} 已备份并通过完整性校验`);
    } catch (error) { notify(error instanceof Error && !(error instanceof TypeError) ? error.message : '服务端备份失败，请检查连接', 'error'); }
    finally { setBackupBusy(false); }
  };
  const loadBackup = async (source?: File | string) => {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupDiff(undefined);
    try {
      const raw = typeof source === 'string' ? source : source ? await source.text() : await repository.getRecoverySnapshot();
      if (!raw) throw new Error('尚无恢复前快照');
      const diff = await repository.diffBackup(raw, data);
      setBackupDiff({ ...diff, raw, baseRevision: dataRevision });
      notify(`持仓 +${diff.assetsAdded} / −${diff.assetsRemoved}，备份含 ${diff.snapshotCount} 个月净资产快照`);
    } catch (error) { notify(error instanceof Error ? error.message : '备份文件不可用', 'error'); }
    finally { setBackupBusy(false); }
  };
  const restore = async () => {
    if (!backupDiff || stalePreview || backupBusy) return;
    setBackupBusy(true);
    try {
      const result = await repository.importJson(backupDiff.raw, data, backupDiff.baseRevision);
      onRestored?.(result.data);
      setBackupDiff(undefined); resetPreview(); setSummaries([]);
      setCardId(spendingAccounts(result.data).find(card => card.status === 'active')?.id ?? '');
      notify(diskHealth ? '备份已恢复，恢复前快照已保存到服务端' : '备份已恢复，已保留恢复前快照');
    } catch (error) { notify(error instanceof Error ? error.message : '恢复失败', 'error'); }
    finally { setBackupBusy(false); }
  };
  const revoke = async (batchId: string) => {
    const deps = getBatchRevocationDependencies(data, batchId);
    if (!deps.canRevoke) {
      notify(deps.rollbackBlocker ?? `无法整批撤销：${deps.confirmedCount} 笔已确认、${deps.refundAllocationCount} 个退款关联或 ${deps.repaymentCount} 个还款挂载需要先处理`, 'error');
      return;
    }
    const batch = data.importBatches.find(item => item.id === batchId);
    if (!batch || !window.confirm(`确认撤销批次“${batch.sourceName}”吗？`)) return;
    try {
      await updateData(withJournal({ ...data, transactions: data.transactions.filter(item => item.importBatchId !== batchId),
        importBatches: data.importBatches.map(item => item.id === batchId ? { ...item, status: 'revoked' as const } : item) }), dataRevision);
      notify('批次已撤销');
    } catch (error) { notify(saveError(error), 'error'); }
  };
  const saveSettings = async (threshold: string, comparison: '>' | '>=') => {
    try {
      await updateData({ ...data, settings: { reviewThresholdCents: Math.round(Number(threshold) * 100),
        thresholdComparison: comparison } }, settingsEditor?.baseRevision);
      setSettingsEditor(undefined);
      notify('阈值设置已保存，仅影响后续新导入流水');
    } catch (error) { notify(saveError(error), 'error'); }
  };
  return <div className="space-y-6">
    <SectionHeading title={backup ? '备份与学习规则' : '多平台采集与导入'} description={backup ? '管理本机备份、消费归类和核实规则。' : '支持表格文件、粘贴和 Markdown；每次导入都可追溯到批次。'}
      action={<Button variant="soft" onClick={() => setSettingsEditor({ baseRevision: dataRevision })}><SlidersHorizontal size={16} />导入规则设置</Button>} />
    {unnamedCard && affected && affected.rows.length > 0 && <section aria-label="商户缺失批次" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
      <h3 className="font-bold">{text(cardName(data, unnamedCard.id))} · {affected.rows.length} 笔商户缺失</h3>
      <p>核对原文件的商户列，可改用「交易对方」或「交易描述」。</p>
      {affected.batches.length ? affected.batches.map(batch => <button key={batch.id} type="button"
        className="mr-4 font-semibold text-brand hover:underline" onClick={() => document.getElementById(`batch-${batch.id}`)?.scrollIntoView?.({ block: 'center' })}>
        定位批次 · {text(batch.sourceName)}（{batch.createdAt.slice(0, 10)}）↓</button>)
        : <p>未找到关联导入批次，<Link className="font-semibold text-brand" to={`/ledger?transaction=${encodeURIComponent(affected.rows[0].id)}`}>查看问题流水 →</Link></p>}
    </section>}
    {!backup && <CollectionGuide />}
    {!backup && <MailBillImporter onLoadRows={readRows} />}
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
                <option value="" disabled>请选择导入目标账户</option>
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
              <span key={`${rep.name}-${idx}`} className={cn('inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-semibold', !rep.error ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-amber-50 text-amber-800 border border-amber-200')}>
                <span>{rep.name}</span>
                <strong>{rep.error ?? (rep.count > 0 ? `+${rep.count} 笔` : '仅账单摘要')}</strong>
              </span>
            ))}
          </div>
        )}
        <div className="mt-4"><textarea className={cn(inputClass, 'min-h-36 font-mono text-xs')} value={paste} onChange={e => setPaste(e.target.value)} placeholder={'表格或 Markdown：\n| 日期 | 账期 | 商户 | 金额 | 类型 |\n| --- | --- | --- | --- | --- |\n| 2026-12-01 | 2026-12 | 示例商户 | 88.00 | 消费 |'} />
          <div className="mt-2 flex justify-end"><Button onClick={parsePaste} disabled={!paste.trim()}><WandSparkles size={16} />解析粘贴内容</Button></div></div>
      </CardSurface> : <div className="grid items-start gap-5 lg:grid-cols-2">
      <CardSurface><SectionHeading title="本地数据保护" description={diskHealth === undefined ? '正在检查账本存储…'
        : sqlite ? '账本由本地 SQLite 服务管理，恢复前会在服务端保留快照。'
          : diskHealth ? '当前已启用本地硬盘直存模式，数据直接落盘为标准 JSON 文件。' : '演示库与个人库使用不同 IndexedDB 数据库。'} />
        <div className="space-y-3">
          {diskHealth !== undefined && <div className="rounded-xl bg-emerald-50 p-4">
            <p className="text-sm font-extrabold text-emerald-800">
              {sqlite ? `SQLite · ${mode === 'demo' ? '虚构演示' : '个人账本'} · ${diskHealth.ledgerOk === false ? '服务不可用' : `版本 ${dataRevision ?? diskHealth.revisions?.[mode] ?? '未知'}`}`
                : diskHealth
                ? `硬盘直存：${mode === 'demo' ? 'demo-ledger.json · 虚构演示' : 'personal-ledger.json · 个人真实账本'}`
                : `当前库：${mode === 'demo' ? 'cc_demo_db · 虚构演示' : 'cc_personal_db · 个人账本'}`}
            </p>
            {sqlite ? (
              <p className="mt-1 text-xs leading-5 text-emerald-700">{serverBackup
                ? '服务端备份保存在 backups/ 目录，包含完整账本和操作回执，创建后自动校验完整性。'
                : '当前服务未提供 SQLite 文件备份，可导出 JSON 全量备份。'}</p>
            ) : diskHealth ? (
              <p className="mt-1 break-all text-xs leading-5 text-emerald-700/90">
                数据目录：<code>{diskHealth.dataDir}</code><br />
                每日自动备份：<code>{diskHealth.backupDir}</code>（跨 Windows / Mac 拷贝整个目录即可完整迁移）
              </p>
            ) : (
              <p className="mt-1 text-xs leading-5 text-emerald-700/80">切换模式不会覆盖另一套数据。JSON 全量备份使用 schemaVersion 3，支持恢复 v1、v2 备份。</p>
            )}
          </div>}
          {serverBackup && <Button className="w-full" disabled={backupBusy} onClick={backupOnServer}>
            <Save size={16} />创建服务端 SQLite 备份</Button>}
          {lastBackup && <p role="status" className="break-all text-xs leading-5 text-emerald-700">
            校验通过 · 版本 {lastBackup.revision} · {lastBackup.sizeBytes.toLocaleString()} 字节<br />{lastBackup.fileName}
          </p>}
          <Button className="w-full" variant="soft" onClick={() => void exportBackup()}><Download size={16} />导出 JSON 全量备份</Button>
          <Button className="w-full" variant="secondary" disabled={backupBusy} onClick={() => loadBackup()}>
            <RefreshCw size={16} />预览上次恢复前快照</Button>
          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-200 px-3.5 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50"><FileSpreadsheet size={16} />选择 JSON 并预览 diff
            <input type="file" accept=".json,application/json" className="hidden" disabled={backupBusy} onChange={e => {
              const file = e.target.files?.[0];
              if (file) void loadBackup(file);
              e.target.value = '';
            }} /></label>
          {backupDiff && <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm"><p className="font-extrabold text-amber-900">恢复前 diff 预览</p>
            <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-amber-800"><span>新增卡片 {backupDiff.cardsAdded}</span><span>移除卡片 {backupDiff.cardsRemoved}</span>
              <span>新增流水 {backupDiff.transactionsAdded}</span><span>移除流水 {backupDiff.transactionsRemoved}</span><span>账单变化 {backupDiff.statementsChanged}</span>
              <span>银行账户 {backupDiff.bankCount}</span><span>收入 {backupDiff.incomeCount}</span><span>划转 {backupDiff.transferCount}</span>
              <span>积分池 {backupDiff.pointProgramCount}</span><span>权益 {backupDiff.benefitCount}</span>
              <span>实际收益 {backupDiff.rewardCount}</span><span>投资目标 {backupDiff.investmentPolicyCount} 套</span></div>
            {stalePreview && <p role="alert" className="mt-2 font-bold text-red-700">预览后账本已变化，请重新核对差异。</p>}
            <div className="mt-3 flex gap-2">{stalePreview
              ? <Button disabled={backupBusy} onClick={() => loadBackup(backupDiff.raw)}>重新预览</Button>
              : <Button disabled={backupBusy} onClick={restore}>确认恢复</Button>}
              <Button variant="ghost" disabled={backupBusy} onClick={() => setBackupDiff(undefined)}>取消</Button></div></div>}
        </div>
      </CardSurface>
      <CardSurface><SectionHeading title="分类学习" description={`已有 ${categoryRules(data).length} 条规则，可指认消费并回溯匹配历史流水。`} /><LedgerTools rulesOnly /></CardSurface>
    </div>}
    {!backup && (parsedRows.length > 0 || summaries.length > 0 || failures.length > 0) && <CardSurface><SectionHeading eyebrow="step 2" title="预览、映射与去重确认" description={`已解析 ${parsedRows.length} 行 · 已勾选 ${kept.length} 笔 · 文件指纹 ${fileFingerprint(rawContent)} · 疑似重复默认不勾选。`} action={<Button onClick={importRows} disabled={!canImport}><Save size={16} />导入已勾选数据</Button>} />
      <div className="mb-4">
        {!cardId && <p className="mb-2 text-sm font-bold text-amber-800">请先在上方选择目标账户，或使用邮箱一键导入建卡。</p>}
        <ImportPreflightPanel report={preflight}>
          {repairRows.length > 0 && <MerchantColumnPicker rows={repairRows} column={merchantColumn}
            onChange={column => { setMerchantColumn(column); setDuplicatePolicy({}); }} />}
          {incompleteBill ? <p className="font-bold text-red-800">请修正上述解析错误后再同步正式账单。</p>
            : needsConfirmation && <div className="flex flex-wrap items-center gap-3">
            {repairRows.length > 0 && <Button variant="soft" disabled={!summaries.length && kept.every(isUnnamedExpense)} onClick={() => {
              const policy = { ...duplicatePolicy };
              sourceRows.forEach((row, i) => { if (isUnnamedExpense(row)) policy[i] = false; });
              setDuplicatePolicy(policy);
            }}>仅勾选非异常行</Button>}
            <label className="flex items-center gap-2 font-bold text-red-800">
              <input type="checkbox" checked={acknowledged === preflight} onChange={e => setAcknowledged(e.target.checked ? preflight : undefined)} />
              {failures.length ? `我已核对并跳过 ${failures.length} 个失败行，仅导入勾选的有效明细` : '我已核对上述差异，确认导入已勾选数据及账单摘要'}
            </label>
          </div>}
        </ImportPreflightPanel>
      </div>
      {summaries.length > 0 && <div className="mb-3 space-y-1 rounded-xl bg-slate-50 p-3 text-sm">
        <p className="font-bold">以下摘要将同步为正式账单，已导入的流水无需重复勾选。</p>
        {summaries.map((summary, index) => <p key={index}>{summary.period}{summary.last4 && ` · 尾号 ${summary.last4}`} · 应还 {formatCents(summary.balanceCents)} · {summary.dueDate ? `到期 ${summary.dueDate}` : '按卡片账期推算到期日'}</p>)}
      </div>}
      {parsedRows.length > 0 && <TableWrap><table className="w-full min-w-[850px] text-left text-sm"><thead className="border-b border-slate-100 text-xs text-slate-500"><tr>
        {['保留', '日期 / 账期', '商户', '金额', '类型', '分类', '导入后状态'].map(label => <th key={label} className="pb-3">{label}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">{parsedRows.map((row, index) => {
          const duplicate = duplicateIndexes.has(index);
          const keep = duplicatePolicy[index] ?? !duplicate;
          return <tr key={`${row.transactionDate}-${index}`} className={cn(duplicate && 'bg-amber-50')}>
            <td className="py-3"><input type="checkbox" checked={keep} onChange={e => setDuplicatePolicy(old => ({ ...old, [index]: e.target.checked }))} /></td>
            <td className="py-3"><p className="font-bold">{row.transactionDate}</p><p className="text-xs text-slate-500">{row.statementPeriod}</p></td>
            <td className="py-3 font-bold">{row.merchant}{duplicate && <Badge tone="amber">疑似重复</Badge>}</td><td className="py-3"><Money cents={row.amountCents} /></td>
            <td className="py-3">{formatTransactionType(row.type)}</td><td className="py-3">{row.category}</td><td className="py-3"><StatusBadge status={importedReviewStatus(row, data.settings)} /></td>
          </tr>;
        })}</tbody></table></TableWrap>}</CardSurface>}
    {!backup && data.importBatches.length > 0 && <CardSurface><SectionHeading eyebrow="import history" title="导入批次" description="整批撤销前会检查人工确认、退款关联和还款挂载依赖。" />
      <div className="space-y-2">{data.importBatches.map(batch => {
        const deps = getBatchRevocationDependencies(data, batch.id);
        const highlighted = affected && affected.batches.includes(batch);
        return <div key={batch.id} id={`batch-${batch.id}`} className={cn('flex flex-wrap items-center gap-3 rounded-xl p-3',
          highlighted ? 'bg-amber-50 ring-1 ring-amber-300' : 'bg-slate-50')}>
          {highlighted && <Badge tone="amber">商户缺失</Badge>}
          <div className="min-w-0 flex-1"><p className="truncate text-sm font-bold">{batch.sourceName}</p><p className="text-xs text-slate-500">{new Date(batch.createdAt).toLocaleString('zh-CN')} · {batch.transactionIds.length} 笔 · 指纹 {batch.fingerprint}</p></div>
          <Badge tone={batch.status === 'active' ? 'blue' : 'slate'}>{batch.status === 'active' ? '生效中' : '已撤销'}</Badge>
          {batch.status === 'active' && (deps.rollbackBlocker ? <p className="text-xs font-bold text-amber-800">{deps.rollbackBlocker}</p>
            : <Button variant="danger" className="text-xs" onClick={() => void revoke(batch.id)} disabled={!deps.canRevoke}><Trash2 size={14} />整批撤销</Button>)}
        </div>;
      })}</div></CardSurface>}
    {settingsEditor && <SettingsModal settings={data.settings} onSave={saveSettings} onClose={() => setSettingsEditor(undefined)} />}
  </div>;
}

function SettingsModal({ settings, onSave, onClose }: { settings: LedgerData['settings']; onSave: (threshold: string, comparison: '>' | '>=') => void; onClose: () => void }) {
  const { hidden } = usePrivacy();
  const [threshold, setThreshold] = useState(String(settings.reviewThresholdCents / 100)); const [comparison, setComparison] = useState<'>' | '>='>(settings.thresholdComparison);
  return <Modal title="大额核实规则" onClose={onClose}><div className="space-y-4"><div className="rounded-xl bg-blue-50 p-3 text-xs leading-5 text-blue-700">修改阈值只影响后续新导入交易，不会改写历史记录。需要时可以在流水页显式逐笔处理。</div><Field label="金额阈值（元）"><input className={inputClass} type="number" min="0" value={threshold} onChange={(e) => setThreshold(e.target.value)} /></Field><Field label="比较符"><select className={inputClass} value={comparison} onChange={(e) => setComparison(e.target.value as '>' | '>=')}><option value=">">大于（&gt;）</option><option value=">=">大于等于（&gt;=）</option></select></Field><p className="text-sm text-slate-500">当前按钮文案将显示：待核实交易（{comparison} ¥{hidden ? '•••••' : threshold}）</p></div><div className="mt-6 flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>取消</Button><Button onClick={() => onSave(threshold, comparison)}>保存规则</Button></div></Modal>;
}
