// The coach's rules (step 8a): a deterministic, read-only pass that turns the owner's state
// into suggestions. Nothing here writes, predicts or learns. Every suggestion says which
// numbers fired it and cites its evidence with the tag it carries in the plan (E verified,
// O observational, H heuristic, F product fact). Where the evidence gives no rule the coach
// says what it saw and offers no number.
import type { Citation } from './goal-kinds.ts'
import type { HrvBand } from './readiness.ts'
import { SHORT_NIGHT_HOURS } from './readiness.ts'
import { GROWTH_WARN_TWO_WEEKS, growthFlag, LONG_RUN_STEP, type RunPhase } from './run-plan.ts'
import { ruleValue, whyThis } from './science.ts'

export const COACH_TRIGGERS = [
  'readiness-swap',
  'load-spike',
  'missed-session',
  'goal-conflict',
  'stalled-lift',
] as const
export type CoachTrigger = (typeof COACH_TRIGGERS)[number]

/** Mileage counts as rising when the last two weeks average this much over the two before. [H] */
export const RISING_MILEAGE = 0.1

export interface CoachState {
  /** The running plan's missed-training read; null without a plan. */
  missedRuns: { missedRuns: number; emptyWeek: boolean } | null
  /**
   * Days lifted in the last finished week, for someone who lifted before it and has lifting
   * planned now; null otherwise. What was planned that week is not known: the plan keeps no
   * history, so the rule reads only what was done.
   */
  liftDaysLastWeek: number | null
  /** The 7-day HRV mean against the owner's own band; 'unknown' without the data or the opt-in. */
  hrv: HrvBand['status']
  /** The run planned for today. */
  runToday: 'quality' | 'long' | 'easy' | null
  liftToday: boolean
  /** Last night's sleep; null when unknown. */
  sleepHours: number | null
  body: { kind: 'lose' | 'maintain' | 'recomp' | 'gain'; ratePctPerWeek: number } | null
  /** The running plan's phase this week; null without a plan. */
  runPhase: RunPhase | null
  /** Running distance of the last finished weeks, oldest first. */
  runKm: readonly number[]
  runKmThisWeek: number
  /** The latest logged run over 110% of the longest run of the 30 days before it. */
  overCapRun: { day: string; km: number; capKm: number } | null
  liftsPlanned: boolean
  /** Lifts below their rep minimum, with how many sessions in a row. */
  stalled: readonly { exerciseId: string; name: string; consecutiveMisses: number }[]
}

export interface Suggestion {
  /** Stable for the same cause, so a shown suggestion can be told from a new one. */
  id: string
  trigger: CoachTrigger
  title: string
  /** What was seen, with its numbers, and what to do about it. */
  reason: string
  citations: Citation[]
}

/** How a distance is worded: kilometres unless the caller shows miles. */
export interface CoachWords {
  distance(km: number): string
}
const KM: CoachWords = { distance: (value) => `${value.toFixed(1)} km` }

const cite = (tag: Citation['tag'], ref: string, text: string): Citation => ({ tag, ref, text })
const mean = (values: readonly number[]) =>
  values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length

function readiness(state: CoachState): Suggestion[] {
  const out: Suggestion[] = []
  // Run intensity only: lifting is never gated by HRV or a recovery score. [E 04#9-10]
  if (state.runToday === 'quality' && (state.hrv === 'below' || state.hrv === 'above'))
    out.push({
      id: 'readiness-swap:hrv',
      trigger: 'readiness-swap',
      title: 'Swap today’s quality run for an easy run',
      reason: `Your 7-day heart-rate variability is ${state.hrv} your own usual band. Run easy today and do not skip; the quality session keeps for a day inside the band. This times hard days better. It does not make you fitter faster.`,
      citations: [
        cite(
          'E',
          '04#4-6',
          'A 7-day mean of nightly HRV outside the personal band (mean ± 0.5 SD): swap the quality run to easy, do not skip.',
        ),
      ],
    })
  if (
    state.sleepHours !== null &&
    state.sleepHours <= SHORT_NIGHT_HOURS &&
    (state.liftToday || state.runToday === 'quality' || state.runToday === 'long')
  ) {
    const key = state.runToday === 'quality' || state.runToday === 'long'
    out.push({
      id: 'readiness-swap:sleep',
      trigger: 'readiness-swap',
      title: 'Short night: train, but no max attempts',
      reason: [
        `You slept ${state.sleepHours} hours.`,
        ...(state.liftToday
          ? ['Keep the session and your reps-in-reserve targets, and skip 1RM or record attempts.']
          : []),
        ...(key ? [`Do today’s ${state.runToday} run a day later if the week allows.`] : []),
      ].join(' '),
      citations: [
        cite(
          'E',
          '04#16',
          'After 6 hours of sleep or less strength is about 3% down: keep the session and targets, skip max attempts, move a key run a day if possible.',
        ),
      ],
    })
  }
  return out
}

