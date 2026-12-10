// WHOOP over the owner API (session only). The server holds the WHOOP tokens; the phone asks
// for status, opens the authorize URL in the browser, finishes the connect from the
// mvpgym://whoop/complete link with its own session, and reads per-day numbers.
import { isoAtOffset } from '@gym-next/core'
import type { Api, ApiResult } from '../../api/api-client.ts'
import { failureWords, type Outcome } from '../../api/api-words.ts'
import {
  type ReadinessSignals,
  type ReadinessView,
  readinessFrom,
  readinessSignals,
  readinessView,
} from '../readiness/readiness-model.ts'

/** Server codes the WHOOP routes answer, in plain words (F1: no raw codes on screen). */
const WHOOP_WORDS: Readonly<Record<string, string>> = {
  whoop_unavailable: "WHOOP isn't answering right now. Try again later.",
  whoop_misconfigured: 'WHOOP refused this server’s app settings. Check them on the server.',
  whoop_not_configured: 'WHOOP is not set up on your server.',
  whoop_not_allowed: 'WHOOP is not enabled for this account.',
  invalid_state:
    'That WHOOP link expired, was already used, or was started on another account. Tap Connect WHOOP again.',
  whoop_exchange_failed: "WHOOP didn't accept the sign-in. Tap Connect WHOOP again.",
}

/** WHOOP's own words for a WHOOP route's failure; the shared words otherwise. */
export function whoopFailure(result: Exclude<ApiResult, { kind: 'ok' }>): string {
  return (
    (result.kind === 'refused' && result.code !== null && WHOOP_WORDS[result.code]) ||
    failureWords(result)
  )
}

const listeners = new Set<() => void>()

/** Both WHOOP cards refresh when a connect finishes or a disconnect lands. */
export function onWhoopChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function whoopChanged(): void {
  for (const listener of [...listeners]) listener()
}

export type WhoopStatus =
  /** `connected`: tokens are stored. `allowed`: this login may connect and read WHOOP. */
  | { kind: 'ok'; connected: boolean; configured: boolean; allowed: boolean }
  | { kind: 'failed'; message: string }

export async function whoopStatus(api: Api): Promise<WhoopStatus> {
  const result = await api.get('/v1/whoop/status')
  if (result.kind !== 'ok') return { kind: 'failed', message: whoopFailure(result) }
  const body = result.body as {
    connected?: unknown
    configured?: unknown
    allowed?: unknown
  } | null
  return {
    kind: 'ok',
    connected: body?.connected === true,
    configured: body?.configured === true,
    allowed: body?.allowed === true,
  }
}

export interface WhoopCardView {
  value: string
  note: string | null
  action: 'connect' | 'disconnect' | null
}

/**
 * What Settings shows. Disconnect is offered whenever tokens are stored, even for a login taken
 * out of WHOOP_ALLOWED_LOGINS, so the owner can still revoke and delete them.
 */
export function whoopCardView(status: WhoopStatus | null): WhoopCardView {
  if (status === null) return { value: 'Checking…', note: null, action: null }
  if (status.kind === 'failed') return { value: 'Unknown', note: status.message, action: null }
  if (!status.configured)
    return { value: 'Not set up', note: 'WHOOP is not set up on your server.', action: null }
  if (status.connected)
    return {
      value: 'Connected',
      note: status.allowed
        ? null
        : 'WHOOP is no longer turned on for this account. Disconnect to remove its access.',
      action: 'disconnect',
    }
  if (!status.allowed)
    return {
      value: 'Not available',
      note: 'WHOOP is not turned on for this account on your server.',
      action: null,
    }
  return {
    value: 'Not connected',
    note: 'Shows recovery, sleep and strain on Today. Agents never see WHOOP data.',
    action: 'connect',
  }
}

/**
 * Only WHOOP's own authorize page is ever opened, whatever the server sends. A pattern, not
 * `URL`: React Native's `URL` lacks most getters.
 */
export function isWhoopAuthorizeUrl(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 4096 &&
    /^https:\/\/api\.prod\.whoop\.com\/oauth\/oauth2\/auth\?[A-Za-z0-9\-._~%&=+]*$/.test(value)
  )
}

/** Asks the server for a one-use authorize URL and hands it to the browser. */
export async function startWhoopConnect(
  api: Api,
  open: (url: string) => Promise<unknown>,
): Promise<Outcome> {
  const result = await api.post('/v1/whoop/connect')
  if (result.kind !== 'ok') return { kind: 'failed', message: whoopFailure(result) }
  const url = (result.body as { url?: unknown } | null)?.url
  if (!isWhoopAuthorizeUrl(url))
    return { kind: 'failed', message: 'The server sent an unexpected WHOOP link.' }
  try {
    await open(url)
  } catch {
    return { kind: 'failed', message: "Couldn't open the browser for WHOOP." }
  }
  return { kind: 'done' }
}

export async function disconnectWhoop(api: Api): Promise<Outcome> {
  const result = await api.post('/v1/whoop/disconnect')
  if (result.kind !== 'ok') return { kind: 'failed', message: whoopFailure(result) }
  whoopChanged()
  return { kind: 'done' }
}

const CODE = /^[A-Za-z0-9._~-]{1,2048}$/
const STATE = /^[A-Za-z0-9_-]{43}$/
const COMPLETE_PREFIX = 'mvpgym://whoop/complete?'

