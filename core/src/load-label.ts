import type { LoadKind, LoadMeans } from './exercise.ts'
import { cleanNumber } from './increments.ts'
import { type LoadConvention, setLoadMeans, stationLoadMeans } from './load-meaning.ts'
import { machineModelById } from './machine-catalogue.ts'
import { convert, roundToIncrement, type Unit } from './units.ts'
import type { Load } from './workout.ts'

/**
 * What a logged number is, for display: one total, one of a pair (`each`), one side of a
 * machine, the number on a selectorized stack, or a machine's own setting.
 */
export type LoadBasis = 'total' | 'each' | 'perSide' | 'stack' | 'setting'

/** A load as shown and as spoken (VoiceOver reads words: no unit shorthand). */
export interface LoadLabel {
  text: string
  words: string
}

const DISPLAY_STEP = 0.1
const UNIT_WORDS = {
  kg: ['kilogram', 'kilograms'],
  lb: ['pound', 'pounds'],
} as const
const SUFFIX: Record<'total' | 'each' | 'perSide', string> = {
  total: ' total',
  each: ' each',
  perSide: ' per side',
}

/** A load in the display unit, rounded for display; null when there is none. */
export function displayLoad(load: Load | null, unit: Unit): Load | null {
  if (load === null) return null
  if (load.unit === unit) return load
  return {
    value: cleanNumber(roundToIncrement(convert(load.value, load.unit, unit), DISPLAY_STEP)),
    unit,
  }
}

/**
 * What a set's number is. The set's own snapshot (`loadMeans`) decides total against each, so a
 * label never disagrees with how the set counts; the station only refines it (a side, a stack, a
 * setting), and only while its convention still matches the snapshot. Assistance and load added
 * to bodyweight have no basis (null).
 */
export function loadBasis(
  set: { loadMeans?: LoadMeans | null },
  exercise: { loadKind?: LoadKind; loadMeans?: LoadMeans } | null | undefined,
  station: { loadConvention: LoadConvention; machineModelId?: string | null } | null | undefined,
): LoadBasis | null {
  if (exercise?.loadKind === 'assisted' || exercise?.loadKind === 'bodyweight') return null
  const means = setLoadMeans(set, exercise)
  if (!station || stationLoadMeans(station) !== means) return means
  if (station.loadConvention === 'perSide') return 'perSide'
  if (station.loadConvention === 'machineSetting') return 'setting'
  if (station.loadConvention === 'total' && typeof station.machineModelId === 'string')
    return machineModelById(station.machineModelId)?.loadType === 'stack' ? 'stack' : 'total'
  return means
}

/**
 * A load under a basis: "185 lb total", "70 lb each", "90 lb per side", "Stack 120", "Setting 7".
 * A weight is shown in the display unit; a stack or setting number is shown as logged, because
 * it is the number on the machine, not a weight to convert. Null basis: the plain weight.
 */
export function loadLabelOf(load: Load | null, basis: LoadBasis | null, unit: Unit): LoadLabel {
  if (load === null) return { text: 'No weight', words: 'weight not set' }
  if (basis === 'stack') return { text: `Stack ${load.value}`, words: `stack ${load.value}` }
  if (basis === 'setting') return { text: `Setting ${load.value}`, words: `setting ${load.value}` }
  const shown = displayLoad(load, unit) ?? load
  const [one, many] = UNIT_WORDS[shown.unit]
  const suffix = basis === null ? '' : SUFFIX[basis]
  return {
    text: `${shown.value} ${shown.unit}${suffix}`,
    words: `${shown.value} ${shown.value === 1 ? one : many}${suffix}`,
  }
}

/** The one label for a set's load: what was read, in the display unit, with its basis. */
export function loadLabel(
  set: { load: Load | null; loadMeans?: LoadMeans | null },
  exercise: { loadKind?: LoadKind; loadMeans?: LoadMeans } | null | undefined,
  station: { loadConvention: LoadConvention; machineModelId?: string | null } | null | undefined,
  unit: Unit,
): LoadLabel {
  return loadLabelOf(set.load, loadBasis(set, exercise, station), unit)
}
