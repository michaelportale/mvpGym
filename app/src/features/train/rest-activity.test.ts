import { describe, expect, it } from 'vitest'
import type { RestActivityContent, RestActivityPort } from '../../native/rest-activity.ts'
import {
  createRestActivity,
  isRestActivityUrl,
  REST_ACTIVITY_URL,
  restActivityContent,
} from './rest-activity.ts'

const NOW = 1_800_000_000_000
const session = { workoutId: 'w1', next: 'Bench Press, set 2' }
const rest = (deadlineMs: number | null, pausedRemainingMs: number | null = null) => ({
  workoutId: 'w1',
  setId: 's1',
  deadlineMs,
  pausedRemainingMs,
})

describe('rest Live Activity content (step 9d)', () => {
  it('counts down to the deadline of a running rest and names the next set', () => {
    expect(restActivityContent(rest(NOW + 90_000), session, NOW)).toEqual({
      status: 'resting',
      fromMs: NOW,
      endsAtMs: NOW + 90_000,
      pausedText: '',
      next: 'Next: Bench Press, set 2',
    })
  })

  it('shows the time left while paused, and "over" once the deadline has passed', () => {
    expect(restActivityContent(rest(null, 65_400), session, NOW)).toMatchObject({
      status: 'paused',
      pausedText: '1:06',
    })
    expect(restActivityContent(rest(NOW - 1), session, NOW)).toMatchObject({ status: 'over' })
    expect(restActivityContent(rest(NOW + 5_000), { ...session, next: null }, NOW)?.next).toBe(
      'Back to your workout',
    )
  })

  it('drops "over" two minutes after the deadline, so it does not sit there all session', () => {
    expect(restActivityContent(rest(NOW - 119_000), session, NOW)).toMatchObject({ status: 'over' })
    expect(restActivityContent(rest(NOW - 120_000), session, NOW)).toBeNull()
    // A paused rest has no deadline and stays.
    expect(restActivityContent(rest(null, 30_000), session, NOW)).toMatchObject({
      status: 'paused',
    })
  })

  it('shows nothing without a rest, without an open session, or for another session', () => {
    expect(restActivityContent(null, session, NOW)).toBeNull()
    expect(restActivityContent(rest(NOW + 90_000), null, NOW)).toBeNull()
    expect(restActivityContent(rest(NOW + 90_000), { workoutId: 'w2', next: null }, NOW)).toBeNull()
  })

  it('opens Train when tapped', () => {
    expect(isRestActivityUrl(REST_ACTIVITY_URL)).toBe(true)
    expect(isRestActivityUrl('mvpgym://whoop/complete?state=x')).toBe(false)
    expect(isRestActivityUrl(null)).toBe(false)
  })
})

describe('rest Live Activity controller (step 9d)', () => {
  const fake = (fail = { on: false }) => {
    const calls: string[] = []
    const port: RestActivityPort = {
      async show(content: RestActivityContent, url: string) {
        if (fail.on) throw new Error('native')
        calls.push(`show ${content.status} ${content.endsAtMs - NOW} ${url}`)
      },
      async end() {
        if (fail.on) throw new Error('native')
        calls.push('end')
      },
    }
    return { calls, activity: createRestActivity(port) }
  }
  const running = (nowMs = NOW) => restActivityContent(rest(NOW + 90_000), session, nowMs)

  it('ends a leftover activity on the first sync, then stays quiet while nothing changes', async () => {
    const { calls, activity } = fake()
    await activity.sync(null)
    await activity.sync(null)
    expect(calls).toEqual(['end'])
  })

  it('sends a rest once: a later look at the same rest is not an update', async () => {
    const { calls, activity } = fake()
    await activity.sync(running())
    await activity.sync(running(NOW + 30_000))
    expect(calls).toEqual([`show resting 90000 ${REST_ACTIVITY_URL}`])
    // A new deadline (the rest was extended) and the end of the session are changes.
    await activity.sync(restActivityContent(rest(NOW + 120_000), session, NOW + 30_000))
    await activity.sync(null)
    expect(calls.slice(1)).toEqual([`show resting 120000 ${REST_ACTIVITY_URL}`, 'end'])
  })

  it('never throws, and tries again after a native failure', async () => {
    const fail = { on: true }
    const { calls, activity } = fake(fail)
    await expect(activity.sync(running())).resolves.toBeUndefined()
    fail.on = false
    await activity.sync(running())
    expect(calls).toEqual([`show resting 90000 ${REST_ACTIVITY_URL}`])
  })

  it('keeps the order of changes made while a call is in flight', async () => {
    const { calls, activity } = fake()
    void activity.sync(running())
    void activity.sync(restActivityContent(rest(null, 60_000), session, NOW))
    await activity.sync(null)
    expect(calls.map((call) => call.split(' ').slice(0, 2).join(' '))).toEqual([
      'show resting',
      'show paused',
      'end',
    ])
  })
})
