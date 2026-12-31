import { useEffect, useId, useLayoutEffect, useMemo, useState } from 'react';
import { HashRouter, Link, Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { domLayout, LayoutGroup, LazyMotion, m, MotionConfig } from 'motion/react';
import { IndexedDbRepository, subscribeLocalDiskRevision, type StorageMode } from '../storage';
import { generateTasks, type LedgerData } from '../domain';
import { DEMO_DATA, emptyLedger } from '../storage/demoData';
import { AppShell } from './components';
import { PrivacyContext, readPrivacy, savePrivacy, usePrivacy } from './privacy';
import { QuickBooking } from './QuickBooking';
import { DashboardPage } from './DashboardPage';
import { CashbackCalculator } from './CashbackCalculator';
import { TaskCenter } from './TaskCenter';
import { CardRewards, AnnualValue } from './CardRewards';
import { CardFollowUp } from './CardFollowUp';
import { LedgerContext } from './context';
import { AnalyticsPage } from './AnalyticsPage';
import { AssetsPage } from './AssetsPage';
import { AccountsPage } from './AccountsPage';
import { AuditPage } from './AuditPage';
import { EntitiesPage } from './EntitiesPage';
import { CardsPage, ImportPage, LedgerPage, StatementsPage } from './pages';

function ScrollToTop() {
  const { pathname } = useLocation();
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return null;
}

const cardTabs = { '/cards': '卡片与年费', '/cards?tab=statements': '账单与还款', '/cards?tab=rewards': '积分与权益', '/cards?tab=value': '年度价值', '/cards?tab=cashback': '刷卡策略' };
const financeTabs = { '/assets': '投资与配置', '/accounts': '银行账户与收支', '/audit': '账目稽核' };
const spendingTabs = { '/analytics': '深度消费分析', '/entities': '主体账本与爱车', '/entities?tab=work': '单位往来专项', '/ledger': '全部流水' };
const dataTabs = { '/import': '多平台采集与导入', '/import?tab=backup': '备份与学习规则' };

function SectionTabs({ tabs, title }: { tabs: Record<string, string>; title: string }) {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const groupId = useId();
  const requested = `${pathname}?tab=${params.get('tab')}`;
  const active = tabs[requested] ? requested : pathname;
  return (
    <LayoutGroup id={groupId}>
      <nav className="section-tabs" aria-label={title}>
        {Object.entries(tabs).map(([to, label]) => {
          const isActive = to === active;
          return (
            <Link key={to} to={to} aria-current={isActive ? 'page' : undefined} className="relative">
              {isActive && (
                <m.span
                  layoutId="section-tab-pill"
                  aria-hidden="true"
                  transition={{ type: 'spring', stiffness: 520, damping: 38, mass: 0.7 }}
                  className="absolute inset-0 rounded-[9px] bg-[#101D2E]"
                />
              )}
              <span className="relative z-10">{label}</span>
            </Link>
          );
        })}
      </nav>
    </LayoutGroup>
  );
}

function FinanceCenter() {
  const { pathname, key } = useLocation();
  return <div className="space-y-5">
    <SectionTabs title="资产与财富" tabs={financeTabs} />
    {pathname === '/assets' ? <AssetsPage key={key} /> : pathname === '/audit' ? <AuditPage /> : <AccountsPage key={key} />}
  </div>;
}

export function SpendingCenter() {
  const { pathname } = useLocation();
  return <div className="space-y-5"><SectionTabs title="收支与消费" tabs={spendingTabs} />
    {pathname === '/ledger' ? <LedgerPage /> : pathname === '/entities' ? <EntitiesPage /> : <AnalyticsPage />}
  </div>;
}

function LegacyStatements() {
  const [params] = useSearchParams();
  const query = new URLSearchParams(params);
  query.set('tab', 'statements');
  return <Navigate replace to={`/cards?${query}`} />;
}

function CardCenter() {
  const [params] = useSearchParams();
  const { key } = useLocation();
  const tab = params.get('tab') || 'cards';
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3"><h1 className="text-2xl font-black tracking-tight">信用卡中心</h1><TaskCenter /></div>
      <SectionTabs title="信用卡中心" tabs={cardTabs} />
    </div>
    {(tab === 'cards' || tab === 'statements') && <CardFollowUp key={`follow:${key}`} />}
    {tab === 'cashback' ? <CashbackCalculator /> : tab === 'statements' ? <StatementsPage key={key} />
      : tab === 'rewards' ? <CardRewards key={key} /> : tab === 'value' ? <AnnualValue /> : <CardsPage />}
  </div>;
}

const MODE_STORAGE_KEY = 'spendlens.storage.mode';

function readInitialMode(): StorageMode {
  try {
    return localStorage.getItem(MODE_STORAGE_KEY) === 'personal' ? 'personal' : 'demo';
  } catch {
    return 'demo';
  }
}

export function App() {
  const [mode, setModeState] = useState<StorageMode>(readInitialMode);
  const [hidden, setHidden] = useState(readPrivacy);
  function setMode(next: StorageMode) {
    try { localStorage.setItem(MODE_STORAGE_KEY, next); } catch { /* ignore */ }
    setModeState(next);
  }
  function togglePrivacy() {
    savePrivacy(!hidden);
    setHidden(!hidden);
  }
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domLayout}>
        <PrivacyContext.Provider value={hidden}><HashRouter>
          <ScrollToTop />
          <Workspace key={mode} mode={mode} onModeChange={setMode} onPrivacy={togglePrivacy} />
        </HashRouter></PrivacyContext.Provider>
      </LazyMotion>
    </MotionConfig>
  );
}

