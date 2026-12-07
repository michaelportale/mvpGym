// Reads training notes kept as markdown (an Obsidian-style vault): one note per session with YAML
// frontmatter and the tables "## Actual warm-ups" and "## Actual working sets", plus a weigh-in
// note with a Date | ... | Weight | Units table. Every other table (plans, prescriptions,
// proposals) is ignored. A cell that does not state a value is never guessed: its row is skipped
// and reported. Pure: the caller reads the files and passes each name and text.

import type { LoadMeans } from '../exercise.ts'
import { dayIndex } from '../local-day.ts'
import type { Unit } from '../units.ts'
import type { Load } from '../workout.ts'
import type { ParsedSession, ParsedSet } from './csv.ts'

export type MarkdownSkipReason =
  /** File level. */
  | 'no_frontmatter'
  | 'not_workout'
  | 'not_complete'
  | 'bad_date'
  | 'no_sets'
  | 'missing_columns'
  /** Row level. */
  | 'missing_exercise'
  | 'unreported_load'
  | 'unreported_reps'
  | 'unclear_reps'
  | 'unclear_load'
  | 'duplicate_session'
  | 'unknown_unit'
  | 'drop_segment'
  | 'unreported_weight'
  | 'bad_weigh_in_date'

/** A file or row not imported (or, for `drop_segment`, the part of a row not imported). */
export interface MarkdownSkip {
  file: string
  /** 1-based line of the row in the file; absent for a whole file. */
  line?: number
  reason: MarkdownSkipReason
  exercise?: string
}

/** A cell left out of an imported row, such as an effort note that states no single RIR. */
export interface MarkdownNote {
  file: string
  line: number
  field: 'rir'
  exercise: string
}

export interface MarkdownSession extends ParsedSession {
  file: string
  /** IANA zone from the frontmatter, or null. */
  timezone: string | null
}

export interface MarkdownWeighIn {
  file: string
  line: number
  day: string
  load: Load
  /** Local 'HH:MM' when the note states a clock time, else null. */
  time: string | null
  timezone: string | null
}

export type MarkdownNoteResult =
  | { kind: 'workout'; session: MarkdownSession; skipped: MarkdownSkip[]; notes: MarkdownNote[] }
  | { kind: 'weigh-ins'; weighIns: MarkdownWeighIn[]; skipped: MarkdownSkip[] }
  | { kind: 'skipped'; skipped: MarkdownSkip[] }

const FRONTMATTER_RE = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/

/** Top-level `key: value` pairs; quotes are stripped, nested YAML is not read. */
function frontmatter(text: string): { fields: Map<string, string>; lines: number } | null {
  const match = FRONTMATTER_RE.exec(text)
  if (!match) return null
  const fields = new Map<string, string>()
  for (const line of (match[1] as string).split(/\r?\n/)) {
    const pair = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
    if (!pair) continue
    let value = (pair[2] as string).trim()
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1)
    fields.set(pair[1] as string, value)
  }
  return { fields, lines: match[0].split('\n').length - 1 }
}

interface Table {
  headers: string[]
  rows: { cells: string[]; line: number }[]
}

/** Splits a table row on pipes that are not escaped (`\|` inside wikilinks stays in the cell). */
function cells(line: string): string[] {
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return body.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'))
}

const isDivider = (line: string) => /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-*:?\s*\|?$/.test(line.trim())

/** The first table under each `## ` heading, keyed by the heading text. */
function sections(text: string): { heading: string; table: Table | null }[] {
  const lines = text.split(/\r?\n/)
  const out: { heading: string; table: Table | null }[] = []
  let current: { heading: string; table: Table | null; done: boolean } | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string
    const heading = /^##\s+(.*)$/.exec(line)
    if (heading && !line.startsWith('###')) {
      current = { heading: (heading[1] as string).trim(), table: null, done: false }
      out.push(current)
      continue
    }
    if (current === null || current.done || !line.trim().startsWith('|')) {
      if (current?.table && !line.trim().startsWith('|')) current.done = true
      continue
    }
    if (current.table === null) {
      if (!isDivider(lines[i + 1] ?? '')) continue
      current.table = { headers: cells(line).map(headerKey), rows: [] }
      i++
      continue
    }
    current.table.rows.push({ cells: cells(line), line: i + 1 })
  }
  return out
}

const headerKey = (header: string) => header.toLowerCase().replace(/\s+/g, ' ').trim()

