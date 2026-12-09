// Goals and their targets read from replica rows (step 4d): the one place the app and the MCP
// tools turn stored rows into the numbers they show.

import type { z } from 'zod'
import { bodyweightView } from './bodyweight-trend.ts'
import { type EnergyView, energyNotes, energyView } from './energy.ts'
import { type BodyKind, GOAL_KIND_IDS, goalKind } from './goal-kinds.ts'
import { localDate } from './local-day.ts'
import type { RowReader } from './replica.ts'
import { goalRow, nutritionDayRow, settingsRow, weighInRow } from './training-schemas.ts'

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

export interface GoalTargetsRead {
  /** The live body-composition goal row, or null. */
  goal: Goal | null
  energy: EnergyView
  /** Plain sentences that carry each number's band and caveat. */
  notes: string[]
}

/** The body goal's targets from the stored settings, weigh-ins, nutrition days and workouts. */
export function targetsFromRows(
  view: RowReader,
  now: number,
  timeZoneOffset: number,
): GoalTargetsRead {
  const goals = liveGoals(view)
  const settingsRowRaw = view.list('settings')[0]
  const profile = settingsRowRaw
    ? settingsRow.parse(settingsRowRaw).profile
    : { sex: null, birthYear: null, heightCm: null }
  const weighIns = view.list('weigh_ins').map((row) => weighInRow.parse(row))
  const { trend } = bodyweightView(weighIns, { now, rangeDays: null, timeZoneOffset })
  const energy = energyView({
    profile,
    goal: bodyGoalOf(goals),
    trend,
    nutritionDays: view.list('nutrition_days').map((row) => nutritionDayRow.parse(row)),
    workouts: view.list('workouts').map((row) => ({
      endedAt: typeof row.endedAt === 'string' ? row.endedAt : null,
    })),
    today: localDate(now, timeZoneOffset),
  })
  return {
    goal: goals.find((goal) => familyOf(goal) === 'body') ?? null,
    energy,
    notes: energyNotes(energy),
  }
}
