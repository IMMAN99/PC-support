// Prints the saved guide questions, oldest first, one JSON line each: npm run --silent guide-questions > questions.jsonl
// The file is customer wording: never put it in the public repository, and delete it when the work is done.
import { prisma } from "../prisma.js";

prisma.guideQuestion.findMany({ orderBy: { day: "asc" }, select: { day: true, text: true } })
  .then((rows) => { for (const r of rows) console.log(JSON.stringify({ day: r.day.toISOString().slice(0, 10), text: r.text })); })
  .catch((e) => { console.error("Guide questions failed:", e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
