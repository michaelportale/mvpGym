// Body mass in from Apple Health (B2): a pure plan over one anchored read, the readings cache and
// the replica's weigh-ins. Only other apps' and devices' readings count; a manual entry always
// wins its day; the day's value is its latest reading (ties: larger sample id).
import {
  convert,
  type Load,
  localDate,
  MAX_WEIGH_IN_LB,
  roundToIncrement,
  type Unit,
  WEIGH_IN_INCREMENT,
} from '@gym-next/core'
import type { BodyMassPage, BodyMassSample } from '../../native/health.ts'
import type { HealthReading } from './health-store.ts'

const MAX_KG = convert(MAX_WEIGH_IN_LB, 'lb', 'kg')
const OWN_WEIGHT_PREFIX = 'mvpgym-bw-'

export interface DayEntry {
  day: string
  source: 'manual' | 'health'
  healthSampleId: string | null
  measuredAt: string
}

export type ImportAction =
  | { kind: 'set'; day: string; sampleId: string; load: Load; measuredAt: string }
  | { kind: 'remove'; day: string; sampleId: string }

export interface ImportPlan {
  /** A full read saw nothing over a non-empty cache: Health cannot be seen, change nothing. */
  blind: boolean
  /** Readings to insert, or to update the imported flag of. */
  put: HealthReading[]
  drop: string[]
  actions: ImportAction[]
}

/** A sample from another app or device with a usable id, start and quantity in (0, 1000 lb]. */
function external(sample: BodyMassSample, ownBundle: string): boolean {
  if (sample.sourceBundle === ownBundle) return false
  if (sample.syncId?.startsWith(OWN_WEIGHT_PREFIX)) return false
  if (
    sample.id === '' ||
    sample.startedAt === null ||
    !Number.isFinite(Date.parse(sample.startedAt))
  )
    return false
  return sample.kg !== null && Number.isFinite(sample.kg) && sample.kg > 0 && sample.kg <= MAX_KG
}

const later = (a: HealthReading, b: HealthReading) => {
  const diff = Date.parse(a.startedAt) - Date.parse(b.startedAt)
  return diff !== 0 ? diff > 0 : a.sampleId > b.sampleId
}

export function planImport(input: {
  cache: readonly HealthReading[]
  page: BodyMassPage
  /** True when the read had no anchor (first read, or a malformed anchor was cleared). */
  fullRead: boolean
  entries: readonly DayEntry[]
  unit: Unit
  ownBundle: string
  /** The time zone resolved for this pass; a new reading keeps the day it gets here. */
  offsetMinutes: number
  /** The phone's local day: a reading dated after it (a scale with a bad clock) is skipped. */
  today: string
}): ImportPlan {
  const fresh = input.page.samples.filter(
    (s) =>
      external(s, input.ownBundle) &&
      localDate(s.startedAt as string, input.offsetMinutes) <= input.today,
  )
  if (input.fullRead && fresh.length === 0 && input.cache.length > 0)
    return { blind: true, put: [], drop: [], actions: [] }

  const cache = new Map(input.cache.map((r) => [r.sampleId, r]))
  const put = new Map<string, HealthReading>()
  const drop: string[] = []
  const deletedOnDay = new Map<string, Set<string>>()
  for (const id of input.page.deleted) {
    const reading = cache.get(id)
    if (reading === undefined) continue
    cache.delete(id)
    drop.push(id)
    const ids = deletedOnDay.get(reading.day) ?? new Set<string>()
    ids.add(id)
    deletedOnDay.set(reading.day, ids)
  }
  for (const s of fresh) {
    if (cache.has(s.id) || s.startedAt === null || s.kg === null) continue
    const reading: HealthReading = {
      sampleId: s.id,
      day: localDate(s.startedAt, input.offsetMinutes),
      kg: s.kg,
      startedAt: s.startedAt,
      imported: false,
    }
    cache.set(s.id, reading)
    put.set(s.id, reading)
  }

  const byDay = new Map<string, HealthReading[]>()
  for (const r of cache.values()) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r])
  const entries = new Map(input.entries.map((e) => [e.day, e]))
  const flag = (r: HealthReading, imported: boolean) => {
    if (r.imported !== imported) put.set(r.sampleId, { ...r, imported })
  }

  const actions: ImportAction[] = []
  for (const [day, readings] of byDay) {
    const winner = readings.reduce((best, r) => (later(r, best) ? r : best))
    const entry = entries.get(day)
    if (entry?.source === 'manual') {
      // The manual entry holds the day; if it is removed, the reading comes back.
      for (const r of readings) flag(r, false)
      continue
    }
    if (entry?.source === 'health') {
      if (entry.healthSampleId === winner.sampleId) {
        flag(winner, true)
        continue
      }
      // An entry from a reading this phone never saw (another device's import) keeps its day
      // while it is the later one; one whose reading was deleted falls back to the cache.
      const unseen =
        entry.healthSampleId === null ||
        (!cache.has(entry.healthSampleId) && !drop.includes(entry.healthSampleId))
      if (unseen && Date.parse(entry.measuredAt) > Date.parse(winner.startedAt)) continue
    }
    // Imported once and then removed elsewhere: not re-imported (a newer reading still is).
    if (entry === undefined && winner.imported) continue
    actions.push({
      kind: 'set',
      day,
      sampleId: winner.sampleId,
      load: {
        value: roundToIncrement(convert(winner.kg, 'kg', input.unit), WEIGH_IN_INCREMENT),
        unit: input.unit,
      },
      measuredAt: winner.startedAt,
    })
    flag(winner, true)
  }
  for (const [day, ids] of deletedOnDay) {
    if (byDay.has(day)) continue
    const entry = entries.get(day)
    if (
      entry?.source === 'health' &&
      entry.healthSampleId !== null &&
      ids.has(entry.healthSampleId)
    )
      actions.push({ kind: 'remove', day, sampleId: entry.healthSampleId })
  }
  return { blind: false, put: [...put.values()], drop, actions }
}
