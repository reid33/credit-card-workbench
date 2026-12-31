import type {
  AppSettings,
  CoverageStatus,
  EvidenceType,
  LedgerData,
  RepaymentRecord,
  Statement,
  StatementPaymentStatus,
  Transaction,
} from './types';

export interface MonthlyMetrics {
  grossConfirmedCents: number;
  pendingCents: number;
  pendingCount: number;
  refundCents: number;
  netCents: number;
  feeCents: number;
  categoryTotals: Record<string, number>;
}

const CONFIRMED: Transaction['reviewStatus'][] = ['auto_pass', 'confirmed', 'manual_pass'];

// ISO calendar days, including day zero, independent of local daylight saving.
export function daysUntil(today: string, date: string) {
  return (Date.parse(date.slice(0, 10)) - Date.parse(today.slice(0, 10))) / 86400000;
}

export function isConfirmedExpense(transaction: Pick<Transaction, 'type' | 'reviewStatus'>): boolean {
  return transaction.type === 'expense' && CONFIRMED.includes(transaction.reviewStatus);
}

export function isOverReviewThreshold(amountCents: number, settings: AppSettings): boolean {
  return settings.thresholdComparison === '>='
    ? amountCents >= settings.reviewThresholdCents
    : amountCents > settings.reviewThresholdCents;
}

export function reviewStatusForImport(
  transaction: Pick<Transaction, 'type' | 'amountCents'>,
  settings: AppSettings,
): Transaction['reviewStatus'] {
  if (transaction.type === 'expense' || transaction.type === 'utility_payment') {
    return isOverReviewThreshold(transaction.amountCents, settings) ? 'pending' : 'auto_pass';
  }
  return 'auto_pass';
}

export function calculateMonthlyMetrics(data: LedgerData, month: string): MonthlyMetrics {
  const monthTransactions = data.transactions.filter((item) => !item.isWorkAdvance && item.transactionDate.startsWith(month));
  const confirmedExpenses = monthTransactions.filter(isConfirmedExpense);
  const pending = monthTransactions.filter(
    (item) => (item.type === 'expense' || item.type === 'utility_payment') && item.reviewStatus === 'pending',
  );
  const refunds = monthTransactions.filter((item) => item.type === 'refund');
  const refundTotal = refunds.reduce((total, item) => total + item.amountCents, 0);
  const allocatedToMonth = data.refundAllocations.reduce((total, allocation) => {
    const original = data.transactions.find((item) => item.id === allocation.expenseTransactionId);
    return original && !original.isWorkAdvance && isConfirmedExpense(original) && original.transactionDate.startsWith(month)
      ? total + allocation.amountCents
      : total;
  }, 0);
  const categoryTotals: Record<string, number> = {};
  for (const item of confirmedExpenses) categoryTotals[item.category] = (categoryTotals[item.category] ?? 0) + item.amountCents;
  const feeTypes: Transaction['type'][] = ['annual_fee', 'interest', 'late_fee', 'installment_fee'];
  return {
    grossConfirmedCents: confirmedExpenses.reduce((total, item) => total + item.amountCents, 0),
    pendingCents: pending.reduce((total, item) => total + item.amountCents, 0),
    pendingCount: pending.length,
    refundCents: refundTotal,
    netCents: Math.max(0, confirmedExpenses.reduce((total, item) => total + item.amountCents, 0) - allocatedToMonth),
    feeCents: monthTransactions.filter((item) => feeTypes.includes(item.type)).reduce((total, item) => total + item.amountCents, 0),
    categoryTotals,
  };
}

export function validateRefundAllocation(
  refund: Pick<Transaction, 'type' | 'amountCents' | 'transactionDate'>,
  expense: Pick<Transaction, 'type' | 'amountCents' | 'transactionDate' | 'reviewStatus'>,
  requestedCents: number,
  existingForRefundCents: number,
  existingForExpenseCents: number,
): { valid: boolean; reason?: string; crossMonth: boolean } {
  const crossMonth = refund.transactionDate.slice(0, 7) !== expense.transactionDate.slice(0, 7);
  if (refund.type !== 'refund') return { valid: false, reason: '关联对象不是退款流水', crossMonth };
  if (!isConfirmedExpense(expense)) return { valid: false, reason: '退款只能关联已确认的普通消费', crossMonth };
  if (requestedCents <= 0) return { valid: false, reason: '关联金额必须大于 0', crossMonth };
  if (existingForRefundCents + requestedCents > refund.amountCents) {
    return { valid: false, reason: '超过该退款可分配的金额上限', crossMonth };
  }
  if (existingForExpenseCents + requestedCents > expense.amountCents) {
    return { valid: false, reason: '超过原消费可回溯扣减的金额上限', crossMonth };
  }
  return { valid: true, crossMonth };
}

/** Historical projections must ignore both sides of a later card payment. */
export function withRepaymentsAsOf(data: LedgerData, today: string): LedgerData {
  if (!data.repayments.some(row => row.paidDate > today)) return data;
  return { ...data, repayments: data.repayments.filter(row => row.paidDate <= today),
    accountTransfers: data.accountTransfers?.filter(row => row.kind !== 'card_repayment' || row.date <= today) };
}

export function calculateStatementRemaining(statement: Statement, repayments: RepaymentRecord[]): number {
  return calculateStatementRemainingForEvidence(statement, repayments);
}