/** The code and state from `mvpgym://whoop/complete?code=…&state=…`, or null for anything else. */
export function parseCompleteLink(url: unknown): { code: string; state: string } | null {
  if (typeof url !== 'string' || url.length > 4096 || !url.startsWith(COMPLETE_PREFIX)) return null
  const fields = new Map<string, string>()
  for (const pair of url.slice(COMPLETE_PREFIX.length).split('&')) {
    const at = pair.indexOf('=')
    if (at < 0) return null
    const name = pair.slice(0, at)
    if ((name !== 'code' && name !== 'state') || fields.has(name)) return null
    try {
      fields.set(name, decodeURIComponent(pair.slice(at + 1)))
    } catch {
      return null
    }
  }
  const code = fields.get('code')
  const state = fields.get('state')
  if (code === undefined || state === undefined || !CODE.test(code) || !STATE.test(state))
    return null
  return { code, state }
}

/**
 * Finishes a connect from the completion link with this phone's session. null: not a completion
 * link, or one already handled (a launch URL is reported again on every `getInitialURL`).
 */
export async function completeWhoopLink(
  api: Api,
  url: unknown,
  handled: Set<string>,
): Promise<Outcome | null> {
  const link = parseCompleteLink(url)
  if (link === null || handled.has(link.state)) return null
  // Held while in flight (the launch URL and the url event can report it together) and kept once
  // it succeeds; any failure releases it, so tapping the page's link again retries.
  handled.add(link.state)
  const result = await api.post('/v1/whoop/complete', link)
  if (result.kind !== 'ok') {
    handled.delete(link.state)
    return { kind: 'failed', message: whoopFailure(result) }
  }
  whoopChanged()
  return { kind: 'done' }
}

export interface WhoopDay {
  date: string
  recoveryScore: number | null
  hrvMs: number | null
  restingHr: number | null
  sleepPerformance: number | null
  sleepHours: number | null
  strain: number | null
}

const DASH = '—'
const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

/** Today and yesterday as YYYY-MM-DD on the device's clock. */
export function localDays(
  nowMs: number,
  offsetMinutes: number,
): { today: string; yesterday: string } {
  return {
    today: isoAtOffset(nowMs, offsetMinutes).slice(0, 10),
    yesterday: isoAtOffset(nowMs - 24 * 60 * 60 * 1000, offsetMinutes).slice(0, 10),
  }
}

function parseDays(body: unknown): WhoopDay[] {
  const list = (body as { days?: unknown } | null)?.days
  return (Array.isArray(list) ? list : []).flatMap((value): WhoopDay[] => {
    const d = value as Record<string, unknown> | null
    if (typeof d?.date !== 'string') return []
    return [
      {
        date: d.date,
        recoveryScore: num(d.recoveryScore),
        hrvMs: num(d.hrvMs),
        restingHr: num(d.restingHr),
        sleepPerformance: num(d.sleepPerformance),
        sleepHours: num(d.sleepHours),
        strain: num(d.strain),
      },
    ]
  })
}

export interface WhoopTodayLines {
  recovery: string
  sleep: string
  strain: string
}

/** Today's recovery and sleep, yesterday's finished strain; "—" for anything missing. */
export function whoopTodayLines(
  days: readonly WhoopDay[],
  today: string,
  yesterday: string,
): WhoopTodayLines {
  const now = days.find((d) => d.date === today)
  const before = days.find((d) => d.date === yesterday)
  const hours = now?.sleepHours ?? null
  const performance = now?.sleepPerformance ?? null
  const sleepParts = [
    hours === null ? null : `${hours.toFixed(1)} h`,
    performance === null ? null : `${Math.round(performance)}%`,
  ].filter((part) => part !== null)
  const recovery = now?.recoveryScore ?? null
  const strain = before?.strain ?? null
  return {
    recovery: recovery === null ? DASH : `${Math.round(recovery)}%`,
    sleep: sleepParts.length === 0 ? DASH : sleepParts.join(' · '),
    strain: strain === null ? DASH : strain.toFixed(1),
  }
}

export type WhoopToday =
  /** WHOOP is off on the server, not connected, or the status could not be read. */
  | { kind: 'hidden' }
  | {
      kind: 'ok'
      lines: WhoopTodayLines
      readiness: ReadinessView
      /** For the coach's readiness rule; held in the card's state like the rest, never stored. */
      signals: ReadinessSignals
    }
  | { kind: 'failed'; message: string }

export async function loadWhoopToday(
  api: Api,
  days: { today: string; yesterday: string },
): Promise<WhoopToday> {
  const status = await whoopStatus(api)
  if (status.kind !== 'ok' || !status.configured || !status.allowed || !status.connected)
    return { kind: 'hidden' }
  // One read serves today's numbers and the weeks the HRV range needs. Nothing is stored.
  const result = await api.get(`/v1/whoop/days?from=${readinessFrom(days.today)}&to=${days.today}`)
  if (result.kind === 'refused' && result.code === 'whoop_not_connected') return { kind: 'hidden' }
  if (result.kind !== 'ok')
    return {
      kind: 'failed',
      message:
        result.kind === 'offline'
          ? "WHOOP didn't load. It will try again next time you open the app."
          : whoopFailure(result),
    }
  const read = parseDays(result.body)
  return {
    kind: 'ok',
    lines: whoopTodayLines(read, days.today, days.yesterday),
    readiness: readinessView(read, days.today),
    signals: readinessSignals(read, days.today),
  }
}
