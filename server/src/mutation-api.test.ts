import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { z } from 'zod'
import { createApp } from './app.ts'
import { createAuth } from './auth.ts'
import { openDatabase } from './db.ts'

const id = (n: number) => `019adc44-abcd-7abc-8def-${n.toString(16).padStart(12, '0')}`
const aliceId = id(1)
const bobId = id(2)
const exercise = {
  id: id(3),
  name: 'Suitcase deadlift',
  equipment: 'dumbbell',
  primary: ['glutes'],
  secondary: ['forearms'],
  mechanic: 'compound',
  loadKind: 'external',
  perSide: true,
  loadMeans: 'total',
  role: null,
  instructions: ['Lift the dumbbell beside you.'],
  images: [],
}
const routine = { id: id(4), name: 'Full body', note: 'Monday' }
const catalogueId = '3_4_Sit-Up'
const routineItem = {
  id: id(5),
  routineId: routine.id,
  exerciseId: catalogueId,
  position: 0,
  targetSets: 3,
  reps: { min: 6, max: 8 },
  targetRir: 2,
  restSeconds: 90,
  progression: { kind: 'none' },
  note: null,
  group: null,
  intensifier: null,
  stationId: null,
  pyramid: null,
}
const workout = {
  id: id(6),
  routineId: routine.id,
  startedAt: '2026-12-01T14:00:00Z',
  endedAt: null,
  name: 'Morning training',
  note: 'Home',
  rpe: null,
}
const set = {
  id: id(7),
  workoutId: workout.id,
  exerciseId: exercise.id,
  position: 0,
  kind: 'working',
  load: { value: 45, unit: 'lb' },
  reps: 6,
  rir: 1,
  completedAt: '2026-12-01T14:01:00Z',
  parentId: null,
  side: null,
  group: null,
  stationId: null,
  loadMeans: null,
}
const settingsDefaults = {
  weekStart: 'monday',
  restSeconds: null,
  burstRestSeconds: null,
  bar: null,
  plates: null,
  nutritionTargets: {
    training: { kcal: null, proteinG: null, fiberG: null },
    rest: { kcal: null, proteinG: null, fiberG: null },
  },
  goalWeight: null,
  currentGymId: null,
  noLossTargets: false,
  profile: {
    sex: null,
    birthYear: null,
    heightCm: null,
    maxHr: null,
    injuryLast12Months: null,
    restartingRunning: null,
  },
}
const planDefaults = {
  mode: 'none',
  week: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null },
  loop: { routineIds: [], passStartedAt: null },
  overrides: {},
  aims: {},
  dayMarks: {},
  adjustment: null,
}
const station = {
  id: id(8),
  name: 'Rack 1',
  maker: null,
  model: null,
  equipment: 'barbell',
  exerciseIds: [catalogueId],
  loadConvention: 'total',
  gymId: null,
  machineModelId: null,
}
const day = '2026-12-01'
const weighIn = {
  id: id(9),
  day,
  load: { value: 80, unit: 'kg' },
  measuredAt: '2026-12-01T07:00:00Z',
  source: 'manual',
  healthSampleId: null,
}
const measurementValues = {
  waist: 32,
  chest: null,
  hips: null,
  neck: null,
  shoulders: null,
  leftArm: null,
  rightArm: null,
  leftThigh: null,
  rightThigh: null,
  leftCalf: null,
  rightCalf: null,
}

let db: DatabaseSync
let server: Server
let url: string
let alice: string
let bob: string
let command: number

beforeEach(async () => {
  db = openDatabase(':memory:')
  const createUser = db.prepare(
    'INSERT INTO users (id, login, display_name, unit, created_at) VALUES (?, ?, ?, ?, ?)',
  )
  createUser.run(aliceId, 'alice', 'Alice', 'kg', workout.startedAt)
  createUser.run(bobId, 'bob', 'Bob', 'kg', workout.startedAt)
  const auth = createAuth(db)
  alice = auth.issueSession(aliceId, 'Test phone').token
  bob = auth.issueSession(bobId, 'Test phone').token
  command = 100
  server = createApp({ db, version: 'test' })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())))
  db.close()
})

