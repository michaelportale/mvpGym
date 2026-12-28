import type { Plan, Weekday } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { homeView } from '../today/home-model.ts'
import { activeWorkoutId } from '../train/session-model.ts'
import {
  BENCH,
  CURL,
  history,
  newId,
  onDb,
  routine,
  SQUAT,
  start,
  withSettings,
} from '../train/train-fixtures.ts'
import { withPlan } from './plan-fixtures.ts'
import { deleteRoutine } from './plan-model.ts'
import { assignedText, dayActions, modeQuestion } from './plan-sheet-model.ts'
import { planOf, rotationView } from './schedule-model.ts'
import {
  assignDay,
  backToPlan,
  defaultScope,
  firstDate,
  moveDay,
  moveTargets,
  pinnedDates,
  planDay,
  planWeek,
  routineUses,
  rowOpens,
  setDates,
  stateText,
  type WeekDay,
  weekdayHolds,
  weekShowing,
} from './week-model.ts'

// Wednesday 9 December 2026: Monday-start week 7 to 13, next week 14 to 20.
const TODAY = '2026-12-09'
const MON = '2026-12-07'
const TUE = '2026-12-08'
const THU = '2026-12-10'
const FRI = '2026-12-11'
const ctx = { nowIso: `${TODAY}T20:30:00.000+01:00`, today: TODAY }

interface Setup {
  mode?: Plan['mode']
  /** Weekdays and dates by routine letter; 'rest' for a date set to Rest. */
  week?: Partial<Record<Weekday, 'a' | 'b'>>
  overrides?: Record<string, string>
  loop?: ('a' | 'b')[]
  adjustment?: Plan['adjustment']
  sunday?: boolean
}

function setup({
  mode = 'week',
  week = {},
  overrides = {},
  loop = [],
  adjustment = null,
  sunday,
}: Setup = {}) {
  let s = onDb()
  if (sunday) s = withSettings(s, { weekStart: 'sunday' })
  const ids: Record<string, string> = {
    a: routine(s.engine, [{ exerciseId: SQUAT }, { exerciseId: CURL }], 'Push').routineId,
    b: routine(s.engine, [{ exerciseId: BENCH }], 'Pull').routineId,
  }
  const none = { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null }
  const idsOf = (map: Record<string, string>) =>
    Object.fromEntries(Object.entries(map).map(([key, value]) => [key, ids[value] ?? value]))
  s = withPlan(s, {
    mode,
    week: { ...none, ...idsOf(week) },
    overrides: idsOf(overrides),
    loop: { routineIds: loop.map((id) => ids[id]), passStartedAt: null },
    adjustment,
  })
  const { engine } = s
  const a = ids.a as string
  const b = ids.b as string
  return {
    engine,
    a,
    b,
    plan: () => planOf(engine.view()) as Plan,
    days: (which: 0 | 1 = 0) => planWeek(engine.view(), ctx, which)?.days ?? [],
    on(date: string): WeekDay {
      const all = [0, 1].flatMap((w) => planWeek(engine.view(), ctx, w as 0 | 1)?.days ?? [])
      return all.find((d) => d.date === date) as WeekDay
    },
    train: (routineId: string, day: string) =>
      history(engine, routineId, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], day),
  }
}

