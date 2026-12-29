import { describe, expect, it } from 'vitest'
import {
  acceptPlanSwap,
  addDrop,
  addExercise,
  completeSet,
  editSet,
  loadHint,
  missingItems,
  previewPlanSwap,
  removeExercise,
  setStation,
  startFromRoutine,
  swapInWorkout,
  undo,
  warmupPrompt,
} from './session-model.ts'
import {
  BENCH,
  CURL,
  history,
  newId,
  onDb,
  perSideExercise,
  relaunch,
  routine,
  type Session,
  SQUAT,
  start,
  view,
} from './train-fixtures.ts'

const DB_BENCH = 'Dumbbell_Bench_Press'
const now = '2026-12-05T18:40:00.000+01:00'

function benchSession(sets = 3) {
  const s = onDb()
  const { routineId, itemIds } = routine(s.engine, [{ exerciseId: BENCH, sets }], 'Push')
  history(s.engine, routineId, [{ exerciseId: BENCH, kg: 80, reps: 5 }])
  const workoutId = start(s.engine, routineId)
  return { ...s, routineId, itemIds, workoutId }
}

/** The first set of an exercise's first block. */
const firstOf = (s: Pick<Session, 'engine'>, workoutId: string, exerciseId: string) =>
  view(s.engine, workoutId).groups.find((g) => g.exerciseId === exerciseId)?.sets[0]?.id ?? ''

const rows = (s: ReturnType<typeof benchSession>) =>
  s.engine
    .view()
    .list('sets')
    .filter((row) => row.workoutId === s.workoutId)
    .sort((a, b) => Number(a.position) - Number(b.position))

