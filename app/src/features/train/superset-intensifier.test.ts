// S12 supersets, S13 drop-sets and S14 rest-pause in the Train session model.
import { describe, expect, it } from 'vitest'
import {
  addBurst,
  addDrop,
  addWarmups,
  completeSet,
  deleteSet,
  editSet,
  leaveSuperset,
  moveExercise,
  removeExercise,
  supersetWithNext,
  undo,
  type WriteOpts,
  warmupPrompt,
} from './session-model.ts'
import {
  at,
  BENCH,
  CURL,
  history,
  type ItemSpec,
  newId,
  onDb,
  perSideExercise,
  routine,
  type Session,
  SQUAT,
  start,
  view,
} from './train-fixtures.ts'

const kg = (value: number) => ({ value, unit: 'kg' as const })

function session(items: ItemSpec[]): Session & { workoutId: string } {
  const s = onDb()
  const { routineId } = routine(s.engine, items)
  return { ...s, workoutId: start(s.engine, routineId) }
}

const opts = (s: Session, time = '18:35:00'): WriteOpts & { confirmed: boolean } => ({
  now: at(time),
  store: s.store,
  confirmed: true,
})

/** Every set of the session as [exercise, kind, number, sub, load, reps, done]. */
const rowsOf = (s: Session & { workoutId: string }) =>
  view(s.engine, s.workoutId).groups.flatMap((g) =>
    g.sets.map((set) => [
      g.exerciseId,
      set.kind,
      set.number,
      set.sub,
      set.load?.value ?? null,
      set.reps,
      set.done,
    ]),
  )

const idsOf = (s: Session & { workoutId: string }, exerciseId: string) =>
  view(s.engine, s.workoutId)
    .groups.filter((g) => g.exerciseId === exerciseId)
    .flatMap((g) => g.sets.map((set) => set.id))

const fill = (s: Session & { workoutId: string }, value: number) => {
  for (const g of view(s.engine, s.workoutId).groups)
    for (const set of g.sets)
      s.engine.mutate('updateSet', { id: set.id, patch: { load: kg(value) } })
}

