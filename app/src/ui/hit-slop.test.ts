import { describe, expect, it } from 'vitest'
import { MIN_TARGET } from '../theme/tokens.ts'
import { hitSlopFor } from './hit-slop.ts'

describe('hitSlopFor', () => {
  it('pads a small target out to 44 pt on each axis', () => {
    expect(MIN_TARGET).toBe(44)
    expect(hitSlopFor(20, 30)).toEqual({ top: 7, bottom: 7, left: 12, right: 12 })
  })

  it('adds nothing to a target that is already big enough', () => {
    expect(hitSlopFor(200, 50)).toEqual({ top: 0, bottom: 0, left: 0, right: 0 })
  })

  it('pads an unmeasured target fully', () => {
    expect(hitSlopFor(0, 0)).toEqual({ top: 22, bottom: 22, left: 22, right: 22 })
  })
})
