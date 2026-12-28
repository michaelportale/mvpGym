import { createMemoryReplicaStorage, createSyncEngine } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { createFakeServer } from '../../../../core/src/testing/fake-server.ts'
import { nextUp, startFromRoutine } from '../train/session-model.ts'
import { BENCH, CURL, history, newId, onDb, routine, SQUAT } from '../train/train-fixtures.ts'
import { NOW, setWeekdayRoutine, TODAY, withPlan } from './plan-fixtures.ts'
import { deleteRoutine } from './plan-model.ts'
import { placeWorkout } from './plan-sheet-model.ts'
import {
  addToLoop,
  loopState,
  moveInLoop,
  planOf,
  removeFromLoop,
  restartLoop,
  restToday,
  rotationView,
  saveLoop,
  setDay,
  setMode,
} from './schedule-model.ts'
import { assignDay, moveDay, pinnedDates, planDay } from './week-model.ts'

const ctx = { nowIso: NOW, today: TODAY }

function three() {
  const s = withPlan(onDb())
  const a = routine(s.engine, [{ exerciseId: SQUAT }], 'Push').routineId
  const b = routine(s.engine, [{ exerciseId: BENCH }], 'Pull').routineId
  const c = routine(s.engine, [{ exerciseId: CURL }], 'Legs').routineId
  return { ...s, a, b, c }
}

const loopOf = (engine: ReturnType<typeof three>['engine']) =>
  rotationView(engine.view(), ctx)?.loop.map((r) => r.id)
const nextOf = (engine: ReturnType<typeof three>['engine']) =>
  rotationView(engine.view(), ctx)
    ?.loop.filter((r) => r.next)
    .map((r) => r.name)

function rotating(pick: (s: ReturnType<typeof three>) => string[] = (s) => [s.a, s.b, s.c]) {
  const s = three()
  setMode(s.engine, 'rotation', { confirmed: false }, ctx)
  saveLoop(s.engine, pick(s), ctx)
  return s
}

