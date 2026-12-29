import type { Exercise, LoadMeans } from './exercise.ts'
import { cleanNumber, defaultStep } from './increments.ts'
import { type MachineHistory, machineHistory } from './machine-history.ts'
import { flatSetReps, type ProgressionRecommendation, recommendProgression } from './progression.ts'
import type { ProgressionRule, Routine, RoutineItem } from './routine.ts'
import { REGISTER, type Register, type RuleId, ruleValue } from './science.ts'
import { convert, type Unit } from './units.ts'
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

/** One item's place among the items of its routine that use the same exercise. */
export interface RoutineSlot {
  /** Null outside a routine: only the rep band then says which history is comparable. */
  routineId: string | null
  /** Planned sets of the same exercise before this item. */
  offset: number
  /** Which of the routine's `count` items with this exercise it is. */
  index: number
  count: number
}

export function routineSlot(routine: Pick<Routine, 'id' | 'items'>, itemId: string): RoutineSlot {
  const at = routine.items.findIndex((item) => item.id === itemId)
  const exerciseId = routine.items[at]?.exerciseId
  const same = routine.items.filter((item) => item.exerciseId === exerciseId)
  const index = Math.max(
    0,
    same.findIndex((item) => item.id === itemId),
  )
  const offset = same.slice(0, index).reduce((sum, item) => sum + item.targetSets, 0)
  return { routineId: routine.id, offset, index, count: Math.max(1, same.length) }
}

/** The sets of a workout that belong to the slot, when its routine repeats the exercise. */
function slotSets(workout: SuggestionWorkout, item: SuggestionItem, slot: RoutineSlot): SetLog[] {
  const mine = workout.sets.filter((set) => set.exerciseId === item.exerciseId)
  if (slot.count === 1) return mine
  // Blocks with another exercise between them are told apart by that, so an extra or a skipped
  // set in one does not shift the next. Blocks side by side are cut at the planned set counts.
  const blocks: SetLog[][] = []
  workout.sets.forEach((set, i) => {
    if (set.exerciseId !== item.exerciseId) return
    if (i === 0 || workout.sets[i - 1]?.exerciseId !== item.exerciseId) blocks.push([])
    blocks[blocks.length - 1]?.push(set)
  })
  if (blocks.length === slot.count) return blocks[slot.index] ?? []
  const end =
    slot.index === slot.count - 1 ? Number.POSITIVE_INFINITY : slot.offset + item.targetSets
  let working = 0
  return mine.filter((set) => {
    if (set.kind === 'working' && set.side !== 'right') working++
    return working > slot.offset && working <= end
  })
}

/** 1 to 5, 6 to 12, 13 and up: loads compare within a band, not across. */
const repBand = (reps: number): number => (reps <= 5 ? 0 : reps <= 12 ? 1 : 2)

const isCounted = (set: SetLog, exerciseId: string): boolean =>
  set.exerciseId === exerciseId && set.kind === 'working' && isDone(set) && set.reps !== null

function inRepBand(workout: SuggestionWorkout, item: SuggestionItem): boolean {
  const low = repBand(item.reps.min)
  const high = repBand(item.reps.max)
  return workout.sets.some((set) => {
    if (!isCounted(set, item.exerciseId)) return false
    const band = repBand(set.reps ?? 0)
    return band >= low && band <= high
  })
}

/**
 * The sessions an item progresses from. Heavy fives and light twelves of one lift are different
 * work, so it reads its own place in its own routine, or, before it has been trained there, any
 * session in its rep band. Neither: no history, because a load from other reps would mislead.
 */
function slotHistory(
  workouts: readonly SuggestionWorkout[],
  item: SuggestionItem,
  slot: RoutineSlot,
): SuggestionWorkout[] {
  if (slot.routineId !== null) {
    const own = workouts
      .filter((workout) => workout.routineId === slot.routineId)
      .map((workout) => ({ ...workout, sets: slotSets(workout, item, slot) }))
    if (own.some((w) => isFinished(w) && w.sets.some((set) => isCounted(set, item.exerciseId))))
      return own
  }
  return workouts.filter((workout) => inRepBand(workout, item))
}

const DAY_MS = 86_400_000

/** Whole days since the item's work, in its routine or its rep band, was last done. */
function daysOff(
  workouts: readonly SuggestionWorkout[],
  item: SuggestionItem,
  slot: RoutineSlot | undefined,
  now: string,
): number {
  const last = workouts
    .filter(
      (workout) =>
        isFinished(workout) &&
        (inRepBand(workout, item) ||
          (slot !== undefined &&
            slot.routineId !== null &&
            workout.routineId === slot.routineId &&
            workout.sets.some((set) => isCounted(set, item.exerciseId)))),
    )
    .reduce((latest, workout) => Math.max(latest, Date.parse(workout.startedAt)), 0)
  return last === 0 ? 0 : Math.floor((Date.parse(now) - last) / DAY_MS)
}

/** `load` made easier to `percent` of the work, by whole steps so that it stays loadable. */
function easedLoad(load: Load, step: Load, percent: number, exercise: Exercise): Load {
  const value = convert(load.value, load.unit, step.unit)
  const steps = Math.ceil(Number(((value * (1 - percent / 100)) / step.value).toPrecision(12)))
  const eased =
    exercise.loadKind === 'assisted' ? value + steps * step.value : value - steps * step.value
  return eased > 0 ? { value: cleanNumber(eased), unit: step.unit } : load
}

/** The prescription after time away from the lift (rule `time-off`). */
function afterTimeOff(
  next: NextTimeRecommendation,
  item: SuggestionItem,
  exercise: Exercise,
  days: number,
  register: Register,
): NextTimeRecommendation {
  const value = (key: string) => ruleValue('time-off', key, register)
  if (days <= value('normalDays')) return next
  if (next.decision === 'no_history' || !('step' in item.progression)) return next
  const changed: Pick<NextTimeRecommendation, 'layoffDays' | 'ruleIds' | 'effort'> = {
    layoffDays: days,
    ruleIds: [...next.ruleIds, 'time-off'],
    effort: null,
  }
  if (days <= value('repeatDays')) {
    if (next.decision !== 'increase_load') return next
    const { kind } = item.progression
    const reps = kind === 'double' || kind === 'triple' ? item.reps.max : item.reps.min
    return {
      ...next,
      ...changed,
      decision: 'hold',
      load: next.previousLoad,
      targetReps: reps,
      setReps: next.setReps.map((target) => (target === null ? null : reps)),
    }
  }
  const sets = item.targetSets
  const start = {
    targetReps: item.reps.min,
    targetSets: sets,
    setReps: flatSetReps(sets, item.reps.min).map((reps, i) =>
      item.progression.kind === 'greyskull' && i === sets - 1 ? null : reps,
    ),
    consecutiveMisses: 0,
    reviewSuggested: false,
    ...(next.cycle && { cycle: { sets } }),
  }
  if (days > value('freshDays'))
    return { ...next, ...changed, ...start, decision: 'no_history', load: null, showLine: false }
  const percent =
    days <= value('shortDays')
      ? value('shortPercent')
      : days <= value('mediumDays')
        ? value('mediumPercent')
        : days <= value('longDays')
          ? value('longPercent')
          : value('oldPercent')
  const previous = next.previousLoad
  return {
    ...next,
    ...changed,
    ...start,
    decision: previous === null ? 'hold' : 'deload',
    load: previous && easedLoad(previous, item.progression.step, percent, exercise),
  }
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
    return afterTimeOff(next, item, exercise, daysOff(history.workouts, item, slot, now), register)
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
