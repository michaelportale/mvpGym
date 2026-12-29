import type { Exercise, LoadMeans } from './exercise.ts'
import { defaultStep } from './increments.ts'
import { planDrops, splitTotalReps } from './intensifiers.ts'
import { machineHistory } from './machine-history.ts'
import type { ExerciseLookup } from './prs.ts'
import type { PyramidSet, Routine, RoutineItem } from './routine.ts'
import {
  type NextTimeRecommendation,
  type RoutineSlot,
  recommendNextTime,
  routineSlot,
} from './suggestions.ts'
import {
  compareWorkouts,
  isDone,
  isFinished,
  type Load,
  type SetLog,
  type Side,
  type Workout,
} from './workout.ts'

export interface PlannedSet {
  exerciseId: string
  /** A drop (S13) or burst (S14) hangs off the working set at `parentIndex`. */
  kind: 'working' | 'drop' | 'burst'
  load: Load | null
  /** Null for an AMRAP set: the reps are left for the lifter to fill in. */
  reps: number | null
  /** As many reps as possible. */
  amrap: boolean
  /** The item's superset group. */
  group: string | null
  side: Side | null
  /**
   * Index in the same exercise's `sets` of the row this one hangs off: a pair's left row, or the
   * main set of a drop or burst.
   */
  parentIndex: number | null
}

/** One logical set; per-side exercises expand it into a left and a right row. */
interface PlannedTarget {
  load: Load | null
  reps: number | null
}

function plannedRows(
  item: RoutineItem,
  exercise: Exercise,
  targets: readonly PlannedTarget[],
): PlannedSet[] {
  const rows: PlannedSet[] = []
  const intensifier = item.intensifier ?? null
  for (const { load, reps } of targets) {
    const row = {
      exerciseId: item.exerciseId,
      kind: 'working' as const,
      load,
      reps,
      amrap: reps === null,
      group: item.group ?? null,
    }
    // No RIR on planned rows: a set's rir is observed effort only (S9, S10). The item's
    // targetRir stays on the routine item, for display.
    if (exercise.perSide) {
      // A per-side set is a left and a right row; drops and bursts are not planned on pairs.
      const left = rows.length
      rows.push({ ...row, side: 'left', parentIndex: null })
      rows.push({ ...row, side: 'right', parentIndex: left })
      continue
    }
    const main = rows.length
    rows.push({ ...row, side: null, parentIndex: null })
    if (intensifier?.kind === 'drop') {
      const step =
        'step' in item.progression
          ? item.progression.step
          : defaultStep(exercise, load?.unit ?? 'kg')
      for (const drop of planDrops({ load, reps }, intensifier, step)) {
        rows.push({ ...row, ...drop, kind: 'drop', amrap: false, side: null, parentIndex: main })
      }
    }
  }
  if (intensifier?.kind === 'restPause' && !exercise.perSide) {
    // S14: one activation set, then bursts of the rest of the split total, at the same load.
    const [activation, ...bursts] = splitTotalReps(intensifier.totalReps)
    const head = rows[0]
    if (head === undefined) return rows
    const out: PlannedSet[] = [{ ...head, reps: activation ?? null, amrap: false }]
    for (const reps of bursts)
      out.push({ ...head, kind: 'burst', reps, amrap: false, parentIndex: 0 })
    return out
  }
  return rows
}

export interface PlannedExercise {
  item: RoutineItem
  recommendation: NextTimeRecommendation
  sets: PlannedSet[]
}

/** This exercise's working sets (left rows only) in the last finished workout of the routine. */
function lastRoutineSets(
  routineId: string,
  exerciseId: string,
  workouts: readonly Workout[],
): SetLog[] {
  const ordered = workouts
    .filter((workout) => isFinished(workout) && workout.routineId === routineId)
    .sort(compareWorkouts)
  for (let i = ordered.length - 1; i >= 0; i--) {
    const sets = (ordered[i]?.sets ?? []).filter(
      (set) => set.exerciseId === exerciseId && set.kind === 'working' && set.side !== 'right',
    )
    if (sets.some(isDone)) return sets
  }
  return []
}

/** Pyramids are never progressed: each set takes its load from the same set last time. */
function pyramidTargets(pyramid: readonly PyramidSet[], last: readonly SetLog[]): PlannedTarget[] {
  return pyramid.map((set, i) => {
    const previous = last[i]
    const load = previous && isDone(previous) && previous.load !== null ? previous.load : set.load
    return { load, reps: set.reps }
  })
}

/**
 * One item's planned sets (S3: also used for an exercise added mid-session from a routine item).
 * `context` places it in a routine (`routineSlot`): the item progresses from its own sessions
 * there, and pyramids read their loads from the same routine's last workout, starting `offset`
 * sets in. Without a routine a pyramid takes the item's own loads. `context.now` is when the
 * session starts, for time off.
 *
 * Step 3e: an item with a station plans from that station's sets only (`machineHistory`);
 * `context.loadMeans` is the meaning a set at the station is logged under.
 */
