import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  ArrowRight, AudioLines, Bot, CalendarClock, ChartPie, CheckCircle2, CreditCard, Loader2, ReceiptText,
  RefreshCw, Send, Settings2, ShieldCheck, Sparkles, Trash2, TrendingUp, Undo2, Wallet, WandSparkles,
} from 'lucide-react';
import {
  applyCopilotPlan,
  askFinancialAdvisor,
  BENEFICIARY_LABELS,
  bookingBatches,
  calculateStatementRemaining,
  CAR_CATEGORIES,
  commitDrafts,
  DEFAULT_GEMINI_MODEL,
  draftErrors,
  expenseDecision,
  INCOME_TYPES,
  NATURE_LABELS,
  ollamaOrigin,
  parseCopilotCommand,
  parseSpokenAmount,
  physicalSubjects,
  previewCopilotPlan,
  readAiConfig,
  saveAiConfig,
  testGeminiConnection,
  TRANSFER_KINDS,
  undoBatch,
  type AdvisorReply,
  type AiEngineConfig,
  type BookingDraft,
  type CopilotPlan,
  type DraftKind,
  type GeminiConnectionResult,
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
      <Field label="金额（元）"><input className={inputClass} type={hidden ? 'password' : 'text'} inputMode="decimal" autoComplete="off" placeholder="请填写金额"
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

const quickQuestions = [
  { question: '我还有哪几张卡没还？', icon: CreditCard },
  { question: '哪张卡快扣年费？', icon: CalendarClock },
  { question: '有哪些利息/违约金异常？', icon: ReceiptText },
  { question: '今年大额花在哪？', icon: ChartPie },
  { question: '帮我诊断近一年消费习惯', icon: TrendingUp },
  { question: '这些卡怎么精简更划算？', icon: Wallet },
];
const sourceLabels = { gemini: 'Gemini 财务总监', ollama: '本地 Ollama', local: '本地精确核算' };
type ChatTurn = AdvisorReply & { question: string };
type DialogMode = 'advisor' | 'booking';

function readConversation(key: string): ChatTurn[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    if (!Array.isArray(saved)) return [];
    return saved.filter(turn => typeof turn?.question === 'string' && typeof turn.answer === 'string'
      && Array.isArray(turn.highlights) && Array.isArray(turn.actions)
      && (!turn.failed || (typeof turn.errorMessage === 'string' && turn.localFallback?.source === 'local')));
  } catch { return []; }
}

