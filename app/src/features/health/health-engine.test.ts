import { InvalidMutationError, type SyncEngine, type Unit } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { type BodyMassSample, createFakeHealth, FAKE_BUNDLE } from '../../native/health.ts'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import { createSqliteReplica } from '../../storage/sqlite-replica.ts'
import { history, newId, onDb, relaunch, SQUAT } from '../train/train-fixtures.ts'
import { createHealthEngine } from './health-engine.ts'
import { createHealthStore } from './health-store.ts'

const TODAY = '2026-12-05'

function deferred() {
  let release = () => {}
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

/** Lets queued promise callbacks run. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function setup(unit: Unit = 'kg') {
  const session = onDb()
  const box: { engine: SyncEngine } = { engine: session.engine }
  const store = createHealthStore(nodeSqlDb(':memory:'))
  const port = createFakeHealth()
  const clock = { now: Date.parse('2026-12-05T18:00:00Z'), offset: 60 }
  /** Whether the replica is known complete (the last sync finished cleanly, none running). */
  const base = { trusted: true }
  const health = createHealthEngine({
    port,
    store,
    sync: {
      view: () => box.engine.view(),
      mutate: (name, args) => box.engine.mutate(name, args),
    },
    nowMs: () => clock.now,
    offsetMinutes: () => clock.offset,
    unit: () => unit,
    newId,
    replicaComplete: () => base.trusted,
  })
  const workout = (day = TODAY) =>
    history(box.engine, null, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], day)
  const weigh = (day: string, value: number, source: 'manual' | 'health' = 'manual') =>
    box.engine.mutate('setWeighIn', {
      id: newId(),
      day,
      load: { value, unit: 'kg' },
      measuredAt: `${day}T07:00:00+01:00`,
      source,
      healthSampleId: source === 'health' ? `h-${day}` : null,
    })
  const entry = (day: string) =>
    box.engine
      .view()
      .list('weigh_ins')
      .find((r) => r.day === day)
  return { session, box, store, port, clock, base, health, workout, weigh, entry }
}

const sample = (
  id: string,
  startedAt: string | null,
  kg: number | null,
  over: Partial<BodyMassSample> = {},
): BodyMassSample => ({
  id,
  startedAt,
  kg,
  sourceBundle: 'com.example.scale',
  syncId: null,
  ...over,
})

const saves = (calls: string[]) => calls.filter((c) => c.startsWith('save'))

