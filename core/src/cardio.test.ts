import { describe, expect, it } from 'vitest'
import {
  acsmNetKcal,
  bestOverlap,
  healthCardioId,
  hrMaxOf,
  hrSummary,
  observedMaxHr,
  sameActivity,
  treadmillGait,
  ZONE_FLOORS,
  zoneSeconds,
} from './cardio.ts'
import { rowId } from './training-schemas.ts'

const MIN = 60_000
const T0 = Date.parse('2026-12-01T07:00:00Z')

describe('cardio session id from an Apple Health workout', () => {
  const uuid = '8F2C1A77-3B5D-4E0A-9C41-6D2E7F9A0B13'

  it('is the same UUIDv7 on every device, and different for another workout or start', () => {
    const id = healthCardioId(uuid, T0)
    expect(rowId.safeParse(id).success).toBe(true)
    expect(healthCardioId(uuid.toLowerCase(), T0)).toBe(id)
    expect(healthCardioId(uuid, T0 + 1000)).not.toBe(id)
    expect(healthCardioId('8F2C1A77-3B5D-4E0A-9C41-6D2E7F9A0B14', T0)).not.toBe(id)
  })

  it('refuses something that is not a UUID', () => {
    expect(() => healthCardioId('workout-17', T0)).toThrow(RangeError)
  })
})

describe('max heart rate', () => {
  it('uses a measured maximum, else 208 - 0.7 x age, else nothing', () => {
    expect(hrMaxOf({ maxHr: 191, birthYear: 1996 }, '2026-12-09')).toEqual({
      bpm: 191,
      basis: 'measured',
    })
    expect(hrMaxOf({ maxHr: null, birthYear: 1996 }, '2026-12-09')).toEqual({
      bpm: 187,
      basis: 'age',
    })
    expect(hrMaxOf({ maxHr: null, birthYear: null }, '2026-12-09')).toBeNull()
  })

  it('uses the highest heart rate seen in a session when it beats the age estimate', () => {
    const young = { maxHr: null, birthYear: 1996 }
    // A recorded 194 proves the max is at least 194; the estimate said 187.
    expect(hrMaxOf(young, '2026-12-09', 194)).toEqual({ bpm: 194, basis: 'observed' })
    // A recorded 165 proves nothing about the max: easy runs never reach it.
    expect(hrMaxOf(young, '2026-12-09', 165)).toEqual({ bpm: 187, basis: 'age' })
    expect(hrMaxOf({ maxHr: null, birthYear: null }, '2026-12-09', 165)).toBeNull()
    expect(hrMaxOf({ maxHr: 191, birthYear: 1996 }, '2026-12-09', 199)).toEqual({
      bpm: 191,
      basis: 'measured',
    })
  })

  it('reads the highest heart rate two sessions of the last year reached', () => {
    const at = (day: string, maxHr: number | null) => ({ startedAt: `${day}T07:00:00Z`, maxHr })
    expect(
      observedMaxHr(
        [
          at('2026-11-01', 182),
          at('2026-06-01', 189),
          at('2026-03-01', 190),
          at('2025-11-01', 201),
          at('2026-12-01', null),
        ],
        '2026-12-09',
        0,
      ),
    ).toBe(189)
    expect(observedMaxHr([at('2026-12-01', null)], '2026-12-09', 0)).toBeNull()
    expect(observedMaxHr([], '2026-12-09', 0)).toBeNull()
  })

  it('does not let one reading set the maximum: it may be a sensor spike', () => {
    const at = (day: string, maxHr: number) => ({ startedAt: `${day}T07:00:00Z`, maxHr })
    const runs = [at('2026-10-01', 181), at('2026-11-01', 184)]
    // One optical-sensor spike to 230 changes nothing; a second session up there would.
    expect(observedMaxHr([...runs, at('2026-12-01', 230)], '2026-12-09', 0)).toBe(184)
    expect(observedMaxHr([at('2026-12-01', 194)], '2026-12-09', 0)).toBeNull()
    expect(observedMaxHr([at('2026-11-20', 193), at('2026-12-01', 194)], '2026-12-09', 0)).toBe(193)
  })

  it('places a session on its local day', () => {
    // 23:30 on 9 Dec at UTC-5, written with Z by an agent: today, not tomorrow.
    const late = { startedAt: '2026-12-10T04:30:00Z', maxHr: 190 }
    const other = { startedAt: '2026-12-01T12:00:00-05:00', maxHr: 191 }
    expect(observedMaxHr([late, other], '2026-12-09', -300)).toBe(190)
    // A session's own offset wins over the device's.
    const own = { startedAt: '2026-12-10T00:30:00+02:00', maxHr: 192 }
    expect(observedMaxHr([own, other], '2026-12-09', -300)).toBeNull()
  })
})

