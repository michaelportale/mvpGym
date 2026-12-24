import { uuidv7 } from './ids.ts'
import type { MemoryStore } from './memory-store.ts'
import {
  applyUndoable,
  buildView,
  type PendingMutation,
  type ReplicaStorage,
  type RowReader,
} from './replica.ts'
import { createTrainingTx } from './store-rules.ts'
import {
  type Change,
  MAX_PULL_PAGE,
  MAX_PUSH_BATCH,
  type TrainingMutationName,
} from './sync-wire.ts'
import { type TrainingTable, type TrainingTx, trainingMutations } from './training-mutations.ts'

export type PushResult =
  | { kind: 'ok'; historyId: string; receipts: { id: string; appliedSeq: number }[] }
  | { kind: 'rejected'; status: number; code: string } // 400, 404, 409, 413, 422
  | { kind: 'full' } // 507 storage_full: the account has no room, and nothing was written
  | { kind: 'unauthorized' } // 401
  | { kind: 'unavailable' } // network, other 5xx and any other status

export type PullResult =
  | { kind: 'ok'; historyId: string; cursor: number; hasMore: boolean; changes: Change[] }
  /** The local cursor belongs to a different server history (server reset or restore). */
  | { kind: 'reset'; historyId: string }
  | { kind: 'unauthorized' }
  | { kind: 'unavailable' }

export interface SyncTransport {
  /** Capture the current login at bind time if the transport uses mutable credentials. */
  bindSession?(): SyncTransport
  push(batch: readonly { id: string; name: string; args: unknown }[]): Promise<PushResult>
  pull(cursor: number, limit: number): Promise<PullResult>
}

export interface SyncReport {
  /**
   * 'full': everything was pulled, but queued writes stay on this device because the server has
   * no room for them. 'unbound': the binding was missing or changed during sync.
   */
  outcome: 'synced' | 'full' | 'offline' | 'unauthorized' | 'unbound'
  /** Set when the server refused a push for lack of room, whatever became of the pull after it. */
  storageFull?: true
  pushed: number
  pulled: number
  quarantined: string[]
  /**
   * Mutation ids a safety-brake trip left unpushed and the sweep did not quarantine (they will be
   * pushed again next sync); empty when the brake did not trip. Non-empty implies not 'synced'.
   */
  blocked: string[]
}

export interface SyncEngine {
  mutate(
    name: TrainingMutationName,
    args: unknown,
  ): { mutationId: string; result: { id: string | null } }
  view(): RowReader
  /**
   * Runs `fn` (its mutates) in one storage transaction: if it throws, every mutate in it is
   * rolled back from the queue and the view, and the error is rethrown. Synchronous only.
   */
  transaction<T>(fn: () => T): T
  pending(): readonly PendingMutation[]
  /** Only quarantined mutations can be discarded; anything else throws RangeError. */
  discard(mutationId: string): void
  /** Move a quarantined mutation back to queued; anything else throws RangeError. */
  retry(mutationId: string): void
  /**
   * Bind this engine to the logged-in account. The first bind records it in storage; later ones
   * must match it. On 'mismatch' storage is left alone and sync refuses (outcome 'unbound') until
   * a matching bind. Supply the user ID from the transport's current authenticated login.
   * Each bind invalidates in-flight syncs; bind again after replacing a credential.
   */
  bindUser(userId: string): 'ok' | 'mismatch'
  /**
   * Concurrent calls on the same binding share the in-flight sync. `push: false` only pulls: for
   * an account known to be full, where pushing again would only be refused again.
   */
  sync(options?: { push?: boolean }): Promise<SyncReport>
}

type Outcome = SyncReport['outcome']

/** Mutations that create the row `args.id` in this table. */
const CREATES: Partial<Record<TrainingMutationName, TrainingTable>> = {
  createExercise: 'exercises',
  createRoutine: 'routines',
  addRoutineItem: 'routine_items',
  startWorkout: 'workouts',
  logSet: 'sets',
}

/**
 * True when `m` created a row that the base lacks even though a completed pull reached its
 * appliedSeq. A server that applied it would have sent that row (live or tombstoned), so the
 * same-history feed is inconsistent. An actual history change is handled before this check.
 */
function createdRowMissing(storage: ReplicaStorage, m: PendingMutation): boolean {
  const table = CREATES[m.name]
  const rowId = (m.args as { id?: unknown } | null)?.id
  return table !== undefined && typeof rowId === 'string' && storage.get(table, rowId) === undefined
}

