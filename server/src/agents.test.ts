import { mkdtempSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { TOKEN_SCOPES } from './auth.ts'
import { openDatabase } from './db.ts'
import { tokenHash } from './secrets.ts'
import { storageUsed } from './storage-budget.ts'

const T = '2026-12-01T12:00:00.000Z'
const uid = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'
const password = 'synthetic password for tests'

let dir: string
let db: DatabaseSync
let server: Server
let base: string
let alice: string
let bob: string
let aliceId: string
let bobId: string
let next = 100

const newId = () => uid(next++)

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'gym-agents-'))
  db = openDatabase(join(dir, 'app.db'))
  server = createApp({
    db,
    version: 'test',
    passkeys: { rpId: 'gym.example.test', origin: 'https://gym.example.test' },
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const { createAuth } = await import('./auth.ts')
  const auth = createAuth(db)
  aliceId = (await auth.provision({ login: 'alice', displayName: 'Alice', password })).userId
  bobId = (await auth.provision({ login: 'bob', displayName: 'Bob', password })).userId
  alice = auth.issueSession(aliceId, 'Phone').token
  bob = auth.issueSession(bobId, 'Phone').token
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  db.exec('UPDATE users SET disabled_at = NULL')
})

async function call(method: string, path: string, token?: string | null, body?: unknown) {
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

async function mintToken(owner: string, scopes: readonly string[], extra: object = {}) {
  const res = await call('POST', '/v1/tokens', owner, { name: 'coach', scopes, ...extra })
  expect(res.status).toBe(201)
  return res.body as { id: string; token: string; expiresAt: string; scopes: string[] }
}

const mutate = (token: string, name: string, args: object, id = newId()) =>
  call('POST', `/v1/mutations/${name}`, token, { id, args })

function workoutArgs(id: string) {
  return { id, routineId: null, startedAt: T, endedAt: null, name: null, note: null }
}

function setArgs(id: string, workoutId: string) {
  return {
    id,
    workoutId,
    position: 0,
    exerciseId: BENCH,
    kind: 'working',
    load: { value: 100, unit: 'kg' },
    reps: 5,
    rir: null,
    completedAt: T,
  }
}

function routineItemArgs(id: string, routineId: string) {
  return {
    id,
    routineId,
    position: 0,
    exerciseId: BENCH,
    targetSets: 3,
    reps: { min: 5, max: 8 },
    targetRir: null,
    restSeconds: null,
    progression: { kind: 'none' },
    note: null,
  }
}

const bodyOf = (table: string, id: string) => {
  const row = db.prepare(`SELECT body, deleted_at FROM ${table} WHERE id = ?`).get(id)
  return row && { ...JSON.parse(String(row.body)), deletedAt: row.deleted_at }
}

describe('F8 scoped agent tokens', () => {
  it('token secret is shown once and only its hash is stored', async () => {
    const created = await mintToken(alice, ['training:read'])
    expect(created.token).toMatch(/^gnt_[A-Za-z0-9_-]{43}$/)
    const stored = db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(created.id)
    expect(stored?.token_hash).toBe(tokenHash(created.token))
    expect(JSON.stringify(stored)).not.toContain(created.token.slice(4))
    const listed = await call('GET', '/v1/tokens', alice)
    expect(listed.status).toBe(200)
    expect(JSON.stringify(listed.body)).not.toContain(created.token.slice(4))
    expect(listed.body.tokens).toContainEqual({
      id: created.id,
      name: 'coach',
      scopes: ['training:read'],
      createdAt: expect.any(String),
      expiresAt: created.expiresAt,
      lastUsedAt: null,
      revokedAt: null,
    })
  })

  it('token without expiry is rejected', async () => {
    for (const expiresInDays of [null, 0, 366, 1.5]) {
      const res = await call('POST', '/v1/tokens', alice, {
        name: 'x',
        scopes: ['training:read'],
        expiresInDays,
      })
      expect(res).toEqual({ status: 400, body: { error: 'invalid_input' } })
    }
    const fallback = await mintToken(alice, ['training:read'])
    const days = (Date.parse(fallback.expiresAt) - Date.now()) / 86_400_000
    expect(Math.round(days)).toBe(90)
    for (const scopes of [[], ['session:manage'], ['tokens:manage'], ['whoop:read']]) {
      const res = await call('POST', '/v1/tokens', alice, { name: 'x', scopes })
      expect(res.status).toBe(400)
    }
  })

  it('expired or revoked token is refused', async () => {
    const expired = await mintToken(alice, ['training:read'], { expiresInDays: 1 })
    db.prepare('UPDATE api_tokens SET expires_at = ? WHERE id = ?').run(T, expired.id)
    expect((await call('GET', '/v1/sync/pull', expired.token)).status).toBe(401)
    const revoked = await mintToken(alice, ['training:read'])
    expect((await call('DELETE', `/v1/tokens/${revoked.id}`, alice)).status).toBe(204)
    expect((await call('GET', '/v1/sync/pull', revoked.token)).status).toBe(401)
  })

  it('revocation takes effect on the next request', async () => {
    const token = await mintToken(alice, ['training:read'])
    expect((await call('GET', '/v1/catalogue', token.token)).status).toBe(200)
    expect((await call('DELETE', `/v1/tokens/${token.id}`, alice)).status).toBe(204)
    expect((await call('GET', '/v1/catalogue', token.token)).status).toBe(401)
    // Revoking again is idempotent; the list keeps the revoked token for review.
    expect((await call('DELETE', `/v1/tokens/${token.id}`, alice)).status).toBe(204)
    const listed = await call('GET', '/v1/tokens', alice)
    expect(listed.body.tokens.find((t: { id: string }) => t.id === token.id)?.revokedAt).toEqual(
      expect.any(String),
    )
  })

  it('token with training:read cannot call a write mutation and gets 403 naming the scope', async () => {
    const { token } = await mintToken(alice, ['training:read'])
    const res = await mutate(token, 'startWorkout', workoutArgs(newId()))
    expect(res).toEqual({ status: 403, body: { error: 'forbidden', scope: 'workouts:write' } })
    const push = await call('POST', '/v1/sync/push', token, {
      mutations: [
        { id: newId(), name: 'createRoutine', args: { id: newId(), name: 'R', note: null } },
      ],
    })
    expect(push).toEqual({ status: 403, body: { error: 'forbidden', scope: 'routines:write' } })
    const writer = await mintToken(alice, ['workouts:write'])
    expect(await call('GET', '/v1/sync/pull', writer.token)).toEqual({
      status: 403,
      body: { error: 'forbidden', scope: 'training:read' },
    })
  })

  it('token cannot create, list or revoke tokens or manage passkeys or sessions', async () => {
    const all = await mintToken(alice, TOKEN_SCOPES)
    const target = await mintToken(alice, ['training:read'])
    const sessionId = (await call('GET', '/v1/sessions', alice)).body.sessions[0].id
    const attempts: [string, string, unknown?][] = [
      ['POST', '/v1/tokens', { name: 'x', scopes: ['training:read'] }],
      ['GET', '/v1/tokens'],
      ['DELETE', `/v1/tokens/${target.id}`],
      ['POST', '/v1/auth/passkeys/register/options', {}],
      ['POST', '/v1/auth/passkeys/register/verify', { ceremonyId: 'x', response: {} }],
      ['GET', '/v1/sessions'],
      ['DELETE', `/v1/sessions/${sessionId}`],
      ['POST', '/v1/auth/logout'],
      ['GET', '/v1/agent-mutations'],
      ['POST', `/v1/agent-mutations/${newId()}/revert`],
      ['GET', '/v1/audit'],
    ]
    for (const [method, path, body] of attempts) {
      const res = await call(method, path, all.token, body)
      expect([path, res.status]).toEqual([path, 403])
    }
    expect((await call('GET', '/v1/catalogue', target.token)).status).toBe(200)
    expect((await call('GET', '/v1/sessions', alice)).body.sessions).toHaveLength(1)
  })

  it("token cannot pull another user's changes", async () => {
    const routineId = newId()
    expect(
      (await mutate(bob, 'createRoutine', { id: routineId, name: 'Bob only', note: null })).status,
    ).toBe(200)
    const { token } = await mintToken(alice, ['training:read'])
    const pulled = await call('GET', '/v1/sync/pull?limit=250', token)
    expect(pulled.status).toBe(200)
    expect(JSON.stringify(pulled.body)).not.toContain(routineId)
    expect(pulled.body.changes.every((c: { id: string }) => c.id !== bobId)).toBe(true)
  })

  it('a training:read token gets no body or nutrition rows and default nutrition targets', async () => {
    const day = new Date().toISOString().slice(0, 10)
    expect(
      (
        await mutate(alice, 'setWeighIn', {
          id: newId(),
          day,
          load: { value: 80, unit: 'kg' },
          measuredAt: new Date().toISOString(),
          source: 'manual',
          healthSampleId: null,
        })
      ).status,
    ).toBe(200)
    const supplementId = newId()
    await mutate(alice, 'createSupplement', { id: supplementId, name: 'Creatine' })
    await mutate(alice, 'setNutritionTarget', {
      id: aliceId,
      dayType: 'training',
      field: 'kcal',
      value: 2900,
    })
    const pull = async (scopes: string[]) => {
      const { id, token } = await mintToken(alice, scopes)
      const res = await call('GET', '/v1/sync/pull?limit=250', token)
      expect(res.status).toBe(200)
      expect((await call('DELETE', `/v1/tokens/${id}`, alice)).status).toBe(204)
      return res.body.changes as { table: string; row?: Record<string, unknown> }[]
    }
    const tables = (changes: { table: string }[]) => new Set(changes.map((c) => c.table))
    const plain = await pull(['training:read'])
    expect(tables(plain)).not.toContain('weigh_ins')
    expect(tables(plain)).not.toContain('supplements')
    // The colon matters: a random row id can contain 2900.
    expect(JSON.stringify(plain)).not.toContain(':2900')
    expect(plain.find((c) => c.table === 'settings')?.row).toMatchObject({ displayName: 'Alice' })

    const body = await pull(['training:read', 'body:read'])
    expect(tables(body)).toContain('weigh_ins')
    expect(tables(body)).not.toContain('supplements')
    const food = await pull(['training:read', 'nutrition:read'])
    expect(tables(food)).toContain('supplements')
    expect(tables(food)).not.toContain('weigh_ins')
    expect(JSON.stringify(food)).toContain(':2900')
    // The owner's own session still sees everything.
    const own = await call('GET', '/v1/sync/pull?limit=250', alice)
    expect(tables(own.body.changes)).toContain('weigh_ins')
  })

  it('the goal weight reaches only body:read tokens and the owner (D17)', async () => {
    const goal = { value: 78, unit: 'kg' }
    expect(
      (await mutate(alice, 'updateSettings', { id: aliceId, patch: { goalWeight: goal } })).status,
    ).toBe(200)
    const settingsRowFor = async (token: string) => {
      const res = await call('GET', '/v1/sync/pull?limit=250', token)
      expect(res.status).toBe(200)
      const changes = res.body.changes as { table: string; row?: Record<string, unknown> }[]
      return changes.findLast((c) => c.table === 'settings')?.row
    }
    const plain = await mintToken(alice, ['training:read'])
    expect(await settingsRowFor(plain.token)).toMatchObject({
      displayName: 'Alice',
      goalWeight: null,
    })
    const body = await mintToken(alice, ['training:read', 'body:read'])
    expect(await settingsRowFor(body.token)).toMatchObject({ goalWeight: goal })
    expect(await settingsRowFor(alice)).toMatchObject({ goalWeight: goal })

    // A settings writer without body:read gets only the row id back, never the stored goal.
    const writer = await mintToken(alice, ['settings:write'])
    const echo = await mutate(writer.token, 'updateSettings', {
      id: aliceId,
      patch: { unit: 'lb' },
    })
    expect(echo.status).toBe(200)
    expect(JSON.stringify(echo.body)).not.toContain('goalWeight')
    expect(echo.body.result).toEqual({ id: aliceId })
    for (const { id } of [plain, body, writer])
      expect((await call('DELETE', `/v1/tokens/${id}`, alice)).status).toBe(204)
  })

  it('the weight-loss opt-out is hidden without body:read, and only the owner lifts it', async () => {
    const set = (token: string, noLossTargets: boolean) =>
      mutate(token, 'updateSettings', { id: aliceId, patch: { noLossTargets } })
    expect((await set(alice, true)).status).toBe(200)
    const shownTo = async (token: string) => {
      const res = await call('GET', '/v1/sync/pull?limit=250', token)
      const changes = res.body.changes as { table: string; row?: Record<string, unknown> }[]
      return changes.findLast((c) => c.table === 'settings')?.row?.noLossTargets
    }
    const plain = await mintToken(alice, ['training:read'])
    expect(await shownTo(plain.token)).toBe(false)
    const agent = await mintToken(alice, [
      'training:read',
      'settings:write',
      'body:read',
      'body:write',
    ])
    expect(await shownTo(agent.token)).toBe(true)
    expect(await set(agent.token, false)).toEqual({
      status: 403,
      body: { error: 'forbidden', scope: 'loss_limits:lift' },
    })
    expect((await set(agent.token, true)).status).toBe(200)
    expect((await set(alice, false)).status).toBe(200)
    for (const { id } of [plain, agent])
      expect((await call('DELETE', `/v1/tokens/${id}`, alice)).status).toBe(204)
  })

  it('a body or nutrition write needs the matching read scope', async () => {
    // A token that writes rows it cannot read learns which days hold one anyway (a kept-out
    // Health weigh-in, a reused row id, the change counter), so there is no such token.
    for (const scopes of [['body:write'], ['nutrition:write'], ['training:read', 'body:write']])
      expect(await call('POST', '/v1/tokens', alice, { name: 'blind', scopes })).toEqual({
        status: 400,
        body: expect.objectContaining({ error: 'invalid_input' }),
      })
    const day = '2026-11-20'
    const weighIn = (id: string, source: 'manual' | 'health') => ({
      id,
      day,
      load: { value: 81, unit: 'kg' },
      measuredAt: '2026-11-20T07:00:00.000Z',
      source,
      healthSampleId: source === 'health' ? 'sample-1' : null,
    })
    const existing = newId()
    const owned = await mutate(alice, 'setWeighIn', weighIn(existing, 'manual'))
    expect(owned.body.result).toEqual({ id: existing })
    // A token made before the rule, holding the write scopes alone, is refused when it writes.
    const old = await mintToken(alice, [
      'body:read',
      'body:write',
      'nutrition:read',
      'nutrition:write',
    ])
    db.prepare('UPDATE api_tokens SET scopes = ? WHERE id = ?').run(
      JSON.stringify(['body:write', 'body:delete', 'nutrition:write', 'settings:write']),
      old.id,
    )
    const refused = (scope: string) => ({ status: 403, body: { error: 'forbidden', scope } })
    for (const otherDay of [day, '2026-11-21']) {
      expect(
        await mutate(old.token, 'setWeighIn', { ...weighIn(newId(), 'health'), day: otherDay }),
      ).toEqual(refused('body:read'))
      expect(await mutate(old.token, 'removeWeighIn', { day: otherDay })).toEqual(
        refused('body:read'),
      )
      expect(await mutate(old.token, 'clearNutritionDay', { day: otherDay })).toEqual(
        refused('nutrition:read'),
      )
    }
    // A settings field another area owns needs that area's read scope too.
    expect(
      await mutate(old.token, 'updateSettings', {
        id: aliceId,
        patch: { goalWeight: { value: 80, unit: 'kg' } },
      }),
    ).toEqual(refused('body:read'))
    const reader = await mintToken(alice, ['body:write', 'body:read'])
    const seen = await mutate(reader.token, 'setWeighIn', weighIn(newId(), 'health'))
    expect(seen.body.result).toEqual({ id: existing })
    for (const { id } of [old, reader])
      expect((await call('DELETE', `/v1/tokens/${id}`, alice)).status).toBe(204)
  })

  it('GET /v1/me names the caller and what it may do', async () => {
    const { id, token } = await mintToken(alice, ['training:read', 'body:read'])
    expect(await call('GET', '/v1/me', token)).toEqual({
      status: 200,
      body: { userId: aliceId, kind: 'token', tokenId: id, scopes: ['training:read', 'body:read'] },
    })
    const own = await call('GET', '/v1/me', alice)
    expect(own.body).toMatchObject({ userId: aliceId, kind: 'session' })
    expect(own.body.scopes).toEqual(expect.arrayContaining(['body:read', 'workouts:delete']))
    expect((await call('GET', '/v1/me', null)).status).toBe(401)
    expect((await call('DELETE', `/v1/tokens/${id}`, alice)).status).toBe(204)
  })

  it('mutation receipts record token id for token actors', async () => {
    const coach = await mintToken(alice, ['routines:write'])
    const viaToken = newId()
    const viaSession = newId()
    await mutate(coach.token, 'createRoutine', { id: newId(), name: 'Agent', note: null }, viaToken)
    await mutate(alice, 'createRoutine', { id: newId(), name: 'Mine', note: null }, viaSession)
    const row = (id: string) =>
      db.prepare('SELECT actor_kind, token_id, applied_at FROM mutations WHERE id = ?').get(id)
    expect(row(viaToken)).toEqual({
      actor_kind: 'token',
      token_id: coach.id,
      applied_at: expect.any(String),
    })
    expect(row(viaSession)).toEqual({
      actor_kind: 'session',
      token_id: null,
      applied_at: expect.any(String),
    })
  })

  it('the profile and the goals reach only body:read tokens and the owner (step 4b)', async () => {
    const profile = {
      sex: 'female',
      birthYear: 1990,
      heightCm: 168,
      maxHr: null,
      injuryLast12Months: false,
      restartingRunning: true,
    }
    const goalId = '019adc00-0000-7000-8000-00000000a001'
    expect(
      (await mutate(alice, 'updateSettings', { id: aliceId, patch: { profile } })).status,
    ).toBe(200)
    expect(
      (await mutate(alice, 'createGoal', { id: goalId, kind: 'lose', ratePctPerWeek: -0.5 }))
        .status,
    ).toBe(200)
    const pulled = async (token: string) => {
      const res = await call('GET', '/v1/sync/pull?limit=250', token)
      expect(res.status).toBe(200)
      const changes = res.body.changes as { table: string; row?: Record<string, unknown> }[]
      return {
        profile: changes.findLast((c) => c.table === 'settings')?.row?.profile,
        goals: changes.filter((c) => c.table === 'goals').length,
      }
    }
    const empty = {
      sex: null,
      birthYear: null,
      heightCm: null,
      maxHr: null,
      injuryLast12Months: null,
      restartingRunning: null,
    }
    const plain = await mintToken(alice, ['training:read'])
    expect(await pulled(plain.token)).toEqual({ profile: empty, goals: 0 })
    const body = await mintToken(alice, ['training:read', 'body:read'])
    expect(await pulled(body.token)).toEqual({ profile, goals: 1 })
    expect(await pulled(alice)).toEqual({ profile, goals: 1 })

    // Writing either needs body:write.
    const settingsOnly = await mintToken(alice, ['settings:write'])
    expect(
      await mutate(settingsOnly.token, 'updateSettings', { id: aliceId, patch: { profile } }),
    ).toEqual({ status: 403, body: { error: 'forbidden', scope: 'body:write' } })
    expect(
      (await mutate(settingsOnly.token, 'updateGoal', { id: goalId, patch: { primary: true } }))
        .status,
    ).toBe(403)
    expect((await mutate(alice, 'deleteGoal', { id: goalId })).status).toBe(200)
    for (const { id } of [plain, body, settingsOnly])
      expect((await call('DELETE', `/v1/tokens/${id}`, alice)).status).toBe(204)
  })

  it('an agent gets a cardio session without the numbers that came from the wearable (step 5a)', async () => {
    const session = (n: number, extra: object) => ({
      id: `019adc00-0000-7000-8000-00000000b00${n}`,
      source: 'manual',
      sport: 'run',
      startedAt: `2026-11-2${n}T07:00:00Z`,
      endedAt: `2026-11-2${n}T07:40:00Z`,
      durationS: 2400,
      distanceM: 8000,
      avgHr: 150,
      maxHr: 176,
      zoneS: [0, 300, 900, 900, 300, 0],
      ...extra,
    })
    const worn = session(1, { intensitySource: 'whoop', strain: 11.4 })
    const own = session(2, { intensitySource: 'health-hr' })
    for (const row of [worn, own])
      expect((await mutate(alice, 'logCardioSession', row)).status).toBe(200)
    const pulled = async (token: string) => {
      const res = await call('GET', '/v1/sync/pull?limit=250', token)
      expect(res.status).toBe(200)
      const changes = res.body.changes as { table: string; id: string; row?: object }[]
      return [worn.id, own.id].map((id) => changes.findLast((c) => c.id === id)?.row)
    }
    expect(await pulled(alice)).toMatchObject([worn, own])
    const agent = await mintToken(alice, ['training:read', 'workouts:write'])
    const [hidden, shown] = await pulled(agent.token)
    expect(hidden).toMatchObject({
      distanceM: 8000,
      durationS: 2400,
      avgHr: null,
      maxHr: null,
      zoneS: null,
      strain: null,
      intensitySource: null,
    })
    // Heart rate counted from Apple Health is usually the wearable's too: hidden alike.
    expect(shown).toMatchObject({
      distanceM: 8000,
      avgHr: null,
      zoneS: null,
      intensitySource: null,
    })
    // An agent's edit of the session it sees does not wipe what it could not see.
    expect(
      (await mutate(agent.token, 'updateCardioSession', { id: worn.id, patch: { rpe: 6 } })).status,
    ).toBe(200)
    expect((await pulled(alice))[0]).toMatchObject({ ...worn, rpe: 6 })
    // What it cannot read it cannot write: not change, not wipe, not invent on a new session.
    const refused = { status: 403, body: { error: 'forbidden', scope: 'cardio:intensity' } }
    for (const patch of [{ avgHr: 120 }, { strain: 3 }, { intensitySource: null, zoneS: null }])
      expect(await mutate(agent.token, 'updateCardioSession', { id: worn.id, patch })).toEqual(
        refused,
      )
    const plain = {
      id: '019adc00-0000-7000-8000-00000000b003',
      source: 'manual',
      sport: 'run',
      startedAt: '2026-11-23T07:00:00Z',
      endedAt: '2026-11-23T07:40:00Z',
      durationS: 2400,
    }
    expect(
      await mutate(agent.token, 'logCardioSession', {
        ...plain,
        avgHr: 150,
        intensitySource: 'whoop',
      }),
    ).toEqual(refused)
    // Nulls are what the form sends for "nothing": allowed.
    expect(
      (await mutate(agent.token, 'logCardioSession', { ...plain, avgHr: null, zoneS: null }))
        .status,
    ).toBe(200)
    expect((await mutate(alice, 'deleteCardioSession', { id: plain.id })).status).toBe(200)
    expect((await pulled(alice))[0]).toMatchObject({ ...worn, rpe: 6 })
    for (const { id } of [worn, own])
      expect((await mutate(alice, 'deleteCardioSession', { id })).status).toBe(200)
    expect((await call('DELETE', `/v1/tokens/${agent.id}`, alice)).status).toBe(204)
  })

  it('an agent can propose a change but never approve one (step 8b)', async () => {
    const routineId = '019adc00-0000-7000-8000-00000000c001'
    expect(
      (await mutate(alice, 'createRoutine', { id: routineId, name: 'Legs', note: null })).status,
    ).toBe(200)
    const agent = await mintToken(alice, ['training:read', 'proposals:write'])
    const reader = await mintToken(alice, ['training:read', 'routines:write'])
    const proposal = {
      id: '019adc00-0000-7000-8000-00000000c002',
      title: 'Rename the leg day',
      why: 'Two leg days need different names.',
      citation: 'Owner preference',
      changes: [{ name: 'updateRoutine', args: { id: routineId, patch: { name: 'Legs A' } } }],
    }
    // Proposing needs its own scope, and the agent needs no write scope for what it proposes.
    expect(await mutate(reader.token, 'proposeChange', proposal)).toEqual({
      status: 403,
      body: { error: 'forbidden', scope: 'proposals:write' },
    })
    expect((await mutate(agent.token, 'proposeChange', proposal)).status).toBe(200)
    const rowOf = async (token: string, id: string) => {
      const res = await call('GET', '/v1/sync/pull?limit=250', token)
      const changes = res.body.changes as { id: string; row?: Record<string, unknown> }[]
      return changes.findLast((c) => c.id === id)?.row
    }
    expect(await rowOf(agent.token, proposal.id)).toMatchObject({ status: 'pending', version: 1 })
    expect(await rowOf(alice, routineId)).toMatchObject({ name: 'Legs' })
    // A proposal shows the values it proposes, so a token reads it only with the read scope of
    // everything in it: a proposed weigh-in is body data.
    const weighIn = {
      id: '019adc00-0000-7000-8000-00000000c003',
      title: 'Log this morning',
      why: 'You told me the number.',
      citation: 'Owner preference',
      changes: [
        {
          name: 'setWeighIn',
          args: {
            id: '019adc00-0000-7000-8000-00000000c004',
            day: '2026-12-01',
            load: { value: 81.5, unit: 'kg' },
            measuredAt: '2026-12-01T07:00:00Z',
            source: 'manual',
          },
        },
      ],
    }
    expect((await mutate(agent.token, 'proposeChange', weighIn)).status).toBe(200)
    const bodyReader = await mintToken(alice, ['training:read', 'body:read'])
    expect(await rowOf(agent.token, weighIn.id)).toBeUndefined()
    expect(await rowOf(reader.token, weighIn.id)).toBeUndefined()
    expect(await rowOf(bodyReader.token, weighIn.id)).toMatchObject({ status: 'pending' })
    expect(await rowOf(alice, weighIn.id)).toMatchObject({ status: 'pending' })
    expect(await rowOf(reader.token, proposal.id)).toMatchObject({ status: 'pending' })
    expect(
      (await mutate(alice, 'decideProposal', { id: weighIn.id, decision: 'decline' })).status,
    ).toBe(200)
    expect((await call('DELETE', `/v1/tokens/${bodyReader.id}`, alice)).status).toBe(204)
    // No token can decide, whatever it holds: that is the owner's own session only.
    const decide = (token: string, decision: string) =>
      mutate(token, 'decideProposal', { id: proposal.id, decision })
    for (const decision of ['approve', 'decline'])
      expect(await decide(agent.token, decision)).toEqual({
        status: 403,
        body: { error: 'forbidden', scope: 'proposals:decide' },
      })
    expect(await rowOf(alice, routineId)).toMatchObject({ name: 'Legs' })
    // The owner approves: the change is applied by the normal mutation, once.
    expect((await decide(alice, 'approve')).status).toBe(200)
    expect(await rowOf(alice, routineId)).toMatchObject({ name: 'Legs A' })
    expect(await rowOf(alice, proposal.id)).toMatchObject({ status: 'approved' })
    expect((await decide(alice, 'decline')).status).toBe(400)
    expect(await rowOf(alice, routineId)).toMatchObject({ name: 'Legs A' })
    expect((await mutate(alice, 'deleteRoutine', { id: routineId })).status).toBe(200)
    for (const token of [agent, reader])
      expect((await call('DELETE', `/v1/tokens/${token.id}`, alice)).status).toBe(204)
  })

  it('updateSettings needs body:write for goalWeight and nutrition:write for targets', async () => {
    const settingsOnly = await mintToken(alice, ['settings:write'])
    const withBody = await mintToken(alice, ['settings:write', 'body:write', 'body:read'])
    const withNutrition = await mintToken(alice, [
      'settings:write',
      'nutrition:write',
      'nutrition:read',
    ])
    const goalWeight = { value: 80, unit: 'kg' }
    const nutritionTargets = {
      training: { kcal: 2800, proteinG: 180, fiberG: 30 },
      rest: { kcal: 2400, proteinG: 180, fiberG: 30 },
    }
    const update = (token: string, patch: object) =>
      mutate(token, 'updateSettings', { id: aliceId, patch })
    expect(await update(settingsOnly.token, { goalWeight })).toEqual({
      status: 403,
      body: { error: 'forbidden', scope: 'body:write' },
    })
    expect(await update(settingsOnly.token, { nutritionTargets })).toEqual({
      status: 403,
      body: { error: 'forbidden', scope: 'nutrition:write' },
    })
    // Mixed with an allowed field, the whole mutation is refused and nothing changes.
    const before = bodyOf('settings', aliceId)
    expect((await update(settingsOnly.token, { unit: 'lb', goalWeight })).status).toBe(403)
    expect((await update(withBody.token, { nutritionTargets })).status).toBe(403)
    expect(bodyOf('settings', aliceId)).toEqual(before)
    // Other fields need only settings:write; the extra scope opens its field.
    expect((await update(settingsOnly.token, { unit: 'kg' })).status).toBe(200)
    expect((await update(withBody.token, { goalWeight })).status).toBe(200)
    expect((await update(withNutrition.token, { nutritionTargets })).status).toBe(200)
    expect(bodyOf('settings', aliceId)).toMatchObject({ goalWeight, nutritionTargets })
    // The owner's session holds every scope.
    expect((await update(alice, { goalWeight: null, unit: 'kg' })).status).toBe(200)
    for (const { id } of [settingsOnly, withBody, withNutrition])
      expect((await call('DELETE', `/v1/tokens/${id}`, alice)).status).toBe(204)
  })

  it('deleteWorkout requires workouts:delete', async () => {
    const writer = await mintToken(alice, ['workouts:write'])
    const deleter = await mintToken(alice, ['workouts:write', 'workouts:delete'])
    const workoutId = newId()
    const setId = newId()
    expect((await mutate(writer.token, 'startWorkout', workoutArgs(workoutId))).status).toBe(200)
    expect((await mutate(writer.token, 'logSet', setArgs(setId, workoutId))).status).toBe(200)
    for (const [name, id] of [
      ['deleteSet', setId],
      ['deleteWorkout', workoutId],
    ] as const) {
      expect(await mutate(writer.token, name, { id })).toEqual({
        status: 403,
        body: { error: 'forbidden', scope: 'workouts:delete' },
      })
    }
    // Other archive mutations keep their area's write scope; the owner keeps full rights.
    expect((await mutate(deleter.token, 'deleteSet', { id: setId })).status).toBe(200)
    expect((await mutate(alice, 'deleteWorkout', { id: workoutId })).status).toBe(200)
  })

  it('removing a goal, plan version, weigh-in or measurement requires body:delete', async () => {
    const writer = await mintToken(alice, ['body:read', 'body:write'])
    const deleter = await mintToken(alice, ['body:read', 'body:write', 'body:delete'])
    const [first, second] = [newId(), newId()]
    const forbidden = { status: 403, body: { error: 'forbidden', scope: 'body:delete' } }
    expect(
      (await mutate(writer.token, 'createGoal', { id: first, kind: 'lose', ratePctPerWeek: -0.5 }))
        .status,
    ).toBe(200)
    // Writing goals does not carry the right to remove one, or a plan made for it.
    expect(await mutate(writer.token, 'deleteGoal', { id: first })).toEqual(forbidden)
    expect(await mutate(writer.token, 'deletePlanVersion', { id: newId() })).toEqual(forbidden)
    expect((await mutate(deleter.token, 'deletePlanVersion', { id: newId() })).status).not.toBe(403)
    expect((await mutate(deleter.token, 'deleteGoal', { id: first })).status).toBe(200)
    // Body history too: a day's weigh-in or measurement, there or not.
    for (const name of ['removeWeighIn', 'removeMeasurement'] as const) {
      expect(await mutate(writer.token, name, { day: '2026-01-05' })).toEqual(forbidden)
      expect((await mutate(deleter.token, name, { day: '2026-01-05' })).status).toBe(200)
    }
    // The delete scope alone writes nothing; the owner keeps full rights.
    const onlyDelete = await mintToken(alice, ['body:delete'])
    expect(
      (await mutate(alice, 'createGoal', { id: second, kind: 'gain', ratePctPerWeek: 0.25 }))
        .status,
    ).toBe(200)
    expect(await mutate(onlyDelete.token, 'deleteGoal', { id: second })).toEqual({
      status: 403,
      body: { error: 'forbidden', scope: 'body:write' },
    })
    expect((await mutate(alice, 'deleteGoal', { id: second })).status).toBe(200)
    for (const { id } of [writer, deleter, onlyDelete])
      expect((await call('DELETE', `/v1/tokens/${id}`, alice)).status).toBe(204)
  })

  it('a measurement length is taken or refused the same whatever the day holds', async () => {
    const agent = await mintToken(alice, ['body:write', 'body:read'])
    const [held, inches, empty] = ['2026-02-02', '2026-02-04', '2026-02-03']
    const change = (day: string, extra: object) => ({ id: newId(), day, unit: 'cm', ...extra })
    expect(
      (await mutate(alice, 'setMeasurement', change(held, { values: { waist: 80, hips: 95 } })))
        .status,
    ).toBe(200)
    expect(
      (
        await mutate(alice, 'setMeasurement', {
          ...change(inches, { values: { waist: 32 } }),
          unit: 'in',
        })
      ).status,
    ).toBe(200)
    // A length a row in one unit would take and a row in the other would not is refused on
    // every day: the change is checked against both units before any row is read.
    for (const probe of [
      { unit: 'in', values: { hips: 0.04 } },
      { unit: 'in', values: { neck: 120.04 } },
      { unit: 'cm', values: { neck: 0.1 } },
    ])
      for (const day of [held, inches, empty])
        expect(
          (await mutate(agent.token, 'setMeasurement', { ...change(day, {}), ...probe })).status,
        ).toBe(400)
    // The limits themselves are taken on every day.
    for (const probe of [
      { unit: 'in', values: { neck: 120 } },
      { unit: 'cm', values: { neck: 304.8 } },
      { unit: 'cm', values: { neck: 0.2 } },
    ])
      for (const day of [held, inches, empty])
        expect(
          (await mutate(agent.token, 'setMeasurement', { ...change(day, {}), ...probe })).status,
        ).toBe(200)
    // An agent and the owner can clear one value of a day that keeps another.
    for (const who of [agent.token, alice])
      expect(
        (await mutate(who, 'setMeasurement', change(held, { values: { hips: null } }))).status,
      ).toBe(200)
    for (const day of [held, inches, empty])
      expect((await mutate(alice, 'removeMeasurement', { day })).status).toBe(200)
    expect((await call('DELETE', `/v1/tokens/${agent.id}`, alice)).status).toBe(204)
  })

  it('deleteCardioSession requires workouts:delete', async () => {
    const writer = await mintToken(alice, ['workouts:write'])
    const deleter = await mintToken(alice, ['workouts:write', 'workouts:delete'])
    const run = (id: string) => ({
      id,
      source: 'manual',
      sport: 'run',
      startedAt: '2026-11-23T07:00:00Z',
      endedAt: '2026-11-23T07:40:00Z',
      durationS: 2400,
    })
    const [first, second] = [newId(), newId()]
    for (const id of [first, second])
      expect((await mutate(writer.token, 'logCardioSession', run(id))).status).toBe(200)
    // A session is training history, and may hold heart rate a token could never put back.
    expect(await mutate(writer.token, 'deleteCardioSession', { id: first })).toEqual({
      status: 403,
      body: { error: 'forbidden', scope: 'workouts:delete' },
    })
    expect((await mutate(deleter.token, 'deleteCardioSession', { id: first })).status).toBe(200)
    expect((await mutate(alice, 'deleteCardioSession', { id: second })).status).toBe(200)
    for (const { id } of [writer, deleter])
      expect((await call('DELETE', `/v1/tokens/${id}`, alice)).status).toBe(204)
  })

  it('coach preset token cannot write workouts', async () => {
    const coach = await mintToken(alice, ['training:read', 'routines:write'])
    expect((await mutate(coach.token, 'startWorkout', workoutArgs(newId()))).status).toBe(403)
    expect(
      (await mutate(coach.token, 'createRoutine', { id: newId(), name: 'Plan', note: null }))
        .status,
    ).toBe(200)
  })

  it("an owner cannot see or revoke another user's tokens", async () => {
    const bobs = await mintToken(bob, ['training:read'])
    const listed = await call('GET', '/v1/tokens', alice)
    expect(listed.body.tokens.some((t: { id: string }) => t.id === bobs.id)).toBe(false)
    expect(await call('DELETE', `/v1/tokens/${bobs.id}`, alice)).toEqual({
      status: 404,
      body: { error: 'not_found' },
    })
    expect((await call('GET', '/v1/catalogue', bobs.token)).status).toBe(200)
  })
})

describe('F10 agent review and revert', () => {
  it('agent-attributed mutations list in app with token and arguments', async () => {
    const coach = await mintToken(alice, ['routines:write'])
    const mutationId = newId()
    const routineId = newId()
    await mutate(
      coach.token,
      'createRoutine',
      { id: routineId, name: 'Coach plan', note: null },
      mutationId,
    )
    await mutate(alice, 'createRoutine', { id: newId(), name: 'Mine', note: null })
    const res = await call('GET', '/v1/agent-mutations', alice)
    expect(res.status).toBe(200)
    expect(res.body.mutations[0]).toEqual({
      id: mutationId,
      name: 'createRoutine',
      args: { id: routineId, name: 'Coach plan', note: null },
      tokenId: coach.id,
      tokenName: 'coach',
      appliedAt: expect.any(String),
      appliedSeq: expect.any(Number),
      revertedAt: null,
      reason: null,
      rows: [{ table: 'routines', id: routineId }],
    })
    // The owner's own writes are not listed, except the proposals they approved.
    const own = (m: { tokenId: string | null; name: string }) => m.tokenId === null
    expect(
      (res.body.mutations as { tokenId: string | null; name: string }[])
        .filter(own)
        .every((m) => m.name === 'decideProposal'),
    ).toBe(true)
    // Bob sees none of Alice's agent changes.
    const bobs = await call('GET', '/v1/agent-mutations', bob)
    expect(bobs.body.mutations.some((m: { id: string }) => m.id === mutationId)).toBe(false)
  })

  // One token for the reason tests: an account holds at most 20 live tokens.
  let plannerToken: { id: string; token: string } | undefined
  const planner = async () => {
    plannerToken ??= await mintToken(alice, ['routines:write'])
    return plannerToken
  }

  it('shows the trimmed reason an agent gave, and a retry keeps the first reason', async () => {
    const coach = await planner()
    const mutationId = newId()
    const args = { id: newId(), name: 'Deload', note: null }
    const send = (reason: unknown) =>
      call('POST', '/v1/mutations/createRoutine', coach.token, { id: mutationId, args, reason })
    const first = await send('  Deload week after a missed session  ')
    expect(first.status).toBe(200)
    // Same id and args with another reason (or none) is the same write, not a conflict.
    expect(await send('Different words')).toEqual(first)
    expect(
      (await call('POST', '/v1/mutations/createRoutine', coach.token, { id: mutationId, args }))
        .body,
    ).toEqual(first.body)
    const listed = (await call('GET', '/v1/agent-mutations', alice)).body.mutations.find(
      (m: { id: string }) => m.id === mutationId,
    )
    expect(listed.reason).toBe('Deload week after a missed session')
    expect(listed.args).toEqual(args)
  })

  it('refuses an empty, blank, invisible, control-laden or over-long reason and writes nothing', async () => {
    const coach = await planner()
    const invalid = ['', '   ', '​​', '\u0000abc', 'two\nlines', 'x'.repeat(281), 42, null]
    for (const reason of invalid) {
      const id = newId()
      const res = await call('POST', '/v1/mutations/createRoutine', coach.token, {
        id: newId(),
        args: { id, name: 'Nope', note: null },
        reason,
      })
      expect(res, JSON.stringify(reason)).toEqual({ status: 400, body: { error: 'invalid_input' } })
      expect(bodyOf('routines', id)).toBeUndefined()
    }
    // The same refusal through sync push: a NUL-led reason is a 400, never a 500 from SQLite.
    for (const reason of ['\u0000abc', '​']) {
      const id = newId()
      const pushed = await call('POST', '/v1/sync/push', coach.token, {
        mutations: [
          { id: newId(), name: 'createRoutine', args: { id, name: 'Nope', note: null }, reason },
        ],
      })
      expect(pushed, JSON.stringify(reason)).toEqual({
        status: 400,
        body: { error: 'invalid_input' },
      })
      expect(bodyOf('routines', id)).toBeUndefined()
    }
    const longest = await call('POST', '/v1/mutations/createRoutine', coach.token, {
      id: newId(),
      args: { id: newId(), name: 'Max', note: null },
      reason: 'x'.repeat(280),
    })
    expect(longest.status).toBe(200)
  })

  it('carries a reason through sync push, for tokens and for the owner session', async () => {
    const coach = await planner()
    const agentWrite = newId()
    const push = await call('POST', '/v1/sync/push', coach.token, {
      mutations: [
        {
          id: agentWrite,
          name: 'createRoutine',
          args: { id: newId(), name: 'Pushed', note: null },
          reason: 'Batch from the planner',
        },
      ],
    })
    expect(push.status).toBe(200)
    const ownerWrite = newId()
    const own = await call('POST', '/v1/mutations/createRoutine', alice, {
      id: ownerWrite,
      args: { id: newId(), name: 'Mine', note: null },
      reason: 'Owner note',
    })
    expect(own.status).toBe(200)
    const stored = (id: string) =>
      db.prepare('SELECT reason FROM mutations WHERE id = ?').get(id)?.reason
    expect(stored(agentWrite)).toBe('Batch from the planner')
    expect(stored(ownerWrite)).toBe('Owner note')
    const listed = (await call('GET', '/v1/agent-mutations', alice)).body.mutations
    expect(listed.find((m: { id: string }) => m.id === agentWrite).reason).toBe(
      'Batch from the planner',
    )
  })

  it('revert restores prior field values via compensating updates', async () => {
    const routineId = newId()
    const itemId = newId()
    await mutate(alice, 'createRoutine', { id: routineId, name: 'Push', note: 'mine' })
    await mutate(alice, 'addRoutineItem', routineItemArgs(itemId, routineId))
    const coach = await mintToken(alice, ['training:read', 'routines:write'])
    const edit = newId()
    await mutate(
      coach.token,
      'updateRoutineItem',
      { id: itemId, patch: { targetSets: 5, note: 'agent' } },
      edit,
    )
    expect(bodyOf('routine_items', itemId)).toMatchObject({ targetSets: 5, note: 'agent' })
    const before = (await call('GET', '/v1/sync/pull?limit=250', alice)).body.cursor

    const res = await call('POST', `/v1/agent-mutations/${edit}/revert`, alice)
    expect(res).toEqual({
      status: 200,
      body: { id: edit, revertedAt: expect.any(String), appliedSeq: expect.any(Number) },
    })
    expect(bodyOf('routine_items', itemId)).toMatchObject({ targetSets: 3, note: null })
    // The revert reaches clients through the ordinary change feed.
    const pulled = await call('GET', `/v1/sync/pull?cursor=${before}`, alice)
    expect(pulled.body.changes).toEqual([
      expect.objectContaining({ table: 'routine_items', id: itemId, op: 'put' }),
    ])
    expect(await call('POST', `/v1/agent-mutations/${edit}/revert`, alice)).toEqual({
      status: 409,
      body: { error: 'already_reverted' },
    })
    const audit = db
      .prepare("SELECT detail FROM audit_events WHERE kind = 'mutation.reverted'")
      .all()
      .map(({ detail }) => JSON.parse(String(detail)))
    expect(audit).toContainEqual({ mutationId: edit, name: 'updateRoutineItem' })
  })

  it('reverting an agent’s plan edit restores the plan, and is refused once the person edited it', async () => {
    const routineId = newId()
    const days = (id: string | null) => ({ id: aliceId, patch: { week: { tue: id } } })
    expect((await mutate(alice, 'editPlan', days(routineId))).status).toBe(200)
    const before = bodyOf('plan', aliceId)
    const reader = await mintToken(alice, ['training:read'])
    expect(await mutate(reader.token, 'editPlan', days(null))).toEqual({
      status: 403,
      body: { error: 'forbidden', scope: 'routines:write' },
    })
    const coach = await mintToken(alice, ['routines:write'])
    const revert = (id: string) => call('POST', `/v1/agent-mutations/${id}/revert`, alice)
    const edit = newId()
    const patch = { week: { fri: routineId }, overrides: { '2026-12-03': 'rest' } }
    await mutate(coach.token, 'editPlan', { id: aliceId, patch }, edit)
    expect(bodyOf('plan', aliceId)).toMatchObject({
      week: { tue: routineId, fri: routineId },
      overrides: { '2026-12-03': 'rest' },
    })
    expect((await revert(edit)).status).toBe(200)
    expect(bodyOf('plan', aliceId)).toEqual(before)

    const later = newId()
    await mutate(coach.token, 'editPlan', { id: aliceId, patch }, later)
    await mutate(alice, 'editPlan', days(null))
    expect(await revert(later)).toEqual({
      status: 409,
      body: { error: 'revert_conflict', table: 'plan', rowId: aliceId },
    })
    for (const token of [reader, coach])
      expect((await call('DELETE', `/v1/tokens/${token.id}`, alice)).status).toBe(204)
  })

  it('undoes approvals whose rows need each other, and never strands a later drop', async () => {
    const agent = await mintToken(alice, ['training:read', 'proposals:write'])
    const approve = async (...changes: [name: string, args: object][]) => {
      const [proposalId, mutationId] = [newId(), newId()]
      const words = { title: 'Tidy up', why: 'One is enough.', citation: 'Owner preference' }
      const list = changes.map(([name, args]) => ({ name, args }))
      const args = { id: proposalId, ...words, changes: list }
      expect((await mutate(agent.token, 'proposeChange', args)).status).toBe(200)
      const decision = { id: proposalId, decision: 'approve' }
      expect((await mutate(alice, 'decideProposal', decision, mutationId)).status).toBe(200)
      return mutationId
    }
    const undo = async (id: string) =>
      (await call('POST', `/v1/agent-mutations/${id}/revert`, alice)).status
    const make = async (name: string, args: object) =>
      expect((await mutate(alice, name, args)).status).toBe(200)

    const [workout, top, drop, late] = [newId(), newId(), newId(), newId()]
    await make('startWorkout', workoutArgs(workout))
    await make('logSet', setArgs(top, workout))
    const under = { kind: 'drop', parentId: top }
    await make('logSet', { ...setArgs(drop, workout), position: 1, ...under })
    expect(await undo(await approve(['deleteWorkout', { id: workout }]))).toBe(200)

    const [routineId, station, item] = [newId(), newId(), newId()]
    await make('createRoutine', { id: routineId, name: 'Tidy', note: null })
    await make('createStation', {
      id: station,
      name: 'Tidy rack',
      equipment: 'machine',
      exerciseIds: [],
      loadConvention: 'total',
    })
    await make('addRoutineItem', { ...routineItemArgs(item, routineId), stationId: station })
    const both = await approve(
      ['deleteStation', { id: station }],
      ['deleteRoutineItem', { id: item }],
    )
    expect(await undo(both)).toBe(200)

    const [first, second] = [newId(), newId()]
    const race = { eventDate: '2027-06-01' }
    await make('createGoal', { id: first, kind: 'marathon', primary: true, ...race })
    await make('createGoal', { id: second, kind: 'half', primary: false, ...race })
    const swap = await approve(
      ['updateGoal', { id: second, patch: { note: 'first' } }],
      ['updateGoal', { id: second, patch: { primary: true } }],
    )
    expect(await undo(swap)).toBe(200)

    const added = newId()
    const logged = await approve(['logSet', { ...setArgs(added, workout), position: 2 }])
    const child = { kind: 'drop', parentId: added }
    await make('logSet', { ...setArgs(late, workout), position: 3, ...child })
    expect(await undo(logged)).toBe(409)
    // Nor under a set that is another exercise again.
    const [moved, below] = [newId(), newId()]
    await make('logSet', { ...setArgs(moved, workout), position: 4 })
    const curl = { exerciseId: 'Barbell_Curl' }
    const swapped = await approve(['updateSet', { id: moved, patch: curl }])
    const curlDrop = { kind: 'drop', parentId: moved, ...curl }
    await make('logSet', { ...setArgs(below, workout), position: 5, ...curlDrop })
    expect(await undo(swapped)).toBe(409)
    await call('DELETE', `/v1/tokens/${agent.id}`, alice)
    for (const id of [first, second]) await make('deleteGoal', { id })
    await make('deleteWorkout', { id: workout })
    await make('deleteRoutine', { id: routineId })
  })

  it('undoes an approved proposal as one change, and never leaves it waiting again', async () => {
    const [kept, dropped] = [newId(), newId()]
    for (const [id, name] of [
      [kept, 'Kept'],
      [dropped, 'Dropped'],
    ])
      await mutate(alice, 'createRoutine', { id, name, note: null })
    const agent = await mintToken(alice, ['training:read', 'proposals:write'])
    const words = { title: 'Tidy up', why: 'One is enough.', citation: 'Owner preference' }
    const approve = async (changes: object[]) => {
      const [proposalId, mutationId] = [newId(), newId()]
      const args = { id: proposalId, ...words, changes }
      expect((await mutate(agent.token, 'proposeChange', args)).status).toBe(200)
      const decision = { id: proposalId, decision: 'approve' }
      expect((await mutate(alice, 'decideProposal', decision, mutationId)).status).toBe(200)
      return { proposalId, mutationId }
    }
    const { proposalId, mutationId } = await approve([
      { name: 'updateRoutine', args: { id: kept, patch: { name: 'Main' } } },
      { name: 'deleteRoutine', args: { id: dropped } },
    ])
    const listed = await call('GET', '/v1/agent-mutations?limit=50', alice)
    expect(listed.body.mutations[0]).toMatchObject({
      id: mutationId,
      name: 'decideProposal',
      args: { id: proposalId },
      tokenId: null,
      tokenName: null,
    })
    const undo = (id: string) => call('POST', `/v1/agent-mutations/${id}/revert`, alice)
    expect((await undo(mutationId)).status).toBe(200)
    const res = await call('GET', '/v1/sync/pull?limit=250', alice)
    const row = (id: string) =>
      (res.body.changes as { id: string; op: string; row?: object }[]).findLast((c) => c.id === id)
    expect(row(kept)).toMatchObject({ op: 'put', row: { name: 'Kept' } })
    expect(row(dropped)).toMatchObject({ op: 'put', row: { name: 'Dropped' } })
    expect(row(proposalId)).toMatchObject({ row: { status: 'declined' } })
    // Work done since is never lost: then the undo is refused as a whole.
    const second = await approve([
      { name: 'updateRoutine', args: { id: kept, patch: { name: 'Main' } } },
    ])
    await mutate(alice, 'updateRoutine', { id: kept, patch: { name: 'Mine' } })
    expect(await undo(second.mutationId)).toMatchObject({
      status: 409,
      body: { error: 'revert_conflict' },
    })
    await call('DELETE', `/v1/tokens/${agent.id}`, alice)
  })

  it('revert of a routine item later edited by the person is refused with a reason', async () => {
    const routineId = newId()
    const itemId = newId()
    await mutate(alice, 'createRoutine', { id: routineId, name: 'Pull', note: null })
    await mutate(alice, 'addRoutineItem', routineItemArgs(itemId, routineId))
    const coach = await mintToken(alice, ['routines:write'])
    const edit = newId()
    await mutate(coach.token, 'updateRoutineItem', { id: itemId, patch: { targetSets: 6 } }, edit)
    await mutate(alice, 'updateRoutineItem', { id: itemId, patch: { targetSets: 4 } })
    expect(await call('POST', `/v1/agent-mutations/${edit}/revert`, alice)).toEqual({
      status: 409,
      body: { error: 'revert_conflict', table: 'routine_items', rowId: itemId },
    })
    expect(bodyOf('routine_items', itemId)).toMatchObject({ targetSets: 4 })
  })

  it('revert refuses to restore a routine item whose exercise was deleted since', async () => {
    const exerciseId = newId()
    await mutate(alice, 'createExercise', {
      id: exerciseId,
      name: 'Custom row',
      equipment: 'cable',
      primary: ['lats'],
      secondary: [],
      mechanic: 'compound',
      loadKind: 'external',
      perSide: false,
      instructions: [],
      images: [],
    })
    const routineId = newId()
    const itemId = newId()
    await mutate(alice, 'createRoutine', { id: routineId, name: 'Pull', note: null })
    await mutate(alice, 'addRoutineItem', { ...routineItemArgs(itemId, routineId), exerciseId })
    const coach = await mintToken(alice, ['routines:write'])
    const removal = newId()
    await mutate(coach.token, 'deleteRoutineItem', { id: itemId }, removal)
    expect((await mutate(alice, 'deleteExercise', { id: exerciseId })).status).toBe(200)
    expect(await call('POST', `/v1/agent-mutations/${removal}/revert`, alice)).toEqual({
      status: 409,
      body: { error: 'revert_conflict', table: 'exercises', rowId: exerciseId },
    })
    expect(
      db.prepare('SELECT deleted_at FROM routine_items WHERE id = ?').get(itemId)?.deleted_at,
    ).not.toBeNull()
  })

  it('a few large changes do not push another off the review list', async () => {
    const coach = await mintToken(alice, ['workouts:write'])
    const start = (note: string) =>
      mutate(coach.token, 'startWorkout', {
        id: newId(),
        routineId: null,
        startedAt: '2026-11-30T12:00:00Z',
        endedAt: null,
        name: null,
        note,
        rpe: null,
      })
    await start('the one to find')
    for (let n = 0; n < 25; n++) expect((await start('x'.repeat(200_000))).status).toBe(200)
    const listed = (await call('GET', '/v1/agent-mutations?limit=26', alice)).body.mutations
    expect(listed).toHaveLength(26)
    expect(listed[25].args.note).toBe('the one to find')
    expect(listed[0].args.note).toBe(`${'x'.repeat(1_000)}...`)
    expect((await call('DELETE', `/v1/tokens/${coach.id}`, alice)).status).toBe(204)
  })

  it('revert refuses to restore a supplement whose name was taken since', async () => {
    const coach = await mintToken(alice, ['nutrition:read', 'nutrition:write'])
    const supplementId = newId()
    await mutate(coach.token, 'createSupplement', { id: supplementId, name: 'Magnesium' })
    const removal = newId()
    await mutate(coach.token, 'deleteSupplement', { id: supplementId }, removal)
    const again = newId()
    expect((await mutate(alice, 'createSupplement', { id: again, name: 'magnesium' })).status).toBe(
      200,
    )
    expect(await call('POST', `/v1/agent-mutations/${removal}/revert`, alice)).toEqual({
      status: 409,
      body: { error: 'revert_conflict', table: 'supplements', rowId: again },
    })
    expect(bodyOf('supplements', supplementId)?.deletedAt).not.toBeNull()
  })

  it('revert refuses to restore a body goal when another was made since, and restores it once free', async () => {
    const coach = await mintToken(alice, ['body:read', 'body:write', 'body:delete'])
    const goalId = newId()
    await mutate(coach.token, 'createGoal', { id: goalId, kind: 'lose', ratePctPerWeek: -0.5 })
    const removal = newId()
    await mutate(coach.token, 'deleteGoal', { id: goalId }, removal)
    const again = newId()
    expect(
      (await mutate(alice, 'createGoal', { id: again, kind: 'gain', ratePctPerWeek: 0.25 })).status,
    ).toBe(200)
    expect(await call('POST', `/v1/agent-mutations/${removal}/revert`, alice)).toEqual({
      status: 409,
      body: { error: 'revert_conflict', table: 'goals', rowId: again },
    })
    expect(bodyOf('goals', goalId)?.deletedAt).not.toBeNull()
    expect((await mutate(alice, 'deleteGoal', { id: again })).status).toBe(200)
    expect((await call('POST', `/v1/agent-mutations/${removal}/revert`, alice)).status).toBe(200)
    expect(bodyOf('goals', goalId)?.deletedAt).toBeNull()
    expect((await mutate(alice, 'deleteGoal', { id: goalId })).status).toBe(200)
    expect((await call('DELETE', `/v1/tokens/${coach.id}`, alice)).status).toBe(204)
  })

  it('reverting an agent making a goal the main one gives the flag back to the goal that had it', async () => {
    const coach = await mintToken(alice, ['body:read', 'body:write'])
    const first = newId()
    const second = newId()
    const event = (id: string, eventDate: string, primary: boolean) =>
      mutate(alice, 'createGoal', { id, kind: '10k', eventDate, primary })
    expect((await event(first, '2027-02-07', true)).status).toBe(200)
    expect((await event(second, '2027-03-07', false)).status).toBe(200)
    const change = newId()
    await mutate(coach.token, 'updateGoal', { id: second, patch: { primary: true } }, change)
    const primary = (id: string) => bodyOf('goals', id)?.primary as boolean
    expect([primary(first), primary(second)]).toEqual([false, true])
    expect((await call('POST', `/v1/agent-mutations/${change}/revert`, alice)).status).toBe(200)
    expect([primary(first), primary(second)]).toEqual([true, false])

    // The same when the agent created the new main goal.
    const third = newId()
    const creation = newId()
    await mutate(
      coach.token,
      'createGoal',
      { id: third, kind: 'half', eventDate: '2027-04-04', primary: true },
      creation,
    )
    expect([primary(first), primary(third)]).toEqual([false, true])
    expect((await call('POST', `/v1/agent-mutations/${creation}/revert`, alice)).status).toBe(200)
    expect(primary(first)).toBe(true)
    expect(bodyOf('goals', third)?.deletedAt).not.toBeNull()
    for (const id of [first, second])
      expect((await mutate(alice, 'deleteGoal', { id })).status).toBe(200)
    expect((await call('DELETE', `/v1/tokens/${coach.id}`, alice)).status).toBe(204)
  })

  it('reverts an agent create by archiving the row, and an agent delete by restoring it', async () => {
    const agent = await mintToken(alice, ['workouts:write', 'workouts:delete'])
    const workoutId = newId()
    const setId = newId()
    const create = newId()
    await mutate(agent.token, 'startWorkout', workoutArgs(workoutId), create)
    await mutate(agent.token, 'logSet', setArgs(setId, workoutId))
    // The set the agent logged depends on the workout, so the create cannot be undone alone.
    expect((await call('POST', `/v1/agent-mutations/${create}/revert`, alice)).body).toEqual({
      error: 'revert_conflict',
      table: 'sets',
      rowId: setId,
    })

    const remove = newId()
    await mutate(agent.token, 'deleteWorkout', { id: workoutId }, remove)
    expect(bodyOf('workouts', workoutId)?.deletedAt).toEqual(expect.any(String))
    expect(bodyOf('sets', setId)?.deletedAt).toEqual(expect.any(String))
    expect((await call('POST', `/v1/agent-mutations/${remove}/revert`, alice)).status).toBe(200)
    expect(bodyOf('workouts', workoutId)?.deletedAt).toBeNull()
    expect(bodyOf('sets', setId)?.deletedAt).toBeNull()

    const lone = newId()
    const routineCreate = newId()
    await mutate(alice, 'createRoutine', { id: newId(), name: 'unrelated', note: null })
    const coach = await mintToken(alice, ['routines:write'])
    await mutate(
      coach.token,
      'createRoutine',
      { id: lone, name: 'Agent', note: null },
      routineCreate,
    )
    expect((await call('POST', `/v1/agent-mutations/${routineCreate}/revert`, alice)).status).toBe(
      200,
    )
    expect(bodyOf('routines', lone)?.deletedAt).toEqual(expect.any(String))
  })

  it('an undo over the storage limit changes nothing, and works once there is room', async () => {
    const agent = await mintToken(alice, ['workouts:write'])
    const workoutId = newId()
    const note = 'x'.repeat(2_000)
    await mutate(alice, 'startWorkout', { ...workoutArgs(workoutId), note })
    const edit = newId()
    await mutate(agent.token, 'updateWorkout', { id: workoutId, patch: { note: null } }, edit)
    const state = () => ({
      row: bodyOf('workouts', workoutId),
      changes: db.prepare('SELECT max(seq) AS n FROM changes WHERE user_id = ?').get(aliceId),
      audit: db.prepare('SELECT count(*) AS n FROM audit_events WHERE user_id = ?').get(aliceId),
      reverted: db.prepare('SELECT reverted_at FROM mutations WHERE id = ?').get(edit),
    })
    const limit = (bytes: number | null) =>
      db.prepare('UPDATE users SET storage_limit_bytes = ? WHERE id = ?').run(bytes, aliceId)
    const before = state()
    const used = storageUsed(db, aliceId)
    try {
      limit(used + 1_000)
      expect(await call('POST', `/v1/agent-mutations/${edit}/revert`, alice)).toEqual({
        status: 507,
        body: { error: 'storage_full' },
      })
      expect(state()).toEqual(before)
      expect(storageUsed(db, aliceId)).toBe(used)
      // Reading and other accounts go on as usual.
      expect((await call('GET', '/v1/sync/pull', alice)).status).toBe(200)
      limit(used + 3_000)
      expect((await call('POST', `/v1/agent-mutations/${edit}/revert`, alice)).status).toBe(200)
      expect(bodyOf('workouts', workoutId)).toMatchObject({ note })
      expect(storageUsed(db, aliceId)).toBeGreaterThan(used + 2_000)
    } finally {
      limit(null)
      await call('DELETE', `/v1/tokens/${agent.id}`, alice)
    }
  })

  it('refuses to revert session mutations, unknown ids and other users’ agent changes', async () => {
    const own = newId()
    await mutate(alice, 'createRoutine', { id: newId(), name: 'Mine', note: null }, own)
    const coach = await mintToken(bob, ['routines:write'])
    const bobs = newId()
    await mutate(coach.token, 'createRoutine', { id: newId(), name: 'Bob agent', note: null }, bobs)
    for (const id of [own, bobs, newId(), 'not-an-id']) {
      expect(await call('POST', `/v1/agent-mutations/${id}/revert`, alice)).toEqual({
        status: 404,
        body: { error: 'not_found' },
      })
    }
    expect(db.prepare('SELECT reverted_at FROM mutations WHERE id = ?').get(bobs)).toEqual({
      reverted_at: null,
    })
  })
})

describe('F12 audit and F16 sessions', () => {
  it('token create and revoke are audited', async () => {
    const created = await mintToken(alice, ['training:read', 'routines:write'])
    await call('DELETE', `/v1/tokens/${created.id}`, alice)
    const events = db
      .prepare(
        "SELECT user_id, kind, detail FROM audit_events WHERE kind LIKE 'token.%' AND detail LIKE ?",
      )
      .all(`%${created.id}%`)
    expect(events).toEqual([
      {
        user_id: aliceId,
        kind: 'token.created',
        detail: JSON.stringify({
          tokenId: created.id,
          scopes: ['training:read', 'routines:write'],
        }),
      },
      { user_id: aliceId, kind: 'token.revoked', detail: JSON.stringify({ tokenId: created.id }) },
    ])
    expect(JSON.stringify(db.prepare('SELECT * FROM audit_events').all())).not.toContain(
      created.token.slice(4),
    )
  })

  it('user can read only their own audit events', async () => {
    await mintToken(bob, ['training:read'])
    const mine = await call('GET', '/v1/audit', alice)
    expect(mine.status).toBe(200)
    expect(mine.body.events.length).toBeGreaterThan(0)
    for (const event of mine.body.events)
      expect(Object.keys(event).sort()).toEqual(['at', 'detail', 'kind', 'seq'])
    const ownSeqs = db
      .prepare('SELECT seq FROM audit_events WHERE user_id = ?')
      .all(aliceId)
      .map(({ seq }) => seq)
    for (const event of mine.body.events) expect(ownSeqs).toContain(event.seq)
    expect((await call('GET', '/v1/audit?limit=1', alice)).body.events).toHaveLength(1)
    expect((await call('GET', '/v1/audit?limit=0', alice)).status).toBe(400)
  })

  it('user can list and revoke only their own sessions', async () => {
    const { createAuth } = await import('./auth.ts')
    const spare = createAuth(db).issueSession(aliceId, 'Tablet').token
    const listed = await call('GET', '/v1/sessions', alice)
    expect(listed.status).toBe(200)
    const sessions = listed.body.sessions as { id: string; device: string; current: boolean }[]
    expect(sessions.map(({ device, current }) => ({ device, current })).sort()).toEqual(
      expect.arrayContaining([
        { device: 'Phone', current: true },
        { device: 'Tablet', current: false },
      ]),
    )
    expect(JSON.stringify(listed.body)).not.toContain(tokenHash(alice))
    const tablet = sessions.find((s) => s.device === 'Tablet')?.id as string
    const bobsList = await call('GET', '/v1/sessions', bob)
    expect(bobsList.body.sessions.some((s: { id: string }) => s.id === tablet)).toBe(false)
    expect((await call('DELETE', `/v1/sessions/${tablet}`, bob)).status).toBe(404)
    expect((await call('GET', '/v1/catalogue', spare)).status).toBe(200)
    expect((await call('DELETE', `/v1/sessions/${tablet}`, alice)).status).toBe(204)
    expect((await call('GET', '/v1/catalogue', spare)).status).toBe(401)
    expect((await call('GET', '/v1/catalogue', alice)).status).toBe(200)
  })

  it('every new route requires authentication', async () => {
    for (const [method, path] of [
      ['POST', '/v1/tokens'],
      ['GET', '/v1/tokens'],
      ['DELETE', `/v1/tokens/${uid(1)}`],
      ['GET', '/v1/sessions'],
      ['DELETE', '/v1/sessions/abc'],
      ['GET', '/v1/agent-mutations'],
      ['POST', `/v1/agent-mutations/${uid(1)}/revert`],
      ['GET', '/v1/audit'],
    ]) {
      for (const token of [null, 'x'.repeat(43), `gnt_${'x'.repeat(43)}`]) {
        const res = await call(method as string, path as string, token)
        expect([path, res.status]).toEqual([path, 401])
      }
    }
  })
})
