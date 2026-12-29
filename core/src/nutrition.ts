import type { WeekStart } from './local-day.ts'
import { dayFromIndex, dayIndex, localDate, offsetMinutesOf } from './local-day.ts'
import { statedKcal } from './loss-limits.ts'
import { roundToIncrement } from './units.ts'
import { type Load, loadKg } from './workout.ts'

export type NutrientField = 'kcal' | 'proteinG' | 'carbsG' | 'fatG' | 'fiberG'
export type DayType = 'training' | 'rest'

export const MAX_KCAL = 20_000
export const MAX_GRAMS = 2_000
export const KCAL_INCREMENT = 1
export const GRAM_INCREMENT = 0.1

export const NUTRIENT_FIELDS: readonly NutrientField[] = [
  'kcal',
  'proteinG',
  'carbsG',
  'fatG',
  'fiberG',
]

export type NutritionTotals = Record<NutrientField, number | null>

export interface NutritionDay {
  day: string
  totals: NutritionTotals | null
  dayType: DayType | null
}

export interface DayTargets {
  kcal: number | null
  proteinG: number | null
  fiberG: number | null
}

export type NutritionTargets = Record<DayType, DayTargets>

export interface WeekSummary {
  start: string
  end: string
  loggedDays: number
  /** Means over the logged days, or null when none is logged. */
  averages: Record<NutrientField, number> | null
  /** Mean target over the logged days whose type has that target set. */
  targets: DayTargets
  proteinHits: number
  /** Logged days whose type has a protein target. */
  proteinTargetDays: number
  weighIn: { averageKg: number; changeKg: number | null } | null
}

const NUMBER_RE = /^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/

/** A typed nutrient value, rounded (kcal whole, grams 0.1), or null when empty or out of bounds. */
export function parseNutrient(text: string, field: NutrientField): number | null {
  const trimmed = text.trim()
  if (!NUMBER_RE.test(trimmed)) return null
  const kcal = field === 'kcal'
  const value = roundToIncrement(
    Number(trimmed.replace(',', '.')),
    kcal ? KCAL_INCREMENT : GRAM_INCREMENT,
  )
  return value <= (kcal ? MAX_KCAL : MAX_GRAMS) ? value : null
}

/** A day can be entered when it is a real day no later than today. */
export function isEntryDay(day: string, today: string): boolean {
  const index = dayIndex(day)
  const todayIndex = dayIndex(today)
  return index !== null && todayIndex !== null && index <= todayIndex
}

export function isLogged(day: { totals: NutritionTotals | null }): boolean {
  const totals = day.totals
  return totals !== null && NUTRIENT_FIELDS.every((field) => totals[field] !== null)
}

function requireDay(day: string): number {
  const index = dayIndex(day)
  if (index === null) throw new RangeError(`invalid day: ${day}`)
  return index
}

function weekStartIndex(index: number, weekStart: WeekStart): number {
  // Day 0 (1970-01-01) was a Thursday: 3 days after a Monday, 4 after a Sunday.
  const offset = weekStart === 'monday' ? 3 : 4
  return index - ((((index + offset) % 7) + 7) % 7)
}

export function weekBounds(day: string, weekStart: WeekStart): { start: string; end: string } {
  const start = weekStartIndex(requireDay(day), weekStart)
  return { start: dayFromIndex(start), end: dayFromIndex(start + 6) }
}

function mean(values: readonly number[]): number | null {
  return values.length === 0 ? null : values.reduce((sum, v) => sum + v, 0) / values.length
}

function meanWeighIn(weighIns: readonly { load: Load }[]): number | null {
  return mean(weighIns.map((weighIn) => loadKg(weighIn.load) ?? 0))
}

/** The week containing `day`: logged days, averages against targets, and weigh-ins. */
export function weekSummary(
  days: readonly NutritionDay[],
  targets: NutritionTargets,
  weighIns: readonly { day: string; load: Load }[],
  options: { weekStart: WeekStart; day: string },
): WeekSummary {
  const start = weekStartIndex(requireDay(options.day), options.weekStart)
  const inWeek = (day: string) => {
    const index = requireDay(day)
    return index >= start && index <= start + 6
  }

  const logged = days.filter((d) => inWeek(d.day) && isLogged(d))
  const nutrientOf = (d: NutritionDay, field: NutrientField) => d.totals?.[field] ?? 0
  const averages =
    logged.length === 0
      ? null
      : (Object.fromEntries(
          NUTRIENT_FIELDS.map((field) => [
            field,
            mean(logged.map((d) => nutrientOf(d, field))) ?? 0,
          ]),
        ) as Record<NutrientField, number>)
  const targetOf = (d: NutritionDay, field: keyof DayTargets) => {
    const target = d.dayType === null ? null : targets[d.dayType][field]
    return field === 'kcal' ? statedKcal(target) : target
  }
  const meanTarget = (field: keyof DayTargets) =>
    mean(logged.map((d) => targetOf(d, field)).filter((t): t is number => t !== null))

  let proteinHits = 0
  let proteinTargetDays = 0
  for (const d of logged) {
    const target = targetOf(d, 'proteinG')
    if (target === null) continue
    proteinTargetDays++
    if (nutrientOf(d, 'proteinG') >= target) proteinHits++
  }

  const thisWeek = weighIns.filter((w) => inWeek(w.day))
  const averageKg = meanWeighIn(thisWeek)
  let weighIn: WeekSummary['weighIn'] = null
  if (averageKg !== null) {
    const earlier = weighIns
      .map((w) => requireDay(w.day))
      .filter((index) => index < start)
      .reduce((latest, index) => Math.max(latest, index), Number.NEGATIVE_INFINITY)
    let changeKg: number | null = null
    if (Number.isFinite(earlier)) {
      const previousStart = weekStartIndex(earlier, options.weekStart)
      const previous = meanWeighIn(
        weighIns.filter((w) => {
          const index = requireDay(w.day)
          return index >= previousStart && index <= previousStart + 6
        }),
      )
      changeKg = previous === null ? null : averageKg - previous
    }
    weighIn = { averageKg, changeKg }
  }

  return {
    start: dayFromIndex(start),
    end: dayFromIndex(start + 6),
    loggedDays: logged.length,
    averages,
    targets: {
      kcal: meanTarget('kcal'),
      proteinG: meanTarget('proteinG'),
      fiberG: meanTarget('fiberG'),
    },
    proteinHits,
    proteinTargetDays,
    weighIn,
  }
}

/** Training when a workout ended on that local day (in the workout's own offset), else rest. */
export function guessDayType(
  day: string,
  workouts: readonly { endedAt: string | null }[],
): DayType {
  const trained = workouts.some(
    (w) => w.endedAt !== null && localDate(w.endedAt, offsetMinutesOf(w.endedAt) ?? 0) === day,
  )
  return trained ? 'training' : 'rest'
}

/** The longest supplement name (the `supplements` row's limit). */
export const MAX_SUPPLEMENT_NAME = 80

/**
 * Why a new supplement name is refused, or null when it can be added: blank, too long, or the
 * same as a live supplement ignoring case and surrounding spaces.
 */
export function supplementNameError(
  name: string,
  live: readonly { name: string }[],
): string | null {
  const trimmed = name.trim()
  if (trimmed === '') return 'Enter a name.'
  if (trimmed.length > MAX_SUPPLEMENT_NAME) return `Use at most ${MAX_SUPPLEMENT_NAME} characters.`
  const key = trimmed.toLowerCase()
  const same = live.find((s) => s.name.trim().toLowerCase() === key)
  return same === undefined ? null : `${same.name.trim()} is already on your list.`
}
