import { describe, expect, it } from 'vitest'
import { whenText } from './time-words.ts'

describe('whenText', () => {
  it('reads a server time at the device offset', () => {
    expect(whenText('2026-12-04T23:30:00.000Z', 60)).toBe('5 Dec 2026, 00:30')
    expect(whenText('not a time', 0)).toBe('unknown time')
  })
})
