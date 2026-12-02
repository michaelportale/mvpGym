import { describe, expect, it } from 'vitest'
import { uuidv7 } from './ids.ts'
import { createMemoryReplicaStorage } from './replica.ts'
import { createSyncEngine, type SyncEngine, type SyncTransport } from './sync-engine.ts'
import type { TrainingMutationName } from './sync-wire.ts'
import { createFakeServer, type FakeServer, mulberry32 } from './testing/fake-server.ts'
import type { TrainingTable } from './training-mutations.ts'

const TABLES: readonly TrainingTable[] = [
  'exercises',
  'routines',
  'routine_items',
  'workouts',
  'sets',
  'settings',
]
const CREATES: Partial<Record<TrainingMutationName, TrainingTable>> = {
  startWorkout: 'workouts',
  logSet: 'sets',
}
/** Per-mutation codes the real push route can produce (see MUTATION_ERRORS in http-transport). */
const SERVER_CODES = new Set(['row_not_found', 'id_taken', 'invalid_input', 'mutation_conflict'])
const FAULTS = { dropResponse: 0.2, unavailable: 0.2 }
const OPS_PER_CLIENT = 30
const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'
const T0 = Date.UTC(2026, 11, 1, 8)

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

interface Client {
  engine: SyncEngine
  enqueued: { mutationId: string; name: TrainingMutationName; args: { id: string } }[]
  /** Syncs started but not awaited, so later ops interleave with them. */
  inFlight: Promise<unknown>[]
  /** Every mutation id this client ever sent in a push. */
  pushed: Set<string>
  faultFree: () => void
}

/** Opt-in faults on top of the default run. Off by default, so existing seeds replay unchanged. */
interface Scenario {
  /** Probability that a tap lands while a pull is in flight, after the push snapshot was taken. */
  tapDuringPull: number
}
const DEFAULT: Scenario = { tapDuringPull: 0 }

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
      return live.push(batch)
    },
    pull: async (cursor, limit) => {
      await latency()
      // The tap is generated against the pre-pull view, so the page may carry a tombstone for
      // the row it targets: the queued entry then fails the post-pull sweep (local quarantine).
      if (live === faulty && scenario.tapDuringPull > 0 && rng() < scenario.tapDuringPull)
        randomOp(client, rng, clock())
      return live.pull(cursor, limit)
    },
  }
  const engine = createSyncEngine({
    storage: createMemoryReplicaStorage(),
    transport,
    now: clock,
    random: () => Uint8Array.from({ length: 10 }, () => Math.floor(rng() * 256)),
  })
  const client: Client = {
    engine,
    enqueued: [],
    inFlight: [],
    pushed: new Set(),
    faultFree: () => {
      live = clean
    },
  }
  return client
}

/** One random op generated against the client's own view. Ops that throw locally are skipped. */
function randomOp(client: Client, rng: () => number, nowMs: number) {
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
  let args: { id: string } & Record<string, unknown>

  const workout = pick(workouts)
  const set = pick(sets)
  if (roll < 0.15 || !workout) {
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

async function simulate(seed: number, scenario: Scenario = DEFAULT) {
  const rng = mulberry32(seed)
  const server = createFakeServer()
  let nowMs = T0
  const clock = () => nowMs
  const clients = [1, 2].map((n) => createClient(server, seed * 1000 + n, clock, rng, scenario))

  for (let step = 0; step < OPS_PER_CLIENT * clients.length; step++) {
    const client = clients[step % clients.length] as Client
    nowMs += 1000
    randomOp(client, rng, nowMs)
    if (rng() < 0.25) {
      const sync = client.engine.sync()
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
    for (const client of clients) expect((await client.engine.sync()).outcome).toBe('synced')

  return { server, clients }
}

function assertConverged(server: FakeServer, clients: Client[]) {
  for (const table of TABLES) {
    const expected = server.liveRows(table).sort(byId)
    for (const client of clients)
      expect(client.engine.view().list(table).sort(byId), table).toEqual(expected)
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
        // Quarantined: the server never applied it, and would reject it with the recorded code.
        expect(server.receipt(mutationId), mutationId).toBeUndefined()
        expect(SERVER_CODES.has(String(left.error)), String(left.error)).toBe(true)
        expect(server.dryRun({ id: mutationId, name, args })).toBe(left.error)
        continue
      }
      // Acked and dropped: applied exactly once with these args, and its row exists server-side.
      expect(server.receipt(mutationId), mutationId).toMatchObject({ name, args })
      const created = CREATES[name]
      if (created) expect(server.rowState(created, args.id), args.id).toBeDefined()
    }
  }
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
    const { server, clients } = await simulate(seed, { tapDuringPull: 0.25 })
    assertConverged(server, clients)
  })

  it('a tap during a pull that carries its tombstone ends locally quarantined (seed 38)', async () => {
    const { server, clients } = await simulate(38, { tapDuringPull: 0.25 })
    assertConverged(server, clients)
    expect(locallyQuarantined(clients)).not.toHaveLength(0)
  })
})
