import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { BrowserRouter } from "react-router";
import { App } from "../App";
import { leave, SessionProvider } from "../session";

const user = (role: string) => ({ id: role, email: "x@example.test", name: "سارا", role, isSenior: false, twoFactorEnabled: true, applicationStatus: "approved" });
let me: ReturnType<typeof user> | null, good: boolean, spent: unknown[], left: URL[], broken: boolean, hiccup: number;

beforeEach(() => {
  me = null; good = true; spent = []; left = []; broken = false; hiccup = 0; sessionStorage.clear(); localStorage.clear();
  vi.spyOn(leave, "to").mockImplementation((u) => { left.push(new URL(u, "http://portal.test")); });
  globalThis.fetch = vi.fn(async (u: string, init?: RequestInit) => {
    const url = String(u);
    if (url === "/api/auth/one-time-token/verify") {
      spent.push(JSON.parse(String(init!.body)));
      if (good) me = user("customer");
      return new Response("{}", { status: good ? 200 : 400 });
    }
    if (url === "/api/me" && hiccup > 0) { hiccup--; return new Response("{}", { status: 502 }); }
    if (url === "/api/me" && broken) return new Response("{}", { status: 429 });
    if (url === "/api/me") return new Response(JSON.stringify(me ?? {}), { status: me ? 200 : 401 });
    if (url === "/api/auth/sign-out") { me = null; return new Response("{}", { status: 200 }); }
    if (url === "/api/customer/credits") return new Response(JSON.stringify({ creditToman: 7000, confirmHours: 48, inProcess: [], available: 20, cashable: 0, held: 0, history: [], payments: [], cashouts: [] }), { status: 200 });
    if (url === "/api/customer/plan") return new Response(JSON.stringify({ active: null, paidAhead: [], plans: {} }), { status: 200 });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
});
afterEach(() => { vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });
const arrive = (at: string) => {
  window.history.replaceState(null, "", at);
  return render(<StrictMode><BrowserRouter><SessionProvider><App /></SessionProvider></BrowserRouter></StrictMode>);
};

const S = "11111111-2222-3333-4444-555555555555";
const address = () => window.location.pathname + window.location.search + window.location.hash;

describe("coming from the website: the portal asks for the sign-in with its own secret", () => {
  it("signed out here: asks once, with this page and a secret kept in the tab", async () => {
    arrive("/dashboard/my/credits?need=30#from-site");
    await waitFor(() => expect(left.length).toBe(1));
    expect(left[0].pathname).toBe("/api/portal-link/start");
    expect(left[0].searchParams.get("to")).toBe("/dashboard/my/credits?need=30");
    expect(left[0].searchParams.get("state")).toMatch(/^[\w-]{36}$/);
    expect(sessionStorage.getItem("pp-arriving")).toBe(left[0].searchParams.get("state"));
    expect(address()).toBe("/dashboard/my/credits?need=30");
  });
  it("another customer signed in here: asks too, so nobody buys credit for the last person", async () => {
    me = user("customer");
    arrive("/dashboard/my/credits#from-site");
    await waitFor(() => expect(left.length).toBe(1));
  });
  it.each(["technician", "admin"])("a %s signed in here keeps the sign-in", async (role) => {
    me = user(role);
    arrive("/dashboard/my/credits#from-site");
    await waitFor(() => expect(document.querySelector(".pv-side")).not.toBeNull());   // their own credits, with the sign-in they have
    expect(window.location.pathname).toBe("/dashboard/my/credits");
    expect(left).toEqual([]);
  });
  it("the server doesn't answer clearly: nothing is tried, the normal sign-in shows", async () => {
    broken = true;
    arrive("/dashboard/my/credits#from-site");
    await waitFor(() => expect(window.location.pathname).toBe("/login"));
    expect(left).toEqual([]);
  });
});

describe("the ticket", () => {
  it("with this tab's secret signs in without a code, once, and leaves the address", async () => {
    sessionStorage.setItem("pp-arriving", S);
    arrive(`/dashboard/my/credits?need=30#signin=Abc_12-3.${S}`);
    await waitFor(() => expect(spent).toEqual([{ token: "Abc_12-3" }]));
    await waitFor(() => expect(screen.queryByText("در حال بارگذاری…")).toBeNull());
    expect(address()).toBe("/dashboard/my/credits?need=30");
    expect(sessionStorage.getItem("pp-arriving")).toBeNull();
  });
  it.each([["no secret in this tab", null], ["another secret", "99999999-2222-3333-4444-555555555555"]])("prepared by somebody else (%s): thrown away", async (_n, mine) => {
    if (mine) sessionStorage.setItem("pp-arriving", mine);
    arrive(`/dashboard/my/credits#signin=abc.${S}`);
    await waitFor(() => expect(window.location.pathname).toBe("/login"));
    expect(spent).toEqual([]);
    expect(address()).not.toContain("abc");
  });
  it("without any secret in it: thrown away", async () => {
    arrive("/dashboard/my/credits#signin=abc");
    await waitFor(() => expect(window.location.pathname).toBe("/login"));
    expect(spent).toEqual([]);
  });
  it("an old one: the normal sign-in, and then the same page", async () => {
    good = false; sessionStorage.setItem("pp-arriving", S);
    arrive(`/dashboard/my/credits?need=30#signin=old.${S}`);
    await waitFor(() => expect(address()).toBe("/login?next=%2Fdashboard%2Fmy%2Fcredits%3Fneed%3D30"));
    expect(spent.length).toBe(1);
  });
});

describe("the link didn't work and a customer is signed in here: whose account is it?", () => {
  const asks = () => screen.findByRole("heading", { name: "با این حساب ادامه می‌دهی؟" });
  const credits = () => document.querySelector(".pv-side");
  it.each([["nobody signed in on the website, or too many calls", "none", 0], ["an old ticket", `old.${S}`, 1], ["a ticket of another tab", "old.99999999-2222-3333-4444-555555555555", 0]])("%s: asks before any page opens", async (_n, back, tries) => {
    me = user("customer"); good = false; sessionStorage.setItem("pp-arriving", S);
    arrive(`/dashboard/my/credits?need=30#signin=${back}`);
    await asks();
    expect(screen.getByText(/سارا/)).toBeTruthy();
    expect(credits()).toBeNull();
    expect(spent.length).toBe(tries);
    expect(address()).toBe("/dashboard/my/credits?need=30");
  });
  it("the first answer about who is signed in fails: asks too, the next one opens no page by itself", async () => {
    me = user("customer"); hiccup = 1;
    arrive("/dashboard/my/credits#from-site");
    await asks();
    expect(credits()).toBeNull();
  });
  it("continue: the page asked for", async () => {
    me = user("customer");
    arrive("/dashboard/my/credits?need=30#signin=none");
    await asks();
    fireEvent.click(screen.getByRole("button", { name: "بله، ادامه می‌دهم" }));
    await waitFor(() => expect(credits()).not.toBeNull());
    expect(address()).toBe("/dashboard/my/credits?need=30");
  });
  it("another account: signs out, and the sign-in leads back to the page", async () => {
    me = user("customer");
    arrive("/dashboard/my/credits?need=30#signin=none");
    await asks();
    fireEvent.click(screen.getByRole("button", { name: "ورود با حساب دیگر" }));
    await waitFor(() => expect(address()).toBe("/login?next=%2Fdashboard%2Fmy%2Fcredits%3Fneed%3D30"));
    expect(me).toBeNull();
  });
  it("nobody signed in here: no question, the normal sign-in", async () => {
    arrive("/dashboard/my/credits#signin=none");
    await waitFor(() => expect(window.location.pathname).toBe("/login"));
  });
  it("a ticket that worked: no question", async () => {
    sessionStorage.setItem("pp-arriving", S);
    arrive(`/dashboard/my/credits#signin=Abc.${S}`);
    await waitFor(() => expect(credits()).not.toBeNull());
    expect(screen.queryByText("با این حساب ادامه می‌دهی؟")).toBeNull();
  });
});

describe("another tab signs in as somebody else", () => {
  const other = (id: string | null) => act(() => { if (id) localStorage.setItem("pp-who", id); window.dispatchEvent(new StorageEvent("storage", { key: "pp-who", newValue: id })); });
  it("this tab loads again; the same person or a sign-out changes nothing", async () => {
    me = user("customer");
    arrive("/dashboard/my/credits");
    await waitFor(() => expect(localStorage.getItem("pp-who")).toBe("customer"));
    other("customer"); other(null);
    expect(left).toEqual([]);
    other("somebody-else");
    expect(left.map((u) => u.pathname)).toEqual(["/"]);
  });
  it("the browser's Back shows an old page of the person before: it loads again", async () => {
    me = user("customer");
    arrive("/dashboard/my/credits");
    await waitFor(() => expect(localStorage.getItem("pp-who")).toBe("customer"));
    localStorage.setItem("pp-who", "somebody-else");
    act(() => { window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })); });
    expect(left.length).toBe(1);
  });
});
