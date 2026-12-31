import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateLedger } from '../domain/validateLedger';
import { withJournal } from '../domain/journal';
import { appendTransactions, saveCategoryRule } from '../domain/categoryLearner';
import { addWorkEntry } from '../domain/workLedger';
import { DEMO_DATA, emptyLedger } from './demoData';
import { calculateBackupDiff, IndexedDbRepository } from './indexedDbRepository';
import { loadFromLocalDisk, probeLocalDisk, resetLocalDiskProbe, saveToLocalDisk, subscribeLocalDiskRevision } from './localDisk';

it.each([2, 3])('validates existing v%i vouchers as supplied and only builds a missing journal', async schemaVersion => {
  const repo = new IndexedDbRepository('demo');
  const source = { ...emptyLedger(), schemaVersion, cards: [DEMO_DATA.cards[0]] };
  const imported = appendTransactions(source, [{ ...DEMO_DATA.transactions[0], merchant: '特约商户·小店' }]);
  const edited = saveCategoryRule(imported, { id: 'rule', pattern: imported.transactions[0].merchant,
    createdAt: repo.today, matchType: 'exact', category: '餐饮' }, true);
  expect(edited.postings?.[0].accountCode).toBe('expense:餐饮');
  const reordered = { ...edited, postings: [...edited.postings!].reverse() };
  await repo.save(reordered);
  expect(JSON.parse(await repo.exportJson()).postings).toEqual(reordered.postings);
  const broken = { ...edited, postings: edited.postings!.slice(1) };
  await expect(repo.save(broken)).rejects.toThrow(/分录校验失败/);
  await expect(repo.exportJson(broken)).rejects.toThrow(/分录校验失败/);
  expect((await repo.load()).postings).toEqual(reordered.postings);
  expect(JSON.parse(await repo.exportJson({ ...edited, postings: undefined })).postings).toEqual(edited.postings);
});

it('rejects reimbursed advances without an entry linked back to the exact expense', async () => {
  const repo = new IndexedDbRepository('demo');
  const orphan = withJournal({ ...DEMO_DATA, workEntries: DEMO_DATA.workEntries!.filter(row => !row.expenseKey) });
  const manual = withJournal({ ...emptyLedger(), workEntries: [{ id: 'advance', type: 'expense', date: repo.today,
    title: '出差', amountCents: 5000, status: 'reimbursed' }] });
  for (const ledger of [orphan, manual]) {
    await expect(repo.save(ledger)).rejects.toThrow(/已报销支出.*入账单/);
    await expect(repo.diffBackup(JSON.stringify(ledger))).rejects.toThrow(/已报销支出.*入账单/);
  }
});

it('restores a standalone external reimbursement paid into a bank and rejects an inconsistent link', async () => {
  const repo = new IndexedDbRepository('personal');
  const bank = DEMO_DATA.bankAccounts![0];
  const next = addWorkEntry({ ...emptyLedger(), bankAccounts: [bank] }, { id: 'receipt', type: 'reimbursement_in',
    title: '外单位报销', date: '2026-12-20', workBookId: 'work-b', targetBankAccountId: bank.id, amountCents: 1234, status: 'received' });
  await repo.save(next);
  const raw = await repo.exportJson();
  expect(await repo.diffBackup(raw)).toMatchObject({ incomeCount: 1 });
  expect((await repo.importJson(raw)).data).toEqual(JSON.parse(raw));
  const broken = JSON.parse(raw);
  broken.workEntries[0].targetBankAccountId = 'other';
  await expect(repo.diffBackup(JSON.stringify(broken))).rejects.toThrow(/银行报销/);
});

it('uses the same statement and cumulative refund limits for saving and recovery', async () => {
  const repo = new IndexedDbRepository('personal');
  const orphan = { ...emptyLedger(), statements: [DEMO_DATA.statements[0]] };
  const allocation = DEMO_DATA.refundAllocations[0];
  const refund = DEMO_DATA.transactions.find(row => row.id === allocation.refundTransactionId)!;
  const excess = { ...DEMO_DATA, refundAllocations: [...DEMO_DATA.refundAllocations, { ...allocation, id: 'second',
    amountCents: refund.amountCents - allocation.amountCents + 1 }] };
  for (const [bad, message] of [[orphan, /信用卡不存在/], [excess, /退款可分配/]] as const) {
    expect(() => validateLedger(bad)).toThrow(message);
    await expect(repo.save(bad)).rejects.toThrow(message);
    await expect(repo.diffBackup(JSON.stringify(bad))).rejects.toThrow(message);
  }
});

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

