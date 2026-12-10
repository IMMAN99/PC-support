/// <reference types="node" />
// Part S task 7: portal search core (spec §3, §6, §8a, §9, §11, §12, §12a, §14).
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { checkQuery, searchKey, searchWords } from "../search/normalize";
import { highlightRanges } from "../search/highlightRanges";
import { Highlight } from "../search/Highlight";
import { SearchBox } from "../search/SearchBox";
import { useServerSearch } from "../search/useServerSearch";
import { useLocalFilter } from "../search/useLocalFilter";
import { SessionProvider, useSession } from "../session";
import { errorText } from "../fa";

interface Fixture { name: string; input: string; key: string; words: string[] }
const FIXTURE: Fixture[] = JSON.parse(readFileSync(join(__dirname, "../../../tools/fixtures/search-normalisation.json"), "utf8"));

const ZWNJ = "\u200C";
const N = "\u0085";
const GENERIC = errorText("SOMETHING_NEW", 400);

describe("normalisation parity with the backend (shared fixture)", () => {
  it("reads the whole fixture", () => expect(FIXTURE.length).toBeGreaterThanOrEqual(82));
  it.each(FIXTURE.map((f) => [f.name, f] as const))("%s", (_name, f) => {
    expect(searchKey(f.input)).toBe(f.key);
    expect(searchWords(f.input)).toEqual(f.words);
  });
});

describe("checkQuery (§6 pipeline, §14 limits)", () => {
  it("trims the 25 whitespace characters, never .trim()", () => {
    expect(checkQuery(N + "سارا" + N)).toEqual({ words: ["سارا"] });
    for (const w of ["\u00A0", "\u3000", "\u2028", "\t"]) expect(checkQuery(w + "سارا" + w)).toEqual({ words: ["سارا"] });
  });
  it("counts code points after trimming; 100 accepted, 101 refused", () => {
    expect(checkQuery(N + "a".repeat(100) + N)).toEqual({ words: ["a".repeat(100)] });
    expect(checkQuery(N + "a".repeat(101) + N)).toEqual({ error: "QUERY_TOO_LONG" });
    expect(checkQuery("ب".repeat(99) + ZWNJ + ZWNJ)).toEqual({ error: "QUERY_TOO_LONG" });
    expect(checkQuery("ب".repeat(98) + ZWNJ + ZWNJ)).toEqual({ words: ["ب".repeat(98)] });
    expect(checkQuery("\u{1F600}".repeat(100))).toEqual({ words: ["\u{1F600}".repeat(100)] });
    expect(checkQuery("\u{1F600}".repeat(101))).toEqual({ error: "QUERY_TOO_LONG" });
  });
  it("5 words accepted, 6 refused; a leading U+200B is removed by searchKey", () => {
    expect(checkQuery("\u200Bsara")).toEqual({ words: ["sara"] });
    expect(checkQuery("aa" + N + "bb\u3000cc\tdd" + N + "\u3000ee")).toEqual({ words: ["aa", "bb", "cc", "dd", "ee"] });
    expect(checkQuery("aa" + N + "bb\u3000cc\tdd" + N + "ee ff")).toEqual({ error: "TOO_MANY_WORDS" });
  });
  it("zero words is EMPTY, never one empty word", () => {
    expect(searchWords("\u200B")).toEqual([]);
    expect(checkQuery("\u200B")).toEqual({ error: "EMPTY" });
    expect(searchWords(N + "\u200B\u3000" + ZWNJ + "\t\uFEFF\u00A0")).toEqual([]);
    expect(checkQuery(N + "\u200B\u3000" + ZWNJ + "\t\uFEFF\u00A0")).toEqual({ error: "EMPTY" });
    expect(checkQuery("")).toEqual({ error: "EMPTY" });
  });
  it("1 character refused, 2 accepted, digits-only needs 4", () => {
    expect(checkQuery("س")).toEqual({ error: "TOO_SHORT" });
    expect(checkQuery("ab")).toEqual({ words: ["ab"] });
    expect(checkQuery("۰۹۱")).toEqual({ error: "TOO_SHORT" });
    expect(checkQuery("۰۹۱۲")).toEqual({ words: ["0912"] });
  });
});

