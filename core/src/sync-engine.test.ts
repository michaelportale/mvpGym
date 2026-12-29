import { describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'
import { buildView, createMemoryReplicaStorage, type ReplicaStorage } from './replica.ts'
import { TrainingStoreError } from './store-rules.ts'
import {
  createSyncEngine,
  type PullResult,
  type PushResult,
  type SyncTransport,
} from './sync-engine.ts'
import type { Change } from './sync-wire.ts'

const NOW = '2026-11-30T12:00:00Z'
const NOW_MS = Date.parse(NOW)
const USER = '019adc00-0000-7000-8000-000000000201'
const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const workoutArgs = {
  id: id(1),
  routineId: null,
  startedAt: NOW,
  endedAt: null,
  name: null,
  note: null,
  rpe: null,
}
const setArgs = (n: number, position = n) => ({
  id: id(n),
  workoutId: id(1),
  position,
  exerciseId: 'Barbell_Bench_Press_-_Medium_Grip',
  kind: 'working',
  load: { value: 100, unit: 'kg' },
  reps: 5,
  rir: null,
  completedAt: NOW,
  parentId: null,
  side: null,
  group: null,
  stationId: null,
  loadMeans: null,
})

type Batch = readonly { id: string; name: string; args: unknown }[]

/** Scripted transport: each call is answered by the next scripted handler. */
function fakeTransport(opts: {
  push?: (batch: Batch) => PushResult | Promise<PushResult>
  pull?: (cursor: number, limit: number) => PullResult | Promise<PullResult>
}) {
  const pushes: string[][] = []
  const pulls: [number, number][] = []
  const transport: SyncTransport = {
    async push(batch) {
      pushes.push(batch.map((m) => m.id))
      if (!opts.push) throw new Error('unexpected push')
      return opts.push(batch)
    },
    async pull(cursor, limit) {
      pulls.push([cursor, limit])
      if (!opts.pull) throw new Error('unexpected pull')
      return opts.pull(cursor, limit)
    },
  }
  return { transport, pushes, pulls }
}

/** A fake server: acks every mutation it sees and serves them back as put changes. */
function okServer(reject: (m: Batch[number]) => boolean = () => false) {
  const log: { seq: number; change: Change }[] = []
  let seq = 0
  return fakeTransport({
    push(batch) {
      const poison = batch.find(reject)
      if (poison) return { kind: 'rejected', status: 400, code: 'invalid_input' }
      return {
        kind: 'ok',
        historyId: 'history-a',
        receipts: batch.map((m) => {
          seq += 1
          const args = m.args as { id: string }
          const table = m.name === 'startWorkout' ? 'workouts' : 'sets'
          log.push({ seq, change: { id: args.id, op: 'put', table, row: { ...args } } })
          return { id: m.id, appliedSeq: seq }
        }),
      }
    },
    pull(cursor) {
      if (cursor > seq) return { kind: 'reset', historyId: 'history-a' } // like the server's 400 invalid_cursor
      const changes = log.filter((e) => e.seq > cursor).map((e) => e.change)
      return { kind: 'ok', historyId: 'history-a', cursor: seq, hasMore: false, changes }
    },
  })
}

// A replica whose cursor and receipts already belong to the scripted server.
function knownHistoryStorage() {
  const storage = createMemoryReplicaStorage()
  storage.setHistoryId('history-a')
  return storage
}

function engineWith(
  transport: SyncTransport,
  storage: ReplicaStorage = createMemoryReplicaStorage(),
  appVersion?: string,
) {
  let counter = 0
  const engine = createSyncEngine({
    ...(appVersion !== undefined && { appVersion }),
    storage,
    transport,
    now: () => NOW_MS,
    random: () => {
      counter += 1
      const bytes = new Uint8Array(10)
      bytes[9] = counter
      return bytes
    },
  })
  expect(engine.bindUser(USER)).toBe('ok')
  return { engine, storage }
}

describe('sync engine', () => {
  it.each([1, 2])('rebuilds from a restored history whose cursor reached %i', async (high) => {
    const storage = createMemoryReplicaStorage()
    let restored = false
    const calls: number[] = []
    const t = fakeTransport({
      pull(cursor) {
        calls.push(cursor)
        const n = restored ? 2 : 1
        return {
          kind: 'ok',
          historyId: restored ? 'history-b' : 'history-a',
          cursor: restored ? high : 1,
          hasMore: false,
          changes:
            cursor === 0
              ? [{ table: 'workouts', id: id(n), op: 'put', row: { ...workoutArgs, id: id(n) } }]
              : [],
        }
      },
    })
    const first = engineWith(t.transport, storage).engine
    await first.sync()
    restored = true
    const restarted = engineWith(t.transport, storage).engine
    expect((await restarted.sync()).outcome).toBe('synced')
    expect(
      restarted
        .view()
        .list('workouts')
        .map((row) => row.id),
    ).toEqual([id(2)])
    expect(calls).toEqual([0, 1, 0])
  })

  it('a receipt from a new history keeps the new write and drops old acknowledgements', async () => {
    const storage = knownHistoryStorage()
    storage.applyChange({ table: 'workouts', op: 'put', id: id(1), row: workoutArgs })
    storage.setCursor(7)
    storage.enqueue({
      id: 'ack',
      name: 'updateSet',
      args: { id: id(2), patch: { reps: 8 } },
      state: 'acked',
      appliedSeq: 9,
      error: null,
    })
    const quarantined = {
      id: 'bad',
      name: 'deleteSet' as const,
      args: { id: id(3) },
      state: 'quarantined' as const,
      appliedSeq: null,
      error: 'row_not_found',
    }
    storage.enqueue(quarantined)
    const workout = { ...workoutArgs, id: id(4) }
    const t = fakeTransport({
      push: (batch) => ({
        kind: 'ok',
        historyId: 'new',
        receipts: batch.map((m) => ({ id: m.id, appliedSeq: 1 })),
      }),
      pull: () => ({
        kind: 'ok',
        historyId: 'new',
        cursor: 1,
        hasMore: false,
        changes: [{ table: 'workouts', id: workout.id, op: 'put', row: workout }],
      }),
    })
    const { engine } = engineWith(t.transport, storage)
    const local = engine.mutate('startWorkout', workout).mutationId
    expect((await engine.sync()).outcome).toBe('synced')
    expect(t.pushes).toEqual([[local]])
    expect(t.pulls).toEqual([[0, 250]])
    expect(engine.pending()).toEqual([quarantined])
    expect(engine.view().list('workouts')).toEqual([workout])
  })

  it('restarts pagination when a restore occurs between pull pages', async () => {
    const page = (n: number): Change => ({
      table: 'workouts',
      op: 'put',
      id: id(n),
      row: { ...workoutArgs, id: id(n) },
    })
    const pages: PullResult[] = [
      { kind: 'ok', historyId: 'before', cursor: 1, hasMore: true, changes: [page(1)] },
      { kind: 'reset', historyId: 'after' },
      { kind: 'ok', historyId: 'after', cursor: 1, hasMore: false, changes: [page(2)] },
    ]
    const t = fakeTransport({ pull: () => pages.shift() ?? { kind: 'unavailable' } })
    const { engine } = engineWith(t.transport)
    expect((await engine.sync()).outcome).toBe('synced')
    expect(t.pulls).toEqual([
      [0, 250],
      [1, 250],
      [0, 250],
    ])
    expect(
      engine
        .view()
        .list('workouts')
        .map((row) => row.id),
    ).toEqual([id(2)])
  })

  describe('while a new history is still loading', () => {
    const put = (row: { id: string }, table: Change['table'] = 'workouts'): Change => ({
      table,
      op: 'put',
      id: row.id,
      row,
    })
    /** A phone in the middle of workout 1, synced to cursor 7 of the old history. */
    function midWorkout(historyId = 'old') {
      const storage = createMemoryReplicaStorage()
      storage.setHistoryId(historyId)
      storage.applyChange(put(workoutArgs))
      storage.setCursor(7)
      return storage
    }
    const ack = (m: Batch[number], appliedSeq: number) => ({ id: m.id, appliedSeq })
    const setIds = (engine: ReturnType<typeof engineWith>['engine']) =>
      engine
        .view()
        .list('sets')
        .map((s) => s.id)

    it('keeps the old copy usable when the refill cannot start', async () => {
      let down = true
      const t = fakeTransport({
        push: () => ({ kind: 'unavailable' }),
        pull: (cursor) => {
          if (cursor !== 0) return { kind: 'reset', historyId: 'new' }
          return down
            ? { kind: 'unavailable' }
            : {
                kind: 'ok',
                historyId: 'new',
                cursor: 1,
                hasMore: false,
                changes: [put(workoutArgs)],
              }
        },
      })
      const { engine, storage } = engineWith(t.transport, midWorkout())
      expect((await engine.sync()).outcome).toBe('offline')
      expect(engine.view().read('workouts', id(1))).toEqual(workoutArgs)
      expect([storage.historyId(), storage.cursor()]).toEqual(['old', 7])
      engine.mutate('logSet', setArgs(2)) // threw row_not_found on an emptied copy
      expect(setIds(engine)).toEqual([id(2)])
      down = false
    })

    it('swaps nothing in when the refill stops between pages', async () => {
      const other = { ...workoutArgs, id: id(9) }
      let down = true
      const t = fakeTransport({
        pull: (cursor) => {
          if (cursor === 7) return { kind: 'reset', historyId: 'new' }
          if (cursor === 0)
            return { kind: 'ok', historyId: 'new', cursor: 1, hasMore: true, changes: [put(other)] }
          return down
            ? { kind: 'unavailable' }
            : { kind: 'ok', historyId: 'new', cursor: 2, hasMore: false, changes: [] }
        },
      })
      const { engine, storage } = engineWith(t.transport, midWorkout())
      expect(await engine.sync()).toMatchObject({ outcome: 'offline', pulled: 0 })
      expect(engine.view().list('workouts')).toEqual([workoutArgs])
      down = false
      expect(await engine.sync()).toMatchObject({ outcome: 'synced', pulled: 1 })
      expect(engine.view().list('workouts')).toEqual([other])
      expect([storage.historyId(), storage.cursor()]).toEqual(['new', 2])
    })

    it('keeps old acknowledged and newly pushed sets visible until the refill lands', async () => {
      const storage = midWorkout()
      storage.enqueue({
        id: 'old-ack',
        name: 'logSet',
        args: setArgs(2),
        state: 'acked',
        appliedSeq: 9,
        error: null,
      })
      let down = true
      const t = fakeTransport({
        push: (batch) => ({
          kind: 'ok',
          historyId: 'new',
          receipts: batch.map((m) => ack(m, 3)),
        }),
        pull: () =>
          down
            ? { kind: 'unavailable' }
            : {
                kind: 'ok',
                historyId: 'new',
                cursor: 3,
                hasMore: false,
                changes: [put(workoutArgs), put(setArgs(2), 'sets'), put(setArgs(3), 'sets')],
              },
      })
      const { engine } = engineWith(t.transport, storage)
      engine.mutate('logSet', setArgs(3))
      expect((await engine.sync()).outcome).toBe('offline')
      expect(setIds(engine)).toEqual([id(2), id(3)])
      down = false
      expect(await engine.sync()).toMatchObject({ outcome: 'synced', quarantined: [] })
      expect(setIds(engine)).toEqual([id(2), id(3)])
      expect(engine.pending()).toEqual([])
    })

    it('keeps the old copy when the same history refuses the cursor and then goes away', async () => {
      const t = fakeTransport({
        pull: (cursor) =>
          cursor === 0 ? { kind: 'unavailable' } : { kind: 'reset', historyId: 'old' },
      })
      const { engine } = engineWith(t.transport, midWorkout())
      expect((await engine.sync()).outcome).toBe('offline')
      expect(engine.view().read('workouts', id(1))).toEqual(workoutArgs)
    })

    it.each([
      ['a pull-only sync', { push: false }],
      ['a sync refused for lack of room', {}],
    ])('does not judge writes %s could not ask about', async (_name, options) => {
      let first = true
      const t = fakeTransport({
        push: (batch) =>
          first
            ? { kind: 'ok', historyId: 'new', receipts: batch.map((m) => ack(m, 2)) }
            : { kind: 'full' },
        pull: () => {
          if (!first)
            return {
              kind: 'ok',
              historyId: 'new',
              cursor: 2,
              hasMore: false,
              changes: [put(workoutArgs), put(setArgs(2), 'sets')],
            }
          first = false
          return { kind: 'unavailable' }
        },
      })
      const { engine } = engineWith(t.transport, midWorkout())
      engine.mutate('logSet', setArgs(2))
      expect((await engine.sync()).outcome).toBe('offline') // applied, but its receipt is lost
      expect(await engine.sync(options)).toMatchObject({ outcome: 'full', quarantined: [] })
      expect(engine.pending()).toMatchObject([{ state: 'queued' }])
      expect(setIds(engine)).toEqual([id(2)])
    })

    it('asks again about a write whose receipt came from a history that is gone too', async () => {
      let server = 'second'
      const t = fakeTransport({
        push: (batch) => {
          const historyId = server
          server = 'third' // it restarts again before the pull
          return { kind: 'ok', historyId, receipts: batch.map((m) => ack(m, 2)) }
        },
        pull: () => ({
          kind: 'ok',
          historyId: 'third',
          cursor: 2,
          hasMore: false,
          changes: [put(workoutArgs), put(setArgs(2), 'sets')],
        }),
      })
      const { engine, storage } = engineWith(t.transport, midWorkout())
      const { mutationId } = engine.mutate('logSet', setArgs(2))
      expect(await engine.sync()).toMatchObject({ outcome: 'synced', quarantined: [] })
      expect(t.pushes).toEqual([[mutationId], [mutationId]])
      expect(engine.pending()).toEqual([])
      expect(storage.historyId()).toBe('third')
    })
  })

  it('reloads everything once after an app update when an older build skipped something', async () => {
    const storage = createMemoryReplicaStorage()
    const newer = { ...workoutArgs, name: 'now readable' }
    let skipped = true
    const t = fakeTransport({
      pull: (cursor) => ({
        kind: 'ok',
        historyId: 'history-a',
        cursor: 1,
        hasMore: false,
        changes:
          cursor === 0
            ? [{ table: 'workouts', op: 'put', id: id(1), row: skipped ? workoutArgs : newer }]
            : [],
        ...(skipped && cursor === 0 && { skipped }),
      }),
    })
    await engineWith(t.transport, storage, '1.0 (1)').engine.sync()
    await engineWith(t.transport, storage, '1.0 (1)').engine.sync() // the same build gains nothing
    skipped = false
    const updated = engineWith(t.transport, storage, '1.0 (2)').engine
    await updated.sync()
    expect(updated.view().read('workouts', id(1))).toEqual(newer)
    await updated.sync()
    expect(t.pulls.map(([cursor]) => cursor)).toEqual([0, 1, 0, 1])
  })

  it('reports the build the server asks for even when the page cannot be read', async () => {
    const app = { minimum: 2, recommended: 2 }
    const { engine } = engineWith(
      fakeTransport({ pull: () => ({ kind: 'unavailable', app }) }).transport,
    )
    expect(await engine.sync()).toMatchObject({ outcome: 'offline', app })
  })

  it('reports the builds the server asks for', async () => {
    const app = { minimum: 1, recommended: 2 }
    const t = fakeTransport({
      pull: () => ({ kind: 'ok', historyId: 'h', cursor: 0, hasMore: false, changes: [], app }),
    })
    expect(await engineWith(t.transport).engine.sync()).toMatchObject({ outcome: 'synced', app })
  })

  it('mutate then sync pushes once and pulls', async () => {
    const server = okServer()
    const { engine, storage } = engineWith(server.transport)
    const { mutationId, result } = engine.mutate('startWorkout', workoutArgs)
    expect(result).toEqual({ id: id(1) })
    expect(mutationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    expect(engine.pending()).toMatchObject([{ id: mutationId, state: 'queued' }])
    expect(engine.view().read('workouts', id(1))).toEqual(workoutArgs)

    const report = await engine.sync()
    expect(report).toEqual({
      outcome: 'synced',
      pushed: 1,
      pulled: 1,
      quarantined: [],
      blocked: [],
    })
    expect(server.pushes).toEqual([[mutationId]])
    expect(server.pulls).toEqual([[0, 250]])
    expect(engine.pending()).toEqual([])
    expect(storage.cursor()).toBe(1)
    expect(storage.get('workouts', id(1))?.row).toEqual(workoutArgs)
    expect(engine.view().read('workouts', id(1))).toEqual(workoutArgs)
  })

  it('unauthorized keeps all queued mutations and returns outcome unauthorized', async () => {
    const t = fakeTransport({ push: () => ({ kind: 'unauthorized' }) })
    const { engine } = engineWith(t.transport)
    engine.mutate('startWorkout', workoutArgs)
    engine.mutate('logSet', setArgs(2))
    const before = engine.pending()
    const report = await engine.sync()
    expect(report).toEqual({
      outcome: 'unauthorized',
      pushed: 0,
      pulled: 0,
      quarantined: [],
      blocked: [],
    })
    expect(t.pulls).toEqual([])
    expect(engine.pending()).toEqual(before)
    expect(before.every((m) => m.state === 'queued')).toBe(true)
  })

  it('rejected batch of 3 with one poison quarantines only it and acks the other 2', async () => {
    let poisonId = ''
    const server = okServer((m) => m.id === poisonId)
    const { engine } = engineWith(server.transport)
    const a = engine.mutate('startWorkout', workoutArgs).mutationId
    const b = engine.mutate('logSet', setArgs(2)).mutationId
    const c = engine.mutate('logSet', setArgs(3)).mutationId
    poisonId = b

    const report = await engine.sync()
    expect(server.pushes).toEqual([[a, b, c], [a], [b, c], [b], [c]])
    expect(report).toEqual({
      outcome: 'synced',
      pushed: 2,
      pulled: 2,
      quarantined: [b],
      blocked: [],
    })
    expect(engine.pending()).toEqual([
      expect.objectContaining({ id: b, state: 'quarantined', error: 'invalid_input' }),
    ])
    expect(
      engine
        .view()
        .list('sets')
        .map((s) => s.id),
    ).toEqual([id(3)])

    engine.discard(b)
    expect(engine.pending()).toEqual([])
  })

  it('pull unavailable after ok push keeps sets visible in view()', async () => {
    const t = fakeTransport({
      push: (batch) => ({
        kind: 'ok',
        historyId: 'history-a',
        receipts: batch.map((m, i) => ({ id: m.id, appliedSeq: i + 1 })),
      }),
      pull: () => ({ kind: 'unavailable' }),
    })
    const { engine, storage } = engineWith(t.transport)
    engine.mutate('startWorkout', workoutArgs)
    engine.mutate('logSet', setArgs(2))
    const report = await engine.sync()
    expect(report).toEqual({
      outcome: 'offline',
      pushed: 2,
      pulled: 0,
      quarantined: [],
      blocked: [],
    })
    expect(engine.pending().map((m) => [m.state, m.appliedSeq])).toEqual([
      ['acked', 1],
      ['acked', 2],
    ])
    expect(storage.list('sets')).toEqual([]) // not in base: visible only via acked replay
    expect(engine.view().list('sets')).toEqual([setArgs(2)])
    expect(engine.view().read('workouts', id(1))).toEqual(workoutArgs)
  })

  it('invalid args throw from mutate and enqueue nothing', () => {
    const { engine } = engineWith(fakeTransport({}).transport)
    expect(() => engine.mutate('logSet', { nope: 1 })).toThrow(ZodError)
    expect(() => engine.mutate('logSet', setArgs(2))).toThrow(TrainingStoreError) // no workout
    expect(engine.pending()).toEqual([])
  })

  it('pushes in chunks of MAX_PUSH_BATCH, in order, and stops on unavailable without pulling', async () => {
    let calls = 0
    const t = fakeTransport({
      push: (batch) => {
        calls += 1
        if (calls === 2) return { kind: 'unavailable' }
        return {
          kind: 'ok',
          historyId: 'history-a',
          receipts: batch.map((m, i) => ({ id: m.id, appliedSeq: i + 1 })),
        }
      },
    })
    const { engine } = engineWith(t.transport)
    engine.mutate('startWorkout', workoutArgs)
    for (let n = 2; n <= 101; n++) engine.mutate('logSet', setArgs(n))
    const report = await engine.sync()
    expect(t.pushes.map((b) => b.length)).toEqual([100, 1])
    expect(t.pulls).toEqual([])
    expect(report).toMatchObject({ outcome: 'offline', pushed: 100, pulled: 0 })
    expect(engine.pending().filter((m) => m.state === 'queued')).toHaveLength(1)
  })

  it('pulls every page until hasMore is false and drops acked mutations past the cursor', async () => {
    const pages: PullResult[] = [
      { kind: 'ok', historyId: 'history-a', cursor: 1, hasMore: true, changes: [] },
      {
        kind: 'ok',
        historyId: 'history-a',
        cursor: 2,
        hasMore: false,
        changes: [{ id: id(1), op: 'put', table: 'workouts', row: workoutArgs }],
      },
    ]
    const t = fakeTransport({
      push: (batch) => ({
        kind: 'ok',
        historyId: 'history-a',
        receipts: [{ id: batch[0]?.id ?? '', appliedSeq: 2 }],
      }),
      pull: () => pages.shift() ?? { kind: 'unavailable' },
    })
    const { engine, storage } = engineWith(t.transport)
    engine.mutate('startWorkout', workoutArgs)
    const report = await engine.sync()
    expect(t.pulls).toEqual([
      [0, 250],
      [1, 250],
    ])
    expect(report).toEqual({
      outcome: 'synced',
      pushed: 1,
      pulled: 1,
      quarantined: [],
      blocked: [],
    })
    expect(storage.cursor()).toBe(2)
    expect(engine.pending()).toEqual([])
  })

  it('a corrupt persisted entry never wedges view, mutate or sync and becomes discardable', async () => {
    const storage = knownHistoryStorage()
    storage.enqueue({
      id: 'corrupt',
      name: 'logSet',
      args: undefined,
      state: 'queued',
      appliedSeq: null,
      error: null,
    })
    const server = okServer((m) => m.id === 'corrupt')
    const { engine } = engineWith(server.transport, storage)
    expect(engine.view().list('sets')).toEqual([])
    engine.mutate('startWorkout', workoutArgs)
    const report = await engine.sync()
    expect(report).toMatchObject({ outcome: 'synced', pushed: 1, quarantined: ['corrupt'] })
    engine.discard('corrupt')
    expect(engine.pending()).toEqual([])
  })

  it('quarantines queued entries that no longer replay after a completed pull', async () => {
    const t = fakeTransport({
      push: () => ({ kind: 'ok', historyId: 'history-a', receipts: [] }), // no receipt: the entry stays queued
      pull: () => ({
        kind: 'ok',
        historyId: 'history-a',
        cursor: 2,
        hasMore: false,
        changes: [{ id: id(1), op: 'delete', table: 'workouts', deletedAt: NOW }],
      }),
    })
    const storage = knownHistoryStorage()
    const { engine } = engineWith(t.transport, storage)
    storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutArgs })
    const m = engine.mutate('logSet', setArgs(2)).mutationId
    const report = await engine.sync()
    expect(report).toEqual({
      outcome: 'synced',
      pushed: 0,
      pulled: 1,
      quarantined: [m],
      blocked: [],
    })
    expect(engine.pending()).toEqual([
      expect.objectContaining({ id: m, state: 'quarantined', error: 'row_not_found' }),
    ])
  })

  it('never quarantines locally when the pull did not complete', async () => {
    const t = fakeTransport({ push: () => ({ kind: 'unavailable' }) })
    const storage = knownHistoryStorage()
    const { engine } = engineWith(t.transport, storage)
    storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutArgs })
    const m = engine.mutate('logSet', setArgs(2)).mutationId
    storage.applyChange({ id: id(1), op: 'delete', table: 'workouts', deletedAt: NOW })
    expect(buildView(storage, NOW).failed).toEqual([{ id: m, code: 'row_not_found' }])
    expect(await engine.sync()).toEqual({
      outcome: 'offline',
      pushed: 0,
      pulled: 0,
      quarantined: [],
      blocked: [],
    })
    expect(engine.pending()).toEqual([expect.objectContaining({ id: m, state: 'queued' })])
  })

  it('reset then an unavailable re-push quarantines nothing', async () => {
    const storage = knownHistoryStorage()
    // The workout lives only in the base; its startWorkout left the queue long ago.
    storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutArgs })
    storage.setCursor(50)
    storage.enqueue({
      id: 'old-ack',
      name: 'logSet',
      args: setArgs(7),
      state: 'acked',
      appliedSeq: 60,
      error: null,
    })
    let pushes = 0
    const t = fakeTransport({
      push: (batch) => {
        pushes += 1
        return pushes === 1
          ? {
              kind: 'ok',
              historyId: 'history-a',
              receipts: batch.map((m) => ({ id: m.id, appliedSeq: 1 })),
            }
          : { kind: 'unavailable' }
      },
      pull: () => ({ kind: 'reset', historyId: 'history-a' }),
    })
    const { engine } = engineWith(t.transport, storage)
    const fresh = engine.mutate('logSet', setArgs(2)).mutationId
    const report = await engine.sync()
    expect(report).toMatchObject({ outcome: 'offline', quarantined: [] })
    expect(t.pushes).toEqual([[fresh], ['old-ack', fresh]])
    expect(engine.pending().map((m) => [m.id, m.state])).toEqual([
      ['old-ack', 'queued'],
      [fresh, 'queued'],
    ])
    expect(() => engine.view()).not.toThrow()
  })

  it('view after mutate reflects the new row without a rebuild', () => {
    const { engine } = engineWith(fakeTransport({}).transport)
    const before = engine.view()
    engine.mutate('startWorkout', workoutArgs)
    engine.mutate('logSet', setArgs(2))
    expect(engine.view()).toBe(before) // same cached overlay, not a replay of the queue
    expect(before.read('workouts', id(1))).toEqual(workoutArgs)
    expect(before.list('sets')).toEqual([setArgs(2)])
  })

  it('failed mutate leaves the cached view unchanged', () => {
    const { engine } = engineWith(fakeTransport({}).transport)
    engine.mutate('startWorkout', workoutArgs)
    engine.mutate('logSet', setArgs(2))
    const rows = () => [engine.view().list('workouts'), engine.view().list('sets')]
    const before = JSON.stringify(rows())
    expect(() => engine.mutate('logSet', { ...setArgs(3), workoutId: id(99) })).toThrow(
      TrainingStoreError,
    )
    expect(() => engine.mutate('logSet', { nope: 1 })).toThrow(ZodError)
    expect(JSON.stringify(rows())).toBe(before)
    expect(engine.pending()).toHaveLength(2)
    engine.mutate('logSet', setArgs(3)) // still usable after the failures
    expect(
      engine
        .view()
        .list('sets')
        .map((s) => s.id),
    ).toEqual([id(2), id(3)])
  })

  it('a transaction that throws leaves no queue entries and no rows in the view', () => {
    const { engine } = engineWith(fakeTransport({}).transport)
    engine.mutate('startWorkout', { ...workoutArgs, id: id(7) })
    const before = JSON.stringify([engine.view().list('workouts'), engine.view().list('sets')])
    expect(() =>
      engine.transaction(() => {
        engine.mutate('startWorkout', workoutArgs)
        engine.mutate('logSet', setArgs(2))
        engine.mutate('logSet', { ...setArgs(3), workoutId: id(99) }) // refused by store rules
      }),
    ).toThrow(TrainingStoreError)
    expect(engine.pending()).toHaveLength(1)
    expect(JSON.stringify([engine.view().list('workouts'), engine.view().list('sets')])).toBe(
      before,
    )
    expect(engine.transaction(() => engine.mutate('startWorkout', workoutArgs).result)).toEqual({
      id: id(1),
    })
    expect(engine.pending()).toHaveLength(2)
  })

  it('a transaction rolls back when storage fails midway', () => {
    const storage = createMemoryReplicaStorage()
    let enqueues = 0
    const failing: ReplicaStorage = {
      ...storage,
      enqueue(entry) {
        if (++enqueues === 3) throw new Error('disk full')
        storage.enqueue(entry)
      },
    }
    const { engine } = engineWith(fakeTransport({}).transport, failing)
    expect(() =>
      engine.transaction(() => {
        engine.mutate('startWorkout', workoutArgs)
        engine.mutate('logSet', setArgs(2))
        engine.mutate('logSet', setArgs(3))
      }),
    ).toThrow('disk full')
    expect(engine.pending()).toEqual([])
    expect(engine.view().list('workouts')).toEqual([])
    expect(engine.view().list('sets')).toEqual([])
  })

  it('view after sync reflects pulled changes', async () => {
    const remote = { ...workoutArgs, id: id(9) }
    const t = fakeTransport({
      pull: () => ({
        kind: 'ok',
        historyId: 'history-a',
        cursor: 1,
        hasMore: false,
        changes: [{ id: id(9), op: 'put', table: 'workouts', row: remote }],
      }),
    })
    const { engine } = engineWith(t.transport)
    expect(engine.view().read('workouts', id(9))).toBeUndefined()
    await engine.sync()
    expect(engine.view().read('workouts', id(9))).toEqual(remote)
  })

  it('a server rejecting every entry of a multi-entry chunk quarantines nothing and reports offline', async () => {
    const server = okServer(() => true)
    const { engine } = engineWith(server.transport)
    const ids = [
      engine.mutate('startWorkout', workoutArgs).mutationId,
      engine.mutate('logSet', setArgs(2)).mutationId,
      engine.mutate('logSet', setArgs(3)).mutationId,
    ]
    const report = await engine.sync()
    // The brake still pulls, but every entry replays against the pulled state, so none is blamed;
    // the report names them as blocked rather than passing the sync off as a plain outage.
    expect(report).toEqual({
      outcome: 'offline',
      pushed: 0,
      pulled: 0,
      quarantined: [],
      blocked: ids,
    })
    expect(server.pulls).toEqual([[0, 250]])
    expect(engine.pending().map((m) => m.state)).toEqual(['queued', 'queued', 'queued'])
    expect(engine.view().list('sets')).toHaveLength(2)
  })

  it('a brake trip still pulls, and the sweep quarantines entries the pulled state rejects', async () => {
    const t = fakeTransport({
      push: () => ({ kind: 'rejected', status: 404, code: 'row_not_found' }),
      pull: (cursor) =>
        cursor === 1
          ? {
              kind: 'ok',
              historyId: 'history-a',
              cursor: 2,
              hasMore: false,
              changes: [{ id: id(1), op: 'delete', table: 'workouts', deletedAt: NOW }],
            }
          : { kind: 'ok', historyId: 'history-a', cursor: 2, hasMore: false, changes: [] },
    })
    const storage = knownHistoryStorage()
    storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutArgs })
    storage.setCursor(1)
    const { engine } = engineWith(t.transport, storage)
    const a = engine.mutate('logSet', setArgs(2)).mutationId
    const b = engine.mutate('logSet', setArgs(3)).mutationId

    const report = await engine.sync()
    expect(t.pushes).toEqual([[a, b], [a], [b]])
    expect(t.pulls).toEqual([[1, 250]])
    expect(report).toEqual({
      outcome: 'synced',
      pushed: 0,
      pulled: 1,
      quarantined: [a, b],
      blocked: [],
    })
    expect(engine.pending()).toEqual([
      expect.objectContaining({ id: a, state: 'quarantined', error: 'row_not_found' }),
      expect.objectContaining({ id: b, state: 'quarantined', error: 'row_not_found' }),
    ])
    expect(engine.view().list('sets')).toEqual([])

    expect(await engine.sync()).toEqual({
      outcome: 'synced',
      pushed: 0,
      pulled: 0,
      quarantined: [],
      blocked: [],
    })
    expect(t.pushes).toHaveLength(3) // quarantined entries are not pushed again
  })

  it('a rejected single-entry chunk is still quarantined', async () => {
    const server = okServer(() => true)
    const { engine } = engineWith(server.transport)
    const m = engine.mutate('startWorkout', workoutArgs).mutationId
    expect(await engine.sync()).toMatchObject({ outcome: 'synced', quarantined: [m] })
  })

  it('retry moves a quarantined entry back to queued and into the view', async () => {
    let poisonId = ''
    const server = okServer((m) => m.id === poisonId)
    const { engine } = engineWith(server.transport)
    engine.mutate('startWorkout', workoutArgs)
    const b = engine.mutate('logSet', setArgs(2)).mutationId
    poisonId = b
    await engine.sync()
    expect(engine.view().list('sets')).toEqual([])
    engine.retry(b)
    expect(engine.pending()).toEqual([
      expect.objectContaining({ id: b, state: 'queued', error: null }),
    ])
    expect(engine.view().list('sets')).toEqual([setArgs(2)])
    expect(() => engine.retry(b)).toThrow(RangeError)
    expect(() => engine.retry('missing')).toThrow(RangeError)
    poisonId = ''
    expect(await engine.sync()).toMatchObject({ outcome: 'synced', pushed: 1 })
    expect(engine.pending()).toEqual([])
  })

  it('reset re-queues acked, re-pushes and re-pulls', async () => {
    const storage = knownHistoryStorage()
    // Local state from an older server history: base rows, cursor 50, an acked entry at seq 60.
    storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutArgs })
    storage.applyChange({ id: id(8), op: 'put', table: 'sets', row: setArgs(8) })
    storage.setCursor(50)
    storage.enqueue({
      id: 'old-ack',
      name: 'logSet',
      args: setArgs(7),
      state: 'acked',
      appliedSeq: 60,
      error: null,
    })
    const server = okServer()
    const { engine } = engineWith(server.transport, storage)
    const fresh = engine.mutate('logSet', setArgs(2)).mutationId

    const report = await engine.sync()
    expect(server.pulls).toEqual([
      [50, 250],
      [0, 250],
    ])
    expect(server.pushes).toEqual([[fresh], ['old-ack', fresh]])
    expect(report.outcome).toBe('synced')
    expect(storage.get('sets', id(8))).toBeUndefined() // the old history is gone
    expect(storage.cursor()).toBe(3)
    expect(engine.pending()).toEqual([])
    expect(
      engine
        .view()
        .list('sets')
        .map((s) => s.id)
        .sort(),
    ).toEqual([id(2), id(7)])
  })

  it('a second reset in the same sync reports offline', async () => {
    const t = fakeTransport({
      push: (batch) => ({
        kind: 'ok',
        historyId: 'history-a',
        receipts: batch.map((m) => ({ id: m.id, appliedSeq: 1 })),
      }),
      pull: () => ({ kind: 'reset', historyId: 'history-a' }),
    })
    const { engine } = engineWith(t.transport)
    engine.mutate('startWorkout', workoutArgs)
    expect(await engine.sync()).toMatchObject({ outcome: 'offline' })
    expect(t.pulls).toEqual([
      [0, 250],
      [0, 250],
    ])
    expect(t.pushes).toHaveLength(2) // pushed, reset re-queued it, pushed again
    // Acked against the cursor-0 base, so it still replays and stays visible.
    expect(engine.pending().map((m) => m.state)).toEqual(['acked'])
    expect(engine.view().read('workouts', id(1))).toEqual(workoutArgs)
  })

  it('push ok then pull unavailable drops nothing', async () => {
    const storage = knownHistoryStorage()
    storage.setCursor(10) // a stale cursor above the receipts' seqs
    const t = fakeTransport({
      push: (batch) => ({
        kind: 'ok',
        historyId: 'history-a',
        receipts: batch.map((m) => ({ id: m.id, appliedSeq: 3 })),
      }),
      pull: () => ({ kind: 'unavailable' }),
    })
    const { engine } = engineWith(t.transport, storage)
    const m = engine.mutate('startWorkout', workoutArgs).mutationId
    expect(await engine.sync()).toMatchObject({ outcome: 'offline', pushed: 1 })
    expect(engine.pending()).toEqual([expect.objectContaining({ id: m, state: 'acked' })])
  })

  it('lower cursor from server is not applied', async () => {
    const storage = knownHistoryStorage()
    storage.setCursor(5)
    const t = fakeTransport({
      pull: () => ({
        kind: 'ok',
        historyId: 'history-a',
        cursor: 3,
        hasMore: false,
        changes: [{ id: id(1), op: 'put', table: 'workouts', row: workoutArgs }],
      }),
    })
    const { engine } = engineWith(t.transport, storage)
    expect(await engine.sync()).toMatchObject({ outcome: 'offline', pulled: 0 })
    expect(storage.cursor()).toBe(5)
    expect(storage.get('workouts', id(1))).toBeUndefined()
  })

  it('a missing receipt leaves that entry queued', async () => {
    const t = fakeTransport({
      push: (batch) => ({
        kind: 'ok',
        historyId: 'history-a',
        receipts: [{ id: batch[0]?.id ?? '', appliedSeq: 1 }],
      }),
      pull: () => ({
        kind: 'ok',
        historyId: 'history-a',
        cursor: 1,
        hasMore: false,
        changes: [{ id: id(1), op: 'put', table: 'workouts', row: workoutArgs }],
      }),
    })
    const { engine } = engineWith(t.transport)
    engine.mutate('startWorkout', workoutArgs)
    const b = engine.mutate('logSet', setArgs(2)).mutationId
    expect(await engine.sync()).toMatchObject({ outcome: 'synced', pushed: 1 })
    expect(engine.pending()).toEqual([expect.objectContaining({ id: b, state: 'queued' })])
    expect(engine.view().list('sets')).toEqual([setArgs(2)])
  })

  it('an ok pull that stops below an acked appliedSeq keeps the entry and its row visible', async () => {
    const t = fakeTransport({
      push: (batch) => ({
        kind: 'ok',
        historyId: 'history-a',
        receipts: batch.map((m) => ({ id: m.id, appliedSeq: 5 })),
      }),
      pull: () => ({ kind: 'ok', historyId: 'history-a', cursor: 4, hasMore: false, changes: [] }),
    })
    const { engine } = engineWith(t.transport)
    const m = engine.mutate('startWorkout', workoutArgs).mutationId
    expect(await engine.sync()).toMatchObject({ outcome: 'synced' })
    expect(engine.pending()).toEqual([
      expect.objectContaining({ id: m, state: 'acked', appliedSeq: 5 }),
    ])
    expect(engine.view().read('workouts', id(1))).toEqual(workoutArgs)
  })

  it('mutate during an in-flight sync is not pushed by it and stays queued', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const server = okServer()
    const t = fakeTransport({
      push: async (batch) => {
        await gate
        return server.transport.push(batch)
      },
      pull: (cursor, limit) => server.transport.pull(cursor, limit),
    })
    const { engine } = engineWith(t.transport)
    const a = engine.mutate('startWorkout', workoutArgs).mutationId
    const running = engine.sync()
    await vi.waitFor(() => expect(t.pushes).toHaveLength(1))
    const b = engine.mutate('logSet', setArgs(2)).mutationId
    release()
    await running
    expect(t.pushes).toEqual([[a]])
    expect(engine.pending()).toEqual([expect.objectContaining({ id: b, state: 'queued' })])
    expect(engine.view().read('workouts', id(1))).toEqual(workoutArgs)
    expect(engine.view().list('sets')).toEqual([setArgs(2)])
  })

  it('discard of a non-quarantined id throws RangeError and leaves the queue alone', () => {
    const { engine } = engineWith(fakeTransport({}).transport)
    const m = engine.mutate('startWorkout', workoutArgs).mutationId
    expect(() => engine.discard(m)).toThrow(RangeError)
    expect(() => engine.discard('missing')).toThrow(RangeError)
    expect(engine.pending()).toHaveLength(1)
  })

  it('sync while a sync is in flight returns the in-flight promise', async () => {
    let release: (r: PushResult) => void = () => {}
    const t = fakeTransport({
      push: () =>
        new Promise<PushResult>((resolve) => {
          release = resolve
        }),
    })
    const { engine } = engineWith(t.transport)
    engine.mutate('startWorkout', workoutArgs)
    const first = engine.sync()
    const second = engine.sync()
    expect(second).toBe(first)
    await vi.waitFor(() => expect(t.pushes).toHaveLength(1))
    release({ kind: 'unauthorized' })
    await first
    expect(t.pushes).toHaveLength(1)
    const third = engine.sync()
    expect(third).not.toBe(first)
    await vi.waitFor(() => expect(t.pushes).toHaveLength(2))
    release({ kind: 'unauthorized' })
    await third
    expect(t.pushes).toHaveLength(2)
  })

  it('acking without a completed pull keeps the cached view', async () => {
    const t = fakeTransport({
      push: (batch) => ({
        kind: 'ok',
        historyId: 'history-a',
        receipts: batch.map((m) => ({ id: m.id, appliedSeq: 5 })),
      }),
      pull: () => ({ kind: 'unavailable' }),
    })
    const { engine } = engineWith(t.transport)
    engine.mutate('startWorkout', workoutArgs)
    const before = engine.view()
    expect(await engine.sync()).toMatchObject({ outcome: 'offline', pushed: 1 })
    expect(engine.view()).toBe(before) // queued -> acked: still replayed, identical view
  })

  it('a sync builds the view once and an empty pull page does not force another build', async () => {
    const pages: PullResult[] = [
      { kind: 'ok', historyId: 'history-a', cursor: 3, hasMore: true, changes: [] },
      { kind: 'ok', historyId: 'history-a', cursor: 4, hasMore: false, changes: [] },
    ]
    const t = fakeTransport({
      push: (batch) => ({
        kind: 'ok',
        historyId: 'history-a',
        receipts: batch.map((m) => ({ id: m.id, appliedSeq: 9 })),
      }),
      pull: () => pages.shift() ?? { kind: 'unavailable' },
    })
    const real = knownHistoryStorage()
    let builds = 0
    const storage: ReplicaStorage = {
      ...real,
      list(table) {
        if (table === 'exercises') builds += 1 // buildView lists exercises first, once per build
        return real.list(table)
      },
    }
    const { engine } = engineWith(t.transport, storage)
    engine.mutate('startWorkout', workoutArgs)
    expect(builds).toBe(1)
    expect(await engine.sync()).toMatchObject({ outcome: 'synced', pulled: 0 })
    expect(builds).toBe(2) // the sweep's build only
    expect(engine.view().read('workouts', id(1))).toEqual(workoutArgs) // acked at 9 > cursor 4
    expect(builds).toBe(2) // the sweep's view became the cache
  })

  it('an empty page that moves the cursor past an acked entry rebuilds the view', async () => {
    const storage = knownHistoryStorage()
    storage.enqueue({
      id: 'acked',
      name: 'startWorkout',
      args: workoutArgs,
      state: 'acked',
      appliedSeq: 1,
      error: null,
    })
    // A (misbehaving) server reports seq 1 consumed but sends nothing: the row is no longer
    // replayed and not in the base, so the view must not keep showing a stale cache.
    const pages: PullResult[] = [
      { kind: 'ok', historyId: 'history-a', cursor: 1, hasMore: true, changes: [] },
    ]
    const t = fakeTransport({ pull: () => pages.shift() ?? { kind: 'unavailable' } })
    const { engine } = engineWith(t.transport, storage)
    expect(engine.view().read('workouts', id(1))).toEqual(workoutArgs)
    expect(await engine.sync()).toMatchObject({ outcome: 'offline' })
    expect(engine.view().read('workouts', id(1))).toBeUndefined()
  })

  it('an ack whose created row a restored server lost is re-pushed instead of dropped', async () => {
    const storage = knownHistoryStorage()
    storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutArgs })
    storage.setCursor(1)
    // Acked at seq 2, then the server was restored to seq 1 and another client wrote seqs 2-3.
    storage.enqueue({
      id: 'lost',
      name: 'logSet',
      args: setArgs(2),
      state: 'acked',
      appliedSeq: 2,
      error: null,
    })
    const other = (n: number): Change => ({
      id: id(n),
      op: 'put',
      table: 'sets',
      row: setArgs(n),
    })
    const t = fakeTransport({
      push: (batch) => ({
        kind: 'ok',
        historyId: 'history-a',
        receipts: batch.map((m) => ({ id: m.id, appliedSeq: 4 })),
      }),
      pull: (cursor) =>
        cursor === 1
          ? {
              kind: 'ok',
              historyId: 'history-a',
              cursor: 3,
              hasMore: false,
              changes: [other(5), other(6)],
            }
          : { kind: 'ok', historyId: 'history-a', cursor: 4, hasMore: false, changes: [other(2)] },
    })
    const { engine } = engineWith(t.transport, storage)
    const report = await engine.sync()
    expect(t.pushes).toEqual([['lost']])
    expect(t.pulls).toEqual([
      [1, 250],
      [3, 250],
    ])
    expect(report).toMatchObject({ outcome: 'synced', pushed: 1, pulled: 3 })
    expect(engine.pending()).toEqual([])
    expect(storage.get('sets', id(2))?.row).toEqual(setArgs(2))
  })

  // A restore that lost an acked create also lost every later write; re-pushing only the
  // create would resurrect a deleted row or revert a later edit.
  const restoredWithLaterAck = (later: {
    name: 'deleteSet' | 'updateSet'
    args: unknown
    served: Change
  }): {
    storage: ReturnType<typeof createMemoryReplicaStorage>
    t: ReturnType<typeof fakeTransport>
  } => {
    const storage = knownHistoryStorage()
    storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutArgs })
    storage.setCursor(1)
    storage.enqueue({
      id: 'log',
      name: 'logSet',
      args: setArgs(2),
      state: 'acked',
      appliedSeq: 2,
      error: null,
    })
    storage.enqueue({
      id: 'later',
      name: later.name,
      args: later.args,
      state: 'acked',
      appliedSeq: 3,
      error: null,
    })
    let repushed = false
    const t = fakeTransport({
      push: (batch) => {
        repushed = true
        return {
          kind: 'ok',
          historyId: 'history-a',
          receipts: batch.map((m, i) => ({ id: m.id, appliedSeq: 5 + i })),
        }
      },
      pull: (cursor) =>
        cursor === 1
          ? {
              kind: 'ok',
              historyId: 'history-a',
              cursor: 4,
              hasMore: false,
              changes: [
                { id: id(9), op: 'put', table: 'workouts', row: { ...workoutArgs, id: id(9) } },
              ],
            }
          : {
              kind: 'ok',
              historyId: 'history-a',
              cursor: 6,
              hasMore: false,
              changes: repushed ? [later.served] : [],
            },
    })
    return { storage, t }
  }

  it('a lost create re-pushes the later delete of the same row too', async () => {
    const { storage, t } = restoredWithLaterAck({
      name: 'deleteSet',
      args: { id: id(2) },
      served: { id: id(2), op: 'delete', table: 'sets', deletedAt: NOW },
    })
    const { engine } = engineWith(t.transport, storage)
    expect(await engine.sync()).toMatchObject({ outcome: 'synced' })
    expect(t.pushes).toEqual([['log', 'later']])
    expect(engine.pending()).toEqual([])
    expect(engine.view().read('sets', id(2))).toBeUndefined()
  })

  it('a lost create re-pushes the later update of the same row too', async () => {
    const edited = { ...setArgs(2), reps: 8 }
    const { storage, t } = restoredWithLaterAck({
      name: 'updateSet',
      args: { id: id(2), patch: { reps: 8 } },
      served: { id: id(2), op: 'put', table: 'sets', row: edited },
    })
    const { engine } = engineWith(t.transport, storage)
    expect(await engine.sync()).toMatchObject({ outcome: 'synced' })
    expect(t.pushes).toEqual([['log', 'later']])
    expect(engine.pending()).toEqual([])
    expect(engine.view().read('sets', id(2))).toEqual(edited)
  })

  it('an ack whose created row arrived only as a tombstone is dropped, not re-pushed', async () => {
    const storage = knownHistoryStorage()
    storage.enqueue({
      id: 'gone',
      name: 'logSet',
      args: setArgs(2),
      state: 'acked',
      appliedSeq: 2,
      error: null,
    })
    const t = fakeTransport({
      pull: () => ({
        kind: 'ok',
        historyId: 'history-a',
        cursor: 3,
        hasMore: false,
        changes: [{ id: id(2), op: 'delete', table: 'sets', deletedAt: NOW }],
      }),
    })
    const { engine } = engineWith(t.transport, storage)
    expect(await engine.sync()).toMatchObject({ outcome: 'synced' })
    expect(t.pushes).toEqual([])
    expect(engine.pending()).toEqual([])
  })

  it('a lost ack still missing after its re-push stays queued, never dropped', async () => {
    const storage = knownHistoryStorage()
    storage.enqueue({
      id: 'lost',
      name: 'startWorkout',
      args: workoutArgs,
      state: 'acked',
      appliedSeq: 1,
      error: null,
    })
    const t = fakeTransport({
      push: (batch) => ({
        kind: 'ok',
        historyId: 'history-a',
        receipts: batch.map((m) => ({ id: m.id, appliedSeq: 1 })),
      }),
      pull: () => ({ kind: 'ok', historyId: 'history-a', cursor: 2, hasMore: false, changes: [] }),
    })
    const { engine } = engineWith(t.transport, storage)
    expect(await engine.sync()).toMatchObject({ outcome: 'synced' })
    expect(t.pushes).toEqual([['lost']])
    expect(engine.pending()).toEqual([
      expect.objectContaining({ id: 'lost', state: 'queued', appliedSeq: null }),
    ])
    expect(engine.view().read('workouts', id(1))).toEqual(workoutArgs)
  })

  it('a brake trip followed by a failed pull still reports the blocked ids', async () => {
    const t = fakeTransport({
      push: () => ({ kind: 'rejected', status: 400, code: 'invalid_input' }),
      pull: () => ({ kind: 'unavailable' }),
    })
    const { engine } = engineWith(t.transport)
    const a = engine.mutate('startWorkout', workoutArgs).mutationId
    const b = engine.mutate('logSet', setArgs(2)).mutationId
    expect(await engine.sync()).toEqual({
      outcome: 'offline',
      pushed: 0,
      pulled: 0,
      quarantined: [],
      blocked: [a, b],
    })
  })

  it('a plain outage reports nothing blocked', async () => {
    const t = fakeTransport({ push: () => ({ kind: 'unavailable' }) })
    const { engine } = engineWith(t.transport)
    engine.mutate('startWorkout', workoutArgs)
    expect(await engine.sync()).toMatchObject({ outcome: 'offline', blocked: [] })
  })

  it('an engine with no bound account syncs nothing and reports unbound', async () => {
    const t = fakeTransport({})
    const engine = createSyncEngine({
      storage: knownHistoryStorage(),
      transport: t.transport,
      now: () => NOW_MS,
      random: () => new Uint8Array(10),
    })
    engine.mutate('startWorkout', workoutArgs) // logging never waits for a login
    expect(await engine.sync()).toEqual({
      outcome: 'unbound',
      pushed: 0,
      pulled: 0,
      quarantined: [],
      blocked: [],
    })
    expect(t.pushes).toEqual([])
    expect(t.pulls).toEqual([])
    expect(engine.pending()).toEqual([expect.objectContaining({ state: 'queued' })])
  })

  it('bindUser records the first account and accepts it again', () => {
    const storage = knownHistoryStorage()
    const { engine } = engineWith(fakeTransport({}).transport, storage)
    expect(storage.userId()).toBe(USER)
    expect(engine.bindUser(USER)).toBe('ok')
    expect(storage.userId()).toBe(USER)
  })

  it('a different account is refused: storage is unchanged and sync stays unbound', async () => {
    const server = okServer()
    const { engine, storage } = engineWith(server.transport)
    engine.mutate('startWorkout', workoutArgs)
    const before = engine.pending()
    expect(engine.bindUser('019adc00-0000-7000-8000-000000000202')).toBe('mismatch')
    expect(storage.userId()).toBe(USER)
    expect(engine.pending()).toEqual(before)
    expect(await engine.sync()).toMatchObject({ outcome: 'unbound', pushed: 0 })
    expect(server.pushes).toEqual([])
    expect(server.pulls).toEqual([])
    expect(engine.bindUser(USER)).toBe('ok')
    expect(await engine.sync()).toMatchObject({ outcome: 'synced', pushed: 1 })
  })

  it('a replica bound by an earlier engine must be re-bound before it syncs', async () => {
    const storage = knownHistoryStorage()
    storage.setUserId(USER)
    const t = fakeTransport({})
    const engine = createSyncEngine({
      storage,
      transport: t.transport,
      now: () => NOW_MS,
      random: () => new Uint8Array(10),
    })
    expect(await engine.sync()).toMatchObject({ outcome: 'unbound' })
    expect(t.pulls).toEqual([])
  })
})

