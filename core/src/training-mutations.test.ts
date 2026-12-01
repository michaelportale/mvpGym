import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  type TrainingRow,
  type TrainingTable,
  type TrainingTx,
  trainingMutations,
} from './index.ts'

const exercise = {
  id: '018f693a-db81-7f20-b82c-000000000001',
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
const routine = {
  id: '018f693a-db81-7f20-b82c-000000000002',
  name: 'Full body',
  note: 'Monday',
}
const routineItem = {
  id: '018f693a-db81-7f20-b82c-000000000003',
  routineId: routine.id,
  position: 0,
  exerciseId: '3_4_Sit-Up',
  targetSets: 3,
  reps: { min: 6, max: 8 },
  targetRir: 2,
  restSeconds: 90,
  progression: { kind: 'double', step: { value: 5, unit: 'lb' }, deload: null },
  note: null,
}
const workout = {
  id: '018f693a-db81-7f20-b82c-000000000004',
  routineId: routine.id,
  startedAt: '2026-12-01T09:00:00-05:00',
  endedAt: '2026-12-01T19:05:00+05:00',
  name: 'Morning training',
  note: 'Home',
}
const set = {
  id: '018f693a-db81-7f20-b82c-000000000005',
  workoutId: workout.id,
  position: 2,
  exerciseId: exercise.id,
  kind: 'working',
  load: { value: 45, unit: 'lb' },
  reps: 6,
  rir: 1,
  completedAt: '2026-12-01T14:04:00Z',
}

class MemoryTrainingTx implements TrainingTx {
  readonly rows = new Map<string, TrainingRow>()

  read(table: TrainingTable, id: string): TrainingRow {
    const row = this.rows.get(`${table}:${id}`)
    if (!row) throw new Error('row not found')
    return row
  }

  create(table: TrainingTable, row: TrainingRow): void {
    this.rows.set(`${table}:${row.id}`, row)
  }

  update(table: TrainingTable, row: TrainingRow): void {
    this.read(table, row.id)
    this.rows.set(`${table}:${row.id}`, row)
  }

  remove(table: TrainingTable, id: string): void {
    this.read(table, id)
    this.rows.delete(`${table}:${id}`)
  }
}

function mutation(name: string) {
  const result = trainingMutations.find((descriptor) => descriptor.name === name)
  if (!result) throw new Error(`unknown test mutation ${name}`)
  return result
}

function run(tx: TrainingTx, name: string, input: unknown) {
  return mutation(name).run(tx, input, undefined)
}

describe('training mutations', () => {
  const entities = [
    {
      table: 'exercises',
      scope: 'exercises:write',
      create: 'createExercise',
      update: 'updateExercise',
      remove: 'deleteExercise',
      input: exercise,
      patch: { name: 'Dumbbell deadlift' },
      expected: { ...exercise, source: 'custom' },
    },
    {
      table: 'routines',
      scope: 'routines:write',
      create: 'createRoutine',
      update: 'updateRoutine',
      remove: 'deleteRoutine',
      input: routine,
      patch: { note: null },
      expected: routine,
    },
    {
      table: 'routine_items',
      scope: 'routines:write',
      create: 'addRoutineItem',
      update: 'updateRoutineItem',
      remove: 'deleteRoutineItem',
      input: routineItem,
      patch: { reps: { min: 4, max: 6 } },
      expected: routineItem,
    },
    {
      table: 'workouts',
      scope: 'workouts:write',
      create: 'startWorkout',
      update: 'updateWorkout',
      remove: 'deleteWorkout',
      input: workout,
      patch: { routineId: null, note: null },
      expected: workout,
    },
    {
      table: 'sets',
      scope: 'workouts:write',
      create: 'logSet',
      update: 'updateSet',
      remove: 'deleteSet',
      input: set,
      patch: { position: 0, rir: null },
      expected: set,
    },
  ] as const

  it('exports exactly the scoped descriptors with strict input schemas', () => {
    const names = [
      ...entities.flatMap(({ create, update, remove }) => [create, update, remove]),
      'updateSettings',
    ]
    expect(trainingMutations.map(({ name }) => name)).toHaveLength(names.length)
    expect(trainingMutations.map(({ name }) => name)).toEqual(expect.arrayContaining(names))

    for (const { create, update, remove, scope } of entities) {
      for (const name of [create, update, remove]) {
        const definition = mutation(name)
        expect(definition.scope).toBe(scope)
        expect(definition.inputSchema()).toMatchObject({
          type: 'object',
          additionalProperties: false,
        })
      }
    }

    const settings = mutation('updateSettings')
    expect(settings.scope).toBe('settings:write')
    expect(settings.inputSchema()).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {
        patch: { type: 'object', minProperties: 1, additionalProperties: false },
      },
    })
    expect(mutation('updateSet').inputSchema()).toMatchObject({
      properties: { patch: { type: 'object', minProperties: 1, additionalProperties: false } },
    })
  })

  it.each(entities)('writes and removes validated $table rows', (entity) => {
    const { table, input, expected, create, update, remove, patch } = entity
    const tx = new MemoryTrainingTx()
    const { id } = input

    expect(run(tx, create, input)).toEqual({ id })
    expect(tx.read(table, id)).toEqual(expected)
    expect(run(tx, update, { id, patch })).toEqual({ id })
    expect(tx.read(table, id)).toEqual({ ...expected, ...patch })
    expect(run(tx, remove, { id })).toEqual({ id })
    expect(tx.rows.size).toBe(0)
  })

  it('normalizes UUID identities and leaves the catalogue ID unchanged', () => {
    const tx = new MemoryTrainingTx()
    const id = routineItem.id.toUpperCase()
    const input = { ...routineItem, id, routineId: routine.id.toUpperCase() }
    expect(run(tx, 'addRoutineItem', input)).toEqual({ id: routineItem.id })
    expect(tx.read('routine_items', routineItem.id)).toEqual(routineItem)

    const patch = { exerciseId: exercise.id.toUpperCase() }
    expect(run(tx, 'updateRoutineItem', { id, patch })).toEqual({ id: routineItem.id })
    expect(tx.read('routine_items', routineItem.id).exerciseId).toBe(exercise.id)
    expect(run(tx, 'deleteRoutineItem', { id })).toEqual({ id: routineItem.id })
    expect(tx.rows.size).toBe(0)
  })

  it('merges settings patches and trims display names', () => {
    const tx = new MemoryTrainingTx()
    const id = routine.id
    tx.rows.set(`settings:${id}`, { id, displayName: 'Alice', unit: 'kg' })

    expect(run(tx, 'updateSettings', { id, patch: { displayName: '  Alicia 💪  ' } })).toEqual({
      id,
    })
    expect(tx.read('settings', id)).toEqual({ id, displayName: 'Alicia 💪', unit: 'kg' })
    expect(run(tx, 'updateSettings', { id, patch: { unit: 'lb' } })).toEqual({ id })
    expect(tx.read('settings', id)).toEqual({ id, displayName: 'Alicia 💪', unit: 'lb' })
  })

  it.each([
    {},
    { displayName: '  ' },
    { displayName: '💪'.repeat(65) },
    { displayName: '\ud800' },
    { unit: 'stone' },
    { login: 'private' },
    { id: workout.id },
  ])('rejects invalid settings patches (%j)', (patch) => {
    const tx = new MemoryTrainingTx()
    const id = routine.id
    const before = { id, displayName: 'Alice', unit: 'kg' }
    tx.rows.set(`settings:${id}`, before)

    expect(() => run(tx, 'updateSettings', { id, patch })).toThrow(z.ZodError)
    expect(tx.read('settings', id)).toEqual(before)
  })

  it('rejects an update that makes the stored workout end before it started across offsets', () => {
    const tx = new MemoryTrainingTx()
    run(tx, 'startWorkout', workout)

    expect(() =>
      run(tx, 'updateWorkout', {
        id: workout.id,
        patch: { startedAt: '2026-12-01T08:15:00-06:00' },
      }),
    ).toThrow(z.ZodError)
    expect(tx.read('workouts', workout.id)).toEqual(workout)
  })

  it('orders workout timestamps that differ at sub-millisecond precision', () => {
    const tx = new MemoryTrainingTx()

    expect(() =>
      run(tx, 'startWorkout', {
        ...workout,
        startedAt: '2026-12-01T09:00:00.0002-05:00',
        endedAt: '2026-12-01T19:00:00.0001+05:00',
      }),
    ).toThrow(z.ZodError)
    expect(tx.rows.size).toBe(0)
  })

  it.each([
    { name: 'createExercise', input: { ...exercise, source: 'catalogue' } },
    { name: 'startWorkout', input: { ...workout, ownerId: exercise.id } },
    { name: 'startWorkout', input: { ...workout, startedAt: '2026-02-30T09:00:00Z' } },
    {
      name: 'startWorkout',
      input: { ...workout, id: '018f693a-db81-4f20-b82c-000000000004' },
    },
    { name: 'logSet', input: { ...set, exerciseId: 'Not_A_Catalogue_ID' } },
    { name: 'logSet', input: { ...set, load: { value: -1, unit: 'lb' } } },
    { name: 'logSet', input: { ...set, load: { value: 10, unit: 'stone' } } },
    { name: 'logSet', input: { ...set, position: -1 } },
    { name: 'logSet', input: { ...set, rir: -1 } },
    { name: 'logSet', input: { ...set, reps: -1 } },
    { name: 'addRoutineItem', input: { ...routineItem, reps: { min: 8, max: 6 } } },
    {
      name: 'addRoutineItem',
      input: {
        ...routineItem,
        progression: { kind: 'linear', step: { value: 0, unit: 'kg' }, deload: null },
      },
    },
  ])('rejects invalid create input for $name', ({ name, input }) => {
    const tx = new MemoryTrainingTx()
    expect(() => run(tx, name, input)).toThrow(z.ZodError)
    expect(tx.rows.size).toBe(0)
  })

  it.each([
    { name: 'updateExercise', id: exercise.id, patch: { source: 'catalogue' } },
    { name: 'updateWorkout', id: workout.id, patch: {} },
    { name: 'updateWorkout', id: workout.id, patch: { id: exercise.id } },
    { name: 'updateSet', id: set.id, patch: { workoutId: exercise.id } },
    { name: 'updateSet', id: set.id, patch: { load: { value: 15 } } },
    { name: 'updateRoutineItem', id: routineItem.id, patch: { routineId: exercise.id } },
    { name: 'updateRoutineItem', id: routineItem.id, patch: { reps: { min: 4 } } },
  ])('rejects empty, incomplete or immutable fields in $name patches', ({ name, id, patch }) => {
    const tx = new MemoryTrainingTx()
    for (const { create, input } of entities) run(tx, create, input)
    const before = JSON.stringify([...tx.rows])

    expect(() => run(tx, name, { id, patch })).toThrow(z.ZodError)
    expect(JSON.stringify([...tx.rows])).toBe(before)
  })
})
