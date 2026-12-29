import type { Exercise, LoadMeans } from './exercise.ts'
import { defaultStep } from './increments.ts'
import { type MachineHistory, machineHistory } from './machine-history.ts'
import { flatSetReps, type ProgressionRecommendation, recommendProgression } from './progression.ts'
import type { ProgressionRule, Routine, RoutineItem } from './routine.ts'
import { REGISTER, type Register, type RuleId, ruleValue } from './science.ts'
import { daysBetween, restartLoad, timeOff } from './time-off.ts'
import type { Unit } from './units.ts'
import {
  compareWorkouts,
  isDone,
  isFinished,
  type Load,
  loadKg,
  type SetLog,
  type Workout,
} from './workout.ts'

export type SuggestionItem = RoutineItem
export type SuggestionSet = SetLog
export type SuggestionWorkout = Workout

/** How hard the final set was when the load goes up, for the words beside it; null otherwise. */
export type EffortOutcome = 'passed' | 'near_failure' | 'unknown' | null

export interface NextTimeRecommendation extends ProgressionRecommendation {
  effort: EffortOutcome
  reviewSuggested: boolean
  ruleIds: RuleId[]
  /** False when no "Next time" line is shown: no history, progression none or an intensifier. */
  showLine: boolean
  /**
   * Step 3e: where the history came from when the item has a station: `same` is that station's
   * own sets, `different` is the exercise's other history because the station has none yet.
   */
  machine: MachineHistory['from']
  /** Days since the lift was last trained, when that changed the prescription; else null. */
  layoffDays: number | null
}

const LOAD_EPSILON_KG = 1e-6

/** Default progression for a new routine item: double progression on the default step. */
export function defaultProgression(
  exercise: Pick<Exercise, 'primary'>,
  unit: Unit,
): ProgressionRule {
  return { kind: 'double', step: defaultStep(exercise, unit), deload: null }
}

function lastSessionSets(
  workouts: readonly SuggestionWorkout[],
  exerciseId: string,
): SuggestionSet[] {
  const ordered = workouts.filter(isFinished).sort(compareWorkouts)
  for (let i = ordered.length - 1; i >= 0; i--) {
    const sets = (ordered[i]?.sets ?? []).filter(
      (set) =>
        isDone(set) &&
        set.kind === 'working' &&
        set.exerciseId === exerciseId &&
        set.reps !== null &&
        Number.isInteger(set.reps) &&
        set.reps >= 0,
    )
    if (sets.length > 0) return sets
  }
  return []
}

type Reps = RoutineItem['reps']

/** One item's place among the items of its routine that use the same exercise. */
export interface RoutineSlot {
  /** Null outside a routine: only the reps then say which history is comparable. */
  routineId: string | null
  /** Planned sets of the same exercise before this item. */
  offset: number
  /** Which of `ranges` is this item's. */
  index: number
  /** The rep range of each of the routine's items with this exercise, in order. */
  ranges: readonly Reps[]
}

export function routineSlot(routine: Pick<Routine, 'id' | 'items'>, itemId: string): RoutineSlot {
  const exerciseId = routine.items.find((item) => item.id === itemId)?.exerciseId
  const same = routine.items.filter((item) => item.exerciseId === exerciseId)
  const index = Math.max(
    0,
    same.findIndex((item) => item.id === itemId),
  )
  return {
    routineId: routine.id,
    offset: same.slice(0, index).reduce((sum, item) => sum + item.targetSets, 0),
    index,
    ranges: same.map((item) => item.reps),
  }
}

/** 1 to 5, 6 to 12, 13 and up: loads compare within a band, not across. */
const repBand = (reps: number): number => (reps <= 5 ? 0 : reps <= 12 ? 1 : 2)

/** Reps in the range, or in the band its middle falls in. */
const comparable = (reps: number, range: Reps): boolean =>
  (reps >= range.min && reps <= range.max) || repBand(reps) === repBand((range.min + range.max) / 2)

const isCounted = (set: SetLog, exerciseId: string): boolean =>
  set.exerciseId === exerciseId && set.kind === 'working' && isDone(set) && set.reps !== null

/**
 * The exercise's done sets in runs: a run ends at another exercise or another load. In a superset
 * each round is a run of its own.
 */
