import { describe, expect, it } from 'vitest'
import type { Exercise } from './exercise.ts'
import { uuidv7 } from './ids.ts'
import type { Routine, RoutineItem } from './routine.ts'
import {
  fillForwardPatches,
  insertPositions,
  type PlannedExercise,
  planItem,
  planSession,
  startSessionMutations,
} from './session-plan.ts'
import { trainingMutations } from './training-mutations.ts'
import type { SetLog, Workout } from './workout.ts'

let counter = 0
const newId = () => uuidv7(1_700_000_000_000 + counter++, new Uint8Array(10))

const SQUAT = uuidv7(1_600_000_000_000, new Uint8Array(10))
const squat: Exercise = {
  id: SQUAT,
  name: 'Squat',
  equipment: 'barbell',
  primary: ['quads'],
  secondary: [],
  mechanic: 'compound',
  loadKind: 'external',
  perSide: false,
  instructions: [],
  images: [],
  source: 'custom',
}
const BENCH = uuidv7(1_600_000_000_001, new Uint8Array(10))
const lookup = (id: string) => (id === SQUAT ? squat : undefined)

const mkItem = (over: Partial<RoutineItem> = {}): RoutineItem => ({
  id: newId(),
  exerciseId: SQUAT,
  targetSets: 3,
  reps: { min: 5, max: 5 },
  targetRir: 2,
  restSeconds: null,
  progression: { kind: 'linear', step: { value: 5, unit: 'kg' }, deload: null },
  note: null,
  ...over,
})
const mkRoutine = (items: RoutineItem[]): Routine => ({
  id: newId(),
  name: 'Day A',
  note: null,
  items,
})
const doneSet = (load: number | null, reps: number): SetLog => ({
  id: newId(),
  exerciseId: SQUAT,
  kind: 'working',
  load: load === null ? null : { value: load, unit: 'kg' },
  reps,
  rir: null,
  completedAt: '2026-11-17T10:15:00Z',
})
const finished = (sets: SetLog[]): Workout => ({
  id: newId(),
  routineId: null,
  startedAt: '2026-11-17T10:00:00Z',
  endedAt: '2026-11-17T11:00:00Z',
  name: null,
  note: null,
  sets,
})

