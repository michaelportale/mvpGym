// The running planner: a no-event base plan and one backward engine for events
// (race -> taper -> peak -> build -> base). Every rule carries the evidence tag of the plan it
// came from (E verified, O observational, H heuristic, F product fact). Phase lengths, cutbacks
// and the taper's shape are heuristics and must be shown as low confidence. [H 03#2]
//
// The one hard rule: no single run over 110% of the longest run of the prior 30 days.
// [O 02#5, 03#9] Lead time follows from it, and a date that is too close is never met by
// compressing the progression (D41).
import { EVENT_KINDS, type EventKind, type Range, STRENGTH_BY_PHASE } from './goal-kinds.ts'
import { dayIndex, type WeekStart } from './local-day.ts'
import { addDays, weekStartDay } from './schedule.ts'

/** No run over this multiple of the longest run of the prior `LONG_RUN_WINDOW_DAYS`. [O 02#5] */
export const LONG_RUN_STEP = 1.1
export const LONG_RUN_WINDOW_DAYS = 30
/** Weekly growth: the default, and half of it after an injury or a restart. [E null; H] */
export const WEEKLY_GROWTH = 0.1
export const CONSERVATIVE_GROWTH = 0.05
/** The long-run step of an event plan after an injury or a restart: half the usual one. [H] */
export const CONSERVATIVE_LONG_RUN_STEP = 1.05
/** An event is planned at most this many weeks ahead; further off, a base plan comes first. */
export const MAX_PLAN_WEEKS = 104
/** Growth over the higher of the last two weeks that is still allowed. [O 02#6-7] */
export const GROWTH_ALLOWED = 0.2
/** Growth over two weeks that draws a warning. [O 02#6-7] */
export const GROWTH_WARN_TWO_WEEKS = 0.3
/** Every fourth week is a cutback at this share of the week before it. [H] */
export const CUTBACK_EVERY = 4
export const CUTBACK_FACTOR = 0.8
/** A taper cuts weekly volume by 41 to 60% [E 03#4-5]; the slope inside that range is ours. [H] */
export const TAPER_FIRST = 0.58
export const TAPER_LAST = 0.42
/** Spare weeks spent repeating the peak long run before the rest go to base. [H; O 03#8] */
export const PEAK_HOLD_MAX = 2
/** Share of running time that is easy. [H 02#9-11] */
export const EASY_SHARE = 0.8
/** A marathon build should average at least this many km a week. [O 03#7] */
export const MARATHON_BUILD_KM = 30
/** Weeks a base plan looks ahead. */
export const BASE_WEEKS = 12
const MIN_RUN_KM = 1
/** The shortest starting long run and weekly distance a plan is made from. */
export const MIN_START_KM = 1

export interface RunDay {
  /** Local day, YYYY-MM-DD. */
  day: string
  km: number
}

const floor1 = (value: number) => Math.floor(value * 10 + 1e-9) / 10
const round1 = (value: number) => Math.round(value * 10) / 10
const index = (day: string): number => {
  const i = dayIndex(day)
  if (i === null) throw new RangeError(`invalid day: ${day}`)
  return i
}

/** 110% of the longest run of the 30 days up to `day`, or null with no run in them. */
export function longRunCapKm(runs: readonly RunDay[], day: string): number | null {
  const at = index(day)
  let longest = 0
  for (const run of runs) {
    const i = dayIndex(run.day)
    if (i !== null && i <= at && i >= at - LONG_RUN_WINDOW_DAYS && run.km > longest)
      longest = run.km
  }
  return longest > 0 ? LONG_RUN_STEP * longest : null
}

export interface RunState {
  /** The longest run of the last 30 days, or null with none. */
  longestKm: number | null
  /** Average weekly distance over the last 4 full weeks, or null with no run in 30 days. */
  weeklyKm: number | null
  runs30: number
}

