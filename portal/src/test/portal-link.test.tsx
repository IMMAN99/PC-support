import { render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { BrowserRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const user = (role: string) => ({ id: role, email: "x@example.test", name: "سارا", role, isSenior: false, twoFactorEnabled: true, applicationStatus: "approved" });
let me: ReturnType<typeof user> | null, good: boolean, spent: unknown[];

beforeEach(() => {
  me = null; good = true; spent = [];
  globalThis.fetch = vi.fn(async (u: string, init?: RequestInit) => {
    const url = String(u);
    if (url === "/api/auth/one-time-token/verify") {
      spent.push(JSON.parse(String(init!.body)));
      if (good) me = user("customer");
      return new Response("{}", { status: good ? 200 : 400 });
    }
    if (url === "/api/me") return new Response(JSON.stringify(me ?? {}), { status: me ? 200 : 401 });
    if (url === "/api/customer/credits") return new Response(JSON.stringify({ available: 20, cashable: 0, held: 0, history: [], payments: [], cashouts: [] }), { status: 200 });
    if (url === "/api/customer/plan") return new Response(JSON.stringify({ active: null, paidAhead: [], plans: {} }), { status: 200 });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
});
afterEach(() => window.history.replaceState(null, "", "/"));
const arrive = (at: string) => {
  window.history.replaceState(null, "", at);
  return render(<StrictMode><BrowserRouter><SessionProvider><App /></SessionProvider></BrowserRouter></StrictMode>);
};

describe("arriving from the website with a one-time ticket", () => {
  it("signs in without a code, once, and takes the ticket out of the address", async () => {
    arrive("/customer/credits?need=30#signin=Abc_12-3");
    await waitFor(() => expect(spent).toEqual([{ token: "Abc_12-3" }]));
    await waitFor(() => expect(window.location.pathname + window.location.search + window.location.hash).toBe("/customer/credits?need=30"));
    await waitFor(() => expect(screen.queryByText("در حال بارگذاری…")).toBeNull());
    expect(window.location.pathname).toBe("/customer/credits");
  });
  it("an old ticket: the normal sign-in, and then the same page", async () => {
    good = false;
    arrive("/customer/credits?need=30#signin=old");
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe("/customer/signin?next=%2Fcustomer%2Fcredits%3Fneed%3D30"));
    expect(window.location.hash).toBe("");
  });
  it("never replaces a staff sign-in", async () => {
    me = user("technician");
    arrive("/customer/credits#signin=abc");
    await waitFor(() => expect(window.location.pathname).not.toBe("/customer/credits"));
    expect(spent).toEqual([]);
    expect(window.location.hash).toBe("");
  });
  it("no ticket: nothing is asked", async () => {
    arrive("/customer/credits#other");
    await waitFor(() => expect(window.location.pathname).toBe("/customer/signin"));
    expect(spent).toEqual([]);
  });
});
