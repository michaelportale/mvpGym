import { describe, expect, it } from 'vitest'
import type { GarminClient } from '../server/src/garmin.ts'
import { garminCheck } from './garmin-check.ts'

// A fake client with synthetic activities: no network, no real athlete.
function fakeClient(over: Partial<GarminClient> = {}): GarminClient {
  return {
    keyWarning: () => null,
    activities: async () => [
      {
        activityId: 9001,
        name: 'Morning run',
        startTimeGMT: '2026-11-14 07:30:00',
        typeKey: 'running',
        distanceM: 5000,
        durationS: 1550,
        avgHr: 148,
        maxHr: 171,
      },
    ],
    activityFile: async () => ({
      ok: true,
      summary: {
        sport: 'running',
        startTime: '2026-11-14T07:30:00.000Z',
        distanceM: 5000,
        timerS: 1550,
        elapsedS: 1600,
        avgHr: 148,
        maxHr: 171,
        ascentM: 42,
        sessions: 1,
        laps: [
          { startTime: null, distanceM: 1000, timerS: 320, avgHr: 140, maxHr: 150 },
          { startTime: null, distanceM: 0, timerS: 30, avgHr: null, maxHr: null },
        ],
      },
    }),
    ...over,
  }
}

const run = async (client: GarminClient) => {
  const lines: string[] = []
  const ok = await garminCheck(client, '2026-11-20', (line) => lines.push(line))
  return { ok, out: lines.join('\n') }
}

describe('garmin-check (step 10b)', () => {
  it('asks for the last 14 days and prints the newest activity with its laps', async () => {
    const asked: unknown[] = []
    const { ok, out } = await run(
      fakeClient({
        activities: async (query) => {
          asked.push(query)
          return fakeClient().activities(query)
        },
      }),
    )
    expect(ok).toBe(true)
    expect(asked).toEqual([{ startDate: '2026-11-06', endDate: '2026-11-20', limit: 5 }])
    expect(out).toContain('1 activity in the last 14 days')
    expect(out).toContain('running, 5.00 km, 25:50')
    expect(out).toContain('lap 1: 1.00 km, 5:20, 5:20 /km, 140 bpm')
    // A lap with no distance has no pace, and no heart rate is not printed as zero.
    expect(out).toContain('lap 2: 0.00 km, 0:30, no pace')
    expect(out).not.toContain('null')
  })

  it('prints the key warning first', async () => {
    const { out } = await run(
      fakeClient({ keyWarning: () => ({ kind: 'expires-soon', daysLeft: 3 }) }),
    )
    expect(out.split('\n')[0]).toMatch(/expires in 3 days/)
  })

  it('says so when there is nothing to read, and when the file is not FIT', async () => {
    const none = await run(fakeClient({ activities: async () => [] }))
    expect(none).toMatchObject({ ok: true })
    expect(none.out).toContain('0 activities in the last 14 days')

    const gpx = await run(
      fakeClient({ activityFile: async () => ({ ok: false, reason: 'no-fit-file' }) }),
    )
    expect(gpx.ok).toBe(false)
    expect(gpx.out).toContain('could not be summarised: no-fit-file')
  })
})