const mutationPath = '/v1/mutations/'
const receiptSchema = z.object({
  id: z.string(),
  appliedSeq: z.int().positive(),
  result: z.object({ id: z.string().nullable() }),
})

function post(path: string, body: unknown, token = alice) {
  return fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
}

function mutate(name: string, args: object, token = alice, mutationId = id(command++)) {
  return post(`${mutationPath}${name}`, { id: mutationId, args }, token)
}

async function accepted(response: Response) {
  const body: unknown = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(200)
  return receiptSchema.parse(body)
}

async function pull(cursor = 0, token = alice) {
  const response = await fetch(`${url}/v1/sync/pull?cursor=${cursor}`, {
    headers: { authorization: `Bearer ${token}` },
  })
  expect(response.status).toBe(200)
  return z
    .object({ cursor: z.int(), hasMore: z.boolean(), changes: z.array(z.unknown()) })
    .parse(await response.json())
}

it('executes every advertised mutation and publishes its row or tombstone', async () => {
  const names: string[] = []
  let cursor = (await pull()).cursor
  async function verify(
    name: string,
    args: object,
    expectedChange: unknown,
    resultId = (args as { id: string }).id,
  ) {
    const receipt = await accepted(await mutate(name, args))
    expect(receipt.result).toEqual({ id: resultId })
    expect(receipt.appliedSeq).toBeGreaterThan(cursor)
    const changes = await pull(cursor)
    expect(changes).toEqual({
      cursor: receipt.appliedSeq,
      hasMore: false,
      changes: [expectedChange],
    })
    cursor = changes.cursor
    names.push(name)
  }

  const entities = [
    {
      table: 'exercises',
      create: 'createExercise',
      update: 'updateExercise',
      remove: 'deleteExercise',
      input: exercise,
      row: { ...exercise, source: 'custom' },
      patch: { mechanic: null },
    },
    {
      table: 'routines',
      create: 'createRoutine',
      update: 'updateRoutine',
      remove: 'deleteRoutine',
      input: routine,
      row: routine,
      patch: { note: null },
    },
    {
      table: 'routine_items',
      create: 'addRoutineItem',
      update: 'updateRoutineItem',
      remove: 'deleteRoutineItem',
      input: routineItem,
      row: routineItem,
      patch: { exerciseId: exercise.id, restSeconds: null, targetRir: null },
    },
    {
      table: 'workouts',
      create: 'startWorkout',
      update: 'updateWorkout',
      remove: 'deleteWorkout',
      input: workout,
      row: workout,
      patch: { routineId: null, endedAt: '2026-12-01T14:30:00Z', note: null },
    },
    {
      table: 'sets',
      create: 'logSet',
      update: 'updateSet',
      remove: 'deleteSet',
      input: set,
      row: set,
      patch: { exerciseId: catalogueId, load: null, rir: null },
    },
  ]

  for (const { table, create, input, row, update, patch } of entities) {
    await verify(create, input, { table, id: input.id, op: 'put', row })
    const args = { id: input.id, patch }
    await verify(update, args, { table, id: input.id, op: 'put', row: { ...row, ...patch } })
  }
  const settings = { id: aliceId, patch: { unit: 'lb' } }
  await verify('updateSettings', settings, {
    table: 'settings',
    id: aliceId,
    op: 'put',
    row: { id: aliceId, ...settingsDefaults, displayName: 'Alice', unit: 'lb' },
  })
  await verify(
    'setNutritionTarget',
    { id: aliceId, dayType: 'rest', field: 'kcal', value: 2000 },
    {
      table: 'settings',
      id: aliceId,
      op: 'put',
      row: {
        id: aliceId,
        ...settingsDefaults,
        displayName: 'Alice',
        unit: 'lb',
        nutritionTargets: {
          ...settingsDefaults.nutritionTargets,
          rest: { kcal: 2000, proteinG: null, fiberG: null },
        },
      },
    },
  )
  await verify(
    'updatePlan',
    { id: aliceId, patch: { mode: 'rotation' } },
    {
      table: 'plan',
      id: aliceId,
      op: 'put',
      row: { id: aliceId, ...planDefaults, mode: 'rotation' },
    },
  )
  await verify(
    'editPlan',
    { id: aliceId, patch: { overrides: { '2026-12-03': 'rest' } } },
    {
      table: 'plan',
      id: aliceId,
      op: 'put',
      row: {
        id: aliceId,
        ...planDefaults,
        mode: 'rotation',
        overrides: { '2026-12-03': 'rest' },
      },
    },
  )
  const put = (table: string, row: { id: string } & Record<string, unknown>) => ({
    table,
    id: row.id,
    op: 'put',
    row,
  })
  const tombstone = (table: string, rowId: string, archivedRow?: object) => ({
    table,
    id: rowId,
    op: 'delete',
    deletedAt: expect.any(String),
    ...(archivedRow && { archivedRow }),
  })
  await verify('createStation', station, put('stations', station))
  await verify(
    'updateStation',
    { id: station.id, patch: { model: 'X1' } },
    put('stations', { ...station, model: 'X1' }),
  )
  await verify(
    'deleteStation',
    { id: station.id },
    tombstone('stations', station.id, { ...station, model: 'X1' }),
  )
  const gym = { id: id(30), name: 'Downtown', note: null }
  await verify('createGym', gym, put('gyms', gym))
  await verify(
    'updateGym',
    { id: gym.id, patch: { note: 'Opens at 5' } },
    put('gyms', { ...gym, note: 'Opens at 5' }),
  )
  await verify('deleteGym', { id: gym.id }, tombstone('gyms', gym.id))
  const goal = {
    id: id(31),
    kind: 'lose',
    primary: false,
    ratePctPerWeek: -0.5,
    ceilingMiles: null,
    eventDate: null,
    name: null,
    note: null,
  }
  await verify('createGoal', goal, put('goals', goal))
  await verify(
    'updateGoal',
    { id: goal.id, patch: { ratePctPerWeek: -0.75 } },
    put('goals', { ...goal, ratePctPerWeek: -0.75 }),
  )
  await verify('deleteGoal', { id: goal.id }, tombstone('goals', goal.id))
  const cardio = {
    id: id(32),
    source: 'gym',
    externalId: null,
    sport: 'walk',
    startedAt: '2026-11-20T18:00:00Z',
    endedAt: '2026-11-20T18:30:00Z',
    durationS: 1800,
    distanceM: null,
    avgHr: null,
    maxHr: null,
    zoneS: null,
    intensitySource: null,
    strain: null,
    machine: 'treadmill',
    speedKph: 4.8,
    gradePct: 12,
    watts: null,
    level: null,
    kcal: 303,
    kcalLowConfidence: true,
    rpe: null,
    note: null,
  }
  await verify('logCardioSession', cardio, put('cardio_sessions', cardio))
  await verify(
    'updateCardioSession',
    { id: cardio.id, patch: { rpe: 5 } },
    put('cardio_sessions', { ...cardio, rpe: 5 }),
  )
  await verify('deleteCardioSession', { id: cardio.id }, tombstone('cardio_sessions', cardio.id))
  const week = (index: number, start: string, longKm: number) => ({
    index,
    start,
    phase: 'base',
    cutback: false,
    km: longKm * 2,
    longKm,
    runs: [
      { kind: 'long', km: longKm },
      { kind: 'easy', km: longKm },
    ],
    quality: 0,
    easyShare: 0.8,
    strength: { min: 2, max: 3 },
  })
  const version = {
    id: id(33),
    goalId: goal.id,
    createdAt: '2026-12-01T10:00:00Z',
    cause: 'created',
    kind: 'base',
    eventDate: null,
    startLongestKm: 10,
    startWeeklyKm: 20,
    runsPerWeek: 2,
    conservative: false,
    finishOnly: false,
    flags: [],
    weeks: [week(0, '2026-11-30', 11), week(1, '2026-12-07', 12.1)],
  }
  await verify('createPlanVersion', version, put('plan_versions', version))
  await verify('deletePlanVersion', { id: version.id }, tombstone('plan_versions', version.id))
  const proposal = {
    id: id(60),
    title: 'Add a push day',
    why: 'Chest is under its weekly aim.',
    citation: 'Owner preference',
    changes: [{ name: 'createRoutine', args: { id: id(61), name: 'Push', note: null } }],
  }
  const proposed = {
    ...proposal,
    supersedes: null,
    createdAt: expect.any(String),
    status: 'pending',
    version: 1,
    decidedAt: null,
    fingerprint: expect.any(String),
  }
  await verify('proposeChange', proposal, put('proposals', proposed))
  await verify(
    'decideProposal',
    { id: proposal.id, decision: 'decline' },
    put('proposals', { ...proposed, status: 'declined', decidedAt: expect.any(String) }),
  )
  await verify('setWeighIn', weighIn, put('weigh_ins', weighIn))
  await verify('removeWeighIn', { day }, tombstone('weigh_ins', weighIn.id), weighIn.id)
  const measurement = {
    id: id(10),
    day,
    unit: 'in',
    values: measurementValues,
    bodyFatPercent: null,
  }
  await verify(
    'setMeasurement',
    { id: id(10), day, unit: 'in', values: { waist: 32 } },
    put('measurements', measurement),
  )
  await verify('removeMeasurement', { day }, tombstone('measurements', id(10)), id(10))
  const supplement = { id: id(11), name: 'Creatine' }
  await verify('createSupplement', supplement, put('supplements', supplement))
  const ticked = {
    id: id(12),
    day,
    totals: null,
    dayType: null,
    note: null,
    supplementIds: [supplement.id],
  }
  await verify(
    'setSupplementTick',
    { id: id(12), day, supplementId: supplement.id, taken: true },
    put('nutrition_days', ticked),
  )
  const totals = { kcal: 2000, proteinG: 150, carbsG: 200, fatG: 70, fiberG: 30 }
  await verify(
    'setNutritionDay',
    { id: id(13), day, totals, dayType: 'rest', note: null },
    put('nutrition_days', { ...ticked, totals, dayType: 'rest' }),
    id(12),
  )
  await verify(
    'clearNutritionDay',
    { day },
    put('nutrition_days', { ...ticked, dayType: 'rest' }),
    id(12),
  )
  await verify(
    'deleteSupplement',
    { id: supplement.id },
    tombstone('supplements', supplement.id, supplement),
  )
  for (const { table, input, row, patch, remove } of entities.reverse()) {
    await verify(
      remove,
      { id: input.id },
      {
        table,
        id: input.id,
        op: 'delete',
        deletedAt: expect.any(String),
        ...(table === 'exercises' || table === 'routines'
          ? { archivedRow: { ...row, ...patch } }
          : {}),
      },
    )
  }

  const response = await fetch(`${url}/openapi.json`)
  expect(response.status).toBe(200)
  const doc = z
    .object({ paths: z.record(z.string(), z.object({ post: z.unknown().optional() })) })
    .parse(await response.json())
  const advertised = Object.entries(doc.paths)
    .filter(([path, operations]) => path.startsWith(mutationPath) && operations.post !== undefined)
    .map(([path]) => path.slice(mutationPath.length))
  expect(names.sort()).toEqual(advertised.sort())
})

