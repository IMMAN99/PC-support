import { createHash } from "node:crypto";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { api } from "../api";
import { solveHumanCheck, solvePuzzle } from "../humanCheck";
import { SessionProvider } from "../session";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const puzzle = (n = 17) => { const salt = `expires=9999999999&s${Math.random()}`; return { algorithm: "SHA-256", challenge: sha(salt + n), salt, maxNumber: 50, signature: "sig" }; };

type Call = { url: string; method: string; hc: string | null };
let calls: Call[];
let answers: Record<string, Array<[number, unknown?]>>;   // per "METHOD url": responses in order

beforeEach(() => {
  calls = []; answers = {};
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url: String(url), method, hc: (init?.headers as Record<string, string> | undefined)?.["x-human-check"] ?? null });
    const [status, out] = String(url) === "/api/human-check" ? [200, puzzle()]
      : String(url) === "/api/me" ? [401, { message: "Unauthorized" }]
      : answers[`${method} ${url}`]?.shift() ?? [200, {}];
    return new Response(JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
afterEach(() => { vi.unstubAllGlobals(); });

const decode = (h: string) => JSON.parse(atob(h));

describe("human check helper", () => {
  it("solves on the main thread when Worker is missing", async () => {
    expect(typeof Worker).toBe("undefined");
    const h = decode(await solveHumanCheck());
    expect(sha(h.salt + h.number)).toBe(h.challenge);
    expect(h.signature).toBe("sig");
  });
  it("uses a Worker when there is one", async () => {
    const p = puzzle(5);
    vi.stubGlobal("Worker", class {
      onmessage: ((e: { data: number }) => void) | null = null;
      onerror = null; terminate() {}
      postMessage(q: typeof p) { solvePuzzle(q).then((n) => this.onmessage?.({ data: n })); }
    });
    const h = decode(await solveHumanCheck());
    expect(sha(h.salt + h.number)).toBe(h.challenge);
  });
  it("falls back to the main thread when the Worker fails", async () => {
    vi.stubGlobal("Worker", class { onerror: (() => void) | null = null; terminate() {} postMessage() { queueMicrotask(() => this.onerror?.()); } });
    const h = decode(await solveHumanCheck());
    expect(sha(h.salt + h.number)).toBe(h.challenge);
  });
});

describe("api humanCheck option", () => {
  it("adds the x-human-check header", async () => {
    await api("/api/x", { method: "POST", json: { a: 1 }, humanCheck: true });
    const c = calls.find((x) => x.url === "/api/x")!;
    expect(c.hc).toBeTruthy();
    expect(Number.isInteger(decode(c.hc!).number)).toBe(true);
  });
  it("sends no header without the option", async () => {
    await api("/api/x", { method: "POST", json: {} });
    expect(calls.map((c) => c.url)).toEqual(["/api/x"]);
  });
  it("retries once with a new puzzle on HUMAN_CHECK_FAILED, then gives up", async () => {
    answers["POST /api/x"] = [[400, { message: "HUMAN_CHECK_FAILED" }], [200, { ok: 1 }]];
    await expect(api("/api/x", { method: "POST", humanCheck: true })).resolves.toEqual({ ok: 1 });
    expect(calls.filter((c) => c.url === "/api/human-check")).toHaveLength(2);
    answers["POST /api/y"] = [[400, { message: "HUMAN_CHECK_FAILED" }], [400, { message: "HUMAN_CHECK_FAILED" }]];
    await expect(api("/api/y", { method: "POST", humanCheck: true })).rejects.toMatchObject({ code: "HUMAN_CHECK_FAILED" });
    expect(calls.filter((c) => c.url === "/api/y")).toHaveLength(2);
  });
  it("retries with a header after HUMAN_CHECK_REQUIRED (staff sign-in)", async () => {
    answers["POST /api/auth/sign-in/email"] = [[400, { message: "HUMAN_CHECK_REQUIRED" }], [200, { ok: 1 }]];
    await api("/api/auth/sign-in/email", { method: "POST", json: { email: "a@b.c", password: "x" } });
    const s = calls.filter((c) => c.url === "/api/auth/sign-in/email");
    expect(s.map((c) => !!c.hc)).toEqual([false, true]);
  });
});

describe("status text", () => {
  it("shows «در حال بررسی…» while solving", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = globalThis.fetch;
    globalThis.fetch = vi.fn(async (u: string, i?: RequestInit) => { if (String(u) === "/api/human-check") await gate; return inner(u, i); }) as unknown as typeof fetch;
    render(<SessionProvider><MemoryRouter initialEntries={["/forgot"]}><App /></MemoryRouter></SessionProvider>);
    fireEvent.change(await screen.findByLabelText(/ایمیل/), { target: { value: "a@b.c" } });
    fireEvent.submit(document.querySelector("form")!);
    expect(await screen.findByText("در حال بررسی…")).toBeInTheDocument();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.queryByText("در حال بررسی…")).toBeNull());
  });
});
