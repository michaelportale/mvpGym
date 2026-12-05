import { localDate, offsetMinutesOf } from './local-day.ts'

/** Owner decision D2: an open session freezes only when an idle gap this long crosses local midnight. */
export const FREEZE_IDLE_MS = 4 * 60 * 60 * 1000

export type FreezeState = 'live' | 'frozen'

interface CompletedAt {
  completedAt: string | null
}

function parseMs(iso: string): number {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) throw new RangeError(`invalid timestamp: ${iso}`)
  return ms
}

function assertFinite(name: string, value: number): void {
  if (!Number.isFinite(value)) throw new RangeError(`${name} must be finite, got ${value}`)
}

/** The session's zone: the UTC offset written in its startedAt. */
export function sessionOffsetMinutes(startedAt: string): number {
  const offset = offsetMinutesOf(startedAt)
  if (offset === null || !Number.isFinite(Date.parse(startedAt))) {
    throw new RangeError(`startedAt needs a parseable time and UTC offset: ${startedAt}`)
  }
  return offset
}

/** Latest of startedAt, any completed set, and an optional device-local activity (draft, rest). */
export function lastActivityMs(
  workout: { startedAt: string; sets: readonly CompletedAt[] },
  localActivityMs: number | null,
): number {
  let last = parseMs(workout.startedAt)
  for (const set of workout.sets) {
    if (set.completedAt !== null) last = Math.max(last, parseMs(set.completedAt))
  }
  if (localActivityMs !== null) {
    assertFinite('localActivityMs', localActivityMs)
    last = Math.max(last, localActivityMs)
  }
  return last
}

/**
 * An open session is frozen when the idle gap from its last activity to now is at least
 * FREEZE_IDLE_MS and crosses local midnight in the session's offset.
 */
export function freezeState(
  workout: { startedAt: string; endedAt: string | null },
  lastActivity: number,
  nowMs: number,
): FreezeState {
  assertFinite('lastActivity', lastActivity)
  assertFinite('nowMs', nowMs)
  const offset = sessionOffsetMinutes(workout.startedAt)
  if (workout.endedAt !== null || nowMs - lastActivity < FREEZE_IDLE_MS) return 'live'
  return localDate(nowMs, offset) > localDate(lastActivity, offset) ? 'frozen' : 'live'
}

/** The end Finish proposes: the last completed set's time, or startedAt when none is done. */
export function defaultFinishEnd(workout: {
  startedAt: string
  sets: readonly CompletedAt[]
}): string {
  let end = workout.startedAt
  let endMs = Number.NEGATIVE_INFINITY
  for (const set of workout.sets) {
    if (set.completedAt === null) continue
    const ms = parseMs(set.completedAt)
    if (ms > endMs) {
      end = set.completedAt
      endMs = ms
    }
  }
  return end
}

export function elapsedMs(startedAt: string, nowMs: number): number {
  assertFinite('nowMs', nowMs)
  return Math.max(0, nowMs - parseMs(startedAt))
}

/** Owner decision D7: the undone sets Finish deletes after a confirm that lists their count. */
export function undoneSets<T extends CompletedAt>(sets: readonly T[]): T[] {
  return sets.filter((set) => set.completedAt === null)
}
