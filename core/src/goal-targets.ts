// Goals and their targets read from replica rows (step 4d): the one place the app and the MCP
// tools turn stored rows into the numbers they show.

import type { z } from 'zod'
import { currentWeight, type EnergyView, energyNotes, energyView } from './energy.ts'
import { type BodyKind, GOAL_KIND_IDS, goalKind } from './goal-kinds.ts'
import { localDate } from './local-day.ts'
import { lossRefusal } from './loss-limits.ts'
import { guessDayType } from './nutrition.ts'
import type { RowReader } from './replica.ts'
import type { TrainingRow } from './training-mutations.ts'
import { goalRow, nutritionDayRow, settingsRow, weighInRow } from './training-schemas.ts'
import { loadKg } from './workout.ts'

export type Goal = z.infer<typeof goalRow>

const FAMILY_ORDER = { body: 0, base: 1, event: 2 } as const
const familyOf = (goal: Goal) => goalKind(goal.kind)?.family ?? 'event'

/** The live goals: the primary one first, then body, base and events by date. */
export function liveGoals(view: RowReader): Goal[] {
  return view
    .list('goals')
    .map((row) => goalRow.parse(row))
    .sort(
      (a, b) =>
        Number(b.primary) - Number(a.primary) ||
        FAMILY_ORDER[familyOf(a)] - FAMILY_ORDER[familyOf(b)] ||
        (a.eventDate ?? '').localeCompare(b.eventDate ?? '') ||
        GOAL_KIND_IDS.indexOf(a.kind) - GOAL_KIND_IDS.indexOf(b.kind) ||
        a.id.localeCompare(b.id),
    )
}

/** The body-composition goal's kind and rate, or null when there is none. */
export function bodyGoalOf(
  goals: readonly Goal[],
): { kind: BodyKind['id']; ratePctPerWeek: number } | null {
  for (const goal of goals) {
    const kind = goalKind(goal.kind)
    if (kind?.family === 'body' && goal.ratePctPerWeek !== null)
      return { kind: kind.id, ratePctPerWeek: goal.ratePctPerWeek }
  }
  return null
}

/** There is always a body goal: until the owner chooses one, it is to hold weight. [Part A 1] */
export const DEFAULT_BODY_GOAL = { kind: 'maintain', ratePctPerWeek: 0 } as const

export interface GoalTargetsRead {
  /** The live body-composition goal row, or null when none is chosen. */
  goal: Goal | null
  /** The body goal the targets follow; `chosen` is false for the default (hold weight). */
  bodyGoal: { kind: BodyKind['id']; ratePctPerWeek: number; chosen: boolean }
  energy: EnergyView
  /** Plain sentences that carry each number's band and caveat. */
  notes: string[]
}

type Rows = Pick<RowReader, 'list'>

function lossSettings(view: Rows, row = view.list('settings')[0]) {
  const settings = row ? settingsRow.parse(row) : null
  return {
    profile: settings?.profile ?? { sex: null, birthYear: null, heightCm: null },
    goalWeightKg: settings?.goalWeight ? loadKg(settings.goalWeight) : null,
    turnedOff: settings?.noLossTargets ?? false,
  }
}

const weighPoints = (view: Rows) =>
  view.list('weigh_ins').flatMap((row) => {
    const { day, load } = weighInRow.parse(row)
    const kg = loadKg(load)
    return kg === null ? [] : [{ day, kg }]
  })

/**
 * `lossRefusal` for the stored person: what a new weight-loss goal is checked against. `settings`
 * stands in for the stored row while it is being changed.
 */
export function lossRefusalFromRows(view: Rows, today: string, settings?: TrainingRow) {
  const { profile, goalWeightKg, turnedOff } = lossSettings(view, settings)
  return lossRefusal({
    birthYear: profile.birthYear,
    heightCm: profile.heightCm,
    weightKg: currentWeight(weighPoints(view), today)?.kg ?? null,
    goalWeightKg,
    turnedOff,
    today,
  })
}

/**
 * Why the goal weight may not be saved or shown as something to reach: it asks for a loss this
 * person gets no target for. Null when it may, as for a goal above today's weight.
 */
export function goalWeightRefusal(view: Rows, today: string, settings?: TrainingRow) {
  const { goalWeightKg } = lossSettings(view, settings)
  const refusal = lossRefusalFromRows(view, today, settings)
  if (goalWeightKg === null || refusal === null || refusal === 'missing_details') return null
  const current = currentWeight(weighPoints(view), today)
  const loses = current === null ? refusal === 'low_goal_weight' : goalWeightKg < current.kg
  return loses ? refusal : null
}

/** The body goal the coach and the summaries go by: null for a loss this person must not have. */
export function safeBodyGoal(view: RowReader, today: string) {
  const goal = bodyGoalOf(liveGoals(view))
  if (goal === null || goal.ratePctPerWeek >= 0) return goal
  const refusal = lossRefusalFromRows(view, today)
  return refusal === null || refusal === 'missing_details' ? goal : null
}

/** The body goal's targets from the stored settings, weigh-ins, nutrition days and workouts. */
export function targetsFromRows(
  view: RowReader,
  now: number,
  timeZoneOffset: number,
): GoalTargetsRead {
  const goals = liveGoals(view)
  const { profile, goalWeightKg, turnedOff } = lossSettings(view)
  const weighIns = weighPoints(view)
  const chosen = bodyGoalOf(goals)
  // Lifting and cardio both count as sessions, for the activity factor and for the day type.
  const workouts = [...view.list('workouts'), ...view.list('cardio_sessions')].map((row) => ({
    endedAt: typeof row.endedAt === 'string' ? row.endedAt : null,
  }))
  const energy = energyView({
    profile,
    goal: chosen ?? DEFAULT_BODY_GOAL,
    weighIns,
    // A day the owner gave no type counts as training when a workout ended on it.
    nutritionDays: view.list('nutrition_days').map((row) => {
      const day = nutritionDayRow.parse(row)
      return { ...day, dayType: day.dayType ?? guessDayType(day.day, workouts) }
    }),
    workouts,
    goalWeightKg,
    lossTurnedOff: turnedOff,
    today: localDate(now, timeZoneOffset),
  })
  return {
    goal: goals.find((goal) => familyOf(goal) === 'body') ?? null,
    bodyGoal: { ...(chosen ?? DEFAULT_BODY_GOAL), chosen: chosen !== null },
    energy,
    notes: energyNotes(energy),
  }
}
