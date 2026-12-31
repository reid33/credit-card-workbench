import { familyCashFlow } from './accounts';
import { analyzeSpending, SPENDING_TIERS } from './analytics';
import { daysUntil, feeLabel, periodMonths } from './calculations';
import { groupFees } from './dataQuality';
import { analyzeEntities } from './entities';
import { getToday, summarizeDecisions } from './ledgerFacade';
import { formatCents, sumCents } from './money';
import { repaymentCountdown } from './repaymentOverview';
import { waiverProgressUnit } from './tasks';
import { BENEFICIARY_LABELS, CATEGORIES, type LedgerData } from './types';
import { listWorkBooks, summarizeWorkLedger } from './workLedger';

type Topic = 'repayment' | 'annual_fee' | 'fees' | 'spending' | 'assets' | 'work' | 'overview';
type Highlight = { label: string; value: string };
type Action = { label: string; to: string };

const subjects = [
  ['self', /自己|本人/], ['spouse', /配偶|老婆|妻子|太太|媳妇|爱人|老公|丈夫/],
  ['child', /孩子|小孩|娃|宝宝|儿子|女儿|小朋友/], ['elder', /长辈|父母|爸妈|爸爸|妈妈|老人/],
  ['family', /家庭共用|全家共用/], ['social', /应酬|人情/], ['car', /爱车|养车|汽车|车险|车子/],
] as const;

function topicsFor(question: string): Topic[] {
  const topics: Topic[] = [];
  if (/待还|未还|没(?:有)?还|未偿|要还|需还|先还|还款|还清|还完|还了没|还多少|欠款|还欠|账单|逾期|未出账|预估待核对/.test(question)
    || (/到期/.test(question) && !/年费/.test(question))) topics.push('repayment');
  const fees = /利息|扣息|罚息|违约金|滞纳金|手续费|异常费|费用异常|收费|短信费|小额杂费|已扣.*年费|扣了.*年费|年费.*(?:异常|退回|退款|已扣)/.test(question);
  if (/刷免|免年费|差几笔|差多少笔|年费月|快扣年费/.test(question) || (!fees && /年费/.test(question))) topics.push('annual_fee');
  if (fees || /异常|费用汇总|异常扣款/.test(question)) topics.push('fees');
  if (/单位|垫付|报销|备用金|专项账本/.test(question)) topics.push('work');
  if (/资产|净值|负债|储蓄|存款|现金流|应急金|家庭(?:结余|收入|收支)/.test(question)
    || (!topics.includes('work') && /收入|收支|结余/.test(question))) topics.push('assets');
  if (/消费|大额|大笔|花了|花费|花在|花哪|花钱|花多少|花销|开销|开支|人物|主体|家人|家庭成员/.test(question)
    || (!topics.includes('work') && /支出/.test(question)) || subjects.some(([, re]) => re.test(question))) topics.push('spending');
  return topics.length ? topics : ['overview'];
}

export function isAdvisorQuestion(input: string) {
  const text = input.normalize('NFKC').trim();
  if (/\?|哪些|哪几|哪张|多少|几笔|几张|怎么|如何|为什么|分析|建议|帮我看|查询|帮我查|查一下|查查|^查|汇总|总结|概览|呢$|吗$/.test(text)) return true;
  if (/算在|算到|归到|归为|算作|划入|划到|计入|转入|标记为|设为|改为|记一笔/.test(text)) return false;
  if (/还有|花在哪|花在谁|什么时候|继续|具体说/.test(text)) return true;
  // A spoken amount takes precedence over nouns such as 消费、报销 or 还款.
  return !/\d/.test(text.replace(/\d{4}年/g, '')) && !topicsFor(text).includes('overview');
}

const periodPattern = /今年|本年|年度|去年|上年|本月|这个月|当月|这月|上个月|上月|[1-9]\d{3}年|最近|近期/;

