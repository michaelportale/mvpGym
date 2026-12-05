// Which haptic a result earns (S6, F5) and when a rest ends "live". Pure: the screen plays what
// these return through native/haptics.ts, which has exactly three events.
import type { HapticEvent } from '../../native/haptics.ts'

/** Who caused a write: the user's own tap, or the app (sync, reconcile, restore). */
export type WriteSource = 'tap' | 'system'

/**
 * Success for a set the user's tap saved (warm-ups too), error for a failed write the user made;
 * silent for everything else: a dropped double tap, a confirm or freeze prompt, app writes.
 */
export function hapticFor(result: { status: string }, source: WriteSource): HapticEvent | null {
  if (source !== 'tap') return null
  if (result.status === 'logged') return 'saved'
  if (result.status === 'failed') return 'write-failed'
  return null
}

/** One reading of the rest dock. */
export interface RestTick {
  atMs: number
  remainingMs: number
  paused: boolean
}

/**
 * Ticks further apart than this are not one live countdown: the app was away (locked, in the
 * background), so a rest found already over on return does not buzz.
 */
export const LIVE_TICK_GAP_MS = 2_000

/** True only when the rest crossed zero between two live ticks, unpaused, with the app active. */
export function restEndedNow(prev: RestTick | null, tick: RestTick, appActive: boolean): boolean {
  if (!appActive || prev === null || prev.paused || tick.paused) return false
  if (tick.atMs - prev.atMs > LIVE_TICK_GAP_MS) return false
  return prev.remainingMs > 0 && tick.remainingMs === 0
}
