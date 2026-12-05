import { REGISTER, type Register, ruleValue } from './science.ts'
import { rounds, type SupersetSet } from './superset.ts'

/** A rest between sets. Exactly one of `deadlineMs` (running) or `pausedRemainingMs` is set. */
export interface Rest {
  workoutId: string
  setId: string
  deadlineMs: number | null
  pausedRemainingMs: number | null
}

/**
 * Rest length for an item, using the longest rest among superset members. An item rest of 0 or
 * null uses the default: the user's from synced settings (D4) when set, else the register's.
 */
export function restSecondsFor(
  item: { restSeconds: number | null } | null,
  groupItems: readonly { restSeconds: number | null }[] = [],
  register: Register = REGISTER,
  userDefault: number | null = null,
): number {
  const fallback = userDefault ?? ruleValue('rest-defaults', 'restSeconds', register)
  const own = (it: { restSeconds: number | null } | null) =>
    it === null || it.restSeconds === null || it.restSeconds === 0 ? fallback : it.restSeconds
  return Math.max(own(item), ...groupItems.map(own))
}

/**
 * Whether completing `completedId` starts rest: it must be the last undone row of a round that
 * holds a working set. In a superset that is the round's last member; for a per-side pair, the
 * second side. Pending drops or bursts hold the rest (they follow with no countdown); the drop or
 * burst that closes the round starts it, so the next exercise is not left without one.
 */
export function restsAfterSet(sets: readonly SupersetSet[], completedId: string): boolean {
  const round = rounds(sets).find((r) => r.some((set) => set.id === completedId))
  const completed = round?.find((set) => set.id === completedId)
  if (!round || completed === undefined || completed.kind === 'warmup') return false
  if (!round.some((set) => set.kind === 'working')) return false
  return round.every((set) => set.id === completedId || set.completedAt !== null)
}

/** The ±adjust step for the rest controls, in ms. */
export function restAdjustMs(register: Register = REGISTER): number {
  return ruleValue('rest-defaults', 'adjustSeconds', register) * 1000
}

/**
 * Starts rest after a completed set. Working sets rest; a drop or burst rests only when it closes
 * its round (`restsAfterSet`); a warm-up never does.
 */
export function startRest(args: {
  workoutId: string
  set: { id: string; kind: string }
  restSeconds: number
  nowMs: number
  closesRound?: boolean
}): Rest | null {
  if (!Number.isInteger(args.restSeconds) || args.restSeconds < 0) {
    throw new RangeError(`restSeconds must be an integer >= 0, got ${args.restSeconds}`)
  }
  const rests =
    args.set.kind === 'working' ||
    (args.closesRound === true && (args.set.kind === 'drop' || args.set.kind === 'burst'))
  if (!rests) return null
  return {
    workoutId: args.workoutId,
    setId: args.set.id,
    deadlineMs: args.nowMs + args.restSeconds * 1000,
    pausedRemainingMs: null,
  }
}

export function remainingMs(rest: Rest, nowMs: number): number {
  if (rest.pausedRemainingMs !== null) return Math.max(0, rest.pausedRemainingMs)
  return rest.deadlineMs === null ? 0 : Math.max(0, rest.deadlineMs - nowMs)
}

export function isOver(rest: Rest, nowMs: number): boolean {
  return rest.pausedRemainingMs === null && remainingMs(rest, nowMs) === 0
}

export function pauseRest(rest: Rest, nowMs: number): Rest {
  if (rest.pausedRemainingMs !== null || isOver(rest, nowMs)) return rest
  return { ...rest, deadlineMs: null, pausedRemainingMs: remainingMs(rest, nowMs) }
}

export function resumeRest(rest: Rest, nowMs: number): Rest {
  if (rest.pausedRemainingMs === null) return rest
  return { ...rest, deadlineMs: nowMs + rest.pausedRemainingMs, pausedRemainingMs: null }
}

/** Moves the deadline by `deltaMs`; null when that changes nothing or the rest is over. */
export function extendRest(rest: Rest, deltaMs: number, nowMs: number): Rest | null {
  const paused = rest.pausedRemainingMs !== null
  const remaining = remainingMs(rest, nowMs)
  if (!paused && remaining === 0) return null
  const next = Math.max(0, remaining + deltaMs)
  if (next === remaining) return null
  return paused
    ? { ...rest, pausedRemainingMs: next }
    : { ...rest, deadlineMs: nowMs + next, pausedRemainingMs: null }
}

export function skipRest(_rest: Rest): null {
  return null
}
