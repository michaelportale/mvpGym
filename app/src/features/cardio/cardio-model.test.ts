import { describe, expect, it } from 'vitest'
import { newId, onDb } from '../train/train-fixtures.ts'
import {
  blankGymCardio,
  cardioOf,
  cardioRows,
  checkGymCardio,
  deleteCardio,
  gymCardioPreview,
  saveEffort,
  saveGymCardio,
  sessionLines,
} from './cardio-model.ts'

const NOW = Date.parse('2026-12-05T18:00:00Z')
const deps = { newId, nowMs: () => NOW, offsetMinutes: () => 60 }

const run = (extra: Record<string, unknown> = {}) => ({
  id: newId(),
  source: 'manual',
  sport: 'run',
  startedAt: '2026-12-04T08:00:00.000+01:00',
  endedAt: '2026-12-04T08:42:00.000+01:00',
  durationS: 2400,
  distanceM: 8000,
  ...extra,
})

describe('cardio list and session lines (step 5d)', () => {
  it('lists sessions newest first in the owner unit, and says when there is no distance', () => {
    const { engine } = onDb()
    engine.mutate('logCardioSession', run())
    engine.mutate(
      'logCardioSession',
      run({
        sport: 'swim',
        startedAt: '2026-12-05T07:00:00.000+01:00',
        endedAt: '2026-12-05T07:30:00.000+01:00',
        durationS: 1800,
        distanceM: null,
        avgHr: 131,
        maxHr: 150,
        intensitySource: 'health-hr',
      }),
    )
    expect(cardioRows(engine.view(), 'kg').map(({ title, detail }) => ({ title, detail }))).toEqual(
      [
        { title: 'Swim · 30 min', detail: '5 Dec 2026 · avg 131 bpm' },
        { title: 'Run · 8.0 km', detail: '4 Dec 2026 · 40 min · 5:00 /km' },
      ],
    )
    expect(cardioRows(engine.view(), 'lb')[1]).toMatchObject({
      title: 'Run · 5.0 mi',
      detail: '4 Dec 2026 · 40 min · 8:03 /mi',
    })
  })

  it('shows what the wearable reported and names it as the source', () => {
    const { engine } = onDb()
    engine.mutate(
      'logCardioSession',
      run({
        avgHr: 151,
        maxHr: 176,
        zoneS: [0, 300, 900, 900, 360, 60],
        strain: 11.43,
        intensitySource: 'whoop',
        rpe: 6,
      }),
    )
    const [session] = cardioOf(engine.view())
    if (!session) throw new Error('no session')
    expect(sessionLines(session, 'kg')).toEqual([
      '4 Dec 2026 at 08:00',
      'Time 40 min',
      'Distance 8.0 km, pace 5:00 /km',
      'Heart rate: average 151, max 176 bpm',
      'Time in zones: zone 1 5 min, zone 2 15 min, zone 3 15 min, zone 4 6 min, zone 5 1 min',
      'Strain 11.4',
      'Heart rate, zones and strain are from WHOOP.',
      'Effort 6 of 10',
    ])
  })

  it('says where counted zones came from, and when there is nothing to show', () => {
    const { engine } = onDb()
    const counted = run({ source: 'health', externalId: 'a', intensitySource: 'health-hr' })
    const lines = (extra: Record<string, unknown>) => {
      const id = newId()
      engine.mutate('logCardioSession', { ...counted, ...extra, id })
      const session = cardioOf(engine.view()).find((s) => s.id === id)
      if (!session) throw new Error('no session')
      return sessionLines(session, 'kg').slice(3)
    }
    expect(lines({ avgHr: 150, maxHr: 170, zoneS: [0, 0, 600, 1200, 600, 0] })).toEqual([
      'Heart rate: average 150, max 170 bpm',
      'Time in zones: zone 2 10 min, zone 3 20 min, zone 4 10 min',
      'Zones are counted from heart rate in Apple Health against your max heart rate: the one you entered, else an estimate from your age or the highest a session has recorded.',
    ])
    // Samples that cover half the session give zone times that are too low: say so.
    expect(lines({ avgHr: 150, maxHr: 170, zoneS: [0, 0, 300, 600, 300, 0] })).toEqual([
      'Heart rate: average 150, max 170 bpm',
      'Time in zones: zone 2 5 min, zone 3 10 min, zone 4 5 min',
      'Heart rate covers only 20 of 42 min, so these zone times are too low.',
      'Zones are counted from heart rate in Apple Health against your max heart rate: the one you entered, else an estimate from your age or the highest a session has recorded.',
    ])
    expect(lines({ avgHr: 150, maxHr: 170 })).toEqual([
      'Heart rate: average 150, max 170 bpm',
      'No zones: add your birth year or max heart rate in Goals, About you.',
    ])
    expect(lines({ intensitySource: null })).toEqual(['No heart-rate data for this session.'])
  })
})

