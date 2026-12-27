// Ready-made workouts to start a plan from. Creating one copies it into an ordinary routine, so
// every exercise can be changed afterwards. Sets and reps are `defaultItem`'s.

export interface Starter {
  id: string
  name: string
  /** Catalogue ids, in order. */
  exerciseIds: readonly string[]
}

export const STARTERS: readonly Starter[] = [
  {
    id: 'push',
    name: 'Push',
    exerciseIds: [
      'Barbell_Bench_Press_-_Medium_Grip',
      'Dumbbell_Shoulder_Press',
      'Incline_Dumbbell_Press',
      'Side_Lateral_Raise',
      'Triceps_Pushdown',
    ],
  },
  {
    id: 'pull',
    name: 'Pull',
    exerciseIds: [
      'Bent_Over_Barbell_Row',
      'Wide-Grip_Lat_Pulldown',
      'Seated_Cable_Rows',
      'Face_Pull',
      'Dumbbell_Bicep_Curl',
    ],
  },
  {
    id: 'legs',
    name: 'Legs',
    exerciseIds: [
      'Barbell_Squat',
      'Romanian_Deadlift',
      'Leg_Press',
      'Seated_Leg_Curl',
      'Standing_Calf_Raises',
    ],
  },
  {
    id: 'upper',
    name: 'Upper',
    exerciseIds: [
      'Barbell_Bench_Press_-_Medium_Grip',
      'Bent_Over_Barbell_Row',
      'Dumbbell_Shoulder_Press',
      'Wide-Grip_Lat_Pulldown',
      'Dumbbell_Bicep_Curl',
      'Triceps_Pushdown',
    ],
  },
  {
    id: 'lower',
    name: 'Lower',
    exerciseIds: [
      'Barbell_Squat',
      'Romanian_Deadlift',
      'Leg_Extensions',
      'Seated_Leg_Curl',
      'Standing_Calf_Raises',
    ],
  },
  {
    id: 'full-body',
    name: 'Full body',
    exerciseIds: [
      'Barbell_Squat',
      'Barbell_Bench_Press_-_Medium_Grip',
      'Seated_Cable_Rows',
      'Romanian_Deadlift',
      'Dumbbell_Shoulder_Press',
    ],
  },
]
