import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { createAuth } from './auth.ts'
import { openDatabase } from './db.ts'
import { stillFile, stillsDirFrom } from './stills.ts'

const ID = 'Alternate_Hammer_Curl'
const FRAME_0 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9])
const password = 'synthetic password for tests'

let dir: string
let stills: string
let db: DatabaseSync
let server: Server
let base: string
let alice: string
let bob: string

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'gym-stills-'))
  stills = join(dir, 'exercise-stills')
  mkdirSync(join(stills, ID), { recursive: true })
  writeFileSync(join(stills, ID, '0.jpg'), FRAME_0)
  writeFileSync(join(dir, 'secret.txt'), 'not a still')
  db = openDatabase(join(dir, 'app.db'))
  server = createApp({ db, version: 'test', stillsDir: stills })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = createAuth(db)
  const aliceId = (await auth.provision({ login: 'alice', displayName: 'Alice', password })).userId
  const bobId = (await auth.provision({ login: 'bob', displayName: 'Bob', password })).userId
  alice = auth.issueSession(aliceId, 'Phone').token
  bob = auth.issueSession(bobId, 'Phone').token
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const get = (path: string, token?: string) =>
  fetch(`${base}${path}`, token ? { headers: { authorization: `Bearer ${token}` } } : {})

async function mintToken(scopes: string[]): Promise<string> {
  const res = await fetch(`${base}/v1/tokens`, {
    method: 'POST',
    headers: { authorization: `Bearer ${alice}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'coach', scopes }),
  })
  expect(res.status).toBe(201)
  return ((await res.json()) as { token: string }).token
}

describe('GET /v1/exercise-images/:id/:n', () => {
  it('unauthenticated is refused', async () => {
    for (const token of [undefined, 'not-a-real-token']) {
      const res = await get(`/v1/exercise-images/${ID}/0`, token)
      expect(res.status).toBe(401)
      expect(res.headers.get('content-type')).toBe('application/json')
    }
    // Refused before the path is resolved, so an unknown id does not reveal a 404.
    expect((await get('/v1/exercise-images/Nope/0')).status).toBe(401)
  })

  it('serves a fetched still as a JPEG to a signed-in session', async () => {
    const res = await get(`/v1/exercise-images/${ID}/0`, alice)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/jpeg')
    expect(res.headers.get('content-length')).toBe(String(FRAME_0.length))
    expect(Buffer.from(await res.arrayBuffer())).toEqual(FRAME_0)
  })

  it('another user can read the shared stills only when signed in', async () => {
    const res = await get(`/v1/exercise-images/${ID}/0`, bob)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer())).toEqual(FRAME_0)
    const loggedOut = await fetch(`${base}/v1/auth/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${bob}` },
    })
    expect(loggedOut.status).toBe(204)
    expect((await get(`/v1/exercise-images/${ID}/0`, bob)).status).toBe(401)
  })

  it('an agent token needs training:read', async () => {
    const reader = await mintToken(['training:read'])
    expect((await get(`/v1/exercise-images/${ID}/0`, reader)).status).toBe(200)
    const writer = await mintToken(['body:read'])
    const res = await get(`/v1/exercise-images/${ID}/0`, writer)
    expect(res.status).toBe(403)
  })

  it('is 404 for an unknown exercise, a missing frame or a still not fetched yet', async () => {
    for (const path of [
      '/v1/exercise-images/Nope/0',
      `/v1/exercise-images/${ID}/2`,
      `/v1/exercise-images/${ID}/1`,
      `/v1/exercise-images/${ID}/01`,
      `/v1/exercise-images/${ID}`,
    ]) {
      const res = await get(path, alice)
      expect(res.status, path).toBe(404)
      expect(await res.json()).toEqual({ error: 'not_found' })
    }
  })

  it('never reads outside the stills directory', async () => {
    for (const path of [
      '/v1/exercise-images/..%2Fsecret.txt/0',
      '/v1/exercise-images/../secret.txt',
      '/v1/exercise-images/%2E%2E/0',
    ]) {
      const res = await get(path, alice)
      expect([400, 404], path).toContain(res.status)
    }
  })
})

describe('stills', () => {
  it('stillFile resolves only catalogue frames inside the directory', () => {
    expect(stillFile('/data/stills', ID, '0')).toBe(join('/data/stills', ID, '0.jpg'))
    expect(stillFile('/data/stills', ID, '1')).toBe(join('/data/stills', ID, '1.jpg'))
    expect(stillFile('/data/stills', ID, '2')).toBeNull()
    expect(stillFile('/data/stills', 'Nope', '0')).toBeNull()
    expect(stillFile('/data/stills', '..', '0')).toBeNull()
  })

  it('keeps stills beside the database unless EXERCISE_STILLS_DIR says otherwise', () => {
    expect(stillsDirFrom({})).toBe(join('data', 'exercise-stills'))
    expect(stillsDirFrom({ DATABASE_PATH: '/srv/gym/app.db' })).toBe('/srv/gym/exercise-stills')
    expect(
      stillsDirFrom({ DATABASE_PATH: '/srv/gym/app.db', EXERCISE_STILLS_DIR: '/media/stills' }),
    ).toBe('/media/stills')
  })
})
