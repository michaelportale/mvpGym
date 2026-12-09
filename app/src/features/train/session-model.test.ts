import {
  createMemoryReplicaStorage,
  createSyncEngine,
  exerciseById,
  exercisePRs,
  type ProgressionRule,
  type ReplicaStorage,
  type SyncEngine,
  type SyncTransport,
  uuidv7,
} from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import type { SqlDb } from '../../storage/sql-db.ts'
import { createSqliteReplica } from '../../storage/sqlite-replica.ts'
import { clockAt } from './clock.ts'
import { prSetText } from './format.ts'
import {
  activeWorkout,
  addBurst,
  addDrop,
  addExercise,
  addSet,
  backgroundSession,
  closeEditor,
  completeSet,
  deleteSet,
  discardWorkout,
  editSet,
  finishDecision,
  finishSummary,
  finishWorkout,
  keepDraft,
  missingItems,
  moveExercise,
  nextUp,
  pinExerciseNote,
  primaryAction,
  RETURN_CLOSES_EDITOR_MS,
  removeExercise,
  resumeSession,
  returnToSession,
  type SessionView,
  sessionView,
  setSessionNote,
  setStation,
  startEmpty,
  startFromRoutine,
  undo,
  workoutsOf,
} from './session-model.ts'
import { createSessionStore, type SessionStore } from './session-store.ts'
import { createTapGuard } from './tap-guard.ts'

const SQUAT = 'Barbell_Full_Squat'
const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'
const ROW = 'Bent_Over_Barbell_Row'
const CURL = 'Barbell_Curl'

/** Never reached: the model only writes locally. */
const offline: SyncTransport = {
  push: async () => ({ kind: 'unavailable' }),
  pull: async () => ({ kind: 'unavailable' }),
}

let counter = 0
const newId = () => uuidv7(1_800_000_000_000 + counter++, new Uint8Array(10))

/** Shared across engines, so a relaunched engine never reuses a mutation id. */
let n = 0

function engineOver(storage: ReplicaStorage): SyncEngine {
  return createSyncEngine({
    storage,
    transport: offline,
    now: () => Date.parse('2026-12-05T18:00:00Z'),
    random: () => {
      n += 1
      const bytes = new Uint8Array(10)
      bytes[9] = n % 256
      bytes[8] = Math.floor(n / 256)
      return bytes
    },
  })
}

interface ItemSpec {
  exerciseId: string
  sets?: number
  reps?: number
  note?: string | null
  group?: string | null
  progression?: ProgressionRule
}

function routine(engine: SyncEngine, items: ItemSpec[], name = 'Day A') {
  const routineId = newId()
  engine.mutate('createRoutine', { id: routineId, name, note: null })
  const itemIds = items.map((spec, position) => {
    const id = newId()
    engine.mutate('addRoutineItem', {
      id,
      routineId,
      position,
      exerciseId: spec.exerciseId,
      targetSets: spec.sets ?? 3,
      reps: { min: spec.reps ?? 5, max: spec.reps ?? 5 },
      targetRir: null,
      restSeconds: 120,
      progression: spec.progression ?? { kind: 'none' },
      note: spec.note ?? null,
      group: spec.group ?? null,
      intensifier: null,
      stationId: null,
      pyramid: null,
    })
    return id
  })
  return { routineId, itemIds }
}

/** A finished workout on the routine with one done set per exercise at `kg` x 5. */
function history(engine: SyncEngine, routineId: string | null, kg: number, exerciseIds: string[]) {
  const workoutId = newId()
  engine.mutate('startWorkout', {
    id: workoutId,
    routineId,
    startedAt: '2026-12-01T18:00:00+01:00',
    endedAt: null,
    name: 'Before',
    note: null,
  })
  exerciseIds.forEach((exerciseId, position) => {
    engine.mutate('logSet', {
      id: newId(),
      workoutId,
      position,
      exerciseId,
      kind: 'working',
      load: { value: kg, unit: 'kg' },
      reps: 5,
      rir: null,
      completedAt: '2026-12-01T18:10:00+01:00',
    })
  })
  engine.mutate('updateWorkout', { id: workoutId, patch: { endedAt: '2026-12-01T19:00:00+01:00' } })
  return workoutId
}

const NOW = '2026-12-05T18:30:00.000+01:00'
const at = (time: string) => `2026-12-05T${time}.000+01:00`
const start = (engine: SyncEngine, routineId: string, now = NOW) =>
  startFromRoutine(engine, routineId, { now: () => now, newId })

function view(engine: SyncEngine, workoutId: string): SessionView {
  const v = sessionView(engine.view(), workoutId)
  if (v === null) throw new Error('no session')
  return v
}

const setIds = (engine: SyncEngine, workoutId: string) =>
  view(engine, workoutId).groups.flatMap((g) => g.sets.map((s) => s.id))

