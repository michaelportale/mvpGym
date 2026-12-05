import { convert, roundToIncrement, type Unit } from './units.ts'
import type { Load } from './workout.ts'

export type WeighInSource = 'manual' | 'health'

/** The heaviest body weight accepted, in lb (about 453.6 kg). */
export const MAX_WEIGH_IN_LB = 1000
/** Typed body weights round to this increment in the entered unit. */
export const WEIGH_IN_INCREMENT = 0.1

const NUMBER_RE = /^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/

/** A typed body weight as a Load, or null when it is empty, not a number, <= 0 or too heavy. */
export function parseWeighInInput(text: string, unit: Unit): Load | null {
  const trimmed = text.trim()
  if (!NUMBER_RE.test(trimmed)) return null
  const value = roundToIncrement(Number(trimmed.replace(',', '.')), WEIGH_IN_INCREMENT)
  const max = roundToIncrement(convert(MAX_WEIGH_IN_LB, 'lb', unit), WEIGH_IN_INCREMENT)
  if (!(value > 0) || value > max) return null
  return { value, unit }
}

/**
 * Which entry holds a day: a manual entry always beats a Health reading, a new manual entry
 * replaces the old one, and between Health readings the later sample wins (a tie keeps existing).
 */
export function weighInWinner<T extends { source: WeighInSource; measuredAt: string }>(
  existing: T | null,
  incoming: T,
): T {
  if (existing === null || incoming.source === 'manual') return incoming
  if (existing.source === 'manual') return existing
  const existingMs = Date.parse(existing.measuredAt)
  const incomingMs = Date.parse(incoming.measuredAt)
  if (!Number.isFinite(existingMs) || !Number.isFinite(incomingMs)) {
    throw new RangeError('measuredAt must be a parseable timestamp')
  }
  return incomingMs > existingMs ? incoming : existing
}
