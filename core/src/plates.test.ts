import { describe, expect, it } from 'vitest'
import type { Exercise } from './exercise.ts'
import { defaultPlates, plateLine, platesPerSide } from './plates.ts'
import { stubRegister } from './testing/register.ts'
import type { Unit } from './units.ts'
import type { Load } from './workout.ts'

const L = (value: number, unit: Unit = 'kg'): Load => ({ value, unit })
const KG = defaultPlates('kg')
const LB = defaultPlates('lb')

describe('platesPerSide', () => {
  it('uses the register inventories', () => {
    expect(KG).toEqual([25, 20, 15, 10, 5, 2.5, 1.25])
    expect(LB).toEqual([45, 35, 25, 10, 5, 2.5])
    expect(defaultPlates('kg', stubRegister('load-increments', 'kgPlate1', 50))[0]).toBe(50)
  })

  it('100 kg on a 20 kg bar is 25 and 15 per side', () => {
    expect(platesPerSide(L(100), 20, KG)).toEqual({
      perSide: [25, 15],
      loadable: 100,
      remainder: 0,
      barOnly: false,
    })
  })

  it('225 lb on 45 is two 45s per side', () => {
    expect(platesPerSide(L(225, 'lb'), 45, LB).perSide).toEqual([45, 45])
  })

  it('uses the smallest plates exactly', () => {
    expect(platesPerSide(L(102.5), 20, KG)).toMatchObject({ perSide: [25, 15, 1.25], remainder: 0 })
    expect(platesPerSide(L(50, 'lb'), 45, LB)).toMatchObject({ perSide: [2.5], remainder: 0 })
  })

  it('an unloadable load reports the loadable load below it and the remainder', () => {
    expect(platesPerSide(L(101), 20, KG)).toEqual({
      perSide: [25, 15],
      loadable: 100,
      remainder: 1,
      barOnly: false,
    })
    expect(platesPerSide(L(47, 'lb'), 45, LB)).toEqual({
      perSide: [],
      loadable: 45,
      remainder: 2,
      barOnly: false,
    })
  })

  it('at or under the bar is bar only', () => {
    const barOnly = { perSide: [], loadable: 20, remainder: 0, barOnly: true }
    expect(platesPerSide(L(20), 20, KG)).toEqual(barOnly)
    expect(platesPerSide(L(10), 20, KG)).toEqual(barOnly)
  })

  it('bar 0 loads the whole total', () => {
    expect(platesPerSide(L(50), 0, KG)).toEqual({
      perSide: [25],
      loadable: 50,
      remainder: 0,
      barOnly: false,
    })
    expect(platesPerSide(L(0), 0, KG)).toEqual({
      perSide: [],
      loadable: 0,
      remainder: 0,
      barOnly: false,
    })
  })

  it('rejects bad bars, plates and loads', () => {
    expect(() => platesPerSide(L(100), -1, KG)).toThrow(RangeError)
    expect(() => platesPerSide(L(100), 20, [0])).toThrow(RangeError)
    // Below the 0.001 the maths works in: rejected rather than looping forever.
    expect(() => platesPerSide(L(100), 20, [0.0004])).toThrow(/at least 0.001/)
    expect(() => platesPerSide(L(100), 20, [20, 0.0001])).toThrow(/at least 0.001/)
    expect(platesPerSide(L(20.002), 20, [0.001]).perSide).toEqual([0.001])
    expect(() => platesPerSide(L(Number.NaN), 20, KG)).toThrow(RangeError)
  })
})

describe('plateLine', () => {
  const ex = (equipment: Exercise['equipment']) => ({ equipment })

  it('non-barbell equipment returns null', () => {
    for (const equipment of ['dumbbell', 'band', 'machine', 'cable', 'bodyweight'] as const) {
      expect(plateLine(ex(equipment), L(100))).toBeNull()
    }
    expect(plateLine(ex('barbell'), null)).toBeNull()
  })

  it('uses the default bar and plates for the load unit', () => {
    expect(plateLine(ex('barbell'), L(100))?.perSide).toEqual([25, 15])
    expect(plateLine(ex('barbell'), L(135, 'lb'))?.perSide).toEqual([45])
    expect(plateLine(ex('barbell'), L(100), { bar: 0 })?.perSide).toEqual([25, 25])
  })
})
