import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountBalance } from '../src/domain/accounts';
import { auditJournal } from '../src/domain/auditEngine';
import type { Card, LedgerData } from '../src/domain/types';
import { DEMO_DATA, DEMO_TODAY, emptyLedger } from '../src/storage/demoData';
import { startHttpServer } from './httpServer';
import { LedgerService } from './ledgerService';
import { SqliteStore } from './sqliteStore';

const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const today = '2026-12-20';
const mode = 'personal';
const card: Card = { ...DEMO_DATA.cards[0], annualFeePolicy: 'waivable', annualFeeMonth: 1, annualFeeCents: 58000 };
const bank = DEMO_DATA.bankAccounts![0];
const ledger: LedgerData = { ...emptyLedger(), cards: [card], bankAccounts: [bank], statements: [
  { id: 'bill', cardId: card.id, statementPeriod: '2026-12', dueDate: '2026-12-22',
    statementBalanceCents: 50000, minimumPaymentCents: 5000, coverageStatus: 'summary_only' },
] };
const payment = { cardId: card.id, statementId: 'bill', amountCents: 30000, paidDate: today, bankAccountId: bank.id };
const command = { ...payment, expectedRevision: 1, requestId: 'payment-1' };
const policy = { cardId: card.id, annualFeePolicy: 'lifetime_free' as const, expectedRevision: 1, requestId: 'policy-1' };

