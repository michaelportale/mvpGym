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
  // First week averages 80.0 kg, last week 79.4 kg, 18 days apart.
  const falling = [
    { day: back(21), kg: 80.2 },
    { day: back(19), kg: 79.8 },
    { day: back(3), kg: 79.5 },
    { day: back(1), kg: 79.3 },
  ]

  it('reads spending from logged intake and the change between two weekly averages', () => {
    // 0.6 kg lost over 18 days is 257 kcal a day below intake.
    expect(adaptiveTdee(logged(21, 2500), falling, TODAY)).toEqual({
      kcal: 2760,
      low: 2480,
      high: 3030,
      basis: 'adaptive',
    })
  })

  it('waits for 14 logged days and two weigh-ins in each end week', () => {
    expect(adaptiveTdee(logged(13, 2500), falling, TODAY)).toBeNull()
    expect(adaptiveTdee(logged(21, 2500), falling.slice(1), TODAY)).toBeNull()
    expect(adaptiveTdee(logged(21, 2500), falling.slice(0, 3), TODAY)).toBeNull()
  })

  it('is not moved by one low reading (it can be water)', () => {
    const oneLow = [
      { day: back(21), kg: 80 },
      { day: back(14), kg: 80 },
      { day: back(6), kg: 79 },
    ]
    expect(adaptiveTdee(logged(21, 2500), oneLow, TODAY)).toBeNull()
    expect(trendRate(oneLow, TODAY)).toBeNull()
  })

  it('ignores today (not finished), days without calories and anything older than the window', () => {
    const days = [
      { day: TODAY, kcal: 9000 },
      { day: back(30), kcal: 9000 },
      { day: back(2), kcal: null },
      ...logged(21, 2500).filter((entry) => entry.day !== back(2)),
    ]
    const weighIns = [{ day: back(40), kg: 90 }, { day: TODAY, kg: 70 }, ...falling]
    expect(adaptiveTdee(days, weighIns, TODAY)?.kcal).toBe(2760)
  })
})

