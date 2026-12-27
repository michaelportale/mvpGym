import { describe, expect, it } from 'vitest'
import {
  acceptAdjustment,
  type DurationItem,
  estimateDuration,
  markDay,
  proposeAdjustment,
  undoAdjustment,
} from './adjust.ts'
import type { Plan, PlanPatch, ScheduleWorkout } from './schedule.ts'
import { addDays, setOverride } from './schedule.ts'
import { stubRegister } from './testing/register.ts'
import { planRow } from './training-schemas.ts'

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`
const MECHANICS: Record<string, 'compound' | 'isolation' | null> = {
  bench: 'compound',
  curl: 'isolation',
  raise: 'isolation',
  odd: null,
}
const lookup = (exerciseId: string) =>
  exerciseId in MECHANICS ? { mechanic: MECHANICS[exerciseId] ?? null } : undefined

const item = (
  n: number,
  exerciseId: string,
  targetSets: number,
  restSeconds: number | null,
  extra: Partial<DurationItem> = {},
): DurationItem => ({ id: `i${n}`, exerciseId, targetSets, restSeconds, ...extra })

describe('estimateDuration', () => {
  it('estimateDuration sums sets rest transitions and warmups without rest after the last set', () => {
    const routine = { items: [item(1, 'bench', 3, 120), item(2, 'curl', 2, 60)] }
    const estimate = estimateDuration(routine, lookup, { warmupS: 300 })
    expect(estimate.parts).toEqual({ setsS: 225, restS: 300, transitionS: 120, warmupS: 300 })
    expect(estimate.totalS).toBe(945)
    expect(estimate.items.map((part) => part.itemId)).toEqual(['i1', 'i2'])
  })

  it('estimateDuration uses 150s compound and 90s isolation when rest is null', () => {
    const routine = { items: [item(1, 'bench', 2, null), item(2, 'curl', 2, null)] }
    expect(estimateDuration(routine, lookup).parts.restS).toBe(150 + 90)
  })

  it('counts a transition per change of exercise or station only', () => {
    const routine = {
      items: [
        item(1, 'curl', 1, null),
        item(2, 'curl', 1, null),
        item(3, 'curl', 1, null, { stationId: 's1' }),
        item(4, 'raise', 1, null, { stationId: 's1' }),
      ],
    }
    expect(estimateDuration(routine, lookup).parts.transitionS).toBe(240)
  })

  it('every part is editable and pyramid sets use their own rest', () => {
    const routine = {
      items: [
        item(1, 'bench', 3, 100, {
          pyramid: [{ restSeconds: 30 }, { restSeconds: null }, { restSeconds: 999 }],
        }),
      ],
    }
    expect(estimateDuration(routine, lookup).parts.restS).toBe(130)
    const edited = estimateDuration({ items: [item(1, 'bench', 2, null)] }, lookup, {
      secondsPerSet: 30,
      compoundRestS: 200,
    })
    expect(edited.parts).toEqual({ setsS: 60, restS: 200, transitionS: 0, warmupS: 0 })
    const register = stubRegister('session-duration', 'secondsPerSet', 60)
    expect(estimateDuration({ items: [item(1, 'odd', 1, 0)] }, lookup, { register }).totalS).toBe(
      60,
    )
  })

  it('an empty routine takes no time and never NaN', () => {
    expect(estimateDuration({ items: [] }, lookup)).toEqual({
      totalS: 0,
      parts: { setsS: 0, restS: 0, transitionS: 0, warmupS: 0 },
      items: [],
    })
    expect(estimateDuration({ items: [item(1, 'missing', 2, null)] }, lookup).parts.restS).toBe(90)
  })
})

const A = id(1)
const B = id(2)
const C = id(3)
const D = id(4)
const routine = (routineId: string, minutes = 10) => ({
  id: routineId,
  // One curl item: n sets of 45 s with 90 s rest between, roughly `minutes` long.
  items: [item(routineId.length, 'curl', Math.max(1, Math.round((minutes * 60 + 90) / 135)), null)],
})
const routines = [routine(A), routine(B), routine(C), routine(D)]
const TODAY = '2026-12-07'
const NOW = '2026-12-07T18:00:00-05:00'
function plan(overrides: Partial<Plan> = {}): Plan {
  return planRow.parse({
    id: id(99),
    mode: 'rotation',
    loop: { routineIds: [A, B, C, D], passStartedAt: '2026-12-01T00:00:00-05:00' },
    ...overrides,
  })
}
const apply = (base: Plan, patch: PlanPatch) => planRow.parse({ ...base, ...patch })
let seq = 200
const done = (routineId: string | null, day: string): ScheduleWorkout => ({
  id: id(seq++),
  routineId,
  startedAt: `${day}T10:00:00-05:00`,
  endedAt: `${day}T11:00:00-05:00`,
})
const propose = (overrides: Partial<Parameters<typeof proposeAdjustment>[0]> = {}) =>
  proposeAdjustment({
    plan: plan(),
    routines,
    workouts: [],
    availableDates: ['2026-12-08', '2026-12-10', '2026-12-12', '2026-12-14'],
    budgetMin: 75,
    today: TODAY,
    nowIso: NOW,
    lookup,
    ...overrides,
  })

describe('proposeAdjustment', () => {
  it('proposal credits routines done this pass', () => {
    const proposal = propose({ workouts: [done(B, '2026-12-03')] })
    expect(proposal.assignments.map((a) => a.routineId)).toEqual([A, C, D])
  })

  it('imported workouts give no cycle credit', () => {
    const proposal = propose({ workouts: [done(null, '2026-12-03')] })
    expect(proposal.assignments.map((a) => a.routineId)).toEqual([A, B, C, D])
  })

  it('proposal lays remaining routines on available dates in loop order', () => {
    const proposal = propose({
      availableDates: [
        '2026-12-14',
        '2026-12-08',
        '2026-12-30',
        '2026-12-06',
        '2026-12-10',
        '2026-12-08',
        '2026-12-12',
      ],
    })
    expect(proposal.assignments.map((a) => [a.date, a.routineId])).toEqual([
      ['2026-12-08', A],
      ['2026-12-10', B],
      ['2026-12-12', C],
      ['2026-12-14', D],
    ])
    expect(proposal.assignments[0]?.estimateS).toBeGreaterThan(0)
  })

  it('fewer dates than routines lists deferred routines and never doubles up', () => {
    const proposal = propose({ availableDates: ['2026-12-09', '2026-12-11'] })
    expect(proposal.assignments.map((a) => [a.date, a.routineId])).toEqual([
      ['2026-12-09', A],
      ['2026-12-11', B],
    ])
    expect(proposal.deferredRoutines).toEqual([C, D])
    expect(new Set(proposal.assignments.map((a) => a.date)).size).toBe(2)
    expect(propose({ availableDates: [] })).toMatchObject({
      assignments: [],
      deferredRoutines: [A, B, C, D],
    })
  })

  it('dropped routines are skipped for this pass without completing it', () => {
    const workouts = [done(A, '2026-12-03')]
    const some = propose({ workouts, skip: [C] })
    expect(some.assignments.map((a) => a.routineId)).toEqual([B, D])
    expect(some.deferredRoutines).toEqual([])
    // Dropping everything left proposes nothing: the pass is not treated as finished.
    const all = propose({ workouts, skip: [B, C, D] })
    expect(all.assignments).toEqual([])
    expect(all.deferredRoutines).toEqual([])
  })

  it('an over-budget session defers trailing items and never cuts rest', () => {
    const long = {
      id: A,
      items: [item(1, 'bench', 4, 180), item(2, 'curl', 3, 60), item(3, 'raise', 3, 60)],
    }
    // bench: 4×45 + 3×180 = 720; +curl: 120 + 135 + 120 = 375 → 1095; +raise: 375 → 1470.
    const proposal = propose({
      plan: plan({ loop: { routineIds: [A], passStartedAt: NOW } }),
      routines: [long],
      budgetMin: 20,
    })
    expect(proposal.assignments).toEqual([
      { date: '2026-12-08', routineId: A, estimateS: 1095, deferredItems: ['i3'] },
    ])
    // The first item always stays, even alone over budget.
    const tight = propose({
      plan: plan({ loop: { routineIds: [A], passStartedAt: NOW } }),
      routines: [long],
      budgetMin: 5,
    })
    expect(tight.assignments[0]).toMatchObject({ estimateS: 720, deferredItems: ['i2', 'i3'] })
  })

  it('an empty or dangling loop proposes nothing', () => {
    expect(propose({ plan: plan({ loop: { routineIds: [id(77)], passStartedAt: NOW } }) })).toEqual(
      {
        assignments: [],
        deferredRoutines: [],
        fingerprint: null,
      },
    )
  })
})

describe('accept and undo', () => {
  const ctx = { workouts: [], activeWorkoutId: null, nowIso: NOW, today: TODAY }

  it('accept writes overrides and undo restores only replaced ones', () => {
    const base = plan({ overrides: { '2026-12-08': C, '2026-12-20': 'rest' } })
    const proposal = propose({ plan: base, availableDates: ['2026-12-08', '2026-12-09'] })
    const accepted = acceptAdjustment(proposal, base, ctx)
    if (!accepted.ok) throw new Error(accepted.reason)
    const after = apply(base, accepted.patch)
    expect(after.overrides).toEqual({ '2026-12-08': A, '2026-12-09': B, '2026-12-20': 'rest' })
    expect(after.adjustment).toEqual({
      acceptedAt: NOW,
      replacedOverrides: { '2026-12-08': C, '2026-12-09': null },
    })
    // A later manual pin survives undo.
    const edited = { ...after, overrides: { ...after.overrides, '2026-12-11': D } }
    const undone = undoAdjustment(edited, TODAY)
    if (!undone.ok) throw new Error(undone.reason)
    expect(apply(edited, undone.patch)).toMatchObject({
      overrides: { '2026-12-08': C, '2026-12-11': D, '2026-12-20': 'rest' },
      adjustment: null,
    })
    expect(undoAdjustment(apply(edited, undone.patch), TODAY)).toEqual({
      ok: false,
      reason: 'nothing_to_undo',
    })
  })

  it('accept is refused with an open workout', () => {
    expect(acceptAdjustment(propose(), plan(), { ...ctx, activeWorkoutId: id(50) })).toEqual({
      ok: false,
      reason: 'open_workout',
    })
  })

  it('a workout finished after the preview invalidates it', () => {
    const before = [done(A, '2026-12-02')]
    const proposal = propose({ workouts: before })
    expect(acceptAdjustment(proposal, plan(), { ...ctx, workouts: before }).ok).toBe(true)
    const after = [...before, done(B, '2026-12-07')]
    expect(acceptAdjustment(proposal, plan(), { ...ctx, workouts: after })).toEqual({
      ok: false,
      reason: 'stale',
    })
  })

  it('absence of a log is never marked missed', () => {
    // Planned days in the past with no workout stay unmarked through propose and accept.
    const base = plan({
      mode: 'week',
      week: { mon: A, tue: B, wed: C, thu: D, fri: A, sat: B, sun: C },
    })
    const accepted = acceptAdjustment(propose({ plan: base }), base, ctx)
    if (!accepted.ok) throw new Error(accepted.reason)
    expect(Object.keys(accepted.patch).sort()).toEqual(['adjustment', 'overrides'])
    expect(apply(base, accepted.patch).dayMarks).toEqual({})
  })

  it('accept prunes overrides older than 28 days so repeated accepts stay under the key cap', () => {
    const past = Object.fromEntries(
      Array.from({ length: 59 }, (_, i) => [addDays('2026-10-01', i), 'rest' as const]),
    )
    const base = plan({ overrides: past })
    const accepted = acceptAdjustment(propose({ plan: base }), base, ctx)
    if (!accepted.ok) throw new Error(accepted.reason)
    const next = planRow.parse({ ...base, ...accepted.patch })
    expect(Object.keys(next.overrides).sort()[0]).toBe('2026-11-09')
  })

  const accept = (base: Plan, availableDates: string[], today = TODAY) => {
    const accepted = acceptAdjustment(propose({ plan: base, availableDates, today }), base, {
      ...ctx,
      today,
    })
    if (!accepted.ok) throw new Error(accepted.reason)
    return apply(base, accepted.patch)
  }
  const undo = (base: Plan, today = TODAY) => {
    const undone = undoAdjustment(base, today)
    if (!undone.ok) throw new Error(undone.reason)
    return apply(base, undone.patch)
  }

  it("a second accept replaces the first one's dates", () => {
    const base = plan({ overrides: { '2026-12-08': C } })
    const second = accept(accept(base, ['2026-12-08', '2026-12-09']), ['2026-12-09', '2026-12-10'])
    expect(second.overrides).toEqual({ '2026-12-08': C, '2026-12-09': A, '2026-12-10': B })
    expect(second.adjustment?.replacedOverrides).toEqual({
      '2026-12-09': null,
      '2026-12-10': null,
    })
    expect(undo(second).overrides).toEqual(base.overrides)
  })

  it('undo leaves a date edited by hand', () => {
    const accepted = accept(plan(), ['2026-12-08', '2026-12-09'])
    const edit = setOverride(accepted, '2026-12-08', 'rest', TODAY)
    if (!edit.ok) throw new Error(edit.reason)
    const edited = apply(accepted, edit.patch)
    expect(undo(edited).overrides).toEqual({ '2026-12-08': 'rest' })
    // Once every date was edited by hand there is nothing to undo.
    const last = setOverride(edited, '2026-12-09', null, TODAY)
    if (!last.ok) throw new Error(last.reason)
    expect(last.patch.adjustment).toBeNull()
  })

  it('undo and restore never touch past dates', () => {
    const accepted = accept(plan(), ['2026-12-08', '2026-12-10'])
    expect(undo(accepted, '2026-12-09').overrides).toEqual({ '2026-12-08': A })
    const again = accept(accepted, ['2026-12-11'], '2026-12-09')
    expect(again.overrides).toEqual({ '2026-12-08': A, '2026-12-11': A })
    expect(again.adjustment?.replacedOverrides).toEqual({ '2026-12-11': null })
    expect(undoAdjustment(accepted, '2026-12-11')).toEqual({ ok: false, reason: 'nothing_to_undo' })
  })

  it('day marks keep the newest 400 so the plan stays valid', () => {
    const dayMarks = Object.fromEntries(
      Array.from({ length: 400 }, (_, i) => [addDays('2025-01-01', i), 'rest' as const]),
    )
    const marked = markDay(plan({ dayMarks }), '2026-12-06', 'missed', TODAY)
    if (!marked.ok) throw new Error(marked.reason)
    const next = planRow.parse({ ...plan({ dayMarks }), ...marked.patch })
    expect(Object.keys(next.dayMarks)).toHaveLength(400)
    expect(next.dayMarks['2026-12-06']).toBe('missed')
    expect(next.dayMarks['2025-01-01']).toBeUndefined()
  })

  it('day marks are explicit, past only, and clear on null', () => {
    const marked = markDay(plan(), '2026-12-06', 'missed', TODAY)
    if (!marked.ok) throw new Error(marked.reason)
    expect(marked.patch).toEqual({ dayMarks: { '2026-12-06': 'missed' } })
    expect(markDay(plan(), TODAY, 'rest', TODAY)).toEqual({ ok: false, reason: 'not_past' })
    expect(markDay(plan(), 'nope', 'rest', TODAY)).toEqual({ ok: false, reason: 'not_past' })
    const cleared = markDay(apply(plan(), marked.patch), '2026-12-06', null, TODAY)
    expect(cleared).toEqual({ ok: true, patch: { dayMarks: {} } })
  })
})
