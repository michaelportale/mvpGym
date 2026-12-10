import { healthCardioId } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import {
  createFakeHealth,
  FAKE_BUNDLE,
  type HealthCardioWorkout,
  type HeartRateSample,
} from '../../native/health.ts'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import { newId, onDb, withSettings } from '../train/train-fixtures.ts'
import { createCardioImporter, parseWhoopWorkouts, type WhoopWorkout } from './cardio-import.ts'
import { createHealthEngine } from './health-engine.ts'
import { statusLines } from './health-status.ts'
import { createHealthStore } from './health-store.ts'

const NOW = Date.parse('2026-12-05T18:00:00Z')
const MIN = 60_000
const uuid = (n: number) => `8f2c1a77-3b5d-4e0a-9c41-${String(n).padStart(12, '0')}`
const START = Date.parse('2026-12-04T07:00:00Z')

const run = (n: number, extra: Partial<HealthCardioWorkout> = {}): HealthCardioWorkout => ({
  id: uuid(n),
  kind: 'run',
  startedAt: new Date(START).toISOString(),
  endedAt: new Date(START + 40 * MIN).toISOString(),
  durationS: 2380,
  distanceM: 8012.4,
  sourceBundle: 'com.garmin.connect.mobile',
  ...extra,
})
const beats = (bpm: number, minutes: number, from = START, sourceBundle = 'com.whoop.iphone') =>
  Array.from(
    { length: minutes },
    (_, i): HeartRateSample => ({
      at: new Date(from + i * MIN).toISOString(),
      bpm,
      sourceBundle,
    }),
  )

function setup(profile: { maxHr: number | null; birthYear: number | null } | null = null) {
  const blank = {
    sex: null,
    heightCm: null,
    injuryLast12Months: null,
    restartingRunning: null,
  }
  const session =
    profile === null ? onDb() : withSettings(onDb(), { profile: { ...blank, ...profile } })
  const port = createFakeHealth()
  const whoop: { workouts: WhoopWorkout[] | null; asked: string[] } = { workouts: null, asked: [] }
  const state = { live: true, complete: true, now: NOW }
  const importer = createCardioImporter({
    port,
    sync: {
      view: () => session.engine.view(),
      mutate: (name, args) => session.engine.mutate(name, args),
    },
    async whoopWorkouts(from, to) {
      whoop.asked.push(`${from}..${to}`)
      return whoop.workouts
    },
    nowMs: () => state.now,
    offsetMinutes: () => 60,
    replicaComplete: () => state.complete,
  })
  const rows = () =>
    session.engine
      .view()
      .list('cardio_sessions')
      .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))
  const pass = () => importer.run(() => state.live)
  return { session, port, whoop, state, importer, rows, pass }
}

