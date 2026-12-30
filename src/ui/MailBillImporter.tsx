import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, FileUp, Mail, Plus, RefreshCw, ShieldCheck, Sparkles, Trash2 } from 'lucide-react';
import { appendTransactions, categoryRules, confirmProjectedStatement, merchantSignature, parseStatementSummary, type Card } from '../domain';
import { fileFingerprint, parseImportedRows, rowsToTransactions, type RawImportedRow } from '../domain/importers';
import { probeLocalDisk, type LocalDiskHealth } from '../storage';
import { Badge, Button, CardSurface, Field, inputClass, SectionHeading } from './components';
import { useLedger } from './context';

const BANK_COLORS: Record<string, string> = {
  招商银行: '#C8161D',
  工商银行: '#B81C22',
  建设银行: '#005BAC',
  农业银行: '#008B73',
  交通银行: '#1D4B9A',
  中国银行: '#A6192E',
  广发银行: '#D4232A',
  光大银行: '#6B2D8F',
  中信银行: '#C8102E',
  浦发银行: '#003B7E',
  汇丰银行: '#DB0011',
};

interface MailAccount {
  id: string;
  label: string;
  preset: string;
  email: string;
  host: string;
  port: number;
  ssl: boolean;
  hasPassword: boolean;
}

interface MailPreset {
  label: string;
  host: string;
  port: number;
  ssl: boolean;
  hint: string;
}

export interface ParsedMailBill {
  id: string;
  source: string;
  bankName: string;
  subject: string;
  sender: string;
  emailDate: string;
  billingMonth: string;
  cardLast4: string;
  statementTotal?: number | null;
  dueDate?: string;
  creditLimit?: number | null;
  pdfAttachments: string[];
  rows: Array<RawImportedRow & { cardLast4?: string }>;
  note?: string;
}

const canImport = (bill: ParsedMailBill) => bill.rows.length > 0 || !!parseStatementSummary(bill);

export function billLast4(bill: ParsedMailBill) {
  const valid = (value?: string) => value && /^\d{4}$/.test(value) && value !== '0000';
  return valid(bill.cardLast4) ? bill.cardLast4 : bill.rows.find(row => valid(row.cardLast4))?.cardLast4;
}

