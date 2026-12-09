// The running plan on the phone (step 7d). Every rule is core's (`run-plan.ts`,
// `week-schedule.ts`); this file reads the rows, asks the planner, stores what it made as a plan
// version and turns it into words. A plan is never edited: a new date, a rebuild or a skip
// writes a new version and the newest per goal is the plan. Lifting is never changed here.
import {
  addDays,
  BASE_KIND,
  canPlanRuns,
  cardioSessionRow,
  dayIndex,
  exerciseLookup,
  type Goal,
  goalKind,
  growthFlag,
  isLegWork,
  type LiftDay,
  liveGoals,
  localDayOf,
  longRunCapKm,
  MIN_START_KM,
  type MissedOption,
  missedTraining,
  type PLAN_REASONS,
  type PlacementNote,
  type PlannedRun,
  type PlanWeek,
  planRow,
  planRuns,
  planVersionRow,
  type RowReader,
  type RunDay,
  type RunPhase,
  runState,
  type SyncEngine,
  scheduledOn,
  scheduleWeek,
  settingsRow,
  type Unit,
  type WeekStart,
  weekdayOf,
  weekStartDay,
} from '@gym-next/core'
import type { z } from 'zod'
import { dayWords } from '../goals/goals-model.ts'
import { planRoutines } from '../plan/plan-model.ts'

export type PlanVersion = z.output<typeof planVersionRow>
export type PlanCause = (typeof PLAN_REASONS)[number]

export interface RunCtx {
  today: string
  /** Now, ISO with the device offset. */
  nowIso: string
  offsetMinutes: number
}

const KM_PER_MILE = 1.609344
const index = (day: string) => dayIndex(day) ?? 0

/** A planned distance: kilometres on a kg account, miles on a lb account. */
export function distance(km: number, unit: Unit): string {
  return unit === 'kg' ? `${km.toFixed(1)} km` : `${(km / KM_PER_MILE).toFixed(1)} mi`
}
/** A distance typed in the account's unit, as km; null when it is not a number of 1 km or more. */
export function kmFrom(input: string, unit: Unit): number | null {
  const value = Number(input.trim().replace(',', '.'))
  if (input.trim() === '' || !Number.isFinite(value)) return null
  const km = unit === 'kg' ? value : value * KM_PER_MILE
  return km >= MIN_START_KM ? km : null
}

/** Runs with a distance, on their local day. A row this build cannot read is left out. */
export function runsOf(view: RowReader, offsetMinutes: number): RunDay[] {
  return view
    .list('cardio_sessions')
    .flatMap((row): RunDay[] => {
      const parsed = cardioSessionRow.safeParse(row)
      if (!parsed.success || parsed.data.sport !== 'run' || parsed.data.distanceM === null)
        return []
      return [
        {
          day: localDayOf(parsed.data.startedAt, offsetMinutes),
          km: parsed.data.distanceM / 1000,
        },
      ]
    })
    .sort((a, b) => a.day.localeCompare(b.day))
}

/** A goal's plan versions, newest first. */
export function planVersionsOf(view: RowReader, goalId: string): PlanVersion[] {
  return view
    .list('plan_versions')
    .flatMap((row) => {
      const parsed = planVersionRow.safeParse(row)
      return parsed.success && parsed.data.goalId === goalId ? [parsed.data] : []
    })
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id))
}

/** The base goal and the events: the goals running is planned for, the main goal first. */
export function runningGoals(view: RowReader): Goal[] {
  return liveGoals(view).filter((goal) => goalKind(goal.kind)?.family !== 'body')
}

function settingsOf(view: RowReader) {
  const row = view.list('settings')[0]
  const parsed = row === undefined ? null : settingsRow.safeParse(row)
  return parsed?.success ? parsed.data : null
}
const weekStartOf = (view: RowReader): WeekStart =>
  settingsOf(view)?.weekStart === 'sunday' ? 'sunday' : 'monday'