describe('cardio import from Apple Health (step 5c)', () => {
  it('imports each run, ride and swim once, with times kept at the phone offset', async () => {
    const { port, rows, pass } = setup()
    port.cardio.push(
      run(1),
      run(2, {
        kind: 'swim',
        startedAt: '2026-12-03T06:00:00.000Z',
        endedAt: '2026-12-03T06:30:00.000Z',
        durationS: null,
        distanceM: null,
      }),
    )
    await pass()
    expect(rows()).toEqual([
      expect.objectContaining({
        id: healthCardioId(uuid(2), Date.parse('2026-12-03T06:00:00Z')),
        source: 'health',
        externalId: uuid(2),
        sport: 'swim',
        startedAt: '2026-12-03T07:00:00.000+01:00',
        endedAt: '2026-12-03T07:30:00.000+01:00',
        // No moving time from Health: the whole of start to end.
        durationS: 1800,
        distanceM: null,
        intensitySource: null,
      }),
      expect.objectContaining({
        id: healthCardioId(uuid(1), START),
        sport: 'run',
        durationS: 2380,
        distanceM: 8012,
      }),
    ])
    expect(port.cardioReads).toEqual(['2026-10-24T18:00:00.000Z'])
    await pass()
    expect(rows()).toHaveLength(2)
  })

  it('does not bring back a session deleted here', async () => {
    const { session, port, rows, pass } = setup()
    port.cardio.push(run(1))
    await pass()
    session.engine.mutate('deleteCardioSession', { id: String(rows()[0]?.id) })
    const queued = session.engine.pending().length
    await pass()
    expect(rows()).toEqual([])
    // Nothing is even queued: the deleted row is known.
    expect(session.engine.pending()).toHaveLength(queued)
  })

  it('skips what this app wrote, what is malformed, and what has not ended', async () => {
    const { port, rows, pass } = setup()
    port.cardio.push(
      run(1, { sourceBundle: FAKE_BUNDLE }),
      run(2, { startedAt: null }),
      run(3, { endedAt: new Date(START - MIN).toISOString() }),
      run(4, { id: 'not-a-uuid' }),
      run(5, { endedAt: new Date(NOW + 3 * 3_600_000).toISOString() }),
      run(6, { durationS: 99_999 }),
    )
    await pass()
    // A moving time longer than the session is cut to it, not refused.
    expect(rows()).toEqual([expect.objectContaining({ externalId: uuid(6), durationS: 2400 })])
  })

  it('attaches the WHOOP workout that overlaps the run most', async () => {
    const { port, whoop, rows, pass } = setup()
    port.cardio.push(run(1))
    whoop.workouts = [
      {
        sport: 'weightlifting',
        start: new Date(START - 90 * MIN).toISOString(),
        end: new Date(START + 10 * MIN).toISOString(),
        strain: 8,
        avgHr: 110,
        maxHr: 150,
        zoneS: [600, 600, 600, 600, 600, 600],
      },
      {
        sport: 'running',
        start: new Date(START + MIN).toISOString(),
        end: new Date(START + 41 * MIN).toISOString(),
        strain: 11.43,
        avgHr: 151,
        maxHr: 176,
        zoneS: [0, 300, 900, 900, 360, 60],
      },
    ]
    await pass()
    expect(rows()[0]).toMatchObject({
      intensitySource: 'whoop',
      strain: 11.43,
      avgHr: 151,
      maxHr: 176,
      zoneS: [0, 300, 900, 900, 360, 60],
    })
    expect(whoop.asked).toEqual(['2026-12-04..2026-12-04'])
    // The wearable had it: no heart-rate samples are read.
    expect(port.heartRateReads).toEqual([])
  })

  it('without a WHOOP match, counts zones from WHOOP-written heart rate in Health', async () => {
    const { port, rows, pass } = setup({ maxHr: 190, birthYear: 1990 })
    port.cardio.push(run(1))
    port.heartRates.push(
      ...beats(135, 20),
      ...beats(175, 20, START + 20 * MIN),
      // Another device's samples for the same minutes are not mixed in.
      ...beats(90, 40, START, 'com.apple.health.watch'),
      { at: null, bpm: 150, sourceBundle: 'com.whoop.iphone' },
    )
    await pass()
    expect(rows()[0]).toMatchObject({
      intensitySource: 'health-hr',
      avgHr: 155,
      maxHr: 175,
      zoneS: [0, 0, 0, 1200, 0, 1200],
      strain: null,
    })
    expect(port.heartRateReads).toEqual([
      `${new Date(START).toISOString()}..${new Date(START + 40 * MIN).toISOString()}`,
    ])
    // Counted: not read again.
    await pass()
    expect(port.heartRateReads).toHaveLength(1)
  })

  it('reads heart rate again for a recent session with none yet, and once for an old one', async () => {
    const { port, rows, pass } = setup({ maxHr: 190, birthYear: 1990 })
    port.cardio.push(
      run(1),
      run(2, { startedAt: '2026-11-20T07:00:00.000Z', endedAt: '2026-11-20T07:40:00.000Z' }),
    )
    await pass()
    await pass()
    // The wearable may write its samples to Health hours after the run.
    expect(port.heartRateReads.filter((r) => r.startsWith('2026-12-04'))).toHaveLength(2)
    expect(port.heartRateReads.filter((r) => r.startsWith('2026-11-20'))).toHaveLength(1)
    port.heartRates.push(...beats(135, 40))
    await pass()
    expect(rows()[1]).toMatchObject({ intensitySource: 'health-hr', avgHr: 135 })
  })

  it('one run written to Health by two devices is one session, with the distance either has', async () => {
    const garmin = run(1)
    const worn = run(2, {
      startedAt: new Date(START + MIN).toISOString(),
      endedAt: new Date(START + 41 * MIN).toISOString(),
      distanceM: null,
      sourceBundle: 'com.whoop.iphone',
    })
    const both = setup()
    both.port.cardio.push(worn, garmin)
    await both.pass()
    expect(both.rows()).toEqual([expect.objectContaining({ externalId: uuid(1), distanceM: 8012 })])

    // The wearable's copy arrived first and was imported; the watch's copy adds its distance.
    const later = setup()
    later.port.cardio.push(worn)
    await later.pass()
    later.port.cardio.push(garmin)
    await later.pass()
    expect(later.rows()).toEqual([
      expect.objectContaining({ externalId: uuid(2), distanceM: 8012 }),
    ])
    // A ride at the same time is another activity, and so is a second run later that day.
    const apart = setup()
    apart.port.cardio.push(
      garmin,
      run(3, { kind: 'ride' }),
      run(4, { startedAt: '2026-12-04T17:00:00.000Z', endedAt: '2026-12-04T17:30:00.000Z' }),
    )
    await apart.pass()
    expect(apart.rows()).toHaveLength(3)
  })

  it('creates nothing while the local copy is being refilled, since a deleted session looks new', async () => {
    const { port, state, rows, pass } = setup({ maxHr: 190, birthYear: 1990 })
    port.cardio.push(run(1))
    await pass()
    port.cardio.push(
      run(2, { startedAt: '2026-12-05T07:00:00.000Z', endedAt: '2026-12-05T07:30:00.000Z' }),
    )
    port.heartRates.push(...beats(135, 40))
    state.complete = false
    await pass()
    expect(rows()).toHaveLength(1)
    // What is already here still gets its heart rate.
    expect(rows()[0]?.intensitySource).toBe('health-hr')
    state.complete = true
    await pass()
    expect(rows()).toHaveLength(2)
  })

  it('counts zones once a max heart rate exists for a session that had none', async () => {
    const { session, port, rows, pass } = setup({ maxHr: null, birthYear: null })
    port.cardio.push(run(1))
    port.heartRates.push(...beats(135, 40))
    await pass()
    expect(rows()[0]).toMatchObject({ intensitySource: 'health-hr', avgHr: 135, zoneS: null })
    const settings = session.engine.view().list('settings')[0]
    expect(settings).toBeDefined()
    session.engine.mutate('updateSettings', {
      id: String(settings?.id),
      patch: {
        profile: {
          sex: null,
          heightCm: null,
          injuryLast12Months: null,
          restartingRunning: null,
          birthYear: null,
          maxHr: 190,
        },
      },
    })
    await pass()
    expect(rows()[0]?.zoneS).toEqual([0, 0, 0, 2400, 0, 0])
    const reads = port.heartRateReads.length
    await pass()
    expect(port.heartRateReads).toHaveLength(reads)
  })

  it('counts zones against a heart rate two sessions have reached when it beats the age estimate', async () => {
    // Born 1990: the estimate is 208 - 0.7 x 36 = 183. 165 bpm is 90% of that: zone 5.
    const zonesAfter = async (reached: readonly (readonly [string, number])[]) => {
      const { session, port, rows, pass } = setup({ maxHr: null, birthYear: 1990 })
      for (const [day, maxHr] of reached)
        session.engine.mutate('logCardioSession', {
          id: newId(),
          source: 'manual',
          sport: 'run',
          startedAt: `${day}T07:00:00.000Z`,
          endedAt: `${day}T07:30:00.000Z`,
          durationS: 1800,
          distanceM: null,
          avgHr: 170,
          maxHr,
          intensitySource: 'whoop',
        })
      port.cardio.push(run(1))
      port.heartRates.push(...beats(165, 40))
      await pass()
      return rows().find((row) => row.intensitySource === 'health-hr')?.zoneS
    }
    // One session at 200 may be a sensor spike: the estimate stands.
    expect(await zonesAfter([['2026-11-01', 200]])).toEqual([0, 0, 0, 0, 0, 2400])
    // A second session up there makes it real: 165 bpm is 82.5% of 200, zone 4.
    expect(
      await zonesAfter([
        ['2026-11-01', 200],
        ['2026-11-08', 201],
      ]),
    ).toEqual([0, 0, 0, 0, 2400, 0])
  })

  it('asks WHOOP for at most 31 days, whatever the sessions span', async () => {
    const { port, whoop, pass } = setup()
    // Started the UTC day before the 30-day line and ended after it.
    port.cardio.push(
      run(1, { startedAt: '2026-11-04T23:50:00.000Z', endedAt: '2026-11-06T00:20:00.000Z' }),
      run(2),
    )
    await pass()
    expect(whoop.asked).toEqual(['2026-11-05..2026-12-04'])
  })

  it('does not ask WHOOP again for ten minutes after it could not be asked', async () => {
    const { port, whoop, state, pass } = setup()
    port.cardio.push(run(1))
    await pass()
    await pass()
    expect(whoop.asked).toHaveLength(1)
    state.now += 11 * MIN
    await pass()
    expect(whoop.asked).toHaveLength(2)
  })

  it('uses the estimate 208 - 0.7 x age without a measured max, and no zones without either', async () => {
    const aged = setup({ maxHr: null, birthYear: 1996 })
    aged.port.cardio.push(run(1))
    aged.port.heartRates.push(...beats(150, 40))
    await aged.pass()
    // 150 of an estimated 187 is 80%: zone 4.
    expect(aged.rows()[0]).toMatchObject({ zoneS: [0, 0, 0, 0, 2400, 0], avgHr: 150 })

    const unknown = setup()
    unknown.port.cardio.push(run(1))
    unknown.port.heartRates.push(...beats(150, 40, START, 'com.apple.health.watch'))
    await unknown.pass()
    // Any single source will do when WHOOP wrote nothing; heart rates are kept, zones are not guessed.
    expect(unknown.rows()[0]).toMatchObject({
      intensitySource: 'health-hr',
      avgHr: 150,
      maxHr: 150,
      zoneS: null,
    })
  })

  it('keeps the session with no intensity data when there is none', async () => {
    const { port, rows, pass } = setup({ maxHr: 190, birthYear: 1990 })
    port.cardio.push(run(1))
    await pass()
    expect(rows()[0]).toMatchObject({
      intensitySource: null,
      avgHr: null,
      maxHr: null,
      zoneS: null,
    })
  })

  it('replaces counted zones with the wearable workout once it is scored', async () => {
    const { port, whoop, rows, pass } = setup({ maxHr: 190, birthYear: 1990 })
    port.cardio.push(run(1))
    port.heartRates.push(...beats(135, 40))
    whoop.workouts = []
    await pass()
    expect(rows()[0]?.intensitySource).toBe('health-hr')
    whoop.workouts = [
      {
        sport: 'running',
        start: new Date(START).toISOString(),
        end: new Date(START + 40 * MIN).toISOString(),
        strain: 10,
        avgHr: 140,
        maxHr: 171,
        zoneS: null,
      },
    ]
    await pass()
    // Zones the wearable did not report are cleared, not left from the other source.
    expect(rows()[0]).toMatchObject({
      intensitySource: 'whoop',
      strain: 10,
      avgHr: 140,
      maxHr: 171,
      zoneS: null,
    })
    // An older session is asked about once, not on every pass.
    const old = setup()
    old.port.cardio.push(
      run(2, { startedAt: '2026-11-20T07:00:00.000Z', endedAt: '2026-11-20T07:40:00.000Z' }),
    )
    old.whoop.workouts = []
    await old.pass()
    await old.pass()
    expect(old.whoop.asked).toEqual(['2026-11-20..2026-11-20'])
  })

  it('stops between Health calls when Health is turned off', async () => {
    const { port, state, rows, pass } = setup()
    port.cardio.push(run(1))
    state.live = false
    await pass()
    expect(rows()).toEqual([])
  })
})

