import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ShieldCheck } from 'lucide-react';
import { feeLabel, feeState, sumCents, type DataQualityIssue, type FeeStatus, type FinancialFacts, type Transaction } from '../domain';
import { CardSurface, cn } from './components';
import { useLedger } from './context';
import { usePrivacy } from './privacy';

function Disclosure({ label, openLabel, children, className }: { label: ReactNode; openLabel?: string; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  return <div className={cn('rounded-xl border p-3', className)}>
    <button type="button" className="flex w-full items-center justify-between gap-3 text-left text-sm font-bold"
      aria-expanded={open} onClick={() => setOpen(!open)}>
      <span>{open && openLabel ? openLabel : label}</span><ChevronDown size={16} className={cn('shrink-0 transition-transform', open && 'rotate-180')} />
    </button>
    {open && <div className="mt-3 space-y-2 text-sm text-ink">{children}</div>}
  </div>;
}

export function FeeEvidence({ rows }: { rows: Transaction[] }) {
  const { data, updateData, notify } = useLedger();
  const { formatCents, text } = usePrivacy();
  const [saving, setSaving] = useState(false);
  async function changeStatus(id: string, feeStatus: FeeStatus) {
    setSaving(true);
    try {
      await updateData({ ...data, transactions: data.transactions.map(row => row.id === id ? { ...row, feeStatus } : row) });
      notify('费用状态已更新');
    } catch (error) {
      notify(error instanceof Error ? error.message : '费用状态保存失败', 'error');
    } finally { setSaving(false); }
  }
  return <ul className="divide-y divide-slate-200 rounded-xl bg-white px-3 text-left text-xs font-normal text-slate-600">
    {[...rows].sort((a, b) => b.transactionDate.localeCompare(a.transactionDate)).map(row => {
      const card = data.cards.find(item => item.id === row.cardId);
      return <li key={row.id} className="flex flex-wrap items-center gap-3 py-3">
        <Link className="min-w-40 flex-1 hover:underline" to={`/ledger?transaction=${encodeURIComponent(row.id)}`}>
          <strong className="block text-sm text-brand">{row.transactionDate} · {feeLabel(row.type)} · {text(row.merchant)} ↗</strong>
          <span>{card ? `${card.bankName} ${card.cardName} · ${card.last4}` : '未关联卡片'} · {row.statementPeriod} 账期</span>
        </Link>
        <strong className="text-sm tabular-nums text-ink">{formatCents(row.amountCents)}</strong>
        <select aria-label={`${row.transactionDate} ${feeLabel(row.type)}状态`} disabled={saving} value={feeState(row.feeStatus)}
          onChange={event => void changeStatus(row.id, event.target.value as FeeStatus)}
          className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 font-bold">
          <option value="open">已发现</option><option value="investigating">待核实</option>
          <option value="resolved">已解决（未退款）</option><option value="refunded">已退回</option><option value="waived">已豁免</option>
        </select>
      </li>;
    })}
  </ul>;
}

type QualityCheck = Omit<DataQualityIssue, 'code' | 'count'> & { to: string; label: string };

export function qualityChecks({ dataQuality, annualFees }: FinancialFacts) {
  const checks: QualityCheck[] = dataQuality.map(issue => {
    const id = encodeURIComponent(issue.cardId ?? '');
    switch (issue.code) {
      case 'MISSING_BILLING_SCHEDULE': return { ...issue, to: `/cards?edit=${id}`, label: '补全账期设置' };
      case 'UNNAMED_MERCHANT_SPIKE': return { ...issue, to: `/import?unnamed=${id}`, label: '核对导入列' };
      case 'HIGH_UNCERTAIN_RATIO': return { ...issue, to: '/ledger?uncertain=1', label: '核对流水归类' };
      case 'DUPLICATE_AUTO_CARD': return { ...issue, to: `/cards?compare=${id}`, label: '对比同银行卡片' };
    }
  });
  for (const { card, headline } of annualFees.rows) {
    if (card.status !== 'active' || headline.status === 'lifetime_free' || headline.status === 'rigid' || card.waiverRuleText?.trim()) continue;
    checks.push({ id: `annual-rule:${card.id}`, cardId: card.id, severity: 'info', title: `${card.cardName} · 缺少年费规则`,
      diagnosis: '当前缺少银行年费条款。', suggestion: '请核对年费政策，在刷免规则中填写免年费条件。',
      to: `/cards?edit=${encodeURIComponent(card.id)}`, label: '补全年费规则' });
  }
  return checks;
}

export function FeeFindings({ facts }: { facts: FinancialFacts }) {
  const { text, formatCents } = usePrivacy();
  const { fees, feeRows, feeGroups, annualFees } = facts;
  const dataQuality = qualityChecks(facts);
  const { recoverableAnnualFees: annual, recurringInterestRisks: risks, suspectedMiscFees: misc } = fees;
  const critical = dataQuality.filter(issue => issue.severity === 'critical').length;
  const byId = new Map(feeRows.map(row => [row.id, row]));
  const names = new Map(annualFees.rows.map(({ card }) => [card.id, `${card.bankName} ${card.cardName} · ${card.last4}`]));
  const total = (rows: { amountCents: number }[]) => formatCents(sumCents(rows.map(row => row.amountCents)));
  return <CardSurface className="space-y-3">
    <Disclosure className={critical ? 'border-rose-200 bg-rose-50 text-rose-900' : 'border-slate-200 bg-slate-50 text-slate-700'}
      label={<span className="flex flex-wrap items-center gap-2"><ShieldCheck size={17} />数据质量体检 · {dataQuality.length
        ? `${dataQuality.length} 项提示${critical ? `，其中 ${critical} 项严重` : ''}` : '未发现异常'}</span>}>
      {dataQuality.map(issue => <div key={issue.id} className="rounded-lg bg-white p-3 text-xs leading-5">
        <strong className={issue.severity === 'critical' ? 'text-rose-800' : 'text-ink'}>{text(issue.title)}</strong>
        <p>{text(issue.diagnosis)}</p><p className="text-slate-600">{text(issue.suggestion)}</p>
        <Link to={issue.to} className="mt-1 inline-block font-bold text-brand hover:underline">{issue.label} →</Link>
      </div>)}
      {!dataQuality.length && <p className="text-xs text-slate-600">已检查商户缺失、疑似重复卡、归类、账期与年费规则。</p>}
    </Disclosure>
    <h2 className="pt-2 text-base font-extrabold text-ink">异常费用诊断</h2>
    <Disclosure className="border-slate-200 text-ink" label={`待处理费用 · ${feeGroups.pending.length} 笔 · ${total(feeGroups.pending)}`}>
      <FeeEvidence rows={feeGroups.pending} />
    </Disclosure>
    {!!annual.length && <Disclosure className="border-rose-200 bg-rose-50 text-rose-900" label={<>
      <span className="mr-2 inline-block h-2 w-2 rounded-full bg-rose-600" />可致电争取退回的大额年费 · {annual.length} 笔 · {total(annual)}
      <span className="mt-1 block text-xs font-normal leading-5">{annual[0].suggestion}</span>
    </>}>
      <FeeEvidence rows={annual.map(item => byId.get(item.transactionId)!)} />
    </Disclosure>}
    {risks.map(risk => {
      const rows = risk.transactionIds.map(id => byId.get(id)!);
      return <Disclosure key={risk.cardId} className="border-orange-200 bg-orange-50 text-orange-900" label={<>
        <span className="mr-2 inline-block h-2 w-2 rounded-full bg-orange-500" />连续扣息风险预警 · {names.get(risk.cardId) ?? '未关联卡片'}
        <span className="mt-1 block text-xs leading-5">近 12 个月扣息 {risk.interestCount} 笔，合计 {formatCents(risk.interestCents)}
          {risk.lateFeeCount > 0 && ` · 另有 ${risk.lateFeeCount} 笔违约金，含违约金共 ${formatCents(risk.amountCents)}`}</span>
      </>}>
        <p className="text-xs leading-5">{risk.suggestion}</p>
        <FeeEvidence rows={rows} />
      </Disclosure>;
    })}
    {!annual.length && !risks.length && <p className="text-sm text-slate-500">暂无待处理的大额年费或重复扣息风险。</p>}
    {!!misc.length && <Disclosure className="border-slate-200 bg-slate-50 text-slate-600"
      label={`疑似小额杂费 / 短信费误判 · ${misc.length} 笔`}>
      <p className="text-xs">{text('标为年费但单笔低于 ¥50。')}{misc[0].suggestion}</p>
      <FeeEvidence rows={misc.map(item => byId.get(item.transactionId)!)} />
    </Disclosure>}
    {!!feeGroups.history.length && <Disclosure className="border-slate-200 text-slate-600"
      label={`已处理历史（未退款） · ${feeGroups.history.length} 笔 · ${total(feeGroups.history)}`}>
      <FeeEvidence rows={feeGroups.history} />
    </Disclosure>}
    {!!feeGroups.recovered.length && <Disclosure className="border-emerald-200 text-emerald-800"
      label={`已追回成果 · ${feeGroups.recovered.length} 笔 · ${total(feeGroups.recovered)}`}>
      <FeeEvidence rows={feeGroups.recovered} />
    </Disclosure>}
    {!!feeRows.length && <Disclosure className="border-transparent text-brand" label={`展开全部原始费用流水（${feeRows.length} 笔）`} openLabel="收起全部原始费用流水">
      <FeeEvidence rows={feeRows} />
    </Disclosure>}
  </CardSurface>;
}
