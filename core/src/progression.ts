import type { Exercise, LoadKind } from './exercise.ts'
import { cleanNumber } from './increments.ts'
import {
  assertValidRoutineItem,
  type DeloadRule,
  type ProgressionRule,
  type RoutineItem,
} from './routine.ts'
import { REGISTER, type Register, ruleValue } from './science.ts'
import { daysBetween, easierLoad, reducedLoad, restartLoad, timeOff } from './time-off.ts'
import { convert, roundToIncrement } from './units.ts'
import {
  compareWorkouts,
  isDone,
  isFinished,
  type Load,
  loadKg,
  type SetLog,
  type Workout,
} from './workout.ts'

export type ProgressionDecision =
  | 'no_history'
  | 'hold'
  | 'increase_load'
  | 'increase_reps'
  | 'deload'

export interface ProgressionRecommendation {
  decision: ProgressionDecision
  load: Load | null
  targetReps: number
  targetSets: number
  /** Per-set rep targets, one per set; null marks an as-many-as-possible (AMRAP) set. */
  setReps: (number | null)[]
  /** Triple only: how many sets the current step of the cycle prescribes. */
  cycle?: { sets: number }
  consecutiveMisses: number
  previousLoad: Load | null
}

type FlatRecommendation = Omit<ProgressionRecommendation, 'setReps' | 'cycle'>

/** The same rep target on every set, as linear and double progression prescribe. */
export function flatSetReps(sets: number, reps: number): number[] {
  return Array.from({ length: sets }, () => reps)
}

const LOAD_EPSILON_KG = 1e-6

interface SessionSummary {
  startedAt: string
  refLoad: Load | null
  refKg: number | null
  weakestTopSetReps: number | null
  /** The fewest reps of any set, whatever its load. */
  weakestReps: number | null
  /** Reps of the last set logged at the reference load (Greyskull's AMRAP set). */
  lastReps: number | null
  metMin: boolean
  metMax: boolean
  /**
   * Fewer sets than planned, all of them good: the session was cut short, which says nothing
   * about the load. A set below the range is a miss however many sets followed it.
   */
  incomplete: boolean
}

function sameRefLoad(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return a === b
  return Math.abs(a - b) <= LOAD_EPSILON_KG
}

function eligibleWorkingSets(workout: Workout, exerciseId: string): SetLog[] {
  const result: SetLog[] = []
  for (const set of workout.sets) {
    if (!isDone(set) || set.kind !== 'working' || set.exerciseId !== exerciseId) continue
    if (set.reps === null || !Number.isInteger(set.reps) || set.reps < 0) continue
    if (set.load !== null && (!Number.isFinite(set.load.value) || set.load.value < 0)) continue
    result.push(set)
  }
  return pairsAsSets(result)
}

/**
 * A per-side pair is one set at the weaker side's reps, so one strong side never carries
 * progression. A right row pairs with its `parentId` left row, or else with the latest unpaired
 * left row before it. A half-logged pair is dropped.
 */
function pairsAsSets(sets: readonly SetLog[]): SetLog[] {
  const result: (SetLog | null)[] = []
  const lefts = new Map<string, number>() // left id -> index in result, while unpaired
  for (const set of sets) {
    if (set.side === 'left') {
      lefts.set(set.id, result.length)
      result.push(null) // filled when its right row arrives
    } else if (set.side === 'right') {
      const leftId =
        set.parentId && lefts.has(set.parentId) ? set.parentId : [...lefts.keys()].pop()
      const at = leftId === undefined ? undefined : lefts.get(leftId)
      const left = at === undefined ? undefined : sets.find((s) => s.id === leftId)
      if (at === undefined || left === undefined || left.reps === null || set.reps === null)
        continue
      result[at] = { ...left, reps: Math.min(left.reps, set.reps), rir: set.rir ?? left.rir }
      lefts.delete(leftId as string)
    } else result.push(set)
  }
  return result.filter((set): set is SetLog => set !== null)
}

