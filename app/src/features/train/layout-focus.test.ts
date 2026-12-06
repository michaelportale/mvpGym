// S16 device setting (steppers) and S19 Focus and List views over the one session model.
import { describe, expect, it } from 'vitest'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import {
  advanceAfter,
  chooseLayout,
  focusExercise,
  focusStart,
  focusStep,
  sessionLayout,
} from './focus-model.ts'
import { completeSet, primaryAction, sessionView } from './session-model.ts'
import { createSessionStore } from './session-store.ts'
import {
  at,
  BENCH,
  CURL,
  type ItemSpec,
  onDb,
  routine,
  type Session,
  SQUAT,
  start,
  view,
} from './train-fixtures.ts'

const kg = (value: number) => ({ value, unit: 'kg' as const })

function session(items: ItemSpec[]) {
  const s = onDb()
  const { routineId } = routine(s.engine, items)
  const workoutId = start(s.engine, routineId)
  for (const g of view(s.engine, workoutId).groups)
    for (const set of g.sets) s.engine.mutate('updateSet', { id: set.id, patch: { load: kg(60) } })
  return { ...s, workoutId }
}

const log = (s: Session, setId: string) =>
  completeSet(s.engine, setId, 'as_prescribed', {
    now: at('18:35:00'),
    store: s.store,
    confirmed: true,
  })

const ids = (s: Session & { workoutId: string }, exerciseId: string) =>
  view(s.engine, s.workoutId)
    .groups.filter((g) => g.exerciseId === exerciseId)
    .flatMap((g) => g.sets.map((set) => set.id))

describe('device training settings (S16, S19)', () => {
  it('steppers show by default and can be hidden on this phone', () => {
    const store = createSessionStore(nodeSqlDb(':memory:'))
    expect(store.prefs()).toEqual({ showSteppers: true, sessionView: 'list' })
    store.setPrefs({ showSteppers: false })
    expect(store.prefs()).toEqual({ showSteppers: false, sessionView: 'list' })
  })

  it("the session's view choice does not change the saved default", () => {
    const db = nodeSqlDb(':memory:')
    const store = createSessionStore(db)
    store.setPrefs({ sessionView: 'focus' })
    expect(sessionLayout(store, 'w1')).toBe('focus')
    chooseLayout(store, 'w1', 'list')
    expect(sessionLayout(store, 'w1')).toBe('list')
    expect(store.prefs().sessionView).toBe('focus')
    // Another session starts from the default; the choice survives a relaunch, not the session.
    expect(sessionLayout(store, 'w2')).toBe('focus')
    expect(sessionLayout(createSessionStore(db), 'w1')).toBe('list')
    store.dropSession('w1')
    expect(sessionLayout(store, 'w1')).toBe('focus')
  })
})

describe('Focus view (S19)', () => {
  it('focus starts at the first incomplete set and falls back to the last', () => {
    const s = session([
      { exerciseId: SQUAT, sets: 2 },
      { exerciseId: BENCH, sets: 1 },
    ])
    const [a1, a2] = ids(s, SQUAT) as [string, string]
    const [b1] = ids(s, BENCH) as [string]
    expect(focusStart(view(s.engine, s.workoutId))).toBe(a1)
    log(s, a1)
    expect(focusStart(view(s.engine, s.workoutId))).toBe(a2)
    log(s, a2)
    log(s, b1)
    expect(focusStart(view(s.engine, s.workoutId))).toBe(b1)
  })

  it('focus follows superset round order', () => {
    const s = session([
      { exerciseId: SQUAT, sets: 2, group: 'g' },
      { exerciseId: BENCH, sets: 2, group: 'g' },
      { exerciseId: CURL, sets: 1 },
    ])
    const [a1, a2] = ids(s, SQUAT) as [string, string]
    const [b1, b2] = ids(s, BENCH) as [string, string]
    const [c1] = ids(s, CURL) as [string]
    const v = view(s.engine, s.workoutId)
    expect(v.order).toEqual([a1, b1, a2, b2, c1])
    // The set pager walks the round order; it stops at the ends.
    expect(focusStep(v, a1, 1)).toBe(b1)
    expect(focusStep(v, b1, 1)).toBe(a2)
    expect(focusStep(v, a1, -1)).toBe(a1)
    expect(focusStep(v, c1, 1)).toBe(c1)
    // Prev and Next exercise jump to that exercise's first incomplete set.
    log(s, a1)
    const after = view(s.engine, s.workoutId)
    expect(focusExercise(after, a2, 1)).toBe(b1)
    expect(focusExercise(after, b1, 1)).toBe(c1)
    expect(focusExercise(after, b1, -1)).toBe(a2)
    expect(focusExercise(after, c1, 1)).toBe(c1)
  })
})

describe('List view (S19)', () => {
  it('list completion advances the current marker', () => {
    const s = session([
      { exerciseId: SQUAT, sets: 2 },
      { exerciseId: BENCH, sets: 2 },
    ])
    const [a1] = ids(s, SQUAT) as [string]
    const [b1, b2] = ids(s, BENCH) as [string, string]
    // "Set current" on Bench: the marker and the primary slot follow it.
    const v = sessionView(s.engine.view(), s.workoutId, [], b1)
    expect(v?.currentSetId).toBe(b1)
    expect(primaryAction(s.engine.view(), s.workoutId, [], b1)).toEqual({ kind: 'done', setId: b1 })
    log(s, b1)
    const next = advanceAfter(view(s.engine, s.workoutId), b1)
    expect(next).toBe(b2)
    expect(sessionView(s.engine.view(), s.workoutId, [], next)?.currentSetId).toBe(b2)
    log(s, b2)
    // Bench is finished: the marker moves on, wrapping back to the first undone set.
    expect(advanceAfter(view(s.engine, s.workoutId), b2)).toBe(a1)
    // A pointer at a done set is ignored.
    expect(sessionView(s.engine.view(), s.workoutId, [], b1)?.currentSetId).toBe(a1)
  })
})
