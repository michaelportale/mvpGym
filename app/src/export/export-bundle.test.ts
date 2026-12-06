import { createMemoryReplicaStorage, createSyncEngine, type SyncTransport } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { buildExportBundle, exportFromStorage } from './export-bundle.ts'

const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const offline: SyncTransport = {
  push: async () => ({ kind: 'unavailable' }),
  pull: async () => ({ kind: 'unavailable' }),
}
const NOW = '2026-12-05T12:00:00.000Z'
const META = { accountId: 'user-a', appVersion: '1.0.0 (7)', nowIso: NOW }

function engineWithData() {
  const storage = createMemoryReplicaStorage()
  storage.setUserId('user-a')
  let n = 100
  const engine = createSyncEngine({
    storage,
    transport: offline,
    now: () => Date.parse(NOW),
    random: () => Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, ++n),
  })
  engine.mutate('startWorkout', {
    id: id(1),
    routineId: null,
    startedAt: '2026-12-04T10:00:00.000+00:00',
    endedAt: '2026-12-04T11:00:00.000+00:00',
    name: 'Done',
    note: null,
  })
  engine.mutate('logSet', {
    id: id(2),
    workoutId: id(1),
    position: 0,
    exerciseId: 'Barbell_Full_Squat',
    kind: 'working',
    load: { value: 100, unit: 'kg' },
    reps: 5,
    rir: null,
    completedAt: '2026-12-04T10:30:00.000+00:00',
  })
  engine.mutate('startWorkout', {
    id: id(3),
    routineId: null,
    startedAt: '2026-12-05T10:00:00.000+00:00',
    endedAt: null,
    name: 'Open',
    note: null,
  })
  return { storage, engine }
}

describe('export bundle', () => {
  it('export bundle includes finished workouts and pending queue, no token', () => {
    const { engine } = engineWithData()
    const result = buildExportBundle({ view: engine.view(), pending: engine.pending(), ...META })
    if (result.kind !== 'bundle') throw new Error('empty')
    const bundle = JSON.parse(result.json)
    expect(bundle).toMatchObject({
      format: 'mvpgym-export',
      version: 1,
      appVersion: '1.0.0 (7)',
      exportedAt: NOW,
      accountId: 'user-a',
    })
    expect(bundle.workouts.map((w: { id: string }) => w.id)).toEqual([id(1)]) // open one left out
    expect(bundle.sets.map((s: { id: string }) => s.id)).toEqual([id(2)])
    expect(bundle.pending.map((m: { name: string }) => m.name)).toEqual([
      'startWorkout',
      'logSet',
      'startWorkout',
    ])
    expect(bundle.pending[0]).toEqual(
      expect.objectContaining({
        name: 'startWorkout',
        args: expect.objectContaining({ id: id(1) }),
      }),
    )
    expect(result.json).not.toMatch(/token|password|authorization/i)
    expect(result.filename).toBe('mvpgym-export-2026-12-05.json')
  })

  it('export of empty store says nothing to export', () => {
    const storage = createMemoryReplicaStorage()
    const result = exportFromStorage(storage, META)
    expect(result).toEqual({ kind: 'empty', message: 'Nothing to export yet.' })
  })

  it("boundary export reads storage without the crashed screen's state", () => {
    const { storage } = engineWithData()
    // Only the storage: no engine, no view, no React state from a screen.
    const result = exportFromStorage(storage, META)
    if (result.kind !== 'bundle') throw new Error('empty')
    expect(JSON.parse(result.json).pending).toHaveLength(3)
    expect(JSON.parse(result.json).workouts).toHaveLength(1)
  })
})
