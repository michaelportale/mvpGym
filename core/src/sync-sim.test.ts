import { describe, expect, it } from 'vitest'
import { uuidv7 } from './ids.ts'
import { createMemoryReplicaStorage } from './replica.ts'
import {
  createSyncEngine,
  type SyncEngine,
  type SyncReport,
  type SyncTransport,
} from './sync-engine.ts'
import { SYNCED_TABLES, type TrainingMutationName } from './sync-wire.ts'
import { createFakeServer, type FakeServer, mulberry32 } from './testing/fake-server.ts'
import type { TrainingTable } from './training-mutations.ts'
import { planRow, settingsRow } from './training-schemas.ts'

const TABLES = SYNCED_TABLES
const CREATES: Partial<Record<TrainingMutationName, TrainingTable>> = {
  startWorkout: 'workouts',
  logSet: 'sets',
  createStation: 'stations',
  createSupplement: 'supplements',
}
/** Per-mutation codes the real push route can produce (see MUTATION_ERRORS in http-transport). */
const SERVER_CODES = new Set([
  'row_not_found',
  'id_taken',
  'invalid_input',
  'mutation_conflict',
  'in_use',
  'duplicate_name',
  'invalid_parent',
])
/** Days the per-day ops write to; two clients often pick the same one. */
const DAYS = ['2026-11-29', '2026-11-30', '2026-12-01']
const FAULTS = { dropResponse: 0.2, unavailable: 0.2 }
const OPS_PER_CLIENT = 30
const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'
const T0 = Date.UTC(2026, 11, 1, 8)
const USER = 'sim-user'
/** The account's settings/plan row id (a real server uses the user id). */
const ACCOUNT = '019adc00-0000-7000-8000-00000000a11c'

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

interface Client {
  engine: SyncEngine
  enqueued: { mutationId: string; name: TrainingMutationName; args: Args }[]
  /** Syncs started but not awaited, so later ops interleave with them. */
  inFlight: Promise<unknown>[]
  /** Every mutation id this client ever sent in a push. */
  pushed: Set<string>
  /**
   * For each id a sync reported quarantined: the code the server gave for it at that time. That is
   * a dry run against the state of the sync's completed pull (what the sweep replayed against), or,
   * without a completed pull, the server's delivered single-entry rejection.
   */
  quarantineEvidence: Map<string, string | null>
  /** engine.sync() plus the evidence capture above; shares the in-flight sync like the engine. */
  sync: () => Promise<SyncReport>
  faultFree: () => void
}

/** Mutation args as the simulator sees them; per-day removals carry a day instead of an id. */
type Args = { id?: string } & Record<string, unknown>

/** Opt-in faults on top of the default run. Off by default, so existing seeds replay unchanged. */
interface Scenario {
  /** Probability that a tap lands while a pull is in flight, after the push snapshot was taken. */
  tapDuringPull: number
  /** Probability that a tap is a contract-v2 op (per-day body rows, plan, stations, drop sets). */
  v2Ops: number
  /** Probability that a contract-v2 op is an `editPlan`. */
  planEdits?: number
  /** Probability per tap that the server restarts: same data, new history ID. */
  restarts?: number
}
const DEFAULT: Scenario = { tapDuringPull: 0, v2Ops: 0 }
const PLAN_EDITS: Scenario = { tapDuringPull: 0.25, v2Ops: 0.4, planEdits: 0.5 }

