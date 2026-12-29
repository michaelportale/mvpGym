import { describe, expect, it } from 'vitest'
import {
  canPlanRuns,
  growthFlag,
  leadTime,
  longRunCapKm,
  longRunRuleBreak,
  missedTraining,
  type PlanInput,
  type PlanWeek,
  planRuns,
  runState,
} from './run-plan.ts'
import { addDays } from './schedule.ts'

const TODAY = '2026-12-09' // a Wednesday; the week starts Monday 2026-12-07
const base = (over: Partial<PlanInput> = {}): PlanInput => ({
  today: TODAY,
  weekStart: 'monday',
  goal: { kind: 'base', ceilingKm: 40 },
  longestKm: 10,
  weeklyKm: 20,
  runsPerWeek: 3,
  conservative: false,
  ...over,
})
const event = (kind: string, weeksAway: number, over: Partial<PlanInput> = {}): PlanInput =>
  base({
    goal: { kind, eventDate: addDays('2026-12-13', 7 * weeksAway) },
    longestKm: 16,
    weeklyKm: 32,
    ...over,
  })
const weeksOf = (input: PlanInput): PlanWeek[] => {
  const plan = planRuns(input)
  if (plan.status !== 'planned') throw new Error(`not planned: ${plan.status}`)
  return plan.weeks
}
/** The rule itself: no run over 110% of the longest run of the prior 30 days. */
function obeys110(weeks: readonly PlanWeek[], historyLongestKm: number): boolean {
  return weeks.every((week, k) => {
    const prior = [
      ...(k <= 3 ? [historyLongestKm] : []),
      ...weeks.slice(Math.max(0, k - 4), k).map((w) => w.longKm),
    ]
    const cap = 1.1 * Math.max(...prior)
    return week.runs.every((run) => run.km <= cap + 1e-9)
  })
}

describe('lead time from the 110% rule', () => {
  it('16 km to a 32 km long run is 13 weeks with cutbacks and a marathon taper', () => {
    expect(leadTime(16, 32, 3)).toEqual({ longRuns: 8, cutbacks: 2, taperWeeks: 3, weeks: 13 })
  })

  it('10 km to 32 km is 20 weeks', () => {
    expect(leadTime(10, 32, 3)).toEqual({ longRuns: 13, cutbacks: 4, taperWeeks: 3, weeks: 20 })
  })

  it('needs no long-run steps when the long run is already there', () => {
    expect(leadTime(32, 32, 3)).toMatchObject({ longRuns: 0, cutbacks: 0, weeks: 3 })
    expect(leadTime(35, 32, 3)).toMatchObject({ longRuns: 0, weeks: 3 })
  })

  it('refuses a longest run of zero: the rule has nothing to multiply', () => {
    expect(() => leadTime(0, 32, 3)).toThrow(RangeError)
  })
})

describe('the long-run cap from what was actually run', () => {
  const runs = [
    { day: '2026-11-05', km: 30 },
    { day: '2026-11-20', km: 14 },
    { day: '2026-12-01', km: 12 },
  ]
  it('is 110% of the longest run of the prior 30 days', () => {
    expect(longRunCapKm(runs, '2026-12-09')).toBeCloseTo(15.4, 10)
    // 34 days ago is outside the window; 30 days ago is inside.
    expect(longRunCapKm(runs, '2026-12-05')).toBeCloseTo(33, 10)
  })
  it('is unknown with no run in the window', () => {
    expect(longRunCapKm(runs, '2027-02-01')).toBeNull()
    expect(longRunCapKm([], TODAY)).toBeNull()
  })
})

describe('what the history says about now', () => {
  it('reads the longest run of 30 days and the average of the last 4 full weeks', () => {
    const runs = [
      { day: '2026-11-10', km: 8 },
      { day: '2026-11-12', km: 12 },
      { day: '2026-11-18', km: 10 },
      { day: '2026-11-25', km: 10 },
      { day: '2026-12-02', km: 14 },
      { day: '2026-12-08', km: 5 }, // this week: not a full week yet
      { day: '2026-10-01', km: 40 },
    ]
    expect(runState(runs, TODAY, 'monday')).toEqual({ longestKm: 14, weeklyKm: 13.5, runs30: 6 })
  })
  it('is empty with no run in 30 days, so the owner is asked instead of guessed at', () => {
    expect(runState([{ day: '2026-10-01', km: 40 }], TODAY, 'monday')).toEqual({
      longestKm: null,
      weeklyKm: null,
      runs30: 0,
    })
  })
})

