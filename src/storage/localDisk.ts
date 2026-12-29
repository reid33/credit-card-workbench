import type { LedgerData } from '../domain/types';
import type { StorageMode } from './repository';

export interface LocalDiskHealth {
  ok: boolean;
  storage: 'local-disk';
  dataDir: string;
  backupDir: string;
  mailSync?: boolean;
}

let cachedHealth: Promise<LocalDiskHealth | null> | null = null;

export function resetLocalDiskProbe() {
  cachedHealth = null;
}

export function probeLocalDisk(): Promise<LocalDiskHealth | null> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return Promise.resolve(null);
  if (!/^https?:$/.test(window.location.protocol)) return Promise.resolve(null);
  if (!cachedHealth) {
    cachedHealth = fetch('/api/health', { cache: 'no-store' })
      .then(async res => {
        if (!res.ok) return null;
        const json = (await res.json()) as Partial<LocalDiskHealth>;
        if (json.ok && json.storage === 'local-disk' && typeof json.dataDir === 'string') {
          return json as LocalDiskHealth;
        }
        return null;
      })
      .catch(() => null);
  }
  return cachedHealth;
}

export async function readLocalLedger(mode: StorageMode): Promise<LedgerData | undefined> {
  const res = await fetch(`/api/ledger/${mode}`, { cache: 'no-store' });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`读取本地硬盘账本失败 (${res.status})`);
  return (await res.json()) as LedgerData;
}

export async function writeLocalLedger(mode: StorageMode, data: LedgerData): Promise<void> {
  const res = await fetch(`/api/ledger/${mode}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw new Error(`写入本地硬盘账本失败 (${res.status})`);
}

export async function readLocalRecovery(mode: StorageMode): Promise<string | undefined> {
  const res = await fetch(`/api/ledger/${mode}/recovery`, { cache: 'no-store' });
  if (res.status === 404) return undefined;
  if (!res.ok) return undefined;
  return await res.text();
}

export async function writeLocalRecovery(mode: StorageMode, snapshot: string): Promise<void> {
  const res = await fetch(`/api/ledger/${mode}/recovery`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: snapshot,
  });
  if (!res.ok) throw new Error(`写入本地恢复快照失败 (${res.status})`);
}
