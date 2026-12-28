import { describe, expect, it } from 'vitest'
import { nextUp, startFromRoutine, workoutOf } from '../train/session-model.ts'
import { BENCH, CURL, history, newId, onDb, routine, SQUAT } from '../train/train-fixtures.ts'
import { NOW, refusingEngine, setWeekdayRoutine, TODAY, withPlan } from './plan-fixtures.ts'
import {
  addExerciseItem,
  addExerciseItems,
  addItem,
  createRoutine,
  deleteRoutine,
  duplicateRoutine,
  heldPlanEdits,
  moveItem,
  moveItemBy,
  moveRoutine,
  planRoutines,
  removeItem,
  renameRoutine,
  routineOf,
} from './plan-model.ts'
import { planOf, saveLoop, setDay, setMode } from './schedule-model.ts'

const deps = { newId }

describe('plan model: routines (P1)', () => {
  it('createRoutine refuses a blank name', () => {
    const { engine } = onDb()
    expect(createRoutine(engine, '   ', deps)).toEqual({ status: 'refused', reason: 'blank' })
    expect(engine.view().list('routines')).toEqual([])
    const made = createRoutine(engine, '  Push A ', deps)
    expect(made.status).toBe('saved')
    expect(planRoutines(engine.view()).map((r) => r.name)).toEqual(['Push A'])
    expect(renameRoutine(engine, made.status === 'saved' ? made.id : '', ' ')).toEqual({
      status: 'refused',
      reason: 'blank',
    })
  })

  it('new routines are appended at the end of the list', () => {
    const { engine } = onDb()
    for (const name of ['A', 'B', 'C']) createRoutine(engine, name, deps)
    expect(planRoutines(engine.view()).map((r) => [r.name, r.position])).toEqual([
      ['A', 0],
      ['B', 1],
      ['C', 2],
    ])
  })

  it('duplicate places the copy after the source and names it (Copy)', () => {
    const { engine } = onDb()
    const a = routine(engine, [{ exerciseId: SQUAT, sets: 3 }, { exerciseId: BENCH }], 'Push A')
    routine(engine, [{ exerciseId: CURL }], 'Pull')
    const copy = duplicateRoutine(engine, a.routineId, deps)
    expect(copy.status).toBe('saved')
    const list = planRoutines(engine.view())
    expect(list.map((r) => r.name)).toEqual(['Push A', 'Push A (Copy)', 'Pull'])
    expect(list.map((r) => r.position)).toEqual([0, 1, 2])
    const [source, dup] = list
    expect(dup?.items.map((i) => [i.exerciseId, i.targetSets])).toEqual([
      [SQUAT, 3],
      [BENCH, 2],
    ])
    expect(dup?.items.map((i) => i.id)).not.toEqual(source?.items.map((i) => i.id))
    duplicateRoutine(engine, a.routineId, deps)
    expect(planRoutines(engine.view()).map((r) => r.name)).toEqual([
      'Push A',
      'Push A (Copy 2)',
      'Push A (Copy)',
      'Pull',
    ])
  })

  it('moving a routine rewrites contiguous positions and is a no-op at the edges', () => {
    const { engine } = onDb()
    for (const name of ['A', 'B', 'C']) createRoutine(engine, name, deps)
    const [a, , c] = planRoutines(engine.view())
    expect(moveRoutine(engine, c?.id ?? '', -1)).toEqual({ status: 'saved', position: 1 })
    expect(planRoutines(engine.view()).map((r) => r.name)).toEqual(['A', 'C', 'B'])
    const before = engine.pending().length
    expect(moveRoutine(engine, a?.id ?? '', -1)).toEqual({ status: 'unchanged' })
    expect(engine.pending().length).toBe(before)
  })

  it('deleteRoutine tombstones items and the schedule skips it', () => {
    const s = withPlan(onDb())
    const a = routine(s.engine, [{ exerciseId: SQUAT }], 'A')
    const b = routine(s.engine, [{ exerciseId: BENCH }], 'B')
    const ctx = { nowIso: NOW, today: TODAY }
    setMode(s.engine, 'rotation', { confirmed: false }, ctx)
    expect(saveLoop(s.engine, [a.routineId, b.routineId], ctx).status).toBe('saved')
    expect(nextUp(s.engine.view(), NOW)?.routineId).toBe(a.routineId)
    expect(deleteRoutine(s.engine, a.routineId, ctx).status).toBe('saved')
    const view = s.engine.view()
    expect(view.list('routine_items').map((i) => i.routineId)).toEqual([b.routineId])
    expect(routineOf(view, a.routineId)).toBeNull()
    expect(nextUp(view, NOW)?.routineId).toBe(b.routineId)
  })

  it('deleteRoutine keeps the credit of the current pass', () => {
    const s = withPlan(onDb())
    const [a, b, c] = ['A', 'B', 'C'].map((name) => routine(s.engine, [], name).routineId) as [
      string,
      string,
      string,
    ]
    const ctx = { nowIso: NOW, today: TODAY }
    setMode(s.engine, 'rotation', { confirmed: false }, ctx)
    saveLoop(s.engine, [a, b, c], { nowIso: '2026-12-01T08:00:00.000+01:00', today: '2026-12-01' })
    history(s.engine, a, [], '2026-12-02')
    history(s.engine, b, [], '2026-12-03')
    history(s.engine, a, [], '2026-12-04')
    expect(nextUp(s.engine.view(), NOW)?.routineId).toBe(c)
    expect(deleteRoutine(s.engine, c, ctx).status).toBe('saved')
    // A and B are both done, so the pass is complete and a new one starts at A.
    expect(planOf(s.engine.view())?.loop).toEqual({ routineIds: [a, b], passStartedAt: NOW })
    expect(nextUp(s.engine.view(), NOW)?.routineId).toBe(a)
  })

  it('deleteRoutine clears its weekdays and dates', () => {
    const s = withPlan(onDb())
    const a = routine(s.engine, [], 'A').routineId
    const b = routine(s.engine, [], 'B').routineId
    const ctx = { nowIso: NOW, today: TODAY }
    setMode(s.engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(s.engine, 'mon', a, ctx)
    setWeekdayRoutine(s.engine, 'tue', b, ctx)
    setDay(s.engine, '2026-12-08', a, ctx)
    expect(deleteRoutine(s.engine, a, ctx).status).toBe('saved')
    const plan = planOf(s.engine.view())
    expect(plan?.week).toMatchObject({ mon: null, tue: b })
    expect(plan?.overrides['2026-12-08']).toBeUndefined()
    expect(JSON.stringify(plan)).not.toContain(a)
  })

  it('deleteRoutine writes no plan change for an unused routine, or before the plan syncs', () => {
    const ctx = { nowIso: NOW, today: TODAY }
    for (const s of [withPlan(onDb()), onDb()]) {
      const { routineId } = routine(s.engine, [])
      expect(deleteRoutine(s.engine, routineId, ctx)).toEqual({ status: 'saved' })
      expect(s.engine.pending().map((m) => m.name)).toEqual(['createRoutine', 'deleteRoutine'])
    }
  })

  it('deleteRoutine leaves the plan alone when the delete fails', () => {
    const s = withPlan(onDb())
    const a = routine(s.engine, [], 'A').routineId
    const ctx = { nowIso: NOW, today: TODAY }
    setMode(s.engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(s.engine, 'mon', a, ctx)
    const failing = {
      ...s.engine,
      mutate: (name: Parameters<typeof s.engine.mutate>[0], args: unknown) => {
        if (name === 'deleteRoutine') throw new Error('storage full')
        return s.engine.mutate(name, args)
      },
    }
    expect(deleteRoutine(failing, a, ctx).status).toBe('failed')
    expect(planOf(s.engine.view())?.week.mon).toBe(a)
  })

  it('addItem appends position', () => {
    const { engine } = onDb()
    const { routineId } = routine(engine, [{ exerciseId: SQUAT }, { exerciseId: BENCH }])
    const added = addExerciseItem(engine, routineId, CURL, 'kg', deps)
    expect(added.status).toBe('saved')
    const items = routineOf(engine.view(), routineId)?.items ?? []
    expect(items.map((i) => i.exerciseId)).toEqual([SQUAT, BENCH, CURL])
    expect(items[2]).toMatchObject({
      targetSets: 3,
      reps: { min: 8, max: 12 },
      progression: { kind: 'double', step: { value: 2.5, unit: 'kg' }, deload: null },
    })
    const id = addItem(
      engine,
      routineId,
      { ...items[0], exerciseId: SQUAT } as Omit<(typeof items)[0], 'id'>,
      deps,
    )
    expect(engine.view().read('routine_items', id)?.position).toBe(3)
  })

  it('the same exercise may appear twice in a routine', () => {
    const { engine } = onDb()
    const { routineId } = routine(engine, [{ exerciseId: SQUAT }])
    addExerciseItem(engine, routineId, SQUAT, 'kg', deps)
    expect(routineOf(engine.view(), routineId)?.items.map((i) => i.exerciseId)).toEqual([
      SQUAT,
      SQUAT,
    ])
  })

  it('addExerciseItems appends in the order ticked, after what is there', () => {
    const { engine } = onDb()
    const { routineId } = routine(engine, [{ exerciseId: SQUAT }])
    expect(addExerciseItems(engine, routineId, [CURL, BENCH], 'kg', deps)).toEqual({
      status: 'saved',
    })
    const items = routineOf(engine.view(), routineId)?.items ?? []
    expect(items.map((i) => i.exerciseId)).toEqual([SQUAT, CURL, BENCH])
    expect(items[1]).toMatchObject({ targetSets: 3, reps: { min: 8, max: 12 } })
  })

  it('addExerciseItems writes nothing for an empty list', () => {
    const { engine } = onDb()
    const { routineId } = routine(engine, [{ exerciseId: SQUAT }])
    const before = engine.pending().length
    expect(addExerciseItems(engine, routineId, [], 'kg', deps)).toEqual({ status: 'unchanged' })
    expect(engine.pending().length).toBe(before)
  })

  it('addExerciseItems adds all or none, so trying again adds nothing twice', () => {
    const { engine } = onDb()
    const { routineId } = routine(engine, [{ exerciseId: SQUAT }])
    const before = engine.pending().length
    expect(addExerciseItems(engine, routineId, [BENCH, 'gone'], 'kg', deps).status).toBe('failed')
    expect(routineOf(engine.view(), routineId)?.items.map((i) => i.exerciseId)).toEqual([SQUAT])
    expect(engine.pending().length).toBe(before)
  })

  it('addExerciseItems on a deleted routine fails and queues nothing', () => {
    const s = withPlan(onDb())
    const { routineId } = routine(s.engine, [{ exerciseId: SQUAT }])
    expect(deleteRoutine(s.engine, routineId, { nowIso: NOW, today: TODAY }).status).toBe('saved')
    const before = s.engine.pending().length
    expect(addExerciseItems(s.engine, routineId, [BENCH, CURL], 'kg', deps).status).toBe('failed')
    expect(s.engine.pending().length).toBe(before)
    expect(s.engine.view().list('routine_items')).toEqual([])
  })

  it('moveItemBy moves one place, says where it landed and stops at the edges', () => {
    const { engine } = onDb()
    const { routineId, itemIds } = routine(engine, [
      { exerciseId: SQUAT },
      { exerciseId: BENCH },
      { exerciseId: CURL },
    ])
    const curl = itemIds[2] ?? ''
    expect(moveItemBy(engine, curl, -1)).toEqual({ status: 'saved', position: 1 })
    expect(routineOf(engine.view(), routineId)?.items.map((i) => i.exerciseId)).toEqual([
      SQUAT,
      CURL,
      BENCH,
    ])
    const before = engine.pending().length
    expect(moveItemBy(engine, itemIds[0] ?? '', -1)).toEqual({ status: 'unchanged' })
    expect(moveItemBy(engine, itemIds[1] ?? '', 1)).toEqual({ status: 'unchanged' })
    expect(engine.pending().length).toBe(before)
  })

  it('moveItem produces contiguous positions', () => {
    const { engine } = onDb()
    const { routineId, itemIds } = routine(engine, [
      { exerciseId: SQUAT },
      { exerciseId: BENCH },
      { exerciseId: CURL },
    ])
    expect(moveItem(engine, itemIds[2] ?? '', 0).status).toBe('saved')
    const items = routineOf(engine.view(), routineId)?.items ?? []
    expect(items.map((i) => i.exerciseId)).toEqual([CURL, SQUAT, BENCH])
    expect(
      engine
        .view()
        .list('routine_items')
        .map((i) => i.position)
        .sort(),
    ).toEqual([0, 1, 2])
    expect(removeItem(engine, itemIds[0] ?? '').status).toBe('saved')
    expect(routineOf(engine.view(), routineId)?.items.map((i) => i.exerciseId)).toEqual([
      CURL,
      BENCH,
    ])
  })

  it('offline routine edit shows in planned session before sync', () => {
    const { engine } = onDb()
    const { routineId } = routine(engine, [{ exerciseId: SQUAT, sets: 2 }])
    addExerciseItem(engine, routineId, BENCH, 'kg', deps)
    const workoutId = startFromRoutine(engine, routineId, { now: () => NOW, newId })
    const sets = workoutOf(engine.view(), workoutId)?.sets ?? []
    expect(sets.filter((s) => s.exerciseId === BENCH)).toHaveLength(3)
    expect(engine.pending().every((m) => m.state === 'queued')).toBe(true)
  })

  it('quarantined routine edit is listed on the plan tab with discard', async () => {
    const engine = refusingEngine('mutation_conflict')
    const made = createRoutine(engine, 'Legs', deps)
    expect(made.status).toBe('saved')
    await engine.sync()
    const held = heldPlanEdits(engine)
    expect(held).toEqual([
      {
        id: expect.any(String),
        text: "Your change to Legs wasn't saved by the server: mutation_conflict",
      },
    ])
    engine.discard(held[0]?.id ?? '')
    expect(heldPlanEdits(engine)).toEqual([])
  })

  it('a refused schedule edit is listed as your schedule', async () => {
    const id = newId()
    const engine = refusingEngine('unknown_mutation', [
      { id, op: 'put', table: 'plan', row: { id, mode: 'week' } },
    ])
    await engine.sync()
    expect(setDay(engine, TODAY, 'rest', { nowIso: NOW, today: TODAY })).toEqual({
      status: 'saved',
    })
    await engine.sync()
    expect(engine.pending().map((m) => m.name)).toEqual(['editPlan'])
    expect(heldPlanEdits(engine).map((held) => held.text)).toEqual([
      "Your change to your schedule wasn't saved by the server: unknown_mutation",
    ])
  })
})
