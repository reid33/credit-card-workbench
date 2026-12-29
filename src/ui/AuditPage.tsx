import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, CheckCircle2, RefreshCw, ShieldCheck } from 'lucide-react';
import { auditLedger } from '../domain';
import { Badge, Button, CardSurface, cn } from './components';
import { useLedger } from './context';
import { usePrivacy } from './privacy';

const labels = { error: '严重差错', warning: '警告', unverified: '未验证' };
const tones = { error: 'red', warning: 'amber', unverified: 'slate' } as const;

export function AuditPage() {
  const { text } = usePrivacy();
  const { data, mode, notify } = useLedger();
  const [run, setRun] = useState(1);
  const date = mode === 'demo' ? '2026-12-29' : new Date().toISOString().slice(0, 10);
  const report = useMemo(() => auditLedger(data, date), [data, date, run]);
  return <div className="space-y-5">
    <section className="rounded-2xl bg-navy p-6 text-white shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div><h1 className="flex items-center gap-2 text-2xl font-black"><ShieldCheck />账目稽核员</h1>
          <p className="mt-2 text-xs leading-5 text-sky-100">{date} · 第 {run} 次检查 · 通过数按维度统计，其余按问题逐条统计。</p></div>
        <Button className="!bg-white !text-ink" onClick={() => { setRun(value => value + 1); notify('已重新全面稽核'); }}><RefreshCw size={16} />重新全面稽核</Button>
      </div>
      <dl className="mt-6 grid grid-cols-2 gap-4 border-t border-white/20 pt-5 sm:grid-cols-4">
        {([['通过项', `${report.passed} / 6`, 'text-emerald-200'], ['警告项', report.warnings, 'text-amber-200'],
          ['严重差错', report.errors, 'text-red-200'], ['未验证项', report.unverified, 'text-sky-100']] as const).map(([name, value, color]) =>
          <div key={name}><dt className="text-xs font-medium text-white/80">{name}</dt><dd className={cn('mt-1 text-3xl font-black', color)}>{value}</dd></div>)}
      </dl>
    </section>
    <div className="grid items-start gap-4 lg:grid-cols-2">
      {report.checks.map((check, i) => <CardSurface key={check.id} className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-extrabold"><span className="mr-2 text-sm text-brand">0{i + 1}</span>{check.title}</h2>
          {check.issues.length ? <Badge tone={check.issues.some(row => row.severity === 'error') ? 'red' : 'amber'}>{check.issues.length} 项待处理</Badge>
            : <Badge tone="green"><CheckCircle2 className="mr-1" size={14} />通过</Badge>}
        </div>
        <p className="mt-2 text-xs leading-5 text-slate-500">{check.detail}</p>
        {!!check.issues.length && <ul className="mt-3 max-h-72 space-y-2 overflow-auto">
          {check.issues.map((row, index) => <li key={index}><Link to={row.to} className="flex items-center gap-2 rounded-xl bg-slate-50 p-3 text-xs font-semibold hover:bg-blue-50">
            <span className="shrink-0"><Badge tone={tones[row.severity]}>{labels[row.severity]}</Badge></span>
            <span className={cn('min-w-0 flex-1 break-words leading-5', row.severity === 'error' && 'text-red-700')}>{text(row.message)}</span>
            <span className="flex shrink-0 items-center text-brand">去核对<ArrowUpRight size={14} /></span></Link></li>)}
        </ul>}
      </CardSurface>)}
    </div>
  </div>;
}
