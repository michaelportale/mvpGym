// What time away from a lift does to its next load (rule `time-off`). progression.ts uses it to
// replay a triple cycle and to end a run of misses; suggestions.ts uses it for the next session.

import type { Exercise } from './exercise.ts'
import { cleanNumber, defaultBar } from './increments.ts'
import { REGISTER, type Register, ruleValue } from './science.ts'
import { convert } from './units.ts'
import type { Load } from './workout.ts'

const DAY_MS = 86_400_000

/** Whole days between two ISO times; 0 when either cannot be read or they run backwards. */
export function daysBetween(from: string, to: string): number {
  const days = Math.floor((Date.parse(to) - Date.parse(from)) / DAY_MS)
  return Number.isFinite(days) ? Math.max(0, days) : 0
}

export type TimeOff =
  | { kind: 'normal' }
  /** The load does not go up. */
  | { kind: 'repeat' }
  | { kind: 'ease'; percent: number }
  /** Too long ago to say anything about the load. */
  | { kind: 'fresh' }

export function timeOff(days: number, register: Register = REGISTER): TimeOff {
  const value = (key: string) => ruleValue('time-off', key, register)
  if (days <= value('normalDays')) return { kind: 'normal' }
  if (days <= value('repeatDays')) return { kind: 'repeat' }
  if (days <= value('shortDays')) return { kind: 'ease', percent: value('shortPercent') }
  if (days <= value('mediumDays')) return { kind: 'ease', percent: value('mediumPercent') }
  if (days <= value('longDays')) return { kind: 'ease', percent: value('longPercent') }
  if (days <= value('freshDays')) return { kind: 'ease', percent: value('oldPercent') }
  return { kind: 'fresh' }
}

/**
 * `load` made easier to at most `percent` of the work, in whole steps from what was on the bar so
 * that it stays loadable. A load converted from the other unit was never on this bar, so it goes to
 * a multiple of the step instead. May reach 0.
 */
export function reducedLoad(
  load: Load,
  step: Load,
  percent: number,
  loadKind: Exercise['loadKind'],
): Load {
  const value = convert(load.value, load.unit, step.unit)
  const whole = (steps: number) => Number(steps.toPrecision(12))
  const change = value * (1 - percent / 100)
  const assisted = loadKind === 'assisted'
  let reduced: number
  if (load.unit === step.unit) {
    const steps = Math.max(1, Math.ceil(whole(change / step.value)))
    reduced = assisted ? value + steps * step.value : value - steps * step.value
  } else {
    reduced = assisted
      ? Math.ceil(whole((value + change) / step.value)) * step.value
      : Math.floor(whole((value - change) / step.value)) * step.value
  }
  return { value: cleanNumber(Math.max(0, reduced)), unit: step.unit }
}

export function easierLoad(a: Load, b: Load, loadKind: Exercise['loadKind']): Load {
  const heavier = convert(a.value, a.unit, 'kg') > convert(b.value, b.unit, 'kg')
  return heavier === (loadKind === 'assisted') ? a : b
}

/** The load to restart at: never nothing, and never under a bar that was already lifted. */
export function restartLoad(
  load: Load,
  step: Load,
  percent: number,
  exercise: Pick<Exercise, 'loadKind' | 'equipment'>,
  register: Register = REGISTER,
): Load {
  const reduced = reducedLoad(load, step, percent, exercise.loadKind)
  // Without help from the machine, or with no weight added, there is still the body to lift.
  if (exercise.loadKind !== 'external') return reduced
  const bar = defaultBar(exercise, step.unit, register) ?? 0
  const floor = Math.min(bar, convert(load.value, load.unit, step.unit))
  if (reduced.value <= 0 && floor <= 0) return load
  return reduced.value < floor ? { value: cleanNumber(floor), unit: step.unit } : reduced
}
