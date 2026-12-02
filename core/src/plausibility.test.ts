import { describe, expect, it } from 'vitest'
import { checkSet } from './plausibility.ts'
import type { SetLog, Workout } from './workout.ts'

function workout(id: string, day: number, sets: Partial<SetLog>[], ended = true): Workout {
  const d = String(day).padStart(2, '0')
  return {
    id,
    routineId: null,
    startedAt: `2026-01-${d}T10:00:00.000Z`,
    endedAt: ended ? `2026-01-${d}T11:00:00.000Z` : null,
    name: null,
    note: null,
    sets: sets.map((s, i) => ({
      id: `${id}-s${i}`,
      exerciseId: 'bench',
      kind: 'working',
      load: { value: 100, unit: 'kg' },
      reps: 5,
      rir: null,
      completedAt: `2026-01-${d}T10:30:00.000Z`,
      ...s,
    })),
  }
}

const history = [workout('w1', 1, [{}])]
const none = { prescribed: null }

describe('checkSet', () => {
  it('flags unit_mixup, not load_jump, when a kg entry matches the lb reading of the best', () => {
    // 225 typed as kg; read as lb it is ~102 kg, within 10% of the 100 kg best
    const flags = checkSet(
      { exerciseId: 'bench', load: { value: 225, unit: 'kg' }, reps: 5 },
      { ...none, workouts: history },
    )
    expect(flags).toEqual(['unit_mixup'])
  })

  it('flags load_jump for a plain 160 kg entry', () => {
    const flags = checkSet(
      { exerciseId: 'bench', load: { value: 160, unit: 'kg' }, reps: 5 },
      { ...none, workouts: history },
    )
    expect(flags).toEqual(['load_jump'])
  })

  it('flags nothing for 105 kg', () => {
    const flags = checkSet(
      { exerciseId: 'bench', load: { value: 105, unit: 'kg' }, reps: 5 },
      { ...none, workouts: history },
    )
    expect(flags).toEqual([])
  })

  it('flags nothing without history', () => {
    for (const value of [5, 105, 500]) {
      expect(
        checkSet(
          { exerciseId: 'bench', load: { value, unit: 'kg' }, reps: 5 },
          { ...none, workouts: [] },
        ),
      ).toEqual([])
    }
  })

  it('flags reps_jump when reps exceed 3x the prescription', () => {
    const flags = checkSet(
      { exerciseId: 'bench', load: null, reps: 50 },
      { prescribed: { load: null, reps: 5 }, workouts: [] },
    )
    expect(flags).toEqual(['reps_jump'])
  })

  it('skips reps_jump when prescription or reps are null', () => {
    const entry = { exerciseId: 'bench', load: null, reps: 50 }
    expect(checkSet(entry, { prescribed: null, workouts: [] })).toEqual([])
    expect(checkSet(entry, { prescribed: { load: null, reps: null }, workouts: [] })).toEqual([])
  })

  it('flags unit_mixup for lb entry that is really kg-scale small', () => {
    // 220 lb is ~100 kg as entered: plausible, nothing flagged
    expect(
      checkSet(
        { exerciseId: 'bench', load: { value: 220, unit: 'lb' }, reps: 5 },
        { ...none, workouts: history },
      ),
    ).toEqual([])
    // 100 lb typed as lb is 45 kg (<0.6x); read as kg = 100 -> mixup
    expect(
      checkSet(
        { exerciseId: 'bench', load: { value: 100, unit: 'lb' }, reps: 5 },
        { ...none, workouts: history },
      ),
    ).toEqual(['unit_mixup'])
  })

  it('uses only the last 5 qualifying finished workouts and ignores unfinished/undone/warmup sets', () => {
    const heavyOld = workout('w0', 1, [{ load: { value: 300, unit: 'kg' } }])
    const recent = [2, 3, 4, 5, 6].map((d) => workout(`r${d}`, d, [{}]))
    const unfinished = workout('u', 20, [{ load: { value: 300, unit: 'kg' } }], false)
    const undone = workout('d', 21, [{ load: { value: 300, unit: 'kg' }, completedAt: null }])
    const warm = workout('wu', 22, [{ load: { value: 300, unit: 'kg' }, kind: 'warmup' }])
    const flags = checkSet(
      { exerciseId: 'bench', load: { value: 160, unit: 'kg' }, reps: 5 },
      { ...none, workouts: [heavyOld, ...recent, unfinished, undone, warm] },
    )
    expect(flags).toEqual(['load_jump'])
  })
})