/** A custom per-side exercise (the catalogue has none). */
function perSideExercise(engine: SyncEngine): string {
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

function setup(items: ItemSpec[] = [{ exerciseId: SQUAT }, { exerciseId: BENCH }]) {
  const storage = createMemoryReplicaStorage()
  const engine = engineOver(storage)
  const r = routine(engine, items)
  return { storage, engine, ...r }
}

describe('session model: start and log (app Task 4)', () => {
  it('startFromRoutine creates the workout with planned sets', () => {
    const { engine, routineId } = setup()
    history(engine, routineId, 100, [SQUAT])
    const workoutId = start(engine, routineId)
    expect(activeWorkout(engine.view())?.id).toBe(workoutId)
    const v = view(engine, workoutId)
    expect(v.workout.routineId).toBe(routineId)
    expect(v.workout.name).toBe('Day A')
    expect(v.groups.map((g) => [g.exerciseId, g.sets.length])).toEqual([
      [SQUAT, 3],
      [BENCH, 3],
    ])
    expect(v.groups[0]?.sets[0]).toMatchObject({ load: { value: 100, unit: 'kg' }, reps: 5 })
    expect(v.groups[1]?.sets[0]).toMatchObject({ load: null, reps: 5, done: false })
    expect(v.currentSetId).toBe(v.groups[0]?.sets[0]?.id)
  })

  it('every planned set records how its load counts (contract v6)', () => {
    const { engine, routineId } = setup([
      { exerciseId: 'Leverage_High_Row' },
      { exerciseId: BENCH },
    ])
    const workoutId = start(engine, routineId)
    const means = engine
      .view()
      .list('sets')
      .filter((row) => row.workoutId === workoutId)
      .map((row) => `${row.exerciseId}:${row.loadMeans}`)
    expect(means.length).toBeGreaterThan(2)
    expect(new Set(means)).toEqual(new Set(['Leverage_High_Row:each', `${BENCH}:total`]))
  })

  it('refuses to start a second session while one is open', () => {
    const { engine, routineId } = setup()
    start(engine, routineId)
    expect(() => start(engine, routineId)).toThrow(RangeError)
  })

  it('as_prescribed logs one set', () => {
    const { engine, routineId } = setup()
    history(engine, routineId, 100, [SQUAT])
    const workoutId = start(engine, routineId)
    const [first, second] = setIds(engine, workoutId)
    const result = completeSet(engine, first as string, 'as_prescribed', {
      now: at('18:35:00'),
      confirmed: false,
    })
    expect(result.status).toBe('logged')
    const sets = view(engine, workoutId).groups[0]?.sets ?? []
    expect(sets.map((s) => s.done)).toEqual([true, false, false])
    expect(sets[0]).toMatchObject({ load: { value: 100, unit: 'kg' }, reps: 5 })
    expect(view(engine, workoutId).currentSetId).toBe(second)
  })

  it('double completeSet returns already_done', () => {
    const { engine, routineId } = setup()
    history(engine, routineId, 100, [SQUAT])
    const workoutId = start(engine, routineId)
    const [first] = setIds(engine, workoutId) as [string]
    const opts = { now: at('18:35:00'), confirmed: false }
    expect(completeSet(engine, first, 'as_prescribed', opts).status).toBe('logged')
    const queued = engine.pending().length
    expect(completeSet(engine, first, 'as_prescribed', opts)).toEqual({ status: 'already_done' })
    expect(engine.pending().length).toBe(queued)
  })

  it('first typed load fills later null-load sets and undo reverts all', () => {
    const { engine, routineId } = setup()
    const workoutId = start(engine, routineId) // no history: every load is null
    const [a, b, c] = setIds(engine, workoutId) as [string, string, string]
    const before = view(engine, workoutId)
    const result = completeSet(
      engine,
      a,
      { load: { value: 60, unit: 'kg' }, reps: 5 },
      { now: at('18:35:00'), confirmed: false },
    )
    if (result.status !== 'logged') throw new Error(result.status)
    const squat = view(engine, workoutId).groups[0]?.sets ?? []
    expect(squat.map((s) => s.load)).toEqual([
      { value: 60, unit: 'kg' },
      { value: 60, unit: 'kg' },
      { value: 60, unit: 'kg' },
    ])
    // Bench is another exercise: untouched.
    expect(view(engine, workoutId).groups[1]?.sets.every((s) => s.load === null)).toBe(true)
    expect(undo(engine, result.undo, { newId }, { now: at('18:36:00') }).status).toBe('saved')
    expect(view(engine, workoutId).groups).toEqual(before.groups)
    expect([a, b, c].every((id) => engine.view().read('sets', id)?.completedAt === null)).toBe(true)
  })

  it('an unknown load blocks completing as prescribed', () => {
    const { engine, routineId } = setup()
    const workoutId = start(engine, routineId)
    const [a] = setIds(engine, workoutId) as [string]
    expect(
      completeSet(engine, a, 'as_prescribed', { now: at('18:35:00'), confirmed: false }),
    ).toEqual({ status: 'blocked', missing: 'load' })
    expect(
      completeSet(
        engine,
        a,
        { load: { value: 60, unit: 'kg' }, reps: null },
        { now: at('18:35:00'), confirmed: false },
      ),
    ).toEqual({ status: 'blocked', missing: 'reps' })
  })

  it('160 kg against 100 kg best asks confirm, confirmed logs', () => {
    const { engine, routineId } = setup()
    history(engine, routineId, 100, [SQUAT])
    const workoutId = start(engine, routineId)
    const [a] = setIds(engine, workoutId) as [string]
    const entry = { load: { value: 160, unit: 'kg' as const }, reps: 5 }
    const asked = completeSet(engine, a, entry, { now: at('18:35:00'), confirmed: false })
    expect(asked).toEqual({ status: 'confirm', flags: ['load_jump'] })
    expect(engine.view().read('sets', a)?.completedAt).toBeNull()
    const logged = completeSet(engine, a, entry, { now: at('18:35:00'), confirmed: true })
    expect(logged.status).toBe('logged')
    expect(engine.view().read('sets', a)?.load).toEqual({ value: 160, unit: 'kg' })
  })

  it('state survives a new engine over the same storage', () => {
    const { storage, engine, routineId } = setup()
    history(engine, routineId, 100, [SQUAT])
    const workoutId = start(engine, routineId)
    const [a, b] = setIds(engine, workoutId) as [string, string]
    completeSet(engine, a, 'as_prescribed', { now: at('18:35:00'), confirmed: false })
    const reopened = engineOver(storage)
    expect(activeWorkout(reopened.view())?.id).toBe(workoutId)
    expect(sessionView(reopened.view(), workoutId)).toEqual(view(engine, workoutId))
    // S1: reopening lands on the first set not done.
    expect(sessionView(reopened.view(), workoutId)?.currentSetId).toBe(b)
  })
})

describe('session model: durability (S1)', () => {
  it('a failed mutate returns failed, writes nothing and never reports logged', () => {
    const { engine, routineId } = setup()
    history(engine, routineId, 100, [SQUAT])
    const workoutId = start(engine, routineId)
    const [a] = setIds(engine, workoutId) as [string]
    const full: SyncEngine = {
      ...engine,
      mutate: () => {
        throw new Error('disk full')
      },
    }
    const result = completeSet(full, a, 'as_prescribed', { now: at('18:35:00'), confirmed: false })
    expect(result.status).toBe('failed')
    expect(engine.view().read('sets', a)?.completedAt).toBeNull()
  })

  it('a failure part way rolls back the writes already made', () => {
    const { engine, routineId } = setup()
    const workoutId = start(engine, routineId)
    const [a, b] = setIds(engine, workoutId) as [string, string]
    let calls = 0
    const flaky: SyncEngine = {
      ...engine,
      mutate: (name, args) => {
        calls += 1
        // The first fill-forward patch fails; the completion before it is rolled back.
        if (calls === 2) throw new Error('disk full')
        return engine.mutate(name, args)
      },
    }
    const entry = { load: { value: 60, unit: 'kg' as const }, reps: 5 }
    const result = completeSet(flaky, a, entry, { now: at('18:35:00'), confirmed: false })
    expect(result.status).toBe('failed')
    expect(engine.view().read('sets', a)).toMatchObject({ completedAt: null, load: null })
    expect(engine.view().read('sets', b)).toMatchObject({ load: null })
  })
})

describe('session model: overnight freeze (S2, D2)', () => {
  // Started 21:00, last set 21:40; the next write comes after midnight and 4 h idle.
  function lateSession() {
    const s = setup()
    history(s.engine, s.routineId, 100, [SQUAT])
    const workoutId = start(s.engine, s.routineId, '2026-12-05T21:00:00.000+01:00')
    const [a, b] = setIds(s.engine, workoutId) as [string, string]
    completeSet(s.engine, a, 'as_prescribed', {
      now: '2026-12-05T21:40:00.000+01:00',
      confirmed: false,
    })
    return { ...s, workoutId, b }
  }
  const NEXT_MORNING = '2026-12-06T07:00:00.000+01:00'

  it("startFromRoutine writes startedAt with the device's local offset", () => {
    const { engine, routineId } = setup()
    const now = clockAt(
      () => Date.parse('2026-12-05T20:00:00Z'),
      () => 120,
    )
    const workoutId = startFromRoutine(engine, routineId, { now, newId })
    const startedAt = String(engine.view().read('workouts', workoutId)?.startedAt)
    expect(startedAt).toBe('2026-12-05T22:00:00.000+02:00')
  })

  it('a frozen session refuses completeSet and writes nothing', () => {
    const { engine, b } = lateSession()
    const queued = engine.pending().length
    const result = completeSet(engine, b, 'as_prescribed', { now: NEXT_MORNING, confirmed: false })
    expect(result).toEqual({ status: 'frozen' })
    expect(engine.pending().length).toBe(queued)
    expect(engine.view().read('sets', b)?.completedAt).toBeNull()
  })

  it('refuses edits, added sets and notes while frozen', () => {
    const { engine, workoutId, b } = lateSession()
    const opts = { now: NEXT_MORNING }
    const queued = engine.pending().length
    expect(editSet(engine, b, { reps: 3 }, opts)).toEqual({ status: 'frozen' })
    expect(addSet(engine, b, { newId }, opts)).toEqual({ status: 'frozen' })
    expect(setSessionNote(engine, workoutId, 'late', opts)).toEqual({ status: 'frozen' })
    expect(engine.pending().length).toBe(queued)
  })

  it('resume lifts the freeze until the next midnight', () => {
    const { engine, workoutId, b } = lateSession()
    const resumedAt = Date.parse(NEXT_MORNING)
    const logged = completeSet(engine, b, 'as_prescribed', {
      now: '2026-12-06T07:01:00.000+01:00',
      confirmed: false,
      activityMs: resumedAt,
    })
    expect(logged.status).toBe('logged')
    // Idle again from 07:01 until after the following midnight: frozen again.
    const c = setIds(engine, workoutId)[2] as string
    const later = completeSet(engine, c, 'as_prescribed', {
      now: '2026-12-07T07:00:00.000+01:00',
      confirmed: false,
      activityMs: resumedAt,
    })
    expect(later).toEqual({ status: 'frozen' })
  })

  it('finish after midnight uses the default end unless one is chosen', () => {
    const a = lateSession()
    const done = finishWorkout(a.engine, a.workoutId, { now: NEXT_MORNING })
    expect(done).toMatchObject({ status: 'finished', endedAt: '2026-12-05T21:40:00.000+01:00' })

    const b = lateSession()
    finishWorkout(b.engine, b.workoutId, { now: NEXT_MORNING, end: NEXT_MORNING })
    expect(b.engine.view().read('workouts', b.workoutId)?.endedAt).toBe(NEXT_MORNING)
  })

  it('a live finish ends now', () => {
    const { engine, workoutId } = lateSession()
    const now = '2026-12-05T22:10:00.000+01:00'
    expect(finishWorkout(engine, workoutId, { now })).toMatchObject({ endedAt: now })
  })

  it('discard of a frozen session tombstones the workout', () => {
    const { engine, workoutId, b } = lateSession()
    discardWorkout(engine, workoutId)
    expect(engine.view().read('workouts', workoutId)).toBeUndefined()
    expect(engine.view().read('sets', b)).toBeUndefined()
    expect(activeWorkout(engine.view())).toBeNull()
  })
})

describe('session model: in-session editing (S3)', () => {
  function logged(items?: ItemSpec[]) {
    const s = setup(items)
    history(s.engine, s.routineId, 100, [SQUAT, BENCH])
    const workoutId = start(s.engine, s.routineId)
    return { ...s, workoutId }
  }
  const opts = { now: at('18:40:00') }

  it('editing a done set recomputes the session volume', () => {
    const { engine, workoutId } = logged()
    const [a] = setIds(engine, workoutId) as [string]
    completeSet(engine, a, 'as_prescribed', { ...opts, confirmed: false })
    expect(view(engine, workoutId).volume).toEqual({ kg: 500, partial: false })
    expect(editSet(engine, a, { reps: 8 }, opts).status).toBe('saved')
    expect(view(engine, workoutId).volume).toEqual({ kg: 800, partial: false })
    expect(editSet(engine, a, { done: false }, opts).status).toBe('saved')
    expect(view(engine, workoutId).volume.kg).toBe(0)
  })

  it('deleting the last set of an exercise is refused unless removing the exercise', () => {
    const { engine, workoutId } = logged()
    const squat = () => view(engine, workoutId).groups[0]?.sets.map((s) => s.id) ?? []
    const [a, b, c] = squat() as [string, string, string]
    expect(deleteSet(engine, a, opts).status).toBe('saved')
    expect(deleteSet(engine, b, opts).status).toBe('saved')
    expect(deleteSet(engine, c, opts)).toEqual({ status: 'last_set' })
    expect(squat()).toEqual([c])
    expect(removeExercise(engine, workoutId, c, opts).status).toBe('saved')
    expect(view(engine, workoutId).groups.map((g) => g.exerciseId)).toEqual([BENCH])
  })

  it('removeExercise deletes logged and planned sets and undo restores the same values under new ids, with parentId links remapped', () => {
    const s = setup([{ exerciseId: SQUAT }])
    const lungeId = perSideExercise(s.engine)
    const { routineId } = routine(s.engine, [
      { exerciseId: lungeId, sets: 2 },
      { exerciseId: BENCH },
    ])
    const workoutId = start(s.engine, routineId)
    const engine = s.engine
    const [left] = setIds(engine, workoutId) as [string]
    completeSet(
      engine,
      left,
      { load: { value: 20, unit: 'kg' }, reps: 8 },
      { ...opts, confirmed: false },
    )
    const rowsOf = () =>
      engine
        .view()
        .list('sets')
        .filter((r) => r.workoutId === workoutId && r.exerciseId === lungeId)
        .sort((a, b) => Number(a.position) - Number(b.position))
    const before = rowsOf()
    expect(before.map((r) => r.side)).toEqual(['left', 'right', 'left', 'right'])
    const removed = removeExercise(engine, workoutId, left, opts)
    if (removed.status !== 'saved') throw new Error(removed.status)
    expect(view(engine, workoutId).groups.map((g) => g.exerciseId)).toEqual([BENCH])
    expect(undo(engine, removed.undo, { newId }, opts).status).toBe('saved')
    const after = rowsOf()
    const oldIds = new Set(before.map((r) => r.id))
    expect(after.every((r) => !oldIds.has(r.id))).toBe(true)
    const strip = (r: Record<string, unknown>) => ({ ...r, id: '', parentId: '' })
    expect(after.map(strip)).toEqual(before.map(strip))
    // Each right row hangs off the new id of the left row before it.
    expect(after.map((r) => r.parentId)).toEqual([null, after[0]?.id, null, after[2]?.id])
  })

  it('add set copies the previous set, not done, right after its exercise; undo removes it', () => {
    const { engine, workoutId } = logged()
    const [a, , c] = setIds(engine, workoutId) as [string, string, string]
    completeSet(
      engine,
      a,
      { load: { value: 102.5, unit: 'kg' }, reps: 4 },
      { ...opts, confirmed: false },
    )
    editSet(engine, c, { load: { value: 105, unit: 'kg' }, reps: 3 }, opts)
    const added = addSet(engine, a, { newId }, opts)
    if (added.status !== 'saved') throw new Error(added.status)
    const groups = view(engine, workoutId).groups
    expect(groups.map((g) => g.sets.length)).toEqual([4, 3])
    expect(groups[0]?.sets[3]).toMatchObject({
      load: { value: 105, unit: 'kg' },
      reps: 3,
      done: false,
    })
    undo(engine, added.undo, { newId }, opts)
    expect(view(engine, workoutId).groups.map((g) => g.sets.length)).toEqual([3, 3])
  })

  it('sets added to a block keep its station', () => {
    const { engine, workoutId } = logged()
    const station = newId()
    engine.mutate('createStation', {
      id: station,
      name: 'Rack 1',
      maker: null,
      model: null,
      equipment: 'barbell',
      exerciseIds: [SQUAT],
      loadConvention: 'total',
    })
    const [a, b, c] = setIds(engine, workoutId) as [string, string, string]
    for (const id of [a, b, c]) engine.mutate('updateSet', { id, patch: { stationId: station } })
    const stationOf = (id: string) => engine.view().read('sets', id)?.stationId
    const added = addSet(engine, a, { newId }, opts)
    if (added.status !== 'saved') throw new Error(added.status)
    const drop = addDrop(engine, a, { newId }, opts)
    if (drop.status !== 'saved') throw new Error(drop.status)
    const squats = engine
      .view()
      .list('sets')
      .filter((r) => r.workoutId === workoutId && r.exerciseId === SQUAT)
    expect(squats).toHaveLength(5)
    expect(squats.map((r) => stationOf(String(r.id)))).toEqual(Array(5).fill(station))
  })

  it('a set row carries its load basis from its snapshot and its station (step 3d)', () => {
    const { engine, workoutId } = logged()
    const station = (loadConvention: string, machineModelId: string | null = null) => {
      const id = newId()
      engine.mutate('createStation', {
        id,
        name: `Station ${loadConvention}`,
        maker: null,
        model: null,
        equipment: 'machine',
        exerciseIds: [SQUAT],
        loadConvention,
        machineModelId,
      })
      return id
    }
    const [a] = setIds(engine, workoutId) as [string]
    const basis = () => view(engine, workoutId).groups[0]?.sets.map((set) => set.basis)
    expect(basis()).toEqual(['total', 'total', 'total'])
    for (const [convention, model, expected] of [
      ['perSide', null, 'perSide'],
      ['perHand', null, 'each'],
      ['machineSetting', null, 'setting'],
      ['total', 'cybex:20000', 'stack'],
      ['total', null, 'total'],
    ] as const) {
      expect(setStation(engine, workoutId, a, station(convention, model), opts).status).toBe(
        'saved',
      )
      expect(basis()).toEqual([expected, expected, expected])
    }
    // A logged set keeps its own meaning: a station whose convention no longer matches the
    // snapshot cannot relabel it.
    const perSide = station('perSide')
    setStation(engine, workoutId, a, perSide, opts)
    completeSet(
      engine,
      a,
      { load: { value: 110, unit: 'kg' }, reps: 5 },
      { ...opts, confirmed: false },
    )
    engine.mutate('updateStation', { id: perSide, patch: { loadConvention: 'total' } })
    expect(basis()?.[0]).toBe('each')
    // A record's line reads the record set's own basis.
    finishWorkout(engine, workoutId, { now: at('19:15:00') })
    const prs = finishSummary(engine.view(), workoutId)?.prs ?? []
    expect(prs.length).toBeGreaterThan(0)
    expect(prs.map((pr) => pr.basis)).toEqual(prs.map(() => 'each'))
  })

  it('an added exercise lands after the current exercise and starts unlogged', () => {
    const { engine, workoutId } = logged()
    const [a] = setIds(engine, workoutId) as [string]
    completeSet(engine, a, 'as_prescribed', { ...opts, confirmed: false })
    const added = addExercise(engine, workoutId, ROW, { newId }, opts)
    expect(added.status).toBe('saved')
    const groups = view(engine, workoutId).groups
    expect(groups.map((g) => g.exerciseId)).toEqual([SQUAT, ROW, BENCH])
    expect(groups[1]?.sets).toHaveLength(1)
    expect(groups[1]?.sets[0]).toMatchObject({ load: null, reps: null, done: false })
    expect(groups[1]?.item).toBeNull()
    // Positions stay contiguous.
    const positions = engine
      .view()
      .list('sets')
      .filter((s) => s.workoutId === workoutId)
      .map((s) => Number(s.position))
      .sort((x, y) => x - y)
    expect(positions).toEqual([0, 1, 2, 3, 4, 5, 6])
  })

  it('an added exercise lands after the current superset and starts unlogged', () => {
    const { engine, workoutId } = logged([
      { exerciseId: SQUAT, sets: 2, group: 'a' },
      { exerciseId: BENCH, sets: 2, group: 'a' },
      { exerciseId: ROW, sets: 1 },
    ])
    expect(addExercise(engine, workoutId, CURL, { newId }, opts).status).toBe('saved')
    const groups = view(engine, workoutId).groups
    expect(groups.map((g) => [g.exerciseId, g.sets.length])).toEqual([
      [SQUAT, 2],
      [BENCH, 2],
      [CURL, 1],
      [ROW, 1],
    ])
    expect(groups[2]?.item).toBeNull()
    expect(groups[2]?.sets[0]?.done).toBe(false)
  })

  it('a blank session note is stored as null', () => {
    const { engine, workoutId } = logged()
    setSessionNote(engine, workoutId, '  felt strong ', opts)
    expect(engine.view().read('workouts', workoutId)?.note).toBe('felt strong')
    setSessionNote(engine, workoutId, '   ', opts)
    expect(engine.view().read('workouts', workoutId)?.note).toBeNull()
  })

  it('pinning an exercise note updates the routine item', () => {
    const { engine, workoutId, itemIds } = logged([
      { exerciseId: SQUAT, note: 'belt on' },
      { exerciseId: BENCH },
    ])
    const groups = view(engine, workoutId).groups
    expect(groups[0]?.item?.note).toBe('belt on')
    expect(
      pinExerciseNote(engine, workoutId, String(groups[1]?.item?.id), 'pause reps', opts).status,
    ).toBe('saved')
    expect(engine.view().read('routine_items', String(itemIds[1]))?.note).toBe('pause reps')
    expect(view(engine, workoutId).groups[1]?.item?.note).toBe('pause reps')
    pinExerciseNote(engine, workoutId, String(itemIds[1]), ' ', opts)
    expect(engine.view().read('routine_items', String(itemIds[1]))?.note).toBeNull()
  })

  it('a repeated exercise maps each block to its own routine item', () => {
    const { engine, workoutId, itemIds } = logged([
      { exerciseId: SQUAT, sets: 1 },
      { exerciseId: BENCH, sets: 1 },
      { exerciseId: SQUAT, sets: 1 },
    ])
    expect(view(engine, workoutId).groups.map((g) => g.item?.id)).toEqual(itemIds)
  })

  it('finish deletes undone sets and keeps done ones', () => {
    const { engine, workoutId } = logged()
    const [a] = setIds(engine, workoutId) as [string]
    completeSet(engine, a, 'as_prescribed', { ...opts, confirmed: false })
    const finished = finishWorkout(engine, workoutId, { now: at('19:00:00') })
    expect(finished).toEqual({
      status: 'finished',
      deleted: 5,
      endedAt: at('19:00:00'),
      undo: expect.objectContaining({ token: expect.objectContaining({ workoutId }) }),
    })
    expect(activeWorkout(engine.view())).toBeNull()
    const sets = engine
      .view()
      .list('sets')
      .filter((s) => s.workoutId === workoutId)
    expect(sets.map((s) => s.id)).toEqual([a])
  })

  it('an edit after finish is accepted and changes PRs', () => {
    const { engine, workoutId } = logged()
    const [a] = setIds(engine, workoutId) as [string]
    completeSet(engine, a, 'as_prescribed', { ...opts, confirmed: false })
    finishWorkout(engine, workoutId, { now: at('19:00:00') })
    const squat = exerciseById(SQUAT)
    if (!squat) throw new Error('catalogue')
    const best = () => exercisePRs(workoutsOf(engine.view()), squat).heaviestLoad?.kg
    expect(best()).toBe(100)
    // A day later: a finished workout is never frozen.
    const edited = editSet(
      engine,
      a,
      { load: { value: 110, unit: 'kg' } },
      {
        now: '2026-12-07T09:00:00.000+01:00',
      },
    )
    expect(edited.status).toBe('saved')
    expect(best()).toBe(110)
  })
})

describe('session model: finish summary', () => {
  it('reports duration, done sets, volume and this session PRs', () => {
    const { engine, routineId } = setup()
    history(engine, routineId, 100, [SQUAT])
    const workoutId = start(engine, routineId)
    const [a] = setIds(engine, workoutId) as [string]
    completeSet(
      engine,
      a,
      { load: { value: 110, unit: 'kg' }, reps: 5 },
      {
        now: at('18:35:00'),
        confirmed: false,
      },
    )
    finishWorkout(engine, workoutId, { now: at('19:15:00') })
    const summary = finishSummary(engine.view(), workoutId)
    expect(summary).toMatchObject({
      name: 'Day A',
      durationMs: 45 * 60_000,
      setsDone: 1,
      volume: { kg: 550, partial: false },
    })
    expect(summary?.prs.map((p) => [p.exerciseName, p.metric])).toContainEqual([
      'Barbell Full Squat',
      'load',
    ])
    // A barbell load is weight, not assistance.
    expect(summary?.prs.every((p) => !p.assisted)).toBe(true)
  })

  it('an assisted exercise shows less assistance as a PR, marked as assistance', () => {
    const storage = createMemoryReplicaStorage()
    const engine = engineOver(storage)
    const dip = newId()
    engine.mutate('createExercise', {
      id: dip,
      name: 'Assisted Dip',
      equipment: 'machine',
      primary: ['triceps'],
      secondary: [],
      mechanic: 'compound',
      loadKind: 'assisted',
      perSide: false,
      instructions: [],
      images: [],
    })
    const { routineId } = routine(engine, [{ exerciseId: dip }])
    history(engine, routineId, 40, [dip])
    const workoutId = start(engine, routineId)
    const [a] = setIds(engine, workoutId) as [string]
    completeSet(
      engine,
      a,
      { load: { value: 30, unit: 'kg' }, reps: 5 },
      { now: at('18:35:00'), confirmed: false },
    )
    finishWorkout(engine, workoutId, { now: at('19:15:00') })
    const prs = finishSummary(engine.view(), workoutId)?.prs ?? []
    expect(
      prs.map((p) => [p.exerciseName, p.metric, p.value, p.previousValue, p.assisted]),
    ).toEqual([['Assisted Dip', 'assistance', 30, 40, true]])
    expect(prSetText(prs[0] as (typeof prs)[number], 'kg')).toEqual({
      text: '30 kg assist × 5',
      label: '30 kilograms of assistance, 5 reps',
    })
  })
})

describe('session model: empty session', () => {
  it('starts an open workout with no routine and no sets', () => {
    const storage = createMemoryReplicaStorage()
    const engine = engineOver(storage)
    const workoutId = startEmpty(engine, { now: () => NOW, newId })
    const v = view(engine, workoutId)
    expect(v.workout).toMatchObject({ routineId: null, endedAt: null, startedAt: NOW })
    expect(v.groups).toEqual([])
    expect(v.currentSetId).toBeNull()
    expect(addExercise(engine, workoutId, BENCH, { newId }, { now: NOW }).status).toBe('saved')
    expect(view(engine, workoutId).groups.map((g) => g.exerciseId)).toEqual([BENCH])
  })
})

describe('session model: next up (start screen)', () => {
  it('names the scheduled routine from the plan, and null without a plan', () => {
    const { storage, engine, routineId } = setup()
    expect(nextUp(engine.view(), NOW)).toBeNull()
    const planId = newId()
    storage.applyChange({
      id: planId,
      op: 'put',
      table: 'plan',
      row: {
        id: planId,
        mode: 'week',
        week: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: routineId, sun: null },
      },
    })
    // 2026-12-05 is a Saturday.
    const fresh = engineOver(storage)
    expect(nextUp(fresh.view(), NOW)).toEqual({
      routineId,
      title: 'Next: Day A',
      detail: 'Today · Saturday',
    })
  })
})