describe("search error codes have Persian text", () => {
  it.each(["QUERY_TOO_LONG", "TOO_MANY_WORDS", "EMPTY_QUERY", "TOO_SHORT", "BAD_QUERY", "BAD_CURSOR", "CURSOR_MISMATCH",
    "BAD_LIMIT", "BAD_PERSON", "BAD_DATE", "BAD_ACTION"])("%s is not the generic fallback", (code) => {
    expect(errorText(code, 400)).not.toBe(GENERIC);
  });
  it("limit texts are the box copy", () => {
    expect(errorText("QUERY_TOO_LONG")).toBe("حداکثر ۱۰۰ نویسه");
    expect(errorText("TOO_MANY_WORDS")).toBe("حداکثر ۵ کلمه");
  });
});

const marked = (text: string, words: string[]) => highlightRanges(text, words).map(([s, e]) => text.slice(s, e));

describe("highlightRanges (§12a)", () => {
  it("Arabic letters in the data match Persian query letters and back", () => {
    expect(highlightRanges("علي رضايي", ["علی"])).toEqual([[0, 3]]);
    expect(highlightRanges("كريمي", ["کریمی"])).toEqual([[0, 5]]);
  });
  it("ZWNJ inside the word is covered by one mark", () => {
    expect(highlightRanges("مهر" + ZWNJ + "نوش", ["مهرنوش"])).toEqual([[0, 7]]);
  });
  it("diacritics and tatweel belong to their letter", () => {
    expect(highlightRanges("س\u064Eارا", ["سارا"])).toEqual([[0, 5]]);
    expect(highlightRanges("کری\u0640\u0640\u0640می", ["کریمی"])).toEqual([[0, 8]]);
  });
  it("trailing diacritics are included, punctuation and spaces are not", () => {
    expect(marked("کریمی\u064B", ["کریمی"])).toEqual(["کریمی\u064B"]);
    expect(marked("کریمی\u0652.", ["کریمی"])).toEqual(["کریمی\u0652"]);
    expect(marked("علی\u0651 سارا", ["علی"])).toEqual(["علی\u0651"]);
  });
  it("zero-width characters after a match only when a word character follows", () => {
    expect(highlightRanges("سارا" + ZWNJ + "،", ["سارا"])).toEqual([[0, 4]]);
    expect(highlightRanges("سارا" + ZWNJ + " کریمی", ["سارا"])).toEqual([[0, 4]]);
    expect(highlightRanges("سارا" + ZWNJ, ["سارا"])).toEqual([[0, 4]]);
    expect(highlightRanges("مهر" + ZWNJ + "نوش", ["مهر"])).toEqual([[0, 4]]);
    expect(highlightRanges("سارا\u200B!", ["سارا"])).toEqual([[0, 4]]);
  });
  it("Persian, Arabic and Latin digits match each other", () => {
    expect(highlightRanges("۰۹۱۲۳۴۵۶۷۸۹", ["0912"])).toEqual([[0, 4]]);
    expect(highlightRanges("٠٩١٢٣٤٥٦٧٨٩", ["0912"])).toEqual([[0, 4]]);
    expect(highlightRanges("09123456789", ["۰۹۱۲"])).toEqual([[0, 4]]);
  });
  it("ASCII case, several words, merging, repeats, no match", () => {
    expect(marked("Sara Karimi", ["sara"])).toEqual(["Sara"]);
    expect(marked("Sara Karimi", ["KARIMI"])).toEqual(["Karimi"]);
    expect(highlightRanges("سارا کریمی", ["سارا", "کریمی"])).toEqual([[0, 4], [5, 10]]);
    expect(highlightRanges("abcdef", ["abc", "cde"])).toEqual([[0, 5]]);
    expect(highlightRanges("abcdef", ["abc", "def"])).toEqual([[0, 6]]);
    expect(highlightRanges("سارا و سارا", ["سارا"])).toEqual([[0, 4], [7, 11]]);
    expect(highlightRanges("سارا", ["کریمی"])).toEqual([]);
  });
  it("raw words are normalised inside: raw and pre-normalised words give the same ranges", () => {
    const text = "علي كريمي ۰۹۱۲ Sara";
    expect(highlightRanges(text, ["علي", "KARIMI", "٠٩١٢", " Sara" + N])).toEqual(highlightRanges(text, ["علی", "karimi", "0912", "sara"]));
    expect(highlightRanges(text, ["كريمي"])).toEqual(highlightRanges(text, [searchKey("كريمي")]));
    expect(highlightRanges(text, ["\u200B", ""])).toEqual([]);
  });
  it("offsets are UTF-16 units and never split a surrogate pair", () => {
    const a = "\u{1F600} سارا";
    expect(highlightRanges(a, ["سارا"])).toEqual([[3, 7]]);
    expect(a.slice(3, 7)).toBe("سارا");
    const b = "\u{1D4E2} علی \u{1F600} کریمی";
    expect(marked(b, ["علی", "کریمی"])).toEqual(["علی", "کریمی"]);
    expect(highlightRanges("a\u{1F600}b", ["a\u{1F600}b"])).toEqual([[0, 4]]);
    // A word ending in a lone high surrogate, or starting with a lone low one, still marks the whole emoji.
    expect(highlightRanges("x\u{1F600}y", ["x\uD83D"])).toEqual([[0, 3]]);
    expect(highlightRanges("x\u{1F600}y", ["\uDE00y"])).toEqual([[1, 4]]);
  });
});

