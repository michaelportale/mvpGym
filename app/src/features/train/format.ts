// Display text for the Train screens. Loads are stored as entered and shown in the settings unit.
import {
  cleanNumber,
  convert,
  type Load,
  type PlausibilityFlag,
  roundToIncrement,
  type Unit,
} from '@gym-next/core'

const DISPLAY_STEP = 0.1

/** A load in the settings unit, rounded for display; null when there is none. */
export function displayLoad(load: Load | null, unit: Unit): Load | null {
  if (load === null) return null
  if (load.unit === unit) return load
  return {
    value: cleanNumber(roundToIncrement(convert(load.value, load.unit, unit), DISPLAY_STEP)),
    unit,
  }
}

export function loadText(load: Load | null, unit: Unit): string {
  const shown = displayLoad(load, unit)
  return shown === null ? 'No weight' : `${shown.value} ${shown.unit}`
}

/**
 * The load to write after editing in the settings unit. An unchanged value keeps the load exactly
 * as it was entered (no conversion drift); a changed one is written in the settings unit.
 */
export function editedLoad(original: Load | null, value: number | null, unit: Unit): Load | null {
  if (value === null) return null
  if (displayLoad(original, unit)?.value === value) return original
  return { value, unit }
}

/** Elapsed time: "4:05", or "1:02:05" past an hour. Never negative. */
export function clockText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

/** "21:47": the instant's wall time in the session's offset. */
export function wallTime(iso: string, offsetMinutes: number): string {
  return new Date(Date.parse(iso) + offsetMinutes * 60_000).toISOString().slice(11, 16)
}

const FLAG_TEXT: Record<PlausibilityFlag, string> = {
  load_jump: 'That weight is well above your recent best.',
  unit_mixup: 'That weight looks like it may be in the other unit.',
  reps_jump: 'That is far more reps than planned.',
}

/** The check-before-logging message for plausibility flags. */
export function flagMessage(flags: readonly PlausibilityFlag[]): string {
  return flags.map((flag) => FLAG_TEXT[flag]).join(' ')
}
