import { describe, expect, it } from 'vitest'
import { type CoachState, coach } from './coach.ts'

// Synthetic athletes only: every history below is made up.
const quiet: CoachState = {
  missedRuns: null,
  liftDaysLastWeek: null,
  hrv: 'unknown',
  runToday: null,
  liftToday: false,
  sleepHours: null,
  body: null,
  runPhase: null,
  runKm: [],
  runKmThisWeek: 0,
  overCapRun: null,
  liftsPlanned: false,
  stalled: [],
}
const fired = (state: Partial<CoachState>) => coach({ ...quiet, ...state })
const triggers = (state: Partial<CoachState>) => fired(state).map((s) => s.trigger)

describe('coach rules (step 8a)', () => {
  it('says nothing when nothing fired', () => {
    expect(coach(quiet)).toEqual([])
    expect(
      triggers({
        hrv: 'inside',
        runToday: 'quality',
        sleepHours: 7.5,
        body: { kind: 'lose', ratePctPerWeek: -0.5 },
        runKm: [30, 30, 30, 30],
        runKmThisWeek: 20,
        liftDaysLastWeek: 2,
      }),
    ).toEqual([])
  })

  it('every suggestion carries a reason and a tagged citation', () => {
    const all = fired({
      missedRuns: { missedRuns: 5, emptyWeek: true },
      liftDaysLastWeek: 0,
      hrv: 'below',
      runToday: 'quality',
      liftToday: true,
      sleepHours: 5,
      body: { kind: 'lose', ratePctPerWeek: -0.5 },
      runPhase: 'build',
      runKm: [20, 20, 22, 24],
      runKmThisWeek: 33,
      overCapRun: { day: '2026-12-01', km: 20, capKm: 17.6 },
      liftsPlanned: true,
      stalled: [{ exerciseId: 'squat', name: 'Squat', consecutiveMisses: 2 }],
    })
    expect(new Set(all.map((s) => s.trigger))).toEqual(
      new Set(['missed-session', 'readiness-swap', 'goal-conflict', 'load-spike', 'stalled-lift']),
    )
    for (const s of all) {
      expect(s.title.length).toBeGreaterThan(0)
      expect(s.reason.length).toBeGreaterThan(0)
      expect(s.citations.length).toBeGreaterThan(0)
      for (const c of s.citations) expect(['E', 'O', 'H', 'F']).toContain(c.tag)
    }
    expect(new Set(all.map((s) => s.id)).size).toBe(all.length)
  })

  describe('missed session', () => {
    it('offers the four choices after more than 3 missed runs or an empty week', () => {
      expect(triggers({ missedRuns: { missedRuns: 3, emptyWeek: false } })).toEqual([])
      const [s] = fired({ missedRuns: { missedRuns: 4, emptyWeek: false } })
      expect(s?.reason).toMatch(/4 planned runs/)
      expect(s?.citations[0]).toMatchObject({ tag: 'F' })
      expect(triggers({ missedRuns: { missedRuns: 1, emptyWeek: true } })).toEqual([
        'missed-session',
      ])
    })
    it('flags a week with no lifting, says only what was done, and is quiet after one session', () => {
      expect(triggers({ liftDaysLastWeek: 1 })).toEqual([])
      expect(triggers({ liftDaysLastWeek: null })).toEqual([])
      const [s] = fired({ liftDaysLastWeek: 0 })
      // The plan keeps no history, so nothing is claimed about what was planned that week.
      expect(s?.reason).toMatch(/^You did no lifting last week\./)
      expect(s?.reason).not.toMatch(/planned/)
      expect(s?.trigger).toBe('missed-session')
      expect(s?.citations[0]).toMatchObject({ tag: 'E' })
    })
  })

  describe('readiness swap', () => {
    it('swaps a quality run to easy when HRV is outside the band either way, never skips', () => {
      for (const hrv of ['below', 'above'] as const) {
        const [s] = fired({ hrv, runToday: 'quality' })
        expect(s?.title).toBe('Swap today’s quality run for an easy run')
        expect(s?.reason).toMatch(/do not skip/i)
      }
      // Inside the band, an unknown band, or a run that is not a quality run: no swap.
      expect(triggers({ hrv: 'inside', runToday: 'quality' })).toEqual([])
      expect(triggers({ hrv: 'unknown', runToday: 'quality' })).toEqual([])
      expect(triggers({ hrv: 'below', runToday: 'easy' })).toEqual([])
    })
    it('never gates lifting on HRV', () => {
      expect(triggers({ hrv: 'below', liftToday: true })).toEqual([])
    })
    it('after a night of 6 hours or less keeps the session and skips max attempts', () => {
      const [lift] = fired({ sleepHours: 6, liftToday: true })
      expect(lift?.reason).toMatch(/keep the session/i)
      expect(lift?.reason).not.toMatch(/don't train|rest day/i)
      const [run] = fired({ sleepHours: 5.5, runToday: 'long' })
      expect(run?.reason).toMatch(/a day later/i)
      expect(triggers({ sleepHours: 6.1, liftToday: true, runToday: 'long' })).toEqual([])
      expect(triggers({ sleepHours: 5 })).toEqual([])
    })
  })

  describe('goal conflict', () => {
    const deficit = { kind: 'lose', ratePctPerWeek: -0.5 } as const
    it('flags a deficit with rising mileage, and names the third goal when lifting is planned', () => {
      const [two] = fired({ body: deficit, runKm: [20, 20, 23, 23], runKmThisWeek: 5 })
      expect(two?.trigger).toBe('goal-conflict')
      expect(two?.reason).not.toMatch(/all three/)
      const [three] = fired({ body: deficit, runPhase: 'build', liftsPlanned: true })
      expect(three?.reason).toMatch(/No trial has tested all three/)
      expect(three?.citations.map((c) => c.tag)).toContain('E')
    })
    it('is quiet with flat mileage, at maintenance or in a surplus', () => {
      expect(triggers({ body: deficit, runKm: [20, 20, 21, 21] })).toEqual([])
      expect(triggers({ body: deficit, runPhase: 'taper', runKm: [40, 40, 30, 20] })).toEqual([])
      expect(
        triggers({ body: { kind: 'maintain', ratePctPerWeek: 0 }, runPhase: 'build' }),
      ).toEqual([])
      expect(triggers({ body: { kind: 'gain', ratePctPerWeek: 0.25 }, runPhase: 'build' })).toEqual(
        [],
      )
      // A recomp set to lose is a deficit too.
      expect(
        triggers({ body: { kind: 'recomp', ratePctPerWeek: -0.25 }, runPhase: 'build' }),
      ).toEqual(['goal-conflict'])
    })
  })

  describe('load spike', () => {
    it('warns when the week is more than 30% over two weeks ago, with the numbers', () => {
      const [s] = fired({ runKm: [20, 20, 20, 21], runKmThisWeek: 26.1 })
      expect(s?.trigger).toBe('load-spike')
      expect(s?.reason).toMatch(/26\.1 km this week against 20\.0 km two to three weeks ago/)
      expect(s?.citations[0]).toMatchObject({ tag: 'O' })
      expect(triggers({ runKm: [20, 20, 20, 22], runKmThisWeek: 24 })).toEqual([])
      // Coming back from a cutback week is not a spike.
      expect(triggers({ runKm: [30, 30, 30, 24], runKmThisWeek: 33 })).toEqual([])
    })
    it('flags a logged run over 110% of the longest run of the prior 30 days', () => {
      const [s] = fired({ overCapRun: { day: '2026-12-01', km: 20, capKm: 17.6 } })
      expect(s?.reason).toMatch(/20\.0 km.*17\.6 km/)
      expect(s?.id).toBe('load-spike:run:2026-12-01')
    })
    it('words distances the way the caller shows them', () => {
      const miles = { distance: (km: number) => `${(km / 1.609344).toFixed(1)} mi` }
      const state = { ...quiet, runKm: [20, 20, 20, 21], runKmThisWeek: 26.1 }
      expect(coach(state, miles)[0]?.reason).toMatch(/16\.2 mi this week against 12\.4 mi/)
      expect(JSON.stringify(coach(state, miles))).not.toMatch(/\d km/)
    })
    it('has no acute-to-chronic ratio anywhere', () => {
      const text = JSON.stringify(
        fired({ runKm: [20, 20, 20, 21], runKmThisWeek: 40 }),
      ).toLowerCase()
      expect(text).not.toMatch(/acute|chronic|acwr/)
    })
  })

  describe('stalled lift', () => {
    it('names a lift below its minimum two sessions running, and suggests a look, not a number', () => {
      expect(
        triggers({ stalled: [{ exerciseId: 'a', name: 'Squat', consecutiveMisses: 1 }] }),
      ).toEqual([])
      const [s] = fired({ stalled: [{ exerciseId: 'a', name: 'Squat', consecutiveMisses: 2 }] })
      expect(s?.title).toBe('Squat has stalled')
      expect(s?.reason).toMatch(/2 sessions in a row/)
      expect(s?.reason).not.toMatch(/\d+ ?(%|kg|lb)/)
      expect(s?.citations[0]?.tag).toBe('H')
    })
  })

  it('is deterministic and ordered: today first, then the week, then the block', () => {
    const state = {
      ...quiet,
      hrv: 'below' as const,
      runToday: 'quality' as const,
      missedRuns: { missedRuns: 5, emptyWeek: false },
      stalled: [{ exerciseId: 'a', name: 'Squat', consecutiveMisses: 3 }],
    }
    expect(coach(state)).toEqual(coach(state))
    expect(coach(state).map((s) => s.trigger)).toEqual([
      'readiness-swap',
      'missed-session',
      'stalled-lift',
    ])
  })
})