describe("<Highlight>", () => {
  it("marks with text nodes; markup in data stays text", () => {
    const text = "<b>سارا</b> & co";
    const { container } = render(<Highlight text={text} words={["سارا"]} />);
    expect([...container.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["سارا"]);
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toBe(text);
  });
  it("mixed RTL/LTR text keeps its order", () => {
    const text = "PC-1405-912 سارا";
    const { container } = render(<Highlight text={text} words={["1405", "سارا"]} />);
    expect([...container.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["1405", "سارا"]);
    expect(container.textContent).toBe(text);
  });
  it("no words, no mark", () => {
    const { container } = render(<Highlight text="سارا" words={[]} />);
    expect(container.querySelector("mark")).toBeNull();
    expect(container.textContent).toBe("سارا");
  });
});

describe("useLocalFilter (§11)", () => {
  const rows = Array.from({ length: 27 }, (_, i) => ({ id: String(i), name: i < 3 ? `علی ${i}` : `سارا ${i}` }));
  const text = (r: { name: string }) => r.name;
  it("filters the full list with the server's normalisation and shows «۳ از ۲۷»", () => {
    const { result } = renderHook(() => useLocalFilter(rows, text, "علي"));
    expect(result.current.filtered.map((r) => r.id)).toEqual(["0", "1", "2"]);
    expect(result.current.countLine).toBe("۳ از ۲۷");
  });
  it("no filter for an empty, too short or too long query", () => {
    for (const q of ["", "\u200B", "س", "a".repeat(101)]) {
      const { result } = renderHook(() => useLocalFilter(rows, text, q));
      expect(result.current.filtered).toHaveLength(27);
    }
  });
  it("rows not loaded yet → nothing", () => {
    const { result } = renderHook(() => useLocalFilter(null, text, "سارا"));
    expect(result.current.filtered).toEqual([]);
  });
  it("refuses a partial list (paging must move the filter to the server)", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderHook(() => useLocalFilter(rows, text, "سارا", true))).toThrow(/partial/);
    spy.mockRestore();
  });
});

// ---- server search hook ----

type Row = { id: string; name: string };
const EP = "/api/admin/requests/search";
type Body = Record<string, unknown>;
let calls: Body[];
const ok = (items: Row[], extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ items, nextCursor: null, total: items.length, mode: "exact", ...extra }), { status: 200 });
const fail = (status: number, code: string) => new Response(JSON.stringify({ message: code }), { status });