function createClient(
  server: FakeServer,
  seed: number,
  clock: () => number,
  rng: () => number,
  scenario: Scenario,
) {
  const faulty = server.transportFor(seed, FAULTS)
  const clean = server.transportFor(seed, { dropResponse: 0, unavailable: 0 })
  let live = faulty
  // Random latency (in microtask turns) lets a sync span several later taps.
  const latency = async () => {
    for (let i = Math.floor(rng() * 30); i > 0; i--) await null
  }
  const transport: SyncTransport = {
    push: async (batch) => {
      await latency()
      for (const m of batch) client.pushed.add(m.id)
      const [only] = batch
      const answer = live.push(batch)
      answer.then((result) => {
        if (result.kind === 'rejected' && batch.length === 1 && only)
          refused.set(only.id, result.code)
      })
      return answer
    },
    pull: async (cursor, limit) => {
      await latency()
      // The tap is generated against the pre-pull view, so the page may carry a tombstone for
      // the row it targets: the queued entry then fails the post-pull sweep (local quarantine).
      if (live === faulty && scenario.tapDuringPull > 0 && rng() < scenario.tapDuringPull)
        randomOp(client, rng, clock(), scenario)
      // The fake computes the page synchronously inside this call, so the checkpoint is the
      // exact server state the page reflects.
      const frozen = server.checkpoint()
      const page = live.pull(cursor, limit)
      // Returned as is (not awaited here) so the pull resolves on the same microtask turn as
      // before this capture existed; the side handler runs before the engine sees the page.
      page.then((result) => {
        if (result.kind === 'ok' && !result.hasMore) pulledState = frozen
      })
      return page
    },
  }
  /** What the server told this client during the current sync. */
  const refused = new Map<string, string>()
  let pulledState: ReturnType<FakeServer['checkpoint']> | null = null
  let current: Promise<SyncReport> | null = null
  const engine = createSyncEngine({
    storage: createMemoryReplicaStorage(),
    transport,
    now: clock,
    random: () => Uint8Array.from({ length: 10 }, () => Math.floor(rng() * 256)),
  })
  engine.bindUser(USER)
  const client: Client = {
    engine,
    enqueued: [],
    inFlight: [],
    pushed: new Set(),
    quarantineEvidence: new Map(),
    sync() {
      // Return the engine's own promise and capture evidence in a side handler: wrapping it in a
      // new promise would add a microtask turn and change every seed's interleaving.
      const sync = engine.sync()
      if (sync === current) return sync // joined the in-flight sync
      current = sync
      refused.clear()
      pulledState = null // no pull can complete before engine.sync() returns
      sync.then(
        (report) => {
          for (const id of report.quarantined) {
            const m = client.enqueued.find((e) => e.mutationId === id)
            // The answer the server gave this phone comes first: by the time of the pull another
            // client may have deleted more, and the same write would fail for another reason.
            const evidence =
              refused.get(id) ??
              (m && pulledState
                ? pulledState({ id, name: m.name, args: m.args })
                : (server.rejection(id) ?? 'no_server_evidence'))
            client.quarantineEvidence.set(id, evidence)
          }
        },
        () => {},
      )
      return sync
    },
    faultFree: () => {
      live = clean
    },
  }
  return client
}

/** One random op generated against the client's own view. Ops that throw locally are skipped. */
function randomOp(client: Client, rng: () => number, nowMs: number, scenario: Scenario) {
  const pick = <T>(items: readonly T[]): T | undefined => items[Math.floor(rng() * items.length)]
  const newId = () =>
    uuidv7(
      nowMs,
      Uint8Array.from({ length: 10 }, () => Math.floor(rng() * 256)),
    )
  const view = client.engine.view()
  const workouts = view.list('workouts')
  const sets = view.list('sets')
  const roll = rng()
  let name: TrainingMutationName
  let args: Args

  const workout = pick(workouts)
  const set = pick(sets)
  // Checked first and short-circuited, so runs without v2 ops draw the same numbers as before.
  const v2 =
    scenario.v2Ops > 0 && rng() < scenario.v2Ops ? v2Op(view, pick, newId, rng, scenario) : null
  if (v2) ({ name, args } = v2)
  else if (roll < 0.15 || !workout) {
    name = 'startWorkout'
    args = {
      id: newId(),
      routineId: null,
      startedAt: new Date(nowMs).toISOString(),
      endedAt: null,
      name: null,
      note: null,
    }
  } else if (roll < 0.6 || !set) {
    name = 'logSet'
    args = {
      id: newId(),
      workoutId: workout.id,
      position: sets.filter((s) => s.workoutId === workout.id).length,
      exerciseId: BENCH,
      kind: rng() < 0.2 ? 'warmup' : 'working',
      load: { value: Math.floor(rng() * 40) * 2.5, unit: 'kg' },
      reps: Math.floor(rng() * 12) + 1,
      rir: null,
      completedAt: new Date(nowMs).toISOString(),
    }
  } else if (roll < 0.8) {
    name = 'updateSet'
    args = { id: set.id, patch: { reps: Math.floor(rng() * 12) + 1 } }
  } else if (roll < 0.93) {
    name = 'deleteSet'
    args = { id: set.id }
  } else {
    name = 'deleteWorkout'
    args = { id: workout.id }
  }

  try {
    const { mutationId } = client.engine.mutate(name, args)
    client.enqueued.push({ mutationId, name, args })
  } catch {
    // Invalid against the local view: nothing was enqueued.
  }
}

