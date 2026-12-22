/** Iranian IBAN (Sheba): IR + 24 digits, ISO 13616 mod-97 check. */
export function isValidSheba(s: string): boolean {
  if (!/^IR\d{24}$/.test(s)) return false;
  const moved = s.slice(4) + "1827" + s.slice(2, 4); // "IR" → 18 27
  let rest = 0;
  for (const ch of moved) rest = (rest * 10 + Number(ch)) % 97;
  return rest === 1;
}
export const shebaLast4 = (s: string) => s.slice(-4);
export const maskPhone = (p: string | null | undefined) => (p && p.length >= 8 ? `${p.slice(0, 4)}***${p.slice(-4)}` : null);
/** A customer's name for staff who see the number masked: an account without a name carries its number there. */
export const shownName = (u: { name: string; phoneNumber: string | null } | null | undefined) => (u ? (u.name === u.phoneNumber ? maskPhone(u.phoneNumber) : u.name) : null);
