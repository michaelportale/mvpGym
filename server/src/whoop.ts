import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { recordAudit } from './audit.ts'
import { transaction } from './db.ts'
import { HttpError } from './http.ts'
import { WHOOP_CODE, WHOOP_STATE } from './wire.ts'

// WHOOP connection (owner session only; no agent token scope reaches it). Tokens live encrypted
// in `whoop_tokens`; the server never logs or returns them, and never echoes WHOOP error bodies.

export const WHOOP_AUTHORIZE_URL = 'https://api.prod.whoop.com/oauth/oauth2/auth'
export const WHOOP_TOKEN_URL = 'https://api.prod.whoop.com/oauth/oauth2/token'
export const WHOOP_API = 'https://api.prod.whoop.com/developer/v2/'
export const WHOOP_SCOPES = [
  'read:sleep',
  'read:recovery',
  'read:cycles',
  'read:workout',
  'offline',
] as const
const WHOOP_ENV = [
  'WHOOP_CLIENT_ID',
  'WHOOP_CLIENT_SECRET',
  'WHOOP_REDIRECT_URI',
  'MVPGYM_VAULT_KEY',
] as const
/** The vault key's name before the mvpGym rename; still read so a host not yet migrated keeps WHOOP on. */
const LEGACY_VAULT_KEY = 'GYM_NEXT_VAULT_KEY'

function whoopEnv(env: Record<string, string | undefined>, name: (typeof WHOOP_ENV)[number]) {
  return name === 'MVPGYM_VAULT_KEY' ? env[name] || env[LEGACY_VAULT_KEY] : env[name]
}

const STATE_MS = 10 * 60 * 1000
const STATES_PER_USER = 5
const MAX_STATES = 1000
/** Refresh when the access token has less than this left. */
const REFRESH_EARLY_MS = 60_000
const UPSTREAM_TIMEOUT_MS = 10_000
const MAX_UPSTREAM_BYTES = 1024 * 1024
const MAX_PAGES = 20
const PAGE_SIZE = 25
export const MAX_DAYS = 31
const DAY_MS = 24 * 60 * 60 * 1000

/** The app's URL scheme: the callback page hands the code and state back to the app here. */
export const APP_COMPLETE_URL = 'mvpgym://whoop/complete'

/** A `fetch`-shaped transport, injected so tests talk to a fake WHOOP. */
export type WhoopTransport = (url: string, init: RequestInit) => Promise<Response>

export interface WhoopConfig {
  clientId: string
  clientSecret: string
  redirectUri: string
  vaultKey: Buffer
  /** Lower-case logins that may connect WHOOP (`WHOOP_ALLOWED_LOGINS`); null means every account. */
  allowedLogins?: ReadonlySet<string> | null
}

export interface WhoopOptions {
  /** null: WHOOP routes answer 503 `whoop_not_configured`; everything else works. */
  config: WhoopConfig | null
  transport?: WhoopTransport
  now?: () => number
}

// ---- Configuration ---------------------------------------------------------------------------

/** 32 random bytes as standard base64 (what `openssl rand -base64 32` prints). */
export function parseVaultKey(value: string): Buffer {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    throw new RangeError('MVPGYM_VAULT_KEY must be 32 bytes, base64')
  }
  const key = Buffer.from(value, 'base64')
  if (key.length !== 32) throw new RangeError('MVPGYM_VAULT_KEY must be 32 bytes, base64')
  return key
}

/** First 8 hex characters of SHA-256(key): names the key without revealing it. */
export function vaultKeyId(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 8)
}

/** `WHOOP_ALLOWED_LOGINS`: comma-separated logins; unset or empty means every account. */
export function parseAllowedLogins(value: string | undefined): ReadonlySet<string> | null {
  const logins = (value ?? '')
    .split(',')
    .map((login) => login.trim().toLowerCase())
    .filter((login) => login !== '')
  if (logins.length === 0) return null
  for (const login of logins)
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(login))
      throw new RangeError('WHOOP_ALLOWED_LOGINS must be comma-separated logins')
  return new Set(logins)
}

/**
 * WHOOP settings from the environment. Incomplete settings give null (WHOOP off) and name the
 * missing variables; complete settings with a malformed key, redirect URI or login list throw at
 * startup.
 */
