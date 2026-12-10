import { describe, expect, it } from 'vitest'
import { planRuns } from './run-plan.ts'
import {
  cardioSessionRow,
  goalRow,
  gymRow,
  lengthFitsAnyRow,
  planVersionRow,
  routineItemRow,
  settingsRow,
  stationRow,
  storedLength,
  workoutRow,
} from './training-schemas.ts'

describe('measurement lengths', () => {
  it('stores a length in the row unit, rounded to 0.1', () => {
    expect(storedLength(32, 'in', 'in')).toBe(32)
    expect(storedLength(32, 'in', 'cm')).toBe(81.3)
    expect(storedLength(81.3, 'cm', 'in')).toBe(32)
    expect(storedLength(0.04, 'in', 'in')).toBe(0)
  })

  it('takes only a length that fits a row in either unit', () => {
    for (const [value, unit] of [
      [120, 'in'],
      [304.8, 'cm'],
      [0.2, 'cm'],
      [0.05, 'in'],
    ] as const)
      expect(lengthFitsAnyRow(value, unit)).toBe(true)
    for (const [value, unit] of [
      [0.04, 'in'], // 0 in an inch row, 0.1 in a centimetre row
      [120.04, 'in'], // 120 in an inch row, 304.9 in a centimetre row
      [0.1, 'cm'], // 0.1 in a centimetre row, 0 in an inch row
      [121, 'in'],
    ] as const)
      expect(lengthFitsAnyRow(value, unit)).toBe(false)
  })
})

const item = {
  id: '018f693a-db81-7f20-b82c-000000000003',
  routineId: '018f693a-db81-7f20-b82c-000000000002',
  position: 0,
  exerciseId: '3_4_Sit-Up',
  targetSets: 3,
  reps: { min: 8, max: 12 },
  targetRir: null,
  restSeconds: null,
  progression: { kind: 'double', step: { value: 2.5, unit: 'kg' }, deload: null },
  note: null,
}
const step = { value: 2.5, unit: 'kg' }
const triple = (maxSets: number | null) => ({ kind: 'triple', step, deload: null, maxSets })

describe('routineItemRow progression union', () => {
  it('routineItemRow accepts triple with maxSets above targetSets and rejects maxSets <= targetSets', () => {
    expect(routineItemRow.parse({ ...item, progression: triple(5) }).progression).toEqual(triple(5))
    expect(routineItemRow.parse({ ...item, progression: triple(null) }).progression).toEqual(
      triple(null),
    )
    expect(
      routineItemRow.safeParse({ ...item, targetSets: 10, progression: triple(10) }).success,
    ).toBe(false)
    for (const maxSets of [3, 2, 11, 4.5]) {
      expect(routineItemRow.safeParse({ ...item, progression: triple(maxSets) }).success).toBe(
        false,
      )
    }
  })

  it('greyskull defaults its deload to one miss and a 0.9 factor', () => {
    const parsed = routineItemRow.parse({ ...item, progression: { kind: 'greyskull', step } })
    expect(parsed.progression).toEqual({
      kind: 'greyskull',
      step,
      deload: { afterMisses: 1, factor: 0.9 },
    })
    const off = routineItemRow.parse({
      ...item,
      progression: { kind: 'greyskull', step, deload: null },
    })
    expect(off.progression).toEqual({ kind: 'greyskull', step, deload: null })
  })
})

describe('routineItemRow pyramid', () => {
  const pyramid = [
    { reps: 12, load: null, restSeconds: null },
    { reps: 10, load: { value: 60, unit: 'kg' }, restSeconds: 90 },
    { reps: null, load: null, restSeconds: null },
  ]
  const none = { kind: 'none' }

  it('defaults pyramid to null and accepts a valid pyramid', () => {
    expect(routineItemRow.parse(item).pyramid).toBeNull()
    expect(routineItemRow.parse({ ...item, progression: none, pyramid }).pyramid).toEqual(pyramid)
  })

  it('pyramid item rejects a progression rule other than none', () => {
    expect(routineItemRow.safeParse({ ...item, pyramid }).success).toBe(false)
  })

  it('pyramid targetSets must equal list length', () => {
    expect(
      routineItemRow.safeParse({ ...item, targetSets: 4, progression: none, pyramid }).success,
    ).toBe(false)
  })

  it('pyramid holds 1 to 10 sets of positive reps or max', () => {
    const flat = (n: number) => Array.from({ length: n }, () => pyramid[0])
    const at = (list: unknown[]) =>
      routineItemRow.safeParse({
        ...item,
        targetSets: list.length,
        progression: none,
        pyramid: list,
      }).success
    expect(at(flat(10))).toBe(true)
    expect(at([])).toBe(false)
    expect(at(flat(11))).toBe(false)
    expect(at([{ reps: 0, load: null, restSeconds: null }])).toBe(false)
  })
})

