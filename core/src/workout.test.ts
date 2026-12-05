import { describe, expect, it } from 'vitest'
import { KG_PER_LB } from './units.ts'
import {
  compareWorkouts,
  isDone,
  isFinished,
  loadKg,
  openWorkoutId,
  type SetLog,
  type Workout,
} from './workout.ts'

const set = (completedAt: string | null): SetLog => ({
  id: 's1',
  exerciseId: 'x',
  kind: 'working',
  load: { value: 100, unit: 'kg' },
  reps: 5,
  rir: null,
  completedAt,
})

const workout = (over: Partial<Workout> = {}): Workout => ({
  id: 'w1',
  routineId: null,
  startedAt: '2026-11-17T10:00:00Z',
  endedAt: '2026-11-17T11:00:00Z',
  name: null,
  note: null,
  sets: [],
  ...over,
})

describe('loadKg', () => {
  it('passes kg through', () => {
    expect(loadKg({ value: 100, unit: 'kg' })).toBe(100)
  })

  it('converts lb', () => {
    expect(loadKg({ value: 225, unit: 'lb' })).toBe(225 * KG_PER_LB)
  })

  it('keeps null as null', () => {
    expect(loadKg(null)).toBeNull()
  })
})

describe('isDone', () => {
  it('is true once completedAt is set', () => {
    expect(isDone(set('2026-11-17T10:00:00Z'))).toBe(true)
  })

  it('is false while planned', () => {
    expect(isDone(set(null))).toBe(false)
  })
})

describe('isFinished', () => {
  it('is true when endedAt is set', () => {
    expect(isFinished(workout())).toBe(true)
  })

  it('is false while in progress', () => {
    expect(isFinished(workout({ endedAt: null }))).toBe(false)
  })
})

describe('compareWorkouts', () => {
  it('orders chronologically across timezone offsets', () => {
    const earlier = workout({ id: 'a', startedAt: '2026-11-17T10:00:00Z' })
    const later = workout({ id: 'b', startedAt: '2026-11-17T06:00:00-05:00' })
    expect([later, earlier].sort(compareWorkouts).map((w) => w.id)).toEqual(['a', 'b'])
  })

  it('treats equivalent instants in different offsets as equal before tie-breaking', () => {
    const z = workout({
      id: 'b',
      startedAt: '2026-11-17T10:00:00Z',
      endedAt: '2026-11-17T11:00:00Z',
    })
    const est = workout({
      id: 'a',
      startedAt: '2026-11-17T05:00:00-05:00',
      endedAt: '2026-11-17T06:00:00-05:00',
    })
    expect([z, est].sort(compareWorkouts).map((w) => w.id)).toEqual(['a', 'b'])
  })

  it('tie-breaks by endedAt then id', () => {
    const a = workout({ id: 'a', endedAt: '2026-11-17T10:30:00Z' })
    const b = workout({ id: 'b', endedAt: '2026-11-17T10:45:00Z' })
    const c = workout({ id: 'c', endedAt: '2026-11-17T10:45:00Z' })
    const open = workout({ id: '0', endedAt: null })
    expect([open, c, b, a].sort(compareWorkouts).map((w) => w.id)).toEqual(['a', 'b', 'c', '0'])
  })
})

describe('openWorkoutId', () => {
  it('is null when every workout is finished or there are none', () => {
    expect(openWorkoutId([])).toBeNull()
    expect(openWorkoutId([workout()])).toBeNull()
  })

  it('picks the latest started open workout across timezone offsets', () => {
    // 06:30-05:00 is 11:30Z, later than 11:00Z although it sorts earlier as a string.
    const utc = workout({ id: 'a', startedAt: '2026-11-17T11:00:00Z', endedAt: null })
    const offset = workout({ id: 'b', startedAt: '2026-11-17T06:30:00-05:00', endedAt: null })
    const finished = workout({ id: 'c', startedAt: '2026-11-18T10:00:00Z' })
    expect(openWorkoutId([offset, finished, utc])).toBe('b')
    expect(openWorkoutId([utc, offset])).toBe('b')
  })

  it('breaks a start-time tie by id, like compareWorkouts', () => {
    const x = workout({ id: 'x', endedAt: null })
    const y = workout({ id: 'y', endedAt: null })
    expect(openWorkoutId([y, x])).toBe('y')
  })
})
