import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { acceptAdjustment, markDay, type Proposal, undoAdjustment } from './adjust.ts'
import { resetAim, setAim } from './coverage.ts'
import { applyPlanEdit, type PlanEditPatch, planChanges } from './plan-edit.ts'
import { createMemoryReplicaStorage } from './replica.ts'
import {
  addDays,
  assignEvery,
  clearRoutine,
  moveSession,
  type Plan,
  type PlanEdit,
  type PlanPatch,
  type ScheduleWorkout,
  saveLoop,
  setOverride,
  setWeekday,
  startOver,
  switchMode,
} from './schedule.ts'
import { createSyncEngine, type SyncEngine } from './sync-engine.ts'
import { createFakeServer } from './testing/fake-server.ts'
import { planEditPatch, planRow, settingsRow } from './training-schemas.ts'

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`
const USER = id(99)
const A = id(1)
const B = id(2)
const C = id(3)
const live = new Set([A, B, C])
const routines = [{ id: A }, { id: B }, { id: C }]
/** A Monday, so its Tuesday and Friday are still ahead. */
const today = '2026-12-28'
const nowIso = `${today}T09:00:00+00:00`
const accepted = '2026-12-27T09:00:00+00:00'
const ctx = { today, nowIso, workouts: [] as ScheduleWorkout[] }
const day = (n: number) => addDays(today, n)
const planOf = (fields: object = {}): Plan => planRow.parse({ id: USER, mode: 'week', ...fields })
const week = (days: object) => ({ ...planOf().week, ...days })
const run = (from: number, count: number) => Array.from({ length: count }, (_, i) => day(from + i))

function patchOf<R extends string>(edit: PlanEdit<R>): PlanPatch {
  if (!edit.ok) throw new Error(edit.reason)
  return edit.patch
}

/** What the app does with a rule's patch: the difference, as the server would parse it. */
function editOf(plan: Plan, patch: PlanPatch): PlanEditPatch {
  const edit = planChanges(plan, patch)
  if (edit === null) throw new Error('the patch changed nothing')
  return planEditPatch.parse(JSON.parse(JSON.stringify(edit)))
}

const trainedA: ScheduleWorkout[] = [
  { id: id(70), routineId: A, startedAt: `${today}T07:00:00+00:00`, endedAt: null },
]
const proposal: Proposal = {
  assignments: [
    { date: day(1), routineId: B, estimateS: 0, deferredItems: [] },
    { date: day(4), routineId: C, estimateS: 0, deferredItems: [] },
  ],
  deferredRoutines: [],
  fingerprint: null,
}

const busy = {
  week: week({ mon: A, tue: B, fri: C }),
  loop: { routineIds: [A, B, C], passStartedAt: accepted },
  overrides: { [day(-7)]: 'rest', [day(-3)]: A, [day(0)]: A, [day(1)]: A, [day(3)]: B },
  aims: { chest: { days: 2 }, lats: { sets: 12 } },
  dayMarks: { [day(-2)]: 'missed' },
}
const plans: [string, object][] = [
  ['an empty plan', {}],
  ['a busy plan', busy],
  [
    'an adjustment that names the routine',
    {
      ...busy,
      adjustment: { acceptedAt: accepted, replacedOverrides: { [day(1)]: null, [day(3)]: A } },
    },
  ],
  [
    'an adjustment that does not',
    {
      ...busy,
      adjustment: { acceptedAt: accepted, replacedOverrides: { [day(1)]: null, [day(3)]: 'rest' } },
    },
  ],
  [
    'an adjustment with a past date',
    {
      ...busy,
      adjustment: { acceptedAt: accepted, replacedOverrides: { [day(-7)]: null, [day(1)]: C } },
    },
  ],
  [
    'an adjustment that replaced nothing',
    { ...busy, adjustment: { acceptedAt: accepted, replacedOverrides: {} } },
  ],
]
const loopCtx = { routines, workouts: [], nowIso, today }
const acceptCtx = { workouts: [], activeWorkoutId: null, nowIso, today }
/** Every rule that writes the plan. One that refuses has nothing to send. */
const builders: [string, (plan: Plan) => PlanPatch | PlanEdit<string>][] = [
  ['setWeekday', (p) => setWeekday(p, 'tue', C, live, ctx)],
  ['setWeekday to rest', (p) => setWeekday(p, 'mon', null, live, ctx)],
  [
    'setWeekday with today started',
    (p) => setWeekday(p, 'mon', B, live, { ...ctx, workouts: trainedA }),
  ],
  ['assignEvery', (p) => assignEvery(p, day(1), C, live, ctx)],
  ['assignEvery on a past date', (p) => assignEvery(p, day(-7), C, live, ctx)],
  ['setOverride', (p) => setOverride(p, day(1), C, today)],
  ['setOverride to clear', (p) => setOverride(p, day(1), null, today)],
  ['moveSession', (p) => moveSession(p, day(1), day(5), live, today)],
  ['moveSession from the past', (p) => moveSession(p, day(-3), day(3), live, today)],
  ['clearRoutine', (p) => clearRoutine(p, A, today)],
  ['clearRoutine used nowhere', (p) => clearRoutine(p, id(50), today)],
  ['saveLoop', (p) => saveLoop(p, [C, A], loopCtx)],
  ['startOver', (p) => startOver(p, { nowIso, activeWorkoutId: null })],
  ['switchMode to rotation', (p) => switchMode(p, 'rotation', ctx).patch],
  ['switchMode to week', (p) => switchMode(p, 'week', ctx).patch],
  ['switchMode to none', (p) => switchMode(p, 'none', ctx).patch],
  ['acceptAdjustment', (p) => acceptAdjustment(proposal, p, acceptCtx)],
  ['undoAdjustment', (p) => undoAdjustment(p, today)],
  ['markDay', (p) => markDay(p, day(-1), 'unlogged', today)],
  ['markDay to clear', (p) => markDay(p, day(-2), null, today)],
  ['setAim', (p) => setAim(p, 'chest', { sets: 10 })],
  ['resetAim', (p) => resetAim(p, 'chest')],
]

describe('planChanges and applyPlanEdit', () => {
  for (const mode of ['week', 'rotation'] as const)
    for (const [planName, fields] of plans)
      it.each(builders)(`%s gives today's result (${mode}, ${planName})`, (_name, build) => {
        const plan = planOf({ ...fields, mode })
        const built = build(plan)
        if ('ok' in built && !built.ok) return
        const patch = 'ok' in built ? built.patch : (built as PlanPatch)
        const edit = planChanges(plan, patch)
        const expected = { ...plan, ...patch }
        if (edit === null) expect(plan).toEqual(expected)
        else {
          expect(planEditPatch.parse(edit)).toEqual(edit)
          expect(applyPlanEdit(plan, edit)).toEqual(expected)
        }
      })

  it('every rule above really writes on some plan', () => {
    for (const [name, build] of builders.filter(([name]) => name !== 'clearRoutine used nowhere')) {
      const wrote = (['week', 'rotation'] as const).some((mode) =>
        plans.some(([, fields]) => {
          const plan = planOf({ ...fields, mode })
          const built = build(plan)
          if ('ok' in built && !built.ok) return false
          return planChanges(plan, 'ok' in built ? built.patch : (built as PlanPatch)) !== null
        }),
      )
      expect(wrote, name).toBe(true)
    }
  })

  it('names only what changed', () => {
    const plan = planOf({ week: week({ mon: A, fri: C }) })
    expect(planChanges(plan, setWeekday(plan, 'tue', B, live, ctx))?.week).toEqual({ tue: B })
    expect(planChanges(plan, patchOf(setOverride(plan, day(2), B, today)))).toEqual({
      overrides: { [day(2)]: B },
    })
  })

  it('a patch equal to the plan changes nothing', () => {
    const plan = planOf({
      ...busy,
      adjustment: { acceptedAt: accepted, replacedOverrides: { [day(1)]: null, [day(3)]: A } },
    })
    expect(planChanges(plan, JSON.parse(JSON.stringify(plan)))).toBeNull()
    expect(planChanges(plan, {})).toBeNull()
  })

  const base = planOf({ week: week({ mon: C }) })
  const tue = editOf(base, setWeekday(base, 'tue', A, live, ctx))
  const fri = editOf(base, setWeekday(base, 'fri', B, live, ctx))
  const wed30 = editOf(base, patchOf(setOverride(base, day(2), A, today)))
  const sat2 = editOf(base, patchOf(setOverride(base, day(5), B, today)))
  it.each([
    [
      'two weekdays',
      tue,
      fri,
      { week: { mon: C, tue: A, fri: B }, overrides: { [day(-6)]: 'rest', [day(-3)]: 'rest' } },
    ],
    ['two dates', wed30, sat2, { week: { mon: C }, overrides: { [day(2)]: A, [day(5)]: B } }],
    [
      'a date and a weekday',
      sat2,
      tue,
      { week: { mon: C, tue: A }, overrides: { [day(5)]: B, [day(-6)]: 'rest' } },
    ],
  ])('%s both survive in either order', (_name, one, two, both) => {
    const first = applyPlanEdit(applyPlanEdit(base, one), two)
    expect(first).toMatchObject(both)
    expect(applyPlanEdit(applyPlanEdit(base, two), one)).toEqual(first)
  })

  it('a date set by hand leaves the undo list without sending the adjustment', () => {
    const replacedOverrides = { [day(1)]: null, [day(3)]: A }
    const plan = planOf({
      mode: 'rotation',
      overrides: { [day(1)]: B, [day(3)]: C },
      adjustment: { acceptedAt: accepted, replacedOverrides },
    })
    const first = editOf(plan, patchOf(setOverride(plan, day(1), C, today)))
    expect(first).toEqual({ overrides: { [day(1)]: C } })
    const after = applyPlanEdit(plan, first)
    expect(after.adjustment).toEqual({
      acceptedAt: accepted,
      replacedOverrides: { [day(3)]: A },
    })
    const last = editOf(after, patchOf(setOverride(after, day(3), null, today)))
    expect(last).toEqual({ overrides: { [day(3)]: null } })
    expect(applyPlanEdit(after, last).adjustment).toBeNull()
  })

  it('a new adjustment names every date on its list, changed or not', () => {
    const plan = planOf({
      mode: 'rotation',
      overrides: { [day(1)]: B },
      adjustment: { acceptedAt: accepted, replacedOverrides: { [day(1)]: null } },
    })
    const edit = editOf(plan, patchOf(acceptAdjustment(proposal, plan, acceptCtx)))
    expect(edit.overrides).toEqual({ [day(1)]: B, [day(4)]: C })
  })

  describe('an adjustment with dates too old to keep', () => {
    const old = (fields: object = {}) =>
      planOf({
        mode: 'rotation',
        overrides: { [day(-30)]: A, [day(-10)]: B },
        adjustment: {
          acceptedAt: accepted,
          replacedOverrides: { [day(-30)]: null, [day(-10)]: null },
        },
        ...fields,
      })

    it('is not sent with a date set by hand', () => {
      const plan = old()
      const edit = editOf(plan, patchOf(setOverride(plan, day(6), C, today)))
      expect(edit).toEqual({ overrides: { [day(6)]: C, [day(-30)]: null } })
      expect(applyPlanEdit(plan, edit).adjustment?.replacedOverrides).toEqual({
        [day(-10)]: null,
      })
    })

    it('is not sent when a workout is deleted', () => {
      const plan = old({ overrides: { [day(-30)]: A, [day(-10)]: B, [day(-5)]: C } })
      expect(editOf(plan, clearRoutine(plan, C, today))).toEqual({
        overrides: { [day(-30)]: null, [day(-5)]: 'rest' },
      })
      // A past date Undo can no longer restore, resting now, leaves the list with the old one.
      expect(editOf(plan, clearRoutine(plan, B, today))).toEqual({
        overrides: { [day(-30)]: null, [day(-10)]: 'rest' },
      })
    })
  })

  it('clearing what is already gone changes nothing', () => {
    const plan = planOf(busy)
    const edit = {
      overrides: { [day(9)]: null },
      dayMarks: { [day(-9)]: null },
      aims: { biceps: null },
    }
    expect(applyPlanEdit(plan, edit)).toEqual(plan)
  })

  it('leaves the plan it was given alone', () => {
    const plan = planOf(busy)
    const before = JSON.parse(JSON.stringify(plan))
    applyPlanEdit(plan, {
      week: { mon: null },
      overrides: { [day(1)]: null },
      aims: { chest: null },
    })
    expect(plan).toEqual(before)
  })

  it('a merge past the row’s limits drops the earliest dates', () => {
    const dates = run(-50, 60)
    const plan = planOf({
      overrides: Object.fromEntries(dates.map((d) => [d, 'rest'])),
      dayMarks: Object.fromEntries(run(-400, 400).map((d) => [d, 'rest'])),
    })
    const merged = applyPlanEdit(plan, {
      overrides: { [day(12)]: A },
      dayMarks: { [day(0)]: 'missed' },
    })
    expect(Object.keys(merged.overrides).sort()).toEqual([...dates.slice(1), day(12)])
    expect(merged.overrides[day(12)]).toBe(A)
    expect(Object.keys(merged.dayMarks).sort()).toEqual(run(-399, 400))
    expect(planRow.parse(merged)).toEqual(merged)
  })

  it('accepts more changed dates than the row holds', () => {
    const plan = planOf({ overrides: Object.fromEntries(run(-88, 60).map((d) => [d, 'rest'])) })
    const overrides = Object.fromEntries(run(-28, 28).map((d) => [d, A]))
    const edit = editOf(plan, { overrides })
    expect(Object.keys(edit.overrides ?? {})).toHaveLength(88)
    expect(applyPlanEdit(plan, edit).overrides).toEqual(overrides)
  })
})

