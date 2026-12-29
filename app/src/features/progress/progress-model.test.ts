import type { RowReader, TrainingRow, TrainingTable } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { NOW, setWeekdayRoutine, TODAY, withPlan } from '../plan/plan-fixtures.ts'
import { saveTodayWeighIn } from '../today/weigh-in-model.ts'
import {
  BENCH,
  history,
  newId,
  onDb,
  routine,
  SQUAT,
  withSettings,
} from '../train/train-fixtures.ts'
import { createProgressModel, type ProgressCtx, workoutDetail } from './progress-model.ts'

const ctx: ProgressCtx = { nowIso: NOW, today: TODAY, range: '3M', weeksBack: 0 }

function weighIn(
  engine: ReturnType<typeof onDb>['engine'],
  day: string,
  kg: number,
  source: 'manual' | 'health' = 'manual',
) {
  engine.mutate('setWeighIn', {
    id: newId(),
    day,
    load: { value: kg, unit: 'kg' },
    measuredAt: `${day}T07:00:00+01:00`,
    source,
    healthSampleId: source === 'health' ? `sample-${day}` : null,
  })
}

describe('progress model: body weight (A8 §1.1)', () => {
  it('a weigh-in typed offline appears in the chart model at once', () => {
    const { engine } = onDb()
    const model = createProgressModel()
    expect(model.build(engine.view(), ctx).body.dots).toEqual([])
    expect(saveTodayWeighIn(engine, '81.4', 'kg', ctx, { newId }).status).toBe('saved')
    const body = model.build(engine.view(), ctx).body
    expect(body.dots).toEqual([{ day: TODAY, value: 81.4 }])
    expect(body.last7).toEqual([
      { day: TODAY, date: '5 Dec 2026', value: '81.4 kg', health: false },
    ])
  })

  it('with no weigh-ins it says so plainly and has no NaN', () => {
    const { engine } = onDb()
    const body = createProgressModel().build(engine.view(), ctx).body
    expect(body).toMatchObject({
      dots: [],
      line: [],
      changes: [],
      needMore: 'Log 3 more weigh-ins to see a trend.',
      summary: 'Body weight chart, no weigh-ins in this range.',
    })
    expect(JSON.stringify(body)).not.toMatch(/NaN|undefined|Infinity/)
  })

  it('fewer than 3 weigh-ins draws dots only and counts the rest needed', () => {
    const { engine } = onDb()
    weighIn(engine, '2026-12-01', 82)
    weighIn(engine, '2026-12-03', 81, 'health')
    const body = createProgressModel().build(engine.view(), ctx).body
    expect(body.dots).toHaveLength(2)
    expect(body.line).toEqual([])
    expect(body.needMore).toBe('Log 1 more weigh-in to see a trend.')
    expect(body.summary).toBe(
      'Body weight chart, 2 weigh-ins: 82 kg on 1 Dec 2026 to 81 kg on 3 Dec 2026. Not enough for a trend yet.',
    )
    expect(body.last7.map((w) => [w.date, w.value, w.health])).toEqual([
      ['3 Dec 2026', '81 kg', true],
      ['1 Dec 2026', '82 kg', false],
    ])
  })

  it('the 7-day line, week and 30-day change read in the settings unit', () => {
    const s = withSettings(onDb(), {})
    s.engine.mutate('updateSettings', {
      id: s.engine.view().list('settings')[0]?.id,
      patch: { unit: 'lb' },
    })
    for (const [day, kg] of [
      ['2026-11-20', 82],
      ['2026-11-26', 82],
      ['2026-11-28', 81],
      ['2026-12-05', 80],
    ] as const)
      weighIn(s.engine, day, kg)
    const body = createProgressModel().build(s.engine.view(), ctx).body
    expect(body.unit).toBe('lb')
    expect(body.needMore).toBeNull()
    expect(body.line).toHaveLength(4)
    // Trend on 5 Dec is 80 (alone in its 7 days); on 28 Nov it is (82 + 81) / 2; on 20 Nov 82.
    expect(body.changes).toEqual([
      { label: 'Week', value: '−3.3 lb' },
      { label: '30 days', value: '−4.4 lb' },
    ])
    expect(body.why).toBe(
      'The line is the 7-day average: at each weigh-in, the mean of your weigh-ins in the 7 days up to that day.',
    )
    expect(body.summary).toMatch(/^Body weight chart, 3 months, 4 weigh-ins: 7-day average /)
  })

  it('the goal line and "toward your goal" text show when a goal is set', () => {
    const s = withSettings(onDb(), {})
    const id = s.engine.view().list('settings')[0]?.id
    s.engine.mutate('updateSettings', { id, patch: { goalWeight: { value: 78, unit: 'kg' } } })
    const model = createProgressModel()
    expect(model.build(s.engine.view(), ctx).body).toMatchObject({
      goal: 78,
      goalText: 'Your goal is 78 kg.',
    })
    for (const [day, kg] of [
      ['2026-12-01', 80],
      ['2026-12-02', 80],
      ['2026-12-03', 81],
    ] as const)
      weighIn(s.engine, day, kg)
    const body = model.build(s.engine.view(), ctx).body
    expect(body.goal).toBe(78)
    expect(body.goalText).toBe('2.3 kg to go toward your goal of 78 kg.')
    expect(body.summary).toMatch(/ Goal 78 kg\.$/)
    s.engine.mutate('updateSettings', {
      id,
      patch: { unit: 'lb', goalWeight: { value: 180, unit: 'lb' } },
    })
    const lb = model.build(s.engine.view(), ctx).body
    expect(lb.goal).toBe(180)
    expect(lb.goalText).toBe('2.9 lb to go toward your goal of 180 lb.')
  })

  it("a goal weight below today's is not shown to someone who turned weight loss off", () => {
    const s = withSettings(onDb(), {})
    const id = s.engine.view().list('settings')[0]?.id
    weighIn(s.engine, '2026-12-01', 80)
    const show = (value: number, noLossTargets: boolean) => {
      s.engine.mutate('updateSettings', { id, patch: { noLossTargets: false } })
      s.engine.mutate('updateSettings', { id, patch: { goalWeight: { value, unit: 'kg' } } })
      s.engine.mutate('updateSettings', { id, patch: { noLossTargets } })
      return createProgressModel().build(s.engine.view(), ctx).body.goal
    }
    expect(show(78, false)).toBe(78)
    expect(show(78, true)).toBeNull()
    expect(show(85, true)).toBe(85)
  })

  it('without a goal there is no goal line or text', () => {
    const { engine } = onDb()
    weighIn(engine, '2026-12-01', 80)
    expect(createProgressModel().build(engine.view(), ctx).body).toMatchObject({
      goal: null,
      goalText: null,
    })
  })

  it('range chips cut what is drawn, 3M by default, and All draws everything', () => {
    const { engine } = onDb()
    weighIn(engine, '2026-01-10', 90)
    weighIn(engine, '2026-11-20', 82)
    weighIn(engine, '2026-12-01', 81)
    const model = createProgressModel()
    expect(model.build(engine.view(), ctx).body.dots).toHaveLength(2)
    expect(model.build(engine.view(), { ...ctx, range: '1M' }).body.dots).toHaveLength(2)
    expect(model.build(engine.view(), { ...ctx, range: '1Y' }).body.dots).toHaveLength(3)
    expect(model.build(engine.view(), { ...ctx, range: 'All' }).body.dots).toHaveLength(3)
  })

  it('all-equal values produce no NaN', () => {
    const { engine } = onDb()
    for (const day of ['2026-12-01', '2026-12-02', '2026-12-03']) weighIn(engine, day, 80)
    const body = createProgressModel().build(engine.view(), ctx).body
    expect(JSON.stringify(body)).not.toMatch(/NaN|undefined|Infinity/)
  })
})

