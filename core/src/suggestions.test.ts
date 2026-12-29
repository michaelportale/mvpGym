import { describe, expect, it } from 'vitest'
import type { Exercise } from './exercise.ts'
import type { RoutineItem } from './routine.ts'
import { RULE_IDS } from './science.ts'
import { planSession } from './session-plan.ts'
import {
  defaultProgression,
  recommendNextTime,
  type SuggestionItem,
  type SuggestionSet,
  type SuggestionWorkout,
} from './suggestions.ts'
import { stubRegister } from './testing/register.ts'
import type { Load } from './workout.ts'

const kg = (value: number): Load => ({ value, unit: 'kg' })

const press: Exercise = {
  id: 'press',
  name: 'Press',
  equipment: 'barbell',
  primary: ['shoulders'],
  secondary: [],
  mechanic: 'compound',
  loadKind: 'external',
  perSide: false,
  instructions: [],
  images: [],
  source: 'custom',
}

const doubleItem = (over: Partial<SuggestionItem> = {}): SuggestionItem => ({
  id: 'ri',
  exerciseId: 'press',
  targetSets: 3,
  reps: { min: 8, max: 12 },
  targetRir: null,
  restSeconds: null,
  progression: { kind: 'double', step: kg(2.5), deload: null },
  note: null,
  ...over,
})

const linearItem = (over: Partial<RoutineItem> = {}): SuggestionItem =>
  doubleItem({
    reps: { min: 5, max: 5 },
    progression: { kind: 'linear', step: kg(2.5), deload: null },
    ...over,
  })

let n = 0
const set = (
  load: Load | null,
  reps: number,
  rir: number | null = null,
  over: Partial<SuggestionSet> = {},
): SuggestionSet => ({
  id: `s${n++}`,
  exerciseId: 'press',
  kind: 'working',
  load,
  reps,
  rir,
  completedAt: '2026-12-01T10:30:00Z',
  ...over,
})

const session = (day: number, sets: SuggestionSet[]): SuggestionWorkout => {
  const d = String(day).padStart(2, '0')
  return {
    id: `w${day}`,
    routineId: 'r',
    startedAt: `2026-12-${d}T10:00:00Z`,
    endedAt: `2026-12-${d}T11:00:00Z`,
    name: null,
    note: null,
    sets,
  }
}

const atTop = (finalRir: number | null, load = kg(50)) =>
  session(1, [set(load, 12), set(load, 12), set(load, 12, finalRir)])

