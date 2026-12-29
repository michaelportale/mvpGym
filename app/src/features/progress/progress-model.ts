// The Progress tab (body-health-progress A8): body weight with its 7-day line, strength trend,
// your lifts, history, weekly volume against the plan, and muscle balance. Every number is
// core's (bodyweightView, strengthTrend, yourLifts, listWorkoutSummaries, weeklyMuscleSets,
// plannedCoverage, muscleBalance, structuralBalance); this model only formats and memoises.
//
// Memoised per input: each section is rebuilt only when the rows it reads change (the engine's
// cached view keeps unchanged rows as the same objects), so a weigh-in alone recomputes only the
// body chart and the balance section (pull-up ratios add body weight), and a range change
// recomputes nothing but the body chart.
import {
  addDays,
  bodyweightView,
  cleanNumber,
  convert,
  type ExerciseLookup,
  goalWeightRefusal,
  type LiftRow,
  listWorkoutSummaries,
  loadBasis,
  localDayOf,
  MIN_TREND_WEIGH_INS,
  MUSCLES,
  type Muscle,
  muscleBalance,
  offsetMinutesOf,
  type PrMetric,
  plannedCoverage,
  type RowReader,
  type RuleId,
  roundToIncrement,
  type SetLog,
  STRENGTH_TREND_WEEKS,
  settingsRow,
  strengthTrend,
  structuralBalance,
  type Unit,
  type WeekStart,
  type Workout,
  type WorkoutSummary,
  weeklyMuscleSets,
  weekStartDay,
  weighInRow,
  yourLifts,
} from '@mvpgym/core'
import { durationLabel, loadWords, repsWords } from '../../a11y/labels.ts'
import type { DayValue } from '../charts/chart-model.ts'
import { sessionDate } from '../exercises/exercise-detail-model.ts'
import { words } from '../plan/custom-exercise-model.ts'
import { planOf } from '../plan/schedule-model.ts'
import { stationName } from '../plan/stations-model.ts'
import { estimateText } from '../today/coverage-model.ts'
import { durationText } from '../today/home-model.ts'
import { displayLoad, loadText, spokenLoad } from '../train/format.ts'
import {
  basisLookup,
  lookupOf,
  plannedBasis,
  routinesOf,
  workoutsOf,
} from '../train/session-model.ts'

export const RANGES = ['1M', '3M', '1Y', 'All'] as const
export type Range = (typeof RANGES)[number]
export const DEFAULT_RANGE: Range = '3M'
export const RANGE_DAYS: Readonly<Record<Range, number | null>> = {
  '1M': 30,
  '3M': 90,
  '1Y': 365,
  All: null,
}
/** Spoken and summary names for the range chips. */
export const RANGE_WORDS: Readonly<Record<Range, string>> = {
  '1M': '1 month',
  '3M': '3 months',
  '1Y': '1 year',
  All: 'all time',
}
/** Progress shows this many recent workouts; History lists the rest. */
export const RECENT_WORKOUTS = 5
/** Weekly volume shows this many muscles before "Show more". */
export const VOLUME_TOP = 6
/** Muscle balance looks back this many days (four whole weeks). */
export const BALANCE_DAYS = 28

export interface ProgressCtx {
  /** Now, ISO with the device offset. */
  nowIso: string
  /** The device's local date. */
  today: string
  range: Range
  /** 0 is this week, 1 last week, and so on. */
  weeksBack: number
}

export interface BodySection {
  unit: Unit
  /** Each weigh-in inside the range, in the settings unit, oldest first. */
  dots: DayValue[]
  /** The 7-day average at each drawn weigh-in; empty with fewer than 3 weigh-ins. */
  line: DayValue[]
  /** The goal weight (D17) in the settings unit, drawn as a level; null without a goal. */
  goal: number | null
  /** "2.3 kg to go toward your goal of 78 kg.", "At your goal of 78 kg.", or null. */
  goalText: string | null
  /** Signed changes in the settings unit; a change that cannot be computed is left out. */
  changes: { label: string; value: string }[]
  /** "Log 2 more weigh-ins to see a trend.", or null with enough. */
  needMore: string | null
  /** The chart's one VoiceOver sentence. */
  summary: string
  /** The newest weigh-ins, newest first, whatever the range. */
  last7: { day: string; date: string; value: string; health: boolean }[]
  why: string
}