export function whoopConfigFrom(env: Record<string, string | undefined>): {
  config: WhoopConfig | null
  missing: string[]
} {
  const missing = WHOOP_ENV.filter((name) => !whoopEnv(env, name))
  if (missing.length > 0) return { config: null, missing }
  const redirectUri = String(env.WHOOP_REDIRECT_URI)
  let url: URL
  try {
    url = new URL(redirectUri)
  } catch {
    throw new RangeError('WHOOP_REDIRECT_URI must be an absolute URL')
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    !url.pathname.endsWith('/v1/whoop/callback')
  ) {
    throw new RangeError('WHOOP_REDIRECT_URI must be an https URL ending in /v1/whoop/callback')
  }
  return {
    config: {
      clientId: String(env.WHOOP_CLIENT_ID),
      clientSecret: String(env.WHOOP_CLIENT_SECRET),
      redirectUri,
      vaultKey: parseVaultKey(String(whoopEnv(env, 'MVPGYM_VAULT_KEY'))),
      allowedLogins: parseAllowedLogins(env.WHOOP_ALLOWED_LOGINS),
    },
    missing: [],
  }
}

/**
 * `whoopConfigFrom`, then removes the client secret and vault key from `env` (the live
 * `process.env` in main), so child processes never inherit them. It does not hide them from
 * `ps eww` or `/proc/<pid>/environ`: those show the environment the process started with.
 */
export function takeWhoopConfig(env: Record<string, string | undefined>) {
  try {
    return whoopConfigFrom(env)
  } finally {
    delete env.WHOOP_CLIENT_SECRET
    delete env.MVPGYM_VAULT_KEY
    delete env[LEGACY_VAULT_KEY]
  }
}

// ---- Token vault -----------------------------------------------------------------------------

export interface WhoopSecret {
  access: string
  refresh: string
  scope: string
}

export interface SealedSecret {
  nonce: Uint8Array
  ciphertext: Uint8Array
  tag: Uint8Array
  keyId: string
}

/** AES-256-GCM with a fresh 12-byte nonce; the user id is the AAD, so rows cannot be swapped. */
export function sealSecret(key: Buffer, userId: string, secret: WhoopSecret): SealedSecret {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from(userId, 'utf8'))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(secret), 'utf8'), cipher.final()])
  return { nonce, ciphertext, tag: cipher.getAuthTag(), keyId: vaultKeyId(key) }
}

/** The secret, or null when the key is different or the row was altered. */
export function openSecret(key: Buffer, userId: string, sealed: SealedSecret): WhoopSecret | null {
  if (sealed.keyId !== vaultKeyId(key) || sealed.nonce.length !== 12 || sealed.tag.length !== 16)
    return null
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.nonce, { authTagLength: 16 })
    decipher.setAAD(Buffer.from(userId, 'utf8'))
    decipher.setAuthTag(sealed.tag)
    const text = Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]).toString(
      'utf8',
    )
    const value = JSON.parse(text) as Partial<WhoopSecret> | null
    if (
      typeof value?.access !== 'string' ||
      typeof value.refresh !== 'string' ||
      typeof value.scope !== 'string'
    )
      return null
    return { access: value.access, refresh: value.refresh, scope: value.scope }
  } catch {
    return null
  }
}

// ---- Day join (pure) -------------------------------------------------------------------------

export interface WhoopDay {
  date: string
  recoveryScore: number | null
  hrvMs: number | null
  restingHr: number | null
  sleepPerformance: number | null
  sleepHours: number | null
  strain: number | null
}

type Rec = Record<string, unknown>
export interface WhoopRecords {
  cycles: Rec[]
  recoveries: Rec[]
  sleeps: Rec[]
}

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null
const obj = (value: unknown): Rec | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Rec) : null
/** A record's score, only once WHOOP has scored it. */
const scoreOf = (record: Rec | undefined): Rec | null =>
  record?.score_state === 'SCORED' ? obj(record.score) : null
const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places

/** The calendar date of `iso` at a WHOOP offset such as `-05:00` (`Z` is UTC). */
export function localDate(iso: unknown, offset: unknown): string | null {
  if (typeof iso !== 'string') return null
  const tz = offset === 'Z' ? '+00:00' : offset
  if (typeof tz !== 'string' || !/^[+-](0\d|1[0-4]):[0-5]\d$/.test(tz)) return null
  const minutes = (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(4))) * (tz[0] === '-' ? -1 : 1)
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? new Date(ms + minutes * 60_000).toISOString().slice(0, 10) : null
}

/**
 * One row per date in [from, to]. A cycle is joined to its recovery (by cycle id) and its main
 * sleep (the recovery's sleep id, else the cycle's first non-nap sleep), and is dated by that
 * sleep's local wake day at WHOOP's per-record offset (`fallbackOffset` when absent). Missing
 * or unscored values are null, never 0.
 */
