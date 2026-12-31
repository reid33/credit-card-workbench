import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_DATA, emptyLedger } from './demoData';
import { IndexedDbRepository } from './indexedDbRepository';
import { loadFromLocalDisk, probeLocalDisk, resetLocalDiskProbe, saveToLocalDisk, subscribeLocalDiskRevision } from './localDisk';

it('migrates a v2 journal without changing bank documents, snapshots, reviews, allocations or work history', async () => {
  const { pointPrograms, cardBenefits, investmentPolicy, cardRewards, ...v2 } = structuredClone(DEMO_DATA);
  v2.schemaVersion = 2;
  for (const card of v2.cards) delete card.rewardPlan;
  for (const snapshot of v2.netWorthSnapshots!) delete snapshot.investments;
  const repo = new IndexedDbRepository('demo');
  const result = await repo.importJson(JSON.stringify(v2));
  expect(result.data).toEqual({ ...v2, schemaVersion: 3, pointPrograms: [], cardBenefits: [], cardRewards: [] });
  expect(result.diff).toMatchObject({ pointProgramCount: 0, benefitCount: 0, investmentPolicyCount: 0 });
  expect(JSON.parse(result.beforeSnapshot)).toMatchObject({ pointPrograms, cardBenefits, investmentPolicy, cardRewards });
  expect(JSON.parse(await repo.exportJson())).toEqual(result.data);
  await expect(repo.importJson(JSON.stringify({ ...v2, postings: undefined }))).rejects.toThrow('过账行');
});

it('previews v3 counts and round-trips all new records without adding samples to personal ledgers', async () => {
  const repo = new IndexedDbRepository('personal');
  const raw = await repo.exportJson(DEMO_DATA);
  expect(await repo.diffBackup(raw)).toMatchObject({ pointProgramCount: 3, benefitCount: 6, investmentPolicyCount: 1, rewardCount: 4 });
  expect(await repo.load()).toMatchObject({ pointPrograms: [], cardBenefits: [], cardRewards: [] });
  expect((await repo.importJson(raw)).data).toEqual(JSON.parse(raw));
  expect(await repo.exportJson()).toBe(raw);
});

it('rejects inconsistent rewards, references, targets and snapshots before touching the active ledger or recovery copy', async () => {
  const repo = new IndexedDbRepository('personal');
  const pool = DEMO_DATA.pointPrograms![0];
  const benefit = DEMO_DATA.cardBenefits![0];
  const initial = emptyLedger();
  await repo.save(initial);
  for (const changes of [{ pointPrograms: [pool, pool] }, { pointPrograms: [{ ...pool, linkedCardIds: ['missing'] }] },
    { cardBenefits: [{ ...benefit, usedCount: 8 }] }, { cardRewards: [{ ...DEMO_DATA.cardRewards![0], amountCents: -1 }] },
    { cardBenefits: null }, { investmentPolicy: { targetBps: {} } },
    { netWorthSnapshots: [{ ...DEMO_DATA.netWorthSnapshots![0], investments: [{ id: 'item', currency: 'CNY', costCents: 1.25 }] }] }]) {
    await expect(repo.importJson(JSON.stringify({ ...DEMO_DATA, ...changes }))).rejects.toThrow();
  }
  expect((await repo.load()).cards).toEqual([]);
  expect(await repo.getRecoverySnapshot()).toBeUndefined();
});

