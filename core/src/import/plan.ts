// Plans an import: maps exercise names, dedupes sessions by source key, and returns the preview
// plus the mutations (createExercise, startWorkout, logSet) to send in order. Nothing is written
// here. Workout ids derive from the source key, so re-importing a session hits the same id.

import { normalize } from '../exercise-search.ts'
import { uuidv7 } from '../ids.ts'
import { addDays } from '../schedule.ts'
import type { Load } from '../workout.ts'
import type { ParsedSession } from './csv.ts'

export type ImportMutation = {
  name: 'createExercise' | 'startWorkout' | 'logSet'
  args: Record<string, unknown> & { id: string }
}

export type ExerciseMapping = Record<string, { exerciseId: string } | { sameAs: string }>

export interface ImportPreview {
  new: number
  duplicate: number
  conflict: number
  /** Source keys whose stored copy differs; they are never replaced. */
  conflicts: string[]
  /** One entry per distinct source name; `exerciseId` null means a new custom exercise. */
  exercises: { source: string; exerciseId: string | null; create: boolean; sameAs?: string }[]
}

/** The fields compared to tell a duplicate from a conflict. */
export interface ExistingWorkout {
  id: string
  sets: readonly {
    exerciseId: string
    kind: string
    load: Load | null
    reps: number | null
    rir: number | null
  }[]
}

/** A UUIDv7 whose time is the session start and whose random bits come from hash(sourceKey). */
export function importWorkoutId(
  sourceKey: string,
  startMs: number,
  hash: (key: string) => Uint8Array,
): string {
  const digest = hash(sourceKey)
  if (digest.length < 10) throw new RangeError('hash must return at least 10 bytes')
  return uuidv7(startMs, digest.slice(0, 10))
}

function formatOffset(minutes: number): string {
  const abs = Math.abs(minutes)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  return `${minutes < 0 ? '-' : '+'}${hh}:${String(abs % 60).padStart(2, '0')}`
}

/** Custom exercise names are stored cut to 80 characters, so names compare on that cut. */
const nameKey = (name: string) => normalize(name.trim().slice(0, 80)).join(' ')

function signature(sets: ExistingWorkout['sets']): string {
  return JSON.stringify(
    sets.map((s) => [
      s.exerciseId,
      s.kind,
      s.load?.value ?? null,
      s.load?.unit ?? null,
      s.reps,
      s.rir,
    ]),
  )
}

/**
 * Plans the import of parsed sessions. Names match the catalogue or your own exercises by their
 * normalised words; anything else becomes a new custom exercise unless `mapping` remaps it or
 * unites it with another source name. Times are local at `offsetMinutes`; a session without a
 * time starts at 12:00. Imported workouts have no routine, so they never advance the loop.
 */
