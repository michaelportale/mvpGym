import type { Intensifier } from './routine.ts'
import { convert } from './units.ts'
import type { Load } from './workout.ts'

// Drop-sets (S13) and rest-pause (S14). Drops and bursts are their own set rows with a parentId;
// progression, PRs and e1RM read only `working` rows, while volume counts all of them.

/** Rounds down to a whole number of increments, absorbing division noise. */
function floorToIncrement(value: number, increment: number): number {
  const steps = Math.floor(Number((value / increment).toPrecision(12)))
  return Math.max(0, Number((steps * increment).toFixed(6)))
}

/**
 * The planned drops for a main set: each `percent` lighter than the one before, rounded down to
 * the step (in the step's unit), with the main set's reps.
 */
export function planDrops(
  mainSet: { load: Load | null; reps: number | null },
  intensifier: Extract<Intensifier, { kind: 'drop' }>,
  step: Load,
): { load: Load | null; reps: number | null }[] {
  if (!Number.isFinite(step.value) || step.value <= 0) {
    throw new RangeError(`step must be finite > 0, got ${step.value}`)
  }
  const drops: { load: Load | null; reps: number | null }[] = []
  let value =
    mainSet.load === null ? null : convert(mainSet.load.value, mainSet.load.unit, step.unit)
  for (let i = 0; i < intensifier.count; i++) {
    value =
      value === null ? null : floorToIncrement(value * (1 - intensifier.percent / 100), step.value)
    drops.push({ load: value === null ? null : { value, unit: step.unit }, reps: mainSet.reps })
  }
  return drops
}

/** A rest-pause total split into an activation set and bursts, each about half what is left. */
export function splitTotalReps(total: number): number[] {
  if (!Number.isInteger(total) || total < 1) {
    throw new RangeError(`total must be an integer >= 1, got ${total}`)
  }
  const parts: number[] = []
  for (let left = total; left > 0; ) {
    const part = Math.ceil(left / 2)
    parts.push(part)
    left -= part
  }
  return parts
}

/** The reps for one more burst: half the previous one, at least 1. */
export function nextBurstReps(prev: number): number {
  return Math.max(1, Math.floor(prev / 2))
}
