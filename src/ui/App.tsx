import { startTransition, useCallback, useEffect, useId, useLayoutEffect, useMemo, useState } from 'react';
import { HashRouter, Link, Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { domLayout, LayoutGroup, LazyMotion, m, MotionConfig } from 'motion/react';
import { conflictMessage, IndexedDbRepository, resetLocalDiskProbe, subscribeLocalDiskRevision, type StorageMode } from '../storage';
import type { LedgerData } from '../domain';
import { emptyLedger } from '../storage/demoData';
import { AppShell, Button } from './components';
import { PrivacyContext, readPrivacy, savePrivacy, usePrivacy } from './privacy';
import { QuickBooking } from './QuickBooking';
import { DashboardPage, getDashboardBrief } from './DashboardPage';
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
                  className="absolute inset-0 rounded-[9px] bg-brand"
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
      : tab === 'rewards' ? <CardRewards key={key} /> : tab === 'value' ? <AnnualValue /> : <CardsPage key={key} />}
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
  const [hidden, setHidden] = useState(readPrivacy);
  function togglePrivacy() {
    savePrivacy(!hidden);
    setHidden(!hidden);
  }
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domLayout}>
        <PrivacyContext.Provider value={hidden}><HashRouter>
          <ScrollToTop />
          <LedgerRouter onPrivacy={togglePrivacy} />
        </HashRouter></PrivacyContext.Provider>
      </LazyMotion>
    </MotionConfig>
  );
}

function LedgerRouter({ onPrivacy }: { onPrivacy: () => void }) {
  const [params, setParams] = useSearchParams();
  const [preferred, setPreferred] = useState<StorageMode>(readInitialMode);
  const requested = params.get('mode');
  // Resolve before mounting the repository or any route-specific forms, including on hash changes.
  const mode = requested === 'personal' || requested === 'demo' ? requested : preferred;
  const revision = params.get('revision') ?? '';
  const deepLinkRevision = /^\d+$/.test(revision) && Number.isSafeInteger(Number(revision)) ? Number(revision) : undefined;
  function remember(next: StorageMode) {
    setPreferred(next);
    try { localStorage.setItem(MODE_STORAGE_KEY, next); } catch { /* Session preference only. */ }
  }
  useLayoutEffect(() => {
    if (mode !== preferred) remember(mode);
  }, [mode, preferred]);
  function switchLedger(next: StorageMode) {
    if (next === mode) return;
    startTransition(() => {
      // A deliberate switch must not carry a statement/card target or revision to the other ledger.
      const tab = params.get('tab');
      if (params.size) setParams(tab ? { tab } : {}, { replace: true });
      remember(next);
    });
  }
  return <Workspace key={mode} mode={mode} onModeChange={switchLedger} onPrivacy={onPrivacy}
    switched={mode !== preferred} deepLinkRevision={deepLinkRevision} />;
}

