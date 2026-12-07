// S15 plate line, S16 carry-forward, S17 per-side sets and S20 load-review guards in the model.
import { describe, expect, it } from 'vitest'
import {
  addSet,
  completeSet,
  editSet,
  finishWorkout,
  plateLineFor,
  sessionView,
  type WriteOpts,
} from './session-model.ts'
import {
  at,
  BENCH,
  CURL,
  type ItemSpec,
  newId,
  onDb,
  perSideExercise,
  relaunch,
  routine,
  type Session,
  SQUAT,
  setIds,
  start,
  view,
  withSettings,
} from './train-fixtures.ts'

const kg = (value: number) => ({ value, unit: 'kg' as const })

function session(items: ItemSpec[], settings?: Parameters<typeof withSettings>[1]) {
  let s: Session = onDb()
  const { routineId } = routine(s.engine, items)
  if (settings) s = withSettings(s, settings)
  return { ...s, workoutId: start(s.engine, routineId) }
}

/** A session on a custom per-side exercise with `sets` pairs and no planned load. */
function sided(sets = 1) {
  const s = onDb()
  const split = perSideExercise(s.engine)
  const { routineId } = routine(s.engine, [{ exerciseId: split, sets }])
  return { ...s, workoutId: start(s.engine, routineId) }
}

const opts = (s: Session, time = '18:35:00'): WriteOpts & { confirmed: boolean } => ({
  now: at(time),
  store: s.store,
  confirmed: true,
})

describe('plate line (S15)', () => {
  it('shows per-side plates for a barbell set, on the settings bar when there is one', () => {
    const s = session([{ exerciseId: BENCH }], { bar: { value: 15, unit: 'kg' } })
    const [a] = setIds(s.engine, s.workoutId) as [string]
    expect(plateLineFor(s.engine.view(), s.workoutId, a, kg(100))).toMatchObject({
      perSide: [25, 15, 2.5],
      barOnly: false,
    })
    expect(plateLineFor(s.engine.view(), s.workoutId, a, kg(10))).toMatchObject({ barOnly: true })
    expect(plateLineFor(s.engine.view(), s.workoutId, a, null)).toBeNull()
  })

  it('uses the settings plate sizes, converted into the load unit', () => {
    const s = session([{ exerciseId: BENCH }], { plates: { unit: 'kg', sizes: [20, 5] } })
    const [a] = setIds(s.engine, s.workoutId) as [string]
    expect(plateLineFor(s.engine.view(), s.workoutId, a, kg(70))).toMatchObject({
      perSide: [20, 5],
      remainder: 0,
    })
    // No 2.5s in this gym: 75 kg loads 70 kg.
    expect(plateLineFor(s.engine.view(), s.workoutId, a, kg(75))).toMatchObject({
      perSide: [20, 5],
      remainder: 5,
    })
    expect(
      plateLineFor(s.engine.view(), s.workoutId, a, { value: 135, unit: 'lb' })?.perSide,
    ).toEqual([44.09])
  })

  it('plate sizes too small to load are dropped, and none left means the default set', () => {
    // 0.004 lb is 0 kg after rounding; 0.0004 kg is below the plate maths' step.
    for (const plates of [
      { unit: 'lb', sizes: [0.004] },
      { unit: 'kg', sizes: [0.0004] },
    ]) {
      const s = session([{ exerciseId: BENCH }], { plates })
      const [a] = setIds(s.engine, s.workoutId) as [string]
      expect(plateLineFor(s.engine.view(), s.workoutId, a, kg(100))?.perSide).toEqual([25, 15])
    }
    const mixed = session([{ exerciseId: BENCH }], { plates: { unit: 'kg', sizes: [20, 0.0004] } })
    const [m] = setIds(mixed.engine, mixed.workoutId) as [string]
    expect(plateLineFor(mixed.engine.view(), mixed.workoutId, m, kg(70))?.perSide).toEqual([20])
  })

  it('a non-barbell set and a finished workout being corrected show no plate line', () => {
    const s = sided()
    const [left] = setIds(s.engine, s.workoutId) as [string]
    expect(plateLineFor(s.engine.view(), s.workoutId, left, kg(20))).toBeNull()
    const b = session([{ exerciseId: BENCH }])
    const [first] = setIds(b.engine, b.workoutId) as [string]
    completeSet(b.engine, first, { load: kg(100), reps: 5 }, opts(b))
    finishWorkout(b.engine, b.workoutId, { now: at('19:00:00'), store: b.store })
    expect(plateLineFor(b.engine.view(), b.workoutId, first, kg(100))).toBeNull()
  })
})