describe('planWeek', () => {
  it('has seven dated rows for this week and next, from Monday', () => {
    const s = setup({ week: { mon: 'a', thu: 'b' } })
    expect(s.days().map((d) => `${d.label} ${d.name} ${d.count}`)).toEqual([
      'Mon 7 Push 2',
      'Tue 8 Rest 0',
      'Wed 9 Rest 0',
      'Thu 10 Pull 1',
      'Fri 11 Rest 0',
      'Sat 12 Rest 0',
      'Sun 13 Rest 0',
    ])
    const next = s.days(1)
    expect([next[0]?.date, next[6]?.date]).toEqual(['2026-12-14', '2026-12-20'])
    expect(next[0]).toEqual({
      date: '2026-12-14',
      weekday: 'mon',
      label: 'Mon 14',
      routineId: s.a,
      name: 'Push',
      count: 2,
      state: null,
      isToday: false,
      past: false,
      done: false,
      changed: false,
      unplanned: false,
    })
  })

  it('starts on Sunday when the settings say so', () => {
    const s = setup({ sunday: true })
    expect(s.days().map((d) => d.label)).toEqual([
      'Sun 6',
      'Mon 7',
      'Tue 8',
      'Wed 9',
      'Thu 10',
      'Fri 11',
      'Sat 12',
    ])
    expect(s.days(1)[0]?.date).toBe('2026-12-13')
  })

  it('shows one state: done, then today, then changed', () => {
    const s = setup({
      week: { mon: 'a', wed: 'a' },
      overrides: { [TUE]: 'b', [TODAY]: 'b', [THU]: 'b', [FRI]: 'rest' },
    })
    expect(s.days().map((d) => d.state)).toEqual([
      null,
      null,
      'today',
      'changed',
      'changed',
      null,
      null,
    ])
    expect(s.days().map((d) => d.changed)).toEqual([false, false, true, true, true, false, false])
    expect(s.days().map((d) => d.past)).toEqual([true, true, false, false, false, false, false])
    s.train(s.b, TODAY)
    s.train(s.a, MON)
    expect(s.on(TODAY)).toMatchObject({ state: 'done', done: true, isToday: true, changed: true })
    expect(s.on(MON)).toMatchObject({ state: 'done', done: true })
  })

  it('is done only by a finished workout on that routine that day', () => {
    const s = setup({ week: { mon: 'a', tue: 'a', wed: 'a' } })
    s.train(s.b, MON)
    s.engine.mutate('startWorkout', {
      id: newId(),
      routineId: s.a,
      startedAt: `${TODAY}T20:00:00+01:00`,
      endedAt: null,
      name: 'Open',
      note: null,
    })
    expect(s.days().some((d) => d.done)).toBe(false)
  })

  it('counts a UTC-stamped workout on its local day', () => {
    const s = setup({ week: { mon: 'a', tue: 'a' } })
    s.engine.mutate('startWorkout', {
      id: newId(),
      routineId: s.a,
      startedAt: `${MON}T23:15:00Z`,
      endedAt: `${MON}T23:45:00Z`,
      name: 'Late',
      note: null,
    })
    expect(s.on(MON).done).toBe(false)
    expect(s.on(TUE).done).toBe(true)
  })

  it('a date changed to Rest is changed, not unplanned; a past Rest is unplanned', () => {
    const s = setup({ week: { mon: 'a', fri: 'a' }, overrides: { [MON]: 'rest', [FRI]: 'rest' } })
    expect(s.on(FRI)).toMatchObject({ name: 'Rest', changed: true, unplanned: false })
    expect(s.on(MON)).toMatchObject({ name: 'Rest', changed: false, unplanned: true })
    expect(s.on(THU)).toMatchObject({ name: 'Rest', changed: false, unplanned: true })
  })

  it('a deleted routine set for a date reads as the weekday does', () => {
    const s = setup({ week: { fri: 'a' }, overrides: { [THU]: newId(), [FRI]: newId() } })
    expect(s.on(THU)).toMatchObject({ name: 'Rest', changed: false, unplanned: true })
    expect(s.on(FRI)).toMatchObject({ name: 'Push', changed: false })
  })

  it('is not empty once a weekday has a workout, even in a week it has not reached', () => {
    const s = setup()
    // Added from Monday, already past, so it starts next week.
    assignDay(s.engine, MON, s.a, 'every', ctx)
    expect(s.days().every((day) => day.unplanned)).toBe(true)
    expect(planWeek(s.engine.view(), ctx, 0)?.empty).toBe(false)
    // A deleted workout leaves nothing planned.
    deleteRoutine(s.engine, s.a, ctx)
    expect(planWeek(s.engine.view(), ctx, 0)?.empty).toBe(true)
  })

  it('is empty only when every day is unplanned', () => {
    const empty = (s: ReturnType<typeof setup>, which: 0 | 1 = 0) =>
      planWeek(s.engine.view(), ctx, which)?.empty
    expect(empty(setup())).toBe(true)
    expect(empty(setup({ week: { sun: 'a' } }))).toBe(false)
    const once = setup({ overrides: { [FRI]: 'a' } })
    expect([empty(once), empty(once, 1)]).toEqual([false, true])
  })

  it('words the state, and still says today once today is done', () => {
    const s = setup({ week: { mon: 'a', wed: 'a' }, overrides: { [THU]: 'b' } })
    expect([TUE, TODAY, THU].map((d) => stateText(s.on(d)))).toEqual([null, 'Today', 'Changed'])
    s.train(s.a, MON)
    s.train(s.a, TODAY)
    expect([MON, TODAY].map((d) => stateText(s.on(d)))).toEqual(['Done', 'Today, done'])
  })

  it('is null until the plan has synced', () => {
    expect(planWeek(onDb().engine.view(), ctx, 0)).toBeNull()
  })
})