function Conversation({ turns, pending, close, retry, onFallback }: {
  turns: ChatTurn[]; pending: string; close: () => void; retry: (index: number) => void; onFallback: (index: number) => void;
}) {
  const { hidden, text } = usePrivacy();
  const log = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = log.current;
    if (node?.lastElementChild instanceof HTMLElement) {
      node.scrollTop = node.lastElementChild.offsetTop;
      node.scrollIntoView?.({ block: 'nearest' });
    }
  }, [turns, pending]);

  function userMessage(question: string) {
    const conceal = hidden && !quickQuestions.some(item => item.question === question);
    return <p className="ml-auto w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm bg-brand px-3.5 py-2 text-sm text-white">
      {conceal ? '提问内容已遮蔽' : text(question)}
    </p>;
  }

  return <div ref={log} role="log" aria-label="财务总监对话记录" aria-live="polite"
    className="relative max-h-[42vh] space-y-5 overflow-y-auto overscroll-contain pr-1">
    {turns.map((turn, index) => <div key={index} className="space-y-2">
      {userMessage(turn.question)}
      {turn.failed ? <section role="alert" className="space-y-3 rounded-2xl rounded-tl-sm border border-red-200 bg-red-50 p-3.5">
        <p className="text-sm font-bold text-red-800">Gemini 回答失败：{turn.errorMessage}</p>
        <div className="flex flex-wrap gap-2">
          <Button disabled={!!pending} onClick={() => retry(index)}><RefreshCw size={14} />重试</Button>
          <Button variant="secondary" disabled={!!pending} onClick={() => onFallback(index)}>改用本地精确核算</Button>
        </div>
      </section> : <section className="space-y-3 rounded-2xl rounded-tl-sm border border-slate-200 bg-slate-50 p-3.5">
        <div className="flex flex-wrap items-center gap-2 text-brand">
          <Bot size={18} />
          <Badge tone={turn.source === 'local' ? 'green' : turn.source === 'gemini' ? 'blue' : 'purple'}>{sourceLabels[turn.source]}</Badge>
          {turn.hint && <span className="text-xs text-slate-500">{turn.hint}</span>}
        </div>
        <p className="whitespace-pre-wrap break-words text-sm leading-6 text-ink">
          {!hidden ? turn.answer : turn.source === 'local'
            ? text(turn.answer).replace(/-?\d+(?:\.\d+)?%/g, '•••••') : '隐私遮蔽中，已隐藏模型回答。'}
        </p>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {turn.highlights.map((item, i) => <div key={i} className="min-w-0 rounded-xl border border-slate-100 bg-white px-3 py-2">
            <dt className="break-words text-xs font-semibold text-slate-500">{text(item.label)}</dt>
            <dd className="mt-1 break-words text-sm font-extrabold tabular-nums text-ink">{hidden ? '•••••' : text(item.value)}</dd>
          </div>)}
        </dl>
        <div className="flex flex-wrap gap-2">
          {turn.actions.map(action => <Link key={action.to} to={action.to} onClick={close}
            className="inline-flex items-center gap-1 rounded-lg border border-blue-100 bg-white px-2.5 py-1.5 text-xs font-bold text-brand hover:bg-blue-50">
            {action.label}<ArrowRight size={13} />
          </Link>)}
        </div>
      </section>}
    </div>)}
    {pending && <div className="space-y-2">
      {userMessage(pending)}
      <p className="flex items-center gap-2 text-sm font-semibold text-brand"><Loader2 className="animate-spin" size={16} />正在核对账本…</p>
    </div>}
  </div>;
}

