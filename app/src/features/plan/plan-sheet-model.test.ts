import type { Plan } from '@mvpgym/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CURL, history, newId, onDb, routine, SQUAT } from '../train/train-fixtures.ts'
import { withPlan } from './plan-fixtures.ts'
import { deleteRoutine, planRoutines, renameRoutine, routineOf } from './plan-model.ts'
import {
  assignedText,
  back,
  backToPlanText,
  closeSheet,
  createSubmitGuard,
  type DaySheetState,
  dayActions,
  deleteText,
  modeQuestion,
  movedText,
  openAdd,
  openDates,
  openDay,
  openLoopWorkout,
  passedText,
  pickerCurrent,
  placeWorkout,
  rotationTitle,
  scopeLabels,
  sheetTitle,
  stepOf,
  TAP_PAUSE_MS,
  toStep,
  type WorkoutChoice,
  wasDeleted,
} from './plan-sheet-model.ts'
import { planOf, type ScheduleWrite } from './schedule-model.ts'
import { assignDay, planDay, type WeekDay, weekdayHolds } from './week-model.ts'

// Wednesday 30 December 2026; the week is Monday 28 to Sunday 3 January.
const TODAY = '2026-12-30'
const MON = '2026-12-28'
const TUE = '2026-12-29'
const THU = '2026-12-31'
const FRI = '2027-01-01'
const ctx = { nowIso: `${TODAY}T20:30:00.000+01:00`, today: TODAY }
const deps = { unit: 'kg' as const, newId }

function setup(fields: (a: string) => Partial<Plan> = () => ({})) {
  let s = onDb()
  const a = routine(s.engine, [{ exerciseId: SQUAT }, { exerciseId: CURL }], 'Push').routineId
  s = withPlan(s, { mode: 'week', ...fields(a) })
  const { engine } = s
  return { engine, a, day: (date: string) => planDay(engine.view(), date, ctx) as WeekDay }
}
const week = (days: Partial<Plan['week']>): Plan['week'] => ({
  mon: null,
  tue: null,
  wed: null,
  thu: null,
  fri: null,
  sat: null,
  sun: null,
  ...days,
})
const names = (engine: ReturnType<typeof setup>['engine']) =>
  planRoutines(engine.view()).map((r) => r.name)

describe('sheet steps', () => {
  it('an unplanned day opens on the picker for every week, a planned one on the day', () => {
    const s = setup((a) => ({ week: week({ thu: a }) }))
    const empty = openDay(s.day(FRI))
    expect([stepOf(empty), empty.scope, empty.date]).toEqual(['pick', 'every', FRI])
    expect(stepOf(openDay(s.day(THU)))).toBe('day')
  })

  it('a day changed to Rest opens on the day, and adding starts at just that date', () => {
    const s = setup((a) => ({ week: week({ thu: a }), overrides: { [THU]: 'rest' } }))
    const sheet = openDay(s.day(THU))
    expect(stepOf(sheet)).toBe('day')
    expect(toStep(sheet, 'pick').scope).toBe('just')
  })

  it('goes back one step at a time, keeping the scope; the first step has no back', () => {
    const s = setup((a) => ({ week: week({ thu: a }) }))
    const sheet = openDay(s.day(THU))
    const naming = toStep({ ...toStep(sheet, 'pick'), scope: 'every' }, 'name')
    expect(naming.steps).toEqual(['day', 'pick', 'name'])
    expect(stepOf(back(naming))).toBe('pick')
    expect(back(naming).scope).toBe('every')
    expect(back(sheet)).toBe(sheet)
  })

  it('closing keeps what is shown while it slides away, takes no more steps, and reopens fresh', () => {
    const s = setup((a) => ({ week: week({ thu: a }) }))
    const moved = toStep(openDay(s.day(THU)), 'move')
    const closed = closeSheet(moved)
    expect([closed.open, stepOf(closed)]).toEqual([false, 'move'])
    expect(toStep(closed, 'pick')).toBe(closed)
    expect(back(closed)).toBe(closed)
    expect(openDay(s.day(THU))).toMatchObject({ open: true, steps: ['day'], scope: 'just' })
  })

  it('titles name the day or the step', () => {
    const s = setup((a) => ({ week: week({ thu: a }) }))
    const sheet = openDay(s.day(THU))
    const title = (of: DaySheetState) => sheetTitle(of, s.day(of.date), null)
    expect(title(sheet)).toBe('Thursday 31 December')
    expect(title(toStep(sheet, 'pick'))).toBe('Swap Push')
    expect(title(toStep(sheet, 'move'))).toBe('Move Push')
    expect(title(toStep(sheet, 'rest'))).toBe('Rest instead of Push')
    expect(title(openDay(s.day(FRI)))).toBe('Add workout')
    expect(title(toStep(openDay(s.day(FRI)), 'name'))).toBe('Name your workout')
  })

  it('titles follow the day as it is now, not as it was tapped', () => {
    const s = setup((a) => ({ week: week({ thu: a }) }))
    const sheet = toStep(openDay(s.day(THU)), 'move')
    renameRoutine(s.engine, s.a, 'Chest')
    expect(sheetTitle(sheet, s.day(THU), null)).toBe('Move Chest')
    const pull = routine(s.engine, [{ exerciseId: CURL }], 'Pull').routineId
    assignDay(s.engine, THU, pull, 'every', ctx)
    expect(sheetTitle(toStep(sheet, 'pick'), s.day(THU), null)).toBe('Swap Pull')
    // Emptied elsewhere: there is no live name, so the tapped one stays.
    assignDay(s.engine, THU, 'rest', 'every', ctx)
    expect(sheetTitle(sheet, s.day(THU), null)).toBe('Move Push')
    expect(sheetTitle(toStep(sheet, 'pick'), s.day(THU), null)).toBe('Add workout')
  })

  it('a workout deleted elsewhere is told on every step but choosing another one', () => {
    const s = setup((a) => ({ week: week({ thu: a }) }))
    const sheet = openDay(s.day(THU))
    const told = () =>
      (['day', 'pick', 'name', 'rest', 'move'] as const).filter((step) =>
        wasDeleted(s.engine.view(), { ...sheet, steps: [step] }),
      )
    expect(told()).toEqual([])
    deleteRoutine(s.engine, s.a, ctx)
    expect(told()).toEqual(['day', 'rest', 'move'])
    // Nothing was planned on Friday, so nothing was deleted from it.
    expect(wasDeleted(s.engine.view(), { ...openDay(s.day(FRI)), steps: ['day'] })).toBe(false)
  })
})