export function planItem(
  item: RoutineItem,
  exercise: Exercise,
  workouts: readonly Workout[],
  context: Partial<RoutineSlot> & { loadMeans?: LoadMeans | null; now?: string } = {},
): PlannedExercise {
  const { routineId = null, offset = 0, index = 0, loadMeans, now } = context
  const { ranges = [item.reps], targets: setCounts = [item.targetSets] } = context
  const recommendation = recommendNextTime(item, exercise, workouts, undefined, loadMeans, {
    slot: { routineId, offset, index, ranges, targets: setCounts },
    ...(now !== undefined && { now }),
  })
  const scoped = machineHistory(workouts, exercise, {
    stationId: item.stationId ?? null,
    loadMeans,
  }).workouts
  const last =
    routineId === null ? [] : lastRoutineSets(routineId, item.exerciseId, scoped).slice(offset)
  const targets = item.pyramid
    ? pyramidTargets(item.pyramid, last)
    : recommendation.setReps.map((reps) => ({ load: recommendation.load, reps }))
  return { item, recommendation, sets: plannedRows(item, exercise, targets) }
}

export function planSession(
  routine: Routine,
  exercises: ExerciseLookup,
  workouts: readonly Workout[],
  /** Step 3e: the meaning a set of the item is logged under at its station, when it has one. */
  meansOf?: (item: RoutineItem) => LoadMeans | null | undefined,
  /** When the session starts; without it time off is not considered. */
  now?: string,
): PlannedExercise[] {
  const plan: PlannedExercise[] = []
  for (const item of routine.items) {
    const exercise = exercises(item.exerciseId)
    if (exercise === undefined) continue
    plan.push(
      planItem(item, exercise, workouts, {
        ...routineSlot(routine, item.id),
        loadMeans: meansOf?.(item),
        ...(now !== undefined && { now }),
      }),
    )
  }
  return plan
}

export function startSessionMutations(
  routine: Routine,
  plan: readonly PlannedExercise[],
  opts: { workoutId: string; startedAt: string; newId: () => string },
): { name: 'startWorkout' | 'logSet'; args: Record<string, unknown> }[] {
  const out: { name: 'startWorkout' | 'logSet'; args: Record<string, unknown> }[] = [
    {
      name: 'startWorkout',
      args: {
        id: opts.workoutId,
        routineId: routine.id,
        startedAt: opts.startedAt,
        endedAt: null,
        name: routine.name,
        note: null,
      },
    },
  ]
  let position = 0
  for (const { item, sets } of plan) {
    const ids: string[] = []
    for (const set of sets) {
      const id = opts.newId()
      ids.push(id)
      out.push({
        name: 'logSet',
        args: {
          id,
          workoutId: opts.workoutId,
          position: position++,
          exerciseId: set.exerciseId,
          kind: set.kind,
          load: set.load,
          reps: set.reps,
          rir: null,
          completedAt: null,
          parentId: set.parentIndex === null ? null : (ids[set.parentIndex] ?? null),
          side: set.side,
          group: set.group,
          // C1: history keeps the station each set was done on.
          stationId: item.stationId ?? null,
        },
      })
    }
  }
  return out
}

export function fillForwardPatches(
  sets: readonly (SetLog & { position: number })[],
  completed: SetLog,
): { id: string; patch: { load?: Load; reps?: number } }[] {
  const completedPosition = sets.find((set) => set.id === completed.id)?.position
  // A warm-up's load is a ramp step, never the working load; only same-kind rows are filled.
  if (completedPosition === undefined || completed.kind === 'warmup') return []
  const patches: { id: string; patch: { load?: Load; reps?: number } }[] = []
  for (const set of sets) {
    if (
      set.id === completed.id ||
      set.exerciseId !== completed.exerciseId ||
      set.kind !== completed.kind ||
      set.completedAt !== null ||
      set.position <= completedPosition
    ) {
      continue
    }
    const patch: { load?: Load; reps?: number } = {}
    if (set.load === null && completed.load !== null) patch.load = completed.load
    if (set.reps === null && completed.reps !== null) patch.reps = completed.reps
    if (Object.keys(patch).length > 0) patches.push({ id: set.id, patch })
  }
  return patches
}

/**
 * Positions for `count` new rows inserted after `afterId` (null: at the start), with the existing
 * rows renumbered 0..n in their current order (position, then id). Only changed rows are patched.
 */
export function insertPositions(
  sets: readonly { id: string; position: number }[],
  afterId: string | null,
  count: number,
): { positions: number[]; patches: { id: string; position: number }[] } {
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`count must be an integer >= 1, got ${count}`)
  }
  const ordered = [...sets].sort(
    (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
  const at = afterId === null ? 0 : ordered.findIndex((set) => set.id === afterId) + 1
  if (at === 0 && afterId !== null) throw new RangeError(`no set ${afterId}`)
  const patches: { id: string; position: number }[] = []
  ordered.forEach((set, index) => {
    const position = index < at ? index : index + count
    if (position !== set.position) patches.push({ id: set.id, position })
  })
  return { positions: Array.from({ length: count }, (_, i) => at + i), patches }
}
