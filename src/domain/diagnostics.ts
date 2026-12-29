import type { SpendingAnalysis } from './analytics';
import { formatCents } from './money';
import { BENEFICIARY_LABELS } from './types';

export interface SpendingAdvice {
  severity: '关注' | '建议' | '亮点';
  title: string;
  detail: string;
}

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

const signed = (change: number) => `${change > 0 ? '+' : ''}${percent(change)}`;

export function diagnoseSpending({ comparison, nature, large, members, months, history }: SpendingAnalysis) {
  const { rigidShare, fixedShare, exceptional, baseline, subscriptions, monthlyFixedCents } = nature;
  const advice: SpendingAdvice[] = [];
  if (!comparison.amountCents) {
    return { rating: '待评估', summary: '本期还没有已确认的消费金额，请先核实流水或调整统计范围。', advice };
  }

  const flexible = nature.breakdown.find(row => row.key === 'occasional')!;
  const rising = baseline.changeRate !== null && baseline.changeCents > 0;
  const fixedHeavy = fixedShare > 0.5 || (history.fixedShare !== null && fixedShare > history.fixedShare
    && fixedShare > flexible.share && fixedShare > rigidShare - fixedShare);
  const flexHeavy = flexible.share > (history.flexibleShare ?? rigidShare);
  const exceptionalChange = comparison.changeCents - baseline.changeCents;
  const rating = fixedHeavy ? '固定负担偏重'
    : exceptional.amountCents && exceptionalChange > Math.max(0, baseline.changeCents) ? '偶发拉高'
    : flexHeavy ? '弹性偏高'
    : rising ? '日常增长偏快' : '稳健可控';
  const baselineChange = baseline.changeRate === null ? '上期无基数'
    : `较上期 ${baseline.changeRate > 0 ? '+' : ''}${percent(baseline.changeRate)}`;
  // Decompose the change, rather than attributing an increase to a large
  // purchase which might also have been present in the previous period.
  const verdict = !comparison.previousCents ? '上期缺少可比记录，暂不判断涨跌'
    : comparison.changeCents > 0 ? exceptionalChange > baseline.changeCents ? '涨幅主要来自偶然大额' : '推高账单的主要是日常基线'
    : rising ? '总额没涨，但日常开销正在加速' : '总额和日常基线均未明显走高';
  const prior = months.length === 1 ? '环比' : `较前 ${months.length} 个月`;
  const yoy = history.yearOverYear;
  const trend = [months.length !== 12 && comparison.changeRate !== null ? `${prior} ${signed(comparison.changeRate)}` : '',
    yoy.changeRate !== null ? `同比 ${signed(yoy.changeRate)}（上年同期 ${formatCents(yoy.previousCents)}${history.priorYearMonths < months.length ? `，仅 ${history.priorYearMonths} 个月有记录` : ''}）` : '上年同期无基数',
  ].filter(Boolean).join('，');
  const summary = `本期消费 ${formatCents(comparison.amountCents)}，${trend}。刚性底线占 ${percent(rigidShare)}；${exceptional.count} 笔偶然大额合计 ${formatCents(exceptional.amountCents)}（${percent(exceptional.share)}），剔除后日常基线 ${formatCents(baseline.amountCents)}（${baselineChange}）。${verdict}。`;

  const { top } = large;
  advice.push({
    severity: top.share >= 0.5 ? '关注' : '亮点', title: '大额集中度',
    detail: top.count ? `前 ${top.count} 笔占 ${percent(top.share)}，其中${top.category}最突出。${comparison.previousCents
      ? `偶然大额较上期变化 ${formatCents(exceptionalChange, true)}，可回看明细区分集中付款与日常上涨。`
      : '可对照商户明细，标出一次性支出。'}` : '本期没有达到所选金额档的消费，变化来自较小金额的累积。',
  });
  const main = subscriptions[0];
  advice.push({
    severity: fixedHeavy ? '关注' : '建议', title: '长期固定支出体检',
    detail: `月均固定 ${formatCents(monthlyFixedCents)}，占 ${percent(fixedShare)}${history.fixedShare === null ? '' : `，历史占比 ${percent(history.fixedShare)}`}。${main
      ? `先核对「${main.merchant}」近 12 个月扣费 ${main.activeMonths} 个月，本期月均 ${formatCents(main.monthlyCents)}；低频使用就关闭续费。`
      : '没有跨月重复的固定商户，检查房租、会员等是否已标为长期固定。'}`,
  });
  const gain = (row: typeof members[number]) => row.share - (row.previousShare ?? row.share);
  const fastest = [...members].sort((a, b) => gain(b) - gain(a))[0];
  const focus = gain(fastest) >= 0.1 ? fastest : members[0];
  const category = [...focus.categories].sort((a, b) => b.amountCents - a.amountCents)[0];
  const delta = gain(focus);
  advice.push({
    severity: delta >= 0.1 ? '关注' : '建议', title: '家庭支出重心',
    detail: `${BENEFICIARY_LABELS[focus.key]}占 ${percent(focus.share)}${focus.previousShare === null ? '' : `，较上期 ${delta > 0 ? '+' : ''}${(delta * 100).toFixed(1)} 个百分点`}。先核对其中的${category.key} ${formatCents(category.amountCents)}，区分一次性需求与下月仍要支付的项目。`,
  });
  advice.push({
    severity: history.monthly.changeRate === null ? '建议' : history.monthly.changeCents > 0 ? '关注' : '亮点', title: '近两年自身基线',
    detail: history.monthly.changeRate === null ? '本期之前的 24 个月没有可比记录，补录历史流水后可对照月均支出。'
      : `本期月均 ${formatCents(history.monthly.amountCents)}，较此前 24 个月中有记录的 ${history.observedMonths} 个月均值 ${formatCents(history.monthly.previousCents)} 变化 ${signed(history.monthly.changeRate)}。偶然消费占比从 ${percent(history.flexibleShare!)} 变为 ${percent(flexible.share)}。`,
  });
  return { rating, summary, advice };
}
