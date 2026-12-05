import type { LoadKind } from './exercise.ts'
import { type Load, loadKg } from './workout.ts'

/** Whether an entered load is the whole load or the load in each hand. */
export type LoadMeans = 'total' | 'each'

export type LoggedSetKind = 'warmup' | 'working' | 'drop' | 'burst'

/** Implements counted in volume for an `each` load on a bilateral lift. */
export const EACH_IMPLEMENT_COUNT = 2

/** An exercise and the load meaning a load was recorded under; null when it is unknown. */
export interface LoadContext {
  exerciseId: string
  loadMeans: LoadMeans | null
}

export interface LoadSource extends LoadContext {
  kind: LoggedSetKind
  load: Load | null
  completedAt: string | null
}

export interface LoadPrefill {
  load: Load | null
  hint: LoadSource | null
}

export type CompleteBlocker = 'load' | 'reps'

/** The kg a set's load adds to volume: doubled for `each` on a bilateral lift. */
export function volumeLoadKg(
  load: Load | null,
  exercise: { loadMeans: LoadMeans; perSide: boolean },
): number | null {
  const kg = loadKg(load)
  if (kg === null) return null
  return exercise.loadMeans === 'each' && !exercise.perSide ? kg * EACH_IMPLEMENT_COUNT : kg
}

/** Loads compare only for the same exercise under the same known load meaning. */
export function isComparableLoad(a: LoadContext, b: LoadContext): boolean {
  return a.exerciseId === b.exerciseId && a.loadMeans !== null && a.loadMeans === b.loadMeans
}

/**
 * The load to pre-fill: the latest done working load from comparable history. Without one the load
 * stays empty and the latest done working load from any source is offered as a hint only.
 */
export function loadPrefill(target: LoadContext, sources: readonly LoadSource[]): LoadPrefill {
  let latest: { source: LoadSource; ms: number } | null = null
  let comparable: { source: LoadSource; ms: number } | null = null
  for (const source of sources) {
    if (source.kind !== 'working' || source.load === null || source.completedAt === null) continue
    const ms = Date.parse(source.completedAt)
    if (!Number.isFinite(ms)) throw new RangeError(`invalid completedAt: ${source.completedAt}`)
    if (latest === null || ms > latest.ms) latest = { source, ms }
    if (isComparableLoad(target, source) && (comparable === null || ms > comparable.ms)) {
      comparable = { source, ms }
    }
  }
  if (comparable !== null) return { load: comparable.source.load, hint: null }
  return { load: null, hint: latest?.source ?? null }
}

/** What still blocks Complete, load first: an unknown load is never completed as 0. */
export function completeBlocker(
  set: { load: Load | null; reps: number | null },
  exercise: { loadKind: LoadKind },
): CompleteBlocker | null {
  if (exercise.loadKind !== 'bodyweight') {
    const value = set.load?.value
    if (value === undefined || !Number.isFinite(value) || value < 0) return 'load'
  }
  if (set.reps === null || !Number.isInteger(set.reps) || set.reps < 0) return 'reps'
  return null
}