it('normalizes UUIDs in rows, foreign keys, updates and settings while preserving catalogue IDs', async () => {
  const custom = { ...exercise, id: exercise.id.toUpperCase() }
  await accepted(await mutate('createExercise', custom))
  await accepted(await mutate('createRoutine', routine))
  const item = {
    ...routineItem,
    id: routineItem.id.toUpperCase(),
    routineId: routine.id.toUpperCase(),
  }
  await accepted(await mutate('addRoutineItem', item))
  const workoutArgs = {
    ...workout,
    id: workout.id.toUpperCase(),
    routineId: routine.id.toUpperCase(),
  }
  await accepted(await mutate('startWorkout', workoutArgs))
  const setArgs = {
    ...set,
    workoutId: workout.id.toUpperCase(),
    exerciseId: exercise.id.toUpperCase(),
  }
  await accepted(await mutate('logSet', setArgs))
  const settings = { id: aliceId.toUpperCase(), patch: { displayName: '  Alicia  ' } }
  const receipt = await accepted(await mutate('updateSettings', settings))
  expect(receipt.result.id).toBe(aliceId)
  expect((await pull()).changes).toEqual([
    {
      table: 'settings',
      id: aliceId,
      op: 'put',
      row: { id: aliceId, ...settingsDefaults, displayName: 'Alicia', unit: 'kg' },
    },
    { table: 'plan', id: aliceId, op: 'put', row: { id: aliceId } },
    { table: 'exercises', id: exercise.id, op: 'put', row: { ...exercise, source: 'custom' } },
    { table: 'routines', id: routine.id, op: 'put', row: routine },
    { table: 'routine_items', id: routineItem.id, op: 'put', row: routineItem },
    { table: 'workouts', id: workout.id, op: 'put', row: workout },
    { table: 'sets', id: set.id, op: 'put', row: set },
  ])
  const update = { id: set.id.toUpperCase(), patch: { exerciseId: catalogueId } }
  await accepted(await mutate('updateSet', update))
  expect((await pull(receipt.appliedSeq)).changes).toEqual([
    { table: 'sets', id: set.id, op: 'put', row: { ...set, exerciseId: catalogueId } },
  ])
})