function summarizeSession(
  startedAt: string,
  sets: readonly SetLog[],
  item: RoutineItem,
  loadKind: LoadKind,
): SessionSummary {
  let refLoad: Load | null = null
  let refKg: number | null = null

  for (const set of sets) {
    const kg = loadKg(set.load)
    if (set.load === null || kg === null) continue
    const isHarder =
      refKg === null ||
      (loadKind === 'assisted' ? kg < refKg - LOAD_EPSILON_KG : kg > refKg + LOAD_EPSILON_KG)
    if (isHarder) {
      refLoad = set.load
      refKg = kg
    }
  }

  const repsAtRef: number[] = []
  let lastReps: number | null = null
  for (const set of sets) {
    if (set.reps === null) continue
    if (refKg === null) {
      repsAtRef.push(set.reps)
    } else {
      const kg = loadKg(set.load)
      if (kg !== null && Math.abs(kg - refKg) <= LOAD_EPSILON_KG) {
        repsAtRef.push(set.reps)
      }
    }
    if (repsAtRef.length > 0) lastReps = repsAtRef[repsAtRef.length - 1] ?? null
  }

  repsAtRef.sort((a, b) => b - a)
  const weakestTopSetReps =
    repsAtRef.length >= item.targetSets ? (repsAtRef[item.targetSets - 1] ?? null) : null
  const metMin = weakestTopSetReps !== null && weakestTopSetReps >= item.reps.min
  const metMax = weakestTopSetReps !== null && weakestTopSetReps >= item.reps.max

  const incomplete =
    sets.length < item.targetSets && sets.every((set) => (set.reps ?? 0) >= item.reps.min)

  const weakestReps = sets.length > 0 ? Math.min(...sets.map((set) => set.reps ?? 0)) : null

  return {
    startedAt,
    refLoad,
    refKg,
    weakestTopSetReps,
    weakestReps,
    lastReps,
    metMin,
    metMax,
    incomplete,
  }
}

/**
 * One step from the load that was lifted, not to the next multiple of the step: 135 plus 10 is
 * 145. Only a load converted from the other unit is rounded, since that number was never on a bar.
 */
function stepHarder(
  previous: Load,
  step: Load,
  loadKind: LoadKind,
): { load: Load; changed: boolean } {
  const base = convert(previous.value, previous.unit, step.unit)
  const stepped = (value: number) =>
    previous.unit === step.unit ? cleanNumber(value) : roundToIncrement(value, step.value)
  if (loadKind === 'assisted') {
    if (base <= 0) {
      return { load: { value: 0, unit: step.unit }, changed: false }
    }
    const nextValue = Math.max(0, stepped(base - step.value))
    return { load: { value: nextValue, unit: step.unit }, changed: nextValue < base }
  }
  const nextValue = stepped(base + step.value)
  return { load: { value: nextValue, unit: step.unit }, changed: true }
}

function stepDeload(
  previous: Load,
  step: Load,
  deload: DeloadRule,
  loadKind: LoadKind,
): { load: Load; changed: boolean } {
  const base = convert(previous.value, previous.unit, step.unit)
  if (loadKind !== 'assisted' && base <= 0)
    return { load: { value: 0, unit: step.unit }, changed: false }
  const load = reducedLoad(previous, step, deload.factor * 100, loadKind)
  return { load, changed: loadKind === 'assisted' ? load.value > base : load.value < base }
}

/** Misses in a row at the last load. A long break ends the run: what came before it is old news. */
function countConsecutiveMisses(sessions: readonly SessionSummary[], register: Register): number {
  const last = sessions[sessions.length - 1]
  if (!last) return 0
  let count = 0
  for (let i = sessions.length - 1; i >= 0; i--) {
    const session = sessions[i]
    if (!session || session.metMin || !sameRefLoad(session.refKg, last.refKg)) break
    const after = sessions[i + 1]
    if (after && startsOver(daysBetween(session.startedAt, after.startedAt), register)) break
    if (!session.incomplete) count++ // an unfinished session neither adds a miss nor clears them
  }
  return count
}

const startsOver = (days: number, register: Register): boolean => {
  const { kind } = timeOff(days, register)
  return kind === 'ease' || kind === 'fresh'
}