export interface StrengthLine {
  exerciseId: string
  name: string
  /** The latest session's estimated 1RM in the settings unit. */
  current: string
  /** "+5.8 kg in 8 weeks". */
  change: string
}

export interface LiftLine {
  exerciseId: string
  name: string
  /** "Best: 120 kg × 3", "Best: 20 kg assist × 8", or "12 reps" for unloaded work. */
  best: string
}

export interface WorkoutLine {
  id: string
  title: string
  date: string
  /** "1 h · 12 working sets · 3400 kg". */
  detail: string
  /** The detail in words for VoiceOver: "1 hour, 12 working sets, 3400 kilograms". */
  spokenDetail: string
  /** "2 PRs" (exercises with a PR), or null. */
  prs: string | null
}

export interface VolumeLine {
  muscle: Muscle
  label: string
  /** "3 sets", "≈1.5 sets". */
  done: string
  /** "4 planned", or null (no plan for this muscle, or not the current week). */
  planned: string | null
  /** The real done-over-planned percentage, "150%" included; null without a plan. */
  percent: string | null
  /** Bar fill, 0 to 1 (capped at full); null without a plan. */
  fill: number | null
}

export interface VolumeSection {
  title: string
  weeksBack: number
  canGoBack: boolean
  canGoForward: boolean
  /** Most done first; muscles with nothing done or planned are left out. */
  rows: VolumeLine[]
  empty: string | null
}

export interface BalanceLine {
  muscle: Muscle
  label: string
  /** Share of all counted sets, "25%". */
  share: string
  sets: string
  /** Relative to the most-worked muscle, 0 to 1. */
  fill: number
}

export interface RatioLine {
  id: string
  /** "Bench press ÷ row". */
  title: string
  /** "1.08". */
  value: string
  /** "Balanced", "Borderline", "Unusual", or "No range" for overhead press ratios. */
  band: string
  /** False for the range-less overhead press ratios. */
  banded: boolean
  /** Core's sentence: the value, the band in words and the range compared with. */
  text: string
  /** The sentence for VoiceOver, with "divided by" for the sign. */
  spoken: string
  /** "Bench Press: 100 kg; Bent Over Barbell Row: 92.5 kg" (best estimated 1-rep maxes). */
  basis: string
  rule: RuleId
}

export interface BalanceSection {
  /** Strength ratios between matching lifts; empty when none can be computed. */
  ratios: RatioLine[]
  /**
   * 'ratios' when at least one ratio has a range: the card leads with strength balance. 'sets'
   * otherwise: the share-of-sets view, with any range-less (overhead press) ratios after it.
   */
  lead: 'ratios' | 'sets'
  /** Share of sets per muscle, shown when there are no ratios. */
  rows: BalanceLine[]
  empty: string | null
}

export interface ProgressView {
  body: BodySection
  strength: StrengthLine[]
  lifts: LiftLine[]
  history: { total: number; recent: WorkoutLine[]; all: WorkoutLine[] }
  volume: VolumeSection
  balance: BalanceSection
}

const DAY_MS = 86_400_000

const WHY_AVERAGE =
  'The line is the 7-day average: at each weigh-in, the mean of your weigh-ins in the 7 days up to that day.'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "3 sets", "1 set", "≈1.5 sets". */
const setsText = (value: number) => `${estimateText(value)} ${value === 1 ? 'set' : 'sets'}`

/** A value already in `unit`, to 0.1: "81.4 kg". */
const valueText = (value: number, unit: Unit) =>
  `${cleanNumber(roundToIncrement(value, 0.1))} ${unit}`

