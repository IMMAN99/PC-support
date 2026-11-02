// Spec Part S §5: pg_trgm makes trigrams only from characters the database locale treats as letters.
// On LC_CTYPE 'C' Persian text gets none, so search stays correct but unindexed and typo matching never finds anything.
import { prisma } from "../prisma.js";

const persianTrigrams = async () =>
  (await prisma.$queryRaw<{ n: number }[]>`SELECT coalesce(array_length(show_trgm('سارا'), 1), 0)::int AS n`)[0].n;

/** null when Persian text gets trigrams, otherwise the problem to report. `query` is replaceable for tests. */
export async function trigramLocaleProblem(query: () => Promise<number> = persianTrigrams): Promise<string | null> {
  if ((await query()) > 0) return null;
  return "The database locale makes no trigrams from Persian text (show_trgm('سارا') is empty): search would not use its index and typo matching would find nothing. Recreate the database with a working locale (Linux/macOS: --locale=C.UTF-8; Windows: the installer's default, fa-IR or en-US, never C/POSIX); see guides/setup-*.md.";
}