describe('health engine', () => {
  it('engine: off runs no adapter call and lists nothing', async () => {
    const { health, port, workout } = setup()
    workout()
    await health.run()
    const status = await health.status()
    expect(port.calls).toEqual([])
    expect(status).toEqual({
      on: false,
      access: { workouts: 'unknown', bodyMass: 'unknown' },
      workouts: 0,
      weighIns: 0,
      waiting: 0,
      skipped: 0,
      cardio: false,
      error: null,
    })
  })

  it('engine: enable then run saves each finished workout once; a second run saves nothing', async () => {
    const { health, port, workout } = setup()
    const a = workout()
    const b = workout()
    await health.enable()
    expect(saves(port.calls).sort()).toEqual(
      [
        `saveWorkout mvpgym-w-${a}@${Date.parse('2026-12-05T18:00:00Z')}`,
        `saveWorkout mvpgym-w-${b}@${Date.parse('2026-12-05T18:00:00Z')}`,
      ].sort(),
    )
    port.calls.length = 0
    await health.run()
    expect(saves(port.calls)).toEqual([])
    expect((await health.status()).workouts).toBe(2)
  })

  it('engine: the pending link is stored before the adapter is called', async () => {
    const { health, port, store, workout } = setup()
    const id = workout()
    const gate = deferred()
    port.gate = gate.promise
    const enabled = health.enable()
    await settle()
    expect(saves(port.calls)).toHaveLength(1)
    expect(store.links('w')).toMatchObject([{ key: id, state: 'pending' }])
    gate.release()
    await enabled
    expect(store.links('w')).toMatchObject([{ key: id, state: 'exported', error: null }])
  })

  it('engine: a failed save keeps its version for the retry and shows the error', async () => {
    const { health, port, store, clock, workout } = setup()
    workout()
    port.failing.add('saveWorkout')
    await health.enable()
    const [failed] = store.links('w')
    expect(failed).toMatchObject({ state: 'pending', error: 'Health save failed' })
    expect(await health.status()).toMatchObject({ waiting: 1, error: 'Health save failed' })
    port.failing.delete('saveWorkout')
    clock.now += 60_000
    await health.run()
    expect(store.links('w')).toMatchObject([
      { state: 'exported', version: failed?.version, error: null },
    ])
  })

  it('engine: concurrent runs coalesce into exactly one follow-up pass', async () => {
    const { health, port, workout } = setup()
    await health.enable()
    const passes = () => port.calls.filter((c) => c === 'readBodyMass').length
    expect(passes()).toBe(1)
    workout()
    const gate = deferred()
    port.gate = gate.promise
    const runs = [health.run(), health.run(), health.run()]
    await settle()
    port.gate = null
    gate.release()
    await Promise.all(runs)
    expect(passes()).toBe(3)
  })

  it('engine: disable during a slow save makes no further adapter call', async () => {
    const { health, port, workout } = setup()
    workout()
    workout()
    const gate = deferred()
    port.gate = gate.promise
    const enabled = health.enable()
    await settle()
    expect(saves(port.calls)).toHaveLength(1)
    const before = port.calls.length
    await health.disable({ remove: false })
    gate.release()
    await enabled
    expect(port.calls).toHaveLength(before)
    expect((await health.status()).on).toBe(false)
  })

  it('engine: disable with remove deletes every own object and clears links; app data untouched', async () => {
    const { health, port, store, workout, weigh, box } = setup()
    workout()
    weigh(TODAY, 80)
    await health.enable()
    expect(port.objects.size).toBe(2)
    await health.disable({ remove: true })
    expect(port.calls.at(-1)).toBe('deleteAllOwn')
    expect(port.objects.size).toBe(0)
    expect(store.links()).toEqual([])
    expect(box.engine.view().list('workouts')).toHaveLength(1)
    expect(box.engine.view().list('weigh_ins')).toHaveLength(1)
  })

  it('engine: remove-all waits for a save in flight so nothing it wrote is left behind', async () => {
    const { health, port, store, workout } = setup()
    workout()
    const gate = deferred()
    port.gate = gate.promise
    const enabled = health.enable()
    await settle()
    expect(saves(port.calls)).toHaveLength(1)
    const removed = health.disable({ remove: true })
    await settle()
    gate.release()
    await Promise.all([enabled, removed])
    expect(port.calls.at(-1)).toBe('deleteAllOwn')
    expect(port.objects.size).toBe(0)
    expect(store.links()).toEqual([])
  })

  it('engine: disable without remove keeps links; enabling again saves nothing', async () => {
    const { health, port, store, workout } = setup()
    workout()
    await health.enable()
    await health.disable({ remove: false })
    expect(store.links('w')).toHaveLength(1)
    port.calls.length = 0
    await health.enable()
    expect(saves(port.calls)).toEqual([])
  })

  it('engine: a failed remove stays visible; enabling again re-saves each once and clears it', async () => {
    const { health, port, workout } = setup()
    workout()
    workout()
    await health.enable()
    port.failing.add('deleteAllOwn')
    await health.disable({ remove: true })
    expect(await health.status()).toMatchObject({ on: false, error: 'Health delete failed' })
    port.failing.delete('deleteAllOwn')
    port.calls.length = 0
    await health.enable()
    expect(saves(port.calls)).toHaveLength(2)
    expect(port.objects.size).toBe(2)
    expect(await health.status()).toMatchObject({ on: true, error: null, workouts: 2 })
  })

  it('engine: enable then disable without awaiting ends off with no saves', async () => {
    const { health, port, workout } = setup()
    workout()
    const enabled = health.enable()
    const disabled = health.disable({ remove: false })
    await Promise.all([enabled, disabled])
    expect(saves(port.calls)).toEqual([])
    expect((await health.status()).on).toBe(false)
  })

  it('engine: listeners hear each pass end, enable and disable, until they unsubscribe', async () => {
    const { health, port, workout } = setup()
    let heard = 0
    const stop = health.subscribe(() => {
      heard += 1
    })
    await health.enable()
    const afterEnable = heard
    expect(afterEnable).toBeGreaterThan(0)
    // A pass that fails still ends; the card must see its error.
    port.failing.add('saveWorkout')
    workout()
    await health.run()
    expect(heard).toBe(afterEnable + 1)
    expect((await health.status()).error).not.toBeNull()
    await health.disable({ remove: false })
    expect(heard).toBeGreaterThan(afterEnable + 1)
    const before = heard
    stop()
    await health.run()
    expect(heard).toBe(before)
  })

  it('engine: the status read never throws; a failing adapter reads as unknown', async () => {
    const { health, port } = setup()
    await health.enable()
    port.access = new Error('locked')
    expect((await health.status()).access).toEqual({ workouts: 'unknown', bodyMass: 'unknown' })
    port.access = { workouts: 'on', bodyMass: 'off' }
    expect((await health.status()).access).toEqual({ workouts: 'on', bodyMass: 'off' })
  })

  it('engine: a request-access failure leaves Health off with the error in status', async () => {
    const { health, port, workout } = setup()
    workout()
    port.failing.add('requestAccess')
    await health.enable()
    expect(saves(port.calls)).toEqual([])
    expect(await health.status()).toMatchObject({ on: false, error: 'Health is not available' })
  })

  it('engine: pass order is workouts, manual weigh-ins, then import', async () => {
    const { health, port, workout, weigh } = setup()
    weigh(TODAY, 80)
    workout()
    await health.enable()
    expect(port.calls.filter((c) => c !== 'requestAccess').map((c) => c.split(' ')[0])).toEqual([
      'saveWorkout',
      'saveBodyMass',
      'readBodyMass',
    ])
  })

  it('engine: a workout export failure does not stop the import', async () => {
    const { health, port, workout, entry } = setup()
    workout()
    port.failing.add('saveWorkout')
    port.addSample(sample('s1', '2026-12-05T08:00:00+01:00', 80))
    await health.enable()
    expect(entry(TODAY)).toMatchObject({ source: 'health', healthSampleId: 's1' })
  })
})