/** Column indexes of a set table, or null when the exercise, load or reps column is missing. */
function setColumns(headers: readonly string[]) {
  const find = (test: (h: string) => boolean) => {
    const index = headers.findIndex(test)
    return index === -1 ? undefined : index
  }
  const exercise = find((h) => h.startsWith('exercise'))
  const load = find((h) => h === 'load' || h.startsWith('load (') || h === 'weight')
  const reps = find((h) => h === 'actual reps') ?? find((h) => h.includes('reps'))
  if (exercise === undefined || load === undefined || reps === undefined) return null
  return {
    exercise,
    load,
    reps,
    convention: find(
      (h) => h.startsWith('units') || h.includes('convention') || h.includes('per-hand'),
    ),
    effort: find((h) => h.startsWith('effort')),
  }
}

const UNREPORTED_RE = /^(unreported|not reported|n\/a|-|—|–|\?)?\.?$/i
const NUMBER = String.raw`\d+(?:\.\d+)?`
const UNIT_RE = /\b(kgs?|lbs?)\b/i

function unitOf(text: string): Unit | null {
  const match = UNIT_RE.exec(text)
  if (!match) return null
  return (match[1] as string).toLowerCase().startsWith('kg') ? 'kg' : 'lb'
}

/** Per hand / arm / side means each implement or side carries the load; 'total' is the sum. */
function loadMeansOf(text: string): LoadMeans | undefined {
  if (/\bper[- ]?(hand|arm|side|dumbbell|leg)\b|\beach\b/i.test(text)) return 'each'
  if (/\btotal\b/i.test(text)) return 'total'
  return undefined
}

const RIR_RANGE_RE = /\d\s*(?:[-–—]|to)\s*\d+\s*RIR\b|\bRIR\s*(?:of\s*)?\d+\s*(?:[-–—]|to)\s*\d/i
const RIR_RE = /\b(\d+)\s*RIR\b|\bRIR\s*(?:of\s*)?(\d+)\b/gi

/** A single RIR stated as a number ("1 RIR", "RIR 2"); a range, two values or prose are not. */
export function statedRir(text: string): number | null {
  if (RIR_RANGE_RE.test(text)) return null
  const values = new Set([...text.matchAll(RIR_RE)].map((m) => Number(m[1] ?? m[2])))
  return values.size === 1 ? ([...values][0] as number) : null
}

type RowResult =
  | { set: ParsedSet; dropped: boolean; rirNote: boolean }
  | { skip: MarkdownSkipReason; exercise?: string }

function readSetRow(
  cellsOf: string[],
  columns: NonNullable<ReturnType<typeof setColumns>>,
  kind: ParsedSet['kind'],
  defaultUnit: Unit | null,
): RowResult {
  const exercise = (cellsOf[columns.exercise] ?? '').trim()
  if (exercise === '') return { skip: 'missing_exercise' }
  const loadText = (cellsOf[columns.load] ?? '').trim()
  const repsText = (cellsOf[columns.reps] ?? '').trim()
  const convention =
    columns.convention === undefined ? '' : (cellsOf[columns.convention] ?? '').trim()

  // A linked drop set reads "57.5 → 50 lb" with reps "7 + 3": the lead segment is a set.
  const loadParts = loadText.split(/\s*(?:→|->)\s*/)
  const repParts = repsText.split(/\s*\+\s*/)
  const dropped = loadParts.length > 1 || repParts.length > 1
  if (dropped && loadParts.length !== repParts.length) return { skip: 'unreported_reps', exercise }
  const leadLoad = loadParts[0] as string
  const leadReps = repParts[0] as string

  if (UNREPORTED_RE.test(repsText)) return { skip: 'unreported_reps', exercise }
  if (!new RegExp(`^${NUMBER}$`).test(leadReps) || !Number.isInteger(Number(leadReps))) {
    return { skip: /\d/.test(leadReps) ? 'unclear_reps' : 'unreported_reps', exercise }
  }

  let load: Load | null
  if (/^(bw|body ?weight)$/i.test(leadLoad)) load = null
  else {
    const number = new RegExp(`^(${NUMBER})\\s*(kgs?|lbs?)?$`, 'i').exec(leadLoad)
    if (!number) return { skip: /\d/.test(leadLoad) ? 'unclear_load' : 'unreported_load', exercise }
    const unit =
      unitOf(number[2] ?? '') ?? unitOf(loadText) ?? unitOf(convention) ?? defaultUnit ?? null
    if (unit === null) return { skip: 'unknown_unit', exercise }
    load = { value: Number(number[1]), unit }
  }

  const effort = columns.effort === undefined ? '' : (cellsOf[columns.effort] ?? '').trim()
  const rir = statedRir(effort)
  const loadMeans = loadMeansOf(convention)
  return {
    set: {
      exercise,
      kind,
      load,
      reps: Number(leadReps),
      rir,
      ...(loadMeans === undefined ? {} : { loadMeans }),
    },
    dropped,
    rirNote: rir === null && /\bRIR\b/i.test(effort),
  }
}

