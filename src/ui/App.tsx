import { useEffect, useMemo, useState } from 'react';
import { HashRouter, Route, Routes } from 'react-router-dom';
import { IndexedDbRepository } from '../storage';
import type { LedgerData } from '../domain';
import { DEMO_DATA, emptyLedger } from '../storage/demoData';
import { AppShell } from './components';
import { LedgerContext } from './context';
import { CardsPage, DashboardPage, ImportPage, LedgerPage, StatementsPage } from './pages';

export function App() {
  const [mode, setMode] = useState<'demo' | 'personal'>('demo');
  const repository = useMemo(() => new IndexedDbRepository(mode), [mode]);
  const [data, setData] = useState<LedgerData>(DEMO_DATA);
  const [syncing, setSyncing] = useState(true);
  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'error' }>();

  useEffect(() => {
    let active = true;
    setSyncing(true);
    void repository.load().then((loaded) => { if (active) setData(loaded); }).catch(() => { if (active) { setData(mode === 'demo' ? DEMO_DATA : emptyLedger()); notify('本地数据库不可用，已使用当前会话数据', 'error'); } }).finally(() => { if (active) setSyncing(false); });
    return () => { active = false; };
  }, [repository]);

  const updateData = async (next: LedgerData) => {
    await repository.save(next);
    setData(next);
  };
  const notify = (message: string, tone: 'success' | 'error' = 'success') => {
    setToast({ message, tone });
    window.setTimeout(() => setToast(undefined), 3200);
  };
  const resetDemo = () => { if (window.confirm('将演示库恢复为初始虚构数据？个人库不会受到影响。')) void repository.resetDemo().then((next) => { setData(next); notify('演示数据已重置'); }); };
  return <HashRouter><LedgerContext.Provider value={{ data, mode, repository, updateData, notify }}><AppShell mode={mode} onModeChange={setMode} onResetDemo={resetDemo} syncing={syncing}><Routes><Route path="/" element={<DashboardPage />} /><Route path="/cards" element={<CardsPage />} /><Route path="/statements" element={<StatementsPage />} /><Route path="/ledger" element={<LedgerPage />} /><Route path="/import" element={<ImportPage />} /><Route path="*" element={<DashboardPage />} /></Routes></AppShell>{toast && <div className={`fixed bottom-5 right-5 z-[60] rounded-xl px-4 py-3 text-sm font-bold text-white shadow-xl ${toast.tone === 'error' ? 'bg-red-600' : 'bg-ink'}`}>{toast.message}</div>}</LedgerContext.Provider></HashRouter>;
}
