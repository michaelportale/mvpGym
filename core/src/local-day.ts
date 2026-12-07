// Local calendar days as 'YYYY-MM-DD' strings, computed from a fixed UTC offset.

export type WeekStart = 'monday' | 'sunday'

export const MS_PER_DAY = 86_400_000
const MS_PER_MINUTE = 60_000

const OFFSET_RE = /(?:([zZ])|([+-])(\d{2})(?::?(\d{2}))?)$/
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** The UTC offset in minutes written at the end of an ISO timestamp, or null when it has none. */
export function offsetMinutesOf(iso: string): number | null {
  const match = OFFSET_RE.exec(iso)
  if (!match || !iso.includes('T')) return null
  if (match[1] !== undefined) return 0
  const minutes = Number(match[3]) * 60 + Number(match[4] ?? 0)
  return match[2] === '-' ? -minutes : minutes
}

/** The local calendar day of an instant at a fixed UTC offset. */
export function localDate(isoOrMs: string | number, offsetMinutes: number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) throw new RangeError(`invalid time: ${isoOrMs}`)
  if (!Number.isFinite(offsetMinutes)) throw new RangeError(`invalid offset: ${offsetMinutes}`)
  return new Date(ms + offsetMinutes * MS_PER_MINUTE).toISOString().slice(0, 10)
}

/**
 * The local calendar day a stored timestamp falls on. A stamp with its own offset keeps it (the
 * session's zone travels with it); a `Z` stamp, as agent writes may be, lands on
 * the day it falls on at the device's offset rather than the UTC day. That offset is today's, so
 * a `Z` stamp from the other side of a DST change can still land a day off within an hour of
 * midnight; core has no zone database to do better.
 */
export function localDayOf(stamp: string, deviceOffsetMinutes: number): string {
  const own = /[zZ]$/.test(stamp) ? null : offsetMinutesOf(stamp)
  return localDate(stamp, own ?? deviceOffsetMinutes)
}

/**
 * An instant written as an ISO timestamp at a fixed UTC offset, e.g. `2026-12-05T21:00:00.000+01:00`.
 * The app writes session times this way, never with `Z`, so the session's zone travels with it.
 */
export function isoAtOffset(ms: number, offsetMinutes: number): string {
  if (!Number.isFinite(ms)) throw new RangeError(`invalid time: ${ms}`)
  if (!Number.isFinite(offsetMinutes)) throw new RangeError(`invalid offset: ${offsetMinutes}`)
  const local = new Date(ms + offsetMinutes * MS_PER_MINUTE).toISOString().slice(0, 23)
  const abs = Math.abs(offsetMinutes)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  const mm = String(abs % 60).padStart(2, '0')
  return `${local}${offsetMinutes < 0 ? '-' : '+'}${hh}:${mm}`
}

/** Days since 1970-01-01 for a valid 'YYYY-MM-DD' day, or null. */
export function dayIndex(day: string): number | null {
  const match = DAY_RE.exec(day)
  if (!match) return null
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  if (!Number.isFinite(ms) || dayFromIndex(ms / MS_PER_DAY) !== day) return null
  return ms / MS_PER_DAY
}

export function dayFromIndex(index: number): string {
  if (!Number.isInteger(index)) throw new RangeError(`day index must be an integer, got ${index}`)
  return new Date(index * MS_PER_DAY).toISOString().slice(0, 10)
}