describe('no-event base plan', () => {
  it('grows 10% a week, cuts back every fourth week, and stops at the ceiling', () => {
    const weeks = weeksOf(base())
    expect(weeks).toHaveLength(12)
    expect(weeks.map((w) => w.km)).toEqual([
      22, 24.2, 26.6, 21.3, 29.3, 32.2, 35.4, 28.3, 39, 40, 40, 32,
    ])
    expect(weeks.map((w) => w.cutback)).toEqual([
      false,
      false,
      false,
      true,
      false,
      false,
      false,
      true,
      false,
      false,
      false,
      true,
    ])
    expect(weeks.every((w) => w.phase === 'base')).toBe(true)
    expect(weeks.every((w) => w.km <= 40)).toBe(true)
  })

  it('never plans a run over 110% of the longest run of the prior 30 days', () => {
    for (const input of [base(), base({ longestKm: 5, weeklyKm: 30 }), base({ runsPerWeek: 2 })])
      expect(obeys110(weeksOf(input), input.longestKm ?? 0)).toBe(true)
  })

  it('grows at half the rate after an injury or a restart', () => {
    const weeks = weeksOf(base({ conservative: true }))
    expect(weeks.slice(0, 3).map((w) => w.km)).toEqual([21, 22.1, 23.2])
  })

  it('starts at the ceiling when the owner already runs more than it', () => {
    const weeks = weeksOf(base({ weeklyKm: 50, longestKm: 18, runsPerWeek: 4 }))
    expect(weeks[0]?.km).toBe(40)
  })

  it('says so when the 110% rule will not let the asked number of runs carry the volume', () => {
    // 30 km a week in runs of 5 km cannot be done in 3 runs without a run over 5.5 km.
    const plan = planRuns(base({ longestKm: 5, weeklyKm: 30 }))
    if (plan.status !== 'planned') throw new Error('expected a plan')
    expect(plan.weeks[0]?.runs.map((r) => r.km)).toEqual([5.5, 5.5, 5.5])
    expect(plan.flags).toContain('runs-capped')
    // And a plan left with one run a week says that two keep fitness.
    const one = planRuns(base({ longestKm: 14, weeklyKm: 13.5 }))
    expect(one.status === 'planned' && one.flags).toContain('under-two-runs')
  })

  it('plans one long run and easy runs, with at most one quality session and 80% easy', () => {
    const [first] = weeksOf(base())
    expect(first?.runs.map((r) => r.kind)).toEqual(['long', 'easy', 'easy'])
    expect(first?.runs[0]?.km).toBe(11)
    expect(first?.runs.reduce((sum, r) => sum + r.km, 0)).toBeCloseTo(22, 6)
    expect(first).toMatchObject({ quality: 0, easyShare: 0.8 })
    const [withQuality] = weeksOf(base({ quality: true }))
    expect(withQuality?.runs.map((r) => r.kind)).toEqual(['long', 'quality', 'easy'])
    expect(withQuality?.quality).toBe(1)
    // Two runs a week leave no room for a quality session.
    expect(weeksOf(base({ quality: true, runsPerWeek: 2 }))[0]?.quality).toBe(0)
  })

  it('asks for a starting point when there is no recent run', () => {
    expect(planRuns(base({ longestKm: null, weeklyKm: null }))).toEqual({
      status: 'needs-start',
    })
  })
})

