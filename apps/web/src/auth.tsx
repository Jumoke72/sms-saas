import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { hasPermission, type MeResponse, type Permission, type TokenResponse } from '@sms/shared';
import { api, clearTokens, hasSession, storeTokens } from './api';

interface AuthState {
  me: MeResponse | null;
  loading: boolean;
  /** Stores new tokens and loads the signed-in user. */
  signIn: (tokens: TokenResponse) => Promise<void>;
  signOut: () => Promise<void>;
  /** Mirrors the server's rule so the UI can hide what the API would refuse. The API remains the authority. */
  can: (permission: Permission, schoolId?: string | null) => boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(hasSession());

  const load = useCallback(async () => {
    try {
      setMe(await api<MeResponse>('/me'));
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (hasSession()) void load();
  }, [load]);

  const value = useMemo<AuthState>(
    () => ({
      me,
      loading,
      signIn: async (tokens) => {
        storeTokens(tokens);
        setLoading(true);
        await load();
      },
      signOut: async () => {
        await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
        clearTokens();
        setMe(null);
      },
      can: (permission, schoolId) => (me ? hasPermission(me.roles, permission, schoolId) : false),
    }),
    [me, loading, load],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
