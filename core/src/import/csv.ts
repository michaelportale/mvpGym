// A tolerant reader for workout CSV exports (FitNotes, Strong, Hevy, Gravl or generic): one row
// is one set. Headers match ignoring case and punctuation, first match wins. Our own parser; no
// dependency. Distance and duration are recognised but cannot be stored as sets.

import type { LoadMeans } from '../exercise.ts'
import { dayIndex } from '../local-day.ts'
import type { Unit } from '../units.ts'
import type { Load } from '../workout.ts'

export type CsvField =
  | 'exercise'
  | 'date'
  | 'startTime'
  | 'endTime'
  | 'workoutName'
  | 'weight'
  | 'unit'
  | 'reps'
  | 'rir'
  | 'distance'
  | 'duration'
  | 'setType'

/** Normalised header names (lowercase letters and digits only) for each field. */
export const HEADER_ALIASES: Readonly<Record<CsvField, readonly string[]>> = {
  exercise: ['exercise', 'exercisename', 'exercisetitle', 'movement'],
  date: ['date', 'workoutdate', 'day'],
  startTime: ['starttime', 'start'],
  endTime: ['endtime', 'end'],
  workoutName: ['workoutname', 'title', 'workout', 'routinename', 'routine'],
  weight: ['weight', 'weightkg', 'weightkgs', 'weightlb', 'weightlbs', 'load'],
  unit: ['unit', 'units', 'weightunit'],
  reps: ['reps', 'repetitions'],
  rir: ['rir'],
  distance: ['distance', 'distancekm', 'distancemi'],
  duration: ['seconds', 'durationseconds', 'time'],
  setType: ['settype', 'type'],
}

export type CsvColumns = Partial<Record<CsvField, number>> & { weightUnit: Unit | null }

export interface ParsedSet {
  exercise: string
  kind: 'working' | 'warmup'
  load: Load | null
  reps: number | null
  rir: number | null
  /** What the load means when the source says so (per hand / side, or total); else absent. */
  loadMeans?: LoadMeans
}

export interface ParsedSession {
  /** app, date, start time and workout name, normalised. */
  sourceKey: string
  date: string
  /** Local 'HH:MM', or null when the export has no time. */
  startTime: string | null
  endTime: string | null
  name: string | null
  sets: ParsedSet[]
}

export type ImportWarningCode =
  | 'missing_columns'
  | 'missing_date'
  | 'missing_exercise'
  | 'missing_measure'
  | 'unsupported_measure'
  | 'bad_value'

/** `row` is the 1-based line of the record in the file (the header is row 1). */
export interface ImportWarning {
  row: number
  code: ImportWarningCode
}

/** RFC 4180 records: quoted fields, doubled quotes, embedded delimiters and newlines, a BOM. */
export function parseCsvRows(text: string, delimiter = ','): string[][] {
  return csvRecords(text, delimiter).map(({ cells }) => cells)
}

/** Records with the 1-based file line each starts on; blank lines are skipped. */
function csvRecords(text: string, delimiter: string): { cells: string[]; line: number }[] {
  const records: { cells: string[]; line: number }[] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let line = 1
  let startLine = 1
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const endRow = () => {
    row.push(field)
    if (row.length > 1 || row[0] !== '') records.push({ cells: row, line: startLine })
    row = []
    field = ''
  }
  for (; i < text.length; i++) {
    const char = text[i]
    if (char === '\n') line++
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (char === '"') quoted = false
      else if (char !== '\r' || text[i + 1] !== '\n') field += char
    } else if (char === '"' && field === '') quoted = true
    else if (char === delimiter) {
      row.push(field)
      field = ''
    } else if (char === '\n') {
      endRow()
      startLine = line
    } else if (char !== '\r') field += char
  }
  if (field !== '' || row.length > 0) endRow()
  return records
}

const headerKey = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, '')

export function resolveHeaders(headers: readonly string[]): CsvColumns {
  const columns: CsvColumns = { weightUnit: null }
  headers.forEach((header, index) => {
    const key = headerKey(header)
    for (const [field, aliases] of Object.entries(HEADER_ALIASES) as [CsvField, string[]][]) {
      if (columns[field] === undefined && aliases.includes(key)) {
        columns[field] = index
        if (field === 'weight') {
          columns.weightUnit = /kgs?$/.test(key) ? 'kg' : /lbs?$/.test(key) ? 'lb' : null
        }
        return
      }
    }
  })
  return columns
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/
const DAY_MONTH_RE = /^(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4}),? (\d{1,2}):(\d{2})$/
const TIME_RE = /^(\d{1,2}):(\d{2})(?::\d{2})?$/

const pad = (n: string | number) => String(n).padStart(2, '0')

function time(hours: string, minutes: string): string | null {
  return Number(hours) < 24 && Number(minutes) < 60 ? `${pad(hours)}:${minutes}` : null
}

