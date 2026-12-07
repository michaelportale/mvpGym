import { describe, expect, it } from 'vitest'
import { fakeApi } from '../../test-support/fake-api.ts'
import {
  disconnectWhoop,
  isWhoopAuthorizeUrl,
  loadWhoopToday,
  localDays,
  startWhoopConnect,
  type WhoopDay,
  whoopStatus,
  whoopTodayLines,
} from './whoop-model.ts'

const AUTHORIZE =
  'https://api.prod.whoop.com/oauth/oauth2/auth?client_id=abc&redirect_uri=https%3A%2F%2Fgym.example.test%2Fv1%2Fwhoop%2Fcallback&response_type=code&scope=read%3Asleep+offline&state=Ab_-9'
const status = (connected: boolean, configured = true) => ({
  kind: 'ok' as const,
  status: 200,
  body: { connected, configured },
})
const day = (date: string, values: Partial<WhoopDay> = {}): WhoopDay => ({
  date,
  recoveryScore: null,
  hrvMs: null,
  restingHr: null,
  sleepPerformance: null,
  sleepHours: null,
  strain: null,
  ...values,
})

describe('WHOOP connection', () => {
  it('reads the status, treating anything unexpected as not connected', async () => {
    expect(await whoopStatus(fakeApi({ 'GET /v1/whoop/status': status(true) }))).toEqual({
      kind: 'ok',
      connected: true,
      configured: true,
    })
    expect(
      await whoopStatus(
        fakeApi({
          'GET /v1/whoop/status': { kind: 'ok', status: 200, body: { connected: 'yes' } },
        }),
      ),
    ).toEqual({ kind: 'ok', connected: false, configured: false })
    expect(
      await whoopStatus(fakeApi({ 'GET /v1/whoop/status': { kind: 'offline' } })),
    ).toMatchObject({ kind: 'failed' })
  })

  it('opens only WHOOP’s own authorize page', async () => {
    expect(isWhoopAuthorizeUrl(AUTHORIZE)).toBe(true)
    for (const bad of [
      null,
      'http://api.prod.whoop.com/oauth/oauth2/auth?state=x',
      'https://api.prod.whoop.com.evil.test/oauth/oauth2/auth?state=x',
      'https://evil.test/?https://api.prod.whoop.com/oauth/oauth2/auth?',
      'https://user@api.prod.whoop.com/oauth/oauth2/auth?state=x',
      'https://api.prod.whoop.com/oauth/oauth2/auth?state=x#frag',
      'https://api.prod.whoop.com/other?state=x',
      'javascript:alert(1)',
    ])
      expect(isWhoopAuthorizeUrl(bad), String(bad)).toBe(false)

    const opened: string[] = []
    const open = async (url: string) => {
      opened.push(url)
    }
    const ok = fakeApi({
      'POST /v1/whoop/connect': { kind: 'ok', status: 200, body: { url: AUTHORIZE } },
    })
    expect(await startWhoopConnect(ok, open)).toEqual({ kind: 'done' })
    expect(opened).toEqual([AUTHORIZE])

    const evil = fakeApi({
      'POST /v1/whoop/connect': { kind: 'ok', status: 200, body: { url: 'https://evil.test/' } },
    })
    expect(await startWhoopConnect(evil, open)).toMatchObject({ kind: 'failed' })
    expect(opened).toHaveLength(1)

    const refused = await startWhoopConnect(
      fakeApi({ 'POST /v1/whoop/connect': { kind: 'ok', status: 200, body: { url: AUTHORIZE } } }),
      () => Promise.reject(new Error('no browser')),
    )
    expect(refused).toMatchObject({ kind: 'failed' })
  })

  it('disconnects', async () => {
    const api = fakeApi({ 'POST /v1/whoop/disconnect': { kind: 'ok', status: 204, body: null } })
    expect(await disconnectWhoop(api)).toEqual({ kind: 'done' })
    expect(await disconnectWhoop(fakeApi({}))).toMatchObject({ kind: 'failed' })
  })
})

describe('WHOOP on Today', () => {
  it('uses the device’s local today and yesterday', () => {
    const ms = Date.parse('2026-12-07T03:00:00.000Z')
    expect(localDays(ms, -300)).toEqual({ today: '2026-12-06', yesterday: '2026-12-05' })
    expect(localDays(ms, 60)).toEqual({ today: '2026-12-07', yesterday: '2026-12-06' })
  })

  it('shows today’s recovery and sleep and yesterday’s strain, with a dash for missing', () => {
    const days = [
      day('2026-12-06', { strain: 13.64, recoveryScore: 90 }),
      day('2026-12-07', { recoveryScore: 0, sleepHours: 7.25, sleepPerformance: 88.4, strain: 2 }),
    ]
    expect(whoopTodayLines(days, '2026-12-07', '2026-12-06')).toEqual({
      recovery: '0%',
      sleep: '7.3 h · 88%',
      strain: '13.6',
    })
    expect(
      whoopTodayLines([day('2026-12-07', { sleepPerformance: 70 })], '2026-12-07', '2026-12-06'),
    ).toEqual({
      recovery: '—',
      sleep: '70%',
      strain: '—',
    })
    expect(whoopTodayLines([], '2026-12-07', '2026-12-06')).toEqual({
      recovery: '—',
      sleep: '—',
      strain: '—',
    })
  })

  it('is hidden unless WHOOP is set up and connected', async () => {
    const dates = { today: '2026-12-07', yesterday: '2026-12-06' }
    for (const answer of [status(false), status(true, false), { kind: 'offline' as const }]) {
      const api = fakeApi({ 'GET /v1/whoop/status': answer })
      expect(await loadWhoopToday(api, dates)).toEqual({ kind: 'hidden' })
      expect(api.calls).toHaveLength(1)
    }
    const gone = fakeApi({
      'GET /v1/whoop/status': status(true),
      'GET /v1/whoop/days?from=2026-12-06&to=2026-12-07': {
        kind: 'refused',
        status: 409,
        code: 'whoop_not_connected',
      },
    })
    expect(await loadWhoopToday(gone, dates)).toEqual({ kind: 'hidden' })
  })

  it('loads the two days and drops malformed values', async () => {
    const api = fakeApi({
      'GET /v1/whoop/status': status(true),
      'GET /v1/whoop/days?from=2026-12-06&to=2026-12-07': {
        kind: 'ok',
        status: 200,
        body: {
          days: [
            { date: '2026-12-06', strain: 11 },
            { date: '2026-12-07', recoveryScore: '64', sleepHours: 6.5 },
            { nope: true },
          ],
        },
      },
    })
    expect(await loadWhoopToday(api, { today: '2026-12-07', yesterday: '2026-12-06' })).toEqual({
      kind: 'ok',
      lines: { recovery: '—', sleep: '6.5 h', strain: '11.0' },
    })
    const down = fakeApi({ 'GET /v1/whoop/status': status(true) })
    expect(
      await loadWhoopToday(down, { today: '2026-12-07', yesterday: '2026-12-06' }),
    ).toMatchObject({ kind: 'failed' })
  })
})