describe('carry-forward (S16)', () => {
  it("changing a set's load carries to later undone sets that still hold the old load", () => {
    const s = session([{ exerciseId: SQUAT, sets: 4 }])
    const [a, b, c, d] = setIds(s.engine, s.workoutId) as [string, string, string, string]
    for (const id of [a, b, c, d]) s.engine.mutate('updateSet', { id, patch: { load: kg(100) } })
    s.engine.mutate('updateSet', { id: c, patch: { load: kg(90) } })
    expect(editSet(s.engine, a, { load: kg(105) }, opts(s)).status).toBe('saved')
    const loads = () =>
      view(s.engine, s.workoutId).groups[0]?.sets.map((set) => set.load?.value ?? null)
    // c was edited on its own, so it keeps 90.
    expect(loads()).toEqual([105, 105, 90, 105])
    completeSet(s.engine, a, { load: kg(110), reps: 5 }, opts(s))
    expect(loads()).toEqual([110, 110, 90, 110])
  })
})

describe('per-side sets (S17)', () => {
  it('completing left leaves right current and survives a new engine', () => {
    const s = sided(2)
    const [left, right] = setIds(s.engine, s.workoutId) as [string, string]
    expect(completeSet(s.engine, left, { load: kg(20), reps: 8 }, opts(s))).toMatchObject({
      status: 'logged',
      rest: null,
    })
    const again = relaunch(s)
    const reopened = sessionView(again.engine.view(), s.workoutId)
    expect(reopened?.currentSetId).toBe(right)
    // Both sides share the load.
    expect(reopened?.groups[0]?.sets[1]).toMatchObject({ load: kg(20), done: false })
  })

  it('reopen picks the first not-done set, or a half-done per-side set', () => {
    const s = sided(2)
    const [left1, , left2, right2] = setIds(s.engine, s.workoutId) as [
      string,
      string,
      string,
      string,
    ]
    expect(view(s.engine, s.workoutId).currentSetId).toBe(left1)
    // Set 2's left side done first: the open side of that pair wins over untouched set 1.
    completeSet(s.engine, left2, { load: kg(20), reps: 8 }, opts(s))
    expect(sessionView(relaunch(s).engine.view(), s.workoutId)?.currentSetId).toBe(right2)
  })

  it('the logged side refuses load input while half-done', () => {
    const s = sided()
    const [left, right] = setIds(s.engine, s.workoutId) as [string, string]
    completeSet(s.engine, left, { load: kg(20), reps: 8 }, opts(s))
    expect(editSet(s.engine, left, { load: kg(25) }, opts(s))).toEqual({ status: 'locked' })
    expect(editSet(s.engine, left, { reps: 9 }, opts(s))).toEqual({ status: 'locked' })
    // The open side shares the load: its reps stay editable, its load does not.
    expect(editSet(s.engine, right, { load: kg(25) }, opts(s))).toEqual({ status: 'locked' })
    expect(editSet(s.engine, right, { reps: 7 }, opts(s)).status).toBe('saved')
    const [l, r] = view(s.engine, s.workoutId).groups[0]?.sets ?? []
    expect(l?.locked).toEqual({ load: true, reps: true })
    expect(r?.locked).toEqual({ load: true, reps: false })
    // Undoing that side (mark not done) unlocks the pair.
    expect(editSet(s.engine, left, { done: false }, opts(s)).status).toBe('saved')
    expect(editSet(s.engine, left, { load: kg(25) }, opts(s)).status).toBe('saved')
  })

  it('the second side logs at the shared load', () => {
    const s = sided()
    const [left, right] = setIds(s.engine, s.workoutId) as [string, string]
    completeSet(s.engine, left, { load: kg(20), reps: 8 }, opts(s))
    completeSet(s.engine, right, { load: kg(30), reps: 7 }, opts(s))
    expect(s.engine.view().read('sets', right)).toMatchObject({ load: kg(20), reps: 7 })
  })

  it('editing one side of a done set leaves the other side as it was', () => {
    const s = sided()
    const [left, right] = setIds(s.engine, s.workoutId) as [string, string]
    completeSet(s.engine, left, { load: kg(20), reps: 8 }, opts(s))
    completeSet(s.engine, right, 'as_prescribed', { ...opts(s), confirmed: true })
    expect(editSet(s.engine, right, { reps: 6 }, opts(s)).status).toBe('saved')
    expect(s.engine.view().read('sets', left)).toMatchObject({ load: kg(20), reps: 8 })
  })

  it('RIR is written on the right row only', () => {
    const s = sided()
    const [left, right] = setIds(s.engine, s.workoutId) as [string, string]
    completeSet(s.engine, left, { load: kg(20), reps: 8, rir: 1 }, opts(s))
    completeSet(s.engine, right, { load: kg(20), reps: 8, rir: 2 }, opts(s))
    expect(s.engine.view().read('sets', left)?.rir).toBeNull()
    expect(s.engine.view().read('sets', right)?.rir).toBe(2)
  })

  it('a copied per-side set starts with both sides undone', () => {
    const s = sided()
    const [left, right] = setIds(s.engine, s.workoutId) as [string, string]
    completeSet(s.engine, left, { load: kg(20), reps: 8 }, opts(s))
    completeSet(s.engine, right, 'as_prescribed', opts(s))
    expect(addSet(s.engine, right, { newId }, opts(s)).status).toBe('saved')
    const sets = view(s.engine, s.workoutId).groups[0]?.sets ?? []
    expect(sets.map((set) => [set.number, set.side, set.load?.value, set.done])).toEqual([
      [1, 'left', 20, true],
      [1, 'right', 20, true],
      [2, 'left', 20, false],
      [2, 'right', 20, false],
    ])
  })
})