describe('the rotation sheet', () => {
  const PUSH = { id: 'push-id', name: 'Push' }

  it('opens on a workout of the loop, on adding one, or on the dates to set', () => {
    expect(openLoopWorkout(PUSH)).toMatchObject({ open: true, steps: ['workout'], workout: PUSH })
    expect(openAdd()).toMatchObject({ open: true, steps: ['pick'], date: null })
    expect(openDates()).toMatchObject({ open: true, steps: ['dates'], date: null })
  })

  it('a step already showing is not taken again, so Back always leaves it', () => {
    const naming = toStep(openAdd(), 'name')
    expect(toStep(naming, 'name')).toBe(naming)
    expect(stepOf(back(toStep(naming, 'name')))).toBe('pick')
  })

  it('titles name the workout, the date or the step', () => {
    expect(rotationTitle(openLoopWorkout(PUSH), 'Chest')).toBe('Chest')
    // Deleted elsewhere: there is no live name, so the tapped one stays.
    expect(rotationTitle(openLoopWorkout(PUSH), null)).toBe('Push')
    expect(rotationTitle(openAdd(), null)).toBe('Add workout')
    expect(rotationTitle(toStep(openAdd(), 'name'), null)).toBe('Name your workout')
    expect(rotationTitle(openDates(), null)).toBe('Set a date')
    const dated = toStep({ ...openDates(), date: FRI }, 'pick')
    expect(rotationTitle(dated, null)).toBe('Friday 1 January')
    expect(rotationTitle(back(dated), null)).toBe('Set a date')
  })
})

describe('a past Rest day whose weekday is planned', () => {
  // Monday is Push every week; this Monday was missed and moved to Thursday.
  function missed() {
    const s = setup((a) => ({ week: week({ mon: a }), overrides: { [MON]: 'rest', [THU]: a } }))
    return { ...s, sheet: openDay(s.day(MON)), holds: weekdayHolds(s.engine.view(), MON) }
  }

  it('opens as a change to that weekday, with its workout ticked', () => {
    const { sheet, day, holds, a } = missed()
    expect(stepOf(sheet)).toBe('pick')
    expect(sheetTitle(sheet, day(MON), holds)).toBe('Change Monday')
    expect(pickerCurrent(sheet, day(MON), holds)).toBe(a)
  })

  it('says what the weekday holds and when a new choice starts', () => {
    const { holds } = missed()
    expect(passedText(MON, '2027-01-04', holds)).toBe(
      'Every Monday is Push now. A new choice starts Mon 4 Jan.',
    )
    expect(passedText(TUE, '2027-01-05', null)).toBe(
      'Every Tuesday, starting Tue 5 Jan. This date has passed.',
    )
  })

  it('a past day with nothing on its weekday still adds', () => {
    const s = setup()
    const sheet = openDay(s.day(TUE))
    expect(sheetTitle(sheet, s.day(TUE), null)).toBe('Add workout')
    expect(pickerCurrent(sheet, s.day(TUE), null)).toBeNull()
  })
})

