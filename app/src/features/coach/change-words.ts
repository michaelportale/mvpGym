// The words a proposed change is listed in: a name for every field a change can carry, and its
// value with a unit. They follow the labels of the screens that edit the same field. The test walks
// core's mutation schemas, so a new field or choice without words fails there.
import { dayIndex, GOAL_KINDS, MOVEMENT_ROLES, MUSCLES, machineModelById } from '@mvpgym/core'
import { FIELD_LABEL } from '../body/measurement-model.ts'
import { DAY_TYPE_TEXT, NUTRIENT_LABEL } from '../body/nutrition-model.ts'
import { MACHINE_NAME, SPORT_NAME } from '../cardio/cardio-model.ts'
import { LOAD_KIND_NAMES } from '../exercises/exercise-detail-model.ts'
import { MECHANIC_NAMES } from '../exercises/exercises-model.ts'
import { rateWords } from '../goals/goals-model.ts'
import { EQUIPMENT_NAMES, words } from '../plan/custom-exercise-model.ts'
import { RULE_NAMES } from '../plan/item-model.ts'
import { dateLabel } from '../plan/schedule-model.ts'
import { LOAD_CONVENTIONS } from '../plan/stations-model.ts'

type NameFor = (id: string) => string | null
type Choices = Readonly<Record<string, string>>

/** By field, or by `scope.field` where one name means two things: a table, or the field around it. */
const FIELD: Choices = {
  ...FIELD_LABEL,
  ...NUTRIENT_LABEL,
  name: 'Name',
  note: 'Note',
  day: 'Day',
  kind: 'Kind',
  unit: 'Unit',
  value: 'Value',
  source: 'Source',
  position: 'Place in the list',
  equipment: 'Equipment',
  exerciseId: 'Exercise',
  exerciseIds: 'Exercises',
  routineId: 'Routine',
  workoutId: 'Workout',
  stationId: 'Station',
  goalId: 'Goal',
  group: 'Superset',
  load: 'Weight',
  reps: 'Reps',
  rpe: 'Effort, 0 to 10',
  startedAt: 'Start',
  endedAt: 'End',
  eventDate: 'Date',

  // Exercises, stations and gyms
  'exercises.primary': 'Main muscles',
  secondary: 'Secondary muscles',
  mechanic: 'Type',
  loadKind: 'How it’s loaded',
  perSide: 'One side at a time',
  loadMeans: 'Weight counts',
  role: 'Movement',
  instructions: 'Steps',
  images: 'Pictures',
  maker: 'Maker',
  model: 'Model',
  loadConvention: 'Weight counts',
  gymId: 'Gym',
  machineModelId: 'Machine model',

  // An exercise in a routine
  targetSets: 'Sets',
  targetRir: 'Reps in reserve',
  restSeconds: 'Rest between sets',
  'pyramid.restSeconds': 'Rest',
  progression: 'Progression',
  step: 'Step',
  deload: 'Deload',
  afterMisses: 'Misses in a row',
  factor: 'Deload to',
  maxSets: 'Most sets before adding load',
  intensifier: 'Intensifier',
  count: 'Drops after each set',
  percent: 'Each drop lighter by',
  totalReps: 'Total reps',
  'intensifier.restSeconds': 'Rest between bursts',
  pyramid: 'Pyramid sets',
  min: 'At least',
  max: 'At most',

  // Logged sets
  'sets.kind': 'Set type',
  'sets.position': 'Place in the workout',
  rir: 'Reps in reserve',
  completedAt: 'Done',
  parentId: 'Follows',
  side: 'Side',

  // Settings
  displayName: 'Display name',
  'settings.unit': 'Units',
  weekStart: 'Week starts on',
  burstRestSeconds: 'Rest between rest-pause bursts',
  bar: 'Bar weight',
  plates: 'Plates',
  sizes: 'Sizes',
  nutritionTargets: 'Nutrition targets',
  ...DAY_TYPE_TEXT,
  goalWeight: 'Goal weight',
  currentGymId: 'Current gym',
  noLossTargets: 'Never set weight-loss targets',
  profile: 'About you',
  sex: 'Sex',
  birthYear: 'Birth year',
  heightCm: 'Height',
  maxHr: 'Highest heart rate',
  'profile.maxHr': 'Measured max heart rate',
  injuryLast12Months: 'Injury in the last 12 months',
  restartingRunning: 'New or returning to running',

  // Goals and running plans
  'goals.kind': 'Goal',
  'goals.primary': 'Main goal',
  ratePctPerWeek: 'Weight change',
  ceilingMiles: 'Most miles a week',
  'plan_versions.kind': 'Plan for',
  createdAt: 'Made',
  cause: 'Why it was made',
  startLongestKm: 'Longest run at the start',
  startWeeklyKm: 'Weekly distance at the start',
  runsPerWeek: 'Runs a week',
  conservative: 'Builds up more slowly',
  finishOnly: 'Plan to finish only',
  flags: 'Good to know',
  weeks: 'Weeks',
  index: 'Week',
  start: 'From',
  phase: 'Phase',
  cutback: 'Lighter week',
  km: 'Distance',
  longKm: 'Long run',
  runs: 'Runs',
  quality: 'Hard runs',
  easyShare: 'Easy running',
  strength: 'Strength sessions',
  race: 'Race',

  // Cardio
  externalId: 'Apple Health entry',
  sport: 'Sport',
  durationS: 'Moving time',
  distanceM: 'Distance',
  avgHr: 'Average heart rate',
  zoneS: 'Time in heart-rate zones',
  intensitySource: 'Heart rate from',
  strain: 'Strain',
  machine: 'Machine',
  speedKph: 'Speed',
  gradePct: 'Incline',
  watts: 'Watts',
  level: 'Level',
  kcalLowConfidence: 'Calories are a rough estimate',

  // Weigh-ins, measurements and nutrition
  measuredAt: 'Measured',
  healthSampleId: 'Apple Health entry',
  onlyHealthSampleId: 'Only the Apple Health entry',
  values: 'Measurements',
  totals: 'Totals',
  supplementIds: 'Supplements taken',
  dayType: 'Day type',
}

