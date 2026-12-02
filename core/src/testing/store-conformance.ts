import { describe, expect, it } from 'vitest'
import {
  type TrainingRow,
  type TrainingTable,
  type TrainingTx,
  trainingMutations,
} from '../training-mutations.ts'

export type ConformanceHarness = {
  tx: TrainingTx
  list: (table: TrainingTable) => TrainingRow[]
}

const T = '2026-11-30T12:00:00Z'
const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'

const exercise = (n: number) => ({
  id: id(n),
  name: 'Custom lift',
  equipment: 'barbell',
  primary: ['chest'],
  secondary: [],
  mechanic: 'compound',
  loadKind: 'external',
  perSide: false,
  instructions: [],
  images: [],
})
const routine = (n: number) => ({ id: id(n), name: 'Push', note: null })
const item = (n: number, routineId: number, exerciseId = BENCH, position = 0) => ({
  id: id(n),
  routineId: id(routineId),
  position,
  exerciseId,
  targetSets: 3,
  reps: { min: 5, max: 8 },
  targetRir: null,
  restSeconds: null,
  progression: { kind: 'none' },
  note: null,
})
const workout = (n: number, routineId: number | null = null) => ({
  id: id(n),
  routineId: routineId === null ? null : id(routineId),
  startedAt: T,
  endedAt: null,
  name: null,
  note: null,
})
const setLog = (n: number, workoutId: number, exerciseId = BENCH, position = 0) => ({
  id: id(n),
  workoutId: id(workoutId),
  position,
  exerciseId,
  kind: 'working',
  load: { value: 100, unit: 'kg' },
  reps: 5,
  rir: null,
  completedAt: T,
})

