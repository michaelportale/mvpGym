import type { Exercise, LoadKind } from './exercise.ts'
import { assertValidRoutineItem, type DeloadRule, type RoutineItem } from './routine.ts'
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
  consecutiveMisses: number
  previousLoad: Load | null
}

const LOAD_EPSILON_KG = 1e-6

interface SessionSummary {
  refLoad: Load | null
  refKg: number | null
  weakestTopSetReps: number | null
  metMin: boolean
  metMax: boolean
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
  return result
}

function summarizeSession(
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
  }

  repsAtRef.sort((a, b) => b - a)
  const weakestTopSetReps =
    repsAtRef.length >= item.targetSets ? (repsAtRef[item.targetSets - 1] ?? null) : null
  const metMin = weakestTopSetReps !== null && weakestTopSetReps >= item.reps.min
  const metMax = weakestTopSetReps !== null && weakestTopSetReps >= item.reps.max

  return { refLoad, refKg, weakestTopSetReps, metMin, metMax }
}

function stepHarder(
  previous: Load,
  step: Load,
  loadKind: LoadKind,
): { load: Load; changed: boolean } {
  const base = convert(previous.value, previous.unit, step.unit)
  if (loadKind === 'assisted') {
    if (base <= 0) {
      return { load: { value: 0, unit: step.unit }, changed: false }
    }
    const nextValue = Math.max(0, roundToIncrement(base - step.value, step.value))
    return { load: { value: nextValue, unit: step.unit }, changed: nextValue < base }
  }
  const nextValue = roundToIncrement(base + step.value, step.value)
  return { load: { value: nextValue, unit: step.unit }, changed: true }
}

function stepDeload(
  previous: Load,
  step: Load,
  deload: DeloadRule,
  loadKind: LoadKind,
): { load: Load; changed: boolean } {
  const base = convert(previous.value, previous.unit, step.unit)
  if (loadKind === 'assisted') {
    const raw = base === 0 ? step.value : base * (2 - deload.factor)
    let nextValue = roundToIncrement(raw, step.value)
    if (nextValue <= base) {
      nextValue = roundToIncrement(base + step.value, step.value)
    }
    return { load: { value: nextValue, unit: step.unit }, changed: nextValue > base }
  }
  if (base <= 0) {
    return { load: { value: 0, unit: step.unit }, changed: false }
  }
  let nextValue = Math.max(0, roundToIncrement(base * deload.factor, step.value))
  if (nextValue >= base) {
    nextValue = Math.max(0, roundToIncrement(base - step.value, step.value))
  }
  return { load: { value: nextValue, unit: step.unit }, changed: nextValue < base }
}

function countConsecutiveMisses(sessions: readonly SessionSummary[]): number {
  const last = sessions[sessions.length - 1]
  if (!last || last.metMin) return 0
  let count = 0
  for (let i = sessions.length - 1; i >= 0; i--) {
    const session = sessions[i]
    if (!session || session.metMin || !sameRefLoad(session.refKg, last.refKg)) break
    count++
  }
  return count
}

function handleMiss(
  item: RoutineItem,
  exercise: Exercise,
  last: SessionSummary,
  consecutiveMisses: number,
  step: Load,
  deload: DeloadRule | null,
): ProgressionRecommendation {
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
): ProgressionRecommendation {
  assertValidRoutineItem(item)
  if (exercise.id !== item.exerciseId) {
    throw new RangeError(
      `exercise.id (${exercise.id}) does not match item.exerciseId (${item.exerciseId})`,
    )
  }

  const ordered = workouts.filter(isFinished).sort(compareWorkouts)
  const sessions: SessionSummary[] = []
  for (const workout of ordered) {
    const sets = eligibleWorkingSets(workout, item.exerciseId)
    if (sets.length > 0) {
      sessions.push(summarizeSession(sets, item, exercise.loadKind))
    }
  }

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

  const { step, deload } = item.progression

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
    return handleMiss(item, exercise, last, countConsecutiveMisses(sessions), step, deload)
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

  return handleMiss(item, exercise, last, countConsecutiveMisses(sessions), step, deload)
}
