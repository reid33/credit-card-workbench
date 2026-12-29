import { compareSpending, personalExpenses, type SpendingOptions } from './analytics';
import { periodMonths } from './calculations';
import { sumCents } from './money';
import { BENEFICIARY_LABELS, CAR_CATEGORIES, type LedgerData, type PhysicalSubject, type Transaction } from './types';

export const physicalSubjects = (data: LedgerData) => [{ id: 'car', name: '我的爱车' }, ...(data.subjects ?? [])];

export function addSubject(data: LedgerData, subject: PhysicalSubject): LedgerData {
  const name = subject.name.trim();
  if (!name || !subject.id) throw new Error('请填写主体名称');
  if (Object.keys(BENEFICIARY_LABELS).includes(subject.id) || Object.values(BENEFICIARY_LABELS).includes(name)
    || physicalSubjects(data).some(item => item.id === subject.id || item.name === name)) throw new Error('主体已存在');
  return { ...data, subjects: [...(data.subjects ?? []), { ...subject, name }] };
}

const total = (rows: Transaction[]) => sumCents(rows.map(row => row.amountCents));

export function analyzeEntities(data: LedgerData, year: number, basis: SpendingOptions['basis'] = 'gross') {
  const { effective } = personalExpenses(data, basis);
  const months = periodMonths(`${year}-12`, 12);
  const previous = periodMonths(`${year - 1}-12`, 12);
  const annualCents = total(effective.filter(row => row.transactionDate.startsWith(`${year}-`)));
  const people = Object.entries(BENEFICIARY_LABELS).map(([id, name]) => ({ id, name, physical: false }));
  const objects = physicalSubjects(data).map(item => ({ ...item, physical: true }));
  // Physical subjects overlap people. Only the six people form a partition.
  const entities = [...people, ...objects].map(subject => {
    const all = effective.filter(row => (subject.physical ? row.subjectId : row.beneficiary) === subject.id);
    const transactions = all.filter(row => row.transactionDate.startsWith(`${year}-`)).sort((a, b) => b.transactionDate.localeCompare(a.transactionDate));
    const monthly = new Map<string, number>();
    const groups = new Map<string, number>();
    for (const row of all) {
      const key = row.transactionDate.slice(0, 7);
      monthly.set(key, (monthly.get(key) ?? 0) + row.amountCents);
    }
    for (const row of transactions) {
      const label = subject.id === 'car' ? CAR_CATEGORIES[row.carCategory ?? 'other'] : row.category;
      groups.set(label, (groups.get(label) ?? 0) + row.amountCents);
    }
    const series = months.map((month, i) => ({ month, amountCents: monthly.get(month) ?? 0, previousCents: monthly.get(previous[i]) ?? 0 }));
    const amount = total(transactions);
    const categories = [...groups].map(([label, amountCents]) => ({ label, amountCents, share: amount ? amountCents / amount : 0 }))
      .sort((a, b) => b.amountCents - a.amountCents);
    return { ...subject, transactions, categories, series, lifetimeCents: total(all), share: annualCents ? amount / annualCents : 0,
      ...compareSpending(amount, sumCents(series.map(point => point.previousCents))) };
  });
  return { annualCents, entities };
}