describe('planEditPatch', () => {
  it.each([
    ['nothing', {}],
    ['an unknown field', { id: USER }],
    ['an unknown weekday', { week: { someday: A } }],
    ['a weekday set to rest in words', { week: { mon: 'rest' } }],
    ['a bad date', { overrides: { '2026-13-01': 'rest' } }],
    ['an unknown mark', { dayMarks: { [day(-1)]: 'skipped' } }],
    ['an unknown muscle', { aims: { wings: { days: 1 } } }],
    ['no mode', { mode: null }],
    ['a week that names no day', { week: {} }],
    ['set dates that name none', { overrides: {} }],
    ['aims that name no muscle', { aims: {} }],
    ['day marks that name no day', { mode: 'week', dayMarks: {} }],
    ['too many dates', { overrides: Object.fromEntries(run(0, 121).map((d) => [d, null])) }],
    ['too many marks', { dayMarks: Object.fromEntries(run(0, 801).map((d) => [d, null])) }],
  ])('refuses %s', (_name, patch) => {
    expect(planEditPatch.safeParse(patch).success).toBe(false)
  })

  it('fills in nothing that was not sent', () => {
    expect(planEditPatch.parse({ week: { tue: null } })).toEqual({ week: { tue: null } })
  })
})

describe('schedule edits that meet on the server', () => {
  async function world(fields: object = {}) {
    const server = createFakeServer({
      settings: settingsRow.parse({ id: USER, displayName: 'Sim', unit: 'kg' }),
      plan: planOf(fields),
    })
    const device = async (seed: number) => {
      let tick = Date.parse(nowIso) + seed * 1000
      let bytes = seed
      const engine = createSyncEngine({
        storage: createMemoryReplicaStorage(),
        transport: server.transportFor(seed, { dropResponse: 0, unavailable: 0 }),
        now: () => tick++,
        random: () =>
          Uint8Array.from({ length: 10 }, () => {
            bytes = (bytes * 31 + 7) % 251
            return bytes
          }),
      })
      engine.bindUser(USER)
      await engine.sync()
      return engine
    }
    return [await device(1), await device(2)] as const
  }
  const planIn = (engine: SyncEngine) => planRow.parse(engine.view().list('plan')[0])
  const write = (engine: SyncEngine, build: (plan: Plan) => PlanPatch) => {
    const plan = planIn(engine)
    engine.mutate('editPlan', { id: USER, patch: planChanges(plan, build(plan)) })
  }

  const tuesday = (p: Plan) => setWeekday(p, 'tue', A, live, ctx)
  const friday = (p: Plan) => setWeekday(p, 'fri', B, live, ctx)
  const wednesdayDate = (p: Plan) => patchOf(setOverride(p, day(2), A, today))
  const saturdayDate = (p: Plan) => patchOf(setOverride(p, day(5), B, today))
  const cases = [
    { name: 'two weekdays', one: tuesday, two: friday, both: { week: { tue: A, fri: B } } },
    {
      name: 'two dates',
      one: wednesdayDate,
      two: saturdayDate,
      both: { overrides: { [day(2)]: A, [day(5)]: B } },
    },
    {
      name: 'a date and a weekday',
      one: saturdayDate,
      two: tuesday,
      both: { week: { tue: A }, overrides: { [day(5)]: B } },
    },
  ]
  for (const { name, one, two, both } of cases)
    it.each([
      ['in order', 0],
      ['reversed', 1],
    ])(`${name} from two devices both stay, arriving %s`, async (_n, late) => {
      const devices = await world()
      write(devices[0], one)
      write(devices[1], two)
      const order = late === 0 ? devices : ([devices[1], devices[0]] as const)
      for (const engine of [...order, ...order]) await engine.sync()
      for (const engine of devices) {
        expect(engine.pending()).toEqual([])
        expect(planIn(engine)).toMatchObject(both)
      }
      expect(planIn(devices[0])).toEqual(planIn(devices[1]))
    })

  const inOrder = [
    ['in order', false],
    ['reversed', true],
  ] as const
  const accept = (dates: [number, string][]) => (p: Plan) =>
    patchOf(
      acceptAdjustment(
        {
          assignments: dates.map(([n, routineId]) => ({
            date: day(n),
            routineId,
            estimateS: 0,
            deferredItems: [],
          })),
          deferredRoutines: [],
          fingerprint: null,
        },
        p,
        acceptCtx,
      ),
    )

  it.each(inOrder)(
    'accepting again and a date set by hand agree with the undo list, arriving %s',
    async (_n, handFirst) => {
      const [x, y] = await world({
        mode: 'rotation',
        overrides: { [day(1)]: A, [day(3)]: B },
        adjustment: {
          acceptedAt: accepted,
          replacedOverrides: { [day(1)]: null, [day(3)]: null },
        },
      })
      write(
        x,
        accept([
          [1, A],
          [3, B],
          [5, C],
        ]),
      )
      write(y, (p) => patchOf(setOverride(p, day(3), C, today)))
      const order = handFirst ? [y, x] : [x, y]
      for (const engine of [...order, ...order]) await engine.sync()
      // Whoever arrives last holds day 3: Undo takes it only when Adjust ahead set it.
      const expected = handFirst
        ? {
            overrides: { [day(1)]: A, [day(3)]: B, [day(5)]: C },
            adjustment: {
              acceptedAt: nowIso,
              replacedOverrides: { [day(1)]: null, [day(3)]: null, [day(5)]: null },
            },
          }
        : {
            overrides: { [day(1)]: A, [day(3)]: C, [day(5)]: C },
            adjustment: {
              acceptedAt: nowIso,
              replacedOverrides: { [day(1)]: null, [day(5)]: null },
            },
          }
      for (const engine of [x, y]) {
        expect(planIn(engine).overrides).toEqual(expected.overrides)
        expect(planIn(engine).adjustment).toEqual(expected.adjustment)
      }
    },
  )

  it('an edit that drops old dates keeps the adjustment another phone just accepted', async () => {
    const [x, y] = await world({
      mode: 'rotation',
      overrides: { [day(-30)]: A, [day(-10)]: B },
      adjustment: {
        acceptedAt: accepted,
        replacedOverrides: { [day(-30)]: null, [day(-10)]: null },
      },
    })
    write(
      y,
      accept([
        [1, A],
        [3, B],
      ]),
    )
    write(x, (p) => patchOf(setOverride(p, day(6), C, today)))
    for (const engine of [y, x, y]) await engine.sync()
    for (const engine of [x, y])
      expect(planIn(engine)).toMatchObject({
        overrides: { [day(1)]: A, [day(3)]: B, [day(6)]: C },
        adjustment: {
          acceptedAt: nowIso,
          replacedOverrides: { [day(1)]: null, [day(3)]: null },
        },
      })
  })

  it.each([
    ['one of its dates', { [day(1)]: null, [day(3)]: null }],
    ['its last date', { [day(1)]: null }],
  ])('keeping by hand %s spares the adjustment another phone just accepted', async (_n, list) => {
    const [x, y] = await world({
      mode: 'rotation',
      overrides: { [day(1)]: A, [day(3)]: B },
      adjustment: { acceptedAt: accepted, replacedOverrides: list },
    })
    write(y, accept([[4, C]]))
    // The same workout as before: only the undo list changes on this phone.
    write(x, (p) => patchOf(setOverride(p, day(1), A, today)))
    for (const engine of [y, x, y]) await engine.sync()
    for (const engine of [x, y])
      expect(planIn(engine)).toMatchObject({
        overrides: { [day(1)]: A, [day(4)]: C },
        adjustment: { acceptedAt: nowIso, replacedOverrides: { [day(4)]: null } },
      })
  })

  it('undoing leaves alone a past day another phone changed since', async () => {
    const [x, y] = await world({
      mode: 'rotation',
      overrides: { [day(-1)]: A, [day(2)]: B },
      adjustment: { acceptedAt: accepted, replacedOverrides: { [day(-1)]: null, [day(2)]: null } },
    })
    write(y, () => ({ overrides: { [day(-1)]: 'rest', [day(2)]: B, [day(4)]: A } }))
    write(x, (p) => patchOf(undoAdjustment(p, today)))
    for (const engine of [y, x, y]) await engine.sync()
    for (const engine of [x, y]) {
      expect(planIn(engine).overrides).toEqual({ [day(-1)]: 'rest', [day(4)]: A })
      expect(planIn(engine).adjustment).toBeNull()
    }
  })

  describe('deleting a workout Adjust ahead laid on a coming day', () => {
    const laid = {
      mode: 'rotation',
      overrides: { [day(1)]: A, [day(3)]: B },
      adjustment: { acceptedAt: accepted, replacedOverrides: { [day(1)]: null, [day(3)]: null } },
    }

    it('keeps a day set by hand on another phone off the undo list', async () => {
      const [x, y] = await world(laid)
      write(y, (p) => patchOf(setOverride(p, day(1), C, today)))
      write(x, (p) => clearRoutine(p, B, today))
      for (const engine of [y, x, y]) await engine.sync()
      for (const engine of [x, y]) {
        expect(planIn(engine).overrides).toEqual({ [day(1)]: C })
        expect(planIn(engine).adjustment).toBeNull()
      }
    })

    it('spares the adjustment another phone just accepted', async () => {
      const [x, y] = await world(laid)
      write(y, accept([[5, C]]))
      write(x, (p) => clearRoutine(p, B, today))
      for (const engine of [y, x, y]) await engine.sync()
      for (const engine of [x, y])
        expect(planIn(engine).adjustment).toMatchObject({
          acceptedAt: nowIso,
          replacedOverrides: { [day(5)]: null },
        })
    })
  })

  it('approving a proposal for Friday keeps the Tuesday set since', async () => {
    const [owner, other] = await world()
    const proposalId = id(80)
    owner.mutate('proposeChange', {
      id: proposalId,
      title: 'Pull on Friday',
      why: 'Friday is free.',
      citation: 'Owner preference',
      changes: [
        {
          name: 'editPlan',
          args: { id: USER, patch: planChanges(planIn(owner), friday(planIn(owner))) },
        },
      ],
    })
    write(owner, tuesday)
    owner.mutate('decideProposal', { id: proposalId, decision: 'approve' })
    await owner.sync()
    await other.sync()
    for (const engine of [owner, other])
      expect(planIn(engine)).toMatchObject({ week: { tue: A, fri: B } })
  })
})

it('the wire schema says that a named map needs a key', () => {
  const { properties } = z.toJSONSchema(planEditPatch, { io: 'input' })
  for (const field of ['week', 'overrides', 'aims', 'dayMarks'])
    expect(properties?.[field], field).toMatchObject({
      minProperties: 1,
      description: expect.stringMatching(/^Only the /),
    })
})
