import { ZodError } from 'zod'
import { createMemoryStore, type MemoryStore } from '../memory-store.ts'
import { createTrainingTx, type RowState, rejectionOf } from '../store-rules.ts'
import type { PullResult, PushResult, SyncTransport } from '../sync-engine.ts'
import { type Change, isArchiveTable } from '../sync-wire.ts'
import { type TrainingRow, type TrainingTable, trainingMutations } from '../training-mutations.ts'

/** Probabilities in [0, 1]. `unavailable`: the server does nothing. `dropResponse`: it does the work, the reply is lost. */
export interface Faults {
  dropResponse: number
  unavailable: number
}

type Mutation = { id: string; name: string; args: unknown }
type Receipt = { name: string; argsJson: string; appliedSeq: number }
type Rejected = Extract<PushResult, { kind: 'rejected' }>

/** Opaque server state captured by `FakeServer.snapshot`. */
export interface ServerSnapshot {
  readonly brand: 'ServerSnapshot'
}

export interface FakeServer {
  transportFor(clientSeed: number, faults: Faults): SyncTransport
  liveRows(table: TrainingTable): TrainingRow[]
  /** Ids of every row in the table, live or soft-deleted. */
  rowIds(table: TrainingTable): string[]
  /** The whole server state now: rows, seq change log and receipts. */
  snapshot(): ServerSnapshot
  /** Roll back to `snapshot` like a restore from backup: later rows, seqs and receipts are gone. */
  restore(snapshot: ServerSnapshot): void
  /** Includes soft-deleted rows. */
  rowState(table: TrainingTable, id: string): RowState | undefined
  receipt(mutationId: string): { name: string; args: unknown; appliedSeq: number } | undefined
  /** Push one mutation against a throwaway copy; the code the server would reject it with, or null. */
  dryRun(mutation: Mutation): string | null
  /** `dryRun` frozen at the server state of this moment; later pushes do not affect it. */
  checkpoint(): (mutation: Mutation) => string | null
  /** The code of the last single-entry rejection of this mutation id that reached the client. */
  rejection(mutationId: string): string | undefined
}

/** Seeded PRNG (mulberry32): deterministic floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const rejected = (status: number, code: string): Rejected => ({ kind: 'rejected', status, code })

/**
 * In-memory mirror of server/src/sync.ts for one account: atomic push batches with receipts
 * keyed by mutation id, and a seq change log pulled as the current row or tombstone per touched
 * (table, id). The memory store's change log is the seq log (seq = index + 1).
 */
