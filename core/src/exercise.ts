export type Equipment =
  | 'barbell'
  | 'dumbbell'
  | 'machine'
  | 'cable'
  | 'bodyweight'
  | 'kettlebell'
  | 'band'
  | 'ez_bar'
  | 'other'

export type Muscle =
  | 'abs'
  | 'abductors'
  | 'adductors'
  | 'biceps'
  | 'calves'
  | 'chest'
  | 'forearms'
  | 'glutes'
  | 'hamstrings'
  | 'lats'
  | 'lower_back'
  | 'middle_back'
  | 'neck'
  | 'quads'
  | 'shoulders'
  | 'traps'
  | 'triceps'

export type LoadKind = 'external' | 'bodyweight' | 'assisted'

/** What an entered load means: the whole load, or each of two implements (S18). */
export type LoadMeans = 'total' | 'each'

export const MOVEMENT_ROLES = [
  'horizontal_push',
  'vertical_push',
  'horizontal_pull',
  'vertical_pull',
  'squat',
  'hinge',
  'lunge',
  'chest_fly',
  'lateral_raise',
  'rear_delt',
  'elbow_flexion',
  'elbow_extension',
  'knee_flexion',
  'knee_extension',
  'calf_raise',
  'core_anti_extension',
  'core_flexion',
  'carry',
  'other',
] as const
export type MovementRole = (typeof MOVEMENT_ROLES)[number]

export interface Exercise {
  id: string
  name: string
  equipment: Equipment
  primary: Muscle[]
  secondary: Muscle[]
  mechanic: 'compound' | 'isolation' | null
  loadKind: LoadKind
  perSide: boolean
  /** Absent means `total` (rows written before contract v2). */
  loadMeans?: LoadMeans
  /** Custom exercises carry their own role; catalogue roles come from a curated map. */
  role?: MovementRole | null
  instructions: string[]
  images: string[]
  source: 'catalogue' | 'custom'
}

export const EQUIPMENT: readonly Equipment[] = [
  'barbell',
  'dumbbell',
  'machine',
  'cable',
  'bodyweight',
  'kettlebell',
  'band',
  'ez_bar',
  'other',
]

export const MUSCLES: readonly Muscle[] = [
  'abs',
  'abductors',
  'adductors',
  'biceps',
  'calves',
  'chest',
  'forearms',
  'glutes',
  'hamstrings',
  'lats',
  'lower_back',
  'middle_back',
  'neck',
  'quads',
  'shoulders',
  'traps',
  'triceps',
]

export function loadMeansOf(exercise: Pick<Exercise, 'loadMeans'>): LoadMeans {
  return exercise.loadMeans ?? 'total'
}
