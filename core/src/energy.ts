// Energy and nutrition targets from a body-composition goal (step 4c). Pure arithmetic; every
// constant carries the plan's evidence tag (E verified, O observational, H heuristic).
//
// What this file never does: use a wearable's calories, react to a single weigh-in, or state a
// number without its band. Energy availability per kg of fat-free mass is not computed because
// fat-free mass is not stored; the carbohydrate check below is the only low-energy flag.

import { BODY_KINDS, type BodyKind } from './goal-kinds.ts'
import { dayFromIndex, dayIndex, localDate, offsetMinutesOf } from './local-day.ts'
import type { DayType, NutritionTotals } from './nutrition.ts'

/** Energy in a kilogram of body-weight change. [H: a convention, not in the verified evidence.] */
export const KCAL_PER_KG = 7700
/** A deficit near 500 kcal a day is the ceiling for keeping muscle. [E 05#3] */
export const DEFICIT_CAP_KCAL = 500
/** A surplus of 5 to 20% of spending. [E 05] */
export const SURPLUS_CAP_SHARE = 0.2
/** The seed is shown with a band of +/- 10 to 20%; the wide end, as the activity factor is a guess. [E 05#12-14] */
export const SEED_BAND = 0.2
/** [H: the logs' estimate is validated for changes in intake, not for absolute spending.] */
export const ADAPTIVE_BAND = 0.1
/** Logged intake and weigh-ins over 14 to 21 days before the adaptive estimate is used. [H] */
export const ADAPTIVE_WINDOW_DAYS = 21
export const ADAPTIVE_MIN_LOGGED_DAYS = 14
/**
 * A weight change is read between two weekly averages two weeks apart, never from one weigh-in
 * [O 05#21-22]. Each week needs at least two weigh-ins [H].
 */
export const WEEK_DAYS = 7
export const WEEKS_APART_DAYS = 14
export const MIN_WEEK_WEIGH_INS = 2
/** A weight older than this no longer seeds an estimate. [H] */
export const WEIGHT_MAX_AGE_DAYS = 60
/** Under 3 g/kg on training days is one sign of low energy availability; never a diagnosis. [E IOC 2023, 05#17-20] */
export const LOW_CARB_G_PER_KG = 3
const LOW_CARB_WINDOW_DAYS = 7
/** One low day is not a pattern. [H] */
const LOW_CARB_MIN_DAYS = 2
/** Sessions are counted over four weeks for the activity factor. [H] */
const ACTIVITY_WINDOW_DAYS = 28

export interface EnergyProfile {
  sex: 'female' | 'male' | null
  birthYear: number | null
  heightCm: number | null
}

export interface TdeeEstimate {
  /** Daily spending, rounded to 10 kcal. */
  kcal: number
  low: number
  high: number
  /** `seed`: formula and activity factor. `adaptive`: logged intake and the weight trend. */
  basis: 'seed' | 'adaptive'
}

/** A weigh-in in kg on a local day. */
export interface WeighPoint {
  day: string
  kg: number
}

const round10 = (kcal: number) => Math.round(kcal / 10) * 10
const round = (value: number, places: number) => {
  const scale = 10 ** places
  return Math.round(value * scale) / scale
}
const indexOf = (day: string): number => {
  const index = dayIndex(day)
  if (index === null) throw new RangeError(`invalid day ${day}`)
  return index
}

/** The mean weight and mean day of the weigh-ins on days `from` to `to` (day indexes), if any. */
function weekMean(
  weighIns: readonly WeighPoint[],
  from: number,
  to: number,
): { kg: number; day: number; count: number } | null {
  let kg = 0
  let day = 0
  let count = 0
  for (const point of weighIns) {
    const index = indexOf(point.day)
    if (index < from || index > to) continue
    kg += point.kg
    day += index
    count += 1
  }
  return count === 0 ? null : { kg: kg / count, day: day / count, count }
}

/** Mifflin-St Jeor resting energy, kcal a day. [E 05#12] */
export function restingKcal(body: {
  sex: 'female' | 'male'
  weightKg: number
  heightCm: number
  ageYears: number
}): number {
  const base = 10 * body.weightKg + 6.25 * body.heightCm - 5 * body.ageYears
  return body.sex === 'male' ? base + 5 : base - 161
}

