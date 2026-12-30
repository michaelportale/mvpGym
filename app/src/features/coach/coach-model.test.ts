import type { RowReader } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { withPlan } from '../plan/plan-fixtures.ts'
import { planOf } from '../plan/schedule-model.ts'
import {
  BENCH,
  onDb as bare,
  CURL,
  newId,
  routine,
  type Session,
  SQUAT,
  withSettings,
} from '../train/train-fixtures.ts'
import {
  coachCards,
  decide,
  pendingProposals,
  proposalCards,
  readinessCards,
} from './coach-model.ts'

// The fixture clock reads 5 December 2026; a session cannot be logged after it.
const CTX = { today: '2026-11-25', nowIso: '2026-11-25T12:00:00.000+00:00', offsetMinutes: 0 }
/** When proposals are read: the day the fixture clock makes them. */
const NOW = '2026-12-05T20:00:00.000Z'
const onDb = () => withSettings(bare(), {})

function run(s: Session, day: string, km: number) {
  s.engine.mutate('logCardioSession', {
    id: newId(),
    source: 'manual',
    sport: 'run',
    startedAt: `${day}T07:00:00.000+00:00`,
    endedAt: `${day}T08:00:00.000+00:00`,
    durationS: 3600,
    distanceM: km * 1000,
  })
}
function propose(s: Session, changes: unknown[], extra: Record<string, unknown> = {}) {
  const id = newId()
  s.engine.mutate('proposeChange', {
    id,
    title: 'Rename the leg day',
    why: 'Two leg days need different names.',
    citation: 'Owner preference',
    changes,
    ...extra,
  })
  return id
}
const names = (s: Session) =>
  s.engine
    .view()
    .list('routines')
    .map((row) => row.name)
    .sort()

