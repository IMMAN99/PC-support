import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api } from "../api";
import { Icon } from "./ui";

export interface Point { lat: number; lng: number }
interface Found { title: string; address: string; lat: number; lng: number }
const BOX = { south: 35.55, north: 35.84, west: 51.08, east: 51.62 };   // the same box as backend/src/map/tehran.ts
const inTehran = (p: Point) => p.lat >= BOX.south && p.lat <= BOX.north && p.lng >= BOX.west && p.lng <= BOX.east;
const START: Point = { lat: 35.7204, lng: 51.4036 };   // our office's neighbourhood until the customer moves it
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const dark = () => { const t = document.documentElement.getAttribute("data-theme"); return t ? t === "dark" : !!window.matchMedia?.("(prefers-color-scheme: dark)").matches; };

/** The website's texts (assets/i18n/fa.js, «map.*»). */
const SAY = {
  filled: "نشانی از روی نقشه پر شد؛ اگر لازم است درستش کن.",
  kept: "نشانی‌ای که خودت نوشتی ماند. این نقطه هم با درخواست فرستاده می‌شود؛ نگاه کن هر دو یک جا باشند.",
  noaddress: "نشانی این نقطه پیدا نشد؛ خودت آن را بنویس.",
  outside: "این نقطه بیرون از تهران است؛ فعلاً فقط داخل تهران می‌آییم. نقشه را جابه‌جا کن.",
  none: "چیزی پیدا نشد؛ نام دیگری بنویس یا نقشه را جابه‌جا کن.",
  searchfail: "الان نمی‌توانیم جست‌وجو کنیم؛ نقشه را جابه‌جا کن یا نشانی را بنویس.",
  meWait: "داریم جایت را پیدا می‌کنیم…",
  meFail: "جایت را از مرورگر نگرفتیم؛ جست‌وجو کن یا نقشه را جابه‌جا کن.",
  meOutside: "به نظر می‌رسد الان بیرون از تهران هستی؛ نشانی مراجعه را جست‌وجو کن.",
};

export interface PlaceMapProps { address: string; onAddress: (v: string) => void; neighbourhood: string; onNeighbourhood: (v: string) => void; onPoint: (p: Point | null) => void }

/** The map of a home visit, as on the website (assets/js/site/map.js): a help, never a gate. With no key, no way to Neshan or any error it goes away and the
 *  form works as before. Neshan's own code runs only inside the sealed frame map.html, which speaks the messages of assets/js/map/frame.js. */
