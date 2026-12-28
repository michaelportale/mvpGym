// Two people on one server: Bob, holding everything Alice's app would know (her row, token,
// session and ceremony ids), goes through every route in the OpenAPI document. Nothing of hers
// comes back and nothing of hers changes. A route or mutation added later without an attempt here
// fails the coverage checks.
import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { DatabaseSync } from 'node:sqlite'
import { trainingMutations } from '@mvpgym/core'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { createAuth, sessionId, TOKEN_SCOPES } from './auth.ts'
import { openDatabase } from './db.ts'
import { openApi } from './openapi.ts'
import { tokenHash } from './secrets.ts'
import { createTokens } from './tokens.ts'
import { WHOOP_SCOPES, WHOOP_TOKEN_URL } from './whoop.ts'

/** In every free-text field of Alice's: a response to Bob containing it is a leak. */
const PRIVATE = 'ALICE-PRIVATE'
const id = (n: number) => `019adc55-abcd-7abc-8def-${n.toString(16).padStart(12, '0')}`
const [aliceId, bobId, carolId] = [id(1), id(2), id(3)]
const CATALOGUE_ID = '3_4_Sit-Up'
const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'
const PASSKEY = `${PRIVATE}-id`
const day = '2026-12-01'
const at = '2026-12-01T14:00:00Z'

let db: DatabaseSync
let server: Server
let base: string
let alice: string
let bob: string
let bobAgent: string
let carol: string
let whoopCalls: string[]
let next: number