/** An engine and a session store over one SQLite database, like the app. */
function onDb(db: SqlDb = nodeSqlDb(':memory:')) {
  const storage = createSqliteReplica(db)
  return { db, storage, engine: engineOver(storage), store: createSessionStore(db) }
}

function dbSession(): {
  db: SqlDb
  engine: SyncEngine
  store: SessionStore
  workoutId: string
  ids: string[]
} {
  const s = onDb()
  const { routineId } = routine(s.engine, [{ exerciseId: SQUAT }, { exerciseId: BENCH }])
  history(s.engine, routineId, 100, [SQUAT, BENCH])
  const workoutId = start(s.engine, routineId)
  return { ...s, workoutId, ids: setIds(s.engine, workoutId) }
}

describe('session model: drafts (S1)', () => {
  const T = Date.parse(at('18:40:00'))
  const typed = { load: { value: 105, unit: 'kg' as const }, reps: 4 }

  it('a draft is shown but never counts toward volume or progression', () => {
    const { engine, store, workoutId, ids } = dbSession()
    const queued = engine.pending().length
    keepDraft(store, { id: ids[0] as string, workoutId }, typed, T)
    const v = sessionView(engine.view(), workoutId, store.draftsFor(workoutId))
    expect(v?.groups[0]?.sets[0]?.draft).toEqual({ ...typed, rir: null, notSaved: false })
    expect(v?.groups[0]?.sets[0]?.load).toEqual({ value: 100, unit: 'kg' })
    expect(v?.volume).toEqual({ kg: 0, partial: false })
    expect(v?.doneCount).toBe(0)
    // Nothing reaches the sync queue, so nothing reaches history or progression.
    expect(engine.pending().length).toBe(queued)
    expect(engine.view().read('sets', ids[0] as string)?.load).toEqual({ value: 100, unit: 'kg' })
  })

  it('a draft survives a new engine and a new drafts store over the same db', () => {
    const { db, store, workoutId, ids } = dbSession()
    keepDraft(store, { id: ids[1] as string, workoutId }, typed, T)
    const again = onDb(db)
    const v = sessionView(again.engine.view(), workoutId, again.store.draftsFor(workoutId))
    expect(v?.groups[0]?.sets[1]?.draft).toEqual({ ...typed, rir: null, notSaved: false })
  })

  it('completing a set clears its draft and logs the draft values', () => {
    const { engine, store, workoutId, ids } = dbSession()
    const a = ids[0] as string
    keepDraft(store, { id: a, workoutId }, typed, T)
    const result = completeSet(engine, a, 'as_prescribed', {
      now: at('18:41:00'),
      confirmed: false,
      store,
    })
    expect(result.status).toBe('logged')
    expect(engine.view().read('sets', a)).toMatchObject({ load: typed.load, reps: 4 })
    expect(store.draft(a)).toBeNull()
  })

  it('discard and finish drop the session drafts', () => {
    const one = dbSession()
    keepDraft(one.store, { id: one.ids[0] as string, workoutId: one.workoutId }, typed, T)
    resumeSession(one.store, one.workoutId, T)
    discardWorkout(one.engine, one.workoutId, { store: one.store })
    expect(one.store.draftsFor(one.workoutId)).toEqual([])
    expect(one.store.ui(one.workoutId).resumedAtMs).toBeNull()

    const two = dbSession()
    completeSet(two.engine, two.ids[0] as string, 'as_prescribed', {
      now: at('18:41:00'),
      confirmed: false,
    })
    keepDraft(two.store, { id: two.ids[1] as string, workoutId: two.workoutId }, typed, T)
    finishWorkout(two.engine, two.workoutId, { now: at('19:00:00'), store: two.store })
    expect(two.store.draftsFor(two.workoutId)).toEqual([])
  })

  it('a failed mutate returns failed, keeps the draft and never reports logged', () => {
    const { engine, store, ids } = dbSession()
    const a = ids[0] as string
    const full: SyncEngine = {
      ...engine,
      mutate: () => {
        throw new Error('disk full')
      },
    }
    const result = completeSet(full, a, typed, { now: at('18:41:00'), confirmed: false, store })
    expect(result.status).toBe('failed')
    expect(engine.view().read('sets', a)?.completedAt).toBeNull()
    // The row keeps the visible values, marked not saved, for Retry.
    expect(store.draft(a)).toMatchObject({ ...typed, notSaved: true })
    const retry = completeSet(engine, a, 'as_prescribed', {
      now: at('18:42:00'),
      confirmed: false,
      store,
    })
    expect(retry.status).toBe('logged')
    expect(store.draft(a)).toBeNull()
  })

  it('backgrounding with an open keypad writes one draft', () => {
    const { store, workoutId, ids } = dbSession()
    backgroundSession(store, workoutId, { setId: ids[2] as string, ...typed }, T)
    expect(store.draftsFor(workoutId)).toEqual([
      { setId: ids[2], workoutId, ...typed, rir: null, notSaved: false, updatedAtMs: T },
    ])
    expect(store.ui(workoutId)).toMatchObject({ lastSeenMs: T, keypadSetId: ids[2] })
    backgroundSession(store, workoutId, null, T + 1)
    expect(store.draftsFor(workoutId)).toHaveLength(1)
    expect(store.ui(workoutId).keypadSetId).toBeNull()
  })

  it('returning after 5 minutes reports keypad closed with the draft intact', () => {
    const { store, workoutId, ids } = dbSession()
    const setId = ids[2] as string
    backgroundSession(store, workoutId, { setId, ...typed }, T)
    expect(returnToSession(store, workoutId, T + RETURN_CLOSES_EDITOR_MS - 1)).toEqual({
      keypadSetId: setId,
    })
    expect(returnToSession(store, workoutId, T + RETURN_CLOSES_EDITOR_MS)).toEqual({
      keypadSetId: null,
    })
    expect(store.ui(workoutId).keypadSetId).toBeNull()
    expect(store.draft(setId)).toMatchObject(typed)
  })

  it('reopen picks the first not-done set', () => {
    const { db, engine, workoutId, ids } = dbSession()
    completeSet(engine, ids[0] as string, 'as_prescribed', {
      now: at('18:41:00'),
      confirmed: false,
    })
    expect(sessionView(onDb(db).engine.view(), workoutId)?.currentSetId).toBe(ids[1])
  })
})

