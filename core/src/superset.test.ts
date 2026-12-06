import { describe, expect, it } from 'vitest'
import { restSecondsFor, restsAfterSet } from './rest-timer.ts'
import {
  cursorSet,
  moveWithGroups,
  nextSetAfter,
  normalizeGroups,
  rounds,
  type SupersetSet,
} from './superset.ts'

const row = (id: string, exerciseId: string, over: Partial<SupersetSet> = {}): SupersetSet => ({
  id,
  exerciseId,
  kind: 'working',
  group: null,
  parentId: null,
  completedAt: null,
  ...over,
})
const ids = (list: readonly { id: string }[]) => list.map((set) => set.id)
const done = { completedAt: '2026-12-01T10:00:00Z' }

describe('supersets', () => {
  it('members alternate set by set', () => {
    const sets = [
      row('w', 'warm'),
      row('a1', 'a', { group: 'g' }),
      row('a2', 'a', { group: 'g' }),
      row('b1', 'b', { group: 'g' }),
      row('b1d', 'b', { group: 'g', kind: 'drop', parentId: 'b1' }),
      row('b2', 'b', { group: 'g' }),
      row('c1', 'c'),
    ]
    expect(rounds(sets).map(ids)).toEqual([['w'], ['a1', 'b1', 'b1d'], ['a2', 'b2'], ['c1']])
    expect(nextSetAfter(sets, 'a1')?.id).toBe('b1')
    expect(nextSetAfter(sets, 'b1d')?.id).toBe('a2')
    const withA2Done = sets.map((set) => (set.id === 'a2' ? { ...set, ...done } : set))
    expect(nextSetAfter(withA2Done, 'b1d')?.id).toBe('b2')
    const allDone = sets.map((set) => ({ ...set, ...done }))
    expect(nextSetAfter(allDone, 'c1')).toBeNull()
  })

  it('uneven members skip the empty one', () => {
    const sets = [
      row('a1', 'a', { group: 'g' }),
      row('a2', 'a', { group: 'g' }),
      row('a3', 'a', { group: 'g' }),
      row('b1', 'b', { group: 'g' }),
    ]
    expect(rounds(sets).map(ids)).toEqual([['a1', 'b1'], ['a2'], ['a3']])
    expect(nextSetAfter(sets, 'a2')?.id).toBe('a3')
  })

  it('rest starts after the last member with the longest rest', () => {
    const sets = [
      row('a1', 'a', { group: 'g' }),
      row('a2', 'a', { group: 'g' }),
      row('b1', 'b', { group: 'g' }),
      row('b2', 'b', { group: 'g' }),
    ]
    expect(restsAfterSet(sets, 'a1')).toBe(false)
    const a1Done = sets.map((set) => (set.id === 'a1' ? { ...set, ...done } : set))
    expect(restsAfterSet(a1Done, 'b1')).toBe(true)
    expect(restSecondsFor({ restSeconds: 60 }, [{ restSeconds: 120 }])).toBe(120)
    expect(restsAfterSet([row('x1', 'x'), row('x2', 'x')], 'x1')).toBe(true)
    expect(restsAfterSet([row('x1', 'x', { kind: 'warmup' })], 'x1')).toBe(false)
  })

  it('a group of one dissolves', () => {
    const items = [
      { id: '1', exerciseId: 'a', group: 'g' },
      { id: '2', exerciseId: 'a', group: 'g' },
      { id: '3', exerciseId: 'b', group: 'h' },
      { id: '4', exerciseId: 'c', group: 'h' },
    ]
    expect(normalizeGroups(items).map((item) => item.group)).toEqual([null, null, 'h', 'h'])
  })

  it('keeps a group adjacent', () => {
    const items = [
      { id: '1', exerciseId: 'a', group: 'g' },
      { id: '2', exerciseId: 'x', group: null },
      { id: '3', exerciseId: 'b', group: 'g' },
    ]
    expect(ids(normalizeGroups(items))).toEqual(['1', '3', '2'])
  })

  it('moving a member moves the group', () => {
    const items = [
      { id: 'x', group: null },
      { id: 'a', group: 'g' },
      { id: 'b', group: 'g' },
      { id: 'y', group: null },
    ]
    expect(ids(moveWithGroups(items, 'b', -1))).toEqual(['a', 'b', 'x', 'y'])
    expect(ids(moveWithGroups(items, 'a', 1))).toEqual(['x', 'y', 'a', 'b'])
    expect(ids(moveWithGroups(items, 'a', -5))).toEqual(['a', 'b', 'x', 'y'])
  })

  it('a single exercise jumps a whole group', () => {
    const items = [
      { id: 'x', group: null },
      { id: 'a', group: 'g' },
      { id: 'b', group: 'g' },
    ]
    const moved = moveWithGroups(items, 'x', 1)
    expect(ids(moved)).toEqual(['a', 'b', 'x'])
    expect(moved.find((item) => item.id === 'x')?.group).toBeNull()
  })

  it('warm-ups in a superset come first, each on its own, and never join a round', () => {
    const sets = [
      row('wa', 'a', { group: 'g', kind: 'warmup' }),
      row('a1', 'a', { group: 'g' }),
      row('a2', 'a', { group: 'g' }),
      row('wb', 'b', { group: 'g', kind: 'warmup' }),
      row('b1', 'b', { group: 'g' }),
      row('b2', 'b', { group: 'g' }),
    ]
    expect(rounds(sets).map(ids)).toEqual([['wa'], ['wb'], ['a1', 'b1'], ['a2', 'b2']])
    expect(restsAfterSet(sets, 'wb')).toBe(false)
  })
})

describe('session cursor (S1, S12, S17)', () => {
  it('is the first undone set in round order', () => {
    const sets = [
      row('a1', 'a', { group: 'g', ...done }),
      row('a2', 'a', { group: 'g' }),
      row('b1', 'b', { group: 'g' }),
      row('b2', 'b', { group: 'g' }),
    ]
    expect(cursorSet(sets)?.id).toBe('b1')
    expect(cursorSet(sets.map((set) => ({ ...set, ...done })))).toBeNull()
  })

  it('a half-done per-side pair wins over an earlier untouched set', () => {
    const sets = [
      { ...row('s1l', 'x'), side: 'left' as const },
      { ...row('s1r', 'x', { parentId: 's1l' }), side: 'right' as const },
      { ...row('s2l', 'x', done), side: 'left' as const },
      { ...row('s2r', 'x', { parentId: 's2l' }), side: 'right' as const },
    ]
    expect(cursorSet(sets)?.id).toBe('s2r')
  })
})