function calculateStatementRemainingForEvidence(
  statement: Statement,
  repayments: RepaymentRecord[],
  evidenceType?: EvidenceType,
): number {
  const valid = repayments.filter(
    (item) => item.statementId === statement.id && item.amountCents > 0 && (!evidenceType || item.evidenceType === evidenceType),
  );
  if (statement.remainingAmountAsOfCents !== undefined && statement.balanceAsOf) {
    return Math.max(
      0,
      statement.remainingAmountAsOfCents - valid.filter((item) => item.paidDate > statement.balanceAsOf!).reduce((total, item) => total + item.amountCents, 0),
    );
  }
  return Math.max(0, statement.statementBalanceCents - (statement.deductedRepaymentCents ?? 0)
    - valid.reduce((total, item) => total + item.amountCents, 0));
}

export function calculateStatementPaymentStatus(
  statement: Statement,
  repayments: RepaymentRecord[],
): StatementPaymentStatus {
  const related = repayments.filter((item) => item.statementId === statement.id);
  if (statement.remainingAmountAsOfCents === undefined && !statement.statementBalanceCents) return 'unknown';
  const valid = related.filter((item) => item.amountCents > 0);
  const totalRemaining = calculateStatementRemainingForEvidence(statement, valid);
  const bankConfirmedRemaining = calculateStatementRemainingForEvidence(statement, valid, 'bank_confirmed');
  if (bankConfirmedRemaining <= 0) return 'bank_confirmed_paid';
  if (totalRemaining <= 0) return 'user_marked_paid';
  if (valid.length > 0 || totalRemaining < statement.statementBalanceCents) return 'partial';
  return 'unpaid';
}

export function calculateCoverage(statements: Statement[]): {
  total: number;
  complete: number;
  partial: number;
  summaryOnly: number;
  missing: number;
  ratio: number;
} {
  const counts = { complete: 0, partial: 0, summaryOnly: 0, missing: 0 };
  for (const statement of statements) {
    if (statement.coverageStatus === 'complete_details') counts.complete++;
    if (statement.coverageStatus === 'partial_details') counts.partial++;
    if (statement.coverageStatus === 'summary_only') counts.summaryOnly++;
    if (statement.coverageStatus === 'missing') counts.missing++;
  }
  return { total: statements.length, ...counts, ratio: statements.length ? (counts.complete / statements.length) * 100 : 0 };
}

export function calculateCoverageForPeriod(statements: Statement[], period: string): ReturnType<typeof calculateCoverage> {
  return calculateCoverage(statements.filter((statement) => statement.statementPeriod === period));
}

export function merchantSignature(transaction: Pick<Transaction, 'transactionDate' | 'cardId' | 'merchant' | 'amountCents'> & { type?: Transaction['type'] }): string {
  return [transaction.transactionDate, transaction.cardId, transaction.merchant.trim().toLowerCase(), transaction.amountCents, transaction.type ?? 'expense'].join('|');
}

export function markPossibleDuplicates(transactions: Transaction[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const transaction of transactions) {
    const signature = merchantSignature(transaction);
    if (seen.has(signature)) duplicates.add(transaction.id);
    else seen.add(signature);
  }
  return duplicates;
}

export function getBatchRevocationDependencies(data: LedgerData, batchId: string): {
  transactionCount: number;
  confirmedCount: number;
  refundAllocationCount: number;
  repaymentCount: number;
  rollbackBlocker?: string;
  canRevoke: boolean;
} {
  const ids = new Set(data.transactions.filter((item) => item.importBatchId === batchId).map((item) => item.id));
  const statementIds = new Set(data.statements.filter((item) => item.importBatchId === batchId).map((item) => item.id));
  const confirmedCount = data.transactions.filter((item) => ids.has(item.id) && (item.reviewStatus === 'confirmed' || item.reviewStatus === 'manual_pass' || item.isWorkAdvance)).length;
  const refundAllocationCount = data.refundAllocations.filter((item) => ids.has(item.refundTransactionId) || ids.has(item.expenseTransactionId)).length;
  const repaymentCount = data.repayments.filter((item) => ids.has(item.statementId) || statementIds.has(item.statementId)).length;
  const batch = data.importBatches.find(item => item.id === batchId);
  const impact = batch?.impact;
  const effects = [impact?.addedCards && `新增 ${impact.addedCards} 张卡片`, impact?.updatedCards && `更新 ${impact.updatedCards} 张卡片额度`,
    impact?.addedStatements && `新增 ${impact.addedStatements} 份正式账单`, impact?.updatedStatements && `覆盖 ${impact.updatedStatements} 份正式账单`,
    !impact && statementIds.size && `关联 ${statementIds.size} 份正式账单`,
    !impact && batch?.sourceName.startsWith('邮箱一键导入') && '旧邮箱批次无法核实建卡与账单变更'].filter(Boolean);
  const rollbackBlocker = effects.length ? `${effects.join('、')}，无法完整回滚，不支持整批撤销。` : undefined;
  return {
    transactionCount: ids.size,
    confirmedCount,
    refundAllocationCount,
    repaymentCount,
    rollbackBlocker,
    canRevoke: !rollbackBlocker && confirmedCount === 0 && refundAllocationCount === 0 && repaymentCount === 0,
  };
}

export function categoryTotalsForMonth(data: LedgerData, month: string): Record<string, number> {
  return calculateMonthlyMetrics(data, month).categoryTotals;
}

export function periodMonths(anchor: string, count: number): string[] {
  const [year, month] = anchor.split('-').map(Number);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(year, month - count + index, 1);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  });
}

export function feeLabel(type: Transaction['type']): string {
  return ({ annual_fee: '年费', interest: '利息', late_fee: '违约金', installment_fee: '分期手续费' } as Record<string, string>)[type] ?? type;
}

export function coverageLabel(status: CoverageStatus): string {
  return ({ complete_details: '完整明细', partial_details: '部分明细', summary_only: '仅摘要', missing: '缺失' })[status];
}
