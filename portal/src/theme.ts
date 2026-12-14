/** Theme for the portal: the stored choice is "auto" | "light" | "dark" (key portal-theme; anything else counts as auto).
 *  Glisse and the site CSS read `data-theme` on <html>, and it is ALWAYS "light" or "dark": "auto" is resolved from the
 *  device setting here, once and again when the device setting changes, instead of leaving the attribute off. */
export const THEMES = ["auto", "light", "dark"] as const;
export type ThemePref = (typeof THEMES)[number];
export type Resolved = "light" | "dark";

export function readPref(): ThemePref {
  try { const t = localStorage.getItem("portal-theme"); return THEMES.includes(t as ThemePref) ? (t as ThemePref) : "auto"; } catch { return "auto"; }
}

export function systemTheme(): Resolved {
  try { return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; } catch { return "light"; }
}

export const resolve = (pref: ThemePref): Resolved => (pref === "auto" ? systemTheme() : pref);

let stop: (() => void) | null = null;

/** Writes `data-theme` for the choice and keeps it current while the choice is "auto". Returns the resolved theme. */
export function applyTheme(pref: ThemePref): Resolved {
  const root = document.documentElement;
  stop?.(); stop = null;
  const set = () => root.setAttribute("data-theme", resolve(pref));
  set();
  if (pref === "auto") {
    try {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      mq.addEventListener("change", set);
      stop = () => mq.removeEventListener("change", set);
    } catch { /* no matchMedia */ }
  }
  return resolve(pref);
}

export function storePref(pref: ThemePref): void {
  try { localStorage.setItem("portal-theme", pref); } catch { /* storage unavailable */ }
}