const unitOf = (view: RowReader): Unit => (settingsOf(view)?.unit === 'lb' ? 'lb' : 'kg')

function titleOf(goal: Goal): string {
  const kind = goalKind(goal.kind)
  if (kind?.family !== 'event') return 'Running base'
  return goal.name ?? kind.name
}

export interface PlanStart {
  /** Longest run of the last 30 days and the weekly average, km; null with no recent run. */
  longestKm: number | null
  weeklyKm: number | null
  runsPerWeek: number
  fromHistory: boolean
}

/** Where a new plan would start from: the history, and the runs a week the owner usually does. */
export function planStart(view: RowReader, ctx: RunCtx, goalId: string): PlanStart {
  const runs = runsOf(view, ctx.offsetMinutes)
  const weekStart = weekStartOf(view)
  const state = runState(runs, ctx.today, weekStart)
  const previous = planVersionsOf(view, goalId)[0]
  const thisWeek = index(weekStartDay(ctx.today, weekStart))
  const fourWeeks = runs.filter((r) => index(r.day) < thisWeek && index(r.day) >= thisWeek - 28)
  const usual = Math.round(fourWeeks.length / 4)
  return {
    longestKm: state.longestKm,
    // A history with a recent run but four empty weeks before it has no weekly distance yet.
    weeklyKm: state.weeklyKm !== null && state.weeklyKm > 0 ? state.weeklyKm : state.longestKm,
    runsPerWeek: previous?.runsPerWeek ?? (usual === 0 ? 3 : Math.min(6, Math.max(2, usual))),
    fromHistory: state.longestKm !== null,
  }
}

export interface PlanAnswers {
  longestKm?: number
  weeklyKm?: number
  runsPerWeek?: number
}

export type MakeResult =
  | { status: 'saved'; id: string }
  | { status: 'no-goal' }
  | { status: 'unsupported' }
  | { status: 'past' }
  | { status: 'needs-start' }
  | { status: 'too-far'; line: string }
  | {
      status: 'too-close'
      lines: string[]
      /** What the finish-only plan reaches. */
      finishOnly: string
      shorter: { id: string; name: string }[]
      later: string
    }
  | { status: 'failed'; error: unknown }

/**
 * Plans the goal from the owner's history (or their answers) and stores the result as a new
 * version. A race that is too close stores nothing and returns the three options, unless the
 * cause is `finish-only`, which stores that plan.
 */