describe('health weight export', () => {
  it('weight export: only manual entries are written; an imported day is never written', async () => {
    const { health, port, weigh } = setup()
    weigh(TODAY, 80, 'health')
    weigh('2026-12-06', 81)
    port.addSample(sample('s1', '2026-12-05T08:00:00+01:00', 79))
    await health.enable()
    await health.run()
    expect(saves(port.calls).map((c) => c.split('@')[0])).toEqual([
      'saveBodyMass mvpgym-bw-2026-12-06',
    ])
  })

  it('weight export: removing a manual weigh-in deletes its Health copy by sync id', async () => {
    const { health, port, box, weigh } = setup()
    weigh(TODAY, 80)
    await health.enable()
    expect(port.objects.has(`mvpgym-bw-${TODAY}`)).toBe(true)
    box.engine.mutate('removeWeighIn', { day: TODAY })
    await health.run()
    expect(port.calls).toContain(`deleteBySyncId mvpgym-bw-${TODAY}`)
    expect(port.objects.size).toBe(0)
  })

  it('weight export: a day removed on the server is removed from Health', async () => {
    const { health, port, box, session, weigh, entry } = setup()
    weigh(TODAY, 80)
    await health.enable()
    // Another device removed the day; the pull brings a tombstone into the replica.
    const id = String(entry(TODAY)?.id)
    const replica = createSqliteReplica(session.db)
    replica.applyChange({ id, op: 'put', table: 'weigh_ins', row: { ...entry(TODAY), id } })
    replica.drop(replica.pending().map((m) => m.id))
    replica.applyChange({ id, op: 'delete', table: 'weigh_ins', deletedAt: '2026-12-05T19:00:00Z' })
    box.engine = relaunch(session).engine
    expect(entry(TODAY)).toBeUndefined()
    await health.run()
    expect(port.calls).toContain(`deleteBySyncId mvpgym-bw-${TODAY}`)
  })
})

describe('health export after a replica reset', () => {
  it('reset: an emptied replica removes nothing from Health until a sync completes', async () => {
    const { health, port, store, box, session, base, workout, weigh } = setup()
    workout()
    weigh(TODAY, 80)
    await health.enable()
    expect(port.objects.size).toBe(2)
    // A history reset wipes the base; it refills page by page and the phone goes offline.
    const replica = createSqliteReplica(session.db)
    replica.drop(replica.pending().map((m) => m.id))
    replica.resetBase()
    box.engine = relaunch(session).engine
    expect(box.engine.view().list('workouts')).toEqual([])
    base.trusted = false
    port.calls.length = 0
    await health.run()
    expect(port.calls.filter((c) => c.startsWith('delete'))).toEqual([])
    expect(port.objects.size).toBe(2)
    expect(store.links().map((l) => l.state)).toEqual(['exported', 'exported'])
  })

  it('reset: once the replica is complete, a row that is really gone is removed', async () => {
    const { health, port, box, base, weigh } = setup()
    weigh(TODAY, 80)
    await health.enable()
    base.trusted = false
    box.engine.mutate('removeWeighIn', { day: TODAY })
    await health.run()
    expect(port.calls).not.toContain(`deleteBySyncId mvpgym-bw-${TODAY}`)
    base.trusted = true
    await health.run()
    expect(port.calls).toContain(`deleteBySyncId mvpgym-bw-${TODAY}`)
    expect(port.objects.size).toBe(0)
  })
})

