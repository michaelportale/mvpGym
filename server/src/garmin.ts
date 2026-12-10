import { crc32, inflateRawSync } from 'node:zlib'
import { type FitRejection, type FitSummary, parseFit } from '@gym-next/core'

// Garmin Connect Personal API client (step 10b; Part A 6: the official, owner-only path to pace
// and splits [F 09#5]). NOT WIRED: no route, store or app code calls this. Going live needs the
// owner to create a key and accept Garmin's terms first.
//
// Checked against Garmin's own pages on 2026-12-09 (developer.garmin.com/gc-developer-program/
// personal): the token endpoint and its `Authorization: ApiKey` header, the 24-hour token life
// with no refresh token, key expiry after 30, 90, 180 or 365 days, the activity search and the
// file download (a zip of the original file).
// NOT documented there, so assumed here and to be proven by the first real call:
//   - the token answer's fields (`access_token`, `expires_in`: the OAuth2 names);
//   - `Authorization: Bearer` on API calls (the published spec declares no security scheme);
//   - that `distance` is metres and `duration` seconds in the search answer (the search filters
//     are documented in those units).
// The key and the token are never logged, returned or put in an error; Garmin's error bodies are
// never echoed.

export const GARMIN_API = 'https://personal.connectapi.garmin.com'
export const GARMIN_TOKEN_URL = `${GARMIN_API}/personalapitoken-service/personal-api/personal-api-key/token`

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
/** Garmin: a token is valid 24 hours or until the key expires, whichever is first. */
const TOKEN_MAX_MS = 24 * HOUR_MS
/** Exchange again this long before the token would run out. */
const EXCHANGE_EARLY_MS = HOUR_MS
/** Garmin emails about a week before the key expires; this warns a week earlier than that. */
export const KEY_WARNING_DAYS = 14
const UPSTREAM_TIMEOUT_MS = 20_000
const MAX_JSON_BYTES = 4 * 1024 * 1024
const MAX_FILE_BYTES = 32 * 1024 * 1024
/** The largest FIT file taken out of a zip. */
const MAX_FIT_BYTES = 64 * 1024 * 1024
const MAX_LIMIT = 99

/** A `fetch`-shaped transport, injected so tests talk to a fake Garmin. */
export type GarminTransport = (url: string, init: RequestInit) => Promise<Response>

export interface GarminConfig {
  apiKey: string
  /**
   * The key's expiry date as the owner typed it (start of that day, UTC); null when not given.
   * It drives the warning and names a refusal; Garmin, not this date, decides whether the key works.
   */
  keyExpiresMs: number | null
}

// ---- Configuration ---------------------------------------------------------------------------

/**
 * `GARMIN_API_KEY`, and `GARMIN_API_KEY_EXPIRES` (YYYY-MM-DD, the date Garmin Connect shows for
 * the key). No key gives null: Garmin is off. A malformed key or date throws, without the value.
 */
export function garminConfigFrom(env: Record<string, string | undefined>): GarminConfig | null {
  const apiKey = env.GARMIN_API_KEY ?? ''
  if (apiKey === '') return null
  // It becomes a header value: printable, no spaces.
  if (!/^[\x21-\x7e]{1,512}$/.test(apiKey))
    throw new RangeError('GARMIN_API_KEY must be one printable token')
  const expires = env.GARMIN_API_KEY_EXPIRES ?? ''
  if (expires === '') return { apiKey, keyExpiresMs: null }
  const keyExpiresMs = isDate(expires) ? Date.parse(`${expires}T00:00:00.000Z`) : Number.NaN
  if (Number.isNaN(keyExpiresMs)) throw new RangeError('GARMIN_API_KEY_EXPIRES must be YYYY-MM-DD')
  return { apiKey, keyExpiresMs }
}

/** A real calendar date as YYYY-MM-DD. */
function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const ms = Date.parse(`${value}T00:00:00.000Z`)
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === value
}

export type GarminKeyWarning =
  | { kind: 'no-expiry-date' }
  | { kind: 'expires-soon'; daysLeft: number }
  | { kind: 'expired' }

