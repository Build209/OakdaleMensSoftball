import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, type User } from './api';
import { DEFAULT_LEAGUE, currentLeagueSlug, rememberLeague } from './league';
import { forgetThisDevice } from './push';

interface AuthState {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, name: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  async function refresh() {
    try {
      const { user } = await api.me();
      setUser(user);
    } catch {
      setUser(null);
    }
  }

  // Signing in (or already being signed in) is what makes a league "yours" on this device.
  // Browsing a league does not.
  useEffect(() => {
    if (user) rememberLeague(currentLeagueSlug() ?? DEFAULT_LEAGUE);
  }, [user]);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
  }, []);

  const login = async (email: string, password: string) => {
    setUser(await api.login(email, password));
  };
  const register = async (email: string, name: string, password: string) => {
    setUser(await api.register(email, name, password));
  };
  const logout = async () => {
    // Stop alerts for this person on this device (best effort; signing out must never get stuck on it).
    await forgetThisDevice().catch(() => undefined);
    await api.logout();
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout, refresh }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

/** Like useAuth, but returns null outside an AuthProvider (the finder page may render without one). */
export function useOptionalAuth(): AuthState | null {
  return useContext(AuthContext) ?? null;
}