describe('observed rate', () => {
  it('compares the last 7 days with the 7 days two weeks earlier, as % of body weight a week', () => {
    const weighIns = [
      { day: back(19), kg: 80.1 },
      { day: back(15), kg: 79.9 },
      { day: back(5), kg: 79.3 },
      { day: back(1), kg: 79.1 },
    ]
    // 80.0 kg to 79.2 kg between averages 14 days apart.
    expect(trendRate(weighIns, TODAY)).toBe(-0.5)
  })

  it('needs two weigh-ins in each week; never one weigh-in', () => {
    expect(trendRate([{ day: back(1), kg: 80 }], TODAY)).toBeNull()
    const recentOnly = [
      { day: back(5), kg: 80 },
      { day: back(1), kg: 79 },
    ]
    expect(trendRate(recentOnly, TODAY)).toBeNull()
    expect(trendRate([...recentOnly, { day: back(16), kg: 81 }], TODAY)).toBeNull()
    // Old weigh-ins describe nothing about now.
    const old = [
      { day: back(40), kg: 80 },
      { day: back(38), kg: 80 },
      { day: back(26), kg: 79 },
      { day: back(24), kg: 79 },
    ]
    expect(trendRate(old, TODAY)).toBeNull()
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
      carbsFloorG: 240,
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

  it('asks for nothing the calories cannot hold: protein and the carbohydrate floor fit', () => {
    // A small athlete in a deficit, where load-based carbohydrate bands would not fit.
    const small = { kcal: 2000, low: 1600, high: 2400, basis: 'seed' } as const
    const targets = goalTargets({ kind: 'lose', ratePctPerWeek: -0.5 }, 60, small)
    expect(targets).toMatchObject({ kcal: 1670, proteinG: 114, carbsFloorG: 180 })
    if (targets === null) throw new Error('no targets')
    expect(targets.proteinG * 4 + targets.carbsFloorG * 4).toBeLessThan(targets.kcal * 0.75)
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
  // First week averages 60.6 kg, the last week 60.0 kg, 17 days apart.
  const weighIns = [
    { day: back(20), kg: 60.7 },
    { day: back(18), kg: 60.5 },
    { day: back(3), kg: 60.1 },
    { day: back(1), kg: 59.9 },
  ]
  const workouts = Array.from({ length: 12 }, (_, i) => ({
    endedAt: `${back(i * 2 + 1)}T18:00:00+00:00`,
  }))
  const base = {
    profile: WOMAN,
    goal: { kind: 'lose', ratePctPerWeek: -0.5 } as const,
    weighIns,
    nutritionDays: [],
    workouts,
    today: TODAY,
  }
  const logged = (kcal: number) =>
    Array.from({ length: 16 }, (_, i) => ({
      day: back(i + 1),
      dayType: 'rest' as const,
      totals: { kcal, proteinG: 110, carbsG: 200, fatG: 60, fiberG: 25 },
    }))

  it('seeds from the profile and the averaged weight until the logs carry an estimate', () => {
    const view = energyView(base)
    expect(view.missing).toEqual([])
    expect(view.weightKg).toBe(60)
    expect(view.weightDay).toBe(back(1))
    // 12 sessions in 28 days is 3 a week: factor 1.55 on 1320.25 kcal at rest.
    expect(view.tdee).toEqual({ kcal: 2050, low: 1640, high: 2460, basis: 'seed' })
    expect(view.targets).toMatchObject({ kcal: 1720, deltaKcal: -330, proteinG: 114 })
    // 0.6 kg of 60.6 kg over 17 days.
    expect(view.observedRatePct).toBe(-0.41)
    expect(view.lowCarb).toBeNull()
  })

  it('counts days trained, not sessions: a lift and a run on one day are one day', () => {
    const doubled = [...workouts, ...workouts]
    expect(energyView({ ...base, workouts: doubled }).tdee).toEqual(energyView(base).tdee)
  })

  it('switches to the adaptive estimate once 14 days are logged', () => {
    // 0.6 kg over 17 days is 272 kcal a day.
    expect(energyView({ ...base, nutritionDays: logged(1800) }).tdee).toEqual({
      kcal: 2070,
      low: 1860,
      high: 2280,
      basis: 'adaptive',
    })
  })

  it('keeps the seed when the logs would put spending below resting energy (days half logged)', () => {
    // The logs alone say 970 kcal a day; this athlete rests at 1320.
    expect(energyView({ ...base, nutritionDays: logged(700) }).tdee?.basis).toBe('seed')
    // Without the profile there is no resting figure to check against, so the logs stand.
    const unknown = { sex: null, birthYear: null, heightCm: null }
    expect(
      energyView({ ...base, profile: unknown, nutritionDays: logged(700) }).tdee,
    ).toMatchObject({ kcal: 970, basis: 'adaptive' })
  })

  it('names what is missing instead of guessing', () => {
    const view = energyView({
      ...base,
      profile: { sex: null, birthYear: null, heightCm: 165 },
      weighIns: [],
    })
    expect(view.missing).toEqual(['sex', 'birthYear', 'weight'])
    expect(view.tdee).toBeNull()
    expect(view.targets).toBeNull()
  })

  it('does not seed from a weight more than 60 days old, or from a day after today', () => {
    const stale = energyView({ ...base, weighIns: [{ day: back(61), kg: 60 }] })
    expect(stale.missing).toEqual(['weight'])
    expect(stale.weightKg).toBeNull()
    expect(stale.targets).toBeNull()
    expect(energyView({ ...base, weighIns: [{ day: back(60), kg: 60 }] }).weightKg).toBe(60)
    const future = energyView({
      ...base,
      weighIns: [
        { day: back(1), kg: 60 },
        { day: addDays(TODAY, 2), kg: 90 },
      ],
    })
    expect(future.weightKg).toBe(60)
  })

  it('gives an estimate but no targets without a body goal', () => {
    const view = energyView({ ...base, goal: null })
    expect(view.tdee?.basis).toBe('seed')
    expect(view.targets).toBeNull()
  })
})
