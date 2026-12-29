// Test support for the Train model tests: an offline engine over SQLite, routines and history.
// Not shipped code: only *.test.ts files import it.
import {
  createSyncEngine,
  type Intensifier,
  type ProgressionRule,
  type SyncEngine,
  type SyncTransport,
  uuidv7,
} from '@mvpgym/core'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import type { SqlDb } from '../../storage/sql-db.ts'
import { createSqliteReplica } from '../../storage/sqlite-replica.ts'
import { type SessionView, sessionView, startFromRoutine } from './session-model.ts'
import { createSessionStore, type SessionStore } from './session-store.ts'

export const SQUAT = 'Barbell_Full_Squat'
export const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'
export const CURL = 'Barbell_Curl'

const offline: SyncTransport = {
  push: async () => ({ kind: 'unavailable' }),
  pull: async () => ({ kind: 'unavailable' }),
}

let counter = 0
export const newId = () => uuidv7(1_900_000_000_000 + counter++, new Uint8Array(10))

let n = 0
function engineOn(db: SqlDb): SyncEngine {
  return createSyncEngine({
    storage: createSqliteReplica(db),
    transport: offline,
    now: () => Date.parse('2026-12-05T18:00:00Z'),
    random: () => {
      n += 1
      const bytes = new Uint8Array(10)
      bytes[0] = 7
      bytes[9] = n % 256
      bytes[8] = Math.floor(n / 256)
      return bytes
    },
  })
}

export interface Session {
  db: SqlDb
  engine: SyncEngine
  store: SessionStore
}

/** An engine and a session store over one SQLite database, like the app. */
export function onDb(db: SqlDb = nodeSqlDb(':memory:')): Session {
  return { db, engine: engineOn(db), store: createSessionStore(db) }
}

/** A relaunch: a new engine and store over the same database. */
export const relaunch = (s: Session): Session => onDb(s.db)

export interface ItemSpec {
  exerciseId: string
  sets?: number
  reps?: { min: number; max: number }
  restSeconds?: number | null
  targetRir?: number | null
  progression?: ProgressionRule
  group?: string | null
  intensifier?: Intensifier | null
  note?: string | null
  stationId?: string | null
}

export function routine(engine: SyncEngine, items: ItemSpec[], name = 'Day A') {
  const routineId = newId()
  engine.mutate('createRoutine', { id: routineId, name, note: null })
  const itemIds = items.map((spec, position) => {
    const id = newId()
    engine.mutate('addRoutineItem', {
      id,
      routineId,
      position,
      exerciseId: spec.exerciseId,
      targetSets: spec.sets ?? 2,
      reps: spec.reps ?? { min: 5, max: 5 },
      targetRir: spec.targetRir ?? null,
      restSeconds: spec.restSeconds === undefined ? 120 : spec.restSeconds,
      progression: spec.progression ?? { kind: 'none' },
      note: spec.note ?? null,
      group: spec.group ?? null,
      intensifier: spec.intensifier ?? null,
      stationId: spec.stationId ?? null,
      pyramid: null,
    })
    return id
  })
  return { routineId, itemIds }
}

export interface HistorySet {
  exerciseId: string
  kg: number
  reps: number
  rir?: number | null
  /** Step 3e: the machine the set was logged on. */
  stationId?: string | null
  /** The meaning the set was logged under; absent reads as the exercise's own. */
  loadMeans?: 'total' | 'each'
}

/** A finished workout on the routine with the given done working sets. */
export function history(
  engine: SyncEngine,
  routineId: string | null,
  sets: HistorySet[],
  day = '2026-12-01',
): string {
  const workoutId = newId()
  engine.mutate('startWorkout', {
    id: workoutId,
    routineId,
    startedAt: `${day}T18:00:00+01:00`,
    endedAt: null,
    name: 'Before',
    note: null,
  })
  sets.forEach((set, position) => {
    engine.mutate('logSet', {
      id: newId(),
      workoutId,
      position,
      exerciseId: set.exerciseId,
      kind: 'working',
      load: { value: set.kg, unit: 'kg' },
      reps: set.reps,
      rir: set.rir ?? null,
      stationId: set.stationId ?? null,
      ...(set.loadMeans === undefined ? {} : { loadMeans: set.loadMeans }),
      completedAt: `${day}T18:10:00+01:00`,
    })
  })
  engine.mutate('updateWorkout', { id: workoutId, patch: { endedAt: `${day}T19:00:00+01:00` } })
  return workoutId
}

export const at = (time: string) => `2026-12-05T${time}.000+01:00`
export const ms = (time: string) => Date.parse(at(time))

export const start = (
  engine: SyncEngine,
  routineId: string,
  now = at('18:30:00'),
  store?: SessionStore,
) => startFromRoutine(engine, routineId, { now: () => now, newId, ...(store && { store }) })

export function view(engine: SyncEngine, workoutId: string, store?: SessionStore): SessionView {
  const v = sessionView(engine.view(), workoutId, store?.draftsFor(workoutId) ?? [], null, store)
  if (v === null) throw new Error('no session')
  return v
}

export const setIds = (engine: SyncEngine, workoutId: string) =>
  view(engine, workoutId).groups.flatMap((g) => g.sets.map((s) => s.id))

/** A custom per-side exercise (the catalogue has none). */
export function perSideExercise(engine: SyncEngine): string {
  const id = newId()
  engine.mutate('createExercise', {
    id,
    name: 'Split Squat',
    equipment: 'dumbbell',
    primary: ['quads'],
    secondary: [],
    mechanic: 'compound',
    loadKind: 'external',
    perSide: true,
    instructions: [],
    images: [],
  })
  return id
}

/** Seeds the synced settings row as a pull would (D4 defaults live there), then relaunches. */
export function withSettings(
  s: Session,
  fields: {
    restSeconds?: number | null
    bar?: { value: number; unit: 'kg' | 'lb' } | null
    [field: string]: unknown
  },
): Session {
  const id = newId()
  createSqliteReplica(s.db).applyChange({
    id,
    op: 'put',
    table: 'settings',
    row: { id, displayName: 'Tester', unit: 'kg', ...fields },
  })
  return relaunch(s)
}
