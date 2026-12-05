import { describe, expect, it } from 'vitest'
import { clockAt } from './clock.ts'

describe('device clock', () => {
  it('writes now with the device offset, never Z', () => {
    const now = clockAt(
      () => Date.parse('2026-12-05T23:30:00Z'),
      () => -300,
    )
    expect(now()).toBe('2026-12-05T18:30:00.000-05:00')
  })

  it('reads the offset each time, so a zone change applies to the next write', () => {
    let offset = 60
    const now = clockAt(
      () => Date.parse('2026-12-05T23:30:00Z'),
      () => offset,
    )
    expect(now()).toBe('2026-12-06T00:30:00.000+01:00')
    offset = -480
    expect(now()).toBe('2026-12-05T15:30:00.000-08:00')
  })
})
