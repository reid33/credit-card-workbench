import type { LedgerData } from '../domain/types';
import type { StorageMode } from './repository';

export interface LocalDiskHealth {
  ok: boolean;
  ledgerOk?: boolean;
  gatewayOk?: boolean;
  storage: 'local-disk' | 'sqlite';
  dataDir?: string;
  backupDir?: string;
  revisions?: Partial<Record<StorageMode, number>>;
  mailSync?: boolean;
  capabilities?: {
    revisionEvents?: boolean;
    serverBackup?: boolean;
    mailSync?: boolean;
    pdfImport?: boolean;
    emlImport?: boolean;
  };
}

const bindingKey = 'spendlens:personal-sqlite-bound';
let cachedHealth: Promise<LocalDiskHealth | null> | null = null;
const revisions = new Map<StorageMode, { revision?: number; conflict?: boolean }>();
export const conflictMessage = '账本已在其他窗口或 AI 客户端更新，请先刷新获取最新数据后再保存';
const invalidRevision = '账本版本缺失或无效，请刷新后重试';

function bindingStorage() {
  return typeof window === 'undefined' ? undefined : window.localStorage ?? globalThis.localStorage;
}

export function personalSqliteBound() {
  try { return bindingStorage()?.getItem(bindingKey) === '1'; }
  catch { return true; } // Inaccessible storage cannot establish that the ledger is unbound.
}

function bindPersonalSqlite() {
  try {
    const storage = bindingStorage();
    if (storage && storage.getItem(bindingKey) !== '1') storage.setItem(bindingKey, '1');
  } catch {
    throw new Error('无法保存个人 SQLite 绑定，请允许本地存储后重新连接');
  }
}

export function resetLocalDiskProbe() {
  cachedHealth = null;
  revisions.clear();
}

export function probeLocalDisk(): Promise<LocalDiskHealth | null> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return Promise.resolve(null);
  if (!/^https?:$/.test(window.location.protocol)) return Promise.resolve(null);
  if (!cachedHealth) {
    const pending = detectHealth();
    cachedHealth = pending;
    void pending.then(health => {
      if (cachedHealth === pending && (!health?.ok || health.ledgerOk === false)) cachedHealth = null;
    });
  }
  return cachedHealth;
}

async function detectHealth(): Promise<LocalDiskHealth | null> {
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    const json = (await res.json()) as LocalDiskHealth;
    if (json.storage === 'sqlite') {
      const ok = res.ok && json.ledgerOk !== false && (json.ok === true || (json.gatewayOk === true && json.ledgerOk === true));
      return { ...json, ok, ledgerOk: ok };
    }
    if (res.ok && json.ok === true && json.storage === 'local-disk') return json;
  } catch { /* A static build may have no ledger API. Retry on the next probe. */ }
  return null;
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

export async function readLocalLedgerSnapshot(mode: StorageMode, minimumRevision?: number) {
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
  // An earlier GET can finish parsing after a newer GET or a successful write.
  const floor = Math.max(minimumRevision ?? -1, revisions.get(mode)?.revision ?? -1);
  if ((revision ?? -1) < floor) throw new Error('读取到旧版账本，请重新连接');
  if (sqlite && mode === 'personal') bindPersonalSqlite();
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
      if ((current ?? -1) >= (revisions.get(mode)?.revision ?? -1)) revisions.set(mode, { revision: current, conflict: true });
      throw new Error(conflictMessage);
    }
  }
  if (!res.ok) throw new Error(`写入本地硬盘账本失败 (${res.status})`);
  const revision = headerRevision(res);
  if (expected !== undefined && revision !== expected + 1) throw new Error(invalidRevision);
  if ((revision ?? -1) >= (revisions.get(mode)?.revision ?? -1)) revisions.set(mode, { revision });
  return revision;
}

export { loadFromLocalDisk as readLocalLedger };

export async function writeLocalLedger(mode: StorageMode, data: LedgerData): Promise<void> {
  await saveToLocalDisk(mode, data);
}

