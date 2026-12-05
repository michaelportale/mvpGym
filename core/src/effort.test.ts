import { describe, expect, it } from 'vitest'
import { farFromFailure, RIR_CHIPS, rirChoice, tapRirChip } from './effort.ts'
import { stubRegister } from './testing/register.ts'

describe('effort', () => {
  it('RIR 4 and up is far from failure, 0 to 3 is not, a warm-up never is', () => {
    for (const rir of [0, 1, 2, 3]) expect(farFromFailure({ kind: 'working', rir })).toBe(false)
    for (const rir of [4, 5, 9]) expect(farFromFailure({ kind: 'working', rir })).toBe(true)
    expect(farFromFailure({ kind: 'working', rir: null })).toBe(false)
    expect(farFromFailure({ kind: 'warmup', rir: 6 })).toBe(false)
  })

  it('reads the far-from-failure cut-off from the register', () => {
    const register = stubRegister('effort-proximity', 'farFromFailureRir', 3)
    expect(farFromFailure({ kind: 'working', rir: 3 }, register)).toBe(true)
  })

  it('a stored 7 reads as the 5+ chip', () => {
    expect(RIR_CHIPS).toEqual([0, 1, 2, 3, 4, '5+'])
    expect(rirChoice(7)).toBe('5+')
    expect(rirChoice(5)).toBe('5+')
    expect(rirChoice(0)).toBe(0)
    expect(rirChoice(3)).toBe(3)
    expect(rirChoice(null)).toBeNull()
  })

  it('picking a chip writes it, 5+ stores 5, and tapping the selected chip clears', () => {
    expect(tapRirChip(null, 0)).toBe(0)
    expect(tapRirChip(2, 3)).toBe(3)
    expect(tapRirChip(null, '5+')).toBe(5)
    expect(tapRirChip(3, 3)).toBeNull()
    expect(tapRirChip(7, '5+')).toBeNull()
    expect(tapRirChip(5, '5+')).toBeNull()
  })
})
