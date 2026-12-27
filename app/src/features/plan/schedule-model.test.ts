import { describe, expect, it } from 'vitest'
import { nextUp, startFromRoutine } from '../train/session-model.ts'
import { BENCH, CURL, history, newId, onDb, routine, SQUAT } from '../train/train-fixtures.ts'
import { NOW, TODAY, withPlan } from './plan-fixtures.ts'
import {
  loopChoices,
  moveInLoop,
  removeFromLoop,
  restartLoop,
  saveLoop,
  scheduleView,
  setDay,
  setMode,
  setWeekdayRoutine,
} from './schedule-model.ts'

const ctx = { nowIso: NOW, today: TODAY }

function three() {
  const s = withPlan(onDb())
  const a = routine(s.engine, [{ exerciseId: SQUAT }], 'Push').routineId
  const b = routine(s.engine, [{ exerciseId: BENCH }], 'Pull').routineId
  const c = routine(s.engine, [{ exerciseId: CURL }], 'Legs').routineId
  return { ...s, a, b, c }
}

describe('schedule model (P3)', () => {
  it('plan view shows the loop with next marked', () => {
    const { engine, a, b, c } = three()
    expect(setMode(engine, 'rotation', { confirmed: false }, ctx).status).toBe('saved')
    saveLoop(engine, [a, b, c], ctx)
    history(engine, a, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], TODAY)
    const v = scheduleView(engine.view(), ctx)
    expect(v?.mode).toBe('rotation')
    expect(v?.loop).toEqual([
      { id: a, name: 'Push', next: false, done: true },
      { id: b, name: 'Pull', next: true, done: false },
      { id: c, name: 'Legs', next: false, done: false },
    ])
    expect(v?.summary).toBe('Rotation · 1 of 3 this pass · next Pull')
  })

  it('plan view shows Mon first with Rest for empty days', () => {
    const { engine, a, b } = three()
    setMode(engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(engine, 'mon', a, ctx)
    setWeekdayRoutine(engine, 'thu', b, ctx)
    const v = scheduleView(engine.view(), ctx)
    expect(v?.week.map((d) => `${d.label} · ${d.name}`)).toEqual([
      'Mon · Push',
      'Tue · Rest',
      'Wed · Rest',
      'Thu · Pull',
      'Fri · Rest',
      'Sat · Rest',
      'Sun · Rest',
    ])
    // Saturday: rest today, next is Monday.
    expect(v?.summary).toBe('Fixed week · 2 training days')
  })

  it('leaving a running loop asks for confirmation', () => {
    const { engine, a, b } = three()
    setMode(engine, 'rotation', { confirmed: false }, ctx)
    saveLoop(engine, [a, b], ctx)
    expect(setMode(engine, 'week', { confirmed: false }, ctx)).toEqual({ status: 'confirm' })
    expect(scheduleView(engine.view(), ctx)?.mode).toBe('rotation')
    expect(setMode(engine, 'week', { confirmed: true }, ctx).status).toBe('saved')
    const v = scheduleView(engine.view(), ctx)
    expect(v?.mode).toBe('week')
    // Switching keeps the saved loop.
    expect(v?.loop.map((r) => r.id)).toEqual([a, b])
  })

  it('switching asks first when it clears dates set from today on', () => {
    const { engine, a, b } = three()
    setMode(engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(engine, 'mon', a, ctx)
    setDay(engine, '2026-12-08', b, ctx)
    expect(setMode(engine, 'rotation', { confirmed: false }, ctx)).toEqual({ status: 'confirm' })
    expect(setMode(engine, 'rotation', { confirmed: true }, ctx).status).toBe('saved')
    const v = scheduleView(engine.view(), ctx)
    expect(v?.days.some((d) => d.pinned)).toBe(false)
    expect(v?.week[0]?.routineId).toBe(a)
  })

  it('workout tab start uses nextSession', () => {
    const { engine, a, b } = three()
    setMode(engine, 'rotation', { confirmed: false }, ctx)
    saveLoop(engine, [b, a], ctx)
    expect(nextUp(engine.view(), NOW)?.routineId).toBe(b)
    setMode(engine, 'week', { confirmed: true }, ctx)
    setWeekdayRoutine(engine, 'sat', a, ctx)
    expect(nextUp(engine.view(), NOW)?.routineId).toBe(a)
  })

  it('loop add offers only routines not in the loop; remove and reorder', () => {
    const { engine, a, b, c } = three()
    setMode(engine, 'rotation', { confirmed: false }, ctx)
    saveLoop(engine, [a, b], ctx)
    expect(loopChoices(engine.view()).map((r) => r.id)).toEqual([c])
    moveInLoop(engine, b, -1, ctx)
    expect(scheduleView(engine.view(), ctx)?.loop.map((r) => r.id)).toEqual([b, a])
    removeFromLoop(engine, b, ctx)
    expect(scheduleView(engine.view(), ctx)?.loop.map((r) => r.id)).toEqual([a])
  })

  it('start the loop over is refused while a workout is open', () => {
    const { engine, a, b } = three()
    setMode(engine, 'rotation', { confirmed: false }, ctx)
    saveLoop(engine, [a, b], ctx)
    startFromRoutine(engine, a, { now: () => NOW, newId })
    expect(restartLoop(engine, ctx)).toEqual({
      status: 'refused',
      reason: 'Finish or discard the open workout first.',
    })
  })

  it('the next 14 days: overrides win and dates outside the window are refused', () => {
    const { engine, a, b } = three()
    setMode(engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(engine, 'mon', a, ctx)
    expect(setDay(engine, '2026-12-07', 'rest', ctx).status).toBe('saved')
    expect(setDay(engine, '2026-12-06', b, ctx).status).toBe('saved')
    expect(setDay(engine, '2026-12-19', b, ctx)).toEqual({
      status: 'refused',
      reason: 'Pick a day in the next two weeks.',
    })
    const days = scheduleView(engine.view(), ctx)?.days ?? []
    expect(days).toHaveLength(14)
    expect(days.slice(0, 4).map((d) => [d.date, d.label, d.line, d.pinned])).toEqual([
      ['2026-12-05', 'Today', 'Rest', false],
      ['2026-12-06', 'Sun 6 Dec', 'Pull', true],
      ['2026-12-07', 'Mon 7 Dec', 'Rest', true],
      ['2026-12-08', 'Tue 8 Dec', 'Rest', false],
    ])
    expect(days[9]?.line).toBe('Push')
    expect(setDay(engine, '2026-12-07', null, ctx).status).toBe('saved')
    expect(scheduleView(engine.view(), ctx)?.days[2]?.line).toBe('Push')
  })

  it('without the plan row yet, schedule writes wait for the first sync', () => {
    const { engine } = onDb()
    expect(scheduleView(engine.view(), ctx)).toBeNull()
    expect(setMode(engine, 'week', { confirmed: false }, ctx)).toEqual({
      status: 'refused',
      reason: 'Your plan arrives with the first sync. Try again once you are online.',
    })
  })
})
