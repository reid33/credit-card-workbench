import type { ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { AlertTriangle, ArrowDownToLine, ArrowUpRight, BarChart3, Bell, BookOpen, CalendarClock, ChevronRight, CircleHelp, CreditCard, Database, FileUp, Landmark, LayoutDashboard, Menu, ReceiptText, RotateCcw, Settings2, ShieldCheck, Tags, WalletCards, X } from 'lucide-react';
import type { Card, CoverageStatus, StatementPaymentStatus, Transaction } from '../domain';
import { coverageLabel, feeLabel, formatCents } from '../domain';

export const cn = (...classes: Array<string | false | undefined>) => classes.filter(Boolean).join(' ');

export function Button({ children, variant = 'primary', className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'soft' | 'ghost' | 'danger' }) {
  const styles = { primary: 'bg-brand text-white hover:bg-brand/90 shadow-sm', soft: 'bg-brand/10 text-brand hover:bg-brand/15', ghost: 'text-slate-600 hover:bg-slate-100', danger: 'bg-red-50 text-red-600 hover:bg-red-100' };
  return <button className={cn('inline-flex items-center justify-center gap-2 rounded-xl px-3.5 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50', styles[variant], className)} {...props}>{children}</button>;
}

export function Badge({ children, tone = 'slate' }: { children: ReactNode; tone?: 'slate' | 'blue' | 'green' | 'amber' | 'red' | 'purple' }) {
  const tones = { slate: 'bg-slate-100 text-slate-600', blue: 'bg-blue-50 text-blue-700', green: 'bg-emerald-50 text-emerald-700', amber: 'bg-amber-50 text-amber-700', red: 'bg-red-50 text-red-700', purple: 'bg-violet-50 text-violet-700' };
  return <span className={cn('inline-flex items-center rounded-full px-2.5 py-1 text-xs font-bold', tones[tone])}>{children}</span>;
}

export function CardSurface({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn('rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card', className)}>{children}</section>;
}

export function SectionHeading({ eyebrow, title, description, action }: { eyebrow?: string; title: string; description?: string; action?: ReactNode }) {
  return <div className="mb-5 flex flex-wrap items-end justify-between gap-3"><div><div className="mb-1 text-[11px] font-bold uppercase tracking-[.18em] text-brand">{eyebrow}</div><h2 className="text-xl font-extrabold tracking-tight text-ink">{title}</h2>{description && <p className="mt-1 text-sm text-slate-500">{description}</p>}</div>{action}</div>;
}

export function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-sm"><div className={cn('max-h-[92vh] w-full overflow-auto rounded-3xl bg-white p-6 shadow-2xl', wide ? 'max-w-3xl' : 'max-w-lg')}><div className="mb-5 flex items-center justify-between"><h3 className="text-lg font-extrabold text-ink">{title}</h3><button onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-slate-100"><X size={19} /></button></div>{children}</div></div>;
}

export function Money({ cents, muted = false, positive = false }: { cents: number; muted?: boolean; positive?: boolean }) {
  return <span className={cn('font-extrabold tabular-nums', muted && 'text-slate-400', positive && cents > 0 && 'text-emerald-600')}>{formatCents(cents)}</span>;
}

export function Progress({ value, color = 'bg-brand' }: { value: number; color?: string }) {
  return <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className={cn('h-full rounded-full transition-all', color)} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} /></div>;
}

export function EmptyState({ icon: Icon = CircleHelp, title, detail }: { icon?: typeof CircleHelp; title: string; detail: string }) {
  return <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 py-12 text-center"><Icon size={30} className="mb-3 text-slate-300" /><p className="font-bold text-slate-600">{title}</p><p className="mt-1 text-sm text-slate-400">{detail}</p></div>;
}

export function StatusBadge({ status }: { status: Transaction['reviewStatus'] }) {
  const map = { auto_pass: ['已自动通过', 'green'], pending: ['待核实', 'amber'], confirmed: ['已确认', 'blue'], flagged: ['疑似异常', 'red'] } as const;
  const [label, tone] = map[status];
  return <Badge tone={tone}>{label}</Badge>;
}