/** A kg difference in the settings unit with its sign: "+5.8 kg", "−3.3 lb", "0 kg". */
function signedText(kg: number, unit: Unit): string {
  const size = cleanNumber(roundToIncrement(Math.abs(convert(kg, 'kg', unit)), 0.1))
  const sign = size === 0 ? '' : kg > 0 ? '+' : '−'
  return `${sign}${size} ${unit}`
}

// ---------------------------------------------------------------------------------------------
// Memoisation: a section's inputs are compared by identity; arrays of rows element by element.

type Deps = readonly unknown[]

function sameDep(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item, i) => item === b[i])
  return Object.is(a, b)
}

function memo<R>(): (deps: Deps, compute: () => R) => R {
  let last: { deps: Deps; value: R } | null = null
  return (deps, compute) => {
    if (
      last !== null &&
      last.deps.length === deps.length &&
      last.deps.every((dep, i) => sameDep(dep, deps[i]))
    )
      return last.value
    const value = compute()
    last = { deps, value }
    return value
  }
}

// ---------------------------------------------------------------------------------------------
// Sections

function settingsOf(
  view: RowReader,
  today: string,
): {
  unit: Unit
  weekStart: WeekStart
  goalKg: number | null
} {
  const row = view.list('settings')[0]
  const settings = row === undefined ? null : settingsRow.safeParse(row)
  const stored = settings?.success === true ? settings.data.goalWeight : null
  const goal = stored !== null && goalWeightRefusal(view, today) === null ? stored : null
  return {
    unit: row?.unit === 'lb' ? 'lb' : 'kg',
    weekStart: row?.weekStart === 'sunday' ? 'sunday' : 'monday',
    goalKg: goal === null ? null : convert(goal.value, goal.unit, 'kg'),
  }
}

/** How far the latest reading (the 7-day line's when drawn) is from the goal, in words. */
function goalTextOf(latest: number | null, goal: number | null, unit: Unit): string | null {
  if (goal === null) return null
  const target = valueText(goal, unit)
  if (latest === null) return `Your goal is ${target}.`
  const gap = Math.abs(latest - goal)
  if (cleanNumber(roundToIncrement(gap, 0.1)) === 0) return `At your goal of ${target}.`
  return `${valueText(gap, unit)} to go toward your goal of ${target}.`
}

function bodySection(
  view: RowReader,
  unit: Unit,
  goalKg: number | null,
  ctx: ProgressCtx,
): BodySection {
  const weighIns = view.list('weigh_ins').map((row) => weighInRow.parse(row))
  const built = bodyweightView(weighIns, {
    now: Date.parse(ctx.nowIso),
    rangeDays: RANGE_DAYS[ctx.range],
    timeZoneOffset: offsetMinutesOf(ctx.nowIso) ?? 0,
  })
  const inUnit = (kg: number) => convert(kg, 'kg', unit)
  const dots = built.points.map((p) => ({ day: p.day, value: inUnit(p.kg) }))
  const line = built.enough ? built.trend.map((p) => ({ day: p.day, value: inUnit(p.kg) })) : []
  const changes: { label: string; value: string }[] = []
  if (built.weekChange !== null)
    changes.push({ label: 'Week', value: signedText(built.weekChange, unit) })
  if (built.change30 !== null)
    changes.push({ label: '30 days', value: signedText(built.change30, unit) })
  const missing = MIN_TREND_WEIGH_INS - weighIns.length
  const goal = goalKg === null ? null : inUnit(goalKg)
  const newest = built.last7[0]
  const latest = line.at(-1)?.value ?? (newest === undefined ? null : inUnit(newest.kg))
  return {
    unit,
    dots,
    line,
    goal,
    goalText: goalTextOf(latest, goal, unit),
    changes,
    needMore: built.enough ? null : `Log ${plural(missing, 'more weigh-in')} to see a trend.`,
    summary: bodySummary(dots, line, ctx.range, unit, goal),
    last7: built.last7.map((p) => ({
      day: p.day,
      date: sessionDate(p.day),
      value: valueText(inUnit(p.kg), unit),
      health: p.source === 'health',
    })),
    why: WHY_AVERAGE,
  }
}