/** What to tell the owner about the key today; null when there is nothing to say. */
export function garminKeyWarning(config: GarminConfig, nowMs: number): GarminKeyWarning | null {
  if (config.keyExpiresMs === null) return { kind: 'no-expiry-date' }
  const left = config.keyExpiresMs - nowMs
  if (left <= 0) return { kind: 'expired' }
  const daysLeft = Math.floor(left / DAY_MS)
  return daysLeft <= KEY_WARNING_DAYS ? { kind: 'expires-soon', daysLeft } : null
}

export function garminKeyWarningText(warning: GarminKeyWarning): string {
  if (warning.kind === 'expired')
    return 'The Garmin key expired on the date in GARMIN_API_KEY_EXPIRES. Create a new one in Garmin Connect, then set GARMIN_API_KEY and the new GARMIN_API_KEY_EXPIRES.'
  if (warning.kind === 'no-expiry-date')
    return 'GARMIN_API_KEY_EXPIRES is not set, so there will be no warning before the Garmin key expires.'
  const days =
    warning.daysLeft === 0
      ? 'in less than a day'
      : `in ${warning.daysLeft} ${warning.daysLeft === 1 ? 'day' : 'days'}`
  return `The Garmin key expires ${days}. Create a new one in Garmin Connect before then.`
}

// ---- Zip (one file out of a small archive) ---------------------------------------------------

export type Unzipped =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: 'bad-zip' | 'no-file' }

/**
 * The first file whose name ends in `suffix` (any case). Stored and deflated entries only; no
 * zip64 and no encryption. The checksum is verified and nothing larger than `maxBytes` is unpacked.
 */
export function unzipFirst(bytes: Uint8Array, suffix: string, maxBytes: number): Unzipped {
  const bad: Unzipped = { ok: false, reason: 'bad-zip' }
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // The end record is the last 22 bytes, or earlier when the archive has a comment.
  let end = -1
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 22 - 0xffff); at -= 1) {
    if (buffer.readUInt32LE(at) === 0x06054b50) {
      end = at
      break
    }
  }
  if (end < 0) return bad
  const count = buffer.readUInt16LE(end + 10)
  let at = buffer.readUInt32LE(end + 16)
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== 0x02014b50) return bad
    const flags = buffer.readUInt16LE(at + 8)
    const method = buffer.readUInt16LE(at + 10)
    const crc = buffer.readUInt32LE(at + 16)
    const packed = buffer.readUInt32LE(at + 20)
    const size = buffer.readUInt32LE(at + 24)
    const nameLength = buffer.readUInt16LE(at + 28)
    const skip = buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32)
    const local = buffer.readUInt32LE(at + 42)
    if (at + 46 + nameLength > buffer.length) return bad
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength)
    at += 46 + nameLength + skip
    if (!name.toLowerCase().endsWith(suffix.toLowerCase())) continue
    if ((flags & 1) !== 0 || packed === 0xffffffff || size === 0xffffffff || size > maxBytes)
      return bad
    if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== 0x04034b50) return bad
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28)
    if (start + packed > buffer.length) return bad
    const data = buffer.subarray(start, start + packed)
    let out: Buffer
    if (method === 0) out = data
    else if (method === 8) {
      try {
        out = inflateRawSync(data, { maxOutputLength: maxBytes })
      } catch {
        return bad
      }
    } else return bad
    if (out.length !== size || crc32(out) !== crc) return bad
    return { ok: true, bytes: Uint8Array.from(out) }
  }
  return { ok: false, reason: 'no-file' }
}

// ---- Client ----------------------------------------------------------------------------------

export type GarminErrorCode =
  | 'key_expired'
  | 'unauthorized'
  | 'upstream'
  | 'token_shape'
  | 'bad_response'
  | 'too_large'

export class GarminError extends Error {
  readonly code: GarminErrorCode
  constructor(code: GarminErrorCode, message: string) {
    super(message)
    this.name = 'GarminError'
    this.code = code
  }
}

