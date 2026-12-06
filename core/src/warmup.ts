import {
  cleanNumber,
  defaultBar,
  defaultStep,
  floorToStep,
  type MuscleGroup,
  muscleGroup,
} from './increments.ts'
import type { ExerciseLookup } from './prs.ts'
import { REGISTER, type Register, ruleValue } from './science.ts'
import { convert } from './units.ts'
import { isDone, type Load, type SetLog } from './workout.ts'

export interface WarmupSet {
  load: Load
  reps: number
}

/**
 * Warm-up sets before a working load, in the load's unit. `step` and `bar` are in that unit;
 * `bar: null` means no bar floor.
 */
export function warmupRamp(
  workLoad: Load | null,
  opts: { step: number; bar: number | null; register?: Register },
): WarmupSet[] {
  const register = opts.register ?? REGISTER
  if (!Number.isFinite(opts.step) || opts.step <= 0) {
    throw new RangeError(`step must be a finite number > 0, got ${opts.step}`)
  }
  if (workLoad === null || !(workLoad.value > 0)) return []
  const work = workLoad.value
  if (opts.bar !== null && work <= opts.bar) return []
  const reps = ruleValue('warmup-loads', 'reps', register)
  const ramp: WarmupSet[] = []
  for (const key of ['firstPercent', 'secondPercent']) {
    const percent = ruleValue('warmup-loads', key, register)
    let value = floorToStep((work * percent) / 100, opts.step)
    if (opts.bar !== null) value = Math.max(value, opts.bar)
    value = Math.min(value, work)
    if (value > 0) ramp.push({ load: { value, unit: workLoad.unit }, reps })
  }
  return ramp
}

/**
 * The ramp to offer on an exercise, or null when no warm-up prompt applies. `sessionSets` are in
 * session order; `drafts` maps set ids to unsaved loads that win over the row; `itemStep` is the
 * routine item's progression step, used when it shares the working load's unit. `userBar` is the
 * bar weight from synced settings (D4); it replaces the register's default bar for a barbell lift,
 * converted to the working unit and rounded up to the step, so the floor is never below the
 * physical bar.
 */
export function warmupPromptFor(
  sessionSets: readonly SetLog[],
  exerciseId: string,
  lookup: ExerciseLookup,
  drafts?: ReadonlyMap<string, Load | null>,
  itemStep?: Load | null,
  register: Register = REGISTER,
  userBar: Load | null = null,
): WarmupSet[] | null {
  const exercise = lookup(exerciseId)
  if (exercise === undefined || exercise.loadKind !== 'external') return null
  const group = muscleGroup(exercise)
  if (group === null || firstExerciseFor(sessionSets, group, lookup) !== exerciseId) return null

  const own = sessionSets.filter((set) => set.exerciseId === exerciseId)
  if (own.some((set) => set.kind === 'warmup')) return null
  const working = own.filter((set) => set.kind === 'working')
  if (working.some(isDone)) return null
  const first = working[0]
  if (first === undefined) return null
  const load = drafts?.has(first.id) ? (drafts.get(first.id) ?? null) : first.load
  if (load === null) return null

  const step =
    itemStep && itemStep.unit === load.unit
      ? itemStep.value
      : defaultStep(exercise, load.unit, register).value
  const registerBar = defaultBar(exercise, load.unit, register)
  const bar =
    registerBar === null || userBar === null
      ? registerBar
      : ceilToStep(convert(userBar.value, userBar.unit, load.unit), step)
  const ramp = warmupRamp(load, { step, bar, register })
  return ramp.length === 0 ? null : ramp
}

/** Rounds up to a whole number of steps, free of floating-point noise. */
function ceilToStep(value: number, step: number): number {
  return cleanNumber(Math.ceil(Number((value / step).toPrecision(12))) * step)
}

function firstExerciseFor(
  sets: readonly SetLog[],
  group: MuscleGroup,
  lookup: ExerciseLookup,
): string | null {
  for (const set of sets) {
    const exercise = lookup(set.exerciseId)
    if (exercise !== undefined && muscleGroup(exercise) === group) return set.exerciseId
  }
  return null
}
