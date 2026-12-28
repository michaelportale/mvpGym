import { addDays, planVersionRow } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { withPlan } from '../plan/plan-fixtures.ts'
import { writePlan } from '../plan/schedule-model.ts'
import {
  BENCH,
  onDb as bare,
  history,
  newId,
  routine,
  type Session,
  SQUAT,
  withSettings,
} from '../train/train-fixtures.ts'
import {
  kmFrom,
  makePlan,
  planStart,
  type RunCtx,
  replanForGoal,
  runningRows,
  runPlanView,
  runsOf,
  skipMissed,
  todayRuns,
} from './run-plan-model.ts'

const deps = { newId }
// Wednesday 25 November 2026; the week starts Monday 23 November. The fixture clock reads
// 5 December, and a session cannot be logged after it.
const ctxOn = (today: string): RunCtx => ({
  today,
  nowIso: `${today}T12:00:00.000+00:00`,
  offsetMinutes: 0,
})
const CTX = ctxOn('2026-11-25')
const onDb = (settings: Record<string, unknown> = {}) => withSettings(bare(), settings)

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
/** Four weeks of running before 23 November: 16 km long runs, 32 km weeks. */
function runner(s: Session) {
  for (const weekStart of ['2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16']) {
    run(s, addDays(weekStart, 1), 8)
    run(s, addDays(weekStart, 3), 8)
    run(s, addDays(weekStart, 6), 16)
  }
}
function goal(s: Session, fields: Record<string, unknown>) {
  const id = newId()
  s.engine.mutate('createGoal', { id, ...fields })
  return id
}
const versions = (s: Session) =>
  s.engine
    .view()
    .list('plan_versions')
    .map((row) => planVersionRow.parse(row))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))