function Workspace({ mode, onModeChange, onPrivacy }: { mode: StorageMode; onModeChange: (mode: StorageMode) => void; onPrivacy: () => void }) {
  const { text } = usePrivacy();
  const repository = useMemo(() => new IndexedDbRepository(mode), [mode]);
  const [data, setData] = useState<LedgerData>(DEMO_DATA);
  const [syncing, setSyncing] = useState(true);
  const today = repository.today;
  const tasks = useMemo(() => syncing ? [] : generateTasks(data, today), [syncing, data, today]);
  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'error' }>();

  useEffect(() => {
    let active = true;
    setSyncing(true);
    void repository.load().then((loaded) => { if (active) setData(loaded); }).catch(() => { if (active) { setData(mode === 'demo' ? DEMO_DATA : emptyLedger()); notify('本地数据库不可用，已使用当前会话数据', 'error'); } }).finally(() => { if (active) setSyncing(false); });
    return () => { active = false; };
  }, [repository]);

  useEffect(() => {
    if (syncing) return;
    let active = true;
    let refresh = Promise.resolve();
    const unsubscribe = subscribeLocalDiskRevision(mode, () => {
      // Serialize reads because reload also updates the repository's write revision.
      refresh = refresh.then(async () => {
        if (!active) return;
        const latest = await repository.reload();
        if (active) setData(latest);
      }).catch(() => { if (active) notify('账本同步失败，请刷新后重试', 'error'); });
    });
    return () => { active = false; unsubscribe(); };
  }, [mode, repository, syncing]);

  const updateData = async (next: LedgerData) => {
    await repository.save(next);
    setData(await repository.load());
  };
  const notify = (message: string, tone: 'success' | 'error' = 'success') => {
    setToast({ message, tone });
    window.setTimeout(() => setToast(undefined), 3200);
  };
  const resetDemo = async () => {
    if (syncing || !window.confirm('将演示库恢复为初始虚构数据？个人库不会受到影响。')) return;
    setSyncing(true);
    try {
      await repository.resetDemo();
      setData(await repository.load());
      notify('演示数据已重置');
    } catch { notify('重置失败，请重试', 'error'); }
    finally { setSyncing(false); }
  };
  return <LedgerContext.Provider value={{ data, mode, repository, updateData, notify, tasks, onRestored: setData }}>
    <AppShell mode={mode} onModeChange={onModeChange} onResetDemo={resetDemo} syncing={syncing} onPrivacy={onPrivacy}
      booking={<QuickBooking toolbar />} notifications={<TaskCenter bell />}>
      {!syncing && <Routes>
        <Route path="/" element={<DashboardPage />} />
        {['/analytics', '/entities', '/ledger'].map(path => <Route key={path} path={path} element={<SpendingCenter />} />)}
        {Object.keys(financeTabs).map(path => <Route key={path} path={path} element={<FinanceCenter />} />)}
        <Route path="/cards" element={<CardCenter />} />
        <Route path="/statements" element={<LegacyStatements />} />
        <Route path="/import" element={<div className="space-y-5"><SectionTabs title="数据管理" tabs={dataTabs} /><ImportPage /></div>} />
        <Route path="*" element={<DashboardPage />} />
      </Routes>}
    </AppShell>
    {toast && <div role="status" className={`fixed bottom-24 right-5 z-[60] rounded-xl px-4 py-3 text-sm font-bold text-white shadow-card lg:bottom-5 ${toast.tone === 'error' ? 'bg-red-600' : 'bg-mint'}`}>{text(toast.message)}</div>}
  </LedgerContext.Provider>;
}
