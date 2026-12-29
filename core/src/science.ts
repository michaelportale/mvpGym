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
  'time-off',
  'e1rm-formula',
  'rest-defaults',
  'load-increments',
  'plausibility-thresholds',
  'drop-defaults',
  'coverage-counting',
  'coverage-aims',
  'session-duration',
  'structural-balance',
  'balance-bench-row',
  'balance-bench-pullup',
  'balance-squat-deadlift',
  'balance-bench-squat',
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
  /**
   * Plain label. For an uncited entry it is the source line. For a cited entry it says how the
   * app's own numbers relate to the source (the study rarely fixes the exact figure).
   */
  label: PlainLabel
  strength: EvidenceStrength
  inference: string
  readingDepth: ReadingDepth
  population: string | null
  values: Record<string, number>
}

export type Register = Record<RuleId, RegisterEntry>

const RIBEIRO_2020 =
  'Ribeiro B, Pereira A, Neves PP, Sousa AC, Ferraz R, Marques MC, Marinho DA, Neiva HP. (2020). The Role of Specific Warm-up during Bench Press and Squat Exercises: A Novel Approach. Int J Environ Res Public Health, 17(18), 6882. doi:10.3390/ijerph17186882 (PMID 32971729)'
const ENES_2026 =
  'Enes A, Mohan AE, Piñero A, Hermann T, Sapuppo M, Coleman M, Korakakis PA, Wolf M, Souza-Junior TP, Swinton PA, Schoenfeld BJ. (2026). Warming up to improved performance? Effects of different specific warm-up protocols on neuromuscular performance in trained individuals. Sports Med Health Sci, 8(6), 691-697. doi:10.1016/j.smhs.2025.08.002 (PMID 43116191)'
const ROBINSON_2024 =
  'Robinson ZP, Pelland JC, Remmert JF, Refalo MC, Jukic I, Steele J, Zourdos MC. (2024). Exploring the Dose-Response Relationship Between Estimated Resistance Training Proximity to Failure, Strength Gain, and Muscle Hypertrophy: A Series of Meta-Regressions. Sports Med, 54(9), 2209-2231. doi:10.1007/s40279-024-02069-2 (PMID 38970765)'
const BARTOLOMEI_2020 =
  'Bartolomei S, Gatta G, Cortesi M. (2020). A Comparison between Elite Swimmers and Kayakers on Upper Body Push and Pull Strength and Power Performance. Int J Environ Res Public Health, 17(22), 8301. doi:10.3390/ijerph17228301 (PMID 33182691)'
const BAKER_NEWTON_2004 =
  'Baker DG, Newton RU. (2004). An analysis of the ratio and relationship between upper body pressing and pulling strength. J Strength Cond Res, 18(3), 594-598. doi:10.1519/R-12382.1 (PMID 15320678)'
const VAN_DEN_HOEK_2024 =
  'van den Hoek DJ, Beaumont PL, van den Hoek AK, Owen PJ, Garrett JM, Buhmann R, Latella C. (2024). Normative data for the squat, bench press and deadlift exercises in powerlifting: Data from 809,986 competition entries. J Sci Med Sport, 27(10), 734-742. doi:10.1016/j.jsams.2024.07.005 (PMID 39060209)'

/**
 * Sources an entry may cite, copied exactly from the 2026-12-07 citation check (each checked
 * against its PubMed record). The owner approves this list in review.
 */
export const APPROVED_SOURCES: readonly string[] = [
  RIBEIRO_2020,
  ENES_2026,
  ROBINSON_2024,
  BARTOLOMEI_2020,
  BAKER_NEWTON_2004,
  VAN_DEN_HOEK_2024,
]