describe('supersets (S12)', () => {
  const pair = () =>
    session([
      { exerciseId: SQUAT, sets: 2, group: 'g', restSeconds: 60 },
      { exerciseId: BENCH, sets: 2, group: 'g', restSeconds: 120 },
      { exerciseId: CURL, sets: 1 },
    ])

  it('completing A1 moves the cursor to B1 with no rest', () => {
    const s = pair()
    fill(s, 60)
    const [a1, a2] = idsOf(s, SQUAT) as [string, string]
    const [b1] = idsOf(s, BENCH) as [string]
    expect(view(s.engine, s.workoutId).currentSetId).toBe(a1)
    const first = completeSet(s.engine, a1, 'as_prescribed', opts(s))
    expect(first).toMatchObject({ status: 'logged', rest: null })
    expect(view(s.engine, s.workoutId).currentSetId).toBe(b1)
    // B1 closes the round: rest starts, at the longer member rest.
    const second = completeSet(s.engine, b1, 'as_prescribed', opts(s))
    if (second.status !== 'logged' || second.rest === null) throw new Error('no rest')
    expect(second.rest.deadlineMs).toBe(Date.parse(at('18:35:00')) + 120_000)
    expect(view(s.engine, s.workoutId).currentSetId).toBe(a2)
  })

  it('the view names the superset each member belongs to', () => {
    const s = pair()
    expect(view(s.engine, s.workoutId).groups.map((g) => g.superset)).toEqual(['g', 'g', null])
  })

  it('undoing a remove restores the group link', () => {
    const s = pair()
    const [a1] = idsOf(s, SQUAT) as [string]
    const removed = removeExercise(s.engine, s.workoutId, a1, opts(s))
    if (removed.status !== 'saved') throw new Error(removed.status)
    // A pair minus one member dissolves: Bench stands alone.
    expect(view(s.engine, s.workoutId).groups.map((g) => [g.exerciseId, g.superset])).toEqual([
      [BENCH, null],
      [CURL, null],
    ])
    expect(undo(s.engine, removed.undo, { newId }, opts(s)).status).toBe('saved')
    expect(view(s.engine, s.workoutId).groups.map((g) => [g.exerciseId, g.superset])).toEqual([
      [SQUAT, 'g'],
      [BENCH, 'g'],
      [CURL, null],
    ])
  })

  it('superset with next links two exercises in session, and undo unlinks them', () => {
    const s = session([
      { exerciseId: SQUAT, sets: 2 },
      { exerciseId: BENCH, sets: 2 },
    ])
    const [a1] = idsOf(s, SQUAT) as [string]
    const linked = supersetWithNext(s.engine, s.workoutId, a1, { newId }, opts(s))
    if (linked.status !== 'saved') throw new Error(linked.status)
    const groups = view(s.engine, s.workoutId).groups
    expect(groups[0]?.superset).not.toBeNull()
    expect(groups[1]?.superset).toBe(groups[0]?.superset)
    expect(view(s.engine, s.workoutId).groups.at(-1)?.exerciseId).toBe(BENCH)
    // The last exercise has no next to link with.
    const [b1] = idsOf(s, BENCH) as [string]
    expect(supersetWithNext(s.engine, s.workoutId, b1, { newId }, opts(s)).status).toBe('refused')
    undo(s.engine, linked.undo, { newId }, opts(s))
    expect(view(s.engine, s.workoutId).groups.map((g) => g.superset)).toEqual([null, null])
  })

  it('leaving a group of three keeps the other two together and moves the leaver after them', () => {
    const s = session([
      { exerciseId: SQUAT, sets: 1, group: 'g' },
      { exerciseId: BENCH, sets: 1, group: 'g' },
      { exerciseId: CURL, sets: 1, group: 'g' },
    ])
    const [b1] = idsOf(s, BENCH) as [string]
    expect(leaveSuperset(s.engine, s.workoutId, b1, opts(s)).status).toBe('saved')
    expect(view(s.engine, s.workoutId).groups.map((g) => [g.exerciseId, g.superset])).toEqual([
      [SQUAT, 'g'],
      [CURL, 'g'],
      [BENCH, null],
    ])
  })

  it('a member can move within its group, and moving it plainly moves the whole group', () => {
    const s = session([
      { exerciseId: CURL, sets: 1 },
      { exerciseId: SQUAT, sets: 1, group: 'g' },
      { exerciseId: BENCH, sets: 1, group: 'g' },
    ])
    const order = () => view(s.engine, s.workoutId).groups.map((g) => g.exerciseId)
    const [b1] = idsOf(s, BENCH) as [string]
    expect(moveExercise(s.engine, s.workoutId, b1, 'up', opts(s), true).status).toBe('moved')
    expect(order()).toEqual([CURL, BENCH, SQUAT])
    // At the edge of its group there is nowhere to go within it.
    expect(moveExercise(s.engine, s.workoutId, b1, 'up', opts(s), true).status).toBe('refused')
    expect(moveExercise(s.engine, s.workoutId, b1, 'up', opts(s)).status).toBe('moved')
    expect(order()).toEqual([BENCH, SQUAT, CURL])
    const [c1] = idsOf(s, CURL) as [string]
    expect(moveExercise(s.engine, s.workoutId, c1, 'up', opts(s), true).status).toBe('refused')
  })

  it('warm-ups added to a block keep its station', () => {
    const s = pair()
    fill(s, 100)
    const station = newId()
    s.engine.mutate('createStation', {
      id: station,
      name: 'Bench 1',
      maker: null,
      model: null,
      equipment: 'barbell',
      exerciseIds: [BENCH],
      loadConvention: 'total',
    })
    for (const r of s.engine.view().list('sets'))
      if (r.exerciseId === BENCH)
        s.engine.mutate('updateSet', { id: String(r.id), patch: { stationId: station } })
    const benchKey = view(s.engine, s.workoutId).groups[1]?.key as string
    expect(addWarmups(s.engine, s.workoutId, benchKey, { newId }, opts(s)).status).toBe('saved')
    const warmups = s.engine
      .view()
      .list('sets')
      .filter((r) => r.kind === 'warmup')
    expect(warmups.length).toBeGreaterThan(0)
    expect(warmups.every((r) => r.exerciseId === BENCH && r.stationId === station)).toBe(true)
  })

  it('warm-ups are offered on a superset member and keep the superset together', () => {
    const s = pair()
    fill(s, 100)
    const benchKey = view(s.engine, s.workoutId).groups[1]?.key as string
    expect(warmupPrompt(s.engine.view(), s.workoutId, benchKey)).not.toBeNull()
    expect(addWarmups(s.engine, s.workoutId, benchKey, { newId }, opts(s)).status).toBe('saved')
    const groups = view(s.engine, s.workoutId).groups
    expect(groups.map((g) => [g.exerciseId, g.superset])).toEqual([
      [SQUAT, 'g'],
      [BENCH, 'g'],
      [CURL, null],
    ])
    // The ramp comes first; the rounds still alternate after it.
    const [a1, a2] = idsOf(s, SQUAT) as [string, string]
    const [w1, w2, b1] = idsOf(s, BENCH) as [string, string, string]
    const order: string[] = []
    for (let i = 0; i < 5; i++) {
      const id = view(s.engine, s.workoutId).currentSetId as string
      order.push(id)
      completeSet(s.engine, id, 'as_prescribed', opts(s))
    }
    expect(order).toEqual([w1, w2, a1, b1, a2])
  })
})