export function createSyncEngine(deps: {
  storage: ReplicaStorage
  transport: SyncTransport
  now: () => number
  random: () => Uint8Array
}): SyncEngine {
  const { storage, transport } = deps
  const nowIso = () => new Date(deps.now()).toISOString()
  let inFlight: Promise<SyncReport> | null = null
  /** The account of the current session, once bindUser confirmed it owns this replica. */
  let bound: { owner: string; transport: SyncTransport } | null = null

  // The view is cached so a gym tap applies one mutation instead of replaying the queue.
  // A storage write that can change the view (base rows, or which entries replay) invalidates
  // it; the next read rebuilds lazily. Writes that leave the view identical keep it.
  let cache: { overlay: MemoryStore; reader: RowReader } | null = null
  const invalidate = () => {
    cache = null
  }
  function cached(): { overlay: MemoryStore; reader: RowReader } {
    if (cache) return cache
    const { overlay, view } = buildView(storage, nowIso())
    cache = { overlay, reader: view }
    return cache
  }

  // Called inside the transaction that accepts a page or receipts. A restore makes the
  // backup authoritative. Only unacknowledged local work still needs a server decision.
  function adoptHistory(id: string): void {
    const previous = storage.historyId()
    if (previous === id) return
    const acked = storage.pending().filter((m) => m.state === 'acked')
    // Binding the first history leaves a fresh replica's queued-only view intact.
    if (previous !== null || storage.cursor() !== 0 || acked.length > 0) {
      storage.resetBase()
      storage.drop(acked.map((m) => m.id))
      invalidate()
    }
    storage.setHistoryId(id)
  }

  function quarantine(m: PendingMutation, error: string): void {
    storage.setPending({ ...m, state: 'quarantined', error })
    invalidate()
  }

  async function runSync(mayPush: boolean): Promise<SyncReport> {
    const report: SyncReport = {
      outcome: 'synced',
      pushed: 0,
      pulled: 0,
      quarantined: [],
      blocked: [],
    }
    const session = bound
    const active = () => session !== null && bound === session && storage.userId() === session.owner
    if (!session || !active()) return { ...report, outcome: 'unbound' }
    const sessionTransport = session.transport

    /**
     * Push in enqueue order; each request resolves before the next is sent. Rejections bisect
     * down to single entries, which are collected in `poison` rather than quarantined here.
     */
    async function push(
      batch: PendingMutation[],
      poison: { m: PendingMutation; code: string }[],
    ): Promise<Outcome | null> {
      if (!active()) return 'unbound'
      const result = await sessionTransport.push(
        batch.map(({ id, name, args }) => ({ id, name, args })),
      )
      if (!active()) return 'unbound'
      switch (result.kind) {
        case 'ok': {
          const seqs = new Map(result.receipts.map((r) => [r.id, r.appliedSeq]))
          const acked = batch.flatMap((m) => {
            const appliedSeq = seqs.get(m.id)
            // No receipt: it stays queued and is pushed again (idempotently) next sync.
            return appliedSeq === undefined ? [] : [{ ...m, state: 'acked' as const, appliedSeq }]
          })
          // queued -> acked keeps the view identical while the entry still replays.
          const cursor = storage.cursor()
          storage.transaction(() => {
            adoptHistory(result.historyId)
            for (const m of acked) storage.setPending(m)
          })
          if (acked.some((m) => m.appliedSeq <= cursor)) invalidate()
          report.pushed += acked.length
          return null
        }
        case 'rejected': {
          const [only] = batch
          if (batch.length === 1 && only) {
            poison.push({ m: only, code: result.code })
            return null
          }
          const mid = Math.floor(batch.length / 2)
          return (await push(batch.slice(0, mid), poison)) ?? (await push(batch.slice(mid), poison))
        }
        case 'full':
          return 'full'
        case 'unauthorized':
          return 'unauthorized'
        case 'unavailable':
          return 'offline'
      }
    }

    /** Ids left unpushed by a safety-brake trip in this sync, or null if it did not trip. */
    const brake: { unpushed: string[] | null } = { unpushed: null }

    async function pushQueued(): Promise<Outcome | null> {
      brake.unpushed = null
      const queued = storage.pending().filter((m) => m.state === 'queued')
      for (let i = 0; i < queued.length; i += MAX_PUSH_BATCH) {
        const chunk = queued.slice(i, i + MAX_PUSH_BATCH)
        const poison: { m: PendingMutation; code: string }[] = []
        const stop = await push(chunk, poison)
        if (!active()) return 'unbound'
        // Safety brake: a server rejecting every entry of a multi-entry chunk is far more likely
        // broken (or misrouted) than every mutation being bad, so the server's word alone
        // quarantines nothing. Stop pushing but still pull: the post-pull replay sweep then
        // quarantines only entries that really fail against the pulled server state.
        if (chunk.length > 1 && poison.length === chunk.length) {
          brake.unpushed = queued.slice(i).map((m) => m.id)
          return null
        }
        for (const { m, code } of poison) {
          quarantine(m, code)
          report.quarantined.push(m.id)
        }
        if (stop) return stop
      }
      return null
    }

    /** Pull to the end. Returns the cursor reached when the server said there is no more. */
    async function pullAll(): Promise<
      number | 'offline' | 'unauthorized' | 'unbound' | 'reset' | 'historyChanged'
    > {
      for (;;) {
        const cursor = storage.cursor()
        if (!active()) return 'unbound'
        const page = await sessionTransport.pull(cursor, MAX_PULL_PAGE)
        if (!active()) return 'unbound'
        if (page.kind === 'unauthorized') return 'unauthorized'
        if (page.kind === 'unavailable') return 'offline'
        if (page.historyId !== storage.historyId() && (cursor !== 0 || page.kind === 'reset')) {
          // This page was requested using the previous history's cursor.
          storage.transaction(() => adoptHistory(page.historyId))
          return 'historyChanged'
        }
        if (page.kind === 'reset') return 'reset'
        // Never rewind; a page that claims more without advancing would loop forever.
        if (page.cursor < cursor || (page.hasMore && page.cursor === cursor)) return 'offline'
        storage.transaction(() => {
          adoptHistory(page.historyId)
          for (const change of page.changes) storage.applyChange(change)
          storage.setCursor(page.cursor)
        })
        // An empty page leaves the base alone; the view changes only if the cursor move stops
        // an acked entry from replaying.
        const stopsReplay = (m: PendingMutation) =>
          m.state === 'acked' &&
          m.appliedSeq !== null &&
          m.appliedSeq > cursor &&
          m.appliedSeq <= page.cursor
        if (page.changes.length > 0 || storage.pending().some(stopsReplay)) invalidate()
        report.pulled += page.changes.length
        if (!page.hasMore) return page.cursor
      }
    }

    const finish = (outcome: Outcome = report.outcome): SyncReport => {
      const blocked = (brake.unpushed ?? []).filter((id) => !report.quarantined.includes(id))
      return { ...report, outcome, blocked }
    }

    let resets = 0
    let requeued = false
    for (;;) {
      // Once refused for lack of room, nothing more is pushed in this sync, but it still pulls.
      const pushStop = mayPush && !report.storageFull ? await pushQueued() : null
      if (!active() || pushStop === 'unbound') return finish('unbound')
      if (pushStop === 'unauthorized') return finish(pushStop)
      if (pushStop === 'full') report.storageFull = true
      if (pushStop === 'offline') {
        report.outcome = 'offline'
        break
      }
      const pulled = await pullAll()
      if (!active() || pulled === 'unbound') return finish('unbound')
      if (pulled === 'unauthorized') return finish(pulled)
      if (pulled === 'reset' || pulled === 'historyChanged') {
        if (resets > 0) {
          report.outcome = 'offline'
          break
        }
        resets += 1
        if (pulled === 'historyChanged') continue
        // A bad cursor within the same history can retry outstanding receipts idempotently.
        storage.transaction(() => {
          storage.resetBase()
          for (const m of storage.pending())
            if (m.state === 'acked') storage.setPending({ ...m, state: 'queued', appliedSeq: null })
        })
        invalidate()
        continue
      }
      if (pulled === 'offline') {
        report.outcome = 'offline'
        break
      }
      // Drop acks only against a cursor that this sync's pull actually reached.
      const done = storage
        .pending()
        .filter((m) => m.state === 'acked' && m.appliedSeq !== null && m.appliedSeq <= pulled)
      // An ack whose created row never arrived was lost by the server: re-queue it instead of
      // dropping it. Retry later dependent writes too, since replaying a create alone could
      // undo a delete or edit. Existing receipts make same-history retries idempotent.
      const lostFrom = Math.min(
        ...done.filter((m) => createdRowMissing(storage, m)).map((m) => m.appliedSeq as number),
      )
      const lost = done.filter((m) => (m.appliedSeq as number) >= lostFrom)
      storage.transaction(() => {
        storage.drop(done.filter((m) => !lost.includes(m)).map((m) => m.id))
        for (const m of lost) storage.setPending({ ...m, state: 'queued', appliedSeq: null })
      })
      // Dropped entries no longer replayed (appliedSeq <= cursor), so only a re-queue changes
      // the view.
      if (lost.length > 0) {
        invalidate()
        if (!requeued) {
          requeued = true
          continue // push them again and pull them back in this sync
        }
      }
      break
    }

    // Only a completed pull makes the base trustworthy (after a reset it may even be empty), so
    // a local replay failure only means something when this sync's pull finished.
    if (report.outcome !== 'synced') return finish()

    // Queued entries that no longer replay become discardable. Acked ones are already on the
    // server, so they are left to be dropped by the cursor.
    const built = buildView(storage, nowIso())
    const byId = new Map(storage.pending().map((m) => [m.id, m]))
    storage.transaction(() => {
      for (const { id, code } of built.failed) {
        const m = byId.get(id)
        if (m?.state !== 'queued') continue
        quarantine(m, code)
        report.quarantined.push(id)
      }
    })
    // Failed replays left no writes in the overlay, so quarantining them does not change it: the
    // sweep's view becomes the cache instead of being rebuilt on the next read.
    cache = { overlay: built.overlay, reader: built.view }
    // Writes held back for lack of room are not synced, however complete the pull.
    const held = storage.pending().some((m) => m.state === 'queued')
    if (report.storageFull || (!mayPush && held)) return finish('full')
    // After a brake trip, entries the sweep did not quarantine are still unpushed: say so.
    const done = finish()
    return done.blocked.length > 0 ? { ...done, outcome: 'offline' } : done
  }

  return {
    mutate(name, args) {
      const definition = trainingMutations.find((d) => d.name === name)
      if (!definition) throw new RangeError(`unknown mutation ${name}`)
      // Validate and apply onto the cached view first; a throw enqueues nothing and the undo
      // journal removes any partial writes, so the cached view is left as it was.
      const view = cached()
      const result = applyUndoable(view.overlay, (backend) =>
        (definition.run as (tx: TrainingTx, input: unknown, ctx: undefined) => { id: string })(
          createTrainingTx(backend, nowIso()),
          args,
          undefined,
        ),
      )
      const mutationId = uuidv7(deps.now(), deps.random())
      try {
        storage.enqueue({
          id: mutationId,
          name,
          args: JSON.parse(JSON.stringify(args)),
          state: 'queued',
          appliedSeq: null,
          error: null,
        })
      } catch (error) {
        invalidate() // the overlay holds a mutation storage never saw
        throw error
      }
      return { mutationId, result }
    },
    view: () => cached().reader,
    transaction(fn) {
      try {
        return storage.transaction(fn)
      } catch (error) {
        invalidate() // the overlay may hold mutates the rollback removed from storage
        throw error
      }
    },
    pending: () => storage.pending(),
    discard(mutationId) {
      const m = storage.pending().find((p) => p.id === mutationId)
      if (m?.state !== 'quarantined')
        throw new RangeError(`mutation ${mutationId} is not quarantined`)
      storage.drop([mutationId])
      invalidate()
    },
    retry(mutationId) {
      const m = storage.pending().find((p) => p.id === mutationId)
      if (m?.state !== 'quarantined')
        throw new RangeError(`mutation ${mutationId} is not quarantined`)
      storage.setPending({ ...m, state: 'queued', error: null })
      invalidate()
    },
    bindUser(userId) {
      inFlight = null
      const owner = storage.userId()
      if (owner !== null && owner !== userId) {
        bound = null
        return 'mismatch'
      }
      if (owner === null) storage.setUserId(userId)
      bound = { owner: userId, transport: transport.bindSession?.() ?? transport }
      return 'ok'
    },
    sync(options) {
      if (!inFlight) {
        const run = runSync(options?.push ?? true).finally(() => {
          if (inFlight === run) inFlight = null
        })
        inFlight = run
      }
      return inFlight
    },
  }
}