describe('progress model: training (A8 §1.2–1.3, §1.6)', () => {
  it('a weigh-in alone does not recompute your lifts', () => {
    const { engine } = onDb()
    history(engine, null, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], '2026-12-01')
    const model = createProgressModel()
    const first = model.build(engine.view(), ctx)
    weighIn(engine, '2026-12-02', 80)
    const second = model.build(engine.view(), ctx)
    expect(second.lifts).toBe(first.lifts)
    expect(second.strength).toBe(first.strength)
    expect(second.body).not.toBe(first.body)
    history(engine, null, [{ exerciseId: BENCH, kg: 80, reps: 5 }], '2026-12-03')
    const third = model.build(engine.view(), ctx)
    expect(third.lifts).not.toBe(first.lifts)
    expect(third.lifts.map((l) => l.name)).toEqual(['Barbell Full Squat', expect.any(String)])
  })

  it('your lifts read "Best: load" or reps, heaviest first, and strength trend shows change', () => {
    const { engine } = onDb()
    history(engine, null, [{ exerciseId: BENCH, kg: 80, reps: 5 }], '2026-11-20')
    history(engine, null, [{ exerciseId: BENCH, kg: 85, reps: 5 }], '2026-11-27')
    history(engine, null, [{ exerciseId: SQUAT, kg: 120, reps: 3 }], '2026-12-01')
    const view = createProgressModel().build(engine.view(), ctx)
    expect(view.lifts.map((l) => [l.name, l.best])).toEqual([
      ['Barbell Full Squat', 'Best: 120 kg total × 3'],
      ['Barbell Bench Press - Medium Grip', 'Best: 85 kg total × 5'],
    ])
    expect(view.strength).toHaveLength(1)
    expect(view.strength[0]).toMatchObject({
      exerciseId: BENCH,
      current: '99.2 kg',
      change: '+5.8 kg in 8 weeks',
    })
  })

  it('strength trend is empty without two estimates, so the section hides', () => {
    const { engine } = onDb()
    history(engine, null, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], '2026-12-01')
    expect(createProgressModel().build(engine.view(), ctx).strength).toEqual([])
  })

  it('history lists finished workouts newest first with time, sets, volume and PRs', () => {
    const { engine } = onDb()
    const older = history(engine, null, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], '2026-11-20')
    const newer = history(
      engine,
      null,
      [
        { exerciseId: SQUAT, kg: 110, reps: 5 },
        { exerciseId: SQUAT, kg: 100, reps: 5 },
      ],
      '2026-12-01',
    )
    const { history: list } = createProgressModel().build(engine.view(), ctx)
    expect(list.total).toBe(2)
    expect(list.recent.map((w) => w.id)).toEqual([newer, older])
    expect(list.recent[0]).toMatchObject({
      title: 'Before',
      date: '1 Dec 2026',
      detail: '1 h · 2 working sets · 1050 kg',
      spokenDetail: '1 hour, 2 working sets, 1050 kilograms',
      prs: '1 PR',
    })
    expect(list.recent[1]?.prs).toBeNull()
  })

  it('weekly volume counts primary 1 and secondary ½ in the settings week, with planned beside it', () => {
    const s = withPlan(onDb(), { mode: 'week' })
    const { routineId } = routine(s.engine, [{ exerciseId: BENCH, sets: 4 }])
    expect(setWeekdayRoutine(s.engine, 'sat', routineId, ctx).status).toBe('saved')
    history(
      s.engine,
      null,
      [
        { exerciseId: BENCH, kg: 80, reps: 5 },
        { exerciseId: BENCH, kg: 80, reps: 5 },
        { exerciseId: BENCH, kg: 80, reps: 5 },
      ],
      TODAY,
    )
    // Sunday 29 Nov is in last Monday-week, not this one.
    history(s.engine, null, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], '2026-11-29')
    const model = createProgressModel()
    const volume = model.build(s.engine.view(), ctx).volume
    expect(volume.title).toBe('This week')
    expect(volume.canGoForward).toBe(false)
    expect(volume.canGoBack).toBe(true)
    const chest = volume.rows.find((r) => r.muscle === 'chest')
    expect(chest).toMatchObject({
      done: '3 sets',
      planned: '4 planned',
      percent: '75%',
      fill: 0.75,
    })
    expect(volume.rows.find((r) => r.muscle === 'triceps')).toMatchObject({
      done: '≈1.5 sets',
      planned: '2 planned',
      percent: '75%',
    })
    expect(volume.rows.some((r) => r.muscle === 'quads')).toBe(false)

    const last = model.build(s.engine.view(), { ...ctx, weeksBack: 1 }).volume
    expect(last.title).toBe('Last week')
    expect(last.rows.map((r) => r.muscle)).toContain('quads')
    expect(last.rows.every((r) => r.planned === null && r.percent === null)).toBe(true)
    expect(last.canGoForward).toBe(true)
    expect(last.canGoBack).toBe(false)
  })

  it('a UTC-stamped workout is placed on its device local day for the earliest week', () => {
    const s = withPlan(onDb(), { mode: 'week' })
    // 23:30 UTC on Sunday 29 Nov is Monday 30 Nov at +01:00, so it is inside the shown week.
    s.engine.mutate('startWorkout', {
      id: newId(),
      routineId: null,
      startedAt: '2026-11-29T23:30:00.000Z',
      endedAt: null,
      name: 'Agent',
      note: null,
    })
    expect(createProgressModel().build(s.engine.view(), ctx).volume.canGoBack).toBe(false)
  })

  it('weekly volume percent is real past the plan while the bar is capped at full', () => {
    const s = withPlan(onDb(), { mode: 'week' })
    const { routineId } = routine(s.engine, [{ exerciseId: BENCH, sets: 2 }])
    setWeekdayRoutine(s.engine, 'sat', routineId, ctx)
    history(
      s.engine,
      null,
      [1, 2, 3].map(() => ({ exerciseId: BENCH, kg: 80, reps: 5 })),
      TODAY,
    )
    const chest = createProgressModel()
      .build(s.engine.view(), ctx)
      .volume.rows.find((r) => r.muscle === 'chest')
    expect(chest).toMatchObject({ percent: '150%', fill: 1 })
  })

  it('a sunday week start moves the week edge', () => {
    const s = withSettings(onDb(), {})
    s.engine.mutate('updateSettings', {
      id: s.engine.view().list('settings')[0]?.id,
      patch: { weekStart: 'sunday' },
    })
    history(s.engine, null, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], '2026-11-29')
    const volume = createProgressModel().build(s.engine.view(), ctx).volume
    expect(volume.rows.map((r) => r.muscle)).toContain('quads')
  })

  it('an empty week explains itself', () => {
    const { engine } = onDb()
    const volume = createProgressModel().build(engine.view(), ctx).volume
    expect(volume.rows).toEqual([])
    expect(volume.empty).toBe('No working sets this week.')
    expect(volume.canGoBack).toBe(false)
  })

  it('balance ranks muscles by their share of the last 4 weeks of sets', () => {
    const { engine } = onDb()
    history(
      engine,
      null,
      [
        { exerciseId: BENCH, kg: 80, reps: 5 },
        { exerciseId: BENCH, kg: 80, reps: 5 },
      ],
      '2026-12-01',
    )
    const balance = createProgressModel().build(engine.view(), ctx).balance
    expect(balance.rows.map((r) => [r.label, r.share, r.sets])).toEqual([
      ['Chest', '50%', '2 sets'],
      ['Shoulders', '25%', '1 set'],
      ['Triceps', '25%', '1 set'],
    ])
    expect(balance.rows[0]?.fill).toBe(1)
    expect(balance.rows[1]?.fill).toBe(0.5)
    expect(balance.ratios).toEqual([])
    expect(balance.lead).toBe('sets')
  })

  it('overhead-only ratios keep the share-of-sets view and show beside it', () => {
    const { engine } = onDb()
    history(
      engine,
      null,
      [
        { exerciseId: BENCH, kg: 100, reps: 1 },
        { exerciseId: 'Standing_Military_Press', kg: 60, reps: 1 },
      ],
      '2026-12-01',
    )
    const balance = createProgressModel().build(engine.view(), ctx).balance
    expect(balance.lead).toBe('sets')
    expect(balance.rows.length).toBeGreaterThan(0)
    expect(balance.ratios.map((r) => [r.title, r.value, r.band])).toEqual([
      ['Overhead press ÷ bench press', '0.6', 'No range'],
    ])
  })

  it('strength balance shows ratios with their band in words and the rule to explain them', () => {
    const { engine } = onDb()
    const model = createProgressModel()
    history(
      engine,
      null,
      [
        { exerciseId: BENCH, kg: 100, reps: 1 },
        { exerciseId: 'Bent_Over_Barbell_Row', kg: 70, reps: 1 },
        { exerciseId: SQUAT, kg: 140, reps: 1 },
        { exerciseId: 'Pullups', kg: 10, reps: 1 },
      ],
      '2026-12-01',
    )
    const before = model.build(engine.view(), ctx).balance
    expect(before.lead).toBe('ratios')
    expect(before.ratios.map((r) => [r.title, r.value, r.band, r.rule])).toEqual([
      ['Bench press ÷ row', '1.43', 'Unusual', 'balance-bench-row'],
      ['Bench press ÷ squat', '0.71', 'Balanced', 'balance-bench-squat'],
    ])
    expect(before.ratios[0]?.text).toBe(
      "Bench press ÷ row: 1.43. Unusual compared with the app's range of 0.85 to 1.2 (above it; drawn from elite athletes).",
    )
    expect(before.ratios[0]?.spoken).toBe(
      "Bench press divided by row: 1.43. Unusual compared with the app's range of 0.85 to 1.2 (above it; drawn from elite athletes).",
    )
    expect(before.ratios[0]?.basis).toBe(
      'Barbell Bench Press - Medium Grip: 100 kg; Bent Over Barbell Row: 70 kg',
    )
    weighIn(engine, '2026-12-03', 70)
    expect(model.build(engine.view(), ctx).balance.ratios.map((r) => r.id)).not.toContain(
      'bench-pullup',
    )
    weighIn(engine, '2026-11-30', 90)
    const after = model.build(engine.view(), ctx).balance
    expect(after.ratios.find((r) => r.id === 'bench-pullup')).toMatchObject({
      value: '1',
      band: 'Balanced',
    })
    expect(JSON.stringify(after)).not.toMatch(/NaN|undefined|Infinity|weak/i)
  })
})