describe('session model: Resume is persisted (S2)', () => {
  it('a kill after Resume does not bring the prompt back', () => {
    const s = onDb()
    const { routineId } = routine(s.engine, [{ exerciseId: SQUAT }])
    history(s.engine, routineId, 100, [SQUAT])
    const workoutId = start(s.engine, routineId, '2026-12-05T21:00:00.000+01:00')
    const [a, b] = setIds(s.engine, workoutId) as [string, string]
    completeSet(s.engine, a, 'as_prescribed', {
      now: '2026-12-05T21:40:00.000+01:00',
      confirmed: false,
    })
    const morning = '2026-12-06T07:00:00.000+01:00'
    expect(
      completeSet(s.engine, b, 'as_prescribed', { now: morning, confirmed: false, store: s.store }),
    ).toEqual({ status: 'frozen' })
    resumeSession(s.store, workoutId, Date.parse(morning))
    const relaunched = onDb(s.db)
    const result = completeSet(relaunched.engine, b, 'as_prescribed', {
      now: '2026-12-06T07:02:00.000+01:00',
      confirmed: false,
      store: relaunched.store,
    })
    expect(result).toMatchObject({ status: 'logged' })
  })
})

describe('session model: repeat-tap guard', () => {
  it('a bounce on the Done button after a log never logs the next set', () => {
    const { engine, routineId } = setup()
    history(engine, routineId, 100, [SQUAT])
    const workoutId = start(engine, routineId)
    const [a, b] = setIds(engine, workoutId) as [string, string]
    const guard = createTapGuard(800)
    // The screen's handler: the press carries the set id shown when it rendered.
    const press = (setId: string, ms: number) =>
      guard.accept(ms) &&
      completeSet(engine, setId, 'as_prescribed', { now: at('18:35:00'), confirmed: false })
    expect(press(a, 1000)).toMatchObject({ status: 'logged' })
    // After the log the button shows set b; the bounce 120 ms later is swallowed.
    expect(press(b, 1120)).toBe(false)
    expect(engine.view().read('sets', b)?.completedAt).toBeNull()
    expect(press(b, 2000)).toMatchObject({ status: 'logged' })
  })
})

