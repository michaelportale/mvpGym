import { describe, expect, it } from 'vitest'
import { createTapGuard } from './tap-guard.ts'

describe('repeat-tap guard', () => {
  it('ignores a second press inside the window and accepts one after it', () => {
    const guard = createTapGuard(800)
    expect(guard.accept(1000)).toBe(true)
    expect(guard.accept(1500)).toBe(false)
    expect(guard.accept(1799)).toBe(false)
    expect(guard.accept(1800)).toBe(true)
  })

  it('a clock that jumps backwards never locks the button for good', () => {
    const guard = createTapGuard(800)
    expect(guard.accept(10_000)).toBe(true)
    expect(guard.accept(500)).toBe(true)
  })
})
