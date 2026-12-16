import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import type { Me, Meta } from './types';

interface Ctx {
  me: Me | null; meta: Meta | null; loading: boolean;
  refreshMe: () => Promise<void>;
  home: number | null; setHome: (id: number) => void;
  can: (perm: string, locationId?: number | null) => boolean;
  homes: Meta['locations'];
  toast: (msg: string, kind?: 'ok' | 'bad' | '') => void;
}
const AppCtx = createContext<Ctx>(null as any);
export const useApp = () => useContext(AppCtx);

export function AppProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [loading, setLoading] = useState(true);
  const [home, setHomeState] = useState<number | null>(() => Number(localStorage.getItem('aw.home')) || null);
  const [toasts, setToasts] = useState<{ id: number; msg: string; kind: string }[]>([]);

  const refreshMe = useCallback(async () => {
    try { setMe(await api<Me>('/auth/me')); } catch { setMe(null); }
  }, []);
  useEffect(() => {
    (async () => {
      setMeta(await api<Meta>('/meta'));
      await refreshMe();
      setLoading(false);
    })();
  }, [refreshMe]);

  const can = useCallback((perm: string, locationId?: number | null) => {
    const p = me?.permissions[perm];
    if (!p) return false;
    if (locationId == null || p === 'all') return true;
    return p.includes(locationId);
  }, [me]);

  const homes = (meta?.locations ?? []).filter((l) => l.kind === 'home').filter((l) => {
    const p = me?.permissions['rota.view'];
    return p === 'all' || (Array.isArray(p) && p.includes(l.id));
  });
  useEffect(() => {
    if (homes.length && (!home || !homes.some((h) => h.id === home))) {
      const preferred = homes.find((h) => h.id === me?.homeLocationId) ?? homes[0];
      setHomeState(preferred.id);
    }
  }, [homes.map((h) => h.id).join(','), me?.homeLocationId]); // eslint-disable-line
  const setHome = (id: number) => { setHomeState(id); localStorage.setItem('aw.home', String(id)); };
  const toast = useCallback((msg: string, kind: 'ok' | 'bad' | '' = '') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'bad' ? 7000 : 4000);
  }, []);

  return (
    <AppCtx.Provider value={{ me, meta, loading, refreshMe, home, setHome, can, homes, toast }}>
      {children}
      <div className="toast-wrap" role="status" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.msg}</div>)}
      </div>
    </AppCtx.Provider>
  );
}
