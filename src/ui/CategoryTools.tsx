import { useState } from 'react';
import { BookOpen, Check, ChevronRight, Plus, Sparkles, Tags, Trash2 } from 'lucide-react';
import {
  appendTransactions, autoClassifyAllExpenses, BENEFICIARY_LABELS, canBackfill, CATEGORIES, categoryRules, classifyExpense, confirmCategory, deleteCategoryRule,
  CAR_CATEGORIES, NATURE_LABELS, physicalSubjects, recurringMerchants, spendingAccounts, spendingProfile,
  matchCategoryRule, needsCategory, parseMoneyToCents, reviewStatusForImport, saveCategoryRule,
  type Category, type CategoryRule, type LedgerData, type SpendingProfile, type Transaction,
} from '../domain';
import { Badge, Button, cn, Field, inputClass, Modal, StatusBadge } from './components';
import { useLedger } from './context';
import { usePrivacy } from './privacy';

const newRule = () => ({ id: crypto.randomUUID(), createdAt: new Date().toISOString() });
const matchLabels = { exact: '完整商户名', keyword: '自定义关键词' };

function useSave() {
  const { updateData, notify } = useLedger();
  const [busy, setBusy] = useState(false);
  async function save(build: () => LedgerData, message: string, done?: () => void) {
    if (busy) return;
    setBusy(true);
    try {
      await updateData(build());
      notify(message);
      done?.();
    } catch (error) {
      notify(error instanceof Error ? error.message : '保存失败，请重试', 'error');
    } finally {
      setBusy(false);
    }
  }
  return { busy, save };
}