describe('session model: move exercise (S3)', () => {
  const opts = { now: at('18:40:00') }
  const order = (engine: SyncEngine, workoutId: string) =>
    view(engine, workoutId).groups.map((g) => g.exerciseId)

  it('moves an exercise down and up, refuses at the edges, positions stay contiguous', () => {
    const { engine, routineId } = setup([
      { exerciseId: SQUAT, sets: 2 },
      { exerciseId: BENCH, sets: 2 },
      { exerciseId: ROW, sets: 1 },
    ])
    const workoutId = start(engine, routineId)
    const squatSet = setIds(engine, workoutId)[0] as string
    const down = moveExercise(engine, workoutId, squatSet, 'down', opts)
    expect(down).toMatchObject({ status: 'moved', position: 2 })
    expect(order(engine, workoutId)).toEqual([BENCH, SQUAT, ROW])
    const positions = engine
      .view()
      .list('sets')
      .filter((r) => r.workoutId === workoutId)
      .map((r) => Number(r.position))
      .sort((x, y) => x - y)
    expect(positions).toEqual([0, 1, 2, 3, 4])
    const rowSet = view(engine, workoutId).groups[2]?.sets[0]?.id as string
    expect(moveExercise(engine, workoutId, rowSet, 'down', opts)).toEqual({ status: 'refused' })
    expect(moveExercise(engine, workoutId, squatSet, 'up', opts)).toMatchObject({ position: 1 })
    expect(order(engine, workoutId)).toEqual([SQUAT, BENCH, ROW])
    // Undo puts it back.
    const again = moveExercise(engine, workoutId, squatSet, 'down', opts)
    if (again.status !== 'moved') throw new Error(again.status)
    undo(engine, again.undo, { newId }, opts)
    expect(order(engine, workoutId)).toEqual([SQUAT, BENCH, ROW])
  })

  it('a superset moves as a whole, and a single exercise jumps the whole superset', () => {
    const { engine, routineId } = setup([
      { exerciseId: SQUAT, sets: 1, group: 'a' },
      { exerciseId: BENCH, sets: 1, group: 'a' },
      { exerciseId: ROW, sets: 1 },
    ])
    const workoutId = start(engine, routineId)
    const [squatSet, , rowSet] = setIds(engine, workoutId) as [string, string, string]
    expect(moveExercise(engine, workoutId, squatSet, 'down', opts)).toMatchObject({ position: 2 })
    expect(order(engine, workoutId)).toEqual([ROW, SQUAT, BENCH])
    expect(moveExercise(engine, workoutId, rowSet, 'down', opts)).toMatchObject({ position: 2 })
    expect(order(engine, workoutId)).toEqual([SQUAT, BENCH, ROW])
  })

  it('refuses while frozen', () => {
    const { engine, routineId } = setup()
    const workoutId = start(engine, routineId, '2026-12-05T21:00:00.000+01:00')
    const first = setIds(engine, workoutId)[0] as string
    expect(
      moveExercise(engine, workoutId, first, 'down', { now: '2026-12-06T07:00:00.000+01:00' }),
    ).toEqual({ status: 'frozen' })
  })
})