export function PlaceMap(props: PlaceMapProps) {
  const now = useRef(props);
  now.current = props;
  const [key, setKey] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [note, setNote] = useState("");
  const [term, setTerm] = useState("");
  const [items, setItems] = useState<Found[]>([]);
  const [active, setActive] = useState(-1);
  const frame = useRef<HTMLIFrameElement>(null), input = useRef<HTMLInputElement>(null), list = useRef<HTMLUListElement>(null);
  /** at: the middle of the map. point: what the customer chose; an untouched map says nothing. filled: what the map wrote, so a typed text is never overwritten. */
  const m = useRef({ at: START, point: null as Point | null, filled: { address: "", neighbourhood: "" }, turn: 0, searchTurn: 0, lookup: 0, typing: 0 }).current;

  const tell = (msg: object) => frame.current?.contentWindow?.postMessage(msg, "*");   // the sandboxed frame has no origin to name; it gets a position and the public web key
  /** Writes a field of the form; `now` knows it at once, also before the page is drawn again. */
  const write = useCallback((k: "address" | "neighbourhood", v: string) => {
    now.current = { ...now.current, [k]: v };
    if (k === "address") now.current.onAddress(v); else now.current.onNeighbourhood(v);
  }, []);
  /** The address of the last pin must never go out with another one. */
  const unfill = useCallback(() => {
    for (const k of ["address", "neighbourhood"] as const) if (m.filled[k] && now.current[k] === m.filled[k]) write(k, "");
    m.filled = { address: "", neighbourhood: "" };
  }, [m, write]);
  const choose = useCallback((p: Point) => {
    m.at = p; m.point = p;
    clearTimeout(m.lookup);
    const mine = ++m.turn, fine = inTehran(p);
    unfill();
    now.current.onPoint(p);
    input.current?.setCustomValidity(fine ? "" : SAY.outside);   // the form can't be sent with it
    if (!fine) return setNote(SAY.outside);
    if (now.current.address.trim() && now.current.neighbourhood.trim()) return setNote(SAY.kept);   // typed by the customer: kept, no lookup
    setNote("");
    m.lookup = window.setTimeout(async () => {
      const found = await api<{ address: string | null; neighbourhood: string | null }>(`/api/map/address?lat=${p.lat}&lng=${p.lng}`).catch(() => null);
      if (mine !== m.turn) return;
      if (found?.neighbourhood && !now.current.neighbourhood.trim()) write("neighbourhood", m.filled.neighbourhood = found.neighbourhood);
      if (now.current.address.trim()) return setNote(SAY.kept);
      if (!found?.address) return setNote(SAY.noaddress);
      write("address", m.filled.address = found.address);
      setNote(SAY.filled);
    }, 600);
  }, [m, unfill, write]);
  const go = (p: Point) => { tell({ type: "go", lat: p.lat, lng: p.lng }); choose(p); };

  useEffect(() => {
    let on = true;
    api<{ key: string | null }>("/api/map").then((r) => { if (on && typeof r?.key === "string" && r.key) setKey(r.key); }).catch(() => {});
    // choosing the office, or leaving: this place and what the map wrote go with it
    return () => { on = false; clearTimeout(m.lookup); clearTimeout(m.typing); m.turn++; m.searchTurn++; unfill(); m.point = null; now.current.onPoint(null); };
  }, [m, unfill]);
  useEffect(() => {
    if (!key) return;
    const fail = () => { clearTimeout(m.lookup); m.turn++; m.point = null; now.current.onPoint(null); setReady(false); setKey(null); };
    const timer = window.setTimeout(fail, 35_000);   // the frame itself never answered; its own limit for the tiles is 20 s
    const hear = (e: MessageEvent) => {
      const d = e.data as { type?: unknown; lat?: unknown; lng?: unknown; byUser?: unknown } | null;
      if (!frame.current || e.source !== frame.current.contentWindow || !d || typeof d !== "object") return;
      if (d.type === "loaded") tell({ type: "init", key, lat: m.at.lat, lng: m.at.lng, dark: dark() });
      else if (d.type === "ready") { clearTimeout(timer); setReady(true); }
      else if (d.type === "failed") fail();
      else if (d.type === "moved" && d.byUser === true && num(d.lat) && num(d.lng)) {
        // a zoom or a resize also says "moved", with the middle (almost) where it was
        const still = Math.max(Math.abs(d.lat - m.at.lat), Math.abs(d.lng - m.at.lng)) < (m.point ? 1e-6 : 6e-5);
        if (!still) choose({ lat: d.lat, lng: d.lng });
      }
    };
    window.addEventListener("message", hear);
    return () => { clearTimeout(timer); window.removeEventListener("message", hear); };
  }, [key, m, choose]);
  useEffect(() => { list.current?.children[active]?.scrollIntoView?.({ block: "nearest" }); }, [active]);

  const show = (found: Found[]) => { setItems(found); setActive(-1); };
  const pick = (i: number) => { const it = items[i]; clearTimeout(m.typing); m.searchTurn++; setTerm(it.title); show([]); go({ lat: it.lat, lng: it.lng }); };
  const search = async (q: string) => {
    const mine = ++m.searchTurn, near = inTehran(m.at) ? m.at : START;
    show([]);
    if (q.length < 2) return;
    const found = await api<{ items: Found[] }>(`/api/map/search?q=${encodeURIComponent(q)}&lat=${near.lat}&lng=${near.lng}`).then((r) => r.items).catch(() => null);
    if (mine !== m.searchTurn) return;
    if (!found?.length) return setNote(found ? SAY.none : SAY.searchfail);
    setNote(""); show(found);
  };
  const type = (v: string) => { setTerm(v); clearTimeout(m.typing); m.searchTurn++; m.typing = window.setTimeout(() => void search(v.trim()), 700); };   // every search is a paid call
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Enter") { e.preventDefault(); if (active >= 0) pick(active); else { clearTimeout(m.typing); void search(term.trim()); } }
    else if (!items.length) return;
    else if (e.key === "ArrowDown") { e.preventDefault(); setActive((active + 1) % items.length); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive(active <= 0 ? items.length - 1 : active - 1); }
    else if (e.key === "Escape") show([]);
  };
  const me = () => {
    if (!navigator.geolocation) return setNote(SAY.meFail);
    const mine = m.turn, late = () => !frame.current || mine !== m.turn;   // the customer chose another place or went on
    setNote(SAY.meWait);
    navigator.geolocation.getCurrentPosition((g) => {
      if (late()) return;
      const p = { lat: g.coords.latitude, lng: g.coords.longitude };
      if (inTehran(p)) go(p); else setNote(SAY.meOutside);
    }, () => { if (!late()) setNote(SAY.meFail); }, { enableHighAccuracy: true, timeout: 10_000 });
  };

  if (!key) return null;
  return <div className="place-map">
    <label htmlFor="place-search">جایت را روی نقشه پیدا کن</label>
    <div className="geo" data-ready={ready || undefined}>
      <iframe ref={frame} src="/map.html" sandbox="allow-scripts" title="نقشهٔ تهران برای انتخاب جای تو" />
      <span className="geo-wait">نقشه در حال آماده شدن است…</span>
      <div className="geo-find">
        <Icon name="search" />
        <input ref={input} type="text" id="place-search" role="combobox" aria-expanded={items.length > 0} aria-controls="place-list" aria-autocomplete="list" aria-activedescendant={active >= 0 ? `place-${active}` : undefined}
          autoComplete="off" enterKeyHint="search" maxLength={80} placeholder="جست‌وجوی خیابان یا محله" value={term} onChange={(e) => type(e.target.value)} onKeyDown={keys} onBlur={() => show([])} />
        <ul ref={list} id="place-list" role="listbox" aria-label="جاهای پیدا شده" hidden={!items.length} onMouseDown={(e) => e.preventDefault()}>
          {items.map((it, i) => <li key={i} id={`place-${i}`} role="option" aria-selected={i === active} onClick={() => pick(i)}><b>{it.title}</b><span>{it.address}</span></li>)}
        </ul>
      </div>
      <svg className="geo-pin" viewBox="0 0 24 28" aria-hidden="true"><path d="M12 27s9-9 9-16A9 9 0 0 0 3 11c0 7 9 16 9 16z" /><circle cx="12" cy="11" r="3.5" /></svg>
      <button type="button" className="geo-me" onClick={me}><Icon name="locate" />جای من</button>
      <div className="geo-zoom">
        <button type="button" aria-label="بزرگ‌تر" onClick={() => tell({ type: "zoom", by: 1 })}><Icon name="plus" /></button>
        <button type="button" aria-label="کوچک‌تر" onClick={() => tell({ type: "zoom", by: -1 })}><Icon name="minus" /></button>
      </div>
    </div>
    <p className="small" role="status">{note}</p>
  </div>;
}
