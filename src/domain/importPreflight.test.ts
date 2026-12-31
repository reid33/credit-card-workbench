import { describe, expect, it } from 'vitest';
import { documentNeedsReview, EMPTY_LEDGER, getBatchRevocationDependencies, importImpact, importStatementSummary, parseImportedRows, parseImportSource,
  remapMerchant, rowsToTransactions, runImportPreflight, selectImportDocuments,
  type Card, type ImportDocument, type LedgerData, type RawImportedRow, type Statement, type Transaction } from './index';

const today = '2026-03-15';
const card: Card = {
  id: 'a', bankName: '星海银行', cardName: '星海卡', last4: '1001', status: 'active',
  creditLimitCents: 120000, tags: [], themeColor: '#123456',
};
const other: Card = { ...card, id: 'b', last4: '1002' };
const auto: Card = { ...card, id: 'c', last4: '1003', tags: ['邮箱自动建卡'] };
const statement: Statement = {
  id: 'statement', cardId: card.id, statementPeriod: '2026-03', statementBalanceCents: 218000,
  minimumPaymentCents: 0, dueDate: '2026-04-01', coverageStatus: 'summary_only',
};
const summary = { cardId: card.id, period: '2026-03', balanceCents: 210000 };

function row(id: string, patch: Partial<Transaction> = {}): Transaction {
  return { id, cardId: card.id, transactionDate: today, statementPeriod: '2026-03', merchant: '书店', amountCents: 1200,
    type: 'expense', category: '其他', sourceStatus: 'imported', reviewStatus: 'auto_pass', ...patch };
}

const rows = (count: number, merchant = '书店', cardId = card.id) => Array.from({ length: count }, (_, i) =>
  row(`${cardId}-${merchant}-${i}`, { cardId, merchant, amountCents: 1000 + i }));
const ledger = (patch: Partial<LedgerData> = {}): LedgerData => ({ ...EMPTY_LEDGER, cards: [card], ...patch });

describe('import integrity', () => {
  it('retains file line numbers and reasons without coercing invalid dates or foreign currency into CNY', () => {
    const { settings } = EMPTY_LEDGER;
    const raw: RawImportedRow[] = [
      { 日期: '2024/2/29', 金额: '100/CNY', 商户: '书店' }, { 日期: '2026-02-30', 金额: '12' },
      { 日期: '', 金额: '' }, { 日期: today, 金额: '100/USD' }, { 日期: today, 金额: '1.23/RMB', 商户: '茶馆' },
    ];
    expect(() => parseImportedRows([raw[1]], settings)).toThrow(/日历日期/);
    expect(() => parseImportedRows([raw[3]], settings)).toThrow(/人民币/);
    expect(() => parseImportedRows([{ 日期: today, 金额: '100', 币种: 'HKD' }], settings)).toThrow(/币种/);
    const { rows: parsed, failures } = parseImportSource(raw, settings, '明细.csv', [], 'file', 6);
    expect(parsed.map(item => item.parsed.amountCents)).toEqual([10000, 123]);
    const transactions = rowsToTransactions(parsed.map(item => item.parsed), card.id, 'file', settings);
    const report = runImportPreflight(ledger(), { transactions, failures }, today);
    expect(report).toMatchObject({ okToCommit: false, summary: { totalRows: 4, newRows: 2, failedRows: 2 },
      failures: [{ rowNumber: 7, reason: expect.stringContaining('日期') }, { rowNumber: 9, reason: expect.stringContaining('币种') }] });
    expect(documentNeedsReview({ batchId: 'file', transactions }, report.issues)).toBe(true);
    expect(runImportPreflight(ledger(), { transactions: [row('bad', { transactionDate: '2026-02-30' })] }, today).hasBlocking).toBe(true);
  });

  it('pauses a mail summary with an impossible date instead of substituting a calculated due day', () => {
    const incoming = { ...importStatementSummary({ billingMonth: '2026-02', statementTotal: 58, dueDate: '2026-02-30' })!, cardId: card.id };
    const result = runImportPreflight(ledger(), { transactions: [], statements: [incoming] }, today);
    expect(result).toMatchObject({ okToCommit: false, issues: [{ code: 'INVALID_STATEMENT_DATE' }] });
    expect(documentNeedsReview({ batchId: 'mail', statement: incoming, transactions: [] }, result.issues)).toBe(true);
  });

  it('flags only the changed due date, including conflicts within a new batch', () => {
    const old = { ...summary, balanceCents: statement.statementBalanceCents, dueDate: statement.dueDate };
    const next = { ...old, dueDate: '2026-04-05' };
    const { issues } = runImportPreflight(ledger({ statements: [statement] }), { transactions: [], statements: [next] }, today);
    expect(issues).toMatchObject([{ code: 'STATEMENT_DUE_DATE_DIFF', previousDueDate: old.dueDate, dueDate: next.dueDate }]);
    expect(documentNeedsReview({ batchId: 'mail', statement: next, transactions: [] }, issues)).toBe(true);
    expect(documentNeedsReview({ batchId: 'mail', statement: old, transactions: [] }, issues)).toBe(false);
    expect(runImportPreflight(ledger(), { transactions: [], statements: [old, next] }, today).issues[0].withinBatch).toBe(true);
  });

  it('blocks transaction-only undo if the batch added a card or changed a formal statement', () => {
    const before = ledger({ statements: [statement] });
    const after = ledger({ cards: [card, auto], statements: [{ ...statement, dueDate: '2026-04-09' }] });
    const impact = importImpact(before, after);
    const batch = { id: 'batch', sourceName: '邮箱', impact, transactionIds: [], createdAt: today, fingerprint: '', status: 'active' as const };
    const result = getBatchRevocationDependencies({ ...after, importBatches: [batch] }, batch.id);
    expect(result.canRevoke).toBe(false);
    expect(result.rollbackBlocker).toMatch(/新增 1 张卡片.*覆盖 1 份正式账单/);
  });
});

