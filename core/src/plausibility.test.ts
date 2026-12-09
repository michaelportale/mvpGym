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
const bench = { equipment: 'barbell' as const }
const none = { prescribed: null, exercise: bench }
// A machine whose catalogue default is a total.
const press = { equipment: 'machine' as const }
const kg = (value: number) => ({ value, unit: 'kg' as const })
const pressed = (
  id: string,
  day: number,
  value: number,
  stationId: string | null,
  loadMeans: 'total' | 'each',
) => workout(id, day, [{ exerciseId: 'press', load: kg(value), stationId, loadMeans }])
const onPress = (
  value: number,
  stationId: string | null,
  loadMeans: 'total' | 'each',
  workouts: Workout[],
) =>
  checkSet(
    { exerciseId: 'press', load: kg(value), reps: 5, stationId, loadMeans },
    { prescribed: null, exercise: press, workouts },
  )

describe('checkSet', () => {
  it('never judges a load against one logged under another meaning', () => {
    // 45 per side at gym A; 80 as a total elsewhere is a lighter set, not a jump.
    const perSide = [pressed('w1', 1, 45, 'a', 'each')]
    expect(onPress(80, null, 'total', perSide)).toEqual([])
    // The same station after its convention was corrected to a total.
    expect(onPress(90, 'a', 'total', perSide)).toEqual([])
    // Under its own meaning the history still counts.
    expect(onPress(80, 'a', 'each', perSide)).toEqual(['load_jump'])
    // A unit mix-up is not read out of another meaning either: 99 lb is 45 kg.
    expect(
      checkSet(
        { exerciseId: 'press', load: { value: 99, unit: 'kg' }, reps: 5, loadMeans: 'total' },
        { prescribed: null, exercise: press, workouts: perSide },
      ),
    ).toEqual([])
  })

  it('judges a set at a station against that machine only', () => {
    const history = [pressed('w1', 1, 40, 'a', 'total'), pressed('w2', 2, 90, 'b', 'total')]
    // 90 is normal on machine B and a jump on machine A.
    expect(onPress(100, 'b', 'total', history)).toEqual([])
    expect(onPress(100, 'a', 'total', history)).toEqual(['load_jump'])
    // A machine never used is judged against the exercise's other machines, as planning reads
    // them: an extra digit is still caught, and so is a stack that reads in the other unit.
    expect(onPress(120, 'c', 'total', history)).toEqual([])
    expect(onPress(900, 'c', 'total', history)).toEqual(['load_jump'])
    expect(onPress(198, 'c', 'total', history)).toEqual(['unit_mixup'])
    // Once it has a session of its own, only that counts.
    const used = [...history, pressed('w3', 3, 200, 'c', 'total')]
    expect(onPress(220, 'c', 'total', used)).toEqual([])
    // Without a station every machine is read, as planning does: the best there is 90.
    expect(onPress(100, null, 'total', history)).toEqual([])
    expect(onPress(140, null, 'total', history)).toEqual(['load_jump'])
  })

  it('falls back to any history only when asked, for sets nobody confirmed', () => {
    // A barbell lift logged as a total, then 1000 written as "each": nothing comparable.
    const entry = { exerciseId: 'bench', load: kg(1000), reps: 5, loadMeans: 'each' as const }
    expect(checkSet(entry, { ...none, workouts: history })).toEqual([])
    expect(checkSet(entry, { ...none, workouts: history, baseline: 'any' })).toEqual(['load_jump'])
    // With comparable history, 'any' changes nothing.
    const total = { exerciseId: 'bench', load: kg(105), reps: 5 }
    expect(checkSet(total, { ...none, workouts: history, baseline: 'any' })).toEqual([])
  })

  it('compares by meaning alone when the exercise is not in the library', () => {
    const elsewhere = [pressed('w1', 1, 40, 'a', 'total')]
    expect(
      checkSet(
        { exerciseId: 'press', load: kg(100), reps: 5, stationId: 'c', loadMeans: 'total' },
        { prescribed: null, exercise: undefined, workouts: elsewhere },
      ),
    ).toEqual(['load_jump'])
  })

  it('does not split a free weight by the rack it was logged at', () => {
    const racks = [workout('w1', 1, [{ stationId: 'rack-1' }])]
    expect(
      checkSet(
        { exerciseId: 'bench', load: kg(160), reps: 5, stationId: 'rack-2' },
        { ...none, workouts: racks },
      ),
    ).toEqual(['load_jump'])
  })

  it('reads an old set without a snapshot as the exercise meaning', () => {
    const each = { equipment: 'dumbbell' as const, loadMeans: 'each' as const }
    const old = [workout('w1', 1, [{ exerciseId: 'curl', load: kg(20) }])]
    expect(
      checkSet(
        { exerciseId: 'curl', load: kg(60), reps: 5, loadMeans: 'each' },
        { prescribed: null, exercise: each, workouts: old },
      ),
    ).toEqual(['load_jump'])
  })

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
      { prescribed: { load: null, reps: 5 }, workouts: [], exercise: bench },
    )
    expect(flags).toEqual(['reps_jump'])
  })

  it('skips reps_jump when prescription or reps are null', () => {
    const entry = { exerciseId: 'bench', load: null, reps: 50 }
    expect(checkSet(entry, { ...none, workouts: [] })).toEqual([])
    expect(
      checkSet(entry, { prescribed: { load: null, reps: null }, workouts: [], exercise: bench }),
    ).toEqual([])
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