describe('explained replacements in a workout (§10)', () => {
  it('swaps only the block it was asked for, when the exercise is there twice', () => {
    const s = onDb()
    const { routineId, itemIds } = routine(s.engine, [
      { exerciseId: BENCH, sets: 2 },
      { exerciseId: BENCH, sets: 2 },
    ])
    const workoutId = startFromRoutine(s.engine, routineId, {
      now: () => now,
      newId,
      store: s.store,
    })
    const groups = () => view(s.engine, workoutId, s.store).groups
    const second = groups()[1]?.sets[1]?.id ?? ''
    const result = swapInWorkout(s.engine, workoutId, second, DB_BENCH, { now, store: s.store })
    expect(result.status).toBe('saved')
    expect(groups().map((group) => [group.exerciseId, group.sets.length])).toEqual([
      [BENCH, 2],
      [DB_BENCH, 2],
    ])
    // Each block keeps its own routine item: its rest, target RIR and note.
    expect(groups().map((group) => group.item?.id)).toEqual(itemIds)
    expect(swapInWorkout(s.engine, workoutId, newId(), CURL, { now, store: s.store })).toEqual({
      status: 'refused',
      reason: 'nothing_left',
    })
  })

  it('keeps each block on its own item when the plan is updated too, and rests by it', () => {
    for (const between of [[], [{ exerciseId: CURL }]])
      for (const swapped of [0, 1 + between.length]) {
        const s = onDb()
        const { routineId, itemIds } = routine(s.engine, [
          { exerciseId: BENCH, restSeconds: 180 },
          ...between,
          { exerciseId: BENCH, restSeconds: 60 },
        ])
        const start = { now: () => now, newId, store: s.store }
        const workoutId = startFromRoutine(s.engine, routineId, start)
        const groups = () => view(s.engine, workoutId, s.store).groups
        const setId = groups()[swapped]?.sets[0]?.id ?? ''
        const opts = { now, store: s.store }
        expect(swapInWorkout(s.engine, workoutId, setId, DB_BENCH, opts).status).toBe('saved')
        const preview = previewPlanSwap(s.engine.view(), itemIds[swapped] ?? '', DB_BENCH, null)
        if (preview === null) throw new Error('no preview')
        expect(acceptPlanSwap(s.engine, preview).status).toBe('saved')
        expect(groups().map((group) => group.item?.id)).toEqual(itemIds)
        const typed = { load: { value: 30, unit: 'kg' as const }, reps: 8 }
        const logged = completeSet(s.engine, setId, typed, { ...opts, confirmed: true })
        const seconds = swapped === 0 ? 180 : 60
        expect(logged).toMatchObject({ rest: { deadlineMs: Date.parse(now) + seconds * 1000 } })
      }
  })

  it('this-workout swap changes only uncompleted sets and keeps logged ones', () => {
    const s = benchSession()
    const first = view(s.engine, s.workoutId).groups[0]?.sets[0]?.id ?? ''
    expect(completeSet(s.engine, first, 'as_prescribed', { now, confirmed: true }).status).toBe(
      'logged',
    )
    const result = swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    expect(result.status).toBe('saved')
    const after = rows(s)
    expect(after.map((row) => row.exerciseId)).toEqual([BENCH, DB_BENCH, DB_BENCH])
    // Contract v6: swapped sets take the new exercise's load meaning (a dumbbell pair is each).
    expect(after.map((row) => row.loadMeans)).toEqual(['total', 'each', 'each'])
    expect(after[0]?.load).toEqual({ value: 80, unit: 'kg' })
    // S20: no comparable history for the new exercise, so its loads open empty.
    expect(after.slice(1).map((row) => row.load)).toEqual([null, null])
    // The routine is untouched.
    expect(
      s.engine
        .view()
        .list('routine_items')
        .map((item) => item.exerciseId),
    ).toEqual([BENCH])
  })

  it('an open drop under a logged set refuses the swap with its reason and changes nothing', () => {
    const s = benchSession()
    const first = rows(s)[0]?.id ?? ''
    expect(completeSet(s.engine, first, 'as_prescribed', { now, confirmed: true }).status).toBe(
      'logged',
    )
    expect(addDrop(s.engine, first, { newId }, { now }).status).toBe('saved')
    const before = rows(s)
    expect(
      swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), DB_BENCH, {
        now,
        store: s.store,
      }),
    ).toEqual({
      status: 'refused',
      reason: 'half_logged',
    })
    expect(rows(s)).toEqual(before)
  })

  it('the open side of a half-logged pair refuses the swap with its reason', () => {
    const s = onDb()
    const split = perSideExercise(s.engine)
    const other = perSideExercise(s.engine)
    const { routineId } = routine(s.engine, [{ exerciseId: split, sets: 2 }])
    const workoutId = start(s.engine, routineId)
    const pair = s.engine
      .view()
      .list('sets')
      .filter((row) => row.workoutId === workoutId)
      .sort((a, b) => Number(a.position) - Number(b.position))
    const left = String(pair[0]?.id)
    expect(pair[1]?.parentId).toBe(left)
    expect(
      completeSet(
        s.engine,
        left,
        { load: { value: 20, unit: 'kg' }, reps: 8 },
        { now, confirmed: true },
      ).status,
    ).toBe('logged')
    expect(
      swapInWorkout(s.engine, workoutId, firstOf(s, workoutId, split), other, {
        now,
        store: s.store,
      }),
    ).toEqual({
      status: 'refused',
      reason: 'half_logged',
    })
  })

  it('a logged drop under an open set refuses the swap with its reason and changes nothing', () => {
    const s = benchSession(2)
    const first = rows(s)[0]?.id ?? ''
    expect(addDrop(s.engine, first, { newId }, { now }).status).toBe('saved')
    const drop = String(rows(s).find((row) => row.parentId === first)?.id)
    expect(
      completeSet(
        s.engine,
        drop,
        { load: { value: 60, unit: 'kg' }, reps: 8 },
        { now, confirmed: true },
      ).status,
    ).toBe('logged')
    const before = rows(s)
    expect(
      swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), DB_BENCH, {
        now,
        store: s.store,
      }),
    ).toEqual({
      status: 'refused',
      reason: 'half_logged',
    })
    expect(rows(s)).toEqual(before)
  })

  it('a logged right side under an open left side refuses the swap with its reason', () => {
    const s = onDb()
    const split = perSideExercise(s.engine)
    const other = perSideExercise(s.engine)
    const { routineId } = routine(s.engine, [{ exerciseId: split, sets: 2 }])
    const workoutId = start(s.engine, routineId)
    const pair = s.engine
      .view()
      .list('sets')
      .filter((row) => row.workoutId === workoutId)
      .sort((a, b) => Number(a.position) - Number(b.position))
    const right = String(pair[1]?.id)
    expect(pair[1]?.parentId).toBe(pair[0]?.id)
    expect(
      completeSet(
        s.engine,
        right,
        { load: { value: 20, unit: 'kg' }, reps: 8 },
        { now, confirmed: true },
      ).status,
    ).toBe('logged')
    expect(
      swapInWorkout(s.engine, workoutId, firstOf(s, workoutId, split), other, {
        now,
        store: s.store,
      }),
    ).toEqual({
      status: 'refused',
      reason: 'half_logged',
    })
  })

  it('an open drop under an open set swaps along with it', () => {
    const s = benchSession(2)
    const first = rows(s)[0]?.id ?? ''
    expect(addDrop(s.engine, first, { newId }, { now }).status).toBe('saved')
    expect(
      swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), DB_BENCH, {
        now,
        store: s.store,
      }).status,
    ).toBe('saved')
    expect(rows(s).map((row) => row.exerciseId)).toEqual([DB_BENCH, DB_BENCH, DB_BENCH])
  })

  it('swapping an exercise for itself is refused and leaves its planned loads alone', () => {
    const s = benchSession()
    const before = rows(s)
    expect(
      swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), BENCH, {
        now,
        store: s.store,
      }),
    ).toEqual({
      status: 'refused',
      reason: 'same_exercise',
    })
    expect(rows(s)).toEqual(before)
  })

  it('a swapped exercise opens with an empty load and a hint from the old one', () => {
    const s = benchSession()
    swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    const setId = String(rows(s)[0]?.id)
    expect(loadHint(s.engine.view(), setId, s.store, 'kg')).toBe(
      'Last on Barbell Bench Press - Medium Grip: 80 kg total',
    )
    // The hint survives a relaunch (device-local swap record) and the guard is the empty load.
    const again = relaunch(s)
    expect(loadHint(again.engine.view(), setId, again.store, 'kg')).toBe(
      'Last on Barbell Bench Press - Medium Grip: 80 kg total',
    )
    expect(completeSet(again.engine, setId, 'as_prescribed', { now, confirmed: true }).status).toBe(
      'blocked',
    )
  })

  it('a swap with comparable history pre-fills that load and shows no hint', () => {
    const s = benchSession()
    history(s.engine, null, [{ exerciseId: DB_BENCH, kg: 30, reps: 8 }], '2026-12-02')
    swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    const swapped = rows(s)
    expect(swapped.map((row) => row.load)).toEqual([
      { value: 30, unit: 'kg' },
      { value: 30, unit: 'kg' },
      { value: 30, unit: 'kg' },
    ])
    expect(loadHint(s.engine.view(), String(swapped[0]?.id), s.store, 'kg')).toBeNull()
  })

  it('undo of a swap restores every touched set', () => {
    const s = benchSession()
    const before = rows(s)
    const result = swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    if (result.status !== 'saved') throw new Error(result.status)
    expect(undo(s.engine, result.undo, { newId }, { now }).status).toBe('saved')
    expect(rows(s)).toEqual(before)
  })

  it('plan preview cancel leaves the routine unchanged and the workout swap in place', () => {
    const s = benchSession()
    const itemBefore = s.engine.view().read('routine_items', s.itemIds[0] ?? '')
    swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    const preview = previewPlanSwap(s.engine.view(), s.itemIds[0] ?? '', DB_BENCH, null)
    expect(preview?.item).toMatchObject({
      exerciseId: DB_BENCH,
      targetSets: 3,
      reps: { min: 5, max: 5 },
      restSeconds: 120,
      progression: { kind: 'none' },
    })
    expect(preview?.startLoad).toBeNull()
    // Cancel: nothing is written.
    expect(s.engine.view().read('routine_items', s.itemIds[0] ?? '')).toEqual(itemBefore)
    expect(rows(s).every((row) => row.exerciseId === DB_BENCH)).toBe(true)
  })

  it('plan accept updates only the chosen item', () => {
    const s = onDb()
    const { routineId, itemIds } = routine(
      s.engine,
      [{ exerciseId: BENCH }, { exerciseId: BENCH }],
      'Push',
    )
    history(s.engine, null, [{ exerciseId: DB_BENCH, kg: 30, reps: 8 }], '2026-12-02')
    const preview = previewPlanSwap(s.engine.view(), itemIds[1] ?? '', DB_BENCH, null)
    expect(preview?.startLoad).toEqual({ value: 30, unit: 'kg' })
    if (preview === null) throw new Error('no preview')
    expect(acceptPlanSwap(s.engine, preview).status).toBe('saved')
    const items = s.engine
      .view()
      .list('routine_items')
      .filter((item) => item.routineId === routineId)
      .sort((a, b) => Number(a.position) - Number(b.position))
    expect(items.map((item) => item.exerciseId)).toEqual([BENCH, DB_BENCH])
  })
})