describe('coach on the phone (step 8)', () => {
  it('shows nothing on a quiet account', () => {
    const s = onDb()
    expect(coachCards(s.engine.view(), CTX)).toEqual([])
    expect(proposalCards(s.engine.view(), NOW)).toEqual({ pending: [], decided: [] })
  })

  it('words a suggestion with its numbers and its evidence tag', () => {
    const s = onDb()
    // Weeks of 20, 20 and 21 km, then 27 km by Wednesday of this one.
    for (const day of ['2026-11-03', '2026-11-10']) run(s, day, 20)
    run(s, '2026-11-17', 21)
    run(s, '2026-11-23', 14)
    run(s, '2026-11-25', 13)
    const [card] = coachCards(s.engine.view(), CTX)
    expect(card).toMatchObject({
      id: 'load-spike:week',
      title: 'This week’s running is a big jump',
    })
    expect(card?.reason).toContain('27.0 km')
    expect(card?.sources[0]).toMatch(/^Observed, not tested: /)
    // A lb account reads miles, as on the running plan.
    s.engine.mutate('updateSettings', {
      id: String(s.engine.view().list('settings')[0]?.id),
      patch: { unit: 'lb' },
    })
    expect(coachCards(s.engine.view(), CTX)[0]?.reason).toContain('16.8 mi')
    // The readiness card shows only what HRV and sleep fire, and nothing without a plan today.
    expect(readinessCards(s.engine.view(), CTX, { hrv: 'below', sleepHours: 5 })).toEqual([])
  })

  it('lists a pending proposal with each change in words', () => {
    const s = onDb()
    const legs = routine(s.engine, [], 'Legs').routineId
    const id = propose(s, [
      { name: 'updateRoutine', args: { id: legs, patch: { name: 'Legs A' } } },
      { name: 'createRoutine', args: { id: newId(), name: 'Push', note: null } },
      { name: 'deleteRoutine', args: { id: legs } },
    ])
    const { pending, decided } = proposalCards(s.engine.view(), NOW)
    expect(decided).toEqual([])
    expect(pending).toEqual([
      {
        id,
        title: 'Rename the leg day',
        why: 'Two leg days need different names.',
        citation: 'Owner preference',
        status: 'pending',
        version: null,
        changes: [
          'Routine deletion: Legs',
          'Routine edit: Legs · Name: Legs A (was Legs)',
          'New routine: Push · Note: none',
        ],
        deletes: true,
        blocked: null,
      },
    ])
    expect(pendingProposals(s.engine.view(), NOW)).toBe(1)
    expect(names(s)).toEqual(['Legs'])
  })

  it('declining applies nothing; approving applies every change', () => {
    const s = onDb()
    const legs = routine(s.engine, [], 'Legs').routineId
    const change = { name: 'updateRoutine', args: { id: legs, patch: { name: 'Legs A' } } }
    const first = propose(s, [change])
    expect(decide(s.engine, first, 'decline')).toEqual({ status: 'done' })
    expect(names(s)).toEqual(['Legs'])
    expect(proposalCards(s.engine.view(), NOW).decided.map((p) => p.status)).toEqual(['declined'])

    const second = propose(s, [
      change,
      { name: 'createRoutine', args: { id: newId(), name: 'Push', note: null } },
    ])
    expect(decide(s.engine, second, 'approve')).toEqual({ status: 'done' })
    expect(names(s)).toEqual(['Legs A', 'Push'])
    expect(pendingProposals(s.engine.view(), NOW)).toBe(0)
    // Decided once: a second answer is refused and changes nothing.
    expect(decide(s.engine, second, 'decline').status).toBe('failed')
    expect(names(s)).toEqual(['Legs A', 'Push'])
  })

  it('an approval that no longer fits applies nothing and stays pending', () => {
    const s = onDb()
    const legs = routine(s.engine, [], 'Legs').routineId
    const gone = routine(s.engine, [], 'Old').routineId
    const id = propose(s, [
      { name: 'updateRoutine', args: { id: legs, patch: { name: 'Legs A' } } },
      { name: 'updateRoutine', args: { id: gone, patch: { name: 'Older' } } },
    ])
    s.engine.mutate('deleteRoutine', { id: gone })
    const result = decide(s.engine, id, 'approve')
    const why =
      'Your data changed after this was written, so it can no longer be approved. Ask for a new one.'
    expect(result).toEqual({ status: 'failed', message: `${why} Nothing was applied.` })
    expect(names(s)).toEqual(['Legs'])
    // Still there to decline, but no longer counted as waiting for an answer.
    expect(proposalCards(s.engine.view(), NOW).pending[0]?.blocked).toBe(why)
    expect(pendingProposals(s.engine.view(), NOW)).toBe(0)
    const old = proposalCards(s.engine.view(), '2027-01-05T00:00:00.000Z').pending[0]
    expect(old?.blocked).toMatch(/14 days/)
  })

  it('says why a change that is not allowed was refused', () => {
    const s = onDb()
    const settings = String(s.engine.view().list('settings')[0]?.id)
    s.engine.mutate('updateSettings', { id: settings, patch: { noLossTargets: true } })
    const goal = { id: newId(), kind: 'lose', ratePctPerWeek: -0.5 }
    const id = propose(s, [{ name: 'createGoal', args: goal }])
    expect(proposalCards(s.engine.view(), NOW).pending[0]?.blocked).toBe(
      'Weight-loss targets are turned off in About you.',
    )
    expect(decide(s.engine, id, 'approve')).toEqual({
      status: 'failed',
      message: 'Weight-loss targets are turned off in About you. Nothing was applied.',
    })
  })

  it('says what a deletion takes with it', () => {
    const s = onDb()
    const legs = routine(s.engine, [{ exerciseId: BENCH }, { exerciseId: BENCH }], 'Legs').routineId
    const item = String(s.engine.view().list('routine_items')[0]?.id)
    propose(s, [
      { name: 'deleteRoutineItem', args: { id: item } },
      { name: 'deleteRoutine', args: { id: legs } },
    ])
    const [first, second] = proposalCards(s.engine.view(), NOW).pending[0]?.changes ?? []
    expect(first).toMatch(/^Exercise removed from a routine: Barbell Bench Press.* in Legs$/)
    // The first change already took one of the two.
    expect(second).toBe('Routine deletion: Legs · with its 1 exercise')
  })

  it('numbers a set as the workout screen does, and dates an older workout by its year', () => {
    const s = onDb()
    const start = { routineId: null, startedAt: '2023-12-04T10:00:00.000Z', endedAt: null }
    const workoutId = newId()
    s.engine.mutate('startWorkout', { id: workoutId, ...start, name: null, note: null } as never)
    let position = 0
    const log = (exerciseId: string, extra: object = {}) => {
      const set = { id: newId(), workoutId, position: position++, exerciseId, reps: 5, rir: null }
      const load = { value: 100, unit: 'kg' }
      s.engine.mutate('logSet', {
        ...set,
        kind: 'working',
        load,
        completedAt: null,
        ...extra,
      } as never)
      return set.id
    }
    const squat = 'Barbell_Squat'
    const bench = log(BENCH)
    const warmup = log(squat, { kind: 'warmup' })
    const first = log(squat)
    const second = log(squat)
    const drop = log(squat, { kind: 'drop', parentId: second })
    const again = log(BENCH)
    const line = (id: string) => {
      const proposal = propose(s, [{ name: 'deleteSet', args: { id } }])
      const card = proposalCards(s.engine.view(), NOW).pending.find((p) => p.id === proposal)
      return card?.changes[0]?.replace(/^Set deletion: [^,]+, /, '')
    }
    const rest = '100 kg, 5 reps, Mon 4 Dec 2023'
    expect(line(warmup)).toBe(`warm-up 1, ${rest}`)
    expect(line(first)).toBe(`set 1, ${rest}`)
    expect(line(drop)).toBe(`set 2, drop 1, ${rest}`)
    // The same exercise twice in one workout starts again at set 1.
    expect(line(bench)).toBe(`set 1 of exercise 1, ${rest}`)
    expect(line(again)).toBe(`set 1 of exercise 3, ${rest}`)
  })

  it('an answered change still says which set or exercise it was about', () => {
    const s = onDb()
    routine(s.engine, [{ exerciseId: BENCH }], 'Legs')
    const item = String(s.engine.view().list('routine_items')[0]?.id)
    const workoutId = newId()
    const startedAt = '2026-12-04T10:00:00.000Z'
    const start = { id: workoutId, routineId: null, startedAt, endedAt: null }
    s.engine.mutate('startWorkout', { ...start, name: null, note: null } as never)
    const set = newId()
    s.engine.mutate('logSet', {
      id: set,
      workoutId,
      position: 0,
      exerciseId: BENCH,
      kind: 'working',
      load: { value: 100, unit: 'kg' },
      reps: 8,
      rir: null,
      completedAt: null,
    } as never)
    const answered = (name: string, args: object, decision: 'approve' | 'decline') => {
      const id = propose(s, [{ name, args }])
      expect(decide(s.engine, id, decision)).toEqual({ status: 'done' })
      return proposalCards(s.engine.view(), NOW).decided.find((p) => p.id === id)?.changes[0]
    }
    // The set's own weight and reps are left out: they may have changed again since.
    const edit = { id: set, patch: { reps: 10 } }
    const said = /^Set edit, 10 reps: Barbell Bench Press[^,]*, set 1, Fri 4 Dec · Reps: 10$/
    expect(answered('updateSet', edit, 'decline')).toMatch(said)
    expect(answered('updateSet', edit, 'approve')).toMatch(said)
    expect(
      answered('updateRoutineItem', { id: item, patch: { targetSets: 8 } }, 'approve'),
    ).toMatch(/^Routine exercise edit: Barbell Bench Press.* in Legs · Sets: 8$/)
    // Gone from the phone's lists, but still known by name and day.
    expect(answered('deleteSet', { id: set }, 'approve')).toMatch(
      /^Set deletion: Barbell Bench Press[^,]*, a set, Fri 4 Dec$/,
    )
  })

  it('an approved swap is not named after the exercise it brought in', () => {
    const s = onDb()
    routine(s.engine, [{ exerciseId: BENCH }], 'Legs')
    const item = String(s.engine.view().list('routine_items')[0]?.id)
    const patch = { exerciseId: 'Barbell_Squat' }
    const id = propose(s, [{ name: 'updateRoutineItem', args: { id: item, patch } }])
    expect(decide(s.engine, id, 'approve')).toEqual({ status: 'done' })
    const card = proposalCards(s.engine.view(), NOW).decided.find((p) => p.id === id)
    expect(card?.changes[0]).toBe('Routine exercise edit · Exercise: Barbell Squat')
  })

  it('names what a change adds once', () => {
    const s = onDb()
    const { routineId } = routine(s.engine, [{ exerciseId: BENCH }], 'Legs')
    const { id: _, ...item } = s.engine.view().list('routine_items')[0] ?? { id: '' }
    propose(s, [{ name: 'addRoutineItem', args: { ...item, id: newId(), position: 1 } }])
    const [line] = proposalCards(s.engine.view(), NOW).pending[0]?.changes ?? []
    expect(line).toMatch(/^Exercise added to a routine: Barbell Bench Press[^:]* · Routine: Legs/)
    expect(routineId).toBeDefined()
  })

  it('shows what approving really does: what it touches, fills in, clears and leaves alone', () => {
    const s = onDb()
    const line = (name: string, args: Record<string, unknown>) => {
      const id = propose(s, [{ name, args }])
      const card = proposalCards(s.engine.view(), NOW).pending.find((p) => p.id === id)
      return card?.changes[0]
    }
    const settings = String(s.engine.view().list('settings')[0]?.id)
    const day = '2026-12-04'
    // Capitals in an id name the same row.
    const legs = routine(s.engine, [{ exerciseId: BENCH }], 'Legs').routineId
    expect(line('deleteRoutine', { id: legs.toUpperCase() })).toBe(
      'Routine deletion: Legs · with its 1 exercise',
    )
    const item = String(s.engine.view().list('routine_items')[0]?.id)
    expect(line('updateRoutineItem', { id: item, patch: { targetSets: 8 } })).toMatch(
      /^Routine exercise edit: Barbell Bench Press.* in Legs · Sets: 8 \(was \d\)$/,
    )
    expect(line('updateRoutineItem', { id: item, patch: { note: null } })).toMatch(
      /· changes nothing$/,
    )
    // A target left out of the patch is cleared, and the owner must see that.
    const target = { id: settings, dayType: 'training' }
    s.engine.mutate('setNutritionTarget', { ...target, field: 'kcal', value: 2500 })
    s.engine.mutate('setNutritionTarget', { ...target, field: 'proteinG', value: 150 })
    const patch = { nutritionTargets: { training: { kcal: 2600 }, rest: {} } }
    const targets = line('updateSettings', { id: settings, patch })
    expect(targets).toContain('Training day calories: 2600 kcal (was 2500 kcal)')
    expect(targets).toContain('Training day protein: none (was 150 g)')
    // A value the schema fills in is not "none" before.
    expect(line('updateSettings', { id: settings, patch: { weekStart: 'sunday' } })).toContain(
      'Week starts on: Sunday (was Monday)',
    )
    // Only the measurement it writes.
    const measured = (values: object) => ({ id: newId(), day, unit: 'cm', values })
    s.engine.mutate('setMeasurement', measured({ waist: 80, hips: 95 }) as never)
    expect(line('setMeasurement', measured({ waist: 79 }))).toBe(
      'Measurement: Fri 4 Dec · Waist: 79 cm (was 80 cm)',
    )
    // A main goal takes that from the one that has it.
    const goal = (kind: string) => ({ id: newId(), kind, primary: true, eventDate: '2027-06-01' })
    s.engine.mutate('createGoal', goal('marathon') as never)
    expect(line('createGoal', goal('half'))).toMatch(
      /also changes Marathon, Tue 1 Jun 2027: Main goal: no \(was yes\)$/,
    )
    // A Health weigh-in never replaces a typed one.
    const weighed = (value: number, source: string) => ({
      id: newId(),
      day,
      load: { value, unit: 'kg' },
      measuredAt: `${day}T07:00:00.000Z`,
      source,
      ...(source === 'health' ? { healthSampleId: 'sample' } : {}),
    })
    s.engine.mutate('setWeighIn', weighed(80, 'manual') as never)
    expect(line('setWeighIn', weighed(70, 'health'))).toMatch(/· changes nothing$/)
  })

  it('reads the same once answered, down to single targets and ticks', () => {
    const s = onDb()
    const settings = String(s.engine.view().list('settings')[0]?.id)
    const both = (name: string, args: object) => {
      const id = propose(s, [{ name, args }])
      const { pending } = proposalCards(s.engine.view(), NOW)
      const waiting = pending.find((p) => p.id === id)?.changes[0]
      expect(decide(s.engine, id, 'decline')).toEqual({ status: 'done' })
      const { decided } = proposalCards(s.engine.view(), NOW)
      return [waiting, decided.find((p) => p.id === id)?.changes[0]]
    }
    const target = { id: settings, dayType: 'training', field: 'proteinG', value: 150 }
    expect(both('setNutritionTarget', target)).toEqual([
      'Nutrition target · Training day protein: 150 g',
      'Nutrition target · Training day protein: 150 g',
    ])
    const patch = { nutritionTargets: { training: { kcal: 2600 }, rest: {} } }
    expect(both('updateSettings', { id: settings, patch })[1]).toBe(
      'Settings change · Training day calories: 2600 kcal · Training day protein: none · Training day fiber: none · Rest day targets: none',
    )
    // Leaving a target out clears it, so the answered card says so too.
    expect(both('updateSettings', { id: settings, patch: { nutritionTargets: {} } })[1]).toBe(
      'Settings change · Training day targets: none · Rest day targets: none',
    )
    const legs = routine(s.engine, [], 'Legs').routineId
    expect(both('updateRoutine', { id: legs, patch: { name: 'Legs A' } })[1]).toBe(
      'Routine edit: Legs · Name: Legs A',
    )
    const supplementId = newId()
    s.engine.mutate('createSupplement', { id: supplementId, name: 'Creatine' })
    const tick = { id: newId(), day: '2026-12-04', supplementId, taken: true }
    expect(both('setSupplementTick', tick)).toEqual([
      'Supplement tick: Fri 4 Dec · Creatine taken: yes',
      'Supplement tick: Fri 4 Dec · Creatine taken: yes',
    ])
    s.engine.mutate('setSupplementTick', tick)
    expect(both('setSupplementTick', { ...tick, taken: false })[0]).toBe(
      'Supplement tick: Fri 4 Dec · Creatine taken: no (was yes)',
    )
  })

  it('still opens with a change from a newer app that it cannot read', () => {
    const s = onDb()
    const legs = routine(s.engine, [], 'Legs').routineId
    propose(s, [{ name: 'deleteRoutine', args: { id: legs } }])
    const view = s.engine.view()
    const newer = {
      ...view,
      read: view.read.bind(view),
      readArchived: view.readArchived.bind(view),
      list: (table: Parameters<RowReader['list']>[0]) =>
        view
          .list(table)
          .map((row) =>
            table === 'proposals'
              ? { ...row, changes: [{ name: 'setDayPlan', args: { day: 'mon', restLoad: 2 } }] }
              : row,
          ),
    }
    expect(proposalCards(newer, NOW).pending[0]?.changes).toEqual(['A change: mon · Rest load: 2'])
  })

  it('names the workout a set belongs to, also one the same proposal starts', () => {
    const s = onDb()
    const workout = { id: newId(), routineId: null, endedAt: null, name: null, note: null }
    const started = { ...workout, startedAt: '2026-12-04T10:00:00.000Z' }
    s.engine.mutate('startWorkout', started as never)
    const set = (workoutId: string) => ({
      name: 'logSet',
      args: {
        id: newId(),
        workoutId,
        position: 0,
        exerciseId: BENCH,
        kind: 'working',
        load: { value: 100, unit: 'kg' },
        reps: 5,
        rir: null,
        completedAt: null,
      },
    })
    const other = { ...started, id: newId() }
    propose(s, [set(workout.id), { name: 'startWorkout', args: other }, set(other.id)])
    const [first, , last] = proposalCards(s.engine.view(), NOW).pending[0]?.changes ?? []
    expect(first?.split(' · ')).toContain('Workout: Fri 4 Dec')
    expect(last?.split(' · ')).toContain('Workout: the one added here')
  })

  it('shows two values that differ even when their words would not', () => {
    const s = onDb()
    const start = { id: newId(), routineId: null, endedAt: null, name: null, note: null }
    s.engine.mutate('startWorkout', { ...start, startedAt: '2026-12-04T10:00:00.000Z' } as never)
    const patch = { startedAt: '2026-12-04T10:00:00.500Z' }
    propose(s, [{ name: 'updateWorkout', args: { id: start.id, patch } }])
    expect(proposalCards(s.engine.view(), NOW).pending[0]?.changes[0]).toContain(
      'Start: 2026-12-04T10:00:00.500Z (was 2026-12-04T10:00:00.000Z)',
    )
  })

  it('a newer version takes the place of the one it replaces', () => {
    const s = onDb()
    const legs = routine(s.engine, [], 'Legs').routineId
    const change = { name: 'updateRoutine', args: { id: legs, patch: { name: 'Legs A' } } }
    const first = propose(s, [change])
    propose(s, [change], { supersedes: first })
    const { pending, decided } = proposalCards(s.engine.view(), NOW)
    expect(pending.map((p) => p.version)).toEqual(['Version 2'])
    expect(decided).toEqual([])
  })
})

