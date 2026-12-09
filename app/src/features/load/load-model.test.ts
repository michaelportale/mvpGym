import { describe, expect, it } from 'vitest'
import { history, newId, onDb } from '../train/train-fixtures.ts'
import { effortOf, loadSessionsOf, loadWeekRows, rateSession, unratedRecent } from './load-model.ts'

const TODAY = '2026-12-05'
const run = (day: string, extra: Record<string, unknown> = {}) => ({
  id: newId(),
  source: 'manual',
  sport: 'run',
  startedAt: `${day}T08:00:00.000+01:00`,
  endedAt: `${day}T08:42:00.000+01:00`,
  durationS: 2400,
  distanceM: 8000,
  ...extra,
})

describe('effort after a session (step 6c)', () => {
  it('asks about finished sessions of today and yesterday with no rating, newest first', () => {
    const { engine } = onDb()
    const lift = history(engine, null, [], '2026-12-04')
    const jog = run('2026-12-05')
    engine.mutate('logCardioSession', jog)
    history(engine, null, [], '2026-12-02')
    engine.mutate('logCardioSession', run('2026-12-04', { rpe: 3 }))
    engine.mutate('startWorkout', {
      id: newId(),
      routineId: null,
      startedAt: '2026-12-05T17:00:00+01:00',
      endedAt: null,
      name: 'Open',
      note: null,
    })
    expect(unratedRecent(engine.view(), TODAY, 60, 'kg')).toEqual([
      { table: 'cardio_sessions', id: jog.id, title: 'Run · 8.0 km', detail: 'Today · 40 min' },
      { table: 'workouts', id: lift, title: 'Before', detail: 'Yesterday · 60 min' },
    ])
  })

  it('one tap rates a workout or a cardio session, and the question goes away', () => {
    const { engine } = onDb()
    const lift = history(engine, null, [], '2026-12-05')
    const jog = run('2026-12-05')
    engine.mutate('logCardioSession', jog)
    expect(rateSession(engine, { table: 'workouts', id: lift }, 7).status).toBe('saved')
    expect(rateSession(engine, { table: 'cardio_sessions', id: jog.id }, 4).status).toBe('saved')
    expect(effortOf(engine.view(), { table: 'workouts', id: lift })).toBe(7)
    expect(effortOf(engine.view(), { table: 'cardio_sessions', id: jog.id })).toBe(4)
    expect(unratedRecent(engine.view(), TODAY, 60, 'kg')).toEqual([])
    // Clearing a rating is allowed; a session that is gone reads as undefined.
    expect(rateSession(engine, { table: 'workouts', id: lift }, null).status).toBe('saved')
    expect(effortOf(engine.view(), { table: 'workouts', id: lift })).toBeNull()
    expect(effortOf(engine.view(), { table: 'workouts', id: newId() })).toBeUndefined()
    expect(rateSession(engine, { table: 'workouts', id: newId() }, 5).status).toBe('failed')
  })
})

describe('weekly load rows (step 6c)', () => {
  it('reads lifts and cardio as load sessions', () => {
    const { engine } = onDb()
    const lift = history(engine, null, [], '2026-12-01')
    rateSession(engine, { table: 'workouts', id: lift }, 8)
    engine.mutate(
      'logCardioSession',
      run('2026-12-03', {
        rpe: 4,
        avgHr: 140,
        maxHr: 160,
        zoneS: [0, 600, 1500, 300, 0, 0],
        intensitySource: 'whoop',
        source: 'health',
        externalId: '8f2c1a77-3b5d-4e0a-9c41-000000000001',
      }),
    )
    expect(loadSessionsOf(engine.view())).toEqual([
      {
        kind: 'lift',
        startedAt: '2026-12-01T18:00:00+01:00',
        endedAt: '2026-12-01T19:00:00+01:00',
        movingS: null,
        rpe: 8,
        zoneS: null,
        zoneSource: null,
      },
      {
        kind: 'cardio',
        startedAt: '2026-12-03T08:00:00.000+01:00',
        endedAt: '2026-12-03T08:42:00.000+01:00',
        movingS: 2400,
        rpe: 4,
        zoneS: [0, 600, 1500, 300, 0, 0],
        zoneSource: 'whoop',
      },
    ])
  })

  it('shows this week first, says what is not rated, and never shows a ratio', () => {
    const { engine } = onDb()
    const lift = history(engine, null, [], '2026-12-01')
    rateSession(engine, { table: 'workouts', id: lift }, 8)
    history(engine, null, [], '2026-12-02')
    engine.mutate(
      'logCardioSession',
      run('2026-12-03', {
        rpe: 4,
        avgHr: 140,
        maxHr: 160,
        zoneS: [0, 600, 1500, 300, 0, 0],
        intensitySource: 'whoop',
        source: 'health',
        externalId: '8f2c1a77-3b5d-4e0a-9c41-000000000001',
      }),
    )
    engine.mutate(
      'logCardioSession',
      run('2026-12-04', {
        avgHr: 150,
        zoneS: [0, 0, 600, 1200, 600, 0],
        intensitySource: 'health-hr',
        source: 'health',
        externalId: '8f2c1a77-3b5d-4e0a-9c41-000000000002',
      }),
    )
    const lastWeek = history(engine, null, [], '2026-11-25')
    rateSession(engine, { table: 'workouts', id: lastWeek }, 6)
    const rows = loadWeekRows(engine.view(), TODAY, 60, 3)
    expect(rows).toEqual([
      {
        key: '2026-11-30',
        title: 'This week so far',
        detail: '4 sessions · 200 min · load 640',
        note: '2 sessions not rated, so this load is too low.',
        zones: 'Minutes in zones 1 to 5: 10, 35, 25, 10, 0',
        zonesNote:
          'Adds WHOOP zones and zones counted from heart rate. The two may not use the same cutoffs.',
      },
      {
        key: '2026-11-23',
        title: 'Week of 23 Nov',
        detail: '1 session · 60 min · load 360',
        note: null,
        zones: null,
        zonesNote: null,
      },
      {
        key: '2026-11-16',
        title: 'Week of 16 Nov',
        detail: 'No sessions',
        note: null,
        zones: null,
        zonesNote: null,
      },
    ])
    expect(JSON.stringify(rows)).not.toMatch(/ratio|acute|chronic/i)
  })
})
