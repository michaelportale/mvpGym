import { describe, expect, it } from 'vitest'
import { exerciseById } from './catalogue.ts'
import { STARTERS } from './starters.ts'

describe('starters', () => {
  it('lists six in order, with unique ids', () => {
    expect(STARTERS.map((s) => s.name)).toEqual([
      'Push',
      'Pull',
      'Legs',
      'Upper',
      'Lower',
      'Full body',
    ])
    expect(new Set(STARTERS.map((s) => s.id)).size).toBe(6)
  })

  it.each(STARTERS)('$name uses catalogue exercises, each once', ({ exerciseIds }) => {
    expect(exerciseIds.length).toBeGreaterThan(0)
    expect(exerciseIds.filter((id) => exerciseById(id) === undefined)).toEqual([])
    expect(new Set(exerciseIds).size).toBe(exerciseIds.length)
  })

  it('holds exactly the approved exercises, in order', () => {
    expect(Object.fromEntries(STARTERS.map((s) => [s.name, s.exerciseIds]))).toEqual({
      Push: [
        'Barbell_Bench_Press_-_Medium_Grip',
        'Dumbbell_Shoulder_Press',
        'Incline_Dumbbell_Press',
        'Side_Lateral_Raise',
        'Triceps_Pushdown',
      ],
      Pull: [
        'Bent_Over_Barbell_Row',
        'Wide-Grip_Lat_Pulldown',
        'Seated_Cable_Rows',
        'Face_Pull',
        'Dumbbell_Bicep_Curl',
      ],
      Legs: [
        'Barbell_Squat',
        'Romanian_Deadlift',
        'Leg_Press',
        'Seated_Leg_Curl',
        'Standing_Calf_Raises',
      ],
      Upper: [
        'Barbell_Bench_Press_-_Medium_Grip',
        'Bent_Over_Barbell_Row',
        'Dumbbell_Shoulder_Press',
        'Wide-Grip_Lat_Pulldown',
        'Dumbbell_Bicep_Curl',
        'Triceps_Pushdown',
      ],
      Lower: [
        'Barbell_Squat',
        'Romanian_Deadlift',
        'Leg_Extensions',
        'Seated_Leg_Curl',
        'Standing_Calf_Raises',
      ],
      'Full body': [
        'Barbell_Squat',
        'Barbell_Bench_Press_-_Medium_Grip',
        'Seated_Cable_Rows',
        'Romanian_Deadlift',
        'Dumbbell_Shoulder_Press',
      ],
    })
  })
})
