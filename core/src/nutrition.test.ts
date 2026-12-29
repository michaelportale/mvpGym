import { describe, expect, it } from 'vitest'
import {
  guessDayType,
  isEntryDay,
  isLogged,
  type NutritionDay,
  type NutritionTargets,
  type NutritionTotals,
  parseNutrient,
  supplementNameError,
  weekBounds,
  weekSummary,
} from './nutrition.ts'

const totals = (kcal: number, proteinG: number): NutritionTotals => ({
  kcal,
  proteinG,
  carbsG: 200,
  fatG: 70,
  fiberG: 30,
})
const day = (
  d: string,
  t: NutritionTotals | null,
  dayType: NutritionDay['dayType'] = 'training',
): NutritionDay => ({ day: d, totals: t, dayType })

const targets: NutritionTargets = {
  training: { kcal: 2800, proteinG: 180, fiberG: null },
  rest: { kcal: 2200, proteinG: 160, fiberG: null },
}

describe('parseNutrient', () => {
  it.each([
    ['2450.4', 'kcal', 2450],
    ['2450.5', 'kcal', 2451],
    ['0', 'kcal', 0],
    ['20000', 'kcal', 20000],
    ['180.26', 'proteinG', 180.3],
    ['12,34', 'fiberG', 12.3],
    [' 2000 ', 'fatG', 2000],
  ] as const)(
    'nutrient values round kcal to whole numbers and grams to 0.1: %s %s',
    (text, field, value) => {
      expect(parseNutrient(text, field)).toBe(value)
    },
  )

  it.each([
    ['', 'kcal'],
    ['  ', 'proteinG'],
    ['-1', 'kcal'],
    ['abc', 'carbsG'],
    ['1e3', 'kcal'],
    ['20000.6', 'kcal'],
    ['2000.1', 'proteinG'],
  ] as const)(
    'nutrient input refuses empty, negative, non-numbers and values past the bounds: %j',
    (text, field) => {
      expect(parseNutrient(text, field)).toBeNull()
    },
  )
})

describe('isLogged', () => {
  it('a day counts as logged only with all five totals', () => {
    expect(isLogged(day('2026-12-01', totals(2000, 150)))).toBe(true)
    expect(isLogged(day('2026-12-01', { ...totals(2000, 150), fiberG: null }))).toBe(false)
    expect(isLogged(day('2026-12-01', null))).toBe(false)
  })
})

describe('isEntryDay', () => {
  it('a future day is refused', () => {
    expect(isEntryDay('2026-12-05', '2026-12-05')).toBe(true)
    expect(isEntryDay('2025-01-01', '2026-12-05')).toBe(true)
    expect(isEntryDay('2026-12-06', '2026-12-05')).toBe(false)
    expect(isEntryDay('2026-02-30', '2026-12-05')).toBe(false)
  })
})

describe('weekBounds', () => {
  it('starts on monday or sunday', () => {
    // 2026-12-05 is a Saturday.
    expect(weekBounds('2026-12-05', 'monday')).toEqual({ start: '2026-11-30', end: '2026-12-06' })
    expect(weekBounds('2026-12-05', 'sunday')).toEqual({ start: '2026-11-29', end: '2026-12-05' })
    expect(weekBounds('2026-12-06', 'sunday')).toEqual({ start: '2026-12-06', end: '2026-12-12' })
    expect(weekBounds('2026-11-30', 'monday').start).toBe('2026-11-30')
  })

  it('throws RangeError on an invalid day', () => {
    expect(() => weekBounds('nope', 'monday')).toThrow(RangeError)
  })
})