describe('changing a day', () => {
  it('defaults to every week only when adding to an unplanned day', () => {
    const s = setup({ week: { mon: 'a', fri: 'a' }, overrides: { [FRI]: 'rest' } })
    expect(defaultScope(s.on(THU), 'add')).toBe('every')
    expect(defaultScope(s.on(TUE), 'add')).toBe('every')
    expect(defaultScope(s.on(FRI), 'add')).toBe('just')
    expect(defaultScope(s.on(MON), 'swap')).toBe('just')
    expect(defaultScope(s.on(MON), 'rest')).toBe('just')
  })

  it('every: plans the weekday, clears the date and leaves past days alone', () => {
    const s = setup({ week: { fri: 'a' }, overrides: { [FRI]: 'rest' } })
    expect(assignDay(s.engine, FRI, s.b, 'every', ctx)).toEqual({ status: 'saved' })
    expect(s.on(FRI)).toMatchObject({ name: 'Pull', changed: false })
    expect(s.on('2026-12-18').name).toBe('Pull')
    expect(s.plan().overrides['2026-12-04']).toBe(s.a)
    assignDay(s.engine, FRI, 'rest', 'every', ctx)
    expect(s.on(FRI)).toMatchObject({ name: 'Rest', unplanned: true })
  })

  it('every, from a past day, starts on its next date', () => {
    const s = setup()
    assignDay(s.engine, MON, s.a, 'every', ctx)
    expect(s.on(MON)).toMatchObject({ name: 'Rest', unplanned: true })
    expect(s.on('2026-12-14').name).toBe('Push')
  })

  it('just: changes one date, and back to plan undoes it', () => {
    const s = setup({ week: { fri: 'a' } })
    assignDay(s.engine, FRI, s.b, 'just', ctx)
    expect(s.on(FRI)).toMatchObject({ name: 'Pull', changed: true })
    expect(s.on('2026-12-18').name).toBe('Push')
    assignDay(s.engine, FRI, 'rest', 'just', ctx)
    expect(s.on(FRI)).toMatchObject({ name: 'Rest', changed: true })
    expect(backToPlan(s.engine, FRI, ctx)).toEqual({ status: 'saved' })
    expect(s.on(FRI)).toMatchObject({ name: 'Push', changed: false })
  })

  it("just: the weekday's own routine is back to plan, not a change", () => {
    const s = setup({ week: { fri: 'a' }, overrides: { [FRI]: 'b' } })
    assignDay(s.engine, FRI, s.a, 'just', ctx)
    expect(s.on(FRI)).toMatchObject({ name: 'Push', changed: false })
    expect(s.plan().overrides).toEqual({})
  })

  it('just: a pin in a rotation is kept even when the weekday agrees', () => {
    const s = setup({ mode: 'rotation', loop: ['a'], week: { fri: 'b' } })
    assignDay(s.engine, FRI, s.b, 'just', ctx)
    expect(s.plan().overrides).toEqual({ [FRI]: s.b })
  })

  it('just: a past date is refused with a reason', () => {
    const s = setup()
    expect(assignDay(s.engine, MON, s.a, 'just', ctx)).toEqual({
      status: 'refused',
      reason: 'Pick a day in the next two weeks.',
    })
  })
})

