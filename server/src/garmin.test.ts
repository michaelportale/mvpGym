import { crc32, deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { runFixture } from '../../core/src/fit-fixture.ts'
import {
  createGarminClient,
  GARMIN_API,
  GARMIN_TOKEN_URL,
  GarminError,
  type GarminTransport,
  garminConfigFrom,
  garminKeyWarning,
  garminKeyWarningText,
  unzipFirst,
} from './garmin.ts'

// Everything here is synthetic: a made-up key, a fake Garmin and a run built by the FIT fixture.
const KEY = 'test-key-0000'
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const T0 = Date.parse('2026-12-01T08:00:00.000Z')

const RUN = runFixture({
  start: '2026-11-14T07:30:00.000Z',
  distanceM: 5000,
  timerS: 1550,
  elapsedS: 1600,
  avgHr: 148,
  maxHr: 171,
  laps: [{ start: '2026-11-14T07:30:00.000Z', distanceM: 5000, timerS: 1550, avgHr: 148 }],
})

interface ZipFile {
  name: string
  data: Uint8Array
  stored?: boolean
  /** Write a wrong checksum. */
  badCrc?: boolean
}

/** A minimal zip writer: local headers, a central directory and the end record. */
function zipOf(files: ZipFile[]): Uint8Array {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const body = file.stored ? Buffer.from(file.data) : deflateRawSync(file.data)
    const crc = file.badCrc ? 1 : crc32(file.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(file.stored ? 0 : 8, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(file.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(file.stored ? 0 : 8, 10)
    header.writeUInt32LE(crc, 16)
    header.writeUInt32LE(body.length, 20)
    header.writeUInt32LE(file.data.length, 24)
    header.writeUInt16LE(name.length, 28)
    header.writeUInt32LE(offset, 42)
    parts.push(local, name, body)
    central.push(header, name)
    offset += 30 + name.length + body.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Uint8Array.from(Buffer.concat([...parts, directory, end]))
}

interface Call {
  url: string
  method: string
  authorization: string | null
}

/** A fake Garmin: answers by path, records every call. */
function fakeGarmin(routes: Record<string, (call: Call, n: number) => Response>) {
  const calls: Call[] = []
  const transport: GarminTransport = async (url, init) => {
    const headers = new Headers(init.headers)
    const call = { url, method: init.method ?? 'GET', authorization: headers.get('authorization') }
    calls.push(call)
    const path = new URL(url).pathname
    const route = Object.entries(routes).find(([prefix]) => path.startsWith(prefix))
    if (route === undefined) return new Response('nope', { status: 404 })
    return route[1](call, calls.filter((c) => new URL(c.url).pathname === path).length)
  }
  return { calls, transport }
}

const TOKEN_PATH = new URL(GARMIN_TOKEN_URL).pathname
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const tokenRoute = (call: Call, n: number) =>
  call.authorization === `ApiKey ${KEY}`
    ? json({ access_token: `token-${n}`, expires_in: 86400 })
    : json({ error: 'bad key' }, 401)

function clientWith(
  routes: Record<string, (call: Call, n: number) => Response>,
  keyExpiresMs: number | null = null,
) {
  const clock = { now: T0 }
  const fake = fakeGarmin({ [TOKEN_PATH]: tokenRoute, ...routes })
  const client = createGarminClient({
    config: { apiKey: KEY, keyExpiresMs },
    transport: fake.transport,
    now: () => clock.now,
  })
  return { client, clock, calls: fake.calls }
}

const SEARCH = '/activitylist-service/activities/search/activities'
const FILE = '/download-service/files/activity/'
const tokenCalls = (calls: Call[]) => calls.filter((c) => c.url === GARMIN_TOKEN_URL)

describe('Garmin settings (step 10b)', () => {
  it('is off without a key and reads the key and its expiry date from the environment', () => {
    expect(garminConfigFrom({})).toBeNull()
    expect(garminConfigFrom({ GARMIN_API_KEY: '' })).toBeNull()
    expect(garminConfigFrom({ GARMIN_API_KEY: KEY })).toEqual({ apiKey: KEY, keyExpiresMs: null })
    expect(garminConfigFrom({ GARMIN_API_KEY: KEY, GARMIN_API_KEY_EXPIRES: '2027-03-01' })).toEqual(
      { apiKey: KEY, keyExpiresMs: Date.parse('2027-03-01T00:00:00.000Z') },
    )
  })

  it('refuses a key that could not be a header value, and a date that is not a date', () => {
    expect(() => garminConfigFrom({ GARMIN_API_KEY: 'two words' })).toThrow(RangeError)
    expect(() => garminConfigFrom({ GARMIN_API_KEY: 'line\nbreak' })).toThrow(RangeError)
    for (const date of ['March 1', '2027-13-01', '2027-02-30', '2027-03-01T00:00:00Z'])
      expect(() => garminConfigFrom({ GARMIN_API_KEY: KEY, GARMIN_API_KEY_EXPIRES: date })).toThrow(
        RangeError,
      )
  })

  it('never puts the key in an error', () => {
    try {
      garminConfigFrom({ GARMIN_API_KEY: 'secret value' })
      expect.unreachable()
    } catch (error) {
      expect(String(error)).not.toContain('secret')
    }
  })
})

describe('Garmin key expiry warning (step 10b)', () => {
  const expires = Date.parse('2027-03-01T00:00:00.000Z')
  const config = { apiKey: KEY, keyExpiresMs: expires }

  it('is quiet with more than 14 days left', () => {
    expect(garminKeyWarning(config, expires - 15 * DAY)).toBeNull()
  })

  it('counts down whole days inside 14 days, and says expired on the day', () => {
    expect(garminKeyWarning(config, expires - 14 * DAY)).toEqual({
      kind: 'expires-soon',
      daysLeft: 14,
    })
    expect(garminKeyWarning(config, expires - 36 * HOUR)).toEqual({
      kind: 'expires-soon',
      daysLeft: 1,
    })
    expect(garminKeyWarning(config, expires - HOUR)).toEqual({ kind: 'expires-soon', daysLeft: 0 })
    expect(garminKeyWarning(config, expires)).toEqual({ kind: 'expired' })
  })

  it('says so when no expiry date was given, because then it cannot warn', () => {
    expect(garminKeyWarning({ apiKey: KEY, keyExpiresMs: null }, T0)).toEqual({
      kind: 'no-expiry-date',
    })
  })

  it('has plain text for each warning', () => {
    expect(garminKeyWarningText({ kind: 'expires-soon', daysLeft: 3 })).toMatch(/3 days/)
    expect(garminKeyWarningText({ kind: 'expires-soon', daysLeft: 1 })).toMatch(/1 day\b/)
    expect(garminKeyWarningText({ kind: 'expired' })).toMatch(/expired/)
    expect(garminKeyWarningText({ kind: 'no-expiry-date' })).toMatch(/GARMIN_API_KEY_EXPIRES/)
  })
})

describe('Garmin token (step 10b)', () => {
  const routes = { [SEARCH]: () => json([]) }
  const query = { startDate: '2026-11-01', endDate: '2026-11-30' }

  it('exchanges the key once and sends the token as a bearer', async () => {
    const { client, calls } = clientWith(routes)
    await client.activities(query)
    await client.activities(query)
    expect(tokenCalls(calls)).toHaveLength(1)
    expect(tokenCalls(calls)[0]).toMatchObject({ method: 'POST', authorization: `ApiKey ${KEY}` })
    const api = calls.filter((c) => c.url !== GARMIN_TOKEN_URL)
    expect(api.map((c) => c.authorization)).toEqual(['Bearer token-1', 'Bearer token-1'])
    // The key goes to the token endpoint only.
    expect(api.some((c) => c.authorization?.includes(KEY))).toBe(false)
  })

  it('exchanges again before the 24 hours are up', async () => {
    const { client, clock, calls } = clientWith(routes)
    await client.activities(query)
    clock.now = T0 + 22 * HOUR
    await client.activities(query)
    expect(tokenCalls(calls)).toHaveLength(1)
    clock.now = T0 + 23 * HOUR + 1
    await client.activities(query)
    expect(tokenCalls(calls)).toHaveLength(2)
    expect(calls.at(-1)?.authorization).toBe('Bearer token-2')
  })

  it('never trusts a token for longer than 24 hours, whatever the answer says', async () => {
    const { client, clock, calls } = clientWith({
      ...routes,
      [TOKEN_PATH]: (_call, n) => json({ access_token: `token-${n}`, expires_in: 30 * 86400 }),
    })
    await client.activities(query)
    clock.now = T0 + 25 * HOUR
    await client.activities(query)
    expect(tokenCalls(calls)).toHaveLength(2)
  })

  it('respects a shorter life, and a missing one means 24 hours', async () => {
    const short = clientWith({
      ...routes,
      [TOKEN_PATH]: (_call, n) => json({ access_token: `token-${n}`, expires_in: 600 }),
    })
    await short.client.activities(query)
    short.clock.now = T0 + 6 * 60 * 1000
    await short.client.activities(query)
    expect(tokenCalls(short.calls)).toHaveLength(2)

    const none = clientWith({
      ...routes,
      [TOKEN_PATH]: (_call, n) => json({ access_token: `token-${n}` }),
    })
    await none.client.activities(query)
    none.clock.now = T0 + 22 * HOUR
    await none.client.activities(query)
    expect(tokenCalls(none.calls)).toHaveLength(1)
  })

  it('shares one exchange between calls made at the same time', async () => {
    const { client, calls } = clientWith(routes)
    await Promise.all([client.activities(query), client.activities(query)])
    expect(tokenCalls(calls)).toHaveLength(1)
  })

  it('exchanges once more when Garmin answers 401, then gives up', async () => {
    const once = clientWith({
      [SEARCH]: (_call, n) => (n === 1 ? json({}, 401) : json([])),
    })
    await expect(once.client.activities(query)).resolves.toEqual([])
    expect(tokenCalls(once.calls)).toHaveLength(2)

    const always = clientWith({ [SEARCH]: () => json({}, 401) })
    await expect(always.client.activities(query)).rejects.toMatchObject({ code: 'unauthorized' })
    expect(tokenCalls(always.calls)).toHaveLength(2)
  })

  it('still asks Garmin after the expiry date: the date is typed by hand and may be stale', async () => {
    const { client, calls } = clientWith(routes, T0 - 1)
    await expect(client.activities(query)).resolves.toEqual([])
    expect(tokenCalls(calls)).toHaveLength(1)
  })

  it('names expiry when Garmin refuses the key after its expiry date', async () => {
    const refuse = { ...routes, [TOKEN_PATH]: () => json({ error: 'no' }, 401) }
    const past = clientWith(refuse, T0 - 1)
    await expect(past.client.activities(query)).rejects.toMatchObject({ code: 'key_expired' })
    const future = clientWith(refuse, T0 + 30 * DAY)
    await expect(future.client.activities(query)).rejects.toMatchObject({ code: 'unauthorized' })
  })

  it("does not keep a token past the key's expiry date", async () => {
    const { client, clock, calls } = clientWith(routes, T0 + 2 * HOUR)
    await client.activities(query)
    clock.now = T0 + 3 * HOUR
    await client.activities(query)
    expect(tokenCalls(calls)).toHaveLength(2)
  })

  it('reports a rejected key, and an answer without a token by its field names only', async () => {
    const rejected = clientWith({ ...routes, [TOKEN_PATH]: () => json({ error: 'no' }, 401) })
    await expect(rejected.client.activities(query)).rejects.toMatchObject({ code: 'unauthorized' })

    const odd = clientWith({
      ...routes,
      [TOKEN_PATH]: () => json({ token: 'hidden-value', ttl: 5 }),
    })
    const error = await odd.client.activities(query).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(GarminError)
    expect(error).toMatchObject({ code: 'token_shape' })
    expect(String(error)).toContain('token, ttl')
    expect(String(error)).not.toContain('hidden-value')
  })

  it('never echoes what Garmin said, or the key, in an error', async () => {
    const { client } = clientWith({
      [SEARCH]: () => new Response('private detail from upstream', { status: 500 }),
    })
    const error = await client.activities(query).catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'upstream' })
    expect(String(error)).not.toMatch(/private detail|test-key|token-1/)
  })
})

describe('Garmin activities (step 10b)', () => {
  it('asks for a date range and keeps only the documented fields', async () => {
    const { client, calls } = clientWith({
      [SEARCH]: () =>
        json([
          {
            activityId: 9001,
            activityName: 'Morning run',
            startTimeGMT: '2026-11-14 07:30:00',
            activityType: { typeId: 1, typeKey: 'running' },
            distance: 5000.4,
            duration: 1550.2,
            averageHR: 148,
            maxHR: 171,
            ownerFullName: 'Someone',
          },
          { activityName: 'no id' },
          'junk',
        ]),
    })
    const list = await client.activities({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      activityType: 'running',
      limit: 20,
    })
    expect(list).toEqual([
      {
        activityId: 9001,
        name: 'Morning run',
        startTimeGMT: '2026-11-14 07:30:00',
        typeKey: 'running',
        distanceM: 5000.4,
        durationS: 1550.2,
        avgHr: 148,
        maxHr: 171,
      },
    ])
    const url = new URL(calls.at(-1)?.url ?? '')
    expect(url.origin + url.pathname).toBe(GARMIN_API + SEARCH)
    expect(Object.fromEntries(url.searchParams)).toEqual({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      activityType: 'running',
      start: '0',
      limit: '20',
    })
  })

  it('refuses a bad query before calling, and an answer that is not a list', async () => {
    const { client, calls } = clientWith({ [SEARCH]: () => json({ items: [] }) })
    await expect(
      client.activities({ startDate: '11/01/2026', endDate: '2026-11-30' }),
    ).rejects.toBeInstanceOf(RangeError)
    await expect(
      client.activities({ startDate: '2026-11-01', endDate: '2026-11-30', limit: 500 }),
    ).rejects.toBeInstanceOf(RangeError)
    await expect(
      client.activities({
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        activityType: 'running&x=1',
      }),
    ).rejects.toBeInstanceOf(RangeError)
    expect(calls).toHaveLength(0)
    await expect(
      client.activities({ startDate: '2026-11-01', endDate: '2026-11-30' }),
    ).rejects.toMatchObject({ code: 'bad_response' })
  })
})

describe('Garmin activity file (step 10b)', () => {
  const zipResponse = (bytes: Uint8Array) =>
    new Response(Buffer.from(bytes), {
      headers: { 'content-type': 'application/x-zip-compressed' },
    })

  it('downloads the zip, takes the FIT file out and summarises it', async () => {
    const { client, calls } = clientWith({
      [FILE]: () => zipResponse(zipOf([{ name: '9001_ACTIVITY.fit', data: RUN }])),
    })
    const file = await client.activityFile(9001)
    expect(file).toMatchObject({
      ok: true,
      summary: { sport: 'running', distanceM: 5000, timerS: 1550, avgHr: 148 },
    })
    expect(calls.at(-1)?.url).toBe(`${GARMIN_API}${FILE}9001`)
  })

  it('reads a FIT file that arrives without the zip around it', async () => {
    const { client } = clientWith({ [FILE]: () => zipResponse(RUN) })
    expect(await client.activityFile(9001)).toMatchObject({ ok: true })
  })

  it('says why when there is nothing to summarise', async () => {
    const gpx = Buffer.from('<gpx version="1.1"></gpx>')
    const answers: [Uint8Array, string][] = [
      [zipOf([{ name: 'activity.gpx', data: gpx }]), 'no-fit-file'],
      [zipOf([{ name: 'a.fit', data: RUN, badCrc: true }]), 'bad-zip'],
      [Uint8Array.from(gpx), 'not-fit'],
      [zipOf([{ name: 'a.fit', data: RUN.slice(0, 40) }]), 'truncated'],
    ]
    for (const [bytes, reason] of answers) {
      const { client } = clientWith({ [FILE]: () => zipResponse(bytes) })
      expect(await client.activityFile(9001)).toEqual({ ok: false, reason })
    }
  })

  it('refuses an id that is not a positive whole number', async () => {
    const { client, calls } = clientWith({})
    for (const id of [0, -4, 1.5, Number.NaN])
      await expect(client.activityFile(id)).rejects.toBeInstanceOf(RangeError)
    expect(calls).toHaveLength(0)
  })

  it('stops at a body larger than its limit', async () => {
    const fake = fakeGarmin({
      [TOKEN_PATH]: tokenRoute,
      [FILE]: () => zipResponse(zipOf([{ name: 'a.fit', data: RUN, stored: true }])),
    })
    const client = createGarminClient({
      config: { apiKey: KEY, keyExpiresMs: null },
      transport: fake.transport,
      now: () => T0,
      maxFileBytes: 64,
    })
    await expect(client.activityFile(9001)).rejects.toMatchObject({ code: 'too_large' })
  })
})

describe('zip reader (step 10b)', () => {
  it('takes out the first file with the suffix, stored or deflated, whatever the case', () => {
    const other = Buffer.from('hello')
    for (const stored of [true, false]) {
      const zip = zipOf([
        { name: 'readme.txt', data: other },
        { name: 'RUN.FIT', data: RUN, stored },
      ])
      expect(unzipFirst(zip, '.fit', 1 << 20)).toEqual({ ok: true, bytes: RUN })
    }
  })

  it('refuses what it cannot read rather than guessing', () => {
    const good = zipOf([{ name: 'a.fit', data: RUN }])
    expect(unzipFirst(good, '.tcx', 1 << 20)).toEqual({ ok: false, reason: 'no-file' })
    expect(unzipFirst(good.slice(0, good.length - 30), '.fit', 1 << 20)).toEqual({
      ok: false,
      reason: 'bad-zip',
    })
    expect(unzipFirst(Uint8Array.from([1, 2, 3]), '.fit', 1 << 20)).toEqual({
      ok: false,
      reason: 'bad-zip',
    })
    expect(
      unzipFirst(zipOf([{ name: 'a.fit', data: RUN, badCrc: true }]), '.fit', 1 << 20),
    ).toEqual({ ok: false, reason: 'bad-zip' })
    // Larger than the limit once unpacked: refused, not inflated without bound.
    expect(unzipFirst(good, '.fit', 16)).toEqual({ ok: false, reason: 'bad-zip' })
  })
})