type View = ReturnType<SyncEngine['view']>
type Op = { name: TrainingMutationName; args: Args }

/** A contract-v2 op against the client's view; per-day ops race across clients on purpose. */
function v2Op(
  view: View,
  pick: <T>(items: readonly T[]) => T | undefined,
  newId: () => string,
  rng: () => number,
  { planEdits = 0 }: Scenario,
): Op {
  const day = pick(DAYS) as string
  const int = (n: number) => Math.floor(rng() * n)
  // Short-circuited like v2Ops, so the runs without plan edits draw the same numbers as before.
  if (planEdits > 0 && rng() < planEdits) {
    // Few keys on purpose, so two clients edit the same day as well as different ones.
    const weekday = pick(['mon', 'tue', 'fri']) as string
    const patch = [
      { week: { [weekday]: rng() < 0.8 ? newId() : null } },
      { overrides: { [day]: rng() < 0.5 ? newId() : 'rest' } },
      { overrides: { [day]: null } },
    ][int(3)]
    return { name: 'editPlan', args: { id: ACCOUNT, patch } }
  }
  const station = pick(view.list('stations'))
  const supplement = pick(view.list('supplements'))
  const parent = pick(view.list('sets').filter((s) => s.kind === 'working'))
  switch (int(9)) {
    case 0:
      return {
        name: 'setWeighIn',
        args: {
          id: newId(),
          day,
          load: { value: 70 + int(20), unit: 'kg' },
          measuredAt: `${day}T07:00:00.000Z`,
          source: rng() < 0.3 ? 'health' : 'manual',
          healthSampleId: null,
        },
      }
    case 1:
      return {
        name: 'setMeasurement',
        args: {
          id: newId(),
          day,
          unit: rng() < 0.5 ? 'cm' : 'in',
          values: { waist: 30 + int(50) },
        },
      }
    case 2:
      return {
        name: 'setNutritionDay',
        args: {
          id: newId(),
          day,
          totals: { kcal: 2000 + int(1000), proteinG: 150, carbsG: 200, fatG: 70, fiberG: 30 },
          dayType: 'training',
          note: null,
        },
      }
    case 3:
      return supplement
        ? {
            name: 'setSupplementTick',
            args: { id: newId(), day, supplementId: supplement.id, taken: rng() < 0.7 },
          }
        : { name: 'createSupplement', args: { id: newId(), name: `Supplement ${int(5)}` } }
    case 4:
      return { name: 'updatePlan', args: { id: ACCOUNT, patch: { mode: pick(['week', 'none']) } } }
    case 5:
      return {
        name: 'updateSettings',
        args: { id: ACCOUNT, patch: { restSeconds: 60 + int(180) } },
      }
    case 6:
      return station && rng() < 0.4
        ? { name: 'deleteStation', args: { id: station.id } }
        : {
            name: 'createStation',
            args: {
              id: newId(),
              name: `Rack ${int(5)}`,
              maker: null,
              model: null,
              equipment: 'barbell',
              exerciseIds: [BENCH],
              loadConvention: 'total',
            },
          }
    case 7:
      return supplement
        ? { name: 'deleteSupplement', args: { id: supplement.id } }
        : { name: 'removeWeighIn', args: { day } }
    default:
      return parent
        ? {
            name: 'logSet',
            args: {
              id: newId(),
              workoutId: parent.workoutId,
              position: 100 + int(100),
              exerciseId: parent.exerciseId,
              kind: 'drop',
              load: { value: 20, unit: 'kg' },
              reps: 8,
              rir: null,
              completedAt: parent.completedAt,
              parentId: parent.id,
              stationId: station?.id ?? null,
            },
          }
        : { name: 'removeMeasurement', args: { day } }
  }
}