export interface GarminActivityQuery {
  /** Inclusive, the activity's local start date, YYYY-MM-DD. */
  startDate: string
  endDate: string
  /** A parent type key such as `running` or `cycling`. */
  activityType?: string
  /** Zero-based offset; default 0. */
  start?: number
  /** 1 to 99; default 99 (Garmin's own default). */
  limit?: number
}

export interface GarminActivity {
  activityId: number
  name: string | null
  /** As Garmin sends it: `YYYY-MM-DD HH:mm:ss`, GMT. */
  startTimeGMT: string | null
  typeKey: string | null
  distanceM: number | null
  durationS: number | null
  avgHr: number | null
  maxHr: number | null
}

export type GarminFile =
  | { ok: true; summary: FitSummary }
  | { ok: false; reason: FitRejection | 'bad-zip' | 'no-fit-file' }

export interface GarminClientOptions {
  config: GarminConfig
  transport?: GarminTransport
  now?: () => number
  /** The largest download accepted; for tests. */
  maxFileBytes?: number
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)
const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

/** The body, cancelling the stream as soon as it passes `max`. */
async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const tooLarge = () => new GarminError('too_large', 'Garmin sent more than this client accepts')
  if (Number(res.headers.get('content-length')) > max) {
    await res.body?.cancel()
    throw tooLarge()
  }
  if (res.body === null) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = res.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      throw tooLarge()
    }
    chunks.push(value)
  }
  return Uint8Array.from(Buffer.concat(chunks))
}

