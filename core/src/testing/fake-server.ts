import { ZodError } from 'zod'
import { createMemoryStore, type MemoryStore } from '../memory-store.ts'
import { createTrainingTx, type RowState, TrainingStoreError } from '../store-rules.ts'
import type { PullResult, PushResult, SyncTransport } from '../sync-engine.ts'
import type { Change } from '../sync-wire.ts'
import { type TrainingRow, type TrainingTable, trainingMutations } from '../training-mutations.ts'

/** Probabilities in [0, 1]. `unavailable`: the server does nothing. `dropResponse`: it does the work, the reply is lost. */
export interface Faults {
  dropResponse: number
  unavailable: number
}

type Mutation = { id: string; name: string; args: unknown }
type Receipt = { name: string; argsJson: string; appliedSeq: number }
type Rejected = Extract<PushResult, { kind: 'rejected' }>

export interface FakeServer {
  transportFor(clientSeed: number, faults: Faults): SyncTransport
  liveRows(table: TrainingTable): TrainingRow[]
  /** Includes soft-deleted rows. */
  rowState(table: TrainingTable, id: string): RowState | undefined
  receipt(mutationId: string): { name: string; args: unknown; appliedSeq: number } | undefined
  /** Push one mutation against a throwaway copy; the code the server would reject it with, or null. */
  dryRun(mutation: Mutation): string | null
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
export function createFakeServer(): FakeServer {
  let store: MemoryStore = createMemoryStore()
  let receipts = new Map<string, Receipt>()
  let pushes = 0
  // A deterministic server clock, one tick per push request (soft-delete timestamps only).
  const nowIso = () => new Date(Date.UTC(2026, 11, 1) + pushes * 1000).toISOString()

  function apply(batch: readonly Mutation[], commit: boolean): PushResult {
    pushes += 1
    const draft = store.clone()
    const draftReceipts = new Map(receipts)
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
        if (error instanceof TrainingStoreError)
          return error.code === 'id_taken'
            ? rejected(409, 'id_taken')
            : rejected(404, 'row_not_found')
        if (error instanceof ZodError) return rejected(400, 'invalid_input')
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
    return { kind: 'ok', receipts: out }
  }

  function currentChange(table: TrainingTable, id: string): Change {
    const state = store.get(table, id)
    if (!state) throw new Error('Change refers to a missing row')
    if (state.deletedAt === null) return { table, id, op: 'put', row: copy(state.row) }
    if (table === 'exercises' || table === 'routines')
      return { table, id, op: 'delete', deletedAt: state.deletedAt, archivedRow: copy(state.row) }
    return { table, id, op: 'delete', deletedAt: state.deletedAt }
  }

  function pull(cursor: number, limit: number): PullResult {
    const log = store.changes()
    const high = log.length
    if (cursor > high) return { kind: 'reset' } // the real server's 400 invalid_cursor
    const page = log.slice(cursor, cursor + limit)
    const touched = new Map<string, Change>()
    for (const { table, id } of page) {
      const key = `${table}:${id}`
      if (!touched.has(key)) touched.set(key, currentChange(table, id))
    }
    const next = cursor + page.length
    return { kind: 'ok', cursor: next, hasMore: next < high, changes: [...touched.values()] }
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
        push: (batch) => faulty(() => apply(copy(batch), true)),
        pull: (cursor, limit) => faulty(() => pull(cursor, limit)),
      }
    },
    liveRows: (table) => copy(store.list(table)),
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
    dryRun(mutation) {
      const saved = pushes
      const result = apply([copy(mutation)], false)
      pushes = saved
      return result.kind === 'rejected' ? result.code : null
    },
  }
}