export function createFakeServer(
  account: { settings?: TrainingRow; plan?: TrainingRow } = {},
): FakeServer {
  let store: MemoryStore = createMemoryStore(account)
  // Like the real server's account trigger: the per-account rows enter the change feed.
  if (account.settings) store.recordChange('settings', account.settings.id, 'put')
  if (account.plan) store.recordChange('plan', account.plan.id, 'put')
  let receipts = new Map<string, Receipt>()
  const rejections = new Map<string, string>()
  let generation = 1
  let pushes = 0
  // A deterministic server clock, one tick per push request (soft-delete timestamps only).
  const nowIso = () => new Date(Date.UTC(2026, 11, 1) + pushes * 1000).toISOString()

  // A commit replaces `store` and `receipts` with the drafts and never mutates them in place, so
  // holding the current pair is a snapshot.
  type State = { store: MemoryStore; receipts: Map<string, Receipt> }

  function apply(batch: readonly Mutation[], base: State, commit: boolean): PushResult {
    pushes += 1
    const draft = base.store.clone()
    const draftReceipts = new Map(base.receipts)
    const tx = createTrainingTx(draft, nowIso())
    const out: { id: string; appliedSeq: number }[] = []
    for (const { id, name, args } of batch) {
      const definition = trainingMutations.find((m) => m.name === name)
      if (!definition) return rejected(400, 'unknown_mutation')
      const previous = draftReceipts.get(id)
      if (previous && previous.name !== name) return rejected(409, 'mutation_conflict')
      let argsJson: string
      try {
        argsJson = JSON.stringify(definition.args.parse(args))
      } catch (error) {
        if (error instanceof ZodError) return rejected(400, 'invalid_input')
        throw error
      }
      if (previous) {
        // Parsed args serialise in schema key order, so string equality is value equality.
        if (previous.argsJson !== argsJson) return rejected(409, 'mutation_conflict')
        out.push({ id, appliedSeq: previous.appliedSeq })
        continue
      }
      try {
        ;(definition.run as (t: typeof tx, input: unknown, ctx: undefined) => unknown)(
          tx,
          args,
          undefined,
        )
      } catch (error) {
        const rejection = rejectionOf(error)
        if (rejection) return rejected(rejection.status, rejection.code)
        throw error
      }
      const appliedSeq = draft.changes().length
      draftReceipts.set(id, { name, argsJson, appliedSeq })
      out.push({ id, appliedSeq })
    }
    if (commit) {
      store = draft
      receipts = draftReceipts
    }
    return { kind: 'ok', historyId: String(generation), receipts: out }
  }

  function dryRunAt(state: State, mutation: Mutation): string | null {
    const saved = pushes
    const result = apply([copy(mutation)], state, false)
    pushes = saved
    return result.kind === 'rejected' ? result.code : null
  }

  function currentChange(table: TrainingTable, id: string): Change {
    const state = store.get(table, id)
    if (!state) throw new Error('Change refers to a missing row')
    if (state.deletedAt === null) return { table, id, op: 'put', row: copy(state.row) }
    if (isArchiveTable(table))
      return {
        table,
        id,
        op: 'delete',
        deletedAt: state.deletedAt,
        archivedRow: copy(state.row),
      } as Change
    return { table, id, op: 'delete', deletedAt: state.deletedAt } as Change
  }

  function pull(cursor: number, limit: number): PullResult {
    const log = store.changes()
    const high = log.length
    if (cursor > high) return { kind: 'reset', historyId: String(generation) } // the real server's 400 invalid_cursor
    const page = log.slice(cursor, cursor + limit)
    const touched = new Map<string, Change>()
    for (const { table, id } of page) {
      const key = `${table}:${id}`
      if (!touched.has(key)) touched.set(key, currentChange(table, id))
    }
    const next = cursor + page.length
    return {
      kind: 'ok',
      historyId: String(generation),
      cursor: next,
      hasMore: next < high,
      changes: [...touched.values()],
    }
  }

  return {
    transportFor(clientSeed, faults) {
      const random = mulberry32(clientSeed)
      async function faulty<T>(work: () => T): Promise<T | { kind: 'unavailable' }> {
        if (random() < faults.unavailable) return { kind: 'unavailable' }
        const result = work()
        return random() < faults.dropResponse ? { kind: 'unavailable' } : result
      }
      return {
        async push(batch) {
          if (random() < faults.unavailable) return { kind: 'unavailable' }
          const result = apply(copy(batch), { store, receipts }, true)
          if (random() < faults.dropResponse) return { kind: 'unavailable' }
          const [only] = batch
          if (result.kind === 'rejected' && batch.length === 1 && only)
            rejections.set(only.id, result.code)
          return result
        },
        pull: (cursor, limit) => faulty(() => pull(cursor, limit)),
      }
    },
    liveRows: (table) => copy(store.list(table)),
    // Every row is created through a logged put, so the change log names every row ever made.
    rowIds: (table) => [
      ...new Set(
        store
          .changes()
          .filter((change) => change.table === table)
          .map((change) => change.id),
      ),
    ],
    snapshot: () => ({ store, receipts }) as unknown as ServerSnapshot,
    restore(snapshot) {
      generation += 1
      ;({ store, receipts } = snapshot as unknown as State)
    },
    rowState(table, id) {
      const state = store.get(table, id)
      return state && copy(state)
    },
    receipt(mutationId) {
      const found = receipts.get(mutationId)
      return (
        found && {
          name: found.name,
          args: JSON.parse(found.argsJson),
          appliedSeq: found.appliedSeq,
        }
      )
    },
    dryRun: (mutation) => dryRunAt({ store, receipts }, mutation),
    checkpoint() {
      const frozen = { store, receipts }
      return (mutation) => dryRunAt(frozen, mutation)
    },
    rejection: (mutationId) => rejections.get(mutationId),
  }
}
