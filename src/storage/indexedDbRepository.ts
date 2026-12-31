import type { LedgerData } from '../domain/types';
import { normalizeSnapshot, validateLedger } from '../domain/validateLedger';
import { shanghaiToday } from '../domain/businessDate';
import { withJournal } from '../domain/journal';
import { withCurrentSnapshot } from '../domain/assets';
import { DEMO_DATA, DEMO_MONTH, DEMO_TODAY, emptyLedger } from './demoData';
import { conflictMessage, createServerBackup, personalSqliteBound, probeLocalDisk, readLocalLedgerSnapshot,
  readLocalRecovery, saveToLocalDisk, writeLocalRecovery } from './localDisk';
import type { BackupDiff, LedgerRepository, StorageMode } from './repository';

const DB_NAMES: Record<StorageMode, string> = { demo: 'cc_demo_db', personal: 'cc_personal_db' };
const STORE = 'ledger';
const KEY = 'current';
const SNAPSHOT_KEY = 'recoverySnapshot';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function normalizeLedger(data: LedgerData): LedgerData {
  const normalized = { ...data, schemaVersion: 3, assets: data.assets ?? [], netWorthSnapshots: data.netWorthSnapshots ?? [],
    pointPrograms: data.pointPrograms ?? [], cardBenefits: data.cardBenefits ?? [], cardRewards: data.cardRewards ?? [],
    bankAccounts: data.bankAccounts ?? [], incomeRecords: data.incomeRecords ?? [], accountTransfers: data.accountTransfers ?? [],
    workEntries: data.workEntries ?? [], subjects: data.subjects ?? [] };
  return data.schemaVersion === 1 || data.journalEntries === undefined || data.postings === undefined ? withJournal(normalized) : normalized;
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
    statementsChanged: next.statements.filter((item) => oldStatement.get(item.id) !== JSON.stringify(item)).length
      + countDifference(current.statements, next.statements),
    assetsAdded: countDifference(next.assets ?? [], current.assets ?? []),
    assetsRemoved: countDifference(current.assets ?? [], next.assets ?? []),
    snapshotCount: next.netWorthSnapshots?.length ?? 0,
    bankCount: next.bankAccounts?.length ?? 0,
    incomeCount: next.incomeRecords?.length ?? 0,
    transferCount: next.accountTransfers?.length ?? 0,
    pointProgramCount: next.pointPrograms?.length ?? 0,
    benefitCount: next.cardBenefits?.length ?? 0,
    investmentPolicyCount: next.investmentPolicy ? 1 : 0,
    rewardCount: next.cardRewards?.length ?? 0,
  };
}

export class IndexedDbRepository implements LedgerRepository {
  readonly mode: StorageMode;
  private memory?: LedgerData;
  // Keep the version of this instance's snapshot, even if another instance reads the same mode.
  private revision?: number;
  private sqliteRequired = false;
  private recoverySnapshot?: string;

  constructor(mode: StorageMode) { this.mode = mode; }

  getRevision() { return this.revision; }

  // Read both fields together: another pending read/write may have completed since the caller awaited a save.
  getSnapshot() {
    if (!this.memory) throw new Error('账本尚未加载');
    return { data: clone(this.memory), revision: this.revision };
  }

  private async backend() {
    const disk = await probeLocalDisk();
    if (disk?.storage === 'sqlite' || (this.mode === 'personal' && personalSqliteBound())) this.sqliteRequired = true;
    if (disk?.ledgerOk === false || (this.sqliteRequired && disk?.storage !== 'sqlite')) {
      throw new Error('SQLite 账本服务不可用，已暂停读写，请重新连接');
    }
    return disk;
  }

  get currentMonth() {
    return this.mode === 'demo' ? DEMO_MONTH : this.today.slice(0, 7);
  }

  get today() {
    return this.mode === 'demo' ? DEMO_TODAY : shanghaiToday();
  }

