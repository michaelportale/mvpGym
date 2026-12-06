import { describe, expect, it } from 'vitest'
import type { Exercise } from './exercise.ts'
import { uuidv7 } from './ids.ts'
import type { Routine } from './routine.ts'
import {
  copyName,
  defaultItem,
  duplicateRoutine,
  reorderPositions,
  ruleChoices,
  sortRoutines,
  tripleCeiling,
  withRule,
} from './routine-edit.ts'
import { trainingMutations } from './training-mutations.ts'
import type { Workout } from './workout.ts'

let counter = 0
const newId = () => uuidv7(1_700_000_000_000 + counter++, new Uint8Array(10))

const bench: Exercise = {
  id: 'bench',
  name: 'Bench',
  equipment: 'barbell',
  primary: ['chest'],
  secondary: [],
  mechanic: 'compound',
  loadKind: 'external',
  perSide: false,
  instructions: [],
  images: [],
  source: 'custom',
}

const source = (): Routine => ({
  id: newId(),
  name: 'Day A',
  note: 'heavy',
  position: 2,
  items: [
    {
      id: newId(),
      exerciseId: '3_4_Sit-Up',
      targetSets: 3,
      reps: { min: 8, max: 12 },
      targetRir: 2,
      restSeconds: 90,
      progression: { kind: 'triple', step: { value: 2.5, unit: 'kg' }, deload: null, maxSets: 5 },
      note: 'slow',
      group: 'g1',
      intensifier: null,
      stationId: null,
    },
    {
      id: newId(),
      exerciseId: '3_4_Sit-Up',
      targetSets: 2,
      reps: { min: 10, max: 10 },
      targetRir: null,
      restSeconds: null,
      progression: { kind: 'none' },
      note: null,
      pyramid: [
        { reps: 12, load: null, restSeconds: null },
        { reps: null, load: { value: 20, unit: 'kg' }, restSeconds: 60 },
      ],
    },
  ],
})