function planEditKind(patch: unknown): string {
  const { overrides } = patch as { overrides?: Record<string, string | null> }
  if (overrides === undefined) return 'weekday'
  return Object.values(overrides)[0] === null ? 'clear date' : 'set date'
}

async function simulate(seed: number, scenario: Scenario = DEFAULT) {
  const rng = mulberry32(seed)
  const server = createFakeServer(
    scenario.v2Ops > 0
      ? {
          settings: settingsRow.parse({ id: ACCOUNT, displayName: 'Sim', unit: 'kg' }),
          plan: planRow.parse({ id: ACCOUNT }),
        }
      : {},
  )
  let nowMs = T0
  const clock = () => nowMs
  const clients = [1, 2].map((n) => createClient(server, seed * 1000 + n, clock, rng, scenario))

  for (let step = 0; step < OPS_PER_CLIENT * clients.length; step++) {
    const client = clients[step % clients.length] as Client
    nowMs += 1000
    // Short-circuited, so the runs without restarts draw the same numbers as before.
    if (scenario.restarts && rng() < scenario.restarts) server.restore(server.snapshot())
    randomOp(client, rng, nowMs, scenario)
    if (rng() < 0.25) {
      const sync = client.sync()
      if (rng() < 0.5) await sync
      else client.inFlight.push(sync)
    }
    // Let in-flight syncs advance a few steps between taps.
    for (let i = Math.floor(rng() * 12); i > 0; i--) await null
  }
  for (const client of clients) await Promise.all(client.inFlight)

  // Fault-free: two round-robin passes, so each client pulls what the other pushed in pass one.
  for (const client of clients) client.faultFree()
  for (let pass = 0; pass < 2; pass++)
    for (const client of clients) expect((await client.sync()).outcome).toBe('synced')

  return { server, clients }
}

function assertConverged(server: FakeServer, clients: Client[]) {
  for (const table of TABLES) {
    const expected = server.liveRows(table).sort(byId)
    for (const client of clients)
      expect(client.engine.view().list(table).sort(byId), table).toEqual(expected)
  }
  // Per-day upserts from two clients race on purpose: still one live row per day.
  for (const table of ['weigh_ins', 'measurements', 'nutrition_days'] as const) {
    const days = server.liveRows(table).map((row) => row.day)
    expect(new Set(days).size, table).toBe(days.length)
  }
  const setIds = server.liveRows('sets').map((s) => s.id)
  expect(new Set(setIds).size).toBe(setIds.length)
  for (const client of clients) {
    const ids = client.engine
      .view()
      .list('sets')
      .map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
  }

  for (const client of clients) {
    const pending = new Map(client.engine.pending().map((m) => [m.id, m]))
    for (const m of pending.values()) expect(m.state, m.id).toBe('quarantined')
    for (const { mutationId, name, args } of client.enqueued) {
      const left = pending.get(mutationId)
      if (left) {
        // Quarantined: the server never applied it, and rejected it with this code at the time it
        // was quarantined (not merely now: deletes are monotone, so a later check would excuse a
        // valid entry quarantined early).
        expect(server.receipt(mutationId), mutationId).toBeUndefined()
        expect(SERVER_CODES.has(String(left.error)), String(left.error)).toBe(true)
        expect(client.quarantineEvidence.get(mutationId), mutationId).toBe(left.error)
        const rejectedWith = server.rejection(mutationId)
        if (rejectedWith !== undefined) expect(rejectedWith, mutationId).toBe(left.error)
        continue
      }
      // Acked and dropped: applied exactly once with these args, and its row exists server-side.
      expect(server.receipt(mutationId), mutationId).toMatchObject({ name, args })
      const created = CREATES[name]
      if (created) expect(server.rowState(created, String(args.id)), mutationId).toBeDefined()
    }
  }

  // No set lost or duplicated: every set row the server ever held (live or tombstoned) is exactly
  // one acked logSet, and every acked logSet made one.
  const ackedSetIds = new Set(
    clients.flatMap((client) => {
      const left = new Set(client.engine.pending().map((m) => m.id))
      return client.enqueued
        .filter((e) => e.name === 'logSet' && !left.has(e.mutationId))
        .map((e) => String(e.args.id))
    }),
  )
  expect(server.rowIds('sets').sort()).toEqual([...ackedSetIds].sort())
}

