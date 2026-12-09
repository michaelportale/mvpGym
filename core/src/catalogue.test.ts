import { describe, expect, it } from 'vitest'
import { CATALOGUE, exerciseById } from './catalogue.ts'
import { EQUIPMENT, MUSCLES } from './exercise.ts'
import { sha256Hex } from './sha256.ts'

describe('catalogue', () => {
  it('has the expected number of entries', () => {
    expect(CATALOGUE).toHaveLength(678)
  })

  it('has unique ids', () => {
    expect(new Set(CATALOGUE.map((e) => e.id)).size).toBe(CATALOGUE.length)
  })

  it('uses only known equipment and muscles', () => {
    for (const e of CATALOGUE) {
      expect(EQUIPMENT).toContain(e.equipment)
      for (const m of [...e.primary, ...e.secondary]) expect(MUSCLES).toContain(m)
    }
  })

  it('gives every entry at least one primary muscle', () => {
    expect(CATALOGUE.filter((e) => e.primary.length === 0)).toHaveLength(0)
  })

  it('every catalogue entry with images has exactly two frames', () => {
    expect(CATALOGUE.filter((e) => e.images.length > 0 && e.images.length !== 2)).toEqual([])
  })

  it('marks a pair of dumbbells as each and one dumbbell or barbell as total', () => {
    const means = (id: string) => exerciseById(id)?.loadMeans
    expect(means('Dumbbell_Bench_Press')).toBe('each')
    expect(means('Hammer_Curls')).toBe('each')
    expect(means('One-Arm_Dumbbell_Row')).toBe('total')
    expect(means('Standing_Dumbbell_Triceps_Extension')).toBe('total')
    expect(means('Double_Kettlebell_Jerk')).toBe('each')
    expect(means('Barbell_Bench_Press_-_Medium_Grip')).toBe('total')
    for (const e of CATALOGUE) {
      expect(['total', 'each']).toContain(e.loadMeans)
      if (e.loadMeans === 'each')
        expect(['dumbbell', 'kettlebell', 'machine']).toContain(e.equipment)
    }
  })

  it('plate-loaded lever machines record the load on each side, other machines the total', () => {
    const levers = CATALOGUE.filter((e) => e.id.startsWith('Leverage_'))
    expect(levers.map((e) => e.id)).toContain('Leverage_High_Row')
    for (const e of levers) expect([e.id, e.loadMeans]).toEqual([e.id, 'each'])
    const machinesEach = CATALOGUE.filter(
      (e) => e.equipment === 'machine' && e.loadMeans === 'each',
    )
    expect(machinesEach.map((e) => e.id).sort()).toEqual(levers.map((e) => e.id).sort())
    expect(exerciseById('Machine_Shoulder_Military_Press')?.loadMeans).toBe('total')
  })

  it('catalogue: dumbbell bilateral lifts default to each and the override list wins', () => {
    // The committed single-dumbbell override list (scripts/build-catalogue.ts SINGLE_DUMBBELL).
    const overrides = new Set([
      'Bent-Arm_Dumbbell_Pullover',
      'Calf_Raise_On_A_Dumbbell',
      'Close-Grip_Dumbbell_Press',
      'Concentration_Curls',
      'Dumbbell_Lying_Pronation',
      'Dumbbell_Lying_Supination',
      'Dumbbell_Seated_One-Leg_Calf_Raise',
      'Dumbbell_Side_Bend',
      'External_Rotation',
      'Plie_Dumbbell_Squat',
      'Seated_Triceps_Press',
      'Standing_Concentration_Curl',
      'Standing_Dumbbell_Triceps_Extension',
      'Straight-Arm_Dumbbell_Pullover',
    ])
    const dumbbells = CATALOGUE.filter((e) => e.equipment === 'dumbbell')
    expect(dumbbells.length).toBeGreaterThan(0)
    for (const e of dumbbells) {
      const single = overrides.has(e.id) || /One[- ]Arm|Single/i.test(e.name)
      expect([e.id, e.loadMeans]).toEqual([e.id, single ? 'total' : 'each'])
    }
    // Every override names a real catalogue dumbbell lift, so the list cannot go stale.
    for (const id of overrides) expect(exerciseById(id)?.equipment).toBe('dumbbell')
  })

  it('looks entries up by id', () => {
    expect(exerciseById('Barbell_Bench_Press_-_Medium_Grip')).toMatchObject({
      equipment: 'barbell',
      primary: ['chest'],
      secondary: ['shoulders', 'triceps'],
      mechanic: 'compound',
      loadKind: 'external',
    })
    expect(exerciseById('nope')).toBeUndefined()
  })

  it('keeps every load meaning sets logged before contract v6 were read under', () => {
    // Sets logged before contract v6 carry no load meaning of their own and read as their
    // exercise's (setLoadMeans). Changing which catalogue entries are `each` would silently
    // double or halve that history. If this fails on purpose, freeze the old meanings for
    // those sets first, then update the hash.
    const each = CATALOGUE.filter((e) => e.loadMeans === 'each')
      .map((e) => e.id)
      .sort()
    expect(each).toHaveLength(100)
    expect(sha256Hex(each.join('\n'))).toBe(
      'f2607071c3e6c015eb1fa588a9182734cc2dfb40b59293d28f94a8db4a05f9c4',
    )
  })
})
