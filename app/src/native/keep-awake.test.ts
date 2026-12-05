import { describe, expect, it } from 'vitest'
import { createKeepAwake } from './keep-awake.ts'

describe('keep awake', () => {
  it('activates once while a session is open and releases when it closes', () => {
    const calls: string[] = []
    const keep = createKeepAwake({
      activate: async () => {
        calls.push('on')
      },
      deactivate: async () => {
        calls.push('off')
      },
    })
    keep.set(true)
    keep.set(true)
    keep.set(false)
    keep.set(false)
    expect(calls).toEqual(['on', 'off'])
  })

  it('a failing platform call never throws or rejects', async () => {
    const keep = createKeepAwake({
      activate: () => Promise.reject(new Error('unavailable')),
      deactivate: () => {
        throw new Error('unavailable')
      },
    })
    expect(() => keep.set(true)).not.toThrow()
    expect(() => keep.set(false)).not.toThrow()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
})
