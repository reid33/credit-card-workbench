import { createHash } from 'node:crypto';
import { shanghaiToday, validDate } from '../src/domain/businessDate';
import { diagnoseAbnormalFees } from '../src/domain/dataQuality';
import { buildFinancialProfile } from '../src/domain/financialProfile';
import { commitRepayment, getFinancialFacts, getToday, previewRepayment, type RepaymentInput } from '../src/domain/ledgerFacade';
import { buildRepaymentOverview } from '../src/domain/repaymentOverview';
import { resolveAnnualFeePolicy } from '../src/domain/tasks';
import type { AnnualFeePolicy, LedgerData } from '../src/domain/types';
import { DEMO_TODAY } from '../src/storage/demoData';
import type { StorageMode } from '../src/storage/repository';
import { normalizeSnapshot, SqliteStore } from './sqliteStore';

interface WriteInput {
  expectedRevision: number;
  requestId: string;
}

type Payment = Omit<RepaymentInput, 'today' | 'note'>;
type FeePolicy = { cardId: string; annualFeePolicy: AnnualFeePolicy; waiverRuleText?: string };
type Command = 'commitRepayment' | 'commitAnnualFeePolicy' | 'saveLedgerSnapshot';
export interface RevisionEvent {
  mode: StorageMode;
  revision: number;
  command: Command;
  updatedAt: string;
}

export class LedgerError extends Error {
  constructor(readonly status: number, readonly code: string, readonly currentRevision?: number) {
    super(code);
  }
}

function asOf(mode: StorageMode, today = mode === 'demo' ? DEMO_TODAY : shanghaiToday()) {
  if (!validDate(today)) throw new LedgerError(400, 'INVALID_DATE');
  return today;
}

