import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Bell, ChevronRight } from 'lucide-react';
import { PRIORITIES, type FinancialTask } from '../domain';
import { usePrivacy } from './privacy';
import { Badge, Button, cn, Modal } from './components';
import { useLedger } from './context';

const tones = { P0: 'red', P1: 'amber', P2: 'blue', P3: 'slate' } as const;
const colors = { P0: 'bg-red-50 text-red-800', P1: 'bg-amber-50 text-amber-800', P2: 'bg-blue-50 text-blue-800', P3: 'bg-slate-50 text-slate-700' };

export function TaskList({ rows, close }: { rows: FinancialTask[]; close?: () => void }) {
  const { formatCents, text } = usePrivacy();
  return <div className="space-y-2">
    {rows.map(row => <Link key={row.id} to={row.targetRoute} onClick={close}
      className={cn('flex items-center gap-2 rounded-xl p-3 text-xs hover:ring-1 hover:ring-current', colors[row.priority])}>
      <strong className="self-start">{row.priority}</strong>
      <span className="min-w-0 flex-1 break-words"><b className="block">{text(row.title)}</b>
        {row.status === 'investigating' && <span>待核实</span>}
        {close && <span className="mt-1 block leading-5">{text(row.reason)}</span>}
        {row.dueDate && <span className="mt-1 block opacity-80">{row.dueDate}</span>}</span>
      {row.amountCents !== undefined && !['formal', 'projected', 'annual_fee', 'waiver'].includes(row.kind) &&
        <b className="max-w-[35%] break-all">{formatCents(row.amountCents)}</b>}
      <ChevronRight size={14} className="shrink-0" />
    </Link>)}
    {!rows.length && <p className="py-3 text-center text-sm text-slate-500">当前没有待办</p>}
  </div>;
}

export function TaskCenter({ bell = false, overview = false, decisions }: { bell?: boolean; overview?: boolean; decisions?: FinancialTask[] }) {
  const { tasks = decisions ?? [] } = useLedger();
  const [open, setOpen] = useState(false);
  const [priority, setPriority] = useState<FinancialTask['priority']>();
  const close = () => { setOpen(false); setPriority(undefined); };
  return <>
    {bell ? <button className="wealth-tool relative" title="财务待办" aria-label={`待办通知 ${tasks.length} 项`} aria-haspopup="dialog" onClick={() => setOpen(true)}><Bell size={19} />
      {!!tasks.length && <b className={cn('notification-count', tasks[0].priority === 'P0' ? 'bg-coral' : 'bg-brand')}>{tasks.length}</b>}
    </button> : overview ? <button className="all-tasks" onClick={() => setOpen(true)}>查看全部 {tasks.length} 项待办 →</button>
      : <Button variant="ghost" onClick={() => setOpen(true)}>财务待办 <Badge tone={tasks.length ? tones[tasks[0].priority] : 'green'}>{tasks.length} 项</Badge></Button>}
    {open && createPortal(<Modal title="财务待办中心" onClose={close} wide><div className="whitespace-normal">
      <div className="mb-4 flex flex-wrap gap-2">
        <Button variant={!priority ? 'primary' : 'ghost'} onClick={() => setPriority(undefined)}>全部 {tasks.length}</Button>
        {PRIORITIES.map(key => <button key={key} aria-pressed={priority === key} onClick={() => setPriority(key)}
          className={cn('rounded-xl px-3 text-xs font-bold', colors[key], priority === key && 'ring-2 ring-current')}>
          {key} · {tasks.filter(row => row.priority === key).length}</button>)}
      </div>
      <TaskList rows={tasks.filter(row => !priority || row.priority === priority)} close={close} />
    </div></Modal>, document.body)}
  </>;
}
