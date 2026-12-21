import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type User } from "./api";

type AuthState = {
  user: User | null;
  loading: boolean;
  setSession: (user: User, accessToken: string, refreshToken: string) => void;
  refreshUser: () => Promise<void>;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    const data = await api.me();
    setUser(data.user);
  }, []);

  useEffect(() => {
    const token = localStorage.getItem("kinpay.access");
    if (!token) {
      setLoading(false);
      return;
    }
    refreshUser()
      .catch(() => {
        localStorage.removeItem("kinpay.access");
        localStorage.removeItem("kinpay.refresh");
      })
      .finally(() => setLoading(false));
  }, [refreshUser]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      loading,
      refreshUser,
      setSession: (nextUser, accessToken, refreshToken) => {
        localStorage.setItem("kinpay.access", accessToken);
        localStorage.setItem("kinpay.refresh", refreshToken);
        setUser(nextUser);
      },
      logout: async () => {
        try {
          await api.logout();
        } catch {
          // Session may already be gone.
        }
        localStorage.removeItem("kinpay.access");
        localStorage.removeItem("kinpay.refresh");
        setUser(null);
      },
    }),
    [user, loading],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("AuthProvider missing");
  return ctx;
}
