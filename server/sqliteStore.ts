import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { checkCents, validDate, validateBankDocuments } from '../src/domain/accounts';
import { calculateNetWorth } from '../src/domain/assets';
import { auditJournal } from '../src/domain/auditEngine';
import { withJournal } from '../src/domain/journal';
import { buildRepaymentOverview } from '../src/domain/repaymentOverview';
import { EMPTY_LEDGER, type LedgerData } from '../src/domain/types';
import { DEMO_DATA, emptyLedger } from '../src/storage/demoData';
import type { StorageMode } from '../src/storage/repository';

// Vitest 2 strips the mandatory `node:` prefix from static SQLite imports.
const sqlite = process.getBuiltinModule('node:sqlite');

const schema = `
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS ledger_meta (
    mode TEXT PRIMARY KEY CHECK (mode IN ('personal', 'demo')),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    schema_version INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS command_receipts (
    mode TEXT NOT NULL REFERENCES ledger_meta(mode),
    request_id TEXT NOT NULL,
    command TEXT NOT NULL,
    payload_hash TEXT NOT NULL CHECK (length(payload_hash) = 64),
    revision_after INTEGER NOT NULL,
    response_json TEXT NOT NULL CHECK (json_valid(response_json)),
    created_at TEXT NOT NULL,
    PRIMARY KEY (mode, request_id),
    UNIQUE (mode, revision_after)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS operation_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mode TEXT NOT NULL,
    request_id TEXT NOT NULL,
    command TEXT NOT NULL,
    revision_before INTEGER NOT NULL,
    revision_after INTEGER NOT NULL CHECK (revision_after = revision_before + 1),
    duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
    created_at TEXT NOT NULL,
    FOREIGN KEY (mode, request_id) REFERENCES command_receipts(mode, request_id)
  ) STRICT;
`;

export interface LedgerState {
  revision: number;
  data: LedgerData;
  updatedAt: string;
}

export function isMode(value: unknown): value is StorageMode {
  return value === 'personal' || value === 'demo';
}

// Upgrade v1 source documents only. Rebuilding an existing journal would hide
// corrupted postings; historical snapshots must never be advanced by a restore.
export function normalizeSnapshot(input: LedgerData): LedgerData {
  if (!input || ![1, 2, 3].includes(input.schemaVersion)) throw new Error('不支持的账本版本');
  for (const key of ['cards', 'transactions', 'statements', 'repayments', 'refundAllocations', 'importBatches'] as const) {
    if (!Array.isArray(input[key])) throw new Error('账本缺少必填数组');
  }
  if (input.schemaVersion >= 2 && (!Array.isArray(input.journalEntries) || !Array.isArray(input.postings))) {
    throw new Error('备份缺少分录或过账行');
  }
  const data = { ...EMPTY_LEDGER, ...input, schemaVersion: 3 };
  for (const key of [...Object.keys(EMPTY_LEDGER) as (keyof LedgerData)[], 'categoryRules', 'workBooks'] as const) {
    if ((Array.isArray(EMPTY_LEDGER[key]) || key === 'categoryRules' || key === 'workBooks')
      && key in data && !Array.isArray(data[key])) throw new Error('账本数组无效');
  }
  validateBankDocuments(data);
  for (const row of data.statements) {
    checkCents(row.statementBalanceCents);
    checkCents(row.minimumPaymentCents);
    if (row.remainingAmountAsOfCents !== undefined) checkCents(row.remainingAmountAsOfCents);
    if (!validDate(row.dueDate) || !validDate(`${row.statementPeriod}-01`)) throw new Error('账单日期无效');
  }
  const next = input.schemaVersion === 1 ? withJournal(data) : data;
  if (auditJournal(next).length) throw new Error('备份分录校验失败');
  return next;
}

function totals(data: LedgerData, today: string) {
  return {
    cardCount: data.cards.length,
    transactionCount: data.transactions.length,
    knownRemainingCents: buildRepaymentOverview(data, today).knownRemainingCents,
    netWorthCents: calculateNetWorth(data).netWorthCents,
  };
}

function writeState(db: DatabaseSync, mode: StorageMode, state: LedgerState) {
  const { revision, data, updatedAt } = state;
  const result = db.prepare(`UPDATE ledger_meta SET revision=?, schema_version=?, updated_at=?, snapshot_json=?
    WHERE mode=? AND revision=?`).run(revision, data.schemaVersion, updatedAt, JSON.stringify(data), mode, revision - 1);
  if (result.changes !== 1) throw new Error('账本版本未按序更新');
}

// Only the service receives this transaction-scoped API, never a connection or SQL from a client.
class LedgerTransaction {
  constructor(private db: DatabaseSync, private mode: StorageMode) {}

  receipt(requestId: string) {
    return this.db.prepare(`SELECT command, payload_hash, response_json FROM command_receipts
      WHERE mode=? AND request_id=?`).get(this.mode, requestId) as
      { command: string; payload_hash: string; response_json: string } | undefined;
  }

