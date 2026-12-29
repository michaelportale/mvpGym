import { describe, expect, it } from 'vitest'
import { type EnergyInput, energyNotes, energyView, goalTargets } from './energy.ts'
import { type LossInput, lossRefusal, statedKcal } from './loss-limits.ts'

const TODAY = '2026-12-09'
const seed = (kcal: number) => ({ kcal, low: kcal, high: kcal, basis: 'seed' }) as const
const lose = (rate: number) => ({ kind: 'lose', ratePctPerWeek: rate }) as const

describe('who gets no weight-loss target', () => {
  const adult: LossInput = {
    birthYear: 1990,
    heightCm: 180,
    weightKg: 80,
    goalWeightKg: null,
    turnedOff: false,
    today: TODAY,
  }

  it.each([
    [{}, null],
    [{ turnedOff: true }, 'turned_off'],
    [{ birthYear: 2010 }, 'under_18'],
    [{ birthYear: 2008 }, 'under_18'], // turns 18 this year: only the year is known
    [{ birthYear: 2007 }, null],
    [{ weightKg: 59.9 }, 'low_weight'], // BMI 18.49
    [{ weightKg: 60 }, null], // BMI 18.52
    [{ goalWeightKg: 59 }, 'low_goal_weight'],
    [{ goalWeightKg: 70 }, null],
    [{ birthYear: null }, 'missing_details'],
    [{ heightCm: null }, 'missing_details'],
    [{ weightKg: null }, 'missing_details'],
    // What is known already refuses, whatever else is missing.
    [{ birthYear: 2010, heightCm: null }, 'under_18'],
    [{ turnedOff: true, weightKg: null }, 'turned_off'],
  ] as const)('%j gives %s', (over, refusal) => {
    expect(lossRefusal({ ...adult, ...over })).toBe(refusal)
  })
})

describe('how low a target goes', () => {
  it('cuts at most 20% of spending, or 500 kcal if that is less', () => {
    expect(goalTargets(lose(-1), 80, seed(2000), 'male')).toMatchObject({
      kcal: 1600,
      deltaKcal: -400,
      capped: 'deficit',
    })
    expect(goalTargets(lose(-1), 90, seed(3000), 'male')).toMatchObject({ deltaKcal: -500 })
  })

  it.each([
    ['female', 1400, 1200],
    ['male', 1750, 1500],
    [null, 1750, 1500], // unknown: the higher floor
  ] as const)('stops at the floor for %s', (sex, spending, kcal) => {
    expect(goalTargets(lose(-1), 80, seed(spending), sex)).toMatchObject({
      kcal,
      deltaKcal: kcal - spending,
      capped: 'floor',
    })
  })

  it('refuses when the floor leaves no real deficit', () => {
    // The reproduced case: 45 kg, about 1,130 kcal of spending, was told to eat 640.
    expect(goalTargets(lose(-1), 45, seed(1130), 'female')).toBeNull()
    expect(goalTargets(lose(-1), 60, seed(1290), 'female')).toBeNull()
    expect(goalTargets(lose(-1), 60, seed(1300), 'female')).toMatchObject({ kcal: 1200 })
  })

  it('keeps a small deficit the goal itself asked for', () => {
    const recomp = { kind: 'recomp', ratePctPerWeek: -0.1 } as const
    expect(goalTargets(recomp, 60, seed(2000), 'female')).toMatchObject({ deltaKcal: -66 })
  })

  it('never states under 800 kcal, whatever the goal', () => {
    const hold = { kind: 'maintain', ratePctPerWeek: 0 } as const
    expect(goalTargets(hold, 40, seed(790), 'female')).toBeNull()
    expect(goalTargets(hold, 40, seed(800), 'female')).toMatchObject({ kcal: 800 })
  })

  it('protein and the carbohydrate floor leave a fifth of every loss target for fat', () => {
    for (const sex of ['female', 'male'] as const)
      for (let kg = 45; kg <= 140; kg += 5)
        for (let spending = 1300; spending <= 3500; spending += 100) {
          // Spending far below rest is not a real person; 22 kcal/kg is about resting energy.
          if (spending < kg * 22) continue
          const targets = goalTargets(lose(-1), kg, seed(spending), sex)
          if (targets === null) continue
          const macros = (targets.proteinG + targets.carbsFloorG) * 4
          expect(targets.kcal, `${sex} ${kg} kg ${spending}`).toBeGreaterThanOrEqual(1200)
          expect(macros, `${sex} ${kg} kg ${spending}`).toBeLessThanOrEqual(targets.kcal * 0.8 + 4)
        }
  })
})