describe('session model: adding from a routine item (S3)', () => {
  it('an exercise added from a routine item gets history-planned sets', () => {
    const { engine, routineId, itemIds } = setup([
      { exerciseId: SQUAT, sets: 3 },
      { exerciseId: BENCH, sets: 2 },
    ])
    history(engine, routineId, 80, [BENCH])
    const workoutId = start(engine, routineId)
    const bench = view(engine, workoutId).groups[1]?.sets[0]?.id as string
    removeExercise(engine, workoutId, bench, { now: NOW })
    expect(missingItems(engine.view(), workoutId).map((i) => i.id)).toEqual([itemIds[1]])
    const added = addExercise(engine, workoutId, BENCH, { newId }, { now: NOW }, itemIds[1])
    expect(added.status).toBe('saved')
    const groups = view(engine, workoutId).groups
    expect(groups.map((g) => g.exerciseId)).toEqual([SQUAT, BENCH])
    expect(groups[1]?.sets.map((s) => [s.load?.value, s.reps])).toEqual([
      [80, 5],
      [80, 5],
    ])
    expect(groups[1]?.item?.id).toBe(itemIds[1])
    expect(missingItems(engine.view(), workoutId)).toEqual([])
  })

  it('a triple item re-added after its history grew a set gets every set at its own position', () => {
    const triple: ProgressionRule = {
      kind: 'triple',
      step: { value: 2.5, unit: 'kg' },
      deload: null,
      maxSets: 3,
    }
    const { engine, routineId, itemIds } = setup([
      { exerciseId: SQUAT, sets: 3 },
      { exerciseId: BENCH, sets: 2, progression: triple },
    ])
    // Two sets of 5 at the top of 5-5: triple adds a third set next time.
    history(engine, routineId, 80, [BENCH, BENCH])
    const workoutId = start(engine, routineId)
    expect(view(engine, workoutId).groups[1]?.sets).toHaveLength(3)
    const bench = view(engine, workoutId).groups[1]?.sets[0]?.id as string
    removeExercise(engine, workoutId, bench, { now: NOW })
    const added = addExercise(engine, workoutId, BENCH, { newId }, { now: NOW }, itemIds[1])
    expect(added.status).toBe('saved')
    const positions = engine
      .view()
      .list('sets')
      .filter((row) => row.workoutId === workoutId)
      .map((row) => Number(row.position))
      .sort((a, b) => a - b)
    expect(positions).toEqual([0, 1, 2, 3, 4, 5])
    const groups = view(engine, workoutId).groups
    expect(groups.map((g) => [g.exerciseId, g.sets.length])).toEqual([
      [SQUAT, 3],
      [BENCH, 3],
    ])
  })
})