export function subscribeLocalDiskRevision(mode: StorageMode, onRevision: (revision: number) => void | Promise<unknown>,
  initialRevision?: number): () => void {
  if (typeof EventSource !== 'function') return () => {};
  let closed = false;
  let cleanup: (() => void) | undefined;
  void probeLocalDisk().then(health => {
    if (closed || health?.storage !== 'sqlite' || !health.ok || health.capabilities?.revisionEvents === false) return;
    const cached = revisions.get(mode);
    let appliedRevision = initialRevision ?? (cached?.conflict ? undefined : cached?.revision) ?? -1;
    let receivedRevision = appliedRevision;
    let reading = false;
    const delays = [250, 750, 2000];
    let failures = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;

    function resetBackoff() {
      clearTimeout(retry);
      retry = undefined;
      failures = 0;
    }

    async function refresh() {
      if (closed || reading || receivedRevision <= appliedRevision) return;
      reading = true;
      const target = receivedRevision;
      try {
        const result = onRevision(target);
        if (result) await result;
        appliedRevision = target;
        failures = 0;
      } catch {
        if (!closed && receivedRevision === target && failures < delays.length) {
          retry = setTimeout(() => { retry = undefined; void refresh(); }, delays[failures++]);
        }
      } finally {
        reading = false;
        if (receivedRevision > target) void refresh();
      }
    }

    function receive(event: MessageEvent) {
      if (closed) return;
      let update: { mode?: unknown; revision?: unknown };
      try { update = JSON.parse(event.data); } catch { return; }
      if (update?.mode !== mode || !isRevision(update.revision)) return;
      if (update.revision <= appliedRevision || update.revision < receivedRevision) return;
      if (update.revision > receivedRevision) {
        receivedRevision = update.revision;
        resetBackoff();
      }
      if (retry === undefined) void refresh();
    }

    function resume() {
      if (closed || reading || receivedRevision <= appliedRevision) return;
      resetBackoff();
      void refresh();
    }
    const page = globalThis.document;
    function onVisibilityChange() {
      if (page.visibilityState === 'visible') resume();
    }

    let stream: EventSource;
    try { stream = new EventSource(`/api/v2/${mode}/events`); } catch { return; }
    stream.addEventListener('revision', receive);
    window.addEventListener?.('focus', resume);
    page?.addEventListener('visibilitychange', onVisibilityChange);
    cleanup = () => {
      clearTimeout(retry);
      window.removeEventListener?.('focus', resume);
      page?.removeEventListener('visibilitychange', onVisibilityChange);
      stream.removeEventListener('revision', receive);
      stream.close();
    };
  });
  return () => {
    if (closed) return;
    closed = true;
    cleanup?.();
  };
}

export async function readLocalRecovery(mode: StorageMode): Promise<string | undefined> {
  const res = await fetch(`/api/ledger/${mode}/recovery`, { cache: 'no-store' });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`读取本地恢复快照失败 (${res.status})`);
  return await res.text();
}

export async function writeLocalRecovery(mode: StorageMode, snapshot: string, expectedRevision?: number): Promise<void> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (expectedRevision !== undefined) headers['X-Expected-Revision'] = String(expectedRevision);
  const res = await fetch(`/api/ledger/${mode}/recovery`, {
    method: 'PUT',
    headers,
    body: snapshot,
  });
  if (res.status === 409) throw new Error(conflictMessage);
  if (!res.ok) throw new Error(`写入本地恢复快照失败 (${res.status})`);
}

export async function createServerBackup(mode: StorageMode) {
  const res = await fetch(`/api/v2/${mode}/backup`, { method: 'POST' });
  if (!res.ok) throw new Error(`服务端备份失败 (${res.status})`);
  const receipt: { ok: boolean; fileName: string; createdAt: string; revision: number; sizeBytes: number } = await res.json();
  if (receipt?.ok !== true || !isRevision(receipt.revision) || typeof receipt.fileName !== 'string' || !receipt.fileName
    || typeof receipt.createdAt !== 'string' || !Number.isFinite(Date.parse(receipt.createdAt))
    || !Number.isSafeInteger(receipt.sizeBytes) || receipt.sizeBytes <= 0) throw new Error('服务端备份回执无效');
  return receipt;
}