describe('the energy view', () => {
  const input = (over: Partial<EnergyInput> = {}): EnergyInput => ({
    profile: { sex: 'female', birthYear: 1990, heightCm: 165 },
    goal: lose(-0.5),
    weighIns: [{ day: TODAY, kg: 70 }],
    nutritionDays: [],
    workouts: [],
    today: TODAY,
    ...over,
  })
  const teen = { sex: 'female', birthYear: 2010, heightCm: 165 } as const

  it('gives targets and no refusal to an adult at a healthy weight', () => {
    const view = energyView(input())
    expect(view.refused).toBeNull()
    expect(view.targets?.deltaKcal).toBeLessThan(0)
  })

  it.each([
    ['under_18', { profile: teen }, /under 18/],
    ['turned_off', { lossTurnedOff: true }, /turned off/],
    ['low_goal_weight', { goalWeightKg: 45 }, /goal weight/],
    ['low_weight', { weighIns: [{ day: TODAY, kg: 48 }] }, /underweight/],
  ] as const)('withholds the targets and says why: %s', (refused, over, words) => {
    const view = energyView(input(over))
    expect(view).toMatchObject({ refused, targets: null })
    expect(view.tdee).not.toBeNull()
    expect(energyNotes(view).join(' ')).toMatch(words)
  })

  it('says when spending leaves no room', () => {
    const small = { sex: 'female', birthYear: 1966, heightCm: 152 } as const
    const view = energyView(input({ profile: small, weighIns: [{ day: TODAY, kg: 45 }] }))
    expect(view).toMatchObject({ refused: 'no_room', targets: null })
  })

  it('only looks at goals that lose weight', () => {
    const hold = { kind: 'maintain', ratePctPerWeek: 0 } as const
    const view = energyView(input({ goal: hold, profile: teen, lossTurnedOff: true }))
    expect(view.refused).toBeNull()
    expect(view.targets).not.toBeNull()
  })

  it('says so without an estimate too, and then asks for no weigh-in', () => {
    const off = energyView(input({ weighIns: [], lossTurnedOff: true }))
    expect(off).toMatchObject({ refused: 'turned_off', tdee: null })
    expect(energyNotes(off).join(' ')).not.toMatch(/weigh-in/)
    expect(energyView(input({ weighIns: [], profile: teen })).refused).toBe('under_18')
    expect(energyView(input({ weighIns: [] })).refused).toBeNull()
  })

  it('does not talk about losing weight to someone holding it', () => {
    const days = Array.from({ length: 21 }, (_, i) =>
      new Date(Date.parse(TODAY) - (i + 1) * 86_400_000).toISOString().slice(0, 10),
    )
    const totals = { kcal: 700, proteinG: 50, carbsG: 70, fatG: 20, fiberG: 10 }
    const view = energyView(
      input({
        goal: { kind: 'maintain', ratePctPerWeek: 0 },
        profile: { sex: null, birthYear: null, heightCm: null },
        weighIns: days.map((day) => ({ day, kg: 70 })),
        nutritionDays: days.map((day) => ({ day, dayType: 'rest', totals })),
      }),
    )
    expect(view).toMatchObject({ refused: 'low_estimate', targets: null })
    const words = energyNotes(view).join(' ')
    expect(words).not.toMatch(/weight-loss/)
    expect(words).toMatch(/partly logged/)
  })

  it('does not warn about carbohydrate that meets its own target', () => {
    const eating = (carbsG: number) =>
      energyView(
        input({
          weighIns: [{ day: TODAY, kg: 80 }],
          nutritionDays: [1, 2, 3, 4, 5, 6, 7].map((back) => ({
            day: `2026-12-0${9 - back}`,
            dayType: 'training',
            totals: { kcal: 1430, proteinG: 150, carbsG, fatG: 30, fiberG: 20 },
          })),
        }),
      )
    const view = eating(150)
    expect(view.targets?.carbsFloorG).toBeLessThan(150)
    expect(view.lowCarb).toBeNull()
    expect(eating(60).lowCarb).not.toBeNull()
  })

  it('waits for the age and height even when the logs already give an estimate', () => {
    const days = Array.from({ length: 21 }, (_, i) =>
      new Date(Date.parse(TODAY) - (i + 1) * 86_400_000).toISOString().slice(0, 10),
    )
    const totals = { kcal: 2200, proteinG: 100, carbsG: 250, fatG: 70, fiberG: 25 }
    const view = energyView(
      input({
        profile: { sex: null, birthYear: null, heightCm: null },
        weighIns: days.map((day) => ({ day, kg: 70 })),
        nutritionDays: days.map((day) => ({ day, dayType: 'rest', totals })),
      }),
    )
    expect(view).toMatchObject({ tdee: { basis: 'adaptive' }, refused: 'missing_details' })
    expect(view.targets).toBeNull()
  })
})

it('a calorie target stored before the limits is not stated when it is under 800', () => {
  expect([null, 640, 799, 800, 2100].map(statedKcal)).toEqual([null, null, null, 800, 2100])
})
