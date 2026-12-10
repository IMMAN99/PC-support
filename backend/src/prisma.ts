import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";
import { config } from "./config.js";

// One client for the whole process (Better Auth and our services share it).
// searchText (Part S) is never returned unless selected: rows are spread into responses, and it holds
// fields some readers must not see (for example the customer's username in a technician's request view).
export const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: config.databaseUrl }),
  omit: { user: { searchText: true }, serviceRequest: { searchText: true } },
});
