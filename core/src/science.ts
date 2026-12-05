export const RULE_IDS = [
  'warmup-loads',
  'warmup-volume',
  'warmup-prompt',
  'warmup-accounting',
  'warmup-injury',
  'rep-ranges',
  'item-defaults',
  'double-progression',
  'triple-progression',
  'greyskull-progression',
  'effort-gate',
  'effort-proximity',
  'weekly-volume',
  'deload-after-misses',
  'e1rm-formula',
  'rest-defaults',
  'load-increments',
  'plausibility-thresholds',
  'drop-defaults',
  'coverage-counting',
  'coverage-aims',
  'session-duration',
] as const

export type RuleId = (typeof RULE_IDS)[number]

export const PLAIN_LABELS = ['Convention', 'Definition', 'Our inference', 'Evidence gap'] as const
export type PlainLabel = (typeof PLAIN_LABELS)[number]

export type EvidenceStrength =
  | 'convention'
  | 'definition'
  | 'inference'
  | 'evidence gap'
  | 'limited'
  | 'exploratory'

export type ReadingDepth = 'not applicable' | 'not recorded' | 'abstract' | 'full text'

export interface RegisterEntry {
  claim: string
  reason: string
  /** A cited source from APPROVED_SOURCES, or null. */
  source: string | null
  /** Plain label for an uncited entry; null only while a citation awaits entry by the owner. */
  label: PlainLabel | null
  strength: EvidenceStrength
  inference: string
  readingDepth: ReadingDepth
  population: string | null
  values: Record<string, number>
}

export type Register = Record<RuleId, RegisterEntry>

/** Sources the owner has read and approved. Empty until they are entered by hand. */
export const APPROVED_SOURCES: readonly string[] = []

const convention = {
  source: null,
  label: 'Convention',
  strength: 'convention',
  readingDepth: 'not applicable',
  population: null,
} as const