export function makePlan(
  engine: SyncEngine,
  ctx: RunCtx,
  goalId: string,
  cause: PlanCause,
  answers: PlanAnswers,
  deps: { newId: () => string },
): MakeResult {
  const view = engine.view()
  const goal = runningGoals(view).find((g) => g.id === goalId)
  if (goal === undefined) return { status: 'no-goal' }
  const start = planStart(view, ctx, goalId)
  const longestKm = answers.longestKm ?? start.longestKm
  const weeklyKm = answers.weeklyKm ?? start.weeklyKm
  // A history of runs under 1 km is nothing to plan from: ask instead.
  if (longestKm !== null && weeklyKm !== null && Math.min(longestKm, weeklyKm) < MIN_START_KM)
    return { status: 'needs-start' }
  const runsPerWeek = answers.runsPerWeek ?? start.runsPerWeek
  const profile = settingsOf(view)?.profile
  const conservative =
    cause === 'restarted' ||
    profile?.injuryLast12Months === true ||
    profile?.restartingRunning === true
  const unit = unitOf(view)
  try {
    const result = planRuns({
      today: ctx.today,
      weekStart: weekStartOf(view),
      goal:
        goal.eventDate === null
          ? { kind: 'base', ceilingKm: ceilingKmOf(goal) }
          : { kind: goal.kind, eventDate: goal.eventDate },
      longestKm,
      weeklyKm,
      runsPerWeek,
      conservative,
    })
    if (result.status === 'unsupported') return { status: 'unsupported' }
    if (result.status === 'too-far')
      return {
        status: 'too-far',
        line: `This race is more than two years away. Plan a running base until then; a plan for the race can start in the week of ${dayWords(result.planFrom)}.`,
      }
    if (result.status === 'past' || result.status === 'needs-start')
      return { status: result.status }
    if (longestKm === null || weeklyKm === null) return { status: 'needs-start' }
    if (result.status === 'too-close' && cause !== 'finish-only') {
      const weeks = (n: number) => `${n} ${n === 1 ? 'week' : 'weeks'}`
      return {
        status: 'too-close',
        lines: [
          `A full plan needs ${weeks(result.weeksNeeded)}. This race is ${weeks(result.weeksAvailable)} away.`,
          'The plan is never compressed: no run goes over 110% of your longest run of the last 30 days. The week count is a rule of thumb built on that cap.',
        ],
        finishOnly: `Finish only: the same steps cut short. Your longest run before the race would be ${distance(result.finishOnlyLongKm, unit)}.`,
        shorter: result.shorter.map((id) => ({ id, name: goalKind(id)?.name ?? id })),
        later: `A later race: a full plan fits a race in the week of ${dayWords(result.earliestRaceWeek)} or after.`,
      }
    }
    const id = deps.newId()
    const tooClose = result.status === 'too-close'
    engine.mutate('createPlanVersion', {
      id,
      goalId,
      createdAt: ctx.nowIso,
      cause: !tooClose && cause === 'finish-only' ? 'rebuilt' : cause,
      kind: goal.kind,
      eventDate: goal.eventDate,
      startLongestKm: longestKm,
      startWeeklyKm: Math.max(weeklyKm, longestKm),
      runsPerWeek,
      conservative,
      finishOnly: tooClose,
      flags: tooClose ? [] : result.flags,
      weeks: tooClose ? result.finishOnly : result.weeks,
    })
    return { status: 'saved', id }
  } catch (error) {
    return { status: 'failed', error }
  }
}

const ceilingKmOf = (goal: Goal) =>
  (goal.ceilingMiles ?? BASE_KIND.ceilingMiles.default) * KM_PER_MILE

/** The goal no longer matches its plan: another kind or date, or a base ceiling under the plan. */
const staleFor = (version: PlanVersion, goal: Goal) =>
  version.kind !== goal.kind ||
  version.eventDate !== goal.eventDate ||
  (goal.kind === 'base' &&
    Math.max(...version.weeks.map((week) => week.km)) > ceilingKmOf(goal) + 0.5)

/**
 * After a goal is edited: when its date, kind or ceiling no longer matches its plan, plans again
 * and keeps the previous version. A date that is now too close stores nothing; the plan screen
 * then shows the options.
 */
export function replanForGoal(
  engine: SyncEngine,
  ctx: RunCtx,
  goalId: string,
  deps: { newId: () => string },
): MakeResult | { status: 'unchanged' } {
  const view = engine.view()
  const goal = runningGoals(view).find((g) => g.id === goalId)
  const version = planVersionsOf(view, goalId)[0]
  if (goal === undefined || version === undefined || !staleFor(version, goal))
    return { status: 'unchanged' }
  const cause = version.eventDate !== goal.eventDate ? 'date-changed' : 'rebuilt'
  return makePlan(engine, ctx, goalId, cause, { runsPerWeek: version.runsPerWeek }, deps)
}