describe('what the picker ticks', () => {
  it('is the date for just that date and the weekday for every week', () => {
    const s = setup((a) => ({ week: week({ thu: a }), overrides: { [THU]: 'rest' } }))
    const sheet = toStep(openDay(s.day(THU)), 'pick')
    const holds = weekdayHolds(s.engine.view(), THU)
    expect(pickerCurrent(sheet, s.day(THU), holds)).toBe('rest')
    expect(pickerCurrent({ ...sheet, scope: 'every' }, s.day(THU), holds)).toBe(s.a)
  })
})

describe('what a day offers', () => {
  const offered = (day: WeekDay) =>
    Object.entries(dayActions(day))
      .filter(([, on]) => on)
      .map(([name]) => name)

  it('a planned day from today on: start, swap, move, rest, edit', () => {
    const s = setup((a) => ({ week: week({ wed: a, thu: a }) }))
    for (const date of [TODAY, THU])
      expect(offered(s.day(date))).toEqual(['start', 'swap', 'move', 'rest', 'edit'])
  })

  it('a changed day adds back to plan; one changed to Rest offers a workout or the plan', () => {
    const s = setup((a) => ({ overrides: { [THU]: a, [FRI]: 'rest' } }))
    expect(offered(s.day(THU))).toEqual(['start', 'swap', 'move', 'rest', 'edit', 'backToPlan'])
    expect(offered(s.day(FRI))).toEqual(['add', 'backToPlan'])
  })

  it('a past day: start, move and edit only', () => {
    const s = setup((a) => ({ week: week({ mon: a }) }))
    expect(offered(s.day(MON))).toEqual(['start', 'move', 'edit'])
  })

  it('a done day does not move', () => {
    const s = setup((a) => ({ week: week({ mon: a, wed: a }) }))
    for (const date of [MON, TODAY])
      history(s.engine, s.a, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], date)
    expect(offered(s.day(MON))).toEqual(['start', 'edit'])
    expect(offered(s.day(TODAY))).toEqual(['start', 'swap', 'rest', 'edit'])
  })

  it('a workout with no exercises is edited, not started', () => {
    const s = setup()
    const empty = routine(s.engine, [], 'Arms').routineId
    assignDay(s.engine, THU, empty, 'every', ctx)
    expect(offered(s.day(THU))).toEqual(['swap', 'move', 'rest', 'edit'])
  })
})

describe('words', () => {
  it('scope chips name the weekday and the date', () => {
    expect(scopeLabels(TODAY, TODAY)).toEqual({
      every: 'Every Wednesday',
      just: 'Just Wed 30 Dec',
      starts: null,
    })
  })

  it('a past day offers every week only, naming the first date it starts', () => {
    expect(scopeLabels(MON, '2027-01-04')).toEqual({
      every: 'Every Monday',
      just: null,
      starts: 'Mon 4 Jan',
    })
  })

  it('announces what was planned and when', () => {
    expect(assignedText('Push', TODAY, 'every', TODAY)).toBe('Push, every Wednesday')
    expect(assignedText('Rest', TODAY, 'just', TODAY)).toBe('Rest, just Wed 30 Dec')
    expect(assignedText('Push', MON, 'every', '2027-01-04')).toBe(
      'Push, every Monday from Mon 4 Jan',
    )
  })

  it('announces a move, a swap and going back to plan', () => {
    const s = setup((a) => ({ week: week({ mon: a, thu: a }) }))
    expect(movedText(s.day(THU), s.day(FRI))).toBe('Push moved to Fri 1 Jan')
    const pull = routine(s.engine, [{ exerciseId: CURL }], 'Pull').routineId
    assignDay(s.engine, FRI, pull, 'every', ctx)
    expect(movedText(s.day(THU), s.day(FRI))).toBe(
      'Push moved to Fri 1 Jan, and Pull to Thu 31 Dec',
    )
    expect(movedText(s.day(MON), s.day(FRI))).toBe('Push moved to Fri 1 Jan')
    expect(backToPlanText(s.day(THU))).toBe('Back to plan: Push on Thu 31 Dec')
  })
})

