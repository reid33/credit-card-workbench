import { BENEFICIARY_LABELS, CAR_CATEGORIES, NATURE_LABELS, type LedgerData } from '../domain/types';
import { summarizeWorkLedger, validateWorkEntry, WORK_STATUSES } from '../domain/workLedger';
import { validateBankDocuments } from '../domain/accounts';
import { withJournal } from '../domain/journal';
import { auditJournal } from '../domain/auditEngine';
import { ASSET_CATEGORIES, CNY_RATES, LIQUIDITY_LEVELS, RISK_LEVELS, valueHolding, withCurrentSnapshot } from '../domain/assets';
import { DEMO_DATA, DEMO_MONTH, emptyLedger } from './demoData';
import type { BackupDiff, LedgerRepository, StorageMode } from './repository';

const DB_NAMES: Record<StorageMode, string> = { demo: 'cc_demo_db', personal: 'cc_personal_db' };
const STORE = 'ledger';
const KEY = 'current';
const SNAPSHOT_KEY = 'recoverySnapshot';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function normalizeLedger(data: LedgerData): LedgerData {
  const normalized = { ...data, schemaVersion: 2, assets: data.assets ?? [], netWorthSnapshots: data.netWorthSnapshots ?? [],
    bankAccounts: data.bankAccounts ?? [], incomeRecords: data.incomeRecords ?? [], accountTransfers: data.accountTransfers ?? [],
    workEntries: data.workEntries ?? [], subjects: data.subjects ?? [] };
  return data.schemaVersion === 1 || !data.journalEntries || !data.postings ? withJournal(normalized) : normalized;
}

const includesKey = (labels: object, key: string) => Object.prototype.hasOwnProperty.call(labels, key);

function validatePortfolio(data: LedgerData) {
  const ids = new Set<string>();
  let totalValue = 0;
  let totalCost = 0;
  for (const item of data.assets ?? []) {
    if (!item || ![item.id, item.name, item.platform, item.updatedAt].every(field => typeof field === 'string' && field.trim())
      || ids.has(item.id) || (item.note !== undefined && typeof item.note !== 'string')
      || !includesKey(ASSET_CATEGORIES, item.category) || !includesKey(CNY_RATES, item.currency)
      || !includesKey(RISK_LEVELS, item.riskLevel) || !includesKey(LIQUIDITY_LEVELS, item.liquidity)) throw new Error('备份中的持仓字段无效或编号重复');
    ids.add(item.id);
    if (item.linkedBankAccountId !== undefined && !data.bankAccounts?.some(row => row.id === item.linkedBankAccountId)) {
      throw new Error('持仓绑定的银行账户不存在');
    }
    const holding = valueHolding(item);
    totalValue += holding.valueCnyCents;
    totalCost += holding.costCnyCents;
  }
  if (!Number.isSafeInteger(totalValue) || !Number.isSafeInteger(totalCost)) throw new Error('备份中的资产金额超出安全范围');
  const months = new Set<string>();
  for (const point of data.netWorthSnapshots ?? []) {
    if (!point || !/^\d{4}-(0[1-9]|1[0-2])$/.test(point.month) || months.has(point.month)
      || ![point.totalAssetsCents, point.totalLiabilitiesCents].every(value => Number.isSafeInteger(value) && value >= 0)
      || point.netWorthCents !== point.totalAssetsCents - point.totalLiabilitiesCents) throw new Error('备份中的净资产快照无效或月份重复');
    months.add(point.month);
  }
}

