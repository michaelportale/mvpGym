import type { Exercise, LoadMeans } from './exercise.ts'
import { defaultStep } from './increments.ts'
import { type MachineHistory, machineHistory } from './machine-history.ts'
import { flatSetReps, type ProgressionRecommendation, recommendProgression } from './progression.ts'
import type { ProgressionRule, RoutineItem } from './routine.ts'
import { REGISTER, type Register, type RuleId, ruleValue } from './science.ts'
import type { Unit } from './units.ts'
import {
  compareWorkouts,
  isDone,
  isFinished,
  loadKg,
  type SetLog,
  type Workout,
} from './workout.ts'

export type SuggestionItem = RoutineItem
export type SuggestionSet = SetLog
export type SuggestionWorkout = Workout

/** How the final-set RIR gate decided; null when the gate was not reached. */
export type EffortOutcome = 'passed' | 'held_low_rir' | 'unknown' | null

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

/**
 * The progression recommendation with the owner's C3 gates: a load increase needs every
 * prescribed set (both sides when per-side) done at one load, each at the top of the range, and a
 * final-set RIR of at least the register's cut-off. Applies to linear and double progression;
 * Triple and Greyskull follow their own rules (progression.ts).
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
): NextTimeRecommendation {
  const history = machineHistory(allWorkouts, exercise, {
    stationId: item.stationId ?? null,
    loadMeans,
  })
  const workouts = history.workouts
  const base = recommendProgression(item, exercise, workouts, register)
  const ruleIds: RuleId[] = ['rep-ranges']
  if (item.progression.kind === 'double') ruleIds.push('double-progression')
  const result = (
    rec: ProgressionRecommendation,
    extra: Partial<Omit<NextTimeRecommendation, keyof ProgressionRecommendation>> = {},
  ): NextTimeRecommendation => ({
    ...rec,
    effort: null,
    reviewSuggested: false,
    ruleIds,
    showLine: true,
    machine: history.from,
    ...extra,
  })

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
  // Triple and Greyskull carry their own cycle and deload; the C3 gates cover linear and double.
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
  if (finalRir < ruleValue('effort-gate', 'minFinalRir', register)) {
    return result(hold(top), { effort: 'held_low_rir' })
  }
  return result(base, { effort: 'passed' })
}
