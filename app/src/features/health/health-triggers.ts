// When a Health pass runs (B2): after any local change or sync settles (a finished workout, a
// saved weigh-in, an edit pulled from another device or an agent), and on foreground with the
// sync's foreground throttle.
// Never awaited by the caller, so local saving never waits on Health. The engine is a no-op
// while Health is off and coalesces requests during a pass.

import { FOREGROUND_SYNC_MS } from '../../sync/engine-host.ts'

/** Changes arrive in bursts (each logged set); one pass after they settle. */
export const HEALTH_SETTLE_MS = 3000

export interface HealthTriggerDeps {
  run(): Promise<void>
  /** The host's change feed (mutate and sync); returns the unsubscribe function. */
  subscribe(listener: () => void): () => void
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  now(): number
}

export interface HealthTriggers {
  /** The app came to the foreground: a pass now, unless one started under a minute ago. */
  foreground(): void
  stop(): void
}

export function startHealthTriggers(deps: HealthTriggerDeps): HealthTriggers {
  let timer: unknown = null
  let lastMs: number | null = null
  const pass = () => {
    if (timer !== null) deps.clearTimer(timer)
    timer = null
    lastMs = deps.now()
    void deps.run().catch(() => {})
  }
  const unsubscribe = deps.subscribe(() => {
    if (timer !== null) deps.clearTimer(timer)
    timer = deps.setTimer(pass, HEALTH_SETTLE_MS)
  })
  return {
    foreground() {
      if (lastMs === null || deps.now() - lastMs >= FOREGROUND_SYNC_MS) pass()
    },
    stop() {
      unsubscribe()
      if (timer !== null) deps.clearTimer(timer)
      timer = null
    },
  }
}