describe('stations in a workout (§7)', () => {
  it('station is locked after the first logged set', () => {
    const s = benchSession()
    const stationId = newId()
    s.engine.mutate('createStation', {
      id: stationId,
      name: 'Flat bench #2',
      maker: null,
      model: null,
      equipment: 'barbell',
      exerciseIds: [BENCH],
      loadConvention: 'total',
    })
    const [first] = view(s.engine, s.workoutId).groups[0]?.sets ?? []
    if (first === undefined) throw new Error('no set')
    // Before any set is logged the station can change.
    expect(setStation(s.engine, s.workoutId, first.id, stationId, { now }).status).toBe('saved')
    expect(rows(s).map((row) => row.stationId)).toEqual([stationId, stationId, stationId])
    completeSet(s.engine, first.id, 'as_prescribed', { now, confirmed: true })
    expect(setStation(s.engine, s.workoutId, first.id, null, { now }).status).toBe('locked')
    expect(rows(s).map((row) => row.stationId)).toEqual([stationId, stationId, stationId])
    // A load edit never moves the station either; changing it needs a swap.
    editSet(s.engine, first.id, { reps: 4 }, { now })
    expect(rows(s)[0]?.stationId).toBe(stationId)
  })
})

describe("a station's load convention drives the set (step 3a)", () => {
  function station(
    engine: Session['engine'],
    exerciseIds: string[],
    loadConvention: 'total' | 'perHand' | 'perSide' | 'machineSetting',
  ): string {
    const id = newId()
    engine.mutate('createStation', {
      id,
      name: `Station ${loadConvention}`,
      maker: null,
      model: null,
      equipment: 'machine',
      exerciseIds,
      loadConvention,
    })
    return id
  }
  const meansOf = (engine: Session['engine'], workoutId: string) =>
    engine
      .view()
      .list('sets')
      .filter((row) => row.workoutId === workoutId)
      .sort((a, b) => Number(a.position) - Number(b.position))
      .map((row) => `${row.exerciseId === BENCH ? 'bench' : row.exerciseId}:${row.loadMeans}`)

  it('a per-side station on a total exercise logs each', () => {
    const s = onDb()
    const perSide = station(s.engine, [BENCH], 'perSide')
    const { routineId } = routine(s.engine, [{ exerciseId: BENCH, sets: 2, stationId: perSide }])
    const workoutId = start(s.engine, routineId)
    expect(meansOf(s.engine, workoutId)).toEqual(['bench:each', 'bench:each'])
    // Logging a set keeps the meaning it was planned under.
    const [first] = view(s.engine, workoutId).groups[0]?.sets ?? []
    if (first === undefined) throw new Error('no set')
    const entry = { load: { value: 70, unit: 'kg' as const }, reps: 5 }
    expect(completeSet(s.engine, first.id, entry, { now, confirmed: true }).status).toBe('logged')
    expect(meansOf(s.engine, workoutId)).toEqual(['bench:each', 'bench:each'])
  })

  it('a total station on an each exercise logs total', () => {
    const s = onDb()
    const total = station(s.engine, [DB_BENCH], 'total')
    const { routineId } = routine(s.engine, [{ exerciseId: DB_BENCH, sets: 1, stationId: total }])
    const workoutId = start(s.engine, routineId)
    expect(meansOf(s.engine, workoutId)).toEqual([`${DB_BENCH}:total`])
  })

  it('changing the station mid-block updates only unlogged sets', () => {
    const s = onDb()
    const perSide = station(s.engine, [BENCH, CURL], 'perSide')
    const { routineId } = routine(s.engine, [
      { exerciseId: BENCH, sets: 2 },
      { exerciseId: CURL, sets: 2 },
    ])
    const workoutId = start(s.engine, routineId)
    const groups = view(s.engine, workoutId).groups
    const bench = groups[0]?.sets[0]
    const curl = groups[1]?.sets[0]
    if (bench === undefined || curl === undefined) throw new Error('no set')
    const entry = { load: { value: 80, unit: 'kg' as const }, reps: 5 }
    expect(completeSet(s.engine, bench.id, entry, { now, confirmed: true }).status).toBe('logged')
    // The bench block has a logged set: its station, and so its load meaning, is fixed.
    expect(setStation(s.engine, workoutId, bench.id, perSide, { now }).status).toBe('locked')
    const moved = setStation(s.engine, workoutId, curl.id, perSide, { now })
    expect(moved.status).toBe('saved')
    expect(meansOf(s.engine, workoutId)).toEqual([
      'bench:total',
      'bench:total',
      `${CURL}:each`,
      `${CURL}:each`,
    ])
    // Leaving the station puts the exercise's own meaning back; undo restores the station's.
    const left = setStation(s.engine, workoutId, curl.id, null, { now })
    if (left.status !== 'saved') throw new Error('station')
    expect(meansOf(s.engine, workoutId).slice(2)).toEqual([`${CURL}:total`, `${CURL}:total`])
    expect(undo(s.engine, left.undo, { newId }, { now }).status).toBe('saved')
    expect(meansOf(s.engine, workoutId).slice(2)).toEqual([`${CURL}:each`, `${CURL}:each`])
  })

  it('a swap to a station takes its convention and leaves the logged set alone', () => {
    const s = benchSession()
    const perSide = station(s.engine, [CURL], 'perSide')
    const [first] = view(s.engine, s.workoutId).groups[0]?.sets ?? []
    if (first === undefined) throw new Error('no set')
    completeSet(s.engine, first.id, 'as_prescribed', { now, confirmed: true })
    const result = swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), CURL, {
      now,
      stationId: perSide,
    })
    expect(result.status).toBe('saved')
    expect(rows(s).map((row) => row.loadMeans)).toEqual(['total', 'each', 'each'])
  })
})