describe('recommendNextTime', () => {
  it('all sets at top with final RIR 2 increases one step and returns to the bottom', () => {
    const next = recommendNextTime(doubleItem(), press, [atTop(2)])
    expect(next).toMatchObject({
      decision: 'increase_load',
      load: kg(52.5),
      targetReps: 8,
      effort: 'passed',
      reviewSuggested: false,
      showLine: true,
    })
    expect(next.ruleIds).toContain('effort-gate')
    expect(next.ruleIds).toContain('double-progression')
  })

  it('final RIR 0 or 1 at the top still raises the load and says it was close', () => {
    for (const rir of [0, 1]) {
      expect(recommendNextTime(doubleItem(), press, [atTop(rir)])).toMatchObject({
        decision: 'increase_load',
        load: kg(52.5),
        targetReps: 8,
        effort: 'near_failure',
        showLine: true,
      })
    }
  })

  it('effort never holds linear progression either', () => {
    const sets = (finalRir: number | null) =>
      session(1, [set(kg(60), 5), set(kg(60), 5), set(kg(60), 5, finalRir)])
    expect(recommendNextTime(linearItem(), press, [sets(1)])).toMatchObject({
      decision: 'increase_load',
      load: kg(62.5),
      targetReps: 5,
      effort: 'near_failure',
    })
    expect(recommendNextTime(linearItem(), press, [sets(3)])).toMatchObject({
      decision: 'increase_load',
      load: kg(62.5),
      effort: 'passed',
    })
  })

  it('final RIR missing at the top suggests the increase marked effort unknown', () => {
    expect(recommendNextTime(doubleItem(), press, [atTop(null)])).toMatchObject({
      decision: 'increase_load',
      load: kg(52.5),
      effort: 'unknown',
    })
  })

  it('only the last set says how hard it was', () => {
    const w = session(1, [set(kg(50), 12, 0), set(kg(50), 12, 0), set(kg(50), 12, null)])
    expect(recommendNextTime(doubleItem(), press, [w]).effort).toBe('unknown')
    const w2 = session(1, [set(kg(50), 12, 4), set(kg(50), 12, 4), set(kg(50), 12, 1)])
    expect(recommendNextTime(doubleItem(), press, [w2]).effort).toBe('near_failure')
  })

  it('fewer done working sets than prescribed never increases the load', () => {
    const w = session(1, [
      set(kg(50), 12, 3),
      set(kg(50), 12, 3),
      set(kg(50), 12, 3, { completedAt: null }),
    ])
    const next = recommendNextTime(doubleItem(), press, [w])
    expect(next.decision).not.toBe('increase_load')
    expect(next.load).toEqual(kg(50))
  })

  it('mixed loads across working sets never increase the load', () => {
    const w = session(1, [set(kg(50), 12), set(kg(50), 12), set(kg(50), 12), set(kg(40), 12, 3)])
    expect(recommendNextTime(doubleItem(), press, [w])).toMatchObject({
      decision: 'hold',
      load: kg(50),
      targetReps: 12,
      effort: null,
    })
  })

  it('a heavy warm-up does not count as reaching the top', () => {
    const w = session(1, [
      set(kg(80), 12, 3, { kind: 'warmup' }),
      set(kg(50), 9),
      set(kg(50), 9),
      set(kg(50), 9, 3),
    ])
    expect(recommendNextTime(doubleItem(), press, [w])).toMatchObject({
      decision: 'increase_reps',
      load: kg(50),
      targetReps: 10,
    })
  })

  it('two sessions below the minimum without a deload rule suggest a review and keep the load', () => {
    const miss = (day: number) => session(day, [set(kg(50), 6), set(kg(50), 6), set(kg(50), 6, 0)])
    const one = recommendNextTime(doubleItem(), press, [miss(1)])
    expect(one).toMatchObject({ decision: 'hold', reviewSuggested: false })
    const two = recommendNextTime(doubleItem(), press, [miss(1), miss(2)])
    expect(two).toMatchObject({ decision: 'hold', load: kg(50), reviewSuggested: true })
    expect(two.ruleIds).toContain('deload-after-misses')
    const register = stubRegister('deload-after-misses', 'reviewAfterMisses', 3)
    expect(
      recommendNextTime(doubleItem(), press, [miss(1), miss(2)], register).reviewSuggested,
    ).toBe(false)
    const withDeload = doubleItem({
      progression: { kind: 'double', step: kg(2.5), deload: { afterMisses: 2, factor: 0.9 } },
    })
    expect(recommendNextTime(withDeload, press, [miss(1), miss(2)])).toMatchObject({
      decision: 'deload',
      reviewSuggested: false,
    })
  })

  it('an item with an intensifier gets no suggestion and opens at last load', () => {
    for (const intensifier of [
      { kind: 'drop', count: 2, percent: 20 },
      { kind: 'restPause', totalReps: 12, restSeconds: 15 },
    ] as const) {
      expect(recommendNextTime(doubleItem({ intensifier }), press, [atTop(3)])).toMatchObject({
        decision: 'hold',
        load: kg(50),
        effort: null,
        showLine: false,
      })
    }
  })

  it('progression none and a first session show no line', () => {
    expect(
      recommendNextTime(doubleItem({ progression: { kind: 'none' } }), press, [atTop(3)]),
    ).toMatchObject({ decision: 'hold', load: kg(50), showLine: false })
    expect(recommendNextTime(doubleItem(), press, [])).toMatchObject({
      decision: 'no_history',
      showLine: false,
    })
  })

  it('per-side sets need both sides at the top', () => {
    const pair = (leftReps: number, rightReps: number, rir: number | null = null) => [
      set(kg(20), leftReps, null, { side: 'left' }),
      set(kg(20), rightReps, rir, { side: 'right' }),
    ]
    const item = doubleItem({ targetSets: 2 })
    const short = session(1, [...pair(12, 12), ...pair(12, 10, 3)])
    expect(recommendNextTime(item, press, [short]).decision).not.toBe('increase_load')
    const halfDone = session(1, [...pair(12, 12), ...pair(12, 12, 3).slice(0, 1)])
    expect(recommendNextTime(item, press, [halfDone]).decision).not.toBe('increase_load')
    const both = session(1, [...pair(12, 12), ...pair(12, 12, 3)])
    expect(recommendNextTime(item, press, [both])).toMatchObject({
      decision: 'increase_load',
      effort: 'passed',
    })
  })

  it('progression needs every row of every pair at the top', () => {
    const side = (s: 'left' | 'right', reps: number, rir: number | null = null) =>
      set(kg(20), reps, rir, { side: s })
    const item = doubleItem({ targetSets: 3 })
    const rows = (lowIndex: number | null) =>
      Array.from({ length: 6 }, (_, i) =>
        side(i % 2 === 0 ? 'left' : 'right', i === lowIndex ? 11 : 12, i === 5 ? 3 : null),
      )
    for (const low of [0, 3, 5]) {
      expect(recommendNextTime(item, press, [session(1, rows(low))]).decision).not.toBe(
        'increase_load',
      )
    }
    expect(recommendNextTime(item, press, [session(1, rows(null).slice(0, 4))]).decision).not.toBe(
      'increase_load',
    )
    expect(recommendNextTime(item, press, [session(1, rows(null))])).toMatchObject({
      decision: 'increase_load',
      load: kg(22.5),
    })
  })

  it('every recommendation names its rule ids', () => {
    const cases = [
      recommendNextTime(doubleItem(), press, []),
      recommendNextTime(doubleItem(), press, [atTop(2)]),
      recommendNextTime(doubleItem(), press, [atTop(1)]),
      recommendNextTime(linearItem(), press, [atTop(null)]),
      recommendNextTime(
        doubleItem({ intensifier: { kind: 'drop', count: 2, percent: 20 } }),
        press,
        [atTop(2)],
      ),
    ]
    for (const next of cases) {
      expect(next.ruleIds.length).toBeGreaterThan(0)
      for (const id of next.ruleIds) expect(RULE_IDS).toContain(id)
    }
  })
})

