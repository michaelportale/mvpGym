// The goal-kind registry (step 4): what each kind of goal declares, as data. Adding a kind is a
// data change here and nowhere else. Every number carries the evidence tag of the plan it came
// from: E peer-reviewed and verified, O observational only, H heuristic or product choice, F a
// product fact. A value the evidence does not give is null and shown as unknown, never guessed.

export const EVIDENCE_TAGS = ['E', 'O', 'H', 'F'] as const
export type EvidenceTag = (typeof EVIDENCE_TAGS)[number]

export interface Citation {
  tag: EvidenceTag
  /** The research finding, e.g. "05#1-2" (file 05, findings 1 to 2). */
  ref: string
  text: string
}

export interface Range {
  min: number
  max: number
}

export const TRAINING_PHASES = ['base', 'build', 'peak', 'taper'] as const
export type TrainingPhase = (typeof TRAINING_PHASES)[number]

/** Strength sessions a week in each phase. */
export type StrengthByPhase = Readonly<Record<TrainingPhase, Range>>

/**
 * 2-3 heavy (>= 80% 1RM) or combined sessions a week in base and build; one a week at the kept
 * load in peak and taper; never zero [E 03#14-18].
 */
export const STRENGTH_BY_PHASE: StrengthByPhase = {
  base: { min: 2, max: 3 },
  build: { min: 2, max: 3 },
  peak: { min: 1, max: 1 },
  taper: { min: 1, max: 1 },
}

export interface BodyKind {
  id: 'lose' | 'maintain' | 'recomp' | 'gain'
  family: 'body'
  name: string
  /** Change in body weight, % per week of the smoothed trend; negative loses. */
  rate: Range & { default: number }
  /** Daily protein, g per kg of body weight. */
  proteinGPerKg: number
  citations: readonly Citation[]
}

export interface BaseKind {
  id: 'base'
  family: 'base'
  name: string
  /** Weekly running ceiling in miles: the owner's preference, not a safety limit (D42). */
  ceilingMiles: { default: number; max: number }
  /** Share of running time that is easy. */
  easyShare: Range & { default: number }
  citations: readonly Citation[]
}

export interface EventKind {
  id:
    | '5k'
    | '10k'
    | 'half'
    | 'marathon'
    | 'ultra'
    | 'tri-sprint'
    | 'tri-olympic'
    | 'tri-703'
    | 'ironman'
    | 'cycling-event'
    | 'swim-event'
  family: 'event'
  name: string
  sport: 'run' | 'triathlon' | 'ride' | 'swim'
  /** The race's running distance in km; null when it varies (ultra) or is not one run. */
  distanceKm: number | null
  /** Taper length in days; null when the evidence names none. */
  taperDays: Range | null
  /** The longest single session the build should reach, in km; null when unknown. */
  minPeakLongKm: number | null
  strength: StrengthByPhase
  /** How lead time is derived; null when there is no rule yet. */
  leadTime: 'long-run-110' | null
  /** A base the kind needs before it is planned at all. */
  requires: 'marathon-base' | null
  citations: readonly Citation[]
}

export type GoalKind = BodyKind | BaseKind | EventKind
export type GoalKindId = GoalKind['id']

const RATE: Citation = {
  tag: 'E',
  ref: '05',
  text: 'A goal is a rate in % of body weight per week from the smoothed trend, not a calorie number.',
}
const PROTEIN: Citation = {
  tag: 'E',
  ref: '05#8-11',
  text: 'Protein 1.6 g/kg to maintain or gain; at least 1.9 g/kg in a deficit (exploratory, small effect).',
}