describe('workout detail', () => {
  it('lists each exercise with its sets as load × reps and the PRs', () => {
    const { engine } = onDb()
    history(engine, null, [{ exerciseId: SQUAT, kg: 100, reps: 5 }], '2026-11-20')
    const id = history(
      engine,
      null,
      [
        { exerciseId: SQUAT, kg: 110, reps: 5 },
        { exerciseId: BENCH, kg: 80, reps: 8 },
      ],
      '2026-12-01',
    )
    const detail = workoutDetail(engine.view(), id, 'kg')
    if (detail === null) throw new Error('missing')
    expect(detail).toMatchObject({
      title: 'Before',
      date: '1 Dec 2026',
      detail: '1 h · 2 working sets · 1190 kg',
      spokenDetail: '1 hour, 2 working sets, 1190 kilograms',
      note: null,
    })
    const ids = engine
      .view()
      .list('sets')
      .filter((row) => row.workoutId === id)
      .map((row) => row.id)
    expect(detail.exercises).toEqual([
      {
        exerciseId: SQUAT,
        name: 'Barbell Full Squat',
        sets: ['110 kg total × 5'],
        spokenSets: ['110 kilograms total, 5 reps'],
        setIds: [ids[0]],
      },
      {
        exerciseId: BENCH,
        name: 'Barbell Bench Press - Medium Grip',
        sets: ['80 kg total × 8'],
        spokenSets: ['80 kilograms total, 8 reps'],
        setIds: [ids[1]],
      },
    ])
    expect(detail.prList).toContain('Barbell Full Squat: heaviest load')
    expect(workoutDetail(engine.view(), newId(), 'kg')).toBeNull()

    // Step 3d: a set logged on a selectorized machine reads as its stack number, unconverted.
    const station = newId()
    engine.mutate('createStation', {
      id: station,
      name: 'Chest press',
      maker: null,
      model: null,
      equipment: 'machine',
      exerciseIds: [BENCH],
      loadConvention: 'total',
      machineModelId: 'cybex:20000',
    })
    engine.mutate('updateSet', { id: String(ids[1]), patch: { stationId: station } })
    const onMachine = workoutDetail(engine.view(), id, 'lb')?.exercises[1]
    expect(onMachine?.sets).toEqual(['Stack 80 × 8'])
    expect(onMachine?.spokenSets).toEqual(['stack 80, 8 reps'])
    expect(detail.inProgress).toBe(false)
  })

  it('a workout that is open again (Undo finish) shows as in progress, not for correction', () => {
    const { engine } = onDb()
    const id = history(engine, null, [{ exerciseId: SQUAT, kg: 110, reps: 5 }], '2026-12-01')
    engine.mutate('updateWorkout', { id, patch: { endedAt: null } })
    expect(workoutDetail(engine.view(), id, 'kg')?.inProgress).toBe(true)
  })
})

