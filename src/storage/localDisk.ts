import type { LedgerData } from '../domain/types';
import type { StorageMode } from './repository';

export interface LocalDiskHealth {
  ok: boolean;
  storage: 'local-disk' | 'sqlite';
  dataDir?: string;
  backupDir?: string;
  revisions?: Partial<Record<StorageMode, number>>;
  mailSync?: boolean;
}

let cachedHealth: Promise<LocalDiskHealth | null> | null = null;
const revisions = new Map<StorageMode, { revision?: number; conflict?: boolean }>();
const conflictMessage = '账本已在其他窗口或 AI 客户端更新，请先刷新获取最新数据后再保存';
const invalidRevision = '账本版本缺失或无效，请刷新后重试';

export function resetLocalDiskProbe() {
  cachedHealth = null;
  revisions.clear();
}

export function probeLocalDisk(): Promise<LocalDiskHealth | null> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return Promise.resolve(null);
  if (!/^https?:$/.test(window.location.protocol)) return Promise.resolve(null);
  if (!cachedHealth) {
    cachedHealth = fetch('/api/health', { cache: 'no-store' })
      .then(async res => {
        if (!res.ok) return null;
        const json = (await res.json()) as Partial<LocalDiskHealth>;
        if (json.ok === true && (json.storage === 'sqlite' || json.storage === 'local-disk')) {
          return json as LocalDiskHealth;
        }
        return null;
      })
      .catch(() => null);
  }
  return cachedHealth;
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function headerRevision(res: Response) {
  const raw = res.headers.get('X-Ledger-Revision');
  if (raw === null) return undefined;
  if (!/^(0|[1-9]\d*)$/.test(raw) || !isRevision(Number(raw))) throw new Error(invalidRevision);
  return Number(raw);
}

export async function readLocalLedgerSnapshot(mode: StorageMode) {
  const sqlite = (await cachedHealth)?.storage === 'sqlite';
  const res = await fetch(`/api/ledger/${mode}`, { cache: 'no-store' });
  if (!sqlite && res.status === 404) {
    revisions.delete(mode);
    return undefined;
  }
  if (!res.ok) throw new Error(`读取本地硬盘账本失败 (${res.status})`);
  const revision = headerRevision(res);
  if (sqlite && revision === undefined) throw new Error(invalidRevision);
  const data = (await res.json()) as LedgerData;
  revisions.set(mode, { revision });
  return { data, revision };
}

export async function loadFromLocalDisk(mode: StorageMode): Promise<LedgerData | undefined> {
  return (await readLocalLedgerSnapshot(mode))?.data;
}

export async function saveToLocalDisk(mode: StorageMode, data: LedgerData, expectedRevision?: number) {
  const cached = revisions.get(mode);
  // A conflict tells us the server version, but does not give us the corresponding ledger.
  if (cached?.conflict && (expectedRevision === undefined || expectedRevision !== cached.revision)) throw new Error(conflictMessage);
  const expected = expectedRevision ?? cached?.revision;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (expected !== undefined) {
    if (!isRevision(expected)) throw new Error(invalidRevision);
    headers['X-Expected-Revision'] = String(expected);
    headers['X-Request-Id'] = crypto.randomUUID();
  } else if ((await cachedHealth)?.storage === 'sqlite') throw new Error(invalidRevision);

  const res = await fetch(`/api/ledger/${mode}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify(data),
  });
  if (res.status === 409) {
    const problem = await res.json().catch(() => null);
    if (problem?.code === 'REVISION_CONFLICT') {
      const current = isRevision(problem.currentRevision) ? problem.currentRevision : headerRevision(res);
      revisions.set(mode, { revision: current, conflict: true });
      throw new Error(conflictMessage);
    }
  }
  if (!res.ok) throw new Error(`写入本地硬盘账本失败 (${res.status})`);
  const revision = headerRevision(res);
  if (expected !== undefined && revision !== expected + 1) throw new Error(invalidRevision);
  revisions.set(mode, { revision });
  return revision;
}

export { loadFromLocalDisk as readLocalLedger };

export async function writeLocalLedger(mode: StorageMode, data: LedgerData): Promise<void> {
  await saveToLocalDisk(mode, data);
}

export function subscribeLocalDiskRevision(mode: StorageMode, onRevision: (revision: number) => void): () => void {
  if (typeof EventSource !== 'function') return () => {};
  let closed = false;
  let stream: EventSource | undefined;
  void probeLocalDisk().then(health => {
    if (closed || health?.storage !== 'sqlite') return;
    const loadedRevision = () => {
      const cached = revisions.get(mode);
      return cached?.conflict ? undefined : cached?.revision;
    };
    const initial = loadedRevision() ?? health.revisions?.[mode];
    let last = isRevision(initial) ? initial : -1;
    try { stream = new EventSource(`/api/v2/${mode}/events`); } catch { return; }
    stream.addEventListener('revision', event => {
      if (closed) return;
      let update: { mode?: unknown; revision?: unknown };
      try { update = JSON.parse(event.data); } catch { return; }
      if (update?.mode !== mode || !isRevision(update.revision)) return;
      if (update.revision <= Math.max(last, loadedRevision() ?? -1)) return;
      // Notifications invalidate a view; only a completed read or PUT can advance its write base.
      last = update.revision;
      onRevision(last);
    });
  });
  return () => {
    closed = true;
    stream?.close();
  };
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
