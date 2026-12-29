import { useMemo, useState } from 'react';
import { CalendarClock, ChevronDown, Search, SlidersHorizontal } from 'lucide-react';
import { sumCents, type Card, type Transaction } from '../domain';
import { Badge, Button, CardSurface, Modal, TableWrap, cn, formatTransactionType, inputClass } from './components';
import { useLedger } from './context';
import { usePrivacy } from './privacy';

function monthsUntilAnnualFee(feeMonth: number, currentMonthNum: number): number {
  const diff = feeMonth - currentMonthNum;
  return diff >= 0 ? diff : diff + 12;
}

export function AnnualFeeBanner({
  onBatchEdit,
  compact = false,
}: {
  onBatchEdit?: () => void;
  compact?: boolean;
}) {
  const { data, repository } = useLedger();
  const currentMonthNum = Number(repository.today.slice(5, 7));
  const activeCards = data.cards.filter(c => c.status === 'active');

  const analysis = useMemo(() => {
    const urgent: Array<{ card: Card; monthsLeft: number }> = [];
    const upcoming: Array<{ card: Card; monthsLeft: number }> = [];
    const unset: Card[] = [];

    for (const card of activeCards) {
      if (!card.annualFeeMonth) {
        unset.push(card);
        continue;
      }
      const left = monthsUntilAnnualFee(card.annualFeeMonth, currentMonthNum);
      if (left <= 1) urgent.push({ card, monthsLeft: left });
      else if (left <= 2) upcoming.push({ card, monthsLeft: left });
    }
    return { urgent, upcoming, unset };
  }, [activeCards, currentMonthNum]);

  if (!activeCards.length) return null;
  if (!analysis.urgent.length && !analysis.upcoming.length && !analysis.unset.length) return null;

  const hasUrgent = analysis.urgent.length > 0;
  const hasUpcoming = analysis.upcoming.length > 0;

  return (
    <div
      className={cn(
        'rounded-2xl border p-4 shadow-sm',
        hasUrgent
          ? 'border-rose-300 bg-rose-50/90 text-rose-950'
          : hasUpcoming
            ? 'border-amber-300 bg-amber-50/90 text-amber-950'
            : 'border-slate-200 bg-slate-50/90 text-slate-800',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span
            className={cn(
              'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl',
              hasUrgent ? 'bg-rose-600 text-white' : hasUpcoming ? 'bg-amber-500 text-white' : 'bg-slate-700 text-white',
            )}
          >
            <CalendarClock size={16} />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-extrabold">年费与刷免提醒</h3>
              {hasUrgent && <Badge tone="red">{analysis.urgent.length} 张本月/下月扣年费</Badge>}
              {hasUpcoming && <Badge tone="amber">{analysis.upcoming.length} 张 2 个月内扣年费</Badge>}
              {analysis.unset.length > 0 && <Badge tone="slate">{analysis.unset.length} 张待设年费月</Badge>}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
              {analysis.urgent.map(({ card, monthsLeft }) => (
                <span key={card.id} className="font-bold text-rose-800">
                  ● {card.bankName} {card.cardName}（{card.last4}）：
                  {monthsLeft === 0 ? '本月扣年费' : '下月扣年费'}
                  {card.waiverRuleText ? ` · ${card.waiverRuleText}` : ''}
                </span>
              ))}
              {analysis.upcoming.map(({ card }) => (
                <span key={card.id} className="font-semibold text-amber-900">
                  ● {card.bankName} {card.cardName}（{card.last4}）：预计 {card.annualFeeMonth} 月扣年费
                  {card.waiverRuleText ? ` · ${card.waiverRuleText}` : ''}
                </span>
              ))}
              {!hasUrgent && !hasUpcoming && analysis.unset.length > 0 && (
                <span className="text-slate-600">
                  还有 {analysis.unset.length} 张卡尚未填写年费月份与还款日，补全后首页将自动按红/橙/蓝紧急度倒计时预警。
                </span>
              )}
            </div>
          </div>
        </div>
        {onBatchEdit && (
          <Button variant={hasUrgent ? 'danger' : 'soft'} onClick={onBatchEdit} className={compact ? 'px-3 py-1.5 text-xs' : undefined}>
            <SlidersHorizontal size={14} />批量补全额度 / 还款日 / 年费
          </Button>
        )}
      </div>
    </div>
  );
}

export function CardTransactionsModal({
  card,
  transactions,
  onEditCard,
  onClose,
}: {
  card: Card;
  transactions: Transaction[];
  onEditCard: () => void;
  onClose: () => void;
}) {
  const { formatCents } = usePrivacy();
  const [monthFilter, setMonthFilter] = useState('all');
  const [keyword, setKeyword] = useState('');
  const [visibleCount, setVisibleCount] = useState(15);

  const cardRows = useMemo(
    () => transactions
      .filter(t => t.cardId === card.id)
      .sort((a, b) => b.transactionDate.localeCompare(a.transactionDate)),
    [transactions, card.id],
  );

  const months = useMemo(
    () => Array.from(new Set(cardRows.map(r => r.transactionDate.slice(0, 7)))).sort((a, b) => b.localeCompare(a)),
    [cardRows],
  );

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return cardRows.filter(r => {
      if (monthFilter !== 'all' && !r.transactionDate.startsWith(monthFilter)) return false;
      if (q && !`${r.merchant} ${r.category} ${r.note ?? ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [cardRows, monthFilter, keyword]);

  const expenseRows = useMemo(() => filtered.filter(r => r.type === 'expense'), [filtered]);
  const totalExpenseCents = useMemo(() => sumCents(expenseRows.map(r => r.amountCents)), [expenseRows]);
  const shown = filtered.slice(0, visibleCount);
  const remaining = Math.max(0, filtered.length - shown.length);

  return (
    <Modal wide title={`${card.bankName} · ${card.cardName}（•••• ${card.last4}）`} onClose={onClose}>
      <div className="space-y-4">
        {/* 单卡核心参数条 */}
        <div className="grid grid-cols-2 gap-2.5 rounded-xl bg-slate-50 p-3 text-xs sm:grid-cols-4">
          <div>
            <span className="text-slate-400">信用额度</span>
            <p className="mt-0.5 font-extrabold text-slate-800">{card.creditLimitCents > 0 ? formatCents(card.creditLimitCents) : '待补充'}</p>
          </div>
          <div>
            <span className="text-slate-400">账单日 / 还款日</span>
            <p className="mt-0.5 font-extrabold text-slate-800">
              {card.billingDay ? `${card.billingDay}日` : '未设'} / {card.dueDay ? `${card.dueDay}日` : '未设'}
            </p>
          </div>
          <div>
            <span className="text-slate-400">年费节点</span>
            <p className="mt-0.5 font-extrabold text-slate-800">{card.annualFeeMonth ? `预计 ${card.annualFeeMonth} 月` : '待补充'}</p>
          </div>
          <div>
            <span className="text-slate-400">筛选消费合计</span>
            <p className="mt-0.5 font-extrabold text-brand">{formatCents(totalExpenseCents)}（{expenseRows.length} 笔）</p>
          </div>
        </div>

        {card.waiverRuleText && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
            刷免规则：{card.waiverRuleText}
          </p>
        )}

        {/* 筛选栏 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <select
              className={cn(inputClass, 'w-36 py-1.5 text-xs')}
              value={monthFilter}
              onChange={e => { setMonthFilter(e.target.value); setVisibleCount(15); }}
            >
              <option value="all">全部月份（{cardRows.length} 笔）</option>
              {months.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
            <div className="relative">
              <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                className={cn(inputClass, 'w-44 py-1.5 pl-8 text-xs')}
                value={keyword}
                onChange={e => { setKeyword(e.target.value); setVisibleCount(15); }}
                placeholder="搜索商户 / 分类…"
              />
            </div>
          </div>
          <Button variant="soft" className="px-3 py-1.5 text-xs" onClick={() => { onClose(); onEditCard(); }}>
            编辑卡片资料
          </Button>
        </div>

        {/* 消费明细表（默认展示 15 笔，按需点击展开更多/全部） */}
        {filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-400">
            当前筛选条件下暂无消费记录
          </div>
        ) : (
          <div className="max-h-[420px] overflow-y-auto rounded-xl border border-slate-200">
            <TableWrap>
              <table className="w-full min-w-[520px] text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5">日期</th>
                    <th className="px-3 py-2.5">商户 / 摘要</th>
                    <th className="px-3 py-2.5">类型</th>
                    <th className="px-3 py-2.5">分类</th>
                    <th className="px-3 py-2.5 text-right">金额</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shown.map(tx => (
                    <tr key={tx.id} className="hover:bg-slate-50/70">
                      <td className="whitespace-nowrap px-3 py-2 text-slate-500 tabular-nums">{tx.transactionDate}</td>
                      <td className="max-w-[240px] truncate px-3 py-2 font-semibold text-slate-800" title={tx.merchant}>{tx.merchant}</td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <Badge tone={tx.type === 'expense' ? 'slate' : tx.type === 'repayment' || tx.type === 'refund' ? 'green' : 'red'}>
                          {formatTransactionType(tx.type)}
                        </Badge>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-slate-500">{tx.category}</td>
                      <td className={cn('whitespace-nowrap px-3 py-2 text-right font-extrabold tabular-nums', tx.type === 'repayment' || tx.type === 'refund' ? 'text-emerald-700' : 'text-slate-900')}>
                        {tx.type === 'repayment' || tx.type === 'refund' ? '-' : ''}{formatCents(tx.amountCents)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </div>
        )}

        {/* 渐进加载更多控制栏 */}
        {remaining > 0 && (
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <Button variant="soft" className="text-xs" onClick={() => setVisibleCount(c => c + 30)}>
              <ChevronDown size={14} />再显示 30 笔（还有 {remaining} 笔）
            </Button>
            <Button variant="ghost" className="text-xs" onClick={() => setVisibleCount(filtered.length)}>
              展开全部 {filtered.length} 笔
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function BatchCardEditorModal({ onClose }: { onClose: () => void }) {
  const { data, updateData, notify } = useLedger();
  const activeCards = data.cards.filter(c => c.status === 'active');
  const [drafts, setDrafts] = useState<Record<string, {
    cardName: string;
    creditLimit: string;
    billingDay: string;
    dueDay: string;
    annualFeeMonth: string;
    waiverRuleText: string;
  }>>(() => Object.fromEntries(activeCards.map(c => [
    c.id,
    {
      cardName: c.cardName,
      creditLimit: c.creditLimitCents > 0 ? String(c.creditLimitCents / 100) : '',
      billingDay: c.billingDay ? String(c.billingDay) : '',
      dueDay: c.dueDay ? String(c.dueDay) : '',
      annualFeeMonth: c.annualFeeMonth ? String(c.annualFeeMonth) : '',
      waiverRuleText: c.waiverRuleText ?? '',
    },
  ])));
  const [saving, setSaving] = useState(false);

  const setField = (id: string, key: keyof (typeof drafts)[string], val: string) => {
    setDrafts(prev => ({ ...prev, [id]: { ...prev[id], [key]: val } }));
  };

  async function saveAll() {
    setSaving(true);
    try {
      const nextCards = data.cards.map(c => {
        const d = drafts[c.id];
        if (!d) return c;
        const limitCents = Math.round(Number(d.creditLimit || 0) * 100);
        const annualFeeMonth = Number(d.annualFeeMonth) || undefined;
        const cleanTags = c.tags.filter(t => !t.startsWith('待补'));
        return {
          ...c,
          cardName: d.cardName.trim() || c.cardName,
          creditLimitCents: limitCents,
          billingDay: Number(d.billingDay) || undefined,
          dueDay: Number(d.dueDay) || undefined,
          annualFeeMonth,
          waiverRuleText: d.waiverRuleText.trim() || undefined,
          tags: cleanTags,
        };
      });
      await updateData({ ...data, cards: nextCards });
      notify(`已批量更新 ${activeCards.length} 张信用卡的基础资料与年费提醒`);
      onClose();
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal wide title="批量补全信用卡资料（额度 / 账单日 / 还款日 / 年费）" onClose={onClose}>
      <div className="space-y-4">
        <p className="text-xs text-slate-500">
          一次填完所有卡片的真实额度、账单日、还款日与年费月份，保存后首页还款看板与年费预警立即按紧急度红/橙/蓝自动排序提醒。
        </p>
        <div className="max-h-[420px] space-y-2.5 overflow-y-auto pr-1">
          {activeCards.map(card => {
            const d = drafts[card.id];
            if (!d) return null;
            return (
              <CardSurface key={card.id} className="p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-800">
                    {card.bankName} · 尾号 {card.last4}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                  <input className={cn(inputClass, 'col-span-2 py-1.5 text-xs')} value={d.cardName} onChange={e => setField(card.id, 'cardName', e.target.value)} placeholder="卡片全称" />
                  <input className={cn(inputClass, 'py-1.5 text-xs')} type="number" value={d.creditLimit} onChange={e => setField(card.id, 'creditLimit', e.target.value)} placeholder="额度(元)" />
                  <input className={cn(inputClass, 'py-1.5 text-xs')} type="number" min="1" max="31" value={d.billingDay} onChange={e => setField(card.id, 'billingDay', e.target.value)} placeholder="账单日(1-31)" />
                  <input className={cn(inputClass, 'py-1.5 text-xs')} type="number" min="1" max="31" value={d.dueDay} onChange={e => setField(card.id, 'dueDay', e.target.value)} placeholder="还款日(1-31)" />
                  <input className={cn(inputClass, 'py-1.5 text-xs')} type="number" min="1" max="12" value={d.annualFeeMonth} onChange={e => setField(card.id, 'annualFeeMonth', e.target.value)} placeholder="年费月(1-12)" />
                  <input className={cn(inputClass, 'col-span-2 sm:col-span-6 py-1.5 text-xs')} value={d.waiverRuleText} onChange={e => setField(card.id, 'waiverRuleText', e.target.value)} placeholder="年费与刷免规则（例如：消费满12笔免年费 / 刚性360元）" />
                </div>
              </CardSurface>
            );
          })}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button disabled={saving} onClick={() => void saveAll()}>{saving ? '正在保存…' : '保存全部卡片设置'}</Button>
        </div>
      </div>
    </Modal>
  );
}
