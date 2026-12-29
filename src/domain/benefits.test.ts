import { expect, it } from 'vitest';
import { DEMO_DATA, DEMO_TODAY } from '../storage/demoData';
import { benefitStatus, useBenefit } from './benefits';

const item = DEMO_DATA.cardBenefits![0];

it('assigns the closest inclusive 7/30/90 day window to unused benefits only', () => {
  for (const [days, reminder] of [[-1, undefined], [0, 7], [7, 7], [8, 30], [30, 30], [31, 90], [90, 90], [91, undefined]] as const) {
    const expiresAt = new Date(Date.parse(DEMO_TODAY) + days * 86400000).toISOString().slice(0, 10);
    expect(benefitStatus({ ...item, expiresAt }, DEMO_TODAY).reminder).toBe(reminder);
  }
  expect(benefitStatus({ ...item, usedCount: item.totalCount }, DEMO_TODAY)).toMatchObject({ remaining: 0, reminder: undefined });
});

it('freezes the perceived saving per use and rejects duplicate, expired or exhausted uses', () => {
  const next = useBenefit(DEMO_DATA, item.id, DEMO_TODAY, 'use');
  expect(next.cardRewards!.slice(-1)[0]).toMatchObject({ date: DEMO_TODAY, amountCents: 6500, cardId: item.cardId });
  expect(benefitStatus(next.cardBenefits![0], DEMO_TODAY)).toMatchObject({ remaining: 2, potentialCents: 13000 });
  expect(item.usedCount).toBe(1);
  expect(() => useBenefit(next, item.id, DEMO_TODAY, 'use')).toThrow();
  expect(() => useBenefit(next, item.id, '2027-01-01', 'again')).toThrow();
  expect(() => useBenefit(next, 'film', DEMO_TODAY, 'again')).toThrow();
  expect(() => benefitStatus({ ...item, usedCount: -1 }, DEMO_TODAY)).toThrow();
});