function runsOf(workout: SuggestionWorkout, exerciseId: string): SetLog[][] {
  const runs: SetLog[][] = []
  let last: SetLog | null = null
  for (const set of workout.sets) {
    const counted = isCounted(set, exerciseId)
    if (counted) {
      const run = runs[runs.length - 1]
      if (run && last && sameKg(last.load, set.load)) run.push(set)
      else runs.push([set])
    }
    if (counted || set.exerciseId !== exerciseId) last = counted ? set : null
  }
  return runs
}

const sameKg = (a: Load | null, b: Load | null): boolean => {
  const [x, y] = [loadKg(a), loadKg(b)]
  return x === null || y === null ? x === y : Math.abs(x - y) <= LOAD_EPSILON_KG
}

const middleReps = (run: readonly SetLog[]): number => {
  const reps = run.map((set) => set.reps ?? 0).sort((a, b) => a - b)
  return reps[Math.floor(reps.length / 2)] ?? 0
}

const distance = (reps: number, range: Reps): number =>
  Math.max(range.min - reps, reps - range.max, 0)

/** Which item each run was the work of; null when its reps do not say. */
function itemsOfRuns(runs: readonly SetLog[][], ranges: readonly Reps[]): (number | null)[] {
  const reps = runs.map(middleReps)
  if (runs.length === ranges.length) {
    // Every block seems to be there. They were done as planned unless another order fits better.
    // Falling short of a range is a miss; going past it means the run was another block's.
    const total = (items: readonly number[]) =>
      items.reduce((sum, item, at) => {
        const range = ranges[item]
        const done = reps[at] ?? 0
        return sum + (range === undefined || done > range.max ? Infinity : distance(done, range))
      }, 0)
    const planned = ranges.map((_, i) => i)
    const runsByReps = [...planned].sort((a, b) => (reps[a] ?? 0) - (reps[b] ?? 0))
    const itemsByReps = [...planned].sort((a, b) => (ranges[a]?.min ?? 0) - (ranges[b]?.min ?? 0))
    const reordered = planned.map((at) => itemsByReps[runsByReps.indexOf(at)] ?? at)
    const best = total(planned) <= total(reordered) ? planned : reordered
    if (Number.isFinite(total(best))) return best
  }
  const lowest = Math.min(...ranges.map((range) => range.min))
  const highest = Math.max(...ranges.map((range) => range.max))
  return reps.map((done) => {
    const gaps = ranges.map((range) => distance(done, range))
    const least = Math.min(...gaps)
    // Between two ranges it could be a short set of one or a long set of the other.
    if (least > 0 && done > lowest && done < highest) return null
    return gaps.filter((gap) => gap === least).length === 1 ? gaps.indexOf(least) : null
  })
}

/**
 * The sets of a workout that were this item's work. A logged set does not say which item it was
 * for, and blocks get skipped, reordered and edited away, so its reps decide (`itemsOfRuns`). A run
 * that fits no single item is left out: an older load is safer than another item's.
 */
function slotSets(workout: SuggestionWorkout, item: SuggestionItem, slot: RoutineSlot): SetLog[] {
  const runs = runsOf(workout, item.exerciseId)
  if (slot.ranges.length <= 1) {
    // Sets at the working load count even when their reps fell short; other work is left out.
    const own = runs.filter((run) => comparable(middleReps(run), item.reps))
    if (own.length === 0) return runs.flat()
    return runs
      .filter((run) => own.some((mine) => sameKg(mine[0]?.load ?? null, run[0]?.load ?? null)))
      .flat()
  }
  const items = itemsOfRuns(runs, slot.ranges)
  return runs.filter((_, at) => items[at] === slot.index).flat()
}

const withSets = (
  workouts: readonly SuggestionWorkout[],
  setsOf: (workout: SuggestionWorkout) => SetLog[],
): SuggestionWorkout[] =>
  workouts.flatMap((workout) => {
    const sets = isFinished(workout) ? setsOf(workout) : []
    return sets.length === 0 ? [] : [{ ...workout, sets }]
  })

const ownSessions = (
  workouts: readonly SuggestionWorkout[],
  item: SuggestionItem,
  slot: RoutineSlot,
) =>
  slot.routineId === null
    ? []
    : withSets(
        workouts.filter((workout) => workout.routineId === slot.routineId),
        (workout) => slotSets(workout, item, slot),
      )