function mockFetch(handler: (body: Body) => Response | Promise<Response>) {
  calls = [];
  globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Body;
    calls.push(body);
    return handler(body);
  }) as unknown as typeof fetch;
}
function deferred() {
  let resolve!: (r: Response) => void;
  const promise = new Promise<Response>((r) => { resolve = r; });
  return { promise, resolve };
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function Harness({ filters = {} }: { filters?: Record<string, string> }) {
  const s = useServerSearch<Row>(EP, filters, "k");
  return (
    <>
      <SearchBox value={s.query} onChange={s.setQuery} onClear={s.clear} state={s.state} limitError={s.limitError}
        total={s.total} mode={s.mode} onRetry={s.retry} errorMessage={s.errorMessage} />
      <ul>{s.items.map((r) => <li key={r.id}>{r.name}</li>)}</ul>
      {s.hasMore && <button type="button" onClick={s.loadMore}>بیشتر</button>}
    </>
  );
}

describe("useServerSearch", () => {
  beforeEach(() => sessionStorage.clear());

  it("loads the list without q, then searches 300 ms after typing stops (one request)", async () => {
    mockFetch((b) => ok(b.q ? [{ id: "s", name: "سارا" }] : [{ id: "l", name: "همه" }]));
    const { result } = renderHook(() => useServerSearch<Row>(EP, { status: "new", type: "" }, "k"));
    await waitFor(() => expect(result.current.state).toBe("idle"));
    expect(calls).toEqual([{ status: "new", limit: 50 }]);
    act(() => result.current.setQuery("سا"));
    act(() => result.current.setQuery("سار"));
    act(() => result.current.setQuery("سارا"));
    await pause(150);
    expect(calls).toHaveLength(1);
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(calls).toEqual([{ status: "new", limit: 50 }, { status: "new", q: "سارا", limit: 50 }]);
    expect(result.current.items).toEqual([{ id: "s", name: "سارا" }]);
    expect(result.current.words).toEqual(["سارا"]);
  });

  it("Esc clears the box at once and returns to the list", async () => {
    mockFetch((b) => ok(b.q ? [{ id: "s", name: "سارا" }] : [{ id: "l", name: "همه" }]));
    render(<Harness />);
    const box = screen.getByRole("searchbox", { name: "جستجو" });
    fireEvent.change(box, { target: { value: "سارا" } });
    expect(await screen.findByText("سارا")).toBeInTheDocument();
    expect(sessionStorage.getItem("pp-search:k")).toBe("سارا");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).toHaveValue("");
    expect(sessionStorage.getItem("pp-search:k")).toBeNull();
    expect(await screen.findByText("همه")).toBeInTheDocument();
    expect(calls.at(-1)).toEqual({ limit: 50 });
  });

  it("«پاک کردن» clears the box", async () => {
    mockFetch(() => ok([]));
    render(<Harness />);
    const box = screen.getByRole("searchbox", { name: "جستجو" });
    fireEvent.change(box, { target: { value: "سارا" } });
    fireEvent.click(screen.getByRole("button", { name: "پاک کردن" }));
    expect(box).toHaveValue("");
  });

  it("changing a filter keeps the query and restarts from page 1", async () => {
    mockFetch(() => ok([{ id: "1", name: "a" }], { nextCursor: "n1" }));
    const { result, rerender } = renderHook(({ f }) => useServerSearch<Row>(EP, f, "k"), { initialProps: { f: { status: "new" } } });
    act(() => result.current.setQuery("سارا"));
    await waitFor(() => expect(calls.at(-1)).toEqual({ status: "new", q: "سارا", limit: 50 }));
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    rerender({ f: { status: "resolved" } });
    await waitFor(() => expect(calls.at(-1)).toEqual({ status: "resolved", q: "سارا", limit: 50 }));
    expect(result.current.query).toBe("سارا");
  });

  it("keeps the query per tab in sessionStorage, never localStorage, and restores it", async () => {
    sessionStorage.setItem("pp-search:k", "سارا");
    mockFetch(() => ok([]));
    const { result } = renderHook(() => useServerSearch<Row>(EP, {}, "k"));
    expect(result.current.query).toBe("سارا");
    await waitFor(() => expect(calls[0]).toEqual({ q: "سارا", limit: 50 }));
    act(() => result.current.setQuery("کریمی"));
    expect(sessionStorage.getItem("pp-search:k")).toBe("کریمی");
    for (let i = 0; i < localStorage.length; i++) {
      expect(localStorage.key(i)).not.toMatch(/^pp-search:/);
      expect(localStorage.getItem(localStorage.key(i)!)).not.toContain("کریمی");
    }
  });

  it("sign-out removes every pp-search: key and nothing else", async () => {
    sessionStorage.setItem("pp-search:requests", "سارا");
    sessionStorage.setItem("pp-search:audit", "0912");
    sessionStorage.setItem("other", "keep");
    globalThis.fetch = vi.fn(async (url: string) =>
      String(url) === "/api/me" ? fail(401, "UNAUTHORIZED") : new Response("{}", { status: 200 })) as unknown as typeof fetch;
    function Out() { const { signOut } = useSession(); return <button type="button" onClick={() => void signOut()}>خروج</button>; }
    render(<SessionProvider><Out /></SessionProvider>);
    fireEvent.click(screen.getByRole("button", { name: "خروج" }));
    await waitFor(() => expect(sessionStorage.getItem("pp-search:requests")).toBeNull());
    expect(sessionStorage.getItem("pp-search:audit")).toBeNull();
    expect(sessionStorage.getItem("other")).toBe("keep");
  });

  it("only the latest request's answer is shown (Esc, then fast typing; Review Focus 4)", async () => {
    const pending: Record<string, ReturnType<typeof deferred>> = {};
    let first = true;
    mockFetch((b) => {
      if (first) { first = false; return ok([{ id: "l0", name: "اول" }]); }
      const d = deferred();
      pending[String(b.q ?? "")] = d;
      return d.promise;
    });
    const { result } = renderHook(() => useServerSearch<Row>(EP, {}, "k"));
    await waitFor(() => expect(result.current.state).toBe("idle"));
    act(() => result.current.setQuery("سارا"));
    await waitFor(() => expect(pending["سارا"]).toBeDefined());
    act(() => result.current.clear());
    await waitFor(() => expect(pending[""]).toBeDefined());
    act(() => result.current.setQuery("کریمی"));
    await waitFor(() => expect(pending["کریمی"]).toBeDefined());
    expect(result.current.state).toBe("loading");
    await act(async () => pending["کریمی"].resolve(ok([{ id: "k", name: "کریمی" }])));
    await waitFor(() => expect(result.current.state).toBe("ready"));
    await act(async () => {
      pending["سارا"].resolve(ok([{ id: "s", name: "سارا" }]));
      pending[""].resolve(ok([{ id: "l", name: "همه" }]));
      await pause(20);
    });
    expect(result.current.items).toEqual([{ id: "k", name: "کریمی" }]);
    expect(result.current.state).toBe("ready");
  });

  it("«بیشتر» appends the next page and drops ids already shown", async () => {
    mockFetch((b) => b.cursor === "n1"
      ? ok([{ id: "2", name: "b" }, { id: "3", name: "c" }], { total: null })
      : ok([{ id: "1", name: "a" }, { id: "2", name: "b" }], { nextCursor: "n1", total: 3, mode: "typo" }));
    const { result } = renderHook(() => useServerSearch<Row>(EP, { status: "new" }, "k"));
    act(() => result.current.setQuery("سارا"));
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.items.map((r) => r.id)).toEqual(["1", "2", "3"]));
    expect(calls.at(-1)).toEqual({ status: "new", q: "سارا", cursor: "n1", limit: 50 });
    expect(result.current.hasMore).toBe(false);
    expect(result.current.total).toBe(3);
    expect(result.current.mode).toBe("typo");
  });

  it.each(["BAD_CURSOR", "CURSOR_MISMATCH"])("%s on «بیشتر» silently reloads page 1 (Review Focus 2)", async (code) => {
    let page1 = 0;
    mockFetch((b) => {
      if (b.cursor) return fail(400, code);
      page1++;
      return ok([{ id: `p${page1}`, name: "a" }], { nextCursor: "old" });
    });
    const { result } = renderHook(() => useServerSearch<Row>(EP, {}, "k"));
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    act(() => result.current.loadMore());
    await waitFor(() => expect(page1).toBe(2));
    await waitFor(() => expect(result.current.items).toEqual([{ id: "p2", name: "a" }]));
    expect(result.current.state).toBe("idle");
    expect(calls.map((c) => c.cursor)).toEqual([undefined, "old", undefined]);
  });

  it("401 on a search or on «بیشتر» is the error state, never «چیزی پیدا نشد» (Review Focus 1)", async () => {
    let expired = false;
    mockFetch((b) => (expired ? fail(401, "UNAUTHORIZED") : ok([{ id: "1", name: "a" }], { nextCursor: b.cursor ? null : "n1" })));
    render(<Harness />);
    fireEvent.change(screen.getByRole("searchbox", { name: "جستجو" }), { target: { value: "سارا" } });
    await screen.findByRole("button", { name: "بیشتر" });
    expired = true;
    fireEvent.click(screen.getByRole("button", { name: "بیشتر" }));
    expect(await screen.findByText("جستجو انجام نشد؛ دوباره امتحان کن.")).toBeInTheDocument();
    expect(screen.queryByText("چیزی پیدا نشد")).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "جستجو" }), { target: { value: "کریمی" } });
    await waitFor(() => expect(calls.at(-1)).toEqual({ q: "کریمی", limit: 50 }));
    expect(await screen.findByText("جستجو انجام نشد؛ دوباره امتحان کن.")).toBeInTheDocument();
    expect(screen.queryByText("چیزی پیدا نشد")).toBeNull();
    expired = false;
    fireEvent.click(screen.getByRole("button", { name: "دوباره" }));
    await waitFor(() => expect(screen.queryByText("جستجو انجام نشد؛ دوباره امتحان کن.")).toBeNull());
    expect(screen.getByText("a")).toBeInTheDocument();
  });

  it("a 400 shows its own text and no «دوباره»; a 500 keeps the retry (M5)", async () => {
    let failing: Response | null = fail(400, "BAD_DATE");
    mockFetch(() => failing ?? ok([{ id: "1", name: "a" }]));
    render(<Harness />);
    expect(await screen.findByText("تاریخ درست نیست.")).toBeInTheDocument();
    expect(screen.queryByText("جستجو انجام نشد؛ دوباره امتحان کن.")).toBeNull();
    expect(screen.queryByRole("button", { name: "دوباره" })).toBeNull();
    failing = fail(500, "X");
    fireEvent.change(screen.getByRole("searchbox", { name: "جستجو" }), { target: { value: "سارا" } });
    expect(await screen.findByRole("button", { name: "دوباره" })).toBeInTheDocument();
    expect(screen.queryByText("تاریخ درست نیست.")).toBeNull();
  });

  it("errorStatus carries the ApiError status of a failure and is cleared by the next success (T8-a)", async () => {
    let status = 401;
    mockFetch(() => (status ? fail(status, "UNAUTHORIZED") : ok([{ id: "1", name: "a" }])));
    const { result } = renderHook(() => useServerSearch<Row>(EP, {}, "k"));
    await waitFor(() => expect(result.current.state).toBe("error"));
    expect(result.current.errorStatus).toBe(401);
    status = 0;
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.state).toBe("idle"));
    expect(result.current.errorStatus).toBeNull();
  });

  it("refresh() finding no session removes every pp-search: key and nothing else (T8-a)", async () => {
    sessionStorage.setItem("pp-search:requests", "سارا");
    sessionStorage.setItem("pp-search:audit-person", "u1");
    sessionStorage.setItem("other", "keep");
    globalThis.fetch = vi.fn(async () => fail(401, "UNAUTHORIZED")) as unknown as typeof fetch;
    // The provider's own mount-time refresh() is the one that finds no session.
    function Probe() { const { loading } = useSession(); return <p>{loading ? "…" : "done"}</p>; }
    render(<SessionProvider><Probe /></SessionProvider>);
    await screen.findByText("done");
    expect(sessionStorage.getItem("pp-search:requests")).toBeNull();
    expect(sessionStorage.getItem("pp-search:audit-person")).toBeNull();
    expect(sessionStorage.getItem("other")).toBe("keep");
  });

  it("too short, limits and zero words send no request; loading, empty and error are distinct", async () => {
    const gate = deferred();
    let hold = false;
    mockFetch((b) => (hold ? gate.promise : b.q === "zz" ? ok([]) : b.q === "err" ? fail(500, "X") : ok([{ id: "1", name: "a" }])));
    render(<Harness />);
    const box = screen.getByRole("searchbox", { name: "جستجو" });
    await waitFor(() => expect(calls).toHaveLength(1));
    for (const [value, text] of [["س", "حداقل ۲ حرف بنویس"], ["\u200B", "حداقل ۲ حرف بنویس"],
      [N + "\u200B\u3000" + ZWNJ + "\t\uFEFF\u00A0", "حداقل ۲ حرف بنویس"], ["a".repeat(101), "حداکثر ۱۰۰ نویسه"],
      ["a b c d e f", "حداکثر ۵ کلمه"]] as const) {
      fireEvent.change(box, { target: { value } });
      expect(screen.getByText(text)).toBeInTheDocument();
      await pause(350);
      expect(calls).toHaveLength(1);
      expect(box).toHaveValue(value);
    }
    fireEvent.change(box, { target: { value: "zz" } });
    expect(await screen.findByText("چیزی پیدا نشد")).toBeInTheDocument();
    fireEvent.change(box, { target: { value: "err" } });
    expect(await screen.findByText("جستجو انجام نشد؛ دوباره امتحان کن.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "دوباره" })).toBeInTheDocument();
    hold = true;
    fireEvent.change(box, { target: { value: "سارا" } });
    expect(await screen.findByText("در حال جستجو…")).toBeInTheDocument();
    expect(screen.queryByText("چیزی پیدا نشد")).toBeNull();
    expect(screen.queryByText("جستجو انجام نشد؛ دوباره امتحان کن.")).toBeNull();
    await act(async () => gate.resolve(ok([{ id: "9", name: "سارا" }])));
    expect(await screen.findByText("۱ نتیجه")).toBeInTheDocument();
  });
});