describe('gym cardio log (step 5d)', () => {
  it('estimates calories from the settings, and marks 12-3-30 as low confidence', () => {
    const form = { ...blankGymCardio(), minutes: '30', speed: '4.8', incline: '12' }
    expect(checkGymCardio(form, 'kg')).toEqual({})
    expect(gymCardioPreview(form, 'kg', 80)).toEqual([
      'About 303 kcal above rest, from the ACSM walking equation.',
      'Low confidence: The incline term is not validated above 10%.',
      "A machine's own calorie number is not used.",
    ])
    // The same walk in miles an hour.
    expect(gymCardioPreview({ ...form, speed: '3' }, 'lb', 80)[0]).toBe(
      'About 305 kcal above rest, from the ACSM walking equation.',
    )
    expect(gymCardioPreview(form, 'kg', null)).toEqual([
      'No calorie estimate: it needs a weigh-in from the last 60 days.',
    ])
  })

  it('gives no number where no equation applies', () => {
    const bike = { ...blankGymCardio(), machine: 'bike' as const, minutes: '30' }
    expect(gymCardioPreview(bike, 'kg', 80)).toEqual([
      'No calorie estimate: enter the watts the bike shows.',
    ])
    expect(gymCardioPreview({ ...bike, watts: '150' }, 'kg', 80)[0]).toBe(
      'About 290 kcal above rest, from the ACSM cycling equation.',
    )
    const stairs = { ...blankGymCardio(), machine: 'stairs' as const, minutes: '20', level: '8' }
    expect(gymCardioPreview(stairs, 'kg', 80)).toEqual([
      'No calorie estimate: there is no validated equation for a stair climber.',
    ])
  })

  it('checks the fields in plain words', () => {
    expect(checkGymCardio({ ...blankGymCardio(), minutes: '', speed: '' }, 'kg')).toEqual({
      minutes: 'Enter 1 to 600 minutes',
      speed: 'Enter a speed up to 40 km/h',
    })
    expect(
      checkGymCardio({ ...blankGymCardio(), minutes: '30', speed: '30', incline: '50' }, 'lb'),
    ).toEqual({ speed: 'Enter a speed up to 25 mph', incline: 'Enter 0 to 40' })
    expect(
      checkGymCardio({ ...blankGymCardio(), machine: 'bike', minutes: '30', watts: '-5' }, 'kg'),
    ).toEqual({ watts: 'Enter 0 to 2000, or leave it empty' })
  })

  it('saves a treadmill walk ending now, with the distance the settings give', () => {
    const { engine } = onDb()
    const form = { ...blankGymCardio(), minutes: '30', speed: '4.8', incline: '12', rpe: 5 }
    const saved = saveGymCardio(engine, form, 'kg', { ...deps, weightKg: 80 })
    expect(saved.status).toBe('saved')
    expect(cardioOf(engine.view())).toEqual([
      expect.objectContaining({
        source: 'gym',
        sport: 'walk',
        machine: 'treadmill',
        startedAt: '2026-12-05T18:30:00.000+01:00',
        endedAt: '2026-12-05T19:00:00.000+01:00',
        durationS: 1800,
        distanceM: 2400,
        speedKph: 4.8,
        gradePct: 12,
        kcal: 303,
        kcalLowConfidence: true,
        rpe: 5,
      }),
    ])
    const [session] = cardioOf(engine.view())
    if (!session) throw new Error('no session')
    expect(sessionLines(session, 'kg')).toEqual([
      '5 Dec 2026 at 18:30',
      'Time 30 min',
      'Distance 2.4 km, pace 12:30 /km',
      'Treadmill at 4.8 km/h, 12% incline',
      'About 303 kcal above rest (ACSM estimate, low confidence: The incline term is not validated above 10%.)',
      'Effort 5 of 10',
    ])
    expect(cardioRows(engine.view(), 'kg')[0]?.title).toBe('Treadmill walk · 2.4 km')
  })

  it('a fast treadmill is a run, a bike a ride; no weight means no calories', () => {
    const { engine } = onDb()
    saveGymCardio(engine, { ...blankGymCardio(), minutes: '20', speed: '6.2' }, 'lb', {
      ...deps,
      weightKg: null,
    })
    saveGymCardio(
      engine,
      { ...blankGymCardio(), machine: 'bike', minutes: '45', watts: '150', level: '9' },
      'kg',
      { ...deps, weightKg: 80 },
    )
    const sessions = cardioOf(engine.view())
    expect(sessions.find((s) => s.machine === 'treadmill')).toMatchObject({
      sport: 'run',
      speedKph: 9.98,
      kcal: null,
      kcalLowConfidence: false,
    })
    expect(sessions.find((s) => s.machine === 'bike')).toMatchObject({
      sport: 'ride',
      watts: 150,
      level: 9,
      distanceM: null,
      kcal: 435,
    })
    expect(
      saveGymCardio(engine, { ...blankGymCardio(), minutes: '' }, 'kg', { ...deps, weightKg: 80 })
        .status,
    ).toBe('invalid')
  })

  it('rates effort and deletes', () => {
    const { engine } = onDb()
    engine.mutate('logCardioSession', run())
    const id = String(cardioOf(engine.view())[0]?.id)
    expect(saveEffort(engine, id, 7).status).toBe('saved')
    expect(cardioOf(engine.view())[0]?.rpe).toBe(7)
    expect(deleteCardio(engine, id).status).toBe('saved')
    expect(cardioOf(engine.view())).toEqual([])
  })
})