/** The conventional multiplier for resting energy, from training sessions a week. [H] */
export function activityFactor(sessionsPerWeek: number): number {
  if (sessionsPerWeek < 1) return 1.2
  if (sessionsPerWeek < 3) return 1.375
  if (sessionsPerWeek < 6) return 1.55
  return 1.725
}

function estimate(kcal: number, band: number, basis: TdeeEstimate['basis']): TdeeEstimate {
  return {
    kcal: round10(kcal),
    low: round10(kcal * (1 - band)),
    high: round10(kcal * (1 + band)),
    basis,
  }
}

/** The starting estimate, or null while sex, birth year or height is unanswered. */
export function seedTdee(
  profile: EnergyProfile,
  weightKg: number,
  sessionsPerWeek: number,
  today: string,
): TdeeEstimate | null {
  const { sex, birthYear, heightCm } = profile
  if (sex === null || birthYear === null || heightCm === null) return null
  const ageYears = Number(today.slice(0, 4)) - birthYear
  const resting = restingKcal({ sex, weightKg, heightCm, ageYears })
  return estimate(resting * activityFactor(sessionsPerWeek), SEED_BAND, 'seed')
}

/**
 * Spending read from the logs: mean logged intake minus the energy of the change in weight
 * between the first and last week of the 21 days before today. Null until 14 of those days carry
 * calories and each of the two weeks holds two weigh-ins.
 */
export function adaptiveTdee(
  days: readonly { day: string; kcal: number | null }[],
  weighIns: readonly WeighPoint[],
  today: string,
): TdeeEstimate | null {
  const end = indexOf(today) - 1
  const start = end - ADAPTIVE_WINDOW_DAYS + 1
  const logged = days.flatMap(({ day, kcal }) => {
    const index = indexOf(day)
    return kcal !== null && index >= start && index <= end ? [kcal] : []
  })
  if (logged.length < ADAPTIVE_MIN_LOGGED_DAYS) return null
  const first = weekMean(weighIns, start, start + WEEK_DAYS - 1)
  const last = weekMean(weighIns, end - WEEK_DAYS + 1, end)
  if (!first || !last) return null
  if (first.count < MIN_WEEK_WEIGH_INS || last.count < MIN_WEEK_WEIGH_INS) return null
  const intake = logged.reduce((sum, kcal) => sum + kcal, 0) / logged.length
  const stored = ((last.kg - first.kg) * KCAL_PER_KG) / (last.day - first.day)
  return estimate(intake - stored, ADAPTIVE_BAND, 'adaptive')
}

/**
 * The observed change in weight, % of body weight per week: the average of the last 7 days
 * against the average of the 7 days two weeks earlier. Null unless each week holds two weigh-ins.
 */
export function trendRate(weighIns: readonly WeighPoint[], today: string): number | null {
  const end = indexOf(today)
  const recent = weekMean(weighIns, end - WEEK_DAYS + 1, end)
  const earlier = weekMean(weighIns, end - WEEKS_APART_DAYS - WEEK_DAYS + 1, end - WEEKS_APART_DAYS)
  if (!recent || !earlier || earlier.kg <= 0) return null
  if (recent.count < MIN_WEEK_WEIGH_INS || earlier.count < MIN_WEEK_WEIGH_INS) return null
  const weeks = (recent.day - earlier.day) / 7
  return round((((recent.kg - earlier.kg) / earlier.kg) * 100) / weeks, 2)
}

export interface GoalTargets {
  /** Daily calories, rounded to 10. */
  kcal: number
  /** Calories against the estimate; negative is a deficit. */
  deltaKcal: number
  /** Set when the goal's rate asked for more than the cap allows. */
  capped: 'deficit' | 'surplus' | null
  /** The weekly rate the calories actually correspond to, % of body weight. */
  effectiveRatePct: number
  proteinGPerKg: number
  proteinG: number
  /**
   * The least carbohydrate on a training day, grams (3 g/kg). No upper range is given: the
   * bands by training load do not fit inside a deficit, and no load is measured yet.
   */
  carbsFloorG: number
}