  record(state: LedgerState, command: string, requestId: string, hash: string, response: object, started: number) {
    if (!this.db.isTransaction) throw new Error('写入需要活动事务');
    writeState(this.db, this.mode, state);
    const { revision, updatedAt } = state;
    this.db.prepare(`INSERT INTO command_receipts
      (mode, request_id, command, payload_hash, revision_after, response_json, created_at) VALUES (?,?,?,?,?,?,?)`)
      .run(this.mode, requestId, command, hash, revision, JSON.stringify(response), updatedAt);
    this.db.prepare(`INSERT INTO operation_log
      (mode, request_id, command, revision_before, revision_after, duration_ms, created_at) VALUES (?,?,?,?,?,?,?)`)
      .run(this.mode, requestId, command, revision - 1, revision, Math.round(performance.now() - started), updatedAt);
  }
}

export class SqliteStore {
  private connections = new Map<StorageMode, DatabaseSync>();

  constructor(private directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  }

  private connection(mode: StorageMode) {
    if (!isMode(mode)) throw new Error('无效的账本模式');
    const existing = this.connections.get(mode);
    if (existing) return existing;
    const db = new sqlite.DatabaseSync(join(this.directory, `${mode}.db`));
    try {
      db.exec(schema);
      const meta = db.prepare('SELECT mode FROM ledger_meta').get();
      if (meta && meta.mode !== mode) throw new Error('账本文件模式不匹配');
      if (!meta) {
        const data = mode === 'demo' ? DEMO_DATA : emptyLedger();
        db.prepare(`INSERT OR IGNORE INTO ledger_meta (mode, revision, schema_version, updated_at, snapshot_json)
          VALUES (?,0,?,?,?)`).run(mode, data.schemaVersion, data.updatedAt, JSON.stringify(data));
      }
      this.connections.set(mode, db);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  readState(mode: StorageMode): LedgerState {
    const row = this.connection(mode).prepare('SELECT revision, updated_at, snapshot_json FROM ledger_meta WHERE mode=?').get(mode)!;
    return { revision: Number(row.revision), updatedAt: String(row.updated_at), data: JSON.parse(String(row.snapshot_json)) };
  }

  revision(mode: StorageMode): number {
    return Number(this.connection(mode).prepare('SELECT revision FROM ledger_meta WHERE mode=?').get(mode)!.revision);
  }

  runTransaction<T>(fn: (tx: LedgerTransaction) => T, mode: StorageMode = 'personal'): T {
    const db = this.connection(mode);
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(new LedgerTransaction(db, mode));
      if (result instanceof Promise) throw new Error('账本事务必须同步执行');
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  migrateFromJson(mode: StorageMode, rawJson: string, today: string) {
    const original: LedgerData = JSON.parse(rawJson);
    const data = normalizeSnapshot(original);
    const before = totals(original, today);
    return this.runTransaction(() => {
      const current = this.readState(mode);
      if (current.revision === 0) {
        writeState(this.connection(mode), mode, { data, revision: 1, updatedAt: data.updatedAt });
      } else if (!isDeepStrictEqual(current.data, data)) {
        throw new Error('只能迁移至未使用的账本');
      }
      const state = this.readState(mode);
      const after = totals(state.data, today);
      if (!isDeepStrictEqual(before, after)) throw new Error('迁移对账差额不为零');
      return { ...state, before, after };
    }, mode);
  }

  exportJson(mode: StorageMode) {
    return JSON.stringify(this.readState(mode).data, null, 2);
  }

  backupToFile(mode: StorageMode, destPath: string) {
    this.connection(mode).prepare('VACUUM INTO ?').run(resolve(destPath));
  }

  private managedDirectory(name: 'backups' | 'recovery') {
    const path = join(this.directory, name);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    if (!lstatSync(path).isDirectory()) throw new Error('账本目录无效');
    return path;
  }

  createBackup(mode: StorageMode) {
    if (!isMode(mode)) throw new Error('无效的账本模式');
    const createdAt = new Date().toISOString();
    const fileName = `${mode}-${createdAt.replace(/:/g, '-')}-${randomUUID()}.db`;
    const path = join(this.managedDirectory('backups'), fileName);
    const temporary = `${path}.tmp`;
    try {
      this.backupToFile(mode, temporary);
      const copy = new sqlite.DatabaseSync(temporary, { readOnly: true });
      let revision: number;
      try {
        if (copy.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw new Error('备份完整性校验失败');
        // A second process may already have advanced the source since VACUUM completed.
        revision = Number(copy.prepare('SELECT revision FROM ledger_meta WHERE mode=?').get(mode)?.revision);
        if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('备份版本无效');
      } finally { copy.close(); }
      const sizeBytes = statSync(temporary).size;
      renameSync(temporary, path);
      return { ok: true, fileName, createdAt, revision, sizeBytes };
    } finally { rmSync(temporary, { force: true }); }
  }

  private recoveryPath(mode: StorageMode) {
    if (!isMode(mode)) throw new Error('无效的账本模式');
    return join(this.managedDirectory('recovery'), `${mode}.json`);
  }

  readRecovery(mode: StorageMode): LedgerData | undefined {
    const path = this.recoveryPath(mode);
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file) return undefined;
    if (!file.isFile()) throw new Error('恢复快照无效');
    return JSON.parse(readFileSync(path, 'utf8'));
  }

  writeRecovery(mode: StorageMode, data: LedgerData) {
    const path = this.recoveryPath(mode);
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(data), { flag: 'wx', mode: 0o600, flush: true });
      renameSync(temporary, path);
    } finally { rmSync(temporary, { force: true }); }
  }

  close() {
    for (const db of this.connections.values()) db.close();
    this.connections.clear();
  }
}
