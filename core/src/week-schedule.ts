// The weekly scheduler: places runs and gym cardio around the owner's lifting days. Lifting
// days are fixed input and come back untouched; nothing here moves, shortens or removes a
// lift, in any phase (strength is never dropped to zero [E 03#14-18]). Rules work on whole
// days, because a plan has no clock times: where a rule is in hours, the placement carries a
// note that says what to leave.
//
// Rules [Part A 2.3]:
// - Never lift and run in the same session; on a shared day lift first, and leave 6 hours where
//   possible. [E 01#2, 01#3; Robineau]
// - Leg cardio (a run, stairs, a hard bike) more than 8 hours before leg lifting, ideally 24.
//   [E Sporer]
// - No heavy lower-body work in the 24 to 48 hours before a quality or long run. [E 01#5]
import type { Muscle } from './exercise.ts'
import { dayIndex } from './local-day.ts'
import { addDays } from './schedule.ts'

export interface LiftDay {
  day: string
  /** Heavy lower-body work that day. */
  legs: boolean
}

export type SessionKind = 'long' | 'quality' | 'easy' | 'cardio'

export type PlacementNote =
  /** Shares a day with lifting: lift first, then at least 6 hours if possible, never straight after. */
  | 'lift-first'
  /** The day before a leg session: leave at least 8 hours, 24 is better. */
  | 'before-legs'
  /** Heavy legs two days earlier: inside the 48 hours a key run is better kept clear of. */
  | 'legs-48h'

export interface Placement {
  kind: SessionKind
  day: string
  notes: PlacementNote[]
}

export interface Violation {
  rule: 'heavy-legs-before-key-run'
  day: string
  kind: SessionKind
}

const LEG_MUSCLES: ReadonlySet<Muscle> = new Set(['quads', 'hamstrings', 'glutes'])

/** Whether a session's exercises (their primary muscles) make it heavy lower-body work. [H] */
export function isLegWork(primaryMuscles: readonly (readonly string[])[]): boolean {
  return primaryMuscles.some((muscles) => muscles.some((m) => LEG_MUSCLES.has(m as Muscle)))
}

const isKey = (kind: SessionKind) => kind === 'long' || kind === 'quality'
const at = (day: string): number => {
  const i = dayIndex(day)
  if (i === null) throw new RangeError(`invalid day: ${day}`)
  return i
}

/** What a placed session has to leave room for, from the lifting around it. */
export function placementNotes(
  lifts: readonly LiftDay[],
  session: Pick<Placement, 'kind' | 'day'>,
): PlacementNote[] {
  const legs = new Map(lifts.map((l) => [at(l.day), l.legs]))
  const day = at(session.day)
  const notes: PlacementNote[] = []
  if (legs.has(day)) notes.push('lift-first')
  if (legs.get(day + 1) === true) notes.push('before-legs')
  if (isKey(session.kind) && legs.get(day - 2) === true && !legs.get(day - 1) && !legs.get(day))
    notes.push('legs-48h')
  return notes
}

/** The hard rule as a check: heavy legs the same day as, or the day before, a key run. */
export function checkWeek(
  lifts: readonly LiftDay[],
  placed: readonly Pick<Placement, 'kind' | 'day'>[],
): Violation[] {
  const legDays = new Set(lifts.filter((l) => l.legs).map((l) => at(l.day)))
  return placed.flatMap((p): Violation[] => {
    if (!isKey(p.kind)) return []
    const day = at(p.day)
    return legDays.has(day) || legDays.has(day - 1)
      ? [{ rule: 'heavy-legs-before-key-run', day: p.day, kind: p.kind }]
      : []
  })
}

// Costs, highest first. Only the first is a rule from the evidence; the rest order the choices
// that the rules leave open. [H]
const COST = {
  hard: 1000,
  // The 48 hours are part of the same evidence rule as the 24, so they outrank our own
  // preference to keep key runs apart.
  legs48h: 100,
  keyRunsAdjacent: 50,
  beforeLegs: 10,
  withLegLift: 8,
  withLift: 4,
  consecutive: 2,
} as const

