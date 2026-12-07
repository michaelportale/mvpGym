import { describe, expect, it } from 'vitest'
import { exerciseById } from './catalogue.ts'
import type { Exercise } from './exercise.ts'
import { REGISTER, ruleValue } from './science.ts'
import {
  BALANCE_LIFTS,
  type BalanceWeighIn,
  type StrengthRatio,
  structuralBalance,
} from './structural-balance.ts'
import { stubRegister } from './testing/register.ts'
import type { SetLog, Workout } from './workout.ts'

const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'
const ROW = 'Bent_Over_Barbell_Row'
const CABLE_ROW = 'Seated_Cable_Rows'
const PULLUP = 'Pullups'
const SQUAT = 'Barbell_Squat'
const DEADLIFT = 'Barbell_Deadlift'
const PRESS = 'Standing_Military_Press'

const custom: Exercise = {
  id: 'my-row',
  name: 'My row',
  equipment: 'barbell',
  primary: ['lats'],
  secondary: [],
  mechanic: 'compound',
  loadKind: 'external',
  perSide: false,
  role: 'horizontal_pull',
  instructions: [],
  images: [],
  source: 'custom',
}
const lookup = (id: string) => (id === custom.id ? custom : exerciseById(id))

const NOW = Date.parse('2026-12-07T12:00:00Z')
const DAY = 86_400_000
let seq = 0

/** A single rep at `kg`, so the e1RM equals the load. */
const set = (exerciseId: string, kg: number | null, over: Partial<SetLog> = {}): SetLog => ({
  id: `s${seq++}`,
  exerciseId,
  kind: 'working',
  load: kg === null ? null : { value: kg, unit: 'kg' },
  reps: 1,
  rir: null,
  completedAt: '2026-12-01T10:00:00Z',
  ...over,
})

const workout = (daysAgo: number, sets: SetLog[], finished = true): Workout => {
  const start = new Date(NOW - daysAgo * DAY).toISOString()
  return {
    id: `w${seq++}`,
    routineId: null,
    startedAt: start,
    endedAt: finished ? start : null,
    name: null,
    note: null,
    sets,
  }
}

const weighIn = (day: string, kg: number): BalanceWeighIn => ({
  day,
  load: { value: kg, unit: 'kg' },
})

const opts = { now: NOW, timeZoneOffset: 0 }
const byId = (ratios: StrengthRatio[], id: string) => ratios.find((r) => r.id === id)