describe('batch merchant column preflight', () => {
  it('blocks four unnamed purchases even after 200 good historical rows', () => {
    const result = runImportPreflight(ledger({ transactions: rows(200) }), { transactions: rows(4, '未命名商户') }, today);
    expect(result).toMatchObject({ hasBlocking: true, okToCommit: false,
      summary: { totalRows: 4, newRows: 4, duplicateRows: 0, unnamedRows: 4, statementCount: 0 },
      issues: [{ code: 'BATCH_UNNAMED_MERCHANTS', severity: 'critical', blocking: true, cardId: card.id, count: 4,
        title: expect.stringContaining(card.last4), diagnosis: expect.stringContaining('本批该卡的商户列疑似解析失败或错位'),
        suggestion: expect.stringContaining('映射') }] });
    expect(result.issues[0].samples?.[0]).toMatchObject({ transactionDate: today, amountCents: 1000, merchant: '未命名商户' });
  });

  it.each([
    [1, 1, false], [2, 2, true], [2, 4, true], [2, 5, false], [4, 9, false], [5, 25, true], [5, 26, false],
  ] as const)('checks %i missing out of %i ordinary purchases before rounding', (missing, total, blocked) => {
    const transactions = [...rows(missing, '　 '), ...rows(total - missing)];
    const result = runImportPreflight(ledger(), { transactions }, today);
    expect(result.hasBlocking).toBe(blocked);
    expect(result.okToCommit).toBe(!blocked);
    expect(result.summary.unnamedRows).toBe(missing);
  });

  it('isolates cards and ignores refunds, utility bills, advances and non-spending rows in both counts', () => {
    const transactions = [row('blank', { merchant: '' }), row('placeholder', { merchant: ' 未命名商户 ' }),
      ...rows(2), ...rows(70, '超市', other.id), row('work', { isWorkAdvance: true, merchant: '' }),
      row('refund', { type: 'refund', merchant: '' }), row('payment', { type: 'repayment' }),
      row('utility', { type: 'utility_payment' }), row('void', { type: 'excluded', merchant: '' })];
    const result = runImportPreflight(ledger({ cards: [card, other] }), { transactions }, today);
    expect(result.summary.unnamedRows).toBe(2);
    expect(result.issues).toMatchObject([{ cardId: card.id, count: 2 }]);
  });

  it('does not combine one missing merchant on each of two cards into a blocker', () => {
    const transactions = [...rows(1, ''), ...rows(1, '未命名商户', other.id)];
    expect(runImportPreflight(ledger({ cards: [card, other] }), { transactions }, today).issues).toEqual([]);
  });

  it('detects collapsed identical source rows before within-file de-duplication', () => {
    const transactions = [row('first', { merchant: '' }), row('second', { merchant: '' })];
    expect(runImportPreflight(ledger(), { transactions }, today)).toMatchObject({
      hasBlocking: true, summary: { newRows: 1, duplicateRows: 1, unnamedRows: 2 }, issues: [{ count: 2 }],
    });
  });

  it('repairs a column in one pass, re-checking signatures, category and review threshold without touching named rows', () => {
    const raw = [
      { 日期: today, 账期: '2026-02', 金额: '50', 商户: '', 对方: '书店' },
      { 日期: today, 账期: '同上', 金额: '50', 商户: '未命名商户', 对方: '咖啡店' },
      { 日期: today, 账期: '同上', 金额: '49', 商户: '超市', 对方: '不覆盖' },
    ];
    const settings = { reviewThresholdCents: 5000, thresholdComparison: '>=' as const };
    const parsed = parseImportedRows(raw, settings);
    const check = (items: typeof parsed) => runImportPreflight(ledger(), {
      transactions: rowsToTransactions(items, card.id, 'preview', settings),
    }, today);
    expect(check(parsed)).toMatchObject({ hasBlocking: true, summary: { duplicateRows: 1 } });
    const fixed = parsed.map((item, i) => remapMerchant(item, raw[i], '对方', settings, []));
    expect(check(fixed)).toMatchObject({ issues: [], summary: { newRows: 3, duplicateRows: 0 } });
    expect(rowsToTransactions(fixed, card.id, 'batch', settings)).toMatchObject([
      { merchant: '书店', category: '医疗教育', amountCents: 5000, reviewStatus: 'pending' },
      { merchant: '咖啡店', category: '餐饮', statementPeriod: '2026-02', reviewStatus: 'pending' },
      { merchant: '超市', reviewStatus: 'auto_pass' },
    ]);
    expect(parsed[0].merchant).toBe('未命名商户');
  });

  it('does not carry over a historical spike, old fee or duplicate card to ten clean rows', () => {
    const existing = ledger({ cards: [card, auto], transactions: [...rows(200, '未命名商户'), row('fee', { type: 'annual_fee' })] });
    expect(runImportPreflight(existing, { transactions: rows(10) }, today)).toMatchObject({
      hasBlocking: false, okToCommit: true, issues: [], summary: { newRows: 10, unnamedRows: 0 },
    });
  });

  it('ignores an exact replay but reports newly affected rows on an already broken card', () => {
    const old = [...rows(20, ''), row('old-fee', { type: 'annual_fee' })];
    const existing = ledger({ transactions: old });
    expect(runImportPreflight(existing, { transactions: old }, today)).toMatchObject({
      issues: [], summary: { newRows: 0, duplicateRows: 21, unnamedRows: 0 },
    });
    const result = runImportPreflight(existing, { transactions: [...old, ...rows(2, '未命名商户')] }, today);
    expect(result.issues).toMatchObject([{ code: 'BATCH_UNNAMED_MERCHANTS', count: 2 }]);
  });
});

