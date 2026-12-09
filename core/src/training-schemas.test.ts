import { describe, expect, it } from 'vitest'
import { gymRow, routineItemRow, settingsRow, stationRow } from './training-schemas.ts'

const item = {
  id: '018f693a-db81-7f20-b82c-000000000003',
  routineId: '018f693a-db81-7f20-b82c-000000000002',
  position: 0,
  exerciseId: '3_4_Sit-Up',
  targetSets: 3,
  reps: { min: 8, max: 12 },
  targetRir: null,
  restSeconds: null,
  progression: { kind: 'double', step: { value: 2.5, unit: 'kg' }, deload: null },
  note: null,
}
const step = { value: 2.5, unit: 'kg' }
const triple = (maxSets: number | null) => ({ kind: 'triple', step, deload: null, maxSets })

describe('routineItemRow progression union', () => {
  it('routineItemRow accepts triple with maxSets above targetSets and rejects maxSets <= targetSets', () => {
    expect(routineItemRow.parse({ ...item, progression: triple(5) }).progression).toEqual(triple(5))
    expect(routineItemRow.parse({ ...item, progression: triple(null) }).progression).toEqual(
      triple(null),
    )
    expect(
      routineItemRow.safeParse({ ...item, targetSets: 10, progression: triple(10) }).success,
    ).toBe(false)
    for (const maxSets of [3, 2, 11, 4.5]) {
      expect(routineItemRow.safeParse({ ...item, progression: triple(maxSets) }).success).toBe(
        false,
      )
    }
  })

  it('greyskull defaults its deload to one miss and a 0.9 factor', () => {
    const parsed = routineItemRow.parse({ ...item, progression: { kind: 'greyskull', step } })
    expect(parsed.progression).toEqual({
      kind: 'greyskull',
      step,
      deload: { afterMisses: 1, factor: 0.9 },
    })
    const off = routineItemRow.parse({
      ...item,
      progression: { kind: 'greyskull', step, deload: null },
    })
    expect(off.progression).toEqual({ kind: 'greyskull', step, deload: null })
  })
})

describe('routineItemRow pyramid', () => {
  const pyramid = [
    { reps: 12, load: null, restSeconds: null },
    { reps: 10, load: { value: 60, unit: 'kg' }, restSeconds: 90 },
    { reps: null, load: null, restSeconds: null },
  ]
  const none = { kind: 'none' }

  it('defaults pyramid to null and accepts a valid pyramid', () => {
    expect(routineItemRow.parse(item).pyramid).toBeNull()
    expect(routineItemRow.parse({ ...item, progression: none, pyramid }).pyramid).toEqual(pyramid)
  })

  it('pyramid item rejects a progression rule other than none', () => {
    expect(routineItemRow.safeParse({ ...item, pyramid }).success).toBe(false)
  })

  it('pyramid targetSets must equal list length', () => {
    expect(
      routineItemRow.safeParse({ ...item, targetSets: 4, progression: none, pyramid }).success,
    ).toBe(false)
  })

  it('pyramid holds 1 to 10 sets of positive reps or max', () => {
    const flat = (n: number) => Array.from({ length: n }, () => pyramid[0])
    const at = (list: unknown[]) =>
      routineItemRow.safeParse({
        ...item,
        targetSets: list.length,
        progression: none,
        pyramid: list,
      }).success
    expect(at(flat(10))).toBe(true)
    expect(at([])).toBe(false)
    expect(at(flat(11))).toBe(false)
    expect(at([{ reps: 0, load: null, restSeconds: null }])).toBe(false)
  })
})

describe('settingsRow goal weight (D17)', () => {
  const old = { id: '018f693a-db81-7f20-b82c-000000000001', displayName: 'Tester', unit: 'kg' }

  it('an old settings row parses with goalWeight null', () => {
    expect(settingsRow.parse(old).goalWeight).toBeNull()
  })

  it('accepts a body-weight goal and refuses zero, negative or over 1000 lb', () => {
    expect(settingsRow.parse({ ...old, goalWeight: { value: 78, unit: 'kg' } }).goalWeight).toEqual(
      { value: 78, unit: 'kg' },
    )
    for (const goalWeight of [
      { value: 0, unit: 'kg' },
      { value: -5, unit: 'kg' },
      { value: 1001, unit: 'lb' },
      { value: 460, unit: 'kg' },
    ])
      expect(settingsRow.safeParse({ ...old, goalWeight }).success).toBe(false)
  })
})

describe('gyms (step 3b)', () => {
  const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`

  it('a station or settings row from before gyms parses with no gym', () => {
    const station = {
      id: id(1),
      name: 'Rack 1',
      maker: null,
      model: null,
      equipment: 'barbell',
      exerciseIds: [],
      loadConvention: 'total',
    }
    expect(stationRow.parse(station).gymId).toBeNull()
    expect(stationRow.parse({ ...station, gymId: id(2) }).gymId).toBe(id(2))
    expect(settingsRow.parse({ id: id(3), displayName: 'A', unit: 'kg' }).currentGymId).toBeNull()
  })

  it('a station may name a machine model by catalogue id; none is the default', () => {
    const station = {
      id: id(1),
      name: 'Hammer row',
      maker: null,
      model: null,
      equipment: 'machine',
      exerciseIds: [],
      loadConvention: 'perSide',
    }
    expect(stationRow.parse(station).machineModelId).toBeNull()
    const picked = { ...station, machineModelId: 'hammer-strength:il-tbr' }
    expect(stationRow.parse(picked).machineModelId).toBe('hammer-strength:il-tbr')
    // An id the catalogue no longer has still parses (it reads as no model); a malformed one fails.
    expect(stationRow.safeParse({ ...station, machineModelId: 'gone:model' }).success).toBe(true)
    expect(stationRow.safeParse({ ...station, machineModelId: 'Not An Id' }).success).toBe(false)
    expect(
      stationRow.safeParse({ ...station, machineModelId: `a:${'b'.repeat(200)}` }).success,
    ).toBe(false)
  })

  it('a gym needs a name of 1 to 80 characters; its note is optional and at most 500', () => {
    expect(gymRow.parse({ id: id(1), name: ' Downtown ' })).toEqual({
      id: id(1),
      name: 'Downtown',
      note: null,
    })
    expect(gymRow.safeParse({ id: id(1), name: ' ' }).success).toBe(false)
    expect(gymRow.safeParse({ id: id(1), name: 'x'.repeat(81) }).success).toBe(false)
    expect(gymRow.safeParse({ id: id(1), name: 'A', note: 'x'.repeat(501) }).success).toBe(false)
  })
})
