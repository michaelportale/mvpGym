import { describe, expect, it } from 'vitest'
import { assertValidRoutineItem, type RoutineItem } from './routine.ts'

const baseItem = (over: Partial<RoutineItem> = {}): RoutineItem => ({
  id: 'ri-1',
  exerciseId: 'squat',
  targetSets: 3,
  reps: { min: 5, max: 5 },
  targetRir: 2,
  restSeconds: 180,
  progression: { kind: 'linear', step: { value: 2.5, unit: 'kg' }, deload: null },
  note: null,
  ...over,
})

describe('assertValidRoutineItem', () => {
  it('accepts valid linear, double, and none rules', () => {
    expect(() => assertValidRoutineItem(baseItem())).not.toThrow()
    expect(() =>
      assertValidRoutineItem(
        baseItem({
          reps: { min: 8, max: 12 },
          targetRir: null,
          restSeconds: null,
          progression: {
            kind: 'double',
            step: { value: 5, unit: 'lb' },
            deload: { afterMisses: 3, factor: 0.9 },
          },
        }),
      ),
    ).not.toThrow()
    expect(() => assertValidRoutineItem(baseItem({ progression: { kind: 'none' } }))).not.toThrow()
  })

  it('rejects invalid sets, rep ranges, rir, and rest', () => {
    expect(() => assertValidRoutineItem(baseItem({ targetSets: 0 }))).toThrow(RangeError)
    expect(() => assertValidRoutineItem(baseItem({ targetSets: 2.5 }))).toThrow(RangeError)
    expect(() => assertValidRoutineItem(baseItem({ reps: { min: 0, max: 5 } }))).toThrow(RangeError)
    expect(() => assertValidRoutineItem(baseItem({ reps: { min: 10, max: 8 } }))).toThrow(
      RangeError,
    )
    expect(() => assertValidRoutineItem(baseItem({ targetRir: -1 }))).toThrow(RangeError)
    expect(() => assertValidRoutineItem(baseItem({ targetRir: 1.5 }))).toThrow(RangeError)
    expect(() => assertValidRoutineItem(baseItem({ restSeconds: -10 }))).toThrow(RangeError)
  })

  it('rejects invalid progression step and deload settings', () => {
    expect(() =>
      assertValidRoutineItem(
        baseItem({
          progression: { kind: 'linear', step: { value: 0, unit: 'kg' }, deload: null },
        }),
      ),
    ).toThrow(RangeError)
    expect(() =>
      assertValidRoutineItem(
        baseItem({
          progression: {
            kind: 'linear',
            step: { value: 2.5, unit: 'kg' },
            deload: { afterMisses: 0, factor: 0.9 },
          },
        }),
      ),
    ).toThrow(RangeError)
    expect(() =>
      assertValidRoutineItem(
        baseItem({
          progression: {
            kind: 'double',
            step: { value: 2.5, unit: 'kg' },
            deload: { afterMisses: 2, factor: 1 },
          },
        }),
      ),
    ).toThrow(RangeError)
    expect(() =>
      assertValidRoutineItem(
        baseItem({
          progression: {
            kind: 'double',
            step: { value: 2.5, unit: 'kg' },
            deload: { afterMisses: 2, factor: 0 },
          },
        }),
      ),
    ).toThrow(RangeError)
  })
})
