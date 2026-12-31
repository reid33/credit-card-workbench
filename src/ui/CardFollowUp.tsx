import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { checkCents, currentWaiverProgress } from '../domain';
import { Button, Field, inputClass } from './components';
import { CardEntry, cents, field, NumberInput } from './CardEntry';
import { useLedger } from './context';

export function CardFollowUp() {
  const { data, repository } = useLedger();
  const [params] = useSearchParams();
  const statements = params.get('tab') === 'statements';
  const missing = data.statements.filter(row => row.coverageStatus === 'missing');
  const active = data.cards.filter(card => card.status === 'active');
  const [id, setId] = useState(params.get(statements ? 'statement' : 'waiver') ?? '');
  const statement = missing.find(row => row.id === id);
  const card = active.find(row => row.id === id);
  const year = Number(repository.today.slice(0, 4));
  const close = () => setId('');
  if (statements && missing.length) return <div className="flex flex-wrap gap-2">
    {missing.map(row => <Button key={row.id} variant="soft" onClick={() => setId(row.id)}>补录 {row.statementPeriod} · {data.cards.find(item => item.id === row.cardId)?.cardName}</Button>)}
    {statement && <CardEntry title={`补录 ${statement.statementPeriod} 账单摘要`} close={close} build={form => {
      const statementBalanceCents = checkCents(cents(form, 'balance'));
      const minimumPaymentCents = checkCents(cents(form, 'minimum'));
      if (statementBalanceCents < 0 || minimumPaymentCents < 0 || minimumPaymentCents > statementBalanceCents) throw new Error('请核对账单金额和最低还款额');
      return { ...data, statements: data.statements.map(row => row.id === id ? { ...row, statementBalanceCents, minimumPaymentCents,
        dueDate: field(form, 'due'), coverageStatus: 'summary_only', sourceNote: '手工补录摘要' } : row) };
    }}>
      <NumberInput name="balance" label="本期应还（元）" value={statement.statementBalanceCents / 100} />
      <NumberInput name="minimum" label="最低还款（元）" value={statement.minimumPaymentCents / 100} />
      <Field label="到期日"><input type="date" name="due" className={inputClass} defaultValue={statement.dueDate} required /></Field>
    </CardEntry>}
  </div>;
  if (statements || !active.length) return null;
  return <div className="flex flex-wrap items-center gap-3">
    <Button variant="soft" onClick={() => setId(active[0].id)}>更新刷免进度</Button>
    <span className="text-xs text-slate-500">按预计年费月的月初提前 30 天提醒，实际节点请核对卡片规则。</span>
    {card && <CardEntry key={card.id} title="更新刷免进度" close={close} build={form => {
      const completed = Number(field(form, 'completed'));
      const target = Number(field(form, 'target'));
      if (!Number.isSafeInteger(completed) || !Number.isSafeInteger(target) || completed < 0 || target <= 0) throw new Error('请填写有效的进度和目标');
      return { ...data, cards: data.cards.map(row => row.id === id ? { ...row, waiverProgressYear: year,
        waiverManualProgress: { completed, target, updatedAt: repository.today } } : row) };
    }}>
      <Field label="卡片" hint={card.waiverRuleText}><select className={inputClass} value={card.id} onChange={event => setId(event.target.value)}>
        {active.map(row => <option key={row.id} value={row.id}>{row.cardName} · {row.last4}</option>)}
      </select></Field><p className="self-center text-sm">考核年度：{year} 年 · 请按银行本周期记录填写。</p>
      <NumberInput name="completed" label="已完成（次或元）" integer value={currentWaiverProgress(card, repository.today)?.completed ?? 0} />
      <NumberInput name="target" label="目标（相同单位）" integer min={1} value={card.waiverManualProgress?.target} />
    </CardEntry>}
  </div>;
}