/** What the history says the owner runs now. Nothing is guessed: no recent run, no state. */
export function runState(runs: readonly RunDay[], today: string, weekStart: WeekStart): RunState {
  const at = index(today)
  const thisWeek = index(weekStartDay(today, weekStart))
  let longest = 0
  let runs30 = 0
  let fourWeeks = 0
  for (const run of runs) {
    const i = dayIndex(run.day)
    if (i === null || i > at) continue
    if (i >= at - LONG_RUN_WINDOW_DAYS) {
      runs30 += 1
      if (run.km > longest) longest = run.km
    }
    if (i < thisWeek && i >= thisWeek - 28) fourWeeks += run.km
  }
  if (runs30 === 0) return { longestKm: null, weeklyKm: null, runs30: 0 }
  return { longestKm: longest, weeklyKm: round1(fourWeeks / 4), runs30 }
}

export interface LeadTime {
  /** Weekly long runs needed, each at most 110% of the one before. */
  longRuns: number
  /** Cutback weeks among them: one after every third long run, none after the last. [H] */
  cutbacks: number
  taperWeeks: number
  weeks: number
}

/**
 * The long run after `longKm`, rounded down to 0.1 km. Under 2 km a 5% step rounds down to
 * nothing, so it is then the 0.1 km that the 110% rule still allows.
 */
const nextLong = (longKm: number, step: number): number =>
  Math.max(floor1(step * longKm), Math.min(floor1(longKm + 0.1), floor1(LONG_RUN_STEP * longKm)))

/** The long runs from `current` up to `target`, each one step longer than the last. */
function longRunSteps(currentKm: number, targetKm: number, step: number): number[] {
  const steps: number[] = []
  let long = currentKm
  while (long < targetKm) {
    const next = Math.min(targetKm, nextLong(long, step))
    if (next <= long) break
    steps.push(next)
    long = next
  }
  return steps
}

/**
 * Weeks a target long run needs from the current one: ceil(ln(target / current) / ln 1.1) long
 * runs, a cutback after every third, and the taper. 16 km to 32 km is 13 weeks with a
 * three-week taper. [H derived from O; 03 verify] Counted on runs rounded down to 0.1 km, which
 * can add one step to the formula.
 */
export function leadTime(
  currentKm: number,
  targetKm: number,
  taperWeeks: number,
  step: number = LONG_RUN_STEP,
): LeadTime {
  if (!(currentKm > 0)) throw new RangeError(`current long run must be positive: ${currentKm}`)
  const longRuns = longRunSteps(currentKm, targetKm, step).length
  const cutbacks = longRuns > 0 ? Math.floor((longRuns - 1) / (CUTBACK_EVERY - 1)) : 0
  return { longRuns, cutbacks, taperWeeks, weeks: longRuns + cutbacks + taperWeeks }
}

export type RunPhase = 'base' | 'build' | 'peak' | 'taper'

/**
 * Why a plan version was made. `finish-only` is the too-close choice that keeps the date.
 * `skipped` is the same weeks again, written when the owner carries on past missed training,
 * so the miss is on record and stops being asked about.
 */
export const PLAN_REASONS = [
  'created',
  'date-changed',
  'rebuilt',
  'extended',
  'restarted',
  'finish-only',
  'skipped',
] as const
export const PLAN_FLAGS = ['runs-capped', 'under-two-runs', 'marathon-volume-low'] as const

/**
 * The first run of a plan that breaks the 110% rule, or null. The longest run before the plan
 * counts for the first four weeks (about 30 days); after that only the plan's own weeks do.
 */
export function longRunRuleBreak(
  weeks: readonly { longKm: number; runs: readonly { km: number }[] }[],
  historyLongestKm: number,
): { week: number; km: number; capKm: number } | null {
  for (let k = 0; k < weeks.length; k++) {
    const prior = [
      ...(k <= 3 ? [historyLongestKm] : []),
      ...weeks.slice(Math.max(0, k - 4), k).map((week) => week.longKm),
    ]
    const capKm = LONG_RUN_STEP * Math.max(...prior)
    for (const run of weeks[k]?.runs ?? [])
      if (run.km > capKm + 1e-6) return { week: k, km: run.km, capKm }
    if ((weeks[k]?.longKm ?? 0) > capKm + 1e-6) return { week: k, km: weeks[k]?.longKm ?? 0, capKm }
  }
  return null
}

export interface PlannedRun {
  kind: 'long' | 'easy' | 'quality'
  km: number
}