let dir: string;
let store: SqliteStore;
let service: LedgerService;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ledger-service-'));
  store = new SqliteStore(dir);
  store.migrateFromJson(mode, JSON.stringify(ledger), today);
  service = new LedgerService(store);
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('ledger commands', { timeout: 15000 }, () => {
  it('rechecks two previews of ¥500 under the write lock and rejects the stale ¥500 payment after ¥300', () => {
    const other = new SqliteStore(dir);
    try {
      const second = new LedgerService(other);
      const a = service.previewRepaymentCommand(mode, payment, today);
      const full = { ...payment, amountCents: 50000 };
      const b = second.previewRepaymentCommand(mode, full, today);
      expect(a).toMatchObject({ expectedRevision: 1, preview: { beforeCents: 50000, remainingCents: 20000, isPartial: true } });
      expect(b).toMatchObject({ expectedRevision: 1, preview: { beforeCents: 50000, remainingCents: 0 } });
      expect(store.readState(mode).data.repayments).toEqual([]);
      const result = service.commitRepaymentCommand(mode, { ...command, expectedRevision: a.expectedRevision }, today);
      expect(result).toMatchObject({ revision: 2, remainingCents: 20000, statementId: 'bill' });
      expect(() => second.commitRepaymentCommand(mode, { ...full, expectedRevision: b.expectedRevision, requestId: 'b' }, today))
        .toThrow(expect.objectContaining({ status: 409, code: 'REVISION_CONFLICT', currentRevision: 2 }));
      expect(second.queryRepaymentOverview(mode, today)).toMatchObject({ revision: 2, knownRemainingCents: 20000 });
      const { data } = other.readState(mode);
      expect(data.repayments).toHaveLength(1);
      expect(data.accountTransfers).toHaveLength(1);
      expect(accountBalance(data, bank.id)).toBe(accountBalance(ledger, bank.id) - 30000);
      expect(auditJournal(data)).toEqual([]);
      expect(() => second.commitRepaymentCommand(mode, { ...full, expectedRevision: 2, requestId: 'b' }, today)).toThrow('INVALID_COMMAND');
      expect(second.revision(mode)).toBe(2);
    } finally { other.close(); }
  });

  it('replays an original receipt after restart and later commits, but rejects a changed amount or command', () => {
    const receipt = service.commitRepaymentCommand(mode, command, today);
    service.commitAnnualFeePolicyCommand(mode, { ...policy, expectedRevision: 2 });
    store.close();
    store = new SqliteStore(dir);
    service = new LedgerService(store);
    const listener = vi.fn();
    service.subscribeRevision(listener);
    expect(service.commitRepaymentCommand(mode, { requestId: command.requestId, ...payment, expectedRevision: 1 }, today)).toEqual(receipt);
    expect(() => service.commitRepaymentCommand(mode, { ...command, amountCents: 1000 }, today))
      .toThrow(expect.objectContaining({ status: 409, code: 'IDEMPOTENCY_CONFLICT' }));
    expect(() => service.commitAnnualFeePolicyCommand(mode, { ...policy, requestId: command.requestId })).toThrow('IDEMPOTENCY_CONFLICT');
    expect(listener).not.toHaveBeenCalled();
    expect(service.revision(mode)).toBe(3);
    expect(accountBalance(store.readState(mode).data, bank.id)).toBe(bank.openingBalanceCents - 30000);
    const db = new DatabaseSync(join(dir, 'personal.db'), { readOnly: true });
    try {
      expect(db.prepare('SELECT * FROM operation_log ORDER BY id').all()).toEqual([
        { id: 1, mode, request_id: command.requestId, command: 'commitRepayment', revision_before: 1, revision_after: 2,
          created_at: receipt.updatedAt, duration_ms: expect.any(Number) },
        expect.objectContaining({ id: 2, command: 'commitAnnualFeePolicy', revision_after: 3 }),
      ]);
      expect(db.prepare('SELECT payload_hash FROM command_receipts WHERE request_id=?').get(command.requestId)?.payload_hash)
        .toMatch(/^[0-9a-f]{64}$/);
    } finally { db.close(); }
  });

  it('changes the annual fee projections at commit and only publishes successful new revisions', () => {
    const before = service.queryToday(mode, today);
    expect(before.secondary.some(item => item.kind === 'waiver')).toBe(true);
    expect(before.facts.annualFees.urgent).toHaveLength(1);
    const listener = vi.fn(() => service.revision(mode));
    service.subscribeRevision(() => { throw new Error('disconnected'); });
    const unsubscribe = service.subscribeRevision(listener);
    const receipt = service.commitAnnualFeePolicyCommand(mode, policy);
    expect(receipt).toMatchObject({ annualFeePolicy: 'lifetime_free', revision: 2 });
    expect(service.commitAnnualFeePolicyCommand(mode, policy)).toEqual(receipt);
    const after = service.queryToday(mode, today);
    expect(after.secondary.some(item => item.kind === 'waiver')).toBe(false);
    expect(after.revision).toBe(2);
    expect(service.queryFinancialFacts(mode, today)).toMatchObject({ mode, asOf: today, revision: 2,
      annualFees: { urgent: [], rows: [{ headline: { status: 'lifetime_free' } }] }, waiverReminders: [] });
    expect(listener).toHaveBeenCalledWith({ mode, command: 'commitAnnualFeePolicy', revision: 2, updatedAt: receipt.updatedAt });
    expect(listener).toHaveReturnedWith(2);
    unsubscribe();
    service.commitRepaymentCommand(mode, { ...command, expectedRevision: 2 }, today);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('rolls back the snapshot and receipt if the last log insert fails, then permits a safe retry', () => {
    const db = new DatabaseSync(join(dir, 'personal.db'));
    const listener = vi.fn();
    service.subscribeRevision(listener);
    try {
      db.exec(`CREATE TRIGGER fail_log BEFORE INSERT ON operation_log BEGIN SELECT RAISE(ABORT, 'test rollback'); END`);
      expect(() => service.commitRepaymentCommand(mode, command, today)).toThrow('test rollback');
      expect(store.readState(mode)).toMatchObject({ revision: 1, data: { repayments: [] } });
      expect(db.prepare('SELECT count(*) AS n FROM command_receipts').get()?.n).toBe(0);
      expect(listener).not.toHaveBeenCalled();
      db.exec('DROP TRIGGER fail_log');
      expect(service.commitRepaymentCommand(mode, command, today).revision).toBe(2);
      expect(listener).toHaveBeenCalledTimes(1);
    } finally { db.close(); }
  });

  it('protects snapshot saves, including nested content hashes, and scopes request IDs per ledger', () => {
    const input = { data: ledger, expectedRevision: 1, requestId: 'snapshot' };
    const receipt = service.saveLedgerSnapshotCommand(mode, input);
    const { cards, ...rest } = ledger;
    expect(service.saveLedgerSnapshotCommand(mode, { ...input, data: { ...rest, cards } })).toEqual(receipt);
    expect(() => service.saveLedgerSnapshotCommand(mode, { ...input, data: emptyLedger() })).toThrow('IDEMPOTENCY_CONFLICT');
    expect(() => service.saveLedgerSnapshotCommand(mode, { ...input, requestId: 'stale' })).toThrow('REVISION_CONFLICT');
    expect(() => service.saveLedgerSnapshotCommand(mode, { ...input, requestId: '', expectedRevision: 2 })).toThrow('INVALID_COMMAND');
    expect(service.saveLedgerSnapshotCommand('demo', { ...input, expectedRevision: 0 }).revision).toBe(1);
    expect(store.revision(mode)).toBe(2);
  });

  it('keeps the profile reference maps private and includes scope on fee diagnostics', () => {
    const result = service.queryRedactedProfile(mode, today);
    expect(result).toMatchObject({ mode, revision: 1, asOf: today, profile: { cards: [{ ref: 'C01' }] } });
    for (const hidden of ['cardRefMap', 'workRefMap', card.cardName, card.id, bank.alias]) {
      expect(JSON.stringify(result)).not.toContain(hidden);
    }
    expect(service.queryFeeFindings('demo')).toMatchObject({ mode: 'demo', revision: 0, asOf: DEMO_TODAY });
  });
});

describe('loopback HTTP API', { timeout: 15000 }, () => {
  let server: Awaited<ReturnType<typeof startHttpServer>>;
  let base: string;
  beforeEach(async () => {
    server = await startHttpServer(service, { port: 0, distDir: join(dir, 'dist') });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP listener');
    expect(address.address).toBe('127.0.0.1');
    base = `http://${address.address}:${address.port}`;
  });
  afterEach(async () => {
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });

  function send(path: string, value: unknown, headers: Record<string, string> = {}) {
    return fetch(base + path, { method: path.startsWith('/api/ledger/') ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(value) });
  }

  it.each([
    ['repayments', { knownRemainingCents: 50000, projectedRemainingCents: 0 }],
    ['fees', { recoverableAnnualFees: [], recurringInterestRisks: [] }],
  ] as const)('returns the scoped %s projection for the requested date', async (resource, expected) => {
    const response = await fetch(`${base}/api/v2/${mode}/${resource}?today=${today}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ mode, revision: 1, asOf: today, ...expected });
  });

  it('serves scoped projections and protects legacy PUT with strict revision parsing and conflict replies', async () => {
    expect(await (await fetch(`${base}/api/health`)).json()).toEqual({ ok: true, storage: 'sqlite', revisions: { personal: 1, demo: 0 } });
    const path = '/api/ledger/personal';
    const read = await fetch(base + path);
    expect(read.headers.get('X-Ledger-Revision')).toBe('1');
    expect(await read.json()).toEqual(ledger);
    expect((await send(path, ledger, { 'X-Expected-Revision': '1x' })).status).toBe(400);
    const headers = { 'X-Expected-Revision': '1', 'X-Request-Id': 'put-1' };
    const saved = await send(path, ledger, headers);
    expect(saved.headers.get('X-Ledger-Revision')).toBe('2');
    expect(await (await send(path, ledger, headers)).json()).toEqual(await saved.json());
    const conflict = await send(path, emptyLedger(), { 'X-Expected-Revision': '1' });
    expect(conflict.status).toBe(409);
    expect(conflict.headers.get('X-Ledger-Revision')).toBe('2');
    expect(await conflict.json()).toEqual({ code: 'REVISION_CONFLICT', currentRevision: 2 });
    for (const resource of ['today', 'facts', 'profile']) {
      const response = await fetch(`${base}/api/v2/personal/${resource}?today=${today}`);
      expect(await response.json()).toMatchObject({ mode, revision: 2, asOf: today });
    }
    expect((await send(path, ledger)).headers.get('X-Ledger-Revision')).toBe('3');
  });

  it('streams only the subscribed ledger revision and keeps HTTP retries idempotent', async () => {
    expect((await send('/api/ledger/demo', ledger)).status).toBe(200);
    const api = '/api/v2/demo';
    const preview = await send(`${api}/repayments/preview`, payment);
    expect(await preview.json()).toMatchObject({ expectedRevision: 1, preview: { remainingCents: 20000 } });
    const stream = await fetch(`${base}${api}/events`, { signal: AbortSignal.timeout(10000) });
    expect(stream.headers.get('content-type')).toContain('text/event-stream');
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    async function readRevision() {
      while (!buffer.includes('\n\n')) {
        const { done, value } = await reader.read();
        if (done) throw new Error('Early SSE disconnect');
        buffer += decoder.decode(value, { stream: true });
      }
      const end = buffer.indexOf('\n\n');
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      expect(frame).toContain('event: revision\n');
      return JSON.parse(frame.split('data: ')[1]);
    }
    try {
      expect(await readRevision()).toEqual({ mode: 'demo', revision: 1 });
      const other = await send('/api/v2/personal/cards/fee-policy', policy);
      expect(await other.json()).toMatchObject({ mode: 'personal', revision: 2, annualFeePolicy: 'lifetime_free' });
      const commit = `${api}/repayments/commit`;
      const receipt = await (await send(commit, command)).json();
      expect(receipt).toMatchObject({ mode: 'demo', revision: 2, remainingCents: 20000 });
      expect(await readRevision()).toEqual({ mode: 'demo', revision: 2,
        command: 'commitRepayment', updatedAt: receipt.updatedAt });
      expect(await (await send(commit, command)).json()).toEqual(receipt);
      const mismatch = await send(commit, { ...command, amountCents: 1 });
      expect(mismatch.status).toBe(409);
      expect(await mismatch.json()).toEqual({ code: 'IDEMPOTENCY_CONFLICT' });
      const stale = await send(commit, { ...command, requestId: 'later' });
      expect(stale.status).toBe(409);
      expect(stale.headers.get('X-Ledger-Revision')).toBe('2');
      expect(await stale.json()).toEqual({ code: 'REVISION_CONFLICT', currentRevision: 2 });
    } finally { await reader.cancel(); }
  });

  it('rejects invalid mode, cross-origin writes and malformed requests, and confines SPA fallback to dist', async () => {
    const dist = join(dir, 'dist');
    mkdirSync(dist);
    writeFileSync(join(dist, 'index.html'), '<main>app</main>');
    writeFileSync(join(dist, 'app.js'), 'export {}');
    writeFileSync(join(dir, 'private.json'), '{}');
    expect(await (await fetch(`${base}/cards`)).text()).toBe('<main>app</main>');
    expect((await fetch(`${base}/app.js`)).headers.get('content-type')).toContain('javascript');
    expect((await fetch(`${base}/..%2Fprivate.json`)).status).toBe(404);
    expect((await fetch(`${base}/api/v2/demo/unknown`)).status).toBe(404);
    expect((await fetch(`${base}/api/ledger/other`)).status).toBe(400);
    expect((await fetch(`${base}/api/v2/other/profile`)).status).toBe(400);
    expect((await send('/api/ledger/personal', ledger, { Origin: 'https://example.org' })).status).toBe(403);
    expect((await send('/api/v2/personal/repayments/commit', payment)).status).toBe(400);
    const bad = await fetch(`${base}/api/ledger/personal`, { method: 'PUT', body: '{broken' });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ code: 'INVALID_JSON' });
    expect(service.revision(mode)).toBe(1);
  });
});
