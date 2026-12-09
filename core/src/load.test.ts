import { describe, expect, it } from 'vitest'
import { type LoadSession, sessionLoad, sessionMinutes, weeklyLoad } from './load.ts'

const lift = (day: string, minutes: number, rpe: number | null): LoadSession => ({
  kind: 'lift',
  startedAt: `${day}T18:00:00+01:00`,
  endedAt: new Date(Date.parse(`${day}T18:00:00+01:00`) + minutes * 60_000).toISOString(),
  movingS: null,
  rpe,
  zoneS: null,
  zoneSource: null,
})
const run = (day: string, extra: Partial<LoadSession> = {}): LoadSession => ({
  kind: 'cardio',
  startedAt: `${day}T07:00:00+01:00`,
  endedAt: `${day}T07:45:00+01:00`,
  movingS: 2400,
  rpe: 4,
  zoneS: [0, 300, 1500, 600, 0, 0],
  zoneSource: 'whoop',
  ...extra,
})

describe('session load (CR-10 x minutes)', () => {
  it('multiplies the effort rating by the minutes', () => {
    expect(sessionLoad(7, 60)).toBe(420)
    expect(sessionLoad(4.5, 40)).toBe(180)
    expect(sessionLoad(0, 60)).toBe(0)
  })

  it('is unknown without a rating, and never guessed', () => {
    expect(sessionLoad(null, 60)).toBeNull()
  })

  it('refuses a rating off the 0 to 10 scale or a negative time', () => {
    expect(() => sessionLoad(11, 60)).toThrow(RangeError)
    expect(() => sessionLoad(-1, 60)).toThrow(RangeError)
    expect(() => sessionLoad(5, -1)).toThrow(RangeError)
  })

  it('times a lift start to finish and cardio by moving time when there is one', () => {
    expect(sessionMinutes(lift('2026-12-01', 62, null))).toBe(62)
    expect(sessionMinutes(run('2026-12-01'))).toBe(40)
    expect(sessionMinutes(run('2026-12-01', { movingS: null }))).toBe(45)
  })
})

describe('weekly load', () => {
  const opts = { today: '2026-12-09', weekStart: 'monday', weeks: 3, offsetMinutes: 60 } as const
  const sessions = [
    lift('2026-11-24', 60, 7),
    run('2026-11-26'),
    lift('2026-12-01', 50, 8),
    lift('2026-12-03', 70, null),
    run('2026-12-05', { rpe: null, zoneSource: 'health-hr' }),
    run('2026-12-06'),
    lift('2026-12-08', 45, 6),
  ]

  it('totals sessions, minutes, load and zone time per week, oldest first, current week last', () => {
    const weeks = weeklyLoad(sessions, opts)
    expect(weeks.map((w) => w.weekStart)).toEqual(['2026-11-23', '2026-11-30', '2026-12-07'])
    expect(weeks[0]).toEqual({
      weekStart: '2026-11-23',
      sessions: 2,
      minutes: 100,
      load: 580,
      unrated: 0,
      zoneS: [0, 300, 1500, 600, 0, 0],
      zoneSources: ['whoop'],
    })
    expect(weeks[2]).toMatchObject({ sessions: 1, minutes: 45, load: 270, zoneS: null })
  })

  it('counts an unrated session and its minutes, and leaves it out of the load', () => {
    const week = weeklyLoad(sessions, opts)[1]
    expect(week).toMatchObject({ sessions: 4, minutes: 200, load: 560, unrated: 2 })
    // Zones from two methods are added, and the week says both were used.
    expect(week?.zoneS).toEqual([0, 600, 3000, 1200, 0, 0])
    expect(week?.zoneSources).toEqual(['health-hr', 'whoop'])
  })

  it('files a session under the day it started, at its own offset', () => {
    const late: LoadSession = {
      ...lift('2026-12-06', 60, 5),
      startedAt: '2026-12-06T23:30:00+01:00',
      endedAt: '2026-12-07T00:30:00+01:00',
    }
    const weeks = weeklyLoad([late], opts)
    expect(weeks.map((w) => w.sessions)).toEqual([0, 1, 0])
  })

  it('leaves out an unfinished session, one after today and one before the window', () => {
    const open: LoadSession = { ...lift('2026-12-08', 30, 5), endedAt: null }
    const weeks = weeklyLoad([open, lift('2026-12-10', 30, 5), lift('2026-11-20', 30, 5)], opts)
    expect(weeks.map((w) => w.sessions)).toEqual([0, 0, 0])
  })

  it('honours a Sunday week start', () => {
    const weeks = weeklyLoad(sessions, { ...opts, weekStart: 'sunday' })
    expect(weeks.map((w) => w.weekStart)).toEqual(['2026-11-22', '2026-11-29', '2026-12-06'])
    expect(weeks[2]?.sessions).toBe(2)
  })
})
