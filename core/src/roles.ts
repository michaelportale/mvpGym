import { type Exercise, MOVEMENT_ROLES, type MovementRole } from './exercise.ts'

/**
 * Movement roles for common catalogue lifts, written by hand. An exercise not listed here has an
 * unknown role; it is never guessed from its equipment, name or muscles.
 */
export const CATALOGUE_ROLES: Readonly<Record<string, MovementRole>> = {
  // Horizontal push
  'Barbell_Bench_Press_-_Medium_Grip': 'horizontal_push',
  'Barbell_Incline_Bench_Press_-_Medium_Grip': 'horizontal_push',
  'Close-Grip_Barbell_Bench_Press': 'horizontal_push',
  Decline_Barbell_Bench_Press: 'horizontal_push',
  Dumbbell_Bench_Press: 'horizontal_push',
  Incline_Dumbbell_Press: 'horizontal_push',
  Machine_Bench_Press: 'horizontal_push',
  Leverage_Chest_Press: 'horizontal_push',
  Leverage_Incline_Chest_Press: 'horizontal_push',
  Smith_Machine_Bench_Press: 'horizontal_push',
  Smith_Machine_Incline_Bench_Press: 'horizontal_push',
  Pushups: 'horizontal_push',
  // Vertical push
  Standing_Military_Press: 'vertical_push',
  Barbell_Shoulder_Press: 'vertical_push',
  Dumbbell_Shoulder_Press: 'vertical_push',
  Seated_Dumbbell_Press: 'vertical_push',
  Arnold_Dumbbell_Press: 'vertical_push',
  Machine_Shoulder_Military_Press: 'vertical_push',
  Leverage_Shoulder_Press: 'vertical_push',
  Smith_Machine_Overhead_Shoulder_Press: 'vertical_push',
  // Horizontal pull
  Bent_Over_Barbell_Row: 'horizontal_pull',
  'Bent_Over_Two-Dumbbell_Row': 'horizontal_pull',
  'One-Arm_Dumbbell_Row': 'horizontal_pull',
  Seated_Cable_Rows: 'horizontal_pull',
  'T-Bar_Row_with_Handle': 'horizontal_pull',
  Leverage_Iso_Row: 'horizontal_pull',
  Inverted_Row: 'horizontal_pull',
  // Vertical pull
  Pullups: 'vertical_pull',
  'Chin-Up': 'vertical_pull',
  Weighted_Pull_Ups: 'vertical_pull',
  'Wide-Grip_Lat_Pulldown': 'vertical_pull',
  'Close-Grip_Front_Lat_Pulldown': 'vertical_pull',
  // Squat
  Barbell_Squat: 'squat',
  Front_Squat_Clean_Grip: 'squat',
  Goblet_Squat: 'squat',
  Hack_Squat: 'squat',
  Leg_Press: 'squat',
  Smith_Machine_Squat: 'squat',
  // Hinge
  Barbell_Deadlift: 'hinge',
  Romanian_Deadlift: 'hinge',
  'Stiff-Legged_Barbell_Deadlift': 'hinge',
  Sumo_Deadlift: 'hinge',
  Good_Morning: 'hinge',
  Barbell_Hip_Thrust: 'hinge',
  'One-Arm_Kettlebell_Swings': 'hinge',
  // Lunge / single leg
  Dumbbell_Lunges: 'lunge',
  Barbell_Lunge: 'lunge',
  Barbell_Walking_Lunge: 'lunge',
  Dumbbell_Rear_Lunge: 'lunge',
  Split_Squat_with_Dumbbells: 'lunge',
  Dumbbell_Step_Ups: 'lunge',
  Barbell_Step_Ups: 'lunge',
  // Isolation
  Dumbbell_Flyes: 'chest_fly',
  Incline_Dumbbell_Flyes: 'chest_fly',
  Cable_Crossover: 'chest_fly',
  Butterfly: 'chest_fly',
  Side_Lateral_Raise: 'lateral_raise',
  Reverse_Flyes: 'rear_delt',
  Face_Pull: 'rear_delt',
  Barbell_Curl: 'elbow_flexion',
  Dumbbell_Bicep_Curl: 'elbow_flexion',
  Hammer_Curls: 'elbow_flexion',
  Preacher_Curl: 'elbow_flexion',
  Concentration_Curls: 'elbow_flexion',
  Triceps_Pushdown: 'elbow_extension',
  'Triceps_Pushdown_-_Rope_Attachment': 'elbow_extension',
  'EZ-Bar_Skullcrusher': 'elbow_extension',
  Lying_Triceps_Press: 'elbow_extension',
  Standing_Dumbbell_Triceps_Extension: 'elbow_extension',
  Lying_Leg_Curls: 'knee_flexion',
  Seated_Leg_Curl: 'knee_flexion',
  Leg_Extensions: 'knee_extension',
  Standing_Calf_Raises: 'calf_raise',
  Seated_Calf_Raise: 'calf_raise',
  // Core and carries
  Plank: 'core_anti_extension',
  Ab_Roller: 'core_anti_extension',
  Crunches: 'core_flexion',
  Cable_Crunch: 'core_flexion',
  Hanging_Leg_Raise: 'core_flexion',
  Farmers_Walk: 'carry',
}

const ROLES: ReadonlySet<string> = new Set(MOVEMENT_ROLES)

/**
 * An exercise's own role when it carries a valid one, else the curated catalogue role, else null
 * (unknown). An invalid stored role reads as unknown.
 */
export function roleOf(exercise: Pick<Exercise, 'id' | 'source' | 'role'>): MovementRole | null {
  const own = exercise.role
  if (own !== undefined && own !== null) return ROLES.has(own) ? own : null
  if (exercise.source !== 'catalogue') return null
  return Object.hasOwn(CATALOGUE_ROLES, exercise.id) ? (CATALOGUE_ROLES[exercise.id] ?? null) : null
}

export interface StationLike {
  id: string
  name: string
  exerciseIds: readonly string[]
}

/** A station supports exactly the exercises it lists; its equipment kind implies nothing. */
export function stationSupports(
  station: Pick<StationLike, 'exerciseIds'>,
  exerciseId: string,
): boolean {
  return station.exerciseIds.includes(exerciseId)
}

/** The stations that list an exercise, for the routine item's station picker. */
export function stationsFor<Station extends StationLike>(
  exerciseId: string,
  stations: readonly Station[],
): Station[] {
  return stations.filter((station) => stationSupports(station, exerciseId))
}
