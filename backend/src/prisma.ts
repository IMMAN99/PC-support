import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";
import { acting } from "./auth/acting.js";
import { config } from "./config.js";

// One client for the whole process (Better Auth and our services share it).
// searchText (Part S) is never returned unless selected: rows are spread into responses, and it holds
// fields some readers must not see (for example the customer's username in a technician's request view).
const client = new PrismaClient({
  adapter: new PrismaPg({ connectionString: config.databaseUrl }),
  omit: { user: { searchText: true }, serviceRequest: { searchText: true } },
});

/** Inside another account (auth/inside.ts) every audit row names the owner, whoever the code that writes it thinks is acting; also in transactions. */
export const prisma = client.$extends({ query: { auditLog: { create({ args, query }) {
  const store = acting.getStore();
  if (!store?.inside) return query(args);
  store.recorded = true;
  return query({ ...args, data: { ...args.data, actorId: store.inside.ownerId, details: { ...(args.data.details as object | undefined), insideOf: store.inside.holderId } } });
} } } }) as unknown as typeof client; // the same methods; the callers keep the client's own types
