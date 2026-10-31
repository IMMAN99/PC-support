/** Usernames (spec §5): uniqueness and sign-in use the normalized form; the typed form is kept as displayUsername. */

export const RESERVED_USERNAMES: readonly string[] = ["admin", "administrator", "support", "poshtiban", "root", "مدیر", "پشتیبان"];

const USERNAME_RE = /^[a-z0-9_.ءآأؤإئابةتثجحخدذرزسشصضطظعغفقلمنهوپچژکگی]{3,30}$/u;

/** Arabic ي/ك → Persian ی/ک, Persian and Arabic digits → Latin, ZWNJ removed, lower case, trimmed. */
export function normalizeUsername(s: string): string {
  return s
    .replace(/ي/g, "ی").replace(/ك/g, "ک")
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/‌/g, "")
    .toLowerCase()
    .trim();
}

/** Checks an already normalized username. Digits only is refused so a username never looks like a mobile number. */
export function isValidUsername(normalized: string): boolean {
  return USERNAME_RE.test(normalized) && !/^\d+$/.test(normalized) && !RESERVED_USERNAMES.includes(normalized);
}