it('rejects a second row that differs only in UUID case', async () => {
  await accepted(await mutate('createRoutine', routine))
  const duplicate = await mutate('createRoutine', { ...routine, id: routine.id.toUpperCase() })
  expect(duplicate.status).toBe(409)
  expect(await duplicate.json()).toEqual({ error: 'id_taken' })
  expect(db.prepare('SELECT id FROM routines WHERE owner_id = ?').all(aliceId)).toEqual([
    { id: routine.id },
  ])
})

it('returns the original receipt when UUID case differs on a batch retry', async () => {
  const mutationId = id(30)
  const initial = await accepted(
    await mutate(
      'createRoutine',
      { ...routine, id: routine.id.toUpperCase() },
      alice,
      mutationId.toUpperCase(),
    ),
  )
  const retry = await post('/v1/sync/push', {
    mutations: [{ id: mutationId, name: 'createRoutine', args: routine }],
  })
  const body: unknown = await retry.json()
  expect(retry.status, JSON.stringify(body)).toBe(200)
  expect(body).toEqual({ historyId: expect.any(String), receipts: [initial] })
  expect(initial).toMatchObject({ id: mutationId, result: { id: routine.id } })
  expect(await pull(initial.appliedSeq)).toEqual({
    cursor: initial.appliedSeq,
    hasMore: false,
    changes: [],
  })
})

