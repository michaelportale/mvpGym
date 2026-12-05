import { dayIndex } from './local-day.ts'

/** Owner decision D16: the fork's field list, in inches, with no custom fields. */
export const LENGTH_FIELDS = [
  'waist',
  'chest',
  'hips',
  'neck',
  'shoulders',
  'leftArm',
  'rightArm',
  'leftThigh',
  'rightThigh',
  'leftCalf',
  'rightCalf',
] as const

export type LengthField = (typeof LENGTH_FIELDS)[number]
export type MeasurementField = LengthField | 'bodyFatPercent'

export const MEASUREMENT_FIELDS: readonly MeasurementField[] = [...LENGTH_FIELDS, 'bodyFatPercent']

/** Lengths must be above 0 and at most this many inches (about 300 cm). */
export const MAX_LENGTH_IN = 120
export const MAX_BODY_FAT_PERCENT = 100
export const DEFAULT_MEASUREMENT_FIELD: MeasurementField = 'waist'

export interface MeasurementRow {
  day: string
  /** Lengths in inches; a missing or null field has no value. */
  values: Partial<Record<LengthField, number | null>>
  bodyFatPercent: number | null
}

export type MeasurementInputError = 'invalid_day' | 'future_day' | 'out_of_range' | 'no_values'

export interface MeasurementPoint {
  day: string
  value: number
}

export function measurementValue(row: MeasurementRow, field: MeasurementField): number | null {
  return field === 'bodyFatPercent' ? row.bodyFatPercent : (row.values[field] ?? null)
}

function inRange(value: number, max: number): boolean {
  return Number.isFinite(value) && value > 0 && value <= max
}

/** Why an entry is refused, or null when it can be saved. */
export function checkMeasurementInput(
  input: MeasurementRow,
  today: string,
): MeasurementInputError | null {
  const index = dayIndex(input.day)
  const todayIndex = dayIndex(today)
  if (index === null || todayIndex === null) return 'invalid_day'
  if (index > todayIndex) return 'future_day'
  let count = 0
  for (const field of MEASUREMENT_FIELDS) {
    const value = measurementValue(input, field)
    if (value === null) continue
    count++
    const max = field === 'bodyFatPercent' ? MAX_BODY_FAT_PERCENT : MAX_LENGTH_IN
    if (!inRange(value, max)) return 'out_of_range'
  }
  return count === 0 ? 'no_values' : null
}

function series(rows: readonly MeasurementRow[], field: MeasurementField): MeasurementPoint[] {
  const points: MeasurementPoint[] = []
  for (const row of rows) {
    const value = measurementValue(row, field)
    if (value !== null && Number.isFinite(value)) points.push({ day: row.day, value })
  }
  return points.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
}

/** Values of one field, oldest first, within the last rangeDays counting today (null: all). */
export function measurementSeries(
  rows: readonly MeasurementRow[],
  field: MeasurementField,
  options: { today: string; rangeDays: number | null },
): MeasurementPoint[] {
  const { rangeDays } = options
  const today = dayIndex(options.today)
  if (today === null) throw new RangeError(`invalid today: ${options.today}`)
  if (rangeDays !== null && !(Number.isInteger(rangeDays) && rangeDays > 0)) {
    throw new RangeError(`rangeDays must be a positive integer or null, got ${rangeDays}`)
  }
  const all = series(rows, field)
  if (rangeDays === null) return all
  return all.filter(
    (point) => (dayIndex(point.day) ?? Number.NEGATIVE_INFINITY) > today - rangeDays,
  )
}

/** The latest value over the whole history and its change from the previous reading. */
export function latestAndChange(
  rows: readonly MeasurementRow[],
  field: MeasurementField,
): { day: string; value: number; change: number | null } | null {
  const all = series(rows, field)
  const latest = all.at(-1)
  if (latest === undefined) return null
  const previous = all.at(-2)
  return { ...latest, change: previous === undefined ? null : latest.value - previous.value }
}

/** The last chosen field while it has data, else waist if it has data, else the first with data. */
export function pickField(
  rows: readonly MeasurementRow[],
  lastChosen: MeasurementField | null,
): MeasurementField {
  const hasData = (field: MeasurementField) =>
    rows.some((row) => measurementValue(row, field) !== null)
  if (lastChosen !== null && hasData(lastChosen)) return lastChosen
  if (hasData(DEFAULT_MEASUREMENT_FIELD)) return DEFAULT_MEASUREMENT_FIELD
  return MEASUREMENT_FIELDS.find(hasData) ?? DEFAULT_MEASUREMENT_FIELD
}