/** Runs the shared training-mutation scenarios against any `TrainingTx` implementation. */
export function storeConformance(name: string, makeTx: () => ConformanceHarness): void {
  describe(`store conformance: ${name}`, () => {
    function setup() {
      const { tx, list } = makeTx()
      const run = (mutation: string, args: unknown) => {
        const definition = trainingMutations.find((m) => m.name === mutation)
        if (!definition) throw new Error(`unknown mutation ${mutation}`)
        // Mutation definitions are a heterogeneous tuple; the args are validated by run().
        return (definition.run as (tx: TrainingTx, input: unknown, ctx: undefined) => unknown)(
          tx,
          args,
          undefined,
        )
      }
      const codeOf = (mutation: string, args: unknown): string => {
        try {
          run(mutation, args)
        } catch (error) {
          return (error as { code?: string }).code ?? `uncoded: ${String(error)}`
        }
        return 'ok'
      }
      const ids = (table: TrainingTable) => list(table).map((row) => row.id)
      return { run, codeOf, list, ids }
    }

    it('creates, updates and deletes exercises', () => {
      const { run, list, ids } = setup()
      run('createExercise', exercise(1))
      expect(list('exercises')).toEqual([{ ...exercise(1), source: 'custom' }])
      run('updateExercise', { id: id(1), patch: { name: 'Renamed' } })
      expect(list('exercises')[0]?.name).toBe('Renamed')
      run('deleteExercise', { id: id(1) })
      expect(ids('exercises')).toEqual([])
    })

    it('creates, updates and deletes routines and routine items', () => {
      const { run, list, ids } = setup()
      run('createRoutine', routine(1))
      run('addRoutineItem', item(2, 1))
      run('updateRoutine', { id: id(1), patch: { name: 'Pull' } })
      run('updateRoutineItem', { id: id(2), patch: { targetSets: 5 } })
      expect(list('routines')[0]?.name).toBe('Pull')
      expect(list('routine_items')[0]?.targetSets).toBe(5)
      run('deleteRoutineItem', { id: id(2) })
      expect(ids('routine_items')).toEqual([])
      run('deleteRoutine', { id: id(1) })
      expect(ids('routines')).toEqual([])
    })

    it('creates, updates and deletes workouts and sets', () => {
      const { run, list, ids } = setup()
      run('startWorkout', workout(1))
      run('logSet', setLog(2, 1))
      run('updateWorkout', { id: id(1), patch: { name: 'Leg day' } })
      run('updateSet', { id: id(2), patch: { reps: 8 } })
      expect(list('workouts')[0]?.name).toBe('Leg day')
      expect(list('sets')[0]?.reps).toBe(8)
      run('deleteSet', { id: id(2) })
      expect(ids('sets')).toEqual([])
      run('deleteWorkout', { id: id(1) })
      expect(ids('workouts')).toEqual([])
    })

    it('rejects a reused id with id_taken, including after deletion', () => {
      const { run, codeOf, list } = setup()
      run('startWorkout', workout(1))
      expect(codeOf('startWorkout', workout(1))).toBe('id_taken')
      run('deleteWorkout', { id: id(1) })
      expect(codeOf('startWorkout', workout(1))).toBe('id_taken')
      expect(list('workouts')).toEqual([])
    })

    it('rejects updates and deletes of missing or deleted rows with row_not_found', () => {
      const { run, codeOf } = setup()
      expect(codeOf('updateWorkout', { id: id(1), patch: { name: 'x' } })).toBe('row_not_found')
      expect(codeOf('deleteWorkout', { id: id(1) })).toBe('row_not_found')
      run('startWorkout', workout(1))
      run('deleteWorkout', { id: id(1) })
      expect(codeOf('updateWorkout', { id: id(1), patch: { name: 'x' } })).toBe('row_not_found')
      expect(codeOf('deleteWorkout', { id: id(1) })).toBe('row_not_found')
    })

    it('rejects updates of missing or deleted rows in every entity table', () => {
      const { run, codeOf } = setup()
      const updates = [
        ['updateExercise', { name: 'x' }],
        ['updateRoutine', { name: 'x' }],
        ['updateRoutineItem', { targetSets: 4 }],
        ['updateSet', { reps: 9 }],
      ] as const
      for (const [mutation, patch] of updates)
        expect(codeOf(mutation, { id: id(50), patch }), mutation).toBe('row_not_found')
      run('createExercise', exercise(1))
      run('createRoutine', routine(2))
      run('addRoutineItem', item(3, 2))
      run('startWorkout', workout(4))
      run('logSet', setLog(5, 4))
      run('deleteExercise', { id: id(1) })
      run('deleteRoutineItem', { id: id(3) })
      run('deleteRoutine', { id: id(2) })
      run('deleteSet', { id: id(5) })
      const deleted = [
        ['updateExercise', id(1), { name: 'x' }],
        ['updateRoutine', id(2), { name: 'x' }],
        ['updateRoutineItem', id(3), { targetSets: 4 }],
        ['updateSet', id(5), { reps: 9 }],
      ] as const
      for (const [mutation, rowId, patch] of deleted)
        expect(codeOf(mutation, { id: rowId, patch }), mutation).toBe('row_not_found')
    })

    it('validates a changed exercise link on a routine item update', () => {
      const { run, codeOf, list } = setup()
      run('createExercise', exercise(1))
      run('createRoutine', routine(2))
      run('addRoutineItem', item(3, 2, id(1)))
      run('deleteExercise', { id: id(1) })
      expect(codeOf('updateRoutineItem', { id: id(3), patch: { targetSets: 4 } })).toBe('ok')
      expect(codeOf('updateRoutineItem', { id: id(3), patch: { exerciseId: id(98) } })).toBe(
        'row_not_found',
      )
      expect(list('routine_items')[0]?.exerciseId).toBe(id(1))
      run('updateRoutineItem', { id: id(3), patch: { exerciseId: BENCH } })
      expect(list('routine_items')[0]?.exerciseId).toBe(BENCH)
    })

    it('rejects links to missing parents or exercises', () => {
      const { codeOf, run } = setup()
      expect(codeOf('logSet', setLog(2, 1))).toBe('row_not_found')
      expect(codeOf('addRoutineItem', item(2, 1))).toBe('row_not_found')
      expect(codeOf('startWorkout', workout(1, 9))).toBe('row_not_found')
      run('startWorkout', workout(1))
      run('createRoutine', routine(3))
      expect(codeOf('logSet', setLog(2, 1, id(99)))).toBe('row_not_found')
      expect(codeOf('addRoutineItem', item(4, 3, id(99)))).toBe('row_not_found')
    })

    it('rejects links to archived exercises, routines and workouts', () => {
      const { run, codeOf } = setup()
      run('createExercise', exercise(1))
      run('createRoutine', routine(2))
      run('startWorkout', workout(3))
      run('deleteExercise', { id: id(1) })
      expect(codeOf('logSet', setLog(4, 3, id(1)))).toBe('row_not_found')
      expect(codeOf('addRoutineItem', item(5, 2, id(1)))).toBe('row_not_found')
      run('deleteRoutine', { id: id(2) })
      expect(codeOf('startWorkout', workout(6, 2))).toBe('row_not_found')
      expect(codeOf('addRoutineItem', item(7, 2))).toBe('row_not_found')
      run('deleteWorkout', { id: id(3) })
      expect(codeOf('logSet', setLog(8, 3))).toBe('row_not_found')
    })

    it('validates a changed exercise link on update but tolerates an unchanged archived one', () => {
      const { run, codeOf, list } = setup()
      run('createExercise', exercise(1))
      run('startWorkout', workout(2))
      run('logSet', setLog(3, 2, id(1)))
      run('deleteExercise', { id: id(1) })
      run('updateSet', { id: id(3), patch: { reps: 9 } })
      expect(list('sets')[0]?.reps).toBe(9)
      expect(codeOf('updateSet', { id: id(3), patch: { exerciseId: id(98) } })).toBe(
        'row_not_found',
      )
    })

    it('validates the workout routine link only when it changes', () => {
      const { run, codeOf, list } = setup()
      run('createRoutine', routine(1))
      run('createRoutine', routine(2))
      run('startWorkout', workout(3, 1))
      run('deleteRoutine', { id: id(1) })
      run('updateWorkout', { id: id(3), patch: { name: 'Still fine' } })
      expect(list('workouts')[0]?.name).toBe('Still fine')
      expect(
        codeOf('updateWorkout', { id: id(3), patch: { routineId: id(1), name: 'Same link' } }),
      ).toBe('ok')
      expect(list('workouts')[0]?.name).toBe('Same link')
      expect(codeOf('updateWorkout', { id: id(3), patch: { routineId: id(97) } })).toBe(
        'row_not_found',
      )
      run('updateWorkout', { id: id(3), patch: { routineId: id(2) } })
      expect(list('workouts')[0]?.routineId).toBe(id(2))
      run('deleteRoutine', { id: id(2) })
      expect(
        codeOf('updateWorkout', { id: id(3), patch: { routineId: id(2), name: 'Same again' } }),
      ).toBe('ok')
      expect(list('workouts')[0]?.name).toBe('Same again')
    })

    it('cascades workout deletion to its sets only', () => {
      const { run, ids } = setup()
      run('startWorkout', workout(1))
      run('startWorkout', workout(2))
      run('logSet', setLog(3, 1, BENCH, 0))
      run('logSet', setLog(4, 1, BENCH, 1))
      run('logSet', setLog(5, 2))
      run('deleteWorkout', { id: id(1) })
      expect(ids('workouts')).toEqual([id(2)])
      expect(ids('sets')).toEqual([id(5)])
    })

    it('cascades routine deletion to its routine items only', () => {
      const { run, ids, codeOf } = setup()
      run('createRoutine', routine(1))
      run('createRoutine', routine(2))
      run('addRoutineItem', item(3, 1, BENCH, 0))
      run('addRoutineItem', item(4, 1, BENCH, 1))
      run('addRoutineItem', item(5, 2))
      run('deleteRoutine', { id: id(1) })
      expect(ids('routines')).toEqual([id(2)])
      expect(ids('routine_items')).toEqual([id(5)])
      expect(codeOf('deleteRoutineItem', { id: id(3) })).toBe('row_not_found')
    })

    it('rejects a settings update for a missing id', () => {
      const { codeOf, list } = setup()
      const before = list('settings')
      expect(codeOf('updateSettings', { id: id(77), patch: { unit: 'lb' } })).toBe('row_not_found')
      expect(list('settings')).toEqual(before)
    })

    it('updates settings', () => {
      const { run, list } = setup()
      const [before] = list('settings')
      if (!before) throw new Error('store has no settings row')
      run('updateSettings', { id: before.id, patch: { displayName: 'Renamed', unit: 'lb' } })
      expect(list('settings')).toEqual([{ id: before.id, displayName: 'Renamed', unit: 'lb' }])
    })
  })
}
