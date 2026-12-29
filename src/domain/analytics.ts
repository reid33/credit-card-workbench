import { isConfirmedExpense, isOverReviewThreshold, periodMonths } from './calculations';
import { CATEGORIES, type AppSettings, type Category, type LedgerData, type Transaction } from './types';

export type SpendingView = 'month' | 'year' | 'six' | 'twelve';
export interface SpendingOptions {
  month: string; // YYYY-MM; in the annual view this also sets the YTD cutoff.
  view: SpendingView;
  basis: 'gross' | 'net';
  cardId?: string;
  category?: Category;
  threshold?: AppSettings;
}

export function compareSpending(amountCents: number, previousCents: number) {
  const changeCents = amountCents - previousCents;
  return { amountCents, previousCents, changeCents, changeRate: previousCents ? changeCents / previousCents : null };
}

const total = (rows: Transaction[]) => rows.reduce((sum, row) => sum + row.amountCents, 0);
const byAmount = (a: { amountCents: number }, b: { amountCents: number }) => b.amountCents - a.amountCents;
const monthOf = (row: Transaction) => row.transactionDate.slice(0, 7);
const dateOf = (row: Transaction) => row.transactionDate;
const categoryOf = (row: Transaction) => row.category;
const cardOf = (row: Transaction) => row.cardId;
const daysInMonth = (month: string) => {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number, 0)).getUTCDate();
};

// Resolve both allocation limits before filtering by date/card. A refund may be
// outside the visible window and must reduce only its original expense.
function netExpenses(data: LedgerData) {
  const refunds = new Map<string, number>();
  const remaining = new Map<string, number>();
  for (const row of data.transactions) {
    if (row.type === 'refund') refunds.set(row.id, row.amountCents);
    if (isConfirmedExpense(row)) remaining.set(row.id, row.amountCents);
  }
  for (const { expenseTransactionId, refundTransactionId, amountCents } of data.refundAllocations) {
    const expense = remaining.get(expenseTransactionId) ?? 0;
    const refund = refunds.get(refundTransactionId) ?? 0;
    const applied = Math.min(expense, refund, amountCents);
    if (applied > 0) {
      remaining.set(expenseTransactionId, expense - applied);
      refunds.set(refundTransactionId, refund - applied);
    }
  }
  return remaining;
}