describe('heart-rate zones from samples', () => {
  const window = { start: T0, end: T0 + 30 * MIN }
  // One sample a minute: 10 min at 95, 10 at 135, 10 at 175, against a max of 190.
  const samples = Array.from({ length: 30 }, (_, i) => ({
    at: T0 + i * MIN,
    bpm: i < 10 ? 95 : i < 20 ? 135 : 175,
  }))

  it('uses one zone meaning: the share of max heart rate, floors at 50 to 90%', () => {
    expect(ZONE_FLOORS).toEqual([0.5, 0.6, 0.7, 0.8, 0.9])
    // 95/190 = 50% is zone 1; 135/190 = 71% is zone 3; 175/190 = 92% is zone 5.
    expect(zoneSeconds(samples, 190, window)).toEqual([0, 600, 0, 600, 0, 600])
    expect(hrSummary(samples, window)).toEqual({ avgHr: 135, maxHr: 175 })
  })

  it('holds a sample until the next one, at most a minute, and only inside the session', () => {
    const sparse = [
      { at: T0 - 5 * MIN, bpm: 180 },
      { at: T0, bpm: 100 },
      { at: T0 + 10 * MIN, bpm: 150 },
      { at: T0 + 40 * MIN, bpm: 180 },
    ]
    // Each in-window sample counts for its one-minute hold; the gaps count for nothing.
    expect(zoneSeconds(sparse, 190, window)).toEqual([0, 60, 0, 60, 0, 0])
    expect(hrSummary(sparse, window)).toEqual({ avgHr: 125, maxHr: 150 })
    // The last sample's hold stops at the end of the session.
    const late = [{ at: T0 + 30 * MIN - 20_000, bpm: 100 }]
    expect(zoneSeconds(late, 190, window)).toEqual([0, 20, 0, 0, 0, 0])
  })

  it('gives nothing without samples in the session or without a usable maximum', () => {
    expect(zoneSeconds([], 190, window)).toBeNull()
    expect(zoneSeconds([{ at: T0 - MIN * 5, bpm: 120 }], 190, window)).toBeNull()
    expect(hrSummary([], window)).toBeNull()
    expect(() => zoneSeconds(samples, 0, window)).toThrow(RangeError)
  })
})

describe('joining a session to the workout that overlaps it most', () => {
  const run = { start: T0, end: T0 + 40 * MIN }

  it('picks the greatest overlap', () => {
    const candidates = [
      { start: T0 - 30 * MIN, end: T0 + 10 * MIN },
      { start: T0 + 2 * MIN, end: T0 + 41 * MIN },
      { start: T0 + 50 * MIN, end: T0 + 80 * MIN },
    ]
    expect(bestOverlap(run, candidates)).toBe(1)
  })

  it('joins nothing when the overlap is under half of either of the two', () => {
    expect(bestOverlap(run, [{ start: T0 + 35 * MIN, end: T0 + 95 * MIN }])).toBeNull()
    expect(bestOverlap(run, [{ start: T0 + 60 * MIN, end: T0 + 90 * MIN }])).toBeNull()
    expect(bestOverlap(run, [])).toBeNull()
    // A three-hour activity that contains the run is not the run: its zones would be read as
    // the run's. Nor is a ten-minute one inside it.
    expect(bestOverlap(run, [{ start: T0 - 60 * MIN, end: T0 + 120 * MIN }])).toBeNull()
    expect(bestOverlap(run, [{ start: T0 + 5 * MIN, end: T0 + 15 * MIN }])).toBeNull()
    expect(bestOverlap(run, [{ start: T0 + 5 * MIN, end: T0 + 45 * MIN }])).toBe(0)
  })

  it('tells one activity recorded twice from two activities', () => {
    expect(sameActivity(run, { start: T0 + MIN, end: T0 + 41 * MIN })).toBe(true)
    expect(sameActivity(run, { start: T0 + 30 * MIN, end: T0 + 70 * MIN })).toBe(false)
    expect(sameActivity(run, { start: T0 + 40 * MIN, end: T0 + 80 * MIN })).toBe(false)
  })
})