export interface PlanWeek {
  index: number
  /** First day of the week. */
  start: string
  phase: RunPhase
  cutback: boolean
  /** The week's running distance, the race not included. */
  km: number
  longKm: number
  runs: PlannedRun[]
  /** Quality sessions this week: 0 or 1. [H 02#9-11] */
  quality: 0 | 1
  /** At least this share of the week's running time stays easy. */
  easyShare: number
  /** Strength sessions a week in this phase; never zero. [E 03#14-18] */
  strength: Range
  race?: RunDay
}

/**
 * `runs-capped`: the 110% rule would not let the asked number of runs carry the weekly distance.
 * `under-two-runs`: a week has one run; two or more keep fitness. [E 02#15]
 * `marathon-volume-low`: a marathon build averaging under 30 km a week. [O 03#7]
 */
export type PlanFlag = (typeof PLAN_FLAGS)[number]

export interface PlanInput {
  today: string
  weekStart: WeekStart
  goal: { kind: 'base'; ceilingKm: number } | { kind: string; eventDate: string }
  /** From `runState`, or the owner's own answer when there is no recent run. */
  longestKm: number | null
  weeklyKm: number | null
  runsPerWeek: number
  /** An injury in the last 12 months or a restart: slower growth. [O 02#8] */
  conservative: boolean
  /** Whether to plan the one quality session a week; an event plans it by default. */
  quality?: boolean
}

export type PlanResult =
  | { status: 'planned'; weeks: PlanWeek[]; flags: PlanFlag[]; lead: LeadTime | null }
  /** No run in the last 30 days and no answer from the owner: nothing to grow from. */
  | { status: 'needs-start' }
  | { status: 'past' }
  /** More than `MAX_PLAN_WEEKS` away: `planFrom` is the first week an event plan can start. */
  | { status: 'too-far'; planFrom: string }
  /** The registry gives this kind no lead-time rule or run distance (triathlon, ultra). */
  | { status: 'unsupported'; reason: 'no-rule' }
  | {
      status: 'too-close'
      weeksNeeded: number
      weeksAvailable: number
      /** The same progression cut short, tapered: arrive able to finish, not at the peak. */
      finishOnly: PlanWeek[]
      finishOnlyLongKm: number
      /** Shorter run events that fit the date, longest first. */
      shorter: string[]
      /** The first week a race could fall in for the full plan to fit. */
      earliestRaceWeek: string
    }

interface Shape {
  start: string
  runsPerWeek: number
  quality: boolean
  /** The owner's own long-run share of the week, at most 1. */
  ratio: number
  historyLongestKm: number
  strength: Readonly<Record<RunPhase, Range>>
}

/** Splits a week into one long run and equal others, no run over the 110% cap. */
function buildWeek(
  shape: Shape,
  done: readonly PlanWeek[],
  spec: { phase: RunPhase; cutback: boolean; km: number; longKm: number | null },
  flags: Set<PlanFlag>,
): PlanWeek {
  const k = done.length
  const prior = [
    ...(k <= 3 ? [shape.historyLongestKm] : []),
    ...done.slice(Math.max(0, k - 4)).map((week) => week.longKm),
  ]
  const limit = LONG_RUN_STEP * Math.max(...prior)
  const cap = floor1(limit)
  let long = Math.min(cap, floor1(spec.longKm ?? spec.km * shape.ratio))
  // Fewer runs when the week is too short to give each of them `MIN_RUN_KM`.
  let count = Math.max(1, shape.runsPerWeek)
  while (count > 1 && (spec.km - long) / (count - 1) < MIN_RUN_KM) count -= 1
  // One run is the whole week.
  if (count === 1 && spec.longKm === null) long = Math.min(cap, floor1(spec.km))
  let others: number[] = []
  if (count > 1) {
    const each = (spec.km - long) / (count - 1)
    if (each > long) {
      // The week does not fit behind one long run: equal runs, each under the cap.
      const equal = Math.min(cap, spec.km / count)
      if (spec.km / count > limit + 1e-9) flags.add('runs-capped')
      long = floor1(equal)
      others = Array.from({ length: count - 1 }, () => long)
    } else {
      const rest = round1(spec.km - long)
      const even = floor1(rest / (count - 1))
      others = Array.from({ length: count - 1 }, () => even)
      // The last run takes the rounding, but is never longer than the long run.
      others[others.length - 1] = Math.min(long, round1(rest - even * (count - 2)))
    }
  }
  if (others.length === 0 && shape.runsPerWeek > 1) flags.add('under-two-runs')
  if (shape.runsPerWeek < 2) flags.add('under-two-runs')
  const quality = shape.quality && others.length >= 2
  const runs: PlannedRun[] = [
    { kind: 'long', km: long },
    ...others.map((km, i): PlannedRun => ({ kind: quality && i === 0 ? 'quality' : 'easy', km })),
  ]
  return {
    index: k,
    start: addDays(shape.start, 7 * k),
    phase: spec.phase,
    cutback: spec.cutback,
    km: round1(runs.reduce((sum, run) => sum + run.km, 0)),
    longKm: long,
    runs,
    quality: quality ? 1 : 0,
    easyShare: EASY_SHARE,
    strength: shape.strength[spec.phase],
  }
}