export function joinDays(
  records: WhoopRecords,
  from: string,
  to: string,
  fallbackOffset = '+00:00',
): WhoopDay[] {
  const tagged = records.cycles.map((cycle) => {
    const recovery = records.recoveries.find((r) => r.cycle_id === cycle.id)
    const sleep =
      recovery && typeof recovery.sleep_id === 'string'
        ? records.sleeps.find((s) => s.id === recovery.sleep_id && s.nap !== true)
        : records.sleeps
            .filter((s) => s.cycle_id === cycle.id && s.nap !== true)
            .sort((a, b) => Date.parse(String(a.start)) - Date.parse(String(b.start)))[0]
    const offset = (record: Rec | undefined) =>
      typeof record?.timezone_offset === 'string' ? record.timezone_offset : undefined
    const date =
      (sleep && localDate(sleep.end, offset(sleep) ?? offset(cycle) ?? fallbackOffset)) ??
      localDate(cycle.start, offset(cycle) ?? fallbackOffset)
    return { cycle, recovery, sleep, date }
  })
  const days: WhoopDay[] = []
  for (
    let ms = Date.parse(`${from}T00:00:00Z`);
    ms <= Date.parse(`${to}T00:00:00Z`);
    ms += DAY_MS
  ) {
    const date = new Date(ms).toISOString().slice(0, 10)
    // Two cycles on one wake day (travel): the later one is the day's.
    const match = tagged
      .filter((t) => t.date === date)
      .sort((a, b) => Date.parse(String(b.cycle.start)) - Date.parse(String(a.cycle.start)))[0]
    const r = scoreOf(match?.recovery)
    const s = scoreOf(match?.sleep)
    const c = scoreOf(match?.cycle)
    const stages = obj(s?.stage_summary)
    const asleep = [
      'total_light_sleep_time_milli',
      'total_slow_wave_sleep_time_milli',
      'total_rem_sleep_time_milli',
    ].map((key) => num(stages?.[key]))
    days.push({
      date,
      recoveryScore: num(r?.recovery_score),
      hrvMs: num(r?.hrv_rmssd_milli),
      restingHr: num(r?.resting_heart_rate),
      sleepPerformance: num(s?.sleep_performance_percentage),
      sleepHours: asleep.every((v) => v !== null)
        ? round(asleep.reduce<number>((sum, v) => sum + (v ?? 0), 0) / 3_600_000, 2)
        : null,
      strain: num(c?.strain),
    })
  }
  return days
}

// ---- Workouts (pure) -------------------------------------------------------------------------

/** What a cardio session needs from a WHOOP workout, and nothing else of the record. */
export interface WhoopWorkout {
  /** WHOOP's `sport_name`, as reported. */
  sport: string
  start: string
  end: string
  strain: number | null
  avgHr: number | null
  maxHr: number | null
  /** Seconds in zones 0 to 5, or null unless WHOOP reported all six. */
  zoneS: number[] | null
}

const ZONE_KEYS = ['zero', 'one', 'two', 'three', 'four', 'five'].map(
  (zone) => `zone_${zone}_milli`,
)

/** Scored workouts with usable times, oldest first. An unscored workout reports nothing. */
export function workoutsOf(records: Rec[]): WhoopWorkout[] {
  return records
    .flatMap((record) => {
      const score = scoreOf(record)
      const start = Date.parse(String(record.start))
      const end = Date.parse(String(record.end))
      if (!score || typeof record.sport_name !== 'string' || !(end > start)) return []
      const zones = obj(score.zone_durations)
      const millis = ZONE_KEYS.map((key) => num(zones?.[key]))
      const strain = num(score.strain)
      return [
        {
          sport: record.sport_name.slice(0, 64),
          start: new Date(start).toISOString(),
          end: new Date(end).toISOString(),
          strain: strain === null ? null : round(strain, 2),
          avgHr: num(score.average_heart_rate),
          maxHr: num(score.max_heart_rate),
          zoneS: millis.every((ms) => ms !== null && ms >= 0)
            ? millis.map((ms) => Math.round((ms ?? 0) / 1000))
            : null,
        },
      ]
    })
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
}