  private forStorage(data: LedgerData, advanceMonth = false) {
    const normalized = normalizeLedger(data);
    const next = advanceMonth && (data.assets?.length || data.bankAccounts?.length || data.netWorthSnapshots?.length)
      ? withCurrentSnapshot(normalized, this.currentMonth) : normalized;
    validateLedger(next, this.today);
    return next;
  }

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
    return this.reload();
  }

  async reload(minimumRevision?: number): Promise<LedgerData> {
    const disk = await this.backend();
    if (disk) {
      const stored = await readLocalLedgerSnapshot(this.mode, minimumRevision ?? this.revision);
      if (stored) {
        if ((stored.revision ?? -1) < (this.revision ?? -1)) throw new Error('读取到旧版账本，请重新连接');
        this.memory = normalizeLedger(stored.data);
        this.revision = stored.revision;
      } else {
        this.revision = undefined;
        this.memory = this.mode === 'demo' ? clone(DEMO_DATA) : emptyLedger();
        await this.save(this.memory);
      }
      return clone(this.memory);
    }
    const db = await this.open();
    if (!db) {
      // With no persistent backend this session's copy is the only ledger.
      this.memory ??= this.mode === 'demo' ? clone(DEMO_DATA) : emptyLedger();
      return clone(this.memory);
    }
    const stored = await new Promise<LedgerData | undefined>((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
      request.onsuccess = () => resolve(request.result as LedgerData | undefined);
      request.onerror = () => reject(request.error);
    });
    db.close();
    if (stored) this.memory = normalizeLedger(stored);
    else {
      this.memory = this.mode === 'demo' ? clone(DEMO_DATA) : emptyLedger();
      await this.save(this.memory);
    }
    return clone(this.memory);
  }

  async save(data: LedgerData, baseRevision = this.revision): Promise<void> {
    // Only a ledger edit advances monthly history. Backup and recovery are read-only.
    const next = this.forStorage(data, true);
    await this.persist({ ...next, updatedAt: new Date().toISOString() }, baseRevision);
  }

  private async persist(data: LedgerData, baseRevision: number | undefined) {
    const next = clone(data);
    const disk = await this.backend();
    if (disk) {
      if (disk.storage === 'sqlite' && (baseRevision === undefined || this.revision === undefined)) {
        throw new Error('请先刷新获取最新账本后再保存');
      }
      const revision = await saveToLocalDisk(this.mode, next, baseRevision);
      // SSE may already have loaded this commit or a later one before its PUT response arrives.
      if (this.revision === undefined || (revision !== undefined && revision > this.revision)) {
        this.revision = revision;
        this.memory = next;
      }
      return;
    }
    const db = await this.open();
    if (db) {
      try {
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(STORE, 'readwrite');
          transaction.oncomplete = () => resolve();
          transaction.onabort = () => reject(transaction.error);
          transaction.objectStore(STORE).put(next, KEY);
        });
      } finally { db.close(); }
    }
    this.memory = next;
  }

  async getRecoverySnapshot(): Promise<string | undefined> {
    const disk = await this.backend();
    if (disk) return readLocalRecovery(this.mode);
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

  async resetDemo(baseRevision = this.revision): Promise<LedgerData> {
    if (this.mode !== 'demo') throw new Error('只有演示库支持重置');
    const data = clone(DEMO_DATA);
    await this.save(data, baseRevision);
    return data;
  }

  async exportJson(data?: LedgerData): Promise<string> {
    return JSON.stringify(this.forStorage(data ?? await this.load()), null, 2);
  }

  async diffBackup(raw: string, current?: LedgerData): Promise<BackupDiff> {
    return calculateBackupDiff(normalizeSnapshot(JSON.parse(raw), this.today), current ?? await this.load());
  }

  async importJson(raw: string, current?: LedgerData, baseRevision = this.revision): Promise<{ data: LedgerData; beforeSnapshot: string; diff: BackupDiff }> {
    const currentData = current ?? await this.load();
    const expectedRevision = baseRevision ?? this.revision;
    const next = normalizeSnapshot(JSON.parse(raw), this.today);
    const beforeSnapshot = await this.exportJson(currentData);
    const diff = calculateBackupDiff(next, currentData);
    const disk = await this.backend();
    if (disk) {
      if (disk.storage === 'sqlite') {
        if (expectedRevision === undefined || expectedRevision !== this.revision) throw new Error(conflictMessage);
        if (disk.capabilities?.serverBackup) {
          const backup = await createServerBackup(this.mode);
          if (backup.revision !== expectedRevision) throw new Error(conflictMessage);
        }
      }
      await writeLocalRecovery(this.mode, beforeSnapshot, expectedRevision);
    } else {
      const snapshotDb = await this.open();
      if (snapshotDb) {
        try {
          await new Promise<void>((resolve, reject) => {
            const tx = snapshotDb.transaction(STORE, 'readwrite');
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
            tx.objectStore(STORE).put(beforeSnapshot, SNAPSHOT_KEY);
          });
        } finally { snapshotDb.close(); }
      }
      this.recoverySnapshot = beforeSnapshot;
    }
    // Restore the validated journal and historical snapshots verbatim, even for the current month.
    await this.persist(next, expectedRevision);
    return { data: await this.load(), beforeSnapshot, diff };
  }
}
