import type { LedgerData } from '../domain/types';
import { DEMO_DATA, emptyLedger } from './demoData';
import type { BackupDiff, LedgerRepository, StorageMode } from './repository';

const DB_NAMES: Record<StorageMode, string> = { demo: 'cc_demo_db', personal: 'cc_personal_db' };
const STORE = 'ledger';
const KEY = 'current';
const SNAPSHOT_KEY = 'recoverySnapshot';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function validateBackup(raw: string): LedgerData {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || (parsed as LedgerData).schemaVersion !== 1) throw new Error('备份版本不受支持，仅支持 schemaVersion 1');
  const data = parsed as LedgerData;
  const arrayKeys: Array<'cards' | 'transactions' | 'statements' | 'repayments' | 'refundAllocations' | 'importBatches'> = ['cards', 'transactions', 'statements', 'repayments', 'refundAllocations', 'importBatches'];
  for (const key of arrayKeys) {
    if (!Array.isArray(data[key])) throw new Error(`备份缺少数组字段：${key}`);
  }
  return data;
}

export function calculateBackupDiff(next: LedgerData, current: LedgerData): BackupDiff {
  const countDifference = (a: { id: string }[], b: { id: string }[]) => {
    const ids = new Set(b.map((item) => item.id));
    return a.filter((item) => !ids.has(item.id)).length;
  };
  const oldStatement = new Map(current.statements.map((item) => [item.id, JSON.stringify(item)]));
  return {
    cardsAdded: countDifference(next.cards, current.cards),
    cardsRemoved: countDifference(current.cards, next.cards),
    transactionsAdded: countDifference(next.transactions, current.transactions),
    transactionsRemoved: countDifference(current.transactions, next.transactions),
    statementsChanged: next.statements.filter((item) => oldStatement.get(item.id) !== JSON.stringify(item)).length,
  };
}

export class IndexedDbRepository implements LedgerRepository {
  readonly mode: StorageMode;
  private memory?: LedgerData;
  private recoverySnapshot?: string;

  constructor(mode: StorageMode) { this.mode = mode; }

  private open(): Promise<IDBDatabase | undefined> {
    if (typeof indexedDB === 'undefined') return Promise.resolve(undefined);
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAMES[this.mode], 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async load(): Promise<LedgerData> {
    if (this.memory) return clone(this.memory);
    const db = await this.open();
    if (!db) {
      this.memory = this.mode === 'demo' ? clone(DEMO_DATA) : emptyLedger();
      return clone(this.memory);
    }
    const stored = await new Promise<LedgerData | undefined>((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
      request.onsuccess = () => resolve(request.result as LedgerData | undefined);
      request.onerror = () => reject(request.error);
    });
    db.close();
    if (stored) this.memory = stored;
    else {
      this.memory = this.mode === 'demo' ? clone(DEMO_DATA) : emptyLedger();
      await this.save(this.memory);
    }
    return clone(this.memory);
  }

  async save(data: LedgerData): Promise<void> {
    this.memory = clone({ ...data, updatedAt: new Date().toISOString() });
    const db = await this.open();
    if (!db) return;
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(STORE, 'readwrite').objectStore(STORE).put(this.memory, KEY);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    db.close();
  }

  async getRecoverySnapshot(): Promise<string | undefined> {
    if (this.recoverySnapshot) return this.recoverySnapshot;
    const db = await this.open();
    if (!db) return undefined;
    const snapshot = await new Promise<string | undefined>((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(SNAPSHOT_KEY);
      request.onsuccess = () => resolve(request.result as string | undefined);
      request.onerror = () => reject(request.error);
    });
    db.close();
    this.recoverySnapshot = snapshot;
    return snapshot;
  }

  async resetDemo(): Promise<LedgerData> {
    if (this.mode !== 'demo') throw new Error('只有演示库支持重置');
    const data = clone(DEMO_DATA);
    await this.save(data);
    return data;
  }

  async exportJson(data?: LedgerData): Promise<string> {
    return JSON.stringify({ ...(data ?? await this.load()), schemaVersion: 1 }, null, 2);
  }

  async diffBackup(raw: string, current?: LedgerData): Promise<BackupDiff> {
    return calculateBackupDiff(validateBackup(raw), current ?? await this.load());
  }

  async importJson(raw: string, current?: LedgerData): Promise<{ data: LedgerData; beforeSnapshot: string; diff: BackupDiff }> {
    const currentData = current ?? await this.load();
    const next = validateBackup(raw);
    const beforeSnapshot = await this.exportJson(currentData);
    const diff = calculateBackupDiff(next, currentData);
    this.recoverySnapshot = beforeSnapshot;
    const snapshotDb = await this.open();
    if (snapshotDb) {
      await new Promise<void>((resolve, reject) => {
        const request = snapshotDb.transaction(STORE, 'readwrite').objectStore(STORE).put(beforeSnapshot, SNAPSHOT_KEY);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
      snapshotDb.close();
    }
    await this.save(next);
    return { data: clone(next), beforeSnapshot, diff };
  }
}
