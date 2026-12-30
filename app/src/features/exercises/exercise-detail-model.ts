// The exercise detail screen (plan-and-exercises §5.1): tags, "How to" steps, and your history
// (best set, last session, recent sessions with the PR session, chart series). History rules are
// core's exerciseHistory; loads show in the settings unit.
import {
  cleanNumber,
  convert,
  type Exercise,
  exerciseHistory,
  type LiftBest,
  type LoadBasis,
  loadBasis,
  type RowReader,
  roleOf,
  roundToIncrement,
  type SeriesPoint,
  type SetLog,
  type Unit,
} from '@mvpgym/core'
import { EQUIPMENT_NAMES, words } from '../plan/custom-exercise-model.ts'
import { stationName } from '../plan/stations-model.ts'
import { loadText } from '../train/format.ts'
import { basisLookup, lookupOf, plannedBasis, workoutsOf } from '../train/session-model.ts'
import { MECHANIC_NAMES } from './exercises-model.ts'

export const NOT_IN_LIBRARY = "This exercise isn't in your library any more."
export const NO_STEPS = 'No steps written for this exercise yet.'

export interface ChartPoint {
  workoutId: string
  date: string
  /** In the settings unit for loads, reps for unloaded work. */
  value: number
  pr: boolean
}

export interface HistoryView {
  best: string
  last: { date: string; sets: string }
  sessions: { workoutId: string; date: string; sets: string; pr: boolean }[]
  chart: { top: ChartPoint[]; e1rm: ChartPoint[] }
  /** The "Top set / Est. 1RM" toggle shows only for loaded exercises (A8 §1.4). */
  offersE1rm: boolean
  /** What chart values are in: the settings unit, or reps for unloaded work. */
  unit: Unit | 'reps'
  /**
   * Step 3e: the station filter. Everything above is read on one machine: `machine` is the one
   * shown (a station id, or null for sets without a station). `machines` are the choices, newest
   * first; fewer than two means no filter is offered.
   */
  machine: string | null
  machines: { id: string | null; name: string }[]
}

export type ExerciseDetail =
  | { status: 'missing'; message: string }
  | {
      status: 'found'
      exercise: Exercise
      /** Your own exercise: the screen offers Edit. */
      own: boolean
      tags: { label: string; value: string }[]
      steps: string[]
      stepsEmpty: string | null
      history: HistoryView | null
    }

export const LOAD_KIND_NAMES: Readonly<Record<Exercise['loadKind'], string>> = {
  external: 'Weighted',
  bodyweight: 'Bodyweight',
  assisted: 'Assisted',
}

/** A chart value as text: "264.6 lb", "12 reps". */
export function chartValueText(value: number, unit: Unit | 'reps'): string {
  if (unit === 'reps') return `${Math.round(value)} reps`
  return `${cleanNumber(roundToIncrement(value, 0.1))} ${unit}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "8 Nov 2026" from the workout's own (local-offset) date. */
export function sessionDate(startedAt: string): string {
  const month = MONTHS[Number(startedAt.slice(5, 7)) - 1] ?? ''
  return `${Number(startedAt.slice(8, 10))} ${month} ${startedAt.slice(0, 4)}`
}

function setText(
  set: SetLog,
  exercise: Exercise,
  unit: Unit,
  basisOf: ReturnType<typeof basisLookup>,
): string {
  const reps = set.reps ?? 0
  if (set.load === null) return `${reps} reps`
  const load = loadText(set.load, unit, basisOf(set, exercise))
  return `${exercise.loadKind === 'assisted' ? `${load} assist` : load} × ${reps}`
}

function bestText(best: LiftBest, unit: Unit, basis: LoadBasis | null): string {
  if (best.kind === 'reps') return `${best.reps} reps`
  if (best.load === null) return `${best.reps} reps`
  const load = loadText(best.load, unit, basis)
  return `${best.kind === 'assisted' ? `${load} assist` : load} × ${best.reps}`
}

function tagsOf(exercise: Exercise): { label: string; value: string }[] {
  const role = roleOf(exercise)
  const tags: { label: string; value: string }[] = [
    { label: 'Main', value: exercise.primary.map(words).join(', ') },
  ]
  if (exercise.secondary.length > 0)
    tags.push({ label: 'Also', value: exercise.secondary.map(words).join(', ') })
  tags.push({ label: 'Equipment', value: EQUIPMENT_NAMES[exercise.equipment] })
  if (exercise.mechanic !== null)
    tags.push({ label: 'Mechanic', value: MECHANIC_NAMES[exercise.mechanic] })
  tags.push({ label: 'Load', value: LOAD_KIND_NAMES[exercise.loadKind] })
  if (role !== null) tags.push({ label: 'Role', value: words(role) })
  return tags
}

export const NO_STATION = 'No station'

export function exerciseDetail(
  view: RowReader,
  exerciseId: string,
  unit: Unit,
  /** Step 3e: the machine to read; undefined picks the default (core exerciseHistory). */
  machine?: string | null,
): ExerciseDetail {
  const lookup = lookupOf(view)
  const basisOf = basisLookup(view)
  const exercise = lookup(exerciseId)
  if (exercise === undefined) return { status: 'missing', message: NOT_IN_LIBRARY }
  const found = exerciseHistory(exerciseId, workoutsOf(view), lookup, undefined, machine)
  const loaded = exercise.loadKind !== 'bodyweight' && found?.best.kind !== 'reps'
  const point = (p: SeriesPoint, kg: boolean): ChartPoint => ({
    workoutId: p.workoutId,
    date: sessionDate(p.startedAt),
    value: kg ? convert(p.value, 'kg', unit) : p.value,
    pr: p.pr,
  })
  const sets = (list: readonly SetLog[]) =>
    list.map((set) => setText(set, exercise, unit, basisOf)).join(', ')
  return {
    status: 'found',
    exercise,
    own: exercise.source === 'custom',
    tags: tagsOf(exercise),
    steps: exercise.instructions,
    stepsEmpty: exercise.instructions.length === 0 ? NO_STEPS : null,
    history:
      found === null
        ? null
        : {
            best: bestText(
              found.best,
              unit,
              found.machine === null
                ? loadBasis({}, exercise, null)
                : plannedBasis(view, exercise, found.machine),
            ),
            last: { date: sessionDate(found.last.startedAt), sets: sets(found.last.sets) },
            sessions: found.sessions.map((s) => ({
              workoutId: s.workoutId,
              date: sessionDate(s.startedAt),
              sets: sets(s.sets),
              pr: s.pr,
            })),
            chart: {
              top: found.chart.top.map((p) => point(p, loaded)),
              e1rm: found.chart.e1rm.map((p) => point(p, true)),
            },
            offersE1rm: found.chart.e1rm.length > 0,
            unit: loaded ? unit : 'reps',
            machine: found.machine,
            machines: found.machines.map((id) => ({
              id,
              name: id === null ? NO_STATION : (stationName(view, id) ?? 'Deleted station'),
            })),
          },
  }
}