/** Daily targets for a body goal at a body weight and a spending estimate. */
export function goalTargets(
  goal: { kind: BodyKind['id']; ratePctPerWeek: number },
  weightKg: number,
  tdee: TdeeEstimate,
): GoalTargets {
  const perPct = (weightKg * KCAL_PER_KG) / 100 / 7
  const asked = goal.ratePctPerWeek * perPct
  const surplusCap = tdee.kcal * SURPLUS_CAP_SHARE
  const delta = Math.min(Math.max(asked, -DEFICIT_CAP_KCAL), surplusCap)
  const capped = delta > asked ? 'deficit' : delta < asked ? 'surplus' : null
  const kind = BODY_KINDS.find(({ id }) => id === goal.kind)
  // At least 1.9 g/kg whenever the calories are below spending, whatever the goal is called.
  const proteinGPerKg = delta < 0 ? 1.9 : (kind?.proteinGPerKg ?? 1.6)
  return {
    kcal: round10(tdee.kcal + delta),
    deltaKcal: Math.round(delta),
    capped,
    effectiveRatePct: round(delta / perPct, 2),
    proteinGPerKg,
    proteinG: Math.round(proteinGPerKg * weightKg),
    carbsFloorG: Math.round(LOW_CARB_G_PER_KG * weightKg),
  }
}

export interface LowCarbFlag {
  /** Logged training days in the last week. */
  days: number
  meanGPerKg: number
}

/**
 * Set when the logged training days of the last 7 finished days average under 3 g of
 * carbohydrate per kg. It is one indicative sign of low energy availability, not a diagnosis.
 */
export function lowCarbFlag(
  days: readonly { day: string; dayType: DayType | null; carbsG: number | null }[],
  weightKg: number,
  today: string,
): LowCarbFlag | null {
  const end = indexOf(today) - 1
  const start = end - LOW_CARB_WINDOW_DAYS + 1
  const carbs = days.flatMap(({ day, dayType, carbsG }) => {
    const index = indexOf(day)
    return dayType === 'training' && carbsG !== null && index >= start && index <= end
      ? [carbsG]
      : []
  })
  if (carbs.length < LOW_CARB_MIN_DAYS || weightKg <= 0) return null
  const mean = carbs.reduce((sum, grams) => sum + grams, 0) / carbs.length / weightKg
  return mean < LOW_CARB_G_PER_KG ? { days: carbs.length, meanGPerKg: round(mean, 1) } : null
}

export type EnergyMissing = 'sex' | 'birthYear' | 'heightCm' | 'weight'

export interface EnergyView {
  /** The 7-day average weight at the newest weigh-in, kg; null without one in the last 60 days. */
  weightKg: number | null
  /** The newest weigh-in's day, so a screen can say how old the weight is. */
  weightDay: string | null
  /** What the estimate still needs, in asking order. */
  missing: EnergyMissing[]
  observedRatePct: number | null
  tdee: TdeeEstimate | null
  /** Null without an estimate or without a body goal. */
  targets: GoalTargets | null
  lowCarb: LowCarbFlag | null
}

export interface EnergyInput {
  profile: EnergyProfile
  /** The live body-composition goal, or null. */
  goal: { kind: BodyKind['id']; ratePctPerWeek: number } | null
  /** Every weigh-in, in kg. Days after today are ignored. */
  weighIns: readonly WeighPoint[]
  nutritionDays: readonly { day: string; dayType: DayType | null; totals: NutritionTotals | null }[]
  workouts: readonly { endedAt: string | null }[]
  /** The owner's local day. */
  today: string
}

