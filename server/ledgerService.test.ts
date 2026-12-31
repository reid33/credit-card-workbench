import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
  it('rejects a snapshot with an orphan statement without advancing the SQLite revision', () => {
    const data = { ...ledger, cards: [] };
    expect(() => service.saveLedgerSnapshotCommand(mode, { data, requestId: 'orphan', expectedRevision: 1 })).toThrow('INVALID_COMMAND');
    expect(service.revision(mode)).toBe(1);
  });

  it('rejects future payments before preview and under the commit lock', () => {
    const future = { ...command, paidDate: '2026-12-21' };
    expect(() => service.previewRepaymentCommand(mode, future, today)).toThrow('INVALID_COMMAND');
    expect(() => service.commitRepaymentCommand(mode, future, today)).toThrow('INVALID_COMMAND');
    expect(service.queryRepaymentOverview(mode, today)).toMatchObject({ revision: 1, knownRemainingCents: 50000 });
  });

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
  async function start() {
    server = await startHttpServer(service, { port: 0, distDir: join(dir, 'dist') });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP listener');
    expect(address.address).toBe('127.0.0.1');
    base = `http://${address.address}:${address.port}`;
  }
  async function stop() {
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  beforeEach(start);
  afterEach(async () => {
    vi.unstubAllEnvs();
    await stop();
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
    expect(await (await fetch(`${base}/api/health`)).json()).toEqual({ ok: true, ledgerOk: true, storage: 'sqlite',
      revisions: { personal: 1, demo: 0 }, capabilities: {
        revisionEvents: true, serverBackup: true, mailSync: false, pdfImport: false, emlImport: false,
      } });
    const path = '/api/ledger/personal';
    const read = await fetch(base + path);
    expect(read.headers.get('X-Ledger-Revision')).toBe('1');
    expect(await read.json()).toEqual(ledger);
    for (const value of [undefined, '', '1x', '01', '-1', '1.5', '9007199254740992']) {
      const invalid = await send(path, ledger, value === undefined ? {} : { 'X-Expected-Revision': value });
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toEqual({ code: 'INVALID_REVISION' });
    }
    for (const value of [undefined, '  ']) {
      const invalid = await send(path, ledger, { 'X-Expected-Revision': '1', ...(value === undefined ? {} : { 'X-Request-Id': value }) });
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toEqual({ code: 'INVALID_COMMAND' });
    }
    const headers = { 'X-Expected-Revision': '1', 'X-Request-Id': 'put-1' };
    const saved = await send(path, ledger, headers);
    expect(saved.headers.get('X-Ledger-Revision')).toBe('2');
    expect(await (await send(path, ledger, headers)).json()).toEqual(await saved.json());
    const conflict = await send(path, emptyLedger(), { 'X-Expected-Revision': '1', 'X-Request-Id': 'stale' });
    expect(conflict.status).toBe(409);
    expect(conflict.headers.get('X-Ledger-Revision')).toBe('2');
    expect(await conflict.json()).toEqual({ code: 'REVISION_CONFLICT', currentRevision: 2 });
    for (const resource of ['today', 'facts', 'profile']) {
      const response = await fetch(`${base}/api/v2/personal/${resource}?today=${today}`);
      expect(await response.json()).toMatchObject({ mode, revision: 2, asOf: today });
    }
    expect(service.revision(mode)).toBe(2);
  });

  it('isolates read/write tokens, keeps health public and can disable the static entry point', async () => {
    await stop();
    vi.stubEnv('SPENDLENS_DISABLE_SPA', '1');
    vi.stubEnv('SPENDLENS_READ_TOKEN', '  test-reader\t');
    vi.stubEnv('SPENDLENS_WRITE_TOKEN', '\ttest-writer  ');
    await start();
    mkdirSync(join(dir, 'dist'));
    writeFileSync(join(dir, 'dist', 'index.html'), 'app');
    expect((await fetch(`${base}/cards`)).status).toBe(404);
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    const read = { Authorization: 'Bearer test-reader' };
    const write = { Authorization: 'Bearer test-writer' };
    const path = '/api/ledger/personal';
    for (const resource of [path, '/api/v2/personal/today']) {
      const denied = await fetch(base + resource);
      expect(denied.status).toBe(401);
      expect(await denied.json()).toEqual({ code: 'UNAUTHORIZED' });
      for (const headers of [read, write]) expect((await fetch(base + resource, { headers })).status).toBe(200);
    }
    expect((await send(path, ledger, read)).status).toBe(401);
    expect((await send(`${path}/recovery`, ledger)).status).toBe(401);
    expect((await send('/api/v2/personal/backup', {}, read)).status).toBe(401);
    expect((await send(path, ledger, { ...write, 'X-Expected-Revision': '1', 'X-Request-Id': 'authorized' })).status).toBe(200);
    expect((await send('/api/v2/personal/backup', {}, write)).status).toBe(200);
  });

  it('leaves reads and writes open when both configured tokens are blank', async () => {
    await stop();
    vi.stubEnv('SPENDLENS_READ_TOKEN', ' \t ');
    vi.stubEnv('SPENDLENS_WRITE_TOKEN', '  \n ');
    await start();
    const path = '/api/ledger/personal';
    expect((await fetch(base + path)).status).toBe(200);
    expect((await send(path, ledger, { 'X-Expected-Revision': '1', 'X-Request-Id': 'blank-config' })).status).toBe(200);
    expect(service.revision(mode)).toBe(2);
  });

  it('returns 401 for wrong Bearer credentials regardless of their UTF-8 byte length', async () => {
    await stop();
    vi.stubEnv('SPENDLENS_READ_TOKEN', 'test-reader');
    vi.stubEnv('SPENDLENS_WRITE_TOKEN', 'test-writer');
    await start();
    const path = '/api/ledger/personal';
    for (const token of ['x', 'test-writer-extra', 'test-writex', 'test-readér']) {
      const headers = { Authorization: `Bearer ${token}` };
      const read = await fetch(base + path, { headers });
      const write = await send(path, ledger, { ...headers, 'X-Expected-Revision': '1', 'X-Request-Id': 'denied' });
      for (const response of [read, write]) {
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ code: 'UNAUTHORIZED' });
      }
    }
    expect(service.revision(mode)).toBe(1);
  });

  it('publishes verified managed backups of the requested mode, including WAL receipts', async () => {
    service.commitRepaymentCommand(mode, command, today);
    const ignored = join(dir, 'client-selected.db');
    const response = await send('/api/v2/personal/backup', { path: ignored });
    expect(response.status).toBe(200);
    const backup = await response.json();
    expect(backup).toMatchObject({ ok: true, revision: 2, fileName: expect.stringMatching(/^personal-[\w.-]+\.db$/) });
    expect(new Date(backup.createdAt).toISOString()).toBe(backup.createdAt);
    expect(existsSync(ignored)).toBe(false);
    const path = join(dir, 'backups', backup.fileName);
    expect(backup.sizeBytes).toBe(statSync(path).size);
    const copy = new DatabaseSync(path, { readOnly: true });
    try {
      expect(copy.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
      expect(copy.prepare('SELECT mode, revision FROM ledger_meta').all()).toEqual([{ mode, revision: 2 }]);
      expect(copy.prepare('SELECT request_id FROM command_receipts').get()?.request_id).toBe(command.requestId);
    } finally { copy.close(); }
    expect(service.revision(mode)).toBe(2);
  });

  it('keeps recovery points across restarts, rejecting corrupt or stale replacements without editing the ledger', async () => {
    const path = '/api/ledger/personal/recovery';
    expect((await fetch(base + path)).status).toBe(404);
    expect((await send(path, ledger)).status).toBe(200);
    expect((await send(path, { schemaVersion: 3 })).status).toBe(400);
    expect((await send(path, emptyLedger(), { 'X-Expected-Revision': '0' })).status).toBe(409);
    expect((await fetch(`${base}/api/ledger/demo/recovery`)).status).toBe(404);
    expect(await (await fetch(base + path)).json()).toEqual(ledger);
    service.commitRepaymentCommand(mode, command, today);
    expect((await send(path, ledger, { 'X-Expected-Revision': '2' })).status).toBe(200);
    const saved = service.readState(mode);
    expect(saved.revision).toBe(2);
    store.close();
    expect(await (await fetch(base + path)).json()).toEqual(saved.data);
    expect(service.readState(mode)).toEqual(saved);
  });

  it('streams only the subscribed ledger revision and keeps HTTP retries idempotent', async () => {
    expect((await send('/api/ledger/demo', ledger, { 'X-Expected-Revision': '0', 'X-Request-Id': 'seed' })).status).toBe(200);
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
    const bad = await fetch(`${base}/api/ledger/personal`, { method: 'PUT', body: '{broken',
      headers: { 'X-Expected-Revision': '1', 'X-Request-Id': 'malformed' } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ code: 'INVALID_JSON' });
    expect(service.revision(mode)).toBe(1);
  });
});
