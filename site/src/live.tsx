/* What the server knows right now: who is signed in, and how many technicians are online. */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { call } from "./api";

export interface Session { phone: string; name: string }
export interface Presence { online: number; freeNow: number; urgentFeeCredits: number; urgentMinutes: number; visitFeeCredits: number }
interface Live { presence: Presence | null; session: Session | null; setSession: (s: Session | null) => void; loadSession: () => Promise<Session | null>; signOut: () => Promise<void> }

const Ctx = createContext<Live>(null!);
export const useLive = () => useContext(Ctx);

export function LiveProvider({ children }: { children: ReactNode }) {
  const [presence, setPresence] = useState<Presence | null>(null), [session, setSession] = useState<Session | null>(null);
  const loadSession = useCallback(async () => {
    const r = await call("/api/auth/get-session").catch(() => null), u = r?.status === 200 ? r.data?.user : null;
    const s = u?.role === "customer" ? { phone: u.phoneNumber, name: u.name && u.name !== u.phoneNumber ? u.name : "" } : null;   // the server's temporary name is the number itself
    setSession(s);
    return s;
  }, []);
  const signOut = useCallback(async () => { const r = await call("/api/auth/sign-out", {}).catch(() => null); if (r?.status === 200) setSession(null); }, []);   // else still signed in: keep showing it
  useEffect(() => {
    const look = () => { if (!document.hidden) void call("/api/presence").then((r) => setPresence(r.status === 200 ? r.data : null), () => setPresence(null)); };
    void loadSession(); look();
    const timer = setInterval(look, 30_000);
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", look); };
  }, [loadSession]);
  const live = useMemo(() => ({ presence, session, setSession, loadSession, signOut }), [presence, session, loadSession, signOut]);
  return <Ctx.Provider value={live}>{children}</Ctx.Provider>;
}
