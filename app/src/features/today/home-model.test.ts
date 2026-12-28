import { describe, expect, it } from 'vitest'
import { NOW, setWeekdayRoutine, TODAY, withPlan } from '../plan/plan-fixtures.ts'
import { planOf, saveLoop, setDay, setMode } from '../plan/schedule-model.ts'
import { activeWorkout, nextUp } from '../train/session-model.ts'
import {
  BENCH,
  CURL,
  history,
  newId,
  onDb,
  routine,
  SQUAT,
  start,
} from '../train/train-fixtures.ts'
import { chipText, coverageOf, homeView, tapChip } from './home-model.ts'

const ctx = { nowIso: NOW, today: TODAY }
/** A plan set weeks ago: a weekday chosen today never plans days already past. */
const LONG_AGO = { nowIso: '2026-10-01T09:00:00Z', today: '2026-10-01' }

function three() {
  const s = withPlan(onDb())
  const a = routine(s.engine, [{ exerciseId: SQUAT, sets: 3 }], 'Push').routineId
  const b = routine(s.engine, [{ exerciseId: BENCH }], 'Pull').routineId
  const c = routine(s.engine, [{ exerciseId: CURL }], 'Legs').routineId
  return { ...s, a, b, c }
}

const text = (value: unknown) => JSON.stringify(value)