describe('drop-sets (S13)', () => {
  it('planned drops are filled in under each set, percent lighter', () => {
    const s = session([
      {
        exerciseId: CURL,
        sets: 2,
        reps: { min: 10, max: 10 },
        intensifier: { kind: 'drop', count: 2, percent: 20 },
      },
    ])
    // No history: the drops wait for the main set's load, then are planned from it.
    const [main] = idsOf(s, CURL) as [string]
    completeSet(s.engine, main, { load: kg(40), reps: 10 }, opts(s))
    expect(rowsOf(s)).toEqual([
      [CURL, 'working', 1, null, 40, 10, true],
      [CURL, 'drop', 1, 1, 30, 10, false],
      [CURL, 'drop', 1, 2, 22.5, 10, false],
      [CURL, 'working', 2, null, 40, 10, false],
      [CURL, 'drop', 2, 1, 30, 10, false],
      [CURL, 'drop', 2, 2, 22.5, 10, false],
    ])
  })

  it('+ Drop on a straight set adds a drop row seeded from the last weight', () => {
    const s = session([{ exerciseId: CURL, sets: 2, reps: { min: 8, max: 8 } }])
    fill(s, 40)
    const [first] = idsOf(s, CURL) as [string]
    const once = addDrop(s.engine, first, { newId }, opts(s))
    expect(once.status).toBe('saved')
    expect(addDrop(s.engine, first, { newId }, opts(s)).status).toBe('saved')
    expect(rowsOf(s)).toEqual([
      [CURL, 'working', 1, null, 40, 8, false],
      [CURL, 'drop', 1, 1, 30, 8, false],
      [CURL, 'drop', 1, 2, 22.5, 8, false],
      [CURL, 'working', 2, null, 40, 8, false],
    ])
    // The main set's rest waits for its drops; the last drop starts it.
    const [main, d1, d2] = idsOf(s, CURL) as [string, string, string]
    expect(completeSet(s.engine, main, 'as_prescribed', opts(s))).toMatchObject({ rest: null })
    expect(completeSet(s.engine, d1, 'as_prescribed', opts(s))).toMatchObject({ rest: null })
    const last = completeSet(s.engine, d2, 'as_prescribed', opts(s))
    expect(last.status === 'logged' && last.rest !== null).toBe(true)
  })

  it('removing the parent removes its drops, and removing the last drop leaves a straight set', () => {
    const s = session([{ exerciseId: CURL, sets: 2 }])
    fill(s, 40)
    const [first, second] = idsOf(s, CURL) as [string, string]
    addDrop(s.engine, first, { newId }, opts(s))
    addDrop(s.engine, second, { newId }, opts(s))
    const [, , , drop2] = idsOf(s, CURL) as [string, string, string, string]
    expect(deleteSet(s.engine, first, opts(s)).status).toBe('saved')
    expect(rowsOf(s).map((r) => r[1])).toEqual(['working', 'drop'])
    expect(deleteSet(s.engine, drop2, opts(s)).status).toBe('saved')
    expect(rowsOf(s).map((r) => r[1])).toEqual(['working'])
  })

  it('a per-side set takes no drop', () => {
    const s = onDb()
    const lunge = perSideExercise(s.engine)
    const { routineId } = routine(s.engine, [{ exerciseId: lunge, sets: 1 }])
    const workoutId = start(s.engine, routineId)
    const left = view(s.engine, workoutId).groups[0]?.sets[0]?.id as string
    expect(addDrop(s.engine, left, { newId }, opts(s)).status).toBe('refused')
    expect(addBurst(s.engine, left, { newId }, opts(s)).status).toBe('refused')
  })
})