describe('running plan model (step 7d)', () => {
  it('reads runs with a distance, on their local day', () => {
    const s = onDb()
    run(s, '2026-12-01', 8)
    s.engine.mutate('logCardioSession', {
      id: newId(),
      source: 'gym',
      sport: 'walk',
      startedAt: '2026-12-02T07:00:00.000+00:00',
      endedAt: '2026-12-02T07:30:00.000+00:00',
      durationS: 1800,
      machine: 'treadmill',
    })
    expect(runsOf(s.engine.view(), 0)).toEqual([{ day: '2026-12-01', km: 8 }])
  })

  it('starts from the history: longest run of 30 days, weekly average and usual runs a week', () => {
    const s = onDb()
    runner(s)
    const id = goal(s, { kind: 'marathon', eventDate: '2027-02-21' })
    expect(planStart(s.engine.view(), CTX, id)).toEqual({
      longestKm: 16,
      weeklyKm: 32,
      runsPerWeek: 3,
      fromHistory: true,
    })
  })

  it('makes a marathon plan, stores it as a version and shows the weeks', () => {
    const s = onDb()
    runner(s)
    const id = goal(s, { kind: 'marathon', eventDate: '2027-02-21' })
    expect(runPlanView(s.engine.view(), CTX, id)).toMatchObject({ status: 'none' })
    expect(runningRows(s.engine.view(), CTX)).toEqual([
      { goalId: id, title: 'Marathon', detail: 'No plan yet' },
    ])
    const made = makePlan(s.engine, CTX, id, 'created', {}, deps)
    expect(made.status).toBe('saved')
    const [version] = versions(s)
    expect(version).toMatchObject({
      goalId: id,
      cause: 'created',
      kind: 'marathon',
      eventDate: '2027-02-21',
      startLongestKm: 16,
      startWeeklyKm: 32,
      runsPerWeek: 3,
      finishOnly: false,
    })
    const shown = runPlanView(s.engine.view(), CTX, id)
    if (shown.status !== 'planned') throw new Error('expected a plan')
    expect(shown.headline).toBe('Week 1 of 13 · Build')
    expect(shown.weeks).toHaveLength(13)
    expect(shown.weeks[0]).toMatchObject({
      title: 'Week 1 · from 23 Nov 2026',
      detail: '35.2 km in 3 runs · long run 17.6 km',
      current: true,
    })
    expect(shown.weeks[12]?.notes).toContain('Race: 42.2 km on 21 Feb 2027')
    expect(shown.confidence).toMatch(/rules of thumb/i)
    expect(runningRows(s.engine.view(), CTX)[0]?.detail).toBe('Week 1 of 13 · Build')
  })

  it('shows miles on a lb account', () => {
    const s = onDb({ unit: 'lb' })
    runner(s)
    const id = goal(s, { kind: 'marathon', eventDate: '2027-02-21' })
    makePlan(s.engine, CTX, id, 'created', {}, deps)
    const shown = runPlanView(s.engine.view(), CTX, id)
    if (shown.status !== 'planned') throw new Error('expected a plan')
    expect(shown.weeks[0]?.detail).toBe('21.9 mi in 3 runs · long run 10.9 mi')
  })

  it('asks for a start when there is no run in 30 days, and takes the answer', () => {
    const s = onDb()
    const id = goal(s, { kind: 'base', ceilingMiles: 25 })
    expect(planStart(s.engine.view(), CTX, id)).toMatchObject({
      longestKm: null,
      weeklyKm: null,
      fromHistory: false,
    })
    expect(makePlan(s.engine, CTX, id, 'created', {}, deps).status).toBe('needs-start')
    expect(
      makePlan(s.engine, CTX, id, 'created', { longestKm: 5, weeklyKm: 12, runsPerWeek: 3 }, deps)
        .status,
    ).toBe('saved')
    const [version] = versions(s)
    expect(version).toMatchObject({ kind: 'base', eventDate: null, startLongestKm: 5 })
    // The ceiling is the owner's 25 miles, in km.
    expect(Math.max(...(version?.weeks ?? []).map((w) => w.km))).toBeLessThanOrEqual(40.3)
  })

  it('plans slower growth after an injury or a restart', () => {
    const s = onDb({
      profile: {
        sex: null,
        birthYear: null,
        heightCm: null,
        maxHr: null,
        injuryLast12Months: true,
        restartingRunning: null,
      },
    })
    runner(s)
    const id = goal(s, { kind: 'base', ceilingMiles: 30 })
    makePlan(s.engine, CTX, id, 'created', {}, deps)
    expect(versions(s)[0]).toMatchObject({ conservative: true })
    expect(versions(s)[0]?.weeks[0]?.km).toBeCloseTo(33.6, 1)
  })

  it('never compresses a race that is too close: it offers finish-only, shorter or later', () => {
    const s = onDb()
    runner(s)
    const id = goal(s, { kind: 'marathon', eventDate: '2027-01-03' })
    const made = makePlan(s.engine, CTX, id, 'created', {}, deps)
    if (made.status !== 'too-close') throw new Error('expected too close')
    expect(made.lines[0]).toBe('A full plan needs 13 weeks. This race is 6 weeks away.')
    expect(made.finishOnly).toMatch(/longest run before the race would be 21\.2 km/)
    expect(made.shorter.map((kind) => kind.id)).toEqual(['half', '10k', '5k'])
    expect(made.later).toMatch(/15 Feb 2027/)
    expect(versions(s)).toEqual([])
    // Choosing finish-only stores that plan, marked as such.
    expect(makePlan(s.engine, CTX, id, 'finish-only', {}, deps).status).toBe('saved')
    expect(versions(s)[0]).toMatchObject({ cause: 'finish-only', finishOnly: true })
    const shown = runPlanView(s.engine.view(), CTX, id)
    if (shown.status !== 'planned') throw new Error('expected a plan')
    expect(shown.notes[0]).toMatch(/longest run before the race is 21\.2 km; the race is 42\.2 km/)
  })

  it('does not plan a kind with no rule', () => {
    const s = onDb()
    runner(s)
    const id = goal(s, { kind: 'ultra', eventDate: '2027-09-01' })
    expect(makePlan(s.engine, CTX, id, 'created', {}, deps).status).toBe('unsupported')
    expect(runPlanView(s.engine.view(), CTX, id)).toMatchObject({ status: 'unsupported' })
  })

  it('rebuilds when the race date changes and keeps the previous version', () => {
    const s = onDb()
    runner(s)
    const id = goal(s, { kind: 'marathon', eventDate: '2027-02-21' })
    makePlan(s.engine, CTX, id, 'created', {}, deps)
    s.engine.mutate('updateGoal', { id, patch: { eventDate: '2027-03-21' } })
    const stale = runPlanView(s.engine.view(), CTX, id)
    expect(stale.status === 'planned' && stale.stale).toBe(true)
    expect(replanForGoal(s.engine, ctxOn('2026-11-26'), id, deps).status).toBe('saved')
    const all = versions(s)
    expect(all.map((v) => [v.cause, v.eventDate])).toEqual([
      ['created', '2027-02-21'],
      ['date-changed', '2027-03-21'],
    ])
    const shown = runPlanView(s.engine.view(), ctxOn('2026-11-26'), id)
    expect(shown.status === 'planned' && shown.stale).toBe(false)
    expect(shown.status === 'planned' && shown.weeks).toHaveLength(17)
    // Nothing to do when the plan already matches the goal.
    expect(replanForGoal(s.engine, ctxOn('2026-11-26'), id, deps).status).toBe('unchanged')
    expect(versions(s)).toHaveLength(2)
  })

  it("places this week's runs around the lifting days", () => {
    let s = onDb()
    runner(s)
    const legs = routine(s.engine, [{ exerciseId: SQUAT }], 'Legs').routineId
    const push = routine(s.engine, [{ exerciseId: BENCH }], 'Push').routineId
    s = withPlan(s, {
      mode: 'week',
      week: { mon: legs, tue: push, wed: null, thu: legs, fri: push, sat: null, sun: null },
    })
    const id = goal(s, { kind: 'marathon', eventDate: '2027-02-21' })
    const monday = ctxOn('2026-11-23')
    makePlan(s.engine, monday, id, 'created', {}, deps)
    const shown = runPlanView(s.engine.view(), monday, id)
    if (shown.status !== 'planned') throw new Error('expected a plan')
    expect(shown.thisWeek.map((r) => r.title)).toEqual([
      'Wed 25 Nov · Quality run 8.8 km',
      'Sat 28 Nov · Easy run 8.8 km',
      'Sun 29 Nov · Long run 17.6 km',
    ])
    // The long run is two days after Thursday's legs; nothing is on a leg day or the day after.
    expect(shown.thisWeek[0]?.notes).toEqual([
      'Tomorrow is a leg day: leave at least 8 hours before lifting, 24 is better.',
      'Heavy legs two days before: a key run is better kept 48 hours clear when you can.',
    ])
    expect(shown.thisWeek[2]?.notes).toEqual([])
    expect(todayRuns(s.engine.view(), ctxOn('2026-11-25'))).toMatchObject({
      title: 'Marathon plan · week 1 of 13',
      lines: ['Today: Quality run 8.8 km', 'Sat: Easy run 8.8 km', 'Sun: Long run 17.6 km'],
    })
  })

  it('does not keep runs clear of a leg day already trained before its date', () => {
    let s = onDb()
    runner(s)
    const legs = routine(s.engine, [{ exerciseId: SQUAT }], 'Legs').routineId
    s = withPlan(s, {
      mode: 'rotation',
      loop: { routineIds: [legs], passStartedAt: '2026-11-23T00:00:00+00:00' },
      overrides: { '2026-11-26': legs },
      adjustment: {
        acceptedAt: '2026-11-23T08:00:00+00:00',
        replacedOverrides: { '2026-11-26': null },
      },
    })
    const id = goal(s, { kind: 'marathon', eventDate: '2027-02-21' })
    makePlan(s.engine, CTX, id, 'created', {}, deps)
    const notes = () => {
      const shown = runPlanView(s.engine.view(), CTX, id)
      if (shown.status !== 'planned') throw new Error('expected a plan')
      return shown.thisWeek.flatMap((r) => r.notes).filter((note) => /leg/i.test(note))
    }
    expect(notes()).not.toEqual([])
    history(s.engine, legs, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], '2026-11-24')
    expect(notes()).toEqual([])
  })

  it('keeps the quality run a day clear of legs trained before their date', () => {
    const planned = (session: 'legs' | 'mixed' | 'push') => {
      let s = onDb()
      runner(s)
      const legs = routine(s.engine, [{ exerciseId: SQUAT }], 'Legs').routineId
      s = withPlan(s, {
        mode: 'rotation',
        loop: { routineIds: [legs], passStartedAt: '2026-11-22T00:00:00+00:00' },
        overrides: { '2026-11-25': legs },
        adjustment: {
          acceptedAt: '2026-11-22T08:00:00+00:00',
          replacedOverrides: { '2026-11-25': null },
        },
      })
      const id = goal(s, { kind: 'marathon', eventDate: '2027-02-21' })
      makePlan(s.engine, CTX, id, 'created', {}, deps)
      const day = '2026-11-24'
      const squat = { exerciseId: SQUAT, kg: 100, reps: 5 }
      const bench = { exerciseId: BENCH, kg: 60, reps: 5 }
      if (session === 'legs') history(s.engine, legs, [squat], day)
      // A second workout that day, without legs, does not hide them.
      if (session === 'mixed') {
        history(s.engine, legs, [squat], day)
        history(s.engine, null, [bench], day)
      }
      // The Legs routine with other exercises done in it: no leg work.
      if (session === 'push') history(s.engine, legs, [bench], day)
      const shown = runPlanView(s.engine.view(), CTX, id)
      if (shown.status !== 'planned') throw new Error('expected a plan')
      return shown.thisWeek.map((r) => `${r.kind} ${r.day}`)
    }
    const clear = ['easy 2026-11-25', 'quality 2026-11-27', 'long 2026-11-29']
    expect(planned('legs')).toEqual(clear)
    expect(planned('mixed')).toEqual(clear)
    expect(planned('push')).toContain('quality 2026-11-25')
  })

  it('says the lifting has no fixed days until a date is set, whatever was trained', () => {
    let s = onDb()
    runner(s)
    const push = routine(s.engine, [{ exerciseId: BENCH }], 'Push').routineId
    const legs = routine(s.engine, [{ exerciseId: SQUAT }], 'Legs').routineId
    s = withPlan(s, {
      mode: 'rotation',
      loop: { routineIds: [push, legs], passStartedAt: '2026-11-22T00:00:00+00:00' },
    })
    const id = goal(s, { kind: 'marathon', eventDate: '2027-02-21' })
    makePlan(s.engine, CTX, id, 'created', {}, deps)
    history(s.engine, push, [{ exerciseId: BENCH, kg: 60, reps: 5 }], '2026-11-23')
    const says = () => {
      const shown = runPlanView(s.engine.view(), CTX, id)
      if (shown.status !== 'planned') throw new Error('expected a plan')
      return shown.notes.some((note) => note.includes('no fixed days'))
    }
    expect(says()).toBe(true)
    writePlan(s.engine, () => ({ overrides: { '2026-11-27': legs } }))
    expect(says()).toBe(false)
  })

  it('reads a trained leg day on the local day, but not one under way or stamped ahead', () => {
    const planned = (startedAt: string, endedAt: string | null) => {
      let s = onDb()
      runner(s)
      s = withPlan(s, { mode: 'rotation' })
      const id = goal(s, { kind: 'marathon', eventDate: '2027-02-21' })
      const ctx: RunCtx = {
        today: '2026-11-25',
        nowIso: '2026-11-25T12:00:00.000-05:00',
        offsetMinutes: -300,
      }
      makePlan(s.engine, ctx, id, 'created', {}, deps)
      const workoutId = history(s.engine, null, [{ exerciseId: SQUAT, kg: 100, reps: 5 }])
      s.engine.mutate('updateWorkout', { id: workoutId, patch: { startedAt, endedAt } })
      const shown = runPlanView(s.engine.view(), ctx, id)
      if (shown.status !== 'planned') throw new Error('expected a plan')
      return shown.thisWeek.find((r) => r.kind === 'quality')?.day
    }
    // 02:00 UTC on Wednesday is Tuesday evening at UTC-5.
    expect(planned('2026-11-25T02:00:00Z', '2026-11-25T03:00:00Z')).toBe('2026-11-27')
    expect(planned('2026-11-25T02:00:00Z', null)).toBe('2026-11-25')
    expect(planned('2026-11-25T18:00:00Z', '2026-11-25T19:00:00Z')).toBe('2026-11-25')
  })

  it('takes a run already done this week off the list, and caps the rest at 110% of what was run', () => {
    const s = onDb()
    // The last four weeks topped out at 15 km, not the 16 the plan started from.
    for (const weekStart of ['2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16']) {
      run(s, addDays(weekStart, 1), 8)
      run(s, addDays(weekStart, 6), 15)
    }
    const id = goal(s, { kind: 'marathon', eventDate: '2027-02-21' })
    makePlan(s.engine, CTX, id, 'created', { longestKm: 16, weeklyKm: 32, runsPerWeek: 3 }, deps)
    run(s, '2026-11-24', 8.5)
    const shown = runPlanView(s.engine.view(), CTX, id)
    if (shown.status !== 'planned') throw new Error('expected a plan')
    expect(shown.thisWeek).toHaveLength(2)
    const long = shown.thisWeek.find((r) => r.title.includes('Long run'))
    expect(long?.title).toMatch(/Long run 16\.5 km$/)
    expect(long?.notes.join(' ')).toMatch(/planned 17\.6 km.*110%/i)
  })

  it('offers a choice after missed training, and skipping records it', () => {
    const s = onDb()
    runner(s)
    const id = goal(s, { kind: 'marathon', eventDate: '2027-02-21' })
    makePlan(s.engine, CTX, id, 'created', {}, deps)
    // Two weeks pass with one run.
    run(s, '2026-11-28', 10)
    const later = ctxOn('2026-12-08')
    const shown = runPlanView(s.engine.view(), later, id)
    if (shown.status !== 'planned') throw new Error('expected a plan')
    expect(shown.missed).toEqual({
      // The week the plan was made in is not held against it: it was already under way.
      line: 'You missed 3 planned runs in the last two weeks, with a week of no running.',
      options: ['skip', 'rebuild', 'extend', 'restart'],
    })
    expect(skipMissed(s.engine, later, id, deps).status).toBe('saved')
    expect(versions(s).map((v) => v.cause)).toEqual(['created', 'skipped'])
    const after = runPlanView(s.engine.view(), later, id)
    expect(after.status === 'planned' && after.missed).toBe(null)
    // Rebuilding to the same date no longer fits: two weeks are gone, and nothing is compressed.
    const rebuilt = makePlan(s.engine, later, id, 'rebuilt', {}, deps)
    expect(rebuilt.status === 'too-close' && rebuilt.lines[0]).toBe(
      'A full plan needs 13 weeks. This race is 11 weeks away.',
    )
    expect(versions(s)).toHaveLength(2)
  })

  it('shows the race on its day and keeps race day free of runs', () => {
    const s = onDb()
    runner(s)
    const id = goal(s, { kind: '5k', eventDate: '2026-12-06' })
    makePlan(s.engine, CTX, id, 'created', {}, deps)
    const shown = runPlanView(s.engine.view(), ctxOn('2026-11-30'), id)
    if (shown.status !== 'planned') throw new Error('expected a plan')
    expect(shown.headline).toBe('Week 2 of 2 · Taper')
    expect(shown.thisWeek.at(-1)?.title).toBe('Sun 6 Dec · Race 5.0 km')
    expect(shown.thisWeek.filter((row) => row.day === '2026-12-06')).toHaveLength(1)
    expect(shown.thisWeek).toHaveLength(4)
    // No run is called long in race week.
    expect(shown.thisWeek.some((row) => row.title.includes('Long run'))).toBe(false)
    expect(shown.notes.join(' ')).toMatch(/last heavy leg session/i)
  })

  it('does not stack runs when the week has fewer days left than runs', () => {
    const s = onDb()
    runner(s)
    const id = goal(s, { kind: 'marathon', eventDate: '2027-02-21' })
    makePlan(s.engine, ctxOn('2026-11-23'), id, 'created', {}, deps)
    const shown = runPlanView(s.engine.view(), ctxOn('2026-11-28'), id)
    if (shown.status !== 'planned') throw new Error('expected a plan')
    expect(shown.thisWeek.map((row) => row.day)).toEqual(['2026-11-28', '2026-11-29'])
    expect(shown.thisWeek.map((row) => row.what).sort()).toEqual([
      'Long run 17.6 km',
      'Quality run 8.8 km',
    ])
    expect(shown.thisWeekNote).toBe('1 planned run no longer fits this week.')
  })

  it('plans again when the base ceiling drops below the plan', () => {
    const s = onDb()
    runner(s)
    const id = goal(s, { kind: 'base', ceilingMiles: 35 })
    makePlan(s.engine, CTX, id, 'created', {}, deps)
    s.engine.mutate('updateGoal', { id, patch: { ceilingMiles: 15 } })
    const stale = runPlanView(s.engine.view(), CTX, id)
    expect(stale.status === 'planned' && stale.stale).toBe(true)
    expect(replanForGoal(s.engine, CTX, id, deps).status).toBe('saved')
    const all = versions(s)
    expect(all.map((v) => v.cause)).toEqual(['created', 'rebuilt'])
    expect(Math.max(...(all[1]?.weeks ?? []).map((w) => w.km))).toBeLessThanOrEqual(24.2)
  })

  it("holds a run to 110% of the longest run of the 30 days before the run's own day", () => {
    const s = onDb()
    // One 20 km run 29 days ago, 8 km runs since: by Sunday the 20 km is out of the window.
    run(s, '2026-10-27', 20)
    for (const day of ['2026-11-03', '2026-11-10', '2026-11-17']) run(s, day, 8)
    const id = goal(s, { kind: 'base', ceilingMiles: 35 })
    makePlan(s.engine, CTX, id, 'created', { runsPerWeek: 2 }, deps)
    expect(versions(s)[0]?.startLongestKm).toBe(20)
    const shown = runPlanView(s.engine.view(), CTX, id)
    if (shown.status !== 'planned') throw new Error('expected a plan')
    const long = shown.thisWeek.find((row) => row.day === '2026-11-29')
    expect(long?.what).toBe('Long run 8.8 km')
    expect(long?.notes[0]).toMatch(/held to 110%/)
  })

  it('trusts a typed start for 30 days, then shows no runs until the owner says where they are', () => {
    const s = onDb()
    const id = goal(s, { kind: 'base', ceilingMiles: 25 })
    makePlan(s.engine, CTX, id, 'created', { longestKm: 5, weeklyKm: 12, runsPerWeek: 3 }, deps)
    const first = runPlanView(s.engine.view(), CTX, id)
    if (first.status !== 'planned') throw new Error('expected a plan')
    expect(first.thisWeek).toHaveLength(3)
    expect(
      Math.max(...first.thisWeek.map((row) => Number(row.what.match(/([\d.]+) km/)?.[1]))),
    ).toBe(5.5)
    // Six weeks later, nothing logged: carrying on does not bring the old distances back.
    const later = ctxOn('2027-01-06')
    skipMissed(s.engine, later, id, deps)
    const shown = runPlanView(s.engine.view(), later, id)
    if (shown.status !== 'planned') throw new Error('expected a plan')
    expect(shown.thisWeek).toEqual([])
    expect(shown.thisWeekNote).toMatch(/No run in the last 30 days/)
    expect(todayRuns(s.engine.view(), later)?.lines[0]).toMatch(/No run in the last 30 days/)
  })

  it('asks for a start when the only recent run is under 1 km', () => {
    const s = onDb()
    run(s, '2026-11-20', 0.4)
    const id = goal(s, { kind: 'base', ceilingMiles: 25 })
    expect(makePlan(s.engine, CTX, id, 'created', {}, deps).status).toBe('needs-start')
  })

  it('does not plan a race more than two years away', () => {
    const s = onDb()
    runner(s)
    const id = goal(s, { kind: '5k', eventDate: '2030-12-01' })
    const made = makePlan(s.engine, CTX, id, 'created', {}, deps)
    expect(made).toEqual({
      status: 'too-far',
      line: 'This race is more than two years away. Plan a running base until then; a plan for the race can start in the week of 4 Dec 2028.',
    })
    expect(versions(s)).toEqual([])
  })

  it('takes a typed distance in the account unit, from 1 km up', () => {
    expect(kmFrom('10', 'kg')).toBe(10)
    expect(kmFrom('10', 'lb')).toBeCloseTo(16.09, 2)
    expect(kmFrom('0.5', 'kg')).toBe(null)
    expect(kmFrom('abc', 'kg')).toBe(null)
    expect(kmFrom('', 'kg')).toBe(null)
  })

  it('warns when this week is more than 30% over two weeks ago', () => {
    const s = onDb()
    runner(s)
    const id = goal(s, { kind: 'base', ceilingMiles: 35 })
    makePlan(s.engine, CTX, id, 'created', {}, deps)
    run(s, '2026-11-23', 20)
    run(s, '2026-11-24', 22.5)
    const shown = runPlanView(s.engine.view(), CTX, id)
    expect(shown.status === 'planned' && shown.growth).toMatch(/more than 30%/)
  })
})
