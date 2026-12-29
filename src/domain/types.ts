import type { AssetItem, NetWorthSnapshot } from './assets';

export type CardStatus = 'active' | 'archived';
export type TransactionType =
  | 'expense'
  | 'refund'
  | 'repayment'
  | 'utility_payment'
  | 'annual_fee'
  | 'interest'
  | 'late_fee'
  | 'installment_fee'
  | 'excluded';
export type Category =
  | '餐饮'
  | '出行交通'
  | '购物'
  | '住宿旅行'
  | '订阅数码'
  | '医疗教育'
  | '家庭人情'
  | '其他';
export type SourceStatus = 'imported' | 'statement_checked';
export type CategoryConfidence = 'uncertain' | 'confirmed' | 'learned' | 'inferred';
export const NATURE_LABELS = { essential: '必需消费', recurring: '长期固定', occasional: '偶然消费' };
export const BENEFICIARY_LABELS = { self: '自己', spouse: '配偶', child: '孩子', elder: '长辈', family: '家庭共用', social: '应酬人情' };
export const CAR_CATEGORIES = { energy: '油费/充电', insurance: '车险', maintenance: '保养维修', parking: '停车过路', other: '洗车/其他' };
export type CarCategory = keyof typeof CAR_CATEGORIES;
export interface PhysicalSubject { id: string; name: string }
export type WorkStatus = 'pending' | 'submitted' | 'reimbursed';
export interface WorkLedgerEntry {
  id: string;
  date: string;
  type: 'deposit' | 'reimbursement_in' | 'expense';
  title: string;
  amountCents: number;
  status: WorkStatus | 'received';
  note?: string;
  expenseKey?: string;
}
export type SpendingNature = keyof typeof NATURE_LABELS;
export type Beneficiary = keyof typeof BENEFICIARY_LABELS;
export interface SpendingProfile {
  spendingNature?: SpendingNature;
  beneficiary?: Beneficiary;
  subjectId?: string;
  carCategory?: CarCategory;
}
export type ResolvedProfile = SpendingProfile & { spendingNature: SpendingNature; beneficiary: Beneficiary };
export interface CategoryRule extends SpendingProfile {
  id: string;
  pattern: string;
  matchType: 'exact' | 'keyword';
  category: Category;
  createdAt: string;
  hitCount: number;
}
export type ReviewStatus = 'auto_pass' | 'pending' | 'confirmed' | 'flagged';
export type FeeStatus = 'discovered' | 'pending_check' | 'resolved' | 'refunded';
export type CoverageStatus = 'missing' | 'summary_only' | 'partial_details' | 'complete_details';
export type EvidenceType = 'user_declared' | 'bank_confirmed';
export type StatementPaymentStatus =
  | 'unpaid'
  | 'partial'
  | 'user_marked_paid'
  | 'bank_confirmed_paid'
  | 'unknown';

export interface WaiverProgress {
  completed: number;
  target: number;
  updatedAt: string;
}

export interface Card {
  id: string;
  bankName: string;
  cardName: string;
  last4: string;
  creditLimitCents: number;
  billingDay?: number;
  dueDay?: number;
  annualFeeMonth?: number;
  waiverRuleText?: string;
  waiverManualProgress?: WaiverProgress;
  tags: string[];
  status: CardStatus;
  themeColor: string;
}

export interface Transaction extends SpendingProfile {
  id: string;
  isWorkAdvance?: boolean;
  workReimbursementStatus?: WorkStatus;
  cardId: string;
  type: TransactionType;
  merchant: string;
  amountCents: number;
  transactionDate: string;
  statementPeriod: string;
  category: Category;
  categoryConfidence?: CategoryConfidence;
  sourceStatus: SourceStatus;
  reviewStatus: ReviewStatus;
  feeStatus?: FeeStatus;
  note?: string;
  importBatchId?: string;
  sourceFingerprint?: string;
  linkedTransactionId?: string;
}

export interface RefundAllocation {
  id: string;
  refundTransactionId: string;
  expenseTransactionId: string;
  amountCents: number;
  createdAt: string;
  note?: string;
}

export interface Statement {
  id: string;
  cardId: string;
  statementPeriod: string;
  statementBalanceCents: number;
  minimumPaymentCents: number;
  dueDate: string;
  remainingAmountAsOfCents?: number;
  balanceAsOf?: string;
  coverageStatus: CoverageStatus;
  sourceNote?: string;
  importBatchId?: string;
}

export interface RepaymentRecord {
  paymentId: string;
  statementId: string;
  cardId: string;
  amountCents: number;
  paidDate: string;
  evidenceType: EvidenceType;
  note?: string;
}

export interface ImportBatch {
  id: string;
  createdAt: string;
  sourceName: string;
  fingerprint: string;
  transactionIds: string[];
  status: 'active' | 'revoked';
}

export interface AppSettings {
  reviewThresholdCents: number;
  thresholdComparison: '>' | '>=';
}

export interface LedgerData {
  schemaVersion: number;
  cards: Card[];
  transactions: Transaction[];
  refundAllocations: RefundAllocation[];
  statements: Statement[];
  repayments: RepaymentRecord[];
  importBatches: ImportBatch[];
  merchantRules: Record<string, Category>;
  categoryRules?: CategoryRule[];
  assets?: AssetItem[];
  netWorthSnapshots?: NetWorthSnapshot[];
  subjects?: PhysicalSubject[];
  workEntries?: WorkLedgerEntry[];
  settings: AppSettings;
  updatedAt: string;
}

export interface SyncPayload {
  runId: string;
  executedAt: string;
  status: 'success' | 'partial' | 'failed';
  sourceAccount: string;
  syncWindow: { from: string; to: string };
  coverageStatus: CoverageStatus;
  statementId?: string;
  batchId?: string;
  idempotencyKey: string;
  errorReason?: string;
}

export const CATEGORIES: Category[] = [
  '餐饮',
  '出行交通',
  '购物',
  '住宿旅行',
  '订阅数码',
  '医疗教育',
  '家庭人情',
  '其他',
];

export const TRANSACTION_TYPES: TransactionType[] = [
  'expense',
  'refund',
  'repayment',
  'utility_payment',
  'annual_fee',
  'interest',
  'late_fee',
  'installment_fee',
  'excluded',
];

export const EMPTY_LEDGER: LedgerData = {
  schemaVersion: 1,
  cards: [],
  transactions: [],
  refundAllocations: [],
  statements: [],
  repayments: [],
  importBatches: [],
  merchantRules: {},
  assets: [],
  netWorthSnapshots: [],
  subjects: [],
  workEntries: [],
  settings: { reviewThresholdCents: 30000, thresholdComparison: '>' },
  updatedAt: new Date(0).toISOString(),
};
