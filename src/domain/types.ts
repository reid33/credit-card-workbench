import type { AssetItem, NetWorthSnapshot } from './assets';
import type { PointProgram } from './points';
import type { CardBenefit } from './benefits';
import type { InvestmentPolicy } from './wealthPolicy';
import type { RewardPlan } from './recommendation';

export type CardStatus = 'active' | 'archived';
export type AnnualFeePolicy = 'lifetime_free' | 'waivable' | 'rigid';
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
export type WorkPaymentMethod = 'cash' | 'card' | 'bank';
export interface WorkBook {
  id: string;
  name: string;
  kind: 'internal' | 'external' | 'custom';
  description?: string;
}
export interface WorkLedgerEntry {
  id: string;
  workBookId?: string;
  date: string;
  type: 'deposit' | 'reimbursement_in' | 'expense';
  paymentMethod?: WorkPaymentMethod;
  targetBankAccountId?: string;
  title: string;
  amountCents: number;
  status: WorkStatus | 'received';
  note?: string;
  expenseKey?: string;
  linkedIncomeId?: string;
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
  category?: Category;
  createdAt: string;
  hitCount: number;
}
export type ReviewStatus = 'auto_pass' | 'pending' | 'confirmed' | 'manual_pass' | 'flagged';
export type FeeStatus = 'open' | 'investigating' | 'resolved' | 'refunded' | 'waived' | 'discovered' | 'pending_check';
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
  annualFeePolicy?: AnnualFeePolicy;
  annualFeeCents?: number;
  annualFeeMonth?: number;
  waiverRuleText?: string;
  waiverManualProgress?: WaiverProgress;
  waiverProgressYear?: number;
  rewardPlan?: RewardPlan;
  tags: string[];
  status: CardStatus;
  themeColor: string;
}

export interface Transaction extends SpendingProfile {
  id: string;
  batchId?: string;
  learnedRuleId?: string;
  duplicateReviewed?: boolean;
  isWorkAdvance?: boolean;
  workBookId?: string;
  workReimbursementStatus?: WorkStatus;
  /** Funding instrument: a credit card or a bank account (disjoint IDs). */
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
  /** Post-close imports confirmed at conversion. Already reflected in a bank snapshot, if present. */
  deductedRepaymentCents?: number;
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
  batchId?: string;
}

export const ACCOUNT_TYPES = { checking: '活期储蓄', savings: '定期 / 储蓄', brokerage_cash: '券商资金户', digital_wallet: '电子钱包' };
export const TRANSFER_KINDS = { bank_transfer: '银行互转', card_repayment: '储蓄卡还信用卡', brokerage_transfer: '理财资金划转', work_deposit: '单位备用金划入' };
export const INCOME_TYPES = { salary: '工资收入', investment: '已实现收益 / 分红', family_gift: '长辈赠与', reimbursement: '报销回款', other: '其他收入' };
export const WORK_ACCOUNT = 'work:receivable';

export interface BankAccount {
  id: string;
  bankName: string;
  alias: string;
  last4: string;
  accountType: keyof typeof ACCOUNT_TYPES;
  openingDate: string;
  openingBalanceCents: number;
  reconciledBalanceCents?: number;
  reconciledAsOf?: string;
  themeColor: string;
}

export interface AccountTransfer {
  id: string;
  date: string;
  fromAccountId: string;
  toAccountId: string;
  amountCents: number;
  kind: keyof typeof TRANSFER_KINDS;
  linkedStatementId?: string;
  linkedPaymentId?: string;
  note: string;
  batchId?: string;
}

export interface IncomeRecord {
  id: string;
  date: string;
  accountId: string;
  incomeType: keyof typeof INCOME_TYPES;
  source: string;
  amountCents: number;
  note: string;
  batchId?: string;
}

export interface JournalEntry {
  id: string;
  sourceType: 'transaction' | 'work' | 'income' | 'transfer' | 'repayment';
  sourceId: string;
  date: string;
  status: 'posted' | 'voided';
}

export interface Posting {
  journalId: string;
  accountCode: string;
  debitCents: number;
  creditCents: number;
}

export interface ImportBatch {
  id: string;
  createdAt: string;
  sourceName: string;
  fingerprint: string;
  transactionIds: string[];
  impact?: { addedCards: number; updatedCards: number; addedStatements: number; updatedStatements: number };
  status: 'active' | 'revoked';
}

export interface AppSettings {
  reviewThresholdCents: number;
  thresholdComparison: '>' | '>=';
}

// Realized value only. Estimates never enter this register or the cash journal.
export type CardReward = { id: string; date: string; cardId: string; amountCents: number } & (
  | { kind: 'cashback' }
  | { kind: 'redemption'; programId: string; points: number }
  | { kind: 'benefit'; benefitId: string }
);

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
  pointPrograms?: PointProgram[];
  cardBenefits?: CardBenefit[];
  cardRewards?: CardReward[];
  investmentPolicy?: InvestmentPolicy;
  subjects?: PhysicalSubject[];
  workBooks?: WorkBook[];
  workEntries?: WorkLedgerEntry[];
  workOpeningCents?: number;
  bankAccounts?: BankAccount[];
  accountTransfers?: AccountTransfer[];
  incomeRecords?: IncomeRecord[];
  journalEntries?: JournalEntry[];
  postings?: Posting[];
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
  schemaVersion: 3,
  pointPrograms: [],
  cardBenefits: [],
  cardRewards: [],
  bankAccounts: [],
  accountTransfers: [],
  incomeRecords: [],
  journalEntries: [],
  postings: [],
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
