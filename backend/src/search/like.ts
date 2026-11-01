// Exact-mode matching (spec Part S §6): LIKE (never ILIKE) with the backslash as the stated escape character.
import { Prisma } from "../generated/prisma/client.js";

/** '%' + word with \ % _ escaped (backslash first) + '%'; always bound as a parameter. */
export const likePattern = (word: string) => "%" + word.replace(/[\\%_]/g, "\\$&") + "%";

/** `text LIKE $n ESCAPE '\'` for one normalised word. */
export const likeCondition = (text: Prisma.Sql, word: string) => Prisma.sql`${text} LIKE ${likePattern(word)} ESCAPE '\\'`;
