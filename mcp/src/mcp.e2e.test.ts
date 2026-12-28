import { mkdtempSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import {
  assembleRoutine,
  assembleWorkouts,
  CATALOGUE,
  createHttpTransport,
  createMemoryReplicaStorage,
  createSyncEngine,
  type Exercise,
  exerciseRow,
  MAX_REASON_LENGTH,
  planSession,
  type RowReader,
  trainingMutations,
  uuidv7,
} from '@mvpgym/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../server/src/app.ts'
import { createAuth, mutationActions, TOKEN_SCOPES } from '../../server/src/auth.ts'
import { openDatabase } from '../../server/src/db.ts'
import { createGymMcp } from './tools.ts'

const PASSWORD = 'synthetic password for mcp tests'
const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'
const SQUAT = CATALOGUE.find((e) => e.id.startsWith('Barbell_Squat'))?.id ?? BENCH
/** The MCP clock: a fixed instant after every fixture below. */
const NOW = Date.parse('2026-11-25T12:00:00Z')

let dir: string
let db: DatabaseSync
let server: Server
let baseUrl: string
let owner: string
let ownerId: string
let seq = 1
const newId = () =>
  uuidv7(NOW - 86_400_000 * 30 + seq++, crypto.getRandomValues(new Uint8Array(10)))

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'gym-mcp-'))
  db = openDatabase(join(dir, 'app.db'))
  server = createApp({ db, version: 'test' })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = createAuth(db)
  ownerId = (await auth.provision({ login: 'owner', displayName: 'Owner', password: PASSWORD }))
    .userId
  owner = auth.issueSession(ownerId, 'Phone').token
})

