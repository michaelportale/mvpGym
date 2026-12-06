// The full coverage report and its aims editor (plan-and-exercises §8). Counts are core's
// (coverage, plannedCoverage); observed work is only ever compared with an aim, never judged.
// The aims editor keeps a draft and writes the plan row's aims only on Save.
import {
  type Aims,
  MUSCLES,
  type Muscle,
  type MuscleAim,
  muscleShades,
  type Plan,
  type RowReader,
  ruleValue,
  type SyncEngine,
} from '@gym-next/core'
import { words } from '../plan/custom-exercise-model.ts'
import { type ScheduleWrite, writePlan } from '../plan/schedule-model.ts'
import { lookupOf } from '../train/session-model.ts'
import { coverageOf } from './home-model.ts'
import type { HomeCtx } from './today-text.ts'

export interface CoverageRow {
  muscle: Muscle
  label: string
  direct: number
  secondary: number
  /** direct + ½ × secondary: "3", or "≈1.5" when a half set is in it. */
  estimate: string
  /** "1 of 2 days", or "1 day" with no day aim. */
  days: string
  /** "1 day with only indirect work", or null. */
  secondaryOnly: string | null
  /** "aim 12 sets", or null. */
  setAim: string | null
  /** "6 planned in the next 7 days", or null. */
  planned: string | null
}

export interface CoverageReport {
  rows: CoverageRow[]
  /** Sets that could not be counted, named; null when none. */
  unknown: string | null
  /** Shown instead of rows when nothing was counted. */
  empty: string | null
  /** 0..1 per muscle for the muscle-load map: done fractional sets over the most-worked. */
  shades: Record<Muscle, number>
}

const EMPTY =
  'Nothing counted in the last 7 days. Completed working sets fill this in: each counts 1 set for its main muscles and ½ for the muscles it also works.'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "3", or "≈1.5" when the estimate is fractional. */
export function estimateText(value: number): string {
  return Number.isInteger(value) ? String(value) : `≈${Math.round(value * 10) / 10}`
}

export function coverageReport(view: RowReader, ctx: HomeCtx): CoverageReport {
  const { actual, planned, aims } = coverageOf(view, ctx)
  const defaultDays = ruleValue('coverage-aims', 'defaultDays')
  const rows: CoverageRow[] = []
  for (const muscle of MUSCLES) {
    const done = actual.muscles[muscle]
    const plan = planned.muscles[muscle]
    if (done === undefined && plan === undefined) continue
    const aim = aims[muscle]
    const aimDays = aim?.days ?? defaultDays
    const directDays = done?.directDays ?? 0
    const secondaryOnly = done?.secondaryOnlyDays ?? 0
    rows.push({
      muscle,
      label: words(muscle),
      direct: done?.direct ?? 0,
      secondary: done?.secondary ?? 0,
      estimate: estimateText(done?.fractional ?? 0),
      days: aimDays > 0 ? `${directDays} of ${plural(aimDays, 'day')}` : plural(directDays, 'day'),
      secondaryOnly:
        secondaryOnly === 0 ? null : `${plural(secondaryOnly, 'day')} with only indirect work`,
      setAim: aim?.sets !== undefined && aim.sets > 0 ? `aim ${aim.sets} sets` : null,
      planned:
        plan === undefined || plan.fractional === 0
          ? null
          : `${estimateText(plan.fractional)} planned in the next 7 days`,
    })
  }
  const lookup = lookupOf(view)
  const unknown =
    actual.unknown.sets === 0
      ? null
      : `${plural(actual.unknown.sets, 'set')} not counted (muscles unknown): ${actual.unknown.exerciseIds
          .map((id) => lookup(id)?.name ?? 'a deleted exercise')
          .join(', ')}`
  return {
    rows,
    unknown,
    empty: rows.length === 0 ? EMPTY : null,
    shades: muscleShades(actual),
  }
}

// ---------------------------------------------------------------------------------------------
// Aims editor

export type AimsDraft = Aims

export type AimsAction =
  | { kind: 'days'; muscle: Muscle; value: number }
  | { kind: 'sets'; muscle: Muscle; value: number }
  /** Reset: the muscle falls back to the default (2 days, no set aim). */
  | { kind: 'reset'; muscle: Muscle }

export function aimsDraft(plan: Pick<Plan, 'aims'> | null): AimsDraft {
  return { ...(plan?.aims ?? {}) }
}

const clamp = (value: number, max: number) => Math.min(max, Math.max(0, Math.round(value)))

export function reduceAims(draft: AimsDraft, action: AimsAction): AimsDraft {
  if (action.kind === 'reset') {
    const { [action.muscle]: _removed, ...rest } = draft
    return rest
  }
  const current: MuscleAim = draft[action.muscle] ?? {}
  const next: MuscleAim =
    action.kind === 'days'
      ? { ...current, days: clamp(action.value, 7) }
      : { ...current, sets: clamp(action.value, 100) }
  return { ...draft, [action.muscle]: next }
}

/** The day aim a muscle is shown with in the editor (the default when unset). */
export function aimDaysOf(draft: AimsDraft, muscle: Muscle): number {
  return draft[muscle]?.days ?? ruleValue('coverage-aims', 'defaultDays')
}

/** Save: the whole draft replaces the plan's aims in one write. */
export function saveAims(engine: SyncEngine, draft: AimsDraft): ScheduleWrite {
  return writePlan(engine, () => ({ aims: draft }))
}
