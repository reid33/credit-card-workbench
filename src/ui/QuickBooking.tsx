import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  ArrowRight, AudioLines, Bot, CalendarClock, ChartPie, CheckCircle2, CreditCard, Loader2, ReceiptText,
  Send, Settings2, ShieldCheck, Sparkles, Trash2, Undo2, WandSparkles,
} from 'lucide-react';
import {
  applyCopilotPlan,
  askFinancialAdvisor,
  BENEFICIARY_LABELS,
  bookingBatches,
  calculateStatementRemaining,
  CAR_CATEGORIES,
  commitDrafts,
  draftErrors,
  expenseDecision,
  INCOME_TYPES,
  isAdvisorQuestion,
  NATURE_LABELS,
  parseCopilotCommand,
  parseSpokenAmount,
  physicalSubjects,
  readAiConfig,
  saveAiConfig,
  TRANSFER_KINDS,
  undoBatch,
  type AdvisorReply,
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
];
const sourceLabels = { gemini: 'Gemini 智能顾问', ollama: '本地 Ollama', local: '本地精确核算' };
type ChatTurn = AdvisorReply & { question: string };

function Conversation({ turns, pending, close }: { turns: ChatTurn[]; pending: string; close: () => void }) {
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

  return <div ref={log} role="log" aria-label="财务顾问对话记录" aria-live="polite"
    className="relative max-h-[42vh] space-y-5 overflow-y-auto overscroll-contain pr-1">
    {turns.map((turn, index) => <div key={index} className="space-y-2">
      {userMessage(turn.question)}
      <section className="space-y-3 rounded-2xl rounded-tl-sm border border-slate-200 bg-slate-50 p-3.5">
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
      </section>
    </div>)}
    {pending && <div className="space-y-2">
      {userMessage(pending)}
      <p className="flex items-center gap-2 text-sm font-semibold text-brand"><Loader2 className="animate-spin" size={16} />正在核对账本…</p>
    </div>}
  </div>;
}