/** Carries on with the plan as written: the same weeks again, so the miss stops being asked. */
export function skipMissed(
  engine: SyncEngine,
  ctx: RunCtx,
  goalId: string,
  deps: { newId: () => string },
): { status: 'saved' } | { status: 'no-plan' } | { status: 'failed'; error: unknown } {
  const version = planVersionsOf(engine.view(), goalId)[0]
  if (version === undefined) return { status: 'no-plan' }
  try {
    engine.mutate('createPlanVersion', {
      ...version,
      id: deps.newId(),
      createdAt: ctx.nowIso,
      cause: 'skipped',
    })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}

const PHASE: Readonly<Record<RunPhase, string>> = {
  base: 'Base',
  build: 'Build',
  peak: 'Peak',
  taper: 'Taper',
}
const RUN: Readonly<Record<PlannedRun['kind'], string>> = {
  long: 'Long run',
  quality: 'Quality run',
  easy: 'Easy run',
}
const NOTE: Readonly<Record<PlacementNote, string>> = {
  'lift-first': 'You lift this day: lift first and run later, 6 hours apart if you can.',
  'before-legs': 'Tomorrow is a leg day: leave at least 8 hours before lifting, 24 is better.',
  'legs-48h': 'Heavy legs two days before: a key run is better kept 48 hours clear when you can.',
}
const DAY: Readonly<Record<string, string>> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
}
const shortDay = (day: string) => DAY[weekdayOf(day)] ?? ''
const shortDate = (day: string) => dayWords(day).split(' ').slice(0, 2).join(' ')

export interface RunRow {
  key: string
  day: string
  /** "Wed 9 Dec · Long run 17.6 km" */
  title: string
  /** "Long run 17.6 km" */
  what: string
  notes: string[]
}

export interface WeekRow {
  key: string
  title: string
  detail: string
  notes: string[]
  current: boolean
}

/** The lifting days around a week, from the lifting plan. Empty when the plan has no dates. */
function liftDays(view: RowReader, weekStart: string): LiftDay[] {
  const row = view.list('plan')[0]
  const plan = row === undefined ? null : planRow.safeParse(row)
  if (!plan?.success || plan.data.mode === 'none') return []
  const routines = planRoutines(view)
  const live = new Set(routines.map((r) => r.id))
  const exercise = exerciseLookup(view.list('exercises'))
  // Two days before the week count too: Sunday's legs reach Monday's run.
  return Array.from({ length: 9 }, (_, i) => addDays(weekStart, i - 2)).flatMap((day) => {
    const routine = routines.find((r) => r.id === scheduledOn(plan.data, day, live))
    if (routine === undefined) return []
    return [
      {
        day,
        legs: isLegWork(routine.items.map((item) => exercise(item.exerciseId)?.primary ?? [])),
      },
    ]
  })
}