/** "Fitness - 2026-11-02 - Push A.md" → "Push A". */
function nameFromFile(file: string): string | null {
  const base = file.replace(/^.*[\\/]/, '').replace(/\.md$/i, '')
  const match = /\d{4}-\d{2}-\d{2}\s*[-–—]\s*(.+)$/.exec(base)
  return match ? (match[1] as string).trim() : null
}

const ZONE_RE = /\b[A-Z][A-Za-z_]+(?:\/[A-Za-z_+-]+){1,2}\b|\bUTC\b/g

/** The first IANA time zone named in `text` that this runtime knows, or null. */
function zoneIn(text: string): string | null {
  for (const [candidate] of text.matchAll(ZONE_RE)) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: candidate })
      return candidate
    } catch {}
  }
  return null
}

/** Parses one note. `file` names it in reports and supplies the session name. */
export function parseMarkdownNote(file: string, text: string): MarkdownNoteResult {
  const front = frontmatter(text)
  if (front === null) return { kind: 'skipped', skipped: [{ file, reason: 'no_frontmatter' }] }
  const type = front.fields.get('type') ?? ''
  if (type === 'measurements') return parseWeighIns(file, text, front.fields)
  if (type !== 'workout') return { kind: 'skipped', skipped: [{ file, reason: 'not_workout' }] }
  if (front.fields.get('status') !== 'complete') {
    return { kind: 'skipped', skipped: [{ file, reason: 'not_complete' }] }
  }
  const date = front.fields.get('date') ?? ''
  if (dayIndex(date) === null) return { kind: 'skipped', skipped: [{ file, reason: 'bad_date' }] }
  const loadUnit = front.fields.get('load_unit') ?? ''
  const defaultUnit = /^kgs?$/i.test(loadUnit) ? 'kg' : /^lbs?$/i.test(loadUnit) ? 'lb' : null

  const skipped: MarkdownSkip[] = []
  const notes: MarkdownNote[] = []
  const tables: Record<ParsedSet['kind'], ParsedSet[]> = { warmup: [], working: [] }
  for (const { heading, table } of sections(text)) {
    const kind = /^actual warm-?ups?\b/i.test(heading)
      ? 'warmup'
      : /^actual working sets?\b/i.test(heading)
        ? 'working'
        : null
    if (kind === null || table === null) continue
    const columns = setColumns(table.headers)
    if (columns === null) {
      skipped.push({ file, reason: 'missing_columns' })
      continue
    }
    for (const row of table.rows) {
      const result = readSetRow(row.cells, columns, kind, defaultUnit)
      if ('skip' in result) {
        skipped.push({
          file,
          line: row.line,
          reason: result.skip,
          ...(result.exercise === undefined ? {} : { exercise: result.exercise }),
        })
        continue
      }
      tables[kind].push(result.set)
      if (result.dropped) {
        skipped.push({
          file,
          line: row.line,
          reason: 'drop_segment',
          exercise: result.set.exercise,
        })
      }
      if (result.rirNote)
        notes.push({ file, line: row.line, field: 'rir', exercise: result.set.exercise })
    }
  }
  const sets = orderSets(tables.warmup, tables.working)
  if (sets.length === 0) {
    return { kind: 'skipped', skipped: [...skipped, { file, reason: 'no_sets' }] }
  }
  const timezone = front.fields.get('timezone')
  const sourceKey =
    front.fields.get('source_session_key') ||
    ['markdown', date, front.fields.get('session') ?? ''].join('|')
  return {
    kind: 'workout',
    session: {
      file,
      sourceKey,
      date,
      startTime: null,
      endTime: null,
      name: nameFromFile(file) ?? (front.fields.get('title') || null),
      timezone: zoneIn(timezone ?? ''),
      sets,
    },
    skipped,
    notes,
  }
}

const exerciseKey = (name: string) => name.trim().toLowerCase()

/**
 * Warm-ups go right before the first working set of the same exercise name; warm-ups for a name
 * with no working sets go first. Each table keeps its own order.
 */
