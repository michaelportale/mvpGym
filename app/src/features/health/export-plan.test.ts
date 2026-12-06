import { describe, expect, it } from 'vitest'
import { history, newId, onDb, SQUAT } from '../train/train-fixtures.ts'
import { exportPlan, weightExportItems, workoutExportItems } from './export-plan.ts'
import type { HealthLink } from './health-store.ts'

const SINCE = '2026-12-05'
const NOW = Date.parse('2026-12-05T18:00:00Z')

function finished(day = SINCE) {
  const { engine } = onDb()
  const id = history(engine, null, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], day)
  return { engine, id }
}

const link = (over: Partial<HealthLink> & { key: string; hash: string }): HealthLink => ({
  kind: 'w',
  syncId: `mvpgym-w-${over.key}`,
  version: 1000,
  state: 'exported',
  error: null,
  updatedAtMs: 0,
  ...over,
})

describe('workout export plan', () => {
  it('export plan: no link saves with version now', () => {
    const { engine, id } = finished()
    const items = workoutExportItems(engine.view(), SINCE)
    expect(items).toEqual([
      {
        key: id,
        valid: true,
        hash: expect.any(String),
        payload: {
          start: '2026-12-05T18:00:00+01:00',
          end: '2026-12-05T19:00:00+01:00',
          volumeKg: 500,
          partial: false,
        },
      },
    ])
    expect(exportPlan('w', items, [], NOW)).toEqual([
      { kind: 'save', key: id, syncId: `mvpgym-w-${id}`, version: NOW, item: items[0] },
    ])
  })

  it('export plan: pending link with the same hash retries at its stored version', () => {
    const { engine, id } = finished()
    const items = workoutExportItems(engine.view(), SINCE)
    const hash = items[0]?.hash ?? ''
    const plan = exportPlan(
      'w',
      items,
      [link({ key: id, hash, state: 'pending', version: 77 })],
      NOW,
    )
    expect(plan).toMatchObject([{ kind: 'save', version: 77 }])
  })

  it('export plan: changed hash gets a version above the stored one even when now is behind', () => {
    const { engine, id } = finished()
    const items = workoutExportItems(engine.view(), SINCE)
    const plan = exportPlan('w', items, [link({ key: id, hash: 'old', version: NOW + 5000 })], NOW)
    expect(plan).toMatchObject([{ kind: 'save', version: NOW + 5001 }])
    const later = exportPlan('w', items, [link({ key: id, hash: 'old', version: 5 })], NOW)
    expect(later).toMatchObject([{ kind: 'save', version: NOW }])
  })

  it('export plan: exported with the same hash does nothing', () => {
    const { engine, id } = finished()
    const items = workoutExportItems(engine.view(), SINCE)
    expect(exportPlan('w', items, [link({ key: id, hash: items[0]?.hash ?? '' })], NOW)).toEqual([])
  })

  it('export plan: a link whose workout is gone is removed', () => {
    const { engine, id } = finished()
    const hash = workoutExportItems(engine.view(), SINCE)[0]?.hash ?? ''
    engine.mutate('deleteWorkout', { id })
    expect(
      exportPlan('w', workoutExportItems(engine.view(), SINCE), [link({ key: id, hash })], NOW),
    ).toEqual([{ kind: 'remove', key: id, syncId: `mvpgym-w-${id}`, next: 'drop' }])
    expect(exportPlan('w', [], [link({ key: 'gone', hash: 'h', state: 'skipped' })], NOW)).toEqual([
      { kind: 'drop', key: 'gone' },
    ])
  })

  it('export plan: an inverted workout is skipped once and not listed again', () => {
    const { engine, id } = finished()
    engine.mutate('updateWorkout', { id, patch: { endedAt: '2026-12-05T18:00:00+01:00' } })
    const items = workoutExportItems(engine.view(), SINCE)
    expect(items[0]?.valid).toBe(false)
    const plan = exportPlan('w', items, [], NOW)
    expect(plan).toEqual([
      { kind: 'skip', key: id, syncId: `mvpgym-w-${id}`, hash: items[0]?.hash },
    ])
    const skipped = link({ key: id, hash: items[0]?.hash ?? '', state: 'skipped', version: 0 })
    expect(exportPlan('w', items, [skipped], NOW)).toEqual([])
    // Invalid after it was exported: its Health copy is removed, then it is skipped.
    expect(exportPlan('w', items, [link({ key: id, hash: 'before' })], NOW)).toEqual([
      { kind: 'remove', key: id, syncId: `mvpgym-w-${id}`, next: 'skip', hash: items[0]?.hash },
    ])
  })

  it('export plan: a skipped workout whose times were fixed is saved', () => {
    const { engine, id } = finished()
    const items = workoutExportItems(engine.view(), SINCE)
    const skipped = link({ key: id, hash: 'inverted', state: 'skipped', version: 0 })
    expect(exportPlan('w', items, [skipped], NOW)).toMatchObject([
      { kind: 'save', key: id, version: NOW },
    ])
  })

  it('export plan: a workout ending before since is never exported', () => {
    const { engine } = finished('2026-12-04')
    expect(workoutExportItems(engine.view(), SINCE)).toEqual([])
  })

  it('export plan: a note change Health does not carry writes nothing', () => {
    const { engine, id } = finished()
    const hash = workoutExportItems(engine.view(), SINCE)[0]?.hash ?? ''
    engine.mutate('updateWorkout', { id, patch: { note: 'Felt strong' } })
    const items = workoutExportItems(engine.view(), SINCE)
    expect(exportPlan('w', items, [link({ key: id, hash })], NOW)).toEqual([])
  })

  it('export plan: an agent edit pulled into the replica produces a replace', () => {
    const { engine, id } = finished()
    const hash = workoutExportItems(engine.view(), SINCE)[0]?.hash ?? ''
    // An agent moved the end time; the pull applies it to the replica like any change.
    engine.mutate('updateWorkout', { id, patch: { endedAt: '2026-12-05T19:30:00+01:00' } })
    const items = workoutExportItems(engine.view(), SINCE)
    expect(exportPlan('w', items, [link({ key: id, hash, version: 1000 })], NOW)).toMatchObject([
      {
        kind: 'save',
        key: id,
        version: NOW,
        item: { payload: { end: '2026-12-05T19:30:00+01:00' } },
      },
    ])
  })
})

describe('weight export items', () => {
  it('only manual weigh-ins on or after since are exported, keyed by day', () => {
    const { engine } = onDb()
    const weigh = (day: string, source: 'manual' | 'health') =>
      engine.mutate('setWeighIn', {
        id: newId(),
        day,
        load: { value: 80, unit: 'kg' },
        measuredAt: `${day}T07:00:00+01:00`,
        source,
        healthSampleId: source === 'health' ? `s-${day}` : null,
      })
    weigh('2026-12-04', 'manual')
    weigh('2026-12-05', 'manual')
    weigh('2026-12-06', 'health')
    const items = weightExportItems(engine.view(), SINCE)
    expect(items.map((i) => i.key)).toEqual(['2026-12-05'])
    expect(items[0]?.payload).toEqual({
      at: '2026-12-05T07:00:00+01:00',
      load: { value: 80, unit: 'kg' },
    })
    expect(exportPlan('bw', items, [], NOW)).toMatchObject([
      { kind: 'save', syncId: 'mvpgym-bw-2026-12-05', version: NOW },
    ])
  })
})
