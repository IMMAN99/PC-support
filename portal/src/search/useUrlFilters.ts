import { useCallback } from "react";
import { useSearchParams } from "react-router";

/** Non-personal filters in the page address (spec Part S §9): `get` reads one, `set` writes it ("" removes it unless `keepEmpty`). */
export function useUrlFilters() {
  const [sp, setSp] = useSearchParams();
  const set = useCallback((k: string, v: string, keepEmpty = false) => setSp((p) => {
    const n = new URLSearchParams(p);
    if (v || keepEmpty) n.set(k, v); else n.delete(k);
    return n;
  }, { replace: true }), [setSp]);
  return { get: (k: string) => sp.get(k) ?? "", has: (k: string) => sp.has(k), set };
}
