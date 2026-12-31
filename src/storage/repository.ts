import type { LedgerData } from '../domain/types';

export type StorageMode = 'demo' | 'personal';

export interface BackupDiff {
  cardsAdded: number;
  cardsRemoved: number;
  transactionsAdded: number;
  transactionsRemoved: number;
  statementsChanged: number;
  assetsAdded: number;
  assetsRemoved: number;
  snapshotCount: number;
  bankCount: number;
  incomeCount: number;
  transferCount: number;
  pointProgramCount: number;
  benefitCount: number;
  investmentPolicyCount: number;
  rewardCount: number;
}

export interface LedgerRepository {
  readonly mode: StorageMode;
  getRevision(): number | undefined;
  load(): Promise<LedgerData>;
  reload(minimumRevision?: number): Promise<LedgerData>;
  save(data: LedgerData, baseRevision?: number): Promise<void>;
  resetDemo(baseRevision?: number): Promise<LedgerData>;
  getRecoverySnapshot(): Promise<string | undefined>;
  exportJson(data?: LedgerData): Promise<string>;
  diffBackup(raw: string, current?: LedgerData): Promise<BackupDiff>;
  importJson(raw: string, current?: LedgerData, baseRevision?: number): Promise<{ data: LedgerData; beforeSnapshot: string; diff: BackupDiff }>;
}
