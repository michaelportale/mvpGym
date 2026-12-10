// FIT activity files, summary only (step 10a; Part A 6: pace and splits are optional [F 09#5]).
// A small own decoder of the published protocol (developer.garmin.com/fit/protocol) instead of a
// library: the file header and CRC, definition and data records (normal and compressed-timestamp
// headers, either byte order, developer fields stepped over by size), and two messages: `session`
// and `lap`. Everything else in the file is skipped by its declared size. Pure: bytes in, a
// summary out. Nothing here stores or sends anything.
//
// Field numbers and scales were checked against Garmin's own profile (garmin/fit-javascript-sdk,
// src/profile.js, 2026-12-09). The decoder is exercised against synthetic files only: a real
// watch's file is the first check when this is switched on. A chained file (several FIT files end
// to end) is read as its first file only.

export type FitSport = 'running' | 'cycling' | 'swimming' | 'walking' | 'hiking' | 'other'

export interface FitLap {
  /** ISO time, UTC. Null when the watch did not record it. */
  startTime: string | null
  distanceM: number | null
  /** Moving (timer) time in seconds. */
  timerS: number | null
  avgHr: number | null
  maxHr: number | null
}

export interface FitSummary {
  sport: FitSport
  startTime: string | null
  distanceM: number | null
  timerS: number | null
  elapsedS: number | null
  avgHr: number | null
  maxHr: number | null
  ascentM: number | null
  /**
   * The first session's laps. In a multisport file they are the laps the session points at; when
   * it does not say which are its own, none are given.
   */
  laps: FitLap[]
  /** More than one means a multisport file: the summary is its first session only. */
  sessions: number
}

export type FitRejection = 'not-fit' | 'truncated' | 'bad-crc' | 'malformed' | 'no-session'

export type FitResult = { ok: true; summary: FitSummary } | { ok: false; reason: FitRejection }

const CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401,
  0x5000, 0x9c01, 0x8801, 0x4400,
] as const

/** The protocol's CRC-16, a nibble at a time, over `bytes[0, end)`. */
export function fitCrc(bytes: Uint8Array, end: number = bytes.length): number {
  let crc = 0
  for (let i = 0; i < end; i += 1) {
    const byte = bytes[i] ?? 0
    let tmp = CRC_TABLE[crc & 0xf] ?? 0
    crc = (crc >> 4) & 0x0fff
    crc = crc ^ tmp ^ (CRC_TABLE[byte & 0xf] ?? 0)
    tmp = CRC_TABLE[crc & 0xf] ?? 0
    crc = (crc >> 4) & 0x0fff
    crc = crc ^ tmp ^ (CRC_TABLE[(byte >> 4) & 0xf] ?? 0)
  }
  return crc
}

/** Seconds between the Unix epoch and the FIT epoch (1989-12-31T00:00:00Z). */
const FIT_EPOCH_S = 631065600
const SESSION = 18
const LAP = 19
const SPORTS: Readonly<Record<number, FitSport>> = {
  1: 'running',
  2: 'cycling',
  5: 'swimming',
  11: 'walking',
  17: 'hiking',
}

interface FieldDef {
  num: number
  size: number
}
interface Definition {
  global: number
  littleEndian: boolean
  fields: FieldDef[]
  /** Bytes of data per record, developer fields included. */
  size: number
}

const isoTime = (seconds: number | null): string | null =>
  seconds === null ? null : new Date((seconds + FIT_EPOCH_S) * 1000).toISOString()
const scaled = (raw: number | null, scale: number): number | null =>
  raw === null ? null : raw / scale