describe('placeWorkout', () => {
  const every =
    (s: ReturnType<typeof setup>, date: string, scope: 'every' | 'just' = 'every') =>
    (value: string | 'rest'): ScheduleWrite =>
      assignDay(s.engine, date, value, scope, ctx)

  it('a starter is made, then planned', () => {
    const s = setup()
    const placed = placeWorkout(s.engine, { kind: 'starter', id: 'pull' }, every(s, FRI), deps)
    expect(placed).toMatchObject({ status: 'saved', name: 'Pull' })
    expect(s.day(FRI)).toMatchObject({ name: 'Pull', count: 5 })
    expect(s.engine.pending().at(-1)?.name).toBe('updatePlan')
  })

  it('a new workout is made empty, then planned, and its id comes back', () => {
    const s = setup()
    const placed = placeWorkout(s.engine, { kind: 'new', name: ' Arms ' }, every(s, FRI), deps)
    if (placed.status !== 'saved') throw new Error('not saved')
    expect(placed.name).toBe('Arms')
    expect(routineOf(s.engine.view(), placed.value)?.name).toBe('Arms')
    expect(s.day(FRI).routineId).toBe(placed.value)
  })

  it('one of yours, and Rest', () => {
    const s = setup((a) => ({ week: week({ fri: a }) }))
    const rest = placeWorkout(s.engine, { kind: 'rest' }, every(s, FRI, 'just'), deps)
    expect(rest).toEqual({ status: 'saved', value: 'rest', name: 'Rest' })
    expect(s.day(FRI)).toMatchObject({ name: 'Rest', changed: true })
    const yours = placeWorkout(s.engine, { kind: 'routine', id: s.a }, every(s, THU), deps)
    expect(yours).toEqual({ status: 'saved', value: s.a, name: 'Push' })
  })

  it.each<WorkoutChoice>([
    { kind: 'new', name: 'Arms' },
    { kind: 'starter', id: 'pull' },
  ])('a refused plan leaves no $kind workout behind, and a retry makes one', (choice) => {
    const s = setup()
    const before = s.engine.pending().length
    expect(placeWorkout(s.engine, choice, every(s, TUE, 'just'), deps)).toEqual({
      status: 'refused',
      reason: 'Pick a day in the next two weeks.',
    })
    expect(names(s.engine)).toEqual(['Push'])
    expect(s.engine.pending()).toHaveLength(before)
    expect(placeWorkout(s.engine, choice, every(s, TUE), deps).status).toBe('saved')
    expect(names(s.engine)).toHaveLength(2)
  })

  it('a blank name is refused with a reason and a failed write is reported', () => {
    const s = setup()
    const assign = vi.fn(every(s, FRI))
    expect(placeWorkout(s.engine, { kind: 'new', name: '  ' }, assign, deps)).toEqual({
      status: 'refused',
      reason: 'Enter a name for the workout.',
    })
    expect(assign).not.toHaveBeenCalled()
    const failed: ScheduleWrite = { status: 'failed', error: new Error('full') }
    expect(placeWorkout(s.engine, { kind: 'new', name: 'Arms' }, () => failed, deps)).toBe(failed)
    expect(names(s.engine)).toEqual(['Push'])
  })

  it('a workout deleted while the list was open is refused', () => {
    const s = setup()
    deleteRoutine(s.engine, s.a, ctx)
    expect(placeWorkout(s.engine, { kind: 'routine', id: s.a }, every(s, FRI), deps)).toMatchObject(
      { status: 'refused' },
    )
  })
})

describe('submit guard', () => {
  it('ignores a second submit after one saved, so a double tap makes one workout', () => {
    const s = setup()
    const submit = createSubmitGuard()
    const add = () =>
      placeWorkout(
        s.engine,
        { kind: 'new', name: 'Arms' },
        (id) => assignDay(s.engine, FRI, id, 'every', ctx),
        deps,
      ).status === 'saved'
    submit(add)
    submit(add)
    expect(names(s.engine)).toEqual(['Push', 'Arms'])
  })

  it('ignores a second submit while the first is still being confirmed', async () => {
    const submit = createSubmitGuard()
    let answer: (saved: boolean) => void = () => {}
    const second = vi.fn(() => true)
    submit(() => new Promise<boolean>((resolve) => (answer = resolve)))
    submit(second)
    expect(second).not.toHaveBeenCalled()
    answer(false)
    await Promise.resolve()
    submit(second)
    expect(second).toHaveBeenCalledOnce()
  })

  it('can be used again after a refusal or a throw', () => {
    const submit = createSubmitGuard()
    submit(() => false)
    expect(() =>
      submit(() => {
        throw new Error('storage full')
      }),
    ).toThrow('storage full')
    const again = vi.fn(() => true)
    submit(again)
    expect(again).toHaveBeenCalledOnce()
  })
})