function bodySummary(
  dots: readonly DayValue[],
  line: readonly DayValue[],
  range: Range,
  unit: Unit,
  goal: number | null,
): string {
  const span = (points: readonly DayValue[]) => {
    const first = points[0]
    const last = points.at(-1)
    if (first === undefined || last === undefined) return ''
    const from = `${valueText(first.value, unit)} on ${sessionDate(first.day)}`
    return points.length === 1
      ? from
      : `${from} to ${valueText(last.value, unit)} on ${sessionDate(last.day)}`
  }
  if (dots.length === 0) return 'Body weight chart, no weigh-ins in this range.'
  const count = plural(dots.length, 'weigh-in')
  const goalPart = goal === null ? '' : ` Goal ${valueText(goal, unit)}.`
  if (line.length === 0)
    return `Body weight chart, ${count}: ${span(dots)}. Not enough for a trend yet.${goalPart}`
  return `Body weight chart, ${RANGE_WORDS[range]}, ${count}: 7-day average ${span(line)}.${goalPart}`
}

function strengthSection(
  workouts: readonly Workout[],
  lookup: ExerciseLookup,
  unit: Unit,
  nowIso: string,
): StrengthLine[] {
  return strengthTrend(workouts, lookup, { now: Date.parse(nowIso) }).map((row) => ({
    exerciseId: row.exerciseId,
    name: row.name,
    current: valueText(convert(row.currentKg, 'kg', unit), unit),
    change: `${signedText(row.changeKg, unit)} in ${STRENGTH_TREND_WEEKS} weeks`,
  }))
}

/**
 * Step 3e: a best counts free weights and sets without a station; an exercise logged only on
 * machines shows the newest machine's best and names it ("Best on Chest press: Stack 120 × 8").
 */
function bestText(view: RowReader, row: LiftRow, lookup: ExerciseLookup, unit: Unit) {
  const { best } = row
  if (best.kind === 'reps' || best.load === null) return plural(best.reps, 'rep')
  const exercise = lookup(row.exerciseId)
  const basis =
    row.stationId === null
      ? loadBasis({}, exercise, null)
      : plannedBasis(view, exercise, row.stationId)
  const load = loadText(best.load, unit, basis)
  const on = row.stationId === null ? null : stationName(view, row.stationId)
  return `Best${on === null ? '' : ` on ${on}`}: ${best.kind === 'assisted' ? `${load} assist` : load} × ${best.reps}`
}

function liftsSection(
  view: RowReader,
  workouts: readonly Workout[],
  lookup: ExerciseLookup,
  unit: Unit,
) {
  return yourLifts(workouts, lookup).map((row) => ({
    exerciseId: row.exerciseId,
    name: row.name,
    best: bestText(view, row, lookup, unit),
  }))
}

function titleOf(view: RowReader, summary: Pick<WorkoutSummary, 'name' | 'routineId'>): string {
  if (summary.name !== null) return summary.name
  const routine =
    summary.routineId === null ? undefined : view.readArchived('routines', summary.routineId)
  return typeof routine?.name === 'string' ? routine.name : 'Session'
}

function workoutLine(view: RowReader, summary: WorkoutSummary, unit: Unit): WorkoutLine {
  const volume = loadText({ value: summary.volumeKg, unit: 'kg' }, unit)
  const prExercises = new Set(summary.prs.map((pr) => pr.exerciseId)).size
  return {
    id: summary.id,
    title: titleOf(view, summary),
    date: sessionDate(summary.startedAt),
    detail: [
      durationText((summary.durationMinutes ?? 0) * 60),
      plural(summary.workingSets, 'working set'),
      `${summary.volumePartial ? 'at least ' : ''}${volume}`,
    ].join(' · '),
    spokenDetail: [
      durationLabel((summary.durationMinutes ?? 0) * 60_000),
      plural(summary.workingSets, 'working set'),
      `${summary.volumePartial ? 'at least ' : ''}${loadWords(displayLoad({ value: summary.volumeKg, unit: 'kg' }, unit), null)}`,
    ].join(', '),
    prs: prExercises === 0 ? null : plural(prExercises, 'PR'),
  }
}

