'use client';

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { api, refreshSession, setAccessToken } from './api';

export interface Me {
  id: string;
  email: string;
  fullName: string;
  businesses: Array<{ id: string; name: string; type: string; baseCurrency: string; role: string }>;
}

type Status = 'loading' | 'authenticated' | 'anonymous';

interface AuthState {
  status: Status;
  me: Me | null;
  login: (email: string, password: string) => Promise<void>;
  register: (fullName: string, email: string, password: string) => Promise<void>;
  /** Starts a private demo sandbox; resolves to its business ID. */
  startDemo: () => Promise<string>;
  isDemo: boolean;
  logout: () => Promise<void>;
  reload: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [me, setMe] = useState<Me | null>(null);

  const loadMe = useCallback(async () => {
    const user = await api<Me>('/auth/me');
    setMe(user);
    setStatus('authenticated');
  }, []);

  // Restore the session from the refresh cookie on first load.
  useEffect(() => {
    void (async () => {
      if (await refreshSession()) await loadMe().catch(() => setStatus('anonymous'));
      else setStatus('anonymous');
    })();
  }, [loadMe]);

  const value = useMemo<AuthState>(
    () => ({
      status,
      me,
      login: async (email, password) => {
        const r = await api<{ accessToken: string }>('/auth/login', {
          method: 'POST',
          body: { email, password },
        });
        setAccessToken(r.accessToken);
        await loadMe();
      },
      register: async (fullName, email, password) => {
        const r = await api<{ accessToken: string }>('/auth/register', {
          method: 'POST',
          body: { fullName, email, password },
        });
        setAccessToken(r.accessToken);
        await loadMe();
      },
      startDemo: async () => {
        const r = await api<{ accessToken: string; businessId: string }>('/auth/demo', {
          method: 'POST',
        });
        setAccessToken(r.accessToken);
        await loadMe();
        return r.businessId;
      },
      isDemo: Boolean(me?.email.endsWith('@demo.finsight.invalid')),
      logout: async () => {
        await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
        setAccessToken(null);
        setMe(null);
        setStatus('anonymous');
      },
      reload: loadMe,
    }),
    [status, me, loadMe],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