function validateBackup(raw: string): LedgerData {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || ![1, 2].includes((parsed as LedgerData).schemaVersion)) throw new Error('备份版本不受支持，仅支持 schemaVersion 1 或 2');
  const data = parsed as LedgerData;
  const arrayKeys: Array<'cards' | 'transactions' | 'statements' | 'repayments' | 'refundAllocations' | 'importBatches'> = ['cards', 'transactions', 'statements', 'repayments', 'refundAllocations', 'importBatches'];
  for (const key of arrayKeys) {
    if (!Array.isArray(data[key])) throw new Error(`备份缺少数组字段：${key}`);
  }
  for (const key of ['assets', 'netWorthSnapshots', 'categoryRules', 'subjects', 'workEntries',
    'bankAccounts', 'incomeRecords', 'accountTransfers', 'journalEntries', 'postings'] as const) {
    if (data[key] !== undefined && !Array.isArray(data[key])) throw new Error(`备份字段须为数组：${key}`);
  }
  if (data.schemaVersion === 2 && (!data.journalEntries || !data.postings)) throw new Error('v2 备份缺少分录或过账行');
  validateBankDocuments(data);
  const subjects = new Set(['car']);
  for (const item of data.subjects ?? []) {
    if (!item || typeof item.id !== 'string' || !item.id || subjects.has(item.id) || includesKey(BENEFICIARY_LABELS, item.id)
      || typeof item.name !== 'string' || !item.name.trim()) throw new Error('备份中的实物主体无效或重复');
    subjects.add(item.id);
  }
  for (const item of [...data.transactions, ...(data.categoryRules ?? [])]) {
    if ((item.beneficiary !== undefined && !includesKey(BENEFICIARY_LABELS, item.beneficiary))
      || (item.subjectId !== undefined && !subjects.has(item.subjectId))
      || (item.carCategory !== undefined && (item.subjectId !== 'car' || !includesKey(CAR_CATEGORIES, item.carCategory)))
      || (item.spendingNature !== undefined && !includesKey(NATURE_LABELS, item.spendingNature))) throw new Error('备份中的消费归属无效');
  }
  for (const row of data.transactions) {
    if ((row.isWorkAdvance !== undefined && typeof row.isWorkAdvance !== 'boolean') || (row.isWorkAdvance && row.type !== 'expense')
      || (row.workReimbursementStatus !== undefined && (!row.isWorkAdvance || !includesKey(WORK_STATUSES, row.workReimbursementStatus)))) throw new Error('备份中的单位垫付状态无效');
  }
  const ids = new Set<string>();
  for (const entry of data.workEntries ?? []) {
    validateWorkEntry(entry);
    if (ids.has(entry.id)) throw new Error('单位往来编号重复');
    ids.add(entry.id);
  }
  const work = summarizeWorkLedger(data);
  const settled = new Set<string>();
  const linkedIncomes = new Set<string>();
  for (const item of data.workEntries ?? []) {
    if (item.linkedIncomeId !== undefined) {
      const income = data.incomeRecords?.find(row => row.id === item.linkedIncomeId);
      if (!income || !item.expenseKey || income.incomeType !== 'reimbursement' || income.amountCents !== item.amountCents
        || income.date !== item.date || linkedIncomes.has(income.id)) throw new Error('银行报销关联无效或重复');
      linkedIncomes.add(income.id);
    }
    if (!item.expenseKey) continue;
    const expense = work.expenses.find(row => row.key === item.expenseKey);
    if (item.type !== 'reimbursement_in' || !expense || expense.status !== 'reimbursed'
      || item.amountCents !== expense.amountCents || settled.has(item.expenseKey)) throw new Error('报销关联无效或重复');
    settled.add(item.expenseKey);
  }
  validatePortfolio(data);
  const next = normalizeLedger(data);
  const [problem] = auditJournal(next);
  if (problem) throw new Error(`备份分录校验失败：${problem.message}`);
  return next;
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
    assetsAdded: countDifference(next.assets ?? [], current.assets ?? []),
    assetsRemoved: countDifference(current.assets ?? [], next.assets ?? []),
    snapshotCount: next.netWorthSnapshots?.length ?? 0,
    bankCount: next.bankAccounts?.length ?? 0,
    incomeCount: next.incomeRecords?.length ?? 0,
    transferCount: next.accountTransfers?.length ?? 0,
  };
}

export class IndexedDbRepository implements LedgerRepository {
  readonly mode: StorageMode;
  private memory?: LedgerData;
  private recoverySnapshot?: string;

  constructor(mode: StorageMode) { this.mode = mode; }

  get currentMonth() {
    return this.mode === 'demo' ? DEMO_MONTH : new Date().toISOString().slice(0, 7);
  }

  private forStorage(data: LedgerData) {
    const normalized = withJournal(normalizeLedger(data));
    validateBankDocuments(normalized);
    return data.assets?.length || data.bankAccounts?.length || data.netWorthSnapshots?.length ? withCurrentSnapshot(normalized, this.currentMonth) : normalized;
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
    if (stored) this.memory = normalizeLedger(stored);
    else {
      this.memory = this.mode === 'demo' ? clone(DEMO_DATA) : emptyLedger();
      await this.save(this.memory);
    }
    return clone(this.memory);
  }

  async save(data: LedgerData): Promise<void> {
    const next = clone({ ...this.forStorage(data), updatedAt: new Date().toISOString() });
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
    return JSON.stringify(this.forStorage(data ?? await this.load()), null, 2);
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
    return { data: await this.load(), beforeSnapshot, diff };
  }
}