const wordsOf = (ids: readonly string[]): Choices =>
  Object.fromEntries(ids.map((id) => [id, words(id)]))
const UNITS: Choices = { kg: 'kg', lb: 'lb', cm: 'cm', in: 'in' }
const COUNTED: Choices = { total: 'as the total', each: 'per hand or side' }
const GOAL_NAMES: Choices = Object.fromEntries(GOAL_KINDS.map(({ id, name }) => [id, name]))

/** The words for a field that takes one of a few values. */
const CHOICE: Readonly<Record<string, Choices>> = {
  unit: UNITS,
  equipment: EQUIPMENT_NAMES,
  primary: wordsOf(MUSCLES),
  secondary: wordsOf(MUSCLES),
  mechanic: MECHANIC_NAMES,
  role: wordsOf(MOVEMENT_ROLES),
  loadKind: LOAD_KIND_NAMES,
  loadMeans: COUNTED,
  loadConvention: Object.fromEntries(LOAD_CONVENTIONS.map(({ id, name }) => [id, name])),
  source: { custom: 'Your own', manual: 'Typed in', health: 'Apple Health', gym: 'Gym machine' },
  'progression.kind': RULE_NAMES,
  'intensifier.kind': { drop: 'Drop-sets', restPause: 'Rest-pause' },
  'sets.kind': { warmup: 'Warm-up', working: 'Working set', drop: 'Drop', burst: 'Burst' },
  'goals.kind': GOAL_NAMES,
  'plan_versions.kind': GOAL_NAMES,
  'runs.kind': { long: 'Long', easy: 'Easy', quality: 'Hard' },
  side: { left: 'Left', right: 'Right' },
  weekStart: { monday: 'Monday', sunday: 'Sunday' },
  sex: { female: 'Female', male: 'Male' },
  dayType: DAY_TYPE_TEXT,
  phase: wordsOf(['base', 'build', 'peak', 'taper']),
  cause: {
    created: 'New plan',
    'date-changed': 'The date changed',
    rebuilt: 'Planned again',
    extended: 'More weeks added',
    restarted: 'Started over',
    'finish-only': 'Plan to finish only',
    skipped: 'Runs were skipped',
  },
  flags: {
    'runs-capped': 'The 110% rule holds the runs shorter',
    'under-two-runs': 'Some weeks have one run',
    'marathon-volume-low': 'Low weekly distance for a marathon',
  },
  sport: SPORT_NAME,
  machine: MACHINE_NAME,
  intensitySource: { whoop: 'WHOOP', 'health-hr': 'Apple Health' },
}

const share = (value: number) => `${Number((value * 100).toFixed(4))}%`
const after = (unit: string) => (value: number) => `${value}${unit}`
const fromOne = (value: number) => String(value + 1)

