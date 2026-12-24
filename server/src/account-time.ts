import { HttpError } from './http.ts'

/** How far ahead of its share one account may run, in milliseconds of the server's time. */
const BURST_MS = 5_000
/** The share of the server's time one account gets once the burst is spent. */
const SHARE = 0.25

/**
 * Database work runs on the one thread that serves everybody, so an account that keeps asking for
 * slow work would freeze the server for the others. This keeps a tally of the time each account
 * took, which drains at `SHARE`, and answers 429 while the tally is over the burst. Ordinary use
 * takes a few milliseconds a request and never gets near it; the phone retries a 429 later.
 */
export function createAccountTime(clock: () => number = () => performance.now()) {
  const tallies = new Map<string, { owed: number; at: number }>()

  return function timed<T>(userId: string, work: () => T): T {
    const start = clock()
    const last = tallies.get(userId)
    const owed = last === undefined ? 0 : Math.max(0, last.owed - (start - last.at) * SHARE)
    if (owed >= BURST_MS) throw new HttpError(429, 'too_many_requests')
    try {
      return work()
    } finally {
      // Draining from `start`, so the time the work itself takes counts toward the share too.
      tallies.set(userId, { owed: owed + (clock() - start), at: start })
    }
  }
}
