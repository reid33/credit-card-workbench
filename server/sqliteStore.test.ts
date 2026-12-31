import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getFinancialFacts } from '../src/domain/ledgerFacade';
import { DEMO_DATA, DEMO_TODAY, emptyLedger } from '../src/storage/demoData';
import { IndexedDbRepository } from '../src/storage/indexedDbRepository';
import { SqliteStore } from './sqliteStore';

const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

describe('SQLite ledger files', { timeout: 15000 }, () => {
  let dir: string;
  let store: SqliteStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ledger-storage-'));
    store = new SqliteStore(dir);
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([1, 2, 3])('reconciles v%i with the original facts and preserves historical snapshots', async schemaVersion => {
    const original = structuredClone(DEMO_DATA);
    original.schemaVersion = schemaVersion;
    if (schemaVersion === 1) {
      delete original.postings;
      delete original.journalEntries;
    }
    if (schemaVersion < 3) {
      delete original.pointPrograms;
      delete original.cardRewards;
      delete original.cardBenefits;
    }
    const raw = JSON.stringify(original);
    const { repayment, assets } = getFinancialFacts(original, DEMO_TODAY);
    const result = store.migrateFromJson('personal', raw, DEMO_TODAY);
    expect(result.before).toEqual({ cardCount: original.cards.length, transactionCount: original.transactions.length,
      knownRemainingCents: repayment.knownRemainingCents, netWorthCents: assets.netWorthCents });
    expect(result.after).toEqual(result.before);
    expect(result.data.schemaVersion).toBe(3);
    expect(result.data.netWorthSnapshots).toEqual(original.netWorthSnapshots);
    expect(store.migrateFromJson('personal', raw, DEMO_TODAY).revision).toBe(1);
    const exported = store.exportJson('personal');
    const repo = new IndexedDbRepository('personal');
    expect((await repo.importJson(exported, emptyLedger())).data).toEqual(result.data);
    store.close();
    store = new SqliteStore(dir);
    expect(store.readState('personal')).toEqual({ data: result.data, revision: 1, updatedAt: original.updatedAt });
  });

  it('isolates modes on disk and refuses to migrate over a live ledger', () => {
    expect(store.readState('personal')).toMatchObject({ revision: 0, data: { cards: [] } });
    const demo = store.readState('demo');
    expect(demo.data.cards.length).toBeGreaterThan(0);
    const raw = JSON.stringify(emptyLedger());
    store.migrateFromJson('personal', raw, DEMO_TODAY);
    expect(() => store.migrateFromJson('personal', JSON.stringify(DEMO_DATA), DEMO_TODAY)).toThrow(/未使用/);
    expect(store.readState('demo')).toEqual(demo);
    for (const mode of ['personal', 'demo']) {
      const db = new DatabaseSync(join(dir, `${mode}.db`), { readOnly: true });
      try {
        expect(db.prepare('PRAGMA journal_mode').get()).toMatchObject({ journal_mode: 'wal' });
        expect(db.prepare('SELECT mode FROM ledger_meta').all()).toEqual([{ mode }]);
      } finally { db.close(); }
    }
  });

  it('rejects unsupported or corrupt snapshots without rebuilding a damaged journal', () => {
    const before = store.readState('personal');
    for (const patch of [{ schemaVersion: 4 }, { transactions: null }, { postings: [] }, { journalEntries: undefined }]) {
      expect(() => store.migrateFromJson('personal', JSON.stringify({ ...DEMO_DATA, ...patch }), DEMO_TODAY)).toThrow();
    }
    expect(store.readState('personal')).toEqual(before);
  });

  it('restores the latest WAL writes from a standalone consistent backup while the writer is open', () => {
    store.migrateFromJson('personal', JSON.stringify(DEMO_DATA), DEMO_TODAY);
    const target = join(dir, "备份 '副本'");
    mkdirSync(target);
    const path = join(target, 'personal.db');
    store.backupToFile('personal', path);
    expect(() => store.backupToFile('personal', path)).toThrow();
    const restored = new SqliteStore(target);
    try {
      expect(restored.readState('personal')).toEqual(store.readState('personal'));
      expect(restored.exportJson('personal')).toBe(store.exportJson('personal'));
    } finally { restored.close(); }
  });
});