it('a retried plan edit is not applied again over a newer one', async () => {
  const mutationId = id(31)
  const tuesday = { id: aliceId, patch: { week: { tue: routine.id } } }
  const first = await accepted(await mutate('editPlan', tuesday, alice, mutationId))
  const cleared = { id: aliceId, patch: { week: { tue: null, fri: routine.id } } }
  const second = await accepted(await mutate('editPlan', cleared))
  expect(await accepted(await mutate('editPlan', tuesday, alice, mutationId))).toEqual(first)
  expect((await pull(second.appliedSeq)).changes).toEqual([])
  expect((await pull(first.appliedSeq)).changes).toMatchObject([
    { table: 'plan', row: { week: { tue: null, fri: routine.id } } },
  ])
  const reused = await mutate('editPlan', cleared, alice, mutationId)
  expect(reused.status).toBe(409)
})

it('blocks another owner from editing, deleting or linking to guessed private rows', async () => {
  await accepted(await mutate('createExercise', exercise))
  await accepted(await mutate('createRoutine', routine))
  const attempts = [
    ['updateExercise', { id: exercise.id, patch: { name: 'Hijacked' } }],
    ['deleteRoutine', { id: routine.id }],
    ['startWorkout', workout],
    ['updateSettings', { id: aliceId, patch: { displayName: 'Hijacked' } }],
    ['updatePlan', { id: aliceId, patch: { mode: 'week' } }],
    ['editPlan', { id: aliceId, patch: { week: { mon: null } } }],
    ['setNutritionTarget', { id: aliceId, dayType: 'rest', field: 'kcal', value: 1 }],
  ] as const
  for (const [name, args] of attempts) {
    const response = await mutate(name, args, bob)
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'row_not_found' })
  }
  await accepted(await mutate('createRoutine', routine, bob))
  const borrowedExercise = await mutate(
    'addRoutineItem',
    { ...routineItem, exerciseId: exercise.id },
    bob,
  )
  expect(borrowedExercise.status).toBe(404)
  expect(await borrowedExercise.json()).toEqual({ error: 'row_not_found' })
  expect((await pull(0, bob)).changes).toEqual([
    { table: 'settings', id: bobId, op: 'put', row: { id: bobId, displayName: 'Bob', unit: 'kg' } },
    { table: 'plan', id: bobId, op: 'put', row: { id: bobId } },
    { table: 'routines', id: routine.id, op: 'put', row: routine },
  ])
})

