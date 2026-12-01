import { uuidv7 } from './ids.ts'
import type { MemoryStore } from './memory-store.ts'
import { buildView, type PendingMutation, type ReplicaStorage, type RowReader } from './replica.ts'
import { createTrainingTx } from './store-rules.ts'
import {
  type Change,
  MAX_PULL_PAGE,
  MAX_PUSH_BATCH,
  type TrainingMutationName,
} from './sync-wire.ts'
import { type TrainingTx, trainingMutations } from './training-mutations.ts'

export type PushResult =
  | { kind: 'ok'; receipts: { id: string; appliedSeq: number }[] }
  | { kind: 'rejected'; status: number; code: string } // 400, 404, 409, 413, 422
  | { kind: 'unauthorized' } // 401
  | { kind: 'unavailable' } // network, 5xx and any other status

export type PullResult =
  | { kind: 'ok'; cursor: number; hasMore: boolean; changes: Change[] }
  | { kind: 'unauthorized' }
  | { kind: 'unavailable' }

export interface SyncTransport {
  push(batch: readonly { id: string; name: string; args: unknown }[]): Promise<PushResult>
  pull(cursor: number, limit: number): Promise<PullResult>
}

export interface SyncReport {
  outcome: 'synced' | 'offline' | 'unauthorized'
  pushed: number
  pulled: number
  quarantined: string[]
}

export interface SyncEngine {
  mutate(name: TrainingMutationName, args: unknown): { mutationId: string; result: { id: string } }
  view(): RowReader
  pending(): readonly PendingMutation[]
  /** Only quarantined mutations can be discarded; anything else throws RangeError. */
  discard(mutationId: string): void
  /** Concurrent calls share the in-flight sync. */
  sync(): Promise<SyncReport>
}

type Outcome = SyncReport['outcome']

export function createSyncEngine(deps: {
  storage: ReplicaStorage
  transport: SyncTransport
  now: () => number
  random: () => Uint8Array
}): SyncEngine {
  const { storage, transport } = deps
  const nowIso = () => new Date(deps.now()).toISOString()
  let inFlight: Promise<SyncReport> | null = null

  // The view is cached so a gym tap applies one mutation instead of replaying the queue.
  // Any storage write by sync or discard invalidates it; the next read rebuilds lazily.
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

  function quarantine(m: PendingMutation, error: string): void {
    storage.setPending({ ...m, state: 'quarantined', error })
    invalidate()
  }

  async function runSync(): Promise<SyncReport> {
    const report: SyncReport = { outcome: 'synced', pushed: 0, pulled: 0, quarantined: [] }

    // Push in enqueue order; each chunk resolves before the next is sent.
    async function push(batch: PendingMutation[]): Promise<Outcome | null> {
      const result = await transport.push(batch.map(({ id, name, args }) => ({ id, name, args })))
      switch (result.kind) {
        case 'ok': {
          const seqs = new Map(result.receipts.map((r) => [r.id, r.appliedSeq]))
          const acked = batch.flatMap((m) => {
            const appliedSeq = seqs.get(m.id)
            // No receipt: it stays queued and is pushed again (idempotently) next sync.
            return appliedSeq === undefined ? [] : [{ ...m, state: 'acked' as const, appliedSeq }]
          })
          storage.transaction(() => {
            for (const m of acked) storage.setPending(m)
          })
          invalidate()
          report.pushed += acked.length
          return null
        }
        case 'rejected': {
          const [only] = batch
          if (batch.length === 1 && only) {
            quarantine(only, result.code)
            report.quarantined.push(only.id)
            return null
          }
          const mid = Math.floor(batch.length / 2)
          return (await push(batch.slice(0, mid))) ?? (await push(batch.slice(mid)))
        }
        case 'unauthorized':
          return 'unauthorized'
        case 'unavailable':
          return 'offline'
      }
    }

    const queued = storage.pending().filter((m) => m.state === 'queued')
    for (let i = 0; i < queued.length; i += MAX_PUSH_BATCH) {
      const stop = await push(queued.slice(i, i + MAX_PUSH_BATCH))
      if (stop === 'unauthorized') return { ...report, outcome: stop }
      if (stop === 'offline') {
        report.outcome = stop
        break
      }
    }

    if (report.outcome === 'synced') {
      for (;;) {
        const cursor = storage.cursor()
        const page = await transport.pull(cursor, MAX_PULL_PAGE)
        if (page.kind === 'unauthorized') return { ...report, outcome: 'unauthorized' }
        if (page.kind === 'unavailable') {
          report.outcome = 'offline'
          break
        }
        storage.transaction(() => {
          for (const change of page.changes) storage.applyChange(change)
          storage.setCursor(page.cursor)
        })
        invalidate()
        report.pulled += page.changes.length
        if (!page.hasMore) break
        if (page.cursor <= cursor) {
          // A server that claims more but does not advance would loop forever.
          report.outcome = 'offline'
          break
        }
      }
      const cursor = storage.cursor()
      const done = storage
        .pending()
        .filter((m) => m.state === 'acked' && m.appliedSeq !== null && m.appliedSeq <= cursor)
      if (done.length > 0) {
        storage.drop(done.map((m) => m.id))
        invalidate()
      }
    }

    // Queued entries that no longer replay become discardable. Acked ones are already on the
    // server, so they are left to be dropped by the cursor.
    const { failed } = buildView(storage, nowIso())
    const byId = new Map(storage.pending().map((m) => [m.id, m]))
    storage.transaction(() => {
      for (const { id, code } of failed) {
        const m = byId.get(id)
        if (m?.state !== 'queued') continue
        quarantine(m, code)
        report.quarantined.push(id)
      }
    })
    return report
  }

  return {
    mutate(name, args) {
      const definition = trainingMutations.find((d) => d.name === name)
      if (!definition) throw new RangeError(`unknown mutation ${name}`)
      // Validate and apply onto the cached view first; a throw enqueues nothing. A failed apply
      // may have written partially, so the cache is dropped and rebuilt from storage on the next
      // read (identical rows, since storage never saw the mutation). Cloning the overlay as a
      // snapshot instead would copy the whole history on every tap.
      const view = cached()
      try {
        const result = (
          definition.run as (tx: TrainingTx, input: unknown, ctx: undefined) => { id: string }
        )(createTrainingTx(view.overlay, nowIso()), args, undefined)
        const mutationId = uuidv7(deps.now(), deps.random())
        storage.enqueue({
          id: mutationId,
          name,
          args: JSON.parse(JSON.stringify(args)),
          state: 'queued',
          appliedSeq: null,
          error: null,
        })
        return { mutationId, result }
      } catch (error) {
        invalidate()
        throw error
      }
    },
    view: () => cached().reader,
    pending: () => storage.pending(),
    discard(mutationId) {
      const m = storage.pending().find((p) => p.id === mutationId)
      if (m?.state !== 'quarantined')
        throw new RangeError(`mutation ${mutationId} is not quarantined`)
      storage.drop([mutationId])
      invalidate()
    },
    sync() {
      if (!inFlight) {
        inFlight = runSync().finally(() => {
          inFlight = null
        })
      }
      return inFlight
    },
  }
}