export function PaymentStatusBadge({ status }: { status: StatementPaymentStatus }) {
  const map = { unpaid: ['待还款', 'red'], partial: ['部分还款', 'amber'], user_marked_paid: ['用户已标还清', 'purple'], bank_confirmed_paid: ['银行已确认', 'green'], unknown: ['状态未知', 'slate'] } as const;
  const [label, tone] = map[status];
  return <Badge tone={tone}>{label}</Badge>;
}

export function CoverageBadge({ status }: { status: CoverageStatus }) {
  const tone = status === 'complete_details' ? 'green' : status === 'partial_details' ? 'blue' : status === 'summary_only' ? 'amber' : 'slate';
  return <Badge tone={tone}>{coverageLabel(status)}</Badge>;
}

export const NavIcon = ({ name }: { name: string }) => {
  const icons = { dashboard: LayoutDashboard, analytics: BarChart3, entities: BookOpen, assets: Landmark, cards: CreditCard, statements: ReceiptText, ledger: WalletCards, import: Database };
  const Icon = icons[name as keyof typeof icons] ?? LayoutDashboard;
  return <Icon size={18} />;
};

export function AppShell({ children, mode, onModeChange, onResetDemo, syncing }: { children: ReactNode; mode: 'demo' | 'personal'; onModeChange: (mode: 'demo' | 'personal') => void; onResetDemo: () => void; syncing?: boolean }) {
  const { pathname } = useLocation();
  const links = [
    { to: '/', label: '财务总览', compact: '总览', icon: 'dashboard' },
    { to: '/analytics', label: '消费分析', compact: '分析', icon: 'analytics' },
    { to: '/entities', label: '主体账本', compact: '主体', icon: 'entities' },
    { to: '/accounts', label: '账户与资产', compact: '账户', icon: 'assets' },
    { to: '/ledger', label: '消费流水', compact: '流水', icon: 'ledger' },
    { to: '/cards', label: '信用卡中心', compact: '信用卡', icon: 'cards' },
    { to: '/import', label: '导入与备份', compact: '导入', icon: 'import' },
  ];
  return <div className="min-h-screen bg-mist text-ink tabular-nums">
    <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/95 backdrop-blur">
      <div className="mx-auto flex max-w-[1500px] flex-wrap items-center justify-between gap-y-2 px-4 py-2.5 md:px-8 xl:flex-nowrap xl:px-5 xl:py-4">
        <div className="flex shrink-0 items-center gap-2.5 whitespace-nowrap">
          <div className="hidden h-9 w-9 place-items-center rounded-xl bg-brand text-white shadow-md shadow-brand/20 sm:grid"><BarChart3 size={20} /></div>
          <div><div className="text-sm font-black"><span className="hidden sm:inline">财务全景 · </span><span className="text-brand">SpendLens</span></div>
            <div className="hidden items-center gap-1 text-[11px] text-slate-500 sm:flex" title="账本存储于当前浏览器的 IndexedDB，可随时导出 JSON 备份。"><ShieldCheck size={13} className="text-mint" />仅保存在本机</div>
          </div>
        </div>
        <nav aria-label="主导航" className="order-last grid w-full grid-cols-7 gap-0.5 border-t border-slate-100 pt-2 md:flex md:justify-between md:gap-1 xl:order-none xl:w-auto xl:border-0 xl:pt-0">
          {links.map(link => <NavLink key={link.to} to={link.to} end={link.to === '/'} aria-label={link.label} className={({ isActive }) => cn(
            'flex flex-col items-center gap-1 whitespace-nowrap rounded-xl py-1.5 text-[11px] font-bold transition md:flex-row md:px-1 md:py-2 md:text-xs lg:px-2 lg:text-[13px] 2xl:px-3 2xl:text-sm',
            isActive || (link.to === '/accounts' && ['/assets', '/audit'].includes(pathname)) ? 'bg-brand text-white shadow-md shadow-brand/15' : 'text-slate-500 hover:bg-slate-100 hover:text-ink',
          )}><NavIcon name={link.icon} /><span className="md:hidden">{link.compact}</span><span className="hidden md:inline">{link.label}</span></NavLink>)}
        </nav>
        <div className="flex shrink-0 items-center gap-1 whitespace-nowrap sm:gap-2">
          <div className="flex rounded-xl bg-slate-100 p-1">
            {(['demo', 'personal'] as const).map(value => <button key={value} onClick={() => onModeChange(value)} aria-pressed={mode === value}
              className={cn('rounded-lg px-2 py-1.5 text-xs font-bold transition sm:px-3', mode === value ? 'bg-white text-brand shadow-sm' : 'text-slate-500')}>
              {value === 'demo' ? '演示模式' : '个人模式'}
            </button>)}
          </div>
          {mode === 'demo' && <button className="rounded-xl p-2 text-slate-500 hover:bg-slate-100" onClick={onResetDemo} disabled={syncing} title="重置演示数据"><RotateCcw size={16} /></button>}
          <NavLink to="/import" className="hidden rounded-xl p-2 text-slate-500 hover:bg-slate-100 sm:block" title="设置"><Settings2 size={17} /></NavLink>
          <NavLink to="/ledger?review=pending" className="rounded-xl bg-amber-50 p-2 text-amber-600 hover:bg-amber-100" title="待核实交易"><Bell size={17} /></NavLink>
        </div>
      </div>
    </header>
    <main className="mx-auto max-w-[1500px] px-4 py-5 md:px-8 md:py-7">
      {syncing && <div className="mb-4 rounded-xl bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700">正在读取本地账本…</div>}
      {children}
    </main>
  </div>;
}

