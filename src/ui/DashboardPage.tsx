import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowRight, ArrowUpRight, Car, CreditCard, RefreshCw, ShieldAlert, Sparkles, TrendingUp, Users } from 'lucide-react';
import {
  BENEFICIARY_LABELS,
  analyzeAssets,
  analyzeEntities,
  annualCardValues,
  benefitStatus,
  calculateMonthlyMetrics,
  calculateStatementRemaining,
  familyCashFlow,
  generateTasks,
  periodMonths,
  personalExpenses,
  sumCents,
  valuePoints,
  wealthAttribution,
} from '../domain';
import { Badge, CardSurface } from './components';
import { AnimatedMoney } from './AnimatedMoney';
import { AnnualFeeBanner } from './CardDetailPanel';
import { probeLocalDisk } from '../storage';
import { useLedger } from './context';
import { usePrivacy } from './privacy';
import { TaskCenter } from './TaskCenter';

const PRIORITY_DOT = { P0: '#BF3E45', P1: '#B36A12', P2: '#2157A5', P3: '#64748B' } as const;
const PRIORITY_TONE = { P0: 'red', P1: 'amber', P2: 'blue', P3: 'slate' } as const;

function Sparkline({ values, hidden }: { values: number[]; hidden: boolean }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values.map((v, i) => {
    const x = (i / (values.length - 1)) * 180;
    const y = 30 - ((v - min) / span) * 24;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  return (
    <svg viewBox="0 0 180 34" className="h-9 w-44 overflow-visible" aria-hidden="true">
      <polyline
        fill="none"
        stroke={hidden ? 'rgba(255,255,255,0.28)' : '#B89A62'}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
}

export function DashboardPage() {
  const { data, repository, tasks: contextTasks, notify, onRestored } = useLedger();
  const { hidden, formatCents, text, moneyTick } = usePrivacy();
  const [basis, setBasis] = useState<'net' | 'gross'>('net');
  const [syncStatus, setSyncStatus] = useState<{
    enabled: boolean;
    intervalHours: number;
    inboxDir: string;
    lastMailSyncAt: string | null;
    lastMailAdded: number;
    staleCards: Array<{ bankName: string; cardName: string; last4: string; latestDate: string }>;
  } | null>(null);
  const [syncingNow, setSyncingNow] = useState(false);

  useEffect(() => {
    let alive = true;
    void probeLocalDisk().then(async h => {
      if (!h?.mailSync || !alive) return;
      try {
        const res = await fetch('/api/sync/status', { cache: 'no-store' });
        if (res.ok && alive) setSyncStatus(await res.json());
      } catch { /* ignore */ }
    });
    return () => { alive = false; };
  }, [data.transactions.length]);

  async function triggerSyncNow() {
    setSyncingNow(true);
    try {
      const res = await fetch('/api/sync/run', { method: 'POST' });
      const json = (await res.json()) as { ok?: boolean; mail?: { added?: number }; inbox?: { added?: number }; status?: typeof syncStatus; error?: string };
      if (!res.ok || !json.ok) throw new Error(json.error || '同步失败');
      if (json.status) setSyncStatus(json.status);
      const added = (json.mail?.added ?? 0) + (json.inbox?.added ?? 0);
      if (added > 0 && onRestored) {
        const fresh = await repository.load();
        onRestored(fresh);
      }
      notify(added > 0 ? `自动同步完成：新增 ${added} 笔真实账单流水` : '自动同步完成：当前已是最新账单');
    } catch (err) {
      notify(err instanceof Error ? err.message : '同步失败', 'error');
    } finally {
      setSyncingNow(false);
    }
  }
  const today = repository.today;
  const currentMonth = today.slice(0, 7);
  const currentYear = Number(today.slice(0, 4));

  const tasks = useMemo(() => contextTasks ?? generateTasks(data, today), [contextTasks, data, today]);
  const topTasks = useMemo(() => tasks.slice(0, 3), [tasks]);

  const assetReport = useMemo(() => analyzeAssets(data, today), [data, today]);
  const attribution = useMemo(() => wealthAttribution(data, currentMonth), [data, currentMonth]);
  const monthlyDelta = attribution.openingCents === null ? null : attribution.closingCents - attribution.openingCents;

  const cashFlow = useMemo(() => familyCashFlow(data, currentMonth), [data, currentMonth]);
  const [prevMonth] = useMemo(() => periodMonths(currentMonth, 2), [currentMonth]);
  const prevCashFlow = useMemo(() => familyCashFlow(data, prevMonth), [data, prevMonth]);
  const monthMetrics = useMemo(() => calculateMonthlyMetrics(data, currentMonth), [data, currentMonth]);
  const displayedExpenseCents = basis === 'net' ? monthMetrics.netCents : monthMetrics.grossConfirmedCents;
  const displayedSurplusCents = cashFlow.incomeCents - displayedExpenseCents;
  const displayedSavingsRate = cashFlow.incomeCents > 0 ? displayedSurplusCents / cashFlow.incomeCents : null;

  const sparkValues = useMemo(() => {
    const snaps = [...(data.netWorthSnapshots ?? [])].sort((a, b) => a.month.localeCompare(b.month)).slice(-12);
    return snaps.map(s => s.netWorthCents);
  }, [data.netWorthSnapshots]);

  const trend12 = useMemo(() => {
    const months = periodMonths(currentMonth, 12);
    return months.map(m => {
      const flow = familyCashFlow(data, m);
      return {
        month: `${m.slice(2, 4)}/${m.slice(5, 7)}`,
        income: Math.round(flow.incomeCents / 100),
        expense: Math.round(flow.expenseCents / 100),
        surplus: Math.round(flow.surplusCents / 100),
      };
    });
  }, [data, currentMonth]);

  const majorExpenses = useMemo(() => {
    const { effective } = personalExpenses(data, basis);
    return effective
      .filter(tx => tx.transactionDate.startsWith(currentMonth) && tx.amountCents > 100000)
      .sort((a, b) => b.amountCents - a.amountCents)
      .slice(0, 5);
  }, [data, basis, currentMonth]);

  const entityReport = useMemo(() => analyzeEntities(data, currentYear, basis), [data, currentYear, basis]);
  const peopleRows = useMemo(
    () => entityReport.entities.filter(e => !e.physical && e.amountCents > 0).sort((a, b) => b.amountCents - a.amountCents).slice(0, 4),
    [entityReport],
  );
  const physicalRows = useMemo(
    () => entityReport.entities.filter(e => e.physical && e.amountCents > 0).sort((a, b) => b.amountCents - a.amountCents),
    [entityReport],
  );
  const maxEntityCents = Math.max(1, ...peopleRows.map(r => r.amountCents), ...physicalRows.map(r => r.amountCents));

  const cardSummary = useMemo(() => {
    const due30Cents = sumCents(
      data.statements.map(s => calculateStatementRemaining(s, data.repayments)),
    );
    const values = annualCardValues(data, String(currentYear), today, 'netCents', tasks);
    const annualNetRewardCents = sumCents(values.map(v => v.netCents));
    const expiringBenefits = (data.cardBenefits ?? []).filter(b => benefitStatus(b, today).reminder !== undefined).length;
    const expiringPoints = (data.pointPrograms ?? []).filter(p => valuePoints(p, today).atRiskPoints > 0).length;
    return { due30Cents, annualNetRewardCents, expiringCount: expiringBenefits + expiringPoints };
  }, [data, currentYear, today, tasks]);

  const repaymentBoard = useMemo(() => {
    const todayDate = new Date(`${today}T00:00:00`);
    const dayDiff = (iso: string) => Math.round((new Date(`${iso}T00:00:00`).getTime() - todayDate.getTime()) / 86400000);
    const nextDueFromDay = (dueDay: number) => {
      const y = todayDate.getFullYear();
      const m = todayDate.getMonth();
      const clampDay = (year: number, monthIdx: number, day: number) => {
        const maxD = new Date(year, monthIdx + 1, 0).getDate();
        return new Date(year, monthIdx, Math.min(day, maxD));
      };
      let target = clampDay(y, m, dueDay);
      if (target < todayDate) target = clampDay(y, m + 1, dueDay);
      return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}-${String(target.getDate()).padStart(2, '0')}`;
    };

    const activeCards = data.cards.filter(c => c.status === 'active');
    const items = activeCards.map(card => {
      const openStatements = data.statements
        .filter(s => s.cardId === card.id)
        .map(s => ({ statement: s, remainingCents: calculateStatementRemaining(s, data.repayments) }))
        .filter(row => row.remainingCents > 0)
        .sort((a, b) => a.statement.dueDate.localeCompare(b.statement.dueDate));
      const remainingCents = sumCents(openStatements.map(r => r.remainingCents));
      const nearestDueDate = openStatements[0]?.statement.dueDate ?? (card.dueDay ? nextDueFromDay(card.dueDay) : undefined);
      const daysLeft = nearestDueDate ? dayDiff(nearestDueDate) : null;
      const monthSpendCents = sumCents(
        data.transactions
          .filter(t => t.cardId === card.id && t.type === 'expense' && t.transactionDate.startsWith(currentMonth))
          .map(t => t.amountCents),
      );
      return {
        card,
        remainingCents,
        monthSpendCents,
        hasStatement: openStatements.length > 0,
        nearestDueDate,
        daysLeft,
      };
    });

    items.sort((a, b) => {
      if ((a.remainingCents > 0) !== (b.remainingCents > 0)) return a.remainingCents > 0 ? -1 : 1;
      if (a.daysLeft !== null && b.daysLeft !== null && a.daysLeft !== b.daysLeft) return a.daysLeft - b.daysLeft;
      if (a.daysLeft !== null && b.daysLeft === null) return -1;
      if (a.daysLeft === null && b.daysLeft !== null) return 1;
      return b.monthSpendCents - a.monthSpendCents;
    });

    const totalRemainingCents = sumCents(items.map(i => i.remainingCents));
    const totalMonthSpendCents = sumCents(items.map(i => i.monthSpendCents));
    const urgentCount = items.filter(i => i.remainingCents > 0 && i.daysLeft !== null && i.daysLeft <= 5).length;
    return { items, totalRemainingCents, totalMonthSpendCents, urgentCount };
  }, [data.cards, data.statements, data.repayments, data.transactions, today, currentMonth]);

  const incomeDeltaPct = prevCashFlow.incomeCents > 0
    ? ((cashFlow.incomeCents - prevCashFlow.incomeCents) / prevCashFlow.incomeCents) * 100
    : null;

  return (
    <div className="space-y-6">
      {/* Row 1: Hero Net Worth (Navy Focal Point) + Today's Top 3 Tasks */}
      <div className="grid gap-5 lg:grid-cols-12">
        <section
          aria-label="家庭净资产核心总览"
          className="relative overflow-hidden rounded-2xl bg-[#101D2E] p-6 text-white shadow-sm lg:col-span-7 sm:p-7"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-[#B89A62]">
                <Sparkles size={13} />
                <span>Private Wealth Overview · {currentMonth}</span>
              </div>
              <h1 className="mt-2 text-sm font-medium text-slate-300">家庭净资产</h1>
              <p className="mt-2 text-3xl font-extrabold tracking-tight tabular-nums sm:text-4xl lg:text-[42px]">
                <AnimatedMoney cents={assetReport.netWorthCents} />
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2.5 text-sm">
                {monthlyDelta !== null ? (
                  <>
                    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold tabular-nums ${monthlyDelta >= 0 ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'}`}>
                      <TrendingUp size={12} />
                      本月 {monthlyDelta >= 0 ? '+' : ''}{formatCents(monthlyDelta)}
                    </span>
                    <span className="text-xs text-slate-400">
                      {hidden
                        ? '收支结余与持仓估值共同贡献'
                        : `收支结余 ${attribution.surplusCents >= 0 ? '+' : ''}${formatCents(attribution.surplusCents)} · 估值 ${attribution.investmentChangeCents >= 0 ? '+' : ''}${formatCents(attribution.investmentChangeCents)}`}
                    </span>
                  </>
                ) : (
                  <span className="text-xs text-slate-400">暂无上月可比快照</span>
                )}
              </div>
            </div>
            <div className="flex flex-col items-end gap-2">
              <Sparkline values={sparkValues} hidden={hidden} />
              <Link to="/assets" className="inline-flex items-center gap-1 text-xs font-semibold text-slate-300 transition hover:text-white">
                资产与配置 <ArrowRight size={13} />
              </Link>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-3 gap-3 border-t border-white/10 pt-5">
            <div>
              <div className="text-[11px] font-medium text-slate-400">总资产</div>
              <div className="mt-1 text-base font-bold tabular-nums sm:text-lg">{formatCents(assetReport.totalAssetsCents)}</div>
            </div>
            <div>
              <div className="text-[11px] font-medium text-slate-400">总负债（待还）</div>
              <div className="mt-1 text-base font-bold tabular-nums text-amber-200 sm:text-lg">{formatCents(assetReport.totalLiabilitiesCents)}</div>
            </div>
            <div>
              <div className="text-[11px] font-medium text-slate-400">高流动可用现金</div>
              <div className="mt-1 text-base font-bold tabular-nums text-emerald-300 sm:text-lg">{formatCents(assetReport.cashCents)}</div>
            </div>
          </div>
        </section>

        <CardSurface className="flex flex-col justify-between lg:col-span-5">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#2157A5]">Action Center</div>
                <h2 className="mt-0.5 text-base font-extrabold text-[#152334]">今日重点待办</h2>
              </div>
              <TaskCenter />
            </div>

            {topTasks.length === 0 ? (
              <div className="mt-6 rounded-xl border border-dashed border-[#E5E9EF] bg-[#F5F6F8] px-4 py-6 text-center text-sm text-[#596779]">
                当前无高优先级风险或到期事项，财务状态稳健。
              </div>
            ) : (
              <ul className="mt-4 space-y-2.5">
                {topTasks.map(task => (
                  <li key={task.id}>
                    <Link
                      to={task.targetRoute}
                      className="group flex items-start justify-between gap-3 rounded-xl border border-[#E5E9EF] bg-[#FAFBFC] px-3.5 py-2.5 transition hover:border-[#2157A5]/40 hover:bg-white"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: PRIORITY_DOT[task.priority] }} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <Badge tone={PRIORITY_TONE[task.priority]}>{task.priority}</Badge>
                            <span className="truncate text-sm font-bold text-[#152334] group-hover:text-[#2157A5]">{text(task.title)}</span>
                          </div>
                          <p className="mt-0.5 truncate text-xs text-[#596779]">{text(task.reason)}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {task.amountCents !== undefined && (
                          <span className="text-xs font-extrabold tabular-nums text-[#152334]">{formatCents(task.amountCents)}</span>
                        )}
                        <ArrowUpRight size={15} className="text-slate-400 transition group-hover:text-[#2157A5]" />
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="mt-4 flex items-center justify-between border-t border-[#E5E9EF] pt-3 text-xs text-[#596779]">
            <span>共 {tasks.length} 项待处理事项</span>
            <Link to="/audit" className="font-semibold text-[#2157A5] hover:underline">
              前往账目稽核 →
            </Link>
          </div>
        </CardSurface>
      </div>

      {/* Row 1.5: Prominent Credit Card Repayment Priority Board (Color-Coded by Urgency) */}
      <CardSurface className="border-slate-200/90 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#101D2E] text-[#B89A62]">
              <CreditCard size={18} />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-extrabold text-[#152334]">信用卡还款看板</h2>
                {repaymentBoard.urgentCount > 0 ? (
                  <Badge tone="red">{repaymentBoard.urgentCount} 张 5 天内到期</Badge>
                ) : repaymentBoard.totalRemainingCents > 0 ? (
                  <Badge tone="amber">有待还账单</Badge>
                ) : (
                  <Badge tone="green">当前无逾期账单</Badge>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-[#596779]">
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-rose-500" />≤3天/逾期 紧急</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-500" />4–7天 较紧</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-sky-500" />8–15天 关注</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-500" />&gt;15天 充裕</span>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <div className="text-right">
              <div className="text-[11px] font-semibold text-[#596779]">
                {repaymentBoard.totalRemainingCents > 0 ? '账单剩余待还合计' : `${currentMonth} 各卡刷卡参考合计`}
              </div>
              <div className="text-xl font-black tabular-nums text-[#152334]">
                {formatCents(repaymentBoard.totalRemainingCents > 0 ? repaymentBoard.totalRemainingCents : repaymentBoard.totalMonthSpendCents)}
              </div>
            </div>
            <Link
              to="/cards?tab=statements"
              className="inline-flex items-center gap-1 rounded-xl bg-[#101D2E] px-3.5 py-2 text-xs font-bold text-white transition hover:bg-[#1a2e47]"
            >
              去还款 / 核对账单 <ArrowRight size={14} />
            </Link>
          </div>
        </div>

        {repaymentBoard.items.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-4 text-center text-xs text-slate-500">
            暂未添加信用卡，前往「数据管理」拉取邮箱账单可一键自动建卡，或在「信用卡」页手动添加。
          </div>
        ) : (
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {repaymentBoard.items.slice(0, 12).map(({ card, remainingCents, monthSpendCents, hasStatement, nearestDueDate, daysLeft }) => {
              const urgency = daysLeft === null ? 'unset'
                : daysLeft <= 3 ? 'critical'
                : daysLeft <= 7 ? 'soon'
                : daysLeft <= 15 ? 'watch'
                : 'safe';
              const cardStyles = {
                critical: 'border-rose-400 bg-rose-50/90 hover:border-rose-500',
                soon: 'border-amber-400 bg-amber-50/85 hover:border-amber-500',
                watch: 'border-sky-300 bg-sky-50/75 hover:border-sky-400',
                safe: 'border-emerald-200 bg-emerald-50/45 hover:border-emerald-300',
                unset: 'border-dashed border-slate-300 bg-slate-50/70 hover:border-slate-400',
              }[urgency];
              const badgeTone = urgency === 'critical' ? 'red'
                : urgency === 'soon' ? 'amber'
                : urgency === 'watch' ? 'blue'
                : urgency === 'safe' ? 'green'
                : 'slate';
              const dueText = daysLeft === null ? '待设还款日'
                : daysLeft < 0 && remainingCents > 0 ? `已逾期 ${-daysLeft} 天`
                : daysLeft === 0 ? '今日到期'
                : `${daysLeft} 天后 (${nearestDueDate?.slice(5)})`;
              return (
                <Link
                  key={card.id}
                  to={hasStatement ? '/cards?tab=statements' : '/cards'}
                  className={`group relative flex flex-col justify-between rounded-xl border p-3.5 transition hover:shadow-sm ${cardStyles}`}
                >
                  <span className="absolute inset-y-3 left-0 w-1.5 rounded-r-full" style={{ backgroundColor: card.themeColor }} />
                  <div className="flex items-start justify-between gap-2 pl-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-extrabold text-[#152334] group-hover:text-[#2157A5]">{card.bankName}</p>
                      <p className="truncate text-[11px] text-[#596779]">{card.cardName} · {card.last4}</p>
                    </div>
                    <Badge tone={badgeTone}>{dueText}</Badge>
                  </div>
                  <div className="mt-3 flex items-baseline justify-between border-t border-black/5 pt-2 pl-2.5">
                    <span className="text-[11px] text-[#596779]">{hasStatement ? '本期剩余待还' : '本月刷卡参考'}</span>
                    <strong className={`text-sm font-black tabular-nums ${urgency === 'critical' ? 'text-rose-700' : urgency === 'soon' ? 'text-amber-800' : 'text-[#152334]'}`}>
                      {formatCents(hasStatement ? remainingCents : monthSpendCents)}
                    </strong>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </CardSurface>

      {/* Prominent Annual Fee Reminder Strip */}
      <AnnualFeeBanner compact />

      {/* Autonomous Local Sync & Missing-Bill Reminder Bar */}
      {syncStatus && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200/80 bg-indigo-50/50 px-4 py-3 text-xs">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 font-bold text-indigo-950">
              <Badge tone="blue">后台自动抓账单 · 每 {syncStatus.intervalHours} 小时</Badge>
              <span>{syncStatus.lastMailSyncAt ? `上次同步：${syncStatus.lastMailSyncAt}（+${syncStatus.lastMailAdded} 笔）` : '已就绪，将在后台静默抓取新账单'}</span>
              <span className="text-indigo-700/80">· 收件目录：<code>{syncStatus.inboxDir}</code>（丢入 PDF/EML 自动入账）</span>
            </div>
            {syncStatus.staleCards.length > 0 && (
              <p className="font-semibold text-amber-800">
                本月待补录账单提醒：{syncStatus.staleCards.map(c => `${c.bankName} ${c.cardName} (${c.last4} · ${c.latestDate})`).join('、')}
                {' — '}
                <Link to="/import" className="underline">前往导入或直接丢进 inbox 文件夹 →</Link>
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={syncingNow}
            onClick={() => void triggerSyncNow()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-xs font-bold text-indigo-900 shadow-sm ring-1 ring-indigo-200 transition hover:bg-indigo-100/60 disabled:opacity-50"
          >
            <RefreshCw size={13} className={syncingNow ? 'animate-spin' : ''} />
            {syncingNow ? '正在抓取…' : '立即同步新账单'}
          </button>
        </div>
      )}

      {/* Row 2: 4-Column Cash Flow Strip */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <CardSurface className="p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#596779]">
            <span>本月真实收入</span>
            {incomeDeltaPct !== null && (
              <span className={`tabular-nums font-bold ${incomeDeltaPct >= 0 ? 'text-[#087B68]' : 'text-[#BF3E45]'}`}>
                {incomeDeltaPct >= 0 ? '+' : ''}{incomeDeltaPct.toFixed(1)}%
              </span>
            )}
          </div>
          <p className="mt-2.5 text-2xl font-extrabold tracking-tight text-[#152334] tabular-nums">
            {formatCents(cashFlow.incomeCents)}
          </p>
          <p className="mt-1.5 text-xs text-[#596779]">工资、分红与家庭赠与</p>
        </CardSurface>

        <CardSurface className="p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#596779]">
            <span>{basis === 'net' ? '本月净消费' : '本月消费毛额'}</span>
            <button
              type="button"
              onClick={() => setBasis(b => (b === 'net' ? 'gross' : 'net'))}
              className="rounded-md border border-[#E5E9EF] bg-[#F5F6F8] px-2 py-0.5 text-[11px] font-semibold text-[#2157A5] transition hover:border-[#2157A5]/40"
            >
              切{basis === 'net' ? '毛额' : '净额'}
            </button>
          </div>
          <p className="mt-2.5 text-2xl font-extrabold tracking-tight text-[#152334] tabular-nums">
            <AnimatedMoney cents={displayedExpenseCents} />
          </p>
          <p className="mt-1.5 text-xs text-[#596779]">已自动剔除单位垫付</p>
        </CardSurface>

        <CardSurface className="p-4 sm:p-5">
          <div className="text-xs font-semibold text-[#596779]">本月净结余</div>
          <p className={`mt-2.5 text-2xl font-extrabold tracking-tight tabular-nums ${displayedSurplusCents >= 0 ? 'text-[#087B68]' : 'text-[#BF3E45]'}`}>
            {displayedSurplusCents >= 0 ? '+' : ''}{formatCents(displayedSurplusCents)}
          </p>
          <p className="mt-1.5 text-xs text-[#596779]">真实收入减家庭消费</p>
        </CardSurface>

        <CardSurface className="p-4 sm:p-5">
          <div className="text-xs font-semibold text-[#596779]">本月储蓄率</div>
          <p className="mt-2.5 text-2xl font-extrabold tracking-tight text-[#152334] tabular-nums">
            {displayedSavingsRate === null ? '—' : `${(displayedSavingsRate * 100).toFixed(1)}%`}
          </p>
          <p className="mt-1.5 text-xs text-[#596779]">
            应急储备 {assetReport.reserveMonths === null ? '待测算' : `${assetReport.reserveMonths.toFixed(1)} 个月`}
          </p>
        </CardSurface>
      </div>

      {/* Row 3: 12-Month Cash Flow Trend + This Month's Major Expenses (> ¥1,000) */}
      <div className="grid gap-5 lg:grid-cols-12">
        <CardSurface className="lg:col-span-7">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#2157A5]">Cash Flow Trend</div>
              <h2 className="mt-0.5 text-base font-extrabold text-[#152334]">近 12 个月收支趋势</h2>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-[#596779]">
              <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#2157A5]" />真实收入</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#CBD5E1]" />家庭净消费</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-3.5 rounded-full bg-[#087B68]" />净结余</span>
              <Link to="/accounts" className="font-semibold text-[#2157A5] hover:underline">
                银行账户与收支 →
              </Link>
            </div>
          </div>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={trend12} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#596779' }} axisLine={false} tickLine={false} />
                <YAxis tickFormatter={v => moneyTick(Number(v) * 100)} tick={{ fontSize: 11, fill: '#596779' }} axisLine={false} tickLine={false} width={58} />
                <Tooltip
                  formatter={(value: number, name: string) => [
                    hidden ? '¥ •••••' : `¥${Number(value).toLocaleString('zh-CN')}`,
                    name === 'income' ? '真实收入' : name === 'expense' ? '家庭净消费' : '净结余',
                  ]}
                  contentStyle={{ borderRadius: 12, border: '1px solid #E5E9EF', boxShadow: '0 6px 20px rgba(16,29,46,0.08)' }}
                />
                <Bar dataKey="income" name="income" fill="#2157A5" radius={[4, 4, 0, 0]} maxBarSize={14} isAnimationActive={false} />
                <Bar dataKey="expense" name="expense" fill="#CBD5E1" radius={[4, 4, 0, 0]} maxBarSize={14} isAnimationActive={false} />
                <Line type="monotone" dataKey="surplus" name="surplus" stroke="#087B68" strokeWidth={2.2} dot={false} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </CardSurface>

        <CardSurface className="lg:col-span-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#B36A12]">Major Spending</div>
              <h2 className="mt-0.5 text-base font-extrabold text-[#152334]">本月显著大额（&gt; ¥1,000）</h2>
            </div>
            <Link to="/analytics" className="text-xs font-semibold text-[#2157A5] hover:underline">
              深度分析 →
            </Link>
          </div>
          {majorExpenses.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#E5E9EF] bg-[#F5F6F8] py-10 text-center text-sm text-[#596779]">
              本月暂无超过 ¥1,000 的已确认消费。
            </div>
          ) : (
            <ul className="space-y-2.5">
              {majorExpenses.map(tx => (
                <li key={tx.id}>
                  <Link
                    to={`/ledger?transaction=${encodeURIComponent(tx.id)}`}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[#E5E9EF] bg-[#FAFBFC] px-3.5 py-2.5 transition hover:border-[#2157A5]/40 hover:bg-white"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm font-bold text-[#152334]">{tx.merchant}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[#596779]">
                        <span>{tx.transactionDate}</span>
                        <span>·</span>
                        <span>{tx.category}</span>
                        {tx.beneficiary && (
                          <>
                            <span>·</span>
                            <span>{BENEFICIARY_LABELS[tx.beneficiary]}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-sm font-extrabold text-[#152334] tabular-nums">{formatCents(tx.amountCents)}</div>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardSurface>
      </div>

      {/* Row 4: Entities (People & Car) + Credit Card Concierge */}
      <div className="grid gap-5 lg:grid-cols-12">
        <CardSurface className="lg:col-span-7">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#2157A5]">Entities Breakdown</div>
              <h2 className="mt-0.5 text-base font-extrabold text-[#152334]">{currentYear} 年钱花在谁身上</h2>
            </div>
            <Link to="/entities" className="text-xs font-semibold text-[#2157A5] hover:underline">
              主体账本与爱车 →
            </Link>
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <div className="mb-2.5 flex items-center gap-1.5 text-xs font-bold text-[#596779]">
                <Users size={14} /> 家庭人物分组
              </div>
              <div className="space-y-3">
                {peopleRows.map(row => (
                  <Link key={row.id} to={`/entities?subject=${row.id}`} className="block group">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="text-[#152334] group-hover:text-[#2157A5]">{row.name}</span>
                      <span className="tabular-nums text-[#596779]">{formatCents(row.amountCents)}</span>
                    </div>
                    <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#F1F5F9]">
                      <div className="h-full rounded-full bg-[#2157A5]" style={{ width: `${Math.max(6, (row.amountCents / maxEntityCents) * 100)}%` }} />
                    </div>
                  </Link>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-2.5 flex items-center gap-1.5 text-xs font-bold text-[#596779]">
                <Car size={14} /> 实物专项（独立口径）
              </div>
              <div className="space-y-3">
                {physicalRows.length === 0 ? (
                  <p className="text-xs text-[#596779]">暂无实物专项支出</p>
                ) : (
                  physicalRows.map(row => (
                    <Link key={row.id} to={`/entities?subject=${row.id}`} className="block group">
                      <div className="flex items-center justify-between text-xs font-semibold">
                        <span className="text-[#152334] group-hover:text-[#2157A5]">{row.name}</span>
                        <span className="tabular-nums text-[#596779]">{formatCents(row.amountCents)}</span>
                      </div>
                      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#F1F5F9]">
                        <div className="h-full rounded-full bg-[#B89A62]" style={{ width: `${Math.max(6, (row.amountCents / maxEntityCents) * 100)}%` }} />
                      </div>
                    </Link>
                  ))
                )}
              </div>
            </div>
          </div>
        </CardSurface>

        <CardSurface className="flex flex-col justify-between lg:col-span-5">
          <div>
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#B89A62]">Card Concierge</div>
                <h2 className="mt-0.5 text-base font-extrabold text-[#152334]">信用卡省心管家</h2>
              </div>
              <CreditCard size={18} className="text-[#2157A5]" />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-xl border border-[#E5E9EF] bg-[#FAFBFC] p-3">
                <div className="text-[11px] font-semibold text-[#596779]">当前待还</div>
                <div className="mt-1.5 text-base font-extrabold text-[#152334] tabular-nums">{formatCents(cardSummary.due30Cents)}</div>
              </div>
              <div className="rounded-xl border border-[#E5E9EF] bg-[#FAFBFC] p-3">
                <div className="text-[11px] font-semibold text-[#596779]">本年净收益</div>
                <div className={`mt-1.5 text-base font-extrabold tabular-nums ${cardSummary.annualNetRewardCents >= 0 ? 'text-[#087B68]' : 'text-[#BF3E45]'}`}>
                  {cardSummary.annualNetRewardCents >= 0 ? '+' : ''}{formatCents(cardSummary.annualNetRewardCents)}
                </div>
              </div>
              <div className="rounded-xl border border-[#E5E9EF] bg-[#FAFBFC] p-3">
                <div className="text-[11px] font-semibold text-[#596779]">临期积分/权益</div>
                <div className="mt-1.5 flex items-center gap-1 text-base font-extrabold text-[#B36A12] tabular-nums">
                  {cardSummary.expiringCount > 0 && <ShieldAlert size={14} />}
                  {cardSummary.expiringCount} 项
                </div>
              </div>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E9EF] pt-3.5">
            <Link to="/cards?tab=rewards" className="text-xs font-semibold text-[#596779] hover:text-[#2157A5]">
              查看积分与权益
            </Link>
            <Link
              to="/cards?tab=cashback"
              className="inline-flex items-center gap-1 rounded-lg bg-[#101D2E] px-3 py-1.5 text-xs font-bold text-white transition hover:bg-[#1a2d45]"
            >
              刷卡速查 <ArrowRight size={13} />
            </Link>
          </div>
        </CardSurface>
      </div>
    </div>
  );
}