describe('submit guard where more can follow', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('ignores a double tap after a change, then takes the next tap', () => {
    const submit = createSubmitGuard()
    const change = vi.fn(() => 'again' as const)
    submit(change)
    vi.advanceTimersByTime(TAP_PAUSE_MS - 1)
    submit(change)
    expect(change).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(1)
    submit(change)
    expect(change).toHaveBeenCalledTimes(2)
  })

  it('ignores a double tap after a refusal, whose message can flip the button, then retries', () => {
    const submit = createSubmitGuard()
    submit(() => 'refused')
    const retry = vi.fn(() => 'again' as const)
    vi.advanceTimersByTime(TAP_PAUSE_MS - 1)
    submit(retry)
    expect(retry).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    submit(retry)
    expect(retry).toHaveBeenCalledOnce()
  })

  it('takes the next tap at once after a cancelled question', async () => {
    const submit = createSubmitGuard()
    submit(async () => false)
    await Promise.resolve()
    const next = vi.fn(() => 'again' as const)
    submit(next)
    expect(next).toHaveBeenCalledOnce()
  })

  it('counts the pause from when a confirmed change is made, not from the first tap', async () => {
    const submit = createSubmitGuard()
    let answer: (result: 'again') => void = () => {}
    submit(() => new Promise<'again'>((resolve) => (answer = resolve)))
    vi.advanceTimersByTime(TAP_PAUSE_MS * 5)
    answer('again')
    await Promise.resolve()
    const next = vi.fn(() => 'again' as const)
    submit(next)
    expect(next).not.toHaveBeenCalled()
    vi.advanceTimersByTime(TAP_PAUSE_MS)
    submit(next)
    expect(next).toHaveBeenCalledOnce()
  })
})

describe('deleting a workout', () => {
  const KEPT = 'Its exercises are deleted too. Past workouts stay in your history.'

  it('says only what goes when it is not planned anywhere', () => {
    const s = setup()
    expect(deleteText(s.engine.view(), s.a, TODAY)).toBe(KEPT)
  })

  it('names its weekdays, the loop and the dates still to come', () => {
    const s = setup((a) => ({
      week: week({ mon: a, thu: a }),
      loop: { routineIds: [a], passStartedAt: null },
      overrides: { [TUE]: a, [TODAY]: a, [FRI]: a },
    }))
    expect(deleteText(s.engine.view(), s.a, TODAY)).toBe(
      `In your fixed week, Monday and Thursday become Rest. It leaves your rotation. Wed 30 Dec and Fri 1 Jan go back to your usual plan. ${KEPT}`,
    )
  })

  it('reads right for one day, one date and many', () => {
    const one = setup((a) => ({ week: week({ mon: a }), overrides: { [FRI]: a } }))
    expect(deleteText(one.engine.view(), one.a, TODAY)).toBe(
      `In your fixed week, Monday becomes Rest. Fri 1 Jan goes back to your usual plan. ${KEPT}`,
    )
    const many = setup((a) => ({ week: week({ mon: a, wed: a, fri: a }) }))
    expect(deleteText(many.engine.view(), many.a, TODAY)).toContain(
      'Monday, Wednesday and Friday become Rest.',
    )
  })
})

describe('switching how you train', () => {
  it('asks only when a running loop is left or dates are cleared, and says which', () => {
    const plain = setup((a) => ({ week: week({ mon: a }) }))
    expect(modeQuestion(plain.engine.view(), 'rotation', ctx)).toBeNull()
    const dated = setup((a) => ({ overrides: { [FRI]: a } }))
    expect(modeQuestion(dated.engine.view(), 'none', ctx)).toEqual({
      title: 'Switch to No schedule?',
      message:
        'Dates you changed from today on are cleared. Your weekdays and rotation are kept, so you can switch back.',
      confirmLabel: 'Switch',
    })
    const looping = setup((a) => ({
      mode: 'rotation',
      loop: { routineIds: [a], passStartedAt: null },
    }))
    expect(modeQuestion(looping.engine.view(), 'week', ctx)?.message).toBe(
      'Your weekdays and rotation are kept, so you can switch back.',
    )
    expect(modeQuestion(looping.engine.view(), 'rotation', ctx)).toBeNull()
    expect(planOf(looping.engine.view())?.mode).toBe('rotation')
  })
})
