import { type LoadKind, type LoadMeans, loadMeansOf } from './exercise.ts'
import type { Load } from './workout.ts'

export type LoggedSetKind = 'warmup' | 'working' | 'drop' | 'burst'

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

/**
 * The load meaning a set was recorded under: its own snapshot, else (rows before contract v6, or a
 * writer that omitted it) the exercise's meaning, else `total`.
 */
export function setLoadMeans(
  set: { loadMeans?: LoadMeans | null },
  exercise?: { loadMeans?: LoadMeans } | null,
): LoadMeans {
  return set.loadMeans ?? (exercise ? loadMeansOf(exercise) : 'total')
}

/**
 * A set write with its load meaning snapshotted from the exercise when the writer did not say.
 * An explicit value, null included (an earlier row put back as it was), is kept.
 */
export function withLoadMeans<Row extends { loadMeans?: LoadMeans | null }>(
  row: Row,
  exercise?: { loadMeans?: LoadMeans } | null,
): Row & { loadMeans: LoadMeans | null } {
  if (row.loadMeans !== undefined) return row as Row & { loadMeans: LoadMeans | null }
  return { ...row, loadMeans: exercise ? loadMeansOf(exercise) : null }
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
