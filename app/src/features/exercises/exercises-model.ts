// The Exercises tab list (plan-and-exercises §5.1): search, chip rows, "Did you mean" and similar
// exercises. Ranking, typo rules and chip options are core's (exercise-search.ts); this shapes rows.
import {
  CATALOGUE,
  chipOptions,
  closeMatches,
  type Equipment,
  type Exercise,
  type Mechanic,
  MUSCLES,
  type Muscle,
  normalize,
  type RowReader,
  type SearchFilters,
  searchExercises,
} from '@mvpgym/core'
import { EQUIPMENT_NAMES, words } from '../plan/custom-exercise-model.ts'

export interface ListQuery {
  text: string
  filters: SearchFilters
}

export interface ExerciseListRow {
  id: string
  name: string
  /** "Quads · Barbell". */
  detail: string
  tag: 'Yours' | null
}

export interface Chip<Value> {
  value: Value
  label: string
}

export interface ExerciseList {
  rows: ExerciseListRow[]
  chips: { muscle: (Muscle | null)[]; equipment: Chip<Equipment>[]; mechanic: Chip<Mechanic>[] }
  /** "No exercise matches '<q>'" when a query finds nothing. */
  noMatch: string | null
  /** Up to 5 close matches when nothing matched. */
  didYouMean: ExerciseListRow[]
  /** Close matches listed under the results, never repeating one. */
  similar: ExerciseListRow[]
}

export const MECHANIC_NAMES: Readonly<Record<Mechanic, string>> = {
  compound: 'Compound',
  isolation: 'Isolation',
}

/** "All" for no muscle filter, else the muscle's words. */
export function muscleChipLabel(muscle: Muscle | null): string {
  return muscle === null ? 'All' : words(muscle)
}

export function rowOf(exercise: Exercise): ExerciseListRow {
  return {
    id: exercise.id,
    name: exercise.name,
    detail: [
      exercise.primary[0] === undefined ? null : words(exercise.primary[0]),
      EQUIPMENT_NAMES[exercise.equipment],
    ]
      .filter((part) => part !== null)
      .join(' · '),
    tag: exercise.source === 'custom' ? 'Yours' : null,
  }
}

/** Ids of exercises with at least one completed set; search ranks them first. */
export function loggedExerciseIds(view: RowReader): Set<string> {
  const ids = new Set<string>()
  for (const row of view.list('sets')) {
    if (typeof row.exerciseId === 'string' && row.completedAt != null) ids.add(row.exerciseId)
  }
  return ids
}

export function exerciseList(
  own: readonly Exercise[],
  query: ListQuery,
  /** An exercise never offered, own or catalogue (the one a swap replaces). */
  excludeId?: string,
  /** Exercises you have logged, ranked first among name matches. */
  used: ReadonlySet<string> = new Set(),
): ExerciseList {
  const { text, filters } = query
  const offered = (exercise: Exercise) => exercise.id !== excludeId
  const results = searchExercises(text, own, filters, CATALOGUE, used).filter(offered)
  const options = chipOptions(searchExercises(text, own).filter(offered), filters)
  const searching = normalize(text).length > 0
  const all = [...own, ...CATALOGUE].filter(offered)
  const shown = new Set(results.map((exercise) => exercise.id))
  const near = searching ? closeMatches(text, all) : []
  return {
    rows: results.map(rowOf),
    chips: {
      muscle: [null, ...MUSCLES],
      equipment: options.equipment.map((value) => ({ value, label: EQUIPMENT_NAMES[value] })),
      mechanic: options.mechanic.map((value) => ({ value, label: MECHANIC_NAMES[value] })),
    },
    noMatch: searching && results.length === 0 ? `No exercise matches '${text.trim()}'` : null,
    didYouMean: results.length === 0 ? near.map(rowOf) : [],
    similar:
      results.length === 0 ? [] : near.filter((exercise) => !shown.has(exercise.id)).map(rowOf),
  }
}

/** Picks a chip; picking the chosen one (or All for muscle) clears that row's filter. */
export function chooseChip<Kind extends keyof SearchFilters>(
  filters: SearchFilters,
  kind: Kind,
  value: SearchFilters[Kind],
): SearchFilters {
  return { ...filters, [kind]: filters[kind] === value ? null : value }
}

/** Ticks an exercise, last in the order, or takes its tick off. */
export function toggleTick(ticked: readonly string[], id: string): readonly string[] {
  return ticked.includes(id) ? ticked.filter((other) => other !== id) : [...ticked, id]
}

/** Rows a picker sheet shows at once; the sheet is not virtualised, so the rest are counted. */
export const PICKER_LIMIT = 40

/**
 * Picker mode (Add exercise, Swap, station exercises): the same ranked list, chips, "Did you mean"
 * and similar exercises, capped at PICKER_LIMIT rows with `hidden` counting the rest.
 */
export function pickerList(
  own: readonly Exercise[],
  query: ListQuery,
  /** An exercise never offered (the one a swap replaces). */
  excludeId?: string,
  used: ReadonlySet<string> = new Set(),
): ExerciseList & { hidden: number } {
  const list = exerciseList(own, query, excludeId, used)
  return {
    ...list,
    rows: list.rows.slice(0, PICKER_LIMIT),
    hidden: Math.max(0, list.rows.length - PICKER_LIMIT),
  }
}