function Backfill({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  return <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
    <input className="h-4 w-4 accent-brand" type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
    同步回溯同类流水（保留手工指认）
  </label>;
}

function ProfileFields({ value, onChange, optional = false }: {
  value: SpendingProfile; onChange: (next: SpendingProfile) => void; optional?: boolean;
}) {
  const { data } = useLedger();
  return <div className="grid grid-cols-2 gap-3">
    <Field label="消费性质"><select className={inputClass} value={value.spendingNature ?? ''}
      onChange={e => onChange({ ...value, spendingNature: e.target.value as SpendingProfile['spendingNature'] || undefined })}>
      {optional && <option value="">自动判断</option>}
      {Object.entries(NATURE_LABELS).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select></Field>
    <Field label="人物归属"><select className={inputClass} value={value.beneficiary ?? ''}
      onChange={e => onChange({ ...value, beneficiary: e.target.value as SpendingProfile['beneficiary'] || undefined })}>
      {optional && <option value="">自动判断</option>}
      {Object.entries(BENEFICIARY_LABELS).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select></Field>
    <Field label="实物主体"><select className={inputClass} value={value.subjectId ?? ''}
      onChange={e => onChange({ ...value, subjectId: e.target.value, carCategory: e.target.value === 'car' ? 'energy' : undefined })}>
      <option value="">{optional ? '不指定' : '无实物主体'}</option>
      {physicalSubjects(data).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></Field>
    {value.subjectId === 'car' && <Field label="养车细分"><select className={inputClass} value={value.carCategory ?? 'other'}
      onChange={e => onChange({ ...value, carCategory: e.target.value as SpendingProfile['carCategory'] })}>
      {Object.entries(CAR_CATEGORIES).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select></Field>}
  </div>;
}

function IdentifyExpense({ row, onSaved }: { row: Transaction; onSaved: () => void }) {
  const { formatCents } = usePrivacy();
  const { data } = useLedger();
  const { busy, save } = useSave();
  const [category, setCategory] = useState(row.category);
  const [profile, setProfile] = useState<SpendingProfile>(() => spendingProfile(row, recurringMerchants(data.transactions)));
  const [match, setMatch] = useState<'once' | CategoryRule['matchType']>('exact');
  const [keyword, setKeyword] = useState('');
  const [backfill, setBackfill] = useState(false);
  const pattern = match === 'exact' ? row.merchant : keyword.trim();
  const rules = categoryRules(data);
  const candidate: CategoryRule = { id: 'preview', category, ...profile, pattern, matchType: match === 'exact' ? 'exact' : 'keyword', createdAt: '', hitCount: 0 };
  const invalid = match === 'keyword' && !matchCategoryRule(row.merchant, [candidate]);
  const previewRules = [candidate, ...rules];
  const matches = data.transactions.filter(item => item.id !== row.id && canBackfill(item, candidate, previewRules)).length;
  const submit = () => save(() => confirmCategory(data, row.id, category,
    match === 'once' ? undefined : { ...newRule(), matchType: match, pattern }, backfill, profile),
  `已指认为${category}${match !== 'once' && backfill ? `，同步归类 ${matches} 笔` : ''}`, onSaved);

  return <div className="min-w-0 space-y-4">
    <div className="rounded-xl bg-indigo-50 p-4">
      <div className="flex flex-wrap justify-between gap-2 font-extrabold"><span className="break-all">{row.merchant}</span><span className="text-brand">{formatCents(row.amountCents)}</span></div>
      <p className="mt-2 text-xs text-slate-600">{row.transactionDate} · {spendingAccounts(data).find(card => card.id === row.cardId)?.cardName} · 分类不改变核实状态</p>
    </div>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="指认消费分类">
      {CATEGORIES.map(name => <button key={name} aria-pressed={category === name} onClick={() => setCategory(name)}
        className={cn('rounded-xl border px-2 py-2.5 text-sm font-bold transition', category === name ? 'border-brand bg-brand text-white' : 'border-slate-200 text-slate-600 hover:border-brand')}>{name}</button>)}
    </div>
    <ProfileFields value={profile} onChange={setProfile} />
    <div className="flex flex-wrap gap-3 text-sm font-semibold" role="group" aria-label="学习方式">
      {(['once', 'exact', 'keyword'] as const).map(key => <label key={key} className="flex cursor-pointer items-center gap-1.5">
        <input type="radio" name="learning" checked={match === key} className="accent-brand" onChange={() => setMatch(key)} />
        {key === 'once' ? '仅本笔' : `按${matchLabels[key]}学习`}
      </label>)}
    </div>
    {match === 'keyword' && <Field label="自定义关键词" hint={invalid ? '请输入当前商户名中的一段文字。' : '精确匹配优先，其次采用最长匹配关键词。'}>
      <input value={keyword} className={inputClass} onChange={e => setKeyword(e.target.value)} placeholder="例如：星澜汇" />
    </Field>}
    {match !== 'once' && <div className="space-y-1 rounded-xl bg-slate-50 p-3">
      <Backfill checked={backfill} onChange={setBackfill} />
      <p className="pl-6 text-xs text-slate-500">将同步分类、性质、人物与实物主体，另匹配 {matches} 笔消费。</p>
    </div>}
    <Button disabled={busy || invalid} className="w-full" onClick={() => void submit()}><Check size={16} />{match === 'once' ? '确认本笔分类' : '确认分类并学习'}</Button>
  </div>;
}

export function CategoryDialog({ onClose, target }: { onClose: () => void; target?: Transaction }) {
  const { formatCents } = usePrivacy();
  const { data } = useLedger();
  const [id, setId] = useState('');
  const rows = data.transactions.filter(needsCategory).sort((a, b) => b.transactionDate.localeCompare(a.transactionDate));
  const row = target ?? rows.find(item => item.id === id) ?? rows[0];
  return <Modal title={target ? '指认消费分类' : `模糊消费待归类（${rows.length} 笔）`} onClose={onClose} wide={!target}>
    {row ? <div className={cn('grid grid-cols-1 gap-4', !target && 'md:grid-cols-[190px_1fr]')}>
      {!target && <div className="flex gap-1 overflow-auto md:max-h-[430px] md:flex-col">
        {rows.map(item => <button key={item.id} onClick={() => setId(item.id)} aria-pressed={row.id === item.id}
          className={cn('w-44 shrink-0 rounded-lg p-2.5 text-left text-xs hover:bg-indigo-50', row.id === item.id ? 'bg-indigo-50 text-brand' : 'text-slate-600')}>
          <b className="block truncate">{item.merchant}</b><span>{item.transactionDate} · {formatCents(item.amountCents)}</span>
        </button>)}
      </div>}
      <IdentifyExpense key={row.id} row={row} onSaved={target ? onClose : () => setId('')} />
    </div> : <div className="space-y-4 text-center"><p className="py-4 font-bold text-emerald-700">已全部归类</p><Button onClick={onClose}>完成</Button></div>}
  </Modal>;
}

export function CategoryInbox() {
  const { data } = useLedger();
  const [open, setOpen] = useState(false);
  const count = data.transactions.filter(needsCategory).length;
  return <>
    <button onClick={() => setOpen(true)} className={cn('inline-flex items-center gap-1 rounded-xl px-3 py-2.5 text-sm font-bold transition', count ? 'bg-amber-50 text-amber-800 hover:bg-amber-100' : 'bg-emerald-50 text-emerald-700')}>
      <Tags size={16} />模糊消费待归类（{count} 笔）<ChevronRight size={15} />
    </button>
    {open && <CategoryDialog onClose={() => setOpen(false)} />}
  </>;
}

function RuleLibrary({ onClose }: { onClose: () => void }) {
  const { data } = useLedger();
  const { save, busy } = useSave();
  const [matchType, setMatchType] = useState<CategoryRule['matchType']>('exact');
  const [pattern, setPattern] = useState('');
  const [category, setCategory] = useState<Category>('餐饮');
  const [profile, setProfile] = useState<SpendingProfile>({});
  const [backfill, setBackfill] = useState(false);
  const rules = categoryRules(data);
  return <Modal title="分类学习规则库" onClose={onClose} wide>
    <p className="mb-4 text-xs leading-5 text-slate-500">商户全名优先于关键词。相同规则再次保存会更新目标分类。命中次数仅统计自动归类，删除规则保留历史分类。</p>
    <div className="grid gap-3 sm:grid-cols-[1fr_1.6fr_1fr]">
      <Field label="匹配类型"><select className={inputClass} value={matchType} onChange={e => setMatchType(e.target.value as CategoryRule['matchType'])}><option value="exact">精确匹配</option><option value="keyword">关键词</option></select></Field>
      <Field label={matchLabels[matchType]}><input className={inputClass} value={pattern} onChange={e => setPattern(e.target.value)} /></Field>
      <Field label="目标分类"><select className={inputClass} value={category} onChange={e => setCategory(e.target.value as Category)}>{CATEGORIES.map(name => <option key={name}>{name}</option>)}</select></Field>
    </div>
    <div className="mt-3"><ProfileFields optional value={profile} onChange={setProfile} /></div>
    <div className="my-4 flex flex-wrap items-center justify-between gap-3"><Backfill checked={backfill} onChange={setBackfill} />
      <Button disabled={!pattern.trim() || busy} onClick={() => void save(() => saveCategoryRule(data, { ...newRule(), matchType, category, pattern, ...profile }, backfill), '规则已保存', () => setPattern(''))}><Plus size={16} />新增规则</Button>
    </div>
    <div className="divide-y divide-slate-100 border-t border-slate-200">
      {rules.length === 0 && <p className="py-6 text-center text-sm text-slate-500">还没有学习规则</p>}
      {rules.map(rule => <div key={rule.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
        <Badge tone={rule.matchType === 'exact' ? 'blue' : 'purple'}>{rule.matchType === 'exact' ? '精确' : '关键词'}</Badge>
        <b className="min-w-24 flex-1 break-all">{rule.pattern}</b><span>{rule.category}</span>
        {rule.spendingNature && <Badge>{NATURE_LABELS[rule.spendingNature]}</Badge>}
        {rule.beneficiary && <Badge tone="green">{BENEFICIARY_LABELS[rule.beneficiary]}</Badge>}
        {rule.subjectId && <Badge tone="purple">{physicalSubjects(data).find(item => item.id === rule.subjectId)?.name} {rule.carCategory && CAR_CATEGORIES[rule.carCategory]}</Badge>}
        <span className="text-xs text-slate-500">命中 {rule.hitCount} 次</span>
        <Button variant="danger" disabled={busy} aria-label={`删除规则 ${rule.pattern}`} onClick={() => void save(() => deleteCategoryRule(data, rule.id), '规则已删除')}><Trash2 size={15} />删除</Button>
      </div>)}
    </div>
  </Modal>;
}

export function ManualExpense({ onClose, initial }: { onClose: () => void; initial?: {
  cardId: string; date: string; amountCents: number; scene: string; category: Category; note: string;
} }) {
  const { data } = useLedger();
  const { save, busy } = useSave();
  const cards = spendingAccounts(data).filter(card => card.status === 'active');
  const { text } = usePrivacy();
  const [cardId, setCard] = useState(initial?.cardId ?? cards[0]?.id ?? '');
  const [date, setDate] = useState(initial?.date ?? new Date().toISOString().slice(0, 10));
  const [period, setPeriod] = useState('');
  const [merchant, setMerchant] = useState(initial?.scene ?? '');
  const [amount, setAmount] = useState(initial ? String(initial.amountCents / 100) : '');
  const [category, setCategory] = useState<Category | ''>(initial?.category ?? '');
  const [profile, setProfile] = useState<SpendingProfile>({});
  const decision = classifyExpense(merchant, categoryRules(data));
  const spendingNature = profile.spendingNature ?? decision.spendingNature;
  const beneficiary = profile.beneficiary ?? decision.beneficiary;
  const subjectId = profile.subjectId ?? decision.subjectId;
  const carCategory = profile.subjectId === undefined ? decision.carCategory : profile.carCategory;
  let cents = 0;
  try { cents = parseMoneyToCents(amount); } catch { /* Incomplete amount while editing. */ }
  const reviewStatus = reviewStatusForImport({ type: 'expense', amountCents: cents }, data.settings);
  const billingDay = data.cards.find(card => card.id === cardId)?.billingDay;
  const nextPeriod = initial && billingDay && Number(date.slice(8)) > billingDay;
  const statementPeriod = period || (nextPeriod ? new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 1)).toISOString().slice(0, 7) : date.slice(0, 7));
  const submit = () => save(() => appendTransactions(data, [{
    id: crypto.randomUUID(), cardId, type: 'expense', merchant: merchant.trim(), amountCents: cents, note: initial?.note,
    transactionDate: date, statementPeriod, category: category || decision.category, spendingNature, beneficiary, subjectId: subjectId || undefined, carCategory,
    categoryConfidence: category ? 'confirmed' : decision.categoryConfidence, sourceStatus: 'imported', reviewStatus,
  }]), '消费已添加', onClose);
  return <Modal title="手工新增消费" onClose={onClose}>
    {initial && <p className="mb-3 text-xs text-slate-500">{text(initial.note)} · 按折合人民币记账，预计回赠不计入实际收益。</p>}
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="商户名称"><input className={inputClass} value={merchant} onChange={e => setMerchant(e.target.value)} /></Field>
      <Field label="金额（元）"><input className={inputClass} value={amount} type="number" step="0.01" min="0.01" onChange={e => setAmount(e.target.value)} /></Field>
      <Field label="交易日期"><input type="date" className={inputClass} value={date} onChange={e => setDate(e.target.value)} /></Field>
      <Field label="账单周期"><input type="month" className={inputClass} value={statementPeriod} onChange={e => setPeriod(e.target.value)} /></Field>
      <Field label="消费账户"><select className={inputClass} value={cardId} onChange={e => setCard(e.target.value)}>{cards.map(card => <option key={card.id} value={card.id}>{card.cardName} · {card.last4}</option>)}</select></Field>
      <Field label="消费分类"><select className={inputClass} value={category} onChange={e => setCategory(e.target.value as Category | '')}><option value="">自动识别 · {decision.category}</option>{CATEGORIES.map(name => <option key={name}>{name}</option>)}</select></Field>
    </div>
    <div className="mt-4"><ProfileFields optional value={profile} onChange={setProfile} /></div>
    <div className="my-4 flex flex-wrap items-center gap-2 text-xs font-bold text-slate-600">
      {!cards.length && '请先新增银行账户或信用卡。'}
      {merchant.trim() && <Badge tone="blue">{category ? '手工指定' : decision.categoryConfidence === 'learned' ? '已按学习规则归类' : decision.categoryConfidence === 'uncertain' ? '模糊消费待归类' : '自动识别'} · {category || decision.category}</Badge>}
      {spendingNature && <Badge>{NATURE_LABELS[spendingNature]}</Badge>}
      {beneficiary && <Badge tone="green">{BENEFICIARY_LABELS[beneficiary]}</Badge>}
      {subjectId && <Badge tone="purple">{physicalSubjects(data).find(item => item.id === subjectId)?.name} {carCategory && CAR_CATEGORIES[carCategory]}</Badge>}
      {cents > 0 && <StatusBadge status={reviewStatus} />}
    </div>
    <Button className="w-full" disabled={busy || !cardId || !date || !statementPeriod || !merchant.trim() || !Number.isSafeInteger(cents) || cents <= 0} onClick={() => void submit()}>保存消费</Button>
  </Modal>;
}

export function LedgerTools({ rulesOnly = false }: { rulesOnly?: boolean }) {
  const { data, notify } = useLedger();
  const { busy, save } = useSave();
  const [panel, setPanel] = useState<'rules' | 'manual'>();
  function classifyHistory() {
    const { next, classifiedCount, carTaggedCount } = autoClassifyAllExpenses(data);
    const message = `已自动归类 ${classifiedCount} 笔，标记 ${carTaggedCount} 笔养车支出`;
    if (next === data) notify(message);
    else void save(() => next, message);
  }
  return <div className="flex flex-wrap items-center gap-2">
    <Button disabled={busy} onClick={classifyHistory}><Sparkles size={16} />{busy ? '正在保存分类…' : '一键智能归类全部历史流水'}</Button>
    <CategoryInbox />
    <Button variant="soft" onClick={() => setPanel('rules')}><BookOpen size={16} />分类学习规则库</Button>
    {!rulesOnly && <Button onClick={() => setPanel('manual')}><Plus size={16} />新增消费</Button>}
    {panel === 'rules' && <RuleLibrary onClose={() => setPanel(undefined)} />}
    {panel === 'manual' && <ManualExpense onClose={() => setPanel(undefined)} />}
  </div>;
}