// Object key order is insignificant on the wire; array order and the command are not.
function payloadHash(command: Command, input: WriteInput) {
  const json = JSON.stringify([command, input], (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return createHash('sha256').update(json).digest('hex');
}

function checked<T>(operation: () => T): T {
  try { return operation(); }
  catch (error) {
    if (error instanceof LedgerError) throw error;
    throw new LedgerError(400, 'INVALID_COMMAND');
  }
}

function prepare(data: LedgerData, input: Payment, today: string) {
  const { cardId, statementId, period, amountCents, paidDate, dueDate, balanceCents, bankAccountId } = input;
  // The facade checks mutually exclusive targets, account ownership, dates and the current balance.
  return previewRepayment(data, { cardId, statementId, period, amountCents, paidDate, dueDate, balanceCents,
    remainingAmountAsOfCents: input.remainingAmountAsOfCents, balanceAsOf: input.balanceAsOf, bankAccountId, today } as RepaymentInput);
}

export class LedgerService {
  private listeners = new Set<(event: RevisionEvent) => void>();

  constructor(private store: SqliteStore) {}

  subscribeRevision(listener: (event: RevisionEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  readState(mode: StorageMode) { return this.store.readState(mode); }
  revision(mode: StorageMode) { return this.store.revision(mode); }
  createBackup(mode: StorageMode) { return this.store.createBackup(mode); }
  readRecovery(mode: StorageMode) { return this.store.readRecovery(mode); }

  writeRecovery(mode: StorageMode, snapshot: LedgerData, expectedRevision?: number) {
    const data = checked(() => normalizeSnapshot(snapshot, asOf(mode)));
    this.store.runTransaction(() => {
      if (expectedRevision === undefined) return this.store.writeRecovery(mode, data);
      // Capture the exact durable snapshot, including its historical journal, under the write lock.
      const current = this.store.readState(mode);
      if (current.revision !== expectedRevision) throw new LedgerError(409, 'REVISION_CONFLICT', current.revision);
      this.store.writeRecovery(mode, current.data);
    }, mode);
  }

  private query<T extends object>(mode: StorageMode, today: string | undefined, project: (data: LedgerData, date: string) => T) {
    const date = asOf(mode, today);
    const { data, revision } = this.store.readState(mode);
    return { mode, revision, asOf: date, ...project(data, date) };
  }

  queryToday(mode: StorageMode, today?: string) {
    return this.query(mode, today, getToday);
  }

  queryFinancialFacts(mode: StorageMode, today?: string) {
    return this.query(mode, today, getFinancialFacts);
  }

  queryRepaymentOverview(mode: StorageMode, today?: string) {
    return this.query(mode, today, buildRepaymentOverview);
  }

  queryFeeFindings(mode: StorageMode, today?: string) {
    return this.query(mode, today, diagnoseAbnormalFees);
  }

  queryRedactedProfile(mode: StorageMode, today?: string) {
    return this.query(mode, today, (data, date) => ({ profile: buildFinancialProfile(data, date).profile }));
  }

  previewRepaymentCommand(mode: StorageMode, input: Payment, today?: string) {
    const date = asOf(mode, today);
    const { data, revision } = this.store.readState(mode);
    return { mode, asOf: date, expectedRevision: revision, preview: checked(() => prepare(data, input, date)) };
  }

  commitRepaymentCommand(mode: StorageMode, input: WriteInput & Payment, today?: string) {
    const date = asOf(mode, today);
    return this.execute(mode, 'commitRepayment', input, data => {
      const preview = prepare(data, input, date);
      const { next, statementId, remainingCents } = commitRepayment(data, preview);
      return { next, result: { statementId, amountCents: preview.amountCents, remainingCents } };
    }, date);
  }

  commitAnnualFeePolicyCommand(mode: StorageMode, input: WriteInput & FeePolicy) {
    return this.execute(mode, 'commitAnnualFeePolicy', input, data => {
      const { cardId, annualFeePolicy, waiverRuleText } = input;
      const card = data.cards.find(row => row.id === cardId);
      if (!card || !['lifetime_free', 'waivable', 'rigid'].includes(annualFeePolicy)
        || (waiverRuleText !== undefined && typeof waiverRuleText !== 'string')) throw new LedgerError(400, 'INVALID_FEE_POLICY');
      const updated = { ...card, annualFeePolicy, waiverRuleText: waiverRuleText ?? card.waiverRuleText };
      const next = { ...data, cards: data.cards.map(row => row === card ? updated : row) };
      return { next, result: { cardId, annualFeePolicy: resolveAnnualFeePolicy(updated) } };
    });
  }

  saveLedgerSnapshotCommand(mode: StorageMode, input: WriteInput & { data: LedgerData }) {
    return this.execute(mode, 'saveLedgerSnapshot', input, () => ({ next: input.data, result: {} }));
  }

  private execute<T extends object>(mode: StorageMode, command: Command, input: WriteInput,
    apply: (data: LedgerData) => { next: LedgerData; result: T }, today = asOf(mode)) {
    if (!input || typeof input.requestId !== 'string' || !/^[\w.:-]{1,128}$/.test(input.requestId)
      || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) throw new LedgerError(400, 'INVALID_COMMAND');
    const { requestId, expectedRevision } = input;
    const hash = payloadHash(command, input);
    const started = performance.now();
    type Receipt = RevisionEvent & { requestId: string } & T;
    let event: RevisionEvent | undefined;
    const receipt = this.store.runTransaction(tx => {
      const saved = tx.receipt(requestId);
      if (saved) {
        if (saved.command !== command || saved.payload_hash !== hash) throw new LedgerError(409, 'IDEMPOTENCY_CONFLICT');
        return JSON.parse(saved.response_json) as Receipt;
      }
      const current = this.store.readState(mode);
      if (expectedRevision !== current.revision) throw new LedgerError(409, 'REVISION_CONFLICT', current.revision);
      const { next, result } = checked(() => apply(current.data));
      const validated = checked(() => normalizeSnapshot(next, today));
      const revision = current.revision + 1;
      const updatedAt = new Date().toISOString();
      event = { mode, revision, command, updatedAt };
      const response = { ...event, requestId, ...result };
      tx.record({ revision, updatedAt, data: { ...validated, updatedAt } }, command, requestId, hash, response, started);
      return response;
    }, mode);
    // COMMIT has succeeded. A stale or disconnected listener must not fail the write or its receipt.
    if (event) {
      Object.freeze(event);
      for (const listener of this.listeners) {
        try { listener(event); } catch { /* Clients can re-read their revision on reconnect. */ }
      }
    }
    return receipt;
  }
}