function planBase(input: PlanInput, shape: Shape, ceilingKm: number, weeklyKm: number): PlanResult {
  const growth = input.conservative ? CONSERVATIVE_GROWTH : WEEKLY_GROWTH
  const flags = new Set<PlanFlag>()
  const weeks: PlanWeek[] = []
  let level = weeklyKm
  for (let k = 0; k < BASE_WEEKS; k++) {
    const cutback = (k + 1) % CUTBACK_EVERY === 0
    if (!cutback) level = Math.min(ceilingKm, level * (1 + growth))
    const week = buildWeek(
      shape,
      weeks,
      { phase: 'base', cutback, km: cutback ? level * CUTBACK_FACTOR : level, longKm: null },
      flags,
    )
    // A week the 110% rule held back is the level the next one grows from. Rounding each run down
    // to 0.1 km is not that: taken for it, 5% of a short week would never add up to a step.
    if (!cutback && week.km < level - 0.1 * week.runs.length) level = week.km
    weeks.push(week)
  }
  return { status: 'planned', weeks, flags: [...flags], lead: null }
}

/**
 * Taper weeks, the race week included, so that the days from the first taper week to the race
 * land nearest the range for the distance. A race early in its week has few days of that week
 * before it, so it takes one more week than a weekend race. [lengths H]
 */
function taperWeeksFor(kind: EventKind, eventDate: string, raceWeek: string): number {
  if (kind.taperDays === null) return 0
  const own = index(eventDate) - index(raceWeek)
  let best = 1
  let nearest = Number.POSITIVE_INFINITY
  for (let weeks = 1; weeks <= 6; weeks++) {
    const days = own + 7 * (weeks - 1)
    const off = Math.max(kind.taperDays.min - days, days - kind.taperDays.max, 0)
    if (off < nearest) {
      nearest = off
      best = weeks
    }
  }
  return best
}
const targetLongOf = (kind: EventKind): number | null => {
  const km = kind.minPeakLongKm ?? kind.distanceKm
  return km === null || kind.leadTime === null ? null : floor1(km)
}
const taperFactor = (i: number, count: number): number =>
  count <= 1
    ? (TAPER_FIRST + TAPER_LAST) / 2
    : TAPER_FIRST - ((TAPER_FIRST - TAPER_LAST) * i) / (count - 1)

/** Lays out `buildWeeks` of long-run steps with cutbacks, then peak holds and the taper. */
function layOut(
  shape: Shape,
  start: { longestKm: number; weeklyKm: number },
  plan: {
    baseWeeks: number
    buildWeeks: number
    peakWeeks: number
    taperWeeks: number
    step: number
  },
  targetKm: number,
  flags: Set<PlanFlag>,
): PlanWeek[] {
  const weeks: PlanWeek[] = []
  const perKm = start.weeklyKm / start.longestKm
  const push = (phase: RunPhase, cutback: boolean, longKm: number, factor = 1) =>
    weeks.push(
      buildWeek(
        shape,
        weeks,
        { phase, cutback, km: longKm * perKm * factor, longKm: longKm * factor },
        flags,
      ),
    )
  for (let i = 0; i < plan.baseWeeks; i++) push('base', false, start.longestKm)
  let long = start.longestKm
  for (let p = 1; p <= plan.buildWeeks; p++) {
    const rest = p % CUTBACK_EVERY === 0
    // A cutback never ends the build: the last week before the peak or taper holds instead.
    if (rest && p < plan.buildWeeks) push('build', true, long, CUTBACK_FACTOR)
    else if (rest) push('build', false, long)
    else {
      long = Math.min(targetKm, nextLong(long, plan.step))
      push('build', false, long)
    }
  }
  for (let i = 0; i < plan.peakWeeks; i++) push('peak', false, long)
  for (let i = 0; i < plan.taperWeeks; i++)
    push('taper', false, long, taperFactor(i, plan.taperWeeks))
  return weeks
}