describe('rest-pause (S14)', () => {
  it('a planned rest-pause opens as one activation set and its bursts', () => {
    const s = session([
      {
        exerciseId: CURL,
        sets: 3,
        intensifier: { kind: 'restPause', totalReps: 12, restSeconds: 15 },
      },
    ])
    const [activation] = idsOf(s, CURL) as [string]
    completeSet(s.engine, activation, { load: kg(30), reps: 6 }, opts(s))
    expect(rowsOf(s)).toEqual([
      [CURL, 'working', 1, null, 30, 6, true],
      [CURL, 'burst', 1, 1, 30, 3, false],
      [CURL, 'burst', 1, 2, 30, 2, false],
      [CURL, 'burst', 1, 3, 30, 1, false],
    ])
  })

  it('+ Burst appends a burst row under the activation set', () => {
    const s = session([{ exerciseId: CURL, sets: 1, reps: { min: 8, max: 8 } }])
    fill(s, 30)
    const [activation] = idsOf(s, CURL) as [string]
    expect(addBurst(s.engine, activation, { newId }, opts(s)).status).toBe('saved')
    expect(addBurst(s.engine, activation, { newId }, opts(s)).status).toBe('saved')
    expect(rowsOf(s)).toEqual([
      [CURL, 'working', 1, null, 30, 8, false],
      [CURL, 'burst', 1, 1, 30, 4, false],
      [CURL, 'burst', 1, 2, 30, 2, false],
    ])
    // Bursts are self-timed: no countdown until the last one closes the round.
    const [main, b1, b2] = idsOf(s, CURL) as [string, string, string]
    expect(completeSet(s.engine, main, 'as_prescribed', opts(s))).toMatchObject({ rest: null })
    expect(completeSet(s.engine, b1, 'as_prescribed', opts(s))).toMatchObject({ rest: null })
    const last = completeSet(s.engine, b2, 'as_prescribed', opts(s))
    expect(last.status === 'logged' && last.rest !== null).toBe(true)
  })
})

describe('children follow a changed main load (S13, S14, S16)', () => {
  const withHistory = (spec: ItemSpec, kgDone: number) => {
    const s = onDb()
    const { routineId } = routine(s.engine, [{ ...spec, progression: { kind: 'none' } }])
    history(s.engine, routineId, [{ exerciseId: CURL, kg: kgDone, reps: 6 }])
    return { ...s, workoutId: start(s.engine, routineId) }
  }

  it('bursts planned at the activation load move with it when the activation is logged heavier', () => {
    const s = withHistory(
      {
        exerciseId: CURL,
        sets: 1,
        intensifier: { kind: 'restPause', totalReps: 12, restSeconds: 15 },
      },
      30,
    )
    expect(rowsOf(s).map((r) => r[4])).toEqual([30, 30, 30, 30])
    const [activation, , b2] = idsOf(s, CURL) as [string, string, string]
    // A burst the user changed by hand is left alone.
    s.engine.mutate('updateSet', { id: b2, patch: { load: kg(25) } })
    completeSet(s.engine, activation, { load: kg(32.5), reps: 6 }, opts(s))
    expect(rowsOf(s).map((r) => r[4])).toEqual([32.5, 32.5, 25, 32.5])
  })

  it('planned drops are re-derived when the main set is logged or edited at another load', () => {
    const s = withHistory(
      { exerciseId: CURL, sets: 1, intensifier: { kind: 'drop', count: 2, percent: 20 } },
      100,
    )
    expect(rowsOf(s).map((r) => r[4])).toEqual([100, 80, 62.5])
    const [main] = idsOf(s, CURL) as [string]
    expect(editSet(s.engine, main, { load: kg(110) }, opts(s)).status).toBe('saved')
    expect(rowsOf(s).map((r) => r[4])).toEqual([110, 87.5, 70])
    completeSet(s.engine, main, { load: kg(100), reps: 6 }, opts(s))
    expect(rowsOf(s).map((r) => r[4])).toEqual([100, 80, 62.5])
  })

  it('a drop the user edited keeps its load, and so does the drop planned from it', () => {
    const s = withHistory(
      { exerciseId: CURL, sets: 1, intensifier: { kind: 'drop', count: 2, percent: 20 } },
      100,
    )
    const [main, d1] = idsOf(s, CURL) as [string, string]
    s.engine.mutate('updateSet', { id: d1, patch: { load: kg(85) } })
    completeSet(s.engine, main, { load: kg(110), reps: 6 }, opts(s))
    expect(rowsOf(s).map((r) => r[4])).toEqual([110, 85, 62.5])
  })
})