/** This week's runs still to do, placed around the lifting days from today on. */
function weekRuns(
  view: RowReader,
  ctx: RunCtx,
  version: PlanVersion,
  week: PlanWeek,
  unit: Unit,
): { rows: RunRow[]; leftOver: number; unknown: boolean } {
  const runs = runsOf(view, ctx.offsetMinutes)
  // A plan made with no run in the 30 days before it started from the owner's own answer:
  // that answer stands in for a run on the day the plan was made, and ages out like one.
  const madeDay = localDayOf(version.createdAt, ctx.offsetMinutes)
  const typedStart =
    version.cause !== 'skipped' &&
    !runs.some((r) => index(r.day) <= index(madeDay) && index(r.day) >= index(madeDay) - 30)
  const capRuns = typedStart ? [...runs, { day: madeDay, km: version.startLongestKm }] : runs
  const first = index(week.start)
  // Race week: the race is the long run, so no other run is treated as one.
  const left: PlannedRun[] = week.runs.map((run) =>
    week.race && run.kind === 'long' ? { ...run, kind: 'easy' } : run,
  )
  // A run done this week takes the planned run nearest its distance off the list.
  for (const done of runs.filter(
    (r) => index(r.day) >= first && index(r.day) <= index(ctx.today),
  )) {
    if (left.length === 0) break
    const order = { easy: 0, quality: 1, long: 2 }
    const nearest = [...left].sort(
      (a, b) =>
        Math.abs(a.km - done.km) - Math.abs(b.km - done.km) || order[a.kind] - order[b.kind],
    )[0]
    if (nearest) left.splice(left.indexOf(nearest), 1)
  }
  const raceRow: RunRow[] =
    week.race && index(week.race.day) >= index(ctx.today)
      ? [
          {
            key: `race-${week.race.day}`,
            day: week.race.day,
            title: `${shortDay(week.race.day)} ${shortDate(week.race.day)} · Race ${distance(week.race.km, unit)}`,
            what: `Race ${distance(week.race.km, unit)}`,
            notes: [],
          },
        ]
      : []
  const ranToday = runs.some((r) => r.day === ctx.today)
  const from = ranToday ? addDays(ctx.today, 1) : ctx.today
  // No run on race day or after it.
  const until = week.race ? addDays(week.race.day, -1) : addDays(week.start, 6)
  if (left.length === 0 || index(from) > index(until))
    return { rows: raceRow, leftOver: left.length, unknown: false }
  const lifts = liftDays(view, week.start)
  const result = scheduleWeek({ weekStart: week.start, from, until, lifts, sessions: left })
  // Placements carry kinds, not runs: the longest planned run of a kind goes first.
  const byKind = (kind: PlannedRun['kind']) =>
    left.filter((r) => r.kind === kind).sort((a, b) => b.km - a.km)
  const pool = { long: byKind('long'), quality: byKind('quality'), easy: byKind('easy') }
  // The hard rule against what was really run: 110% of the longest run of the 30 days before
  // the run's own day. With no run in them there is nothing to measure against, and no
  // distance is shown.
  const caps = result.placed.map((placed) => longRunCapKm(capRuns, placed.day))
  if (caps.some((cap) => cap === null)) return { rows: raceRow, leftOver: 0, unknown: true }
  const rows = result.placed.flatMap((placed, i): RunRow[] => {
    if (placed.kind === 'cardio') return []
    const planned = pool[placed.kind].shift()
    const cap = caps[i]
    if (planned === undefined || cap === null || cap === undefined) return []
    const km = planned.km > cap + 1e-6 ? Math.floor(cap * 10 + 1e-6) / 10 : planned.km
    const what = `${RUN[planned.kind]} ${distance(km, unit)}`
    return [
      {
        key: `${placed.day}-${i}`,
        day: placed.day,
        title: `${shortDay(placed.day)} ${shortDate(placed.day)} · ${what}`,
        what,
        notes: [
          ...(km < planned.km
            ? [
                `Planned ${distance(planned.km, unit)}; held to 110% of your longest run of the last 30 days.`,
              ]
            : []),
          ...placed.notes.map((note) => NOTE[note]),
          ...(result.violations.some((v) => v.day === placed.day && v.kind === placed.kind)
            ? [
                'No clear day is left this week: heavy legs fall on this day or the day before. Expect the run to feel harder.',
              ]
            : []),
        ],
      },
    ]
  })
  return { rows: [...rows, ...raceRow], leftOver: result.unplaced.length, unknown: false }
}

export type RunPlanView =
  | { status: 'no-goal' }
  | { status: 'unsupported'; title: string; line: string }
  | { status: 'none'; title: string; start: PlanStart; startLines: string[] }
  | {
      status: 'planned'
      title: string
      headline: string
      /** The goal's date or kind changed after this plan was made. */
      stale: boolean
      weeks: WeekRow[]
      thisWeek: RunRow[]
      /** Planned runs that no longer fit the days left this week. */
      thisWeekNote: string | null
      notes: string[]
      confidence: string
      missed: { line: string; options: MissedOption[] } | null
      growth: string | null
      start: PlanStart
      startLines: string[]
    }

const CONFIDENCE =
  'The 110% long-run cap comes from observational evidence, not a trial. Phase lengths, cutback weeks and the shape of the taper are rules of thumb: low confidence.'

function startLines(start: PlanStart, unit: Unit): string[] {
  if (start.longestKm === null || start.weeklyKm === null)
    return [
      'No run in the last 30 days, so there is nothing to grow from. Enter where you are now.',
    ]
  return [
    `Longest run in the last 30 days: ${distance(start.longestKm, unit)}.`,
    `Weekly average over the last 4 weeks: ${distance(start.weeklyKm, unit)}.`,
  ]
}