describe('WHOOP workouts as the server sends them', () => {
  it('keeps well-formed entries and drops the rest', () => {
    const good = {
      sport: 'running',
      start: '2026-12-04T07:00:00.000Z',
      end: '2026-12-04T07:40:00.000Z',
      strain: 11.4,
      avgHr: 151,
      maxHr: 176,
      zoneS: [0, 300, 900, 900, 360, 60],
    }
    expect(
      parseWhoopWorkouts({
        workouts: [
          good,
          { ...good, start: 'soon' },
          { ...good, zoneS: [1, 2, 3], strain: 'high' },
          null,
        ],
      }),
    ).toEqual([good, { ...good, zoneS: null, strain: null }])
    // A heart rate no one has is "not recorded", not a number.
    expect(parseWhoopWorkouts({ workouts: [{ ...good, avgHr: 0, maxHr: 400 }] })).toEqual([
      { ...good, avgHr: null, maxHr: null },
    ])
    expect(parseWhoopWorkouts(null)).toEqual([])
  })
})

describe('cardio import inside the Health pass', () => {
  function engineSetup() {
    const session = onDb()
    const port = createFakeHealth()
    const store = createHealthStore(nodeSqlDb(':memory:'))
    const sync = {
      view: () => session.engine.view(),
      mutate: (name: Parameters<typeof session.engine.mutate>[0], args: unknown) =>
        session.engine.mutate(name, args),
    }
    const clock = { nowMs: () => NOW, offsetMinutes: () => 60 }
    const health = createHealthEngine({
      port,
      store,
      sync,
      ...clock,
      unit: () => 'kg',
      newId,
      replicaComplete: () => true,
      cardio: createCardioImporter({
        port,
        sync,
        whoopWorkouts: async () => null,
        replicaComplete: () => true,
        ...clock,
      }),
    })
    const sessions = () => session.engine.view().list('cardio_sessions')
    return { port, store, health, sessions }
  }

  it('turning Health on asks for the reads and imports on every pass', async () => {
    const { port, store, health, sessions } = engineSetup()
    port.cardio.push(run(1))
    await health.enable()
    expect(store.state().cardio).toBe(true)
    expect(sessions()).toHaveLength(1)
    expect(statusLines(await health.status())).toContain(
      'Runs, rides and swims: reading from Health',
    )
    port.cardio.push(
      run(2, { startedAt: '2026-12-05T07:00:00.000Z', endedAt: '2026-12-05T07:30:00.000Z' }),
    )
    await health.run()
    expect(sessions()).toHaveLength(2)
  })

  it('a phone that turned Health on before cardio existed reads nothing until asked again', async () => {
    const { port, store, health, sessions } = engineSetup()
    // As stored by the earlier build: on, with no cardio flag.
    store.setState({ enabled: true, sinceDay: '2026-11-01' })
    port.cardio.push(run(1))
    await health.run()
    expect(port.cardioReads).toEqual([])
    expect(sessions()).toEqual([])
    expect(statusLines(await health.status())).toContain('Runs, rides and swims: not reading yet')
    // The Health card's button asks for access again, which is what allows the reads.
    await health.enable()
    expect(port.calls.filter((c) => c === 'requestAccess')).toHaveLength(1)
    expect(sessions()).toHaveLength(1)
    // The day it was first turned on is kept.
    expect(store.state().sinceDay).toBe('2026-11-01')
  })

  it('a failed cardio read is reported and does not undo the rest of the pass', async () => {
    const { port, store, health } = engineSetup()
    port.failing.add('readCardio')
    await health.enable()
    expect(store.state().lastError).toBe('Health read failed')
    expect(store.state().anchor).not.toBeNull()
  })
})
