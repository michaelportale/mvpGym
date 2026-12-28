import type { RowReader } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { withPlan } from '../plan/plan-fixtures.ts'
import { planOf } from '../plan/schedule-model.ts'
import {
  BENCH,
  onDb as bare,
  newId,
  routine,
  type Session,
  withSettings,
} from '../train/train-fixtures.ts'
import {
  coachCards,
  decide,
  pendingProposals,
  proposalCards,
  readinessCards,
} from './coach-model.ts'

// The fixture clock reads 5 December 2026; a session cannot be logged after it.
const CTX = { today: '2026-11-25', nowIso: '2026-11-25T12:00:00.000+00:00', offsetMinutes: 0 }
const onDb = () => withSettings(bare(), {})

function run(s: Session, day: string, km: number) {
  s.engine.mutate('logCardioSession', {
    id: newId(),
    source: 'manual',
    sport: 'run',
    startedAt: `${day}T07:00:00.000+00:00`,
    endedAt: `${day}T08:00:00.000+00:00`,
    durationS: 3600,
    distanceM: km * 1000,
  })
}
function propose(s: Session, changes: unknown[], extra: Record<string, unknown> = {}) {
  const id = newId()
  s.engine.mutate('proposeChange', {
    id,
    title: 'Rename the leg day',
    why: 'Two leg days need different names.',
    citation: 'Owner preference',
    changes,
    ...extra,
  })
  return id
}
const names = (s: Session) =>
  s.engine
    .view()
    .list('routines')
    .map((row) => row.name)
    .sort()

describe('coach on the phone (step 8)', () => {
  it('shows nothing on a quiet account', () => {
    const s = onDb()
    expect(coachCards(s.engine.view(), CTX)).toEqual([])
    expect(proposalCards(s.engine.view())).toEqual({ pending: [], decided: [] })
  })

  it('words a suggestion with its numbers and its evidence tag', () => {
    const s = onDb()
    // Weeks of 20, 20 and 21 km, then 27 km by Wednesday of this one.
    for (const day of ['2026-11-03', '2026-11-10']) run(s, day, 20)
    run(s, '2026-11-17', 21)
    run(s, '2026-11-23', 14)
    run(s, '2026-11-25', 13)
    const [card] = coachCards(s.engine.view(), CTX)
    expect(card).toMatchObject({
      id: 'load-spike:week',
      title: 'This week’s running is a big jump',
    })
    expect(card?.reason).toContain('27.0 km')
    expect(card?.sources[0]).toMatch(/^Observed, not tested: /)
    // A lb account reads miles, as on the running plan.
    s.engine.mutate('updateSettings', {
      id: String(s.engine.view().list('settings')[0]?.id),
      patch: { unit: 'lb' },
    })
    expect(coachCards(s.engine.view(), CTX)[0]?.reason).toContain('16.8 mi')
    // The readiness card shows only what HRV and sleep fire, and nothing without a plan today.
    expect(readinessCards(s.engine.view(), CTX, { hrv: 'below', sleepHours: 5 })).toEqual([])
  })

  it('lists a pending proposal with each change in words', () => {
    const s = onDb()
    const legs = routine(s.engine, [], 'Legs').routineId
    const id = propose(s, [
      { name: 'updateRoutine', args: { id: legs, patch: { name: 'Legs A' } } },
      { name: 'createRoutine', args: { id: newId(), name: 'Push', note: null } },
      { name: 'deleteRoutine', args: { id: legs } },
    ])
    const { pending, decided } = proposalCards(s.engine.view())
    expect(decided).toEqual([])
    expect(pending).toEqual([
      {
        id,
        title: 'Rename the leg day',
        why: 'Two leg days need different names.',
        citation: 'Owner preference',
        status: 'pending',
        version: null,
        changes: [
          'Routine edit: Legs · name: Legs A',
          'New routine: Push · note: none',
          'Routine deletion: Legs',
        ],
        deletes: true,
      },
    ])
    expect(pendingProposals(s.engine.view())).toBe(1)
    expect(names(s)).toEqual(['Legs'])
  })

  it('declining applies nothing; approving applies every change', () => {
    const s = onDb()
    const legs = routine(s.engine, [], 'Legs').routineId
    const change = { name: 'updateRoutine', args: { id: legs, patch: { name: 'Legs A' } } }
    const first = propose(s, [change])
    expect(decide(s.engine, first, 'decline')).toEqual({ status: 'done' })
    expect(names(s)).toEqual(['Legs'])
    expect(proposalCards(s.engine.view()).decided.map((p) => p.status)).toEqual(['declined'])

    const second = propose(s, [
      change,
      { name: 'createRoutine', args: { id: newId(), name: 'Push', note: null } },
    ])
    expect(decide(s.engine, second, 'approve')).toEqual({ status: 'done' })
    expect(names(s)).toEqual(['Legs A', 'Push'])
    expect(pendingProposals(s.engine.view())).toBe(0)
    // Decided once: a second answer is refused and changes nothing.
    expect(decide(s.engine, second, 'decline').status).toBe('failed')
    expect(names(s)).toEqual(['Legs A', 'Push'])
  })

  it('an approval that no longer fits applies nothing and stays pending', () => {
    const s = onDb()
    const legs = routine(s.engine, [], 'Legs').routineId
    const gone = routine(s.engine, [], 'Old').routineId
    const id = propose(s, [
      { name: 'updateRoutine', args: { id: legs, patch: { name: 'Legs A' } } },
      { name: 'updateRoutine', args: { id: gone, patch: { name: 'Older' } } },
    ])
    s.engine.mutate('deleteRoutine', { id: gone })
    const result = decide(s.engine, id, 'approve')
    expect(result).toMatchObject({ status: 'failed' })
    expect(names(s)).toEqual(['Legs'])
    expect(pendingProposals(s.engine.view())).toBe(1)
  })

  it('a newer version takes the place of the one it replaces', () => {
    const s = onDb()
    const legs = routine(s.engine, [], 'Legs').routineId
    const change = { name: 'updateRoutine', args: { id: legs, patch: { name: 'Legs A' } } }
    const first = propose(s, [change])
    propose(s, [change], { supersedes: first })
    const { pending, decided } = proposalCards(s.engine.view())
    expect(pending.map((p) => p.version)).toEqual(['Version 2'])
    expect(decided).toEqual([])
  })
})

