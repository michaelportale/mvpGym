import { describe, expect, it } from 'vitest'
import { type EnergyView, energyNotes } from './energy.ts'
import { bodyGoalOf, liveGoals, targetsFromRows } from './goal-targets.ts'
import type { RowReader } from './replica.ts'
import { addDays } from './schedule.ts'
import type { TrainingRow, TrainingTable } from './training-mutations.ts'

const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const NOW = Date.parse('2026-12-09T12:00:00Z')
const TODAY = '2026-12-09'
const back = (days: number) => addDays(TODAY, -days)

function reader(tables: Partial<Record<TrainingTable, TrainingRow[]>>): RowReader {
  return {
    read: (table, rowId) => tables[table]?.find((row) => row.id === rowId),
    readArchived: (table, rowId) => tables[table]?.find((row) => row.id === rowId),
    list: (table) => tables[table] ?? [],
  }
}

const goals: TrainingRow[] = [
  { id: id(1), kind: '10k', eventDate: '2027-05-01' },
  { id: id(2), kind: 'marathon', eventDate: '2027-04-18', primary: true },
  { id: id(3), kind: 'base', ceilingMiles: 25 },
  { id: id(4), kind: 'lose', ratePctPerWeek: -0.5 },
  { id: id(5), kind: 'half', eventDate: '2027-03-01' },
]
// A synthetic athlete.
const settings: TrainingRow = {
  id: id(9),
  displayName: 'Sam',
  unit: 'kg',
  profile: {
    sex: 'male',
    birthYear: 1996,
    heightCm: 180,
    maxHr: null,
    injuryLast12Months: null,
    restartingRunning: null,
  },
}
const weighIn = (n: number, ago: number, kg: number): TrainingRow => ({
  id: id(n),
  day: back(ago),
  load: { value: kg, unit: 'kg' },
  measuredAt: `${back(ago)}T07:00:00Z`,
  source: 'manual',
})

describe('goals read from rows', () => {
  it('lists the primary goal first, then body, base and events by date', () => {
    expect(liveGoals(reader({ goals })).map((goal) => goal.id)).toEqual([
      id(2),
      id(4),
      id(3),
      id(5),
      id(1),
    ])
    expect(bodyGoalOf(liveGoals(reader({ goals })))).toEqual({
      kind: 'lose',
      ratePctPerWeek: -0.5,
    })
    expect(bodyGoalOf(liveGoals(reader({ goals: goals.slice(0, 3) })))).toBeNull()
  })

  it('computes the targets from settings, weigh-ins, nutrition days and workouts', () => {
    const view = reader({
      goals,
      settings: [settings],
      weigh_ins: [weighIn(20, 1, 80)],
    })
    const result = targetsFromRows(view, NOW, 0)
    expect(result.goal?.id).toBe(id(4))
    expect(result.bodyGoal).toEqual({ kind: 'lose', ratePctPerWeek: -0.5, chosen: true })
    expect(result.energy.weightKg).toBe(80)
    // No workouts logged: factor 1.2 on 1780 kcal at rest.
    // The goal asks for 440 kcal less; a fifth of spending is 428.
    expect(result.energy.tdee).toEqual({ kcal: 2140, low: 1710, high: 2560, basis: 'seed' })
    expect(result.energy.targets).toMatchObject({ kcal: 1710, proteinG: 152 })
    expect(result.notes).toEqual(energyNotes(result.energy))
  })

  it('holds weight by default: with no body goal chosen the target is the estimate itself', () => {
    const view = reader({
      goals: goals.slice(0, 3),
      settings: [settings],
      weigh_ins: [weighIn(20, 1, 80)],
    })
    const result = targetsFromRows(view, NOW, 0)
    expect(result.goal).toBeNull()
    expect(result.bodyGoal).toEqual({ kind: 'maintain', ratePctPerWeek: 0, chosen: false })
    expect(result.energy.targets).toMatchObject({ kcal: 2140, deltaKcal: 0, proteinGPerKg: 1.6 })
  })

  it('counts a day with no type as a training day when a workout ended on it', () => {
    const day = (n: number, ago: number): TrainingRow => ({
      id: id(n),
      day: back(ago),
      totals: { kcal: 2400, proteinG: 150, carbsG: 150, fatG: 80, fiberG: 30 },
      dayType: null,
      note: null,
      supplementIds: [],
    })
    const workout = (n: number, ago: number): TrainingRow => ({
      id: id(n),
      startedAt: `${back(ago)}T17:00:00+00:00`,
      endedAt: `${back(ago)}T18:00:00+00:00`,
    })
    const view = reader({
      goals,
      settings: [settings],
      weigh_ins: [weighIn(20, 1, 80)],
      nutrition_days: [day(30, 1), day(31, 2), day(32, 3)],
      workouts: [workout(40, 1), workout(41, 3)],
    })
    // 150 g on an 80 kg athlete is 1.9 g/kg on the two days that were trained.
    expect(targetsFromRows(view, NOW, 0).energy.lowCarb).toEqual({ days: 2, meanGPerKg: 1.9 })
  })

  it('counts cardio sessions as sessions in the activity estimate', () => {
    const cardio = (n: number, ago: number): TrainingRow => ({
      id: id(n),
      startedAt: `${back(ago)}T07:00:00+00:00`,
      endedAt: `${back(ago)}T07:40:00+00:00`,
    })
    const base = { goals, settings: [settings], weigh_ins: [weighIn(20, 1, 80)] }
    const idle = targetsFromRows(reader(base), NOW, 0).energy.tdee?.kcal
    // Four runs in four weeks is one session a week: the next activity factor up.
    const runs = [cardio(50, 2), cardio(51, 9), cardio(52, 16), cardio(53, 23)]
    const active = targetsFromRows(reader({ ...base, cardio_sessions: runs }), NOW, 0).energy.tdee
    expect(idle).toBe(2140)
    expect(active?.kcal).toBe(2450)
  })

  it('says what is missing when nothing is set up', () => {
    const result = targetsFromRows(reader({}), NOW, 0)
    expect(result.goal).toBeNull()
    expect(result.bodyGoal).toEqual({ kind: 'maintain', ratePctPerWeek: 0, chosen: false })
    expect(result.energy.missing).toEqual(['sex', 'birthYear', 'heightCm', 'weight'])
    expect(result.notes).toEqual([
      'An estimate needs your sex, birth year, height and a weigh-in from the last 60 days.',
    ])
  })
})