describe('changing the weekday of a day already trained', () => {
  const NEXT_WED = '2026-12-16'
  const TOMORROW = { nowIso: `${THU}T09:00:00.000+01:00`, today: THU }

  for (const [from, date] of [
    ['next Wednesday', NEXT_WED],
    ['today', TODAY],
  ] as const)
    for (const to of ['Pull', 'Rest'] as const)
      it(`to ${to} from ${from} leaves today done and says when it starts`, () => {
        const s = setup({ week: { wed: 'a' } })
        s.train(s.a, TODAY)
        const today = () => homeView(s.engine.view(), ctx).next
        expect(assignDay(s.engine, date, to === 'Rest' ? 'rest' : s.b, 'every', ctx)).toEqual({
          status: 'saved',
        })
        expect(s.on(TODAY)).toMatchObject({ name: 'Push', state: 'done' })
        expect(s.on(NEXT_WED)).toMatchObject({ name: to, changed: false })
        // With Rest every week nothing is left to name as next.
        expect(today()).toEqual(
          to === 'Pull'
            ? { kind: 'rest', title: 'Done for today. Next: Pull · Wednesday 16 Dec' }
            : {
                kind: 'nothing',
                title: 'Done for today',
                detail: 'Nothing else is scheduled.',
                action: 'Set your week',
              },
        )
        expect(planDay(s.engine.view(), TODAY, TOMORROW)).toMatchObject({
          name: 'Push',
          state: 'done',
        })
        const starts = firstDate(s.engine.view(), date, TODAY)
        expect(starts).toBe(NEXT_WED)
        expect(weekShowing(s.engine.view(), date, 'every', TODAY)).toBe(1)
        expect(assignedText(to, date, 'every', starts)).toBe(
          date === TODAY ? `${to}, every Wednesday from Wed 16 Dec` : `${to}, every Wednesday`,
        )
        // Nothing offers to undo the finished day.
        expect(dayActions(s.on(TODAY)).backToPlan).toBe(false)
      })

  it('from today with its workout open, starts next week and asks nothing on a switch', () => {
    const s = setup({ week: { wed: 'a' } })
    start(s.engine, s.a, `${TODAY}T20:00:00.000+01:00`)
    assignDay(s.engine, TODAY, s.b, 'every', ctx)
    expect(s.on(TODAY)).toMatchObject({ name: 'Push', state: 'today' })
    const starts = firstDate(s.engine.view(), TODAY, TODAY)
    expect(assignedText('Pull', TODAY, 'every', starts)).toBe(
      'Pull, every Wednesday from Wed 16 Dec',
    )
    expect(modeQuestion(s.engine.view(), 'rotation', ctx)).toBeNull()
    // Discarded: today keeps its workout, and the day offers the way to the new plan.
    const workoutId = activeWorkoutId(s.engine.view()) ?? ''
    s.engine.mutate('deleteWorkout', { id: workoutId })
    expect(s.on(TODAY)).toMatchObject({ name: 'Push', done: false })
    expect(dayActions(s.on(TODAY)).backToPlan).toBe(true)
  })

  it('today still changes at once when it is not trained yet', () => {
    const s = setup({ week: { wed: 'a' } })
    assignDay(s.engine, TODAY, s.b, 'every', ctx)
    expect(s.on(TODAY).name).toBe('Pull')
    expect(firstDate(s.engine.view(), TODAY, TODAY)).toBe(TODAY)
  })
})

describe('setting today to a workout already trained today', () => {
  it('is refused in a rotation, where it would change nothing', () => {
    const s = setup({ mode: 'rotation', loop: ['a', 'b'] })
    s.train(s.a, TODAY)
    const before = s.engine.pending().length
    expect(assignDay(s.engine, TODAY, s.a, 'just', ctx)).toEqual({
      status: 'refused',
      reason: 'Push is already done today.',
    })
    expect(s.engine.pending()).toHaveLength(before)
    // Another day, or another workout today, is a change.
    expect(assignDay(s.engine, THU, s.a, 'just', ctx).status).toBe('saved')
    expect(assignDay(s.engine, TODAY, s.b, 'just', ctx).status).toBe('saved')
  })

  it('is refused in a fixed week only when today holds it already', () => {
    const s = setup({ week: { wed: 'a' } })
    s.train(s.a, TODAY)
    s.train(s.b, TODAY)
    expect(assignDay(s.engine, TODAY, s.a, 'just', ctx).status).toBe('refused')
    // Trained off plan: setting it makes today read as done with it.
    expect(assignDay(s.engine, TODAY, s.b, 'just', ctx)).toEqual({ status: 'saved' })
    expect(s.on(TODAY)).toMatchObject({ name: 'Pull', done: true })
  })
})