describe('a proposed superset in words', () => {
  const bench = 'Barbell Bench Press - Medium Grip'
  const curl = 'Barbell Curl'
  const squat = 'Barbell Full Squat'
  /** A routine of bench, curl and squat, in the given supersets. */
  function day(...groups: (string | null)[]) {
    const s = onDb()
    const items = [BENCH, CURL, SQUAT].map((exerciseId, i) => ({
      exerciseId,
      group: groups[i] ?? null,
    }))
    const { routineId, itemIds } = routine(s.engine, items, 'Push')
    return { ...s, routineId, ids: itemIds as [string, string, string] }
  }
  const edit = (id: string, patch: object) => ({ name: 'updateRoutineItem', args: { id, patch } })
  /** The superset part of each line, in the changes' order. */
  const parts = (lines: string[] | undefined) =>
    lines?.map((line) => line.split(' · ').find((part) => part.startsWith('Superset')))
  const waiting = (s: Session, changes: unknown[]) => {
    const id = propose(s, changes)
    return parts(proposalCards(s.engine.view(), NOW).pending.find((p) => p.id === id)?.changes)
  }
  const answered = (s: Session, changes: unknown[], decision: 'approve' | 'decline') => {
    const id = propose(s, changes)
    expect(decide(s.engine, id, decision)).toEqual({ status: 'done' })
    return parts(proposalCards(s.engine.view(), NOW).decided.find((p) => p.id === id)?.changes)
  }

  it('names the exercises a new one groups, whichever change comes first', () => {
    const s = day()
    const [a, b, c] = s.ids
    expect(waiting(s, [edit(a, { group: 'g' }), edit(b, { group: 'g' })])).toEqual([
      `Superset: with ${curl}`,
      `Superset: with ${bench}`,
    ])
    expect(
      waiting(
        s,
        [a, b, c].map((id) => edit(id, { group: 'g' })),
      )?.[0],
    ).toBe(`Superset: with ${curl} and ${squat}`)
  })

  it('names who an exercise joins, leaves or changes to', () => {
    const s = day('g', 'g')
    const [a, b, c] = s.ids
    expect(waiting(s, [edit(c, { group: 'g' })])).toEqual([`Superset: with ${bench} and ${curl}`])
    expect(waiting(s, [edit(a, { group: null })])).toEqual([`Superset: none (was with ${curl})`])
    expect(waiting(s, [edit(b, { group: 'h' }), edit(c, { group: 'h' })])).toEqual([
      `Superset: with ${squat} (was with ${bench})`,
      `Superset: with ${curl}`,
    ])
    // The same partners under another id: the ids would say nothing.
    expect(waiting(s, [edit(a, { group: 'h' }), edit(b, { group: 'h' })])).toEqual([
      `Superset: with ${curl}, as before`,
      `Superset: with ${bench}, as before`,
    ])
  })

  it('says when no exercise next to it shares the superset, since they would not alternate', () => {
    const s = day()
    const [a, , c] = s.ids
    expect(waiting(s, [edit(a, { group: 'g' })])).toEqual([
      'Superset: no exercise to alternate with',
    ])
    expect(waiting(s, [edit(a, { group: 'g' }), edit(c, { group: 'g' })])).toEqual([
      'Superset: no exercise to alternate with',
      'Superset: no exercise to alternate with',
    ])
    // Moved next to each other by the same proposal, they do.
    expect(waiting(s, [edit(a, { group: 'g', position: 3 }), edit(c, { group: 'g' })])).toEqual([
      `Superset: with ${squat}`,
      `Superset: with ${bench}`,
    ])
  })

  it('names them for an exercise the proposal adds', () => {
    const s = day()
    const added = {
      id: newId(),
      routineId: s.routineId,
      position: 3,
      exerciseId: BENCH,
      targetSets: 2,
      reps: { min: 5, max: 5 },
      targetRir: null,
      restSeconds: 120,
      progression: { kind: 'none' },
      note: null,
      group: 'g',
    }
    const changes = [{ name: 'addRoutineItem', args: added }, edit(s.ids[2], { group: 'g' })]
    const said = [`Superset: with ${squat}`, `Superset: with ${bench}`]
    expect(waiting(s, changes)).toEqual(said)
    expect(answered(s, changes, 'decline')).toEqual([said[0], `Superset: with ${bench}`])
  })

  it('names them once answered, and only says yes when it cannot tell', () => {
    const s = day()
    const [a, b] = s.ids
    const changes = [edit(a, { group: 'g' }), edit(b, { group: 'g' })]
    const said = [`Superset: with ${curl}`, `Superset: with ${bench}`]
    expect(answered(s, changes, 'decline')).toEqual(said)
    expect(answered(s, changes, 'approve')).toEqual(said)
    expect(answered(s, [edit(b, { group: null })], 'approve')).toEqual(['Superset: none'])
    expect(answered(s, [edit(b, { group: 'h' })], 'decline')).toEqual(['Superset: yes'])
  })

  it('names them for a change that can no longer be made', () => {
    const s = day()
    const [a, b] = s.ids
    const id = propose(s, [edit(a, { group: 'g' }), edit(b, { group: 'g' })])
    s.engine.mutate('deleteRoutineItem', { id: a })
    const card = proposalCards(s.engine.view(), NOW).pending.find((p) => p.id === id)
    expect(card?.blocked).not.toBeNull()
    expect(parts(card?.changes)?.[0]).toBe(`Superset: with ${curl}`)
  })

  /** A workout with these sets in order; a drop follows the set before it. */
  function logged(rows: [exerciseId: string, kind?: 'warmup' | 'drop'][]) {
    const s = day()
    const workoutId = newId()
    s.engine.mutate('startWorkout', {
      id: workoutId,
      routineId: null,
      startedAt: '2026-12-04T10:00:00.000Z',
      endedAt: null,
      name: null,
      note: null,
    })
    const ids: string[] = []
    rows.forEach(([exerciseId, kind = 'working'], position) => {
      const id = newId()
      const load = { value: 20, unit: 'kg' as const }
      const parentId = kind === 'drop' ? (ids.at(-1) ?? null) : null
      const rest = { kind, parentId, load, reps: 5, rir: null, completedAt: null }
      s.engine.mutate('logSet', { id, workoutId, position, exerciseId, ...rest })
      ids.push(id)
    })
    /** Puts the sets at these places in one superset. */
    const group = (...places: number[]) =>
      waiting(
        s,
        places.map((i) => ({ name: 'updateSet', args: { id: ids[i], patch: { group: 'g' } } })),
      )
    return group
  }

  it('names them for logged sets, not the other sets of the same exercise', () => {
    expect(logged([[BENCH], [BENCH], [CURL]])(0, 1, 2)).toEqual([
      `Superset: with ${curl}`,
      `Superset: with ${curl}`,
      `Superset: with ${bench}`,
    ])
  })

  it('names only sets that would take turns, as the workout screen orders them', () => {
    const none = 'Superset: no exercise to alternate with'
    expect(logged([[BENCH], [SQUAT], [CURL]])(0, 2)).toEqual([none, none])
    expect(logged([[BENCH, 'warmup'], [BENCH], [CURL]])(0, 2)).toEqual([none, none])
    // A drop goes where its set goes, whatever it says itself.
    expect(logged([[BENCH], [BENCH, 'drop'], [CURL]])(1, 2)).toEqual([none, none])
    expect(logged([[BENCH], [BENCH, 'drop'], [CURL]])(0, 2)).toEqual([
      `Superset: with ${curl}`,
      `Superset: with ${bench}`,
    ])
  })

  it('names nobody for a superset that the same proposal changes again', () => {
    const s = day()
    const [a, b, c] = s.ids
    const undone = [edit(a, { group: 'g' }), edit(b, { group: 'g' }), edit(a, { group: null })]
    expect(waiting(s, undone)).toEqual([
      'Superset: yes',
      'Superset: no exercise to alternate with',
      'Superset: none (was yes)',
    ])
    expect(answered(s, undone, 'decline')).toEqual([
      'Superset: yes',
      'Superset: yes',
      'Superset: none',
    ])
    const moved = [edit(b, { group: 'g' }), edit(b, { group: 'h' }), edit(c, { group: 'h' })]
    expect(answered(s, moved, 'decline')).toEqual([
      'Superset: yes',
      `Superset: with ${squat}`,
      `Superset: with ${curl}`,
    ])
    const deleted = [edit(a, { group: 'g' }), edit(b, { group: 'g' })]
    const removal = { name: 'deleteRoutineItem', args: { id: a } }
    // Deletions are listed first.
    expect(waiting(s, [...deleted, removal])).toEqual([
      undefined,
      'Superset: yes',
      'Superset: no exercise to alternate with',
    ])
  })

  it('does not claim after the answer that exercises apart from each other alternate', () => {
    const s = day()
    const [a, , c] = s.ids
    const apart = [edit(a, { group: 'g' }), edit(c, { group: 'g' })]
    expect(answered(s, apart, 'approve')).toEqual(['Superset: yes', 'Superset: yes'])
  })
})