describe('merged candidate preflight', () => {
  it('counts a purchase and same-day refund as two new rows; only exact repeats count against history and this file', () => {
    const purchase = row('expense');
    const refund = row('refund', { type: 'refund' });
    const transactions = [purchase, refund];
    expect(runImportPreflight(ledger(), { transactions }, today).summary).toMatchObject({ newRows: 2, duplicateRows: 0 });
    const result = runImportPreflight(ledger({ transactions: [purchase] }), {
      transactions: [...transactions, { ...refund, id: 'other-refund', merchant: ' 书店 ' }, row('another-card', { cardId: other.id })],
    }, today);
    expect(result.summary).toMatchObject({ totalRows: 4, newRows: 2, duplicateRows: 2 });
  });

  it('offers all active same-bank choices even for a configured new card with many rows, without changing either input', () => {
    const existing = ledger({ cards: [card, other, { ...card, id: 'old', status: 'archived' }, { ...card, id: 'unrelated', bankName: '云帆银行' }],
      transactions: rows(2) });
    const candidate = { newCards: [{ ...auto, bankName: ' 星海银行 ' }], transactions: rows(25, '小店', auto.id) };
    const before = structuredClone({ existing, candidate });
    const result = runImportPreflight(existing, candidate, today);
    expect(result).toMatchObject({ okToCommit: true, hasBlocking: false, issues: [{
      code: 'POTENTIAL_DUPLICATE_CARD', severity: 'warn', blocking: false, cardId: auto.id, count: 25,
      title: expect.stringContaining('1003'), existingCards: [{ id: card.id, last4: '1001', rowCount: 2 }, { id: other.id, last4: '1002', rowCount: 0 }],
    }] });
    expect({ existing, candidate }).toEqual(before);
  });

  it('checks summary-only auto cards but ignores archived, unrelated, manually added and pre-existing cards', () => {
    const candidate = { transactions: [], newCards: [auto] };
    expect(runImportPreflight(ledger(), candidate, today).issues[0].code).toBe('POTENTIAL_DUPLICATE_CARD');
    expect(runImportPreflight(ledger({ cards: [{ ...card, status: 'archived' }, { ...other, bankName: '云帆银行' }] }), candidate, today).issues).toEqual([]);
    expect(runImportPreflight(ledger({ cards: [card, auto] }), { transactions: [], newCards: [other, auto] }, today).issues).toEqual([]);
    expect(runImportPreflight(EMPTY_LEDGER, { transactions: [], newCards: [auto, { ...auto, id: 'second' }] }, today).issues).toEqual([]);
  });

  it('reports both amounts for the same formal card and period, ignoring identical, other-period and other-card summaries', () => {
    const existing = ledger({ statements: [statement] });
    const statements = [{ ...summary, balanceCents: 218000 }, { ...summary, period: '2026-02' }, { ...summary, cardId: other.id }, summary];
    expect(runImportPreflight(existing, { transactions: [], statements }, today)).toMatchObject({
      okToCommit: true, hasBlocking: false, summary: { statementCount: 3, totalRows: 0 }, issues: [{
        code: 'STATEMENT_AMOUNT_DIFF', severity: 'warn', blocking: false, period: '2026-03', cardId: card.id,
        previousBalanceCents: 218000, balanceCents: 210000, diagnosis: expect.stringContaining('¥80.00'),
      }],
    });
    expect(existing.statements[0].statementBalanceCents).toBe(218000);
  });

  it('does not treat a missing placeholder as a formal zero or let conflicting new summaries overwrite silently', () => {
    const existing = ledger({ statements: [{ ...statement, coverageStatus: 'missing', statementBalanceCents: 0 }] });
    const candidate = { transactions: [], statements: [summary, summary] };
    expect(runImportPreflight(existing, candidate, today)).toMatchObject({ issues: [], summary: { statementCount: 1 } });
    candidate.statements.push({ ...summary, balanceCents: 218000 });
    expect(runImportPreflight(existing, candidate, today).issues).toMatchObject([{ code: 'STATEMENT_AMOUNT_DIFF', previousBalanceCents: 210000 }]);
  });

  it('warns as information at ¥49.99, not at ¥50.00, without reclassifying fees', () => {
    const transactions = [row('small', { type: 'annual_fee', amountCents: 4999 }), row('exact', { type: 'annual_fee', amountCents: 5000 }),
      row('interest', { type: 'interest', amountCents: 4999 })];
    expect(runImportPreflight(ledger(), { transactions }, today)).toMatchObject({ okToCommit: true, hasBlocking: false,
      issues: [{ code: 'BATCH_SUSPECTED_MISC_FEE', severity: 'info', blocking: false, count: 1, samples: [{ id: 'small', amountCents: 4999 }] }] });
    expect(transactions[0].type).toBe('annual_fee');
    expect(runImportPreflight(ledger(), { transactions: transactions.slice(1) }, today).issues).toEqual([]);
  });
});