export function parseFit(bytes: Uint8Array): FitResult {
  const headerSize = bytes[0] ?? 0
  if (bytes.length < 12 || headerSize < 12 || headerSize > bytes.length) return reject('not-fit')
  // ".FIT" at bytes 8 to 11.
  if (bytes[8] !== 0x2e || bytes[9] !== 0x46 || bytes[10] !== 0x49 || bytes[11] !== 0x54)
    return reject('not-fit')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const dataEnd = headerSize + view.getUint32(4, true)
  if (dataEnd + 2 > bytes.length) return reject('truncated')
  if (fitCrc(bytes, dataEnd) !== view.getUint16(dataEnd, true)) return reject('bad-crc')

  const definitions = new Map<number, Definition>()
  const sessions: Map<number, number>[] = []
  const laps: Map<number, number>[] = []
  let at = headerSize
  while (at < dataEnd) {
    const header = bytes[at] ?? 0
    at += 1
    const compressed = (header & 0x80) !== 0
    if (!compressed && (header & 0x40) !== 0) {
      // Definition: reserved, byte order, global number, then the fields.
      if (at + 5 > dataEnd) return reject('malformed')
      const littleEndian = bytes[at + 1] === 0
      const global = view.getUint16(at + 2, littleEndian)
      const count = bytes[at + 4] ?? 0
      at += 5
      if (at + count * 3 > dataEnd) return reject('malformed')
      const fields: FieldDef[] = []
      let size = 0
      for (let i = 0; i < count; i += 1) {
        const field = { num: bytes[at] ?? 0, size: bytes[at + 1] ?? 0 }
        fields.push(field)
        size += field.size
        at += 3
      }
      if ((header & 0x20) !== 0) {
        // Developer fields: never read, but their bytes are part of every record.
        if (at + 1 > dataEnd) return reject('malformed')
        const developer = bytes[at] ?? 0
        at += 1
        if (at + developer * 3 > dataEnd) return reject('malformed')
        for (let i = 0; i < developer; i += 1) {
          size += bytes[at + 1] ?? 0
          at += 3
        }
      }
      definitions.set(header & 0x0f, { global, littleEndian, fields, size })
      continue
    }
    const definition = definitions.get(compressed ? (header >> 5) & 0x03 : header & 0x0f)
    if (definition === undefined || at + definition.size > dataEnd) return reject('malformed')
    if (definition.global === SESSION || definition.global === LAP) {
      const values = new Map<number, number>()
      let offset = at
      for (const field of definition.fields) {
        const value = readUint(view, offset, field.size, definition.littleEndian)
        if (value !== null) values.set(field.num, value)
        offset += field.size
      }
      ;(definition.global === SESSION ? sessions : laps).push(values)
    }
    at += definition.size
  }

  const session = sessions[0]
  if (session === undefined) return reject('no-session')
  const get = (values: Map<number, number>, num: number) => values.get(num) ?? null
  // first_lap_index (25) and num_laps (26) say which laps are this session's.
  const firstLap = get(session, 25)
  const lapCount = get(session, 26)
  const own =
    firstLap !== null && lapCount !== null
      ? laps.slice(firstLap, firstLap + lapCount)
      : sessions.length > 1
        ? []
        : laps
  return {
    ok: true,
    summary: {
      sport: SPORTS[get(session, 5) ?? -1] ?? 'other',
      startTime: isoTime(get(session, 2)),
      distanceM: scaled(get(session, 9), 100),
      timerS: scaled(get(session, 8), 1000),
      elapsedS: scaled(get(session, 7), 1000),
      avgHr: get(session, 16),
      maxHr: get(session, 17),
      ascentM: get(session, 22),
      laps: own.map((lap) => ({
        startTime: isoTime(get(lap, 2)),
        distanceM: scaled(get(lap, 9), 100),
        timerS: scaled(get(lap, 8), 1000),
        avgHr: get(lap, 15),
        maxHr: get(lap, 16),
      })),
      sessions: sessions.length,
    },
  }
}

const reject = (reason: FitRejection): FitResult => ({ ok: false, reason })

/** An unsigned field of 1, 2 or 4 bytes; null for any other size or the type's "invalid" value. */
function readUint(view: DataView, at: number, size: number, littleEndian: boolean): number | null {
  if (size === 1) {
    const value = view.getUint8(at)
    return value === 0xff ? null : value
  }
  if (size === 2) {
    const value = view.getUint16(at, littleEndian)
    return value === 0xffff ? null : value
  }
  if (size === 4) {
    const value = view.getUint32(at, littleEndian)
    return value === 0xffffffff ? null : value
  }
  return null
}

export interface FitSplit {
  /** 1-based. */
  lap: number
  distanceM: number | null
  timerS: number | null
  /** Null when the lap has no distance or no time: a pace is never made up. */
  paceSecondsPerKm: number | null
  avgHr: number | null
}

/** Seconds per kilometre, rounded; null without a positive distance and time. */
export function paceSecondsPerKm(distanceM: number | null, timerS: number | null): number | null {
  if (distanceM === null || timerS === null || distanceM <= 0 || timerS <= 0) return null
  return Math.round(timerS / (distanceM / 1000))
}

/** The laps as splits. A lap is whatever the watch cut: 1 km, 1 mile or a button press. */
export function lapSplits(summary: FitSummary): FitSplit[] {
  return summary.laps.map((lap, i) => ({
    lap: i + 1,
    distanceM: lap.distanceM,
    timerS: lap.timerS,
    paceSecondsPerKm: paceSecondsPerKm(lap.distanceM, lap.timerS),
    avgHr: lap.avgHr,
  }))
}