describe('schedule model (P3)', () => {
  it('the rotation shows the loop with next and done marked', () => {
    const { engine, a, b, c } = rotating()
    history(engine, a, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], TODAY)
    expect(rotationView(engine.view(), ctx)).toEqual({
      loop: [
        { id: a, name: 'Push', next: false, done: true },
        { id: b, name: 'Pull', next: true, done: false },
        { id: c, name: 'Legs', next: false, done: false },
      ],
      tally: '1 of 3 this pass',
      dated: null,
      resting: false,
      canStartOver: true,
    })
  })

  it('leaving a running loop asks for confirmation', () => {
    const { engine, a, b } = rotating((s) => [s.a, s.b])
    expect(setMode(engine, 'week', { confirmed: false }, ctx)).toEqual({ status: 'confirm' })
    expect(planOf(engine.view())?.mode).toBe('rotation')
    expect(setMode(engine, 'week', { confirmed: true }, ctx).status).toBe('saved')
    expect(planOf(engine.view())?.mode).toBe('week')
    // Switching keeps the saved loop.
    expect(loopOf(engine)).toEqual([a, b])
  })

  it('switching asks first when it clears dates set from today on', () => {
    const { engine, a, b } = three()
    setMode(engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(engine, 'mon', a, ctx)
    setDay(engine, '2026-12-08', b, ctx)
    expect(setMode(engine, 'rotation', { confirmed: false }, ctx)).toEqual({ status: 'confirm' })
    expect(setMode(engine, 'rotation', { confirmed: true }, ctx).status).toBe('saved')
    expect(pinnedDates(engine.view(), ctx)).toEqual([])
    expect(planOf(engine.view())?.week.mon).toBe(a)
  })

  it('workout tab start uses nextSession', () => {
    const { engine, a, b } = three()
    setMode(engine, 'rotation', { confirmed: false }, ctx)
    saveLoop(engine, [b, a], ctx)
    expect(nextUp(engine.view(), NOW)?.routineId).toBe(b)
    setMode(engine, 'week', { confirmed: true }, ctx)
    setWeekdayRoutine(engine, 'sat', a, ctx)
    expect(nextUp(engine.view(), NOW)?.routineId).toBe(a)
  })

  it('the loop adds at the end once, reorders and removes', () => {
    const { engine, a, b, c } = rotating((s) => [s.a, s.b])
    addToLoop(engine, c, ctx)
    addToLoop(engine, a, ctx)
    expect(loopOf(engine)).toEqual([a, b, c])
    expect(moveInLoop(engine, b, -1, ctx)).toEqual({ status: 'saved', position: 0 })
    expect(loopOf(engine)).toEqual([b, a, c])
    expect(moveInLoop(engine, b, -1, ctx)).toEqual({ status: 'unchanged' })
    removeFromLoop(engine, b, ctx)
    expect(loopOf(engine)).toEqual([a, c])
  })

  it('a workout deleted while the list was open is not added to the loop', () => {
    const { engine, a, c } = rotating((s) => [s.a])
    deleteRoutine(engine, c, ctx)
    expect(addToLoop(engine, c, ctx)).toEqual({
      status: 'refused',
      reason: 'That workout was deleted. Pick another one.',
    })
    expect(planOf(engine.view())?.loop.routineIds).toEqual([a])
  })

  it('a starter added to an empty loop is next', () => {
    const { engine } = withPlan(onDb(), { mode: 'rotation' })
    expect(rotationView(engine.view(), ctx)).toMatchObject({ loop: [], canStartOver: false })
    const placed = placeWorkout(
      engine,
      { kind: 'starter', id: 'push' },
      (id) => addToLoop(engine, id, ctx),
      { unit: 'kg', newId },
    )
    if (placed.status !== 'saved') throw new Error('not saved')
    expect(rotationView(engine.view(), ctx)?.loop).toEqual([
      { id: placed.value, name: 'Push', next: true, done: false },
    ])
    expect(nextUp(engine.view(), NOW)?.routineId).toBe(placed.value)
  })

  it('starting over is offered only while something in this pass is done', () => {
    const { engine, a } = rotating((s) => [s.a, s.b])
    expect(rotationView(engine.view(), ctx)?.canStartOver).toBe(false)
    history(engine, a, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], TODAY)
    expect(rotationView(engine.view(), ctx)?.canStartOver).toBe(true)
    expect(restartLoop(engine, ctx)).toEqual({ status: 'saved' })
    expect(rotationView(engine.view(), ctx)?.canStartOver).toBe(false)
  })

  it('start the loop over is refused while a workout is open', () => {
    const { engine, a } = rotating((s) => [s.a, s.b])
    startFromRoutine(engine, a, { now: () => NOW, newId })
    expect(restartLoop(engine, ctx)).toEqual({
      status: 'refused',
      reason: 'Finish or discard the open workout first.',
    })
  })

  it('overrides win and dates outside the window are refused', () => {
    const { engine, a, b } = three()
    setMode(engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(engine, 'mon', a, ctx)
    expect(setDay(engine, '2026-12-07', 'rest', ctx).status).toBe('saved')
    expect(setDay(engine, '2026-12-06', b, ctx).status).toBe('saved')
    expect(setDay(engine, '2026-12-19', b, ctx)).toEqual({
      status: 'refused',
      reason: 'Pick a day in the next two weeks.',
    })
    const day = (date: string) => planDay(engine.view(), date, ctx)
    expect(
      ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'].map((date) => [
        day(date)?.name,
        day(date)?.changed,
      ]),
    ).toEqual([
      ['Rest', false],
      ['Pull', true],
      ['Rest', true],
      ['Rest', false],
    ])
    expect(day('2026-12-14')?.name).toBe('Push')
    expect(setDay(engine, '2026-12-07', null, ctx).status).toBe('saved')
    expect(day('2026-12-07')?.name).toBe('Push')
  })

  it('without the plan row yet, schedule writes wait for the first sync', () => {
    const { engine, a } = { ...three(), engine: onDb().engine }
    expect(rotationView(engine.view(), ctx)).toBeNull()
    const waiting = {
      status: 'refused',
      reason: 'Your plan arrives with the first sync. Try again once you are online.',
    }
    expect(setMode(engine, 'week', { confirmed: false }, ctx)).toEqual(waiting)
    expect(restToday(engine, { date: TODAY, rest: true }, ctx)).toEqual(waiting)
    expect(addToLoop(engine, a, ctx)).toEqual(waiting)
  })
})