function handleMiss(
  item: RoutineItem,
  exercise: Exercise,
  last: SessionSummary,
  consecutiveMisses: number,
  step: Load,
  deload: DeloadRule | null,
): FlatRecommendation {
  if (deload !== null && consecutiveMisses >= deload.afterMisses && last.refLoad !== null) {
    const deloaded = stepDeload(last.refLoad, step, deload, exercise.loadKind)
    if (deloaded.changed) {
      return {
        decision: 'deload',
        load: deloaded.load,
        targetReps: item.reps.min,
        targetSets: item.targetSets,
        consecutiveMisses,
        previousLoad: last.refLoad,
      }
    }
  }
  return {
    decision: 'hold',
    load: last.refLoad,
    targetReps: item.reps.min,
    targetSets: item.targetSets,
    consecutiveMisses,
    previousLoad: last.refLoad,
  }
}

export function recommendProgression(
  item: RoutineItem,
  exercise: Exercise,
  workouts: readonly Workout[],
  register: Register = REGISTER,
): ProgressionRecommendation {
  assertValidRoutineItem(item)
  if (exercise.id !== item.exerciseId) {
    throw new RangeError(
      `exercise.id (${exercise.id}) does not match item.exerciseId (${item.exerciseId})`,
    )
  }

  const ordered = workouts.filter(isFinished).sort(compareWorkouts)
  const rule = item.progression
  if (rule.kind === 'triple') return recommendTriple(item, rule, exercise, ordered, register)

  const sessions: SessionSummary[] = []
  for (const workout of ordered) {
    const sets = eligibleWorkingSets(workout, item.exerciseId)
    if (sets.length > 0) {
      sessions.push(summarizeSession(workout.startedAt, sets, item, exercise.loadKind))
    }
  }
  if (rule.kind === 'greyskull') return recommendGreyskull(item, rule, exercise, sessions, register)

  const flat = recommendFlat(item, exercise, sessions, register)
  return { ...flat, setReps: flatSetReps(flat.targetSets, flat.targetReps) }
}

function recommendFlat(
  item: RoutineItem,
  exercise: Exercise,
  sessions: readonly SessionSummary[],
  register: Register,
): FlatRecommendation {
  const last = sessions[sessions.length - 1]
  if (!last) {
    return {
      decision: 'no_history',
      load: null,
      targetReps: item.reps.min,
      targetSets: item.targetSets,
      consecutiveMisses: 0,
      previousLoad: null,
    }
  }

  if (item.progression.kind === 'none') {
    return {
      decision: 'hold',
      load: last.refLoad,
      targetReps: item.reps.min,
      targetSets: item.targetSets,
      consecutiveMisses: 0,
      previousLoad: last.refLoad,
    }
  }

  if (item.progression.kind !== 'linear' && item.progression.kind !== 'double') {
    throw new RangeError(`recommendFlat cannot handle progression ${item.progression.kind}`)
  }
  const { step, deload } = item.progression

  if (last.incomplete) {
    const reached = Math.min(item.reps.max, last.weakestReps ?? item.reps.min)
    return {
      decision: 'hold',
      load: last.refLoad,
      targetReps: item.progression.kind === 'double' ? reached : item.reps.min,
      targetSets: item.targetSets,
      consecutiveMisses: countConsecutiveMisses(sessions, register),
      previousLoad: last.refLoad,
    }
  }

  if (item.progression.kind === 'linear') {
    if (last.metMin) {
      if (last.refLoad === null) {
        return {
          decision: 'hold',
          load: null,
          targetReps: item.reps.min,
          targetSets: item.targetSets,
          consecutiveMisses: 0,
          previousLoad: null,
        }
      }
      const next = stepHarder(last.refLoad, step, exercise.loadKind)
      return {
        decision: next.changed ? 'increase_load' : 'hold',
        load: next.load,
        targetReps: item.reps.min,
        targetSets: item.targetSets,
        consecutiveMisses: 0,
        previousLoad: last.refLoad,
      }
    }
    return handleMiss(
      item,
      exercise,
      last,
      countConsecutiveMisses(sessions, register),
      step,
      deload,
    )
  }

  if (last.metMax) {
    if (last.refLoad === null) {
      return {
        decision: 'hold',
        load: null,
        targetReps: item.reps.max,
        targetSets: item.targetSets,
        consecutiveMisses: 0,
        previousLoad: null,
      }
    }
    const next = stepHarder(last.refLoad, step, exercise.loadKind)
    return {
      decision: next.changed ? 'increase_load' : 'hold',
      load: next.load,
      targetReps: next.changed ? item.reps.min : item.reps.max,
      targetSets: item.targetSets,
      consecutiveMisses: 0,
      previousLoad: last.refLoad,
    }
  }

  if (last.metMin) {
    const nextReps = Math.min(item.reps.max, (last.weakestTopSetReps ?? item.reps.min) + 1)
    return {
      decision: 'increase_reps',
      load: last.refLoad,
      targetReps: nextReps,
      targetSets: item.targetSets,
      consecutiveMisses: 0,
      previousLoad: last.refLoad,
    }
  }

  return handleMiss(item, exercise, last, countConsecutiveMisses(sessions, register), step, deload)
}