function growthLine(view: RowReader, ctx: RunCtx, unit: Unit): string | null {
  const runs = runsOf(view, ctx.offsetMinutes)
  const thisWeek = index(weekStartDay(ctx.today, weekStartOf(view)))
  const total = (from: number, to: number) =>
    runs.filter((r) => index(r.day) >= from && index(r.day) < to).reduce((sum, r) => sum + r.km, 0)
  const before = [3, 2, 1].map((n) => total(thisWeek - 7 * n, thisWeek - 7 * (n - 1)))
  const current = total(thisWeek, index(ctx.today) + 1)
  const flag = growthFlag(before, current)
  if (flag === 'ok') return null
  return flag === 'warn'
    ? `You are at ${distance(current, unit)} this week, more than 30% over two weeks ago. Jumps that size go with more injuries. (Observed, not tested)`
    : `You are at ${distance(current, unit)} this week, more than 20% over your recent weeks. (Observed, not tested)`
}

/** The plan screen for one goal. */
export function runPlanView(view: RowReader, ctx: RunCtx, goalId: string): RunPlanView {
  const goal = runningGoals(view).find((g) => g.id === goalId)
  if (goal === undefined) return { status: 'no-goal' }
  const unit = unitOf(view)
  const title = titleOf(goal)
  const start = planStart(view, ctx, goalId)
  const version = planVersionsOf(view, goalId)[0]
  if (version === undefined) {
    if (!canPlanRuns(goal.kind))
      return {
        status: 'unsupported',
        title,
        line: 'There is no plan for this kind of event yet: no tested rule gives its long-run build, and one is not invented here.',
      }
    return { status: 'none', title, start, startLines: startLines(start, unit) }
  }
  const stale = staleFor(version, goal)
  const at = Math.floor((index(ctx.today) - index(version.weeks[0]?.start ?? ctx.today)) / 7)
  const current = version.weeks[at]
  const weeks = version.weeks.map((week, i): WeekRow => {
    const notes = [
      ...(week.cutback ? ['Cutback week'] : []),
      ...(week.race ? [`Race: ${distance(week.race.km, unit)} on ${dayWords(week.race.day)}`] : []),
      `Strength: ${week.strength.min === week.strength.max ? week.strength.min : `${week.strength.min} to ${week.strength.max}`} a week`,
    ]
    return {
      key: week.start,
      title: `Week ${i + 1} · from ${dayWords(week.start)}`,
      detail: `${distance(week.km, unit)} in ${week.runs.length} ${week.runs.length === 1 ? 'run' : 'runs'} · long run ${distance(week.longKm, unit)}`,
      notes: [PHASE[week.phase], ...notes],
      current: i === at,
    }
  })
  const flagLines: Record<PlanVersion['flags'][number], string> = {
    'runs-capped':
      'The 110% rule holds your runs shorter than this weekly distance needs. Add a run a week to carry it.',
    'under-two-runs': 'Some weeks have one run. Two or more a week keep fitness. (Evidence)',
    'marathon-volume-low':
      'This build averages under 30 km a week, which is low for a marathon. (Observed, not tested)',
  }
  // Only weeks that began on or after the day this version was made count as missed: the week
  // it was made in was already under way.
  const finished = version.weeks.filter(
    (week) => index(week.start) >= index(localDayOf(version.createdAt, ctx.offsetMinutes)),
  )
  const week = stale || current === undefined ? null : weekRuns(view, ctx, version, current, unit)
  const raceIn = goal.eventDate === null ? null : index(goal.eventDate) - index(ctx.today)
  const missed = stale ? null : missedTraining(finished, runsOf(view, ctx.offsetMinutes), ctx.today)
  const options = (missed?.offer ?? []).filter(
    (option) => option !== 'extend' || goal.eventDate !== null,
  )
  return {
    status: 'planned',
    title,
    headline:
      current === undefined
        ? 'This plan has ended'
        : `Week ${at + 1} of ${version.weeks.length} · ${PHASE[current.phase]}`,
    stale,
    weeks,
    thisWeek: week?.rows ?? [],
    thisWeekNote: week?.unknown
      ? 'No run in the last 30 days, so the plan no longer knows where you are. Plan again from now.'
      : week === null || week.leftOver === 0
        ? null
        : `${week.leftOver} planned ${week.leftOver === 1 ? 'run no longer fits' : 'runs no longer fit'} this week.`,
    notes: [
      ...(version.finishOnly
        ? [
            `Finish-only plan: the date was too close for a full build. Your longest run before the race is ${distance(Math.max(...version.weeks.map((w) => w.longKm)), unit)}; the race is ${distance(version.weeks.at(-1)?.race?.km ?? 0, unit)}. Nothing here says that is enough to finish.`,
          ]
        : []),
      ...version.flags.map((flag) => flagLines[flag]),
      ...(raceIn !== null && raceIn >= 0 && raceIn <= 14
        ? ['Make your last heavy leg session about 7 to 10 days before the race. (Rule of thumb)']
        : []),
      'About 80% of running time easy, and at most one quality session a week. Easy means you can talk in full sentences. (Rule of thumb)',
      'Keep lifting in every phase, peak and taper included. On a shared day lift first; never lift and run in one session. (Evidence)',
      ...(liftDays(view, current?.start ?? ctx.today).length === 0
        ? [
            'Your lifting has no fixed days, so runs are placed without them. Keep long and quality runs a day clear of heavy legs.',
          ]
        : []),
    ],
    confidence: CONFIDENCE,
    missed:
      missed === null || missed === undefined || options.length === 0
        ? null
        : {
            line: `You missed ${missed.missedRuns} planned ${missed.missedRuns === 1 ? 'run' : 'runs'} in the last two weeks${missed.emptyWeek ? ', with a week of no running' : ''}.`,
            options,
          },
    growth: growthLine(view, ctx, unit),
    start,
    startLines: startLines(start, unit),
  }
}