export function createGarminClient(options: GarminClientOptions) {
  const { config } = options
  const transport = options.transport ?? ((url, init) => fetch(url, init))
  const now = options.now ?? Date.now
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES
  let cached: { value: string; untilMs: number } | null = null
  let exchanging: Promise<string> | null = null

  const pastExpiryDate = () => config.keyExpiresMs !== null && now() >= config.keyExpiresMs

  async function send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await transport(url, { ...init, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) })
    } catch {
      throw new GarminError('upstream', 'Garmin could not be reached')
    }
  }

  async function exchange(): Promise<string> {
    const startedMs = now()
    const res = await send(GARMIN_TOKEN_URL, {
      method: 'POST',
      headers: { Authorization: `ApiKey ${config.apiKey}`, Accept: 'application/json' },
    })
    if (!res.ok) {
      await res.body?.cancel()
      if (res.status === 401 || res.status === 403)
        throw pastExpiryDate()
          ? new GarminError('key_expired', 'Garmin did not accept the key: it has expired')
          : new GarminError('unauthorized', 'Garmin did not accept the key')
      throw new GarminError('upstream', `Garmin token endpoint answered ${res.status}`)
    }
    let body: unknown
    try {
      body = JSON.parse(Buffer.from(await readCapped(res, MAX_JSON_BYTES)).toString('utf8'))
    } catch (error) {
      if (error instanceof GarminError) throw error
      throw new GarminError('token_shape', 'The Garmin token answer was not JSON')
    }
    const fields =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
    const value = text(fields.access_token)
    if (value === null || !/^[\x21-\x7e]+$/.test(value))
      // Field names only: the first live call shows what Garmin really sends, without the values.
      throw new GarminError(
        'token_shape',
        `The Garmin token answer has no access_token (fields: ${Object.keys(fields).sort().join(', ')})`,
      )
    const said = finite(fields.expires_in)
    const life = Math.min(TOKEN_MAX_MS, said !== null && said > 0 ? said * 1000 : TOKEN_MAX_MS)
    let untilMs = startedMs + life - Math.min(EXCHANGE_EARLY_MS, life / 2)
    // A token ends with its key. Past that date it is not kept at all: every call asks again.
    if (config.keyExpiresMs !== null) untilMs = Math.min(untilMs, config.keyExpiresMs)
    cached = { value, untilMs }
    return value
  }

  /** A token that is still good, exchanging the key for a new one when it is not. */
  async function token(): Promise<string> {
    if (cached !== null && now() < cached.untilMs) return cached.value
    exchanging ??= exchange().finally(() => {
      exchanging = null
    })
    return exchanging
  }

  async function get(path: string, accept: string, max: number): Promise<Uint8Array> {
    for (let attempt = 0; ; attempt += 1) {
      const bearer = await token()
      const res = await send(`${GARMIN_API}${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${bearer}`, Accept: accept },
      })
      if (res.status === 401) {
        await res.body?.cancel()
        // The token may have been revoked early: exchange once more, then give up.
        if (cached?.value === bearer) cached = null
        if (attempt === 0) continue
        // On a first live run this is where an unproven `Bearer` header would show.
        throw new GarminError('unauthorized', 'Garmin did not accept the token')
      }
      if (!res.ok) {
        await res.body?.cancel()
        throw new GarminError('upstream', `Garmin answered ${res.status}`)
      }
      return readCapped(res, max)
    }
  }

  return {
    keyWarning: (): GarminKeyWarning | null => garminKeyWarning(config, now()),

    /** Activities in a date range, newest first (Garmin's default order). */
    async activities(query: GarminActivityQuery): Promise<GarminActivity[]> {
      const start = query.start ?? 0
      const limit = query.limit ?? MAX_LIMIT
      if (!isDate(query.startDate) || !isDate(query.endDate))
        throw new RangeError('startDate and endDate must be YYYY-MM-DD')
      if (!Number.isInteger(start) || start < 0) throw new RangeError('start must be 0 or more')
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
        throw new RangeError(`limit must be 1 to ${MAX_LIMIT}`)
      if (query.activityType !== undefined && !/^[a-z0-9_]{1,64}$/.test(query.activityType))
        throw new RangeError('activityType must be a type key')
      const params = new URLSearchParams({ startDate: query.startDate, endDate: query.endDate })
      if (query.activityType !== undefined) params.set('activityType', query.activityType)
      params.set('start', String(start))
      params.set('limit', String(limit))
      const bytes = await get(
        `/activitylist-service/activities/search/activities?${params}`,
        'application/json',
        MAX_JSON_BYTES,
      )
      let body: unknown
      try {
        body = JSON.parse(Buffer.from(bytes).toString('utf8'))
      } catch {
        body = null
      }
      if (!Array.isArray(body))
        throw new GarminError('bad_response', 'The Garmin activity list was not a list')
      const list: GarminActivity[] = []
      for (const item of body as unknown[]) {
        if (typeof item !== 'object' || item === null) continue
        const row = item as Record<string, unknown>
        if (!Number.isSafeInteger(row.activityId)) continue
        const type = row.activityType
        list.push({
          activityId: row.activityId as number,
          name: text(row.activityName),
          startTimeGMT: text(row.startTimeGMT),
          typeKey:
            typeof type === 'object' && type !== null
              ? text((type as Record<string, unknown>).typeKey)
              : null,
          distanceM: finite(row.distance),
          durationS: finite(row.duration),
          avgHr: finite(row.averageHR),
          maxHr: finite(row.maxHR),
        })
      }
      return list
    },

    /** The activity's original file, summarised. Only a FIT file can be summarised. */
    async activityFile(activityId: number): Promise<GarminFile> {
      if (!Number.isSafeInteger(activityId) || activityId <= 0)
        throw new RangeError('activityId must be a positive whole number')
      const bytes = await get(
        `/download-service/files/activity/${activityId}`,
        'application/x-zip-compressed',
        maxFileBytes,
      )
      // "PK": a zip. Anything else is tried as a bare FIT file.
      if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return parseFit(bytes)
      const unzipped = unzipFirst(bytes, '.fit', MAX_FIT_BYTES)
      if (!unzipped.ok)
        return { ok: false, reason: unzipped.reason === 'no-file' ? 'no-fit-file' : 'bad-zip' }
      return parseFit(unzipped.bytes)
    },
  }
}

export type GarminClient = ReturnType<typeof createGarminClient>