describe('a proposed schedule change in words', () => {
  function planned() {
    const s = withPlan(onDb(), { mode: 'week' })
    const push = routine(s.engine, [], 'Push').routineId
    const pull = routine(s.engine, [], 'Pull').routineId
    const plan = String(planOf(s.engine.view())?.id)
    return { ...s, push, pull, plan }
  }
  const linesOf = (view: RowReader) => proposalCards(view).pending.flatMap((p) => p.changes)
  /** The card's line for one patch, as `editPlan` proposes it. */
  function lineFor(s: ReturnType<typeof planned>, patch: Record<string, unknown>) {
    propose(s, [{ name: 'editPlan', args: { id: s.plan, patch } }])
    return linesOf(s.engine.view()).at(-1)
  }
  /** A proposal made before `editPlan`: it can no longer be proposed, but may still be waiting. */
  function waiting(s: ReturnType<typeof planned>, patch: Record<string, unknown>): RowReader {
    propose(s, [{ name: 'editPlan', args: { id: s.plan, patch: { mode: 'week' } } }])
    const view = s.engine.view()
    return {
      ...view,
      read: view.read.bind(view),
      readArchived: view.readArchived.bind(view),
      list: (table) =>
        table !== 'proposals'
          ? view.list(table)
          : view.list(table).map((row) => ({
              ...row,
              changes: [{ name: 'updatePlan', args: { id: s.plan, patch } }],
            })),
    }
  }

  it('names the weekdays from the first day of the week, and the dates in order', () => {
    const s = planned()
    expect(lineFor(s, { week: { fri: s.pull, tue: null } })).toBe(
      'Schedule change · Tue: Rest day · Fri: Pull',
    )
    const overrides = { '2026-12-30': null, '2026-12-28': 'rest', '2026-12-29': s.push }
    expect(lineFor(s, { overrides })).toBe(
      'Schedule change · Mon 28 Dec: Rest · Tue 29 Dec: Push · Wed 30 Dec: as planned',
    )
  })

  it('names the mode and the rotation in order', () => {
    const s = planned()
    const loop = { routineIds: [s.pull, s.push], passStartedAt: null }
    expect(lineFor(s, { loop, mode: 'rotation' })).toBe(
      'Schedule change · How you train: Rotation · Rotation: Pull, Push',
    )
    expect(lineFor(s, { loop: { routineIds: [], passStartedAt: null } })).toBe(
      'Schedule change · Rotation: no workouts',
    )
  })

  it('names day marks, aims and what Undo can still do', () => {
    const s = planned()
    expect(lineFor(s, { dayMarks: { '2026-12-01': 'unlogged', '2026-11-30': null } })).toBe(
      'Schedule change · Mon 30 Nov: mark cleared · Tue 1 Dec: marked Trained, not logged',
    )
    expect(lineFor(s, { aims: { chest: { days: 1, sets: 12 }, lats: null } })).toBe(
      'Schedule change · Chest aim: 1 day, 12 sets · Lats aim: default',
    )
    expect(lineFor(s, { adjustment: null })).toBe('Schedule change · Adjust ahead: nothing to undo')
    const adjustment = { acceptedAt: CTX.nowIso, replacedOverrides: { '2026-12-01': null } }
    expect(lineFor(s, { adjustment })).toBe('Schedule change · Adjust ahead: can be undone')
  })

  it('names a deleted workout while the phone still holds it, and says so when it does not', () => {
    const s = planned()
    s.engine.mutate('deleteRoutine', { id: s.push })
    expect(lineFor(s, { week: { mon: s.push, tue: newId() } })).toBe(
      'Schedule change · Mon: Push (deleted) · Tue: a deleted workout',
    )
  })

  it('names a workout that the same proposal makes', () => {
    const s = planned()
    const legs = newId()
    propose(s, [
      { name: 'createRoutine', args: { id: legs, name: 'Legs', note: null } },
      { name: 'editPlan', args: { id: s.plan, patch: { week: { sat: legs } } } },
    ])
    expect(linesOf(s.engine.view())[1]).toBe('Schedule change · Sat: Legs')
  })

  it('lists every day, however many, and at most eight fields of another change', () => {
    const s = planned()
    const dates = Array.from({ length: 11 }, (_, i) => `2026-12-${10 + i}`)
    const line = lineFor(s, { overrides: Object.fromEntries(dates.map((d) => [d, 'rest'])) })
    expect(line?.split(' · ')).toHaveLength(12)
    expect(line).toMatch(/Sun 20 Dec: Rest$/)
    const item = {
      id: newId(),
      routineId: s.push,
      position: 0,
      exerciseId: BENCH,
      targetSets: 2,
      reps: { min: 5, max: 5 },
      targetRir: null,
      restSeconds: 120,
      progression: { kind: 'none' },
      note: null,
      group: null,
    }
    propose(s, [{ name: 'addRoutineItem', args: item }])
    expect(linesOf(s.engine.view()).at(-1)).toMatch(/ · and 2 more$/)
  })

  it('an older proposal with a whole week reads the same way', () => {
    const s = planned()
    const week = { mon: s.push, tue: null, wed: null, thu: null, fri: s.pull, sat: null, sun: null }
    expect(linesOf(waiting(s, { week }))).toEqual([
      'Schedule change · Mon: Push · Tue: Rest day · Wed: Rest day · Thu: Rest day · Fri: Pull · Sat: Rest day · Sun: Rest day',
    ])
  })

  it('an older proposal says what it replaces, and rests the weekdays it leaves out', () => {
    const s = planned()
    const fields = {
      overrides: { '2026-12-28': s.push },
      dayMarks: { '2026-12-01': 'missed' },
      aims: { chest: { days: 1 } },
    }
    expect(linesOf(waiting(s, fields))).toEqual([
      'Schedule change · Replaces all set dates · Replaces all day marks · Replaces all aims · Mon 28 Dec: Push · Tue 1 Dec: marked Missed · Chest aim: 1 day',
    ])
    expect(linesOf(waiting(planned(), { overrides: {}, dayMarks: {}, aims: {} }))).toEqual([
      'Schedule change · Replaces all set dates · Replaces all day marks · Replaces all aims · Set dates: none · Day marks: none · Aims: none',
    ])
    const other = planned()
    expect(linesOf(waiting(other, { week: { fri: other.pull } }))).toEqual([
      'Schedule change · Mon: Rest day · Tue: Rest day · Wed: Rest day · Thu: Rest day · Fri: Pull · Sat: Rest day · Sun: Rest day',
    ])
  })
})