const comparableSessions = (workouts: readonly SuggestionWorkout[], item: SuggestionItem) =>
  withSets(workouts, (workout) =>
    workout.sets.filter(
      (set) => isCounted(set, item.exerciseId) && comparable(set.reps ?? 0, item.reps),
    ),
  )

/**
 * The sessions an item progresses from. Heavy fives and light twelves of one lift are different
 * work, so it reads its own sets in its own routine, or, before it has been trained there, any
 * sets at comparable reps. Neither: no history, because a load from other reps would mislead.
 */
function slotHistory(
  workouts: readonly SuggestionWorkout[],
  item: SuggestionItem,
  slot: RoutineSlot,
): SuggestionWorkout[] {
  const own = ownSessions(workouts, item, slot)
  return own.length > 0 ? own : comparableSessions(workouts, item)
}

/**
 * Whole days since work like the item's was last done: its own sets, or any at comparable reps, on
 * any machine. Workouts dated after `now` do not count.
 */
function daysOff(
  workouts: readonly SuggestionWorkout[],
  item: SuggestionItem,
  slot: RoutineSlot | undefined,
  now: string,
): number {
  const past = workouts.filter((workout) => Date.parse(workout.startedAt) <= Date.parse(now))
  const sessions = [
    ...comparableSessions(past, item),
    ...(slot ? ownSessions(past, item, slot) : []),
  ]
  return sessions.length === 0
    ? 0
    : Math.min(...sessions.map((workout) => daysBetween(workout.startedAt, now)))
}

/** The prescription after time away from the lift (rule `time-off`). */
function afterTimeOff(
  next: NextTimeRecommendation,
  item: SuggestionItem,
  exercise: Exercise,
  days: number,
  register: Register,
): NextTimeRecommendation {
  const off = timeOff(days, register)
  if (off.kind === 'normal') return next
  // Without a rule (`none`) and in a pyramid the loads are the owner's own, so they stay.
  if (next.decision === 'no_history' || !('step' in item.progression)) return next
  const changed: Pick<NextTimeRecommendation, 'layoffDays' | 'ruleIds' | 'effort'> = {
    layoffDays: days,
    ruleIds: [...next.ruleIds, 'time-off'],
    effort: null,
  }
  const rule = item.progression
  const plan = (sets: number, reps: number) => ({
    targetReps: reps,
    targetSets: sets,
    setReps: flatSetReps(sets, reps).map((target, i) =>
      rule.kind === 'greyskull' && i === sets - 1 ? null : target,
    ),
    ...(next.cycle && { cycle: { sets } }),
  })
  if (off.kind === 'repeat') {
    if (next.decision !== 'increase_load') return next
    const top = rule.kind === 'double' || rule.kind === 'triple' ? item.reps.max : item.reps.min
    const sets = rule.kind === 'triple' ? (rule.maxSets ?? item.targetSets) : item.targetSets
    return { ...next, ...changed, ...plan(sets, top), decision: 'hold', load: next.previousLoad }
  }
  const start = {
    ...plan(item.targetSets, item.reps.min),
    consecutiveMisses: 0,
    reviewSuggested: false,
  }
  if (off.kind === 'fresh')
    return { ...next, ...changed, ...start, decision: 'no_history', load: null, showLine: false }
  const previous = next.previousLoad
  const load = previous && restartLoad(previous, rule.step, off.percent, exercise, register)
  const eased = previous !== null && load !== null && !sameKg(previous, load)
  return { ...next, ...changed, ...start, decision: eased ? 'deload' : 'hold', load }
}

/**
 * The progression recommendation: a load increase needs every prescribed set (both sides when
 * per-side) done at one load, each at the top of the range. How hard the last set was changes the
 * words, never the load. Applies to linear and double progression; Triple and Greyskull follow
 * their own rules (progression.ts).
 *
 * `context.slot` narrows the history to the item's own (`slotHistory`), and `context.now` eases
 * the load after time off. Without them all history counts and no time has passed.
 *
 * Step 3e: an item with a station reads only that exercise's sets at that station
 * (`machineHistory`); `loadMeans` is the meaning a set at the station is logged under, which
 * keeps the fallback to other machines from reading a load under another meaning.
 */
