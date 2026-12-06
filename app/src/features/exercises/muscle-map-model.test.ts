import { CATALOGUE, MUSCLES } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import {
  loadMapSummary,
  MUSCLE_REGIONS,
  muscleMapSummary,
  muscleShades,
} from './muscle-map-model.ts'

const squat = CATALOGUE.find((e) => e.id === 'Barbell_Full_Squat')
if (squat === undefined) throw new Error('catalogue changed')

describe('muscle map model', () => {
  it('every one of the 17 muscles has a region on the front or back', () => {
    for (const muscle of MUSCLES)
      expect(
        MUSCLE_REGIONS.some((r) => r.muscle === muscle),
        muscle,
      ).toBe(true)
    expect(new Set(MUSCLE_REGIONS.map((r) => r.view))).toEqual(new Set(['front', 'back']))
  })

  it('primary wins over secondary for a muscle listed in both', () => {
    const shades = muscleShades({ primary: ['chest'], secondary: ['chest', 'triceps'] })
    expect(shades.get('chest')).toBe('primary')
    expect(shades.get('triceps')).toBe('secondary')
    expect(shades.get('quads')).toBeUndefined()
  })

  it('the summary sentence names the main and also-worked muscles', () => {
    expect(muscleMapSummary(squat)).toBe(
      'Body diagram: works quads; also calves, glutes, hamstrings and lower back.',
    )
    expect(muscleMapSummary({ primary: ['chest'], secondary: [] })).toBe(
      'Body diagram: works chest.',
    )
  })
})

describe('muscle-load map (§8)', () => {
  it('summarises the most-worked muscles in one sentence and says when nothing counted', () => {
    expect(loadMapSummary({ chest: 1, triceps: 0.5, shoulders: 0.5, quads: 0 })).toBe(
      'Body diagram of the last 7 days: most work on chest; also shoulders and triceps.',
    )
    expect(loadMapSummary({})).toBe('Body diagram of the last 7 days: nothing counted yet.')
  })
})
