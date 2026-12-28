import { createMemoryReplicaStorage, createSyncEngine, STARTERS } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { createFakeServer } from '../../../../core/src/testing/fake-server.ts'
import { newId, onDb, routine } from '../train/train-fixtures.ts'
import { NOW, TODAY } from './plan-fixtures.ts'
import { createRoutine, heldPlanEdits, planRoutines, routineOf } from './plan-model.ts'
import { createStarter, starterChoices } from './starter-model.ts'
import { assignDay, planWeek } from './week-model.ts'

const deps = { newId }
const names = (list: readonly { name: string }[]) => list.map((s) => s.name)

describe('starter model', () => {
  it('creates the named routine last, its exercises in order at 3 sets of 8 to 12', () => {
    const { engine } = onDb()
    routine(engine, [], 'Mine')
    const made = createStarter(engine, 'pull', 'kg', deps)
    if (made.status !== 'saved') throw new Error('not saved')
    expect(names(planRoutines(engine.view()))).toEqual(['Mine', 'Pull'])
    const items = routineOf(engine.view(), made.id)?.items ?? []
    expect(items.map((i) => i.exerciseId)).toEqual(
      STARTERS.find((s) => s.id === 'pull')?.exerciseIds,
    )
    for (const item of items)
      expect(item).toMatchObject({ targetSets: 3, reps: { min: 8, max: 12 } })
  })

  it('every starter can be created', () => {
    const { engine } = onDb()
    for (const s of STARTERS) expect(createStarter(engine, s.id, 'lb', deps).status).toBe('saved')
    expect(names(planRoutines(engine.view()))).toEqual(names(STARTERS))
  })

  it('a starter already made is reused, not made twice', () => {
    const { engine } = onDb()
    const first = createStarter(engine, 'push', 'kg', deps)
    const before = engine.pending().length
    expect(createStarter(engine, 'push', 'kg', deps)).toEqual(first)
    expect(engine.pending()).toHaveLength(before)
    const mine = routine(engine, [], ' pull').routineId
    expect(createStarter(engine, 'pull', 'kg', deps)).toEqual({ status: 'saved', id: mine })
    expect(planRoutines(engine.view())).toHaveLength(2)
  })

  it('an unknown starter writes nothing', () => {
    const { engine } = onDb()
    expect(createStarter(engine, 'nope', 'kg', deps).status).toBe('failed')
    expect(engine.pending()).toEqual([])
  })

  it('a write that fails partway leaves no half-made routine', () => {
    const { engine } = onDb()
    let ids = 0
    const failing = {
      newId: () => {
        ids += 1
        if (ids === 4) throw new Error('storage full')
        return newId()
      },
    }
    expect(createStarter(engine, 'push', 'kg', failing).status).toBe('failed')
    expect(engine.view().list('routines')).toEqual([])
    expect(engine.view().list('routine_items')).toEqual([])
    expect(names(starterChoices(engine.view()))).toContain('Push')
  })

  it('hides a starter named like a live routine, whatever the case or spacing', () => {
    const { engine } = onDb()
    expect(starterChoices(engine.view())).toEqual(STARTERS)
    routine(engine, [], 'push ')
    createRoutine(engine, 'FULL BODY', deps)
    expect(names(starterChoices(engine.view()))).toEqual(['Pull', 'Legs', 'Upper', 'Lower'])
  })

  it('a starter made and assigned offline syncs with nothing refused', async () => {
    const planId = newId()
    const server = createFakeServer({ plan: { id: planId, mode: 'week' } })
    const network = { unavailable: 0, dropResponse: 0 }
    let draws = 0
    const engine = createSyncEngine({
      storage: createMemoryReplicaStorage(),
      transport: server.transportFor(1, network),
      now: () => Date.parse(NOW),
      random: () => {
        draws += 1
        return new Uint8Array(10).fill(draws)
      },
    })
    engine.bindUser('user')
    await engine.sync()
    network.unavailable = 1
    const made = createStarter(engine, 'push', 'kg', deps)
    if (made.status !== 'saved') throw new Error('not saved')
    const ctx = { nowIso: NOW, today: TODAY }
    expect(assignDay(engine, TODAY, made.id, 'every', ctx).status).toBe('saved')
    await engine.sync()
    expect(server.liveRows('routines')).toEqual([])

    network.unavailable = 0
    await engine.sync()
    expect(engine.pending()).toEqual([])
    expect(heldPlanEdits(engine)).toEqual([])
    expect(server.liveRows('routines')).toMatchObject([{ id: made.id, name: 'Push' }])
    expect(server.liveRows('routine_items')).toHaveLength(5)
    expect(server.liveRows('plan')).toMatchObject([{ week: { sat: made.id } }])
    expect(planWeek(engine.view(), ctx, 0)?.days[5]).toMatchObject({ name: 'Push', count: 5 })
  })
})