export const BODY_KINDS: readonly BodyKind[] = [
  {
    id: 'lose',
    family: 'body',
    name: 'Lose fat',
    rate: { min: -1, max: -0.25, default: -0.5 },
    proteinGPerKg: 1.9,
    citations: [
      RATE,
      { tag: 'E', ref: '05#1-2', text: 'Lose 0.5% a week by default, within 0.25 to 1.0%.' },
      {
        tag: 'E',
        ref: '05#3',
        text: 'In one model, training stops adding muscle at a deficit near 500 kcal a day. That is not a safety limit.',
      },
      PROTEIN,
    ],
  },
  {
    id: 'maintain',
    family: 'body',
    name: 'Maintain',
    rate: { min: -0.25, max: 0.25, default: 0 },
    proteinGPerKg: 1.6,
    citations: [
      RATE,
      { tag: 'H', ref: '05', text: 'The band around zero is the recomp band, borrowed.' },
      PROTEIN,
    ],
  },
  {
    id: 'recomp',
    family: 'body',
    name: 'Recomp',
    rate: { min: -0.25, max: 0.25, default: 0 },
    proteinGPerKg: 1.6,
    citations: [
      RATE,
      {
        tag: 'E',
        ref: '05',
        text: 'Recomposition at 0 +/- 0.25% a week works even in trained lifters; its size is unknown (low).',
      },
      PROTEIN,
    ],
  },
  {
    id: 'gain',
    family: 'body',
    name: 'Gain muscle',
    rate: { min: 0.25, max: 0.5, default: 0.25 },
    proteinGPerKg: 1.6,
    citations: [
      RATE,
      { tag: 'E', ref: '05', text: 'Gain 0.25 to 0.5% a week on a 5 to 20% surplus.' },
      { tag: 'H', ref: '05', text: 'The default is the slow end of that range.' },
      PROTEIN,
    ],
  },
]

export const BASE_KIND: BaseKind = {
  id: 'base',
  family: 'base',
  name: 'Conditioning base',
  ceilingMiles: { default: 25, max: 35 },
  easyShare: { min: 0.75, max: 0.9, default: 0.8 },
  citations: [
    {
      tag: 'H',
      ref: '02#1',
      text: 'The weekly ceiling is a preference (25 miles by default, up to 35), not a safety limit.',
    },
    { tag: 'E', ref: '02#15', text: 'Two or more sessions a week keep fitness.' },
    {
      tag: 'H',
      ref: '02#9-11',
      text: 'About 80% of running time easy (75 to 90%), with 0 to 1 quality session a week.',
    },
  ],
}

const TAPER_CUT: Citation = {
  tag: 'E',
  ref: '03#4-5',
  text: 'A taper cuts volume by 41 to 60% and keeps intensity and frequency.',
}
const STRENGTH: Citation = {
  tag: 'E',
  ref: '03#14-18',
  text: 'Two to three heavy strength sessions a week in base and build, one in peak and taper, never zero.',
}
const LONG_RUN: Citation = {
  tag: 'O',
  ref: '02#5, 03#9',
  text: 'No single run over 110% of the longest run in the prior 30 days; lead time follows from it.',
}
const taperLength = (text: string): Citation => ({ tag: 'H', ref: '03', text })
const NO_TAPER: Citation = { tag: 'H', ref: '03', text: 'No taper length is given for this event.' }
const TRI_SPLIT: Citation = {
  tag: 'H',
  ref: '03 verify',
  text: 'How a triathlon splits its training across sports is low confidence; no long-session rule yet.',
}

function run(
  id: EventKind['id'],
  name: string,
  distanceKm: number | null,
  taperDays: Range | null,
  extra: Partial<Pick<EventKind, 'minPeakLongKm' | 'requires'>> & { citations: Citation[] },
): EventKind {
  return {
    id,
    family: 'event',
    name,
    sport: 'run',
    distanceKm,
    taperDays,
    minPeakLongKm: extra.minPeakLongKm ?? null,
    strength: STRENGTH_BY_PHASE,
    leadTime: 'long-run-110',
    requires: extra.requires ?? null,
    citations: [...extra.citations, TAPER_CUT, LONG_RUN, STRENGTH],
  }
}

function triathlon(
  id: EventKind['id'],
  name: string,
  taperDays: Range | null,
  citation: Citation,
): EventKind {
  return {
    id,
    family: 'event',
    name,
    sport: 'triathlon',
    distanceKm: null,
    taperDays,
    minPeakLongKm: null,
    strength: STRENGTH_BY_PHASE,
    leadTime: null,
    requires: null,
    citations: [citation, TAPER_CUT, TRI_SPLIT, STRENGTH],
  }
}