describe('planSession', () => {
  it('no history gives load null and targetSets sets', () => {
    const plan = planSession(mkRoutine([mkItem()]), lookup, [])
    expect(plan).toHaveLength(1)
    expect(plan[0]?.recommendation.decision).toBe('no_history')
    const planned = {
      exerciseId: SQUAT,
      kind: 'working',
      load: null,
      reps: 5,
      amrap: false,
      group: null,
      side: null,
      parentIndex: null,
    }
    expect(plan[0]?.sets).toEqual([planned, planned, planned])
  })

  it('linear progression plans the increased load from the last finished session', () => {
    const history = [finished([doneSet(100, 5), doneSet(100, 5), doneSet(100, 5)])]
    const plan = planSession(mkRoutine([mkItem()]), lookup, history)
    expect(plan[0]?.recommendation.decision).toBe('increase_load')
    expect(plan[0]?.sets.map((s) => s.load)).toEqual(Array(3).fill({ value: 105, unit: 'kg' }))
  })

  it('kind none carries the last load forward', () => {
    const history = [finished([doneSet(100, 5), doneSet(100, 5), doneSet(100, 5)])]
    const item = mkItem({ progression: { kind: 'none' } })
    const plan = planSession(mkRoutine([item]), lookup, history)
    expect(plan[0]?.sets.map((s) => s.load)).toEqual(Array(3).fill({ value: 100, unit: 'kg' }))
  })

  it('planSession emits per-set reps and amrap flags from the recommendation', () => {
    const greyskull = mkItem({
      progression: { kind: 'greyskull', step: { value: 5, unit: 'kg' }, deload: null },
    })
    const [grey] = planSession(mkRoutine([greyskull]), lookup, [])
    expect(grey?.sets.map((s) => [s.reps, s.amrap])).toEqual([
      [5, false],
      [5, false],
      [null, true],
    ])
    const triple = mkItem({
      reps: { min: 8, max: 10 },
      progression: { kind: 'triple', step: { value: 5, unit: 'kg' }, deload: null, maxSets: 5 },
    })
    const history = [finished([doneSet(100, 10), doneSet(100, 10), doneSet(100, 10)])]
    const [climb] = planSession(mkRoutine([triple]), lookup, history)
    expect(climb?.sets.map((s) => [s.reps, s.amrap])).toEqual([
      [10, false],
      [10, false],
      [10, false],
      [8, false],
    ])
  })

  it('planned drops follow each working set, percent lighter, with its reps', () => {
    const history = [finished([doneSet(100, 5), doneSet(100, 5)])]
    const item = mkItem({
      targetSets: 2,
      progression: { kind: 'none' },
      intensifier: { kind: 'drop', count: 2, percent: 20 },
    })
    const [planned] = planSession(mkRoutine([item]), lookup, history)
    expect(
      planned?.sets.map((s) => [s.kind, s.load?.value ?? null, s.reps, s.parentIndex]),
    ).toEqual([
      ['working', 100, 5, null],
      ['drop', 80, 5, 0],
      ['drop', 60, 5, 0],
      ['working', 100, 5, null],
      ['drop', 80, 5, 3],
      ['drop', 60, 5, 3],
    ])
  })

  it('rest-pause plans one activation set and bursts from the split total', () => {
    const item = mkItem({
      targetSets: 3,
      progression: { kind: 'none' },
      intensifier: { kind: 'restPause', totalReps: 12, restSeconds: 15 },
    })
    const [planned] = planSession(mkRoutine([item]), lookup, [])
    expect(planned?.sets.map((s) => [s.kind, s.reps, s.parentIndex])).toEqual([
      ['working', 6, null],
      ['burst', 3, 0],
      ['burst', 2, 0],
      ['burst', 1, 0],
    ])
  })

  it('startSessionMutations writes drops as drop rows pointing at their main set', () => {
    const item = mkItem({
      targetSets: 1,
      progression: { kind: 'none' },
      intensifier: { kind: 'drop', count: 1, percent: 20 },
    })
    const routine = mkRoutine([item])
    const writes = startSessionMutations(routine, planSession(routine, lookup, []), {
      workoutId: 'w',
      startedAt: '2026-12-05T10:00:00Z',
      newId,
    })
    const [main, drop] = writes.slice(1).map((w) => w.args)
    expect(main?.kind).toBe('working')
    expect(drop?.kind).toBe('drop')
    expect(drop?.parentId).toBe(main?.id)
  })

  it('a per-side item gets no drops or bursts: one pair per set', () => {
    const perSide = (id: string) => (id === SQUAT ? { ...squat, perSide: true } : undefined)
    const item = mkItem({
      targetSets: 1,
      intensifier: { kind: 'drop', count: 2, percent: 20 },
    })
    const [planned] = planSession(mkRoutine([item]), perSide, [])
    expect(planned?.sets.map((s) => [s.kind, s.side])).toEqual([
      ['working', 'left'],
      ['working', 'right'],
    ])
  })

  it('planSession carries the item group onto sets', () => {
    const plan = planSession(
      mkRoutine([mkItem({ group: 'a' }), mkItem({ group: 'a' }), mkItem()]),
      lookup,
      [],
    )
    expect(plan.map((p) => p.sets.map((s) => s.group))).toEqual([
      ['a', 'a', 'a'],
      ['a', 'a', 'a'],
      [null, null, null],
    ])
  })

  it('planSession emits a left and right row per set for per-side items', () => {
    const lunge: Exercise = { ...squat, id: BENCH, name: 'Lunge', perSide: true }
    const both = (id: string) => (id === BENCH ? lunge : lookup(id))
    const routine = mkRoutine([mkItem({ exerciseId: BENCH, targetSets: 2 })])
    const plan = planSession(routine, both, [])
    expect(plan[0]?.sets.map((s) => [s.side, s.parentIndex, s.reps])).toEqual([
      ['left', null, 5],
      ['right', 0, 5],
      ['left', null, 5],
      ['right', 2, 5],
    ])
    const out = startSessionMutations(routine, plan, {
      workoutId: newId(),
      startedAt: '2026-12-01T09:00:00Z',
      newId,
    })
    const rows = out.slice(1).map((m) => m.args)
    expect(rows.map((r) => r.side)).toEqual(['left', 'right', 'left', 'right'])
    expect(rows[1]?.parentId).toBe(rows[0]?.id)
    expect(rows[3]?.parentId).toBe(rows[2]?.id)
    expect(rows[0]?.parentId).toBeNull()
    // RIR is observed effort only (S9, S10): the item's target RIR is never written on a row.
    expect(rows.map((r) => r.rir)).toEqual([null, null, null, null])
    for (const { name, args } of out) {
      expect(() => trainingMutations.find((m) => m.name === name)?.args.parse(args)).not.toThrow()
    }
  })

  it('skips items whose exercise is unknown', () => {
    const plan = planSession(mkRoutine([mkItem({ exerciseId: BENCH }), mkItem()]), lookup, [])
    expect(plan.map((p) => p.item.exerciseId)).toEqual([SQUAT])
  })
})