function QuickDialog({ close, accountShortcut, storageKey }: { close: () => void; accountShortcut: boolean; storageKey: string }) {
  const { data, dataRevision, repository, updateData, notify } = useLedger();
  const { hidden, formatCents, text: privateText } = usePrivacy();
  const composer = useRef<HTMLTextAreaElement>(null);
  const conversationId = useRef(0);
  const [dialogMode, setDialogMode] = useState<DialogMode>('advisor');
  const [text, setText] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>(() => readConversation(storageKey));
  const [pendingQuestion, setPendingQuestion] = useState('');
  const [plan, setPlan] = useState<CopilotPlan | null>(null);
  const [overrideManual, setOverrideManual] = useState(false);
  const [planRevision, setPlanRevision] = useState<number>();
  const [drafts, setDrafts] = useState<BookingDraft[]>([]);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [undoPoint, setUndoPoint] = useState<{ lastSnapshot: LedgerData; expectedUndoRevision?: number }>();
  const [showConfig, setShowConfig] = useState(false);
  const [aiConfig, setAiConfig] = useState<AiEngineConfig>(readAiConfig);
  const [connection, setConnection] = useState<GeminiConnectionResult | 'testing' | null>(null);
  const probeId = useRef(0);

  const batches = bookingBatches(data).sort().reverse();
  const [selected, setSelected] = useState('');
  const batch = batches.includes(selected) ? selected : batches[0];
  const today = repository.today;
  const problems = draftErrors(data, drafts, today);
  const locked = parsing || busy;
  const asking = dialogMode === 'advisor';
  const provider = asking ? aiConfig.provider : aiConfig.bookingProvider ?? 'local';
  let invalidOllama = false;
  if (provider === 'ollama') {
    try { ollamaOrigin(aiConfig.ollamaUrl); } catch { invalidOllama = true; }
  }

  useLayoutEffect(() => {
    try {
      if (turns.length) sessionStorage.setItem(storageKey, JSON.stringify(turns));
      else sessionStorage.removeItem(storageKey);
    } catch { /* Keep the current conversation in memory if storage is unavailable. */ }
  }, [storageKey, turns]);

  function switchMode(next: DialogMode) {
    if (locked || next === dialogMode) return;
    setDialogMode(next);
    setText(''); setPlan(null); setDrafts([]); setError(''); setSuccess('');
    composer.current?.focus();
  }

  function clearConversation() {
    setTurns([]);
    if (pendingQuestion) {
      // A late model reply must not reappear in the next conversation.
      conversationId.current++;
      setPendingQuestion('');
      setParsing(false);
    }
    composer.current?.focus();
  }

  function showLocalAnswer(index: number) {
    setTurns(previous => previous.map((turn, i) => i === index && turn.failed
      ? { question: turn.question, ...turn.localFallback } : turn));
  }

  async function ask(input: string, retryIndex?: number) {
    const key = aiConfig.geminiApiKey?.trim();
    const question = key ? input.trim().split(key).join('【已隐藏】') : input.trim();
    if (!question || locked) return;
    const session = conversationId.current;
    if (retryIndex === undefined) setText('');
    setPendingQuestion(question);
    setParsing(true);
    setError('');
    try {
      const reply = await askFinancialAdvisor({ question, history: turns.slice(0, retryIndex), data, today, config: aiConfig, privacyHidden: hidden });
      if (session === conversationId.current) {
        const turn = { question, ...reply };
        setTurns(previous => retryIndex === undefined ? [...previous, turn] : previous.map((item, i) => i === retryIndex ? turn : item));
      }
    } catch (reason) {
      if (session !== conversationId.current) return;
      if (retryIndex === undefined) setText(question);
      setError(reason instanceof Error ? reason.message : '账本核算失败');
    } finally {
      if (session === conversationId.current) {
        setPendingQuestion('');
        setParsing(false);
      }
    }
  }

  async function previewBooking(input: string) {
    if (!input.trim() || locked) return;
    setOverrideManual(false);
    setText(input); setParsing(true); setPlan(null); setDrafts([]); setError(''); setSuccess('');
    try {
      const nextPlan = await parseCopilotCommand(input, data, today, hidden ? { provider: 'local' } : aiConfig);
      if (nextPlan.kind === 'query') {
        setError('这看起来是一个问题，请切换到「问问财务总监」提问。');
        return;
      }
      setPlan(nextPlan);
      setPlanRevision(dataRevision);
      setRevision(v => v + 1);
      setDrafts(nextPlan.kind === 'booking' ? nextPlan.drafts : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '解析失败');
    } finally {
      setParsing(false);
    }
  }

  const submit = () => asking ? ask(text) : previewBooking(text);
  const exampleBooking = () => {
    switchMode('booking');
    const first = data.bankAccounts?.[0]?.alias || '星海工资卡';
    const second = data.bankAccounts?.[1]?.alias || '云帆储蓄卡';
    void previewBooking(`${first}收到工资3.2万，${first}转5000到${second}；给爱车加油320元`);
  };

  async function executePlan() {
    if (!plan || plan.kind === 'query' || plan.kind === 'booking' || busy) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      if (planRevision !== dataRevision) throw new Error('账本已变化，请重新解析预览后再执行');
      const { next, message } = applyCopilotPlan(data, plan, today, overrideManual);
      await updateData(next, planRevision);
      // The transport verifies that the receipt is exactly base + 1. A later SSE read is not our receipt.
      setUndoPoint({ lastSnapshot: data, expectedUndoRevision: planRevision === undefined ? undefined : planRevision + 1 });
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
    if (!undoPoint || busy) return;
    const { lastSnapshot, expectedUndoRevision } = undoPoint;
    setBusy(true); setError(''); setSuccess('');
    try {
      const loaded = repository.getRevision();
      if (dataRevision !== expectedUndoRevision || (loaded !== undefined && loaded !== expectedUndoRevision)) {
        throw new Error('撤销冲突：账本已变化，为保护后续记录，无法还原旧快照');
      }
      await updateData(lastSnapshot, expectedUndoRevision);
      setUndoPoint(undefined);
      setPlan(null); setDrafts([]);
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
      if (!undo && planRevision !== dataRevision) throw new Error('账本已变化，请重新解析预览后再入账');
      await updateData(undo ? undoBatch(data, id) : commitDrafts(data, drafts, id, today), dataRevision);
      setUndoPoint(undefined);
      const message = undo ? '整批已撤销，关联还款同步撤回' : `${drafts.length} 笔已一次入账，可在下方整批撤销`;
      notify(message); setSuccess(message); setSelected(undo ? '' : id);
      setText(''); setDrafts([]); setPlan(null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '保存失败'); }
    finally { setBusy(false); }
  }

  function updateAi(patch: Partial<AiEngineConfig>) {
    const next = { ...aiConfig, ...patch };
    if (asking && aiConfig.provider === 'local' && patch.geminiApiKey?.trim()) next.provider = 'gemini';
    if ('geminiApiKey' in patch || 'geminiModel' in patch) {
      probeId.current++;
      setConnection(null);
    }
    setAiConfig(next);
    saveAiConfig(next);
  }

  async function checkConnection() {
    const id = ++probeId.current;
    setConnection('testing');
    const result = await testGeminiConnection(aiConfig);
    if (probeId.current === id) setConnection(result);
  }

  const preview = useMemo(() => {
    if (!plan || (plan.kind !== 'learn_rule' && plan.kind !== 'work_transfer')) return;
    const { matchedIds, changedIds, skippedManualCount, skippedWorkCount } = previewCopilotPlan(data, plan, today, overrideManual);
    const ids = new Set(changedIds.slice(0, 6));
    return { matched: matchedIds.length, changed: changedIds.length, skippedManualCount, skippedWorkCount,
      rows: data.transactions.filter(tx => ids.has(tx.id)) };
  }, [data, plan, today, overrideManual]);

  return <Modal wide title="私人财务总监与快速记账" onClose={close}>
    <div className="space-y-4">
      <div role="group" aria-label="对话模式" className="grid grid-cols-[1.4fr_1fr] gap-1 rounded-full bg-slate-100 p-1">
        {([['advisor', '问问财务总监（默认 · 只读）'], ['booking', '记一笔 / 教规则']] as const).map(([key, label]) => (
          <button key={key} type="button" aria-pressed={dialogMode === key} disabled={locked} onClick={() => switchMode(key)}
            className={cn('rounded-full px-2 py-2.5 text-xs font-bold transition-colors sm:text-sm',
              dialogMode === key ? 'bg-brand text-white shadow-sm' : 'text-slate-600 hover:bg-white')}>
            {label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900">
        <div className="flex items-center gap-2">
          <ShieldCheck className="shrink-0 text-emerald-700" size={16} />
          <span>
            当前引擎：<b>{provider === 'local' ? '纯本地零联网引擎' : provider === 'gemini' ? `Google Gemini (${aiConfig.geminiModel?.trim() || DEFAULT_GEMINI_MODEL})` : `本机 Ollama (${aiConfig.ollamaModel})`}</b>
            {' · '}{hidden ? '隐私遮蔽中，仅在本机处理' : provider === 'local' || aiConfig.allowDataBrief === false
              ? '仅在本机处理' : provider === 'gemini' && !aiConfig.geminiApiKey?.trim() ? '请先填写 API Key'
              : invalidOllama ? '地址无效，仅在本机处理' : !asking ? '仅解析脱敏指令，确认后才入账' : provider === 'gemini' ? '问答使用全盘脱敏画像' : '问答使用脱敏汇总'}
          </span>
        </div>
        <button type="button" aria-expanded={showConfig} onClick={() => setShowConfig(v => !v)} className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1 text-xs font-bold text-emerald-800 hover:bg-emerald-100">
          <Settings2 size={13} />AI 引擎设置
        </button>
      </div>

      {showConfig && (
        <fieldset disabled={locked} className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-slate-700">{asking ? '财务问答' : '记账 / 教规则'}引擎：</span>
            {([['local', '纯本地引擎（推荐·零联网）'], ['gemini', 'Google 免费 Gemini API（BYOK）'], ['ollama', '本机 Ollama 大模型']] as const).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={provider === key}
                onClick={() => updateAi(asking ? { provider: key } : { bookingProvider: key })}
                className={cn('rounded-lg px-2.5 py-1.5 font-bold', provider === key ? 'bg-navy text-white' : 'border border-slate-200 bg-white text-slate-600')}>
                {label}
              </button>
            ))}
          </div>
          {(provider === 'gemini' || (asking && provider === 'local')) && <>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Gemini API Key（仅存本机浏览器）">
                <input className={inputClass} type="password" autoComplete="off" placeholder={asking ? '粘贴后启用 Gemini 问答' : '填写 Gemini API Key'} value={aiConfig.geminiApiKey ?? ''} onChange={e => updateAi({ geminiApiKey: e.target.value })} />
              </Field>
              <Field label="模型名称">
                <input className={inputClass} placeholder={DEFAULT_GEMINI_MODEL} value={aiConfig.geminiModel ?? DEFAULT_GEMINI_MODEL} onChange={e => updateAi({ geminiModel: e.target.value })} />
              </Field>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" disabled={hidden || provider !== 'gemini' || connection === 'testing'}
                onClick={() => void checkConnection()}>测试连接</Button>
              <span role="status" aria-live="polite">
                {!connection ? <Badge>未测试</Badge> : connection === 'testing' ? <Badge tone="blue">测试中…</Badge>
                  : connection.ok ? <Badge tone="green">● 已连接（{connection.latencyMs}ms）</Badge>
                    : <Badge tone="red">连接失败：{connection.message}</Badge>}
              </span>
              <span className="text-slate-500">仅探测 Gemini，不发送财务数据。</span>
            </div>
          </>}
          {provider === 'ollama' && (
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="本机 Ollama 地址" hint="仅支持 127.0.0.1、localhost 或 [::1]，超时 30 秒">
                <input className={inputClass} value={aiConfig.ollamaUrl ?? 'http://127.0.0.1:11434'} onChange={e => updateAi({ ollamaUrl: e.target.value })} />
              </Field>
              <Field label="本地模型名">
                <input className={inputClass} value={aiConfig.ollamaModel ?? 'qwen2.5:7b'} onChange={e => updateAi({ ollamaModel: e.target.value })} />
              </Field>
            </div>
          )}
          <label className="flex cursor-pointer items-start gap-2 font-semibold leading-5 text-ink">
            <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-brand" checked={aiConfig.allowDataBrief !== false}
              onChange={event => updateAi({ allowDataBrief: event.target.checked })} />
            允许向选定引擎发送脱敏财务汇总或脱敏指令（不含卡号尾号与原始商户）
          </label>
          <p className="leading-5 text-slate-600">问答发送脱敏问题和最近最多 6 轮同引擎对话。Gemini 接收资产、收支、全部在用卡、异常费用及单位账本等全盘画像，Ollama 接收相关汇总。卡片与单位使用代号。Gemini 失败后可重试或选择本地精确核算。</p>
          <p className="leading-5 text-slate-600">记账与教规则默认仅用本地解析。切换到对应模式可单独选择引擎，模型只接收脱敏指令、分类和账本代号。关闭分享或开启隐私遮蔽后，问答和指令都仅在本机处理。</p>
        </fieldset>
      )}

      {asking ? <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {quickQuestions.map(({ question, icon: Icon }) => <button key={question} type="button" disabled={locked}
            onClick={() => void ask(question)}
            className="flex items-center gap-2 rounded-xl border border-blue-100 bg-blue-50/50 px-2.5 py-3 text-left text-xs font-bold leading-5 text-brand hover:bg-blue-100 disabled:opacity-50">
            <Icon className="shrink-0" size={16} />{question}
          </button>)}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button variant="ghost" disabled={locked} onClick={() => void ask('今年花在孩子和爱车上分别多少钱？')}><Bot size={14} />示例：查孩子与爱车</Button>
          {accountShortcut && <Button variant="ghost" disabled={locked} onClick={exampleBooking}>切换到记一笔并填入示例</Button>}
        </div>
      </div> : <div className="flex flex-wrap gap-1.5">
        <Button variant="ghost" disabled={locked} onClick={() => void previewBooking('所有亲密付的，都算在老婆头上')}><Sparkles size={14} />示例：亲密付算老婆</Button>
        <Button variant="ghost" disabled={locked} onClick={exampleBooking}>填入示例</Button>
      </div>}

      {asking && (turns.length > 0 || pendingQuestion) && <div className="space-y-2">
        <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
          <span>本次对话</span>
          <button type="button" onClick={clearConversation} disabled={parsing && !pendingQuestion}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 hover:bg-slate-100 hover:text-ink disabled:opacity-50">
            <Trash2 size={13} />清空对话
          </button>
        </div>
        <Conversation turns={turns} pending={pendingQuestion} close={close}
          retry={index => void ask(turns[index].question, index)} onFallback={showLocalAnswer} />
      </div>}

      {!asking && !data.bankAccounts?.length && <Link to="/accounts" onClick={close} className="block text-sm font-bold text-brand">先添加银行账户，才能登记收入和转账 →</Link>}
      <div className="space-y-2">
        <textarea ref={composer}
          className={cn(inputClass, 'min-h-20 resize-y', hidden && '[-webkit-text-security:disc]')}
          aria-label="口语内容" rows={3} readOnly={locked}
          placeholder={asking ? (turns.length ? '继续追问财务总监…' : '把 11 张卡精简到 5 张，优先销哪些？\n香港消费 3000 港币刷哪张卡划算？')
            : '今天打车花了 35 元，也可以用分号分隔多笔\n所有亲密付算在老婆头上\n把办公用品采购划入外单位垫付账本'}
          value={text}
          onChange={e => { setText(e.target.value); setDrafts([]); setPlan(null); setSuccess(''); setError(''); }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
              if (!event.repeat) void submit();
            }
          }}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-slate-500">Enter 发送 · Shift + Enter 换行 · {asking ? '只读问答，不会修改账本' : '操作确认后才生效'}</span>
          <Button onClick={() => void submit()} disabled={!text.trim() || locked}>
            {asking ? <Send size={16} /> : <WandSparkles size={16} />}
            {pendingQuestion ? '核算中…' : parsing ? '解析中…' : asking ? '发送提问' : '解析预览'}
          </Button>
        </div>
      </div>

      {/* Rule Learning or Work Transfer Preview Card */}
      {!asking && preview && plan && (plan.kind === 'learn_rule' || plan.kind === 'work_transfer') && (
        <section className="space-y-3 rounded-2xl border border-blue-200 bg-blue-50/70 p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-extrabold text-[#152334]">
              <Sparkles size={16} className="text-[#2157A5]" />
              <span>{plan.kind === 'learn_rule' ? '智能规则学习与批量归类预览' : '单位专项划转预览'}</span>
            </div>
            <Badge tone="blue">{plan.source === 'local' ? '本地引擎' : plan.source.toUpperCase()}</Badge>
          </div>
          <p className="text-sm font-semibold text-[#152334]">{privateText(plan.summary)}</p>
          <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
            <input type="checkbox" checked={overrideManual} disabled={locked} onChange={e => setOverrideManual(e.target.checked)} />
            覆盖人工确认（含已划入单位垫付的记录）
          </label>
          <p aria-live="polite" className="text-sm text-slate-700">匹配 {preview.matched} 笔 · 跳过人工确认 {preview.skippedManualCount} 笔 · 跳过单位垫付 {preview.skippedWorkCount} 笔 · 实际修改 {preview.changed} 笔</p>
          {preview.rows.length > 0 && (
            <div className="rounded-xl border border-blue-100 bg-white p-3">
              <div className="mb-1.5 text-xs font-bold text-slate-500">将更新的历史流水（展示前 {preview.rows.length} 笔）：</div>
              <ul className="divide-y divide-slate-100 text-xs">
                {preview.rows.map(tx => (
                  <li key={tx.id} className="flex items-center justify-between py-1.5">
                    <span className="font-semibold text-slate-700">{tx.transactionDate} · {privateText(tx.merchant)}</span>
                    <span className="font-bold tabular-nums text-slate-900">{formatCents(tx.amountCents)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Button
            className="w-full"
            disabled={busy || (plan.kind === 'work_transfer' && !preview.changed)}
            onClick={() => void executePlan()}
          >
            <CheckCircle2 size={16} />确认执行（支持下方一键撤销）
          </Button>
        </section>
      )}

      {/* Spoken Booking Drafts */}
      {!asking && drafts.map((row, i) => <DraftCard key={`${revision}:${i}`} row={row} index={i} errors={problems[i]}
        patch={change => setDrafts(old => old.map((item, index) => index === i ? { ...item, ...change } : item))} />)}
      {!asking && drafts.length > 0 && <Button className="w-full" disabled={busy || problems.some(row => row.length)} onClick={() => void saveBooking(false)}>确认整批入账 · {drafts.length} 笔</Button>}

      {success && <p role="status" className="text-sm font-bold text-emerald-700">{privateText(success)}</p>}
      {error && <p role="alert" className="text-sm font-bold text-red-700">{privateText(error)}</p>}

      {!asking && undoPoint && (
        <div className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs">
          <span className="font-semibold text-amber-900">账本没有后续修改时，可撤销上次智能对话操作</span>
          <Button variant="danger" disabled={locked} onClick={() => void undoLastCopilot()}><Undo2 size={14} />撤销上次对话操作</Button>
        </div>
      )}

      {!asking && batches.length > 0 && <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <select aria-label="口语记账批次" className={cn(inputClass, 'min-w-0 flex-1')} value={batch} onChange={e => setSelected(e.target.value)}>
          {batches.map(id => <option key={id} value={id}>{id.startsWith('quick-') ? new Date(Number(id.split('-')[1])).toLocaleString('zh-CN') : '记账批次'} · {id.slice(-6)}</option>)}</select>
        <Button variant="danger" disabled={locked || !!drafts.length} onClick={() => void saveBooking(true)}><Undo2 size={16} />整批撤销</Button>
      </div>}
    </div>
  </Modal>;
}

export function QuickBooking({ toolbar = false }: { toolbar?: boolean }) {
  const { mode } = useLedger();
  const [open, setOpen] = useState(false);
  // Remount before reading or writing a different ledger's session, including while a reply is pending.
  const storageKey = `spendlens.advisor.history.${mode}`;
  const dialog = open && <QuickDialog key={storageKey} storageKey={storageKey} accountShortcut={!toolbar} close={() => setOpen(false)} />;
  if (toolbar) return <><button className="wealth-tool" aria-label="快速记账" title="私人财务总监与快速记账" onClick={() => setOpen(true)}>
    <AudioLines size={18} /><span>财务总监 · 记账</span></button>
    {open && createPortal(dialog, document.body)}</>;
  return <><Button onClick={() => setOpen(true)}><AudioLines size={18} />口语记账</Button>
    {dialog}</>;
}