/** Everything the Goals screen, Today and the MCP `get_targets` tool show, from one place. */
export function energyView(input: EnergyInput): EnergyView {
  const { profile, goal, nutritionDays, workouts, today } = input
  const todayIndex = indexOf(today)
  const weighIns = input.weighIns.filter((point) => indexOf(point.day) <= todayIndex)
  const newestIndex = weighIns.reduce((max, point) => Math.max(max, indexOf(point.day)), -1)
  const current =
    newestIndex >= todayIndex - WEIGHT_MAX_AGE_DAYS
      ? weekMean(weighIns, newestIndex - WEEK_DAYS + 1, newestIndex)
      : null
  const weightKg = current ? current.kg : null
  const missing: EnergyMissing[] = []
  if (profile.sex === null) missing.push('sex')
  if (profile.birthYear === null) missing.push('birthYear')
  if (profile.heightCm === null) missing.push('heightCm')
  if (weightKg === null) missing.push('weight')

  // Days with a finished session, not sessions: the factor's bands are in days a week, and a
  // lift and a run on one day are one day.
  const trained = new Set<number>()
  for (const { endedAt } of workouts) {
    if (endedAt === null) continue
    const index = dayIndex(localDate(endedAt, offsetMinutesOf(endedAt) ?? 0))
    if (index !== null && index > todayIndex - ACTIVITY_WINDOW_DAYS && index <= todayIndex)
      trained.add(index)
  }
  const sessionsPerWeek = trained.size / (ACTIVITY_WINDOW_DAYS / 7)
  const seed = weightKg === null ? null : seedTdee(profile, weightKg, sessionsPerWeek, today)
  const fromLogs = adaptiveTdee(
    nutritionDays.map(({ day, totals }) => ({ day, kcal: totals?.kcal ?? null })),
    weighIns,
    today,
  )
  // Nobody spends less than they do at rest: logs that say so are days only partly logged. [H]
  const resting =
    weightKg !== null &&
    profile.sex !== null &&
    profile.birthYear !== null &&
    profile.heightCm !== null
      ? restingKcal({
          sex: profile.sex,
          weightKg,
          heightCm: profile.heightCm,
          ageYears: Number(today.slice(0, 4)) - profile.birthYear,
        })
      : null
  const tdee = fromLogs !== null && (resting === null || fromLogs.kcal >= resting) ? fromLogs : seed

  return {
    weightKg: weightKg === null ? null : round(weightKg, 1),
    weightDay: current ? dayFromIndex(newestIndex) : null,
    missing,
    observedRatePct: trendRate(weighIns, today),
    tdee,
    targets: goal && tdee && weightKg !== null ? goalTargets(goal, weightKg, tdee) : null,
    lowCarb:
      weightKg === null
        ? null
        : lowCarbFlag(
            nutritionDays.map(({ day, dayType, totals }) => ({
              day,
              dayType,
              carbsG: totals?.carbsG ?? null,
            })),
            weightKg,
            today,
          ),
  }
}

const MISSING_LABEL: Readonly<Record<EnergyMissing, string>> = {
  sex: 'your sex',
  birthYear: 'birth year',
  heightCm: 'height',
  weight: `a weigh-in from the last ${WEIGHT_MAX_AGE_DAYS} days`,
}

function listOf(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join('')
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}

/**
 * The view in plain sentences for the app and the MCP tools: each number with its band and the
 * limit of what it means, so neither states it with more confidence than its evidence allows.
 */
export function energyNotes(view: EnergyView): string[] {
  const notes: string[] = []
  const { tdee, targets, lowCarb } = view
  if (tdee === null) {
    notes.push(`An estimate needs ${listOf(view.missing.map((item) => MISSING_LABEL[item]))}.`)
  } else if (tdee.basis === 'seed') {
    notes.push(
      'Spending is a starting estimate from the Mifflin-St Jeor formula and a conventional ' +
        `activity factor: about ${tdee.kcal} kcal a day, likely between ${tdee.low} and ` +
        `${tdee.high}. It switches to your own logs after ${ADAPTIVE_MIN_LOGGED_DAYS} logged days.`,
    )
  } else {
    notes.push(
      'Spending is read from your logged intake and weight trend over the last 3 weeks: about ' +
        `${tdee.kcal} kcal a day (${tdee.low} to ${tdee.high}). The method is checked for ` +
        'changes in intake, not for the absolute number.',
    )
  }
  if (targets?.capped === 'deficit')
    notes.push(
      `The goal's rate needs a deficit above ${DEFICIT_CAP_KCAL} kcal a day. The target stops ` +
        `at ${DEFICIT_CAP_KCAL}, about ${targets.effectiveRatePct}% of body weight a week; a ` +
        'larger deficit risks muscle.',
    )
  if (targets?.capped === 'surplus')
    notes.push(
      `The goal's rate needs a surplus above ${SURPLUS_CAP_SHARE * 100}% of spending. The ` +
        `target stops there, about ${targets.effectiveRatePct}% of body weight a week.`,
    )
  if (lowCarb)
    notes.push(
      `Logged training days averaged ${lowCarb.meanGPerKg} g/kg of carbohydrate over the last ` +
        `week, under ${LOW_CARB_G_PER_KG} g/kg. That can be a sign of eating too little for the ` +
        'training. It is not a diagnosis.',
    )
  return notes
}
