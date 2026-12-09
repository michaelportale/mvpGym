import { describe, expect, it } from 'vitest'
import {
  activityFactor,
  adaptiveTdee,
  DEFICIT_CAP_KCAL,
  energyView,
  goalTargets,
  lowCarbFlag,
  restingKcal,
  seedTdee,
  trendRate,
} from './energy.ts'
import { addDays } from './schedule.ts'

// Synthetic athletes only.
const MAN = { sex: 'male', birthYear: 1996, heightCm: 180 } as const
const WOMAN = { sex: 'female', birthYear: 1996, heightCm: 165 } as const
const TODAY = '2026-12-09'
const back = (days: number) => addDays(TODAY, -days)

describe('resting energy and the seed estimate', () => {
  it('computes Mifflin-St Jeor for each sex', () => {
    expect(restingKcal({ sex: 'male', weightKg: 80, heightCm: 180, ageYears: 30 })).toBe(1780)
    expect(restingKcal({ sex: 'female', weightKg: 60, heightCm: 165, ageYears: 30 })).toBe(1320.25)
  })

  it('picks the conventional activity factor from sessions a week', () => {
    expect([0, 0.75, 1, 2.75, 3, 5.75, 6, 9].map(activityFactor)).toEqual([
      1.2, 1.2, 1.375, 1.375, 1.55, 1.55, 1.725, 1.725,
    ])
  })

  it('seeds a daily estimate with a 20% band, and nothing without the profile', () => {
    expect(seedTdee(MAN, 80, 4, TODAY)).toEqual({
      kcal: 2760,
      low: 2210,
      high: 3310,
      basis: 'seed',
    })
    expect(seedTdee({ ...MAN, sex: null }, 80, 4, TODAY)).toBeNull()
    expect(seedTdee({ ...MAN, birthYear: null }, 80, 4, TODAY)).toBeNull()
    expect(seedTdee({ ...MAN, heightCm: null }, 80, 4, TODAY)).toBeNull()
  })
})

describe('adaptive estimate', () => {
  const logged = (count: number, kcal: number) =>
    Array.from({ length: count }, (_, i) => ({ day: back(i + 1), kcal }))
  const falling = [
    { day: back(21), kg: 80 },
    { day: back(11), kg: 79.7 },
    { day: back(1), kg: 79.4 },
  ]

  it('reads spending from logged intake and the change in the smoothed weight', () => {
    // 0.6 kg lost over 20 days is 231 kcal a day below intake.
    expect(adaptiveTdee(logged(21, 2500), falling, TODAY)).toEqual({
      kcal: 2730,
      low: 2460,
      high: 3000,
      basis: 'adaptive',
    })
  })

  it('waits for 14 logged days, three trend points and 14 days between the ends', () => {
    expect(adaptiveTdee(logged(13, 2500), falling, TODAY)).toBeNull()
    expect(adaptiveTdee(logged(21, 2500), falling.slice(1), TODAY)).toBeNull()
    const short = [
      { day: back(13), kg: 80 },
      { day: back(7), kg: 79.8 },
      { day: back(1), kg: 79.6 },
    ]
    expect(adaptiveTdee(logged(21, 2500), short, TODAY)).toBeNull()
  })

  it('ignores today (not finished), days without calories and anything older than the window', () => {
    const days = [
      { day: TODAY, kcal: 9000 },
      { day: back(30), kcal: 9000 },
      { day: back(2), kcal: null },
      ...logged(21, 2500).filter((entry) => entry.day !== back(2)),
    ]
    const trend = [{ day: back(40), kg: 90 }, ...falling]
    expect(adaptiveTdee(days, trend, TODAY)?.kcal).toBe(2730)
  })
})

describe('observed rate', () => {
  it('is the change in the smoothed weight as % of body weight per week', () => {
    const trend = [
      { day: back(15), kg: 80 },
      { day: back(8), kg: 79.6 },
      { day: back(1), kg: 79.2 },
    ]
    // 0.8 kg of 80 kg over two weeks.
    expect(trendRate(trend, TODAY)).toBe(-0.5)
  })

  it('needs two points 14 to 28 days apart and a recent one; never one weigh-in', () => {
    expect(trendRate([{ day: back(1), kg: 80 }], TODAY)).toBeNull()
    expect(
      trendRate(
        [
          { day: back(10), kg: 80 },
          { day: back(1), kg: 79 },
        ],
        TODAY,
      ),
    ).toBeNull()
    expect(
      trendRate(
        [
          { day: back(40), kg: 80 },
          { day: back(1), kg: 79 },
        ],
        TODAY,
      ),
    ).toBeNull()
    // The newest point is too old to describe now.
    expect(
      trendRate(
        [
          { day: back(30), kg: 80 },
          { day: back(10), kg: 79 },
        ],
        TODAY,
      ),
    ).toBeNull()
  })
})