function Workspace({ mode, onModeChange, onPrivacy, switched, deepLinkRevision }: {
  mode: StorageMode; onModeChange: (mode: StorageMode) => void; onPrivacy: () => void;
  switched: boolean; deepLinkRevision?: number;
}) {
  const { text } = usePrivacy();
  const repository = useMemo(() => new IndexedDbRepository(mode), [mode]);
  const [snapshot, setSnapshot] = useState<{ data: LedgerData; revision?: number }>();
  const data = snapshot?.data ?? emptyLedger();
  const dataRevision = snapshot?.revision;
  const [attempt, setAttempt] = useState(0);
  const [connecting, setConnecting] = useState(true);
  const [connectionError, setConnectionError] = useState('');
  const [resetting, setResetting] = useState(false);
  const ready = !!snapshot;
  const syncing = (!ready && connecting) || resetting;
  const today = repository.today;
  const todayBrief = useMemo(() => !ready || syncing ? undefined : getDashboardBrief(data, today), [ready, syncing, data, today]);
  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'error' }>();
  const notify = useCallback((message: string, tone: 'success' | 'error' = 'success') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (switched) notify(`已按深链切换至${mode === 'demo' ? '演示库' : '个人库'}`);
  }, [switched, mode, notify]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(undefined), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const publish = useCallback((loaded: LedgerData) => {
    const current = repository.getRevision() === undefined ? { data: loaded, revision: undefined } : repository.getSnapshot();
    setSnapshot(previous => (previous?.revision ?? -1) > (current.revision ?? -1) ? previous : current);
  }, [repository]);

  useEffect(() => {
    let active = true;
    const load = attempt ? repository.reload() : repository.load();
    void load.then(loaded => {
      if (!active) return;
      publish(loaded);
      setConnectionError('');
    }).catch(error => {
      if (active) setConnectionError(error instanceof Error && !(error instanceof TypeError)
        ? error.message : '账本服务连接失败，请检查本地服务后重新连接');
    }).finally(() => { if (active) setConnecting(false); });
    return () => { active = false; };
  }, [repository, attempt, publish]);

  useEffect(() => {
    if (!ready || connecting || resetting || dataRevision === undefined) return;
    let active = true;
    const unsubscribe = subscribeLocalDiskRevision(mode, async target => {
      try {
        const latest = await repository.reload(target);
        if (!active) return;
        publish(latest);
        setConnectionError('');
      } catch (error) {
        if (active) setConnectionError('账本同步失败，当前显示的可能是旧版本');
        throw error; // The subscription can only acknowledge a completed read.
      }
    }, dataRevision); // Only seed the stream with the displayed version when connecting.
    return () => { active = false; unsubscribe(); };
  }, [mode, repository, ready, connecting, resetting, publish]);

  const reconnect = () => {
    resetLocalDiskProbe();
    setConnecting(true);
    setAttempt(value => value + 1);
  };
  const updateData = async (next: LedgerData, baseRevision = dataRevision) => {
    if (!ready || (baseRevision === undefined && repository.getRevision() !== undefined)) throw new Error(conflictMessage);
    try {
      await repository.save(next, baseRevision);
      publish(await repository.load());
    } catch (error) {
      if (error instanceof TypeError && dataRevision !== undefined) {
        setConnectionError('无法确认账本写入结果，请重新连接并核对最新数据');
        throw new Error('无法确认保存结果，请重新连接并核对账本');
      }
      if (error instanceof Error && error.message === conflictMessage) setConnectionError(conflictMessage);
      throw error;
    }
  };
  const resetDemo = async () => {
    if (!ready || syncing || !window.confirm('将演示库恢复为初始虚构数据？个人库不会受到影响。')) return;
    setResetting(true);
    try {
      await repository.resetDemo(dataRevision);
      publish(await repository.load());
      notify('演示数据已重置');
    } catch (error) { notify(error instanceof Error ? error.message : '重置失败，请重试', 'error'); }
    finally { setResetting(false); }
  };
  return <LedgerContext.Provider value={{ data, dataRevision, mode, repository, updateData, notify, todayBrief, tasks: todayBrief?.decisions, onRestored: publish }}>
    <AppShell mode={mode} onModeChange={onModeChange} onResetDemo={resetDemo} syncing={syncing} onPrivacy={onPrivacy}
      booking={ready && <QuickBooking toolbar />} notifications={ready && <TaskCenter bell />}>
      {connectionError && <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-50 p-4 text-sm font-semibold text-amber-900">
        <span>{connectionError}</span><Button disabled={connecting} onClick={reconnect}>{connecting ? '连接中…' : '重新连接'}</Button>
      </div>}
      {deepLinkRevision !== undefined && dataRevision !== undefined && dataRevision > deepLinkRevision &&
        <div role="alert" className="sticky top-16 z-20 mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold tabular-nums text-amber-900">
          账本已更新至最新版（第 {dataRevision} 版），请按当前实时余额重新核对后再提交
        </div>}
      {ready && !syncing && <Routes>
        <Route path="/" element={<DashboardPage />} />
        {['/analytics', '/entities', '/ledger'].map(path => <Route key={path} path={path} element={<SpendingCenter />} />)}
        {Object.keys(financeTabs).map(path => <Route key={path} path={path} element={<FinanceCenter />} />)}
        <Route path="/cards" element={<CardCenter />} />
        <Route path="/statements" element={<LegacyStatements />} />
        <Route path="/import" element={<div className="space-y-5"><SectionTabs title="数据管理" tabs={dataTabs} /><ImportPage /></div>} />
        <Route path="*" element={<DashboardPage />} />
      </Routes>}
    </AppShell>
    {toast && <div role="status" className={`fixed bottom-24 right-5 z-[60] rounded-xl px-4 py-3 text-sm font-bold text-white shadow-card lg:bottom-5 ${toast.tone === 'error' ? 'bg-red-600' : 'bg-emerald-600'}`}>{text(toast.message)}</div>}
  </LedgerContext.Provider>;
}