/** A RowReader over plain rows, for the size test (the engine would take minutes to fill). */
function rowsReader(rows: Partial<Record<TrainingTable, TrainingRow[]>>): RowReader {
  const list = (table: TrainingTable) => rows[table] ?? []
  return {
    list,
    read: (table, id) => list(table).find((r) => r.id === id),
    readArchived: (table, id) => list(table).find((r) => r.id === id),
  }
}

describe('progress model size', () => {
  it('progress model over 2000 synthetic workouts builds within the time budget', () => {
    const workouts: TrainingRow[] = []
    const sets: TrainingRow[] = []
    const lifts = [SQUAT, BENCH, 'Barbell_Deadlift', 'Barbell_Curl', 'Pullups']
    const start = Date.parse('2021-01-01T18:00:00+01:00')
    for (let w = 0; w < 2000; w++) {
      const startedAt = new Date(start + w * 86_400_000).toISOString()
      const endedAt = new Date(start + w * 86_400_000 + 3_600_000).toISOString()
      const id = newId()
      workouts.push({ id, routineId: null, startedAt, endedAt, name: null, note: null })
      for (let i = 0; i < 10; i++) {
        sets.push({
          id: newId(),
          workoutId: id,
          position: i,
          exerciseId: lifts[(w + i) % lifts.length] as string,
          kind: i === 0 ? 'warmup' : 'working',
          load: { value: 60 + (w % 40), unit: 'kg' },
          reps: 5 + (i % 3),
          rir: null,
          completedAt: startedAt,
          parentId: null,
          side: null,
          group: null,
          stationId: null,
        })
      }
    }
    const weighIns: TrainingRow[] = Array.from({ length: 1000 }, (_, i) => ({
      id: newId(),
      day: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
      load: { value: 80 + (i % 5), unit: 'kg' },
      measuredAt: new Date(start + i * 86_400_000).toISOString(),
      source: 'manual',
      healthSampleId: null,
    }))
    const reader = rowsReader({ workouts, sets, weigh_ins: weighIns })
    const model = createProgressModel()
    const began = performance.now()
    const view = model.build(reader, { ...ctx, nowIso: '2026-06-24T20:00:00.000+01:00' })
    const firstMs = performance.now() - began
    expect(view.history.total).toBe(2000)
    expect(view.lifts.length).toBeGreaterThan(0)
    // Budget: the first build of a large history stays under half a second under Node.
    expect(firstMs).toBeLessThan(500)
    const again = performance.now()
    model.build(reader, { ...ctx, nowIso: '2026-06-24T20:00:00.000+01:00', range: '1Y' })
    // A range change reuses the training sections.
    expect(performance.now() - again).toBeLessThan(100)
  })
})
