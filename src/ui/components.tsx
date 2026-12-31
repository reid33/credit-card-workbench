import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ChevronDown, Eye, EyeOff, Layers } from 'lucide-react';
import { usePrivacy } from './privacy';
import { AlertTriangle, ArrowDownToLine, ArrowUpRight, BarChart3, BookOpen, CalendarClock, ChevronRight, CircleHelp, CreditCard, Database, FileUp, Landmark, LayoutDashboard, Menu, ReceiptText, RotateCcw, Settings2, ShieldCheck, Tags, WalletCards, X } from 'lucide-react';
import type { Card, CoverageStatus, StatementPaymentStatus, Transaction } from '../domain';
import { coverageLabel, feeLabel } from '../domain';

export const cn = (...classes: Array<string | false | undefined>) => classes.filter(Boolean).join(' ');

const buttonVariants = {
  primary: 'bg-brand text-white shadow-sm hover:bg-brand-hover',
  soft: 'bg-brand-soft text-brand hover:bg-brand/15 hover:text-brand-hover',
  secondary: 'bg-white text-brand ring-1 ring-inset ring-brand/20 hover:bg-brand-soft hover:ring-brand/30',
  ghost: 'text-slate-600 hover:bg-slate-100 hover:text-ink',
  danger: 'bg-rose-50 text-rose-700 hover:bg-rose-100',
};

export function buttonClass(variant: keyof typeof buttonVariants) {
  return cn('inline-flex items-center justify-center gap-2 rounded-xl px-3.5 py-2 text-sm font-semibold transition duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100', buttonVariants[variant]);
}

export function Button({ children, variant = 'primary', className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof buttonVariants }) {
  return <button className={cn(buttonClass(variant), className)} {...props}>{children}</button>;
}

const tones = {
  slate: 'bg-slate-100 text-slate-500',
  blue: 'bg-[var(--bg-slate-blue)] text-[color:var(--accent-slate-blue)]',
  green: 'bg-emerald-50 text-emerald-700',
  amber: 'bg-amber-50 text-amber-700',
  red: 'bg-rose-50 text-rose-700',
  purple: 'bg-[#F1EFF4] text-[#55476B]',
};

export function Badge({ children, tone = 'slate' }: { children: ReactNode; tone?: 'slate' | 'blue' | 'green' | 'amber' | 'red' | 'purple' }) {
  return <span className={cn('inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold', tones[tone])}>{children}</span>;
}

export function CardSurface({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn('surface rounded-2xl p-5', className)}>{children}</section>;
}

export function SectionHeading({ eyebrow, title, description, action }: { eyebrow?: string; title: string; description?: string; action?: ReactNode }) {
  return <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
    <div>
      <div className="mb-1 text-[11px] font-medium uppercase leading-5 tracking-[.16em] text-brand">{eyebrow}</div>
      <h2 className="text-xl font-bold tracking-tight text-ink">{title}</h2>
      {description && <p className="mt-1 text-sm font-medium leading-6 text-slate-600">{description}</p>}
    </div>
    {action}
  </div>;
}

export function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const heading = useId();
  const panel = useRef<HTMLDivElement>(null);
  const { hidden } = usePrivacy();
  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.focus();
    return () => { if (previous instanceof HTMLElement) previous.focus({ preventScroll: true }); };
  }, []);
  return <div
    data-private={hidden}
    className="modal-backdrop-enter fixed inset-0 z-[60] flex items-center justify-center bg-ink/40 p-4 backdrop-blur-sm"
  >
    <div
      ref={panel}
      role="dialog"
      aria-modal="true"
      aria-labelledby={heading}
      tabIndex={-1}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
        if (event.key !== 'Tab') return;
        const items = event.currentTarget.querySelectorAll<HTMLElement>('button:enabled,a[href],input:enabled,textarea:enabled,select:enabled');
        const first = items[0], last = items[items.length - 1];
        if (event.shiftKey && (event.target === first || event.target === panel.current)) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && event.target === last) { event.preventDefault(); first?.focus(); }
      }} className={cn('modal-panel-enter max-h-[92vh] w-full overflow-auto rounded-2xl bg-white p-5 shadow-lg sm:p-6', wide ? 'max-w-3xl' : 'max-w-lg')}>
      <div className="mb-5 flex items-center justify-between"><h3 id={heading} className="text-lg font-semibold tracking-tight text-ink">{title}</h3>
        <button aria-label="关闭" onClick={onClose} className="rounded-lg p-2 text-slate-500 transition-colors duration-150 hover:bg-slate-100"><X size={19} /></button></div>{children}
    </div></div>;
}

export function Money({ cents, muted = false, positive = false }: { cents: number; muted?: boolean; positive?: boolean }) {
  const { formatCents } = usePrivacy();
  return <span className={cn('font-semibold tabular-nums tracking-tight', muted && 'text-slate-500', positive && cents > 0 && 'text-emerald-700')}>{formatCents(cents)}</span>;
}

export function Progress({ value, color = 'bg-brand' }: { value: number; color?: string }) {
  return <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className={cn('h-full rounded-full transition-all', color)} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} /></div>;
}

export function EmptyState({ icon: Icon = CircleHelp, title, detail }: { icon?: typeof CircleHelp; title: string; detail: string }) {
  return <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 py-12 text-center"><Icon size={30} className="mb-3 text-slate-400" /><p className="font-semibold text-slate-600">{title}</p><p className="mt-1 text-sm font-medium leading-6 text-slate-500">{detail}</p></div>;
}

