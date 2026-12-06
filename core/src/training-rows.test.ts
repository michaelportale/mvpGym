import { describe, expect, it } from 'vitest'
import { exerciseById } from './catalogue.ts'
import { uuidv7 } from './ids.ts'
import { assembleRoutine, assembleWorkouts, exerciseLookup } from './training-rows.ts'

const id = (n: number) => uuidv7(1_700_000_000_000 + n, new Uint8Array(10))
const [w1, w2, s1, s2, s3, r1, i1, i2] = [1, 2, 3, 4, 5, 6, 7, 8].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
]

const workout = (wid: string) => ({
  id: wid,
  routineId: null,
  startedAt: '2026-11-17T10:00:00Z',
  endedAt: null,
  name: null,
  note: null,
})
const set = (sid: string, workoutId: string, position: number) => ({
  id: sid,
  workoutId,
  position,
  exerciseId: id(99),
  kind: 'working',
  load: { value: 100, unit: 'kg' },
  reps: 5,
  rir: null,
  completedAt: null,
})

describe('assembleWorkouts', () => {
  it('nests sets sorted by position then id, dropping row keys, ignoring orphans', () => {
    const out = assembleWorkouts(
      [workout(w1), workout(w2)],
      [set(s2, w1, 1), set(s1, w1, 0), set(s3, id(50), 0)],
    )
    expect(out).toHaveLength(2)
    expect(out[0]?.sets.map((s) => s.id)).toEqual([s1, s2])
    expect(out[0]?.sets[0]).not.toHaveProperty('workoutId')
    expect(out[0]?.sets[0]).not.toHaveProperty('position')
    expect(out[1]?.sets).toEqual([])
  })

  it('throws on a bad row', () => {
    expect(() => assembleWorkouts([{ id: w1 }], [])).toThrow()
  })
})

describe('assembleRoutine', () => {
  const item = (iid: string, routineId: string, position: number) => ({
    id: iid,
    routineId,
    position,
    exerciseId: id(99),
    targetSets: 3,
    reps: { min: 5, max: 5 },
    targetRir: null,
    restSeconds: null,
    progression: { kind: 'none' },
    note: null,
  })
  it('nests items by position, dropping row keys', () => {
    const out = assembleRoutine({ id: r1, name: 'A', note: null }, [
      item(i2, r1, 1),
      item(i1, r1, 0),
      item(id(60), id(61), 0),
    ])
    expect(out.items.map((i) => i.id)).toEqual([i1, i2])
    expect(out.items[0]).not.toHaveProperty('routineId')
    expect(out.items[0]).not.toHaveProperty('position')
  })
})

describe('exerciseLookup', () => {
  const custom = {
    id: id(50),
    name: 'Cable Thing',
    equipment: 'cable',
    primary: ['chest'],
    secondary: [],
    mechanic: null,
    loadKind: 'external',
    perSide: false,
    loadMeans: 'total',
    role: null,
    instructions: [],
    images: [],
    source: 'custom',
  }

  it('reads custom rows first, then the catalogue, else undefined', () => {
    const lookup = exerciseLookup([custom])
    expect(lookup(id(50))?.name).toBe('Cable Thing')
    expect(lookup('Barbell_Full_Squat')).toEqual(exerciseById('Barbell_Full_Squat'))
    expect(lookup(id(51))).toBeUndefined()
  })
})