function planEvent(
  input: PlanInput,
  shape: Shape,
  kind: EventKind,
  eventDate: string,
  start: { longestKm: number; weeklyKm: number },
): PlanResult {
  const targetKm = targetLongOf(kind)
  if (targetKm === null || kind.distanceKm === null)
    return { status: 'unsupported', reason: 'no-rule' }
  if (index(eventDate) < index(input.today)) return { status: 'past' }
  const raceWeek = weekStartDay(eventDate, input.weekStart)
  const available = (index(raceWeek) - index(shape.start)) / 7 + 1
  if (available > MAX_PLAN_WEEKS)
    return { status: 'too-far', planFrom: addDays(raceWeek, -7 * (MAX_PLAN_WEEKS - 1)) }
  // After an injury or a restart the long run steps up half as fast. [O 02#8; the size is H]
  const step = input.conservative ? CONSERVATIVE_LONG_RUN_STEP : LONG_RUN_STEP
  const taperWeeks = taperWeeksFor(kind, eventDate, raceWeek)
  const lead = leadTime(start.longestKm, targetKm, taperWeeks, step)
  const flags = new Set<PlanFlag>()
  const race = { day: eventDate, km: kind.distanceKm }
  const withRace = (weeks: PlanWeek[]): PlanWeek[] =>
    weeks.map((week, i) => (i === weeks.length - 1 ? { ...week, race } : week))

  if (available < lead.weeks) {
    const taper = Math.min(taperWeeks, available)
    const finishOnly = withRace(
      layOut(
        shape,
        start,
        { baseWeeks: 0, buildWeeks: available - taper, peakWeeks: 0, taperWeeks: taper, step },
        targetKm,
        new Set(),
      ),
    )
    return {
      status: 'too-close',
      weeksNeeded: lead.weeks,
      weeksAvailable: available,
      finishOnly,
      finishOnlyLongKm: Math.max(
        start.longestKm,
        ...finishOnly.filter((week) => week.phase !== 'taper').map((week) => week.longKm),
      ),
      shorter: EVENT_KINDS.filter((other) => {
        const km = targetLongOf(other)
        return (
          km !== null &&
          other.distanceKm !== null &&
          other.distanceKm < (kind.distanceKm ?? 0) &&
          leadTime(start.longestKm, km, taperWeeksFor(other, eventDate, raceWeek), step).weeks <=
            available
        )
      })
        .sort((a, b) => (b.distanceKm ?? 0) - (a.distanceKm ?? 0))
        .map((other) => other.id),
      earliestRaceWeek: addDays(shape.start, 7 * (lead.weeks - 1)),
    }
  }

  const spare = available - lead.weeks
  const peakWeeks = Math.min(spare, PEAK_HOLD_MAX)
  const weeks = withRace(
    layOut(
      shape,
      start,
      {
        baseWeeks: spare - peakWeeks,
        buildWeeks: lead.longRuns + lead.cutbacks,
        peakWeeks,
        taperWeeks,
        step,
      },
      targetKm,
      flags,
    ),
  )
  const build = weeks.filter((week) => week.phase === 'build')
  if (
    kind.id === 'marathon' &&
    build.length > 0 &&
    build.reduce((sum, week) => sum + week.km, 0) / build.length < MARATHON_BUILD_KM
  )
    flags.add('marathon-volume-low')
  return { status: 'planned', weeks, flags: [...flags], lead }
}