describe("<SearchBox>", () => {
  const base = { value: "سارا", onChange: () => {}, onClear: () => {}, limitError: undefined };
  it.each(["912", "۹۱۲"])("a too-short all-digits query %s shows the digits text (M3)", (value) => {
    render(<SearchBox {...base} value={value} state="too-short" total={null} mode="all" />);
    expect(screen.getByText("حداقل ۲ حرف بنویس؛ برای شماره دست‌کم ۴ رقم.")).toBeInTheDocument();
  });

  it("a too-short non-digit query keeps the two-letter text", () => {
    render(<SearchBox {...base} value="س" state="too-short" total={null} mode="all" />);
    expect(screen.getByText("حداقل ۲ حرف بنویس")).toBeInTheDocument();
  });

  it("result line «۱۲۳ نتیجه»", () => {
    render(<SearchBox {...base} state="ready" total={123} mode="exact" />);
    expect(screen.getByText("۱۲۳ نتیجه")).toBeInTheDocument();
  });
  it("typo mode: label, and «بیش از ۱۰۰» above 100", () => {
    render(<SearchBox {...base} state="ready" total={101} mode="typo" />);
    expect(screen.getByText("نتیجه‌ای دقیقاً پیدا نشد؛ این‌ها نزدیک‌اند:")).toBeInTheDocument();
    expect(screen.getByText("بیش از ۱۰۰")).toBeInTheDocument();
  });
  it("placeholder «جستجو…» and no maxLength (pasted text is never cut)", () => {
    render(<SearchBox {...base} state="idle" total={null} mode="all" />);
    const box = screen.getByRole("searchbox", { name: "جستجو" });
    expect(box).toHaveAttribute("placeholder", "جستجو…");
    expect(box).not.toHaveAttribute("maxlength");
  });
});