describe('a proposed schedule change in words', () => {
  function planned() {
    const s = withPlan(onDb(), { mode: 'week' })
    const push = routine(s.engine, [], 'Push').routineId
    const pull = routine(s.engine, [], 'Pull').routineId
    const plan = String(planOf(s.engine.view())?.id)
    return { ...s, push, pull, plan }
  }
  const linesOf = (view: RowReader) => proposalCards(view, NOW).pending.flatMap((p) => p.changes)
  /** The card's line for one patch, as `editPlan` proposes it. */
  function lineFor(s: ReturnType<typeof planned>, patch: Record<string, unknown>) {
    propose(s, [{ name: 'editPlan', args: { id: s.plan, patch } }])
    return linesOf(s.engine.view()).at(-1)
  }
  /** A proposal made before `editPlan`: it can no longer be proposed, but may still be waiting. */
  function waiting(s: ReturnType<typeof planned>, patch: Record<string, unknown>): RowReader {
    propose(s, [{ name: 'editPlan', args: { id: s.plan, patch: { mode: 'week' } } }])
    const view = s.engine.view()
    return {
      ...view,
      read: view.read.bind(view),
      readArchived: view.readArchived.bind(view),
      list: (table) =>
        table !== 'proposals'
          ? view.list(table)
          : view.list(table).map((row) => ({
              ...row,
              changes: [{ name: 'updatePlan', args: { id: s.plan, patch } }],
            })),
    }
  }

  it('names the weekdays from the first day of the week, and the dates in order', () => {
    const s = planned()
    expect(lineFor(s, { week: { fri: s.pull, tue: null } })).toBe(
      'Schedule change · Tue: Rest day · Fri: Pull',
    )
    const overrides = { '2026-12-30': null, '2026-12-28': 'rest', '2026-12-29': s.push }
    expect(lineFor(s, { overrides })).toBe(
      'Schedule change · Mon 28 Dec: Rest · Tue 29 Dec: Push · Wed 30 Dec: as planned',
    )
  })

  it('says what an aim and a day mark were, and which days lose their workout', () => {
    const s = planned()
    const now = { aims: { chest: { days: 2, sets: 10 } }, dayMarks: { '2026-12-01': 'missed' } }
    const week = { mon: s.push, thu: s.push }
    const overrides = { '2026-11-03': s.push, '2026-12-29': s.push }
    s.engine.mutate('editPlan', { id: s.plan, patch: { ...now, week, overrides } } as never)
    expect(lineFor(s, { aims: { chest: { sets: 12 } } })).toBe(
      'Schedule change · Chest aim: 12 sets (was 2 days, 10 sets)',
    )
    expect(lineFor(s, { dayMarks: { '2026-12-01': null } })).toBe(
      'Schedule change · Tue 1 Dec: mark cleared (was Missed)',
    )
    propose(s, [{ name: 'deleteRoutine', args: { id: s.push } }])
    expect(linesOf(s.engine.view()).at(-1)).toBe(
      'Routine deletion: Push · scheduled Mon, Thu, Tue 29 Dec',
    )
  })

  it('says what a day was before', () => {
    const s = planned()
    s.engine.mutate('editPlan', { id: s.plan, patch: { week: { mon: s.push } } })
    expect(lineFor(s, { week: { mon: s.pull } })).toBe('Schedule change · Mon: Pull (was Push)')
  })

  it('names the mode and the rotation in order', () => {
    const s = planned()
    const loop = { routineIds: [s.pull, s.push], passStartedAt: null }
    expect(lineFor(s, { loop, mode: 'rotation' })).toBe(
      'Schedule change · How you train: Rotation (was Fixed week) · Rotation: Pull, Push',
    )
    expect(lineFor(s, { loop: { routineIds: [], passStartedAt: null } })).toBe(
      'Schedule change · Rotation: no workouts',
    )
  })

  it('names day marks, aims and what Undo can still do', () => {
    const s = planned()
    expect(lineFor(s, { dayMarks: { '2026-12-01': 'unlogged', '2026-11-30': null } })).toBe(
      'Schedule change · Mon 30 Nov: mark cleared · Tue 1 Dec: marked Trained, not logged',
    )
    expect(lineFor(s, { aims: { chest: { days: 1, sets: 12 }, lats: null } })).toBe(
      'Schedule change · Chest aim: 1 day, 12 sets · Lats aim: default',
    )
    expect(lineFor(s, { adjustment: null })).toBe('Schedule change · Adjust ahead: nothing to undo')
    const adjustment = { acceptedAt: CTX.nowIso, replacedOverrides: { '2026-12-01': null } }
    expect(lineFor(s, { adjustment })).toBe('Schedule change · Adjust ahead: can be undone')
  })

  it('names a deleted workout while the phone still holds it, and says so when it does not', () => {
    const s = planned()
    s.engine.mutate('deleteRoutine', { id: s.push })
    expect(lineFor(s, { week: { mon: s.push, tue: newId() } })).toBe(
      'Schedule change · Mon: Push (deleted) · Tue: a deleted workout',
    )
  })

  it('names a workout that the same proposal makes', () => {
    const s = planned()
    const legs = newId()
    propose(s, [
      { name: 'createRoutine', args: { id: legs, name: 'Legs', note: null } },
      { name: 'editPlan', args: { id: s.plan, patch: { week: { sat: legs } } } },
    ])
    expect(linesOf(s.engine.view())[1]).toBe('Schedule change · Sat: Legs')
  })

  it('lists every day and every field, however many', () => {
    const s = planned()
    const dates = Array.from({ length: 11 }, (_, i) => `2026-12-${10 + i}`)
    const line = lineFor(s, { overrides: Object.fromEntries(dates.map((d) => [d, 'rest'])) })
    expect(line?.split(' · ')).toHaveLength(12)
    expect(line).toMatch(/Sun 20 Dec: Rest$/)
    const item = {
      id: newId(),
      routineId: s.push,
      position: 0,
      exerciseId: BENCH,
      targetSets: 2,
      reps: { min: 5, max: 5 },
      targetRir: null,
      restSeconds: 120,
      progression: { kind: 'none' },
      note: null,
      group: null,
    }
    propose(s, [{ name: 'addRoutineItem', args: item }])
    const added = linesOf(s.engine.view()).at(-1)
    expect(added).not.toMatch(/more$|…/)
    for (const part of ['Routine: Push', 'Sets: 2', 'Reps: 5', 'Rest between sets: 120 s'])
      expect(added?.split(' · ')).toContain(part)
    expect(added?.split(' · ')).toContain('Progression: None')
  })

  it('an older proposal with a whole week reads the same way', () => {
    const s = planned()
    const week = { mon: s.push, tue: null, wed: null, thu: null, fri: s.pull, sat: null, sun: null }
    expect(linesOf(waiting(s, { week }))).toEqual([
      'Schedule change · Mon: Push · Tue: Rest day · Wed: Rest day · Thu: Rest day · Fri: Pull · Sat: Rest day · Sun: Rest day',
    ])
  })

  it('an older proposal says what it replaces, and rests the weekdays it leaves out', () => {
    const s = planned()
    const fields = {
      overrides: { '2026-12-28': s.push },
      dayMarks: { '2026-12-01': 'missed' },
      aims: { chest: { days: 1 } },
    }
    expect(linesOf(waiting(s, fields))).toEqual([
      'Schedule change · Replaces all set dates · Replaces all day marks · Replaces all aims · Mon 28 Dec: Push · Tue 1 Dec: marked Missed · Chest aim: 1 day',
    ])
    expect(linesOf(waiting(planned(), { overrides: {}, dayMarks: {}, aims: {} }))).toEqual([
      'Schedule change · Replaces all set dates · Replaces all day marks · Replaces all aims · Set dates: none · Day marks: none · Aims: none',
    ])
    const other = planned()
    expect(linesOf(waiting(other, { week: { fri: other.pull } }))).toEqual([
      'Schedule change · Mon: Rest day · Tue: Rest day · Wed: Rest day · Thu: Rest day · Fri: Pull · Sat: Rest day · Sun: Rest day',
    ])
  })
})