it('counts deleted, inserted and edited statements once each in restore previews', () => {
  const [deleted, edited, unchanged] = DEMO_DATA.statements;
  const current = { ...emptyLedger(), statements: [deleted, edited, unchanged] };
  expect(calculateBackupDiff(emptyLedger(), current).statementsChanged).toBe(3);
  const next = { ...current, statements: [unchanged, { ...edited, minimumPaymentCents: edited.minimumPaymentCents + 1 },
    { ...deleted, id: 'new' }] };
  expect(calculateBackupDiff(next, current).statementsChanged).toBe(3);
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
    const items = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value) });
    vi.stubGlobal('window', { location: { protocol: 'http:' } });
    vi.stubGlobal('fetch', request);
  });
  afterEach(() => {
    vi.useRealTimers();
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

  it('uses the edit or undo base even after a same-instance SSE reload and refuses stale restore previews', async () => {
    const newer = { ...emptyLedger(), cards: [DEMO_DATA.cards[1]] };
    request.mockResolvedValueOnce(health()).mockResolvedValueOnce(versioned(0)).mockResolvedValueOnce(versioned(1))
      .mockResolvedValueOnce(versioned(2, newer))
      .mockResolvedValueOnce(Response.json({ code: 'REVISION_CONFLICT', currentRevision: 2 }, { status: 409 }));
    const repo = new IndexedDbRepository('personal');
    const initial = await repo.load();
    await repo.save({ ...initial, cards: [DEMO_DATA.cards[0]] }, 0);
    const undoBase = repo.getRevision();
    expect(undoBase).toBe(1);
    await repo.reload(2);
    await expect(repo.save(initial, undoBase)).rejects.toThrow('其他窗口');
    expect(headersAt(4).get('X-Expected-Revision')).toBe('1');
    await expect(repo.importJson(JSON.stringify(initial), newer, undoBase)).rejects.toThrow('其他窗口');
    expect(request).toHaveBeenCalledTimes(5);
    expect(repo.getSnapshot()).toEqual({ data: newer, revision: 2 });
  });

  it('does not regress on delayed GET or PUT responses after a newer reload', async () => {
    const newer = { ...emptyLedger(), cards: [DEMO_DATA.cards[0]] };
    let finishRead!: (response: Response) => void;
    let finishWrite!: (response: Response) => void;
    request.mockResolvedValueOnce(health()).mockResolvedValueOnce(versioned(0))
      .mockReturnValueOnce(new Promise(resolve => { finishRead = resolve; }))
      .mockReturnValueOnce(new Promise(resolve => { finishWrite = resolve; }))
      .mockResolvedValueOnce(versioned(2, newer));
    const repo = new IndexedDbRepository('personal');
    const initial = await repo.load();
    const read = repo.reload();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    const write = repo.save(initial);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(4));
    await repo.reload(2);
    finishRead(versioned(0));
    await expect(read).rejects.toThrow('旧版');
    finishWrite(versioned(1));
    await write;
    expect(repo.getSnapshot()).toEqual({ data: newer, revision: 2 });
  });

  it('fails closed on cold start after personal SQLite binding and re-probes when service returns', async () => {
    const open = vi.fn();
    vi.stubGlobal('indexedDB', { open });
    request.mockResolvedValueOnce(health()).mockResolvedValueOnce(versioned(0));
    await new IndexedDbRepository('personal').load();
    expect(localStorage.getItem('spendlens:personal-sqlite-bound')).toBe('1');
    resetLocalDiskProbe();
    const cold = new IndexedDbRepository('personal');
    request.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ ok: true, storage: 'local-disk' }));
    await expect(cold.load()).rejects.toThrow('重新连接');
    await expect(cold.save(emptyLedger())).rejects.toThrow('SQLite');
    await expect(cold.getRecoverySnapshot()).rejects.toThrow('SQLite');
    expect(open).not.toHaveBeenCalled();
    resetLocalDiskProbe();
    request.mockResolvedValueOnce(health()).mockResolvedValueOnce(versioned(3));
    await cold.reload();
    expect(cold.getRevision()).toBe(3);
  });

  it('recognizes an unavailable SQLite gateway on first use, including a 503, without caching a failed probe', async () => {
    const unavailable = { gatewayOk: true, ledgerOk: false, storage: 'sqlite' };
    request.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(Response.json(unavailable))
      .mockResolvedValueOnce(Response.json(unavailable, { status: 503 })).mockResolvedValueOnce(health())
      .mockResolvedValueOnce(versioned(7));
    expect(await probeLocalDisk()).toBeNull();
    expect(await probeLocalDisk()).toMatchObject({ ...unavailable, ok: false });
    const repo = new IndexedDbRepository('demo');
    await expect(repo.load()).rejects.toThrow('SQLite');
    await repo.reload();
    expect(repo.getRevision()).toBe(7);
    expect(localStorage.getItem('spendlens:personal-sqlite-bound')).toBeNull();
  });

  it('creates a checked SQLite backup and durable recovery point before committing at the preview base', async () => {
    const original = emptyLedger();
    request.mockResolvedValueOnce(Response.json({ ok: true, storage: 'sqlite', capabilities: { serverBackup: true } }))
      .mockResolvedValueOnce(versioned(8, original))
      .mockResolvedValueOnce(Response.json({ ok: true, fileName: 'personal.db', sizeBytes: 4096, revision: 8, createdAt: original.updatedAt }))
      .mockResolvedValueOnce(Response.json({ ok: true })).mockResolvedValueOnce(versioned(9)).mockResolvedValueOnce(Response.json(original));
    const repo = new IndexedDbRepository('personal');
    const restored = await repo.importJson(JSON.stringify({ ...emptyLedger(), cards: [DEMO_DATA.cards[0]] }));
    expect(restored.data.cards).toHaveLength(1);
    expect(JSON.parse((await new IndexedDbRepository('personal').getRecoverySnapshot())!)).toEqual(original);
    expect(request.mock.calls.slice(2).map(([url, options]) => [url, options?.method ?? 'GET'])).toEqual([
      ['/api/v2/personal/backup', 'POST'], ['/api/ledger/personal/recovery', 'PUT'],
      ['/api/ledger/personal', 'PUT'], ['/api/ledger/personal/recovery', 'GET'],
    ]);
    expect(request.mock.calls[3][1]?.body).toBe(restored.beforeSnapshot);
    for (const index of [3, 4]) expect(headersAt(index).get('X-Expected-Revision')).toBe('8');
    expect(repo.getRevision()).toBe(9);
  });

  it('never replaces the live ledger if server-side recovery fails', async () => {
    request.mockResolvedValueOnce(health()).mockResolvedValueOnce(versioned(8))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    const repo = new IndexedDbRepository('personal');
    await expect(repo.importJson(JSON.stringify(emptyLedger()))).rejects.toThrow('恢复快照失败');
    expect(request).toHaveBeenCalledTimes(3);
    expect(repo.getRevision()).toBe(8);
  });

  it('keeps the preview base when a remote commit lands while the recovery point is being saved', async () => {
    let saved!: (response: Response) => void;
    const remote = { ...emptyLedger(), cards: [DEMO_DATA.cards[0]] };
    request.mockResolvedValueOnce(health()).mockResolvedValueOnce(versioned(3))
      .mockReturnValueOnce(new Promise(resolve => { saved = resolve; })).mockResolvedValueOnce(versioned(4, remote))
      .mockResolvedValueOnce(Response.json({ code: 'REVISION_CONFLICT', currentRevision: 4 }, { status: 409 }));
    const repo = new IndexedDbRepository('personal');
    const original = await repo.load();
    const restore = repo.importJson(JSON.stringify(emptyLedger()), original, 3);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    await repo.reload(4);
    saved(Response.json({ ok: true }));
    await expect(restore).rejects.toThrow('其他窗口');
    expect(headersAt(4).get('X-Expected-Revision')).toBe('3');
    expect(repo.getSnapshot()).toEqual({ data: remote, revision: 4 });
  });

  it('aborts before replacing the recovery point if a server backup cannot be verified', async () => {
    request.mockResolvedValueOnce(Response.json({ ok: true, storage: 'sqlite', capabilities: { serverBackup: true } }))
      .mockResolvedValueOnce(versioned(0)).mockResolvedValueOnce(Response.json({ ok: true, revision: 0 }));
    const repo = new IndexedDbRepository('personal');
    await expect(repo.importJson(JSON.stringify(emptyLedger()))).rejects.toThrow('备份回执无效');
    expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/health', '/api/ledger/personal', '/api/v2/personal/backup']);
    expect(repo.getRevision()).toBe(0);
  });

  it('retries the same SSE revision after a failed read and a replica lag, then ignores applied events', async () => {
    vi.useFakeTimers();
    const stream = Object.assign(new EventTarget(), { close: vi.fn() });
    vi.stubGlobal('EventSource', vi.fn(() => stream));
    request.mockResolvedValueOnce(health()).mockResolvedValueOnce(versioned(7))
      .mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(versioned(7)).mockResolvedValueOnce(versioned(8));
    const repo = new IndexedDbRepository('demo');
    await repo.load();
    const refresh = vi.fn(async (target: number) => { await repo.reload(target); });
    const stop = subscribeLocalDiskRevision('demo', refresh);
    await probeLocalDisk();
    const send = (revision: number) => stream.dispatchEvent(new MessageEvent('revision', { data: JSON.stringify({ mode: 'demo', revision }) }));
    send(8);
    await vi.runAllTimersAsync();
    expect(refresh.mock.calls).toEqual([[8], [8], [8]]);
    expect(repo.getRevision()).toBe(8);
    send(7); send(8);
    expect(refresh).toHaveBeenCalledTimes(3);
    send(9);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.runAllTimersAsync();
    expect(refresh).toHaveBeenCalledTimes(4);
  });

  it('coalesces newer SSE events during a read and bounds retries without discarding the failed revision', async () => {
    vi.useFakeTimers();
    const stream = Object.assign(new EventTarget(), { close: vi.fn() });
    vi.stubGlobal('EventSource', vi.fn(() => stream));
    request.mockResolvedValueOnce(health());
    const refresh = vi.fn<(revision: number) => Promise<void>>().mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error('offline'));
    const stop = subscribeLocalDiskRevision('demo', refresh, 7);
    await probeLocalDisk();
    const send = (revision: number) => stream.dispatchEvent(new MessageEvent('revision', { data: JSON.stringify({ mode: 'demo', revision }) }));
    send(8); send(9); send(10);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(refresh.mock.calls).toEqual([[8], [10], [10], [10], [10]]);
    refresh.mockResolvedValue(undefined);
    send(10);
    await vi.runAllTimersAsync();
    send(10);
    expect(refresh).toHaveBeenCalledTimes(6);
    stop();
  });

  it.each(['focus', 'visibilitychange'])('recovers the unapplied SSE revision on %s after exhausting backoff', async event => {
    vi.useFakeTimers();
    const view = Object.assign(new EventTarget(), { location: { protocol: 'http:' } });
    const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
    const removeFocus = vi.spyOn(view, 'removeEventListener');
    const removeVisibility = vi.spyOn(page, 'removeEventListener');
    vi.stubGlobal('window', view);
    vi.stubGlobal('document', page);
    const stream = Object.assign(new EventTarget(), { close: vi.fn() });
    vi.stubGlobal('EventSource', vi.fn(() => stream));
    request.mockResolvedValueOnce(health()).mockResolvedValueOnce(versioned(7));
    // The first GET and all three scheduled retries fail without another SSE notification.
    for (let i = 0; i < 4; i++) request.mockRejectedValueOnce(new Error('offline'));
    const remote = { ...emptyLedger(), cards: [DEMO_DATA.cards[0]] };
    request.mockResolvedValueOnce(versioned(8, remote));
    const repo = new IndexedDbRepository('demo');
    await repo.load();
    const refresh = vi.fn((revision: number) => repo.reload(revision));
    const stop = subscribeLocalDiskRevision('demo', refresh);
    await probeLocalDisk();
    stream.dispatchEvent(new MessageEvent('revision', { data: JSON.stringify({ mode: 'demo', revision: 8 }) }));
    await vi.runAllTimersAsync();
    expect(repo.getRevision()).toBe(7);
    page.dispatchEvent(new Event('visibilitychange'));
    expect(refresh.mock.calls).toEqual([[8], [8], [8], [8]]);

    page.visibilityState = 'visible';
    const target = event === 'focus' ? view : page;
    target.dispatchEvent(new Event(event));
    target.dispatchEvent(new Event(event)); // Already reading.
    await vi.runAllTimersAsync();
    expect(repo.getSnapshot()).toEqual({ revision: 8, data: remote });
    view.dispatchEvent(new Event('focus'));
    page.dispatchEvent(new Event('visibilitychange'));
    expect(refresh.mock.calls).toEqual([[8], [8], [8], [8], [8]]);
    stop();
    expect(removeFocus).toHaveBeenCalledWith('focus', expect.any(Function));
    expect(removeVisibility).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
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
