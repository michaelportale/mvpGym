import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  fieldScopes,
  ownerOnlyFields,
  readScopes,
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
  loadMeans: 'total',
  role: null,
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
  group: null,
  intensifier: null,
  stationId: null,
  pyramid: null,
}
const workout = {
  id: '018f693a-db81-7f20-b82c-000000000004',
  routineId: routine.id,
  startedAt: '2026-12-01T09:00:00-05:00',
  endedAt: '2026-12-01T19:05:00+05:00',
  name: 'Morning training',
  note: 'Home',
  rpe: null,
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
  parentId: null,
  side: null,
  group: null,
  stationId: null,
  loadMeans: null,
}

class MemoryTrainingTx implements TrainingTx {
  readonly rows = new Map<string, TrainingRow>()
  readonly now = '2026-12-01T12:00:00Z'

  list(table: TrainingTable): TrainingRow[] {
    return [...this.rows.entries()]
      .filter(([key]) => key.startsWith(`${table}:`))
      .map(([, row]) => row)
  }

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
    const contractV2 = {
      updatePlan: 'routines:write',
      createStation: 'routines:write',
      updateStation: 'routines:write',
      deleteStation: 'routines:write',
      createGym: 'routines:write',
      updateGym: 'routines:write',
      deleteGym: 'routines:write',
      createGoal: 'body:write',
      updateGoal: 'body:write',
      deleteGoal: 'body:write',
      logCardioSession: 'workouts:write',
      updateCardioSession: 'workouts:write',
      deleteCardioSession: 'workouts:write',
      createPlanVersion: 'body:write',
      deletePlanVersion: 'body:write',
      proposeChange: 'proposals:write',
      decideProposal: 'proposals:write',
      setWeighIn: 'body:write',
      removeWeighIn: 'body:write',
      setMeasurement: 'body:write',
      removeMeasurement: 'body:write',
      setNutritionDay: 'nutrition:write',
      clearNutritionDay: 'nutrition:write',
      setSupplementTick: 'nutrition:write',
      createSupplement: 'nutrition:write',
      deleteSupplement: 'nutrition:write',
      setNutritionTarget: 'nutrition:write',
    }
    const names = [
      ...entities.flatMap(({ create, update, remove }) => [create, update, remove]),
      'updateSettings',
      ...Object.keys(contractV2),
    ]
    for (const [name, scope] of Object.entries(contractV2)) {
      expect(mutation(name).scope).toBe(scope)
      expect(mutation(name).inputSchema()).toMatchObject({ additionalProperties: false })
    }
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
    expect(tx.read('settings', id)).toMatchObject({ id, displayName: 'Alicia 💪', unit: 'kg' })
    expect(run(tx, 'updateSettings', { id, patch: { unit: 'lb' } })).toEqual({ id })
    expect(tx.read('settings', id)).toEqual({
      id,
      displayName: 'Alicia 💪',
      unit: 'lb',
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
      profile: {
        sex: null,
        birthYear: null,
        heightCm: null,
        maxHr: null,
        injuryLast12Months: null,
        restartingRunning: null,
      },
    })
  })

  it('updateSettings sets and clears the goal weight', () => {
    const tx = new MemoryTrainingTx()
    const id = routine.id
    tx.rows.set(`settings:${id}`, { id, displayName: 'Alice', unit: 'kg' })
    run(tx, 'updateSettings', { id, patch: { goalWeight: { value: 170, unit: 'lb' } } })
    expect(tx.read('settings', id)).toMatchObject({ goalWeight: { value: 170, unit: 'lb' } })
    run(tx, 'updateSettings', { id, patch: { goalWeight: null } })
    expect(tx.read('settings', id)).toMatchObject({ goalWeight: null, unit: 'kg' })
    expect(() =>
      run(tx, 'updateSettings', { id, patch: { goalWeight: { value: 0, unit: 'kg' } } }),
    ).toThrow()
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

  it('rates a workout after the fact and clears the rating again', () => {
    const tx = new MemoryTrainingTx()
    run(tx, 'startWorkout', workout)
    run(tx, 'updateWorkout', { id: workout.id, patch: { rpe: 7.5 } })
    expect(tx.read('workouts', workout.id)).toEqual({ ...workout, rpe: 7.5 })
    expect(() => run(tx, 'updateWorkout', { id: workout.id, patch: { rpe: 12 } })).toThrow(
      z.ZodError,
    )
    run(tx, 'updateWorkout', { id: workout.id, patch: { rpe: null } })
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

  it('leaves fields a patch omits as stored, even ones with defaults', () => {
    const tx = new MemoryTrainingTx()
    for (const { create, input } of entities) run(tx, create, input)
    run(tx, 'updateRoutineItem', { id: routineItem.id, patch: { group: 'g1' } })
    run(tx, 'updateRoutineItem', { id: routineItem.id, patch: { targetSets: 4 } })
    expect(tx.read('routine_items', routineItem.id)).toMatchObject({ group: 'g1', targetSets: 4 })
    run(tx, 'updateExercise', { id: exercise.id, patch: { loadMeans: 'each' } })
    run(tx, 'updateExercise', { id: exercise.id, patch: { name: 'Carry' } })
    expect(tx.read('exercises', exercise.id)).toMatchObject({ loadMeans: 'each', name: 'Carry' })
  })

  it('parses rows stored before contract v2 on update and fills the new defaults', () => {
    const tx = new MemoryTrainingTx()
    const {
      group: _g,
      intensifier: _i,
      stationId: _s,
      pyramid: _p,
      ...oldItem
    } = { ...routineItem, routineId: routine.id }
    tx.create('routines', routine)
    tx.create('routine_items', oldItem)
    run(tx, 'updateRoutineItem', { id: routineItem.id, patch: { targetSets: 5 } })
    expect(tx.read('routine_items', routineItem.id)).toEqual({ ...routineItem, targetSets: 5 })
  })

  it('old routine item rows without new fields still parse on update', () => {
    const tx = new MemoryTrainingTx()
    const { group: _g, intensifier: _i, stationId: _s, pyramid: _p, ...oldItem } = routineItem
    tx.create('routines', routine)
    tx.create('routine_items', oldItem)
    run(tx, 'updateRoutineItem', { id: routineItem.id, patch: { note: 'tempo' } })
    expect(tx.read('routine_items', routineItem.id)).toEqual({ ...routineItem, note: 'tempo' })
    const pyramid = [{ reps: 10, load: null, restSeconds: null }]
    run(tx, 'updateRoutineItem', {
      id: routineItem.id,
      patch: { targetSets: 1, progression: { kind: 'none' }, pyramid },
    })
    run(tx, 'updateRoutineItem', { id: routineItem.id, patch: { note: null } })
    expect(tx.read('routine_items', routineItem.id)).toMatchObject({ targetSets: 1, pyramid })
  })

  it('rejects a routine item update that breaks the triple or pyramid invariants', () => {
    const tx = new MemoryTrainingTx()
    tx.create('routines', routine)
    run(tx, 'addRoutineItem', {
      ...routineItem,
      progression: { kind: 'triple', step: { value: 5, unit: 'lb' }, deload: null, maxSets: 5 },
    })
    expect(() =>
      run(tx, 'updateRoutineItem', { id: routineItem.id, patch: { targetSets: 5 } }),
    ).toThrow(z.ZodError)
    expect(() =>
      run(tx, 'updateRoutineItem', {
        id: routineItem.id,
        patch: { pyramid: [{ reps: 10, load: null, restSeconds: null }] },
      }),
    ).toThrow(z.ZodError)
    expect(tx.read('routine_items', routineItem.id)).toMatchObject({ targetSets: 3, pyramid: null })
  })

  it.each([
    {
      name: 'addRoutineItem',
      input: { ...routineItem, intensifier: { kind: 'drop', count: 0, percent: 20 } },
    },
    {
      name: 'addRoutineItem',
      input: { ...routineItem, intensifier: { kind: 'drop', count: 2, percent: 60 } },
    },
    { name: 'addRoutineItem', input: { ...routineItem, group: '' } },
    { name: 'logSet', input: { ...set, side: 'middle' } },
    { name: 'logSet', input: { ...set, kind: 'cluster' } },
    { name: 'createExercise', input: { ...exercise, name: 'x'.repeat(81) } },
    { name: 'createExercise', input: { ...exercise, role: 'jumping' } },
    {
      name: 'setWeighIn',
      input: {
        id: set.id,
        day: '2026-12-01',
        load: { value: 1001, unit: 'lb' },
        measuredAt: set.completedAt,
        source: 'manual',
      },
    },
    {
      name: 'setWeighIn',
      input: {
        id: set.id,
        day: '2026-12-01',
        load: { value: 0, unit: 'kg' },
        measuredAt: set.completedAt,
        source: 'manual',
      },
    },
    {
      name: 'setWeighIn',
      input: {
        id: set.id,
        day: '2026-13-01',
        load: { value: 80, unit: 'kg' },
        measuredAt: set.completedAt,
        source: 'manual',
      },
    },
    {
      name: 'setMeasurement',
      input: { id: set.id, day: '2026-12-01', unit: 'in', values: { waist: 121 } },
    },
    {
      name: 'setMeasurement',
      input: { id: set.id, day: '2026-12-01', unit: 'in', values: { waist: 0 } },
    },
    {
      name: 'setMeasurement',
      input: { id: set.id, day: '2026-12-01', unit: 'in', values: {}, bodyFatPercent: 101 },
    },
    { name: 'setMeasurement', input: { id: set.id, day: '2026-12-01', unit: 'in', values: {} } },
    {
      name: 'setNutritionDay',
      input: {
        id: set.id,
        day: '2026-12-01',
        totals: { kcal: 20001, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0 },
        dayType: null,
        note: null,
      },
    },
    {
      name: 'setNutritionDay',
      input: { id: set.id, day: '2026-12-01', totals: null, dayType: null, note: 'x'.repeat(501) },
    },
  ])('rejects invalid contract v2 input for $name', ({ name, input }) => {
    const tx = new MemoryTrainingTx()
    tx.create('routines', routine)
    tx.create('workouts', workout)
    const before = JSON.stringify([...tx.rows])
    expect(() => run(tx, name, input)).toThrow(z.ZodError)
    expect(JSON.stringify([...tx.rows])).toBe(before)
  })
})

describe('fieldScopes', () => {
  it('names the extra scope each owned settings field needs, once each', () => {
    const patch = (fields: object) => ({ id: 'u', patch: fields })
    expect(fieldScopes('updateSettings', patch({ unit: 'lb' }))).toEqual([])
    expect(fieldScopes('updateSettings', patch({ goalWeight: null }))).toEqual(['body:write'])
    expect(fieldScopes('updateSettings', patch({ nutritionTargets: {} }))).toEqual([
      'nutrition:write',
    ])
    expect(
      fieldScopes('updateSettings', patch({ nutritionTargets: {}, unit: 'kg', goalWeight: null })),
    ).toEqual(['nutrition:write', 'body:write'])
  })

  it('needs nothing extra for other mutations or args without a patch object', () => {
    expect(fieldScopes('updateSet', { id: 's', patch: { goalWeight: null } })).toEqual([])
    expect(fieldScopes('updateSettings', { id: 'u' })).toEqual([])
    expect(fieldScopes('updateSettings', null)).toEqual([])
    expect(fieldScopes('updateSettings', { id: 'u', patch: 'goalWeight' })).toEqual([])
  })
})

describe('readScopes', () => {
  const change = (extra: object) => ({ id: 'm', day: '2026-12-01', unit: 'cm', ...extra })

  it('asks for body:read when a measurement change sets no value', () => {
    // Such a change is refused on an empty day and taken on a day with a row: it would tell.
    expect(readScopes('setMeasurement', change({ values: {} }))).toEqual(['body:read'])
    expect(readScopes('setMeasurement', change({ values: { waist: null } }))).toEqual(['body:read'])
    expect(readScopes('setMeasurement', change({ values: {}, bodyFatPercent: null }))).toEqual([
      'body:read',
    ])
    expect(readScopes('setMeasurement', change({}))).toEqual(['body:read'])
  })

  it('asks for nothing more when a value is set, or for another mutation', () => {
    expect(readScopes('setMeasurement', change({ values: { waist: 80 } }))).toEqual([])
    expect(readScopes('setMeasurement', change({ values: { waist: null, hips: 95 } }))).toEqual([])
    expect(readScopes('setMeasurement', change({ values: {}, bodyFatPercent: 18 }))).toEqual([])
    expect(readScopes('setWeighIn', change({ values: {} }))).toEqual([])
    expect(readScopes('constructor', change({ values: {} }))).toEqual([])
    // No arguments: what the mutation needs in general, as OpenAPI and the tool list ask.
    expect(readScopes('setMeasurement', undefined)).toEqual([])
    expect(readScopes('setMeasurement', null)).toEqual([])
  })
})

describe('set inputs', () => {
  it('tell agents that a drop or burst set needs parentId', () => {
    for (const name of ['logSet', 'updateSet']) {
      const schema = trainingMutations.find((m) => m.name === name)?.inputSchema() as {
        properties: Record<string, { description?: string; properties?: object }>
      }
      const fields = (
        name === 'logSet' ? schema.properties : schema.properties.patch?.properties
      ) as Record<string, { description?: string }> | undefined
      expect(fields?.parentId?.description, name).toMatch(/drop or burst.*invalid_parent/s)
      expect(fields?.kind?.description, name).toContain('parentId')
    }
  })
})

describe('fields only the owner may write', () => {
  it('names the heart-rate fields a cardio mutation would set', () => {
    expect(ownerOnlyFields('updateCardioSession', { id: 'x', patch: { rpe: 5 } })).toEqual([])
    expect(
      ownerOnlyFields('updateCardioSession', { id: 'x', patch: { avgHr: null, strain: 3 } }),
    ).toEqual(['avgHr', 'strain'])
    // On a new session a null is "nothing recorded", which anyone may say.
    expect(ownerOnlyFields('logCardioSession', { avgHr: null, zoneS: null })).toEqual([])
    expect(ownerOnlyFields('logCardioSession', { avgHr: 150, intensitySource: 'whoop' })).toEqual([
      'avgHr',
      'intensitySource',
    ])
    expect(ownerOnlyFields('updateWorkout', { id: 'x', patch: { avgHr: 1 } })).toEqual([])
    expect(ownerOnlyFields('updateCardioSession', null)).toEqual([])
  })
})
