import { describe, expect, it, vi } from 'vitest'
import { randomBytes } from './random.ts'

describe('randomBytes', () => {
  it('returns the requested number of bytes', () => {
    expect(randomBytes(10)).toHaveLength(10)
    expect(randomBytes(0)).toHaveLength(0)
  })

  it('falls back to Math.random when crypto.getRandomValues is missing', () => {
    const spy = vi.spyOn(Math, 'random').mockReturnValue(0.5)
    try {
      expect([...randomBytes(2, null)]).toEqual([128, 128])
    } finally {
      spy.mockRestore()
    }
  })

  it('uses getRandomValues when present', () => {
    const fill = (array: Uint8Array) => array.fill(7)
    expect([...randomBytes(3, fill)]).toEqual([7, 7, 7])
  })
})