function QuickDialog({ close }: { close: () => void }) {
  const { data, repository, updateData, notify } = useLedger();
  const { hidden, formatCents, text: privateText } = usePrivacy();
  const composer = useRef<HTMLTextAreaElement>(null);
  const conversationId = useRef(0);
  const [text, setText] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [pendingQuestion, setPendingQuestion] = useState('');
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
  const today = repository.today;
  const locked = parsing || busy;
  const asking = isAdvisorQuestion(text);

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

  async function preview(input: string) {
    const question = input.trim();
    if (!question || locked) return;
    const session = conversationId.current;
    const query = isAdvisorQuestion(question);
    setText(query ? '' : input);
    setParsing(true);
    setPlan(null);
    setDrafts([]);
    setError('');
    setSuccess('');
    try {
      const nextPlan = query ? null : await parseCopilotCommand(input, data, today, hidden ? { provider: 'local' } : aiConfig);
      if (!nextPlan || nextPlan.kind === 'query') {
        setPendingQuestion(question);
        setText('');
        const reply = await askFinancialAdvisor({ question, history: turns, data, today, config: aiConfig, privacyHidden: hidden });
        if (session === conversationId.current) setTurns(previous => [...previous, { question, ...reply }]);
        return;
      }
      setPlan(nextPlan);
      setRevision(v => v + 1);
      setDrafts(nextPlan.kind === 'booking' ? nextPlan.drafts : []);
    } catch (reason) {
      if (session !== conversationId.current) return;
      setText(input);
      setError(reason instanceof Error ? reason.message : '解析失败');
    } finally {
      if (session === conversationId.current) {
        setPendingQuestion('');
        setParsing(false);
      }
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
      const { next, message } = applyCopilotPlan(data, plan, today);
      await updateData(next);
      setLastSnapshot(data);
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
      await updateData(undo ? undoBatch(data, id) : commitDrafts(data, drafts, id));
      setLastSnapshot(null);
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

  return <Modal wide title="AI 财务智能客服 & 快速记账" onClose={close}>
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900">
        <div className="flex items-center gap-2">
          <ShieldCheck className="shrink-0 text-emerald-700" size={16} />
          <span>
            当前引擎：<b>{aiConfig.provider === 'local' ? '纯本地零联网引擎' : aiConfig.provider === 'gemini' ? `Google Gemini (${aiConfig.geminiModel})` : `本机 Ollama (${aiConfig.ollamaModel})`}</b>
            {' · '}{hidden ? '隐私遮蔽中，仅在本机处理' : aiConfig.provider === 'local' || aiConfig.allowDataBrief === false
              ? '问答仅在本机核算' : aiConfig.provider === 'gemini' && !aiConfig.geminiApiKey?.trim() ? '未填 Key，使用本地核算' : '问答使用脱敏汇总'}
          </span>
        </div>
        <button type="button" aria-expanded={showConfig} onClick={() => setShowConfig(v => !v)} className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1 text-xs font-bold text-emerald-800 hover:bg-emerald-100">
          <Settings2 size={13} />AI 引擎设置
        </button>
      </div>

      {showConfig && (
        <fieldset disabled={locked} className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-xs">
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
          <label className="flex cursor-pointer items-start gap-2 font-semibold leading-5 text-ink">
            <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-brand" checked={aiConfig.allowDataBrief !== false}
              onChange={event => updateAi({ allowDataBrief: event.target.checked })} />
            允许向 Gemini / Ollama 发送脱敏财务汇总（不含卡号尾号与原始商户，用于智能客服深度问答）
          </label>
          <p className="leading-5 text-slate-600">顾问仅接收当前问题、最近最多 6 轮同引擎问答和相关汇总金额。卡片使用临时代号，汇总不含备注或逐笔流水。关闭分享、隐私遮蔽或模型不可用时，问答由本地核算。</p>
          <p className="leading-5 text-slate-600">记账与归类指令单独解析，所选模型会收到指令原文、分类和单位账本选项。隐私遮蔽时指令也仅在本机处理。</p>
        </fieldset>
      )}

      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {quickQuestions.map(({ question, icon: Icon }) => <button key={question} type="button" disabled={locked}
            onClick={() => void preview(question)}
            className="flex items-center gap-2 rounded-xl border border-blue-100 bg-blue-50/50 px-2.5 py-3 text-left text-xs font-bold leading-5 text-brand hover:bg-blue-100 disabled:opacity-50">
            <Icon className="shrink-0" size={16} />{question}
          </button>)}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button variant="ghost" disabled={locked} onClick={exampleRule}><Sparkles size={14} />示例：亲密付算老婆</Button>
          <Button variant="ghost" disabled={locked} onClick={exampleQuery}><Bot size={14} />示例：查孩子与爱车</Button>
          <Button variant="ghost" disabled={locked} onClick={exampleBooking}>填入示例</Button>
        </div>
      </div>

      {(turns.length > 0 || pendingQuestion) && <div className="space-y-2">
        <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
          <span>本次对话</span>
          <button type="button" onClick={clearConversation} disabled={parsing && !pendingQuestion}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 hover:bg-slate-100 hover:text-ink disabled:opacity-50">
            <Trash2 size={13} />清空对话
          </button>
        </div>
        <Conversation turns={turns} pending={pendingQuestion} close={close} />
      </div>}

      {!data.bankAccounts?.length && <Link to="/accounts" onClick={close} className="block text-sm font-bold text-brand">先添加银行账户，才能登记收入和转账 →</Link>}
      <div className="space-y-2">
        <textarea ref={composer}
          className={cn(inputClass, 'min-h-20 resize-y', hidden && '[-webkit-text-security:disc]')}
          aria-label="口语内容" rows={3} readOnly={locked}
          placeholder={turns.length ? '继续追问，或输入一条新的记账指令…' : '问账本：今年花在孩子和爱车上分别多少钱？\n记一笔：今天打车花了 35 元，也可以用分号分隔多笔\n划单位：把办公用品采购划入外单位垫付账本'}
          value={text}
          onChange={e => { setText(e.target.value); setDrafts([]); setPlan(null); setSuccess(''); setError(''); }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
              if (!event.repeat) void preview(text);
            }
          }}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-slate-500">Enter 发送 · Shift + Enter 换行 · 操作确认后才生效</span>
          <Button onClick={() => void preview(text)} disabled={!text.trim() || locked}>
            {asking || pendingQuestion ? <Send size={16} /> : <WandSparkles size={16} />}
            {pendingQuestion ? '核算中…' : parsing ? '解析中…' : asking ? '发送提问' : '解析预览'}
          </Button>
        </div>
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
          <p className="text-sm font-semibold text-[#152334]">{privateText(plan.summary)}</p>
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

      {/* Spoken Booking Drafts */}
      {drafts.map((row, i) => <DraftCard key={`${revision}:${i}`} row={row} index={i} errors={problems[i]}
        patch={change => setDrafts(old => old.map((item, index) => index === i ? { ...item, ...change } : item))} />)}
      {drafts.length > 0 && <Button className="w-full" disabled={busy || problems.some(row => row.length)} onClick={() => void saveBooking(false)}>确认整批入账 · {drafts.length} 笔</Button>}

      {success && <p role="status" className="text-sm font-bold text-emerald-700">{privateText(success)}</p>}
      {error && <p role="alert" className="text-sm font-bold text-red-700">{privateText(error)}</p>}

      {lastSnapshot && (
        <div className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs">
          <span className="font-semibold text-amber-900">刚刚执行了一条智能对话修改，可随时一键还原</span>
          <Button variant="danger" disabled={locked} onClick={() => void undoLastCopilot()}><Undo2 size={14} />撤销上次对话操作</Button>
        </div>
      )}

      {batches.length > 0 && <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <select aria-label="口语记账批次" className={cn(inputClass, 'min-w-0 flex-1')} value={batch} onChange={e => setSelected(e.target.value)}>
          {batches.map(id => <option key={id} value={id}>{id.startsWith('quick-') ? new Date(Number(id.split('-')[1])).toLocaleString('zh-CN') : '记账批次'} · {id.slice(-6)}</option>)}</select>
        <Button variant="danger" disabled={locked || !!drafts.length} onClick={() => void saveBooking(true)}><Undo2 size={16} />整批撤销</Button>
      </div>}
    </div>
  </Modal>;
}

export function QuickBooking({ toolbar = false }: { toolbar?: boolean }) {
  const [open, setOpen] = useState(false);
  if (toolbar) return <><button className="wealth-tool" aria-label="快速记账" title="AI 财务智能客服与快速记账" onClick={() => setOpen(true)}>
    <AudioLines size={18} /><span>AI 客服 · 记账</span></button>
    {open && createPortal(<QuickDialog close={() => setOpen(false)} />, document.body)}</>;
  return <><Button onClick={() => setOpen(true)}><AudioLines size={18} />口语记账</Button>
    {open && <QuickDialog close={() => setOpen(false)} />}</>;
}