describe('ACSM net calories from machine settings', () => {
  it('walking: 0.1 x speed + 1.8 x speed x grade, in ml/kg/min above rest', () => {
    // 4.8 km/h is 80 m/min. Flat: 8 ml/kg/min net; 80 kg for 30 min at 5 kcal per litre.
    expect(
      acsmNetKcal({ machine: 'treadmill', speedKph: 4.8, gradePct: 0, minutes: 30, weightKg: 80 }),
    ).toEqual({
      kcal: 96,
      lowConfidence: false,
      reason: null,
    })
    // At 5%: 8 + 7.2 = 15.2 ml/kg/min.
    expect(
      acsmNetKcal({ machine: 'treadmill', speedKph: 4.8, gradePct: 5, minutes: 30, weightKg: 80 })
        ?.kcal,
    ).toBe(182)
  })

  it('flags an incline above 10% as low confidence (12-3-30)', () => {
    // 8 + 1.8 x 80 x 0.12 = 25.28 ml/kg/min.
    expect(
      acsmNetKcal({ machine: 'treadmill', speedKph: 4.8, gradePct: 12, minutes: 30, weightKg: 80 }),
    ).toEqual({
      kcal: 303,
      lowConfidence: true,
      reason: 'The incline term is not validated above 10%.',
    })
  })

  it('running: 0.2 x speed + 0.9 x speed x grade; between gaits it says so', () => {
    // 10 km/h is 166.7 m/min: 33.33 ml/kg/min net.
    expect(
      acsmNetKcal({ machine: 'treadmill', speedKph: 10, gradePct: 0, minutes: 30, weightKg: 80 }),
    ).toEqual({ kcal: 400, lowConfidence: false, reason: null })
    expect(
      acsmNetKcal({ machine: 'treadmill', speedKph: 7, gradePct: 0, minutes: 30, weightKg: 80 }),
    ).toMatchObject({
      lowConfidence: true,
      reason: 'This speed is between walking and running; the equations cover neither well.',
    })
  })

  it('bike: 1.8 x work rate / body mass + 3.5 above rest, from watts', () => {
    // 150 W is 918 kg.m/min: 1.8 x 918 / 80 + 3.5 = 24.155 ml/kg/min net.
    expect(acsmNetKcal({ machine: 'bike', watts: 150, minutes: 30, weightKg: 80 })).toEqual({
      kcal: 290,
      lowConfidence: false,
      reason: null,
    })
    expect(acsmNetKcal({ machine: 'bike', watts: 320, minutes: 30, weightKg: 80 })).toMatchObject({
      lowConfidence: true,
      reason: 'The equation is validated for 50 to 200 watts.',
    })
  })

  it('gives nothing for a bike without watts or for a stair climber', () => {
    expect(acsmNetKcal({ machine: 'bike', watts: null, minutes: 30, weightKg: 80 })).toBeNull()
    expect(acsmNetKcal({ machine: 'stairs', minutes: 30, weightKg: 80 })).toBeNull()
  })

  it('refuses impossible input', () => {
    expect(() =>
      acsmNetKcal({ machine: 'treadmill', speedKph: -1, gradePct: 0, minutes: 30, weightKg: 80 }),
    ).toThrow(RangeError)
    expect(() => acsmNetKcal({ machine: 'bike', watts: 100, minutes: 0, weightKg: 80 })).toThrow(
      RangeError,
    )
  })
})

describe('treadmill gait', () => {
  it('switches from the walking to the running equation at 7.2 km/h', () => {
    expect(treadmillGait(7.1)).toBe('walk')
    expect(treadmillGait(7.2)).toBe('run')
  })
})