function volumeSection(
  view: RowReader,
  workouts: readonly Workout[],
  lookup: ExerciseLookup,
  weekStart: WeekStart,
  ctx: ProgressCtx,
): VolumeSection {
  const { weeksBack } = ctx
  const shownStart = addDays(weekStartDay(ctx.today, weekStart), -7 * weeksBack)
  const sets = workouts.flatMap((w) => w.sets.map((set) => ({ ...set, workoutId: w.id })))
  const done = weeklyMuscleSets(workouts, sets, {
    weekStart,
    now: Date.parse(ctx.nowIso) - weeksBack * 7 * DAY_MS,
    lookup,
    utcOffsetMinutes: offsetMinutesOf(ctx.nowIso) ?? 0,
  })
  const plan = weeksBack === 0 ? planOf(view) : null
  const planned =
    plan === null
      ? {}
      : plannedCoverage(plan, routinesOf(view), lookup, { today: shownStart, days: 7 }).muscles
  const rows: VolumeLine[] = []
  for (const muscle of MUSCLES) {
    const count = done[muscle] ?? 0
    const plannedCount = planned[muscle]?.fractional ?? 0
    if (count === 0 && plannedCount === 0) continue
    rows.push({
      muscle,
      label: words(muscle),
      done: setsText(count),
      planned: plannedCount > 0 ? `${estimateText(plannedCount)} planned` : null,
      percent: plannedCount > 0 ? `${Math.round((count / plannedCount) * 100)}%` : null,
      fill: plannedCount > 0 ? Math.min(1, count / plannedCount) : null,
    })
  }
  const value = (row: VolumeLine) => done[row.muscle] ?? 0
  const plannedValue = (row: VolumeLine) => planned[row.muscle]?.fractional ?? 0
  rows.sort((a, b) => value(b) - value(a) || plannedValue(b) - plannedValue(a))
  const earliest = workouts.reduce<string | null>((min, w) => {
    const day = localDayOf(w.startedAt, offsetMinutesOf(ctx.nowIso) ?? 0)
    return min === null || day < min ? day : min
  }, null)
  return {
    title:
      weeksBack === 0
        ? 'This week'
        : weeksBack === 1
          ? 'Last week'
          : `Week of ${sessionDate(shownStart)}`,
    weeksBack,
    canGoBack: earliest !== null && earliest < shownStart,
    canGoForward: weeksBack > 0,
    rows,
    empty:
      rows.length > 0 ? null : `No working sets ${weeksBack === 0 ? 'this week' : 'that week'}.`,
  }
}

const BAND_WORDS = { balanced: 'Balanced', borderline: 'Borderline', unusual: 'Unusual' } as const

function ratioLines(
  view: RowReader,
  workouts: readonly Workout[],
  lookup: ExerciseLookup,
  unit: Unit,
  nowIso: string,
): RatioLine[] {
  const weighIns = view.list('weigh_ins').map((row) => weighInRow.parse(row))
  const ratios = structuralBalance(workouts, lookup, weighIns, {
    now: Date.parse(nowIso),
    timeZoneOffset: offsetMinutesOf(nowIso) ?? 0,
  })
  const side = (s: { name: string; e1rmKg: number }) =>
    `${s.name}: ${valueText(convert(s.e1rmKg, 'kg', unit), unit)}`
  return ratios.map((ratio) => ({
    id: ratio.id,
    title: ratio.title,
    value: String(ratio.value),
    band: ratio.band === null ? 'No range' : BAND_WORDS[ratio.band],
    banded: ratio.band !== null,
    text: ratio.text,
    spoken: ratio.text.replaceAll('÷', 'divided by'),
    basis: `${side(ratio.top)}; ${side(ratio.bottom)}`,
    rule: ratio.rule,
  }))
}