/** How a number is written; any other is written as it is. */
const NUMBER: Readonly<Record<string, (value: number) => string>> = {
  // Stored counting from 0.
  position: fromOne,
  index: fromOne,
  // The rest timer reads 0 as no rest of its own (core rest-timer.ts).
  'routine_items.restSeconds': (value) =>
    value === 0 ? '0 s, which uses your default' : `${value} s`,
  restSeconds: after(' s'),
  burstRestSeconds: after(' s'),
  zoneS: after(' s'),
  durationS: (value) =>
    [
      ...(value >= 60 ? [`${Math.floor(value / 60)} min`] : []),
      ...(value % 60 > 0 || value < 60 ? [`${value % 60} s`] : []),
    ].join(' '),
  kcal: after(' kcal'),
  proteinG: after(' g'),
  carbsG: after(' g'),
  fatG: after(' g'),
  fiberG: after(' g'),
  bodyFatPercent: after('%'),
  percent: after('%'),
  gradePct: after('%'),
  factor: share,
  easyShare: share,
  heightCm: after(' cm'),
  km: after(' km'),
  longKm: after(' km'),
  startLongestKm: after(' km'),
  startWeeklyKm: after(' km'),
  distanceM: after(' m'),
  speedKph: after(' km/h'),
  ratePctPerWeek: rateWords,
}

/** What an empty field means, where "none" would mislead. */
const EMPTY: Choices = {
  'routine_items.restSeconds': 'your default',
  'settings.restSeconds': 'the app’s default',
  burstRestSeconds: 'the app’s default',
  bar: 'the app’s default',
  plates: 'the app’s default',
  'pyramid.restSeconds': 'as the exercise',
  'pyramid.reps': 'as many as possible',
  targetRir: 'not set',
  rir: 'not set',
  rpe: 'not rated',
  deload: 'off',
  maxSets: 'the set target',
  stationId: 'any',
  'sets.stationId': 'none',
  'stations.gymId': 'any',
  loadMeans: 'as the exercise does',
}

/** Its entry for this field in this place, or for the field anywhere. */
function pick<T>(from: Readonly<Record<string, T>>, scope: string, key: string): T | undefined {
  const own = `${scope}.${key}`
  if (Object.hasOwn(from, own)) return from[own]
  return Object.hasOwn(from, key) ? from[key] : undefined
}

/** Whether a field, or one of its choices, has words here. */
export function hasWords(scope: string, key: string, choice?: string): boolean {
  return choice === undefined
    ? pick(FIELD, scope, key) !== undefined
    : Object.hasOwn(pick(CHOICE, scope, key) ?? {}, choice)
}

