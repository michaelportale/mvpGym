import { describe, expect, it } from 'vitest'
import { parseWeighInInput, type WeighInSource, weighInWinner } from './weigh-in.ts'

describe('parseWeighInInput', () => {
  it.each([
    ['81.4', 'kg', 81.4],
    ['81,4', 'kg', 81.4],
    ['  180.25 ', 'lb', 180.3],
    ['180.24', 'lb', 180.2],
    ['180', 'lb', 180],
    ['.5', 'kg', 0.5],
    ['72,', 'kg', 72],
    ['1000', 'lb', 1000],
    ['453.6', 'kg', 453.6],
  ] as const)(
    'parseWeighInInput accepts dot or comma and rounds to 0.1: %s %s',
    (text, unit, value) => {
      expect(parseWeighInInput(text, unit)).toEqual({ value, unit })
    },
  )

  it.each([
    ['', 'kg'],
    ['   ', 'kg'],
    ['abc', 'kg'],
    ['8o', 'kg'],
    ['1.2.3', 'kg'],
    ['1,2,3', 'kg'],
    ['0', 'kg'],
    ['0.04', 'kg'],
    ['-80', 'kg'],
    ['1e2', 'kg'],
    ['Infinity', 'kg'],
    ['1000.1', 'lb'],
    ['453.7', 'kg'],
  ] as const)(
    'parseWeighInInput refuses empty, non-numeric, zero, negative and above 1000 lb: %j %s',
    (text, unit) => {
      expect(parseWeighInInput(text, unit)).toBeNull()
    },
  )
})

describe('weighInWinner', () => {
  type Entry = { source: WeighInSource; measuredAt: string }
  const manual = (measuredAt: string): Entry => ({ source: 'manual', measuredAt })
  const health = (measuredAt: string): Entry => ({ source: 'health', measuredAt })

  it('takes the incoming entry when the day is empty', () => {
    const incoming = health('2026-12-05T07:00:00Z')
    expect(weighInWinner(null, incoming)).toBe(incoming)
  })

  it('a health setWeighIn never replaces a manual entry', () => {
    const existing = manual('2026-12-05T07:00:00Z')
    expect(weighInWinner(existing, health('2026-12-05T09:00:00Z'))).toBe(existing)
  })

  it('a manual setWeighIn replaces a health entry and an earlier manual one', () => {
    const incoming = manual('2026-12-05T06:00:00Z')
    expect(weighInWinner(health('2026-12-05T07:00:00Z'), incoming)).toBe(incoming)
    expect(weighInWinner(manual('2026-12-05T07:00:00Z'), incoming)).toBe(incoming)
  })

  it('between health readings the latest sample wins, and a tie keeps the existing one', () => {
    const early = health('2026-12-05T07:00:00Z')
    const late = health('2026-12-05T03:00:00-05:00')
    expect(weighInWinner(early, late)).toBe(late)
    expect(weighInWinner(late, early)).toBe(late)
    const same = health('2026-12-05T08:00:00Z')
    expect(weighInWinner(late, same)).toBe(late)
  })

  it('throws RangeError on an unparseable health sample time', () => {
    expect(() => weighInWinner(health('x'), health('2026-12-05T07:00:00Z'))).toThrow(RangeError)
  })
})
