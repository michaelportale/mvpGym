// Settings > Import (plan spec §11): a workout CSV export (Strong, Hevy, FitNotes, Gravl or
// generic) read with core's parser and planner. The preview writes nothing; Import sends the
// planned mutations through the engine. Workout ids derive from each session's source key, so a
// second import of the same file finds only duplicates and writes nothing.
import {
  assembleWorkouts,
  CATALOGUE,
  type ExerciseMapping,
  exerciseById,
  type ImportMutation,
  type ImportPreview,
  type ImportWarningCode,
  parseWorkoutCsv,
  planImport,
  type RowReader,
  type SyncEngine,
  sha256,
  type Unit,
  uuidv7,
} from '@gym-next/core'

export const IMPORT_SOURCES = [
  { app: 'strong', title: 'Strong' },
  { app: 'hevy', title: 'Hevy' },
  { app: 'fitnotes', title: 'FitNotes' },
  { app: 'gravl', title: 'Gravl' },
  { app: 'generic', title: 'Another app (CSV)' },
] as const

export interface ImportDraft {
  preview: ImportPreview
  mutations: ImportMutation[]
  warnings: string[]
  /** One row per source name; `remapped` when the owner's mapping decided it. */
  exercises: { source: string; action: string; remapped: boolean }[]
  /** "New 2 · Already here 0 · Conflicts 0" */
  summary: string
  canImport: boolean
}

const rows = (n: number) => (n === 1 ? '1 row was' : `${n} rows were`)

const WARNING_WORDS: Readonly<Record<ImportWarningCode, (n: number) => string>> = {
  missing_columns: () =>
    'This file has no exercise and date columns, so it does not look like a workout export.',
  missing_date: (n) => `${rows(n)} skipped: no date.`,
  missing_exercise: (n) => `${rows(n)} skipped: no exercise name.`,
  missing_measure: (n) => `${rows(n)} skipped: no weight or reps.`,
  unsupported_measure: (n) => `${rows(n)} skipped: distance and time cannot be imported yet.`,
  bad_value: (n) =>
    `${n === 1 ? '1 row has' : `${n} rows have`} a value that could not be read; it was left blank.`,
}

export function previewImport(
  text: string,
  opts: {
    app: string
    unit: Unit
    view: RowReader
    nowMs: number
    random: () => Uint8Array
    /** The device's UTC offset in minutes on a local date (DST-aware). */
    offsetOn: (date: string) => number
    /** The owner's choices: a source name onto an existing exercise, or the same as another. */
    mapping?: ExerciseMapping
  },
): ImportDraft {
  const parsed = parseWorkoutCsv(text, { app: opts.app, defaultUnit: opts.unit })
  const own = opts.view.list('exercises').map((e) => ({ id: e.id, name: String(e.name) }))
  const { preview, mutations } = planImport(parsed.sessions, {
    exercises: [...CATALOGUE, ...own],
    existing: assembleWorkouts(opts.view.list('workouts'), opts.view.list('sets')),
    hash: sha256,
    newId: () => uuidv7(opts.nowMs, opts.random()),
    offsetMinutes: opts.offsetOn,
    ...(opts.mapping === undefined ? {} : { mapping: opts.mapping }),
  })
  const counts = new Map<ImportWarningCode, number>()
  for (const w of parsed.warnings) counts.set(w.code, (counts.get(w.code) ?? 0) + 1)
  const warnings = [...counts].map(([code, n]) => WARNING_WORDS[code](n))
  const nameOf = (id: string) =>
    exerciseById(id)?.name ?? own.find((e) => e.id === id)?.name ?? 'an exercise'
  const exercises = preview.exercises.map((x) => ({
    source: x.source,
    action:
      x.sameAs !== undefined
        ? `Same as ${x.sameAs}`
        : x.exerciseId === null
          ? 'Create as your own exercise'
          : `Matches ${nameOf(x.exerciseId)}`,
    remapped: opts.mapping?.[x.source] !== undefined,
  }))
  return {
    preview,
    mutations,
    warnings,
    exercises,
    summary: `New ${preview.new} · Already here ${preview.duplicate} · Conflicts ${preview.conflict}`,
    canImport: preview.new > 0,
  }
}

/** Source names `source` can be united with: every other one not itself united elsewhere. */
export function uniteTargets(draft: ImportDraft, source: string): string[] {
  return draft.preview.exercises
    .filter((x) => x.source !== source && x.sameAs === undefined)
    .map((x) => x.source)
}

export type ImportRun =
  | { kind: 'imported'; workouts: number }
  | { kind: 'nothing' }
  | { kind: 'failed'; written: number; message: string }

/** Writes the planned mutations in order, through the engine (queued, synced later). */
export function runImport(engine: SyncEngine, draft: ImportDraft): ImportRun {
  if (!draft.canImport) return { kind: 'nothing' }
  let written = 0
  try {
    for (const { name, args } of draft.mutations) {
      engine.mutate(name, args)
      written++
    }
  } catch {
    return {
      kind: 'failed',
      written,
      message: `Stopped after ${written} of ${draft.mutations.length} changes: this phone could not store the rest. Check the history before importing again.`,
    }
  }
  return { kind: 'imported', workouts: draft.preview.new }
}