export function StatusBadge({ status }: { status: Transaction['reviewStatus'] }) {
  const map = { auto_pass: ['已自动通过', 'green'], pending: ['待核实', 'amber'], confirmed: ['已确认', 'blue'], manual_pass: ['人工已确认', 'blue'], flagged: ['疑似异常', 'red'] } as const;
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

const links = [
  { to: '/', label: '财富总览', compact: '总览', icon: 'dashboard', paths: ['/'] },
  { to: '/assets', label: '资产与财富', compact: '财富', icon: 'assets', paths: ['/assets', '/accounts', '/audit'] },
  { to: '/analytics', label: '收支与消费', compact: '收支', icon: 'analytics', paths: ['/analytics', '/entities', '/ledger'] },
  { to: '/cards', label: '信用卡', compact: '信用卡', icon: 'cards', paths: ['/cards', '/statements'] },
  { to: '/import', label: '数据管理', compact: '数据', icon: 'import', paths: ['/import'] },
];

export function AppShell({ children, booking, notifications, mode, onModeChange, onResetDemo, syncing, onPrivacy }: {
  children: ReactNode; booking: ReactNode; notifications: ReactNode; mode: 'demo' | 'personal';
  onModeChange: (mode: 'demo' | 'personal') => void; onResetDemo: () => void; syncing: boolean; onPrivacy: () => void;
}) {
  const { pathname } = useLocation();
  const { hidden } = usePrivacy();
  const [menu, setMenu] = useState(false);
  return <div className="min-h-screen bg-mist text-ink" data-private={hidden}>
    <header className="wealth-header">
      <div className="wealth-bar">
        <div className="relative" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false); }}
          onKeyDown={e => { if (e.key === 'Escape') setMenu(false); }}>
          <button className="wealth-logo" aria-expanded={menu} onClick={() => setMenu(!menu)} title="账本模式与演示数据">
            <Layers size={27} strokeWidth={1.7} /><span>SpendLens<small>{mode === 'demo' ? '演示模式' : '个人模式'} · 仅本机</small></span><ChevronDown size={14} />
          </button>
          {menu && <div className="book-menu surface">
            {(['demo', 'personal'] as const).map(value => <button key={value} aria-pressed={mode === value} onClick={() => { setMenu(false); onModeChange(value); }}>
              <ShieldCheck size={16} />{value === 'demo' ? '演示模式' : '个人模式'}</button>)}
            {mode === 'demo' && <button disabled={syncing} onClick={() => { setMenu(false); onResetDemo(); }}><RotateCcw size={16} />重置演示数据</button>}
          </div>}
        </div>
        <nav aria-label="主导航" className="wealth-nav">
          {links.map(link => <Link key={link.to} to={link.to} aria-label={link.label} aria-current={link.paths.includes(pathname) ? 'page' : undefined}>
            <NavIcon name={link.icon} /><span>{link.label}</span><small>{link.compact}</small></Link>)}
        </nav>
        <div className="wealth-tools" role="group" aria-label="常用工具">
          <Link className="wealth-tool" aria-label="刷卡速查" title="刷卡速查" to="/cards?tab=cashback"><CreditCard size={18} /><span>刷卡速查</span></Link>
          {!syncing && booking}
          <button className="wealth-tool" aria-label="隐私遮蔽" title={hidden ? '显示金额' : '隐私遮蔽'} aria-pressed={hidden} onClick={onPrivacy}>
            {hidden ? <EyeOff size={19} /> : <Eye size={19} />}</button>
          {notifications}
        </div>
      </div>
    </header>
    <main className="wealth-main">
      {syncing && <div className="mb-4 rounded-xl bg-brand-soft px-4 py-2 text-sm font-medium text-brand">正在读取本地账本…</div>}
      {children}
    </main>
  </div>;
}

export function KpiCard({ title, value, detail, icon: Icon, tone = 'blue', onClick }: { title: string; value: string; detail: string; icon: typeof ArrowUpRight; tone?: 'blue' | 'green' | 'amber' | 'red'; onClick?: () => void }) {
  return <button onClick={onClick} className="surface w-full rounded-2xl p-5 text-left transition hover:border-brand/20 motion-safe:hover:-translate-y-0.5">
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="text-sm font-medium text-slate-600">{title}</p>
        <p className="mt-3 break-words text-2xl font-bold tabular-nums tracking-tight text-ink">{value}</p>
      </div>
      <span className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-xl', tones[tone])}><Icon size={19} /></span>
    </div>
    <p className="mt-3 text-xs font-medium leading-5 text-slate-500">{detail}</p>
  </button>;
}

export function TableWrap({ children }: { children: ReactNode }) { return <div className="overflow-x-auto">{children}</div>; }

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  const { text } = usePrivacy();
  return <label className="block"><span className="mb-1.5 block text-xs font-semibold text-slate-600">{label}</span>{children}{hint && <span className="mt-1 block text-[11px] font-medium leading-5 text-slate-500">{text(hint)}</span>}</label>;
}

export const inputClass = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium text-ink transition-colors placeholder:text-slate-400 focus:border-brand';

export function formatTransactionType(type: Transaction['type']): string { return ({ expense: '消费', refund: '退款', repayment: '还款', utility_payment: '缴费', annual_fee: '年费', interest: '利息', late_fee: '违约金', installment_fee: '分期手续费', excluded: '撤销/排除' })[type]; }
export { AlertTriangle, ArrowDownToLine, ArrowUpRight, BarChart3, BookOpen, CalendarClock, ChevronRight, Database, FileUp, Menu, ReceiptText, Settings2, Tags, feeLabel };

export function CardIdentity({ card }: { card?: Pick<Card, 'bankName' | 'cardName' | 'last4' | 'themeColor'> }) {
  if (!card) return <span className="text-slate-500">未知卡片</span>;
  return <div className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: card.themeColor }} /><span>{card.bankName} · {card.cardName} <span className="text-slate-500">· {card.last4}</span></span></div>;
}