describe('a day on its own', () => {
  it('planDay reads any date as its week row does', () => {
    const s = setup({ week: { mon: 'a' }, overrides: { [FRI]: 'b' } })
    for (const date of [MON, TODAY, FRI])
      expect(planDay(s.engine.view(), date, ctx)).toEqual(s.on(date))
    expect(planDay(onDb().engine.view(), FRI, ctx)).toBeNull()
  })

  it('a deleted routine is refused with a reason, whatever the scope', () => {
    const s = setup()
    const before = s.engine.pending().length
    for (const scope of ['every', 'just'] as const)
      expect(assignDay(s.engine, FRI, newId(), scope, ctx)).toEqual({
        status: 'refused',
        reason: 'That workout was deleted. Pick another one.',
      })
    expect(s.engine.pending()).toHaveLength(before)
  })

  it('before the plan has synced, that is the reason given first', () => {
    expect(assignDay(onDb().engine, FRI, newId(), 'every', ctx)).toMatchObject({
      status: 'refused',
      reason: expect.stringContaining('first sync'),
    })
  })
})

describe('what a weekday holds', () => {
  it('is its weekly workout, whatever one date was changed to', () => {
    const s = setup({ week: { mon: 'a' }, overrides: { [MON]: 'rest', '2026-12-14': 'b' } })
    expect(weekdayHolds(s.engine.view(), MON)).toEqual({ id: s.a, name: 'Push' })
    expect(weekdayHolds(s.engine.view(), TUE)).toBeNull()
    deleteRoutine(s.engine, s.a, ctx)
    expect(weekdayHolds(s.engine.view(), MON)).toBeNull()
  })
})

describe('the first date a weekly choice shows', () => {
  const NEXT_MON = '2026-12-14'
  const first = (date: string, overrides: Record<string, string> = {}, today = TODAY) =>
    firstDate(setup({ week: { mon: 'a' }, overrides }).engine.view(), date, today)

  it('is the date itself from today on, else its weekday from today on', () => {
    expect(first(THU, { [THU]: 'rest' })).toBe(THU)
    expect(first(MON)).toBe(NEXT_MON)
    // Seen from further on, it is still to come (or today).
    expect(first(MON, {}, NEXT_MON)).toBe(NEXT_MON)
    expect(first(MON, {}, '2026-12-15')).toBe('2026-12-21')
  })

  it('passes over a date with its own change, which every week leaves alone', () => {
    expect(first(MON, { [NEXT_MON]: 'rest' })).toBe('2026-12-21')
    expect(first(MON, { [NEXT_MON]: 'b', '2026-12-21': 'rest' })).toBe('2026-12-28')
    // Set to a deleted workout, the date reads as its weekday does.
    expect(first(MON, { [NEXT_MON]: newId() })).toBe(NEXT_MON)
  })

  it('is where the choice really shows', () => {
    const s = setup({ week: { mon: 'a' }, overrides: { [NEXT_MON]: 'rest' } })
    assignDay(s.engine, MON, s.b, 'every', ctx)
    const from = firstDate(s.engine.view(), MON, TODAY)
    expect(s.on(NEXT_MON).name).toBe('Rest')
    expect(planDay(s.engine.view(), from, ctx)?.name).toBe('Pull')
  })
})

describe('what tapping a row does', () => {
  it('adds only where nothing is planned; a past Rest over a planned weekday changes it', () => {
    const s = setup({ week: { mon: 'a', fri: 'a' }, overrides: { [MON]: 'rest', [FRI]: 'rest' } })
    const opens = (date: string) => rowOpens(s.on(date), weekdayHolds(s.engine.view(), date))
    expect(opens(MON)).toEqual({ adds: false, hint: 'Changes every Monday' })
    expect(opens(TUE)).toEqual({ adds: true, hint: 'Adds a workout' })
    expect(opens(THU)).toEqual({ adds: true, hint: 'Adds a workout' })
    expect(opens(FRI)).toEqual({ adds: false, hint: 'Shows the day and its changes' })
  })
})

