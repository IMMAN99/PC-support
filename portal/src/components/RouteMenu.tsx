import { useEffect, useRef, useState } from "react";

/** The routing apps, with the place only: never a name, an address or a code (design: claude/Poshtiban_PC_Request_Windows_Map_Design.md, 14). */
function apps(at: string, lat: number, lng: number): [string, string][] {
  const android = /Android/i.test(navigator.userAgent), iphone = /iPhone|iPad/i.test(navigator.userAgent);
  return [
    ["نشان", iphone ? `neshan://?ll=${at}` : `https://nshn.ir/?lat=${lat}&lng=${lng}`],
    ["بلد", `https://balad.ir/location?latitude=${lat}&longitude=${lng}&zoom=16`],
    ["Waze", `https://waze.com/ul?ll=${at}&navigate=yes`],
    ["Google Maps", `https://www.google.com/maps/dir/?api=1&destination=${at}`],
    ...(android ? [["برنامه‌های دیگر گوشی", `geo:0,0?q=${at}`] as [string, string]] : []),
    ...(iphone ? [["Apple Maps", `https://maps.apple.com/?daddr=${at}`] as [string, string]] : []),
  ];
}

/** «مسیریابی»: the worker chooses the app that takes them to the customer. */
export function RouteMenu({ lat, lng }: { lat: number; lng: number }) {
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState("");
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const at = `${lat},${lng}`;
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(at); setSaid("کپی شد"); }
    catch { setSaid(`کپی نشد؛ مختصات: ${at}`); }
  };
  return (
    <div className="route" ref={box} onKeyDown={(e) => { if (open && e.key === "Escape") { e.stopPropagation(); setOpen(false); button.current?.focus(); } }}>
      <button type="button" className="btn-ghost" ref={button} aria-expanded={open} onClick={() => { setSaid(""); setOpen(!open); }}>مسیریابی</button>
      {open && <ul>
        {apps(at, lat, lng).map(([name, href]) => <li key={name}><a href={href} target="_blank" rel="noopener noreferrer">{name}</a></li>)}
        <li><button type="button" onClick={() => void copy()}>کپی مختصات</button></li>
      </ul>}
      <p className="small" role="status">{said}</p>
    </div>
  );
}