describe('energy notes', () => {
  const targets: NonNullable<EnergyView['targets']> = {
    kcal: 2260,
    deltaKcal: -500,
    capped: 'deficit',
    effectiveRatePct: -0.57,
    proteinGPerKg: 1.9,
    proteinG: 152,
    carbsFloorG: 240,
  }
  const view: EnergyView = {
    weightKg: 80,
    weightDay: back(1),
    missing: [],
    observedRatePct: null,
    tdee: { kcal: 2760, low: 2210, high: 3310, basis: 'seed' },
    targets: null,
    refused: null,
    lowCarb: null,
  }

  it('states the seed with its band and where it comes from', () => {
    expect(energyNotes(view)).toEqual([
      'Spending is a starting estimate from the Mifflin-St Jeor formula and a conventional ' +
        'activity factor: about 2760 kcal a day, likely between 2210 and 3310. It switches to ' +
        'your own logs after 14 logged days.',
    ])
  })

  it('states the adaptive estimate with its limit', () => {
    const notes = energyNotes({
      ...view,
      tdee: { kcal: 2760, low: 2480, high: 3040, basis: 'adaptive' },
    })
    expect(notes[0]).toContain('logged intake and weight trend')
    expect(notes[0]).toContain('not for the absolute number')
  })

  it('explains a capped target and the low-carbohydrate flag without diagnosing', () => {
    const notes = energyNotes({
      ...view,
      targets,
      lowCarb: { days: 2, meanGPerKg: 2.6 },
    })
    expect(notes[1]).toBe(
      "The goal's rate needs a deficit above 500 kcal a day. The target stops there, about " +
        '-0.57% of body weight a week: at most 500 kcal and 20% of spending.',
    )
    expect(notes[2]).toBe(
      'Logged training days averaged 2.6 g/kg of carbohydrate over the last week, under 3 g/kg. ' +
        'That can be a sign of eating too little for the training. It is not a diagnosis.',
    )
    expect(energyNotes({ ...view, targets: { ...targets, capped: 'surplus' } })[1]).toContain(
      'surplus above 20% of spending',
    )
  })
})