describe('the week that shows a change', () => {
  const which = (date: string, scope: 'every' | 'just', sunday = false) =>
    weekShowing(setup({ sunday }).engine.view(), date, scope, TODAY)

  it('is next week when every week starts there', () => {
    expect(which(MON, 'every')).toBe(1)
    expect(which(TUE, 'every')).toBe(1)
    expect(which(TODAY, 'every')).toBe(0)
    expect(which(THU, 'every')).toBe(0)
  })

  it("is the date's own week for one from today on", () => {
    expect(which(THU, 'just')).toBe(0)
    expect(which('2026-12-13', 'just')).toBe(0)
    expect(which('2026-12-14', 'just')).toBe(1)
    expect(which('2026-12-14', 'every')).toBe(1)
  })

  it('is neither when the first date is later than next week', () => {
    const s = setup({ week: { mon: 'a' }, overrides: { '2026-12-14': 'rest' } })
    expect(weekShowing(s.engine.view(), MON, 'every', TODAY)).toBeNull()
  })

  it('follows the first day of the week', () => {
    expect(which('2026-12-13', 'just', true)).toBe(1)
    expect(which('2026-12-06', 'every', true)).toBe(1)
  })
})

describe('moving a day', () => {
  it('offers today to 13 days on, without the source or done days', () => {
    const s = setup({ week: { mon: 'a', wed: 'b', fri: 'a' } })
    s.train(s.b, TODAY)
    const targets = moveTargets(s.engine.view(), FRI, ctx)
    expect(targets).toHaveLength(12)
    expect(targets.map((t) => t.date)).not.toContain(FRI)
    expect(targets[0]).toEqual({
      date: THU,
      label: 'Thu 10 Dec',
      name: 'Rest',
      needsConfirm: false,
    })
    expect(targets.at(-1)?.date).toBe('2026-12-22')
    expect(targets.some((t) => t.needsConfirm)).toBe(false)
  })

  it('asks first only from a past day onto a planned one', () => {
    const s = setup({ week: { mon: 'a', fri: 'b' } })
    const targets = moveTargets(s.engine.view(), MON, ctx)
    expect(targets[0]).toMatchObject({ date: TODAY, label: 'Today', needsConfirm: false })
    expect(targets.filter((t) => t.needsConfirm).map((t) => t.date)).toEqual([
      FRI,
      '2026-12-14',
      '2026-12-18',
      '2026-12-21',
    ])
  })

  it('offers nothing for a done or empty day, or before the plan syncs', () => {
    const s = setup({ week: { mon: 'a' } })
    s.train(s.a, MON)
    expect(moveTargets(s.engine.view(), MON, ctx)).toEqual([])
    expect(moveTargets(s.engine.view(), THU, ctx)).toEqual([])
    expect(moveTargets(onDb().engine.view(), THU, ctx)).toEqual([])
  })

  it('swaps two planned days in one write', () => {
    const s = setup({ week: { thu: 'a', fri: 'b' } })
    const before = s.engine.pending().length
    expect(moveDay(s.engine, THU, FRI, ctx)).toEqual({ status: 'saved' })
    expect(s.engine.pending().length).toBe(before + 1)
    expect([s.on(THU).name, s.on(FRI).name]).toEqual(['Pull', 'Push'])
    moveDay(s.engine, FRI, THU, ctx)
    expect([s.on(THU).changed, s.on(FRI).changed]).toEqual([false, false])
  })

  it('from a past day replaces the target and rests the past date', () => {
    const s = setup({ week: { mon: 'a', fri: 'b' } })
    expect(moveDay(s.engine, MON, FRI, ctx).status).toBe('saved')
    expect([s.on(MON).name, s.on(FRI).name]).toEqual(['Rest', 'Push'])
  })

  it('refuses a done source or target, an empty source and a date too far', () => {
    const s = setup({ week: { mon: 'a', wed: 'b', fri: 'a' } })
    s.train(s.a, MON)
    s.train(s.b, TODAY)
    const before = s.engine.pending().length
    const done = { status: 'refused', reason: 'That day is already done, so it stays as it is.' }
    expect(moveDay(s.engine, MON, FRI, ctx)).toEqual(done)
    expect(moveDay(s.engine, FRI, TODAY, ctx)).toEqual(done)
    expect(moveDay(s.engine, THU, FRI, ctx)).toEqual({
      status: 'refused',
      reason: 'There is no workout to move on that day.',
    })
    expect(moveDay(s.engine, FRI, '2026-12-23', ctx)).toEqual({
      status: 'refused',
      reason: 'Pick a day in the next two weeks.',
    })
    expect(s.engine.pending().length).toBe(before)
  })
})