/** Whether the planner has a rule for this goal kind: the base, or a run event with a distance. */
export function canPlanRuns(kindId: string): boolean {
  if (kindId === 'base') return true
  const kind = EVENT_KINDS.find((k) => k.id === kindId)
  return kind !== undefined && targetLongOf(kind) !== null
}

/** The plan for a base goal or a run event, from where the owner is now. */
export function planRuns(input: PlanInput): PlanResult {
  if (!Number.isInteger(input.runsPerWeek) || input.runsPerWeek < 1 || input.runsPerWeek > 7)
    throw new RangeError(`runs per week must be 1 to 7, got ${input.runsPerWeek}`)
  const kind = 'eventDate' in input.goal ? EVENT_KINDS.find((k) => k.id === input.goal.kind) : null
  if (kind === undefined) return { status: 'unsupported', reason: 'no-rule' }
  if (kind && targetLongOf(kind) === null) return { status: 'unsupported', reason: 'no-rule' }
  if ('eventDate' in input.goal && index(input.goal.eventDate) < index(input.today))
    return { status: 'past' }
  if (input.longestKm === null || input.weeklyKm === null) return { status: 'needs-start' }
  if (!(input.longestKm >= MIN_START_KM) || !(input.weeklyKm >= MIN_START_KM))
    throw new RangeError(`longest and weekly distance must be at least ${MIN_START_KM} km`)
  // A week is never shorter than its long run.
  const weeklyKm = Math.max(input.weeklyKm, input.longestKm)
  const shape: Shape = {
    start: weekStartDay(input.today, input.weekStart),
    runsPerWeek: input.runsPerWeek,
    quality: input.quality ?? kind !== null,
    ratio: Math.min(1, input.longestKm / input.weeklyKm),
    historyLongestKm: input.longestKm,
    strength: kind?.strength ?? STRENGTH_BY_PHASE,
  }
  if (kind && 'eventDate' in input.goal)
    return planEvent(input, shape, kind, input.goal.eventDate, {
      longestKm: input.longestKm,
      weeklyKm,
    })
  if ('ceilingKm' in input.goal) return planBase(input, shape, input.goal.ceilingKm, input.weeklyKm)
  return { status: 'unsupported', reason: 'no-rule' }
}

/**
 * How this week's distance compares with the weeks before it (oldest first). Measured against
 * the higher of the last two weeks, so coming back from a cutback is not growth: up to 20% is
 * allowed, and more than 30% over two weeks draws a warning. [O 02#6-7; the 10% default has no
 * supporting evidence, E null]
 */
export function growthFlag(before: readonly number[], current: number): 'ok' | 'fast' | 'warn' {
  const back = (n: number) => before[before.length - n] ?? 0
  const twoWeeks = Math.max(back(2), back(3))
  if (twoWeeks > 0 && current / twoWeeks - 1 > GROWTH_WARN_TWO_WEEKS) return 'warn'
  const recent = Math.max(back(1), back(2))
  return recent > 0 && current / recent - 1 > GROWTH_ALLOWED ? 'fast' : 'ok'
}

export type MissedOption = 'skip' | 'rebuild' | 'extend' | 'restart'

export interface Missed {
  /** Planned runs not run in the last two finished plan weeks. */
  missedRuns: number
  emptyWeek: boolean
  /** Offered after more than 3 missed runs or a week with none. [F 12#2] Empty otherwise. */
  offer: MissedOption[]
}

/** What was missed in the last two finished weeks of the plan, and whether to offer a choice. */
export function missedTraining(
  weeks: readonly PlanWeek[],
  runs: readonly RunDay[],
  today: string,
): Missed {
  const at = index(today)
  const finished = weeks.filter((week) => index(week.start) + 7 <= at).slice(-2)
  let missedRuns = 0
  let emptyWeek = false
  for (const week of finished) {
    const first = index(week.start)
    const actual = runs.filter((run) => {
      const i = dayIndex(run.day)
      return i !== null && i >= first && i < first + 7
    }).length
    missedRuns += Math.max(0, week.runs.length - actual)
    if (week.runs.length > 0 && actual === 0) emptyWeek = true
  }
  return {
    missedRuns,
    emptyWeek,
    offer: missedRuns > 3 || emptyWeek ? ['skip', 'rebuild', 'extend', 'restart'] : [],
  }
}