export function KpiCard({ title, value, detail, icon: Icon, tone = 'blue', onClick }: { title: string; value: string; detail: string; icon: typeof ArrowUpRight; tone?: 'blue' | 'green' | 'amber' | 'red'; onClick?: () => void }) {
  const colors = { blue: 'bg-blue-50 text-blue-600', green: 'bg-emerald-50 text-emerald-600', amber: 'bg-amber-50 text-amber-600', red: 'bg-red-50 text-red-600' };
  return <button onClick={onClick} className="group w-full rounded-2xl border border-slate-200/80 bg-white p-5 text-left shadow-card transition hover:-translate-y-0.5 hover:shadow-lg"><div className="flex items-start justify-between"><div><p className="text-sm font-bold text-slate-500">{title}</p><p className="mt-3 text-2xl font-black tracking-tight text-ink">{value}</p></div><span className={cn('grid h-10 w-10 place-items-center rounded-xl', colors[tone])}><Icon size={19} /></span></div><p className="mt-3 text-xs font-medium text-slate-400">{detail}</p></button>;
}

export function TableWrap({ children }: { children: ReactNode }) { return <div className="overflow-x-auto">{children}</div>; }

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return <label className="block"><span className="mb-1.5 block text-xs font-bold text-slate-600">{label}</span>{children}{hint && <span className="mt-1 block text-[11px] text-slate-400">{hint}</span>}</label>;
}

export const inputClass = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium text-ink outline-none transition placeholder:text-slate-300 focus:border-brand focus:ring-4 focus:ring-brand/10';

export function formatTransactionType(type: Transaction['type']): string { return ({ expense: '消费', refund: '退款', repayment: '还款', utility_payment: '缴费', annual_fee: '年费', interest: '利息', late_fee: '违约金', installment_fee: '分期手续费', excluded: '撤销/排除' })[type]; }
export { AlertTriangle, ArrowDownToLine, ArrowUpRight, BarChart3, BookOpen, CalendarClock, ChevronRight, Database, FileUp, Menu, ReceiptText, Settings2, Tags, feeLabel };

export function CardIdentity({ card }: { card?: Pick<Card, 'bankName' | 'cardName' | 'last4' | 'themeColor'> }) {
  if (!card) return <span className="text-slate-400">未知卡片</span>;
  return <div className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: card.themeColor }} /><span>{card.bankName} · {card.cardName} <span className="text-slate-400">· {card.last4}</span></span></div>;
}