function orderSets(warmups: ParsedSet[], working: ParsedSet[]): ParsedSet[] {
  const workingNames = new Set(working.map((s) => exerciseKey(s.exercise)))
  const out = warmups.filter((s) => !workingNames.has(exerciseKey(s.exercise)))
  const placed = new Set<string>()
  for (const set of working) {
    const key = exerciseKey(set.exercise)
    if (!placed.has(key)) {
      placed.add(key)
      out.push(...warmups.filter((w) => exerciseKey(w.exercise) === key))
    }
    out.push(set)
  }
  return out
}

/** The first table with Date and Weight columns in a `type: measurements` note. */
function parseWeighIns(
  file: string,
  text: string,
  fields: Map<string, string>,
): MarkdownNoteResult {
  const table = sectionsWithPreamble(text).find(
    (t) => t.headers[0] === 'date' && t.headers.includes('weight'),
  )
  if (!table) return { kind: 'skipped', skipped: [{ file, reason: 'missing_columns' }] }
  const at = (name: (h: string) => boolean) => table.headers.findIndex(name)
  const weightAt = at((h) => h === 'weight')
  const unitAt = at((h) => h === 'units' || h === 'unit')
  const timeAt = at((h) => h.includes('time'))
  const fallbackZone = fields.get('timezone') ?? ''
  const weighIns: MarkdownWeighIn[] = []
  const skipped: MarkdownSkip[] = []
  for (const row of table.rows) {
    const day = (row.cells[0] ?? '').trim()
    if (dayIndex(day) === null) {
      skipped.push({ file, line: row.line, reason: 'bad_weigh_in_date' })
      continue
    }
    const weightText = (row.cells[weightAt] ?? '').trim()
    const number = new RegExp(`^(${NUMBER})\\s*(kgs?|lbs?)?$`, 'i').exec(weightText)
    if (!number || Number(number[1]) <= 0) {
      skipped.push({ file, line: row.line, reason: 'unreported_weight' })
      continue
    }
    const unit = unitOf(number[2] ?? '') ?? (unitAt === -1 ? null : unitOf(row.cells[unitAt] ?? ''))
    if (unit === null) {
      skipped.push({ file, line: row.line, reason: 'unknown_unit' })
      continue
    }
    const timeText = timeAt === -1 ? '' : (row.cells[timeAt] ?? '')
    const clock = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(timeText)
    const zone = zoneIn(timeText) ?? zoneIn(fallbackZone)
    weighIns.push({
      file,
      line: row.line,
      day,
      load: { value: Number(number[1]), unit },
      time: clock ? `${(clock[1] as string).padStart(2, '0')}:${clock[2]}` : null,
      timezone: zone,
    })
  }
  return { kind: 'weigh-ins', weighIns, skipped }
}

/** Every table in the text, headed or not. */
function sectionsWithPreamble(text: string): Table[] {
  return sections(`## \n${text}`)
    .map((s) => s.table)
    .filter((t): t is Table => t !== null)
    .map((t) => ({ ...t, rows: t.rows.map((r) => ({ ...r, line: r.line - 1 })) }))
}

export interface MarkdownImport {
  sessions: MarkdownSession[]
  weighIns: MarkdownWeighIn[]
  skipped: MarkdownSkip[]
  notes: MarkdownNote[]
}

/**
 * Parses many notes in the given order. A session whose source key was already seen is skipped as
 * `duplicate_session`; a second weigh-in for a day already read is skipped the same way.
 */
export function parseMarkdownNotes(
  files: readonly { file: string; text: string }[],
): MarkdownImport {
  const out: MarkdownImport = { sessions: [], weighIns: [], skipped: [], notes: [] }
  const keys = new Set<string>()
  const days = new Set<string>()
  for (const { file, text } of files) {
    const result = parseMarkdownNote(file, text)
    out.skipped.push(...result.skipped)
    if (result.kind === 'workout') {
      out.notes.push(...result.notes)
      if (keys.has(result.session.sourceKey)) {
        out.skipped.push({ file, reason: 'duplicate_session' })
        continue
      }
      keys.add(result.session.sourceKey)
      out.sessions.push(result.session)
    } else if (result.kind === 'weigh-ins') {
      for (const weighIn of result.weighIns) {
        if (days.has(weighIn.day)) {
          out.skipped.push({ file, line: weighIn.line, reason: 'duplicate_session' })
          continue
        }
        days.add(weighIn.day)
        out.weighIns.push(weighIn)
      }
    }
  }
  return out
}
