// Strength ratios between related lifts (structural balance), from best estimated 1-rep maxes in a
// trailing window. Only like-for-like lifts are compared: each side is a fixed list of catalogue
// exercises, and anything else (custom, dumbbell, machine, Smith, incline, front squat, chin-up,
// assisted) gives no ratio. Bands come from the register; outside the balanced band reads
// "borderline" or "unusual", never "weak", and no injury claim is made.

import { bestE1RM, estimate1RM } from './e1rm.ts'
import { loadMeansOf } from './exercise.ts'
import { dayIndex, localDate, localDayOf, MS_PER_DAY } from './local-day.ts'
import { machineOf } from './machine-history.ts'
import type { ExerciseLookup } from './prs.ts'
import { REGISTER, type Register, type RuleId, ruleValue } from './science.ts'
import { isDone, isFinished, type Load, loadKg, type SetLog, type Workout } from './workout.ts'

export type LiftGroup = 'bench' | 'row' | 'pullup' | 'squat' | 'deadlift' | 'press'

/** The catalogue exercises each side may use, chosen by hand and on purpose kept narrow. */
export const BALANCE_LIFTS: Readonly<Record<LiftGroup, readonly string[]>> = {
  bench: ['Barbell_Bench_Press_-_Medium_Grip', 'Bench_Press_-_Powerlifting'],
  row: ['Bent_Over_Barbell_Row', 'Seated_Cable_Rows'],
  pullup: ['Pullups', 'Weighted_Pull_Ups'],
  squat: ['Barbell_Squat', 'Barbell_Full_Squat'],
  deadlift: ['Barbell_Deadlift', 'Sumo_Deadlift'],
  press: ['Standing_Military_Press', 'Barbell_Shoulder_Press', 'Seated_Barbell_Military_Press'],
}

/**
 * Groups whose lifts load differently (a barbell against a cable stack). They take the first lift
 * in list order that has an estimate rather than the heaviest, so a barbell row is always used
 * over a cable row when both exist. Other groups' lifts load alike and take the heaviest.
 */
const FIRST_WITH_DATA: ReadonlySet<LiftGroup> = new Set(['row'])

const GROUP_WORDS: Readonly<Record<LiftGroup, string>> = {
  bench: 'bench press',
  row: 'row',
  pullup: 'pull-up',
  squat: 'squat',
  deadlift: 'deadlift',
  press: 'overhead press',
}

export type RatioId =
  | 'bench-row'
  | 'bench-pullup'
  | 'squat-deadlift'
  | 'bench-squat'
  | 'press-bench'
  | 'press-pullup'

interface RatioDef {
  id: RatioId
  top: LiftGroup
  bottom: LiftGroup
  /** The banded rule, or null for a ratio shown without a verdict. */
  rule: RuleId | null
  /** Who the range is drawn from, in a few words; null without a range. */
  from: string | null
}

const RATIOS: readonly RatioDef[] = [
  {
    id: 'bench-row',
    top: 'bench',
    bottom: 'row',
    rule: 'balance-bench-row',
    from: 'elite athletes',
  },
  {
    id: 'bench-pullup',
    top: 'bench',
    bottom: 'pullup',
    rule: 'balance-bench-pullup',
    from: 'rugby players',
  },
  {
    id: 'squat-deadlift',
    top: 'squat',
    bottom: 'deadlift',
    rule: 'balance-squat-deadlift',
    from: 'powerlifters',
  },
  {
    id: 'bench-squat',
    top: 'bench',
    bottom: 'squat',
    rule: 'balance-bench-squat',
    from: 'powerlifters',
  },
  { id: 'press-bench', top: 'press', bottom: 'bench', rule: null, from: null },
  { id: 'press-pullup', top: 'press', bottom: 'pullup', rule: null, from: null },
]

export type BalanceBand = 'balanced' | 'borderline' | 'unusual'

export interface RatioSide {
  exerciseId: string
  name: string
  /** Best estimated 1-rep max in kg; for the pull-up, body weight plus added load. */
  e1rmKg: number
}

export interface StrengthRatio {
  id: RatioId
  /** "Bench press ÷ row". */
  title: string
  /** Rounded to 2 decimals; the band is read from this rounded value. */
  value: number
  /** Null for overhead press ratios, which have no study data. */
  band: BalanceBand | null
  /** The register entry that explains this ratio. */
  rule: RuleId
  /** One plain sentence: the value, the band in words and the range it was compared with. */
  text: string
  top: RatioSide
  bottom: RatioSide
}

export interface BalanceWeighIn {
  day: string
  load: Load
}

export interface StructuralBalanceOptions {
  now: number
  /** The device's UTC offset in minutes, used to date weigh-ins. */
  timeZoneOffset: number
  register?: Register
}

const round2 = (value: number) => Math.round(value * 100) / 100

/** A pull-up set's estimate: body weight plus any added load. */
function pullupE1rm(set: SetLog, bodyKg: number, register: Register): number | null {
  if (set.reps === null) return null
  const added = set.load === null ? 0 : loadKg(set.load)
  if (added === null || added < 0) return null
  return estimate1RM(bodyKg + added, set.reps, set.rir, { register })
}

/** A set with the body weight in kg on its workout's day, or null when none is known. */
interface DatedSet {
  set: SetLog
  bodyKg: number | null
}

