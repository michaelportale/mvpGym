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
}
const workout = {
  id: id(6),
  routineId: routine.id,
  startedAt: '2026-12-01T14:00:00Z',
  endedAt: null,
  name: 'Morning training',
  note: 'Home',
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
  result: z.object({ id: z.string() }),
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
  async function verify(name: string, args: { id: string }, expectedChange: unknown) {
    const receipt = await accepted(await mutate(name, args))
    expect(receipt.result).toEqual({ id: args.id })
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
    row: { id: aliceId, displayName: 'Alice', unit: 'lb' },
  })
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
      row: { id: aliceId, displayName: 'Alicia', unit: 'kg' },
    },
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

it('blocks another owner from editing, deleting or linking to guessed private rows', async () => {
  await accepted(await mutate('createExercise', exercise))
  await accepted(await mutate('createRoutine', routine))
  const attempts = [
    ['updateExercise', { id: exercise.id, patch: { name: 'Hijacked' } }],
    ['deleteRoutine', { id: routine.id }],
    ['startWorkout', workout],
    ['updateSettings', { id: aliceId, patch: { displayName: 'Hijacked' } }],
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
    { table: 'routines', id: routine.id, op: 'put', row: routine },
  ])
})