describe('a this-workout swap keeps the prescription (rest, note, RIR)', () => {
  function prescribed() {
    const s = onDb()
    const { routineId, itemIds } = routine(
      s.engine,
      [{ exerciseId: BENCH, sets: 3, restSeconds: 150, targetRir: 2, note: 'Pause on chest' }],
      'Push',
    )
    const workoutId = start(s.engine, routineId)
    return { ...s, routineId, itemIds, workoutId }
  }

  it('the swapped block keeps the item note and target RIR, logged part or not', () => {
    const s = prescribed()
    const first = view(s.engine, s.workoutId).groups[0]?.sets[0]?.id ?? ''
    s.engine.mutate('updateSet', { id: first, patch: { load: { value: 80, unit: 'kg' } } })
    expect(completeSet(s.engine, first, 'as_prescribed', { now, confirmed: true }).status).toBe(
      'logged',
    )
    swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    const groups = view(s.engine, s.workoutId, s.store).groups
    expect(groups.map((g) => g.exerciseId)).toEqual([BENCH, DB_BENCH])
    expect(groups.map((g) => g.item?.id)).toEqual([s.itemIds[0], s.itemIds[0]])
    expect(groups[1]?.item).toMatchObject({ note: 'Pause on chest', targetRir: 2 })
    // The item is in use, so it is not offered back as missing.
    expect(missingItems(s.engine.view(), s.workoutId, s.store)).toEqual([])
  })

  it('logging a swapped set starts the item rest', () => {
    const s = prescribed()
    swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    const swapped = view(s.engine, s.workoutId, s.store).groups[0]
    expect(swapped?.item?.id).toBe(s.itemIds[0])
    const id = swapped?.sets[0]?.id ?? ''
    s.engine.mutate('updateSet', { id, patch: { load: { value: 30, unit: 'kg' } } })
    const result = completeSet(s.engine, id, 'as_prescribed', {
      now,
      store: s.store,
      confirmed: true,
    })
    expect(result).toMatchObject({
      status: 'logged',
      rest: { deadlineMs: Date.parse(now) + 150_000 },
    })
  })

  it('accepting "Also update plan" still maps the block to the updated item', () => {
    const s = prescribed()
    swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    const preview = previewPlanSwap(s.engine.view(), s.itemIds[0] ?? '', DB_BENCH, null)
    if (preview === null) throw new Error('no preview')
    expect(acceptPlanSwap(s.engine, preview).status).toBe('saved')
    const [group] = view(s.engine, s.workoutId, s.store).groups
    expect(group?.item).toMatchObject({
      id: s.itemIds[0],
      exerciseId: DB_BENCH,
      restSeconds: 150,
      targetRir: 2,
      note: 'Pause on chest',
    })
  })

  it('without the swap record (another device) the block has no item, as before', () => {
    const s = prescribed()
    swapInWorkout(s.engine, s.workoutId, firstOf(s, s.workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    expect(view(s.engine, s.workoutId).groups[0]?.item).toBeNull()
  })

  const planned = {
    sets: 2,
    intensifier: { kind: 'drop' as const, count: 1, percent: 50 },
    progression: {
      kind: 'linear' as const,
      step: { value: 7, unit: 'kg' as const },
      deload: null,
    },
  }
  const kg = (value: number) => ({ value, unit: 'kg' as const })

  /** A session on one item of `exerciseId`; with `swapTo`, swapped this workout only. */
  function plannedSession(exerciseId: string, swapTo?: string) {
    const s = onDb()
    const { routineId } = routine(s.engine, [{ exerciseId, ...planned }])
    const workoutId = start(s.engine, routineId)
    if (swapTo !== undefined)
      expect(
        swapInWorkout(s.engine, workoutId, firstOf(s, workoutId, exerciseId), swapTo, {
          now,
          store: s.store,
        }),
      ).toEqual(expect.objectContaining({ status: 'saved' }))
    const first = view(s.engine, workoutId, s.store).groups[0]
    const edited = editSet(
      s.engine,
      first?.sets[0]?.id ?? '',
      { load: kg(100) },
      {
        now,
        store: s.store,
      },
    )
    expect(edited.status).toBe('saved')
    return { ...s, workoutId, key: first?.key ?? '', setId: first?.sets[0]?.id ?? '' }
  }

  it('a drop under a swapped set uses the item percent and progression step', () => {
    const swapped = plannedSession(BENCH, DB_BENCH)
    const direct = plannedSession(DB_BENCH)
    const dropLoads = (s: ReturnType<typeof plannedSession>) => {
      // The planned drop follows the main set's new load; "+ Drop" plans one more below it.
      expect(addDrop(s.engine, s.setId, { newId }, { now, store: s.store }).status).toBe('saved')
      return view(s.engine, s.workoutId, s.store)
        .groups[0]?.sets.filter((x) => x.kind === 'drop' && x.parentId === s.setId)
        .map((x) => x.load)
    }
    // 100 kg less 50 %, floored to the item's 7 kg step: 49, then 21.
    expect(dropLoads(direct)).toEqual([kg(49), kg(21)])
    expect(dropLoads(swapped)).toEqual([kg(49), kg(21)])
  })

  it('a swapped block offers warm-ups on the item progression step', () => {
    const swapped = plannedSession(BENCH, SQUAT)
    const direct = plannedSession(SQUAT)
    const ramp = warmupPrompt(direct.engine.view(), direct.workoutId, direct.key, [])
    expect(ramp).not.toBeNull()
    expect(
      warmupPrompt(swapped.engine.view(), swapped.workoutId, swapped.key, [], swapped.store),
    ).toEqual(ramp)
    // Without the swap record the register step is used, so the ramp differs.
    expect(warmupPrompt(swapped.engine.view(), swapped.workoutId, swapped.key, [])).not.toEqual(
      ramp,
    )
  })
})

describe('the swap record follows the swapped rows (PR #16 review)', () => {
  const items = (s: { engine: Session['engine']; store: Session['store'] }, workoutId: string) =>
    view(s.engine, workoutId, s.store).groups.map((g) => [g.exerciseId, g.item?.exerciseId ?? null])

  it('a block that was never swapped keeps its own item', () => {
    const s = onDb()
    const { routineId } = routine(s.engine, [
      { exerciseId: BENCH },
      { exerciseId: CURL },
      { exerciseId: DB_BENCH },
    ])
    const workoutId = start(s.engine, routineId)
    swapInWorkout(s.engine, workoutId, firstOf(s, workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    expect(items(s, workoutId)).toEqual([
      [DB_BENCH, BENCH],
      [CURL, CURL],
      [DB_BENCH, DB_BENCH],
    ])
    expect(missingItems(s.engine.view(), workoutId, s.store)).toEqual([])
  })

  it('undoing a swap forgets it, so the exercise added later has no item', () => {
    const s = onDb()
    const { routineId } = routine(s.engine, [{ exerciseId: BENCH }])
    const workoutId = start(s.engine, routineId)
    const ids = view(s.engine, workoutId).groups[0]?.sets.map((set) => set.id) ?? []
    const swapped = swapInWorkout(s.engine, workoutId, firstOf(s, workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    if (swapped.status !== 'saved') throw new Error(swapped.status)
    expect(undo(s.engine, swapped.undo, { newId }, { now, store: s.store }).status).toBe('saved')
    expect(ids.map((id) => s.store.swappedFrom(id))).toEqual(ids.map(() => null))
    expect(
      addExercise(s.engine, workoutId, DB_BENCH, { newId }, { now, store: s.store }).status,
    ).toBe('saved')
    expect(items(s, workoutId)).toEqual([
      [BENCH, BENCH],
      [DB_BENCH, null],
    ])
  })

  it('undoing a delete of swapped sets keeps them swapped', () => {
    const s = onDb()
    const { routineId, itemIds } = routine(s.engine, [{ exerciseId: BENCH }, { exerciseId: SQUAT }])
    const workoutId = start(s.engine, routineId)
    swapInWorkout(s.engine, workoutId, firstOf(s, workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    const first = view(s.engine, workoutId, s.store).groups[0]?.sets[0]?.id ?? ''
    const removed = removeExercise(s.engine, workoutId, first, { now, store: s.store })
    if (removed.status !== 'saved') throw new Error(removed.status)
    expect(undo(s.engine, removed.undo, { newId }, { now, store: s.store }).status).toBe('saved')
    const [group] = view(s.engine, workoutId, s.store).groups
    expect(group?.sets[0]?.id).not.toBe(first)
    expect(group?.item?.id).toBe(itemIds[0])
  })

  it('a second swap into the same exercise keeps both sources', () => {
    const s = onDb()
    const { routineId } = routine(s.engine, [
      { exerciseId: BENCH },
      { exerciseId: SQUAT },
      { exerciseId: CURL },
    ])
    const workoutId = start(s.engine, routineId)
    swapInWorkout(s.engine, workoutId, firstOf(s, workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    swapInWorkout(s.engine, workoutId, firstOf(s, workoutId, CURL), DB_BENCH, {
      now,
      store: s.store,
    })
    expect(items(s, workoutId)).toEqual([
      [DB_BENCH, BENCH],
      [SQUAT, SQUAT],
      [DB_BENCH, CURL],
    ])
  })

  it('undoing a swap does not move typed values onto the old exercise', () => {
    const s = onDb()
    const { routineId } = routine(s.engine, [{ exerciseId: BENCH }])
    const workoutId = start(s.engine, routineId)
    const swapped = swapInWorkout(s.engine, workoutId, firstOf(s, workoutId, BENCH), DB_BENCH, {
      now,
      store: s.store,
    })
    if (swapped.status !== 'saved') throw new Error(swapped.status)
    const setId = view(s.engine, workoutId, s.store).groups[0]?.sets[0]?.id ?? ''
    const editor = { setId, load: { value: 30, unit: 'kg' as const }, reps: 10 }
    expect(undo(s.engine, swapped.undo, { newId }, { now, store: s.store, editor }).status).toBe(
      'saved',
    )
    expect(s.store.draft(setId)).toBeNull()
  })
})