const POWERLIFTERS =
  'Drug-tested, unequipped powerlifters in competition aged 18 to 35 (median lifters)'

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
    reason:
      'In a trial, a short ramp to about 80% of the working weight did better than a light set alone. The benefit was small.',
    source: RIBEIRO_2020,
    label: 'Our inference',
    strength: 'limited',
    inference:
      'The percentages and reps copy the trial, where the working load was 80% of a 1-rep max; using them at any working load is our choice. Open suggestion, not applied: 2 to 3 reps for the 80% set when the working load is near your max, as other trials used 3 to 4.',
    readingDepth: 'full text',
    population: '40 resistance-trained men aged 19 to 30, on a Smith machine',
    values: { firstPercent: 40, secondPercent: 80, reps: 6 },
  },
  'warmup-volume': {
    claim: 'The app suggests at most 2 warm-up sets; you can add more yourself.',
    reason:
      'In a trial with sets of about 10 reps, 2 warm-up sets were no better than 1, and differences were small.',
    source: ENES_2026,
    label: 'Convention',
    strength: 'limited',
    inference:
      'No study we found shows a benefit beyond 2 sets; near-maximal loads may still call for more, smaller steps.',
    readingDepth: 'abstract',
    population: '29 trained adults',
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
      'Load goes up when every set reached its reps, however hard the last one was. With fewer than 2 reps in reserve you only get a note to expect fewer reps at the new load.',
    reason:
      'Holding the load for a hard last set can hold it forever for anyone who always trains close to failure.',
    ...convention,
    inference:
      'No trial tested this directly. The cut-off for the note is a convention, not a measured threshold.',
    values: { minFinalRir: 2 },
  },
  'effort-proximity': {
    claim:
      'A working set logged with 4 or more reps in reserve gets a note; warm-ups never do. The picker tops out at 5.',
    reason:
      'Muscle growth tends to rise steadily as sets end closer to failure, with no cliff at any one number. Strength gains looked similar across a wide range.',
    source: ROBINSON_2024,
    label: 'Convention',
    strength: 'exploratory',
    inference:
      'The cut-off of 4 is our convention, not a threshold from research: the effect is a gradual slope. Halperin 2022 found people misjudge reps to failure, more so further from it; in Zourdos 2021, calls made 3 and 5 reps from failure in long squat sets were off by about 4 and 5 reps. So a logged 4 or 5 is rough. The note informs you and never changes the load by itself.',
    readingDepth: 'abstract',
    population:
      'Healthy adults, trained and untrained, across 26 muscle-growth and 55 strength studies',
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
  'time-off': {
    claim:
      'After more than 14 days away from a lift its load does not go up. After 28 days it restarts at 90%, after 56 at 85%, after 84 at 75% and after 182 at 60%, rounded down by whole steps. After 365 days it starts fresh.',
    reason:
      'Strength fades slowly at first, then more, and soreness returns sooner than strength goes.',
    ...convention,
    inference:
      'Studies show the loss grows with time off. The percentages are our judgement, set lower than the measured loss alone would ask: no trial tested them.',
    values: {
      normalDays: 14,
      repeatDays: 28,
      shortDays: 56,
      shortPercent: 90,
      mediumDays: 84,
      mediumPercent: 85,
      longDays: 182,
      longPercent: 75,
      freshDays: 365,
      oldPercent: 60,
    },
  },
  'e1rm-formula': {
    claim:
      'Estimated 1-rep max uses the Epley formula, from sets of up to 10 reps to failure with at most 3 in reserve.',
    reason: 'Estimates from high-rep sets, and from sets stopped far from failure, are unreliable.',
    ...convention,
    inference: 'Epley and the caps are conventions.',
    values: { maxReps: 10, maxRir: 3 },
  },
  'rest-defaults': {
    claim:
      'Rest defaults to 120 seconds, rest-pause bursts rest 15 seconds, and the adjust buttons move rest by 15 seconds.',
    reason: 'A middle-of-the-road rest suits most sets when your program sets none.',
    ...convention,
    inference: 'These defaults are conventions you can change.',
    values: { restSeconds: 120, burstRestSeconds: 15, adjustSeconds: 15 },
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
  'structural-balance': {
    claim:
      'Strength ratios divide best estimated 1-rep maxes from the last 12 weeks on matching lifts only: barbell bench press, barbell row (seated cable row only when there is no barbell row), pull-up with body weight, barbell back squat, barbell deadlift and barbell overhead press. Overhead press ratios show the number with no verdict.',
    reason: 'Comparing related lifts can show one lagging behind the other.',
    ...convention,
    inference:
      'The lift matching is our conservative choice; any other lift gives no ratio. No study we found links a lift ratio to injury, so none is claimed. Overhead press ratios have no study data, so no range is given.',
    values: { windowWeeks: 12 },
  },
  'balance-bench-row': {
    claim:
      'Bench press divided by row reads balanced from 0.85 to 1.2, borderline down to 0.75 or up to 1.35, and unusual outside that.',
    reason:
      'Elite athletes in these studies pressed from a little less to a little more than they pulled.',
    source: BARTOLOMEI_2020,
    label: 'Convention',
    strength: 'limited',
    inference:
      'The balanced range spans ratios of 0.82 to 1.22 reported here and in Crisafulli 2025 and Augustsson 2024; the borderline edges are our convention. Those studies used a prone bench pull or supine row, not a bent-over or cable row, which can shift the ratio.',
    readingDepth: 'abstract',
    population:
      'Elite male swimmers and kayakers (28); the range also draws on small groups of elite paddlers and throwers',
    values: { balancedLow: 0.85, balancedHigh: 1.2, borderlineLow: 0.75, borderlineHigh: 1.35 },
  },
  'balance-bench-pullup': {
    claim:
      'Bench press divided by pull-up (body weight plus added load) reads balanced from 0.85 to 1.15, borderline down to 0.75 or up to 1.3, and unusual outside that. It needs a weigh-in.',
    reason: 'Players in this study pressed about as much as they pulled, with individual spread.',
    source: BAKER_NEWTON_2004,
    label: 'Convention',
    strength: 'limited',
    inference:
      "The study found a mean of about 0.98 with individuals up to 15% either side; the borderline edges are our convention. Adding body weight is our inference: we assume the study's pull-up figure includes body weight, as its size suggests. Each pull-up set uses your latest weigh-in on or before that day within the 12 weeks; a set without one is left out.",
    readingDepth: 'abstract',
    population: '42 professional and semi-professional rugby league players',
    values: { balancedLow: 0.85, balancedHigh: 1.15, borderlineLow: 0.75, borderlineHigh: 1.3 },
  },
  'balance-squat-deadlift': {
    claim:
      'Squat divided by deadlift reads balanced from 0.8 to 0.95, borderline down to 0.7 or up to 1.05, and unusual outside that.',
    reason:
      'In competition powerlifting, the median lifter aged 18 to 35 squats about 0.83 (women) to 0.87 (men) of their deadlift.',
    source: VAN_DEN_HOEK_2024,
    label: 'Convention',
    strength: 'limited',
    inference:
      "From the paper's 50th-percentile tables (Tables 3 and 4: squat 1.72 and deadlift 2.06 times body weight for women, 2.28 and 2.63 for men) we get 0.83 and 0.87. That is a ratio of medians, not the median of individual ratios. Both fall inside the range; its edges are our convention.",
    readingDepth: 'full text',
    population: POWERLIFTERS,
    values: { balancedLow: 0.8, balancedHigh: 0.95, borderlineLow: 0.7, borderlineHigh: 1.05 },
  },
  'balance-bench-squat': {
    claim:
      'Bench press divided by squat reads balanced from 0.46 to 0.78, borderline down to 0.36 or up to 0.88, and unusual outside that.',
    reason:
      'In competition powerlifting, the median lifter aged 18 to 35 benches about 0.56 (women) to 0.68 (men) of their squat.',
    source: VAN_DEN_HOEK_2024,
    label: 'Convention',
    strength: 'limited',
    inference:
      "From the paper's 50th-percentile tables (Tables 3 and 4: bench 0.96 and squat 1.72 times body weight for women, 1.56 and 2.28 for men) we get 0.56 and 0.68, a ratio of medians rather than of individuals. The app does not know your sex, so the range joins 0.1 either side of each (women 0.46 to 0.66, men 0.58 to 0.78); the edges are our convention.",
    readingDepth: 'full text',
    population: POWERLIFTERS,
    values: { balancedLow: 0.46, balancedHigh: 0.78, borderlineLow: 0.36, borderlineHigh: 0.88 },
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
  /** For a cited entry, how the app's own numbers relate to the source; null otherwise. */
  numbersLine: string | null
  strength: EvidenceStrength
  population: string | null
  closing: string
  lines: string[]
}

const CLOSING = 'General training information, not medical advice.'

export function whyThis(id: RuleId, register: Register = REGISTER): WhyThis {
  const entry = register[id]
  const sourceLine = entry.source ?? entry.label
  const numbersLine =
    entry.source === null ? null : `The app's exact numbers: ${entry.label.toLowerCase()}.`
  const lines = [entry.claim, entry.reason, sourceLine]
  if (numbersLine !== null) lines.push(numbersLine)
  lines.push(`Strength of evidence: ${entry.strength}`)
  if (entry.population !== null) lines.push(`Studied in: ${entry.population}`)
  lines.push(CLOSING)
  return {
    id,
    claim: entry.claim,
    reason: entry.reason,
    sourceLine,
    numbersLine,
    strength: entry.strength,
    population: entry.population,
    closing: CLOSING,
    lines,
  }
}
