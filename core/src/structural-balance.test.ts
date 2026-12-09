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
      "Bench press ÷ row: 1. Balanced: inside the app's range of 0.85 to 1.2 (drawn from elite athletes).",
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
      "Bench press ÷ row: 1.4. Unusual compared with the app's range of 0.85 to 1.2 (above it; drawn from elite athletes).",
    )
    expect(at(80)?.text).toBe(
      "Bench press ÷ row: 0.8. Borderline compared with the app's range of 0.85 to 1.2 (below it; drawn from elite athletes).",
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

  it('prefers the barbell row over the cable row and takes the best e1RM over the window', () => {
    const both = structuralBalance(
      [
        workout(10, [set(BENCH, 90), set(ROW, 80)]),
        workout(2, [set(BENCH, 100), set(CABLE_ROW, 110)]),
      ],
      lookup,
      [],
      opts,
    )
    const ratio = byId(both, 'bench-row')
    expect(ratio?.top.e1rmKg).toBe(100)
    expect(ratio?.bottom).toMatchObject({ exerciseId: ROW, e1rmKg: 80 })
    expect(ratio?.value).toBe(1.25)
    const cableOnly = structuralBalance(
      [workout(2, [set(BENCH, 100), set(CABLE_ROW, 110)])],
      lookup,
      [],
      opts,
    )
    expect(byId(cableOnly, 'bench-row')?.bottom).toMatchObject({ exerciseId: CABLE_ROW })
  })

  it('takes the best of equal-loading variants: competition bench, full squat, sumo deadlift', () => {
    const ratios = structuralBalance(
      [
        workout(3, [
          set(BENCH, 90),
          set('Bench_Press_-_Powerlifting', 100),
          set(SQUAT, 120),
          set('Barbell_Full_Squat', 130),
          set(DEADLIFT, 150),
          set('Sumo_Deadlift', 160),
          set('Seated_Barbell_Military_Press', 65),
          set('Barbell_Shoulder_Press', 60),
        ]),
      ],
      lookup,
      [],
      opts,
    )
    expect(byId(ratios, 'bench-squat')?.top.exerciseId).toBe('Bench_Press_-_Powerlifting')
    expect(byId(ratios, 'bench-squat')?.bottom.exerciseId).toBe('Barbell_Full_Squat')
    expect(byId(ratios, 'squat-deadlift')).toMatchObject({
      value: 0.81,
      bottom: { exerciseId: 'Sumo_Deadlift', e1rmKg: 160 },
    })
    expect(byId(ratios, 'press-bench')).toMatchObject({
      value: 0.65,
      top: { exerciseId: 'Seated_Barbell_Military_Press' },
    })
  })

  it('weighted pull-ups add their load to body weight', () => {
    const ratios = structuralBalance(
      [workout(2, [set(BENCH, 120), set('Weighted_Pull_Ups', 30), set(PULLUP, 10)])],
      lookup,
      [weighIn('2026-12-01', 90)],
      opts,
    )
    expect(byId(ratios, 'bench-pullup')?.bottom).toMatchObject({
      exerciseId: 'Weighted_Pull_Ups',
      e1rmKg: 120,
    })
    expect(byId(ratios, 'bench-pullup')?.value).toBe(1)
  })

  it('reads lb sets and an lb weigh-in in kg', () => {
    const lb = (exerciseId: string, value: number | null) =>
      set(exerciseId, null, { load: value === null ? null : { value, unit: 'lb' } })
    const ratios = structuralBalance(
      [workout(2, [lb(BENCH, 225), lb(ROW, 225), lb(PULLUP, null)])],
      lookup,
      [{ day: '2026-12-01', load: { value: 225, unit: 'lb' } }],
      opts,
    )
    expect(byId(ratios, 'bench-row')?.value).toBe(1)
    expect(byId(ratios, 'bench-pullup')?.value).toBe(1)
    expect(byId(ratios, 'bench-row')?.top.e1rmKg).toBeCloseTo(102.06, 2)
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

  it('bench ÷ pull-up adds the latest weigh-in on or before that workout day to the added load', () => {
    // workout(1) is 2026-12-06.
    const workouts = [workout(1, [set(BENCH, 100), set(PULLUP, 20), set(PULLUP, null)])]
    expect(byId(structuralBalance(workouts, lookup, [], opts), 'bench-pullup')).toBeUndefined()
    const old = [weighIn('2026-08-01', 90)]
    expect(byId(structuralBalance(workouts, lookup, old, opts), 'bench-pullup')).toBeUndefined()
    const ratios = structuralBalance(
      workouts,
      lookup,
      [weighIn('2026-11-01', 90), weighIn('2026-12-05', 80), weighIn('2026-12-07', 70)],
      opts,
    )
    const ratio = byId(ratios, 'bench-pullup')
    expect(ratio?.bottom.e1rmKg).toBe(100)
    expect(ratio?.value).toBe(1)
    expect(ratio?.band).toBe('balanced')
    expect(ratio?.rule).toBe('balance-bench-pullup')
  })

  it('each pull-up set uses the body weight of its own day, not the latest one', () => {
    // A cut from 95 kg to 85 kg: the old heavy pull-ups keep their 95 kg body weight.
    const ratios = structuralBalance(
      [
        workout(1, [set(BENCH, 115)]),
        workout(70, [set(PULLUP, 20)]),
        workout(5, [set(PULLUP, null)]),
      ],
      lookup,
      [weighIn('2026-09-20', 95), weighIn('2026-11-30', 85)],
      opts,
    )
    expect(byId(ratios, 'bench-pullup')?.bottom.e1rmKg).toBe(115)
    expect(byId(ratios, 'bench-pullup')?.value).toBe(1)
  })

  it('a pull-up set with no weigh-in on or before its day inside the window is skipped', () => {
    const after = structuralBalance(
      [workout(1, [set(BENCH, 100)]), workout(6, [set(PULLUP, 20)])],
      lookup,
      [weighIn('2026-12-03', 80)],
      opts,
    )
    expect(byId(after, 'bench-pullup')).toBeUndefined()
    // The window starts on 2026-09-14 for workouts and weigh-ins alike.
    const before = structuralBalance(
      [workout(1, [set(BENCH, 100)]), workout(80, [set(PULLUP, 20)])],
      lookup,
      [weighIn('2026-09-13', 80)],
      opts,
    )
    expect(byId(before, 'bench-pullup')).toBeUndefined()
    const first = structuralBalance(
      [workout(1, [set(BENCH, 100)]), workout(80, [set(PULLUP, 20)])],
      lookup,
      [weighIn('2026-09-14', 80)],
      opts,
    )
    expect(byId(first, 'bench-pullup')?.bottom.e1rmKg).toBe(100)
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

  it('squat ÷ deadlift and bench ÷ squat use the median-based union band', () => {
    const ratios = structuralBalance(
      [workout(1, [set(SQUAT, 140), set(DEADLIFT, 180), set(BENCH, 75)])],
      lookup,
      [],
      opts,
    )
    expect(byId(ratios, 'squat-deadlift')).toMatchObject({ value: 0.78, band: 'borderline' })
    expect(byId(ratios, 'bench-squat')).toMatchObject({ value: 0.54, band: 'balanced' })
    expect(REGISTER['balance-squat-deadlift'].readingDepth).toBe('full text')
    expect(REGISTER['balance-bench-squat'].readingDepth).toBe('full text')
  })

  describe('band edges of every banded ratio', () => {
    const cases = [
      {
        id: 'bench-row',
        rule: 'balance-bench-row',
        edges: [0.75, 0.85, 1.2, 1.35],
        make: (top: number) => [set(BENCH, top), set(ROW, 100)],
      },
      {
        id: 'bench-pullup',
        rule: 'balance-bench-pullup',
        edges: [0.75, 0.85, 1.15, 1.3],
        make: (top: number) => [set(BENCH, top), set(PULLUP, null)],
      },
      {
        id: 'squat-deadlift',
        rule: 'balance-squat-deadlift',
        edges: [0.7, 0.8, 0.95, 1.05],
        make: (top: number) => [set(SQUAT, top), set(DEADLIFT, 100)],
      },
      {
        id: 'bench-squat',
        rule: 'balance-bench-squat',
        edges: [0.36, 0.46, 0.78, 0.88],
        make: (top: number) => [set(BENCH, top), set(SQUAT, 100)],
      },
    ] as const
    for (const c of cases) {
      it(c.id, () => {
        const keys = ['borderlineLow', 'balancedLow', 'balancedHigh', 'borderlineHigh']
        expect(keys.map((key) => ruleValue(c.rule, key))).toEqual(c.edges)
        const band = (value: number) =>
          byId(
            structuralBalance(
              [workout(1, c.make(Math.round(value * 1000) / 10))],
              lookup,
              [weighIn('2026-12-01', 100)],
              opts,
            ),
            c.id,
          )?.band
        const [bLow, low, high, bHigh] = c.edges
        expect(band(bLow - 0.01)).toBe('unusual')
        expect(band(bLow)).toBe('borderline')
        expect(band(low - 0.01)).toBe('borderline')
        expect(band(low)).toBe('balanced')
        expect(band(high)).toBe('balanced')
        expect(band(high + 0.01)).toBe('borderline')
        expect(band(bHigh)).toBe('borderline')
        expect(band(bHigh + 0.01)).toBe('unusual')
      })
    }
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

describe('structural balance and machines (step 3e)', () => {
  it('a ratio counts free-weight and no-station sets, never a number from a machine station', () => {
    const ratio = (sets: SetLog[]) =>
      byId(structuralBalance([workout(3, sets)], lookup, [], opts), 'bench-row')
    // A cable row without a station counts, as before.
    expect(ratio([set(BENCH, 100), set(CABLE_ROW, 110)])?.bottom.exerciseId).toBe(CABLE_ROW)
    // The same set at a station is that machine's number: no ratio is drawn from it.
    expect(ratio([set(BENCH, 100), set(CABLE_ROW, 110, { stationId: 'a' })])).toBeUndefined()
    // A barbell at a rack station is a free weight and still counts.
    expect(
      ratio([set(BENCH, 100, { stationId: 'rack' }), set(ROW, 80, { stationId: 'rack' })])?.value,
    ).toBe(1.25)
  })
})