describe('a schedule edit sends only what changed', () => {
  const MON = '2026-12-07'
  const TUE = '2026-12-08'
  const FRI = '2026-12-11'

  /** What the edit queued, by name and patch. */
  function queued(engine: ReturnType<typeof three>['engine'], edit: () => unknown) {
    const before = engine.pending().length
    edit()
    return engine
      .pending()
      .slice(before)
      .map((m) => [m.name, (m.args as { patch: unknown }).patch])
  }

  it('names only the weekday and the dates it changes', () => {
    const { engine, a, b } = three()
    setMode(engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(engine, 'mon', a, ctx)
    expect(queued(engine, () => assignDay(engine, TUE, b, 'every', ctx))).toEqual([
      // The past Tuesdays are pinned as they were, so the new workout does not rewrite them.
      [
        'editPlan',
        {
          week: { tue: b },
          overrides: {
            '2026-11-10': 'rest',
            '2026-11-17': 'rest',
            '2026-11-24': 'rest',
            '2026-12-01': 'rest',
          },
        },
      ],
    ])
    expect(queued(engine, () => assignDay(engine, FRI, a, 'just', ctx))).toEqual([
      ['editPlan', { overrides: { [FRI]: a } }],
    ])
    expect(queued(engine, () => moveDay(engine, MON, TUE, ctx))).toEqual([
      ['editPlan', { overrides: { [MON]: b, [TUE]: a } }],
    ])
    expect(queued(engine, () => setDay(engine, FRI, null, ctx))).toEqual([
      ['editPlan', { overrides: { [FRI]: null } }],
    ])
  })

  it('an edit that changes nothing is saved and queues nothing', () => {
    const { engine, a } = three()
    setMode(engine, 'week', { confirmed: false }, ctx)
    setWeekdayRoutine(engine, 'mon', a, ctx)
    setDay(engine, FRI, 'rest', ctx)
    const before = engine.pending().length
    expect(assignDay(engine, MON, a, 'every', ctx)).toEqual({ status: 'saved' })
    expect(setDay(engine, FRI, 'rest', ctx)).toEqual({ status: 'saved' })
    expect(setDay(engine, TUE, null, ctx)).toEqual({ status: 'saved' })
    expect(engine.pending()).toHaveLength(before)
  })

  it.each([
    ['every', 'in order', [0, 1]],
    ['every', 'reversed', [1, 0]],
    ['just', 'in order', [0, 1]],
    ['just', 'reversed', [1, 0]],
  ] as const)('two phones setting different days (%s) keep both, %s', async (scope, _n, order) => {
    const [a, b] = [newId(), newId()]
    const row = (id: string, name: string, position: number) => ({ id, name, note: null, position })
    const server = createFakeServer({ plan: { id: newId(), mode: 'week' } })
    const phone = async (seed: number) => {
      let draws = seed * 100
      const engine = createSyncEngine({
        storage: createMemoryReplicaStorage(),
        transport: server.transportFor(seed, { unavailable: 0, dropResponse: 0 }),
        now: () => Date.parse(NOW),
        random: () => new Uint8Array(10).fill(draws++ % 256),
      })
      engine.bindUser('user')
      await engine.sync()
      return engine
    }
    const first = await phone(1)
    first.mutate('createRoutine', row(a, 'Push', 0))
    first.mutate('createRoutine', row(b, 'Pull', 1))
    await first.sync()
    const phones = [first, await phone(2)] as const
    expect(assignDay(phones[0], TUE, a, scope, ctx)).toEqual({ status: 'saved' })
    expect(assignDay(phones[1], FRI, b, scope, ctx)).toEqual({ status: 'saved' })
    for (const i of [...order, ...order]) await phones[i].sync()
    for (const engine of phones) {
      expect(engine.pending()).toEqual([])
      expect(planDay(engine.view(), TUE, ctx)?.name).toBe('Push')
      expect(planDay(engine.view(), FRI, ctx)?.name).toBe('Pull')
    }
  })
})

describe('the rotation and Today agree', () => {
  const FRI = '2026-12-11'

  const REST = { date: TODAY, rest: true }
  const ROTATE = { date: TODAY, rest: false }

  it('rest today is set, then dropped, and the loop keeps its place', () => {
    const { engine } = rotating()
    expect(restToday(engine, REST, ctx)).toEqual({ status: 'saved' })
    expect(planOf(engine.view())?.overrides).toEqual({ [TODAY]: 'rest' })
    expect(rotationView(engine.view(), ctx)).toMatchObject({
      resting: true,
      dated: 'Rest day. Next: Push · Sunday',
    })
    expect(nextOf(engine)).toEqual(['Push'])
    expect(restToday(engine, ROTATE, ctx)).toEqual({ status: 'saved' })
    expect(planOf(engine.view())?.overrides).toEqual({})
    expect(rotationView(engine.view(), ctx)).toMatchObject({ resting: false, dated: null })
  })

  it('asking for the same again changes nothing', () => {
    const { engine, c } = rotating()
    restToday(engine, REST, ctx)
    expect(restToday(engine, REST, ctx)).toEqual({ status: 'unchanged' })
    expect(planOf(engine.view())?.overrides).toEqual({ [TODAY]: 'rest' })
    restToday(engine, ROTATE, ctx)
    expect(restToday(engine, ROTATE, ctx)).toEqual({ status: 'unchanged' })
    // Not resting any more: a workout set for today meanwhile is left alone.
    setDay(engine, TODAY, c, ctx)
    expect(restToday(engine, ROTATE, ctx)).toEqual({ status: 'unchanged' })
    expect(planOf(engine.view())?.overrides).toEqual({ [TODAY]: c })
  })

  it('rest today replaces a workout set for today only once that one was confirmed', () => {
    const { engine, b, c } = rotating()
    setDay(engine, TODAY, c, ctx)
    const legs = { status: 'confirm', replacing: { id: c, name: 'Legs' } }
    expect(restToday(engine, REST, ctx)).toEqual(legs)
    // Another workout was confirmed than the one there now.
    expect(restToday(engine, { ...REST, replacing: b }, ctx)).toEqual(legs)
    expect(planOf(engine.view())?.overrides).toEqual({ [TODAY]: c })
    expect(restToday(engine, { ...REST, replacing: c }, ctx)).toEqual({ status: 'saved' })
    expect(planOf(engine.view())?.overrides).toEqual({ [TODAY]: 'rest' })
  })

  it('rest today does not ask about a set workout already trained today', () => {
    const { engine, a, c } = rotating()
    for (const set of [a, c]) {
      setDay(engine, TODAY, set, ctx)
      expect(restToday(engine, REST, ctx).status).toBe('confirm')
      history(engine, set, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], TODAY)
      expect(restToday(engine, REST, ctx)).toEqual({ status: 'saved' })
      expect(planOf(engine.view())?.overrides).toEqual({ [TODAY]: 'rest' })
    }
  })

  it('resting or going back is refused once the day shown is no longer today', () => {
    const { engine } = rotating()
    restToday(engine, REST, ctx)
    const tomorrow = { nowIso: '2026-12-06T00:01:00.000+01:00', today: '2026-12-06' }
    const passed = {
      status: 'refused',
      reason: 'A new day has started. Check today and try again.',
    }
    expect(restToday(engine, ROTATE, tomorrow)).toEqual(passed)
    expect(restToday(engine, REST, tomorrow)).toEqual(passed)
    expect(planOf(engine.view())?.overrides).toEqual({ [TODAY]: 'rest' })
  })

  it('a workout held for a later date is not next, as on Today', () => {
    const { engine, a, b } = rotating()
    setDay(engine, FRI, a, ctx)
    expect(nextOf(engine)).toEqual(['Pull'])
    expect(nextUp(engine.view(), NOW)?.routineId).toBe(b)
  })

  it('a workout set for today is next even when done this pass', () => {
    const { engine, a, b } = three()
    const yesterday = { nowIso: '2026-12-04T08:00:00.000+01:00', today: '2026-12-04' }
    setMode(engine, 'rotation', { confirmed: false }, yesterday)
    saveLoop(engine, [a, b], yesterday)
    history(engine, a, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], '2026-12-04')
    setDay(engine, TODAY, a, ctx)
    const loop = rotationView(engine.view(), ctx)?.loop ?? []
    expect(loop.map((r) => [r.name, r.next, r.done])).toEqual([
      ['Push', true, true],
      ['Pull', false, false],
    ])
    expect(loop.map(loopState)).toEqual(['next', null])
    setDay(engine, TODAY, null, ctx)
    expect(rotationView(engine.view(), ctx)?.loop.map(loopState)).toEqual(['done', 'next'])
  })

  it('a workout set for today is next, in the loop or not', () => {
    const { engine, b, c } = rotating((s) => [s.a, s.b])
    setDay(engine, TODAY, b, ctx)
    expect(nextOf(engine)).toEqual(['Pull'])
    setDay(engine, TODAY, c, ctx)
    expect(nextOf(engine)).toEqual([])
    expect(rotationView(engine.view(), ctx)?.dated).toBe('Next: Legs. Pinned for today')
  })
})