const SEEDS = Array.from({ length: 50 }, (_, i) => i + 1)
const BRAKE_WEDGE = 'push brake left a poison-only queue offline forever'

/** Seeds that once failed. Each stays here, named, as a regression case. */
const REGRESSIONS: { seed: number; why: string }[] = [
  181, 590, 632, 689, 1020, 1173, 1351, 1400, 1519, 1541, 1762, 2033, 2070, 2268, 2269, 2522, 2608,
  2876, 2972,
].map((seed) => ({ seed, why: BRAKE_WEDGE }))

/** Entries quarantined by the client's own post-pull sweep: the server never saw them. */
const locallyQuarantined = (clients: Client[]) =>
  clients.flatMap((c) => c.engine.pending().filter((m) => !c.pushed.has(m.id)))

describe('deterministic sync simulator', () => {
  it.each(SEEDS)('seed %i converges', async (seed) => {
    const { server, clients } = await simulate(seed)
    assertConverged(server, clients)
  })

  for (const { seed, why } of REGRESSIONS)
    it(`regression: seed ${seed} (${why})`, async () => {
      const { server, clients } = await simulate(seed)
      assertConverged(server, clients)
    })

  it.each(SEEDS)('seed %i converges with taps landing during pulls', async (seed) => {
    const { server, clients } = await simulate(seed, { tapDuringPull: 0.25, v2Ops: 0 })
    assertConverged(server, clients)
  })

  it.each(SEEDS)('seed %i converges with the server restarting between taps', async (seed) => {
    const { server, clients } = await simulate(seed, {
      tapDuringPull: 0.25,
      v2Ops: 0.4,
      restarts: 0.1,
    })
    assertConverged(server, clients)
  })

  it.each(SEEDS)('seed %i converges with contract-v2 ops racing per-day rows', async (seed) => {
    const { server, clients } = await simulate(seed, { tapDuringPull: 0.25, v2Ops: 0.4 })
    assertConverged(server, clients)
  })

  it.each(SEEDS)('seed %i converges with plan edits racing on one plan row', async (seed) => {
    const { server, clients } = await simulate(seed, PLAN_EDITS)
    assertConverged(server, clients)
  })

  it('the contract-v2 mix applies every v2 op and races two clients onto one day', async () => {
    const applied = new Set<string>()
    let raced = false
    for (const seed of SEEDS.slice(0, 10)) {
      const { clients } = await simulate(seed, { tapDuringPull: 0.25, v2Ops: 0.4 })
      for (const client of clients) {
        const left = new Set(client.engine.pending().map((m) => m.id))
        for (const e of client.enqueued)
          if (!left.has(e.mutationId))
            applied.add(e.name === 'logSet' && e.args.kind === 'drop' ? 'logSet:drop' : e.name)
      }
      const [a, b] = clients.map(
        (c) => new Set(c.enqueued.filter((e) => e.name === 'setWeighIn').map((e) => e.args.day)),
      )
      if (a && b && [...a].some((day) => b.has(day))) raced = true
    }
    for (const name of [
      'setWeighIn',
      'removeWeighIn',
      'setMeasurement',
      'removeMeasurement',
      'setNutritionDay',
      'setSupplementTick',
      'createSupplement',
      'deleteSupplement',
      'updatePlan',
      'updateSettings',
      'createStation',
      'deleteStation',
      'logSet:drop',
    ])
      expect(applied, name).toContain(name)
    expect(raced).toBe(true)
  })

  it('the plan edit mix sets weekdays and dates, clears dates and races two clients', async () => {
    const applied = new Set<string>()
    let raced = false
    for (const seed of SEEDS.slice(0, 10)) {
      const { clients } = await simulate(seed, PLAN_EDITS)
      const kinds = clients.map((client) => {
        const left = new Set(client.engine.pending().map((m) => m.id))
        return client.enqueued
          .filter((e) => e.name === 'editPlan' && !left.has(e.mutationId))
          .map((e) => planEditKind(e.args.patch))
      })
      for (const kind of kinds.flat()) applied.add(kind)
      if (kinds.every((k) => k.length > 0)) raced = true
    }
    expect([...applied].sort()).toEqual(['clear date', 'set date', 'weekday'])
    expect(raced).toBe(true)
  })

  it('a tap during a pull that carries its tombstone ends locally quarantined (seed 38)', async () => {
    const { server, clients } = await simulate(38, { tapDuringPull: 0.25, v2Ops: 0 })
    assertConverged(server, clients)
    expect(locallyQuarantined(clients)).not.toHaveLength(0)
  })

  it('a restored backup remains authoritative after the new history moves past an old receipt', async () => {
    const server = createFakeServer()
    const clean = { dropResponse: 0, unavailable: 0 }
    let pullDown = false
    const aReal = server.transportFor(1, clean)
    const engineOn = (transport: SyncTransport, seed: number) => {
      const rng = mulberry32(seed)
      const engine = createSyncEngine({
        storage: createMemoryReplicaStorage(),
        transport,
        now: () => T0,
        random: () => Uint8Array.from({ length: 10 }, () => Math.floor(rng() * 256)),
      })
      engine.bindUser(USER)
      return engine
    }
    const a = engineOn(
      {
        push: (batch) => aReal.push(batch),
        pull: async (cursor, limit) =>
          pullDown ? { kind: 'unavailable' } : aReal.pull(cursor, limit),
      },
      1,
    )
    const b = engineOn(server.transportFor(2, clean), 2)
    const n = (k: number) => `019adc00-0000-7000-8000-${String(k).padStart(12, '0')}`
    const set = (k: number, position: number) => ({
      id: n(k),
      workoutId: n(1),
      position,
      exerciseId: BENCH,
      kind: 'working',
      load: { value: 100, unit: 'kg' },
      reps: 5,
      rir: null,
      completedAt: new Date(T0).toISOString(),
    })

    a.mutate('startWorkout', {
      id: n(1),
      routineId: null,
      startedAt: new Date(T0).toISOString(),
      endedAt: null,
      name: null,
      note: null,
    })
    expect((await a.sync()).outcome).toBe('synced')
    expect((await b.sync()).outcome).toBe('synced')
    const backup = server.snapshot() // seq 1: the workout only

    pullDown = true
    const lost = a.mutate('logSet', set(2, 0)).mutationId
    expect(await a.sync()).toMatchObject({ outcome: 'offline', pushed: 1 })
    expect(a.pending()).toEqual([expect.objectContaining({ id: lost, state: 'acked' })])

    server.restore(backup) // the receipt and the set are gone; seq is back to 1
    b.mutate('logSet', set(3, 1))
    b.mutate('logSet', set(4, 2))
    expect((await b.sync()).outcome).toBe('synced') // seq 3: past the acked appliedSeq 2

    pullDown = false
    expect((await a.sync()).outcome).toBe('synced')
    expect(a.pending()).toEqual([])
    expect(server.receipt(lost)).toBeUndefined()
    expect(server.rowState('sets', n(2))).toBeUndefined()
    expect((await b.sync()).outcome).toBe('synced')
    const ids = (engine: SyncEngine) =>
      engine
        .view()
        .list('sets')
        .map((row) => row.id)
        .sort()
    expect(ids(a)).toEqual([n(3), n(4)])
    expect(ids(b)).toEqual(ids(a))
    expect(server.rowIds('sets').sort()).toEqual(ids(a))
  })
})