it('keeps body and nutrition rows owner-scoped for writes, removals and pull', async () => {
  const weighIn = {
    id: id(40),
    day: '2026-12-01',
    load: { value: 80, unit: 'kg' },
    measuredAt: '2026-12-01T07:00:00Z',
    source: 'manual',
  }
  await accepted(await mutate('setWeighIn', weighIn))
  await accepted(await mutate('createSupplement', { id: id(41), name: 'Creatine' }))
  // Bob's removal of the same day finds nothing of his, and Alice's row stays.
  const removal = await accepted(await mutate('removeWeighIn', { day: '2026-12-01' }, bob))
  expect(removal.result).toEqual({ id: null })
  const tick = await mutate(
    'setSupplementTick',
    { id: id(42), day: '2026-12-01', supplementId: id(41), taken: true },
    bob,
  )
  expect(tick.status).toBe(404)
  expect((await pull(0, bob)).changes).toEqual([
    { table: 'settings', id: bobId, op: 'put', row: { id: bobId, displayName: 'Bob', unit: 'kg' } },
    { table: 'plan', id: bobId, op: 'put', row: { id: bobId } },
  ])
  expect(
    (await pull(0)).changes.filter((change) => (change as { table: string }).table === 'weigh_ins'),
  ).toHaveLength(1)
})

it('rejects a day more than one day past the server date as invalid input', async () => {
  const response = await mutate('setWeighIn', {
    id: id(50),
    day: '2099-01-01',
    load: { value: 80, unit: 'kg' },
    measuredAt: '2026-12-01T07:00:00Z',
    source: 'manual',
  })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: 'invalid_input' })
})

it('refuses to delete an exercise a routine still uses with in_use', async () => {
  await accepted(await mutate('createExercise', exercise))
  await accepted(await mutate('createRoutine', routine))
  await accepted(await mutate('addRoutineItem', { ...routineItem, exerciseId: exercise.id }))
  const response = await mutate('deleteExercise', { id: exercise.id })
  expect(response.status).toBe(409)
  expect(await response.json()).toEqual({ error: 'in_use' })
})

it('refuses a supplement named like a live one with duplicate_name, per owner', async () => {
  await accepted(await mutate('createSupplement', { id: id(60), name: 'Creatine' }))
  const response = await mutate('createSupplement', { id: id(61), name: '  CREATINE ' })
  expect(response.status).toBe(409)
  expect(await response.json()).toEqual({ error: 'duplicate_name' })
  // Another owner's list and a removed supplement do not block the name.
  await accepted(await mutate('createSupplement', { id: id(62), name: 'Creatine' }, bob))
  await accepted(await mutate('deleteSupplement', { id: id(60) }))
  await accepted(await mutate('createSupplement', { id: id(63), name: 'creatine' }))
})

it('refuses a drop or burst set without a usable parent with invalid_parent', async () => {
  await accepted(await mutate('createExercise', exercise))
  await accepted(await mutate('startWorkout', { ...workout, routineId: null }))
  await accepted(await mutate('logSet', set))
  for (const parentId of [null, id(70), id(71)]) {
    const response = await mutate('logSet', { ...set, id: id(71), kind: 'drop', parentId })
    expect(response.status, String(parentId)).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_parent' })
  }
  await accepted(await mutate('logSet', { ...set, id: id(72), kind: 'burst', parentId: set.id }))
})
