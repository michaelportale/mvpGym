import type { Exercise } from './exercise.ts'
import { cleanNumber, defaultBar } from './increments.ts'
import { REGISTER, type Register } from './science.ts'
import type { Unit } from './units.ts'
import type { Load } from './workout.ts'

export interface PlateLoad {
  /** Plates for one side, heaviest first. */
  perSide: number[]
  /** The total actually loaded: the load, or the nearest loadable load below it. */
  loadable: number
  /** load − loadable. */
  remainder: number
  barOnly: boolean
}

/** Default plate inventory for a unit, heaviest first. */
export function defaultPlates(unit: Unit, register: Register = REGISTER): number[] {
  const prefix = `${unit}Plate`
  return Object.entries(register['load-increments'].values)
    .filter(([key]) => key.startsWith(prefix))
    .map(([, value]) => value)
    .sort((a, b) => b - a)
}

// Plate maths in thousandths keeps 1.25 and 2.5 exact.
const SCALE = 1000
const scaled = (value: number) => Math.round(value * SCALE)

/** Per-side plates for a total load on a bar, filled greedily from the largest plate. */
export function platesPerSide(load: Load, bar: number, plates: readonly number[]): PlateLoad {
  if (!Number.isFinite(load.value)) throw new RangeError(`load must be finite, got ${load.value}`)
  if (!Number.isFinite(bar) || bar < 0) throw new RangeError(`bar must be finite >= 0, got ${bar}`)
  for (const plate of plates) {
    // A plate under one step of the maths would round to 0 and never fill.
    if (!Number.isFinite(plate) || scaled(plate) < 1) {
      throw new RangeError(`plates must be finite and at least ${1 / SCALE}, got ${plate}`)
    }
  }
  if (bar > 0 && load.value <= bar) {
    return { perSide: [], loadable: bar, remainder: 0, barOnly: true }
  }
  let left = Math.max(0, Math.floor((scaled(load.value) - scaled(bar)) / 2))
  const perSide: number[] = []
  for (const plate of [...plates].sort((a, b) => b - a)) {
    while (left >= scaled(plate)) {
      perSide.push(plate)
      left -= scaled(plate)
    }
  }
  const loadable = cleanNumber(bar + 2 * perSide.reduce((sum, plate) => sum + plate, 0))
  return { perSide, loadable, remainder: cleanNumber(load.value - loadable), barOnly: false }
}

/** The plate line for a set, or null for anything but a loaded barbell. */
export function plateLine(
  exercise: Pick<Exercise, 'equipment'>,
  load: Load | null,
  opts: { bar?: number; plates?: readonly number[]; register?: Register } = {},
): PlateLoad | null {
  if (load === null) return null
  const bar = opts.bar ?? defaultBar(exercise, load.unit, opts.register)
  if (bar === null) return null
  return platesPerSide(load, bar, opts.plates ?? defaultPlates(load.unit, opts.register))
}