describe('local ledger transport', () => {
  const request = vi.fn<typeof fetch>();
  const health = () => Response.json({ ok: true, storage: 'sqlite', revisions: { personal: 0, demo: 7 } });
  const versioned = (revision: number | string, data: unknown = emptyLedger()) =>
    Response.json(data, { headers: { 'X-Ledger-Revision': String(revision) } });
  const headersAt = (index: number) => new Headers(request.mock.calls[index][1]?.headers);

  beforeEach(() => {
    vi.stubGlobal('window', { location: { protocol: 'http:' } });
    vi.stubGlobal('fetch', request);
  });
  afterEach(() => {
    request.mockReset();
    resetLocalDiskProbe();
    vi.unstubAllGlobals();
  });

  it('detects SQLite without directory fields and advances independent write bases including revision zero', async () => {
    request.mockResolvedValueOnce(health()).mockResolvedValueOnce(versioned(0)).mockResolvedValueOnce(versioned(9))
      .mockResolvedValueOnce(versioned(1)).mockResolvedValueOnce(versioned(10)).mockResolvedValueOnce(versioned(2));
    expect(await probeLocalDisk()).toMatchObject({ storage: 'sqlite' });
    const personal = await loadFromLocalDisk('personal');
    const demo = await loadFromLocalDisk('demo');
    await saveToLocalDisk('personal', personal!);
    await saveToLocalDisk('demo', demo!);
    await saveToLocalDisk('personal', personal!);
    expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/health', '/api/ledger/personal', '/api/ledger/demo',
      '/api/ledger/personal', '/api/ledger/demo', '/api/ledger/personal']);
    const puts = [3, 4, 5].map(headersAt);
    expect(puts.map(headers => headers.get('X-Expected-Revision'))).toEqual(['0', '9', '1']);
    const ids = puts.map(headers => headers.get('X-Request-Id'));
    expect(ids.every(id => id && /^[\w.:-]{1,128}$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(3);
  });

  it('keeps each repository on its own snapshot and blocks stale retries after 409 until an explicit reload', async () => {
    const conflict = '账本已在其他窗口或 AI 客户端更新，请先刷新获取最新数据后再保存';
    const remote = { ...emptyLedger(), cards: [DEMO_DATA.cards[0]] };
    request.mockResolvedValueOnce(health()).mockResolvedValueOnce(versioned(3)).mockResolvedValueOnce(versioned(4, remote))
      .mockResolvedValueOnce(Response.json({ code: 'REVISION_CONFLICT', currentRevision: 4 }, {
        status: 409, headers: { 'X-Ledger-Revision': '4' },
      })).mockResolvedValueOnce(versioned(4, remote)).mockResolvedValueOnce(versioned(5)).mockResolvedValueOnce(versioned(6));
    const first = new IndexedDbRepository('personal');
    const original = await first.load();
    await new IndexedDbRepository('personal').load();
    const edit = { ...original, cards: [DEMO_DATA.cards[1]] };
    await expect(first.save(edit)).rejects.toThrow(conflict);
    expect(headersAt(3).get('X-Expected-Revision')).toBe('3');
    expect(await first.load()).toEqual(original);
    await expect(first.save(edit)).rejects.toThrow(conflict);
    await expect(saveToLocalDisk('personal', edit)).rejects.toThrow(conflict);
    expect(request).toHaveBeenCalledTimes(4);
    const latest = await first.reload();
    expect(latest.cards).toEqual(remote.cards);
    await first.save(latest);
    await first.save(await first.load());
    expect(headersAt(5).get('X-Expected-Revision')).toBe('4');
    expect(headersAt(6).get('X-Expected-Revision')).toBe('5');
    expect(JSON.parse(String(request.mock.calls[6][1]?.body))).not.toHaveProperty('revision');
  });

  it('refuses unversioned or invalid SQLite snapshots and unexpected save receipts', async () => {
    request.mockResolvedValueOnce(health());
    const repo = new IndexedDbRepository('personal');
    await expect(repo.save(emptyLedger())).rejects.toThrow('刷新');
    for (const invalid of [Response.json(emptyLedger()), versioned('01'), versioned(-1), versioned('2x'), versioned(2 ** 53)]) {
      request.mockResolvedValueOnce(invalid);
      await expect(repo.reload()).rejects.toThrow('账本版本');
    }
    request.mockResolvedValueOnce(versioned(3)).mockResolvedValueOnce(versioned(3));
    const original = await repo.reload();
    await expect(repo.save({ ...original, cards: [DEMO_DATA.cards[0]] })).rejects.toThrow('账本版本');
    expect(await repo.load()).toEqual(original);
  });

  it('guards SQLite imports with the loaded revision without using the legacy recovery route', async () => {
    request.mockResolvedValueOnce(health()).mockResolvedValueOnce(versioned(8)).mockResolvedValueOnce(versioned(9));
    const repo = new IndexedDbRepository('personal');
    const restored = await repo.importJson(JSON.stringify({ ...emptyLedger(), cards: [DEMO_DATA.cards[0]] }));
    expect(restored.data.cards).toHaveLength(1);
    expect(JSON.parse((await repo.getRecoverySnapshot())!).cards).toEqual([]);
    expect(request.mock.calls[2][0]).toBe('/api/ledger/personal');
    expect(headersAt(2).get('X-Expected-Revision')).toBe('8');
  });

  it('filters SSE reconnects, wrong modes and bad events, without granting a stale ledger a newer write base', async () => {
    const stream = Object.assign(new EventTarget(), { close: vi.fn() });
    const open = vi.fn(() => stream);
    vi.stubGlobal('EventSource', open);
    request.mockResolvedValueOnce(health()).mockResolvedValueOnce(versioned(7))
      .mockResolvedValueOnce(Response.json({ code: 'REVISION_CONFLICT' }, { status: 409, headers: { 'X-Ledger-Revision': '10' } }));
    await probeLocalDisk();
    const data = await loadFromLocalDisk('demo');
    const onRevision = vi.fn();
    const stop = subscribeLocalDiskRevision('demo', onRevision);
    await probeLocalDisk();
    expect(open).toHaveBeenCalledWith('/api/v2/demo/events');
    const send = (revision: unknown, mode = 'demo') => stream.dispatchEvent(new MessageEvent('revision', {
      data: JSON.stringify({ mode, revision }),
    }));
    stream.dispatchEvent(new MessageEvent('revision', { data: '{broken' }));
    send(99, 'personal');
    for (const value of [7, '8', 7.5, 8, 8, 6, 10]) send(value);
    stop();
    send(11);
    expect(onRevision.mock.calls).toEqual([[8], [10]]);
    expect(stream.close).toHaveBeenCalledOnce();
    await expect(saveToLocalDisk('demo', data!)).rejects.toThrow('其他窗口');
    expect(headersAt(2).get('X-Expected-Revision')).toBe('7');
  });

  it('cancels a subscription before health resolves and tolerates missing EventSource', async () => {
    const open = vi.fn();
    vi.stubGlobal('EventSource', open);
    request.mockResolvedValueOnce(health());
    subscribeLocalDiskRevision('personal', vi.fn())();
    await probeLocalDisk();
    expect(open).not.toHaveBeenCalled();
    vi.stubGlobal('EventSource', undefined);
    expect(() => subscribeLocalDiskRevision('personal', vi.fn())()).not.toThrow();
  });

  it('keeps the legacy local-disk path working without revision headers or SSE', async () => {
    const open = vi.fn();
    vi.stubGlobal('EventSource', open);
    request.mockResolvedValueOnce(Response.json({ ok: true, storage: 'local-disk', dataDir: 'data', backupDir: 'backups' }))
      .mockResolvedValueOnce(Response.json(emptyLedger())).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const stop = subscribeLocalDiskRevision('personal', vi.fn());
    const repo = new IndexedDbRepository('personal');
    await repo.save(await repo.load());
    expect(headersAt(2).has('X-Expected-Revision')).toBe(false);
    expect(open).not.toHaveBeenCalled();
    stop();
  });
});
