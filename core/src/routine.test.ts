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

describe('assertValidRoutineItem new rules', () => {
  const step = { value: 2.5, unit: 'kg' as const }

  it('accepts triple with a ceiling above the base sets or none, and greyskull', () => {
    for (const maxSets of [4, 10, null]) {
      expect(() =>
        assertValidRoutineItem(
          baseItem({ progression: { kind: 'triple', step, deload: null, maxSets } }),
        ),
      ).not.toThrow()
    }
    expect(() =>
      assertValidRoutineItem(
        baseItem({
          progression: { kind: 'greyskull', step, deload: { afterMisses: 1, factor: 0.9 } },
        }),
      ),
    ).not.toThrow()
  })

  it('rejects a triple ceiling at or below the base sets or above 10', () => {
    for (const maxSets of [3, 2, 11, 4.5]) {
      expect(() =>
        assertValidRoutineItem(
          baseItem({ progression: { kind: 'triple', step, deload: null, maxSets } }),
        ),
      ).toThrow(RangeError)
    }
  })

  it('checks pyramid invariants', () => {
    const pyramid = [
      { reps: 10, load: null, restSeconds: null },
      { reps: null, load: null, restSeconds: 60 },
    ]
    const none = { kind: 'none' } as const
    expect(() =>
      assertValidRoutineItem(baseItem({ targetSets: 2, progression: none, pyramid })),
    ).not.toThrow()
    expect(() => assertValidRoutineItem(baseItem({ targetSets: 2, pyramid }))).toThrow(RangeError)
    expect(() =>
      assertValidRoutineItem(baseItem({ targetSets: 3, progression: none, pyramid })),
    ).toThrow(RangeError)
    expect(() =>
      assertValidRoutineItem(
        baseItem({
          targetSets: 1,
          progression: none,
          pyramid: [{ reps: 0, load: null, restSeconds: null }],
        }),
      ),
    ).toThrow(RangeError)
  })
})
