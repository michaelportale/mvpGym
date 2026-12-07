// WHOOP over the owner API (session only). The server holds the WHOOP tokens; the phone only
// asks for status, opens the authorize URL in the browser, and reads per-day numbers.
import { isoAtOffset } from '@gym-next/core'
import type { Api } from '../../api/api-client.ts'
import { failureWords, type Outcome } from '../../api/api-words.ts'

export type WhoopStatus =
  | { kind: 'ok'; connected: boolean; configured: boolean }
  | { kind: 'failed'; message: string }

export async function whoopStatus(api: Api): Promise<WhoopStatus> {
  const result = await api.get('/v1/whoop/status')
  if (result.kind !== 'ok') return { kind: 'failed', message: failureWords(result) }
  const body = result.body as { connected?: unknown; configured?: unknown } | null
  return { kind: 'ok', connected: body?.connected === true, configured: body?.configured === true }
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
  if (result.kind !== 'ok') return { kind: 'failed', message: failureWords(result) }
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
  return result.kind === 'ok' ? { kind: 'done' } : { kind: 'failed', message: failureWords(result) }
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
  { kind: 'hidden' } | { kind: 'ok'; lines: WhoopTodayLines } | { kind: 'failed'; message: string }

export async function loadWhoopToday(
  api: Api,
  days: { today: string; yesterday: string },
): Promise<WhoopToday> {
  const status = await whoopStatus(api)
  if (status.kind !== 'ok' || !status.configured || !status.connected) return { kind: 'hidden' }
  const result = await api.get(`/v1/whoop/days?from=${days.yesterday}&to=${days.today}`)
  if (result.kind === 'refused' && result.code === 'whoop_not_connected') return { kind: 'hidden' }
  if (result.kind !== 'ok')
    return {
      kind: 'failed',
      message:
        result.kind === 'offline'
          ? "WHOOP didn't load. It will try again next time you open the app."
          : failureWords(result),
    }
  return { kind: 'ok', lines: whoopTodayLines(parseDays(result.body), days.today, days.yesterday) }
}
