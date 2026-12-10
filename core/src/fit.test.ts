import { describe, expect, it } from 'vitest'
import { fitCrc, lapSplits, parseFit } from './fit.ts'
import { encodeFit, fitTime, runFixture } from './fit-fixture.ts'

// A synthetic 5 km run: five 1 km laps, the last one faster.
const RUN = {
  start: '2026-11-14T07:30:00.000Z',
  distanceM: 5000,
  timerS: 1550,
  elapsedS: 1600,
  avgHr: 148,
  maxHr: 171,
  ascentM: 42,
  laps: [0, 1, 2, 3, 4].map((i) => ({
    start: new Date(Date.parse('2026-11-14T07:30:00.000Z') + i * 320_000).toISOString(),
    distanceM: 1000,
    timerS: i === 4 ? 270 : 320,
    avgHr: 140 + i * 4,
    maxHr: 150 + i * 5,
  })),
}

const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0))

const summaryOf = (bytes: Uint8Array) => {
  const result = parseFit(bytes)
  if (!result.ok) throw new Error(`did not parse: ${result.reason}`)
  return result.summary
}

describe('FIT summary parser (step 10a)', () => {
  it('reads the session: sport, start, distance, times, heart rate and ascent', () => {
    const summary = summaryOf(runFixture(RUN))
    expect(summary).toMatchObject({
      sport: 'running',
      startTime: '2026-11-14T07:30:00.000Z',
      distanceM: 5000,
      timerS: 1550,
      elapsedS: 1600,
      avgHr: 148,
      maxHr: 171,
      ascentM: 42,
      sessions: 1,
    })
  })

  it('reads the laps in order, and their pace', () => {
    const summary = summaryOf(runFixture(RUN))
    expect(summary.laps).toHaveLength(5)
    expect(summary.laps[0]).toEqual({
      startTime: '2026-11-14T07:30:00.000Z',
      distanceM: 1000,
      timerS: 320,
      avgHr: 140,
      maxHr: 150,
    })
    expect(lapSplits(summary).map((split) => split.paceSecondsPerKm)).toEqual([
      320, 320, 320, 320, 270,
    ])
    expect(lapSplits(summary)[4]).toEqual({
      lap: 5,
      distanceM: 1000,
      timerS: 270,
      paceSecondsPerKm: 270,
      avgHr: 156,
    })
  })

  it('reads a big-endian file and a 12-byte header the same way', () => {
    const little = summaryOf(runFixture(RUN))
    expect(summaryOf(runFixture(RUN, { bigEndian: true }))).toEqual(little)
    expect(summaryOf(runFixture(RUN, { headerSize: 12 }))).toEqual(little)
  })

  it('leaves out what the watch did not record, and gives no pace for a lap with no distance', () => {
    const summary = summaryOf(
      runFixture({
        ...RUN,
        avgHr: undefined,
        maxHr: undefined,
        ascentM: undefined,
        laps: [{ start: RUN.start, distanceM: 0, timerS: 60 }],
      }),
    )
    expect(summary).toMatchObject({ avgHr: null, maxHr: null, ascentM: null })
    expect(summary.laps[0]).toMatchObject({ avgHr: null, maxHr: null })
    expect(lapSplits(summary)[0]?.paceSecondsPerKm).toBeNull()
  })

  it('names the sport, and calls an unknown one "other"', () => {
    const sport = (n: number) => summaryOf(runFixture({ ...RUN, sport: n })).sport
    expect([1, 2, 5, 11, 17, 99].map(sport)).toEqual([
      'running',
      'cycling',
      'swimming',
      'walking',
      'hiking',
      'other',
    ])
  })

  it('steps over records it does not read: other messages, compressed headers, developer fields', () => {
    const session = {
      kind: 'message' as const,
      global: 18,
      local: 3,
      fields: [
        { num: 2, size: 4 as const, value: fitTime(RUN.start) },
        { num: 5, size: 1 as const, value: 1 },
        { num: 8, size: 4 as const, value: 600_000 },
        { num: 9, size: 4 as const, value: 200_000 },
      ],
    }
    const bytes = encodeFit([
      // A `record` message (20), then two more of it with compressed-timestamp headers.
      { kind: 'message', global: 20, local: 0, fields: [{ num: 3, size: 1, value: 150 }] },
      { kind: 'compressed', local: 0, fields: [{ num: 3, size: 1, value: 151 }] },
      { kind: 'compressed', local: 0, fields: [{ num: 3, size: 1, value: 152 }] },
      // A lap whose definition has developer fields after the data.
      {
        kind: 'developer',
        global: 19,
        local: 1,
        devBytes: 6,
        fields: [
          { num: 8, size: 4, value: 600_000 },
          { num: 9, size: 4, value: 200_000 },
        ],
      },
      session,
    ])
    const summary = summaryOf(bytes)
    expect(summary).toMatchObject({ distanceM: 2000, timerS: 600, sessions: 1 })
    expect(summary.laps).toEqual([
      { startTime: null, distanceM: 2000, timerS: 600, avgHr: null, maxHr: null },
    ])
  })

  it('reports a multisport file by its session count and reads the first session', () => {
    const one = (sport: number, local: number) => ({
      kind: 'message' as const,
      global: 18,
      local,
      fields: [
        { num: 5, size: 1 as const, value: sport },
        { num: 9, size: 4 as const, value: 150_000 },
      ],
    })
    const summary = summaryOf(encodeFit([one(5, 0), one(2, 0), one(1, 0)]))
    expect(summary).toMatchObject({ sport: 'swimming', distanceM: 1500, sessions: 3 })
  })

  it("gives a multisport file only the first session's laps, or none when it cannot tell", () => {
    const lap = (distanceM: number) => ({
      kind: 'message' as const,
      global: 19,
      local: 1,
      fields: [{ num: 9, size: 4 as const, value: distanceM * 100 }],
    })
    const session = (sport: number, lapFields: { num: number; size: 2; value: number }[]) => ({
      kind: 'message' as const,
      global: 18,
      local: 2,
      fields: [{ num: 5, size: 1 as const, value: sport }, ...lapFields],
    })
    const index = (first: number, count: number) => [
      { num: 25, size: 2 as const, value: first },
      { num: 26, size: 2 as const, value: count },
    ]
    // A swim of two laps, then a ride of one: the swim must not be given the ride's lap.
    const told = summaryOf(
      encodeFit([lap(750), lap(750), session(5, index(0, 2)), lap(20000), session(2, index(2, 1))]),
    )
    expect(told.sport).toBe('swimming')
    expect(told.laps.map((l) => l.distanceM)).toEqual([750, 750])
    // The same file without lap indexes: whose laps these are is unknown, so none are given.
    const untold = summaryOf(
      encodeFit([lap(750), lap(750), session(5, []), lap(20000), session(2, [])]),
    )
    expect(untold).toMatchObject({ sessions: 2, laps: [] })
    // One session without indexes keeps every lap.
    expect(summaryOf(encodeFit([lap(750), lap(750), session(5, [])])).laps).toHaveLength(2)
  })

  it('refuses what is not a whole, intact FIT file', () => {
    const good = runFixture(RUN)
    expect(parseFit(new Uint8Array())).toEqual({ ok: false, reason: 'not-fit' })
    expect(parseFit(ascii('<gpx version="1.1"></gpx>'))).toEqual({
      ok: false,
      reason: 'not-fit',
    })
    expect(parseFit(good.slice(0, good.length - 10))).toEqual({ ok: false, reason: 'truncated' })
    const flipped = Uint8Array.from(good)
    flipped[40] = (flipped[40] ?? 0) ^ 0xff
    expect(parseFit(flipped)).toEqual({ ok: false, reason: 'bad-crc' })
    // No session message: nothing to summarise.
    expect(
      parseFit(
        encodeFit([{ kind: 'message', global: 0, fields: [{ num: 0, size: 1, value: 4 }] }]),
      ),
    ).toEqual({ ok: false, reason: 'no-session' })
  })

  it('refuses a data record with no definition, and a record that runs past the end', () => {
    const body = (data: number[]) => {
      const header = [12, 0x20, 0, 0, data.length, 0, 0, 0, 0x2e, 0x46, 0x49, 0x54]
      const all = [...header, ...data]
      const crc = fitCrc(Uint8Array.from(all))
      return Uint8Array.from([...all, crc & 0xff, crc >> 8])
    }
    // Local type 5 was never defined.
    expect(parseFit(body([0x05, 1, 2, 3]))).toEqual({ ok: false, reason: 'malformed' })
    // A definition that claims 9 fields but stops after one.
    expect(parseFit(body([0x40, 0, 0, 18, 0, 9, 2, 4, 0x86]))).toEqual({
      ok: false,
      reason: 'malformed',
    })
  })

  it('computes the CRC the protocol documents', () => {
    // CRC-16/ARC of "123456789" is 0xBB3D: the same polynomial the FIT table implements.
    expect(fitCrc(ascii('123456789'))).toBe(0xbb3d)
  })
})
