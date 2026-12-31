import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { withJournal } from '../src/domain/journal';
import type { Transaction } from '../src/domain/types';
import { DEMO_DATA, DEMO_TODAY, emptyLedger } from '../src/storage/demoData';
import { startHttpServer } from './httpServer';
import { LedgerService } from './ledgerService';
import { handleMcpMessage } from './mcpServer';
import { SqliteStore } from './sqliteStore';

const card = { ...DEMO_DATA.cards[0], cardName: '自定义别名尾号9876', last4: '9876', billingDay: 10, dueDay: undefined };
const merchant = '虚构商户甲（不应出现在画像中）';
const today = '2026-12-28';
const query = { mode: 'demo', today };
const payment = { mode: 'demo', cardId: card.id, statementId: 'bill', amountCents: 30000, paidDate: today };
const transaction = (id: string, type: Transaction['type'], amountCents: number): Transaction => ({
  id, type, cardId: card.id, merchant, amountCents, transactionDate: '2026-12-09', statementPeriod: '2026-12',
  category: '其他', sourceStatus: 'imported', reviewStatus: 'confirmed',
});

let dir: string;
let store: SqliteStore;
let server: Awaited<ReturnType<typeof startHttpServer>>;
let base: string;
const requests: string[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(process.cwd(), '.mcp-test-'));
  store = new SqliteStore(dir);
  const ledger = withJournal({ ...emptyLedger(), cards: [card], statements: [
    { id: 'bill', cardId: card.id, statementPeriod: '2026-11', dueDate: '2026-12-31', statementBalanceCents: 50000,
      minimumPaymentCents: 5000, coverageStatus: 'summary_only' },
  ], transactions: [transaction('expense', 'expense', 8500), transaction('annual', 'annual_fee', 8000),
    transaction('misc', 'annual_fee', 200), transaction('i1', 'interest', 400), transaction('i2', 'interest', 600)] });
  store.migrateFromJson('demo', JSON.stringify(ledger), DEMO_TODAY);
  server = await startHttpServer(new LedgerService(store), { port: 0 });
  server.on('request', req => requests.push(`${req.method} ${req.url}`));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing HTTP listener');
  base = `http://${address.address}:${address.port}`;
});

afterAll(async () => {
  if (server) await new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  store?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function call(name: string, args: unknown, url = base) {
  return handleMcpMessage({ jsonrpc: '2.0', id: 'call', method: 'tools/call', params: { name, arguments: args } }, url);
}

async function success(name: string, args: unknown) {
  const reply = await call(name, args);
  if (!reply || !('result' in reply) || !('structuredContent' in reply.result)) throw new Error(`工具调用失败：${name}`);
  const { content, structuredContent } = reply.result;
  expect(content[0].text).toMatch(/[\u4e00-\u9fff]/);
  expect(JSON.parse(content[1].text)).toEqual(structuredContent);
  return { text: content[0].text, data: structuredContent };
}

it('negotiates MCP, ignores notifications and lists exactly the five read/preview tools', async () => {
  const rpc = (method: string) => handleMcpMessage({ jsonrpc: '2.0', id: 0, method }, base);
  expect(await rpc('initialize')).toEqual({ jsonrpc: '2.0', id: 0, result: {
    protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'spendlens-local', version: '1.0.0' },
  } });
  expect(await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, base)).toBeUndefined();
  expect(await rpc('ping')).toEqual({ jsonrpc: '2.0', id: 0, result: {} });
  const names = ['get_today', 'get_repayment_overview', 'get_fee_findings', 'get_financial_profile', 'preview_repayment'];
  expect(await rpc('tools/list')).toMatchObject({ result: { tools: names.map(name => ({ name, inputSchema: { type: 'object' } })) } });
  expect(await rpc('unknown')).toMatchObject({ error: { code: -32601 } });
  expect(await call('commit_repayment', payment)).toMatchObject({ error: { code: -32602 } });
});

it('handles line-delimited stdio, recovers from malformed JSON and uses LEDGER_SERVER_URL', async () => {
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(process.execPath, ['--experimental-strip-types', 'server/mcpServer.ts'], {
      env: { ...process.env, LEDGER_SERVER_URL: base }, timeout: 10000,
    }, (err, output) => err ? reject(err) : resolve(output));
    child.stdin!.end(['{broken', JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', id: 1, params: { name: 'get_today', arguments: query } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'ping', id: 2 }), ''].join('\n'));
  });
  expect(stdout.trim().split('\n').map(line => JSON.parse(line))).toMatchObject([
    { id: null, error: { code: -32700 } }, { id: 1, result: { structuredContent: { mode: 'demo', revision: 1, asOf: today } } },
    { id: 2, result: {} },
  ]);
}, 15000);

