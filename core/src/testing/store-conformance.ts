import { describe, expect, it } from 'vitest'
import { ZodError } from 'zod'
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

const station = (n: number) => ({
  id: id(n),
  name: 'Rack 1',
  maker: null,
  model: null,
  equipment: 'barbell',
  exerciseIds: [BENCH],
  loadConvention: 'total',
})
const weighIn = (n: number, day: string, value: number) => ({
  id: id(n),
  day,
  load: { value, unit: 'kg' },
  measuredAt: `${day}T07:00:00Z`,
  source: 'manual',
  healthSampleId: null,
})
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
      return { run, codeOf, list, ids, now: tx.now }
    }

    it('creates, updates and deletes exercises', () => {
      const { run, list, ids } = setup()
      run('createExercise', exercise(1))
      expect(list('exercises')).toEqual([
        { ...exercise(1), loadMeans: 'total', role: null, source: 'custom' },
      ])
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

    it('refuses to delete an exercise a live routine item uses', () => {
      const { run, codeOf, ids } = setup()
      run('createExercise', exercise(1))
      run('createRoutine', routine(2))
      run('addRoutineItem', item(3, 2, id(1)))
      expect(codeOf('deleteExercise', { id: id(1) })).toBe('in_use')
      expect(ids('exercises')).toEqual([id(1)])
      run('deleteRoutineItem', { id: id(3) })
      expect(codeOf('deleteExercise', { id: id(1) })).toBe('ok')
    })

    it('lets an exercise used only in workouts be archived and keeps the history row', () => {
      const { run, codeOf, list } = setup()
      run('createExercise', exercise(1))
      run('startWorkout', { ...workout(2), endedAt: '2026-11-30T13:00:00Z' })
      run('logSet', setLog(3, 2, id(1)))
      expect(codeOf('deleteExercise', { id: id(1) })).toBe('ok')
      expect(list('sets')[0]?.exerciseId).toBe(id(1))
    })

    it('validates a changed exercise link on a routine item update', () => {
      const { run, codeOf, list } = setup()
      run('createExercise', exercise(1))
      run('createRoutine', routine(2))
      run('addRoutineItem', item(3, 2, id(1)))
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
      expect(list('settings')).toEqual([
        { ...settingsDefaults, id: before.id, displayName: 'Renamed', unit: 'lb' },
      ])
      run('updateSettings', { id: before.id, patch: { weekStart: 'sunday', restSeconds: 120 } })
      expect(list('settings')[0]).toMatchObject({
        unit: 'lb',
        weekStart: 'sunday',
        restSeconds: 120,
      })
    })

    it('sets one nutrition target without touching the others', () => {
      const { run, list } = setup()
      const [before] = list('settings')
      if (!before) throw new Error('store has no settings row')
      run('setNutritionTarget', { id: before.id, dayType: 'training', field: 'kcal', value: 2500 })
      run('setNutritionTarget', { id: before.id, dayType: 'rest', field: 'proteinG', value: 140 })
      run('setNutritionTarget', { id: before.id, dayType: 'training', field: 'kcal', value: null })
      expect(list('settings')[0]?.nutritionTargets).toEqual({
        training: { kcal: null, proteinG: null, fiberG: null },
        rest: { kcal: null, proteinG: 140, fiberG: null },
      })
    })

    it('patches the plan row per field and keeps the rest', () => {
      const { run, list } = setup()
      const [plan] = list('plan')
      if (!plan) throw new Error('store has no plan row')
      run('createRoutine', routine(1))
      run('updatePlan', {
        id: plan.id,
        patch: { mode: 'rotation', loop: { routineIds: [id(1)], passStartedAt: null } },
      })
      run('updatePlan', { id: plan.id, patch: { overrides: { '2026-12-02': 'rest' } } })
      expect(list('plan')[0]).toMatchObject({
        id: plan.id,
        mode: 'rotation',
        loop: { routineIds: [id(1)], passStartedAt: null },
        overrides: { '2026-12-02': 'rest' },
        week: { mon: null, sun: null },
        aims: {},
        dayMarks: {},
        adjustment: null,
      })
      expect(() => run('updatePlan', { id: plan.id, patch: { mode: 'weekly' } })).toThrow(ZodError)
    })

    it('edits only the plan days it names and clears them with null', () => {
      const { run, codeOf, list } = setup()
      const [plan] = list('plan')
      if (!plan) throw new Error('store has no plan row')
      const edit = (patch: object) => run('editPlan', { id: plan.id, patch })
      edit({
        mode: 'week',
        week: { mon: id(1) },
        overrides: { '2026-12-01': id(1), '2026-12-02': 'rest' },
        dayMarks: { '2026-11-29': 'missed' },
        aims: { chest: { days: 2 } },
        adjustment: {
          acceptedAt: T,
          replacedOverrides: { '2026-12-01': null, '2026-12-02': null },
        },
      })
      edit({
        week: { fri: id(2) },
        overrides: { '2026-12-01': null, '2026-12-04': id(2) },
        aims: { lats: { sets: 10 } },
      })
      expect(list('plan')[0]).toMatchObject({
        id: plan.id,
        mode: 'week',
        week: { mon: id(1), tue: null, fri: id(2) },
        loop: { routineIds: [], passStartedAt: null },
        aims: { chest: { days: 2 }, lats: { sets: 10 } },
        dayMarks: { '2026-11-29': 'missed' },
      })
      expect(list('plan')[0]?.overrides).toEqual({ '2026-12-02': 'rest', '2026-12-04': id(2) })
      // The date edited by hand left the undo list.
      expect(list('plan')[0]?.adjustment).toEqual({
        acceptedAt: T,
        replacedOverrides: { '2026-12-02': null },
      })
      edit({ week: { mon: null }, dayMarks: { '2026-11-29': null, '2026-11-28': null } })
      expect(list('plan')[0]).toMatchObject({ week: { mon: null, fri: id(2) }, dayMarks: {} })
      const before = list('plan')
      expect(() => edit({})).toThrow(ZodError)
      expect(() => edit({ week: { mon: 'rest' } })).toThrow(ZodError)
      expect(codeOf('editPlan', { id: id(77), patch: { week: { mon: null } } })).toBe(
        'row_not_found',
      )
      expect(list('plan')).toEqual(before)
    })

    it('links sets and routine items only to live stations and keeps archived ones', () => {
      const { run, codeOf, list } = setup()
      run('createStation', station(1))
      run('createRoutine', routine(2))
      run('addRoutineItem', { ...item(3, 2), stationId: id(1) })
      run('startWorkout', workout(4))
      run('logSet', { ...setLog(5, 4), stationId: id(1) })
      run('updateStation', { id: id(1), patch: { name: 'Rack 2' } })
      expect(list('stations')[0]?.name).toBe('Rack 2')
      run('deleteStation', { id: id(1) })
      expect(list('stations')).toEqual([])
      expect(list('sets')[0]?.stationId).toBe(id(1))
      expect(codeOf('updateSet', { id: id(5), patch: { reps: 6 } })).toBe('ok')
      expect(codeOf('logSet', { ...setLog(6, 4), stationId: id(1) })).toBe('row_not_found')
      expect(codeOf('addRoutineItem', { ...item(7, 2), stationId: id(99) })).toBe('row_not_found')
    })

    it('imports a Health cardio session once, even after it was deleted here', () => {
      const { run, codeOf, list } = setup()
      const session = (n: number, extra: Record<string, unknown> = {}) => ({
        id: id(n),
        source: 'health',
        externalId: `health-${n}`,
        sport: 'run',
        startedAt: '2026-11-29T07:00:00Z',
        endedAt: '2026-11-29T07:40:00Z',
        durationS: 2400,
        distanceM: 8000,
        ...extra,
      })
      run('logCardioSession', session(1))
      expect(list('cardio_sessions')).toHaveLength(1)
      // The same workout from a second device, or a second import, is the same row.
      expect(codeOf('logCardioSession', session(1, { distanceM: 9000 }))).toBe('ok')
      expect(list('cardio_sessions')[0]?.distanceM).toBe(8000)
      run('updateCardioSession', { id: id(1), patch: { rpe: 4, note: 'Easy' } })
      expect(list('cardio_sessions')[0]).toMatchObject({ rpe: 4, note: 'Easy', distanceM: 8000 })
      // The identity of a session cannot be patched.
      expect(() => run('updateCardioSession', { id: id(1), patch: { source: 'manual' } })).toThrow(
        ZodError,
      )
      // A patch must leave a valid row.
      expect(() => run('updateCardioSession', { id: id(1), patch: { durationS: 9999 } })).toThrow(
        ZodError,
      )
      // Deleted here, it stays deleted: the next import does not bring it back.
      run('deleteCardioSession', { id: id(1) })
      expect(codeOf('logCardioSession', session(1))).toBe('ok')
      expect(list('cardio_sessions')).toEqual([])
      // A session typed in or logged on a machine is an ordinary create.
      const manual = { ...session(2), source: 'manual', externalId: null }
      run('logCardioSession', manual)
      expect(codeOf('logCardioSession', manual)).toBe('id_taken')
      expect(
        codeOf(
          'logCardioSession',
          session(3, { startedAt: '2999-01-01T00:00:00Z', endedAt: '2999-01-01T00:40:00Z' }),
        ),
      ).toBe('invalid_input')
    })

    it('refuses a weight-loss goal that is not safe for this person', () => {
      const { run, codeOf, list } = setup()
      const [settings] = list('settings')
      if (!settings) throw new Error('store has no settings row')
      const about = (over: Record<string, unknown>, rest: Record<string, unknown> = {}) =>
        run('updateSettings', {
          id: settings.id,
          patch: {
            profile: { ...settingsDefaults.profile, birthYear: 1990, heightCm: 180, ...over },
            ...rest,
          },
        })
      const lose = { id: id(1), kind: 'lose', ratePctPerWeek: -0.5 }
      about({ birthYear: 2015 })
      expect(codeOf('createGoal', lose)).toBe('invalid_input')
      about({}, { noLossTargets: true })
      expect(codeOf('createGoal', lose)).toBe('invalid_input')
      // Saved before the height was known, so nothing could refuse it then.
      about({ heightCm: null }, { noLossTargets: false, goalWeight: { value: 50, unit: 'kg' } })
      about({})
      expect(codeOf('createGoal', lose)).toBe('invalid_input')
      expect(list('goals')).toEqual([])

      // Holding weight is always allowed, but it cannot be edited into a loss.
      run('createGoal', { id: id(1), kind: 'maintain', ratePctPerWeek: 0 })
      const patch = { kind: 'lose', ratePctPerWeek: -0.5 }
      expect(codeOf('updateGoal', { id: id(1), patch })).toBe('invalid_input')
      about({}, { goalWeight: null })
      expect(codeOf('updateGoal', { id: id(1), patch })).toBe('ok')
      // A goal that became unsafe can still be renamed, or changed to a safe one.
      about({}, { noLossTargets: true })
      expect(codeOf('updateGoal', { id: id(1), patch: { note: 'later' } })).toBe('ok')
      expect(
        codeOf('updateGoal', { id: id(1), patch: { kind: 'maintain', ratePctPerWeek: 0 } }),
      ).toBe('ok')
    })

    it('refuses a goal weight that asks for an unsafe loss', () => {
      const { run, codeOf, list, now } = setup()
      const [settings] = list('settings')
      if (!settings) throw new Error('store has no settings row')
      const save = (patch: Record<string, unknown>) =>
        codeOf('updateSettings', { id: settings.id, patch })
      const goal = (value: number) => save({ goalWeight: { value, unit: 'kg' } })
      const weigh = (kg: number) =>
        run('setWeighIn', {
          id: id(90),
          day: now.slice(0, 10),
          load: { value: kg, unit: 'kg' },
          measuredAt: now,
          source: 'manual',
        })
      save({ profile: { ...settingsDefaults.profile, birthYear: 1990, heightCm: 180 } })
      expect(goal(50)).toBe('invalid_input') // BMI 15.4
      expect(goal(70)).toBe('ok')
      weigh(80)
      expect(save({ noLossTargets: true })).toBe('ok')
      expect(goal(75)).toBe('invalid_input')
      expect(goal(85)).toBe('ok')
      // A goal above an underweight body is a step in the right direction.
      save({ noLossTargets: false })
      weigh(50)
      expect(goal(55)).toBe('ok')
      expect(goal(45)).toBe('invalid_input')
    })

    it('refuses to turn a mild recomposition into a loss goal', () => {
      const { run, codeOf, list } = setup()
      const [settings] = list('settings')
      if (!settings) throw new Error('store has no settings row')
      run('createGoal', { id: id(1), kind: 'recomp', ratePctPerWeek: -0.25 })
      run('updateSettings', { id: settings.id, patch: { noLossTargets: true } })
      expect(codeOf('updateGoal', { id: id(1), patch: { kind: 'lose' } })).toBe('invalid_input')
      expect(codeOf('updateGoal', { id: id(1), patch: { note: 'slow' } })).toBe('ok')
    })

    it("refuses to propose under 800 kcal or to lift the owner's limit", () => {
      const { run, codeOf, list } = setup()
      const [settings] = list('settings')
      if (!settings) throw new Error('store has no settings row')
      run('createGoal', { id: id(1), kind: 'maintain', ratePctPerWeek: 0 })
      run('updateSettings', { id: settings.id, patch: { noLossTargets: true } })
      let n = 40
      const propose = (name: string, args: Record<string, unknown>) =>
        codeOf('proposeChange', {
          id: id(++n),
          title: 'A change',
          why: 'A reason',
          citation: 'A rule',
          changes: [{ name, args }],
        })
      const kcal = { id: settings.id, dayType: 'rest', field: 'kcal' }
      const loss = { kind: 'lose', ratePctPerWeek: -0.5 }
      const setting = (patch: Record<string, unknown>) =>
        propose('updateSettings', { id: settings.id, patch })
      expect(propose('setNutritionTarget', { ...kcal, value: 500 })).toBe('invalid_input')
      expect(setting({ noLossTargets: false })).toBe('invalid_input')
      const day = { kcal: null, proteinG: null, fiberG: null }
      const targets = { training: day, rest: { ...day, kcal: 500 } }
      expect(setting({ nutritionTargets: targets })).toBe('invalid_input')
      // Refused on approval instead: a proposer who may not read the owner's body data must not
      // learn it from which proposals are taken.
      expect(propose('updateGoal', { id: id(1), patch: loss })).toBe('ok')
      const decide = (decision: string) => codeOf('decideProposal', { id: id(n), decision })
      expect(decide('approve')).toBe('invalid_input')
      expect(decide('decline')).toBe('ok')
      expect(list('goals')[0]?.kind).toBe('maintain')
      expect(propose('setNutritionTarget', { ...kcal, value: 2000 })).toBe('ok')
      expect(propose('updateGoal', { id: id(1), patch: { note: 'steady' } })).toBe('ok')
      expect(setting({ noLossTargets: true })).toBe('ok')
    })

    it('takes a proposal whose first change makes the next one safe', () => {
      const { run, codeOf, list } = setup()
      const [settings] = list('settings')
      if (!settings) throw new Error('store has no settings row')
      const kg = (value: number) => ({ goalWeight: { value, unit: 'kg' } })
      run('updateSettings', { id: settings.id, patch: kg(45) })
      const profile = { ...settingsDefaults.profile, birthYear: 1990, heightCm: 170 }
      run('updateSettings', { id: settings.id, patch: { profile } })
      const goal = { id: id(2), kind: 'lose', ratePctPerWeek: -0.5 }
      expect(codeOf('createGoal', goal)).toBe('invalid_input')
      const changes = [
        { name: 'updateSettings', args: { id: settings.id, patch: kg(58) } },
        { name: 'createGoal', args: goal },
      ]
      const words = { title: 'A change', why: 'A reason', citation: 'A rule' }
      expect(codeOf('proposeChange', { id: id(41), ...words, changes })).toBe('ok')
      expect(codeOf('decideProposal', { id: id(41), decision: 'approve' })).toBe('ok')
      expect(list('goals')).toHaveLength(1)
    })

    it('refuses a daily calorie target under 800, by either way of writing it', () => {
      const { codeOf, list } = setup()
      const [settings] = list('settings')
      if (!settings) throw new Error('store has no settings row')
      const target = (value: number | null, field = 'kcal') =>
        codeOf('setNutritionTarget', { id: settings.id, dayType: 'rest', field, value })
      expect(target(799)).toBe('invalid_input')
      expect(target(800)).toBe('ok')
      expect(target(null)).toBe('ok')
      expect(target(30, 'fiberG')).toBe('ok')
      const day = { kcal: null, proteinG: null, fiberG: null }
      const both = (kcal: number) =>
        codeOf('updateSettings', {
          id: settings.id,
          patch: { nutritionTargets: { training: day, rest: { ...day, kcal } } },
        })
      expect(both(500)).toBe('invalid_input')
      expect(both(1800)).toBe('ok')
    })

    it('keeps one body goal, one base goal and one primary goal; events are free', () => {
      const { run, codeOf, list } = setup()
      const goal = (n: number, kind: string, extra: Record<string, unknown> = {}) => ({
        id: id(n),
        kind,
        ...extra,
      })
      run('createGoal', goal(1, 'lose', { ratePctPerWeek: -0.5 }))
      expect(list('goals')).toEqual([
        {
          id: id(1),
          kind: 'lose',
          primary: false,
          ratePctPerWeek: -0.5,
          ceilingMiles: null,
          eventDate: null,
          name: null,
          note: null,
        },
      ])
      // A second body goal of any kind is refused; the first is edited instead.
      expect(codeOf('createGoal', goal(2, 'gain', { ratePctPerWeek: 0.25 }))).toBe('goal_exists')
      run('updateGoal', { id: id(1), patch: { kind: 'gain', ratePctPerWeek: 0.25 } })
      expect(list('goals')[0]?.kind).toBe('gain')
      run('createGoal', goal(3, 'base', { ceilingMiles: 25 }))
      expect(codeOf('createGoal', goal(4, 'base', { ceilingMiles: 30 }))).toBe('goal_exists')
      run(
        'createGoal',
        goal(5, 'marathon', { eventDate: '2027-04-18', name: 'Spring marathon', primary: true }),
      )
      run('createGoal', goal(6, '10k', { eventDate: '2027-02-07' }))
      const primary = () =>
        list('goals')
          .filter((row) => row.primary === true)
          .map((row) => row.id)
      expect(primary()).toEqual([id(5)])
      // Making another goal primary demotes the one that was.
      run('updateGoal', { id: id(1), patch: { primary: true } })
      expect(primary()).toEqual([id(1)])
      run('createGoal', goal(7, 'half', { eventDate: '2027-03-01', primary: true }))
      expect(primary()).toEqual([id(7)])
      // An edit that leaves the primary flag alone demotes nothing.
      run('updateGoal', { id: id(6), patch: { name: 'Winter 10K' } })
      expect(primary()).toEqual([id(7)])
      // An event cannot become a second body goal by an edit.
      expect(
        codeOf('updateGoal', {
          id: id(6),
          patch: { kind: 'lose', eventDate: null, ratePctPerWeek: -0.5 },
        }),
      ).toBe('goal_exists')
      // A deleted body goal frees the slot.
      run('deleteGoal', { id: id(1) })
      expect(codeOf('createGoal', goal(8, 'maintain', { ratePctPerWeek: 0 }))).toBe('ok')
      // Goals 3, 5, 6, 7 and 8 remain.
      expect(list('goals')).toHaveLength(5)
    })

    it("links stations and the current gym only to live gyms, and frees a deleted gym's stations", () => {
      const { run, codeOf, list } = setup()
      run('createGym', { id: id(1), name: 'Downtown' })
      expect(list('gyms')).toEqual([{ id: id(1), name: 'Downtown', note: null }])
      run('updateGym', { id: id(1), patch: { name: 'Downtown club', note: 'Opens at 5' } })
      expect(list('gyms')[0]).toEqual({ id: id(1), name: 'Downtown club', note: 'Opens at 5' })
      run('createStation', { ...station(2), gymId: id(1) })
      run('createStation', station(3))
      const gymOf = (n: number) => list('stations').find((row) => row.id === id(n))?.gymId
      expect([gymOf(2), gymOf(3)]).toEqual([id(1), null])
      expect(codeOf('createStation', { ...station(4), gymId: id(99) })).toBe('row_not_found')
      expect(codeOf('updateStation', { id: id(3), patch: { gymId: id(99) } })).toBe('row_not_found')
      // A station keeps its gym through an unrelated edit.
      expect(codeOf('updateStation', { id: id(2), patch: { name: 'Rack 2' } })).toBe('ok')
      expect(gymOf(2)).toBe(id(1))

      const [settings] = list('settings')
      if (!settings) throw new Error('store has no settings row')
      run('updateSettings', { id: settings.id, patch: { currentGymId: id(1) } })
      expect(list('settings')[0]?.currentGymId).toBe(id(1))
      expect(codeOf('updateSettings', { id: settings.id, patch: { currentGymId: id(99) } })).toBe(
        'row_not_found',
      )

      run('deleteGym', { id: id(1) })
      expect(list('gyms')).toEqual([])
      expect([gymOf(2), gymOf(3)]).toEqual([null, null])
      // The setting may still name the deleted gym (readers treat it as no gym); other settings
      // still save, and it can be cleared.
      expect(codeOf('updateSettings', { id: settings.id, patch: { restSeconds: 90 } })).toBe('ok')
      expect(codeOf('updateSettings', { id: settings.id, patch: { currentGymId: null } })).toBe(
        'ok',
      )
      expect(codeOf('deleteGym', { id: id(1) })).toBe('row_not_found')
    })

    it('hangs drops, bursts and right sides off a set of the same workout and exercise, or refuses with invalid_parent', () => {
      const { run, codeOf } = setup()
      run('startWorkout', workout(1))
      run('startWorkout', workout(2))
      run('logSet', setLog(3, 1))
      expect(codeOf('logSet', { ...setLog(4, 1), kind: 'drop' })).toBe('invalid_parent')
      expect(codeOf('logSet', { ...setLog(4, 1), kind: 'drop', parentId: id(3) })).toBe('ok')
      expect(codeOf('logSet', { ...setLog(5, 1), kind: 'burst', parentId: id(3) })).toBe('ok')
      expect(codeOf('logSet', { ...setLog(6, 2), kind: 'drop', parentId: id(3) })).toBe(
        'invalid_parent',
      )
      expect(
        codeOf('logSet', { ...setLog(7, 1, 'Barbell_Squat'), kind: 'drop', parentId: id(3) }),
      ).toBe('invalid_parent')
      expect(codeOf('logSet', { ...setLog(8, 1), parentId: id(8) })).toBe('invalid_parent')
      expect(codeOf('logSet', { ...setLog(8, 1), kind: 'drop', parentId: id(99) })).toBe(
        'invalid_parent',
      )
      run('logSet', { ...setLog(9, 1), side: 'left' })
      expect(codeOf('logSet', { ...setLog(10, 1), side: 'right', parentId: id(9) })).toBe('ok')
      expect(codeOf('updateSet', { id: id(4), patch: { reps: 3 } })).toBe('ok')
      expect(codeOf('updateSet', { id: id(4), patch: { parentId: null } })).toBe('invalid_parent')
    })

    it('keeps one weigh-in per day and lets a manual entry win over Health', () => {
      const { run, list, codeOf } = setup()
      run('setWeighIn', weighIn(1, '2026-11-29', 80))
      run('setWeighIn', weighIn(2, '2026-11-29', 81))
      expect(list('weigh_ins')).toEqual([{ ...weighIn(1, '2026-11-29', 81), id: id(1) }])
      run('setWeighIn', { ...weighIn(3, '2026-11-29', 90), source: 'health', healthSampleId: 'h' })
      expect(list('weigh_ins')[0]?.load).toEqual({ value: 81, unit: 'kg' })
      run('removeWeighIn', { day: '2026-11-29', onlyHealthSampleId: 'h' })
      expect(list('weigh_ins')).toHaveLength(1)
      run('removeWeighIn', { day: '2026-11-29' })
      expect(list('weigh_ins')).toEqual([])
      expect(codeOf('removeWeighIn', { day: '2026-11-29' })).toBe('ok')
      run('setWeighIn', { ...weighIn(4, '2026-11-29', 79), source: 'health', healthSampleId: 'h' })
      run('setWeighIn', weighIn(5, '2026-11-29', 78))
      expect(list('weigh_ins')).toEqual([
        { ...weighIn(5, '2026-11-29', 78), id: id(4), healthSampleId: null },
      ])
      expect(codeOf('setWeighIn', weighIn(6, '2026-12-01', 80))).toBe('ok')
      expect(codeOf('setWeighIn', weighIn(7, '2026-12-02', 80))).toBe('invalid_input')
    })

    it('merges measurement fields per day without drifting untouched values', () => {
      const { run, list } = setup()
      run('setMeasurement', { id: id(1), day: '2026-11-29', unit: 'in', values: { waist: 32.3 } })
      run('setMeasurement', { id: id(2), day: '2026-11-29', unit: 'cm', values: { neck: 40 } })
      run('setMeasurement', {
        id: id(3),
        day: '2026-11-29',
        unit: 'in',
        values: {},
        bodyFatPercent: 18,
      })
      const [row] = list('measurements')
      expect(row).toMatchObject({ id: id(1), unit: 'in', bodyFatPercent: 18 })
      expect(row?.values).toMatchObject({ waist: 32.3, neck: 15.7, hips: null })
      run('setMeasurement', { id: id(4), day: '2026-11-29', unit: 'in', values: { waist: null } })
      expect(list('measurements')[0]?.values).toMatchObject({ waist: null, neck: 15.7 })
      run('removeMeasurement', { day: '2026-11-29' })
      expect(list('measurements')).toEqual([])
    })

    it('upserts nutrition days and merges supplement ticks', () => {
      const { run, list, codeOf } = setup()
      run('createSupplement', { id: id(1), name: 'Creatine' })
      run('createSupplement', { id: id(2), name: 'Vitamin D' })
      run('setSupplementTick', { id: id(3), day: '2026-11-29', supplementId: id(1), taken: true })
      run('setSupplementTick', { id: id(4), day: '2026-11-29', supplementId: id(2), taken: true })
      run('setNutritionDay', {
        id: id(5),
        day: '2026-11-29',
        totals: { kcal: 2400, proteinG: 150, carbsG: 250, fatG: 80, fiberG: 30 },
        dayType: 'training',
        note: '  ok  ',
      })
      expect(list('nutrition_days')).toEqual([
        {
          id: id(3),
          day: '2026-11-29',
          totals: { kcal: 2400, proteinG: 150, carbsG: 250, fatG: 80, fiberG: 30 },
          dayType: 'training',
          note: 'ok',
          supplementIds: [id(1), id(2)],
        },
      ])
      run('setSupplementTick', { id: id(6), day: '2026-11-29', supplementId: id(1), taken: false })
      run('clearNutritionDay', { day: '2026-11-29' })
      expect(list('nutrition_days')[0]).toMatchObject({
        totals: null,
        note: null,
        supplementIds: [id(2)],
      })
      run('deleteSupplement', { id: id(2) })
      expect(list('nutrition_days')[0]?.supplementIds).toEqual([id(2)])
      expect(
        codeOf('setSupplementTick', {
          id: id(7),
          day: '2026-11-30',
          supplementId: id(2),
          taken: true,
        }),
      ).toBe('row_not_found')
    })
  })
}