export function planImport(
  sessions: readonly ParsedSession[],
  opts: {
    exercises: readonly { id: string; name: string }[]
    existing: readonly ExistingWorkout[]
    mapping?: ExerciseMapping
    hash: (key: string) => Uint8Array
    newId: () => string
    /**
     * The device's UTC offset, or one per session at its local date and 'HH:MM' wall time, so DST
     * changes and per-session zones are honoured.
     */
    offsetMinutes: number | ((date: string, time: string, session?: ParsedSession) => number)
  },
): { preview: ImportPreview; mutations: ImportMutation[] } {
  const known = new Map<string, string>()
  for (const exercise of opts.exercises) {
    const key = nameKey(exercise.name)
    if (!known.has(key)) known.set(key, exercise.id)
  }
  const mapping = new Map(Object.entries(opts.mapping ?? {}).map(([k, v]) => [nameKey(k), v]))

  // Distinct source names in first-seen order, each resolved to an id or a custom to create.
  const sources = new Map<string, ImportPreview['exercises'][number]>()
  for (const session of sessions) {
    for (const set of session.sets) {
      const key = nameKey(set.exercise)
      if (sources.has(key)) continue
      const rule = mapping.get(key)
      const exerciseId = rule && 'exerciseId' in rule ? rule.exerciseId : (known.get(key) ?? null)
      sources.set(key, { source: set.exercise.trim(), exerciseId, create: exerciseId === null })
    }
  }
  for (const [key, entry] of sources) {
    const rule = mapping.get(key)
    const target = rule && 'sameAs' in rule ? sources.get(nameKey(rule.sameAs)) : undefined
    if (target === undefined || target === entry || target.sameAs !== undefined) continue
    Object.assign(entry, {
      exerciseId: target.exerciseId,
      create: target.create,
      sameAs: target.source,
    })
  }

  /** The source name whose custom exercise `name` uses, or null when it maps to an id. */
  const ownerOf = (name: string): { id: string } | { owner: string } => {
    const key = nameKey(name)
    const entry = sources.get(key) as ImportPreview['exercises'][number]
    if (entry.exerciseId !== null) return { id: entry.exerciseId }
    return { owner: entry.sameAs === undefined ? key : nameKey(entry.sameAs) }
  }
  // A new custom exercise records loads per hand / side only when every source set says so.
  const means = new Map<string, Set<string>>()
  for (const session of sessions) {
    for (const set of session.sets) {
      const target = ownerOf(set.exercise)
      if ('id' in target) continue
      const seen = means.get(target.owner) ?? new Set<string>()
      seen.add(set.loadMeans ?? 'unknown')
      means.set(target.owner, seen)
    }
  }
  const eachOnly = (owner: string) => {
    const seen = means.get(owner)
    return seen?.size === 1 && seen.has('each')
  }
  const created = new Map<string, string>()
  const createMutations: ImportMutation[] = []
  /** Resolves a name, creating its custom exercise on first use by a new session. */
  const resolve = (name: string): string => {
    const target = ownerOf(name)
    if ('id' in target) return target.id
    const { owner } = target
    let id = created.get(owner)
    if (id === undefined) {
      id = opts.newId()
      created.set(owner, id)
      createMutations.push({
        name: 'createExercise',
        args: {
          id,
          name: (sources.get(owner)?.source ?? name.trim()).slice(0, 80),
          equipment: 'other',
          primary: [],
          secondary: [],
          mechanic: null,
          loadKind: 'external',
          perSide: false,
          ...(eachOnly(owner) ? { loadMeans: 'each' } : {}),
          instructions: [],
          images: [],
        },
      })
    }
    return id
  }

  const existing = new Map(opts.existing.map((w) => [w.id, signature(w.sets)]))
  const preview: ImportPreview = { new: 0, duplicate: 0, conflict: 0, conflicts: [], exercises: [] }
  const workoutMutations: ImportMutation[] = []
  const offsetOf = (session: ParsedSession) =>
    formatOffset(
      typeof opts.offsetMinutes === 'number'
        ? opts.offsetMinutes
        : opts.offsetMinutes(session.date, session.startTime ?? '12:00', session),
    )
  for (const session of sessions) {
    const offset = offsetOf(session)
    const startedAt = `${session.date}T${session.startTime ?? '12:00'}:00${offset}`
    let endedAt = startedAt
    if (session.endTime !== null && session.startTime !== null) {
      const endDay = session.endTime < session.startTime ? addDays(session.date, 1) : session.date
      endedAt = `${endDay}T${session.endTime}:00${offset}`
    }
    // The id's time is the wall time read as UTC: a reimport in another zone gets the same id.
    const wallMs = Date.parse(`${session.date}T${session.startTime ?? '12:00'}:00Z`)
    const workoutId = importWorkoutId(session.sourceKey, wallMs, opts.hash)
    // Not-yet-created customs compare by name, so a duplicate or conflict creates nothing.
    const incoming = signature(
      session.sets.map((set) => {
        const target = ownerOf(set.exercise)
        return { ...set, exerciseId: 'id' in target ? target.id : `new:${target.owner}` }
      }),
    )
    const stored = existing.get(workoutId)
    if (stored !== undefined) {
      if (stored === incoming) preview.duplicate++
      else {
        preview.conflict++
        preview.conflicts.push(session.sourceKey)
      }
      continue
    }
    existing.set(workoutId, incoming)
    preview.new++
    workoutMutations.push({
      name: 'startWorkout',
      args: { id: workoutId, routineId: null, startedAt, endedAt, name: session.name, note: null },
    })
    session.sets.forEach((set, position) => {
      workoutMutations.push({
        name: 'logSet',
        args: {
          id: opts.newId(),
          workoutId,
          position,
          exerciseId: resolve(set.exercise),
          kind: set.kind,
          load: set.load,
          reps: set.reps,
          rir: set.rir,
          completedAt: endedAt,
        },
      })
    })
  }
  preview.exercises = [...sources.values()]
  return { preview, mutations: [...createMutations, ...workoutMutations] }
}

export interface WeighInImport {
  day: string
  load: Load
  /** Local 'HH:MM', or null for a reading without a clock time (stored at 12:00). */
  time: string | null
}

export interface WeighInMutation {
  name: 'setWeighIn'
  args: { id: string; day: string; load: Load; measuredAt: string; source: 'manual' }
}

/**
 * Plans weigh-ins. A day that already has any weigh-in is left alone (counted as existing), so a
 * second run writes nothing and never overrides an entry made in the app.
 */
export function planWeighIns(
  weighIns: readonly WeighInImport[],
  opts: {
    existingDays: ReadonlySet<string>
    newId: () => string
    /** The UTC offset at a weigh-in's local date and 'HH:MM' wall time. */
    offsetMinutes: number | ((date: string, time: string, weighIn?: WeighInImport) => number)
  },
): { new: number; existing: number; mutations: WeighInMutation[] } {
  const days = new Set(opts.existingDays)
  const mutations: WeighInMutation[] = []
  let existing = 0
  for (const weighIn of weighIns) {
    if (days.has(weighIn.day)) {
      existing++
      continue
    }
    days.add(weighIn.day)
    const offset = formatOffset(
      typeof opts.offsetMinutes === 'number'
        ? opts.offsetMinutes
        : opts.offsetMinutes(weighIn.day, weighIn.time ?? '12:00', weighIn),
    )
    mutations.push({
      name: 'setWeighIn',
      args: {
        id: opts.newId(),
        day: weighIn.day,
        load: weighIn.load,
        measuredAt: `${weighIn.day}T${weighIn.time ?? '12:00'}:00${offset}`,
        source: 'manual',
      },
    })
  }
  return { new: mutations.length, existing, mutations }
}