function cost(
  days: readonly number[],
  kinds: readonly SessionKind[],
  lifts: ReadonlyMap<number, boolean>,
  first: number,
): number {
  let total = 0
  for (let i = 0; i < days.length; i++) {
    const day = days[i] ?? 0
    const kind = kinds[i] ?? 'easy'
    const legsOn = (offset: number) => lifts.get(day + offset) === true
    if (isKey(kind)) {
      if (legsOn(0) || legsOn(-1)) total += COST.hard
      else if (legsOn(-2)) total += COST.legs48h
    }
    if (legsOn(1)) total += COST.beforeLegs
    if (lifts.has(day)) total += legsOn(0) ? COST.withLegLift : COST.withLift
    for (let j = 0; j < i; j++) {
      if (Math.abs((days[j] ?? 0) - day) === 1)
        total += isKey(kind) && isKey(kinds[j] ?? 'easy') ? COST.keyRunsAdjacent : COST.consecutive
    }
    // Ties: the long run late in the week, everything else early.
    total += (kind === 'long' ? 6 - (day - first) : day - first) * 0.001
  }
  return total
}

const KEEP_ORDER: readonly SessionKind[] = ['long', 'quality', 'easy', 'cardio']

/**
 * Places the week's sessions on the open days: from `from` (default the week's first day) to
 * `until` (default its last). One session a day: when the open days run out, what does not fit
 * comes back in `unplaced`, easy runs before key runs, and is never stacked onto a day. Runs
 * are placed together, best total first; gym cardio then takes the days left. Lifts come back
 * as given.
 */
export function scheduleWeek(input: {
  weekStart: string
  from?: string
  until?: string
  lifts: readonly LiftDay[]
  sessions: readonly { kind: SessionKind }[]
}): { lifts: LiftDay[]; placed: Placement[]; unplaced: SessionKind[]; violations: Violation[] } {
  const first = at(input.weekStart)
  const open = Math.max(first, at(input.from ?? input.weekStart))
  const last = Math.min(first + 6, at(input.until ?? addDays(input.weekStart, 6)))
  const days = Array.from({ length: Math.max(0, last - open + 1) }, (_, i) => open + i)
  const lifts = new Map(input.lifts.map((l) => [at(l.day), l.legs]))
  // Keep as many sessions as there are open days, key runs first.
  const ranked = input.sessions
    .map((session, i) => ({ kind: session.kind, i }))
    .sort((a, b) => KEEP_ORDER.indexOf(a.kind) - KEEP_ORDER.indexOf(b.kind) || a.i - b.i)
  const kept = ranked.slice(0, days.length).sort((a, b) => a.i - b.i)
  const unplaced = ranked.slice(days.length).map((session) => session.kind)
  const runs = kept.filter((s) => s.kind !== 'cardio').map((s) => s.kind)
  const cardio = kept.filter((s) => s.kind === 'cardio').map((s) => s.kind)

  // Every assignment of runs to different open days; a week has few enough to try them all.
  let best: number[] = []
  let bestCost = Number.POSITIVE_INFINITY
  const pick: number[] = []
  const used = new Set<number>()
  const search = (i: number) => {
    if (i === runs.length) {
      const c = cost(pick, runs, lifts, first)
      if (c < bestCost - 1e-9) {
        bestCost = c
        best = [...pick]
      }
      return
    }
    for (const day of days) {
      if (used.has(day)) continue
      used.add(day)
      pick[i] = day
      search(i + 1)
      used.delete(day)
    }
    pick.length = i
  }
  search(0)

  const chosen = [...best]
  const kinds: SessionKind[] = [...runs]
  for (const kind of cardio) {
    let bestDay: number | null = null
    let least = Number.POSITIVE_INFINITY
    for (const day of days) {
      if (chosen.includes(day)) continue
      const c = cost([...chosen, day], [...kinds, kind], lifts, first)
      if (c < least - 1e-9) {
        least = c
        bestDay = day
      }
    }
    if (bestDay === null) continue
    chosen.push(bestDay)
    kinds.push(kind)
  }

  const placed = chosen
    .map((day, i): Placement => {
      const session = { kind: kinds[i] ?? 'easy', day: addDays(input.weekStart, day - first) }
      return { ...session, notes: placementNotes(input.lifts, session) }
    })
    .sort((a, b) => a.day.localeCompare(b.day))
  return { lifts: [...input.lifts], placed, unplaced, violations: checkWeek(input.lifts, placed) }
}
