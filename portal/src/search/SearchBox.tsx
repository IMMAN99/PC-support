import { faDigits } from "../api";
import { errorText } from "../fa";
import { searchWords } from "./normalize";
import type { SearchMode, SearchState } from "./useServerSearch";

interface Props {
  value: string;
  onChange: (v: string) => void;
  onClear: () => void;
  state: SearchState;
  limitError?: string;
  total: number | null;
  mode: SearchMode;
  onRetry?: () => void;
  /** A 400 from the server: its own text replaces the generic error and the retry button (a retry cannot help). */
  errorMessage?: string;
}

/** Search box with its status line (spec §12). No maxLength: pasted text is never cut; limits show as a message (§6). */
export function SearchBox({ value, onChange, onClear, state, limitError, total, mode, onRetry, errorMessage }: Props) {
  return (
    <div className="search">
      <div className="row">
        <input type="search" aria-label="جستجو" placeholder="جستجو…" value={value} onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onClear(); } }} />
        {value && <button type="button" onClick={onClear}>پاک کردن</button>}
      </div>
      <div className="muted small" aria-live="polite">
        {state === "too-short" && <p>{/^[0-9]+$/.test(searchWords(value).join(" ")) ? errorText("TOO_SHORT") : "حداقل ۲ حرف بنویس"}</p>}
        {state === "limit" && <p>{limitError}</p>}
        {state === "loading" && <p>در حال جستجو…</p>}
        {state === "empty" && <p>چیزی پیدا نشد</p>}
        {state === "ready" && mode === "typo" && <p>نتیجه‌ای دقیقاً پیدا نشد؛ این‌ها نزدیک‌اند:</p>}
        {state === "ready" && total !== null && <p>{mode === "typo" && total > 100 ? "بیش از ۱۰۰" : `${faDigits(total)} نتیجه`}</p>}
      </div>
      {state === "error" && (
        <div className="note bad row" role="alert">
          <span>{errorMessage ?? "جستجو انجام نشد؛ دوباره امتحان کن."}</span>
          {onRetry && !errorMessage && <button type="button" onClick={onRetry}>دوباره</button>}
        </div>
      )}
    </div>
  );
}
