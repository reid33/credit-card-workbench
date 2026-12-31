import { BENEFICIARY_LABELS, CAR_CATEGORIES, NATURE_LABELS, type LedgerData } from '../domain/types';
import { summarizeWorkLedger, validateWorkEntry, WORK_STATUSES } from '../domain/workLedger';
import { validDate, validateBankDocuments } from '../domain/accounts';
import { valuePoints } from '../domain/points';
import { BENEFIT_CATEGORIES, benefitStatus, RESET_CYCLES } from '../domain/benefits';
import { validatePolicy } from '../domain/wealthPolicy';
import { validateRewardPlan } from '../domain/recommendation';
import { withJournal } from '../domain/journal';
import { auditJournal } from '../domain/auditEngine';
import { ASSET_CATEGORIES, CNY_RATES, LIQUIDITY_LEVELS, RISK_LEVELS, toCnyCents, valueHolding, withCurrentSnapshot } from '../domain/assets';
import { DEMO_DATA, DEMO_MONTH, DEMO_TODAY, emptyLedger } from './demoData';
import { conflictMessage, createServerBackup, personalSqliteBound, probeLocalDisk, readLocalLedgerSnapshot,
  readLocalRecovery, saveToLocalDisk, writeLocalRecovery } from './localDisk';
import type { BackupDiff, LedgerRepository, StorageMode } from './repository';

const DB_NAMES: Record<StorageMode, string> = { demo: 'cc_demo_db', personal: 'cc_personal_db' };
const STORE = 'ledger';
const KEY = 'current';
const SNAPSHOT_KEY = 'recoverySnapshot';
const shanghaiDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function normalizeLedger(data: LedgerData): LedgerData {
  const normalized = { ...data, schemaVersion: 3, assets: data.assets ?? [], netWorthSnapshots: data.netWorthSnapshots ?? [],
    pointPrograms: data.pointPrograms ?? [], cardBenefits: data.cardBenefits ?? [], cardRewards: data.cardRewards ?? [],
    bankAccounts: data.bankAccounts ?? [], incomeRecords: data.incomeRecords ?? [], accountTransfers: data.accountTransfers ?? [],
    workEntries: data.workEntries ?? [], subjects: data.subjects ?? [] };
  return data.schemaVersion === 1 || !data.journalEntries || !data.postings ? withJournal(normalized) : normalized;
}

const includesKey = (labels: object, key: string) => Object.prototype.hasOwnProperty.call(labels, key);
const text = (value: string) => typeof value === 'string' && !!value.trim();

function checkIds(rows: { id: string }[]) {
  if (!Array.isArray(rows) || rows.some(row => !row || !text(row.id)) || new Set(rows.map(row => row.id)).size !== rows.length) {
    throw new Error('积分、权益、收益或快照明细缺失或编号重复');
  }
}

function validateWealth(data: LedgerData) {
  const cards = new Set(data.cards.map(row => row.id));
  const pools = data.pointPrograms ?? [];
  const benefits = data.cardBenefits ?? [];
  const rewards = data.cardRewards ?? [];
  for (const rows of [pools, benefits, rewards]) checkIds(rows);
  for (const card of data.cards) if (card.rewardPlan !== undefined) validateRewardPlan(card.rewardPlan);
  for (const pool of pools) {
    if (!text(pool.bankName) || !text(pool.programName) || !text(pool.updatedAt) || !validDate(pool.updatedAt.slice(0, 10))
      || !Array.isArray(pool.linkedCardIds) || pool.linkedCardIds.some(id => !cards.has(id))
      || new Set(pool.linkedCardIds).size !== pool.linkedCardIds.length) throw new Error('积分池字段或关联卡片无效');
    valuePoints(pool, pool.updatedAt);
  }
  for (const item of benefits) {
    if (!text(item.name) || !cards.has(item.cardId) || !BENEFIT_CATEGORIES.includes(item.category) || !RESET_CYCLES.includes(item.resetCycle)
      || typeof item.needBooking !== 'boolean' || typeof item.note !== 'string') throw new Error('权益字段或所属卡片无效');
    benefitStatus(item, item.expiresAt);
  }
  for (const row of rewards) {
    if (!cards.has(row.cardId) || !validDate(row.date) || !Number.isSafeInteger(row.amountCents) || row.amountCents < 0
      || !['cashback', 'redemption', 'benefit'].includes(row.kind) || (row.kind !== 'benefit' && !row.amountCents)
      || (row.kind === 'benefit' && !benefits.some(item => item.id === row.benefitId && item.cardId === row.cardId))
      || (row.kind === 'redemption' && (!Number.isSafeInteger(row.points) || row.points <= 0 || !pools.some(pool => pool.id === row.programId)))) {
      throw new Error('实际收益金额、日期或来源无效');
    }
  }
  if (data.investmentPolicy !== undefined) validatePolicy(data.investmentPolicy);
}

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
    if (point.investments !== undefined) {
      checkIds(point.investments);
      for (const item of point.investments) {
        if (!includesKey(CNY_RATES, item.currency)) throw new Error('持仓快照币种无效');
        toCnyCents(item.costCents, item.currency);
        toCnyCents(item.marketValueCents, item.currency);
      }
    }
  }
}

function validateBackup(raw: string): LedgerData {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || ![1, 2, 3].includes((parsed as LedgerData).schemaVersion)) throw new Error('备份版本不受支持，仅支持 schemaVersion 1、2、3');
  const data = parsed as LedgerData;
  const arrayKeys: Array<'cards' | 'transactions' | 'statements' | 'repayments' | 'refundAllocations' | 'importBatches'> = ['cards', 'transactions', 'statements', 'repayments', 'refundAllocations', 'importBatches'];
  for (const key of arrayKeys) {
    if (!Array.isArray(data[key])) throw new Error(`备份缺少数组字段：${key}`);
  }
  for (const key of ['assets', 'netWorthSnapshots', 'categoryRules', 'subjects', 'workEntries',
    'bankAccounts', 'incomeRecords', 'accountTransfers', 'journalEntries', 'postings', 'pointPrograms', 'cardBenefits', 'cardRewards'] as const) {
    if (data[key] !== undefined && !Array.isArray(data[key])) throw new Error(`备份字段须为数组：${key}`);
  }
  if (data.schemaVersion >= 2 && (!data.journalEntries || !data.postings)) throw new Error('备份缺少分录或过账行');
  validateWealth(data);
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
    return this.mode === 'demo' ? DEMO_TODAY : shanghaiDate.format(new Date());
  }

  private forStorage(data: LedgerData) {
    const normalized = withJournal(normalizeLedger(data));
    validateBankDocuments(normalized);
    validateWealth(normalized);
    return normalized;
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
    const normalized = this.forStorage(data);
    // Only a ledger edit advances monthly history. Backup and recovery are read-only.
    const next = data.assets?.length || data.bankAccounts?.length || data.netWorthSnapshots?.length
      ? withCurrentSnapshot(normalized, this.currentMonth) : normalized;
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
    return calculateBackupDiff(validateBackup(raw), current ?? await this.load());
  }

  async importJson(raw: string, current?: LedgerData, baseRevision = this.revision): Promise<{ data: LedgerData; beforeSnapshot: string; diff: BackupDiff }> {
    const currentData = current ?? await this.load();
    const expectedRevision = baseRevision ?? this.revision;
    const next = validateBackup(raw);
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