export const REGISTER: Register = {
  'warmup-loads': {
    claim: 'Warm-ups ramp at 40% and 80% of the first working load, 6 reps each.',
    reason: 'Lighter sets first let you rehearse the movement before the heavy work.',
    source: null,
    label: null,
    strength: 'limited',
    inference: 'The exact percentages are our choice within what the limited evidence allows.',
    readingDepth: 'not recorded',
    population: null,
    values: { firstPercent: 40, secondPercent: 80, reps: 6 },
  },
  'warmup-volume': {
    claim: 'The app suggests at most 2 warm-up sets; you can add more yourself.',
    reason: 'A short ramp prepares you without tiring you before the working sets.',
    source: null,
    label: null,
    strength: 'limited',
    inference: 'Two sets is our default; more is fine if you want them.',
    readingDepth: 'not recorded',
    population: null,
    values: { maxSuggested: 2 },
  },
  'warmup-prompt': {
    claim: 'Warm-ups are offered on the first loaded exercise for each muscle group.',
    reason: 'Later exercises for the same muscles are already warm from the earlier one.',
    source: null,
    label: 'Our inference',
    strength: 'inference',
    inference: 'Grouping muscles this way is our own simplification.',
    readingDepth: 'not applicable',
    population: null,
    values: {},
  },
  'warmup-accounting': {
    claim: 'Warm-up sets never count toward progression, records, estimated maxes or volume.',
    reason: 'Warm-ups are preparation, not the work being tracked.',
    source: null,
    label: 'Definition',
    strength: 'definition',
    inference: 'This is how the app defines working volume.',
    readingDepth: 'not applicable',
    population: null,
    values: {},
  },
  'warmup-injury': {
    claim: 'The app makes no claim that warming up prevents injury.',
    reason: 'We have not found evidence we trust either way.',
    source: null,
    label: 'Evidence gap',
    strength: 'evidence gap',
    inference: 'No injury claim is made.',
    readingDepth: 'not applicable',
    population: null,
    values: {},
  },
  'rep-ranges': {
    claim: "Rep targets come from your program's own range; a missing range is never filled in.",
    reason: 'Your program sets the range, so the app follows it.',
    source: null,
    label: 'Convention',
    strength: 'convention',
    inference: 'We do not invent a default range.',
    readingDepth: 'not applicable',
    population: null,
    values: {},
  },
  'item-defaults': {
    claim:
      'An exercise added to a routine starts at 3 sets of 8 to 12 reps with double progression; you can change any of it. A pyramid of only max sets turns back into 10 reps.',
    reason: 'A moderate starting point you can adjust to your program.',
    ...convention,
    inference: 'These are starting values for a new item, never a fill-in for a missing range.',
    values: { sets: 3, minReps: 8, maxReps: 12, pyramidFallbackReps: 10 },
  },
  'double-progression': {
    claim:
      'Double progression adds 1 rep per session until every set reaches the top of the range, then adds load after 1 qualifying session.',
    reason: 'Earning reps before load keeps each jump manageable.',
    ...convention,
    inference: 'Triggering on a single session is a common convention.',
    values: { repIncrease: 1, triggerSessions: 1 },
  },
  'triple-progression': {
    claim:
      'Triple progression adds 1 rep to every set per good session, then adds 1 set at a time up to a ceiling (by default 2 above your base sets, at most 10), then adds load and starts again. After 3 stalls in a row the load drops to 90% unless your rule sets its own deload.',
    reason: 'Adding reps, then sets, then load spreads progress into small steps.',
    ...convention,
    inference: 'The ceiling default and the stall count are our conventions.',
    values: {
      repIncrease: 1,
      setIncrease: 1,
      defaultExtraSets: 2,
      stallsBeforeDeload: 3,
      deloadPercent: 90,
    },
  },
  'greyskull-progression': {
    claim:
      'Greyskull progression makes the last set as many reps as possible. Reaching the target adds 1 step; reaching 2 times the target adds 2 steps. By default 1 miss resets the load to 90%.',
    reason: 'The last all-out set shows how much room there is to add weight.',
    ...convention,
    inference: 'The reset default is a convention you can change or turn off.',
    values: {
      singleSteps: 1,
      doubleSteps: 2,
      doubleAtMultiple: 2,
      resetAfterMisses: 1,
      resetPercent: 90,
    },
  },
  'effort-gate': {
    claim:
      'Load goes up only when the final working set had 2 or more reps in reserve; at 0 or 1 the load holds.',
    reason: 'A last set close to failure suggests the current load is still hard enough.',
    ...convention,
    inference: 'The cut-off is a convention, not a measured threshold.',
    values: { minFinalRir: 2 },
  },
  'effort-proximity': {
    claim:
      'A working set with 4 or more reps in reserve looks far from failure; the picker tops out at 5.',
    reason: 'Sets far from failure may give less training effect.',
    source: null,
    label: null,
    strength: 'exploratory',
    inference: 'The note informs you and never changes the load by itself.',
    readingDepth: 'not recorded',
    population: null,
    values: { farFromFailureRir: 4, maxChip: 5 },
  },
  'weekly-volume': {
    claim: 'The app shows weekly sets per muscle but sets no weekly volume target.',
    reason: 'We have no target we are confident recommending.',
    source: null,
    label: 'Evidence gap',
    strength: 'evidence gap',
    inference: 'Counts are shown without a goal.',
    readingDepth: 'not applicable',
    population: null,
    values: {},
  },
  'deload-after-misses': {
    claim:
      'A deload happens only when your rule sets one; otherwise 2 sessions in a row below the minimum suggest a review.',
    reason: 'Repeated misses at one load are a sign the plan needs a look.',
    ...convention,
    inference: 'The load is never cut automatically without a configured deload.',
    values: { reviewAfterMisses: 2 },
  },
  'e1rm-formula': {
    claim: 'Estimated 1-rep max uses the Epley formula, capped at 12 reps to failure.',
    reason: 'Estimates from very high-rep sets are unreliable.',
    ...convention,
    inference: 'Epley and the cap are conventions.',
    values: { maxReps: 12 },
  },
  'rest-defaults': {
    claim:
      'Rest defaults to 90 seconds, rest-pause bursts rest 15 seconds, and the adjust buttons move rest by 15 seconds.',
    reason: 'A middle-of-the-road rest suits most sets when your program sets none.',
    ...convention,
    inference: 'These defaults are conventions you can change.',
    values: { restSeconds: 90, burstRestSeconds: 15, adjustSeconds: 15 },
  },
  'load-increments': {
    claim:
      'Load steps default to 2.5 kg or 5 lb, and 5 kg or 10 lb for leg and back lifts. A barbell weighs 20 kg or 45 lb. Plates: 25, 20, 15, 10, 5, 2.5 and 1.25 kg; 45, 35, 25, 10, 5 and 2.5 lb.',
    reason: 'These match common gym equipment.',
    ...convention,
    inference: 'Larger lower-body and back lifts usually move in bigger jumps.',
    values: {
      kgStep: 2.5,
      lbStep: 5,
      kgLargeStep: 5,
      lbLargeStep: 10,
      kgBar: 20,
      lbBar: 45,
      kgPlate1: 25,
      kgPlate2: 20,
      kgPlate3: 15,
      kgPlate4: 10,
      kgPlate5: 5,
      kgPlate6: 2.5,
      kgPlate7: 1.25,
      lbPlate1: 45,
      lbPlate2: 35,
      lbPlate3: 25,
      lbPlate4: 10,
      lbPlate5: 5,
      lbPlate6: 2.5,
    },
  },
  'plausibility-thresholds': {
    claim:
      'A load above 1.5x or below 0.6x your best of the last 5 workouts, within 10% of a unit swap, or reps above 3x the target, asks you to check.',
    reason: 'Catching typos early keeps your history accurate.',
    ...convention,
    inference: 'The thresholds are our own conventions.',
    values: {
      recentWorkouts: 5,
      loadJumpRatio: 1.5,
      loadDropRatio: 0.6,
      mixupTolerancePercent: 10,
      repsJumpRatio: 3,
    },
  },
  'drop-defaults': {
    claim: 'Each planned drop is 20% lighter than the set before it.',
    reason: 'A modest drop lets you keep going for a few more reps.',
    ...convention,
    inference: 'The percentage is a convention you can change.',
    values: { dropPercent: 20 },
  },
  'coverage-counting': {
    claim:
      'Coverage counts each done working set as 1 direct set for its main muscles and 0.5 for its other muscles; warm-ups never count.',
    reason: 'Other muscles help in a lift but do less of the work than the main ones.',
    source: null,
    label: 'Our inference',
    strength: 'inference',
    inference: 'The half-set weight is our own simplification, shown as an estimate.',
    readingDepth: 'not applicable',
    population: null,
    values: { secondaryShare: 0.5 },
  },
  'coverage-aims': {
    claim:
      'The default aim is 2 days of direct work per muscle in the last 7 days; there is no default weekly set aim.',
    reason: 'Working each muscle on more than one day a week is a common way to spread training.',
    ...convention,
    inference: 'You can change or remove the aim for any muscle; it is compared, never judged.',
    values: { defaultDays: 2, windowDays: 7 },
  },
  'session-duration': {
    claim:
      'A session estimate allows 45 seconds per working set, rest of 150 seconds for compound and 90 for isolation lifts when the routine sets none, and 120 seconds per change of exercise or station. The default time budget is 75 minutes; 60 to 90 is the usual band.',
    reason: 'A rough length helps fit sessions to the time you have.',
    source: null,
    label: 'Our inference',
    strength: 'inference',
    inference: 'These are planning estimates you can edit, not measurements.',
    readingDepth: 'not applicable',
    population: null,
    values: {
      secondsPerSet: 45,
      compoundRestSeconds: 150,
      isolationRestSeconds: 90,
      transitionSeconds: 120,
      budgetMinutes: 75,
      bandLowMinutes: 60,
      bandHighMinutes: 90,
    },
  },
}

/** Reads one number from a register entry; throws when the key is missing. */
export function ruleValue(id: RuleId, key: string, register: Register = REGISTER): number {
  const value = register[id].values[key]
  if (value === undefined) throw new RangeError(`register entry ${id} has no value ${key}`)
  return value
}

export interface WhyThis {
  id: RuleId
  claim: string
  reason: string
  sourceLine: string | null
  strength: EvidenceStrength
  population: string | null
  closing: string
  lines: string[]
}

const CLOSING = 'General training information, not medical advice.'

export function whyThis(id: RuleId, register: Register = REGISTER): WhyThis {
  const entry = register[id]
  const sourceLine = entry.source ?? entry.label
  const lines = [entry.claim, entry.reason]
  if (sourceLine !== null) lines.push(sourceLine)
  lines.push(`Strength of evidence: ${entry.strength}`)
  if (entry.population !== null) lines.push(`Studied in: ${entry.population}`)
  lines.push(CLOSING)
  return {
    id,
    claim: entry.claim,
    reason: entry.reason,
    sourceLine,
    strength: entry.strength,
    population: entry.population,
    closing: CLOSING,
    lines,
  }
}
