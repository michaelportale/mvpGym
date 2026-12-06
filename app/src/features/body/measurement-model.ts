// Measurements (A10, D16): one entry per day, entered and shown in inches, body fat in percent.
// Rules come from core (checkMeasurementInput, measurementSeries, latestAndChange, pickField);
// writes are setMeasurement / removeMeasurement and only carry the fields the user changed.
import {
  checkMeasurementInput,
  LENGTH_FIELDS,
  type LengthField,
  latestAndChange,
  MEASUREMENT_FIELDS,
  type MeasurementField,
  type MeasurementRow,
  measurementRow,
  measurementSeries,
  measurementValue,
  pickField,
  type RowReader,
  roundToIncrement,
  type SyncEngine,
} from '@gym-next/core'
import type { DayValue } from '../charts/chart-model.ts'
import { RANGE_DAYS, type Range } from '../progress/progress-model.ts'
import { shortDate } from '../today/adjust-model.ts'

export const FIELD_LABEL: Record<MeasurementField, string> = {
  waist: 'Waist',
  chest: 'Chest',
  hips: 'Hips',
  neck: 'Neck',
  shoulders: 'Shoulders',
  leftArm: 'Left arm',
  rightArm: 'Right arm',
  leftThigh: 'Left thigh',
  rightThigh: 'Right thigh',
  leftCalf: 'Left calf',
  rightCalf: 'Right calf',
  bodyFatPercent: 'Body fat',
}

const PREVIEW_FIELDS = 3
const CM_PER_IN = 2.54

export type MeasurementWrite =
  | { status: 'saved' }
  | { status: 'refused'; reason: string }
  | { status: 'failed'; error: unknown }

const refused = (reason: string): MeasurementWrite => ({ status: 'refused', reason })

/** "32.5 in", "18%". */
export function valueText(field: MeasurementField, value: number): string {
  const shown = roundToIncrement(value, 0.1)
  return field === 'bodyFatPercent' ? `${shown}%` : `${shown} in`
}

/** Every day's entry with lengths in inches (an agent may have stored centimetres). */
function rowsInInches(view: RowReader): MeasurementRow[] {
  return view.list('measurements').map((raw) => {
    const row = measurementRow.parse(raw)
    const factor = row.unit === 'cm' ? 1 / CM_PER_IN : 1
    const values: Partial<Record<LengthField, number | null>> = {}
    for (const field of LENGTH_FIELDS) {
      const v = row.values[field]
      values[field] = v === null ? null : roundToIncrement(v * factor, 0.1)
    }
    return { day: row.day, values, bodyFatPercent: row.bodyFatPercent }
  })
}

export interface HistoryRow {
  day: string
  date: string
  count: string
  preview: string
}

export interface MeasurementScreen {
  field: MeasurementField
  fields: { field: MeasurementField; label: string; hasData: boolean }[]
  latest: string | null
  /** "−1.5 in since Sat 1 Aug"; null with one reading or none. */
  change: string | null
  /** The chosen range only; latest and change read the whole history. */
  series: DayValue[]
  history: HistoryRow[]
}

export function measurementScreen(
  view: RowReader,
  options: { lastChosen: MeasurementField | null; range: Range; today: string },
): MeasurementScreen {
  const rows = rowsInInches(view)
  const field = pickField(rows, options.lastChosen)
  const latest = latestAndChange(rows, field)
  let change: string | null = null
  if (latest !== null && latest.change !== null) {
    const days = rows
      .filter((r) => measurementValue(r, field) !== null && r.day < latest.day)
      .map((r) => r.day)
      .sort()
    const previous = days.at(-1)
    const delta = roundToIncrement(latest.change, 0.1)
    const sign = delta < 0 ? '−' : delta > 0 ? '+' : ''
    const amount = valueText(field, Math.abs(delta))
    change = `${sign}${amount}${previous === undefined ? '' : ` since ${shortDate(previous)}`}`
  }
  const newestFirst = [...rows].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
  return {
    field,
    fields: MEASUREMENT_FIELDS.map((f) => ({
      field: f,
      label: FIELD_LABEL[f],
      hasData: rows.some((r) => measurementValue(r, f) !== null),
    })),
    latest: latest === null ? null : valueText(field, latest.value),
    change,
    series: measurementSeries(rows, field, {
      today: options.today,
      rangeDays: RANGE_DAYS[options.range],
    }),
    history: newestFirst.map((row) => {
      const present = MEASUREMENT_FIELDS.flatMap((f) => {
        const v = measurementValue(row, f)
        return v === null ? [] : [`${FIELD_LABEL[f]} ${valueText(f, v)}`]
      })
      return {
        day: row.day,
        date: shortDate(row.day),
        count: `${present.length} ${present.length === 1 ? 'value' : 'values'}`,
        preview: present.slice(0, PREVIEW_FIELDS).join(' · '),
      }
    }),
  }
}