describe('settingsRow goal weight (D17)', () => {
  const old = { id: '018f693a-db81-7f20-b82c-000000000001', displayName: 'Tester', unit: 'kg' }

  it('an old settings row parses with goalWeight null', () => {
    expect(settingsRow.parse(old).goalWeight).toBeNull()
  })

  it('accepts a body-weight goal and refuses zero, negative or over 1000 lb', () => {
    expect(settingsRow.parse({ ...old, goalWeight: { value: 78, unit: 'kg' } }).goalWeight).toEqual(
      { value: 78, unit: 'kg' },
    )
    for (const goalWeight of [
      { value: 0, unit: 'kg' },
      { value: -5, unit: 'kg' },
      { value: 1001, unit: 'lb' },
      { value: 460, unit: 'kg' },
    ])
      expect(settingsRow.safeParse({ ...old, goalWeight }).success).toBe(false)
  })
})

describe('gyms (step 3b)', () => {
  const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`

  it('a station or settings row from before gyms parses with no gym', () => {
    const station = {
      id: id(1),
      name: 'Rack 1',
      maker: null,
      model: null,
      equipment: 'barbell',
      exerciseIds: [],
      loadConvention: 'total',
    }
    expect(stationRow.parse(station).gymId).toBeNull()
    expect(stationRow.parse({ ...station, gymId: id(2) }).gymId).toBe(id(2))
    expect(settingsRow.parse({ id: id(3), displayName: 'A', unit: 'kg' }).currentGymId).toBeNull()
  })

  it('a station may name a machine model by catalogue id; none is the default', () => {
    const station = {
      id: id(1),
      name: 'Hammer row',
      maker: null,
      model: null,
      equipment: 'machine',
      exerciseIds: [],
      loadConvention: 'perSide',
    }
    expect(stationRow.parse(station).machineModelId).toBeNull()
    const picked = { ...station, machineModelId: 'hammer-strength:il-tbr' }
    expect(stationRow.parse(picked).machineModelId).toBe('hammer-strength:il-tbr')
    // An id the catalogue no longer has still parses (it reads as no model); a malformed one fails.
    expect(stationRow.safeParse({ ...station, machineModelId: 'gone:model' }).success).toBe(true)
    expect(stationRow.safeParse({ ...station, machineModelId: 'Not An Id' }).success).toBe(false)
    expect(
      stationRow.safeParse({ ...station, machineModelId: `a:${'b'.repeat(200)}` }).success,
    ).toBe(false)
  })

  it('a gym needs a name of 1 to 80 characters; its note is optional and at most 500', () => {
    expect(gymRow.parse({ id: id(1), name: ' Downtown ' })).toEqual({
      id: id(1),
      name: 'Downtown',
      note: null,
    })
    expect(gymRow.safeParse({ id: id(1), name: ' ' }).success).toBe(false)
    expect(gymRow.safeParse({ id: id(1), name: 'x'.repeat(81) }).success).toBe(false)
    expect(gymRow.safeParse({ id: id(1), name: 'A', note: 'x'.repeat(501) }).success).toBe(false)
  })
})

describe('goals (step 4b)', () => {
  const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
  const ok = (goal: Record<string, unknown>) => goalRow.safeParse({ id: id(1), ...goal }).success

  it('a body goal needs a weekly rate inside its own range, and no ceiling or date', () => {
    expect(goalRow.parse({ id: id(1), kind: 'lose', ratePctPerWeek: -0.5 })).toEqual({
      id: id(1),
      kind: 'lose',
      primary: false,
      ratePctPerWeek: -0.5,
      ceilingMiles: null,
      eventDate: null,
      name: null,
      note: null,
    })
    expect(ok({ kind: 'lose' })).toBe(false)
    expect(ok({ kind: 'lose', ratePctPerWeek: -1 })).toBe(true)
    expect(ok({ kind: 'lose', ratePctPerWeek: -1.1 })).toBe(false)
    // A loss goal cannot carry a gain, nor a gain a loss.
    expect(ok({ kind: 'lose', ratePctPerWeek: 0.25 })).toBe(false)
    expect(ok({ kind: 'gain', ratePctPerWeek: 0.5 })).toBe(true)
    expect(ok({ kind: 'gain', ratePctPerWeek: 0.6 })).toBe(false)
    expect(ok({ kind: 'gain', ratePctPerWeek: -0.25 })).toBe(false)
    expect(ok({ kind: 'recomp', ratePctPerWeek: 0 })).toBe(true)
    expect(ok({ kind: 'maintain', ratePctPerWeek: 0.3 })).toBe(false)
    expect(ok({ kind: 'lose', ratePctPerWeek: -0.5, ceilingMiles: 25 })).toBe(false)
    expect(ok({ kind: 'lose', ratePctPerWeek: -0.5, eventDate: '2027-04-18' })).toBe(false)
  })

  it('a base goal needs a weekly ceiling of at most 35 miles, and no rate or date', () => {
    expect(ok({ kind: 'base', ceilingMiles: 25 })).toBe(true)
    expect(ok({ kind: 'base', ceilingMiles: 35 })).toBe(true)
    expect(ok({ kind: 'base', ceilingMiles: 36 })).toBe(false)
    expect(ok({ kind: 'base', ceilingMiles: 0 })).toBe(false)
    expect(ok({ kind: 'base' })).toBe(false)
    expect(ok({ kind: 'base', ceilingMiles: 25, ratePctPerWeek: 0 })).toBe(false)
  })

  it('an event needs a date, and no rate or ceiling', () => {
    expect(ok({ kind: 'marathon', eventDate: '2027-04-18', name: ' Spring marathon ' })).toBe(true)
    expect(ok({ kind: 'marathon' })).toBe(false)
    expect(ok({ kind: 'marathon', eventDate: 'April' })).toBe(false)
    expect(ok({ kind: 'marathon', eventDate: '2027-04-18', ceilingMiles: 30 })).toBe(false)
    expect(ok({ kind: 'marathon', eventDate: '2027-04-18', ratePctPerWeek: 0 })).toBe(false)
    expect(ok({ kind: 'couch-to-moon', eventDate: '2027-04-18' })).toBe(false)
  })

  it('settings from before the profile parse with nothing answered', () => {
    const settings = settingsRow.parse({ id: id(3), displayName: 'A', unit: 'kg' })
    expect(settings.profile).toEqual({
      sex: null,
      birthYear: null,
      heightCm: null,
      maxHr: null,
      injuryLast12Months: null,
      restartingRunning: null,
    })
    const profile = { ...settings.profile, sex: 'female', birthYear: 1990, heightCm: 168 }
    expect(settingsRow.parse({ ...settings, profile }).profile).toEqual(profile)
    expect(
      settingsRow.safeParse({ ...settings, profile: { ...profile, maxHr: 300 } }).success,
    ).toBe(false)
  })
})

describe('cardio sessions (step 5a)', () => {
  const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
  const run = {
    id: id(1),
    source: 'health',
    externalId: '8f2c1a77-3b5d-4e0a-9c41-6d2e7f9a0b13',
    sport: 'run',
    startedAt: '2026-12-01T07:00:00Z',
    endedAt: '2026-12-01T07:42:00Z',
    durationS: 2400,
    distanceM: 8000,
  }
  const walk = {
    id: id(2),
    source: 'gym',
    sport: 'walk',
    startedAt: '2026-12-01T18:00:00Z',
    endedAt: '2026-12-01T18:30:00Z',
    durationS: 1800,
    machine: 'treadmill',
    speedKph: 4.8,
    gradePct: 12,
    kcal: 303,
    kcalLowConfidence: true,
  }
  const ok = (row: Record<string, unknown>) => cardioSessionRow.safeParse(row).success

  it('fills every optional field with null, so a missing number is never read as zero', () => {
    expect(cardioSessionRow.parse(run)).toEqual({
      ...run,
      avgHr: null,
      maxHr: null,
      zoneS: null,
      intensitySource: null,
      strain: null,
      machine: null,
      speedKph: null,
      gradePct: null,
      watts: null,
      level: null,
      kcal: null,
      kcalLowConfidence: false,
      rpe: null,
      note: null,
    })
    expect(ok(walk)).toBe(true)
  })

  it('a Health session carries its Health id and nothing else does', () => {
    expect(ok({ ...run, externalId: null })).toBe(false)
    expect(ok({ ...walk, externalId: 'abc' })).toBe(false)
    expect(ok({ ...run, source: 'manual', externalId: null })).toBe(true)
  })

  it('ends after it starts, and moving time fits inside it', () => {
    expect(ok({ ...run, endedAt: run.startedAt })).toBe(false)
    expect(ok({ ...run, endedAt: '2026-12-01T06:59:00Z' })).toBe(false)
    expect(ok({ ...run, durationS: 2520 })).toBe(true)
    expect(ok({ ...run, durationS: 2600 })).toBe(false)
    expect(ok({ ...run, durationS: 0 })).toBe(false)
  })

  it('machine settings belong to a gym session with a machine', () => {
    expect(ok({ ...walk, machine: null })).toBe(false)
    expect(ok({ ...run, machine: 'treadmill' })).toBe(false)
    expect(ok({ ...run, speedKph: 10 })).toBe(false)
    expect(ok({ ...run, watts: 150 })).toBe(false)
    expect(ok({ ...walk, machine: 'bike', speedKph: null, gradePct: null, watts: 150 })).toBe(true)
  })

  it("zones are six whole numbers of seconds with a named source; strain is the wearable's", () => {
    const zones = { zoneS: [0, 300, 900, 900, 300, 0], avgHr: 150, maxHr: 176 }
    expect(ok({ ...run, ...zones, intensitySource: 'health-hr' })).toBe(true)
    expect(ok({ ...run, ...zones })).toBe(false)
    expect(ok({ ...run, ...zones, intensitySource: 'whoop', strain: 11.4 })).toBe(true)
    expect(ok({ ...run, ...zones, intensitySource: 'health-hr', strain: 11.4 })).toBe(false)
    expect(ok({ ...run, intensitySource: 'whoop', zoneS: [0, 300, 900, 900, 300] })).toBe(false)
    expect(ok({ ...run, intensitySource: 'whoop', zoneS: [0, 300, 900, 900, 300, 0.5] })).toBe(
      false,
    )
    expect(ok({ ...run, intensitySource: 'whoop', avgHr: 300 })).toBe(false)
  })

  it('takes an effort rating from 0 to 10', () => {
    expect(ok({ ...run, rpe: 6 })).toBe(true)
    expect(ok({ ...run, rpe: 11 })).toBe(false)
  })
})

describe('session effort on a workout (step 6a)', () => {
  const workout = {
    id: '018f693a-db81-7f20-b82c-0000000000a1',
    routineId: null,
    startedAt: '2026-12-08T18:00:00+01:00',
    endedAt: '2026-12-08T19:00:00+01:00',
    name: null,
    note: null,
  }

  it('a workout from before the rating parses as not rated', () => {
    expect(workoutRow.parse(workout).rpe).toBeNull()
  })

  it('takes a rating from 0 to 10 in half steps, and nothing else', () => {
    expect(workoutRow.parse({ ...workout, rpe: 7.5 }).rpe).toBe(7.5)
    expect(workoutRow.parse({ ...workout, rpe: 0 }).rpe).toBe(0)
    for (const rpe of [-1, 10.5, 7.3, Number.NaN])
      expect(workoutRow.safeParse({ ...workout, rpe }).success).toBe(false)
  })
})

describe('plan versions (step 7c)', () => {
  const planned = planRuns({
    today: '2026-12-09',
    weekStart: 'monday',
    goal: { kind: 'marathon', eventDate: '2027-03-07' },
    longestKm: 16,
    weeklyKm: 32,
    runsPerWeek: 3,
    conservative: false,
  })
  if (planned.status !== 'planned') throw new Error('expected a plan')
  const version = {
    id: '018f693a-db81-7f20-b82c-0000000000b1',
    goalId: '018f693a-db81-7f20-b82c-0000000000b2',
    createdAt: '2026-12-09T10:00:00+01:00',
    cause: 'created',
    kind: 'marathon',
    eventDate: '2027-03-07',
    startLongestKm: 16,
    startWeeklyKm: 32,
    runsPerWeek: 3,
    conservative: false,
    flags: planned.flags,
    weeks: planned.weeks,
  }

  it('stores what the planner made, as made', () => {
    const row = planVersionRow.parse(version)
    expect(row.weeks).toEqual(planned.weeks)
    expect(row).toMatchObject({ finishOnly: false, cause: 'created' })
  })

  it('refuses a plan with a run over 110% of the longest run of the prior 30 days', () => {
    const weeks = planned.weeks.map((week, i) =>
      i === 1
        ? { ...week, longKm: 22, runs: [{ kind: 'long', km: 22 }, ...week.runs.slice(1)] }
        : week,
    )
    const result = planVersionRow.safeParse({ ...version, weeks })
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error?.issues)).toMatch(/110%/)
    // Compressing the first week is refused the same way.
    const first = planned.weeks.map((week, i) =>
      i === 0 ? { ...week, longKm: 18, runs: [{ kind: 'long', km: 18 }] } : week,
    )
    expect(planVersionRow.safeParse({ ...version, weeks: first }).success).toBe(false)
  })

  it('refuses a week with no strength session, weeks out of order, and an event with no date', () => {
    const zero = planned.weeks.map((week, i) =>
      i === 12 ? { ...week, strength: { min: 0, max: 1 } } : week,
    )
    expect(planVersionRow.safeParse({ ...version, weeks: zero }).success).toBe(false)
    const shuffled = [...planned.weeks.slice(1), ...planned.weeks.slice(0, 1)]
    expect(planVersionRow.safeParse({ ...version, weeks: shuffled }).success).toBe(false)
    expect(planVersionRow.safeParse({ ...version, eventDate: null }).success).toBe(false)
    expect(planVersionRow.safeParse({ ...version, kind: 'base' }).success).toBe(false)
    expect(planVersionRow.safeParse({ ...version, kind: 'lose', eventDate: null }).success).toBe(
      false,
    )
  })
})