describe('load-review guards (S20)', () => {
  it('Complete is blocked while an external-load set has no load', () => {
    const s = session([{ exerciseId: CURL, sets: 1 }])
    const [a] = setIds(s.engine, s.workoutId) as [string]
    expect(completeSet(s.engine, a, 'as_prescribed', opts(s))).toEqual({
      status: 'blocked',
      missing: 'load',
    })
    expect(completeSet(s.engine, a, { load: null, reps: 8 }, opts(s))).toEqual({
      status: 'blocked',
      missing: 'load',
    })
    expect(s.engine.view().read('sets', a)?.completedAt).toBeNull()
  })

  it('each side needs its own load entry before it completes', () => {
    const s = sided()
    const [left, right] = setIds(s.engine, s.workoutId) as [string, string]
    // A load typed on the left side only (not logged) does not let the right side complete.
    s.engine.mutate('updateSet', { id: left, patch: { load: kg(20), reps: 8 } })
    s.engine.mutate('updateSet', { id: right, patch: { reps: 8 } })
    expect(completeSet(s.engine, right, 'as_prescribed', opts(s))).toEqual({
      status: 'blocked',
      missing: 'load',
    })
    expect(completeSet(s.engine, left, 'as_prescribed', opts(s)).status).toBe('logged')
    expect(completeSet(s.engine, right, 'as_prescribed', opts(s)).status).toBe('logged')
  })

  it('an empty-load guard survives a new engine', () => {
    const s = session([{ exerciseId: CURL, sets: 1 }])
    const [a] = setIds(s.engine, s.workoutId) as [string]
    const again = relaunch(s)
    expect(completeSet(again.engine, a, 'as_prescribed', opts(again))).toEqual({
      status: 'blocked',
      missing: 'load',
    })
  })
})