function spikes(state: CoachState, words: CoachWords): Suggestion[] {
  const km = words.distance
  const out: Suggestion[] = []
  if (growthFlag(state.runKm, state.runKmThisWeek) === 'warn') {
    const before = Math.max(state.runKm.at(-2) ?? 0, state.runKm.at(-3) ?? 0)
    out.push({
      id: 'load-spike:week',
      trigger: 'load-spike',
      title: 'This week’s running is a big jump',
      reason: `You are at ${km(state.runKmThisWeek)} this week against ${km(before)} two to three weeks ago, more than ${Math.round(GROWTH_WARN_TWO_WEEKS * 100)}% up. Keep the rest of the week easy and hold next week at or under this.`,
      citations: [
        cite(
          'O',
          '02#6-7',
          'Weekly distance more than 30% over two weeks earlier goes with more injuries. Observational, not a trial.',
        ),
      ],
    })
  }
  if (state.overCapRun !== null)
    out.push({
      id: `load-spike:run:${state.overCapRun.day}`,
      trigger: 'load-spike',
      title: 'That run was a big jump',
      reason: `Your run of ${km(state.overCapRun.km)} was over ${Math.round(LONG_RUN_STEP * 100)}% of your longest run of the 30 days before it (the cap was ${km(state.overCapRun.capKm)}). Build the next long run from the cap, not from this run.`,
      citations: [
        cite(
          'O',
          '02#5',
          'A single run over 110% of the longest run of the prior 30 days goes with more injuries. Observational, not a trial.',
        ),
      ],
    })
  return out
}

function missed(state: CoachState): Suggestion[] {
  const out: Suggestion[] = []
  const runs = state.missedRuns
  if (runs !== null && (runs.missedRuns > 3 || runs.emptyWeek))
    out.push({
      id: 'missed-session:runs',
      trigger: 'missed-session',
      title: 'Missed running: choose how to go on',
      reason: `You missed ${runs.missedRuns} planned ${runs.missedRuns === 1 ? 'run' : 'runs'} in the last two weeks${runs.emptyWeek ? ', with a week of no running' : ''}. Open the running plan and choose: carry on, rebuild to the same date, move the race later, or start over. Nothing is changed for you.`,
      citations: [
        cite(
          'F',
          '12#2',
          'After more than 3 missed workouts or a missed week, offer skip, rebuild, extend or restart.',
        ),
      ],
    })
  if (state.liftDaysLastWeek === 0)
    out.push({
      id: 'missed-session:lifts',
      trigger: 'missed-session',
      title: 'No lifting last week',
      reason: `You did no lifting last week. Strength work should not drop to zero in any phase; one session at your usual loads this week keeps it from sliding. There is nothing to make up.`,
      citations: [
        cite(
          'E',
          '03#14-18',
          'Strength stays in every phase: 2 to 3 sessions a week in base and build, 1 a week at kept load in peak and taper, never zero.',
        ),
      ],
    })
  return out
}

function conflict(state: CoachState): Suggestion[] {
  const body = state.body
  if (body === null || !(body.ratePctPerWeek < 0)) return []
  const recent = mean(state.runKm.slice(-2))
  const earlier = mean(state.runKm.slice(-4, -2))
  const rising =
    state.runPhase === 'build' ||
    (state.runPhase === null &&
      state.runKm.length >= 4 &&
      earlier > 0 &&
      recent >= earlier * (1 + RISING_MILEAGE))
  if (!rising) return []
  return [
    {
      id: 'goal-conflict:deficit-mileage',
      trigger: 'goal-conflict',
      title: 'Your goals are pulling against each other',
      reason: [
        `You are set to lose ${Math.abs(body.ratePctPerWeek)}% of body weight a week while your running is rising${state.liftsPlanned ? ' and you are lifting' : ''}.`,
        ...(state.liftsPlanned
          ? ['No trial has tested all three together, so nobody knows how they combine.']
          : []),
        'Pick the main goal for this block and hold the others where they are. On heavy running days, shrink the deficit or eat at maintenance.',
      ].join(' '),
      citations: [
        cite(
          'E',
          '01#8, 05',
          'A deficit, rising mileage and muscle gain pull against each other, and no trial combines all three.',
        ),
        cite(
          'H',
          '05',
          'With a high endurance load, shrink the deficit or eat at maintenance on heavy days.',
        ),
      ],
    },
  ]
}

function stalls(state: CoachState): Suggestion[] {
  const needed = ruleValue('deload-after-misses', 'reviewAfterMisses')
  const why = whyThis('deload-after-misses')
  return state.stalled
    .filter((lift) => lift.consecutiveMisses >= needed)
    .map((lift) => ({
      id: `stalled-lift:${lift.exerciseId}`,
      trigger: 'stalled-lift' as const,
      title: `${lift.name} has stalled`,
      reason: `${lift.name} has come in under its rep minimum ${lift.consecutiveMisses} sessions in a row. That is a sign the plan for it needs a look: the load, the rep range or the recovery around it. Nothing is cut for you.`,
      // The research plan has no rule for a stalled lift; this is the app's own convention.
      citations: [cite('H', 'register: deload-after-misses', why.claim)],
    }))
}

/** Every suggestion the state fires: today first, then the week, then the block. */
export function coach(state: CoachState, words: CoachWords = KM): Suggestion[] {
  return [
    ...readiness(state),
    ...spikes(state, words),
    ...missed(state),
    ...conflict(state),
    ...stalls(state),
  ]
}