describe('planItem', () => {
  it('planItem matches planSession for a single item', () => {
    const history = [finished([doneSet(100, 5), doneSet(100, 5), doneSet(100, 5)])]
    for (const item of [
      mkItem(),
      mkItem({ progression: { kind: 'none' } }),
      mkItem({ reps: { min: 8, max: 10 }, targetSets: 2 }),
    ]) {
      const routine = mkRoutine([item])
      const [fromSession] = planSession(routine, lookup, history)
      expect(planItem(item, squat, history, { routineId: routine.id, offset: 0 })).toEqual(
        fromSession,
      )
    }
  })

  it('a pyramid with no routine context takes the item loads', () => {
    const item = mkItem({
      targetSets: 2,
      progression: { kind: 'none' },
      pyramid: [
        { reps: 8, load: { value: 60, unit: 'kg' }, restSeconds: null },
        { reps: 5, load: { value: 70, unit: 'kg' }, restSeconds: null },
      ],
    })
    expect(planItem(item, squat, []).sets.map((s) => [s.load?.value, s.reps])).toEqual([
      [60, 8],
      [70, 5],
    ])
  })
})

describe('startSessionMutations', () => {
  it('args pass trainingMutations schemas', () => {
    const routine = mkRoutine([mkItem(), mkItem({ targetSets: 2 })])
    const plan: PlannedExercise[] = planSession(routine, lookup, [])
    const out = startSessionMutations(routine, plan, {
      workoutId: newId(),
      startedAt: '2026-12-01T09:00:00Z',
      newId,
    })
    expect(out.map((m) => m.name)).toEqual([
      'startWorkout',
      'logSet',
      'logSet',
      'logSet',
      'logSet',
      'logSet',
    ])
    expect(out[0]?.args).toMatchObject({
      routineId: routine.id,
      name: 'Day A',
      endedAt: null,
      note: null,
    })
    expect(out.slice(1).map((m) => m.args.position)).toEqual([0, 1, 2, 3, 4])
    for (const { name, args } of out) {
      const definition = trainingMutations.find((m) => m.name === name)
      expect(definition).toBeDefined()
      expect(() => definition?.args.parse(args)).not.toThrow()
    }
  })
  it('startSessionMutations stamps the item station on every planned set', () => {
    const stationId = newId()
    const routine = mkRoutine([mkItem({ stationId }), mkItem({ targetSets: 1 })])
    const out = startSessionMutations(routine, planSession(routine, lookup, []), {
      workoutId: newId(),
      startedAt: '2026-12-01T09:00:00Z',
      newId,
    })
    expect(out.slice(1).map((m) => m.args.stationId)).toEqual([
      stationId,
      stationId,
      stationId,
      null,
    ])
  })
})

