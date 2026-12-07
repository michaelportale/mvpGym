import {
  createMemoryReplicaStorage,
  createSyncEngine,
  type ReplicaStorage,
  type SyncEngine,
  type SyncTransport,
} from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import { createSqliteReplica } from '../../storage/sqlite-replica.ts'
import { previewImport, runImport, uniteTargets } from './import-model.ts'

// Synthetic, Strong-shaped. No real data.
const STRONG = `Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE
2026-11-02 18:30:00,"Push Day",1h 5m,"Bench Press (Barbell)",1,60,10,0,0,"","",
2026-11-02 18:30:00,"Push Day",1h 5m,"Bench Press (Barbell)",2,80,5,0,0,"","",
2026-11-02 18:30:00,"Push Day",1h 5m,"Cable Wiggle",1,20,12,0,0,"","",
2026-11-02 18:30:00,"Push Day",1h 5m,"Running",1,0,0,5,1800,"","",
2026-11-04 07:00:00,"Legs",50m,"Barbell Full Squat",1,100,5,0,0,"","",
`

const offline: SyncTransport = {
  push: async () => ({ kind: 'unavailable' }),
  pull: async () => ({ kind: 'unavailable' }),
}

function engine(storage: ReplicaStorage = createMemoryReplicaStorage()): SyncEngine {
  let n = 0
  return createSyncEngine({
    storage,
    transport: offline,
    now: () => Date.parse('2026-12-05T12:00:00Z'),
    random: () => Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, (n >> 8) & 255, ++n & 255),
  })
}

let counter = 0
const opts = (e: SyncEngine) => ({
  app: 'strong',
  unit: 'kg' as const,
  view: e.view(),
  nowMs: Date.parse('2026-12-05T12:00:00Z'),
  random: () => Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, (counter >> 8) & 255, ++counter & 255),
  offsetOn: () => 60,
})

describe('fitness notes import', () => {
  it('preview writes nothing until import', () => {
    const e = engine()
    const draft = previewImport(STRONG, opts(e))
    expect(draft.preview).toMatchObject({ new: 2, duplicate: 0, conflict: 0 })
    expect(draft.canImport).toBe(true)
    expect(e.pending()).toEqual([])
    expect(e.view().list('workouts')).toEqual([])
    expect(draft.warnings).toEqual(['1 row was skipped: distance and time cannot be imported yet.'])
    expect(draft.exercises.find((x) => x.source === 'Cable Wiggle')).toEqual({
      source: 'Cable Wiggle',
      action: 'Create as your own exercise',
      remapped: false,
    })
    expect(draft.exercises.find((x) => x.source === 'Barbell Full Squat')?.action).toMatch(
      /^Matches /,
    )
  })

  it('import twice shows New 0 and disables import', () => {
    const e = engine()
    const first = previewImport(STRONG, opts(e))
    expect(runImport(e, first)).toEqual({ kind: 'imported', workouts: 2 })
    const workouts = e.view().list('workouts')
    expect(workouts).toHaveLength(2)
    expect(workouts.every((w) => w.routineId === null)).toBe(true) // never advances the loop

    const again = previewImport(STRONG, opts(e))
    expect(again.preview).toMatchObject({ new: 0, duplicate: 2 })
    expect(again.canImport).toBe(false)
    expect(again.summary).toBe('New 0 · Already here 2 · Conflicts 0')
    expect(runImport(e, again)).toEqual({ kind: 'nothing' })
    expect(e.view().list('workouts')).toHaveLength(2)
  })

  it('a file with no usable rows says so in words', () => {
    const e = engine()
    const draft = previewImport('just,some\nwords,here\n', opts(e))
    expect(draft.canImport).toBe(false)
    expect(draft.warnings).toEqual([
      'This file has no exercise and date columns, so it does not look like a workout export.',
    ])
  })

  it('a remapped name imports onto the chosen exercise and creates no custom exercise', () => {
    const e = engine()
    const draft = previewImport(STRONG, {
      ...opts(e),
      mapping: { 'Cable Wiggle': { exerciseId: 'Barbell_Full_Squat' } },
    })
    expect(draft.exercises.find((x) => x.source === 'Cable Wiggle')).toMatchObject({
      action: 'Matches Barbell Full Squat',
      remapped: true,
    })
    expect(
      draft.mutations.some((m) => m.name === 'createExercise' && m.args.name === 'Cable Wiggle'),
    ).toBe(false)
    runImport(e, draft)
    const sets = e.view().list('sets')
    expect(
      e
        .view()
        .list('exercises')
        .some((x) => x.name === 'Cable Wiggle'),
    ).toBe(false)
    expect(sets.filter((s) => s.exerciseId === 'Barbell_Full_Squat')).toHaveLength(2)
  })

  it('unmatched names propose a custom exercise and the mapping can unite aliases', () => {
    const csv = `${STRONG}2026-11-06 18:30:00,"Push Day",1h,"Cable wiggles",1,22,10,0,0,"","",
`
    const e = engine()
    const plain = previewImport(csv, opts(e))
    const created = plain.mutations.filter((m) => m.name === 'createExercise')
    expect(created.map((m) => m.args.name)).toEqual([
      'Bench Press (Barbell)',
      'Cable Wiggle',
      'Cable wiggles',
    ])
    const united = previewImport(csv, {
      ...opts(e),
      mapping: { 'Cable wiggles': { sameAs: 'Cable Wiggle' } },
    })
    expect(united.exercises.find((x) => x.source === 'Cable wiggles')).toMatchObject({
      action: 'Same as Cable Wiggle',
      remapped: true,
    })
    expect(
      united.mutations.filter((m) => m.name === 'createExercise').map((m) => m.args.name),
    ).toEqual(['Bench Press (Barbell)', 'Cable Wiggle'])
    runImport(e, united)
    const wiggle = e
      .view()
      .list('exercises')
      .find((x) => x.name === 'Cable Wiggle')
    expect(
      e
        .view()
        .list('sets')
        .filter((s) => s.exerciseId === wiggle?.id),
    ).toHaveLength(2)
  })

  it('remap targets offer every other source name to unite with', () => {
    const e = engine()
    const draft = previewImport(STRONG, opts(e))
    expect(uniteTargets(draft, 'Cable Wiggle')).toEqual([
      'Bench Press (Barbell)',
      'Barbell Full Squat',
    ])
  })
})

