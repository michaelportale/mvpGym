import type { Exercise, Muscle } from './exercise.ts'
import { REGISTER, type Register, ruleValue } from './science.ts'
import type { Unit } from './units.ts'
import type { Load } from './workout.ts'

export type MuscleGroup = 'chest' | 'back' | 'shoulders' | 'arms' | 'legs' | 'core' | 'neck'

const GROUP_OF: Record<Muscle, MuscleGroup> = {
  chest: 'chest',
  lats: 'back',
  middle_back: 'back',
  lower_back: 'back',
  traps: 'back',
  shoulders: 'shoulders',
  biceps: 'arms',
  triceps: 'arms',
  forearms: 'arms',
  quads: 'legs',
  hamstrings: 'legs',
  glutes: 'legs',
  calves: 'legs',
  adductors: 'legs',
  abductors: 'legs',
  abs: 'core',
  neck: 'neck',
}

/** The group of the exercise's first primary muscle, or null when it has none. */
export function muscleGroup(exercise: Pick<Exercise, 'primary'>): MuscleGroup | null {
  const first = exercise.primary[0]
  return first === undefined ? null : GROUP_OF[first]
}

export function defaultStep(
  exercise: Pick<Exercise, 'primary'>,
  unit: Unit,
  register: Register = REGISTER,
): Load {
  const group = muscleGroup(exercise)
  const large = group === 'legs' || group === 'back'
  const key = `${unit}${large ? 'LargeStep' : 'Step'}`
  return { value: ruleValue('load-increments', key, register), unit }
}

export function defaultBar(
  exercise: Pick<Exercise, 'equipment'>,
  unit: Unit,
  register: Register = REGISTER,
): number | null {
  return exercise.equipment === 'barbell'
    ? ruleValue('load-increments', `${unit}Bar`, register)
    : null
}

function assertStep(step: number): void {
  if (!Number.isFinite(step) || step <= 0) {
    throw new RangeError(`step must be a finite number > 0, got ${step}`)
  }
}

/** Rounds value down to a whole number of steps, free of floating-point noise. */
export function floorToStep(value: number, step: number): number {
  assertStep(step)
  const steps = Math.floor(Number((value / step).toPrecision(12)))
  return cleanNumber(steps * step)
}

/** Strips binary floating-point noise such as 0.30000000000000004. */
export function cleanNumber(value: number): number {
  const result = Number(value.toFixed(6))
  return result === 0 ? 0 : result
}
