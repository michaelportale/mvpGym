// A tiny FIT encoder for tests: it builds synthetic activity files from the published protocol
// (developer.garmin.com/fit/protocol), so no real athlete's file is ever a fixture. Not exported
// from the barrel.
import { fitCrc } from './fit.ts'

export interface FixtureField {
  num: number
  /** 1, 2 or 4 bytes, unsigned. */
  size: 1 | 2 | 4
  value: number
}

export type FixtureRecord =
  | { kind: 'message'; global: number; fields: FixtureField[]; local?: number }
  /** A data record with a compressed-timestamp header, reusing local type `local`. */
  | { kind: 'compressed'; local: number; fields: FixtureField[] }
  /** A message whose definition carries developer fields (extra bytes after the data). */
  | {
      kind: 'developer'
      global: number
      fields: FixtureField[]
      devBytes: number
      local?: number
    }

export interface FixtureOptions {
  bigEndian?: boolean
  /** 12 or 14 (with a header CRC). */
  headerSize?: 12 | 14
}

const BASE_TYPE = { 1: 0x02, 2: 0x84, 4: 0x86 } as const

function putUint(out: number[], value: number, size: number, bigEndian: boolean) {
  const bytes: number[] = []
  for (let i = 0; i < size; i += 1) bytes.push(Math.floor(value / 2 ** (8 * i)) % 256)
  out.push(...(bigEndian ? bytes.reverse() : bytes))
}

/** Seconds since the FIT epoch (1989-12-31T00:00:00Z) for an ISO time. */
export const fitTime = (iso: string): number => Date.parse(iso) / 1000 - 631065600

export function encodeFit(records: FixtureRecord[], options: FixtureOptions = {}): Uint8Array {
  const big = options.bigEndian ?? false
  const headerSize = options.headerSize ?? 14
  const data: number[] = []
  for (const record of records) {
    if (record.kind === 'compressed') {
      data.push(0x80 | (record.local << 5) | 5)
      for (const field of record.fields) putUint(data, field.value, field.size, big)
      continue
    }
    const local = record.local ?? 0
    const developer = record.kind === 'developer'
    data.push(0x40 | (developer ? 0x20 : 0) | local, 0, big ? 1 : 0)
    putUint(data, record.global, 2, big)
    data.push(record.fields.length)
    for (const field of record.fields) data.push(field.num, field.size, BASE_TYPE[field.size])
    if (developer) data.push(1, 0, record.devBytes, 0)
    data.push(local)
    for (const field of record.fields) putUint(data, field.value, field.size, big)
    if (developer) for (let i = 0; i < record.devBytes; i += 1) data.push(0xab)
  }
  const header: number[] = [headerSize, 0x20, 0, 0]
  putUint(header, data.length, 4, false)
  header.push(0x2e, 0x46, 0x49, 0x54)
  if (headerSize === 14) putUint(header, fitCrc(Uint8Array.from(header)), 2, false)
  const body = [...header, ...data]
  putUint(body, fitCrc(Uint8Array.from(body)), 2, false)
  return Uint8Array.from(body)
}

const SESSION = 18
const LAP = 19

export interface RunLap {
  start: string
  distanceM: number
  timerS: number
  avgHr?: number
  maxHr?: number
}

/** A synthetic run: one session and its laps, in the fields the parser reads. */
export function runFixture(
  run: {
    start: string
    sport?: number
    distanceM: number
    timerS: number
    elapsedS: number
    avgHr?: number
    maxHr?: number
    ascentM?: number
    laps: RunLap[]
  },
  options: FixtureOptions = {},
): Uint8Array {
  const hr = (value: number | undefined) => value ?? 0xff
  const lap = (l: RunLap): FixtureRecord => ({
    kind: 'message',
    global: LAP,
    local: 1,
    fields: [
      { num: 254, size: 2, value: 0 },
      { num: 253, size: 4, value: fitTime(l.start) + l.timerS },
      { num: 2, size: 4, value: fitTime(l.start) },
      { num: 7, size: 4, value: l.timerS * 1000 },
      { num: 8, size: 4, value: l.timerS * 1000 },
      { num: 9, size: 4, value: Math.round(l.distanceM * 100) },
      { num: 15, size: 1, value: hr(l.avgHr) },
      { num: 16, size: 1, value: hr(l.maxHr) },
    ],
  })
  return encodeFit(
    [
      // file_id, which the parser has no use for.
      { kind: 'message', global: 0, fields: [{ num: 0, size: 1, value: 4 }] },
      ...run.laps.map(lap),
      {
        kind: 'message',
        global: SESSION,
        local: 2,
        fields: [
          { num: 253, size: 4, value: fitTime(run.start) + run.elapsedS },
          { num: 2, size: 4, value: fitTime(run.start) },
          { num: 5, size: 1, value: run.sport ?? 1 },
          { num: 7, size: 4, value: run.elapsedS * 1000 },
          { num: 8, size: 4, value: run.timerS * 1000 },
          { num: 9, size: 4, value: Math.round(run.distanceM * 100) },
          { num: 16, size: 1, value: hr(run.avgHr) },
          { num: 17, size: 1, value: hr(run.maxHr) },
          { num: 22, size: 2, value: run.ascentM ?? 0xffff },
        ],
      },
    ],
    options,
  )
}
