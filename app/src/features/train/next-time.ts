// "Next time" lines after Finish (session spec S10, owner decision D3). Core's recommendNextTime
// holds every rule (how hard the last set was for linear and double, review after
// misses, no line for none, intensifiers or no history); this module picks the items and words.
import {
  type EffortOutcome,
  isDone,
  type Load,
  type LoadBasis,
  type ProgressionDecision,
  type RowReader,
  type RuleId,
  recommendNextTime,
  routineSlot,
} from '@mvpgym/core'
import {
  itemsHere,
  lookupOf,
  plannedBasis,
  plannedMeans,
  routinesOf,
  workoutsOf,
} from './session-model.ts'

export interface NextTimeLine {
  itemId: string
  exerciseId: string
  exerciseName: string
  load: Load | null
  /** Step 3d: what that load is at the item's station. */
  basis: LoadBasis | null
  reps: number
  sets: number
  decision: ProgressionDecision
  effort: EffortOutcome
  reviewSuggested: boolean
  /** Step 3e: `different` when the load comes from another machine than the item's station. */
  machine: 'same' | 'different' | null
  /** The register entry the line's Why? opens (S11). */
  why: RuleId
}

/**
 * One line per routine item that progresses and was trained in this workout, in routine order.
 * The next session plans from the same recommendation, so it opens at this load and these reps.
 */
export function nextTimeLines(view: RowReader, workoutId: string): NextTimeLine[] {
  const workouts = workoutsOf(view)
  const workout = workouts.find((w) => w.id === workoutId)
  if (workout === undefined || workout.routineId === null) return []
  const routine = routinesOf(view).find((r) => r.id === workout.routineId)
  if (routine === undefined) return []
  const lookup = lookupOf(view)
  const trained = new Set(
    workout.sets.filter((set) => set.kind === 'working' && isDone(set)).map((s) => s.exerciseId),
  )
  const means = plannedMeans(view)
  const seen = new Set<string>()
  const lines: NextTimeLine[] = []
  // The next session links an item's station only at that station's gym, so plan the same way.
  for (const item of itemsHere(view, routine.items)) {
    // A repeated exercise gets one line, from its first item.
    if (!trained.has(item.exerciseId) || seen.has(item.exerciseId)) continue
    seen.add(item.exerciseId)
    const exercise = lookup(item.exerciseId)
    if (exercise === undefined) continue
    const rec = recommendNextTime(item, exercise, workouts, undefined, means(item), {
      slot: routineSlot(routine, item.id),
    })
    if (!rec.showLine) continue
    lines.push({
      itemId: item.id,
      exerciseId: item.exerciseId,
      exerciseName: exercise.name,
      load: rec.load,
      basis: plannedBasis(view, exercise, item.stationId),
      reps: rec.targetReps,
      sets: rec.targetSets,
      decision: rec.decision,
      effort: rec.effort,
      reviewSuggested: rec.reviewSuggested,
      machine: rec.machine,
      why: whyFor(rec.decision, rec.effort, rec.reviewSuggested, rec.ruleIds),
    })
  }
  return lines
}

function whyFor(
  decision: ProgressionDecision,
  effort: EffortOutcome,
  review: boolean,
  ruleIds: readonly RuleId[],
): RuleId {
  if (decision === 'deload' || review) return 'deload-after-misses'
  if (effort !== null) return 'effort-gate'
  return ruleIds[ruleIds.length - 1] ?? 'rep-ranges'
}

/** Why the line says what it says, in plain words. It never claims an effort it did not see. */
export function nextTimeReason(
  line: Pick<NextTimeLine, 'decision' | 'effort' | 'reviewSuggested'> &
    Partial<Pick<NextTimeLine, 'machine'>>,
): string {
  const reason = progressionReason(line)
  // Step 3e: the item's station has no history of its own, so this came from another machine.
  return line.machine === 'different' ? `${reason} From a different machine.` : reason
}

function progressionReason(
  line: Pick<NextTimeLine, 'decision' | 'effort' | 'reviewSuggested'>,
): string {
  if (line.decision === 'deload') return 'Lighter after repeated misses.'
  if (line.reviewSuggested)
    return 'Below the range twice in a row. Worth a review; the load is never cut on its own.'
  if (line.decision === 'increase_load') {
    if (line.effort === 'near_failure')
      return 'Every set reached the top. The last one was close to failure, so expect fewer reps.'
    if (line.effort === 'unknown')
      return 'Every set reached the top. Effort unknown: no reps in reserve were recorded for the last set.'
    if (line.effort === 'passed') return 'Every set reached the top with reps to spare.'
    return 'Every set reached the target.'
  }
  if (line.decision === 'increase_reps') return 'Same load; aim for one more rep.'
  return 'Same load; aim for the full range.'
}
