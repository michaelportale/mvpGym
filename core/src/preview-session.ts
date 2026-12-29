// What the app will prescribe next for a routine, with where each number comes from. Agents
// read this instead of the stored routine, which omits progression and history.

import type { ProgressionDecision } from './progression.ts'
import type { ExerciseLookup } from './prs.ts'
import type { Routine } from './routine.ts'
import type { RuleId } from './science.ts'
import { type PlannedSet, planSession } from './session-plan.ts'
import type { EffortOutcome } from './suggestions.ts'
import { type Load, loadKg, type Workout } from './workout.ts'

/**
 * `routine`: the stored routine (rep range, pyramid target, set count, or no load yet).
 * `history`: carried over from the last session unchanged.
 * `progression`: chosen by the item's progression rule from history.
 */
export type NumberSource = 'history' | 'progression' | 'routine'

export interface PreviewSet extends PlannedSet {
  /** The load in kg, or null when there is none. */
  loadKg: number | null
  loadSource: NumberSource
  repsSource: NumberSource
}

export interface PreviewExercise {
  itemId: string
  exerciseId: string
  name: string
  decision: ProgressionDecision
  effort: EffortOutcome
  reviewSuggested: boolean
  ruleIds: RuleId[]
  /** Days off that eased this prescription, or null. */
  layoffDays: number | null
  /** Where the number of logical sets (pairs count once) comes from. */
  setCountSource: NumberSource
  sets: PreviewSet[]
}

const EPSILON_KG = 1e-6

function sameLoad(a: Load | null, b: Load | null): boolean {
  const aKg = loadKg(a)
  const bKg = loadKg(b)
  return aKg === null || bKg === null ? aKg === bKg : Math.abs(aKg - bKg) <= EPSILON_KG
}

/** The session `planSession` plans, each set labelled with the source of its load and reps. */
export function previewSession(
  routine: Routine,
  exercises: ExerciseLookup,
  workouts: readonly Workout[],
  now?: string,
  meansOf?: Parameters<typeof planSession>[3],
): PreviewExercise[] {
  return planSession(routine, exercises, workouts, meansOf, now).map(
    ({ item, recommendation, sets }) => {
      const exercise = exercises(item.exerciseId)
      const logical = sets.filter((set) => set.side !== 'right')
      const fixedReps =
        item.pyramid !== null && item.pyramid !== undefined
          ? true
          : recommendation.decision === 'no_history' ||
            item.progression.kind === 'none' ||
            // Linear progression moves only the load; its reps are always the range's minimum.
            item.progression.kind === 'linear' ||
            (item.intensifier ?? null) !== null
      const loadSource = (set: PlannedSet, logicalIndex: number): NumberSource => {
        if (item.pyramid) {
          const target = item.pyramid[logicalIndex]?.load ?? null
          return set.load !== null && !sameLoad(set.load, target) ? 'history' : 'routine'
        }
        if (set.load === null || recommendation.decision === 'no_history') return 'routine'
        return sameLoad(set.load, recommendation.previousLoad) ? 'history' : 'progression'
      }
      let index = -1
      return {
        itemId: item.id,
        exerciseId: item.exerciseId,
        name: exercise?.name ?? item.exerciseId,
        decision: recommendation.decision,
        effort: recommendation.effort,
        reviewSuggested: recommendation.reviewSuggested,
        ruleIds: recommendation.ruleIds,
        layoffDays: recommendation.layoffDays,
        setCountSource: logical.length === item.targetSets ? 'routine' : 'progression',
        sets: sets.map((set) => {
          if (set.side !== 'right') index++
          return {
            ...set,
            loadKg: loadKg(set.load),
            loadSource: loadSource(set, index),
            repsSource: fixedReps ? 'routine' : 'progression',
          }
        }),
      }
    },
  )
}
