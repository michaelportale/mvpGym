// The Today tab (plan-and-exercises §6): resume or next session, loop chips, today's summary, the
// week tally and the coverage glance (§8). Every rule is core's; this module only reads and words.
// Starting reuses Train's start path (startFromRoutine), so Today and Train never disagree.
import {
  type Aims,
  type Coverage,
  coverage,
  coverageGlance,
  estimateDuration,
  type GlanceRow,
  nextSession,
  nextSessionLine,
  offsetMinutesOf,
  type Plan,
  plannedCoverage,
  type RowReader,
  type SyncEngine,
  tallyLine,
  todaySummary,
  weekTally,
  withoutSpentDates,
} from '@mvpgym/core'
import { words } from '../plan/custom-exercise-model.ts'
import { loopState, planOf, rotationView } from '../plan/schedule-model.ts'
import { planDay } from '../plan/week-model.ts'
import { loadText, wallTime } from '../train/format.ts'
import {
  activeWorkout,
  lookupOf,
  routinesOf,
  startFromRoutine,
  workoutsOf,
} from '../train/session-model.ts'
import { adjustOffered } from './adjust-model.ts'
import { type HomeCtx, minutesText } from './today-text.ts'

export type { HomeCtx } from './today-text.ts'
export { minutesText } from './today-text.ts'

export type NextCard =
  | { kind: 'start'; routineId: string; title: string; detail: string; estimate: string | null }
  | { kind: 'rest'; title: string }
  /** Nothing to train yet; `action` names the way to Plan. */
  | { kind: 'first' | 'nothing'; title: string; detail: string | null; action: string }

export interface LoopChip {
  routineId: string
  name: string
  done: boolean
  next: boolean
}

export type SummaryCard =
  | { kind: 'none'; title: string }
  | { kind: 'done'; title: string; lines: string[]; prs: string[] }

export interface GlanceLine {
  muscle: GlanceRow['muscle']
  /** "Chest · ≈3 sets · 1 of 2 days" */
  text: string
}

export interface GlanceCard {
  rows: GlanceLine[]
  /** "On aim: chest, lats", or null when none are. */
  onAim: string | null
}

export interface HomeView {
  /** An open workout wins over everything else. */
  resume: { workoutId: string; title: string } | null
  next: NextCard | null
  chips: LoopChip[]
  summary: SummaryCard
  tally: string | null
  glance: GlanceCard | null
  /** Show the Adjust entry: a loop to lay out, or past planned days to mark. */
  adjust: boolean
}