export interface SheetDraft {
  day: string
  /** False when editing a day that already has an entry. */
  isNew: boolean
  /** The stored values as text, to tell which fields the user changed. */
  original: Record<MeasurementField, string>
  fields: Record<MeasurementField, string>
}

const blankFields = () =>
  Object.fromEntries(MEASUREMENT_FIELDS.map((f) => [f, ''])) as Record<MeasurementField, string>

/** A new entry for today (day null) or the stored entry of `day` to edit. */
export function sheetDraft(view: RowReader, day: string | null, today: string): SheetDraft {
  const row = day === null ? undefined : rowsInInches(view).find((r) => r.day === day)
  if (row === undefined) {
    return { day: day ?? today, isNew: true, original: blankFields(), fields: blankFields() }
  }
  const fields = blankFields()
  for (const f of MEASUREMENT_FIELDS) {
    const v = measurementValue(row, f)
    if (v !== null) fields[f] = String(roundToIncrement(v, 0.1))
  }
  return { day: row.day, isNew: false, original: { ...fields }, fields }
}

const NUMBER_RE = /^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/

/** Saves only the changed fields (a cleared one as null); other stored values stay as stored. */
export function saveMeasurement(
  engine: SyncEngine,
  draft: SheetDraft,
  ctx: { today: string },
  deps: { newId: () => string },
): MeasurementWrite {
  const existing = rowsInInches(engine.view()).find((r) => r.day === draft.day)
  if (draft.isNew && existing !== undefined)
    return refused(`${shortDate(draft.day)} already has an entry. Edit it instead.`)

  const changed: Partial<Record<MeasurementField, number | null>> = {}
  for (const f of MEASUREMENT_FIELDS) {
    const typed = draft.fields[f].trim()
    if (typed === draft.original[f].trim()) continue
    if (typed === '') {
      changed[f] = null
      continue
    }
    if (!NUMBER_RE.test(typed)) return refused(`${FIELD_LABEL[f]} must be a number.`)
    changed[f] = roundToIncrement(Number(typed.replace(',', '.')), 0.1)
  }

  const merged: MeasurementRow = {
    day: draft.day,
    values: { ...(existing?.values ?? {}) },
    bodyFatPercent: existing?.bodyFatPercent ?? null,
  }
  for (const [f, v] of Object.entries(changed) as [MeasurementField, number | null][]) {
    if (f === 'bodyFatPercent') merged.bodyFatPercent = v
    else merged.values[f] = v
  }
  switch (checkMeasurementInput(merged, ctx.today)) {
    case 'invalid_day':
    case 'future_day':
      return refused('Pick today or an earlier day.')
    case 'no_values':
      return refused('Enter at least one measurement.')
    case 'out_of_range':
      return refused('Lengths are above 0 and at most 120 in; body fat at most 100%.')
    case null:
      break
  }
  if (Object.keys(changed).length === 0) return { status: 'saved' }

  const { bodyFatPercent, ...values } = changed
  try {
    engine.mutate('setMeasurement', {
      id: deps.newId(),
      day: draft.day,
      unit: 'in',
      values,
      ...(bodyFatPercent === undefined ? {} : { bodyFatPercent }),
    })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}

/** Removes the day; it never comes back on a later pull. */
export function removeMeasurementDay(engine: SyncEngine, day: string): MeasurementWrite {
  try {
    engine.mutate('removeMeasurement', { day })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}
