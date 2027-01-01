import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";

export interface Me {
  id: string; email: string; name: string; role: string; isSenior: boolean; twoFactorEnabled: boolean; numberNeeded?: boolean; isOwner?: boolean;
  /** A proof is still missing: only the login page opens. setup: a worker with no second way yet. */
  more?: boolean; setup?: boolean;
  /** «ورود و امنیت»: a customer may have no password; the SMS second step a customer switched on; the email is their own and confirmed. */
  hasPassword?: boolean; smsStep?: boolean; emailConfirmed?: boolean;
  /** A customer who worked in the office before and whose work money is still open. */
  workWallet?: boolean;
  /** No name given yet: the number stands in for it. */
  nameNeeded?: boolean;
  username: string | null; displayUsername: string | null; phoneNumber: string | null;
  /** Of a technician, or of a customer who applied; null for everyone else. */
  applicationStatus: string | null;
  /** An owner is inside this account until then (components/Inside.tsx); the rest of `me` is the person whose account it is. */
  inside?: { until: string } | null;
}
interface SessionState { me: Me | null; loading: boolean;
  /** Somebody came from the website and its sign-in didn't get through: is it the person who is signed in here (components/AskAccount.tsx)? sure: yes. */
  unsure: boolean; sure: () => void;
  refresh: () => Promise<Me | null>; signOut: () => Promise<void> }

/** Search text stays per tab only while signed in (spec Part S §9). */
export function clearSearchKeys() {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i);
      if (k?.startsWith("pp-search:")) sessionStorage.removeItem(k);
    }
  } catch { /* storage unavailable: nothing stored */ }
}

/** Website → portal without a second SMS code (backend: portal-link.controller.ts). The website's links end in #from-site: this tab keeps a secret and
 *  asks the website's address who is signed in there; the answer comes back as #signin=<ticket>.<secret>. A ticket without this tab's own secret is
 *  thrown away: somebody else prepared that link, and it would open their account. Whatever fails, the normal sign-in follows, or the question
 *  whose account it is when a customer is signed in here; kept in the tab, so loading the page again is no answer. */
const ARRIVING = "pp-arriving", UNSURE = "pp-unsure";
const isUnsure = () => { try { return !!sessionStorage.getItem(UNSURE); } catch { return false; } };
const markUnsure = (on: boolean) => { try { if (on) sessionStorage.setItem(UNSURE, "1"); else sessionStorage.removeItem(UNSURE); } catch { /* storage unavailable: asked once */ } };
export const leave = { to: (url: string) => window.location.replace(url) };   // an object, so the tests can watch it

/** Whose account an owner is inside, for every tab of this browser (also after its session is over). */
const INSIDE = "pp-inside";
export const insideOf = () => { try { return localStorage.getItem(INSIDE); } catch { return null; } };
export function markInside(id: string | null) {
  try { if (id) localStorage.setItem(INSIDE, id); else localStorage.removeItem(INSIDE); } catch { /* storage unavailable: this tab still has the bar */ }
}
/** Who is signed in, for every tab of this browser: a tab still open as somebody else loads again. */
const WHO = "pp-who";
const whoIs = () => { try { return localStorage.getItem(WHO); } catch { return null; } };
const markWho = (id: string) => { try { localStorage.setItem(WHO, id); } catch { /* storage unavailable: other tabs notice at their next call */ } };
let going: Promise<void> | null = null;   // shared: a press, the clock and a refused call may come together
/** Back to the owner's own account, with a full load so nothing of the other person stays. */
export const goBack = (): Promise<void> => going ??= (async () => {
  const { back } = await api<{ back: boolean }>("/api/auth/inside/leave", { method: "POST", json: {} }).catch((e: unknown) => {
    if (e instanceof ApiError && e.code === "NOT_INSIDE") return { back: true };   // another tab was first
    throw e;
  });
  markInside(null);   // before the load: it can't come here again
  clearSearchKeys();
  leave.to(back ? "/" : "/login?over=1");
})().finally(() => { going = null; });

/** True: somebody came from the website, and its sign-in didn't get through. */
let arriving: Promise<boolean> | null = null;   // shared: React runs the first effect twice in development
function arrive(): Promise<boolean> | null {
  const [, ticket, secret] = /^#signin=([\w-]+)\.([\w-]+)$/.exec(window.location.hash) ?? [];
  const fromSite = window.location.hash === "#from-site", none = window.location.hash === "#signin=none";
  if (!ticket && !fromSite && !none) return arriving;
  const here = window.location.pathname + window.location.search;
  window.history.replaceState(window.history.state, "", here);
  if (insideOf()) return null;   // inside another account the website's sign-in changes nothing
  return arriving = (async () => {
    try {
      if (none) { sessionStorage.removeItem(ARRIVING); return true; }
      if (ticket) {
        const mine = sessionStorage.getItem(ARRIVING);
        sessionStorage.removeItem(ARRIVING);
        if (mine !== secret) return true;
        await api("/api/auth/one-time-token/verify", { method: "POST", json: { token: ticket } });
        return false;
      }
      const role = await api<Me>("/api/me").then((m) => (m.inside ? "inside" : m.role), (e: unknown) => (e instanceof ApiError && e.status === 401 ? "customer" : null));
      if (role === null) return true;   // no clear answer: nothing is tried, and nobody goes on silently
      if (role !== "customer") return false;   // staff keep their own sign-in
      const state = crypto.randomUUID();
      sessionStorage.setItem(ARRIVING, state);
      leave.to(`/api/portal-link/start?${new URLSearchParams({ to: here, state })}`);
      return await new Promise<boolean>(() => {});   // the page is leaving
    } catch { return true; /* storage off, or an old or used ticket */ }
  })().finally(() => { arriving = null; });
}

