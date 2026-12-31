import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import type { ImportPreflight, RawImportedRow } from '../domain';
import { Field, cn, inputClass } from './components';
import { usePrivacy } from './privacy';

export function MerchantColumnPicker({ rows, column, onChange }: {
  rows: RawImportedRow[]; column: string; onChange: (column: string) => void;
}) {
  const { hidden } = usePrivacy();
  const columns = new Map<string, string>();
  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      if (key && !columns.get(key)) columns.set(key, String(value ?? '').trim().slice(0, 32));
    }
  }
  return <Field label="重新映射商户列" hint="仅补齐缺失的消费商户，选择后自动复检。若原始行没有商户信息，请修正源文件再载入。">
    <select className={inputClass} aria-label="重新映射商户列" value={column} onChange={e => onChange(e.target.value)}>
      <option value="">自动识别（原始映射）</option>
      {Array.from(columns, ([key, sample]) => <option key={key} value={key} disabled={!sample}>
        {key}{!hidden && ` · ${sample || '空列'}`}
      </option>)}
    </select>
  </Field>;
}

export function ImportPreflightPanel({ report, children }: { report: ImportPreflight; children?: ReactNode }) {
  const { text, formatCents } = usePrivacy();
  const { summary, issues, hasBlocking } = report;
  const counts = `${summary.newRows} 笔新流水、${summary.statementCount} 份正式账单`
    + (summary.failedRows ? ` · ${summary.failedRows} 行解析失败` : '');
  const duplicates = summary.duplicateRows ? ` · ${summary.duplicateRows} 笔疑似重复` : '';
  return <div className="space-y-2 text-xs leading-5">
    {!issues.length ? <p role="status" className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 font-bold text-emerald-800">
      <CheckCircle2 size={16} className="shrink-0" />导入前体检通过 · {counts}已核验{duplicates}
    </p> : <>
      <p className="font-bold text-slate-700">导入前体检 · {counts}{duplicates}</p>
      <div role={hasBlocking ? 'alert' : 'status'} className="space-y-2">
        {issues.map(issue => <div key={issue.id} className={cn('rounded-xl border px-3 py-2',
          issue.blocking ? 'border-red-200 bg-red-50 text-red-800'
            : issue.severity === 'warn' ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-blue-100 bg-blue-50 text-blue-800')}>
          <p className="flex items-center gap-1.5 font-extrabold">
            {issue.severity === 'info' ? <Info size={15} /> : <AlertTriangle size={15} />}
            {issue.blocking && '暂停入账 · '}{text(issue.title)}
          </p>
          <p>{text(issue.diagnosis)}</p>
          {issue.samples?.length ? <p className="break-words">样例：{issue.samples.map(row =>
            `${row.transactionDate} · ${text(row.merchant?.trim() || '空商户')} · ${formatCents(row.amountCents)}`).join('；')}</p> : null}
          <p className="font-semibold">{text(issue.suggestion)}</p>
        </div>)}
      </div>
    </>}
    {children}
  </div>;
}