describe('an import interrupted by a storage failure', () => {
  /** Storage whose `failAt`-th enqueue throws, as a full disk would. */
  function failingEngine(
    failAt: number,
    storage: ReplicaStorage = createMemoryReplicaStorage(),
  ): SyncEngine {
    let enqueues = 0
    const failing: ReplicaStorage = {
      ...storage,
      enqueue(entry) {
        enqueues++
        if (enqueues === failAt) throw new Error('disk full')
        storage.enqueue(entry)
      },
    }
    return engine(failing)
  }

  // STRONG plans 2 custom exercises, then Push Day (start + 3 sets), then Legs (start + 1 set).
  it('a failure inside a workout leaves nothing of it, and re-import finds it new', () => {
    const e = failingEngine(5) // the second set of Push Day
    const draft = previewImport(STRONG, opts(e))
    const run = runImport(e, draft)
    expect(run).toMatchObject({ kind: 'failed', workouts: 0 })
    expect(e.view().list('workouts')).toEqual([])
    expect(e.view().list('sets')).toEqual([])
    expect(e.pending().every((m) => m.name === 'createExercise')).toBe(true)

    const again = previewImport(STRONG, opts(e))
    expect(again.preview).toMatchObject({ new: 2, duplicate: 0, conflict: 0 })
    expect(runImport(e, again)).toEqual({ kind: 'imported', workouts: 2 })
    expect(e.view().list('sets')).toHaveLength(4)
    // The custom exercises from the first try are reused, not created twice.
    expect(
      e
        .view()
        .list('exercises')
        .filter((x) => x.name === 'Cable Wiggle'),
    ).toHaveLength(1)
  })

  it('workouts before the failure stay whole; the rest import on the next try', () => {
    const e = failingEngine(8) // the only set of Legs
    const run = runImport(e, previewImport(STRONG, opts(e)))
    expect(run).toMatchObject({ kind: 'failed', workouts: 1 })
    if (run.kind !== 'failed') throw new Error(run.kind)
    expect(run.message).toMatch(/Imported 1 of 2 workouts/)
    expect(
      e
        .view()
        .list('workouts')
        .map((w) => w.name),
    ).toEqual(['Push Day'])
    expect(e.view().list('sets')).toHaveLength(3)

    const again = previewImport(STRONG, opts(e))
    expect(again.preview).toMatchObject({ new: 1, duplicate: 1, conflict: 0 })
    expect(runImport(e, again)).toEqual({ kind: 'imported', workouts: 1 })
    expect(e.view().list('workouts')).toHaveLength(2)
  })

  it('the app SQLite replica rolls a failed workout back too, across a relaunch', () => {
    const db = nodeSqlDb(':memory:')
    const e = failingEngine(5, createSqliteReplica(db))
    expect(runImport(e, previewImport(STRONG, opts(e)))).toMatchObject({ kind: 'failed' })
    expect(e.view().list('workouts')).toEqual([])
    const relaunched = engine(createSqliteReplica(db))
    expect(relaunched.view().list('workouts')).toEqual([])
    expect(relaunched.view().list('sets')).toEqual([])
    const again = previewImport(STRONG, opts(relaunched))
    expect(again.preview).toMatchObject({ new: 2, conflict: 0 })
  })
})