const Ctx = createContext<SessionState>({ me: null, loading: true, unsure: false, sure: () => {}, refresh: async () => null, signOut: async () => {} });

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [unsure, setUnsure] = useState(isUnsure);
  const ask = useCallback((on: boolean) => { markUnsure(on); setUnsure(on); }, []);
  const sure = useCallback(() => ask(false), [ask]);
  const refresh = useCallback(async () => {
    let away = false;   // the page is leaving: no sign-in page in between
    try {
      const m = await api<Me>("/api/me");
      setMe(m);
      markInside(m.inside ? m.id : null);
      markWho(m.id);
      return m;
    } catch (e) {
      const over = e instanceof ApiError && e.status === 401;
      if (over && insideOf() && await goBack().then(() => true, () => false)) { away = true; return null; }
      if (!over) console.error(e);
      if (!over && insideOf()) return null;   // no clear answer: the page and the way back stay (InsideBar)
      setMe(null);
      if (over) sure();   // nobody is signed in here: nothing to ask
      clearSearchKeys(); // no session: no search text left behind (a 401 mid-search ends here)
      return null;
    } finally {
      if (!away) setLoading(false);
    }
  }, [sure]);
  const signOut = useCallback(async () => {
    if (me?.inside) return goBack().catch(() => {});
    clearSearchKeys();
    // Leave the online count at once instead of waiting for the 2-minute timeout (customers have no presence: 403, so they skip it).
    if (me?.role !== "customer") await api("/api/presence/heartbeat", { method: "POST", json: { available: false } }).catch(() => {});
    await api("/api/auth/sign-out", { method: "POST", json: {} }).catch(() => {});
    setMe(null);
    sure();
  }, [me?.role, me?.inside, sure]);
  // Another tab went into an account or came back, or signed in as somebody else, or the browser's Back shows an old page: this tab must not go on as somebody else.
  const own = me?.inside ? me.id : null, id = me?.id;
  useEffect(() => {
    const look = () => { if (insideOf() !== own || (id && whoIs() && whoIs() !== id)) { clearSearchKeys(); leave.to("/"); } };
    const onStorage = (e: StorageEvent) => { if (e.key === INSIDE || e.key === WHO) look(); };
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) look(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", onShow);
    return () => { window.removeEventListener("storage", onStorage); window.removeEventListener("pageshow", onShow); };
  }, [own, id]);
  useEffect(() => { const first = arrive(); void (first ? first.then((failed) => { ask(failed); return refresh(); }) : refresh()); }, [refresh, ask]);
  const staff = me?.role === "admin" && !me.more ? me.id : null;
  const [perms, setPerms] = useState<Access | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setPerms(null);
    setFailed(false);
    if (!staff) return;
    let live = true;
    api<Partial<Access>>("/api/me/permissions").then((p) => {
      if (live && Array.isArray(p?.jobs) && Array.isArray(p?.actions)) setPerms({ admin: p.admin === true, jobs: p.jobs, actions: p.actions });
      else if (live) setFailed(true);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [staff, me?.numberNeeded]); // confirming the number opens the work
  return <Ctx.Provider value={{ me, loading, unsure, sure, refresh, signOut }}>
    <PermCtx.Provider value={{ perms, failed }}>{children}</PermCtx.Provider>
  </Ctx.Provider>;
}

export const useSession = () => useContext(Ctx);

/** GET /api/me/permissions: the admin level, the jobs given, and every action they open. */
interface Access { admin: boolean; jobs: string[]; actions: string[] }
const PermCtx = createContext<{ perms: Access | null | undefined; failed: boolean }>({ perms: undefined, failed: false }); // undefined: no provider, a page shown on its own (tests)
/**
 * What the policy engine lets this staff member do (GET /api/me/permissions), for hiding menu links and sections.
 * Until the answer arrives, or if it fails, nothing does: nobody sees a button that isn't theirs. The server refuses what is not allowed anyway.
 */
export function usePermissions(): { admin: boolean; jobs: string[]; can: (action: string) => boolean; loading: boolean; failed: boolean } {
  const { perms: p, failed } = useContext(PermCtx);
  return { admin: !!p?.admin, jobs: p?.jobs ?? [], can: (a) => (p === undefined ? true : !!p?.actions.includes(a)), loading: p === null && !failed, failed };
}

/** Where a signed-in person lands. Staff pass /dashboard/office/start, which sends each role to its own job's page. */
export function homeFor(me: Me): string {
  if (me.setup) return "/setup";
  if (me.role === "admin") return "/dashboard/office/start";
  if (me.role === "customer") return "/dashboard/my";
  return me.applicationStatus === "approved" ? "/dashboard/tech" : "/dashboard/apply";
}
