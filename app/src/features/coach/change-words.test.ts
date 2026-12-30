import { TABLE_ROWS, trainingMutations } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { fieldWords, hasWords, tableOf, valueWords } from './change-words.ts'

const names: Record<string, string> = { p1: 'Push', s1: 'Leg press' }
const nameFor = (id: string) => names[id] ?? null
const say = (table: string, field: string, value: unknown, row = {}) =>
  `${fieldWords(table, [field], nameFor)}: ${valueWords(table, [field], value, { nameFor, row })}`

interface Json {
  properties?: Record<string, Json>
  items?: Json | Json[]
  prefixItems?: Json[]
  anyOf?: Json[]
  oneOf?: Json[]
  allOf?: Json[]
  enum?: unknown[]
  const?: unknown
}

/** Every field a change can carry, with the choices it allows, as `scope.field`. */
function fieldsOf(json: Json, scope: string, out: Map<string, Set<string>>) {
  for (const [key, field] of Object.entries(json.properties ?? {})) {
    if (scope === '' && (key === 'patch' || key === 'id')) {
      if (key === 'patch') fieldsOf(field, '', out)
      continue
    }
    const at = `${scope}.${key}`
    const choices = out.get(at) ?? new Set<string>()
    out.set(at, choices)
    choicesOf(field, choices)
    fieldsOf(field, key, out)
  }
  for (const part of [
    ...(json.anyOf ?? []),
    ...(json.oneOf ?? []),
    ...(json.allOf ?? []),
    ...(json.prefixItems ?? []),
    ...[json.items ?? []].flat(),
  ])
    fieldsOf(part, scope, out)
}
function choicesOf(json: Json, out: Set<string>) {
  for (const one of [...(json.enum ?? []), json.const]) if (typeof one === 'string') out.add(one)
  for (const part of [...(json.anyOf ?? []), ...(json.oneOf ?? []), ...[json.items ?? []].flat()])
    choicesOf(part, out)
}

/**
 * The schedule has its own words, a tick or a single target is worded as the entry it writes (both
 * in coach-model.test.ts), and the last two are never inside a proposal.
 */
const ELSEWHERE = [
  'editPlan',
  'updatePlan',
  'setSupplementTick',
  'setNutritionTarget',
  'proposeChange',
  'decideProposal',
]

const TABLES = [
  'exercises',
  'routines',
  'routine_items',
  'workouts',
  'sets',
  'settings',
  'stations',
  'gyms',
  'goals',
  'plan_versions',
  'cardio_sessions',
  'weigh_ins',
  'measurements',
  'nutrition_days',
  'supplements',
] as const