afterAll(async () => {
  await new Promise((ok) => server.close(ok))
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

async function call(method: string, path: string, token: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

async function mintToken(scopes: readonly string[]) {
  const res = await call('POST', '/v1/tokens', owner, { name: 'agent', scopes })
  expect(res.status).toBe(201)
  return res.body as { id: string; token: string }
}

/** The owner's own write, as the phone would make it. */
async function ownerMutate(name: string, args: object) {
  const res = await call('POST', `/v1/mutations/${name}`, owner, { id: newId(), args })
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body
}

async function connect(scopes: readonly string[], options: { fetch?: typeof fetch } = {}) {
  const minted = await mintToken(scopes)
  const gym = await createGymMcp({
    ...options,
    baseUrl,
    token: minted.token,
    now: () => NOW,
    utcOffsetMinutes: () => 0,
  })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test-agent', version: '0' })
  await gym.server.connect(serverSide)
  await client.connect(clientSide)
  return { client, tokenId: minted.id }
}

type CallResult = { isError?: boolean; content: { type: string; text?: string }[] }
function payload(result: unknown): Record<string, unknown> {
  const { content } = result as CallResult
  const text = content[0]?.text
  if (text === undefined) throw new Error('no text content')
  return JSON.parse(text)
}

async function writeToolNames(client: Client) {
  const { tools } = await client.listTools()
  return tools.filter((tool) => tool.annotations?.readOnlyHint !== true).map((tool) => tool.name)
}

/** A phone: a session-token replica over the same server. */
function phone() {
  const engine = createSyncEngine({
    storage: createMemoryReplicaStorage(),
    transport: createHttpTransport({ baseUrl, token: () => owner, fetch }),
    now: () => Date.now(),
    random: () => crypto.getRandomValues(new Uint8Array(10)),
  })
  expect(engine.bindUser(ownerId)).toBe('ok')
  return engine
}

function lookupFor(view: RowReader) {
  return (id: string): Exercise | undefined => {
    const custom = view.read('exercises', id)
    return custom ? exerciseRow.parse(custom) : CATALOGUE.find((e) => e.id === id)
  }
}

describe('write tools', () => {
  it('write tool set equals trainingMutations filtered by token scopes', async () => {
    const presets: string[][] = [
      [...TOKEN_SCOPES],
      ['training:read', 'routines:write'],
      ['training:read', 'workouts:write'],
      ['workouts:write', 'workouts:delete'],
      // Body and nutrition writes only come with their read scopes; the file's token cap
      // leaves room for one such preset.
      [
        'body:read',
        'body:write',
        'nutrition:write',
        'nutrition:read',
        'settings:write',
        'exercises:write',
      ],
    ]
    for (const scopes of presets) {
      const { client } = await connect(scopes)
      const expected = trainingMutations
        .filter((m) => mutationActions(m.name, m.scope).every((action) => scopes.includes(action)))
        .map((m) => m.name)
      expect((await writeToolNames(client)).sort(), scopes.join(' ')).toEqual(expected.sort())
    }
  })

  it('tool input schema is the mutation inputSchema plus an optional reason', async () => {
    const { client } = await connect(TOKEN_SCOPES)
    const { tools } = await client.listTools()
    expect(trainingMutations.length).toBeGreaterThan(20)
    // decideProposal is the owner's own session only: it is the one mutation with no tool.
    const offered = trainingMutations.filter((m) => m.name !== 'decideProposal')
    expect(tools.map((t) => t.name)).not.toContain('decideProposal')
    for (const mutation of offered) {
      const tool = tools.find((t) => t.name === mutation.name)
      const schema = mutation.inputSchema()
      expect(tool?.inputSchema, mutation.name).toEqual({
        ...schema,
        properties: {
          ...schema.properties,
          reason: {
            type: 'string',
            minLength: 1,
            maxLength: MAX_REASON_LENGTH,
            description: expect.stringContaining('The owner sees it'),
          },
        },
      })
      expect(tool?.inputSchema.required ?? []).not.toContain('reason')
      expect(tool?.description).toContain(mutation.scope)
      expect(tool?.description).toContain('reason')
    }
  })

  it('sends the reason beside args, so the owner sees it and a retry is unchanged', async () => {
    const { client } = await connect(['training:read', 'routines:write'])
    const mutationId = newId()
    const routineId = newId()
    const args = { id: routineId, name: 'Agent plan', note: null }
    const first = await client.callTool({
      name: 'createRoutine',
      arguments: { ...args, reason: '  Four-day split you asked for  ' },
      _meta: { mutationId },
    })
    expect(first.isError, JSON.stringify(first)).toBeFalsy()
    const retry = await client.callTool({
      name: 'createRoutine',
      arguments: { ...args, reason: 'Reworded' },
      _meta: { mutationId },
    })
    expect(payload(retry)).toEqual(payload(first))
    const review = await call('GET', '/v1/agent-mutations', owner)
    const listed = review.body.mutations.find((m: { id: string }) => m.id === mutationId)
    expect(listed).toMatchObject({ args, reason: 'Four-day split you asked for' })

    const blank = await client.callTool({
      name: 'createRoutine',
      arguments: { id: newId(), name: 'Blank', note: null, reason: '  ' },
    })
    expect(blank.isError).toBe(true)
    expect(payload(blank)).toMatchObject({ error: 'invalid_input' })
    expect(String(payload(blank).issues)).toContain('reason')
  })

  it('the plan tools say which one changes only the days it names', async () => {
    const { client, tokenId } = await connect(['training:read', 'routines:write'])
    const { tools } = await client.listTools()
    const description = (name: string) => tools.find((t) => t.name === name)?.description
    expect(description('editPlan')).toContain('changes only the days it names')
    expect(description('editPlan')).toContain('null clears')
    expect(description('editPlan')).toContain('send days and sets together')
    expect(description('updatePlan')).toContain('replaces whole fields')
    expect(description('updatePlan')).toContain('Prefer editPlan')
    expect((await call('DELETE', `/v1/tokens/${tokenId}`, owner)).status).toBe(204)
  })

  it('updateSettings states and enforces the scopes its owned fields need', async () => {
    const { client } = await connect(['settings:write'])
    const { tools } = await client.listTools()
    const description = tools.find((t) => t.name === 'updateSettings')?.description
    expect(description).toContain('Changing goalWeight also needs body:write')
    expect(description).toContain('Changing nutritionTargets also needs nutrition:write')
    const refused = await client.callTool({
      name: 'updateSettings',
      arguments: { id: ownerId, patch: { goalWeight: { value: 80, unit: 'kg' } } },
    })
    expect(refused.isError).toBe(true)
    expect(payload(refused)).toMatchObject({ error: 'forbidden', scope: 'body:write', status: 403 })
    const allowed = await client.callTool({
      name: 'updateSettings',
      arguments: { id: ownerId, patch: { unit: 'kg' } },
    })
    expect(allowed.isError, JSON.stringify(allowed)).toBeFalsy()
  })

  it('read-only token exposes no write tools', async () => {
    const { client } = await connect(['training:read'])
    expect(await writeToolNames(client)).toEqual([])
    // What an agent's client shows for this server.
    expect(client.getServerVersion()?.name).toBe('mvpgym')
    expect(client.getInstructions()).toMatch(/^mvpGym strength training data/)
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name)).toContain('preview_next_session')
  })

  it('logSet via MCP appears in a phone replica after sync', async () => {
    const device = phone()
    const workoutId = newId()
    device.mutate('startWorkout', {
      id: workoutId,
      routineId: null,
      startedAt: '2026-11-24T18:00:00Z',
      endedAt: null,
      name: 'Evening',
      note: null,
    })
    expect((await device.sync()).outcome).toBe('synced')

    const { client } = await connect(['training:read', 'workouts:write'])
    const ids = payload(await client.callTool({ name: 'new_ids', arguments: { count: 1 } }))
    const setId = (ids.ids as string[])[0] as string
    const logged = await client.callTool({
      name: 'logSet',
      arguments: {
        id: setId,
        workoutId,
        position: 0,
        exerciseId: BENCH,
        kind: 'working',
        load: { value: 225, unit: 'lb' },
        reps: 5,
        rir: 2,
        completedAt: '2026-11-24T18:10:00Z',
      },
    })
    expect(logged.isError, JSON.stringify(logged)).toBeFalsy()
    expect(payload(logged).result).toEqual({ id: setId })

    expect((await device.sync()).outcome).toBe('synced')
    expect(device.view().read('sets', setId)).toMatchObject({
      workoutId,
      load: { value: 225, unit: 'lb' },
    })

    // The MCP's own replica sees its write at once.
    const workout = payload(
      await client.callTool({ name: 'get_workout', arguments: { workoutId } }),
    )
    const sets = (workout.workouts as { sets: { id: string; load: unknown }[] }[])[0]?.sets
    expect(sets?.map((s) => s.id)).toEqual([setId])
    expect(sets?.[0]?.load).toEqual({ value: 225, unit: 'lb', kg: expect.closeTo(102.058, 3) })
  })

  it('retrying a tool call with the same mutation id returns the stored result', async () => {
    const { client } = await connect(['training:read', 'workouts:write'])
    const workoutId = newId()
    const mutationId = newId()
    const args = {
      id: workoutId,
      routineId: null,
      startedAt: '2026-11-23T08:00:00Z',
      endedAt: null,
      name: 'Retry',
      note: null,
    }
    const first = await client.callTool({
      name: 'startWorkout',
      arguments: args,
      _meta: { mutationId },
    })
    const second = await client.callTool({
      name: 'startWorkout',
      arguments: args,
      _meta: { mutationId },
    })
    expect(first.isError).toBeFalsy()
    expect(second.isError).toBeFalsy()
    expect(payload(second)).toEqual(payload(first))
    expect(payload(first)).toMatchObject({ mutationId, result: { id: workoutId } })
    const count = db
      .prepare('SELECT count(*) AS n FROM mutations WHERE id = ?')
      .get(mutationId) as { n: number }
    expect(count.n).toBe(1)

    // Without a mutation id each call gets a fresh one, so the same row cannot be created twice.
    const fresh = await client.callTool({ name: 'startWorkout', arguments: args })
    expect(fresh.isError).toBe(true)
    expect(payload(fresh)).toMatchObject({ error: 'id_taken' })
  })

  it('explains invalid arguments the server rejects', async () => {
    const { client } = await connect(['training:read', 'workouts:write'])
    const result = await client.callTool({ name: 'logSet', arguments: { id: 'nope' } })
    expect(result.isError).toBe(true)
    const body = payload(result)
    expect(body).toMatchObject({ error: 'invalid_input', status: 400 })
    expect(String(body.issues)).toContain('workoutId')
  })

  it('tells agents to write timestamps with the local offset', async () => {
    const { client } = await connect(['training:read'])
    expect(client.getInstructions()).toContain(new Date(NOW).toISOString().slice(0, 19) + '+00:00')
  })

  it('reports invalid arguments as such even while the server is unreachable', async () => {
    let down = false
    const flaky: typeof fetch = (input, init) =>
      down ? Promise.reject(new TypeError('fetch failed')) : fetch(input, init)
    const { client } = await connect(['training:read'], { fetch: flaky })
    down = true
    for (const [name, args] of [
      ['get_routine', { routineId: 7 }],
      ['new_ids', { count: 0 }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args })
      expect(result.isError, name).toBe(true)
      expect(payload(result), name).toMatchObject({ error: 'invalid_input' })
    }
    const valid = await client.callTool({ name: 'new_ids', arguments: { count: 1 } })
    expect(payload(valid)).toMatchObject({ error: 'unavailable' })
  })

  it('revoked token makes every tool fail with an auth error, not a crash', async () => {
    const { client, tokenId } = await connect(TOKEN_SCOPES)
    const { tools } = await client.listTools()
    expect((await call('DELETE', `/v1/tokens/${tokenId}`, owner)).status).toBe(204)
    const readArgs: Record<string, Record<string, unknown>> = {
      get_routine: { routineId: newId() },
      get_workout: { date: '2026-11-24' },
    }
    for (const tool of tools) {
      const result = await client.callTool({
        name: tool.name,
        arguments: readArgs[tool.name] ?? {},
      })
      expect(result.isError, tool.name).toBe(true)
      expect(payload(result), tool.name).toMatchObject({ error: 'unauthorized' })
    }
    // Still serving.
    expect((await client.listTools()).tools).toHaveLength(tools.length)
  })
})

describe('limits', () => {
  it('says the server is busy or full, writes nothing, and never as an outage', async () => {
    let refusal: { status: number; error: string } | null = null
    const { client, tokenId } = await connect(TOKEN_SCOPES, {
      fetch: async (url, init) =>
        refusal === null
          ? fetch(url, init)
          : Response.json({ error: refusal.error }, { status: refusal.status }),
    })
    const write = () =>
      client.callTool({
        name: 'createRoutine',
        arguments: { id: newId(), name: 'Agent', note: null },
      })
    refusal = { status: 429, error: 'too_many_requests' }
    expect(payload(await write())).toMatchObject({
      error: 'too_many_requests',
      message: expect.stringContaining('busy'),
      mutationId: expect.any(String),
    })
    const readTool = (await client.listTools()).tools.find(
      ({ annotations, inputSchema, name }) =>
        annotations?.readOnlyHint === true &&
        name !== 'new_ids' &&
        (inputSchema.required ?? []).length === 0,
    )
    const busyRead = await client.callTool({ name: String(readTool?.name), arguments: {} })
    expect(payload(busyRead)).toMatchObject({ error: 'too_many_requests' })
    refusal = { status: 507, error: 'storage_full' }
    expect(payload(await write())).toMatchObject({
      error: 'storage_full',
      status: 507,
      message: expect.stringContaining('Nothing was written'),
    })
    refusal = null
    expect((await write()).isError).toBeFalsy()
    expect((await call('DELETE', `/v1/tokens/${tokenId}`, owner)).status).toBe(204)
  })
})

describe('read tools', () => {
  it('preview_next_session matches planSession for the same view', async () => {
    const routineId = newId()
    await ownerMutate('createRoutine', { id: routineId, name: 'Push', note: null })
    for (const [position, exerciseId] of [BENCH, SQUAT].entries())
      await ownerMutate('addRoutineItem', {
        id: newId(),
        routineId,
        position,
        exerciseId,
        targetSets: 3,
        reps: { min: 5, max: 5 },
        targetRir: null,
        restSeconds: null,
        progression: { kind: 'linear', step: { value: 5, unit: 'lb' }, deload: null },
        note: null,
      })
    const workoutId = newId()
    await ownerMutate('startWorkout', {
      id: workoutId,
      routineId,
      startedAt: '2026-11-20T10:00:00Z',
      endedAt: null,
      name: 'Push',
      note: null,
    })
    for (let position = 0; position < 3; position++)
      await ownerMutate('logSet', {
        id: newId(),
        workoutId,
        position,
        exerciseId: BENCH,
        kind: 'working',
        load: { value: 185, unit: 'lb' },
        reps: 5,
        rir: null,
        completedAt: '2026-11-20T10:10:00Z',
      })
    await ownerMutate('updateWorkout', {
      id: workoutId,
      patch: { endedAt: '2026-11-20T11:00:00Z' },
    })

    const { client } = await connect(['training:read'])
    const preview = payload(
      await client.callTool({ name: 'preview_next_session', arguments: { routineId } }),
    )

    const device = phone()
    await device.sync()
    const view = device.view()
    const routineRow = view.read('routines', routineId)
    if (!routineRow) throw new Error('routine not pulled')
    const routine = assembleRoutine(routineRow, view.list('routine_items'))
    const expected = planSession(
      routine,
      lookupFor(view),
      assembleWorkouts(view.list('workouts'), view.list('sets')),
    )
    const exercises = preview.exercises as {
      sets: Record<string, unknown>[]
      decision: string
    }[]
    expect(
      exercises.map((e) =>
        e.sets.map(({ loadSource: _s, repsSource: _r, loadKg: _k, ...set }) => set),
      ),
    ).toEqual(expected.map((p) => p.sets))
    expect(exercises.map((e) => e.decision)).toEqual(['increase_load', 'no_history'])
    expect(exercises[0]?.sets[0]).toMatchObject({
      load: { value: 190, unit: 'lb' },
      loadSource: 'progression',
    })

    // With no routine named, the schedule picks it.
    await ownerMutate('updatePlan', {
      id: ownerId,
      patch: { mode: 'rotation', loop: { routineIds: [routineId], passStartedAt: null } },
    })
    const scheduled = payload(
      await client.callTool({ name: 'preview_next_session', arguments: {} }),
    )
    expect(scheduled).toMatchObject({ routineId, routineName: 'Push', reason: 'loop' })
  })

  it('get workouts by date with two sessions returns both ids', async () => {
    const ids = [newId(), newId()]
    for (const [i, id] of ids.entries())
      await ownerMutate('startWorkout', {
        id,
        routineId: null,
        startedAt: `2026-11-18T${i === 0 ? '07' : '19'}:00:00Z`,
        endedAt: `2026-11-18T${i === 0 ? '08' : '20'}:00:00Z`,
        name: i === 0 ? 'Morning' : 'Evening',
        note: null,
      })
    const { client } = await connect(['training:read'])
    const byDate = payload(
      await client.callTool({ name: 'get_workout', arguments: { date: '2026-11-18' } }),
    )
    expect(byDate.workoutIds).toEqual(ids)
    expect((byDate.workouts as unknown[]).length).toBe(2)

    const listed = payload(await client.callTool({ name: 'list_workouts', arguments: {} }))
    const days = (listed.workouts as { day: string; startedAt: string }[]).map((w) => w.startedAt)
    expect(days).toEqual([...days].sort().reverse())
  })

  it('answers routines, lift stats, muscle balance and the next 7 days', async () => {
    const { client } = await connect(['training:read'])
    const routines = payload(await client.callTool({ name: 'list_routines', arguments: {} }))
    const push = (routines.routines as { id: string; name: string }[]).find(
      (r) => r.name === 'Push',
    )
    expect(push).toBeDefined()
    const stored = payload(
      await client.callTool({ name: 'get_routine', arguments: { routineId: push?.id } }),
    )
    expect((stored.items as unknown[]).length).toBe(2)

    const lifts = payload(await client.callTool({ name: 'get_lift_stats', arguments: {} }))
    const bench = (lifts.lifts as { exerciseId: string; bestE1rm: { kg: number } | null }[]).find(
      (l) => l.exerciseId === BENCH,
    )
    expect(bench?.bestE1rm?.kg).toBeGreaterThan(80)

    const balance = payload(
      await client.callTool({ name: 'get_muscle_balance', arguments: { days: 28 } }),
    )
    expect((balance.muscles as { muscle: string }[]).map((m) => m.muscle)).toContain('chest')

    const schedule = payload(await client.callTool({ name: 'get_schedule', arguments: {} }))
    expect((schedule.days as unknown[]).length).toBe(7)
    expect(schedule.next).toMatchObject({ routineName: 'Push' })
  })

  it('offers body weight only with body:read and labels kg', async () => {
    await ownerMutate('setWeighIn', {
      id: newId(),
      day: '2026-11-24',
      load: { value: 180, unit: 'lb' },
      measuredAt: '2026-11-24T07:00:00Z',
      source: 'manual',
    })
    const without = await connect(['training:read'])
    expect((await without.client.listTools()).tools.map((t) => t.name)).not.toContain(
      'get_body_weight',
    )
    const withBody = await connect(['training:read', 'body:read'])
    const body = payload(await withBody.client.callTool({ name: 'get_body_weight', arguments: {} }))
    expect(body.last7).toEqual([
      { day: '2026-11-24', kg: expect.closeTo(81.647, 3), source: 'manual' },
    ])
  })

  it('offers goals with body:read and targets with nutrition:read too, bands and notes included', async () => {
    // A synthetic athlete. The weigh-in above (180 lb) is the only weight.
    await ownerMutate('updateSettings', {
      id: ownerId,
      patch: {
        profile: {
          sex: 'male',
          birthYear: 1996,
          heightCm: 180,
          maxHr: null,
          injuryLast12Months: false,
          restartingRunning: false,
        },
      },
    })
    const eventId = newId()
    await ownerMutate('createGoal', { id: newId(), kind: 'lose', ratePctPerWeek: -0.5 })
    await ownerMutate('createGoal', {
      id: eventId,
      kind: 'marathon',
      eventDate: '2027-04-18',
      name: 'Spring marathon',
      primary: true,
    })

    const plain = await connect(['training:read'])
    const plainTools = (await plain.client.listTools()).tools.map((t) => t.name)
    expect(plainTools).not.toContain('get_goals')
    expect(plainTools).not.toContain('get_targets')
    // The server caps live tokens, so each is revoked once used.
    const revoke = async (tokenId: string) =>
      expect((await call('DELETE', `/v1/tokens/${tokenId}`, owner)).status).toBe(204)
    await revoke(plain.tokenId)
    const bodyOnly = await connect(['training:read', 'body:read'])
    const bodyTools = (await bodyOnly.client.listTools()).tools.map((t) => t.name)
    expect(bodyTools).toContain('get_goals')
    expect(bodyTools).not.toContain('get_targets')

    const { goals } = payload(await bodyOnly.client.callTool({ name: 'get_goals', arguments: {} }))
    const listed = goals as { id: string; kind: string; declares: Record<string, unknown> }[]
    expect(listed.map((goal) => goal.kind)).toEqual(['marathon', 'lose'])
    expect(listed[0]).toMatchObject({
      id: eventId,
      primary: true,
      declares: { family: 'event', taperDays: { min: 14, max: 21 }, minPeakLongKm: 32 },
    })
    expect(JSON.stringify(listed[0]?.declares.citations)).toContain('"tag":"O"')
    await revoke(bodyOnly.tokenId)

    const full = await connect(['training:read', 'body:read', 'nutrition:read'])
    const targets = payload(await full.client.callTool({ name: 'get_targets', arguments: {} }))
    expect(targets.goal).toMatchObject({ kind: 'lose', ratePctPerWeek: -0.5 })
    const energy = targets.energy as {
      weightKg: number
      tdee: { kcal: number; low: number; high: number; basis: string }
      targets: { kcal: number; deltaKcal: number; proteinGPerKg: number }
    }
    expect(energy.weightKg).toBeCloseTo(81.6, 1)
    expect(energy.tdee.basis).toBe('seed')
    expect(energy.tdee.low).toBeLessThan(energy.tdee.kcal)
    expect(energy.tdee.high).toBeGreaterThan(energy.tdee.kcal)
    expect(energy.targets.kcal).toBe(
      energy.tdee.kcal + Math.round(energy.targets.deltaKcal / 10) * 10,
    )
    expect(energy.targets.proteinGPerKg).toBe(1.9)
    expect((targets.notes as string[])[0]).toContain('starting estimate')
    await revoke(full.tokenId)
  })

  it('an agent drafts a proposal and reads it back, and has no tool to approve it (step 8b)', async () => {
    const revoke = async (tokenId: string) =>
      expect((await call('DELETE', `/v1/tokens/${tokenId}`, owner)).status).toBe(204)
    // Even a token with every scope gets no decide tool.
    const all = await connect(TOKEN_SCOPES)
    const allTools = (await all.client.listTools()).tools.map((t) => t.name)
    expect(allTools).toEqual(expect.arrayContaining(['proposeChange', 'list_proposals']))
    expect(allTools).not.toContain('decideProposal')
    await revoke(all.tokenId)

    const agent = await connect(['training:read', 'body:read', 'proposals:write'])
    const tools = (await agent.client.listTools()).tools
    expect(tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(['list_proposals', 'get_week_summary', 'proposeChange']),
    )
    // It holds no routine write scope, and still may propose a routine change.
    expect(tools.map((t) => t.name)).not.toContain('createRoutine')
    expect(tools.find((t) => t.name === 'proposeChange')?.description).toContain(
      'It applies nothing',
    )
    const routineId = newId()
    const proposalId = newId()
    const drafted = await agent.client.callTool({
      name: 'proposeChange',
      arguments: {
        id: proposalId,
        title: 'Add an easy pull day',
        why: 'Back work is under its weekly aim.',
        citation: 'Coverage aims',
        changes: [{ name: 'createRoutine', args: { id: routineId, name: 'Pull', note: null } }],
      },
    })
    expect(drafted.isError, JSON.stringify(drafted)).toBeFalsy()
    const bad = await agent.client.callTool({
      name: 'proposeChange',
      arguments: {
        id: newId(),
        title: 'Broken',
        why: 'x',
        citation: 'x',
        changes: [{ name: 'decideProposal', args: { id: proposalId, decision: 'approve' } }],
      },
    })
    expect(bad.isError).toBe(true)
    // The server answers only invalid_input, so the tool says what to send instead.
    const wholeWeek = await agent.client.callTool({
      name: 'proposeChange',
      arguments: {
        id: newId(),
        title: 'Pull on Friday',
        why: 'x',
        citation: 'x',
        changes: [
          {
            name: 'updatePlan',
            args: { id: ownerId, patch: { overrides: { '2026-12-04': routineId } } },
          },
        ],
      },
    })
    expect(wholeWeek.isError).toBe(true)
    expect(payload(wholeWeek)).toMatchObject({
      error: 'invalid_input',
      message: expect.stringContaining('editPlan'),
    })
    expect(tools.find((t) => t.name === 'proposeChange')?.description).toContain('editPlan')

    const listed = payload(await agent.client.callTool({ name: 'list_proposals', arguments: {} }))
    expect(listed.proposals).toMatchObject([
      { id: proposalId, status: 'pending', version: 1, title: 'Add an easy pull day' },
    ])
    const routinesBefore = payload(
      await agent.client.callTool({ name: 'list_routines', arguments: {} }),
    ).routines as { id: string }[]
    expect(routinesBefore.map((r) => r.id)).not.toContain(routineId)

    const summary = payload(
      await agent.client.callTool({ name: 'get_week_summary', arguments: {} }),
    )
    expect(summary).toMatchObject({ pendingProposals: 1, today: expect.any(String) })
    expect(Array.isArray(summary.suggestions)).toBe(true)
    expect(JSON.stringify(summary)).not.toMatch(/avgHr|maxHr|zoneS|hrvMs/)

    // The owner approves in their own session; the agent then sees the routine.
    const decided = await call('POST', '/v1/mutations/decideProposal', owner, {
      id: newId(),
      args: { id: proposalId, decision: 'approve' },
    })
    expect(decided.status).toBe(200)
    const routinesAfter = payload(
      await agent.client.callTool({ name: 'list_routines', arguments: {} }),
    ).routines as { id: string }[]
    expect(routinesAfter.map((r) => r.id)).toContain(routineId)
    expect(
      payload(await agent.client.callTool({ name: 'list_proposals', arguments: {} })).proposals,
    ).toEqual([])
    expect(
      (
        await call('POST', '/v1/mutations/deleteRoutine', owner, {
          id: newId(),
          args: { id: routineId },
        })
      ).status,
    ).toBe(200)
    await revoke(agent.tokenId)
  })

  it('refuses to start with a token the server rejects', async () => {
    await expect(
      createGymMcp({ baseUrl, token: 'gnt_not-a-real-token', now: () => NOW }),
    ).rejects.toThrow(/unauthorized/)
  })
})
