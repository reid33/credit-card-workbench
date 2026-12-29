import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { AudioLines, Bot, CheckCircle2, Settings2, ShieldCheck, Sparkles, Undo2, WandSparkles } from 'lucide-react';
import {
  applyCopilotPlan,
  BENEFICIARY_LABELS,
  bookingBatches,
  calculateStatementRemaining,
  CAR_CATEGORIES,
  commitDrafts,
  draftErrors,
  expenseDecision,
  INCOME_TYPES,
  NATURE_LABELS,
  parseCopilotCommand,
  parseSpokenAmount,
  physicalSubjects,
  readAiConfig,
  saveAiConfig,
  TRANSFER_KINDS,
  undoBatch,
  type AiEngineConfig,
  type BookingDraft,
  type CopilotPlan,
  type DraftKind,
  type LedgerData,
} from '../domain';
import { Badge, Button, cn, Field, inputClass, Modal } from './components';
import { useLedger } from './context';
import { usePrivacy } from './privacy';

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
  const { formatCents } = usePrivacy();
  const [text, setText] = useState('');
  const [plan, setPlan] = useState<CopilotPlan | null>(null);
  const [drafts, setDrafts] = useState<BookingDraft[]>([]);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [lastSnapshot, setLastSnapshot] = useState<LedgerData | null>(null);
  const [showConfig, setShowConfig] = useState(false);
  const [aiConfig, setAiConfig] = useState<AiEngineConfig>(readAiConfig);

  const batches = bookingBatches(data).sort().reverse();
  const [selected, setSelected] = useState('');
  const batch = batches.includes(selected) ? selected : batches[0];
  const problems = draftErrors(data, drafts);
  const today = mode === 'demo' ? '2026-12-29' : new Date().toISOString().slice(0, 10);

  async function preview(input: string) {
    setText(input);
    setParsing(true);
    setError('');
    setSuccess('');
    try {
      const nextPlan = await parseCopilotCommand(input, data, today, aiConfig);
      setPlan(nextPlan);
      setRevision(v => v + 1);
      setDrafts(nextPlan.kind === 'booking' ? nextPlan.drafts : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '解析失败');
    } finally {
      setParsing(false);
    }
  }

  const exampleBooking = () => {
    const first = data.bankAccounts?.[0]?.alias || '星海工资卡';
    const second = data.bankAccounts?.[1]?.alias || '云帆储蓄卡';
    void preview(`${first}收到工资3.2万，${first}转5000到${second}；给爱车加油320元`);
  };
  const exampleRule = () => { void preview('所有亲密付的，都算在老婆头上'); };
  const exampleQuery = () => { void preview('今年花在孩子和爱车上分别多少钱？'); };

  async function executePlan() {
    if (!plan || plan.kind === 'query' || plan.kind === 'booking' || busy) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      setLastSnapshot(structuredClone(data));
      const { next, message } = applyCopilotPlan(data, plan, today);
      await updateData(next);
      notify(message);
      setSuccess(message);
      setPlan(null);
      setText('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '执行失败');
    } finally {
      setBusy(false);
    }
  }

  async function undoLastCopilot() {
    if (!lastSnapshot || busy) return;
    setBusy(true);
    try {
      await updateData(lastSnapshot);
      setLastSnapshot(null);
      notify('已撤销上一条智能对话操作');
      setSuccess('已撤销上一条智能对话操作');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '撤销失败');
    } finally {
      setBusy(false);
    }
  }

  async function saveBooking(undo: boolean) {
    if (busy) return;
    setBusy(true); setError(''); setSuccess('');
    try {
      const id = undo ? batch : `quick-${Date.now()}-${crypto.randomUUID()}`;
      await updateData(undo ? undoBatch(data, id) : commitDrafts(data, drafts, id));
      const message = undo ? '整批已撤销，关联还款同步撤回' : `${drafts.length} 笔已一次入账，可在下方整批撤销`;
      notify(message); setSuccess(message); setSelected(undo ? '' : id);
      setText(''); setDrafts([]); setPlan(null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '保存失败'); }
    finally { setBusy(false); }
  }

  function updateAi(patch: Partial<AiEngineConfig>) {
    const next = { ...aiConfig, ...patch };
    setAiConfig(next);
    saveAiConfig(next);
  }

  const matchedPreviewRows = plan && (plan.kind === 'learn_rule' || plan.kind === 'work_transfer')
    ? data.transactions.filter(tx => plan.matchedIds.includes(tx.id)).slice(0, 6)
    : [];

  return <Modal title="智能财务对话管家 · 口语记账与指令" onClose={close} wide>
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900">
        <div className="flex items-center gap-2">
          <ShieldCheck className="shrink-0 text-emerald-700" size={16} />
          <span>
            当前引擎：<b>{aiConfig.provider === 'local' ? '纯本地零联网引擎' : aiConfig.provider === 'gemini' ? `Google Gemini (${aiConfig.geminiModel})` : `本机 Ollama (${aiConfig.ollamaModel})`}</b>
            · 账本余额与明细绝不上传云端
          </span>
        </div>
        <button type="button" onClick={() => setShowConfig(v => !v)} className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1 text-xs font-bold text-emerald-800 hover:bg-emerald-100">
          <Settings2 size={13} />AI 引擎设置
        </button>
      </div>

      {showConfig && (
        <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-slate-700">解析引擎：</span>
            {([['local', '纯本地引擎（推荐·零联网）'], ['gemini', 'Google 免费 Gemini API（BYOK）'], ['ollama', '本机 Ollama 大模型']] as const).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={aiConfig.provider === key}
                onClick={() => updateAi({ provider: key })}
                className={cn('rounded-lg px-2.5 py-1.5 font-bold', aiConfig.provider === key ? 'bg-navy text-white' : 'border border-slate-200 bg-white text-slate-600')}>
                {label}
              </button>
            ))}
          </div>
          {aiConfig.provider === 'gemini' && (
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Google AI Studio API Key（仅存本机浏览器）">
                <input className={inputClass} type="password" placeholder="AIza..." value={aiConfig.geminiApiKey ?? ''} onChange={e => updateAi({ geminiApiKey: e.target.value })} />
              </Field>
              <Field label="模型名称">
                <input className={inputClass} value={aiConfig.geminiModel ?? 'gemini-2.5-flash'} onChange={e => updateAi({ geminiModel: e.target.value })} />
              </Field>
              <p className="col-span-full text-[11px] text-slate-500">隐私保护：发往 Gemini 的仅包含你当前输入的这一句话与固定分类枚举名，绝不发送余额、资产或流水明细；未填 Key 或网络不通时自动回退本地引擎。</p>
            </div>
          )}
          {aiConfig.provider === 'ollama' && (
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="本机 Ollama 地址">
                <input className={inputClass} value={aiConfig.ollamaUrl ?? 'http://127.0.0.1:11434'} onChange={e => updateAi({ ollamaUrl: e.target.value })} />
              </Field>
              <Field label="本地模型名">
                <input className={inputClass} value={aiConfig.ollamaModel ?? 'qwen2.5:7b'} onChange={e => updateAi({ ollamaModel: e.target.value })} />
              </Field>
            </div>
          )}
        </div>
      )}

      {!data.bankAccounts?.length && <Link to="/accounts" onClick={close} className="block text-sm font-bold text-brand">先添加银行账户，才能登记收入和转账 →</Link>}

      <textarea
        className={cn(inputClass, 'min-h-24')}
        aria-label="口语内容"
        placeholder="你可以直接和我对话：&#10;• 教归类：所有亲密付的，都算在老婆头上&#10;• 划单位：把办公用品采购划入外单位垫付账本&#10;• 查账目：今年花在孩子和爱车上分别多少钱？&#10;• 记多笔：星海工资卡收到工资5000，晨光备用卡给爱车加油320"
        value={text}
        onChange={e => { setText(e.target.value); setDrafts([]); setPlan(null); setSuccess(''); setError(''); }}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          <Button variant="soft" onClick={exampleRule}><Sparkles size={14} />示例：亲密付算老婆</Button>
          <Button variant="soft" onClick={exampleQuery}><Bot size={14} />示例：查孩子与爱车</Button>
          <Button variant="soft" onClick={exampleBooking}>填入示例</Button>
        </div>
        <Button onClick={() => void preview(text)} disabled={!text.trim() || parsing}>
          <WandSparkles size={16} />{parsing ? '解析中…' : '解析预览'}
        </Button>
      </div>

      {/* Rule Learning or Work Transfer Preview Card */}
      {plan && (plan.kind === 'learn_rule' || plan.kind === 'work_transfer') && (
        <section className="space-y-3 rounded-2xl border border-blue-200 bg-blue-50/70 p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-extrabold text-[#152334]">
              <Sparkles size={16} className="text-[#2157A5]" />
              <span>{plan.kind === 'learn_rule' ? '智能规则学习与批量归类预览' : '单位专项划转预览'}</span>
            </div>
            <Badge tone="blue">{plan.source === 'local' ? '本地引擎' : plan.source.toUpperCase()}</Badge>
          </div>
          <p className="text-sm font-semibold text-[#152334]">{plan.summary}</p>
          {matchedPreviewRows.length > 0 && (
            <div className="rounded-xl border border-blue-100 bg-white p-3">
              <div className="mb-1.5 text-xs font-bold text-slate-500">将同步更新以下历史流水（共 {plan.matchedIds.length} 笔）：</div>
              <ul className="divide-y divide-slate-100 text-xs">
                {matchedPreviewRows.map(tx => (
                  <li key={tx.id} className="flex items-center justify-between py-1.5">
                    <span className="font-semibold text-slate-700">{tx.transactionDate} · {tx.merchant}</span>
                    <span className="font-bold tabular-nums text-slate-900">{formatCents(tx.amountCents)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Button
            className="w-full"
            disabled={busy || (plan.kind === 'work_transfer' && !plan.matchedIds.length)}
            onClick={() => void executePlan()}
          >
            <CheckCircle2 size={16} />确认执行（支持下方一键撤销）
          </Button>
        </section>
      )}

      {/* Query Answer Card */}
      {plan?.kind === 'query' && (
        <section className="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4">
          <div className="flex items-center gap-2 text-sm font-extrabold text-emerald-900">
            <Bot size={16} /><span>本地财务引擎精确查账结果</span>
          </div>
          <p className="text-xs text-emerald-900">{plan.answer}</p>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {plan.highlights.map(item => (
              <div key={item.label} className="rounded-xl border border-emerald-100 bg-white px-3.5 py-2.5">
                <div className="text-[11px] font-semibold text-slate-500">{item.label}</div>
                <div className="mt-1 text-sm font-extrabold tabular-nums text-[#152334]">{item.value}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Spoken Booking Drafts */}
      {drafts.map((row, i) => <DraftCard key={`${revision}:${i}`} row={row} index={i} errors={problems[i]}
        patch={change => setDrafts(old => old.map((item, index) => index === i ? { ...item, ...change } : item))} />)}
      {drafts.length > 0 && <Button className="w-full" disabled={busy || problems.some(row => row.length)} onClick={() => void saveBooking(false)}>确认整批入账 · {drafts.length} 笔</Button>}

      {success && <p role="status" className="text-sm font-bold text-emerald-700">{success}</p>}
      {error && <p role="alert" className="text-sm font-bold text-red-700">{error}</p>}

      {lastSnapshot && (
        <div className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs">
          <span className="font-semibold text-amber-900">刚刚执行了一条智能对话修改，可随时一键还原</span>
          <Button variant="danger" disabled={busy} onClick={() => void undoLastCopilot()}><Undo2 size={14} />撤销上次对话操作</Button>
        </div>
      )}

      {batches.length > 0 && <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <select aria-label="口语记账批次" className={cn(inputClass, 'min-w-0 flex-1')} value={batch} onChange={e => setSelected(e.target.value)}>
          {batches.map(id => <option key={id} value={id}>{id.startsWith('quick-') ? new Date(Number(id.split('-')[1])).toLocaleString('zh-CN') : '记账批次'} · {id.slice(-6)}</option>)}</select>
        <Button variant="danger" disabled={busy || !!drafts.length} onClick={() => void saveBooking(true)}><Undo2 size={16} />整批撤销</Button>
      </div>}
    </div>
  </Modal>;
}

export function QuickBooking({ toolbar = false }: { toolbar?: boolean }) {
  const [open, setOpen] = useState(false);
  if (toolbar) return <><button className="wealth-tool" aria-label="快速记账" title="智能对话与快速记账" onClick={() => setOpen(true)}>
    <AudioLines size={18} /><span>快速记账</span></button>
    {open && createPortal(<QuickDialog close={() => setOpen(false)} />, document.body)}</>;
  return <><Button onClick={() => setOpen(true)}><AudioLines size={18} />口语记账</Button>
    {open && <QuickDialog close={() => setOpen(false)} />}</>;
}
