import { describe, expect, it } from 'vitest'
import { NOW, setWeekdayRoutine, TODAY, withPlan } from '../plan/plan-fixtures.ts'
import { planOf, saveLoop, setMode } from '../plan/schedule-model.ts'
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
import {
  acceptPreview,
  adjustInit,
  adjustPreview,
  canUndoAdjustment,
  markPastDay,
  pastDays,
  reduceAdjust,
  undoAccepted,
} from './adjust-model.ts'

const ctx = { nowIso: NOW, today: TODAY }
/** A plan set weeks ago: a weekday chosen today never plans days already past. */
const LONG_AGO = { nowIso: '2026-10-01T09:00:00Z', today: '2026-10-01' }

function loop() {
  const s = withPlan(onDb())
  const a = routine(s.engine, [{ exerciseId: SQUAT }], 'Push').routineId
  const b = routine(s.engine, [{ exerciseId: BENCH }], 'Pull').routineId
  const c = routine(s.engine, [{ exerciseId: CURL }], 'Legs').routineId
  setMode(s.engine, 'rotation', { confirmed: false }, ctx)
  saveLoop(s.engine, [a, b, c], ctx)
  history(s.engine, a, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], TODAY)
  return { ...s, a, b, c }
}

describe('adjust ahead (§9)', () => {
  it('preview edits do not write until accept', () => {
    const { engine, b, c } = loop()
    let draft = adjustInit()
    expect(draft.budgetMin).toBe(75)
    draft = reduceAdjust(draft, { kind: 'date', date: '2026-12-07' })
    draft = reduceAdjust(draft, { kind: 'budget', minutes: 60 })
    let preview = adjustPreview(engine.view(), draft, ctx)
    // Push is done this pass (cycle credit); one date for two routines defers the second.
    expect(preview?.rows.map((r) => [r.date, r.routineId])).toEqual([['2026-12-07', b]])
    expect(preview?.deferred).toEqual([{ routineId: c, name: 'Legs' }])
    // Choosing to drop Pull instead puts Legs on the date.
    draft = reduceAdjust(draft, { kind: 'skip', routineId: b })
    preview = adjustPreview(engine.view(), draft, ctx)
    expect(preview?.rows.map((r) => r.routineId)).toEqual([c])
    expect(preview?.deferred).toEqual([])
    expect(planOf(engine.view())?.overrides).toEqual({})
    if (preview === null || preview === undefined) throw new Error('no preview')
    expect(acceptPreview(engine, preview, ctx).status).toBe('saved')
    expect(planOf(engine.view())?.overrides).toEqual({ '2026-12-07': c })
    expect(canUndoAdjustment(engine.view(), ctx)).toBe(true)
    // Once its dates have passed there is nothing left to undo.
    expect(canUndoAdjustment(engine.view(), { ...ctx, today: '2026-12-08' })).toBe(false)
    expect(undoAccepted(engine, ctx).status).toBe('saved')
    expect(planOf(engine.view())?.overrides).toEqual({})
  })

  it('dropping every remaining routine proposes nothing and never a routine already done', () => {
    const { engine, b, c } = loop()
    let draft = reduceAdjust(adjustInit(), { kind: 'date', date: '2026-12-07' })
    draft = reduceAdjust(draft, { kind: 'skip', routineId: b })
    draft = reduceAdjust(draft, { kind: 'skip', routineId: c })
    const preview = adjustPreview(engine.view(), draft, ctx)
    expect(preview?.rows).toEqual([])
    expect(preview?.deferred).toEqual([])
    expect(preview?.remaining.map((r) => [r.routineId, r.skipped])).toEqual([
      [b, true],
      [c, true],
    ])
  })

  it('accept is refused while a workout is open', () => {
    const { engine, b } = loop()
    const draft = reduceAdjust(adjustInit(), { kind: 'date', date: '2026-12-07' })
    const preview = adjustPreview(engine.view(), draft, ctx)
    if (preview === null) throw new Error('no preview')
    start(engine, b, NOW)
    expect(acceptPreview(engine, preview, ctx)).toEqual({
      status: 'refused',
      reason: 'Finish or discard the open workout first.',
    })
  })

  it('each session shows its estimate parts', () => {
    const { engine } = loop()
    const draft = reduceAdjust(adjustInit(), { kind: 'date', date: '2026-12-07' })
    const row = adjustPreview(engine.view(), draft, ctx)?.rows[0]
    expect(row?.estimate).toBe('About 4 min')
    expect(row?.parts).toBe('Sets 2 min · Rest 2 min · Changes 0 min · Warm-up 0 min')
  })

  it('day marks save on tap and clear on reset', () => {
    const s = withPlan(onDb())
    const a = routine(s.engine, [{ exerciseId: SQUAT }], 'Push').routineId
    setMode(s.engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(s.engine, 'mon', a, LONG_AGO)
    // A planned past day with no log is listed but never assumed missed.
    expect(pastDays(s.engine.view(), ctx)).toEqual([
      { date: '2026-11-30', label: 'Mon 30 Nov', name: 'Push', mark: null },
    ])
    expect(markPastDay(s.engine, '2026-11-30', 'missed', ctx).status).toBe('saved')
    expect(pastDays(s.engine.view(), ctx)[0]?.mark).toBe('missed')
    expect(markPastDay(s.engine, '2026-11-30', null, ctx).status).toBe('saved')
    expect(planOf(s.engine.view())?.dayMarks).toEqual({})
  })

  it('a past date whose workout was trained before it needs no mark; others still do', () => {
    const { engine, a, b } = loop()
    const plan = planOf(engine.view())
    if (plan === null) throw new Error('no plan')
    engine.mutate('updatePlan', {
      id: plan.id,
      patch: {
        overrides: { '2026-12-03': b, '2026-12-04': a },
        adjustment: {
          acceptedAt: '2026-12-01T08:00:00+01:00',
          replacedOverrides: { '2026-12-03': null, '2026-12-04': null },
        },
      },
    })
    const dates = () => pastDays(engine.view(), ctx).map((day) => day.date)
    expect(dates()).toEqual(['2026-12-03', '2026-12-04'])
    history(engine, b, [{ exerciseId: BENCH, kg: 60, reps: 5 }], '2026-12-02')
    expect(dates()).toEqual(['2026-12-04'])
  })

  it('a UTC-stamped workout counts on the device local day it happened', () => {
    const s = withPlan(onDb())
    const a = routine(s.engine, [{ exerciseId: SQUAT }], 'Push').routineId
    setMode(s.engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(s.engine, 'mon', a, LONG_AGO)
    // 23:30 UTC on Sunday 29 Nov is 00:30 on Monday 30 Nov at +01:00: Monday was trained.
    s.engine.mutate('startWorkout', {
      id: newId(),
      routineId: a,
      startedAt: '2026-11-29T23:30:00.000Z',
      endedAt: null,
      name: 'Agent',
      note: null,
    })
    expect(pastDays(s.engine.view(), ctx)).toEqual([])
  })
})