function balanceSection(
  view: RowReader,
  workouts: readonly Workout[],
  lookup: ExerciseLookup,
  unit: Unit,
  nowIso: string,
): BalanceSection {
  const balance = muscleBalance(workouts, lookup, { nowIso, days: BALANCE_DAYS })
  const most = balance.muscles[0]?.weighted ?? 0
  const rows = balance.muscles.map((row) => ({
    muscle: row.muscle,
    label: words(row.muscle),
    share: `${Math.round(row.share * 100)}%`,
    sets: setsText(row.weighted),
    fill: most > 0 ? row.weighted / most : 0,
  }))
  const ratios = ratioLines(view, workouts, lookup, unit, nowIso)
  return {
    ratios,
    lead: ratios.some((ratio) => ratio.banded) ? 'ratios' : 'sets',
    rows,
    empty: rows.length > 0 ? null : 'No working sets in the last 4 weeks.',
  }
}

// ---------------------------------------------------------------------------------------------

export interface ProgressModel {
  build(view: RowReader, ctx: ProgressCtx): ProgressView
}

/** One per screen: it keeps the last result of each section to reuse while its inputs hold. */
export function createProgressModel(): ProgressModel {
  const training = memo<{ workouts: Workout[]; finished: Workout[]; lookup: ExerciseLookup }>()
  const body = memo<BodySection>()
  const strength = memo<StrengthLine[]>()
  const lifts = memo<LiftLine[]>()
  const history = memo<ProgressView['history']>()
  const volume = memo<VolumeSection>()
  const balance = memo<BalanceSection>()
  return {
    build(view, ctx) {
      const { unit, weekStart, goalKg } = settingsOf(view, ctx.today)
      const rows = {
        workouts: view.list('workouts'),
        sets: view.list('sets'),
        exercises: view.list('exercises'),
      }
      const base = training([rows.workouts, rows.sets, rows.exercises], () => {
        const workouts = workoutsOf(view)
        return {
          workouts,
          finished: workouts.filter((w) => w.endedAt !== null),
          lookup: lookupOf(view),
        }
      })
      const planRows = [
        view.list('plan'),
        view.list('routines'),
        view.list('routine_items'),
      ] as const
      return {
        body: body([view.list('weigh_ins'), unit, goalKg, ctx.today, ctx.range], () =>
          bodySection(view, unit, goalKg, ctx),
        ),
        strength: strength([base, unit, ctx.today], () =>
          strengthSection(base.workouts, base.lookup, unit, ctx.nowIso),
        ),
        lifts: lifts([base, unit, view.list('stations')], () =>
          liftsSection(view, base.workouts, base.lookup, unit),
        ),
        history: history([base, unit, view.list('routines')], () => {
          const all = listWorkoutSummaries(base.finished, base.lookup).map((s) =>
            workoutLine(view, s, unit),
          )
          return { total: all.length, recent: all.slice(0, RECENT_WORKOUTS), all }
        }),
        volume: volume([base, ...planRows, weekStart, ctx.today, ctx.weeksBack], () =>
          volumeSection(view, base.workouts, base.lookup, weekStart, ctx),
        ),
        balance: balance([base, view.list('weigh_ins'), unit, ctx.today], () =>
          balanceSection(view, base.workouts, base.lookup, unit, ctx.nowIso),
        ),
      }
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Workout detail (read-only)

const PR_WORDS: Readonly<Record<PrMetric, string>> = {
  e1rm: 'best estimated 1-rep max',
  load: 'heaviest load',
  assistance: 'least assistance',
  reps: 'most reps',
  volume: 'most volume',
}

export interface WorkoutDetail extends WorkoutLine {
  note: string | null
  /** Open (never finished, or reopened by Undo finish): it is continued in Train, not corrected here. */
  inProgress: boolean
  /** "Barbell Full Squat: heaviest load". */
  prList: string[]
  /** `spokenSets` holds each set line in words for VoiceOver, in the same order. */
  exercises: {
    exerciseId: string
    name: string
    sets: string[]
    spokenSets: string[]
    /** Each set's id, so a row opens its editor (a finished workout can still be corrected). */
    setIds: string[]
  }[]
}

type BasisOf = ReturnType<typeof basisLookup>

function setLine(set: SetLog, lookup: ExerciseLookup, unit: Unit, basisOf: BasisOf): string {
  const exercise = lookup(set.exerciseId)
  const reps = set.reps ?? 0
  const load =
    set.load === null
      ? plural(reps, 'rep')
      : `${loadText(set.load, unit, basisOf(set, exercise))}${exercise?.loadKind === 'assisted' ? ' assist' : ''} × ${reps}`
  const kind =
    set.kind === 'warmup'
      ? 'Warm-up: '
      : set.kind === 'drop'
        ? 'Drop: '
        : set.kind === 'burst'
          ? 'Burst: '
          : ''
  return `${kind}${load}${set.completedAt === null ? ' (not done)' : ''}`
}

/** A set line in words: "Warm-up, 40 kilograms, 5 reps, not done". */
function setSpoken(set: SetLog, lookup: ExerciseLookup, unit: Unit, basisOf: BasisOf): string {
  const exercise = lookup(set.exerciseId)
  const basis = basisOf(set, exercise)
  const parts: string[] = []
  if (set.kind === 'warmup' || set.kind === 'drop' || set.kind === 'burst')
    parts.push(set.kind === 'warmup' ? 'Warm-up' : set.kind === 'drop' ? 'Drop' : 'Burst')
  if (set.load === null) parts.push(repsWords(set.reps ?? 0))
  else
    parts.push(
      `${loadWords(spokenLoad(set.load, unit, basis), basis)}${exercise?.loadKind === 'assisted' ? ' assist' : ''}`,
      repsWords(set.reps ?? 0),
    )
  if (set.completedAt === null) parts.push('not done')
  return parts.join(', ')
}

/** One finished or open workout, as shown; its sets are corrected through the Train model. */
export function workoutDetail(
  view: RowReader,
  workoutId: string,
  unit: Unit,
): WorkoutDetail | null {
  if (view.read('workouts', workoutId) === undefined) return null
  const workouts = workoutsOf(view)
  const lookup = lookupOf(view)
  const basisOf = basisLookup(view)
  const workout = workouts.find((w) => w.id === workoutId)
  const summary = listWorkoutSummaries(
    workouts.filter((w) => w.endedAt !== null || w.id === workoutId),
    lookup,
  ).find((s) => s.id === workoutId)
  if (workout === undefined || summary === undefined) return null
  const exercises = new Map<string, WorkoutDetail['exercises'][number]>()
  for (const set of workout.sets) {
    const entry = exercises.get(set.exerciseId) ?? {
      exerciseId: set.exerciseId,
      name: lookup(set.exerciseId)?.name ?? 'A deleted exercise',
      sets: [],
      spokenSets: [],
      setIds: [],
    }
    entry.setIds.push(set.id)
    entry.sets.push(setLine(set, lookup, unit, basisOf))
    entry.spokenSets.push(setSpoken(set, lookup, unit, basisOf))
    exercises.set(set.exerciseId, entry)
  }
  const prList = [
    ...new Set(
      summary.prs.map(
        (pr) => `${lookup(pr.exerciseId)?.name ?? 'A deleted exercise'}: ${PR_WORDS[pr.metric]}`,
      ),
    ),
  ]
  return {
    ...workoutLine(view, summary, unit),
    note: workout.note,
    inProgress: workout.endedAt === null,
    prList,
    exercises: [...exercises.values()],
  }
}
