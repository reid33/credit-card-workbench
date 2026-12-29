import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, FileUp, Mail, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { spendingAccounts } from '../domain';
import type { RawImportedRow } from '../domain/importers';
import { probeLocalDisk, type LocalDiskHealth } from '../storage';
import { Badge, Button, CardSurface, Field, inputClass, SectionHeading } from './components';
import { useLedger } from './context';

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
  pdfAttachments: string[];
  rows: Array<RawImportedRow & { cardLast4?: string }>;
  note?: string;
}

export function MailBillImporter({
  onLoadRows,
}: {
  onLoadRows: (rows: RawImportedRow[], sourceName: string, fingerprintSeed: string, suggestedCardId?: string) => void;
}) {
  const { data, notify } = useLedger();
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
  const [months, setMonths] = useState('6');
  const [fetching, setFetching] = useState(false);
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
        body: JSON.stringify({ accountId: selectedAccountId, months: Number(months) || 6, maxEmails: 60 }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; bills?: ParsedMailBill[]; errors?: string[] };
      if (!res.ok || !json.ok) throw new Error(json.error || '拉取失败');
      const list = json.bills ?? [];
      setBills(list);
      const nextChecked: Record<string, boolean> = {};
      list.forEach(b => { if (b.rows.length > 0) nextChecked[b.id] = true; });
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
        parsedList.forEach(b => { if (b.rows.length > 0) next[b.id] = true; });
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

  function suggestCardId(bill: ParsedMailBill): string | undefined {
    const cards = spendingAccounts(data).filter(c => c.status === 'active');
    if (bill.cardLast4) {
      const exact = cards.find(c => c.last4 === bill.cardLast4);
      if (exact) return exact.id;
    }
    const shortBank = bill.bankName.replace(/银行$/, '');
    const byBank = cards.find(c => c.bankName.includes(shortBank) || c.cardName.includes(shortBank));
    return byBank?.id;
  }

  function loadSingleBill(bill: ParsedMailBill) {
    if (!bill.rows.length) {
      notify(bill.note || '该账单未提取到逐笔消费明细', 'error');
      return;
    }
    onLoadRows(
      bill.rows,
      `${bill.bankName} ${bill.billingMonth} 邮箱账单`,
      `mail:${bill.id}:${bill.rows.length}`,
      suggestCardId(bill),
    );
  }

  function loadCheckedBills() {
    const selected = bills.filter(b => checkedBills[b.id] && b.rows.length > 0);
    if (!selected.length) {
      notify('请先勾选包含流水明细的账单', 'error');
      return;
    }
    const merged = selected.flatMap(b => b.rows);
    const seed = selected.map(b => b.id).join(',');
    const firstCard = selected.length === 1 ? suggestCardId(selected[0]) : undefined;
    onLoadRows(merged, `邮箱批量账单（${selected.length} 封）`, `mail-batch:${seed}`, firstCard);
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
              已识别 {bills.length} 封银行账单邮件（勾选后可一键载入下方去重与 AI 自动分类预览）：
            </p>
            <Button variant="soft" onClick={loadCheckedBills}>
              合并载入已选账单至下方预览
            </Button>
          </div>
          <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
            {bills.map(bill => (
              <div key={bill.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs">
                <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    className="mt-1"
                    disabled={bill.rows.length === 0}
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
                      {' · '}
                      {bill.rows.length > 0 ? <strong className="text-emerald-700">已提取 {bill.rows.length} 笔明细</strong> : <span className="text-amber-700">{bill.note || '无明细表'}</span>}
                    </p>
                  </div>
                </label>
                <Button variant="ghost" disabled={bill.rows.length === 0} onClick={() => loadSingleBill(bill)}>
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
