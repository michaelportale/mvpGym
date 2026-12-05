import { describe, expect, it } from 'vitest'
import { nextSide, pairStatus, type SidedSet, sidePairs } from './per-side.ts'

const done = '2026-12-05T10:00:00Z'
const row = (id: string, over: Partial<SidedSet> = {}): SidedSet => ({
  id,
  side: null,
  parentId: null,
  completedAt: null,
  ...over,
})
const left = (id: string, completedAt: string | null = null) =>
  row(id, { side: 'left', completedAt })
const right = (id: string, parentId: string, completedAt: string | null = null) =>
  row(id, { side: 'right', parentId, completedAt })

describe('sidePairs', () => {
  it('pairs each right row with the left row it points at, in left order', () => {
    const sets = [left('l1'), row('plain'), right('r2', 'l2'), left('l2'), right('r1', 'l1')]
    expect(sidePairs(sets).map((pair) => [pair.left.id, pair.right.id])).toEqual([
      ['l1', 'r1'],
      ['l2', 'r2'],
    ])
  })

  it('returns nothing for an empty or unsided list', () => {
    expect(sidePairs([])).toEqual([])
    expect(sidePairs([row('a'), row('b')])).toEqual([])
  })

  it('throws RangeError on an orphan right, a left without a right, or two rights', () => {
    expect(() => sidePairs([right('r', 'missing')])).toThrow(RangeError)
    expect(() => sidePairs([left('l')])).toThrow(RangeError)
    expect(() => sidePairs([left('l'), right('r1', 'l'), right('r2', 'l')])).toThrow(RangeError)
  })
})

describe('pairStatus', () => {
  it('a pair with one side done is half-done', () => {
    expect(pairStatus({ left: left('l', done), right: right('r', 'l') })).toBe('half')
    expect(pairStatus({ left: left('l'), right: right('r', 'l', done) })).toBe('half')
  })

  it('is undone with neither side and done with both', () => {
    expect(pairStatus({ left: left('l'), right: right('r', 'l') })).toBe('undone')
    expect(pairStatus({ left: left('l', done), right: right('r', 'l', done) })).toBe('done')
  })
})

describe('nextSide', () => {
  it('is left first, then whichever side is still undone', () => {
    expect(nextSide({ left: left('l'), right: right('r', 'l') })).toBe('left')
    expect(nextSide({ left: left('l', done), right: right('r', 'l') })).toBe('right')
    expect(nextSide({ left: left('l'), right: right('r', 'l', done) })).toBe('left')
    expect(nextSide({ left: left('l', done), right: right('r', 'l', done) })).toBeNull()
  })
})
