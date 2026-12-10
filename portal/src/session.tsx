import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";

export interface Me {
  id: string; email: string; name: string; role: string; isSenior: boolean; twoFactorEnabled: boolean;
  username: string | null; displayUsername: string | null; phoneNumber: string | null;
  /** Only for technicians; null for everyone else. */
  applicationStatus: string | null;
}
interface SessionState { me: Me | null; loading: boolean; refresh: () => Promise<Me | null>; signOut: () => Promise<void> }

/** Search text stays per tab only while signed in (spec Part S §9). */
function clearSearchKeys() {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i);
      if (k?.startsWith("pp-search:")) sessionStorage.removeItem(k);
    }
  } catch { /* storage unavailable: nothing stored */ }
}

const Ctx = createContext<SessionState>({ me: null, loading: true, refresh: async () => null, signOut: async () => {} });

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      const m = await api<Me>("/api/me");
      setMe(m);
      return m;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) console.error(e);
      setMe(null);
      clearSearchKeys(); // no session: no search text left behind (a 401 mid-search ends here)
      return null;
    } finally {
      setLoading(false);
    }
  }, []);
  const signOut = useCallback(async () => {
    clearSearchKeys();
    // Leave the online count at once instead of waiting for the 2-minute timeout (customers have no presence: 403, so they skip it).
    if (me?.role !== "customer") await api("/api/presence/heartbeat", { method: "POST", json: { available: false } }).catch(() => {});
    await api("/api/auth/sign-out", { method: "POST", json: {} }).catch(() => {});
    setMe(null);
  }, [me?.role]);
  useEffect(() => { void refresh(); }, [refresh]);
  const staff = me?.role === "admin" && me.twoFactorEnabled ? me.id : null;
  const [perms, setPerms] = useState<{ roles: string[]; actions: string[] } | null>(null);
  useEffect(() => {
    setPerms(null);
    if (!staff) return;
    let live = true;
    api<{ roles?: unknown; actions?: unknown }>("/api/me/permissions").then((p) => {
      if (live && Array.isArray(p?.roles) && Array.isArray(p?.actions)) setPerms({ roles: p.roles as string[], actions: p.actions as string[] });
    }).catch(() => {});
    return () => { live = false; };
  }, [staff]);
  return <Ctx.Provider value={{ me, loading, refresh, signOut }}>
    <PermCtx.Provider value={perms}>{children}</PermCtx.Provider>
  </Ctx.Provider>;
}

export const useSession = () => useContext(Ctx);

const PermCtx = createContext<{ roles: string[]; actions: string[] } | null>(null);
/**
 * What the policy engine lets this staff member do (GET /api/me/permissions), for hiding menu links and sections.
 * Until the answer arrives, or if it fails, everything shows: the server still refuses what is not allowed.
 */
export function usePermissions(): { roles: string[]; can: (action: string) => boolean; loading: boolean } {
  const p = useContext(PermCtx);
  return { roles: p?.roles ?? [], can: (a) => !p || p.actions.includes(a), loading: !p };
}

/** Where a signed-in person lands. Admins without TOTP go to its setup first. */
export function homeFor(me: Me): string {
  if (me.role === "admin") return me.twoFactorEnabled ? "/admin" : "/admin/totp";
  if (me.role === "customer") return "/customer";
  return me.applicationStatus === "approved" ? "/technician" : "/apply";
}