/**
 * A cycling or swim event (step 10c). Part A names the kind ("later cycling/swim") and gives no
 * number for it, so every rule is null: no taper length, no long session, no lead time, and the
 * planner builds nothing. The strength dose is the running one, kept as a product choice [H]: the
 * evidence for it [E 03#14-18] is not claimed for these sports.
 */
function otherSport(id: EventKind['id'], name: string, sport: 'ride' | 'swim'): EventKind {
  const what = name.toLowerCase()
  return {
    id,
    family: 'event',
    name,
    sport,
    distanceKm: null,
    taperDays: null,
    minPeakLongKm: null,
    strength: STRENGTH_BY_PHASE,
    leadTime: null,
    requires: null,
    citations: [
      {
        tag: 'F',
        ref: 'none',
        text: `No research behind this app covers a ${what}: its taper, longest session and build are unknown, so no plan is made for it.`,
      },
      {
        tag: 'H',
        ref: '03#14-18',
        text: 'The strength sessions are the ones this app uses for running events, kept here as a product choice.',
      },
    ],
  }
}

const SHORT = { min: 7, max: 10 }
const MIDDLE = { min: 10, max: 14 }
const LONG = { min: 14, max: 21 }

export const EVENT_KINDS: readonly EventKind[] = [
  run('5k', '5K', 5, SHORT, { citations: [taperLength('Taper 7 to 10 days for a 5K or 10K.')] }),
  run('10k', '10K', 10, SHORT, { citations: [taperLength('Taper 7 to 10 days for a 5K or 10K.')] }),
  run('half', 'Half marathon', 21.0975, MIDDLE, {
    citations: [taperLength('Taper 10 to 14 days for a half marathon.')],
  }),
  run('marathon', 'Marathon', 42.195, LONG, {
    minPeakLongKm: 32,
    citations: [
      taperLength('Taper 14 to 21 days for a marathon.'),
      { tag: 'O', ref: '03#6', text: 'A strict three-week marathon taper is observational.' },
      { tag: 'O', ref: '03#8', text: 'Several runs of 32 km or more when lead time allows.' },
      { tag: 'O', ref: '03#7', text: 'A build averaging at least 30 km a week.' },
    ],
  }),
  run('ultra', 'Ultra', null, null, {
    requires: 'marathon-base',
    citations: [
      NO_TAPER,
      { tag: 'O', ref: '03', text: 'An ultra needs an existing marathon-level base.' },
    ],
  }),
  triathlon('tri-sprint', 'Sprint triathlon', null, NO_TAPER),
  triathlon(
    'tri-olympic',
    'Olympic triathlon',
    MIDDLE,
    taperLength('Taper 10 to 14 days for an Olympic triathlon.'),
  ),
  triathlon('tri-703', 'Half Ironman (70.3)', LONG, taperLength('Taper 14 to 21 days for a 70.3.')),
  triathlon('ironman', 'Ironman', LONG, taperLength('Taper 14 to 21 days for an Ironman.')),
  otherSport('cycling-event', 'Cycling event', 'ride'),
  otherSport('swim-event', 'Swim event', 'swim'),
]

export const GOAL_KINDS: readonly GoalKind[] = [...BODY_KINDS, BASE_KIND, ...EVENT_KINDS]

/** Every kind's id, in registry order, as a literal list a wire schema can use. */
export const GOAL_KIND_IDS = [
  'lose',
  'maintain',
  'recomp',
  'gain',
  'base',
  '5k',
  '10k',
  'half',
  'marathon',
  'ultra',
  'tri-sprint',
  'tri-olympic',
  'tri-703',
  'ironman',
  'cycling-event',
  'swim-event',
] as const satisfies readonly GoalKindId[]

export function goalKind(id: string): GoalKind | undefined {
  return GOAL_KINDS.find((kind) => kind.id === id)
}
