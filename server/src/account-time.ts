import { HttpError } from './http.ts'

/** How far ahead of its share one account may run, in milliseconds of the server's time. */
const BURST_MS = 5_000
/** The share of the server's time one account gets once the burst is spent. */
const SHARE = 0.25
/** Work shorter than this needs no rest after it: ordinary requests take less. */
const SHORT_MS = 10
/** Requests of one account that may wait for its turn. A phone sends one or two at a time. */
const MAX_WAITING = 8

/**
 * Database work runs on the one thread that serves everybody, so an account that keeps asking for
 * slow work would freeze the server for the others. This keeps a tally of the time each account
 * took, which drains at `SHARE`, and answers 429 while the tally is over the burst. Ordinary use
 * takes a few milliseconds a request and never gets near it; the phone retries a 429 later.
 */
export function createAccountTime(clock: () => number = () => performance.now()) {
  const tallies = new Map<string, { owed: number; at: number }>()
  const restUntil = new Map<string, number>()
  const waiting = new Map<string, number>()

  function owedAt(userId: string, at: number): number {
    const last = tallies.get(userId)
    return last === undefined ? 0 : Math.max(0, last.owed - (at - last.at) * SHARE)
  }

  function timed<T>(userId: string, work: () => T): T {
    const start = clock()
    const owed = owedAt(userId, start)
    if (owed >= BURST_MS) throw new HttpError(429, 'too_many_requests')
    try {
      return work()
    } finally {
      // Draining from `start`, so the time the work itself takes counts toward the share too.
      const end = clock()
      tallies.set(userId, { owed: owed + (end - start), at: start })
      if (end - start >= SHORT_MS) restUntil.set(userId, end + (end - start))
    }
  }
  /**
   * Await right before `timed`. After slow work the account rests for as long as that work took,
   * so a pile of its requests cannot run back to back while everybody else waits behind them.
   * Only a few may wait: the rest get 429 at once, so abandoned requests cannot pile up either.
   */
  timed.turn = async (userId: string): Promise<void> => {
    // Checked again after each wait: of several requests waiting, the first to wake goes.
    for (;;) {
      const now = clock()
      const rest = (restUntil.get(userId) ?? 0) - now
      // Over its share it is refused, which takes no turn.
      if (rest <= 0 || owedAt(userId, now) >= BURST_MS) return
      const others = waiting.get(userId) ?? 0
      if (others >= MAX_WAITING) throw new HttpError(429, 'too_many_requests')
      waiting.set(userId, others + 1)
      await new Promise((resolve) => setTimeout(resolve, Math.ceil(rest)))
      const left = (waiting.get(userId) ?? 1) - 1
      if (left > 0) waiting.set(userId, left)
      else waiting.delete(userId)
    }
  }
  /** Adds time spent for the account off this thread. */
  timed.charge = (userId: string, ms: number): void => {
    const at = clock()
    tallies.set(userId, { owed: owedAt(userId, at) + ms, at })
  }
  return timed
}
