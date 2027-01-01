/** When each timed job (main.ts) last finished. In memory: a restart starts them all again. */
const MIN = 60_000;
/** How long after its last good run a job counts as late: a few of its own rounds. */
const LIMIT = { urgent: 5 * MIN, messages: 5 * MIN, customerSms: 5 * MIN, payments: 20 * MIN, reservations: 20 * MIN, jobs: 130 * MIN, daily: 26 * 60 * MIN } as const;
export type TimedJob = keyof typeof LIMIT;
const started = Date.now();
const last: Record<TimedJob, number> = { urgent: started, messages: started, customerSms: started, payments: started, reservations: started, jobs: started, daily: started };

/** Runs one round of a job and notes that it finished. A failed hourly or daily round is late at once: its next try is far away. */
export async function timed(job: TimedJob, run: () => Promise<unknown>): Promise<void> {
  try { await run(); last[job] = Date.now(); }
  catch (e) {
    console.error(`Timed job ${job} failed:`, e);
    if (job === "jobs" || job === "daily") last[job] = 0;
  }
}

export const jobsLate = (now = Date.now()): boolean => (Object.keys(LIMIT) as TimedJob[]).some((j) => now - last[j] > LIMIT[j]);