describe('event plan, built backward from the race', () => {
  it('a marathon 13 weeks out from a 16 km long run fits exactly: build, then taper', () => {
    const weeks = weeksOf(event('marathon', 12))
    expect(weeks).toHaveLength(13)
    expect(weeks.map((w) => w.phase)).toEqual([
      ...Array(10).fill('build'),
      'taper',
      'taper',
      'taper',
    ])
    expect(weeks.map((w) => w.longKm).slice(0, 10)).toEqual([
      17.6, 19.3, 21.2, 16.9, 23.3, 25.6, 28.1, 22.4, 30.9, 32,
    ])
    expect(weeks.at(-1)?.race).toEqual({ day: '2027-03-07', km: 42.195 })
    expect(obeys110(weeks, 16)).toBe(true)
  })

  it('tapers volume by 41 to 60% of the peak week and keeps the number of runs', () => {
    const weeks = weeksOf(event('marathon', 12))
    const peak = Math.max(...weeks.map((w) => w.km))
    const taper = weeks.filter((w) => w.phase === 'taper')
    for (const week of taper) {
      const cut = 1 - week.km / peak
      expect(cut).toBeGreaterThanOrEqual(0.41 - 1e-9)
      expect(cut).toBeLessThanOrEqual(0.6 + 1e-9)
      expect(week.runs).toHaveLength(3)
    }
    expect(taper.map((w) => w.km)).toEqual([...taper.map((w) => w.km)].sort((a, b) => b - a))
  })

  it('spends spare weeks holding the peak, then on base at the start', () => {
    const weeks = weeksOf(event('marathon', 17))
    expect(weeks).toHaveLength(18)
    expect(weeks.map((w) => w.phase)).toEqual([
      ...Array(3).fill('base'),
      ...Array(10).fill('build'),
      'peak',
      'peak',
      'taper',
      'taper',
      'taper',
    ])
    // Base holds the long run; peak repeats the target.
    expect(weeks.slice(0, 3).map((w) => w.longKm)).toEqual([16, 16, 16])
    expect(weeks.slice(13, 15).map((w) => w.longKm)).toEqual([32, 32])
    expect(obeys110(weeks, 16)).toBe(true)
  })

  it('keeps strength in every week, one session a week in peak and taper, never zero', () => {
    const weeks = weeksOf(event('marathon', 17))
    for (const week of weeks) expect(week.strength.min).toBeGreaterThanOrEqual(1)
    expect(weeks.at(-1)?.strength).toEqual({ min: 1, max: 1 })
    expect(weeks[0]?.strength).toEqual({ min: 2, max: 3 })
  })

  it('aims a race with no stated peak long run at the race distance', () => {
    const weeks = weeksOf(event('10k', 8, { longestKm: 6, weeklyKm: 15 }))
    expect(Math.max(...weeks.map((w) => w.longKm))).toBe(10)
    expect(weeks.at(-1)?.phase).toBe('taper')
    expect(weeks.filter((w) => w.phase === 'taper')).toHaveLength(1)
    expect(obeys110(weeks, 6)).toBe(true)
  })

  it('flags a marathon build that averages under 30 km a week', () => {
    const low = planRuns(event('marathon', 12, { weeklyKm: 16 }))
    expect(low.status === 'planned' && low.flags).toContain('marathon-volume-low')
    const fine = planRuns(event('marathon', 12, { weeklyKm: 32 }))
    expect(fine.status === 'planned' && fine.flags).not.toContain('marathon-volume-low')
  })
})

describe('taper length by the day the race falls on', () => {
  const taperOf = (kind: string, eventDate: string) => {
    const plan = planRuns({ ...event(kind, 30), goal: { kind, eventDate } })
    if (plan.status !== 'planned') throw new Error('expected a plan')
    return plan.weeks.filter((w) => w.phase === 'taper').length
  }
  it('counts taper weeks so the days before the race land nearest the range for the distance', () => {
    // Weeks start Monday. A Sunday race has 6 days of its own week before it.
    expect(taperOf('marathon', '2027-07-11')).toBe(3) // 20 days, range 14 to 21
    expect(taperOf('half', '2027-07-11')).toBe(2) // 13 days, range 10 to 14
    expect(taperOf('10k', '2027-07-11')).toBe(1) // 6 days, range 7 to 10
    // A Monday race has none of its own week: one week would be no taper at all.
    expect(taperOf('10k', '2027-07-05')).toBe(2) // 7 days
    expect(taperOf('10k', '2027-07-09')).toBe(2) // Friday: 11 days is nearer 7 to 10 than 4
    expect(taperOf('marathon', '2027-07-05')).toBe(3) // 14 days
  })
})