/** `from`/`to` as YYYY-MM-DD, at most `MAX_DAYS` days inclusive; anything else is 400. */
export function dayRange(params: URLSearchParams): { from: string; to: string } {
  if ([...params.keys()].some((k) => k !== 'from' && k !== 'to'))
    throw new HttpError(400, 'invalid_input')
  const one = (name: string) => {
    const values = params.getAll(name)
    const value = values[0] ?? ''
    if (values.length !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
    const ms = Date.parse(`${value}T00:00:00Z`)
    return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value) ? ms : null
  }
  const from = one('from')
  const to = one('to')
  if (from === null || to === null || to < from || (to - from) / DAY_MS + 1 > MAX_DAYS)
    throw new HttpError(400, 'invalid_input')
  return { from: params.get('from') ?? '', to: params.get('to') ?? '' }
}

// ---- Callback page ---------------------------------------------------------------------------

const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy':
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * A fixed page. `link` (the app hand-off) is the only variable part; it is built from validated,
 * URL-encoded values and HTML-escaped. No tokens, IDs or WHOOP text ever reach it.
 */
export function sendPage(
  res: ServerResponse,
  status: number,
  message: string,
  link?: string,
): void {
  if (res.destroyed) return
  const href = link === undefined ? '' : escapeHtml(link)
  const head = link === undefined ? '' : `<meta http-equiv="refresh" content="0;url=${href}">`
  const action = link === undefined ? '' : `<p><a href="${href}">Open mvpGym to finish</a></p>`
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>mvpGym</title>${head}</head><body><p>${message}</p>${action}</body></html>`
  res.writeHead(status, { ...PAGE_HEADERS, 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

const PAGES = {
  handoff: 'Finishing in mvpGym. If it does not open, tap the link below.',
  denied: 'WHOOP was not connected. Return to mvpGym to try again.',
  invalid: 'This WHOOP link has expired or was already used. Return to mvpGym to try again.',
  unconfigured: 'WHOOP is not set up on this server.',
} as const

// ---- Service ---------------------------------------------------------------------------------

/** The body as UTF-8 text, cancelling the stream as soon as it passes `MAX_UPSTREAM_BYTES`. */
async function readCapped(res: Response): Promise<string> {
  if (Number(res.headers.get('content-length')) > MAX_UPSTREAM_BYTES) {
    await res.body?.cancel()
    throw new Error('WHOOP response too large')
  }
  if (res.body === null) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_UPSTREAM_BYTES) {
      await reader.cancel()
      throw new Error('WHOOP response too large')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

type ConnectFailure =
  | 'denied'
  | 'authorize_error'
  | 'invalid_state'
  | 'state_mismatch'
  | 'expired_state'
  | 'exchange_failed'
  | 'missing_scope'

interface PendingState {
  userId: string
  expiresAt: number
}

const notConfigured = () => new HttpError(503, 'whoop_not_configured')
const unavailable = () => new HttpError(502, 'whoop_unavailable')
const notConnected = () => new HttpError(409, 'whoop_not_connected')
const misconfigured = () => new HttpError(503, 'whoop_misconfigured')
const invalidState = () => new HttpError(400, 'invalid_state')
const exchangeFailed = () => new HttpError(502, 'whoop_exchange_failed')

/**
 * WHOOP allows the whole server 100 requests a minute and 10,000 a day, so one account gets less
 * than half of each. A month of days is about 6 requests.
 */
const ACCOUNT_CALLS = [
  { ms: 60_000, most: 40 },
  { ms: 24 * 60 * 60_000, most: 4_000 },
] as const
/** How long to leave WHOOP alone after its own 429: what it asks for, within these. */
const PAUSE_MS = 60_000
const MAX_PAUSE_MS = 10 * 60_000

export function createWhoop(db: DatabaseSync, options: WhoopOptions) {
  const { config } = options
  const transport: WhoopTransport = options.transport ?? ((url, init) => fetch(url, init))
  const now = options.now ?? Date.now
  const iso = (ms: number) => new Date(ms).toISOString()

  const findRow = db.prepare(
    'SELECT nonce, ciphertext, tag, key_id, expires_at FROM whoop_tokens WHERE user_id = ?',
  )
  const upsertRow = db.prepare(`
    INSERT INTO whoop_tokens (user_id, nonce, ciphertext, tag, key_id, expires_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET nonce = excluded.nonce, ciphertext = excluded.ciphertext,
      tag = excluded.tag, key_id = excluded.key_id, expires_at = excluded.expires_at,
      updated_at = excluded.updated_at
  `)
  // Compare-and-swap on the nonce (fresh on every write): a refresh never resurrects a deleted
  // row or overwrites a newer connection.
  const swapRow = db.prepare(`
    UPDATE whoop_tokens SET nonce = ?, ciphertext = ?, tag = ?, key_id = ?, expires_at = ?,
      updated_at = ?
    WHERE user_id = ? AND nonce = ?
  `)
  const deleteRow = db.prepare('DELETE FROM whoop_tokens WHERE user_id = ?')
  const deleteRowIf = db.prepare('DELETE FROM whoop_tokens WHERE user_id = ? AND nonce = ?')
  const findLogin = db.prepare('SELECT login FROM users WHERE id = ?')

  /** Pending authorize states, keyed by SHA-256 of the state so lookups reveal nothing. */
  const states = new Map<string, PendingState>()
  const refreshing = new Map<string, Promise<Stored>>()
  /** Raised by each connect and disconnect, so a slower one can tell it was overtaken. */
  const connects = new Map<string, number>()
  const disconnects = new Map<string, number>()
  const raise = (counts: Map<string, number>, userId: string) =>
    counts.set(userId, (counts.get(userId) ?? 0) + 1)
  const calls = new Map<string, { since: number; count: number }[]>()
  let pausedUntil = 0

  interface Stored {
    secret: WhoopSecret
    nonce: Uint8Array
    expiresAt: number
  }

  function requireConfig(): WhoopConfig {
    if (config === null) throw notConfigured()
    return config
  }

  /** Whether this account may use WHOOP under `WHOOP_ALLOWED_LOGINS`. */
  function allowed(userId: string): boolean {
    const logins = config?.allowedLogins
    if (logins === null || logins === undefined) return true
    const login = findLogin.get(userId)?.login
    return typeof login === 'string' && logins.has(login.toLowerCase())
  }

  function requireAllowed(userId: string): WhoopConfig {
    const cfg = requireConfig()
    if (!allowed(userId)) throw new HttpError(403, 'whoop_not_allowed')
    return cfg
  }

  /** Audits a failed connect; never lets the audit itself fail the response. */
  function connectFailed(userId: string, reason: ConnectFailure): void {
    try {
      recordAudit(db, iso(now()), userId, 'whoop.connect_failed', { reason })
    } catch {
      // The account was deleted meanwhile (foreign key), or the disk failed.
    }
  }

  function load(userId: string): Stored | null {
    if (config === null) return null
    const row = findRow.get(userId)
    if (!row) return null
    const nonce = row.nonce as Uint8Array
    const secret = openSecret(config.vaultKey, userId, {
      nonce,
      ciphertext: row.ciphertext as Uint8Array,
      tag: row.tag as Uint8Array,
      keyId: String(row.key_id),
    })
    if (secret === null) return null
    return { secret, nonce, expiresAt: Date.parse(String(row.expires_at)) }
  }

  function sealed(cfg: WhoopConfig, userId: string, secret: WhoopSecret, expiresAt: number) {
    const s = sealSecret(cfg.vaultKey, userId, secret)
    return [s.nonce, s.ciphertext, s.tag, s.keyId, iso(expiresAt), iso(now())] as const
  }

  /** Counts one request to WHOOP against the account's share, or refuses it. */
  function spend(userId: string): void {
    const t = now()
    const windows = calls.get(userId) ?? ACCOUNT_CALLS.map(() => ({ since: t, count: 0 }))
    calls.set(userId, windows)
    ACCOUNT_CALLS.forEach(({ ms, most }, i) => {
      const window = windows[i]
      if (window === undefined) return
      if (t - window.since >= ms) Object.assign(window, { since: t, count: 0 })
      if (window.count >= most) throw new HttpError(429, 'too_many_requests')
    })
    for (const window of windows) window.count += 1
  }

  /** Every upstream call: a timeout, no redirects, and a bounded body. Throws on network error. */
  async function upstream(
    url: string,
    init: RequestInit,
  ): Promise<{ status: number; body: unknown }> {
    const res = await transport(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })
    if (res.status === 429) {
      const asked = Number(res.headers.get('x-ratelimit-reset')) * 1000
      const pause = asked > 0 ? Math.min(asked, MAX_PAUSE_MS) : PAUSE_MS
      pausedUntil = Math.max(pausedUntil, now() + pause)
    }
    const text = await readCapped(res)
    let body: unknown = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = null
    }
    return { status: res.status, body }
  }

  /** Token endpoint call (client_secret_post, as WHOOP documents). */
  function tokenRequest(cfg: WhoopConfig, params: Record<string, string>) {
    return upstream(WHOOP_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        ...params,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
      }).toString(),
    })
  }

  /**
   * A usable token response, or null. Requires every requested scope. A refresh passes the stored
   * scope as `kept`, used only when the answer leaves `scope` out entirely: dropping a rotated pair
   * over a missing field would kill the old refresh token too.
   */
  function tokenSet(
    body: unknown,
    kept?: string,
  ): { secret: WhoopSecret; expiresAt: number } | null {
    const t = obj(body)
    const scope =
      typeof t?.scope === 'string' ? t.scope : t?.scope === undefined && kept ? kept : ''
    const granted = new Set(scope.split(' '))
    if (
      typeof t?.access_token !== 'string' ||
      !t.access_token ||
      typeof t.refresh_token !== 'string' ||
      !t.refresh_token ||
      typeof t.expires_in !== 'number' ||
      !Number.isFinite(t.expires_in) ||
      t.expires_in <= 0 ||
      typeof t.token_type !== 'string' ||
      t.token_type.toLowerCase() !== 'bearer' ||
      !WHOOP_SCOPES.every((s) => granted.has(s))
    )
      return null
    return {
      secret: { access: t.access_token, refresh: t.refresh_token, scope },
      expiresAt: now() + t.expires_in * 1000,
    }
  }

  function refreshFor(userId: string): Promise<Stored> {
    const running = refreshing.get(userId)
    if (running) return running
    const work = (async (): Promise<Stored> => {
      const cfg = requireConfig()
      const current = load(userId)
      if (current === null) throw notConnected()
      let result: { status: number; body: unknown }
      try {
        result = await tokenRequest(cfg, {
          grant_type: 'refresh_token',
          refresh_token: current.secret.refresh,
          scope: 'offline',
        })
      } catch {
        throw unavailable()
      }
      if (result.status === 400 || result.status === 401) {
        // Our own client credentials are wrong: the refresh token may well be fine, keep it.
        if (obj(result.body)?.error === 'invalid_client') throw misconfigured()
        // Anything else (invalid_grant, token_inactive, no body…) means the refresh token is dead:
        // revoked in WHOOP, or rotated away by a refresh whose answer never reached us. Forget it,
        // so the owner is told to reconnect instead of seeing errors forever.
        transaction(db, () => {
          if (deleteRowIf.run(userId, current.nonce).changes === 1)
            recordAudit(db, iso(now()), userId, 'whoop.refresh_revoked')
        })
        // Still a row: a connection made meanwhile, which this refusal says nothing about.
        const latest = load(userId)
        if (latest === null) throw notConnected()
        return latest
      }
      const next = result.status === 200 ? tokenSet(result.body, current.secret.scope) : null
      if (next === null) throw unavailable()
      // Persist the rotated pair before anyone uses the new access token.
      const row = sealed(cfg, userId, next.secret, next.expiresAt)
      if (swapRow.run(...row, userId, current.nonce).changes !== 1) {
        // Disconnected or reconnected meanwhile: whatever is stored now wins.
        const latest = load(userId)
        if (latest === null) {
          // Nobody will ever use the new pair, so WHOOP should not keep it alive.
          void revoke(next.secret.access).catch(() => {})
          throw notConnected()
        }
        return latest
      }
      return { secret: next.secret, nonce: row[0], expiresAt: next.expiresAt }
    })()
    refreshing.set(userId, work)
    // Clear the slot once settled, whatever the outcome; callers see the original rejection.
    work.then(
      () => refreshing.delete(userId),
      () => refreshing.delete(userId),
    )
    return work
  }

  /** A live access token: refreshed when expired or within a minute, or when `rejected`. */
  async function accessToken(userId: string, rejected?: string): Promise<string> {
    const running = refreshing.get(userId)
    if (running) return (await running).secret.access
    const current = load(userId)
    if (current === null) throw notConnected()
    if (rejected === undefined && current.expiresAt - now() > REFRESH_EARLY_MS)
      return current.secret.access
    // Another request already replaced the token WHOOP rejected.
    if (rejected !== undefined && current.secret.access !== rejected) return current.secret.access
    return (await refreshFor(userId)).secret.access
  }

  /** Asks WHOOP to end an access; the status it answers. */
  async function revoke(access: string): Promise<number> {
    const { status } = await upstream(`${WHOOP_API}user/access`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${access}` },
    })
    return status
  }

  /** GET a WHOOP data path; one refresh and one retry on 401. */
  async function apiGet(userId: string, path: string): Promise<unknown> {
    const get = async (access: string) => {
      if (now() < pausedUntil) throw unavailable()
      spend(userId)
      try {
        return await upstream(`${WHOOP_API}${path}`, {
          method: 'GET',
          headers: { authorization: `Bearer ${access}`, accept: 'application/json' },
        })
      } catch {
        throw unavailable()
      }
    }
    let access = await accessToken(userId)
    let res = await get(access)
    if (res.status === 401) {
      access = await accessToken(userId, access)
      res = await get(access)
    }
    if (res.status !== 200) throw unavailable()
    return res.body
  }

  async function collection(
    userId: string,
    path: string,
    start: string,
    end: string,
  ): Promise<Rec[]> {
    const records: Rec[] = []
    const seen = new Set<string>()
    let next: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const query = new URLSearchParams({ limit: String(PAGE_SIZE), start, end })
      if (next !== null) query.set('nextToken', next)
      const body = obj(await apiGet(userId, `${path}?${query}`))
      if (!Array.isArray(body?.records)) throw unavailable()
      for (const record of body.records) {
        const r = obj(record)
        if (r) records.push(r)
      }
      const token = body.next_token
      if (token === undefined || token === null || token === '') return records
      if (typeof token !== 'string' || seen.has(token)) throw unavailable()
      seen.add(token)
      next = token
    }
    throw unavailable()
  }

  function pruneStates(): void {
    const t = now()
    for (const [key, state] of states) if (state.expiresAt <= t) states.delete(key)
  }

  const stateKey = (state: string) => createHash('sha256').update(state, 'utf8').digest('hex')

  return {
    configured: config !== null,

    /**
     * `connected` reports stored tokens even for a login no longer in the allowlist, so the owner
     * can still disconnect (revoke and delete) them; `allowed` says whether connect and data work.
     */
    status(userId: string): { connected: boolean; configured: boolean; allowed: boolean } {
      const configured = config !== null
      return {
        connected: configured && load(userId) !== null,
        configured,
        allowed: configured && allowed(userId),
      }
    },

    /** The authorize URL with a fresh one-use state bound to `userId` for 10 minutes. */
    connect(userId: string): { url: string } {
      const cfg = requireAllowed(userId)
      pruneStates()
      const mine = [...states].filter(([, s]) => s.userId === userId)
      // Keep the newest few per account; the oldest pending link stops working.
      for (const [key] of mine.slice(0, Math.max(0, mine.length - STATES_PER_USER + 1)))
        states.delete(key)
      if (states.size >= MAX_STATES) throw new HttpError(429, 'too_many_attempts')
      const state = randomBytes(32).toString('base64url')
      states.set(stateKey(state), { userId, expiresAt: now() + STATE_MS })
      const url = new URL(WHOOP_AUTHORIZE_URL)
      url.search = new URLSearchParams({
        client_id: cfg.clientId,
        redirect_uri: cfg.redirectUri,
        response_type: 'code',
        scope: WHOOP_SCOPES.join(' '),
        state,
      }).toString()
      return { url: url.href }
    },

    /**
     * The browser lands here from WHOOP, without the app's session, so nothing is exchanged here:
     * the page hands the code and state back to the app, which finishes with `complete`. A denial
     * consumes its state.
     */
    callback(params: URLSearchParams, res: ServerResponse): void {
      const single = (name: string) => {
        const values = params.getAll(name)
        return values.length === 1 ? (values[0] ?? null) : values.length === 0 ? undefined : null
      }
      const page = (): [number, string, string?] => {
        if (config === null) return [503, PAGES.unconfigured]
        const state = single('state')
        if (typeof state !== 'string' || !WHOOP_STATE.test(state)) return [400, PAGES.invalid]
        const key = stateKey(state)
        const pending = states.get(key)
        if (pending === undefined || pending.expiresAt <= now()) return [400, PAGES.invalid]
        const error = single('error')
        if (error !== undefined) {
          states.delete(key)
          connectFailed(pending.userId, error === 'access_denied' ? 'denied' : 'authorize_error')
          return [400, PAGES.denied]
        }
        const code = single('code')
        if (typeof code !== 'string' || !WHOOP_CODE.test(code)) return [400, PAGES.invalid]
        const query = `code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`
        return [200, PAGES.handoff, `${APP_COMPLETE_URL}?${query}`]
      }
      sendPage(res, ...page())
    },

    /**
     * Finishes a connect inside the app's session. The state is consumed first, whatever happens
     * next, and must belong to this session's account: a connect link someone else started and
     * forwarded can never link the signed-in owner's WHOOP to that other account.
     * `stillSignedIn` throws when the session ended while WHOOP was answering.
     */
    async complete(
      userId: string,
      code: string,
      state: string,
      stillSignedIn: () => void,
    ): Promise<{ connected: true }> {
      const cfg = requireAllowed(userId)
      spend(userId)
      const disconnected = disconnects.get(userId)
      const key = stateKey(state)
      const pending = states.get(key)
      states.delete(key)
      if (pending === undefined) {
        connectFailed(userId, 'invalid_state')
        throw invalidState()
      }
      if (pending.userId !== userId) {
        connectFailed(userId, 'state_mismatch')
        throw invalidState()
      }
      if (pending.expiresAt <= now()) {
        connectFailed(userId, 'expired_state')
        throw invalidState()
      }
      let result: { status: number; body: unknown }
      try {
        result = await tokenRequest(cfg, {
          grant_type: 'authorization_code',
          code,
          redirect_uri: cfg.redirectUri,
        })
      } catch {
        connectFailed(userId, 'exchange_failed')
        throw exchangeFailed()
      }
      const tokens = result.status === 200 ? tokenSet(result.body) : null
      if (tokens === null) {
        const granted = result.status === 200 && typeof obj(result.body)?.access_token === 'string'
        connectFailed(userId, granted ? 'missing_scope' : 'exchange_failed')
        throw exchangeFailed()
      }
      try {
        stillSignedIn()
        if (disconnects.get(userId) !== disconnected) throw invalidState()
      } catch (error) {
        void revoke(tokens.secret.access).catch(() => {})
        throw error
      }
      transaction(db, () => {
        upsertRow.run(userId, ...sealed(cfg, userId, tokens.secret, tokens.expiresAt))
        recordAudit(db, iso(now()), userId, 'whoop.connected')
      })
      raise(connects, userId)
      return { connected: true }
    },

    /**
     * Best-effort upstream revoke, then always forget the tokens here. A connect that was still
     * finishing is dropped; one that starts and finishes while WHOOP answers is kept.
     */
    async disconnect(userId: string): Promise<void> {
      requireConfig()
      raise(disconnects, userId)
      for (const [key, pending] of states) if (pending.userId === userId) states.delete(key)
      const connected = connects.get(userId)
      if (load(userId) !== null) {
        try {
          let access = await accessToken(userId)
          // Never the access of a connection made while waiting.
          const mine = () => connects.get(userId) === connected
          if (mine() && (await revoke(access)) === 401 && mine()) {
            access = await accessToken(userId, access)
            if (mine()) await revoke(access)
          }
        } catch {
          // Revocation is best effort; the owner can also revoke in the WHOOP app.
        }
      }
      if (connects.get(userId) !== connected) return
      transaction(db, () => {
        deleteRow.run(userId)
        recordAudit(db, iso(now()), userId, 'whoop.disconnected')
      })
    },

    /** Recovery, sleep and strain per local wake day in [from, to]. */
    async days(userId: string, from: string, to: string): Promise<WhoopDay[]> {
      requireAllowed(userId)
      if (load(userId) === null) throw notConnected()
      // Wake days are local: widen the window by two days each side, then label by offset.
      const start = iso(Date.parse(`${from}T00:00:00Z`) - 2 * DAY_MS)
      const end = iso(Date.parse(`${to}T00:00:00Z`) + 2 * DAY_MS)
      // Sequential, so a refresh starts once instead of racing three ways.
      const cycles = await collection(userId, 'cycle', start, end)
      const recoveries = await collection(userId, 'recovery', start, end)
      const sleeps = await collection(userId, 'activity/sleep', start, end)
      return joinDays({ cycles, recoveries, sleeps }, from, to)
    },

    /**
     * Scored workouts around [from, to], fetched now and not stored. The window is a day wider
     * each side because the caller matches them to its own sessions by time overlap.
     */
    async workouts(userId: string, from: string, to: string): Promise<WhoopWorkout[]> {
      requireAllowed(userId)
      if (load(userId) === null) throw notConnected()
      const start = iso(Date.parse(`${from}T00:00:00Z`) - DAY_MS)
      const end = iso(Date.parse(`${to}T00:00:00Z`) + 2 * DAY_MS)
      return workoutsOf(await collection(userId, 'activity/workout', start, end))
    },
  }
}

export type Whoop = ReturnType<typeof createWhoop>
