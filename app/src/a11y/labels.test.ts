import { describe, expect, it } from 'vitest'
import {
  loadWords,
  movedAnnouncement,
  moveLabel,
  moveRefusedAnnouncement,
  NOT_SET,
  repsWords,
  setRowLabel,
} from './labels.ts'

describe('a11y labels', () => {
  it('set row label reads load unit and reps in words', () => {
    expect(
      setRowLabel({
        index: 2,
        load: { value: 75, unit: 'lb' },
        loadMeans: 'total',
        reps: 8,
        state: 'done',
      }),
    ).toBe('Set 2, 75 pounds, 8 reps, done')
    expect(
      setRowLabel({
        index: 1,
        load: { value: 102.5, unit: 'kg' },
        loadMeans: null,
        reps: 1,
        state: 'active',
        previous: { load: { value: 100, unit: 'kg' }, loadMeans: null, reps: 3 },
      }),
    ).toBe('Set 1, 102.5 kilograms, 1 rep, current, previous 100 kilograms, 3 reps')
  })

  it('empty reps reads not set', () => {
    expect(NOT_SET).toBe('not set')
    expect(repsWords(null)).toBe('reps not set')
    expect(loadWords(null, null)).toBe('weight not set')
    expect(
      setRowLabel({ index: 3, load: null, loadMeans: null, reps: null, state: 'pending' }),
    ).toBe('Set 3, weight not set, reps not set, to do')
  })

  it('per-hand dumbbell load reads each', () => {
    expect(loadWords({ value: 30, unit: 'lb' }, 'each')).toBe('30 pounds each')
    expect(loadWords({ value: 1, unit: 'kg' }, 'each')).toBe('1 kilogram each')
  })

  it('reorder label names the exercise and direction', () => {
    expect(moveLabel('Squat', 'up')).toBe('Move Squat up')
    expect(moveLabel('Bench press', 'down')).toBe('Move Bench press down')
  })

  it('move announcement states new position', () => {
    expect(movedAnnouncement('Bench press', 2)).toBe('Bench press moved to position 2')
    expect(moveRefusedAnnouncement('Squat', 'up')).toBe('Squat is already first')
    expect(moveRefusedAnnouncement('Squat', 'down')).toBe('Squat is already last')
  })
})