/** A local date and optional 'HH:MM' from the date formats the supported exports write. */
function parseDateTime(value: string): { date: string; time: string | null } | null {
  const text = value.trim()
  const iso = ISO_RE.exec(text)
  if (iso) {
    const date = `${iso[1]}-${iso[2]}-${iso[3]}`
    if (dayIndex(date) === null) return null
    return { date, time: iso[4] === undefined ? null : time(iso[4], iso[5] as string) }
  }
  const named = DAY_MONTH_RE.exec(text)
  if (named) {
    const month = MONTHS.indexOf((named[2] as string).toLowerCase())
    const date = `${named[3]}-${pad(month + 1)}-${pad(named[1] as string)}`
    if (month < 0 || dayIndex(date) === null) return null
    return { date, time: time(named[4] as string, named[5] as string) }
  }
  return null
}

function parseTime(value: string): string | null {
  const text = value.trim()
  const plain = TIME_RE.exec(text)
  if (plain) return time(plain[1] as string, plain[2] as string)
  return parseDateTime(text)?.time ?? null
}

/** A number from a cell; '' is null, anything unreadable is NaN. Accepts a decimal comma. */
function numberCell(value: string | undefined): number | null {
  const text = (value ?? '').trim()
  if (text === '') return null
  const normal = text.includes('.') ? text : text.replace(',', '.')
  return /^-?\d+(\.\d+)?$/.test(normal) ? Number(normal) : Number.NaN
}

const normalName = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()

/** Sessions from one CSV export, grouped by source key, with warnings for rows not imported. */
export function parseWorkoutCsv(
  text: string,
  opts: { app: string; defaultUnit: Unit },
): { sessions: ParsedSession[]; warnings: ImportWarning[] } {
  const firstLine = text.slice(0, text.indexOf('\n') === -1 ? undefined : text.indexOf('\n'))
  const delimiter = firstLine.includes(';') && !firstLine.includes(',') ? ';' : ','
  const [head, ...records] = csvRecords(text, delimiter)
  if (head === undefined) return { sessions: [], warnings: [] }
  const headers = head.cells
  const columns = resolveHeaders(headers)
  if (columns.exercise === undefined || (columns.date ?? columns.startTime) === undefined) {
    return { sessions: [], warnings: [{ row: 1, code: 'missing_columns' }] }
  }
  const warnings: ImportWarning[] = []
  const sessions = new Map<string, ParsedSession>()
  for (const { cells: record, line: row } of records) {
    const cell = (field: CsvField) => {
      const column = columns[field]
      return column === undefined ? '' : (record[column] ?? '').trim()
    }
    const when = parseDateTime(cell('date') || cell('startTime'))
    if (when === null) {
      warnings.push({ row, code: 'missing_date' })
      continue
    }
    const exercise = cell('exercise')
    if (exercise === '') {
      warnings.push({ row, code: 'missing_exercise' })
      continue
    }

    let weight = numberCell(cell('weight'))
    let reps = numberCell(cell('reps'))
    let rir = numberCell(cell('rir'))
    let bad = false
    if (weight !== null && !(weight >= 0)) [weight, bad] = [null, true]
    if (reps !== null && !(Number.isInteger(reps) && reps >= 0)) [reps, bad] = [null, true]
    if (rir !== null && !(Number.isInteger(rir) && rir >= 0)) [rir, bad] = [null, true]
    const empty = (value: number | null) => value === null || value === 0
    if (empty(weight) && empty(reps)) {
      const other = [numberCell(cell('distance')), numberCell(cell('duration'))]
      const measured = other.some((value) => value !== null && value > 0)
      warnings.push({ row, code: measured ? 'unsupported_measure' : 'missing_measure' })
      continue
    }
    if (bad) warnings.push({ row, code: 'bad_value' })

    const unitCell = cell('unit').toLowerCase()
    const unit: Unit = /^kgs?$/.test(unitCell)
      ? 'kg'
      : /^lbs?$/.test(unitCell)
        ? 'lb'
        : (columns.weightUnit ?? opts.defaultUnit)
    const startTime = columns.startTime === undefined ? when.time : parseTime(cell('startTime'))
    const endTime = columns.endTime === undefined ? null : parseTime(cell('endTime'))
    const name = cell('workoutName') || null
    const sourceKey = [opts.app, when.date, startTime ?? '', name ?? ''].map(normalName).join('|')
    let session = sessions.get(sourceKey)
    if (!session) {
      session = { sourceKey, date: when.date, startTime, endTime, name, sets: [] }
      sessions.set(sourceKey, session)
    }
    session.sets.push({
      exercise,
      kind: /warm/i.test(cell('setType')) ? 'warmup' : 'working',
      load: weight === null ? null : { value: weight, unit },
      reps,
      rir,
    })
  }
  return { sessions: [...sessions.values()], warnings }
}