describe('targets from a goal', () => {
  const tdee = { kcal: 2760, low: 2210, high: 3310, basis: 'seed' } as const

  it('turns a loss rate into a deficit with more protein', () => {
    expect(goalTargets({ kind: 'lose', ratePctPerWeek: -0.5 }, 80, tdee)).toEqual({
      kcal: 2320,
      deltaKcal: -440,
      capped: null,
      effectiveRatePct: -0.5,
      proteinGPerKg: 1.9,
      proteinG: 152,
      carbsG: { rest: { min: 240, max: 400 }, training: { min: 400, max: 560 } },
    })
  })

  it('caps the deficit near 500 kcal a day and says what rate that gives', () => {
    const targets = goalTargets({ kind: 'lose', ratePctPerWeek: -1 }, 80, tdee)
    expect(DEFICIT_CAP_KCAL).toBe(500)
    expect(targets).toMatchObject({
      kcal: 2260,
      deltaKcal: -500,
      capped: 'deficit',
      effectiveRatePct: -0.57,
    })
  })

  it('caps a surplus at 20% of the estimate', () => {
    expect(goalTargets({ kind: 'gain', ratePctPerWeek: 0.5 }, 80, tdee)).toMatchObject({
      kcal: 3200,
      deltaKcal: 440,
      capped: null,
      proteinGPerKg: 1.6,
      proteinG: 128,
    })
    const small = { kcal: 2500, low: 2000, high: 3000, basis: 'seed' } as const
    expect(goalTargets({ kind: 'gain', ratePctPerWeek: 0.5 }, 120, small)).toMatchObject({
      kcal: 3000,
      deltaKcal: 500,
      capped: 'surplus',
      effectiveRatePct: 0.38,
    })
  })

  it('holds calories level at a zero rate and raises protein only below it', () => {
    expect(goalTargets({ kind: 'recomp', ratePctPerWeek: 0 }, 80, tdee)).toMatchObject({
      kcal: 2760,
      deltaKcal: 0,
      proteinGPerKg: 1.6,
    })
    expect(goalTargets({ kind: 'recomp', ratePctPerWeek: -0.25 }, 80, tdee)).toMatchObject({
      kcal: 2540,
      deltaKcal: -220,
      proteinGPerKg: 1.9,
    })
  })
})

describe('low carbohydrate flag', () => {
  const day = (ago: number, dayType: 'training' | 'rest' | null, carbsG: number | null) => ({
    day: back(ago),
    dayType,
    carbsG,
  })

  it('flags a week whose logged training days average under 3 g/kg', () => {
    const days = [day(1, 'training', 200), day(3, 'training', 220), day(2, 'rest', 100)]
    expect(lowCarbFlag(days, 80, TODAY)).toEqual({ days: 2, meanGPerKg: 2.6 })
  })

  it('stays quiet on one day, on enough carbohydrate, on rest days and on old or unlogged days', () => {
    expect(lowCarbFlag([day(1, 'training', 100)], 80, TODAY)).toBeNull()
    expect(lowCarbFlag([day(1, 'training', 250), day(2, 'training', 260)], 80, TODAY)).toBeNull()
    expect(lowCarbFlag([day(1, 'rest', 100), day(2, 'rest', 100)], 80, TODAY)).toBeNull()
    expect(
      lowCarbFlag(
        [day(1, 'training', 100), day(9, 'training', 100), day(2, 'training', null)],
        80,
        TODAY,
      ),
    ).toBeNull()
    // Today is not finished.
    expect(lowCarbFlag([day(0, 'training', 50), day(1, 'training', 100)], 80, TODAY)).toBeNull()
  })
})

describe('energy view', () => {
  const trend = [
    { day: back(21), kg: 60.6 },
    { day: back(11), kg: 60.3 },
    { day: back(1), kg: 60 },
  ]
  const workouts = Array.from({ length: 12 }, (_, i) => ({
    endedAt: `${back(i * 2 + 1)}T18:00:00+00:00`,
  }))
  const base = {
    profile: WOMAN,
    goal: { kind: 'lose', ratePctPerWeek: -0.5 } as const,
    trend,
    nutritionDays: [],
    workouts,
    today: TODAY,
  }

  it('seeds from the profile and the smoothed weight until the logs carry an estimate', () => {
    const view = energyView(base)
    expect(view.missing).toEqual([])
    expect(view.weightKg).toBe(60)
    expect(view.weightDay).toBe(back(1))
    // 12 sessions in 28 days is 3 a week: factor 1.55 on 1320.25 kcal at rest.
    expect(view.tdee).toEqual({ kcal: 2050, low: 1640, high: 2460, basis: 'seed' })
    expect(view.targets).toMatchObject({ kcal: 1720, deltaKcal: -330, proteinG: 114 })
    // 0.6 kg of 60.6 kg over 20 days.
    expect(view.observedRatePct).toBe(-0.35)
    expect(view.lowCarb).toBeNull()
  })

  it('switches to the adaptive estimate once 14 days are logged', () => {
    const nutritionDays = Array.from({ length: 16 }, (_, i) => ({
      day: back(i + 1),
      dayType: 'rest' as const,
      totals: { kcal: 1800, proteinG: 110, carbsG: 200, fatG: 60, fiberG: 25 },
    }))
    // 0.6 kg over 20 days is 231 kcal a day.
    expect(energyView({ ...base, nutritionDays }).tdee).toEqual({
      kcal: 2030,
      low: 1830,
      high: 2230,
      basis: 'adaptive',
    })
  })

  it('names what is missing instead of guessing', () => {
    const view = energyView({
      ...base,
      profile: { sex: null, birthYear: null, heightCm: 165 },
      trend: [],
    })
    expect(view.missing).toEqual(['sex', 'birthYear', 'weight'])
    expect(view.tdee).toBeNull()
    expect(view.targets).toBeNull()
  })

  it('gives an estimate but no targets without a body goal', () => {
    const view = energyView({ ...base, goal: null })
    expect(view.tdee?.basis).toBe('seed')
    expect(view.targets).toBeNull()
  })
})
