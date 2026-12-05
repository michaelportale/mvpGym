import type { Load } from './workout.ts'

export interface RepRange {
  min: number
  max: number
}

export interface DeloadRule {
  afterMisses: number
  factor: number
}

export type ProgressionRule =
  | { kind: 'none' }
  | { kind: 'linear'; step: Load; deload: DeloadRule | null }
  | { kind: 'double'; step: Load; deload: DeloadRule | null }
  /** Reps, then sets up to `maxSets` (null: no ceiling above the base sets), then load. */
  | { kind: 'triple'; step: Load; deload: DeloadRule | null; maxSets: number | null }
  /** Linear with a final as-many-as-possible set. */
  | { kind: 'greyskull'; step: Load; deload: DeloadRule | null }

/** The most sets a Triple ceiling or a pyramid may hold. */
export const MAX_ITEM_SETS = 10

/** One pyramid set: its own target (null = max, AMRAP), planned load and rest after it. */
export interface PyramidSet {
  reps: number | null
  load: Load | null
  restSeconds: number | null
}

export type Intensifier =
  | { kind: 'drop'; count: number; percent: number }
  | { kind: 'restPause'; totalReps: number; restSeconds: number }

export interface RoutineItem {
  id: string
  exerciseId: string
  targetSets: number
  reps: RepRange
  targetRir: number | null
  restSeconds: number | null
  progression: ProgressionRule
  note: string | null
  // Contract v2 fields. Absent on rows written before it; the row schema defaults them to null.
  group?: string | null
  intensifier?: Intensifier | null
  stationId?: string | null
  /** Per-set targets; when set, `targetSets` equals its length and progression is `none`. */
  pyramid?: PyramidSet[] | null
}

export interface Routine {
  id: string
  name: string
  note: string | null
  /** List order on the Plan tab; unpositioned routines sort after positioned ones, by id. */
  position?: number
  items: RoutineItem[]
}

export function assertValidRoutineItem(item: RoutineItem): void {
  if (!Number.isInteger(item.targetSets) || item.targetSets < 1) {
    throw new RangeError(`targetSets must be an integer >= 1, got ${item.targetSets}`)
  }
  if (!Number.isInteger(item.reps.min) || item.reps.min < 1) {
    throw new RangeError(`reps.min must be an integer >= 1, got ${item.reps.min}`)
  }
  if (!Number.isInteger(item.reps.max) || item.reps.max < item.reps.min) {
    throw new RangeError(
      `reps.max must be an integer >= reps.min (${item.reps.min}), got ${item.reps.max}`,
    )
  }
  if (item.targetRir !== null && (!Number.isInteger(item.targetRir) || item.targetRir < 0)) {
    throw new RangeError(`targetRir must be null or an integer >= 0, got ${item.targetRir}`)
  }
  if (item.restSeconds !== null && (!Number.isInteger(item.restSeconds) || item.restSeconds < 0)) {
    throw new RangeError(`restSeconds must be null or an integer >= 0, got ${item.restSeconds}`)
  }
  const { progression, pyramid } = item
  if (
    progression.kind === 'triple' &&
    progression.maxSets !== null &&
    (!Number.isInteger(progression.maxSets) ||
      progression.maxSets <= item.targetSets ||
      progression.maxSets > MAX_ITEM_SETS)
  ) {
    throw new RangeError(
      `progression.maxSets must be null or an integer in (targetSets, ${MAX_ITEM_SETS}], got ${progression.maxSets}`,
    )
  }
  if (pyramid !== undefined && pyramid !== null) {
    if (pyramid.length < 1 || pyramid.length > MAX_ITEM_SETS) {
      throw new RangeError(`pyramid must hold 1 to ${MAX_ITEM_SETS} sets, got ${pyramid.length}`)
    }
    if (pyramid.length !== item.targetSets) {
      throw new RangeError(`targetSets must equal the pyramid length (${pyramid.length})`)
    }
    if (progression.kind !== 'none') {
      throw new RangeError(`a pyramid item cannot use progression ${progression.kind}`)
    }
    for (const set of pyramid) {
      if (set.reps !== null && (!Number.isInteger(set.reps) || set.reps < 1)) {
        throw new RangeError(`pyramid reps must be null or an integer >= 1, got ${set.reps}`)
      }
    }
  }
  if (item.progression.kind !== 'none') {
    const { step, deload } = item.progression
    if (!Number.isFinite(step.value) || step.value <= 0) {
      throw new RangeError(`progression.step.value must be finite > 0, got ${step.value}`)
    }
    if (deload !== null) {
      if (!Number.isInteger(deload.afterMisses) || deload.afterMisses < 1) {
        throw new RangeError(
          `progression.deload.afterMisses must be an integer >= 1, got ${deload.afterMisses}`,
        )
      }
      if (!Number.isFinite(deload.factor) || deload.factor <= 0 || deload.factor >= 1) {
        throw new RangeError(`progression.deload.factor must be in (0, 1), got ${deload.factor}`)
      }
    }
  }
}
