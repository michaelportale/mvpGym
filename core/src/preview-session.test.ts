import { describe, expect, it } from 'vitest'
import type { Exercise } from './exercise.ts'
import { uuidv7 } from './ids.ts'
import { previewSession } from './preview-session.ts'
import type { Routine, RoutineItem } from './routine.ts'
import { planSession } from './session-plan.ts'
import type { SetLog, Workout } from './workout.ts'

let counter = 0
const newId = () => uuidv7(1_700_000_000_000 + counter++, new Uint8Array(10))

const exercise = (id: string, name: string, perSide = false): Exercise => ({
  id,
  name,
  equipment: 'barbell',
  primary: ['quads'],
  secondary: [],
  mechanic: 'compound',
  loadKind: 'external',
  perSide,
  instructions: [],
  images: [],
  source: 'custom',
})
const SQUAT = newId()
const BENCH = newId()
const ROW = newId()
const CURL = newId()
const exercises = new Map([
  [SQUAT, exercise(SQUAT, 'Squat')],
  [BENCH, exercise(BENCH, 'Bench')],
  [ROW, exercise(ROW, 'Row')],
  [CURL, exercise(CURL, 'Curl', true)],
])
const lookup = (id: string) => exercises.get(id)

const item = (exerciseId: string, over: Partial<RoutineItem> = {}): RoutineItem => ({
  id: newId(),
  exerciseId,
  targetSets: 2,
  reps: { min: 5, max: 5 },
  targetRir: null,
  restSeconds: null,
  progression: { kind: 'linear', step: { value: 5, unit: 'kg' }, deload: null },
  note: null,
  ...over,
})
const done = (
  exerciseId: string,
  load: number,
  reps: number,
  unit: 'kg' | 'lb' = 'kg',
): SetLog => ({
  id: newId(),
  exerciseId,
  kind: 'working',
  load: { value: load, unit },
  reps,
  rir: null,
  completedAt: '2026-11-17T10:15:00Z',
})
const finished = (routineId: string, sets: SetLog[]): Workout => ({
  id: newId(),
  routineId,
  startedAt: '2026-11-17T10:00:00Z',
  endedAt: '2026-11-17T11:00:00Z',
  name: null,
  note: null,
  sets,
})

describe('previewSession', () => {
  const routineId = newId()
  const routine: Routine = {
    id: routineId,
    name: 'Day A',
    note: null,
    items: [
      item(SQUAT), // done at the top of the range: progression raises the load
      item(BENCH), // missed reps: the load holds at last time's
      item(ROW), // never trained: everything comes from the routine
      item(CURL, {
        progression: { kind: 'none' },
        pyramid: [
          { reps: 10, load: { value: 10, unit: 'kg' }, restSeconds: null },
          { reps: 8, load: { value: 12, unit: 'kg' }, restSeconds: null },
        ],
      }),
    ],
  }
  const history = [
    finished(routineId, [
      done(SQUAT, 100, 5),
      done(SQUAT, 100, 5),
      done(BENCH, 135, 4, 'lb'),
      done(BENCH, 135, 3, 'lb'),
      done(CURL, 11, 10),
    ]),
  ]

  it('previewSession reports source of each number (history, progression, routine)', () => {
    const preview = previewSession(routine, lookup, history)
    const sources = preview.map((e) => ({
      name: e.name,
      decision: e.decision,
      setCount: e.setCountSource,
      sets: e.sets.map((s) => [s.load?.value ?? null, s.loadSource, s.reps, s.repsSource]),
    }))
    expect(sources).toEqual([
      {
        name: 'Squat',
        decision: 'increase_load',
        setCount: 'routine',
        sets: [
          [105, 'progression', 5, 'progression'],
          [105, 'progression', 5, 'progression'],
        ],
      },
      {
        name: 'Bench',
        decision: 'hold',
        setCount: 'routine',
        sets: [
          [135, 'history', 5, 'progression'],
          [135, 'history', 5, 'progression'],
        ],
      },
      {
        name: 'Row',
        decision: 'no_history',
        setCount: 'routine',
        sets: [
          [null, 'routine', 5, 'routine'],
          [null, 'routine', 5, 'routine'],
        ],
      },
      {
        name: 'Curl',
        decision: expect.any(String),
        setCount: 'routine',
        // Per-side rows: each logical set is a left and a right row.
        sets: [
          [11, 'history', 10, 'routine'],
          [11, 'history', 10, 'routine'],
          [12, 'routine', 8, 'routine'],
          [12, 'routine', 8, 'routine'],
        ],
      },
    ])
  })

  it('keeps the entered unit and adds kg', () => {
    const [, bench] = previewSession(routine, lookup, history)
    expect(bench?.sets[0]?.load).toEqual({ value: 135, unit: 'lb' })
    expect(bench?.sets[0]?.loadKg).toBeCloseTo(61.235, 3)
  })

  it('plans exactly what planSession plans', () => {
    const preview = previewSession(routine, lookup, history)
    const plan = planSession(routine, lookup, history)
    expect(
      preview.map((e) =>
        e.sets.map(({ loadSource: _l, repsSource: _r, loadKg: _k, ...set }) => set),
      ),
    ).toEqual(plan.map((p) => p.sets))
  })

  it('reports a set count chosen by progression', () => {
    const triple: Routine = {
      ...routine,
      items: [
        item(SQUAT, {
          targetSets: 3,
          reps: { min: 8, max: 10 },
          progression: { kind: 'triple', step: { value: 5, unit: 'kg' }, deload: null, maxSets: 5 },
        }),
      ],
    }
    const session = (day: number, reps: number) => ({
      ...finished(routineId, [
        done(SQUAT, 100, reps),
        done(SQUAT, 100, reps),
        done(SQUAT, 100, reps),
      ]),
      startedAt: `2026-11-0${day}T10:00:00Z`,
      endedAt: `2026-11-0${day}T11:00:00Z`,
    })
    const trained = [session(1, 8), session(2, 9), session(3, 10)]
    const [squat] = previewSession(triple, lookup, trained)
    expect(squat?.sets.map((s) => s.reps)).toEqual([10, 10, 10, 8])
    expect(squat?.setCountSource).toBe('progression')
  })
})