function recommendGreyskull(
  item: RoutineItem,
  rule: Extract<ProgressionRule, { kind: 'greyskull' }>,
  exercise: Exercise,
  sessions: readonly SessionSummary[],
  register: Register,
): ProgressionRecommendation {
  const target = item.reps.min
  const prescription = {
    targetReps: target,
    targetSets: item.targetSets,
    setReps: [...flatSetReps(item.targetSets - 1, target), null],
  }
  const last = sessions[sessions.length - 1]
  if (!last) {
    return {
      decision: 'no_history',
      load: null,
      consecutiveMisses: 0,
      previousLoad: null,
      ...prescription,
    }
  }
  if (last.incomplete) {
    return {
      decision: 'hold',
      load: last.refLoad,
      consecutiveMisses: countConsecutiveMisses(sessions, register),
      previousLoad: last.refLoad,
      ...prescription,
    }
  }
  if (!last.metMin) {
    const missed = handleMiss(
      item,
      exercise,
      last,
      countConsecutiveMisses(sessions, register),
      rule.step,
      rule.deload,
    )
    return { ...missed, ...prescription }
  }
  const doubled =
    (last.lastReps ?? 0) >=
    ruleValue('greyskull-progression', 'doubleAtMultiple', register) * target
  const steps = ruleValue(
    'greyskull-progression',
    doubled ? 'doubleSteps' : 'singleSteps',
    register,
  )
  let load = last.refLoad
  let changed = false
  for (let i = 0; i < steps && load !== null; i++) {
    const next = stepHarder(load, rule.step, exercise.loadKind)
    load = next.load
    changed ||= next.changed
  }
  return {
    decision: changed ? 'increase_load' : 'hold',
    load: changed ? load : last.refLoad,
    consecutiveMisses: 0,
    previousLoad: last.refLoad,
    ...prescription,
  }
}

interface TripleState {
  load: Load | null
  aims: number[]
  stalls: number
  /** Reps on the last set in the previous session at these aims; null after the sets change. */
  lastMoving: number | null
}

function sameLoad(a: Load | null, b: Load | null): boolean {
  return sameRefLoad(loadKg(a), loadKg(b))
}

/**
 * Triple progression: reps, then sets, then load. The cycle is replayed from history under the
 * item as it is now, so nothing is stored. A session outside the plan (another load, mixed
 * loads, or a set count outside base..ceiling, as after an edit) restarts the cycle at its load.
 */
