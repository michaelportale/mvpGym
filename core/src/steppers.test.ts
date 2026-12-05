import { describe, expect, it } from 'vitest'
import {
  carryForwardPatches,
  completeBlocker,
  type KeypadKey,
  keypadValue,
  openKeypad,
  pressKey,
  stepLoad,
  stepReps,
} from './steppers.ts'
import type { Load, SetLog } from './workout.ts'

const kg = (value: number): Load => ({ value, unit: 'kg' })

describe('steppers', () => {
  it('chips add without floating-point noise', () => {
    expect(stepLoad(0.1, 0.2, 1)).toBe(0.3)
    expect(stepLoad(22.5, 2.5, 2)).toBe(27.5)
    expect(stepLoad(1.1, 1.1, 2)).toBe(3.3)
    expect(stepLoad(135, 5, -2)).toBe(125)
  })

  it('never goes below 0 and treats an empty load as 0', () => {
    expect(stepLoad(2.5, 5, -1)).toBe(0)
    expect(stepLoad(null, 2.5, 1)).toBe(2.5)
    expect(stepReps(0, -1)).toBe(0)
    expect(stepReps(null, 1)).toBe(1)
    expect(stepReps(5, 1)).toBe(6)
  })

  it('rejects a bad step', () => {
    expect(() => stepLoad(10, 0, 1)).toThrow(RangeError)
  })
})

describe('keypad', () => {
  const type = (start: number | null, keys: KeypadKey[], mode: 'load' | 'reps' = 'load') =>
    keys.reduce((state, key) => pressKey(state, key, mode), openKeypad(start))

  it('typing replaces first', () => {
    expect(keypadValue(type(100, ['8']))).toBe(8)
    expect(keypadValue(type(100, ['8', '5']))).toBe(85)
    expect(keypadValue(type(100, ['.']))).toBe(0)
    expect(type(100, ['.', '5']).text).toBe('0.5')
    expect(keypadValue(type(100, ['backspace']))).toBeNull()
  })

  it('one decimal only', () => {
    expect(type(null, ['2', '.', '5', '.', '5']).text).toBe('2.55')
  })

  it('reps stay whole', () => {
    expect(type(null, ['8', '.', '5'], 'reps').text).toBe('85')
  })

  it('6 character limit', () => {
    expect(type(null, ['1', '2', '3', '4', '.', '5', '6']).text).toBe('1234.5')
  })

  it('edits after the first key, and a leading zero is replaced', () => {
    expect(type(null, ['0', '7']).text).toBe('7')
    expect(type(null, ['4', '5', 'backspace']).text).toBe('4')
    expect(keypadValue(type(null, ['4', '.']))).toBe(4)
    expect(keypadValue(openKeypad(null))).toBeNull()
    expect(keypadValue(openKeypad(62.5))).toBe(62.5)
  })

  it('Complete is blocked until load then reps', () => {
    const external = { loadKind: 'external' as const }
    expect(completeBlocker({ load: null, reps: null }, external)).toBe('load')
    expect(completeBlocker({ load: kg(100), reps: null }, external)).toBe('reps')
    expect(completeBlocker({ load: kg(100), reps: 5 }, external)).toBeNull()
    expect(completeBlocker({ load: null, reps: 5 }, { loadKind: 'bodyweight' })).toBeNull()
    expect(completeBlocker({ load: null, reps: null }, { loadKind: 'bodyweight' })).toBe('reps')
  })
})

describe('carryForwardPatches', () => {
  let n = 0
  const set = (load: Load | null, over: Partial<SetLog> = {}): SetLog => ({
    id: `s${n++}`,
    exerciseId: 'bench',
    kind: 'working',
    load,
    reps: 5,
    rir: null,
    completedAt: null,
    ...over,
  })

  it('a changed load carries to later undone sets that held the old load', () => {
    const sets = [set(kg(100)), set(kg(100)), set(kg(100))]
    const [first, second, third] = sets
    if (!first || !second || !third) throw new Error('fixture')
    expect(carryForwardPatches(sets, { ...first, load: kg(105) }, kg(100))).toEqual([
      { id: second.id, load: kg(105) },
      { id: third.id, load: kg(105) },
    ])
    expect(carryForwardPatches(sets, { ...first, load: kg(100) }, kg(100))).toEqual([])
  })

  it('an explicitly different later set and done sets are untouched', () => {
    const changed = set(kg(100))
    const sets = [
      set(kg(100), { completedAt: '2026-12-01T10:00:00Z' }),
      changed,
      set(kg(100), { completedAt: '2026-12-01T10:05:00Z' }),
      set(kg(90)),
      set(kg(100), { exerciseId: 'row' }),
      set(kg(100), { kind: 'warmup' }),
      set({ value: 100, unit: 'lb' }),
      set(kg(100)),
    ]
    const last = sets.at(-1)
    expect(carryForwardPatches(sets, { ...changed, load: kg(110) }, kg(100))).toEqual([
      { id: last?.id, load: kg(110) },
    ])
  })
})
