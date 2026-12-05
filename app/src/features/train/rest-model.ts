// The rest timer's device-local state and controls (session spec S4). The rules are core's
// rest-timer.ts; this module only reads and writes the stored rest. Remaining time always comes
// from the stored deadline, never from ticks, so it is right at once after a lock or a relaunch.
import {
  extendRest,
  pauseRest,
  type Rest,
  remainingMs,
  restAdjustMs,
  resumeRest,
} from '@gym-next/core'
import type { SessionStore } from './session-store.ts'

export type RestPhase = 'running' | 'paused' | 'over'

export interface RestDock {
  phase: RestPhase
  /** Clamped at 0: an over rest never shows a negative countdown. */
  remainingMs: number
  /** The set whose completion started this rest. */
  setId: string
}

/** What the rest dock shows now, or null when there is no rest. */
export function restDock(rest: Rest | null, nowMs: number): RestDock | null {
  if (rest === null) return null
  const remaining = remainingMs(rest, nowMs)
  const phase: RestPhase =
    rest.pausedRemainingMs !== null ? 'paused' : remaining === 0 ? 'over' : 'running'
  return { phase, remainingMs: remaining, setId: rest.setId }
}

export type RestControl = 'pause' | 'resume' | 'plus' | 'minus' | 'skip'

/**
 * Applies a dock control to the stored rest. Returns the new rest, null when the rest ended
 * (Skip), or 'noop' when the control would change nothing; then nothing is written.
 */
export function controlRest(
  store: SessionStore,
  workoutId: string,
  control: RestControl,
  nowMs: number,
): Rest | null | 'noop' {
  const rest = store.rest(workoutId)
  if (rest === null) return 'noop'
  if (control === 'skip') {
    store.clearRest(workoutId)
    return null
  }
  const next =
    control === 'pause'
      ? pauseRest(rest, nowMs)
      : control === 'resume'
        ? resumeRest(rest, nowMs)
        : extendRest(rest, (control === 'plus' ? 1 : -1) * restAdjustMs(), nowMs)
  if (next === null || next === rest) return 'noop'
  store.saveRest(next)
  return next
}

/** The ±adjust step in whole seconds, for the button labels ("+15 s"). */
export const restAdjustSeconds = (): number => restAdjustMs() / 1000