describe('session model: finish decision and guards', () => {
  it('finishDecision: frozen shows the sheet, nothing done discards, anything else confirms', () => {
    const { engine, routineId } = setup([{ exerciseId: SQUAT, sets: 2 }])
    history(engine, routineId, 100, [SQUAT])
    const workoutId = start(engine, routineId, '2026-12-05T21:00:00.000+01:00')
    const [a, b] = setIds(engine, workoutId) as [string, string]
    const at2130 = { now: '2026-12-05T21:30:00.000+01:00' }
    expect(finishDecision(engine.view(), workoutId, at2130)).toEqual({ kind: 'discard' })
    completeSet(engine, a, 'as_prescribed', { ...at2130, confirmed: false })
    expect(finishDecision(engine.view(), workoutId, at2130)).toEqual({ kind: 'confirm', undone: 1 })
    expect(
      finishDecision(engine.view(), workoutId, { now: '2026-12-06T07:00:00.000+01:00' }),
    ).toEqual({
      kind: 'frozen',
    })
    completeSet(engine, b, 'as_prescribed', { ...at2130, confirmed: false })
    // Every set done still asks first: one stray tap never ends the workout.
    expect(finishDecision(engine.view(), workoutId, at2130)).toEqual({ kind: 'confirm', undone: 0 })
    finishWorkout(engine, workoutId, at2130)
    expect(finishDecision(engine.view(), workoutId, at2130)).toEqual({ kind: 'gone' })
  })

  it('finishDecision with an overnight end still confirms undone sets and offers discard', () => {
    const { engine, routineId } = setup([{ exerciseId: SQUAT, sets: 2 }])
    history(engine, routineId, 100, [SQUAT])
    const workoutId = start(engine, routineId, '2026-12-05T21:00:00.000+01:00')
    const [a] = setIds(engine, workoutId) as [string, string]
    const overnight = {
      now: '2026-12-06T07:00:00.000+01:00',
      end: '2026-12-05T21:45:00.000+01:00',
    }
    // The overnight sheet settled the end, not what happens to the sets.
    expect(finishDecision(engine.view(), workoutId, overnight)).toEqual({ kind: 'discard' })
    completeSet(engine, a, 'as_prescribed', {
      now: '2026-12-05T21:30:00.000+01:00',
      confirmed: false,
    })
    expect(finishDecision(engine.view(), workoutId, overnight)).toEqual({
      kind: 'confirm',
      undone: 1,
    })
  })

  it('a set deleted under an open editor reports gone from every set action, writing nothing', () => {
    const { engine, routineId } = setup()
    const workoutId = start(engine, routineId)
    const [a, b] = setIds(engine, workoutId) as [string, string]
    // Deleted elsewhere (a sync or an agent) while the editor still holds its id.
    expect(deleteSet(engine, b, { now: NOW }).status).toBe('saved')
    const before = JSON.stringify(engine.view().list('sets'))
    const gone = { status: 'gone' }
    const opts = { now: NOW }
    expect(completeSet(engine, b, 'as_prescribed', { ...opts, confirmed: true })).toEqual(gone)
    expect(editSet(engine, b, { reps: 3 }, opts)).toEqual(gone)
    expect(deleteSet(engine, b, opts)).toEqual(gone)
    expect(addSet(engine, b, { newId }, opts)).toEqual(gone)
    expect(addDrop(engine, b, { newId }, opts)).toEqual(gone)
    expect(addBurst(engine, b, { newId }, opts)).toEqual(gone)
    expect(JSON.stringify(engine.view().list('sets'))).toBe(before)
    expect(engine.view().read('sets', a)).toBeDefined()
  })

  it('a double finish or discard reports gone instead of throwing', () => {
    const { engine, routineId } = setup()
    const workoutId = start(engine, routineId)
    const [a] = setIds(engine, workoutId) as [string]
    completeSet(
      engine,
      a,
      { load: { value: 50, unit: 'kg' }, reps: 5 },
      { now: NOW, confirmed: false },
    )
    expect(finishWorkout(engine, workoutId, { now: at('19:00:00') }).status).toBe('finished')
    expect(finishWorkout(engine, workoutId, { now: at('19:00:01') })).toEqual({ status: 'gone' })
    const other = startEmpty(engine, { now: () => at('19:10:00'), newId })
    expect(discardWorkout(engine, other)).toEqual({ status: 'discarded' })
    expect(discardWorkout(engine, other)).toEqual({ status: 'gone' })
  })

  it('a start that fails part way leaves no half-started workout', () => {
    const { engine, routineId } = setup()
    let calls = 0
    const flaky: SyncEngine = {
      ...engine,
      mutate: (name, args) => {
        calls += 1
        if (calls === 4) throw new Error('disk full')
        return engine.mutate(name, args)
      },
    }
    expect(() => start(flaky, routineId)).toThrow('disk full')
    expect(activeWorkout(engine.view())).toBeNull()
    expect(engine.view().list('sets')).toEqual([])
  })

  it('undo is refused while frozen and is all-or-nothing', () => {
    const { engine, routineId } = setup()
    const workoutId = start(engine, routineId, '2026-12-05T21:00:00.000+01:00')
    const [a] = setIds(engine, workoutId) as [string]
    const logged = completeSet(
      engine,
      a,
      { load: { value: 60, unit: 'kg' }, reps: 5 },
      {
        now: '2026-12-05T21:10:00.000+01:00',
        confirmed: false,
      },
    )
    if (logged.status !== 'logged') throw new Error(logged.status)
    expect(undo(engine, logged.undo, { newId }, { now: '2026-12-06T07:00:00.000+01:00' })).toEqual({
      status: 'frozen',
    })
    let calls = 0
    const flaky: SyncEngine = {
      ...engine,
      mutate: (name, args) => {
        calls += 1
        if (calls === 2) throw new Error('disk full')
        return engine.mutate(name, args)
      },
    }
    const before = view(engine, workoutId).groups
    const failed = undo(flaky, logged.undo, { newId }, { now: '2026-12-05T21:11:00.000+01:00' })
    expect(failed.status).toBe('failed')
    expect(view(engine, workoutId).groups).toEqual(before)
  })
})

describe('fix round 2: drafts never lift the freeze', () => {
  it('a draft typed after an overnight idle gap does not let Done log into last night', () => {
    const s = onDb()
    const { routineId } = routine(s.engine, [{ exerciseId: SQUAT }])
    history(s.engine, routineId, 100, [SQUAT])
    const workoutId = start(s.engine, routineId, '2026-12-05T21:00:00.000+01:00')
    const [a, b] = setIds(s.engine, workoutId) as [string, string]
    completeSet(s.engine, a, 'as_prescribed', {
      now: '2026-12-05T21:30:00.000+01:00',
      confirmed: false,
    })
    // 07:00 next morning: the user types a weight into set b and keeps it as a draft.
    const morning = Date.parse('2026-12-06T07:00:00.000+01:00')
    keepDraft(s.store, { id: b, workoutId }, { load: { value: 105, unit: 'kg' }, reps: 5 }, morning)
    backgroundSession(
      s.store,
      workoutId,
      { setId: b, load: { value: 105, unit: 'kg' }, reps: 5 },
      morning,
    )
    const queued = s.engine.pending().length
    const result = completeSet(s.engine, b, 'as_prescribed', {
      now: '2026-12-06T07:01:00.000+01:00',
      confirmed: false,
      store: s.store,
    })
    expect(result).toEqual({ status: 'frozen' })
    expect(s.engine.pending().length).toBe(queued)
    // An explicit Resume lifts it; the draft is then logged.
    resumeSession(s.store, workoutId, Date.parse('2026-12-06T07:02:00.000+01:00'))
    const resumed = completeSet(s.engine, b, 'as_prescribed', {
      now: '2026-12-06T07:03:00.000+01:00',
      confirmed: false,
      store: s.store,
    })
    expect(resumed.status).toBe('logged')
    expect(s.engine.view().read('sets', b)?.load).toEqual({ value: 105, unit: 'kg' })
  })

  it('a draft written while live still counts as activity', () => {
    const s = onDb()
    const { routineId } = routine(s.engine, [{ exerciseId: SQUAT }])
    history(s.engine, routineId, 100, [SQUAT])
    const workoutId = start(s.engine, routineId, '2026-12-05T21:00:00.000+01:00')
    const [, b] = setIds(s.engine, workoutId) as [string, string]
    // Typed at 23:50, logged at 03:00: under 4 h idle from the draft, so still live.
    keepDraft(
      s.store,
      { id: b, workoutId },
      { load: { value: 100, unit: 'kg' }, reps: 5 },
      Date.parse('2026-12-05T23:50:00.000+01:00'),
    )
    const result = completeSet(s.engine, b, 'as_prescribed', {
      now: '2026-12-06T03:00:00.000+01:00',
      confirmed: false,
      store: s.store,
    })
    expect(result.status).toBe('logged')
  })
})