describe('mail document isolation', () => {
  it('keeps a different bill on the same card healthy and excludes the entire broken document before de-duplication', () => {
    const bad = [...rows(4, '未命名商户'), row('shared')].map(item => ({ ...item, importBatchId: 'bad' }));
    const good = [...rows(200), row('shared-copy'), row('small-fee', { type: 'annual_fee' })]
      .map(item => ({ ...item, importBatchId: 'good' }));
    const docs: ImportDocument[] = [
      { batchId: 'bad', transactions: bad, statement: summary },
      { batchId: 'good', transactions: good, statement: { ...summary, period: '2026-02' } },
    ];
    const check = (items: ImportDocument[]) => runImportPreflight(ledger(), {
      transactions: items.flatMap(doc => doc.transactions), statements: items.flatMap(doc => doc.statement ?? []),
    }, today);
    const report = check(docs);
    expect(report.issues).toMatchObject([
      { code: 'BATCH_UNNAMED_MERCHANTS', batchId: 'bad', count: 4 }, { code: 'BATCH_SUSPECTED_MISC_FEE', batchId: 'good' },
    ]);
    expect(report.summary.duplicateRows).toBe(1);
    const healthy = docs.filter(doc => !documentNeedsReview(doc, report.issues));
    expect(healthy).toEqual([docs[1]]);
    expect(check(healthy)).toMatchObject({ okToCommit: true, summary: { newRows: 202, duplicateRows: 0, statementCount: 1 } });
    const selected = selectImportDocuments(ledger(), [], healthy);
    expect(selected.transactions).toEqual(good);
    expect(selected.statements).toEqual([docs[1].statement]);
  });

  it('does not leak cards, limits or summaries from cancelled or skipped sources, and preserves large-payment review', () => {
    const existing = ledger({ cards: [{ ...card, creditLimitCents: 0 }], settings: { reviewThresholdCents: 10000, thresholdComparison: '>=' } });
    const proposed = [{ ...auto, creditLimitCents: 0 }];
    const raw = [{ 日期: today, 金额: '100', 商户: '超市', 类型: '消费' }, { 日期: today, 金额: '100', 商户: '超市', 类型: '退款' }];
    const transactions = rowsToTransactions(parseImportedRows(raw, existing.settings), card.id, 'accepted', existing.settings);
    const paused = { batchId: 'paused', transactions: [row('old')], statement: { ...summary, cardId: auto.id }, creditLimitCents: 90000 };
    const accepted = { batchId: 'accepted', transactions, creditLimitCents: 50000 };
    const before = structuredClone({ existing, proposed, paused, accepted });
    expect(selectImportDocuments(existing, proposed, [])).toEqual({
      cards: existing.cards, createdCount: 0, transactions: [], statements: [], duplicateRows: 0,
    });
    const partial = selectImportDocuments(existing, proposed, [accepted]);
    expect(partial).toMatchObject({ createdCount: 0, statements: [], cards: [{ id: card.id, creditLimitCents: 50000 }],
      transactions: [{ type: 'expense', reviewStatus: 'pending' }, { type: 'refund', reviewStatus: 'auto_pass' }] });
    const all = selectImportDocuments(existing, proposed, [paused, accepted]);
    expect(all).toMatchObject({ createdCount: 1, statements: [paused.statement],
      cards: [{ id: card.id, creditLimitCents: 90000 }, { id: auto.id, creditLimitCents: 90000 }] });
    expect({ existing, proposed, paused, accepted }).toEqual(before);
  });

  it('pauses only the affected summary-only card or period and rechecks conflicts after a card choice', () => {
    const existing = ledger({ statements: [statement] });
    const incoming = { ...summary, cardId: auto.id };
    const report = runImportPreflight(existing, { newCards: [auto], statements: [incoming], transactions: [] }, today);
    const pending = (item: typeof summary, issues = report.issues) => documentNeedsReview({ batchId: 'summary', statement: item, transactions: [] }, issues);
    expect(pending(incoming)).toBe(true);
    expect(pending(summary)).toBe(false);
    const merged = runImportPreflight(existing, { transactions: [], statements: [summary] }, today);
    expect(merged.issues).toMatchObject([{ code: 'STATEMENT_AMOUNT_DIFF' }]);
    expect(pending(summary, merged.issues)).toBe(true);
    expect(pending({ ...summary, balanceCents: statement.statementBalanceCents }, merged.issues)).toBe(false);
    expect(pending({ ...summary, period: '2026-02' }, merged.issues)).toBe(false);
    expect(pending(incoming, merged.issues)).toBe(false);
  });
});
