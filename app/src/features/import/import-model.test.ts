import {
  createMemoryReplicaStorage,
  createSyncEngine,
  type SyncEngine,
  type SyncTransport,
} from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { previewImport, runImport } from './import-model.ts'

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

function engine(): SyncEngine {
  let n = 0
  return createSyncEngine({
    storage: createMemoryReplicaStorage(),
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
})