describe('Today (§6)', () => {
  it('an open workout shows resume and hides next start', () => {
    const { engine, a } = three()
    setMode(engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(engine, 'sat', a, ctx)
    start(engine, a, '2026-12-05T20:05:00.000+01:00')
    const home = homeView(engine.view(), ctx)
    expect(home.resume?.title).toBe('Push · started 20:05 · 0 of 3 sets')
    expect(home.next).toBeNull()
    expect(home.chips).toEqual([])
  })

  it('next session matches what the workout tab would start', () => {
    const { engine, a, b, c } = three()
    setMode(engine, 'rotation', { confirmed: false }, ctx)
    saveLoop(engine, [a, b, c], ctx)
    history(engine, a, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], TODAY)
    const home = homeView(engine.view(), ctx)
    const train = nextUp(engine.view(), NOW)
    expect(home.next).toMatchObject({
      kind: 'start',
      routineId: train?.routineId,
      title: 'Next: Pull',
      detail: 'Next in your rotation',
    })
    // C5 estimate: 2 sets × 45 s + one 120 s rest.
    expect(home.next?.kind === 'start' && home.next.estimate).toBe('About 4 min')
  })

  it('no routines shows the first-routine prompt without NaN or undefined', () => {
    const { engine } = withPlan(onDb())
    const home = homeView(engine.view(), ctx)
    expect(home.next).toEqual({
      kind: 'first',
      title: 'Plan your first workout',
      detail: 'Pick a ready-made one or build your own.',
      action: 'Set your week',
    })
    expect(home.summary).toEqual({ kind: 'none', title: 'Nothing logged today' })
    expect(home.glance).toBeNull()
    expect(text(home)).not.toMatch(/NaN|undefined/)
    // With no plan row at all (before the first sync) it still reads cleanly.
    const bare = homeView(onDb().engine.view(), ctx)
    expect(bare.next).toEqual({
      kind: 'first',
      title: 'Plan your first workout',
      detail: 'Pick a ready-made one or build your own.',
      action: 'Set your week',
    })
    expect(bare.tally).toBeNull()
    expect(text(bare)).not.toMatch(/NaN|undefined/)
  })

  it('with nothing scheduled, leads to the week, or to the rotation when that is followed', () => {
    const { engine, a } = three()
    const nothing = { kind: 'nothing', title: 'Nothing scheduled', detail: null }
    expect(homeView(engine.view(), ctx).next).toEqual({ ...nothing, action: 'Set your week' })
    setMode(engine, 'week', { confirmed: false }, ctx)
    expect(homeView(engine.view(), ctx).next).toEqual({ ...nothing, action: 'Set your week' })
    setMode(engine, 'rotation', { confirmed: false }, ctx)
    expect(homeView(engine.view(), ctx).next).toEqual({ ...nothing, action: 'Set your rotation' })
    saveLoop(engine, [a], ctx)
    expect(homeView(engine.view(), ctx).next).toMatchObject({ kind: 'start', routineId: a })
  })

  it('a week with nothing planned says so instead of counting out of none', () => {
    const { engine, a } = three()
    setMode(engine, 'week', { confirmed: false }, ctx)
    expect(homeView(engine.view(), ctx).tally).toBe('Nothing planned this week')
    history(engine, a, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], TODAY)
    expect(homeView(engine.view(), ctx).tally).toBe('1 day trained this week')
  })

  it('rest day names the next training day', () => {
    const { engine, a, b } = three()
    setMode(engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(engine, 'mon', a, LONG_AGO)
    setWeekdayRoutine(engine, 'thu', b, LONG_AGO)
    const home = homeView(engine.view(), ctx)
    expect(home.next).toEqual({ kind: 'rest', title: 'Rest day. Next: Push · Monday' })
    expect(home.tally).toBe('0 of 2 this week')
  })

  it('a rotation rest day names the next session', () => {
    const { engine, a, b } = three()
    setMode(engine, 'rotation', { confirmed: false }, ctx)
    saveLoop(engine, [a, b], ctx)
    setDay(engine, TODAY, 'rest', ctx)
    expect(homeView(engine.view(), ctx).next).toEqual({
      kind: 'rest',
      title: 'Rest day. Next: Push · Sunday',
    })
  })

  it('the chip marked next is the session the card names, past a workout held for a date', () => {
    const { engine, a, b } = three()
    setMode(engine, 'rotation', { confirmed: false }, ctx)
    saveLoop(engine, [a, b], ctx)
    setDay(engine, '2026-12-11', a, ctx)
    const home = homeView(engine.view(), ctx)
    expect(home.next).toMatchObject({ kind: 'start', routineId: b })
    expect(home.chips.filter((chip) => chip.next).map((chip) => chip.routineId)).toEqual([b])
  })

  it('planned coverage leaves out a date whose workout was trained before it', () => {
    const { engine, a, b } = three()
    setMode(engine, 'rotation', { confirmed: false }, ctx)
    saveLoop(engine, [a, b], ctx)
    engine.mutate('updatePlan', {
      id: planOf(engine.view())?.id,
      patch: {
        overrides: { '2026-12-07': a, '2026-12-08': b },
        adjustment: {
          acceptedAt: '2026-12-01T08:00:00+01:00',
          replacedOverrides: { '2026-12-07': null, '2026-12-08': null },
        },
      },
    })
    const planned = () => coverageOf(engine.view(), ctx).planned.muscles
    expect(planned().chest?.direct).toBeGreaterThan(0)
    history(engine, b, [{ exerciseId: BENCH, kg: 60, reps: 5 }], '2026-12-04')
    expect(planned().chest).toBeUndefined()
    expect(planned().quads?.direct).toBeGreaterThan(0)
  })

  it('a workout done this pass but set for today is next on its chip, and starts', () => {
    const { engine, a, b } = three()
    const yesterday = { nowIso: '2026-12-04T08:00:00.000+01:00', today: '2026-12-04' }
    setMode(engine, 'rotation', { confirmed: false }, yesterday)
    saveLoop(engine, [a, b], yesterday)
    history(engine, a, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], '2026-12-04')
    const chips = () => homeView(engine.view(), ctx).chips.map(chipText)
    expect(chips()).toEqual([
      { label: 'Push, done', selected: true },
      { label: 'Pull, next', selected: false },
    ])
    setDay(engine, TODAY, a, ctx)
    const home = homeView(engine.view(), ctx)
    expect(home.next).toMatchObject({ kind: 'start', routineId: a })
    expect(chips()).toEqual([
      { label: 'Push, next', selected: false },
      { label: 'Pull', selected: false },
    ])
    expect(tapChip(engine, home, a, { now: () => NOW, newId }).status).toBe('started')
    expect(activeWorkout(engine.view())?.routineId).toBe(a)
  })

  it('tapping an undone loop chip starts that routine and a done chip does nothing', () => {
    const { engine, a, b, c } = three()
    setMode(engine, 'rotation', { confirmed: false }, ctx)
    saveLoop(engine, [a, b, c], ctx)
    history(engine, a, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], TODAY)
    const home = homeView(engine.view(), ctx)
    expect(home.chips).toEqual([
      { routineId: a, name: 'Push', done: true, next: false },
      { routineId: b, name: 'Pull', done: false, next: true },
      { routineId: c, name: 'Legs', done: false, next: false },
    ])
    expect(home.tally).toBe('1 of 3 this pass')
    const deps = { now: () => NOW, newId }
    expect(tapChip(engine, home, a, deps)).toEqual({ status: 'ignored' })
    expect(activeWorkout(engine.view())).toBeNull()
    expect(tapChip(engine, home, c, deps).status).toBe('started')
    expect(activeWorkout(engine.view())?.routineId).toBe(c)
  })

  it('today summary shows the finished workout with sets, volume and PRs', () => {
    const { engine, a } = three()
    history(engine, a, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], '2026-12-01')
    history(engine, a, [{ exerciseId: SQUAT, kg: 110, reps: 5 }], TODAY)
    const home = homeView(engine.view(), ctx)
    expect(home.summary).toEqual({
      kind: 'done',
      title: 'Before',
      lines: ['1 h · 1 working set · 550 kg'],
      prs: ['Barbell Full Squat'],
    })
  })

  it('adjust ahead is offered in rotation and for week-mode past days, open workout or not', () => {
    const { engine, a, b, c } = three()
    // No schedule: nothing to adjust or mark.
    expect(homeView(engine.view(), ctx).adjust).toBe(false)
    // Week mode with a planned past day and no log: the marks need the entry.
    setMode(engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(engine, 'mon', a, LONG_AGO)
    expect(homeView(engine.view(), ctx).adjust).toBe(true)
    // Week mode with nothing planned in the last 7 days: no entry.
    setWeekdayRoutine(engine, 'mon', null, LONG_AGO)
    expect(homeView(engine.view(), ctx).adjust).toBe(false)
    // Rotation with a loop: the preview needs it.
    setMode(engine, 'rotation', { confirmed: false }, ctx)
    saveLoop(engine, [a, b, c], ctx)
    expect(homeView(engine.view(), ctx).adjust).toBe(true)
    // An open workout keeps it (marks still save; Accept says to finish first).
    start(engine, a, NOW)
    expect(homeView(engine.view(), ctx).adjust).toBe(true)
  })
})