describe('recommendNextTime for triple and greyskull', () => {
  it('names the rule and leaves the effort note to linear and double', () => {
    const triple = doubleItem({
      reps: { min: 8, max: 12 },
      progression: { kind: 'triple', step: kg(2.5), deload: null, maxSets: null },
    })
    const raised = recommendNextTime(triple, press, [atTop(0)])
    expect(raised).toMatchObject({
      decision: 'increase_load',
      load: kg(52.5),
      setReps: [8, 8, 8],
      effort: null,
      showLine: true,
    })
    expect(raised.ruleIds).toEqual(['rep-ranges', 'triple-progression'])

    const greyskull = doubleItem({
      reps: { min: 5, max: 5 },
      progression: { kind: 'greyskull', step: kg(2.5), deload: { afterMisses: 1, factor: 0.9 } },
    })
    const amrap = session(1, [set(kg(50), 5), set(kg(50), 5), set(kg(50), 7, 0)])
    const next = recommendNextTime(greyskull, press, [amrap])
    expect(next).toMatchObject({
      decision: 'increase_load',
      load: kg(52.5),
      setReps: [5, 5, null],
      effort: null,
    })
    expect(next.ruleIds).toEqual(['rep-ranges', 'greyskull-progression'])
    const reset = recommendNextTime(greyskull, press, [
      session(1, [set(kg(50), 5), set(kg(50), 5), set(kg(50), 3)]),
    ])
    expect(reset).toMatchObject({ decision: 'deload', load: kg(45), reviewSuggested: false })
    expect(reset.ruleIds).toEqual(['rep-ranges', 'greyskull-progression'])
  })

  it('an intensifier still suppresses the line for the new rules', () => {
    const triple = doubleItem({
      progression: { kind: 'triple', step: kg(2.5), deload: null, maxSets: 5 },
      intensifier: { kind: 'drop', count: 1, percent: 20 },
    })
    expect(recommendNextTime(triple, press, [atTop(3)])).toMatchObject({
      decision: 'hold',
      load: kg(50),
      setReps: [8, 8, 8],
      showLine: false,
    })
  })
})