describe('a server with no room for the account', () => {
  const page = (cursor: number): PullResult => ({
    kind: 'ok',
    historyId: 'history-a',
    cursor,
    hasMore: false,
    changes: [],
  })

  it('still pulls, keeps the queue as it was, and pushes no later chunk', async () => {
    const t = fakeTransport({ push: () => ({ kind: 'full' }), pull: () => page(0) })
    const { engine } = engineWith(t.transport, knownHistoryStorage())
    engine.mutate('startWorkout', workoutArgs)
    for (let n = 2; n < 150; n++) engine.mutate('logSet', setArgs(n))
    const before = engine.pending()
    expect(await engine.sync()).toMatchObject({
      outcome: 'full',
      storageFull: true,
      quarantined: [],
      blocked: [],
    })
    expect(t.pushes).toHaveLength(1)
    expect(t.pulls).toHaveLength(1)
    expect(engine.pending()).toEqual(before)
  })

  it('says so even when the pull after it fails', async () => {
    const t = fakeTransport({
      push: () => ({ kind: 'full' }),
      pull: () => ({ kind: 'unavailable' }),
    })
    const { engine } = engineWith(t.transport, knownHistoryStorage())
    engine.mutate('startWorkout', workoutArgs)
    expect(await engine.sync()).toMatchObject({ outcome: 'offline', storageFull: true })
  })

  it('a history reset in the same sync does not push again', async () => {
    let first = true
    const t = fakeTransport({
      push: () => ({ kind: 'full' }),
      pull: () => {
        if (!first) return { ...page(0), historyId: 'history-b' } as PullResult
        first = false
        return { kind: 'reset', historyId: 'history-b' }
      },
    })
    const { engine } = engineWith(t.transport, knownHistoryStorage())
    engine.mutate('startWorkout', workoutArgs)
    expect(await engine.sync()).toMatchObject({ outcome: 'full', storageFull: true })
    expect(t.pushes).toHaveLength(1)
    expect(engine.pending()).toHaveLength(1)
  })

  it('a pull-only sync with nothing queued is synced', async () => {
    const t = fakeTransport({ pull: () => page(0) })
    const { engine } = engineWith(t.transport, knownHistoryStorage())
    expect((await engine.sync({ push: false })).outcome).toBe('synced')
  })
})
