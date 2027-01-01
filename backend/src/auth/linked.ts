import { prisma } from "../prisma.js";
import { accountOf, isFull } from "./proofs.js";

/** A customer signed in on the website goes on in the portal (portal-link). Without a second step both addresses share one session.
 *  With one, the portal gets a fuller session of its own, which keeps the id of the website's: the two are one sign-in for the person. */
type S = { id: string; userId: string; proofs?: string | null; fromSessionId?: string | null };
export const rootOf = (s: { id: string; fromSessionId?: string | null }) => s.fromSessionId ?? s.id;
/** Ends this sign-in and everything linked with it. The website's goes first: whoever links to it at this moment then either finds it gone (isOpen) or is found by the second delete. */
export async function endLinked(s: { id: string; fromSessionId?: string | null }): Promise<void> {
  await prisma.session.deleteMany({ where: { id: rootOf(s) } });
  await prisma.session.deleteMany({ where: { fromSessionId: rootOf(s) } });
}
export const isOpen = async (id: string) => await prisma.session.count({ where: { id } }) > 0;

/** Somebody arrives in the portal with the website's sign-in, where `had` is signed in. True: that one stays, it is the same person's full one. */
export async function arriveWith(site: S, had: S | undefined): Promise<boolean> {
  if (!had || had.id === site.id) return false;
  const a = had.userId === site.userId ? await accountOf(had.userId) : null;
  if (a && isFull(a, had.proofs) && (await prisma.session.updateMany({ where: { id: had.id }, data: { fromSessionId: rootOf(site) } })).count === 1 && await isOpen(rootOf(site))) return true;
  // replaced, or the website's was ended meanwhile: it must not live on in the database
  if (a) await prisma.session.deleteMany({ where: { id: had.id } });
  else await endLinked(had);
  return false;
}
