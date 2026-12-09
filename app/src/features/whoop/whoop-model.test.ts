import { describe, expect, it } from 'vitest'
import type { ApiResult } from '../../api/api-client.ts'
import { fakeApi } from '../../test-support/fake-api.ts'
import {
  completeWhoopLink,
  disconnectWhoop,
  isWhoopAuthorizeUrl,
  loadWhoopToday,
  localDays,
  onWhoopChange,
  parseCompleteLink,
  startWhoopConnect,
  type WhoopDay,
  whoopCardView,
  whoopFailure,
  whoopStatus,
  whoopTodayLines,
} from './whoop-model.ts'

const AUTHORIZE =
  'https://api.prod.whoop.com/oauth/oauth2/auth?client_id=abc&redirect_uri=https%3A%2F%2Fgym.example.test%2Fv1%2Fwhoop%2Fcallback&response_type=code&scope=read%3Asleep+offline&state=Ab_-9'
const status = (connected: boolean, configured = true, allowed = configured) => ({
  kind: 'ok' as const,
  status: 200,
  body: { connected, configured, allowed },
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
      allowed: true,
    })
    expect(
      await whoopStatus(fakeApi({ 'GET /v1/whoop/status': status(true, true, false) })),
    ).toEqual({ kind: 'ok', connected: true, configured: true, allowed: false })
    expect(
      await whoopStatus(
        fakeApi({
          'GET /v1/whoop/status': { kind: 'ok', status: 200, body: { connected: 'yes' } },
        }),
      ),
    ).toEqual({ kind: 'ok', connected: false, configured: false, allowed: false })
    expect(
      await whoopStatus(fakeApi({ 'GET /v1/whoop/status': { kind: 'offline' } })),
    ).toMatchObject({ kind: 'failed' })
  })

  it('offers Disconnect whenever tokens are stored, even for a login no longer allowed', () => {
    const ok = (connected: boolean, configured: boolean, allowed: boolean) =>
      whoopCardView({ kind: 'ok', connected, configured, allowed })
    expect(whoopCardView(null)).toEqual({ value: 'Checking…', note: null, action: null })
    expect(whoopCardView({ kind: 'failed', message: 'Nope.' })).toEqual({
      value: 'Unknown',
      note: 'Nope.',
      action: null,
    })
    expect(ok(false, false, false)).toEqual({
      value: 'Not set up',
      note: 'WHOOP is not set up on your server.',
      action: null,
    })
    expect(ok(false, true, false)).toEqual({
      value: 'Not available',
      note: 'WHOOP is not turned on for this account on your server.',
      action: null,
    })
    expect(ok(false, true, true)).toMatchObject({ value: 'Not connected', action: 'connect' })
    expect(ok(true, true, true)).toEqual({ value: 'Connected', note: null, action: 'disconnect' })
    expect(ok(true, true, false)).toEqual({
      value: 'Connected',
      note: 'WHOOP is no longer turned on for this account. Disconnect to remove its access.',
      action: 'disconnect',
    })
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
    for (const answer of [
      status(false),
      status(true, false),
      status(true, true, false),
      { kind: 'offline' as const },
    ]) {
      const api = fakeApi({ 'GET /v1/whoop/status': answer })
      expect(await loadWhoopToday(api, dates)).toEqual({ kind: 'hidden' })
      expect(api.calls).toHaveLength(1)
    }
    const gone = fakeApi({
      'GET /v1/whoop/status': status(true),
      'GET /v1/whoop/days?from=2026-11-07&to=2026-12-07': {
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
      'GET /v1/whoop/days?from=2026-11-07&to=2026-12-07': {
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
    // One request covers today's numbers and the 31 days the HRV range needs; nothing is stored.
    expect(await loadWhoopToday(api, { today: '2026-12-07', yesterday: '2026-12-06' })).toEqual({
      kind: 'ok',
      lines: { recovery: '—', sleep: '6.5 h', strain: '11.0' },
      readiness: expect.objectContaining({ headline: 'HRV range is not ready yet' }),
      // What the coach's readiness rule reads: the band is unknown, last night was 6.5 hours.
      signals: { hrv: 'unknown', sleepHours: 6.5 },
    })
    expect(api.calls.map((call) => call.path)).toEqual([
      '/v1/whoop/status',
      '/v1/whoop/days?from=2026-11-07&to=2026-12-07',
    ])
    const down = fakeApi({ 'GET /v1/whoop/status': status(true) })
    expect(
      await loadWhoopToday(down, { today: '2026-12-07', yesterday: '2026-12-06' }),
    ).toMatchObject({ kind: 'failed' })
  })
})

const STATE = `${'A'.repeat(20)}_-${'b'.repeat(21)}`
const LINK = `mvpgym://whoop/complete?code=ory_ac_x.y-1~&state=${STATE}`

describe('WHOOP completion link', () => {
  it('reads only a well-formed completion link', () => {
    expect(parseCompleteLink(LINK)).toEqual({ code: 'ory_ac_x.y-1~', state: STATE })
    expect(parseCompleteLink(`mvpgym://whoop/complete?state=${STATE}&code=c%2Dd`)).toEqual({
      code: 'c-d',
      state: STATE,
    })
    for (const bad of [
      null,
      'https://evil.test/?code=a&state=b',
      `mvpgym://whoop/other?code=a&state=${STATE}`,
      'mvpgym://whoop/complete?code=a',
      'mvpgym://whoop/complete?code=a&state=short',
      `mvpgym://whoop/complete?code=a&code=b&state=${STATE}`,
      `mvpgym://whoop/complete?code=a%20b&state=${STATE}`,
      `mvpgym://whoop/complete?code=%E0%A4%A&state=${STATE}`,
      `mvpgym://whoop/complete?code=a&state=${STATE}&extra=1`,
      `mvpgym://whoop/complete?code=&state=${STATE}`,
    ])
      expect(parseCompleteLink(bad), String(bad)).toBeNull()
  })

  it('finishes the connect with the session, once per state, and announces the change', async () => {
    const api = fakeApi({
      'POST /v1/whoop/complete': { kind: 'ok', status: 200, body: { connected: true } },
    })
    const handled = new Set<string>()
    let changes = 0
    const off = onWhoopChange(() => {
      changes += 1
    })
    expect(await completeWhoopLink(api, LINK, handled)).toEqual({ kind: 'done' })
    expect(api.calls).toEqual([
      {
        method: 'POST',
        path: '/v1/whoop/complete',
        body: { code: 'ory_ac_x.y-1~', state: STATE },
      },
    ])
    expect(changes).toBe(1)
    // The same link again (getInitialURL on a remount) is ignored.
    expect(await completeWhoopLink(api, LINK, handled)).toBeNull()
    // Anything that is not a completion link is not ours.
    expect(await completeWhoopLink(api, 'mvpgym://elsewhere', handled)).toBeNull()
    off()
    expect(api.calls).toHaveLength(1)
  })

  it('lets the same link be tried again after a failed post, but never posts it twice at once', async () => {
    const handled = new Set<string>()
    const offline = fakeApi({ 'POST /v1/whoop/complete': { kind: 'offline' } })
    expect(await completeWhoopLink(offline, LINK, handled)).toMatchObject({ kind: 'failed' })
    const refused = fakeApi({
      'POST /v1/whoop/complete': { kind: 'refused', status: 401, code: 'unauthorized' },
    })
    expect(await completeWhoopLink(refused, LINK, handled)).toMatchObject({ kind: 'failed' })

    let release: (value: ApiResult) => void = () => {}
    const slow = fakeApi({
      'POST /v1/whoop/complete': () => ({ kind: 'ok', status: 200, body: { connected: true } }),
    })
    const gate = new Promise<ApiResult>((resolve) => {
      release = resolve
    })
    const gated = {
      ...slow,
      post: (path: string, body?: unknown) => slow.post(path, body).then(() => gate),
    }
    const first = completeWhoopLink(gated, LINK, handled)
    // The launch URL and the url event can report the same link together: one post only.
    expect(await completeWhoopLink(gated, LINK, handled)).toBeNull()
    release({ kind: 'ok', status: 200, body: { connected: true } })
    expect(await first).toEqual({ kind: 'done' })
    expect(slow.calls).toHaveLength(1)
    // Once it succeeded, the link is done.
    expect(await completeWhoopLink(slow, LINK, handled)).toBeNull()
    expect(slow.calls).toHaveLength(1)
  })

  it('explains a refused completion in WHOOP words', async () => {
    const refused = (code: string, status = 400) =>
      fakeApi({ 'POST /v1/whoop/complete': { kind: 'refused', status, code } })
    expect(await completeWhoopLink(refused('invalid_state'), LINK, new Set())).toEqual({
      kind: 'failed',
      message:
        'That WHOOP link expired, was already used, or was started on another account. Tap Connect WHOOP again.',
    })
    expect(await completeWhoopLink(refused('whoop_exchange_failed', 502), LINK, new Set())).toEqual(
      {
        kind: 'failed',
        message: "WHOOP didn't accept the sign-in. Tap Connect WHOOP again.",
      },
    )
  })
})

describe('WHOOP errors', () => {
  it('names WHOOP server errors instead of saying the server is unreachable', async () => {
    const refused = (code: string, status: number) => ({ kind: 'refused' as const, status, code })
    expect(whoopFailure(refused('whoop_unavailable', 502))).toBe(
      "WHOOP isn't answering right now. Try again later.",
    )
    expect(whoopFailure(refused('whoop_misconfigured', 503))).toBe(
      'WHOOP refused this server’s app settings. Check them on the server.',
    )
    expect(whoopFailure(refused('whoop_not_configured', 503))).toBe(
      'WHOOP is not set up on your server.',
    )
    expect(whoopFailure(refused('whoop_not_allowed', 403))).toBe(
      'WHOOP is not enabled for this account.',
    )
    expect(whoopFailure({ kind: 'offline' })).toBe(
      "Can't reach the server. Try again when you're online.",
    )
    const api = fakeApi({
      'GET /v1/whoop/status': status(true),
      'GET /v1/whoop/days?from=2026-11-07&to=2026-12-07': refused('whoop_unavailable', 502),
    })
    expect(await loadWhoopToday(api, { today: '2026-12-07', yesterday: '2026-12-06' })).toEqual({
      kind: 'failed',
      message: "WHOOP isn't answering right now. Try again later.",
    })
    const connect = fakeApi({ 'POST /v1/whoop/connect': refused('whoop_not_allowed', 403) })
    expect(await startWhoopConnect(connect, async () => {})).toEqual({
      kind: 'failed',
      message: 'WHOOP is not enabled for this account.',
    })
  })
})