/** The Plan tab's running rows: one per base or event goal. */
export function runningRows(
  view: RowReader,
  ctx: RunCtx,
): { goalId: string; title: string; detail: string }[] {
  return runningGoals(view).map((goal) => {
    const shown = runPlanView(view, ctx, goal.id)
    const detail =
      shown.status === 'planned'
        ? shown.stale
          ? 'Your goal changed: plan again'
          : shown.headline
        : shown.status === 'none'
          ? 'No plan yet'
          : 'No plan for this kind of event'
    return { goalId: goal.id, title: titleOf(goal), detail }
  })
}

export interface TodayRuns {
  goalId: string
  /** "Marathon plan · week 1 of 13" */
  title: string
  lines: string[]
  note: string | null
}

/** Today: this week's runs still to do, from the first running goal that has a plan. */
export function todayRuns(view: RowReader, ctx: RunCtx): TodayRuns | null {
  for (const goal of runningGoals(view)) {
    const shown = runPlanView(view, ctx, goal.id)
    if (shown.status !== 'planned') continue
    const at = shown.weeks.findIndex((week) => week.current)
    const title =
      at === -1
        ? `${shown.title} plan`
        : `${shown.title} plan · week ${at + 1} of ${shown.weeks.length}`
    if (shown.stale)
      return {
        goalId: goal.id,
        title,
        lines: ['Your goal changed after this plan was made. Open it to plan again.'],
        note: null,
      }
    if (at === -1) continue
    return {
      goalId: goal.id,
      title,
      lines:
        shown.thisWeek.length === 0
          ? [shown.thisWeekNote ?? "This week's runs are done."]
          : shown.thisWeek.map(
              (row) => `${row.day === ctx.today ? 'Today' : shortDay(row.day)}: ${row.what}`,
            ),
      note:
        shown.missed !== null
          ? 'You missed some planned runs. Open the plan to choose what to do.'
          : shown.growth,
    }
  }
  return null
}