describe('fix round 2: the primary slot and the repeat-tap guard', () => {
  it('a bounce after logging the final set is dropped even though the slot now says Finish', () => {
    const { engine, routineId } = setup([{ exerciseId: SQUAT, sets: 1 }])
    history(engine, routineId, 100, [SQUAT])
    const workoutId = start(engine, routineId)
    const guard = createTapGuard(800)
    const opts = { now: at('18:35:00') }
    // The screen's handler: every press on the slot goes through the guard first.
    const press = (ms: number) => {
      if (!guard.accept(ms)) return 'dropped'
      const action = primaryAction(engine.view(), workoutId)
      if (action.kind === 'done')
        return completeSet(engine, action.setId, 'as_prescribed', { ...opts, confirmed: false })
          .status
      if (action.kind === 'finish') return finishWorkout(engine, workoutId, opts).status
      return action.kind
    }
    expect(primaryAction(engine.view(), workoutId).kind).toBe('done')
    expect(press(1000)).toBe('logged')
    expect(primaryAction(engine.view(), workoutId)).toEqual({ kind: 'finish' })
    expect(press(1150)).toBe('dropped')
    expect(activeWorkout(engine.view())?.id).toBe(workoutId)
    expect(press(2500)).toBe('finished')
  })

  it('primaryAction: done for a loggable current set, enter when weight or reps are missing', () => {
    const { engine, routineId } = setup([{ exerciseId: SQUAT, sets: 1 }])
    const workoutId = start(engine, routineId) // no history: no weight
    const [a] = setIds(engine, workoutId) as [string]
    expect(primaryAction(engine.view(), workoutId)).toEqual({ kind: 'enter', setId: a })
    const store = createSessionStore(nodeSqlDb(':memory:'))
    keepDraft(
      store,
      { id: a, workoutId },
      { load: { value: 40, unit: 'kg' }, reps: 5 },
      Date.parse(NOW),
    )
    expect(primaryAction(engine.view(), workoutId, store.draftsFor(workoutId))).toEqual({
      kind: 'done',
      setId: a,
    })
    expect(
      primaryAction(engine.view(), startEmpty(createEngineForEmpty(), { now: () => NOW, newId })),
    ).toEqual({ kind: 'none' })
  })
})

function createEngineForEmpty(): SyncEngine {
  return engineOver(createMemoryReplicaStorage())
}

describe('fix round 2: editor state', () => {
  it('closing the editor forgets it, and a logged set is never reopened', () => {
    const { engine, store, workoutId, ids } = dbSession()
    const [a, b] = ids as [string, string]
    const T = Date.parse(at('18:40:00'))
    backgroundSession(store, workoutId, { setId: a, load: { value: 100, unit: 'kg' }, reps: 5 }, T)
    completeSet(engine, a, 'as_prescribed', { now: at('18:41:00'), confirmed: false, store })
    expect(returnToSession(store, workoutId, T + 1000, engine.view())).toEqual({
      keypadSetId: null,
    })
    backgroundSession(store, workoutId, { setId: b, load: { value: 100, unit: 'kg' }, reps: 5 }, T)
    closeEditor(store, workoutId)
    expect(store.ui(workoutId).keypadSetId).toBeNull()
    expect(returnToSession(store, workoutId, T + 1000, engine.view())).toEqual({
      keypadSetId: null,
    })
  })

  it('mark not done keeps weight and reps edited in the same sheet', () => {
    const { engine, workoutId, ids } = dbSession()
    const a = ids[0] as string
    completeSet(engine, a, 'as_prescribed', { now: at('18:41:00'), confirmed: false })
    editSet(
      engine,
      a,
      { load: { value: 90, unit: 'kg' }, reps: 3, done: false },
      { now: at('18:42:00') },
    )
    expect(engine.view().read('sets', a)).toMatchObject({
      load: { value: 90, unit: 'kg' },
      reps: 3,
      completedAt: null,
    })
    expect(view(engine, workoutId).currentSetId).toBe(a)
  })
})

describe('undo keeps typed values (S1 drafts)', () => {
  const now = at('18:41:00')
  const T = Date.parse(now)
  const typed = { load: { value: 105, unit: 'kg' as const }, reps: 4 }

  it('undoing a log keeps the open editor values and puts back the logged set draft', () => {
    const { engine, store, workoutId, ids } = dbSession()
    const [a, b] = ids as [string, string]
    keepDraft(store, { id: a, workoutId }, typed, T)
    const logged = completeSet(engine, a, 'as_prescribed', { now, confirmed: false, store })
    if (logged.status !== 'logged') throw new Error(logged.status)
    expect(store.draft(a)).toBeNull()
    // The user types into set b (not kept), then undoes the log of set a.
    const editor = { setId: b, load: { value: 110, unit: 'kg' as const }, reps: 3 }
    expect(undo(engine, logged.undo, { newId }, { now, store, editor }).status).toBe('saved')
    expect(store.draft(a)).toMatchObject({ ...typed, notSaved: false })
    expect(store.draft(b)).toMatchObject({ load: editor.load, reps: 3, notSaved: false })
    const sets =
      sessionView(engine.view(), workoutId, store.draftsFor(workoutId))?.groups[0]?.sets ?? []
    expect(sets.map((s) => s.draft?.load?.value ?? null)).toEqual([105, 110, null])
  })

  it('undoing a delete restores the draft on the set it brings back, and keeps the others', () => {
    const { engine, store, workoutId, ids } = dbSession()
    const [a, , c] = ids as [string, string, string]
    keepDraft(store, { id: a, workoutId }, typed, T)
    keepDraft(store, { id: c, workoutId }, { load: { value: 95, unit: 'kg' }, reps: 6 }, T)
    const deleted = deleteSet(engine, c, { now, store })
    if (deleted.status !== 'saved') throw new Error(deleted.status)
    expect(store.draft(c)).toBeNull()
    expect(undo(engine, deleted.undo, { newId }, { now, store }).status).toBe('saved')
    const sets =
      sessionView(engine.view(), workoutId, store.draftsFor(workoutId))?.groups[0]?.sets ?? []
    expect(sets).toHaveLength(3)
    expect(sets[0]?.draft).toMatchObject(typed)
    // The set comes back under a new id, with its draft.
    expect(sets[2]?.id).not.toBe(c)
    expect(sets[2]?.draft).toMatchObject({ load: { value: 95, unit: 'kg' }, reps: 6 })
  })

  it('a set the undo removes keeps no draft, typed or kept', () => {
    const { engine, store, workoutId, ids } = dbSession()
    const added = addSet(engine, ids[0] as string, { newId }, { now, store })
    if (added.status !== 'saved') throw new Error(added.status)
    const extra = sessionView(engine.view(), workoutId, store.draftsFor(workoutId))?.groups[0]
      ?.sets[3]?.id as string
    keepDraft(store, { id: extra, workoutId }, typed, T)
    const editor = { setId: extra, ...typed }
    expect(undo(engine, added.undo, { newId }, { now, store, editor }).status).toBe('saved')
    expect(engine.view().read('sets', extra)).toBeUndefined()
    expect(store.draft(extra)).toBeNull()
    expect(store.draftsFor(workoutId)).toEqual([])
  })

  it('a refused undo (frozen) writes no draft', () => {
    const { engine, store, ids } = dbSession()
    const [a, b] = ids as [string, string]
    const logged = completeSet(engine, a, 'as_prescribed', { now, confirmed: false, store })
    if (logged.status !== 'logged') throw new Error(logged.status)
    const nextDay = '2026-12-06T09:00:00.000+01:00'
    const editor = { setId: b, ...typed }
    expect(undo(engine, logged.undo, { newId }, { now: nextDay, store, editor }).status).toBe(
      'frozen',
    )
    expect(store.draft(b)).toBeNull()
  })
})
