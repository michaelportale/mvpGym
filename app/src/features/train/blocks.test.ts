import { describe, expect, it } from 'vitest'
import {
  addExercise,
  addSet,
  deleteSet,
  missingItems,
  moveExercise,
  removeExercise,
  startFromRoutine,
  undo,
} from './session-model.ts'
import { at, BENCH, newId, onDb, routine, SQUAT, view } from './train-fixtures.ts'

const now = at('18:40:00')

/** Squat 2 sets, Squat 3 sets (a back-off item), then Bench: two adjacent items of one lift. */
function backOffSession() {
  const s = onDb()
  const { routineId, itemIds } = routine(s.engine, [
    { exerciseId: SQUAT, sets: 2, restSeconds: 180 },
    { exerciseId: SQUAT, sets: 3, restSeconds: 90 },
    { exerciseId: BENCH, sets: 1 },
  ])
  const workoutId = startFromRoutine(s.engine, routineId, {
    now: () => at('18:30:00'),
    newId,
    store: s.store,
  })
  const opts = { now, store: s.store }
  const shape = () =>
    view(s.engine, workoutId, s.store).groups.map((g) => [g.exerciseId, g.sets.length, g.item?.id])
  const groups = () => view(s.engine, workoutId, s.store).groups
  return { ...s, routineId, itemIds, workoutId, opts, shape, groups }
}

describe('exercise blocks', () => {
  it('two adjacent routine items of one exercise stay two blocks, each with its own item', () => {
    const s = backOffSession()
    expect(s.shape()).toEqual([
      [SQUAT, 2, s.itemIds[0]],
      [SQUAT, 3, s.itemIds[1]],
      [BENCH, 1, s.itemIds[2]],
    ])
    // Neither squat item reads as missing, so nothing offers to add it again.
    expect(missingItems(s.engine.view(), s.workoutId, s.store)).toEqual([])
  })

  it('a set added to the first block joins it; the second block stays apart', () => {
    const s = backOffSession()
    const first = s.groups()[0]?.sets[0]?.id as string
    expect(addSet(s.engine, first, { newId }, s.opts).status).toBe('saved')
    expect(s.shape().map(([, count]) => count)).toEqual([3, 3, 1])
  })

  it('deleting the first set of the second block, and undoing it, keeps the blocks apart', () => {
    const s = backOffSession()
    const second = s.groups()[1]?.sets[0]?.id as string
    const deleted = deleteSet(s.engine, second, s.opts)
    if (deleted.status !== 'saved') throw new Error(deleted.status)
    expect(s.shape().map(([, count]) => count)).toEqual([2, 2, 1])
    expect(undo(s.engine, deleted.undo, { newId }, s.opts).status).toBe('saved')
    expect(s.shape()).toEqual([
      [SQUAT, 2, s.itemIds[0]],
      [SQUAT, 3, s.itemIds[1]],
      [BENCH, 1, s.itemIds[2]],
    ])
  })

  it('removing the second block takes only it, and Undo brings it back on its own', () => {
    const s = backOffSession()
    const second = s.groups()[1]?.sets[0]?.id as string
    const removed = removeExercise(s.engine, s.workoutId, second, s.opts)
    if (removed.status !== 'saved') throw new Error(removed.status)
    expect(s.shape()).toEqual([
      [SQUAT, 2, s.itemIds[0]],
      [BENCH, 1, s.itemIds[2]],
    ])
    expect(missingItems(s.engine.view(), s.workoutId, s.store).map((i) => i.id)).toEqual([
      s.itemIds[1],
    ])
    expect(undo(s.engine, removed.undo, { newId }, s.opts).status).toBe('saved')
    expect(s.shape().map(([, count]) => count)).toEqual([2, 3, 1])
  })

  it('an exercise added right after itself is a block of its own', () => {
    const s = backOffSession()
    // The current set is the first squat's, so the new exercise lands after that block.
    expect(addExercise(s.engine, s.workoutId, SQUAT, { newId }, s.opts).status).toBe('saved')
    expect(s.shape().map(([id, count]) => [id, count])).toEqual([
      [SQUAT, 2],
      [SQUAT, 1],
      [SQUAT, 3],
      [BENCH, 1],
    ])
  })

  it('a move that brings two blocks of one exercise together keeps them apart', () => {
    const s = onDb()
    const { routineId } = routine(s.engine, [
      { exerciseId: SQUAT, sets: 2 },
      { exerciseId: BENCH, sets: 1 },
      { exerciseId: SQUAT, sets: 3 },
    ])
    const workoutId = startFromRoutine(s.engine, routineId, {
      now: () => at('18:30:00'),
      newId,
      store: s.store,
    })
    const bench = view(s.engine, workoutId, s.store).groups[1]?.sets[0]?.id as string
    const moved = moveExercise(s.engine, workoutId, bench, 'down', { now, store: s.store })
    expect(moved.status).toBe('moved')
    expect(
      view(s.engine, workoutId, s.store).groups.map((g) => [g.exerciseId, g.sets.length]),
    ).toEqual([
      [SQUAT, 2],
      [SQUAT, 3],
      [BENCH, 1],
    ])
  })

  it('an unrecorded warm-up before the second block joins that block, not the one before', () => {
    const s = onDb()
    const { routineId } = routine(s.engine, [
      { exerciseId: SQUAT, sets: 2 },
      { exerciseId: SQUAT, sets: 2 },
    ])
    const workoutId = startFromRoutine(s.engine, routineId, {
      now: () => at('18:30:00'),
      newId,
      store: s.store,
    })
    const second = view(s.engine, workoutId, s.store).groups[1]?.sets ?? []
    // As addWarmups writes it (or another device): the later rows move down, then the warm-up.
    for (const [i, set] of [...second.entries()].reverse())
      s.engine.mutate('updateSet', { id: set.id, patch: { position: 3 + i } })
    s.engine.mutate('logSet', {
      id: newId(),
      workoutId,
      position: 2,
      exerciseId: SQUAT,
      kind: 'warmup',
      load: { value: 60, unit: 'kg' },
      reps: 5,
      rir: null,
      completedAt: null,
    })
    expect(view(s.engine, workoutId, s.store).groups.map((g) => g.sets.map((x) => x.kind))).toEqual(
      [
        ['working', 'working'],
        ['warmup', 'working', 'working'],
      ],
    )
  })
})