describe('structuralBalance', () => {
  it('every mapped lift exists in the catalogue with a total load', () => {
    for (const ids of Object.values(BALANCE_LIFTS)) {
      for (const id of ids) {
        const exercise = exerciseById(id)
        expect(exercise, id).toBeDefined()
        expect(exercise?.perSide, id).toBe(false)
      }
    }
  })

  it('computes bench ÷ row with a band, the rule and a plain sentence', () => {
    const ratios = structuralBalance(
      [workout(3, [set(BENCH, 100), set(ROW, 100)])],
      lookup,
      [],
      opts,
    )
    expect(ratios.map((r) => r.id)).toEqual(['bench-row'])
    const ratio = ratios[0]
    expect(ratio?.value).toBe(1)
    expect(ratio?.band).toBe('balanced')
    expect(ratio?.rule).toBe('balance-bench-row')
    expect(ratio?.title).toBe('Bench press ÷ row')
    expect(ratio?.text).toBe(
      'Bench press ÷ row: 1. Balanced: inside the studied range of 0.85 to 1.2.',
    )
    expect(ratio?.text).not.toMatch(/weak|injur/i)
  })

  it('bands at the edges: balanced is inclusive, then borderline, then unusual', () => {
    const at = (bench: number) =>
      structuralBalance([workout(1, [set(BENCH, bench), set(ROW, 100)])], lookup, [], opts)[0]
    expect(at(120)?.band).toBe('balanced')
    expect(at(85)?.band).toBe('balanced')
    expect(at(121)?.band).toBe('borderline')
    expect(at(135)?.band).toBe('borderline')
    expect(at(75)?.band).toBe('borderline')
    expect(at(136)?.band).toBe('unusual')
    expect(at(74)?.band).toBe('unusual')
    expect(at(140)?.text).toBe(
      'Bench press ÷ row: 1.4. Unusual: above the studied range of 0.85 to 1.2.',
    )
    expect(at(80)?.text).toBe(
      'Bench press ÷ row: 0.8. Borderline: below the studied range of 0.85 to 1.2.',
    )
  })

  it('reads its bands from the register', () => {
    const register = stubRegister('balance-bench-row', 'balancedHigh', 1.5)
    const [ratio] = structuralBalance([workout(1, [set(BENCH, 140), set(ROW, 100)])], lookup, [], {
      ...opts,
      register,
    })
    expect(ratio?.band).toBe('balanced')
  })

  it('uses the better of the mapped rows and the best e1RM over the window', () => {
    const ratios = structuralBalance(
      [
        workout(10, [set(BENCH, 90), set(ROW, 80)]),
        workout(2, [set(BENCH, 100), set(CABLE_ROW, 110)]),
      ],
      lookup,
      [],
      opts,
    )
    const ratio = byId(ratios, 'bench-row')
    expect(ratio?.top.e1rmKg).toBe(100)
    expect(ratio?.bottom).toMatchObject({ exerciseId: CABLE_ROW, e1rmKg: 110 })
    expect(ratio?.value).toBe(0.91)
  })

  it('ignores warm-ups, undone sets, open workouts and anything outside 12 weeks', () => {
    const ratios = structuralBalance(
      [
        workout(1, [
          set(BENCH, 100),
          set(ROW, 200, { kind: 'warmup' }),
          set(ROW, 200, { completedAt: null }),
        ]),
        workout(0, [set(ROW, 200)], false),
        workout(85, [set(ROW, 100)]),
      ],
      lookup,
      [],
      opts,
    )
    expect(ratios).toEqual([])
    const inside = structuralBalance(
      [workout(1, [set(BENCH, 100)]), workout(83, [set(ROW, 100)])],
      lookup,
      [],
      opts,
    )
    expect(byId(inside, 'bench-row')?.value).toBe(1)
  })

  it('never compares an unmapped or custom lift', () => {
    const ratios = structuralBalance(
      [
        workout(1, [
          set(BENCH, 100),
          set(custom.id, 100),
          set('Dumbbell_Bench_Press', 60),
          set('One-Arm_Dumbbell_Row', 50),
          set('Front_Squat_Clean_Grip', 100),
          set('Romanian_Deadlift', 140),
        ]),
      ],
      lookup,
      [],
      opts,
    )
    expect(ratios).toEqual([])
  })

  it('bench ÷ pull-up adds the latest weigh-in in the window to the added load', () => {
    const workouts = [workout(1, [set(BENCH, 100), set(PULLUP, 20), set(PULLUP, null)])]
    expect(byId(structuralBalance(workouts, lookup, [], opts), 'bench-pullup')).toBeUndefined()
    const old = [weighIn('2026-08-01', 90)]
    expect(byId(structuralBalance(workouts, lookup, old, opts), 'bench-pullup')).toBeUndefined()
    const ratios = structuralBalance(
      workouts,
      lookup,
      [weighIn('2026-11-01', 90), weighIn('2026-12-05', 80), weighIn('2026-12-09', 70)],
      opts,
    )
    const ratio = byId(ratios, 'bench-pullup')
    expect(ratio?.bottom.e1rmKg).toBe(100)
    expect(ratio?.value).toBe(1)
    expect(ratio?.band).toBe('balanced')
    expect(ratio?.rule).toBe('balance-bench-pullup')
  })

  it('bench ÷ pull-up skips a pull-up set beyond the e1RM rep cap', () => {
    const ratios = structuralBalance(
      [workout(1, [set(BENCH, 100), set(PULLUP, null, { reps: 15 })])],
      lookup,
      [weighIn('2026-12-05', 80)],
      opts,
    )
    expect(byId(ratios, 'bench-pullup')).toBeUndefined()
  })

  it('squat ÷ deadlift and bench ÷ squat use the union band', () => {
    const ratios = structuralBalance(
      [workout(1, [set(SQUAT, 140), set(DEADLIFT, 180), set(BENCH, 75)])],
      lookup,
      [],
      opts,
    )
    expect(byId(ratios, 'squat-deadlift')).toMatchObject({ value: 0.78, band: 'borderline' })
    expect(byId(ratios, 'bench-squat')).toMatchObject({ value: 0.54, band: 'balanced' })
    expect(ruleValue('balance-bench-squat', 'balancedLow')).toBe(0.5)
    expect(ruleValue('balance-bench-squat', 'balancedHigh')).toBe(0.8)
  })

  it('overhead press ratios show the number with no band', () => {
    const ratios = structuralBalance(
      [workout(1, [set(PRESS, 60), set(BENCH, 100), set(PULLUP, 0)])],
      lookup,
      [weighIn('2026-12-01', 80)],
      opts,
    )
    expect(byId(ratios, 'press-bench')).toMatchObject({
      value: 0.6,
      band: null,
      rule: 'structural-balance',
      text: 'Overhead press ÷ bench press: 0.6. No comparison range: we found no study data for this pair.',
    })
    expect(byId(ratios, 'press-pullup')).toMatchObject({ value: 0.75, band: null })
    expect(REGISTER['structural-balance'].values.windowWeeks).toBe(12)
  })
})
