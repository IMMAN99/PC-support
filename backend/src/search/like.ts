// Exact-mode matching (spec Part S §6): LIKE (never ILIKE) with the backslash as the stated escape character.
import { Prisma } from "../generated/prisma/client.js";

const escapeLike = (word: string) => word.replace(/[\\%_]/g, "\\$&");

/** '%' + word with \ % _ escaped (backslash first) + '%'; always bound as a parameter. */
export const likePattern = (word: string) => "%" + escapeLike(word) + "%";

/** word escaped the same way + '%' only at the end: a prefix match (use with ESCAPE '\'). */
export const likePrefix = (word: string) => escapeLike(word) + "%";

/** `text LIKE $n ESCAPE '\'` for one normalised word. */
export const likeCondition = (text: Prisma.Sql, word: string) => Prisma.sql`${text} LIKE ${likePattern(word)} ESCAPE '\\'`;