describe('fillForwardPatches', () => {
  const mk = (
    id: string,
    position: number,
    over: Partial<SetLog> = {},
    exerciseId = SQUAT,
  ): SetLog & { position: number } => ({
    id,
    position,
    exerciseId,
    kind: 'working',
    load: null,
    reps: null,
    rir: null,
    completedAt: null,
    ...over,
  })

  it('fills nulls on later undone sets only and never overwrites a prescribed load', () => {
    const first = mk('a', 0, { load: { value: 60, unit: 'kg' }, reps: 8, completedAt: 'x' })
    const sets = [
      first,
      mk('b', 1),
      mk('c', 2, { load: { value: 70, unit: 'kg' } }),
      mk('d', 3, { reps: 6 }),
      mk('e', 4, { completedAt: 'y' }),
      mk('f', 5, {}, BENCH),
    ]
    expect(fillForwardPatches(sets, first)).toEqual([
      { id: 'b', patch: { load: { value: 60, unit: 'kg' }, reps: 8 } },
      { id: 'c', patch: { reps: 8 } },
      { id: 'd', patch: { load: { value: 60, unit: 'kg' } } },
    ])
  })

  it('returns [] when nothing to patch', () => {
    const first = mk('a', 0, { completedAt: 'x' })
    expect(fillForwardPatches([first, mk('b', 1)], first)).toEqual([])
  })

  it('a completed warm-up never fills working sets, and a working set never fills warm-ups', () => {
    const warm = mk('w', 0, {
      kind: 'warmup',
      load: { value: 40, unit: 'kg' },
      reps: 6,
      completedAt: 'x',
    })
    const work = mk('a', 2, { load: { value: 60, unit: 'kg' }, reps: 8, completedAt: 'x' })
    const sets = [warm, mk('w2', 1, { kind: 'warmup' }), work, mk('b', 3)]
    expect(fillForwardPatches(sets, warm)).toEqual([])
    expect(fillForwardPatches([work, mk('w3', 3, { kind: 'warmup' }), mk('b', 4)], work)).toEqual([
      { id: 'b', patch: { load: { value: 60, unit: 'kg' }, reps: 8 } },
    ])
  })
})

describe('insertPositions', () => {
  const rows = (...pairs: [string, number][]) => pairs.map(([id, position]) => ({ id, position }))

  it('insertPositions keeps positions contiguous and order stable', () => {
    // Gapped and tied positions: order is position, then id.
    const sets = rows(['c', 4], ['a', 0], ['b', 0], ['d', 9])
    const out = insertPositions(sets, 'b', 2)
    expect(out.positions).toEqual([2, 3])
    expect(out.patches).toEqual([
      { id: 'b', position: 1 },
      { id: 'd', position: 5 },
    ])
    const after = new Map(sets.map((s) => [s.id, s.position]))
    for (const p of out.patches) after.set(p.id, p.position)
    const all = [...after.values(), ...out.positions].sort((x, y) => x - y)
    expect(all).toEqual([0, 1, 2, 3, 4, 5])
    expect([...after].sort((x, y) => x[1] - y[1]).map(([id]) => id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('inserts at the start with afterId null and at the end after the last row', () => {
    expect(insertPositions(rows(['a', 0], ['b', 1]), null, 1)).toEqual({
      positions: [0],
      patches: [
        { id: 'a', position: 1 },
        { id: 'b', position: 2 },
      ],
    })
    expect(insertPositions(rows(['a', 0], ['b', 1]), 'b', 1)).toEqual({
      positions: [2],
      patches: [],
    })
    expect(insertPositions([], null, 2)).toEqual({ positions: [0, 1], patches: [] })
  })

  it('throws RangeError for an unknown afterId or a count below 1', () => {
    expect(() => insertPositions(rows(['a', 0]), 'zz', 1)).toThrow(RangeError)
    expect(() => insertPositions(rows(['a', 0]), 'a', 0)).toThrow(RangeError)
  })
})
