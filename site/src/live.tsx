/* What is true right now: who is signed in, how many technicians are online, whether the office is open, and where the portal is. */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { call, PORTAL } from "./api";
import { useSite } from "./lib";
import { office } from "./logic";

export interface Session { phone: string; name: string }
export interface Presence { online: number; freeNow: number; urgentFeeCredits: number; urgentMinutes: number; visitFeeCredits: number }
interface Live { presence: Presence | null; /** Credits; the last known fee stays through a failed look. */ visitFee: number; /** null: no portal is known, so nothing may link to it. */ portal: string | null; session: Session | null; setSession: (s: Session | null) => void; loadSession: () => Promise<Session | null>; signOut: () => Promise<void> }

const Ctx = createContext<Live>(null!);
export const useLive = () => useContext(Ctx);

export function LiveProvider({ children }: { children: ReactNode }) {
  const [visitFee, setVisitFee] = useState(0), [portal, setPortal] = useState<string | null>(import.meta.env.VITE_PORTAL_URL ? PORTAL : null);   // the ready-made HTML does not know a local portal
  const [presence, setPresence] = useState<Presence | null>(null), [session, setSession] = useState<Session | null>(null);
  const loadSession = useCallback(async () => {
    const r = await call("/api/auth/get-session").catch(() => null), u = r?.status === 200 ? r.data?.user : null;
    const s = u?.role === "customer" ? { phone: u.phoneNumber, name: u.name && u.name !== u.phoneNumber ? u.name : "" } : null;   // the server's temporary name is the number itself
    setSession(s);
    return s;
  }, []);
  const signOut = useCallback(async () => { const r = await call("/api/auth/sign-out", {}).catch(() => null); if (r?.status === 200) setSession(null); }, []);   // else still signed in: keep showing it
  useEffect(() => {
    const look = () => { if (!document.hidden) void call("/api/presence").then((r) => { const p = r.status === 200 ? r.data as Presence : null; setPresence(p); if (p) setVisitFee(p.visitFeeCredits || 0); }, () => setPresence(null)); };
    setPortal(PORTAL); void loadSession(); look();
    const timer = setInterval(look, 30_000);
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", look); };
  }, [loadSession]);
  const live = useMemo(() => ({ presence, visitFee, portal, session, setSession, loadSession, signOut }), [presence, visitFee, portal, session, loadSession, signOut]);
  return <Ctx.Provider value={live}>{children}</Ctx.Provider>;
}

/** Addresses in the portal, in the shown language; null when there is no portal. */
export function usePortal() {
  const { portal } = useLive(), { lang } = useSite();
  return portal === null ? null : (path: string) => `${portal}${path}${path.includes("?") ? "&" : "?"}lang=${lang}`;
}

/** The office at this minute; null in the ready-made HTML, which does not know the time. */
export function useOffice() {
  const [now, setNow] = useState<ReturnType<typeof office> | null>(null);
  useEffect(() => { const look = () => setNow(office()); look(); const id = setInterval(look, 60_000); return () => clearInterval(id); }, []);
  return now;
}