describe('the words of a proposed change', () => {
  it('has words for every field a change can carry, and for every choice', () => {
    const missing: string[] = []
    let seen = 0
    for (const mutation of trainingMutations) {
      if (ELSEWHERE.includes(mutation.name)) continue
      const fields = new Map<string, Set<string>>()
      fieldsOf(mutation.inputSchema() as Json, '', fields)
      const table = tableOf(mutation.name)
      for (const [at, choices] of fields) {
        const [scope, key = ''] = at.split('.')
        seen++
        if (!hasWords(scope || table, key)) missing.push(`${mutation.name} ${at}`)
        // Exercise ids are named from the catalogue.
        if (/exerciseIds?$/i.test(key)) continue
        for (const choice of choices)
          if (!hasWords(scope || table, key, choice))
            missing.push(`${mutation.name} ${at} = ${choice}`)
      }
    }
    // A new row is listed as it is stored, which can hold more than the change named.
    for (const table of TABLES)
      for (const key of Object.keys(TABLE_ROWS[table].shape))
        if (key !== 'id' && !hasWords(table, key)) missing.push(`${table}.${key}`)
    expect(missing).toEqual([])
    expect(seen).toBeGreaterThan(100)
  })

  it('says a routine exercise as its own screen does', () => {
    expect(say('routine_items', 'targetSets', 3)).toBe('Sets: 3')
    expect(say('routine_items', 'reps', { min: 8, max: 12 })).toBe('Reps: 8 to 12')
    expect(say('routine_items', 'targetRir', 2)).toBe('Reps in reserve: 2')
    expect(say('routine_items', 'restSeconds', 120)).toBe('Rest between sets: 120 s')
    // Without its own rest an exercise takes the default: it is not "no rest".
    expect(say('routine_items', 'restSeconds', null)).toBe('Rest between sets: your default')
    // Stored from 0, shown from 1.
    expect(say('routine_items', 'position', 0)).toBe('Place in the list: 1')
    expect(say('routine_items', 'stationId', null)).toBe('Station: any')
    expect(say('routine_items', 'stationId', 's1')).toBe('Station: Leg press')
    const step = { value: 2.5, unit: 'kg' }
    const deload = { afterMisses: 3, factor: 0.9 }
    expect(say('routine_items', 'progression', { kind: 'double', step, deload })).toBe(
      'Progression: Double, step 2.5 kg, deload (misses in a row 3, deload to 90%)',
    )
    expect(say('routine_items', 'progression', { kind: 'none' })).toBe('Progression: None')
    expect(say('routine_items', 'intensifier', { kind: 'drop', count: 2, percent: 20 })).toBe(
      'Intensifier: Drop-sets, drops after each set 2, each drop lighter by 20%',
    )
    const pyramid = [
      { reps: 10, load: { value: 60, unit: 'kg' }, restSeconds: 90 },
      { reps: null, load: null, restSeconds: null },
    ]
    expect(say('routine_items', 'pyramid', pyramid)).toBe(
      'Pyramid sets: set 1 (reps 10, weight 60 kg, rest 90 s), set 2 (reps as many as possible, weight none, rest as the exercise)',
    )
  })

  it('says what an empty or zero value does, not just that it is empty', () => {
    const step = { value: 2.5, unit: 'kg' }
    const progression = (kind: string, more = {}) =>
      say('routine_items', 'progression', { kind, step, deload: null, ...more })
    // Triple deloads by the app's own rule when none is given; the others do not.
    expect(progression('triple', { maxSets: null })).toBe(
      'Progression: Triple, step 2.5 kg, deload the app’s default, most sets before adding load the set target',
    )
    expect(progression('double')).toBe('Progression: Double, step 2.5 kg, deload off')
    // "None" would read as training to failure.
    expect(say('routine_items', 'targetRir', null)).toBe('Reps in reserve: not set')
    expect(say('routine_items', 'targetRir', 0)).toBe('Reps in reserve: 0')
    expect(say('sets', 'rir', null)).toBe('Reps in reserve: not set')
    expect(say('workouts', 'rpe', null)).toBe('Effort, 0 to 10: not rated')
    expect(say('sets', 'stationId', null)).toBe('Station: none')
    // The rest timer reads 0 as the default (core rest-timer.ts).
    expect(say('routine_items', 'restSeconds', 0)).toBe(
      'Rest between sets: 0 s, which uses your default',
    )
  })

  it('shows a date that is not one as it is', () => {
    expect(say('goals', 'eventDate', '2026-13-45')).toBe('Date: 2026-13-45')
    expect(say('workouts', 'startedAt', '2026-13-45T10:00:00Z')).toBe('Start: 2026-13-45T10:00:00Z')
  })

  it('says goals and settings with their units', () => {
    expect(say('goals', 'ratePctPerWeek', -0.5)).toBe(
      'Weight change: Lose 0.5% of body weight a week',
    )
    expect(say('goals', 'kind', 'half')).toBe('Goal: Half marathon')
    expect(say('goals', 'ceilingMiles', 25)).toBe('Most miles a week: 25')
    expect(say('goals', 'eventDate', '2027-06-01')).toBe('Date: Tue 1 Jun 2027')
    expect(say('settings', 'plates', { unit: 'kg', sizes: [20, 10] })).toBe('Plates: 20, 10 kg')
    const target = ['nutritionTargets', 'training', 'proteinG']
    expect(fieldWords('settings', target, nameFor)).toBe('Training day protein')
    expect(valueWords('settings', target, 150, { nameFor })).toBe('150 g')
    expect(fieldWords('measurements', ['values', 'leftArm'], nameFor)).toBe('Left arm')
    expect(
      valueWords('measurements', ['values', 'leftArm'], 38, { nameFor, row: { unit: 'cm' } }),
    ).toBe('38 cm')
  })

  it('says times in their own clock, and which clock when it is UTC', () => {
    expect(say('workouts', 'startedAt', '2026-12-04T18:05:00+01:00')).toBe(
      'Start: Fri 4 Dec 2026, 18:05',
    )
    expect(say('workouts', 'startedAt', '2026-12-04T10:00:30.000Z')).toBe(
      'Start: Fri 4 Dec 2026, 10:00:30 UTC',
    )
    expect(say('cardio_sessions', 'durationS', 1830)).toBe('Moving time: 30 min 30 s')
  })

  it('never rewrites what someone typed, and never shows an id', () => {
    expect(say('routine_items', 'note', 'keep restSeconds at 90')).toBe(
      'Note: keep restSeconds at 90',
    )
    expect(say('routines', 'note', 'p1')).toBe('Note: p1')
    expect(say('workouts', 'routineId', 'p1')).toBe('Routine: Push')
    expect(say('workouts', 'routineId', 'gone')).toBe('Routine: one this phone does not have')
  })

  it('still shows a field from a newer app, spelled as words', () => {
    expect(hasWords('routines', 'restDayHint')).toBe(false)
    expect(say('routines', 'restDayHint', { maxDays: 2 })).toBe('Rest day hint: max days 2')
  })
})
