import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { HashRouter, Link, Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { IndexedDbRepository, type StorageMode } from '../storage';
import { generateTasks, type LedgerData } from '../domain';
import { DEMO_DATA, emptyLedger } from '../storage/demoData';
import { AppShell, cn } from './components';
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
import { CardsPage, DashboardPage, ImportPage, LedgerPage, StatementsPage } from './pages';

function ScrollToTop() {
  const { pathname, search } = useLocation();
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [pathname, search]);
  return null;
}

const cardTabs = { cards: '卡片与年费', statements: '账单与还款', rewards: '积分与权益', cashback: '刷卡策略', value: '年度价值' };

const financeTabs = { '/accounts': '银行分账户与收支', '/assets': '资产与净资产', '/audit': '账目稽核员' };

function FinanceCenter() {
  const { pathname, key } = useLocation();
  return <div className="space-y-5">
    <nav aria-label="账户与资产" className="flex w-fit max-w-full overflow-x-auto rounded-xl bg-slate-200/70 p-1">
      {Object.entries(financeTabs).map(([path, label]) => <Link key={path} to={path} aria-current={path === pathname ? 'page' : undefined}
        className={cn('whitespace-nowrap rounded-lg px-2 py-2 text-xs font-bold transition sm:px-4 sm:text-sm', path === pathname ? 'bg-white text-brand shadow-sm' : 'text-slate-600 hover:text-brand')}>{label}</Link>)}
    </nav>
    {pathname === '/assets' ? <AssetsPage key={key} /> : pathname === '/audit' ? <AuditPage /> : <AccountsPage key={key} />}
  </div>;
}

function CardCenter() {
  const [params] = useSearchParams();
  const { key } = useLocation();
  const tab = params.get('tab') || 'cards';
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3"><h1 className="text-2xl font-black tracking-tight">信用卡中心</h1><TaskCenter /></div>
      <nav aria-label="信用卡中心" className="flex max-w-full flex-wrap rounded-xl bg-slate-200/70 p-1">
        {Object.entries(cardTabs).map(([key, label]) => <Link key={key} to={key === 'cards' ? '/cards' : `/cards?tab=${key}`}
          aria-current={tab === key ? 'page' : undefined} className={cn('rounded-lg px-2 py-2 text-xs font-bold transition sm:px-4 sm:text-sm', tab === key ? 'bg-white text-brand shadow-sm' : 'text-slate-600 hover:text-brand')}>{label}</Link>)}
      </nav>
    </div>
    {(tab === 'cards' || tab === 'statements') && <CardFollowUp key={`follow:${key}`} />}
    {tab === 'cashback' ? <CashbackCalculator /> : tab === 'statements' ? <StatementsPage key={key} />
      : tab === 'rewards' ? <CardRewards key={key} /> : tab === 'value' ? <AnnualValue /> : <CardsPage />}
  </div>;
}

export function App() {
  const [mode, setMode] = useState<StorageMode>('demo');
  return <HashRouter>
    <ScrollToTop />
    <Workspace key={mode} mode={mode} onModeChange={setMode} />
  </HashRouter>;
}

function Workspace({ mode, onModeChange }: { mode: StorageMode; onModeChange: (mode: StorageMode) => void }) {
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

  const updateData = async (next: LedgerData) => {
    await repository.save(next);
    setData(await repository.load());
  };
  const notify = (message: string, tone: 'success' | 'error' = 'success') => {
    setToast({ message, tone });
    window.setTimeout(() => setToast(undefined), 3200);
  };
  const resetDemo = () => { if (window.confirm('将演示库恢复为初始虚构数据？个人库不会受到影响。')) void repository.resetDemo().then((next) => { setData(next); notify('演示数据已重置'); }); };
  return <LedgerContext.Provider value={{ data, mode, repository, updateData, notify, tasks, onRestored: setData }}>
    <AppShell mode={mode} onModeChange={onModeChange} onResetDemo={resetDemo} syncing={syncing} notifications={<TaskCenter bell />}>
      {!syncing && <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        {Object.keys(financeTabs).map(path => <Route key={path} path={path} element={<FinanceCenter />} />)}
        <Route path="/entities" element={<EntitiesPage />} />
        <Route path="/cards" element={<CardCenter />} />
        <Route path="/statements" element={<Navigate replace to="/cards?tab=statements" />} />
        <Route path="/ledger" element={<LedgerPage />} />
        <Route path="/import" element={<ImportPage />} />
        <Route path="*" element={<DashboardPage />} />
      </Routes>}
    </AppShell>
    {toast && <div role="status" className={`fixed bottom-5 right-5 z-[60] rounded-xl px-4 py-3 text-sm font-bold text-white shadow-xl ${toast.tone === 'error' ? 'bg-red-600' : 'bg-ink'}`}>{toast.message}</div>}
  </LedgerContext.Provider>;
}