describe('where a routine is used', () => {
  it('pinnedDates lists set dates from today on, in order', () => {
    const s = setup({
      mode: 'rotation',
      loop: ['a'],
      overrides: { [FRI]: 'b', [TODAY]: 'rest', [MON]: 'a', [THU]: newId() },
    })
    expect(pinnedDates(s.engine.view(), ctx)).toEqual([
      { date: TODAY, label: 'Today', name: 'Rest' },
      { date: FRI, label: 'Fri 11 Dec', name: 'Pull' },
    ])
    expect(pinnedDates(onDb().engine.view(), ctx)).toEqual([])
  })

  it('pinnedDates and setDates drop a date once its workout is done', () => {
    const s = setup({
      mode: 'rotation',
      loop: ['a', 'b'],
      overrides: { [TODAY]: 'a', [FRI]: 'b' },
      adjustment: {
        acceptedAt: `${MON}T08:00:00.000+01:00`,
        replacedOverrides: { [FRI]: null },
      },
    })
    const listed = () => pinnedDates(s.engine.view(), ctx).map((day) => day.date)
    expect(listed()).toEqual([TODAY, FRI])
    // Trained today; and Friday's workout, laid by Adjust ahead, trained yesterday.
    s.train(s.a, TODAY)
    expect(listed()).toEqual([FRI])
    s.train(s.b, TUE)
    expect(listed()).toEqual([])
    expect(setDates(s.engine.view(), ctx).find((day) => day.date === FRI)?.name).toBeNull()
    expect(rotationView(s.engine.view(), ctx)?.dated).toBeNull()
  })

  it('setDates offers the next 14 days, naming what is already set', () => {
    const s = setup({ mode: 'rotation', loop: ['a'], overrides: { [TODAY]: 'rest', [FRI]: 'b' } })
    const dates = setDates(s.engine.view(), ctx)
    expect(dates).toHaveLength(14)
    expect(dates.slice(0, 3)).toEqual([
      { date: TODAY, label: 'Today', name: 'Rest' },
      { date: THU, label: 'Thu 10 Dec', name: null },
      { date: FRI, label: 'Fri 11 Dec', name: 'Pull' },
    ])
    expect(dates.at(-1)?.date).toBe('2026-12-22')
    expect(setDates(onDb().engine.view(), ctx)).toEqual([])
  })

  it('routineUses names its weekdays, loop and dates', () => {
    const s = setup({
      week: { thu: 'a', mon: 'a', sun: 'a', tue: 'b' },
      loop: ['a'],
      overrides: { [FRI]: 'a', [THU]: 'rest' },
    })
    expect(routineUses(s.engine.view(), s.a)).toEqual({
      days: ['mon', 'thu', 'sun'],
      inLoop: true,
      dates: [FRI],
    })
    expect(routineUses(s.engine.view(), s.b)).toEqual({ days: ['tue'], inLoop: false, dates: [] })
    expect(routineUses(onDb().engine.view(), s.a)).toEqual({ days: [], inLoop: false, dates: [] })
  })

  it('routineUses follows a week that starts on Sunday', () => {
    const s = setup({ sunday: true, week: { mon: 'a', sun: 'a' } })
    expect(routineUses(s.engine.view(), s.a).days).toEqual(['sun', 'mon'])
  })
})
