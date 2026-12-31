import { createContext, useContext } from 'react';
import type { FinancialTask, LedgerData } from '../domain';
import type { IndexedDbRepository, StorageMode } from '../storage';

export interface LedgerContextValue {
  data: LedgerData;
  dataRevision?: number;
  mode: StorageMode;
  repository: IndexedDbRepository;
  tasks?: FinancialTask[];
  onRestored?: (next: LedgerData) => void;
  updateData: (next: LedgerData, baseRevision?: number) => Promise<void>;
  notify: (message: string, tone?: 'success' | 'error') => void;
}

export const LedgerContext = createContext<LedgerContextValue | null>(null);

export function useLedger(): LedgerContextValue {
  const context = useContext(LedgerContext);
  if (!context) throw new Error('useLedger 必须在 LedgerProvider 内使用');
  return context;
}