function groupBy<K extends string>(rows: Transaction[], keyOf: (row: Transaction) => K) {
  const groups = new Map<K, Transaction[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

function summarize(rows: Transaction[], parentCents: number, parentCount: number) {
  const amountCents = total(rows);
  const count = rows.length;
  return {
    amountCents, count,
    share: parentCents ? amountCents / parentCents : 0,
    countShare: parentCount ? count / parentCount : 0,
    averageCents: count ? Math.round(amountCents / count) : 0,
  };
}

function distribution<K extends string>(rows: Transaction[], keyOf: (row: Transaction) => K, keys?: readonly K[]) {
  const groups = groupBy(rows, keyOf);
  const sum = total(rows);
  return (keys ?? [...groups.keys()]).map(key => ({ key, ...summarize(groups.get(key) ?? [], sum, rows.length) }));
}

// ¥300 belongs to the second band so the top two match the default > ¥300 rule.
const bands = ['under100', 'to300', 'to1000', 'over1000'] as const;
function bandOf({ amountCents }: Transaction) {
  if (amountCents < 10000) return bands[0];
  if (amountCents <= 30000) return bands[1];
  return amountCents <= 100000 ? bands[2] : bands[3];
}

function merchants(rows: Transaction[]) {
  const sum = total(rows);
  const all = [...groupBy(rows, row => row.merchant)].map(([key, items]) => ({
    key, ...summarize(items, sum, rows.length),
    category: distribution(items, categoryOf).sort(byAmount)[0].key,
  }));
  return {
    amount: [...all].sort((a, b) => byAmount(a, b) || b.count - a.count).slice(0, 10),
    frequency: all.sort((a, b) => b.count - a.count || byAmount(a, b)).slice(0, 10),
  };
}

function timeline(rows: Transaction[], keys: string[], daily = false) {
  const groups = groupBy(rows, daily ? dateOf : monthOf);
  const sum = total(rows);
  return keys.map(key => {
    const items = groups.get(key) ?? [];
    const composition = Object.fromEntries(distribution(items, categoryOf).map(item => [item.key, item.amountCents]));
    return { key, ...summarize(items, sum, rows.length), composition };
  });
}

function timeKeys(months: string[]) {
  if (months.length !== 1) return months;
  return Array.from({ length: daysInMonth(months[0]) }, (_, i) => `${months[0]}-${String(i + 1).padStart(2, '0')}`);
}

function inPeriod(months: string[]) {
  return (row: Transaction) => monthOf(row) >= months[0] && monthOf(row) <= months[months.length - 1];
}

export function analyzeSpending(data: LedgerData, options: SpendingOptions) {
  const { view, month, cardId, basis, category, threshold = data.settings } = options;
  const length = view === 'month' ? 1 : view === 'six' ? 6 : 12;
  const end = view === 'year' ? `${month.slice(0, 4)}-12` : month;
  const periods = periodMonths(end, length * 2);
  const months = periods.slice(length);
  const previousMonths = periods.slice(0, length);
  const daily = view === 'month';
  const keys = timeKeys(months);
  const net = basis === 'net' ? netExpenses(data) : undefined;
  const expenses = data.transactions.filter(row => row.type === 'expense' && (!cardId || row.cardId === cardId));
  const confirmed = expenses.filter(isConfirmedExpense);
  // A fully reversed purchase has no remaining spend, including for frequency and ticket size.
  const effective = net ? confirmed.map(row => ({ ...row, amountCents: net.get(row.id)! })).filter(row => row.amountCents > 0) : confirmed;
  const current = effective.filter(inPeriod(months));
  const previous = effective.filter(inPeriod(previousMonths));
  const cardIds = new Set(current.map(cardOf));
  for (const card of data.cards) {
    if (cardId ? card.id === cardId : card.status === 'active') cardIds.add(card.id);
  }
  const comparison = compareSpending(total(current), total(previous));
  const days = months.reduce((sum, key) => sum + daysInMonth(key), 0);
  const cutoff = Number(month.slice(5));
  const ytd = view === 'year' ? compareSpending(
    total(current.filter(inPeriod(months.slice(0, cutoff)))),
    total(previous.filter(inPeriod(previousMonths.slice(0, cutoff)))),
  ) : undefined;

  const priorSeries = timeline(previous, timeKeys(previousMonths), daily);
  const series = timeline(current, keys, daily).map((point, index) => {
    const prior = priorSeries[index];
    return { ...point, previousKey: prior?.key, previousCents: prior?.amountCents ?? null };
  });
  const priorCategories = groupBy(previous, categoryOf);
  const categories = distribution(current, categoryOf, CATEGORIES).map(item => ({
    ...item, ...compareSpending(item.amountCents, total(priorCategories.get(item.key) ?? [])),
  })).sort(byAmount);
  const detailMonths = daily ? periodMonths(month, 6) : months;
  const detail = category ? {
    category,
    series: timeline(effective.filter(inPeriod(detailMonths)).filter(row => row.category === category), detailMonths),
    merchants: merchants(current.filter(row => row.category === category)).amount,
  } : undefined;

  const isLarge = (row: Transaction) => isOverReviewThreshold(row.amountCents, threshold);
  const large = current.filter(isLarge);
  const unverified = expenses.filter(inPeriod(months)).filter(row => !isConfirmedExpense(row) && isLarge(row));
  return {
    months, previousMonths, comparison, ytd, days, count: current.length,
    dailyAverageCents: Math.round(comparison.amountCents / days),
    highest: current.reduce<Transaction | undefined>((max, row) => !max || row.amountCents > max.amountCents ? row : max, undefined),
    series, categories, detail,
    cards: distribution(current, cardOf, [...cardIds]).sort(byAmount),
    bands: distribution(current, bandOf, bands),
    merchants: merchants(current),
    large: {
      ...summarize(large, comparison.amountCents, current.length),
      categories: distribution(large, categoryOf).sort(byAmount),
      cards: distribution(large, cardOf).sort(byAmount),
      months: timeline(large, months),
      daily: daily ? timeline(large, keys, true) : [],
      transactions: [...large, ...unverified].sort(byAmount),
      unverifiedCount: unverified.length,
    },
  };
}

export type SpendingAnalysis = ReturnType<typeof analyzeSpending>;