/** The table a change writes, as far as its fields need it to be told apart. */
export function tableOf(mutation: string): string {
  if (/RoutineItem$/.test(mutation)) return 'routine_items'
  if (/^(log|update|delete)Set$/.test(mutation)) return 'sets'
  if (/Exercise$/.test(mutation)) return 'exercises'
  if (/Goal$/.test(mutation)) return 'goals'
  if (/PlanVersion$/.test(mutation)) return 'plan_versions'
  if (/Station$/.test(mutation)) return 'stations'
  if (/(Settings|NutritionTarget)$/.test(mutation)) return 'settings'
  if (/Measurement$/.test(mutation)) return 'measurements'
  return ''
}

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)
/** "restDayHint", from a newer app, as "Rest day hint". */
const spelled = (key: string) =>
  words(key.replace(/([a-z0-9])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`))
const label = (scope: string, key: string) => pick(FIELD, scope, key) ?? spelled(key)

/** "Rest between sets", "Training day protein", "Left arm", "Creatine taken". */
export function fieldWords(table: string, path: readonly string[], nameFor: NameFor): string {
  const [field = '', entry, inner] = path
  if (entry === undefined) return label(table, field)
  if (field === 'supplementIds')
    return `${nameFor(entry) ?? 'A supplement this phone does not have'} taken`
  if (field === 'nutritionTargets')
    return `${label(field, entry)} ${inner === undefined ? 'targets' : lower(label(entry, inner))}`
  return [label(field, entry), ...(inner === undefined ? [] : [lower(label(entry, inner))])].join(
    ' ',
  )
}

/** Whether the calendar has this day. A stored proposal can hold any text, and a label throws. */
export const isDay = (day: string): boolean => dayIndex(day) !== null

/** "Fri 4 Dec 2026" */
const dateWords = (day: string) => `${dateLabel(day)} ${day.slice(0, 4)}`

/** The clock where it was logged, as its offset gives it; one stored in UTC says so. */
function timeWords(time: string): string {
  const seconds = time.slice(17, 19)
  const clock = `${time.slice(11, 16)}${/^\d\d$/.test(seconds) && seconds !== '00' ? `:${seconds}` : ''}`
  return `${dateWords(time.slice(0, 10))}, ${clock}${/Z$/i.test(time) ? ' UTC' : ''}`
}

/** What a field that points at something else holds. */
const POINTS = [
  'exerciseId',
  'exerciseIds',
  'routineId',
  'workoutId',
  'stationId',
  'gymId',
  'currentGymId',
  'goalId',
  'parentId',
  'supplementIds',
]
/** Lists whose entries are numbered. */
const NUMBERED: Choices = { pyramid: 'set', weeks: 'week' }

interface ValueContext {
  nameFor: NameFor
  /** The row the value is in: a measurement is in that row's unit. */
  row?: Readonly<Record<string, unknown>> | null
  /** The other exercises in the superset the value names; null when there is no telling. */
  partners?: readonly string[] | null
}

/** "with Barbell Curl and Barbell Squat" */
function partnerWords(ids: readonly string[], nameFor: NameFor): string {
  const names = ids.map((id) => nameFor(id) ?? 'an exercise this phone does not have')
  if (names.length === 0) return 'no exercise to alternate with'
  return `with ${[names.slice(0, -1).join(', '), ...names.slice(-1)].filter((part) => part !== '').join(' and ')}`
}

function textWords(scope: string, key: string, value: string, nameFor: NameFor): string {
  const choices = pick(CHOICE, scope, key)
  if (choices !== undefined)
    return Object.hasOwn(choices, value) ? (choices[value] ?? value) : value
  if (POINTS.includes(key)) return nameFor(value) ?? 'one this phone does not have'
  // The id says nothing; that it is part of one does, when its partners are not known.
  if (key === 'group') return 'yes'
  if (key === 'machineModelId') {
    const model = machineModelById(value)
    return model === undefined ? value : `${model.brand} ${model.model}`
  }
  if (/(At|Date)$|^(start|day)$/.test(key) && isDay(value.slice(0, 10))) {
    if (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value)) return timeWords(value)
    if (value.length === 10) return dateWords(value)
  }
  return value
}

/** A value in full: whatever is cut here would be approved unseen. */
function wordsFor(scope: string, key: string, value: unknown, context: ValueContext): string {
  if (value === null || value === undefined) return pick(EMPTY, scope, key) ?? 'none'
  if (typeof value === 'string') return textWords(scope, key, value, context.nameFor)
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  if (typeof value === 'number') {
    if (scope === 'values' && typeof context.row?.unit === 'string')
      return `${value} ${context.row.unit}`
    return pick(NUMBER, scope, key)?.(value) ?? String(value)
  }
  if (typeof value !== 'object') return String(value)
  if (Array.isArray(value)) {
    const each = value.map((entry, i) => {
      const said = wordsFor(scope, key, entry, context)
      if (typeof entry !== 'object' || entry === null) return said
      const name = pick(NUMBERED, scope, key)
      return name === undefined ? `(${said})` : `${name} ${i + 1} (${said})`
    })
    return each.join(', ') || 'none'
  }
  const { value: amount, unit, min, max, sizes, ...rest } = value as Record<string, unknown>
  if (Object.keys(rest).length === 0) {
    const given = Object.keys(value).sort().join()
    if (given === 'unit,value') return `${amount} ${unit}`
    if (given === 'max,min') return min === max ? `${min}` : `${min} to ${max}`
    if (given === 'sizes,unit' && Array.isArray(sizes)) return `${sizes.join(', ')} ${unit}`
  }
  const { kind } = value as Record<string, unknown>
  const parts = Object.entries(value).map(([field, inner]) => {
    // Triple always deloads: without a rule here it follows the app's own (core progression.ts).
    const own = inner === null && field === 'deload' && kind === 'triple'
    const said = own ? 'the app’s default' : wordsFor(key, field, inner, context)
    if (field === 'kind') return said
    return `${lower(label(key, field))} ${said.includes(', ') ? `(${said})` : said}`
  })
  return parts.join(', ') || 'none'
}

export function valueWords(
  table: string,
  path: readonly string[],
  value: unknown,
  context: ValueContext,
): string {
  // A tick is there or it is not.
  if (path[0] === 'supplementIds' && path.length > 1) return value === true ? 'yes' : 'no'
  if (path[0] === 'group' && value !== null && context.partners != null)
    return partnerWords(context.partners, context.nameFor)
  return wordsFor(path.at(-2) ?? table, path.at(-1) ?? '', value, context)
}