export function recommendNextTime(
  item: SuggestionItem,
  exercise: Exercise,
  allWorkouts: readonly SuggestionWorkout[],
  register: Register = REGISTER,
  loadMeans?: LoadMeans | null,
  context: { slot?: RoutineSlot; now?: string } = {},
): NextTimeRecommendation {
  const { slot, now } = context
  const history = machineHistory(allWorkouts, exercise, {
    stationId: item.stationId ?? null,
    loadMeans,
  })
  const workouts = slot ? slotHistory(history.workouts, item, slot) : history.workouts
  const base = recommendProgression(item, exercise, workouts, register)
  const ruleIds: RuleId[] = ['rep-ranges']
  if (item.progression.kind === 'double') ruleIds.push('double-progression')
  const result = (
    rec: ProgressionRecommendation,
    extra: Partial<Omit<NextTimeRecommendation, keyof ProgressionRecommendation>> = {},
  ): NextTimeRecommendation => {
    const next: NextTimeRecommendation = {
      ...rec,
      effort: null,
      reviewSuggested: false,
      ruleIds,
      showLine: true,
      machine: history.from,
      layoffDays: null,
      ...extra,
    }
    if (now === undefined) return next
    return afterTimeOff(next, item, exercise, daysOff(allWorkouts, item, slot, now), register)
  }

  if (item.intensifier) {
    return result(
      {
        decision: base.decision === 'no_history' ? 'no_history' : 'hold',
        load: base.previousLoad,
        targetReps: item.reps.min,
        targetSets: item.targetSets,
        setReps: flatSetReps(item.targetSets, item.reps.min),
        consecutiveMisses: 0,
        previousLoad: base.previousLoad,
      },
      { showLine: false },
    )
  }
  if (base.decision === 'no_history' || item.progression.kind === 'none') {
    return result(base, { showLine: false })
  }
  // Triple and Greyskull carry their own cycle and deload; the checks below cover linear and double.
  if (item.progression.kind === 'triple' || item.progression.kind === 'greyskull') {
    ruleIds.push(`${item.progression.kind}-progression`)
    return result(base)
  }

  if (base.decision === 'deload') {
    ruleIds.push('deload-after-misses')
    return result(base)
  }
  if (base.decision === 'hold' && item.progression.deload === null) {
    const reviewSuggested =
      base.consecutiveMisses >= ruleValue('deload-after-misses', 'reviewAfterMisses', register)
    if (reviewSuggested) ruleIds.push('deload-after-misses')
    return result(base, { reviewSuggested })
  }
  if (base.decision !== 'increase_load') return result(base)

  const sets = lastSessionSets(workouts, item.exerciseId)
  const perSide = sets.some((set) => set.side === 'left' || set.side === 'right')
  const expectedRows = item.targetSets * (perSide ? 2 : 1)
  const top = item.progression.kind === 'double' ? item.reps.max : item.reps.min
  const firstKg = loadKg(sets[0]?.load ?? null)
  const oneLoad = sets.every((set) => {
    const kg = loadKg(set.load)
    return kg === null || firstKg === null
      ? kg === firstKg
      : Math.abs(kg - firstKg) <= LOAD_EPSILON_KG
  })
  const allTop = sets.every((set) => (set.reps ?? 0) >= top)
  const hold = (targetReps: number): ProgressionRecommendation => ({
    ...base,
    decision: 'hold',
    load: base.previousLoad,
    targetReps,
    setReps: flatSetReps(base.targetSets, targetReps),
  })

  if (sets.length < expectedRows || !oneLoad || !allTop) {
    const weakest = Math.min(...sets.map((set) => set.reps ?? 0))
    const targetReps =
      item.progression.kind === 'double' ? Math.min(top, weakest + 1) : item.reps.min
    return result(hold(targetReps))
  }

  ruleIds.push('effort-gate')
  const finalRir = sets[sets.length - 1]?.rir ?? null
  if (finalRir === null) return result(base, { effort: 'unknown' })
  const nearFailure = finalRir < ruleValue('effort-gate', 'minFinalRir', register)
  return result(base, { effort: nearFailure ? 'near_failure' : 'passed' })
}