// Only inherit a missing topic or period. A new question about a different area
// should not implicitly authorize sending the previous area's financial data.
export function advisorQuestionInContext(question: string, history: readonly { question: string }[]) {
  let context = '';
  for (const { question: current } of [...history, { question }]) {
    const topics = topicsFor(current);
    const period = context.match(periodPattern)?.[0];
    if (context && topics.includes('overview') && !/概览|总览|综合|整体/.test(current)
      && /那|呢|它|这|其中|上面|继续|分别|具体|为什么|怎么|建议|分析|多少|哪|几|去年|上月|本月|今年/.test(current)) {
      context = `${periodPattern.test(current) ? context.replace(periodPattern, '') : context} ${current}`;
    } else if (period && !periodPattern.test(current) && topics.some(topic => topicsFor(context).includes(topic))) {
      context = `${period} ${current}`;
    } else {
      context = current;
    }
  }
  return context;
}

function reportPeriod(today: string, question: string) {
  const current = today.slice(0, 7);
  const monthly = /本月|这个月|当月|这月|上个月|上月/.test(question);
  const year = question.match(/([1-9]\d{3})年/)?.[1] ?? String(Number(today.slice(0, 4)) - Number(/去年|上年/.test(question)));
  const month = /上个月|上月/.test(question) ? periodMonths(current, 2)[0] : year + current.slice(4);
  return { month, year: month.slice(0, 4), monthly, annual: /今年|本年|年度|去年|上年|\d{4}年/.test(question) };
}

const reference = (prefix: 'C' | 'W', index: number) => `${prefix}${String(index + 1).padStart(2, '0')}`;

export function restoreAdvisorRefs(text: string, cardRefMap: Record<string, string>, data: LedgerData) {
  const books = listWorkBooks(data);
  return text.replace(/[CW]\d{2,}/g, ref => (ref[0] === 'C' ? cardRefMap[ref] : books[Number(ref.slice(1)) - 1]?.name) ?? ref);
}

/** Only `brief` is model context. Never serialize a domain row, free-text field,
 * task description, navigation URL or the local display-name map into it. */