beforeEach(async () => {
  db = openDatabase(':memory:')
  next = 1000
  whoopCalls = []
  const insert = db.prepare(
    "INSERT INTO users (id, login, display_name, unit, created_at) VALUES (?, ?, ?, 'kg', ?)",
  )
  insert.run(aliceId, 'alice', 'Alice', at)
  insert.run(bobId, 'bob', 'Bob', at)
  insert.run(carolId, 'carol', 'Carol', at)
  const auth = createAuth(db)
  alice = auth.issueSession(aliceId, `${PRIVATE} phone`).token
  bob = auth.issueSession(bobId, 'Phone').token
  carol = auth.issueSession(carolId, 'Phone').token
  bobAgent = createTokens(db).create(auth.authenticate(bob), {
    name: 'coach',
    scopes: [...TOKEN_SCOPES],
    expiresInDays: 30,
  }).token
  server = createApp({
    db,
    version: 'test',
    signupAccountLimit: 10,
    passkeys: { rpId: 'gym.example.test', origin: 'https://gym.example.test' },
    whoop: {
      config: {
        clientId: 'client',
        clientSecret: 'secret',
        redirectUri: 'https://gym.example.test/v1/whoop/callback',
        vaultKey: randomBytes(32),
      },
      transport: async (url, init) => {
        whoopCalls.push(`${url} ${new Headers(init.headers).get('authorization') ?? ''}`)
        const body =
          url === WHOOP_TOKEN_URL
            ? {
                access_token: `${PRIVATE}-access`,
                refresh_token: `${PRIVATE}-refresh`,
                expires_in: 3600,
                scope: WHOOP_SCOPES.join(' '),
                token_type: 'bearer',
              }
            : { records: [] }
        return new Response(JSON.stringify(body), {
          headers: { 'content-type': 'application/json' },
        })
      },
    },
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  await new Promise((done) => server.close(done))
  db.close()
})

const contract = Object.entries(
  openApi(true).paths as Record<string, Record<string, { responses: Record<string, unknown> }>>,
).map(([path, operations]) => ({
  matches: new RegExp(`^${path.replace(/\{[^}]+\}/g, '[^/]+')}$`),
  operations,
}))

/** What the server answered must be an answer the published contract lists for that operation. */
function expectDocumented(method: string, path: string, status: number, text: string) {
  const { pathname } = new URL(path, base)
  const verb = method.toLowerCase()
  const responses = contract.find(
    ({ matches, operations }) => matches.test(pathname) && operations[verb] !== undefined,
  )?.operations[verb]?.responses
  expect(Object.keys(responses ?? {}), `${method} ${pathname} ${text}`).toContain(String(status))
}

async function call(token: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token && { authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  expectDocumented(method, path, res.status, text)
  const json = res.headers.get('content-type')?.startsWith('application/json')
  return { status: res.status, text, body: json ? JSON.parse(text) : null }
}

const mutate = (token: string, name: string, args: object) =>
  call(token, 'POST', `/v1/mutations/${name}`, { id: id(next++), args })

async function ok(result: ReturnType<typeof call>, what = '') {
  const res = await result
  expect(res.status, `${what} ${res.text}`).toBeLessThan(300)
  return res.body
}

// ---- Alice's rows, one of every kind -----------------------------------------------------------

const row = {
  exercise: id(10),
  routine: id(11),
  item: id(12),
  workout: id(13),
  set: id(14),
  gym: id(15),
  station: id(16),
  goal: id(17),
  cardio: id(18),
  plan: id(19),
  proposal: id(20),
  weighIn: id(21),
  measurement: id(22),
  nutrition: id(23),
  supplement: id(24),
}

// Above 60, so none can turn up in the seconds of a timestamp.
const hersNumbers = { weight: 71.7, waist: 83.3, kcal: 2718 }
const hisNumbers = { weight: 90, waist: 36, kcal: 3000 }
/** Valid arguments for every create, all naming the ids above; `text` fills the free text. */
const creates = (text: string, body = hisNumbers): [string, object][] => [
  [
    'createExercise',
    {
      id: row.exercise,
      name: text,
      equipment: 'dumbbell',
      primary: ['glutes'],
      secondary: [],
      mechanic: 'compound',
      loadKind: 'external',
      perSide: false,
      instructions: [text],
      images: [],
    },
  ],
  ['createRoutine', { id: row.routine, name: text, note: text }],
  ['createGym', { id: row.gym, name: text, note: text }],
  [
    'createStation',
    {
      id: row.station,
      name: text,
      equipment: 'barbell',
      exerciseIds: [CATALOGUE_ID],
      loadConvention: 'total',
      gymId: row.gym,
    },
  ],
  [
    'addRoutineItem',
    {
      id: row.item,
      routineId: row.routine,
      exerciseId: row.exercise,
      position: 0,
      targetSets: 3,
      reps: { min: 6, max: 8 },
      targetRir: 2,
      restSeconds: 90,
      progression: { kind: 'none' },
      note: text,
    },
  ],
  [
    'startWorkout',
    {
      id: row.workout,
      routineId: row.routine,
      startedAt: at,
      endedAt: null,
      name: text,
      note: text,
    },
  ],
  [
    'logSet',
    {
      id: row.set,
      workoutId: row.workout,
      exerciseId: row.exercise,
      position: 0,
      kind: 'working',
      load: { value: 45, unit: 'kg' },
      reps: 6,
      rir: 1,
      completedAt: at,
    },
  ],
  ['createGoal', { id: row.goal, kind: 'lose', ratePctPerWeek: -0.5, name: text, note: text }],
  [
    'logCardioSession',
    {
      id: row.cardio,
      source: 'gym',
      sport: 'walk',
      machine: 'treadmill',
      speedKph: 4.8,
      gradePct: 12,
      startedAt: at,
      endedAt: '2026-12-01T14:30:00Z',
      durationS: 1800,
      note: text,
    },
  ],
  [
    'createPlanVersion',
    {
      id: row.plan,
      goalId: row.goal,
      createdAt: at,
      cause: 'created',
      kind: 'base',
      startLongestKm: 10,
      startWeeklyKm: 20,
      runsPerWeek: 2,
      conservative: false,
      weeks: [
        {
          index: 0,
          start: '2026-11-30',
          phase: 'base',
          cutback: false,
          km: 22,
          longKm: 11,
          runs: [{ kind: 'long', km: 11 }],
          quality: 0,
          easyShare: 0.8,
          strength: { min: 2, max: 3 },
        },
      ],
    },
  ],
  [
    'proposeChange',
    {
      id: row.proposal,
      title: text,
      why: text,
      citation: text,
      changes: [{ name: 'updateRoutine', args: { id: row.routine, patch: { note: 'changed' } } }],
    },
  ],
  [
    'setWeighIn',
    {
      id: row.weighIn,
      day,
      load: { value: body.weight, unit: 'kg' },
      measuredAt: at,
      source: 'manual',
    },
  ],
  ['setMeasurement', { id: row.measurement, day, unit: 'in', values: { waist: body.waist } }],
  ['createSupplement', { id: row.supplement, name: text }],
  ['setSupplementTick', { id: row.nutrition, day, supplementId: row.supplement, taken: true }],
  [
    'setNutritionDay',
    {
      id: row.nutrition,
      day,
      totals: { kcal: body.kcal, proteinG: 150, carbsG: 200, fatG: 70, fiberG: 30 },
      dayType: 'rest',
      note: text,
    },
  ],
]

interface Seeded {
  tokenId: string
  agentMutationId: string
  sessionId: string
  friendshipId: string
  whoopState: string
  ceremonyId: string
}

async function seedAlice(): Promise<Seeded> {
  for (const [name, args] of creates(PRIVATE, hersNumbers))
    await ok(mutate(alice, name, args), name)
  await ok(
    mutate(alice, 'updateSettings', {
      id: aliceId,
      patch: { goalWeight: { value: 68.3, unit: 'kg' } },
    }),
  )
  // A finished workout with a main lift, so her friend card has something on it.
  await ok(
    mutate(alice, 'logSet', {
      id: id(30),
      workoutId: row.workout,
      exerciseId: BENCH,
      position: 1,
      kind: 'working',
      load: { value: 100, unit: 'kg' },
      reps: 5,
      rir: null,
      completedAt: at,
    }),
  )
  const endedAt = '2026-12-01T14:30:00Z'
  await ok(mutate(alice, 'updateWorkout', { id: row.workout, patch: { endedAt } }))
  const token = await ok(
    call(alice, 'POST', '/v1/tokens', { name: PRIVATE, scopes: [...TOKEN_SCOPES] }),
  )
  const agent = await ok(
    mutate(token.token, 'updateRoutine', { id: row.routine, patch: { name: `${PRIVATE} agent` } }),
  )
  const { code } = await ok(call(alice, 'POST', '/v1/friends/codes'))
  const friendship = await ok(call(carol, 'POST', '/v1/friends/accept', { code }))
  const connect = async () => {
    const { url } = await ok(call(alice, 'POST', '/v1/whoop/connect'))
    return new URL(url).searchParams.get('state') ?? ''
  }
  await ok(call(alice, 'POST', '/v1/whoop/complete', { code: 'good', state: await connect() }))
  db.prepare(
    "INSERT INTO passkeys (credential_id, user_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, 0, '[]', ?)",
  ).run(PASSKEY, aliceId, randomBytes(32), at)
  const ceremony = await ok(call(alice, 'POST', '/v1/auth/passkeys/register/options'))
  return {
    tokenId: token.id,
    agentMutationId: agent.id,
    sessionId: sessionId(tokenHash(alice)),
    friendshipId: friendship.id,
    whoopState: await connect(), // a second, unfinished connect
    ceremonyId: ceremony.ceremonyId,
  }
}

/** Every stored row of Alice's, in every table that names an owner. */
function everythingOf(userId: string): Record<string, unknown[]> {
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((t) => String(t.name))
  const stored: Record<string, unknown[]> = {}
  for (const name of names) {
    const columns = db
      .prepare(`PRAGMA table_info(${name})`)
      .all()
      .map((c) => String(c.name))
    const owners = [name === 'users' ? 'id' : '', 'user_id', 'owner_id', 'user_a', 'user_b'].filter(
      (c) => columns.includes(c),
    )
    if (owners.length === 0) continue
    stored[name] = db
      .prepare(
        `SELECT rowid, * FROM ${name} WHERE ${owners.map((c) => `${c} = ?`).join(' OR ')} ORDER BY rowid`,
      )
      .all(...owners.map(() => userId))
  }
  return stored
}

it('no route or mutation lets a second user read or write the first one’s data', async () => {
  const hers = await seedAlice()
  const before = everythingOf(aliceId)
  // The seed really reached every kind of table, or "unchanged" would prove nothing.
  const unseeded = Object.entries(before).filter(([, rows]) => rows.length === 0)
  expect(unseeded.map(([name]) => name).sort()).toEqual(['credentials', 'setup_codes'])
  whoopCalls = []

  async function attempt(expected: number, ...request: Parameters<typeof call>) {
    const res = await call(...request)
    expect(res.status, `${request[1]} ${request[2]} ${res.text}`).toBe(expected)
    expect(res.text, `${request[1]} ${request[2]}`).not.toContain(PRIVATE)
    expect(res.text, `${request[1]} ${request[2]}`).not.toContain(aliceId)
    return res.body
  }

  // Mutations, first with Bob owning nothing, so an id that resolves could only be Alice's.
  const patch = { note: 'Hijacked' }
  const named = { name: 'Hijacked' }
  const notHis: [string, object][] = [
    ['updateExercise', { id: row.exercise, patch: named }],
    ['deleteExercise', { id: row.exercise }],
    ['updateRoutine', { id: row.routine, patch }],
    ['deleteRoutine', { id: row.routine }],
    ['updateRoutineItem', { id: row.item, patch }],
    ['deleteRoutineItem', { id: row.item }],
    ['updateWorkout', { id: row.workout, patch }],
    ['deleteWorkout', { id: row.workout }],
    ['updateSet', { id: row.set, patch: { reps: 1 } }],
    ['deleteSet', { id: row.set }],
    ['updateSettings', { id: aliceId, patch: { displayName: 'Hijacked' } }],
    ['updatePlan', { id: aliceId, patch: { mode: 'week' } }],
    ['editPlan', { id: aliceId, patch: { week: { mon: null } } }],
    ['updateStation', { id: row.station, patch: named }],
    ['deleteStation', { id: row.station }],
    ['updateGym', { id: row.gym, patch }],
    ['deleteGym', { id: row.gym }],
    ['updateGoal', { id: row.goal, patch }],
    ['deleteGoal', { id: row.goal }],
    ['updateCardioSession', { id: row.cardio, patch }],
    ['deleteCardioSession', { id: row.cardio }],
    ['deletePlanVersion', { id: row.plan }],
    ['decideProposal', { id: row.proposal, decision: 'approve' }],
    ['deleteSupplement', { id: row.supplement }],
    ['setNutritionTarget', { id: aliceId, dayType: 'rest', field: 'kcal', value: 1 }],
    // Creates that would hang a row of Bob's from one of Alice's.
    ...creates('Mine').filter(([name]) =>
      ['addRoutineItem', 'startWorkout', 'logSet', 'createStation', 'setSupplementTick'].includes(
        name,
      ),
    ),
  ]
  const byDay = ['removeWeighIn', 'removeMeasurement', 'clearNutritionDay']
  const mutationPath = '/v1/mutations/'
  const tried = new Set<string>()
  const mutation = (expected: number, name: string, args: object) => {
    tried.add(name)
    return attempt(expected, bob, 'POST', mutationPath + name, { id: id(next++), args })
  }
  for (const [name, args] of notHis) {
    expect(await mutation(404, name, args)).toEqual({ error: 'row_not_found' })
    // The batch route is a second way to the same code.
    const mutations = [{ id: id(next++), name, args }]
    await attempt(404, bob, 'POST', '/v1/sync/push', { mutations })
  }
  for (const name of byDay)
    expect((await mutation(200, name, { day })).result).toEqual({ id: null })
  // The very same ids, days and names are free for Bob, and make rows of his own.
  for (const [name, args] of creates('Mine')) await mutation(200, name, args)
  // Changing and deleting his copies leaves the rows of hers with those ids alone. Deletes go
  // backwards, so children go before what they hang from.
  const his = notHis.filter(([, args]) => (args as { id: string }).id !== aliceId)
  const updates = his.filter(([name]) => name.startsWith('update'))
  const deletes = his.filter(([name]) => name.startsWith('delete')).reverse()
  for (const [name, args] of [...updates, ...deletes]) await mutation(200, name, args)
  for (const name of byDay) await mutation(200, name, { day })
  expect([...tried].sort()).toEqual(trainingMutations.map((m) => m.name).sort())

  // Every other route.
  const fakeAssertion = { id: PRIVATE.toLowerCase(), rawId: 'x', type: 'public-key', response: {} }
  const range = `from=${day}&to=${day}`
  const routes: Record<string, () => Promise<unknown>> = {
    'GET /health': () => attempt(200, bob, 'GET', '/health'),
    'GET /openapi.json': () => attempt(200, bob, 'GET', '/openapi.json'),
    'GET /v1/catalogue': () => attempt(200, bob, 'GET', '/v1/catalogue'),
    'GET /v1/exercise-images/{id}/{frame}': () =>
      attempt(404, bob, 'GET', `/v1/exercise-images/${row.exercise}/0`),
    'GET /v1/me': async () =>
      expect(await attempt(200, bob, 'GET', '/v1/me')).toMatchObject({ userId: bobId }),
    'POST /v1/sync/push': async () => {}, // above, for every row of Alice's
    'GET /v1/sync/pull': async () => {
      // His own session, and an agent of his with every scope.
      for (const token of [bob, bobAgent]) {
        const page = await attempt(200, token, 'GET', '/v1/sync/pull?limit=100')
        expect(page.hasMore).toBe(false)
        const text = JSON.stringify(page)
        for (const value of [...Object.values(hersNumbers), 68.3])
          expect(text).not.toContain(String(value))
      }
    },
    'GET /v1/tokens': async () =>
      expect((await attempt(200, bob, 'GET', '/v1/tokens')).tokens).toHaveLength(1),
    'POST /v1/tokens': () =>
      attempt(201, bob, 'POST', '/v1/tokens', { name: 'mine', scopes: ['training:read'] }),
    'DELETE /v1/tokens/{id}': () => attempt(404, bob, 'DELETE', `/v1/tokens/${hers.tokenId}`),
    'GET /v1/sessions': async () =>
      expect((await attempt(200, bob, 'GET', '/v1/sessions')).sessions).toHaveLength(1),
    'DELETE /v1/sessions/{id}': () => attempt(404, bob, 'DELETE', `/v1/sessions/${hers.sessionId}`),
    'GET /v1/agent-mutations': async () =>
      expect(await attempt(200, bob, 'GET', '/v1/agent-mutations')).toEqual({ mutations: [] }),
    'POST /v1/agent-mutations/{id}/revert': () =>
      attempt(404, bob, 'POST', `/v1/agent-mutations/${hers.agentMutationId}/revert`),
    'GET /v1/audit': async () => {
      const { events } = await attempt(200, bob, 'GET', '/v1/audit')
      expect(events.length).toBeGreaterThan(0)
      expect(JSON.stringify(events)).not.toContain(hers.tokenId)
    },
    'POST /v1/friends/codes': () => attempt(201, bob, 'POST', '/v1/friends/codes'),
    'POST /v1/friends/accept': () =>
      attempt(404, bob, 'POST', '/v1/friends/accept', { code: 'AAAAA-AAAAA' }),
    'GET /v1/friends/cards': async () =>
      // Bob has no finished workout, so anything on his own card would be Alice's.
      expect(await attempt(200, bob, 'GET', '/v1/friends/cards')).toMatchObject({
        friends: [],
        own: { mainLifts: [], recentPrs: [], totalWorkouts: 0 },
      }),
    'DELETE /v1/friends/{id}': () =>
      attempt(404, bob, 'DELETE', `/v1/friends/${hers.friendshipId}`),
    'GET /v1/whoop/status': async () =>
      expect(await attempt(200, bob, 'GET', '/v1/whoop/status')).toMatchObject({
        connected: false,
      }),
    'POST /v1/whoop/connect': () => attempt(200, bob, 'POST', '/v1/whoop/connect'),
    'GET /v1/whoop/callback': async () => {
      const res = await call(bob, 'GET', `/v1/whoop/callback?code=x&state=${hers.whoopState}`)
      expect(res.text).not.toContain(PRIVATE)
      expect(res.text).not.toContain(aliceId)
    },
    'POST /v1/whoop/complete': async () => {
      const body = { code: 'good', state: hers.whoopState }
      const res = await call(bob, 'POST', '/v1/whoop/complete', body)
      expect(res.status, res.text).toBeGreaterThanOrEqual(400)
      expect(res.text).not.toContain(PRIVATE)
    },
    'GET /v1/whoop/days': () => attempt(409, bob, 'GET', `/v1/whoop/days?${range}`),
    'GET /v1/whoop/workouts': () => attempt(409, bob, 'GET', `/v1/whoop/workouts?${range}`),
    'POST /v1/whoop/disconnect': () => attempt(204, bob, 'POST', '/v1/whoop/disconnect'),
    'POST /v1/auth/passkeys/register/options': () =>
      attempt(200, bob, 'POST', '/v1/auth/passkeys/register/options'),
    'POST /v1/auth/passkeys/register/verify': async () => {
      const body = { ceremonyId: hers.ceremonyId, response: fakeAssertion }
      const res = await call(bob, 'POST', '/v1/auth/passkeys/register/verify', body)
      expect(res.status, res.text).toBeGreaterThanOrEqual(400)
      expect(res.status, res.text).toBeLessThan(500)
    },
    'POST /v1/auth/passkeys/login/options': () =>
      attempt(200, null, 'POST', '/v1/auth/passkeys/login/options'),
    'POST /v1/auth/passkeys/login/verify': async () => {
      // A live ceremony naming her passkey and her user id, without her key's signature.
      const { ceremonyId } = (await call(null, 'POST', '/v1/auth/passkeys/login/options')).body
      const encoded = (text: string) => Buffer.from(text).toString('base64url')
      const response = {
        id: PASSKEY,
        rawId: PASSKEY,
        type: 'public-key',
        clientExtensionResults: {},
        response: {
          authenticatorData: encoded('x'.repeat(37)),
          clientDataJSON: encoded('{}'),
          signature: encoded('forged'),
          userHandle: encoded(aliceId),
        },
      }
      const body = { ceremonyId, response, device: 'x' }
      await attempt(401, null, 'POST', '/v1/auth/passkeys/login/verify', body)
    },
    // A wrong guess at her login is refused; the server notes it in her own audit log.
    'POST /v1/auth/login': () =>
      attempt(401, null, 'POST', '/v1/auth/login', { login: 'alice', password: 'x', device: 'x' }),
    'POST /v1/auth/setup': () =>
      attempt(401, null, 'POST', '/v1/auth/setup', {
        login: 'alice',
        password: 'a synthetic password',
        device: 'x',
        code: 'AAAAA-AAAAA',
      }),
    // Sign-up is open here: naming her login must be refused, and must not reach her account.
    'POST /v1/auth/signup': () =>
      attempt(409, null, 'POST', '/v1/auth/signup', {
        login: 'ALICE',
        displayName: 'Mallory',
        unit: 'kg',
        password: 'a synthetic password',
        device: 'x',
      }),
    'POST /v1/auth/logout': () => attempt(204, bob, 'POST', '/v1/auth/logout'), // last: ends Bob's
  }
  const documented = Object.entries(openApi(true).paths as Record<string, object>)
    .filter(([path]) => !path.startsWith(mutationPath))
    .flatMap(([path, methods]) => Object.keys(methods).map((m) => `${m.toUpperCase()} ${path}`))
  expect(Object.keys(routes).sort()).toEqual(documented.sort())
  for (const run of Object.values(routes)) await run()

  // Bob's calls never went to WHOOP as Alice, and every row of hers is byte for byte as it was,
  // but for the failed sign-ins against her login.
  expect(whoopCalls.filter((c) => c.includes(PRIVATE))).toEqual([])
  const after = everythingOf(aliceId)
  after.audit_events = (after.audit_events as { kind: string }[]).filter(
    (event) => event.kind !== 'login.failed',
  )
  expect(after).toEqual(before)
  expect((await call(alice, 'GET', '/v1/me')).body).toMatchObject({ userId: aliceId })
})

it('a friend sees a name and the card, and nothing else', async () => {
  await seedAlice()
  const { code } = await ok(call(alice, 'POST', '/v1/friends/codes'))
  await ok(call(bob, 'POST', '/v1/friends/accept', { code }))
  const res = await call(bob, 'GET', '/v1/friends/cards')
  const [friend] = res.body.friends
  expect(Object.keys(friend).sort()).toEqual(['card', 'displayName', 'id', 'since'])
  expect(Object.keys(friend.card).sort()).toMatchInlineSnapshot(`
    [
      "computedAt",
      "mainLifts",
      "recentPrs",
      "sessionsPerWeek",
      "totalWorkouts",
      "weeklyStreak",
    ]
  `)
  // The bench press is there; the custom exercise from the same workout is not.
  expect(friend.card).toMatchObject({ totalWorkouts: 1, mainLifts: [{ exerciseId: BENCH }] })
  expect(res.text).not.toContain(PRIVATE)
  expect(res.text).not.toContain(row.exercise)
  expect(res.text).not.toContain(aliceId)
  const pulled = await call(bob, 'GET', '/v1/sync/pull')
  expect(pulled.body.changes.map((c: { id: string }) => c.id)).toEqual([bobId, bobId])
})
