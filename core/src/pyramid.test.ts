import { describe, expect, it } from 'vitest'
import type { Exercise } from './exercise.ts'
import {
  PYRAMID_PRESETS,
  pyramidFromPreset,
  pyramidLabel,
  pyramidOff,
  pyramidOn,
  pyramidTargetAt,
} from './pyramid.ts'
import { assertValidRoutineItem, type PyramidSet, type RoutineItem } from './routine.ts'
import { planSession } from './session-plan.ts'
import type { Load, SetLog, Workout } from './workout.ts'

const kg = (value: number): Load => ({ value, unit: 'kg' })
const item = (over: Partial<RoutineItem> = {}): RoutineItem => ({
  id: 'ri',
  exerciseId: 'curl',
  targetSets: 4,
  reps: { min: 8, max: 12 },
  targetRir: null,
  restSeconds: 60,
  progression: { kind: 'double', step: kg(2.5), deload: null },
  note: null,
  ...over,
})
const p = (reps: number | null, load: Load | null = null): PyramidSet => ({
  reps,
  load,
  restSeconds: null,
})
const pyramidItem = (sets: PyramidSet[]) =>
  item({ targetSets: sets.length, progression: { kind: 'none' }, pyramid: sets })

describe('pyramid helpers', () => {
  it('pyramidOn starts from flat sets and reps clamped to 1..10', () => {
    const on = pyramidOn(item())
    expect(on).toMatchObject({ targetSets: 4, progression: { kind: 'none' } })
    expect(on.pyramid).toEqual([p(8), p(8), p(8), p(8)])
    expect(() => assertValidRoutineItem(on)).not.toThrow()
    expect(pyramidOn(item({ targetSets: 14 })).pyramid).toHaveLength(10)
    expect(pyramidOn(item({ targetSets: 14 })).targetSets).toBe(10)
  })

  it('pyramidOff returns count and first numeric target, else 10', () => {
    const off = pyramidOff(pyramidItem([p(null), p(6), p(4)]))
    expect(off).toMatchObject({ targetSets: 3, reps: { min: 6, max: 12 }, pyramid: null })
    expect(pyramidOff(pyramidItem([p(null), p(null)]))).toMatchObject({
      targetSets: 2,
      reps: { min: 10, max: 12 },
    })
    expect(pyramidOff(pyramidOn(item()))).toEqual({
      ...item(),
      progression: { kind: 'none' },
      pyramid: null,
    })
  })

  it('pyramidLabel joins targets with max', () => {
    expect(pyramidLabel(pyramidItem([p(12), p(10), p(8), p(null)]))).toBe('12 · 10 · 8 · max')
    expect(pyramidLabel(item())).toBe('4 × 8–12')
    expect(pyramidLabel(item({ reps: { min: 5, max: 5 } }))).toBe('4 × 5')
  })

  it('extra set past the list copies the last target', () => {
    const pyramid = pyramidItem([p(12), p(10, kg(20)), p(null)])
    expect(pyramidTargetAt(pyramid, 1)).toEqual(p(10, kg(20)))
    expect(pyramidTargetAt(pyramid, 3)).toEqual(p(null))
    expect(pyramidTargetAt(pyramid, 7)).toEqual(p(null))
    expect(pyramidTargetAt(item(), 0)).toBeNull()
  })

  it('presets are four valid pyramids', () => {
    expect(PYRAMID_PRESETS).toHaveLength(4)
    expect(new Set(PYRAMID_PRESETS.map((preset) => preset.id)).size).toBe(4)
    for (const preset of PYRAMID_PRESETS) {
      const applied = pyramidFromPreset(item(), preset.id)
      expect(() => assertValidRoutineItem(applied)).not.toThrow()
      expect(applied.pyramid?.map((set) => set.reps)).toEqual(preset.reps)
    }
  })
})

describe('planSession with pyramids', () => {
  const curl: Exercise = {
    id: 'curl',
    name: 'Curl',
    equipment: 'dumbbell',
    primary: ['biceps'],
    secondary: [],
    mechanic: 'isolation',
    loadKind: 'external',
    perSide: false,
    instructions: [],
    images: [],
    source: 'custom',
  }
  const lookup = (id: string) => (id === 'curl' ? curl : undefined)
  const routine = (it: RoutineItem) => ({ id: 'r1', name: 'Arms', note: null, items: [it] })
  let n = 0
  const set = (load: Load | null, reps: number, done = true): SetLog => ({
    id: `s${n++}`,
    exerciseId: 'curl',
    kind: 'working',
    load,
    reps,
    rir: null,
    completedAt: done ? '2026-12-01T10:10:00Z' : null,
  })
  const workout = (id: string, day: string, sets: SetLog[], routineId = 'r1'): Workout => ({
    id,
    routineId,
    startedAt: `2026-12-${day}T10:00:00Z`,
    endedAt: `2026-12-${day}T11:00:00Z`,
    name: null,
    note: null,
    sets,
  })
  const pyramid = pyramidItem([p(12, kg(10)), p(10, kg(12)), p(null)])

  it('planSession opens each pyramid set at its own target and the max set empty', () => {
    const [plan] = planSession(routine(pyramid), lookup, [])
    expect(plan?.sets.map((s) => [s.reps, s.amrap])).toEqual([
      [12, false],
      [10, false],
      [null, true],
    ])
  })

  it('planSession takes each pyramid set load from the same set last time', () => {
    const history = [
      workout('w1', '01', [set(kg(8), 12), set(kg(9), 10), set(kg(5), 20)]),
      workout('w2', '03', [set(kg(11), 12), set(kg(13), 10), set(kg(7), 18)]),
      workout('w3', '05', [set(kg(30), 12), set(kg(30), 10), set(kg(30), 9)], 'other'),
    ]
    const [plan] = planSession(routine(pyramid), lookup, history)
    expect(plan?.sets.map((s) => s.load)).toEqual([kg(11), kg(13), kg(7)])
  })

  it('planSession falls back to the planned set load then empty', () => {
    const history = [workout('w1', '01', [set(kg(11), 12, false), set(kg(13), 10)])]
    const [plan] = planSession(routine(pyramid), lookup, history)
    expect(plan?.sets.map((s) => s.load)).toEqual([kg(10), kg(13), null])
  })

  it('a second pyramid item of the same exercise reads its own sets from last time', () => {
    const twice = {
      id: 'r1',
      name: 'Arms',
      note: null,
      items: [
        { ...pyramidItem([p(10), p(10)]), id: 'first' },
        { ...pyramidItem([p(12), p(12)]), id: 'second' },
      ],
    }
    const history = [
      workout('w1', '01', [set(kg(100), 10), set(kg(100), 10), set(kg(60), 12), set(kg(60), 12)]),
    ]
    const plans = planSession(twice, lookup, history)
    expect(plans.map((plan) => plan.sets.map((s) => s.load))).toEqual([
      [kg(100), kg(100)],
      [kg(60), kg(60)],
    ])
  })
})