export function buildLedgerBriefForAi(data: LedgerData, today: string, question: string) {
  const topics = topicsFor(question);
  const overview = topics.includes('overview');
  const { facts: ledger, coverage, decisions } = getToday(data, today);
  const { month, year, monthly, annual } = reportPeriod(today, question);
  const cardRefMap: Record<string, string> = {};
  const refs = new Map(data.cards.map((card, i) => {
    const ref = reference('C', i);
    const name = `${card.bankName} ${card.cardName}`.trim();
    cardRefMap[ref] = (card.last4 ? name.split(card.last4).join('').trim() : name) || ref;
    return [card.id, ref];
  }));
  const facts: string[] = [];
  const highlights: Highlight[] = [];
  const suggestedRoutes: Action[] = [];
  function metric(label: string, value: string) { highlights.push({ label, value }); }
  function route(label: string, to: string) {
    if (!suggestedRoutes.some(item => item.to === to)) suggestedRoutes.push({ label, to });
  }

  if (overview || topics.includes('repayment')) {
    const report = ledger.repayment;
    const open = report.cards.filter(row => row.knownRemainingCents > 0);
    const known = formatCents(report.knownRemainingCents);
    const projected = formatCents(report.projectedRemainingCents);
    facts.push(`正式账单有 ${open.length} 张卡未还清，正式账单总待还 ${known}。另有 ${report.projectedCount} 张卡预估待核对 ${projected}。本期待还合计（含预估）${formatCents(report.totalDueCents)}。`);
    metric('正式待还', known);
    metric('预估待核对', projected);
    for (const row of open.filter(row => row.card.status === 'archived')) {
      facts.push(`已归档卡 ${refs.get(row.card.id)} 仍有正式待还 ${formatCents(row.knownRemainingCents)}，已计入总额。`);
    }
    if (coverage.empty) facts.push('账本为空，请先导入银行账单。');
    else if (coverage.stale || coverage.incomplete) facts.push('账单数据过期或覆盖不完整，以上仅为已知范围，请更新核对。');
    if (!overview) {
      metric('未还清卡片', `${open.length} 张`);
      for (const row of open) {
        const due = row.formalNearestDueDate;
        const deadline = due && /^\d{4}-\d{2}-\d{2}$/.test(due)
          ? `，最近到期日 ${due}（${repaymentCountdown(row.formalDaysLeft).statusLabel}）` : '';
        const nearest = row.openStatements.length > 1 ? `，其中最近一期 ${formatCents(row.openStatements[0].remainingCents)}` : '';
        facts.push(`正式待还 ${refs.get(row.card.id)}：${formatCents(row.knownRemainingCents)}${nearest}${deadline}。`);
      }
      for (const row of report.cards) {
        const estimate = row.projectedStatement;
        if (!estimate) continue;
        facts.push(`预估待核对 ${refs.get(row.card.id)}：${formatCents(estimate.balanceCents)}，预计到期日 ${estimate.dueDate}（${repaymentCountdown(row.projectedDaysLeft, true).statusLabel}）。`);
      }
      metric('未出账消费', formatCents(report.unbilledSpendCents));
    }
    route('查看账单与还款', '/cards?tab=statements');
  }

  if (overview || topics.includes('annual_fee')) {
    const reminders = new Set(decisions.filter(item => item.kind === 'waiver').map(item => item.cardId));
    const calendar = ledger.annualFees;
    const unset = calendar.unset.length;
    if (overview) {
      facts.push(`当前有 ${decisions.length} 项待办。`);
      for (const [priority, group] of Object.entries(summarizeDecisions(decisions))) {
        const items = Object.entries(group).map(([label, count]) => `${label} ${count} 项`);
        if (items.length) facts.push(`${priority} ${items.join('、')}。`);
      }
      const differences = decisions.filter(item => item.kind === 'reconcile');
      if (differences.length) facts.push(`银行对账差额绝对值合计 ${formatCents(sumCents(differences.map(row => row.amountCents ?? 0)))}。`);
      if (decisions.length) route('处理今日重点', decisions[0].targetRoute);
      const critical = ledger.dataQuality.filter(issue => issue.severity === 'critical').length;
      if (critical) facts.push(`有 ${critical} 项严重数据质量问题，请检查账单导入列。`);
    } else {
      const soon = calendar.urgent.length;
      facts.push(`本月或下月预计到年费月的有 ${soon} 张卡。刷免按人工进度核算，实际扣费以银行为准。`);
      metric('本月 / 下月年费节点', `${soon} 张`);
      metric('刷免未达标提醒', `${reminders.size} 项`);
    }
    facts.push(`在用卡中有 ${unset} 张未设年费月。`);
    metric('未设年费月', `${unset} 张`);
    for (const { card, headline, monthsLeft, missingMonth } of calendar.rows) {
      const ref = refs.get(card.id);
      // Only the generated badge is safe for the model; detail may contain the raw bank rule.
      if (headline.status === 'lifetime_free') {
        if (!overview && card.status === 'active') facts.push(`${ref} ${headline.badge}。`);
        continue;
      }
      const progress = headline.gap === null ? undefined : card.waiverManualProgress;
      if (!progress && (overview || card.status === 'archived')) continue;
      const when = monthsLeft === 0 ? '本月' : monthsLeft === 1 ? '下月' : '';
      const date = missingMonth ? '年费月份未设置' : when ? `${when}（${card.annualFeeMonth} 月）` : `预计 ${card.annualFeeMonth} 月`;
      if (!progress) {
        facts.push(`${ref} ${date}，${headline.badge}。`);
        continue;
      }
      // Keep both yuan amounts independently maskable by the privacy formatter.
      const unit = waiverProgressUnit(card);
      const completed = `${progress.completed.toLocaleString('zh-CN')}${unit === '元' ? ' 元' : ''}`;
      const summary = `${ref} 刷免进度 ${completed}/${progress.target.toLocaleString('zh-CN')} ${unit}`;
      if (card.status === 'archived') {
        facts.push(`${summary}（已归档）。`);
        continue;
      }
      const conclusion = headline.status === 'waived' ? '已达标' : headline.badge;
      facts.push(`${summary}，${date}，${conclusion}${reminders.has(card.id) ? '，请优先核对' : ''}。`);
    }
    route('查看卡片与年费', '/cards');
  }

  if (topics.includes('fees')) {
    const recent = !monthly && !annual && /最近|近期/.test(question);
    const period = monthly ? month : annual ? year : '';
    const types = ['interest', 'late_fee', 'annual_fee', 'installment_fee'] as const;
    const rows = ledger.feeRows.filter(row => row.transactionDate <= today
      && row.transactionDate.startsWith(period) && (!recent || daysUntil(row.transactionDate, today) < 90));
    const total = (items: typeof rows) => sumCents(items.map(item => item.amountCents));
    const { pending: unresolved, history, recovered } = groupFees(rows);
    const range = recent ? '近 90 天' : period || '截至今天';
    facts.push(`${range}异常费用共 ${rows.length} 笔，合计 ${formatCents(total(rows))}。待处理 ${unresolved.length} 笔，合计 ${formatCents(total(unresolved))}。已解决未退款 ${formatCents(total(history))}，已退回或豁免 ${formatCents(total(recovered))}。`);
    metric('待处理费用', formatCents(total(unresolved)));
    metric('扣除退回后费用', formatCents(total(rows) - total(recovered)));
    for (const type of types) {
      const group = rows.filter(row => row.type === type);
      if (!group.length) continue;
      const pending = unresolved.filter(row => row.type === type);
      const cards = [...new Set(pending.map(row => refs.get(row.cardId)).filter(Boolean))];
      const status = pending.length ? `待处理 ${formatCents(total(pending))}${cards.length ? `（${cards.join('、')}）` : ''}` : '已处理';
      facts.push(`${feeLabel(type)} ${group.length} 笔 ${formatCents(total(group))}，${status}。`);
    }
    route('核对异常费用', '/cards');
  }

  if (overview || (topics.includes('fees') && !monthly && !annual && !/最近|近期/.test(question))) {
    const { recoverableAnnualFees, suspectedMiscFees, recurringInterestRisks } = ledger.fees;
    if (recoverableAnnualFees.length) {
      const amount = sumCents(recoverableAnnualFees.map(row => row.amountCents));
      facts.push(`未退回大额年费 ${recoverableAnnualFees.length} 笔，合计 ${formatCents(amount)}，可致电银行核对能否退回。`);
    }
    if (suspectedMiscFees.length) facts.push(`另有 ${suspectedMiscFees.length} 笔疑似小额杂费，请核对原文，不计入大额年费。`);
    for (const risk of recurringInterestRisks) facts.push(`${refs.get(risk.cardId) ?? '未关联卡片'}：${risk.diagnosis}`);
  }

  if (topics.includes('spending')) {
    const period = monthly ? month : `${year} 年`;
    const view = monthly ? 'month' : 'year';
    const threshold = /关注消费|300\s*元/.test(question) ? SPENDING_TIERS.attention : SPENDING_TIERS.significant;
    const report = analyzeSpending(data, { month, view, basis: 'net', threshold: { reviewThresholdCents: threshold, thresholdComparison: '>' } });
    const large = /大额|大笔|关注消费/.test(question);
    const matched = subjects.filter(([, re]) => re.test(question)).map(([id]) => id);
    const people = matched.length > 0 || /人物|主体|家人|家庭成员/.test(question);
    const net = formatCents(report.comparison.amountCents);
    facts.push(`${period} 已确认净消费 ${net}（扣除关联退款，剔除单位垫付）。`);
    metric(`${period} 净消费`, net);
    if (large) {
      const amount = formatCents(report.large.amountCents);
      facts.push(`单笔超过 ${formatCents(threshold)} 的大额消费共 ${report.large.count} 笔，合计 ${amount}；另有 ${report.large.unverifiedCount} 笔未核实，不计入合计。`);
      metric('大额消费', amount);
      metric('已确认大额', `${report.large.count} 笔`);
    }
    if (large || !people) {
      const categories = (large ? report.large.categories : report.categories)
        .filter(row => row.count && CATEGORIES.includes(row.key))
        .map(row => `${row.key} ${formatCents(row.amountCents)}（${row.count} 笔）`);
      if (categories.length) facts.push(`${large ? '大额' : '消费'}分类：${categories.join('、')}。`);
    }
    if (people) {
      const { entities } = analyzeEntities(data, Number(year), 'net');
      for (const [id] of subjects) {
        if (matched.length && !matched.includes(id)) continue;
        const entity = entities.find(row => row.id === id)!;
        const name = id === 'car' ? '我的爱车' : BENEFICIARY_LABELS[id];
        const point = monthly ? entity.series.find(item => item.month === month)! : entity;
        facts.push(`${name}：${formatCents(point.amountCents)}，上年同期 ${formatCents(point.previousCents)}。`);
        metric(name, formatCents(point.amountCents));
      }
      if (!matched.length || (matched.includes('car') && matched.length > 1)) facts.push('爱车与人物开销可能重叠，请勿相加。');
      route('查看主体与爱车', `/entities?year=${year}&basis=net&subject=${matched[0] ?? 'car'}`);
    }
    route('查看消费分析', `/analytics?month=${month}&view=${view}&basis=net&threshold=${threshold}`);
  }

  if (overview || topics.includes('assets')) {
    const assets = ledger.assets;
    const period = annual && !monthly ? year : month;
    const flow = period === today.slice(0, 7) ? ledger.cashFlow : familyCashFlow(data, period);
    const rate = flow.savingsRate === null ? '暂无收入，无法计算' : `${(flow.savingsRate * 100).toFixed(1)}%`;
    facts.push(`当前家庭净资产 ${formatCents(assets.netWorthCents)}，总资产 ${formatCents(assets.totalAssetsCents)}，负债 ${formatCents(assets.totalLiabilitiesCents)}。`);
    facts.push(`${period} 真实收入 ${formatCents(flow.incomeCents)}，家庭净消费 ${formatCents(flow.expenseCents)}，结余 ${formatCents(flow.surplusCents)}，储蓄率：${rate}。`);
    metric('家庭净资产', formatCents(assets.netWorthCents));
    metric(`${period} 储蓄率`, rate);
    if (/应急金|建议|分析/.test(question)) facts.push(`高流动现金 ${formatCents(assets.cashCents)}。${assets.reserveAdvice}`);
    route('查看家庭资产', '/assets');
    route('查看收支', '/accounts');
  }

  if (topics.includes('work')) {
    listWorkBooks(data).forEach((book, i) => {
      const ref = reference('W', i);
      const report = summarizeWorkLedger(data, book.id);
      const opening = report.openingCents ? `期初垫付 ${formatCents(report.openingCents)}，` : '';
      facts.push(`${ref}：${opening}累计收入 ${formatCents(report.incomeCents)}，支出 ${formatCents(report.expenseCents)}，待报销 ${formatCents(report.pendingCents)}，结余 ${formatCents(report.balanceCents)}。`);
      metric(`${ref} 结余`, formatCents(report.balanceCents));
    });
    route('查看单位往来专项', '/entities?tab=work');
  }

  return { brief: { asOf: today, facts, highlights }, cardRefMap, topics, suggestedRoutes };
}

export function localAnswerFromBrief(data: LedgerData, result: ReturnType<typeof buildLedgerBriefForAi>) {
  const display = (text: string) => restoreAdvisorRefs(text, result.cardRefMap, data);
  return {
    answer: display(result.brief.facts.join('\n')),
    highlights: result.brief.highlights.map(item => ({ label: display(item.label), value: item.value })),
    actions: result.suggestedRoutes,
  };
}

export function answerLocalQuestion(data: LedgerData, today: string, question: string) {
  return localAnswerFromBrief(data, buildLedgerBriefForAi(data, today, question));
}