describe('a conservative plan from very short runs', () => {
  // 5% of a run under 2 km is under 0.1 km, the step runs are rounded to.
  const starts = Array.from({ length: 21 }, (_, i) => (10 + i) / 10)

  it('builds up to the race distance, never past the 110% rule', () => {
    for (const longestKm of starts) {
      const start = { longestKm, weeklyKm: longestKm * 2, runsPerWeek: 2, conservative: true }
      const plan = planRuns(event('5k', 60, start))
      if (plan.status !== 'planned') throw new Error(plan.status)
      expect(plan.lead?.longRuns).toBeGreaterThan(10)
      const longs = plan.weeks.filter((week) => week.phase !== 'taper').map((week) => week.longKm)
      expect(Math.max(...longs)).toBeGreaterThanOrEqual(5)
      expect(longRunRuleBreak(plan.weeks, longestKm)).toBeNull()
    }
  })

  it('says a race is too close instead of planning no build at all', () => {
    const start = { longestKm: 1, weeklyKm: 2, runsPerWeek: 2, conservative: true }
    expect(planRuns(event('5k', 6, start)).status).toBe('too-close')
  })

  it('grows a base plan week by week, no faster than 5% a week', () => {
    for (const longestKm of starts)
      for (const runsPerWeek of [1, 2, 3, 5]) {
        const weeklyKm = runsPerWeek === 1 ? longestKm : longestKm * 2
        const weeks = weeksOf(base({ longestKm, weeklyKm, runsPerWeek, conservative: true }))
        const growing = weeks.filter((week) => !week.cutback)
        expect(growing.at(-1)?.km).toBeGreaterThan(weeklyKm * 1.2)
        growing.forEach((week, i) => {
          expect(week.km).toBeLessThanOrEqual(weeklyKm * 1.05 ** (i + 1) + 0.051)
        })
        expect(longRunRuleBreak(weeks, longestKm)).toBeNull()
      }
  })
})

describe('the runs-capped flag', () => {
  it('is for runs the 110% rule holds back, not for rounding to 0.1 km', () => {
    const flags = (input: PlanInput) => {
      const plan = planRuns(input)
      return plan.status === 'planned' ? plan.flags : [plan.status]
    }
    const start = { longestKm: 1.19, weeklyKm: 4.76, runsPerWeek: 5, conservative: true }
    expect(flags(base(start))).not.toContain('runs-capped')
    expect(flags(base({ longestKm: 5, weeklyKm: 30, runsPerWeek: 3 }))).toContain('runs-capped')
  })
})

describe('a conservative event plan', () => {
  it('steps the long run by 5% after an injury or a restart, and needs longer', () => {
    const usual = planRuns(event('marathon', 40))
    const careful = planRuns(event('marathon', 40, { conservative: true }))
    if (usual.status !== 'planned' || careful.status !== 'planned') throw new Error('no plan')
    expect(usual.lead?.weeks).toBe(13)
    expect(careful.lead?.weeks).toBeGreaterThan(20)
    const longs = careful.weeks
      .filter((w) => w.phase === 'build' && !w.cutback)
      .map((w) => w.longKm)
    expect(longs.slice(0, 3)).toEqual([16.8, 17.6, 18.4])
    expect(obeys110(careful.weeks, 16)).toBe(true)
    // The same date can fit the usual plan and be too close for the careful one.
    expect(planRuns(event('marathon', 14)).status).toBe('planned')
    expect(planRuns(event('marathon', 14, { conservative: true })).status).toBe('too-close')
  })
})

describe('a race too far off to plan yet', () => {
  it('plans at most two years ahead and says when planning can start', () => {
    const far = planRuns({ ...event('5k', 1), goal: { kind: '5k', eventDate: '2030-12-01' } })
    expect(far).toEqual({ status: 'too-far', planFrom: '2028-12-04' })
    const near = planRuns(event('5k', 103))
    expect(near.status === 'planned' && near.weeks).toHaveLength(104)
  })
})

describe('a race date that is too close (D41)', () => {
  it('offers finish-only, a shorter distance and a later race, and never compresses', () => {
    const plan = planRuns(event('marathon', 9))
    if (plan.status !== 'too-close') throw new Error('expected too-close')
    expect(plan).toMatchObject({ weeksNeeded: 13, weeksAvailable: 10 })
    // The same 10% steps, cut short: six long runs and a cutback fit before a 3-week taper.
    expect(plan.finishOnly.map((w) => w.longKm).slice(0, 7)).toEqual([
      17.6, 19.3, 21.2, 16.9, 23.3, 25.6, 28.1,
    ])
    expect(plan.finishOnly).toHaveLength(10)
    expect(plan.finishOnlyLongKm).toBe(28.1)
    expect(obeys110(plan.finishOnly, 16)).toBe(true)
    expect(plan.shorter).toEqual(['half', '10k', '5k'])
    // The first race week the full plan fits: three weeks later.
    expect(plan.earliestRaceWeek).toBe(addDays('2026-12-07', 7 * 12))
  })

  it('a race inside the taper length is still only tapered, never built', () => {
    const plan = planRuns(event('marathon', 1))
    if (plan.status !== 'too-close') throw new Error('expected too-close')
    expect(plan.finishOnly.map((w) => w.phase)).toEqual(['taper', 'taper'])
    expect(plan.finishOnlyLongKm).toBe(16)
  })

  it('does not plan a race in the past or a kind with no lead-time rule', () => {
    expect(planRuns(event('marathon', -3))).toEqual({ status: 'past' })
    expect(planRuns(event('ironman', 30))).toEqual({ status: 'unsupported', reason: 'no-rule' })
    expect(planRuns(event('ultra', 30))).toEqual({ status: 'unsupported', reason: 'no-rule' })
  })
})