describe('routine edit helpers', () => {
  it('copyName appends (Copy) then numbers further copies', () => {
    expect(copyName('Day A', ['Day A'])).toBe('Day A (Copy)')
    expect(copyName('Day A', ['Day A', 'Day A (Copy)'])).toBe('Day A (Copy 2)')
    expect(copyName('Day A (Copy)', ['Day A', 'Day A (Copy)'])).toBe('Day A (Copy 2)')
    expect(copyName('Day A (Copy 2)', ['Day A', 'Day A (Copy)', 'Day A (Copy 2)'])).toBe(
      'Day A (Copy 3)',
    )
    expect(copyName('Day A', ['Day A', 'Day A (Copy 2)'])).toBe('Day A (Copy)')
  })

  it('duplicateRoutine emits create then items with fresh ids in source order', () => {
    const routine = source()
    const out = duplicateRoutine(routine, [routine.name], newId)
    expect(out.map((m) => m.name)).toEqual(['createRoutine', 'addRoutineItem', 'addRoutineItem'])
    const copyId = out[0]?.args.id
    expect(out[0]?.args).toEqual({ id: copyId, name: 'Day A (Copy)', note: 'heavy' })
    const ids = new Set([routine.id, ...routine.items.map((item) => item.id)])
    routine.items.forEach((item, i) => {
      const args = out[i + 1]?.args
      expect(ids.has(String(args?.id))).toBe(false)
      expect(args).toEqual({ ...item, id: args?.id, routineId: copyId, position: i })
    })
    expect(new Set(out.map((m) => m.args.id)).size).toBe(3)
    for (const { name, args } of out) {
      expect(() => trainingMutations.find((m) => m.name === name)?.args.parse(args)).not.toThrow()
    }
  })

  it('duplicateRoutine leaves the source routine untouched', () => {
    const routine = source()
    const before = JSON.parse(JSON.stringify(routine))
    const out = duplicateRoutine(routine, [], newId)
    const copied = out[1]?.args as { reps: { min: number } }
    copied.reps.min = 99
    expect(routine).toEqual(before)
  })

  it('routines without position sort after positioned ones by id', () => {
    const a = { id: '0190', position: 1 }
    const b = { id: '0180', position: 0 }
    const c = { id: '0170' }
    const d = { id: '0160' }
    const e = { id: '0150', position: 1 }
    expect(sortRoutines([a, c, b, d, e]).map((r) => r.id)).toEqual([
      '0180',
      '0150',
      '0190',
      '0160',
      '0170',
    ])
  })

  it('reorderPositions yields contiguous positions and is a no-op at the edges', () => {
    const ids = ['a', 'b', 'c', 'd']
    const order = (moved: string, delta: number) =>
      reorderPositions(ids, moved, delta).map(({ id, position }) => `${position}${id}`)
    expect(order('c', -1)).toEqual(['0a', '1c', '2b', '3d'])
    expect(order('a', 1)).toEqual(['0b', '1a', '2c', '3d'])
    expect(order('a', -1)).toEqual(['0a', '1b', '2c', '3d'])
    expect(order('d', 1)).toEqual(['0a', '1b', '2c', '3d'])
    expect(order('b', 9)).toEqual(['0a', '1c', '2d', '3b'])
    expect(order('x', 1)).toEqual(['0a', '1b', '2c', '3d'])
  })

  it('defaultItem is 3 sets of 8 to 12 with double progression on the default step', () => {
    expect(defaultItem(bench, 'lb')).toEqual({
      exerciseId: 'bench',
      targetSets: 3,
      reps: { min: 8, max: 12 },
      targetRir: null,
      restSeconds: null,
      progression: { kind: 'double', step: { value: 5, unit: 'lb' }, deload: null },
      note: null,
      group: null,
      intensifier: null,
      stationId: null,
      pyramid: null,
    })
  })

  it('tripleCeiling defaults to two above the base sets, at most 10, and keeps a valid one', () => {
    expect(tripleCeiling(3, null)).toBe(5)
    expect(tripleCeiling(9, null)).toBe(10)
    expect(tripleCeiling(10, null)).toBeNull()
    expect(tripleCeiling(3, 8)).toBe(8)
    expect(tripleCeiling(4, 4)).toBe(6)
  })

  it('ruleChoices hides triple for bodyweight logged with no load, unless the item uses it', () => {
    const dips = { id: 'Dips', loadKind: 'bodyweight' as const }
    const all = ['none', 'linear', 'double', 'triple', 'greyskull']
    const session = (load: number | null): Workout => ({
      id: 'w',
      routineId: null,
      startedAt: '2026-12-01T10:00:00Z',
      endedAt: '2026-12-01T11:00:00Z',
      name: null,
      note: null,
      sets: [
        {
          id: 's',
          exerciseId: 'Dips',
          kind: 'working',
          load: load === null ? null : { value: load, unit: 'kg' },
          reps: 8,
          rir: null,
          completedAt: '2026-12-01T10:10:00Z',
        },
      ],
    })
    expect(ruleChoices(bench, 'double', [])).toEqual(all)
    expect(ruleChoices(dips, 'double', [])).toEqual(['none', 'linear', 'double', 'greyskull'])
    expect(ruleChoices(dips, 'double', [session(null), session(0)])).not.toContain('triple')
    expect(ruleChoices(dips, 'double', [session(10)])).toEqual(all)
    expect(ruleChoices(dips, 'triple', [])).toEqual(all)
  })

  it('withRule keeps the step, writes the triple ceiling and the greyskull reset default', () => {
    const item = { ...defaultItem(bench, 'kg'), id: 'i' }
    const step = { value: 2.5, unit: 'kg' as const }
    expect(withRule(item, 'triple', bench, 'kg').progression).toEqual({
      kind: 'triple',
      step,
      deload: null,
      maxSets: 5,
    })
    expect(withRule({ ...item, targetSets: 10 }, 'triple', bench, 'kg').progression).toMatchObject({
      maxSets: null,
    })
    expect(withRule(item, 'greyskull', bench, 'kg').progression).toEqual({
      kind: 'greyskull',
      step,
      deload: { afterMisses: 1, factor: 0.9 },
    })
    const none = withRule(item, 'none', bench, 'kg')
    expect(none.progression).toEqual({ kind: 'none' })
    expect(withRule(none, 'linear', bench, 'lb').progression).toEqual({
      kind: 'linear',
      step: { value: 5, unit: 'lb' },
      deload: null,
    })
    const { progression: _a, ...rest } = withRule(item, 'linear', bench, 'kg')
    const { progression: _b, ...before } = item
    expect(rest).toEqual(before)
  })

  it('withRule leaves a pyramid item alone: pyramids are never progressed', () => {
    const item = {
      ...defaultItem(bench, 'kg'),
      id: 'i',
      targetSets: 1,
      progression: { kind: 'none' as const },
      pyramid: [{ reps: 5, load: null, restSeconds: null }],
    }
    expect(withRule(item, 'double', bench, 'kg')).toBe(item)
  })
})