function recommendTriple(
  item: RoutineItem,
  rule: Extract<ProgressionRule, { kind: 'triple' }>,
  exercise: Exercise,
  ordered: readonly Workout[],
  register: Register,
): ProgressionRecommendation {
  const { min, max } = item.reps
  const base = item.targetSets
  const ceiling = rule.maxSets ?? base
  const fresh = (load: Load | null): TripleState => ({
    load,
    aims: flatSetReps(base, min),
    stalls: 0,
    lastMoving: null,
  })
  const deload: DeloadRule = {
    afterMisses:
      rule.deload?.afterMisses ?? ruleValue('triple-progression', 'stallsBeforeDeload', register),
    factor: rule.deload?.factor ?? ruleValue('triple-progression', 'deloadPercent', register) / 100,
  }

  let state = fresh(null)
  let decision: ProgressionDecision = 'no_history'
  let previousLoad: Load | null = null
  let previousAt: string | null = null
  /** The plan after time off (`time-off`), or null when that changes nothing. */
  const afterBreak = (days: number): TripleState | null => {
    const off = timeOff(days, register)
    if (off.kind === 'normal') return null
    if (off.kind === 'repeat')
      return decision === 'increase_load'
        ? { load: previousLoad, aims: flatSetReps(ceiling, max), stalls: 0, lastMoving: null }
        : null
    if (off.kind === 'fresh' || previousLoad === null) return fresh(null)
    const restart = restartLoad(previousLoad, rule.step, off.percent, exercise, register)
    return fresh(
      decision === 'deload' && state.load
        ? easierLoad(restart, state.load, exercise.loadKind)
        : restart,
    )
  }
  for (const workout of ordered) {
    const sets = eligibleWorkingSets(workout, item.exerciseId)
    const first = sets[0]
    if (first === undefined) continue
    const load = first.load
    // A break changed what this session was asked to do. A load that follows the unchanged plan
    // was trained somewhere else in between, so nothing was eased then.
    const eased =
      previousAt === null ? null : afterBreak(daysBetween(previousAt, workout.startedAt))
    if (eased !== null && !sameLoad(load, state.load)) state = eased
    if (eased !== null) state = { ...state, stalls: 0 }
    previousLoad = load
    previousAt = workout.startedAt
    const planned = state
    const samePlan =
      sets.every((set) => sameLoad(set.load, load)) &&
      (planned.load === null || sameLoad(load, planned.load))
    // Cut short with every done set in the range: the cycle waits where it was.
    if (
      samePlan &&
      sets.length < planned.aims.length &&
      sets.every((set) => (set.reps ?? 0) >= min)
    ) {
      state = { ...state, load }
      decision = 'hold'
      continue
    }
    const onPlan = samePlan && sets.length <= ceiling
    if (!onPlan) {
      state = fresh(load)
      decision = 'hold'
      continue
    }

    const n = state.aims.length
    const reps = Array.from({ length: n }, (_, i) => sets[i]?.reps ?? 0)
    const moving = sets.length < n ? null : (reps[n - 1] ?? 0)
    if (state.aims.some((aim, i) => (reps[i] ?? 0) < aim)) {
      const progressed = state.lastMoving !== null && moving !== null && moving > state.lastMoving
      const stalls = progressed ? 0 : state.stalls + 1
      if (stalls >= deload.afterMisses && load !== null) {
        const reduced = stepDeload(load, rule.step, deload, exercise.loadKind)
        if (reduced.changed) {
          state = fresh(reduced.load)
          decision = 'deload'
          continue
        }
      }
      state = { ...state, load, stalls, lastMoving: moving ?? state.lastMoving }
      decision = 'hold'
      continue
    }

    if (!reps.every((r) => r >= max)) {
      state = {
        load,
        aims: state.aims.map((aim) => Math.min(max, aim + 1)),
        stalls: 0,
        lastMoving: moving,
      }
      decision = 'increase_reps'
    } else if (n < ceiling) {
      state = { load, aims: [...flatSetReps(n, max), min], stalls: 0, lastMoving: null }
      decision = 'increase_reps'
    } else {
      const raised = load === null ? null : stepHarder(load, rule.step, exercise.loadKind)
      if (raised?.changed) {
        state = fresh(raised.load)
        decision = 'increase_load'
      } else {
        state = { ...state, load, stalls: 0, lastMoving: moving }
        decision = 'hold'
      }
    }
  }

  return {
    decision,
    load: state.load,
    targetReps: Math.min(...state.aims),
    targetSets: state.aims.length,
    setReps: [...state.aims],
    cycle: { sets: state.aims.length },
    consecutiveMisses: state.stalls,
    previousLoad,
  }
}