describe('the 110% rule over every plan the planner can make', () => {
  it('holds for a sweep of starts, runs a week, kinds and dates', () => {
    let plans = 0
    for (const longestKm of [1, 3, 5.5, 8, 12.3, 16, 17.55, 21, 30])
      for (const share of [1, 0.7, 0.5, 0.34, 0.2])
        for (const runsPerWeek of [1, 2, 3, 4, 5, 6, 7])
          for (const goal of [
            { kind: 'base', ceilingKm: 56 } as const,
            { kind: 'base', ceilingKm: 20 } as const,
            { kind: '5k', eventDate: addDays(TODAY, 30) },
            { kind: 'half', eventDate: addDays(TODAY, 120) },
            { kind: 'marathon', eventDate: addDays(TODAY, 300) },
            { kind: 'marathon', eventDate: addDays(TODAY, 40) },
          ]) {
            const input = {
              today: TODAY,
              weekStart: 'monday' as const,
              goal,
              longestKm,
              weeklyKm: Math.round((longestKm / share) * 100) / 100,
              runsPerWeek,
              conservative: false,
            }
            const result = planRuns(input)
            const weeks =
              result.status === 'planned'
                ? result.weeks
                : result.status === 'too-close'
                  ? result.finishOnly
                  : null
            if (weeks === null) throw new Error(`no plan: ${JSON.stringify(input)}`)
            plans += 1
            expect(longRunRuleBreak(weeks, longestKm), JSON.stringify(input)).toBe(null)
            for (const week of weeks) {
              expect(week.runs.length).toBeGreaterThan(0)
              expect(week.runs.every((run) => run.km > 0)).toBe(true)
              expect(week.longKm).toBe(Math.max(...week.runs.map((run) => run.km)))
            }
          }
    expect(plans).toBe(9 * 5 * 7 * 6)
  })
})

describe('which kinds can be planned', () => {
  it('is the base and run events with a distance, not triathlon or ultra', () => {
    expect(['base', '5k', '10k', 'half', 'marathon'].map(canPlanRuns)).toEqual(Array(5).fill(true))
    expect(
      ['ultra', 'tri-sprint', 'cycling-event', 'swim-event', 'lose', 'nothing'].map(canPlanRuns),
    ).toEqual(Array(6).fill(false))
  })
})

describe('weekly growth check', () => {
  it('allows up to 20% over the higher of the last two weeks, and warns above 30% over two', () => {
    expect(growthFlag([20, 22], 24)).toBe('ok')
    expect(growthFlag([20, 20], 24.1)).toBe('fast')
    expect(growthFlag([20, 21], 26.1)).toBe('warn')
    // Returning from a cutback week is not growth, one week or two weeks later.
    expect(growthFlag([30, 24], 33)).toBe('ok')
    expect(growthFlag([30, 24, 33], 36)).toBe('ok')
    // Nothing to compare with.
    expect(growthFlag([0, 0], 12)).toBe('ok')
    expect(growthFlag([], 12)).toBe('ok')
  })
})

describe('missed training', () => {
  const weeks = weeksOf(base())
  const start = '2026-12-07'
  it('offers the four choices after more than 3 missed runs or an empty week', () => {
    const none = missedTraining(weeks, [], addDays(start, 14))
    expect(none).toEqual({
      missedRuns: 6,
      emptyWeek: true,
      offer: ['skip', 'rebuild', 'extend', 'restart'],
    })
    const some = [
      { day: addDays(start, 1), km: 8 },
      { day: addDays(start, 3), km: 6 },
      { day: addDays(start, 8), km: 7 },
      { day: addDays(start, 10), km: 7 },
    ]
    expect(missedTraining(weeks, some, addDays(start, 14))).toEqual({
      missedRuns: 2,
      emptyWeek: false,
      offer: [],
    })
  })
  it('does not count the week still in progress', () => {
    expect(missedTraining(weeks, [], addDays(start, 3))).toEqual({
      missedRuns: 0,
      emptyWeek: false,
      offer: [],
    })
  })
})