describe('health import', () => {
  it('import: own bundle samples and mvpgym-bw sync ids are ignored', async () => {
    const { health, port, entry } = setup()
    port.addSample(sample('own', '2026-12-05T08:00:00+01:00', 80, { sourceBundle: FAKE_BUNDLE }))
    port.addSample(
      sample('echo', '2026-12-05T09:00:00+01:00', 81, { syncId: 'mvpgym-bw-2026-12-05' }),
    )
    await health.enable()
    expect(entry(TODAY)).toBeUndefined()
  })

  it('import: samples outside (0, 1000 lb] or without quantity, start or id are skipped', async () => {
    const { health, port, store, entry } = setup()
    port.addSample(sample('zero', '2026-12-05T08:00:00+01:00', 0))
    port.addSample(sample('heavy', '2026-12-05T08:00:00+01:00', 454))
    port.addSample(sample('nan', '2026-12-05T08:00:00+01:00', Number.NaN))
    port.addSample(sample('noqty', '2026-12-05T08:00:00+01:00', null))
    port.addSample(sample('nostart', null, 80))
    port.addSample(sample('', '2026-12-05T08:00:00+01:00', 80))
    await health.enable()
    expect(entry(TODAY)).toBeUndefined()
    expect(store.readings()).toEqual([])
    port.addSample(sample('max', '2026-12-05T08:00:00+01:00', 453.59237))
    await health.run()
    expect(entry(TODAY)).toMatchObject({ healthSampleId: 'max' })
  })

  it('import: the latest reading of a local day wins, rounded to 0.1, ties to the larger id', async () => {
    const { health, port, entry } = setup('lb')
    port.addSample(sample('a', '2026-12-05T07:00:00+01:00', 80))
    port.addSample(sample('c', '2026-12-05T09:00:00+01:00', 81.23))
    port.addSample(sample('b', '2026-12-05T09:00:00+01:00', 81.5))
    await health.enable()
    expect(entry(TODAY)).toMatchObject({
      source: 'health',
      healthSampleId: 'c',
      load: { value: 179.1, unit: 'lb' },
      measuredAt: '2026-12-05T09:00:00+01:00',
    })
  })

  it('import: a manual entry is never replaced', async () => {
    const { health, port, box, weigh, entry } = setup()
    weigh(TODAY, 82)
    port.addSample(sample('s1', '2026-12-05T08:00:00+01:00', 80))
    await health.enable()
    expect(entry(TODAY)).toMatchObject({ source: 'manual', load: { value: 82 } })
    // Removing the manual entry lets the day's Health reading back in on the next pass.
    box.engine.mutate('removeWeighIn', { day: TODAY })
    await health.run()
    expect(entry(TODAY)).toMatchObject({ source: 'health', healthSampleId: 's1' })
  })

  it("import: a deleted reading falls back to the day's next cached reading", async () => {
    const { health, port, entry } = setup()
    port.addSample(sample('s1', '2026-12-05T07:00:00+01:00', 80))
    port.addSample(sample('s2', '2026-12-05T09:00:00+01:00', 81))
    await health.enable()
    expect(entry(TODAY)).toMatchObject({ healthSampleId: 's2' })
    port.deleteSample('s2')
    await health.run()
    expect(entry(TODAY)).toMatchObject({ healthSampleId: 's1', load: { value: 80 } })
  })

  it('import: deleting the last reading removes an imported day only', async () => {
    const { health, port, weigh, entry } = setup()
    port.addSample(sample('s1', '2026-12-05T07:00:00+01:00', 80))
    port.addSample(sample('s2', '2026-12-04T07:00:00+01:00', 80))
    weigh('2026-12-04', 82)
    await health.enable()
    port.deleteSample('s1')
    port.deleteSample('s2')
    await health.run()
    expect(entry(TODAY)).toBeUndefined()
    expect(entry('2026-12-04')).toMatchObject({ source: 'manual' })
  })

  it('import: a reading deleted elsewhere is not re-imported but a newer one is', async () => {
    const { health, port, box, entry } = setup()
    port.addSample(sample('s1', '2026-12-05T07:00:00+01:00', 80))
    await health.enable()
    // Another device (or an agent) removed the imported day.
    box.engine.mutate('removeWeighIn', { day: TODAY })
    await health.run()
    expect(entry(TODAY)).toBeUndefined()
    port.addSample(sample('s2', '2026-12-05T09:00:00+01:00', 81))
    await health.run()
    expect(entry(TODAY)).toMatchObject({ healthSampleId: 's2' })
  })

  it('import: readings before since are never requested', async () => {
    const { health, port, store } = setup()
    port.addSample(sample('old', '2026-12-01T07:00:00+01:00', 80))
    await health.enable()
    expect(port.reads).toEqual([{ anchor: null, sinceDay: TODAY }])
    expect(store.readings()).toEqual([])
    expect(store.state().sinceDay).toBe(TODAY)
  })

  it('import: the anchor is saved only after the mutations are queued', async () => {
    const { health, port, store, box, entry } = setup()
    port.addSample(sample('s1', '2026-12-05T07:00:00+01:00', 80))
    const real = box.engine
    box.engine = {
      ...real,
      mutate: () => {
        throw new Error('disk full')
      },
    }
    await health.enable()
    expect(store.state().anchor).toBeNull()
    box.engine = real
    await health.run()
    expect(entry(TODAY)).toMatchObject({ healthSampleId: 's1' })
    expect(store.state().anchor).toBe('anchor-1')
  })

  it('import: a future-dated reading is skipped and the anchor still moves past it', async () => {
    const { health, port, store, entry } = setup()
    // A scale with a bad clock: two days ahead of the phone.
    port.addSample(sample('bad', '2026-12-07T07:00:00+01:00', 79))
    port.addSample(sample('s1', '2026-12-05T07:00:00+01:00', 80))
    await health.enable()
    expect(entry(TODAY)).toMatchObject({ healthSampleId: 's1' })
    expect(entry('2026-12-07')).toBeUndefined()
    expect(store.state()).toMatchObject({ anchor: 'anchor-2', lastError: null })
    expect(store.readings().map((r) => r.sampleId)).toEqual(['s1'])
    port.addSample(sample('s2', '2026-12-05T08:00:00+01:00', 81))
    await health.run()
    expect(entry(TODAY)).toMatchObject({ healthSampleId: 's2' })
    expect(store.state().anchor).toBe('anchor-3')
  })

  it('import: a reading the store refuses is skipped, not retried, and the anchor moves', async () => {
    const { health, port, store, box, entry } = setup()
    port.addSample(sample('s1', '2026-12-05T07:00:00+01:00', 80))
    const real = box.engine
    let attempts = 0
    box.engine = {
      ...real,
      view: () => real.view(),
      mutate: (name, args) => {
        if (name === 'setWeighIn') {
          attempts += 1
          throw new InvalidMutationError('Day is in the future')
        }
        return real.mutate(name, args)
      },
    }
    await health.enable()
    expect(entry(TODAY)).toBeUndefined()
    expect(store.state().anchor).toBe('anchor-1')
    expect(attempts).toBe(1)
    port.addSample(sample('s2', '2026-12-04T07:00:00+01:00', 79))
    await health.run()
    expect(attempts).toBe(1)
    expect(store.state().anchor).toBe('anchor-2')
  })

  it('import: a malformed anchor is read past once and replaced', async () => {
    const { health, port, store, entry } = setup()
    await health.enable()
    port.addSample(sample('s1', '2026-12-05T07:00:00+01:00', 80))
    port.badAnchor = true
    await health.run()
    expect(port.reads.slice(1)).toEqual([
      { anchor: 'anchor-0', sinceDay: TODAY },
      { anchor: null, sinceDay: TODAY },
    ])
    expect(store.state().anchor).toBe('anchor-1')
    expect(entry(TODAY)).toMatchObject({ healthSampleId: 's1' })
  })

  it('import: a full read with no external readings over a non-empty cache removes nothing', async () => {
    const { health, port, store, entry } = setup()
    port.addSample(sample('s1', '2026-12-05T07:00:00+01:00', 80))
    await health.enable()
    // Locked phone or revoked read access: the re-read sees nothing at all.
    port.samples.length = 0
    store.setState({ anchor: null })
    await health.run()
    expect(store.readings()).toHaveLength(1)
    expect(entry(TODAY)).toMatchObject({ healthSampleId: 's1' })
  })

  it('import: the time zone is resolved each pass and cached readings keep their day', async () => {
    const { health, port, clock, store } = setup()
    port.addSample(sample('s1', '2026-12-05T22:30:00Z', 80))
    await health.enable()
    expect(store.readings()).toMatchObject([{ sampleId: 's1', day: '2026-12-05' }])
    // Travel east and wait past midnight there: the reading is not ahead of the phone's day.
    clock.offset = 120
    clock.now = Date.parse('2026-12-05T22:45:00Z')
    port.addSample(sample('s2', '2026-12-05T22:30:00Z', 81))
    await health.run()
    const days = Object.fromEntries(store.readings().map((r) => [r.sampleId, r.day]))
    expect(days).toEqual({ s1: '2026-12-05', s2: '2026-12-06' })
  })
})