function bestSide(
  group: LiftGroup,
  dated: readonly DatedSet[],
  lookup: ExerciseLookup,
  register: Register,
): RatioSide | null {
  const sets = dated.map((entry) => entry.set)
  let best: RatioSide | null = null
  for (const id of BALANCE_LIFTS[group]) {
    const exercise = lookup(id)
    if (exercise === undefined || exercise.source !== 'catalogue') continue
    if (loadMeansOf(exercise) !== 'total' || exercise.perSide) continue
    let kg: number | null = null
    if (group === 'pullup') {
      if (exercise.loadKind === 'assisted') continue
      for (const { set, bodyKg } of dated) {
        if (set.exerciseId !== id || set.kind !== 'working' || !isDone(set)) continue
        if (bodyKg === null) continue
        const estimate = pullupE1rm(set, bodyKg, register)
        if (estimate !== null && (kg === null || estimate > kg)) kg = estimate
      }
    } else {
      kg = bestE1RM(sets, exercise, { register })?.kg ?? null
    }
    if (kg !== null && (best === null || kg > best.e1rmKg))
      best = { exerciseId: id, name: exercise.name, e1rmKg: kg }
    if (best !== null && FIRST_WITH_DATA.has(group)) return best
  }
  return best
}

function bandOf(value: number, rule: RuleId, register: Register): BalanceBand {
  const at = (key: string) => ruleValue(rule, key, register)
  if (value >= at('balancedLow') && value <= at('balancedHigh')) return 'balanced'
  if (value >= at('borderlineLow') && value <= at('borderlineHigh')) return 'borderline'
  return 'unusual'
}

/**
 * The range is the app's, not a study's: its centre is drawn from a small or elite group and its
 * edges are our convention, so the sentence says so and names the group in a few words.
 */
function textOf(
  title: string,
  value: number,
  band: BalanceBand | null,
  def: RatioDef,
  register: Register,
): string {
  if (band === null || def.rule === null || def.from === null)
    return `${title}: ${value}. No comparison range: we found no study data for this pair.`
  const low = ruleValue(def.rule, 'balancedLow', register)
  const high = ruleValue(def.rule, 'balancedHigh', register)
  const range = `the app's range of ${low} to ${high}`
  if (band === 'balanced')
    return `${title}: ${value}. Balanced: inside ${range} (drawn from ${def.from}).`
  const side = value > high ? 'above' : 'below'
  const word = band === 'borderline' ? 'Borderline' : 'Unusual'
  return `${title}: ${value}. ${word} compared with ${range} (${side} it; drawn from ${def.from}).`
}

/**
 * Ratios between related lifts from done working sets (never warm-ups) in finished workouts of
 * the register's window. A ratio needs both sides. A pull-up set also needs a weigh-in on or
 * before its workout's local day, inside the same window; the latest such weigh-in is its body
 * weight, and a set without one is skipped. Unknown lifts give no ratio. Sets logged at a machine
 * station never count (step 3e).
 */
export function structuralBalance(
  workouts: readonly Workout[],
  lookup: ExerciseLookup,
  weighIns: readonly BalanceWeighIn[],
  opts: StructuralBalanceOptions,
): StrengthRatio[] {
  const register = opts.register ?? REGISTER
  if (!Number.isFinite(opts.now)) throw new RangeError(`invalid now: ${opts.now}`)
  const windowDays = ruleValue('structural-balance', 'windowWeeks', register) * 7
  const since = opts.now - windowDays * MS_PER_DAY
  const firstDay = dayIndex(localDate(since, opts.timeZoneOffset)) ?? 0
  const weights: { index: number; kg: number }[] = []
  for (const weighIn of weighIns) {
    const index = dayIndex(weighIn.day)
    const kg = loadKg(weighIn.load)
    if (index === null || kg === null || !(kg > 0) || index < firstDay) continue
    weights.push({ index, kg })
  }
  weights.sort((a, b) => a.index - b.index)
  /** The latest weigh-in on or before a day (one per day in practice). */
  const bodyKgOn = (day: number): number | null => {
    let kg: number | null = null
    for (const weight of weights) {
      if (weight.index > day) break
      kg = weight.kg
    }
    return kg
  }

  const dated: DatedSet[] = []
  for (const workout of workouts) {
    const started = Date.parse(workout.startedAt)
    if (!isFinished(workout) || !(started >= since && started <= opts.now)) continue
    const day = dayIndex(localDayOf(workout.startedAt, opts.timeZoneOffset))
    const bodyKg = day === null ? null : bodyKgOn(day)
    for (const set of workout.sets) {
      // Step 3e: a ratio compares lifts, not machines. A number read off a machine at a station
      // is that machine's own, so only free weights and sets without a station count.
      const exercise = lookup(set.exerciseId)
      if (exercise !== undefined && machineOf(set, exercise) !== null) continue
      dated.push({ set, bodyKg })
    }
  }

  const sides = new Map<LiftGroup, RatioSide | null>()
  const side = (group: LiftGroup) => {
    if (!sides.has(group)) sides.set(group, bestSide(group, dated, lookup, register))
    return sides.get(group) ?? null
  }

  const ratios: StrengthRatio[] = []
  for (const def of RATIOS) {
    const top = side(def.top)
    const bottom = side(def.bottom)
    if (top === null || bottom === null) continue
    const value = round2(top.e1rmKg / bottom.e1rmKg)
    const band = def.rule === null ? null : bandOf(value, def.rule, register)
    const words = `${GROUP_WORDS[def.top]} ÷ ${GROUP_WORDS[def.bottom]}`
    const title = words.charAt(0).toUpperCase() + words.slice(1)
    ratios.push({
      id: def.id,
      title,
      value,
      band,
      rule: def.rule ?? 'structural-balance',
      text: textOf(title, value, band, def, register),
      top,
      bottom,
    })
  }
  return ratios
}
