import { describe, expect, it } from 'vitest';
import { DEMO_DATA } from '../storage/demoData';
import { analyzeSpending } from './analytics';
import { categoryRules, confirmCategory } from './categoryLearner';
import { addSubject, analyzeEntities } from './entities';
import { parseImportedRows, rowsToTransactions } from './importers';
import { CAR_CATEGORIES, EMPTY_LEDGER, type Transaction } from './types';

describe('people and physical subjects', () => {
  it('reconciles six people with annual spend, and compares 12 car months without double counting', () => {
    const { annualCents, entities } = analyzeEntities(DEMO_DATA, 2026, 'net');
    const people = entities.filter(row => !row.physical);
    expect(people).toHaveLength(6);
    expect(people.reduce((sum, row) => sum + row.amountCents, 0)).toBe(annualCents);
    expect(annualCents).toBe(analyzeSpending(DEMO_DATA, { month: '2026-12', view: 'year', basis: 'net' }).comparison.amountCents);
    const social = people.find(row => row.id === 'social')!;
    expect(Math.min(social.amountCents, social.previousCents)).toBeGreaterThan(0);
    const car = entities.find(row => row.id === 'car')!;
    expect(car.series).toHaveLength(12);
    expect(car.series.every(month => month.amountCents && month.previousCents)).toBe(true);
    expect(car.lifetimeCents).toBe(car.previousCents + car.amountCents);
    expect(car.series.reduce((sum, row) => sum + row.previousCents, 0)).toBe(car.previousCents);
    expect(new Set(car.categories.map(row => row.label))).toEqual(new Set(Object.values(CAR_CATEGORIES)));
    expect(car.categories.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(1);
  });

  it('learns social and car subcategories across backfill, import and reassignment to a custom object', () => {
    const row: Transaction = { id: 'a', merchant: '模拟商户', type: 'expense', amountCents: 3399, cardId: 'card',
      transactionDate: '2026-12-30', statementPeriod: '2027-01', category: '其他', reviewStatus: 'confirmed', sourceStatus: 'imported' };
    const data = addSubject({ ...EMPTY_LEDGER, transactions: [row, { ...row, id: 'b' }] }, { id: 'bike', name: '通勤车' });
    const fields = { beneficiary: 'social', subjectId: 'car', carCategory: 'parking' } as const;
    const rules = confirmCategory(data, 'a', '出行交通', { id: 'r', matchType: 'exact', pattern: row.merchant, createdAt: '' }, true, fields);
    expect(rules.transactions[1]).toMatchObject(fields);
    const preview = parseImportedRows([{ 日期: '2026-12-30', 商户: row.merchant, 金额: '20' }], data.settings, 'paste', categoryRules(rules));
    expect(rowsToTransactions(preview, 'card', 'batch', data.settings, () => 'c')[0]).toMatchObject(fields);
    const edited = confirmCategory(rules, 'a', '出行交通', undefined, false, { subjectId: 'bike' });
    expect(edited.transactions[0].carCategory).toBeUndefined();
    expect(analyzeEntities(edited, 2026).entities.find(item => item.id === 'bike')?.series[11].amountCents).toBe(3399);
    expect(() => addSubject(edited, { id: 'car', name: '重复主体' })).toThrow();
  });
});
