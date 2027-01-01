import { prisma } from "../prisma.js";
import { accountOf, isFull } from "./proofs.js";

/** A customer signed in on the website goes on in the portal (portal-link). Without a second step both addresses share one session.
 *  With one, the portal gets a fuller session of its own, which keeps the id of the website's: the two are one sign-in for the person. */
type S = { id: string; userId: string; proofs?: string | null; fromSessionId?: string | null };
export const rootOf = (s: { id: string; fromSessionId?: string | null }) => s.fromSessionId ?? s.id;
/** Everything that ends with this sign-in, itself too. */
export const linkedTo = (s: { id: string; fromSessionId?: string | null }) => ({ OR: [{ id: rootOf(s) }, { fromSessionId: rootOf(s) }] });

/** Somebody arrives in the portal with the website's sign-in, where `had` is signed in. True: that one stays, it is the same person's full one. */
export async function arriveWith(site: S, had: S | undefined): Promise<boolean> {
  if (!had || had.id === site.id) return false;
  const a = had.userId === site.userId ? await accountOf(had.userId) : null;
  if (a && isFull(a, had.proofs)) return (await prisma.session.updateMany({ where: { id: had.id }, data: { fromSessionId: rootOf(site) } })).count === 1;
  await prisma.session.deleteMany({ where: a ? { id: had.id } : linkedTo(had) }); // replaced: it must not live on in the database
  return false;
}
