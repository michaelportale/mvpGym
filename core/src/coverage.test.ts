import { describe, expect, it } from 'vitest'
import {
  type Coverage,
  coverage,
  coverageGlance,
  muscleShades,
  plannedCoverage,
  resetAim,
  setAim,
} from './coverage.ts'
import type { Muscle } from './exercise.ts'
import { MUSCLES } from './exercise.ts'
import type { Plan } from './schedule.ts'
import { REGISTER } from './science.ts'
import { planRow } from './training-schemas.ts'
import type { SetLog, Workout } from './workout.ts'

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`
const EXERCISES: Record<string, { primary: Muscle[]; secondary: Muscle[] }> = {
  press: { primary: ['chest'], secondary: ['triceps', 'shoulders'] },
  dip: { primary: ['chest', 'triceps'], secondary: ['triceps', 'shoulders'] },
  curl: { primary: ['biceps'], secondary: ['forearms'] },
  row: { primary: ['middle_back'], secondary: ['biceps'] },
  blank: { primary: [], secondary: [] },
}
const lookup = (exerciseId: string) => EXERCISES[exerciseId]

const NOW = '2026-12-07T18:00:00-05:00'
let seq = 1
function set(exerciseId: string, completedAt: string | null, kind: SetLog['kind'] = 'working') {
  return {
    id: id(1000 + seq++),
    exerciseId,
    kind,
    load: { value: 50, unit: 'kg' as const },
    reps: 8,
    rir: null,
    completedAt,
  }
}
function workout(sets: SetLog[], routineId: string | null = null): Workout {
  return {
    id: id(seq++),
    routineId,
    startedAt: sets[0]?.completedAt ?? NOW,
    endedAt: NOW,
    name: null,
    note: null,
    sets,
  }
}
const at = (day: string, time = '10:00') => `${day}T${time}:00-05:00`
const opts = { nowIso: NOW, days: 7 }

describe('coverage', () => {
  it('a press with chest primary and triceps secondary gives 3 direct and 1.5 fractional', () => {
    const result = coverage(
      [workout([1, 2, 3].map(() => set('press', at('2026-12-07'))))],
      lookup,
      opts,
    )
    expect(result.muscles.chest).toEqual({
      direct: 3,
      secondary: 0,
      fractional: 3,
      directDays: 1,
      secondaryOnlyDays: 0,
    })
    expect(result.muscles.triceps).toEqual({
      direct: 0,
      secondary: 3,
      fractional: 1.5,
      directDays: 0,
      secondaryOnlyDays: 1,
    })
  })

  it('a muscle never gets both direct and secondary credit from one set', () => {
    const result = coverage([workout([set('dip', at('2026-12-07'))])], lookup, opts)
    expect(result.muscles.triceps).toMatchObject({ direct: 1, secondary: 0, fractional: 1 })
    expect(result.muscles.shoulders).toMatchObject({ direct: 0, secondary: 1, fractional: 0.5 })
  })

  it('warmups and unfinished sets are excluded', () => {
    const result = coverage(
      [
        workout([
          set('press', at('2026-12-07'), 'warmup'),
          set('press', null),
          set('press', at('2026-12-07')),
        ]),
      ],
      lookup,
      opts,
    )
    expect(result.muscles.chest?.direct).toBe(1)
  })

  it('counts only the trailing window and never sets stamped after now', () => {
    const result = coverage(
      [
        workout([
          set('curl', at('2026-11-30', '23:59')),
          set('curl', at('2026-12-01', '00:01')),
          set('curl', at('2026-12-07', '19:00')),
        ]),
      ],
      lookup,
      opts,
    )
    expect(result.muscles.biceps?.direct).toBe(1)
  })

  it('unknown exercise goes to the unknown bucket', () => {
    const result = coverage(
      [workout([set('mystery', at('2026-12-07')), set('blank', at('2026-12-07'))])],
      lookup,
      opts,
    )
    expect(result.unknown).toEqual({ sets: 2, exerciseIds: ['blank', 'mystery'] })
    expect(result.muscles).toEqual({})
  })

  it('one direct day per muscle per local day across midnight', () => {
    const result = coverage(
      [
        workout([
          set('curl', '2026-12-05T23:50:00-05:00'),
          set('curl', '2026-12-06T00:10:00-05:00'),
          set('curl', '2026-12-06T09:00:00-05:00'),
        ]),
      ],
      lookup,
      opts,
    )
    expect(result.muscles.biceps).toMatchObject({ direct: 3, directDays: 2 })
  })

  it('a DST change does not split one local day', () => {
    const result = coverage(
      [
        workout([
          set('curl', '2026-11-01T00:30:00-04:00'),
          set('curl', '2026-11-01T23:30:00-05:00'),
        ]),
      ],
      lookup,
      { nowIso: '2026-11-02T09:00:00-05:00', days: 7 },
    )
    expect(result.muscles.biceps).toMatchObject({ direct: 2, directDays: 1 })
  })

  it('secondary-only days are counted separately', () => {
    const result = coverage(
      [
        workout([set('row', at('2026-12-03')), set('row', at('2026-12-04'))]),
        workout([set('curl', at('2026-12-04'))]),
      ],
      lookup,
      opts,
    )
    expect(result.muscles.biceps).toMatchObject({
      direct: 1,
      secondary: 2,
      directDays: 1,
      secondaryOnlyDays: 1,
    })
  })

  it('off-plan and imported work count once', () => {
    const imported = workout([set('curl', at('2026-12-06'))], null)
    const planned = workout([set('curl', at('2026-12-07'))], id(500))
    const result = coverage([imported, planned, imported], lookup, opts)
    expect(result.muscles.biceps?.direct).toBe(2)
  })

  it('empty input counts nothing', () => {
    expect(coverage([], lookup, opts)).toEqual({
      muscles: {},
      unknown: { sets: 0, exerciseIds: [] },
    })
  })
})

const PUSH = id(1)
const PULL = id(2)
const GONE = id(3)
const routines = [
  {
    id: PUSH,
    items: [
      { exerciseId: 'press', targetSets: 3 },
      { exerciseId: 'mystery', targetSets: 2 },
    ],
  },
  { id: PULL, items: [{ exerciseId: 'curl', targetSets: 2 }] },
]
function plan(overrides: Partial<Plan>): Plan {
  return planRow.parse({ id: id(99), ...overrides })
}
const empty = { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null }

describe('plannedCoverage', () => {
  it('planned coverage counts a routine repeated in the week twice and skips dangling ids', () => {
    const week = plan({
      mode: 'week',
      week: { ...empty, mon: PUSH, wed: GONE, thu: PUSH, sat: PULL },
    })
    const result = plannedCoverage(week, routines, lookup, { today: '2026-12-07', days: 7 })
    expect(result.muscles.chest).toMatchObject({ direct: 6, directDays: 2 })
    expect(result.muscles.triceps).toMatchObject({ secondary: 6, fractional: 3 })
    expect(result.muscles.biceps).toMatchObject({ direct: 2, directDays: 1 })
    expect(result.unknown).toEqual({ sets: 4, exerciseIds: ['mystery'] })
  })

  it('an override replaces the weekday and rotation counts dated pins only', () => {
    const week = plan({
      mode: 'week',
      week: { ...empty, mon: PUSH },
      overrides: { '2026-12-07': 'rest', '2026-12-08': PULL },
    })
    const result = plannedCoverage(week, routines, lookup, { today: '2026-12-07', days: 7 })
    expect(result.muscles.chest).toBeUndefined()
    expect(result.muscles.biceps?.direct).toBe(2)
    const loop = plan({
      mode: 'rotation',
      loop: { routineIds: [PUSH, PULL], passStartedAt: NOW },
      overrides: { '2026-12-09': PULL },
    })
    expect(
      Object.keys(
        plannedCoverage(loop, routines, lookup, { today: '2026-12-07', days: 7 }).muscles,
      ),
    ).toEqual(['biceps', 'forearms'])
    expect(
      plannedCoverage(plan({}), routines, lookup, { today: '2026-12-07', days: 7 }).muscles,
    ).toEqual({})
  })
})

function counted(entries: Partial<Record<Muscle, [number, number, number]>>): Coverage {
  const muscles: Coverage['muscles'] = {}
  for (const [muscle, [direct, secondary, directDays]] of Object.entries(entries) as [
    Muscle,
    [number, number, number],
  ][]) {
    muscles[muscle] = {
      direct,
      secondary,
      fractional: direct + secondary / 2,
      directDays,
      secondaryOnlyDays: 0,
    }
  }
  return { muscles, unknown: { sets: 0, exerciseIds: [] } }
}
const nothing = counted({})

describe('coverageGlance', () => {
  it('glance drops empty muscles, sorts most behind first, folds met aims, caps six', () => {
    const actual = counted({
      chest: [6, 0, 2],
      biceps: [2, 0, 1],
      quads: [0, 2, 0],
      calves: [3, 0, 1],
      abs: [1, 0, 1],
      lats: [4, 0, 2],
      glutes: [1, 0, 1],
      traps: [2, 0, 1],
      neck: [1, 0, 1],
    })
    const aims = { calves: { days: 3 }, chest: { sets: 10 }, neck: { days: 0 } }
    const glance = coverageGlance(actual, nothing, aims)
    expect(glance.hidden).toBe(false)
    expect(glance.rows.map((row) => row.muscle)).toEqual([
      'quads',
      'calves',
      'abs',
      'biceps',
      'glutes',
      'traps',
    ])
    expect(glance.onAim).toEqual(['lats'])
    expect(glance.rows.length).toBe(6)
    expect(glance.rows.find((row) => row.muscle === 'calves')).toMatchObject({
      directDays: 1,
      aimDays: 3,
      setAim: null,
    })
    expect(JSON.stringify(glance)).not.toMatch(/NaN|undefined/)
  })

  it('a muscle with no aim sorts after those behind', () => {
    const glance = coverageGlance(counted({ neck: [5, 0, 3], biceps: [1, 0, 1] }), nothing, {
      neck: { days: 0 },
    })
    expect(glance.rows.map((row) => [row.muscle, row.aimDays])).toEqual([
      ['biceps', 2],
      ['neck', null],
    ])
  })

  it('glance shows approximate marker when a half set is rounded', () => {
    const glance = coverageGlance(counted({ triceps: [1, 1, 1], chest: [2, 0, 1] }), nothing, {})
    expect(glance.rows.find((row) => row.muscle === 'triceps')).toMatchObject({
      sets: 2,
      approx: true,
    })
    expect(glance.rows.find((row) => row.muscle === 'chest')).toMatchObject({
      sets: 2,
      approx: false,
    })
  })

  it('planned-only muscles show and the glance hides when nothing was done or planned', () => {
    const glance = coverageGlance(nothing, counted({ quads: [4, 0, 1] }), {})
    expect(glance.rows).toEqual([
      expect.objectContaining({ muscle: 'quads', sets: 0, plannedSets: 4, plannedApprox: false }),
    ])
    expect(coverageGlance(nothing, nothing, {})).toEqual({ rows: [], onAim: [], hidden: true })
  })

  it('the default aim is the register value', () => {
    expect(REGISTER['coverage-aims'].values.defaultDays).toBe(2)
    expect(REGISTER['coverage-counting'].values.secondaryShare).toBe(0.5)
  })
})

describe('aims', () => {
  it('aims reset removes the muscle entry', () => {
    const base = plan({ aims: { chest: { days: 3 }, biceps: { sets: 8 } } })
    expect(resetAim(base, 'chest')).toEqual({ aims: { biceps: { sets: 8 } } })
    expect(setAim(base, 'quads', { days: 1 })).toEqual({
      aims: { chest: { days: 3 }, biceps: { sets: 8 }, quads: { days: 1 } },
    })
    expect(
      planRow.parse({ ...base, ...setAim(base, 'quads', { days: 1, sets: 12 }) }).aims.quads,
    ).toEqual({ days: 1, sets: 12 })
  })
})

describe('muscleShades', () => {
  it('shades every muscle from 0 to 1 by fractional sets, never NaN', () => {
    const shades = muscleShades(counted({ chest: [4, 0, 1], triceps: [0, 4, 0] }))
    expect(Object.keys(shades).sort()).toEqual([...MUSCLES].sort())
    expect(shades.chest).toBe(1)
    expect(shades.triceps).toBe(0.5)
    expect(shades.quads).toBe(0)
    expect(Object.values(muscleShades(nothing)).every((shade) => shade === 0)).toBe(true)
  })
})