describe('planSession with next-time suggestions', () => {
  it('opens the next session at the recommended load', () => {
    const routine = { id: 'r', name: 'R', note: null, items: [doubleItem()] }
    const lookup = (id: string) => (id === 'press' ? press : undefined)
    const short = session(1, [set(kg(50), 12), set(kg(50), 12)])
    const [held] = planSession(routine, lookup, [short])
    expect(held?.sets.map((s) => s.load)).toEqual([kg(50), kg(50), kg(50)])
    const [raised] = planSession(routine, lookup, [atTop(2)])
    expect(raised?.sets.map((s) => s.load)).toEqual([kg(52.5), kg(52.5), kg(52.5)])
  })
})

describe('defaultProgression', () => {
  it('is double progression with the default step', () => {
    expect(defaultProgression(press, 'kg')).toEqual({
      kind: 'double',
      step: kg(2.5),
      deload: null,
    })
  })
})

describe('next time at a station (step 3e)', () => {
  const machine: Exercise = { ...press, equipment: 'machine' }
  const at = (stationId: string | null, load: number, reps: number, over = {}) =>
    set(kg(load), reps, 2, { stationId, ...over })
  // Station a: three sets of 5 at 100. Station b, later: three sets of 5 at 60.
  const history = [
    session(1, [at('a', 100, 5), at('a', 100, 5), at('a', 100, 5)]),
    session(2, [at('b', 60, 5), at('b', 60, 5), at('b', 60, 5)]),
  ]

  it('plans from the same exercise at the same station only', () => {
    const onA = recommendNextTime(linearItem({ stationId: 'a' }), machine, history)
    expect(onA).toMatchObject({ load: kg(102.5), machine: 'same' })
    const onB = recommendNextTime(linearItem({ stationId: 'b' }), machine, history)
    expect(onB).toMatchObject({ load: kg(62.5), machine: 'same' })
  })

  it('falls back to the exercise history on a new station, flagged as a different machine', () => {
    const rec = recommendNextTime(linearItem({ stationId: 'c' }), machine, history)
    expect(rec).toMatchObject({ load: kg(62.5), machine: 'different' })
  })

  it('the fallback never reads a load logged under another meaning', () => {
    const each = [session(1, [at('a', 45, 5, { loadMeans: 'each' })])]
    const item = linearItem({ stationId: 'c', targetSets: 1 })
    const none = recommendNextTime(item, machine, each, undefined, 'total')
    expect(none).toMatchObject({ decision: 'no_history', machine: null })
    const same = recommendNextTime(item, machine, each, undefined, 'each')
    expect(same).toMatchObject({ load: kg(47.5), machine: 'different' })
  })

  it('without a station, and for a free weight, the whole history is read as before', () => {
    expect(recommendNextTime(linearItem(), machine, history)).toMatchObject({
      load: kg(62.5),
      machine: null,
    })
    expect(recommendNextTime(linearItem({ stationId: 'a' }), press, history)).toMatchObject({
      load: kg(62.5),
      machine: null,
    })
  })

  it('an item without a station never plans from a load logged under another meaning', () => {
    // Logged per side at another gym's station; here the block has no station and counts totals.
    const each = [session(1, [at('a', 45, 5, { loadMeans: 'each' })])]
    const item = linearItem({ targetSets: 1 })
    expect(recommendNextTime(item, machine, each)).toMatchObject({ decision: 'no_history' })
    const [planned] = planSession(
      { id: 'r', name: 'Day', note: null, items: [item] },
      () => machine,
      each,
    )
    expect(planned?.sets.map((s) => s.load)).toEqual([null])
  })

  it('a session plan carries the station scope and the meaning to each item', () => {
    const routine = {
      id: 'r',
      name: 'Day',
      note: null,
      items: [linearItem({ stationId: 'a' })],
    }
    const [planned] = planSession(routine, () => machine, history)
    expect(planned?.sets.map((s) => s.load)).toEqual([kg(102.5), kg(102.5), kg(102.5)])
    const elsewhere = { ...routine, items: [linearItem({ stationId: 'c' })] }
    const [blocked] = planSession(
      elsewhere,
      () => machine,
      history,
      () => 'each',
    )
    expect(blocked?.recommendation.decision).toBe('no_history')
  })
})