export function MailBillImporter({
  onLoadRows,
}: {
  onLoadRows: (rows: RawImportedRow[], sourceName: string, fingerprintSeed: string, bills: ParsedMailBill[]) => void;
}) {
  const { data, updateData, notify } = useLedger();
  const [health, setHealth] = useState<LocalDiskHealth | null>(null);
  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [presets, setPresets] = useState<Record<string, MailPreset>>({});
  const [banks, setBanks] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);

  // Add mailbox form state
  const [preset, setPreset] = useState('qq');
  const [label, setLabel] = useState('');
  const [emailAddr, setEmailAddr] = useState('');
  const [host, setHost] = useState('imap.qq.com');
  const [port, setPort] = useState('993');
  const [password, setPassword] = useState('');
  const [savingAcc, setSavingAcc] = useState(false);

  // Fetch state
  const [selectedAccountId, setSelectedAccountId] = useState('all');
  const [months, setMonths] = useState('12');
  const [fetching, setFetching] = useState(false);
  const [autoImporting, setAutoImporting] = useState(false);
  const [bills, setBills] = useState<ParsedMailBill[]>([]);
  const [checkedBills, setCheckedBills] = useState<Record<string, boolean>>({});
  const [emlBusy, setEmlBusy] = useState(false);

  async function refreshAccounts() {
    try {
      const res = await fetch('/api/mail/accounts', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as { accounts: MailAccount[]; presets: Record<string, MailPreset>; banks: string[] };
      setAccounts(json.accounts ?? []);
      setPresets(json.presets ?? {});
      setBanks(json.banks ?? []);
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    void probeLocalDisk().then(h => {
      setHealth(h);
      if (h?.mailSync) void refreshAccounts();
    });
  }, []);

  if (!health?.mailSync) return null;

  function applyPreset(nextPreset: string) {
    setPreset(nextPreset);
    const p = presets[nextPreset];
    if (p) {
      setHost(p.host);
      setPort(String(p.port));
    }
  }

  async function handleSaveAccount(e: FormEvent) {
    e.preventDefault();
    setSavingAcc(true);
    try {
      const res = await fetch('/api/mail/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset,
          label: label.trim() || emailAddr.trim(),
          email: emailAddr.trim(),
          host: host.trim(),
          port: Number(port) || 993,
          ssl: true,
          password: password.trim(),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; inboxCount?: number; accounts?: MailAccount[] };
      if (!res.ok || !json.ok) throw new Error(json.error || '邮箱连接失败');
      setAccounts(json.accounts ?? []);
      setLabel('');
      setEmailAddr('');
      setPassword('');
      setAdding(false);
      notify(`邮箱连接成功（收件箱共 ${json.inboxCount ?? 0} 封邮件），授权码已加密保存于本机 D 盘`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '连接邮箱失败', 'error');
    } finally {
      setSavingAcc(false);
    }
  }

  async function handleDeleteAccount(id: string) {
    try {
      const res = await fetch(`/api/mail/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const json = (await res.json()) as { accounts?: MailAccount[] };
      setAccounts(json.accounts ?? []);
      notify('已移除该邮箱配置');
    } catch {
      notify('移除失败', 'error');
    }
  }

  async function handleFetch() {
    setFetching(true);
    try {
      const res = await fetch('/api/mail/fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: selectedAccountId, months: Number(months) || 12, maxEmails: 180 }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; bills?: ParsedMailBill[]; errors?: string[] };
      if (!res.ok || !json.ok) throw new Error(json.error || '拉取失败');
      const list = json.bills ?? [];
      setBills(list);
      const nextChecked: Record<string, boolean> = {};
      list.forEach(b => { if (canImport(b)) nextChecked[b.id] = true; });
      setCheckedBills(nextChecked);
      const totalRows = list.reduce((acc, b) => acc + b.rows.length, 0);
      if (json.errors?.length) {
        notify(`已拉取 ${list.length} 封账单（${totalRows} 笔明细）；部分邮箱失败：${json.errors[0]}`, 'error');
      } else {
        notify(`只读拉取完成：共识别 ${list.length} 封银行账单、解析出 ${totalRows} 笔流水明细`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '拉取银行账单失败', 'error');
    } finally {
      setFetching(false);
    }
  }

  async function handleEmlFiles(files: FileList | null) {
    if (!files?.length) return;
    setEmlBusy(true);
    try {
      const parsedList: ParsedMailBill[] = [];
      for (const file of Array.from(files)) {
        const res = await fetch('/api/mail/parse-eml', {
          method: 'POST',
          headers: { 'X-File-Name': encodeURIComponent(file.name) },
          body: await file.arrayBuffer(),
        });
        const json = (await res.json()) as { ok?: boolean; bill?: ParsedMailBill; error?: string };
        if (res.ok && json.ok && json.bill) parsedList.push(json.bill);
      }
      if (!parsedList.length) {
        notify('未能从所选 .eml 文件中解析出账单', 'error');
        return;
      }
      setBills(prev => [...parsedList, ...prev]);
      setCheckedBills(prev => {
        const next = { ...prev };
        parsedList.forEach(b => { if (canImport(b)) next[b.id] = true; });
        return next;
      });
      const totalRows = parsedList.reduce((sum, b) => sum + b.rows.length, 0);
      notify(`已解析 ${parsedList.length} 封 .eml 账单邮件，提取 ${totalRows} 笔流水明细`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '解析 EML 失败', 'error');
    } finally {
      setEmlBusy(false);
    }
  }

  function loadSingleBill(bill: ParsedMailBill) {
    onLoadRows(
      bill.rows,
      `${bill.bankName} ${bill.billingMonth} 邮箱账单`,
      `mail:${bill.id}:${bill.rows.length}`,
      [bill],
    );
  }

  function loadCheckedBills() {
    const selected = bills.filter(b => checkedBills[b.id] && canImport(b));
    if (!selected.length) {
      notify('请先勾选含明细或本期应还金额的账单', 'error');
      return;
    }
    const merged = selected.flatMap(b => b.rows);
    const seed = selected.map(b => b.id).join(',');
    onLoadRows(merged, `邮箱批量账单（${selected.length} 封）`, `mail-batch:${seed}`, selected);
  }

  async function autoCreateCardsAndImport() {
    const selected = bills.filter(b => checkedBills[b.id] && canImport(b));
    if (!selected.length) {
      notify('请先勾选含明细或本期应还金额的账单', 'error');
      return;
    }
    setAutoImporting(true);
    try {
      const nextCards = data.cards.map(card => ({ ...card }));
      let nextData = { ...data, cards: nextCards };
      let createdCards = 0;

      const ensureCard = (bankName: string, rawLast4?: string, billLimit?: number | null): string => {
        const cleanLast4 = (rawLast4 && /^\d{4}$/.test(rawLast4)) ? rawLast4 : '0000';
        const shortBank = bankName.replace(/银行$/, '');
        const realLimitCents = billLimit && billLimit >= 100 ? Math.round(billLimit * 100) : 0;
        // 1. 先按银行 + 尾号精确匹配
        let found = nextCards.find(c =>
          c.status === 'active'
          && c.last4 === cleanLast4
          && (c.bankName.includes(shortBank) || shortBank.includes(c.bankName.replace(/银行$/, ''))),
        );
        // 2. 若账单带真实4位尾号，也允许按尾号匹配已有卡
        if (!found && cleanLast4 !== '0000') {
          found = nextCards.find(c => c.status === 'active' && c.last4 === cleanLast4);
        }
        // 3. 若账单无尾号，匹配该银行任意已有活跃卡
        if (!found && cleanLast4 === '0000') {
          found = nextCards.find(c => c.status === 'active' && (c.bankName.includes(shortBank) || c.cardName.includes(shortBank)));
        }
        if (found) {
          if (realLimitCents > 0 && found.creditLimitCents === 0) {
            found.creditLimitCents = realLimitCents;
          }
          return found.id;
        }

        const newCard: Card = {
          id: `card-${crypto.randomUUID().slice(0, 8)}`,
          bankName,
          cardName: `${bankName}信用卡`,
          last4: cleanLast4,
          creditLimitCents: realLimitCents,
          tags: realLimitCents > 0 ? ['邮箱自动建卡', '待补年费规则'] : ['邮箱自动建卡', '待补额度与年费'],
          status: 'active',
          themeColor: BANK_COLORS[bankName] ?? '#2157A5',
        };
        nextCards.push(newCard);
        createdCards++;
        return newCard.id;
      };

      const rules = categoryRules(data);
      const seen = new Set(data.transactions.map(merchantSignature));
      const batchId = `batch-${crypto.randomUUID().slice(0, 8)}`;
      const allNewTransactions = [];
      const syncedStatements = new Set<string>();
      let skippedDuplicates = 0;

      for (const bill of selected) {
        const last4 = billLast4(bill);
        const summary = parseStatementSummary(bill);
        if (summary) {
          const cardId = ensureCard(bill.bankName, last4, bill.creditLimit);
          nextData = confirmProjectedStatement(nextData, { ...summary, cardId });
          syncedStatements.add(`${cardId}:${summary.period}`);
        }
        const parsed = parseImportedRows(bill.rows, data.settings, `${bill.bankName} ${bill.billingMonth}`, rules);
        for (let i = 0; i < parsed.length; i++) {
          const row = parsed[i];
          const rowLast4 = bill.rows[i]?.cardLast4 || last4;
          const cardId = ensureCard(bill.bankName, rowLast4, bill.creditLimit);
          const sig = merchantSignature({ ...row, cardId });
          if (seen.has(sig)) {
            skippedDuplicates++;
            continue;
          }
          seen.add(sig);
          const txs = rowsToTransactions([row], cardId, batchId, data.settings).map(t => ({
            ...t,
            // 银行官方电子账单导入的普通消费默认为已自动通过，不制造海量虚假“待核实/异常”告警
            reviewStatus: 'auto_pass' as const,
          }));
          allNewTransactions.push(...txs);
        }
      }

      if (!allNewTransactions.length && createdCards === 0 && !syncedStatements.size) {
        notify(`所选 ${selected.length} 封账单中的所有流水均已导入过（跳过 ${skippedDuplicates} 笔重复）`);
        return;
      }

      if (allNewTransactions.length) {
        const batch = {
          id: batchId,
          createdAt: new Date().toISOString(),
          sourceName: `邮箱一键导入（${selected.length} 封账单）`,
          fingerprint: fileFingerprint(selected.map(b => b.id).join(',')),
          transactionIds: allNewTransactions.map(t => t.id),
          status: 'active' as const,
        };
        nextData = { ...appendTransactions(nextData, allNewTransactions), importBatches: [...data.importBatches, batch] };
      }
      await updateData(nextData);
      notify(
        `导入完成！新建 ${createdCards} 张卡，同步 ${syncedStatements.size} 份正式账单，新增 ${allNewTransactions.length} 笔流水`
        + (skippedDuplicates > 0 ? `（自动跳过 ${skippedDuplicates} 笔重复）` : ''),
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : '一键导入失败', 'error');
    } finally {
      setAutoImporting(false);
    }
  }

  const activePresetHint = presets[preset]?.hint;

  return (
    <CardSurface className="border-indigo-200/70 bg-gradient-to-br from-white via-white to-indigo-50/30">
      <SectionHeading
        eyebrow="local imap sync"
        title="多邮箱银行账单批量导入（本机直连 · 只读）"
        description={`支持 ${banks.length ? banks.join('、') : '招行、工行、建行、交行、中行、汇丰、中信'} 等多银行 HTML 账单表格与 .eml 文件解析。授权码仅存在本机 D 盘，绝不上传云端。`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50">
              <FileUp size={14} />
              {emlBusy ? '解析中…' : '导入 .eml 账单邮件'}
              <input type="file" accept=".eml" multiple className="hidden" onChange={e => void handleEmlFiles(e.target.files)} />
            </label>
            <Button variant="soft" onClick={() => setAdding(v => !v)}>
              <Plus size={15} />{adding ? '收起添加' : '添加邮箱'}
            </Button>
          </div>
        }
      />

      {/* 已配置的多邮箱列表 */}
      {accounts.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {accounts.map(acc => (
            <div key={acc.id} className="inline-flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 text-xs">
              <Mail size={13} className="text-emerald-700" />
              <span className="font-bold text-emerald-900">{acc.label}</span>
              <span className="text-emerald-700/80">{acc.host}</span>
              <button type="button" onClick={() => void handleDeleteAccount(acc.id)} className="ml-1 text-slate-400 hover:text-red-600" aria-label={`删除 ${acc.email}`}>
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 添加邮箱表单 */}
      {adding && (
        <form onSubmit={e => void handleSaveAccount(e)} className="mb-4 space-y-3 rounded-2xl border border-slate-200 bg-slate-50/80 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(presets).map(([key, item]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => applyPreset(key)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${preset === key ? 'bg-[#101D2E] text-white' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'}`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
              <ShieldCheck size={13} />仅使用只读 IMAP，绝不修改或标记已读
            </span>
          </div>
          {activePresetHint && <p className="text-xs text-slate-500">获取方式：{activePresetHint}</p>}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="邮箱地址">
              <input className={inputClass} required type="email" value={emailAddr} onChange={e => setEmailAddr(e.target.value)} placeholder="example@qq.com" />
            </Field>
            <Field label="IMAP 授权码 / 应用专用密码">
              <input className={inputClass} required type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="非登录密码，填写授权码" />
            </Field>
            <Field label="IMAP 服务器">
              <input className={inputClass} required value={host} onChange={e => setHost(e.target.value)} placeholder="imap.qq.com" />
            </Field>
            <Field label="备注名称（选填）">
              <input className={inputClass} value={label} onChange={e => setLabel(e.target.value)} placeholder="例如：主力QQ账单箱" />
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setAdding(false)}>取消</Button>
            <Button type="submit" disabled={savingAcc}>
              <CheckCircle2 size={15} />{savingAcc ? '正在测试连接…' : '测试连接并保存到本机 D 盘'}
            </Button>
          </div>
        </form>
      )}

      {/* 一键只读拉取控制栏 */}
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200/80 bg-white p-3.5">
        <Field label="拉取范围">
          <select className={inputClass} value={selectedAccountId} onChange={e => setSelectedAccountId(e.target.value)}>
            <option value="all">全部已配置邮箱（{accounts.length} 个）</option>
            {accounts.map(acc => <option key={acc.id} value={acc.id}>{acc.label} ({acc.email})</option>)}
          </select>
        </Field>
        <Field label="回溯时间">
          <select className={inputClass} value={months} onChange={e => setMonths(e.target.value)}>
            <option value="1">最近 1 个月</option>
            <option value="3">最近 3 个月</option>
            <option value="6">最近 6 个月</option>
            <option value="12">最近 12 个月</option>
            <option value="24">最近 24 个月</option>
          </select>
        </Field>
        <Button onClick={() => void handleFetch()} disabled={fetching || accounts.length === 0}>
          <RefreshCw size={15} className={fetching ? 'animate-spin' : ''} />
          {fetching ? '正在只读扫描账单…' : '开始只读拉取银行账单'}
        </Button>
        {accounts.length === 0 && (
          <span className="text-xs text-slate-400">先点右上角「添加邮箱」配置 QQ / 163 / Gmail，或直接拖入 `.eml` 账单邮件。</span>
        )}
      </div>

      {/* 拉取到的银行账单列表 */}
      {bills.length > 0 && (
        <div className="mt-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-bold text-slate-600">
              已识别 {bills.length} 封银行账单邮件（已勾选含明细或本期应还金额的账单，无明细也可建档）：
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="soft" onClick={loadCheckedBills}>
                仅载入下方预览
              </Button>
              <Button onClick={() => void autoCreateCardsAndImport()} disabled={autoImporting}>
                <Sparkles size={15} />{autoImporting ? '正在自动建卡并导入…' : '自动建卡并一键导入已选账单'}
              </Button>
            </div>
          </div>
          <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
            {bills.map(bill => (
              <div key={bill.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs">
                <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    className="mt-1"
                    disabled={!canImport(bill)}
                    checked={Boolean(checkedBills[bill.id])}
                    onChange={e => setCheckedBills(prev => ({ ...prev, [bill.id]: e.target.checked }))}
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="blue">{bill.bankName}</Badge>
                      <Badge>{bill.billingMonth}</Badge>
                      {bill.cardLast4 && <Badge tone="purple">尾号 {bill.cardLast4}</Badge>}
                      <span className="truncate font-bold text-slate-800">{bill.subject}</span>
                    </div>
                    <p className="mt-1 text-slate-500">
                      {bill.source} · {bill.emailDate}
                      {bill.statementTotal != null && ` · 账单应还约 ¥${bill.statementTotal.toFixed(2)}`}
                      {bill.dueDate && ` · 还款日 ${bill.dueDate}`}
                      {' · '}
                      {bill.rows.length > 0 ? <strong className="text-emerald-700">已提取 {bill.rows.length} 笔明细</strong> : <span className="text-amber-700">{bill.note || '无明细表'}</span>}
                    </p>
                  </div>
                </label>
                <Button variant="ghost" disabled={!canImport(bill)} onClick={() => loadSingleBill(bill)}>
                  单独载入预览
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}
    </CardSurface>
  );
}