/** "45 min", "1 h", "1 h 5 min". */
export function durationText(seconds: number): string {
  const minutes = Math.round(Math.max(0, seconds) / 60)
  if (minutes < 60) return `${minutes} min`
  const rest = minutes % 60
  return `${Math.floor(minutes / 60)} h${rest === 0 ? '' : ` ${rest} min`}`
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function resumeOf(view: RowReader) {
  const workout = activeWorkout(view)
  if (workout === null) return null
  const name =
    workout.name ??
    (workout.routineId === null
      ? null
      : routinesOf(view).find((r) => r.id === workout.routineId)?.name) ??
    'Session'
  const done = workout.sets.filter((set) => set.completedAt !== null).length
  const started = wallTime(workout.startedAt, offsetMinutesOf(workout.startedAt) ?? 0)
  return {
    workoutId: workout.id,
    title: `${name} · started ${started} · ${done} of ${plural(workout.sets.length, 'set')}`,
  }
}

function nextOf(view: RowReader, plan: Plan | null, ctx: HomeCtx): NextCard {
  const routines = routinesOf(view)
  const action = plan?.mode === 'rotation' ? 'Set your rotation' : 'Set your week'
  if (routines.length === 0)
    return {
      kind: 'first',
      title: 'Plan your first workout',
      detail: 'Pick a ready-made one or build your own.',
      action,
    }
  const next =
    plan === null
      ? null
      : nextSession(plan, routines, workoutsOf(view), {
          today: ctx.today,
          nowIso: ctx.nowIso,
          activeWorkoutId: null,
        })
  const line = nextSessionLine(next, {
    today: ctx.today,
    nameOf: (id) => routines.find((r) => r.id === id)?.name,
    hasRoutines: true,
  })
  if (next === null) {
    if (planDay(view, ctx.today, ctx)?.done)
      return {
        kind: 'nothing',
        title: 'Done for today',
        detail: 'Nothing else is scheduled.',
        action,
      }
    return { kind: 'nothing', title: line.title, detail: null, action }
  }
  if (next.reason === 'rest') return { kind: 'rest', title: line.title }
  const routine = routines.find((r) => r.id === next.routineId)
  const lookup = lookupOf(view)
  const estimate =
    routine === undefined || routine.items.length === 0
      ? null
      : minutesText(estimateDuration(routine, (id) => lookup(id)).totalS)
  return { kind: 'start', routineId: next.routineId, ...line, estimate }
}

function chipsOf(view: RowReader, plan: Plan | null, ctx: HomeCtx): LoopChip[] {
  if (plan === null || plan.mode !== 'rotation') return []
  // The same loop Plan shows, whose next is the session named above.
  const loop = rotationView(view, ctx)?.loop ?? []
  return loop.map(({ id, name, done, next }) => ({ routineId: id, name, done, next }))
}

function unitOf(view: RowReader): 'kg' | 'lb' {
  return view.list('settings')[0]?.unit === 'lb' ? 'lb' : 'kg'
}

function summaryOf(view: RowReader, ctx: HomeCtx): SummaryCard {
  const lookup = lookupOf(view)
  const summary = todaySummary(
    workoutsOf(view),
    ctx.today,
    lookup,
    offsetMinutesOf(ctx.nowIso) ?? 0,
  )
  if (summary === null) return { kind: 'none', title: 'Nothing logged today' }
  const routines = routinesOf(view)
  const names = summary.workouts.map(
    (w) =>
      w.name ??
      (w.routineId === null ? null : routines.find((r) => r.id === w.routineId)?.name) ??
      'Session',
  )
  const seconds = summary.workouts.reduce((sum, w) => sum + w.durationS, 0)
  const volume = loadText({ value: summary.volumeKg, unit: 'kg' }, unitOf(view))
  return {
    kind: 'done',
    title: names.join(', '),
    lines: [
      `${durationText(seconds)} · ${plural(summary.workingSets, 'working set')} · ${summary.volumePartial ? 'at least ' : ''}${volume}`,
    ],
    prs: [...new Set(summary.prs.map((pr) => lookup(pr.exerciseId)?.name ?? 'Unknown exercise'))],
  }
}

function tallyOf(view: RowReader, plan: Plan | null, ctx: HomeCtx): string | null {
  if (plan === null) return null
  const weekStart = view.list('settings')[0]?.weekStart === 'sunday' ? 'sunday' : 'monday'
  return tallyLine(
    weekTally(plan, routinesOf(view), workoutsOf(view), {
      today: ctx.today,
      nowIso: ctx.nowIso,
      weekStart,
    }),
  )
}

/** Done (trailing 7 days) and planned (next 7) coverage, as core counts them. */
export function coverageOf(
  view: RowReader,
  ctx: HomeCtx,
): { actual: Coverage; planned: Coverage; aims: Aims } {
  const plan = planOf(view)
  const lookup = lookupOf(view)
  const actual = coverage(workoutsOf(view), lookup, { nowIso: ctx.nowIso, days: 7 })
  const planned =
    plan === null
      ? { muscles: {}, unknown: { sets: 0, exerciseIds: [] } }
      : plannedCoverage(
          withoutSpentDates(plan, workoutsOf(view), ctx.nowIso),
          routinesOf(view),
          lookup,
          { today: ctx.today, days: 7 },
        )
  return { actual, planned, aims: plan?.aims ?? {} }
}

/** "Chest · ≈3 sets · 1 of 2 days · 6 planned" */
export function glanceText(row: GlanceRow): string {
  const parts = [words(row.muscle), `${row.approx ? '≈' : ''}${plural(row.sets, 'set')}`]
  if (row.aimDays !== null) parts.push(`${row.directDays} of ${plural(row.aimDays, 'day')}`)
  if (row.setAim !== null) parts.push(`aim ${row.setAim} sets`)
  if (row.plannedSets > 0) parts.push(`${row.plannedApprox ? '≈' : ''}${row.plannedSets} planned`)
  return parts.join(' · ')
}

function glanceOf(view: RowReader, ctx: HomeCtx): GlanceCard | null {
  const { actual, planned, aims } = coverageOf(view, ctx)
  const glance = coverageGlance(actual, planned, aims)
  if (glance.hidden) return null
  return {
    rows: glance.rows.map((row) => ({ muscle: row.muscle, text: glanceText(row) })),
    onAim:
      glance.onAim.length === 0
        ? null
        : `On aim: ${glance.onAim.map((m) => words(m).toLowerCase()).join(', ')}`,
  }
}

export function homeView(view: RowReader, ctx: HomeCtx): HomeView {
  const plan = planOf(view)
  const resume = resumeOf(view)
  return {
    resume,
    next: resume === null ? nextOf(view, plan, ctx) : null,
    chips: resume === null ? chipsOf(view, plan, ctx) : [],
    summary: summaryOf(view, ctx),
    tally: tallyOf(view, plan, ctx),
    glance: glanceOf(view, ctx),
    adjust: adjustOffered(view, ctx),
  }
}

/** A chip's words and whether it is ticked, by the same state its row on Plan shows. */
export function chipText(chip: LoopChip): { label: string; selected: boolean } {
  const state = loopState(chip)
  return {
    label: state === null ? chip.name : `${chip.name}, ${state}`,
    selected: state === 'done',
  }
}

/**
 * A loop chip starts its routine (Train's start path); one that is done does nothing, unless it is
 * next all the same because it was set for today.
 */
export function tapChip(
  engine: SyncEngine,
  home: Pick<HomeView, 'chips'>,
  routineId: string,
  deps: Parameters<typeof startFromRoutine>[2],
): { status: 'started'; workoutId: string } | { status: 'ignored' } {
  const chip = home.chips.find((c) => c.routineId === routineId)
  if (chip === undefined || loopState(chip) === 'done') return { status: 'ignored' }
  return { status: 'started', workoutId: startFromRoutine(engine, routineId, deps) }
}