it('returns scoped decisions, both countdowns and all three fee streams with data quality over HTTP', async () => {
  const brief = await success('get_today', query);
  const deepLink = `${base}/#/cards?tab=statements&month=2026-11&statement=bill&mode=demo&revision=1`;
  expect(brief.text).toContain(deepLink);
  expect(brief.data).toMatchObject({ mode: 'demo', revision: 1, asOf: today, primary: { kind: 'formal', deepLink } });
  expect(brief.data).not.toHaveProperty('facts');
  const repayment = await success('get_repayment_overview', query);
  expect(repayment.data).toMatchObject({ asOf: today, knownRemainingCents: 50000, projectedRemainingCents: 8500,
    cards: [{ cardId: card.id, ref: 'C01', openStatements: [{ statementId: 'bill', daysLeft: 3 }],
      projectedStatement: { period: '2026-12', dueDate: '2026-12-30' }, projectedDaysLeft: 2 }] });
  const fees = await success('get_fee_findings', query);
  expect(fees.data).toMatchObject({ asOf: today, revision: 1, recoverableAnnualFees: [{ amountCents: 8000 }],
    recurringInterestRisks: [{ interestCount: 2 }], suspectedMiscFees: [{ amountCents: 200 }],
    dataQuality: [{ code: 'MISSING_BILLING_SCHEDULE' }] });
  for (const hidden of [card.last4, card.cardName, card.bankName, merchant]) expect(JSON.stringify([brief, repayment, fees])).not.toContain(hidden);
  expect((await success('get_today', {})).data).toMatchObject({ mode: 'personal', revision: 0, primary: { kind: 'empty' } });
});

it('keeps card suffixes and original merchants out of both text blocks and the six-dimensional profile', async () => {
  const profile = await success('get_financial_profile', query);
  expect(profile.data).toMatchObject({ mode: 'demo', asOf: today, revision: 1, profile: {
    assetsAndCashFlow: { formalRemaining: '¥500.00' }, cards: [{ ref: 'C01' }], spending12m: { monthlyNet: expect.any(Array) },
    entities: expect.any(Object), abnormalFees: { suspectedMiscCount: 1 }, workBooks: expect.any(Array),
  } });
  for (const hidden of [card.last4, card.cardName, card.id, merchant, 'cardRefMap', 'workRefMap']) {
    expect(JSON.stringify(profile)).not.toContain(hidden);
  }
});

it('previews formal and projected repayments without changing the revision or documents', async () => {
  const before = store.readState('demo');
  const start = requests.length;
  const plan = await success('preview_repayment', payment);
  expect(plan.text).toContain('请在本机界面确认后提交');
  expect(plan.data).toMatchObject({ mode: 'demo', expectedRevision: before.revision, preview: {
    statementId: 'bill', beforeCents: 50000, amountCents: 30000, remainingCents: 20000, isPartial: true,
  } });
  const projected = await success('preview_repayment', { mode: 'demo', cardId: card.id, amountCents: 8500,
    paidDate: today, period: '2026-12', dueDate: '2026-12-31' });
  expect(projected.data).toMatchObject({ preview: { dueDate: '2026-12-31', remainingCents: 0, isPartial: false } });
  for (const result of [plan, projected]) {
    expect(result.data.deepLink).toContain(`&mode=demo&revision=${before.revision}`);
    expect(result.data.preview).not.toHaveProperty('input');
    expect(result.data.preview).not.toHaveProperty('source');
    expect(result.data.preview).not.toHaveProperty('revision');
  }
  expect(requests.slice(start)).toEqual(Array(2).fill('POST /api/v2/demo/repayments/preview'));
  expect(store.readState('demo')).toEqual(before);
});

it('rejects invalid parameters before HTTP and reports rejected plans as tool errors', async () => {
  const start = requests.length;
  for (const args of [{ mode: 'other' }, { today: '2026-02-29' }, { today, extra: true }, null]) {
    expect(await call('get_today', args)).toMatchObject({ error: { code: -32602 } });
  }
  for (const fields of [{ cardId: '' }, { amountCents: 1.5 }, { amountCents: 0 }, { paidDate: 'bad' },
    { period: '2026-12' }, { dueDate: today }, { requestId: 'write' }]) {
    expect(await call('preview_repayment', { ...payment, ...fields })).toMatchObject({ error: { code: -32602 } });
  }
  expect(requests).toHaveLength(start);
  expect(await call('preview_repayment', { ...payment, amountCents: 50001 })).toMatchObject({ result: { isError: true } });
});

it('allows only loopback HTTP, disables redirects and handles an unavailable ledger without terminating', async () => {
  const spy = vi.spyOn(globalThis, 'fetch');
  try {
    for (const url of ['https://example.com', 'http://example.com', 'http://localhost.example.com', 'http://127.0.0.1@other', 'http://127.1']) {
      expect(await call('get_today', query, url)).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining('回环') }] } });
    }
    expect(spy).not.toHaveBeenCalled();
    expect(await call('get_today', query, 'http://localhost:1')).toMatchObject({ result: {
      isError: true, content: [{ text: expect.stringContaining('npm run server') }],
    } });
    expect(spy).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ redirect: 'error' }));
    expect((await success('get_today', query)).data).toMatchObject({ revision: 1 });
  } finally { spy.mockRestore(); }
});
