const PAGE = 200;

/** A staff money list: the open items first, oldest first, so nothing waits out of sight; then the closed ones, newest first.
 *  «بیشتر» asks for the same list with a larger `take`. shortcut: re-reads from the start, use a cursor once lists pass a few thousand rows. */
export async function openFirst<S extends string, R extends { id: string }>(all: readonly S[], open: readonly S[], q: { status?: string; take?: string },
  find: (p: { where: { status: { in: S[] } }; orderBy: [{ createdAt: "asc" | "desc" }, { id: "asc" }]; take: number }) => Promise<R[]>): Promise<R[]> {
  const n = Number(q.take);
  const take = Number.isInteger(n) && n > 0 ? Math.min(n, 10_000) : PAGE;
  const wanted = all.includes(q.status as S) ? [q.status as S] : all;
  const page = (statuses: S[], dir: "asc" | "desc", take: number) => (statuses.length && take > 0 ? find({ where: { status: { in: statuses } }, orderBy: [{ createdAt: dir }, { id: "asc" }], take }) : []);
  const first = await page(wanted.filter((s) => open.includes(s)), "asc", take);
  const rest = await page(wanted.filter((s) => !open.includes(s)), "desc", take - first.length);
  return [...first, ...rest.filter((r) => !first.some((f) => f.id === r.id))]; // one that closed between the two reads shows once
}