describe('weekSummary', () => {
  const options = { weekStart: 'monday' as const, day: '2026-12-05' }

  it('weekSummary counts logged days, averages them and compares with the mean target of their types', () => {
    const days = [
      day('2026-11-30', totals(3000, 190)),
      day('2026-12-01', totals(2000, 150), 'rest'),
      day('2026-12-02', null),
      day('2026-12-03', { ...totals(9000, 900), kcal: null }),
      day('2026-11-29', totals(9000, 900)),
    ]
    const summary = weekSummary(days, targets, [], options)
    expect(summary.start).toBe('2026-11-30')
    expect(summary.loggedDays).toBe(2)
    expect(summary.averages).toEqual({
      kcal: 2500,
      proteinG: 170,
      carbsG: 200,
      fatG: 70,
      fiberG: 30,
    })
    expect(summary.targets).toEqual({ kcal: 2500, proteinG: 170, fiberG: null })
  })

  it('weekSummary counts protein-target hits', () => {
    const days = [
      day('2026-11-30', totals(3000, 180)),
      day('2026-12-01', totals(2000, 150), 'rest'),
      day('2026-12-02', totals(2000, 200), null),
    ]
    const summary = weekSummary(days, targets, [], options)
    expect(summary.proteinHits).toBe(1)
    expect(summary.proteinTargetDays).toBe(2)
  })

  it('a stored target under 800 kcal counts as none', () => {
    const low = { ...targets, rest: { ...targets.rest, kcal: 640 } }
    const week = { weekStart: 'monday', day: '2026-12-02' } as const
    const summary = weekSummary([day('2026-12-02', totals(700, 100), 'rest')], low, [], week)
    expect(summary.targets).toMatchObject({ kcal: null, proteinG: 160 })
  })

  it('weekSummary reports the week weigh-ins and the change from the last week with weigh-ins', () => {
    const kg = (d: string, value: number) => ({ day: d, load: { value, unit: 'kg' as const } })
    const weighIns = [
      kg('2026-12-01', 80),
      kg('2026-12-03', 81),
      kg('2026-11-18', 82),
      kg('2026-11-20', 83),
      kg('2026-12-07', 99),
    ]
    const summary = weekSummary([], targets, weighIns, options)
    expect(summary.weighIn).toEqual({ averageKg: 80.5, changeKg: -2 })
    expect(weekSummary([], targets, weighIns.slice(0, 2), options).weighIn).toEqual({
      averageKg: 80.5,
      changeKg: null,
    })
    expect(weekSummary([], targets, weighIns.slice(2), options).weighIn).toBeNull()
  })

  it('weekSummary follows a sunday week start', () => {
    const days = [day('2026-11-29', totals(3000, 190)), day('2026-11-30', totals(2000, 150))]
    expect(weekSummary(days, targets, [], { ...options, weekStart: 'sunday' }).loggedDays).toBe(2)
    expect(weekSummary(days, targets, [], options).loggedDays).toBe(1)
  })

  it('an empty week has no NaN', () => {
    expect(weekSummary([], targets, [], options)).toEqual({
      start: '2026-11-30',
      end: '2026-12-06',
      loggedDays: 0,
      averages: null,
      targets: { kcal: null, proteinG: null, fiberG: null },
      proteinHits: 0,
      proteinTargetDays: 0,
      weighIn: null,
    })
  })
})

describe('guessDayType', () => {
  it('guessDayType is training when a workout ended that day', () => {
    const late = { endedAt: '2026-12-05T23:30:00-05:00' }
    expect(guessDayType('2026-12-05', [late])).toBe('training')
    expect(guessDayType('2026-12-06', [late])).toBe('rest')
    expect(guessDayType('2026-12-05', [{ endedAt: null }])).toBe('rest')
    expect(guessDayType('2026-12-05', [])).toBe('rest')
  })
})

describe('supplementNameError', () => {
  it('refuses blank and case-insensitive duplicate names', () => {
    const live = [{ name: 'Creatine' }, { name: 'Fish oil' }]
    expect(supplementNameError('   ', live)).toBe('Enter a name.')
    expect(supplementNameError(' creatine ', live)).toBe('Creatine is already on your list.')
    expect(supplementNameError('FISH OIL', live)).toBe('Fish oil is already on your list.')
    expect(supplementNameError('Vitamin D', live)).toBeNull()
    expect(supplementNameError('x'.repeat(81), live)).toBe('Use at most 80 characters.')
  })
})
