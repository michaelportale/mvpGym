import { z } from 'zod'
import { CARDIO_MACHINES, CARDIO_SOURCES, CARDIO_SPORTS, INTENSITY_SOURCES } from './cardio.ts'
import { CATALOGUE } from './catalogue.ts'
import { EQUIPMENT, type Exercise, MOVEMENT_ROLES, MUSCLES } from './exercise.ts'
import { BASE_KIND, GOAL_KIND_IDS, goalKind } from './goal-kinds.ts'
import { MAX_ITEM_SETS, type Routine, type RoutineItem } from './routine.ts'
import { longRunRuleBreak, PLAN_FLAGS, PLAN_REASONS } from './run-plan.ts'
import { ruleValue } from './science.ts'
import type { SetLog, Workout } from './workout.ts'

export const rowId = z.uuidv7().toLowerCase()
const exerciseId = z.union([z.enum(CATALOGUE.map(({ id }) => id)), rowId])
const nonnegativeInteger = z.int().nonnegative()
const positiveInteger = z.int().positive()
const name = z.string().regex(/\S/)
const note = z.string().nullable()
const timestamp = z.iso.datetime({ offset: true })
const unit = z.enum(['kg', 'lb'])
const loadSchema = z.strictObject({ value: z.number().nonnegative(), unit })
/** A local calendar date chosen by the client. */
export const daySchema = z.iso.date()
const label = (max: number) => z.string().trim().min(1).max(max)
const optionalLabel = (max: number) => label(max).nullable().default(null)
/** A superset group id shared by adjacent exercises. */
const group = z.string().min(1).max(64).nullable().default(null)
const stationId = rowId.nullable().default(null)

function maxKeys(max: number) {
  return (record: object) => Object.keys(record).length <= max
}

/** For a map whose keys say what to change: naming none is a mistake, not a change. */
const namesAKey = (record: object) => Object.keys(record).length > 0

const MAX_DISPLAY_NAME_BYTES = 256

export const displayNameSchema = z
  .string()
  .min(1)
  .max(MAX_DISPLAY_NAME_BYTES)
  .refine(
    (value) => {
      if (value.length > MAX_DISPLAY_NAME_BYTES || !value.isWellFormed()) return false
      const trimmed = value.trim()
      // Each percent escape in a URI-encoded string is one UTF-8 byte.
      return (
        trimmed.length > 0 &&
        encodeURIComponent(trimmed).replace(/%[0-9A-F]{2}/g, '_').length <= MAX_DISPLAY_NAME_BYTES
      )
    },
    { message: 'Display name must contain 1 to 256 UTF-8 bytes after trimming' },
  )
  .trim()

const target = (max: number) => z.number().min(0).max(max).nullable().default(null)
const dayTargets = z
  .strictObject({ kcal: target(20_000), proteinG: target(2_000), fiberG: target(2_000) })
  .default({ kcal: null, proteinG: null, fiberG: null })
export const NUTRITION_TARGET_FIELDS = ['kcal', 'proteinG', 'fiberG'] as const
export const DAY_TYPES = ['training', 'rest'] as const

/**
 * Every v2 field defaults, so a settings row from before v2 still parses and an older client's
 * patch still applies. `null` means "use the register default" (science.ts).
 */
const MAX_BODY_KG = 453.6 // 1000 lb
/** A body weight: positive, at most 1000 lb. Weigh-ins and the goal weight share it. */
const bodyLoad = z
  .strictObject({ value: z.number().positive(), unit })
  .refine(({ value, unit }) => (unit === 'kg' ? value : value * 0.45359237) <= MAX_BODY_KG, {
    message: 'Must be at most 1000 lb',
  })

export const settingsRow = z.strictObject({
  id: rowId,
  displayName: displayNameSchema,
  unit,
  weekStart: z.enum(['monday', 'sunday']).default('monday'),
  restSeconds: z.int().min(1).max(3600).nullable().default(null),
  burstRestSeconds: z.int().min(1).max(600).nullable().default(null),
  bar: loadSchema.nullable().default(null),
  plates: z
    .strictObject({ unit, sizes: z.array(z.number().positive().max(100)).min(1).max(20) })
    .nullable()
    .default(null),
  nutritionTargets: z.strictObject({ training: dayTargets, rest: dayTargets }).default({
    training: { kcal: null, proteinG: null, fiberG: null },
    rest: { kcal: null, proteinG: null, fiberG: null },
  }),
  /** D17: drawn as a level on the body-weight chart; null when no goal is set. */
  goalWeight: bodyLoad.nullable().default(null),
  /**
   * Step 3b: the gym the owner is training at. Null, or a gym since deleted, means none is
   * chosen: with exactly one gym that gym counts as current (`currentGymId` in gyms.ts).
   */
  currentGymId: rowId.nullable().default(null),
  /** The owner asked for no weight-loss targets (loss-limits.ts). The reason is never asked for. */
  noLossTargets: z.boolean().default(false),
  /**
   * Step 4b: what onboarding asks, each null until answered. Sex, birth year and height seed the
   * energy estimate; a measured max heart rate replaces the age formula; an injury in the last 12
   * months or a restart of running makes progression more conservative.
   */
  profile: z
    .strictObject({
      sex: z.enum(['female', 'male']).nullable(),
      birthYear: z.int().min(1900).max(2100).nullable(),
      heightCm: z.number().min(100).max(250).nullable(),
      maxHr: z.int().min(100).max(230).nullable(),
      injuryLast12Months: z.boolean().nullable(),
      restartingRunning: z.boolean().nullable(),
    })
    .default({
      sex: null,
      birthYear: null,
      heightCm: null,
      maxHr: null,
      injuryLast12Months: null,
      restartingRunning: null,
    }),
})

export const exerciseInput = z.strictObject({
  id: rowId,
  name: name.max(80),
  equipment: z.enum(EQUIPMENT),
  primary: z.array(z.enum(MUSCLES)),
  secondary: z.array(z.enum(MUSCLES)),
  mechanic: z.enum(['compound', 'isolation']).nullable(),
  loadKind: z.enum(['external', 'bodyweight', 'assisted']),
  perSide: z.boolean(),
  loadMeans: z.enum(['total', 'each']).default('total'),
  role: z.enum(MOVEMENT_ROLES).nullable().default(null),
  instructions: z.array(z.string()),
  images: z.array(z.string()),
})
export const exerciseRow = exerciseInput.extend({
  source: z.literal('custom'),
}) satisfies z.ZodType<Exercise>

export const routineRow = z.strictObject({
  id: rowId,
  name,
  note,
  position: nonnegativeInteger.optional(),
}) satisfies z.ZodType<Omit<Routine, 'items'>>

const repRange = z
  .strictObject({ min: positiveInteger, max: positiveInteger })
  .refine(({ min, max }) => max >= min, { path: ['max'], message: 'Must be at least min' })
const deload = z
  .strictObject({
    afterMisses: positiveInteger,
    factor: z.number().gt(0).lt(1),
  })
  .nullable()
const step = z.strictObject({ value: z.number().positive(), unit })
const progression = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.enum(['linear', 'double']), step, deload }),
  z.strictObject({
    kind: z.literal('triple'),
    step,
    deload,
    /** Set ceiling above `targetSets`; null when there is no room (Triple acts like double). */
    maxSets: z.int().min(2).max(MAX_ITEM_SETS).nullable(),
  }),
  z.strictObject({
    kind: z.literal('greyskull'),
    step,
    deload: deload.default({
      afterMisses: ruleValue('greyskull-progression', 'resetAfterMisses'),
      factor: ruleValue('greyskull-progression', 'resetPercent') / 100,
    }),
  }),
])

const intensifier = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('drop'),
      count: z.int().min(1).max(5),
      percent: z.number().gt(0).max(50),
    }),
    z.strictObject({
      kind: z.literal('restPause'),
      totalReps: z.int().min(2).max(100),
      restSeconds: z.int().min(1).max(300),
    }),
  ])
  .nullable()
  .default(null)

/** Per-set targets for a pyramid item; reps null means max (AMRAP). */
const pyramid = z
  .array(
    z.strictObject({
      reps: positiveInteger.nullable(),
      load: loadSchema.nullable(),
      restSeconds: nonnegativeInteger.nullable(),
    }),
  )
  .min(1)
  .max(MAX_ITEM_SETS)
  .nullable()
  .default(null)

/** The item fields without cross-field rules, for building patch schemas. */
export const routineItemFields = z.strictObject({
  id: rowId,
  routineId: rowId,
  position: nonnegativeInteger,
  exerciseId,
  targetSets: positiveInteger,
  reps: repRange,
  targetRir: nonnegativeInteger.nullable(),
  restSeconds: nonnegativeInteger.nullable(),
  progression,
  note,
  group,
  intensifier,
  stationId,
  pyramid,
})

export const routineItemRow = routineItemFields
  .refine(
    ({ targetSets, progression: rule }) =>
      rule.kind !== 'triple' || rule.maxSets === null || rule.maxSets > targetSets,
    { path: ['progression', 'maxSets'], message: 'Must be above targetSets' },
  )
  .refine(({ targetSets, pyramid }) => pyramid === null || pyramid.length === targetSets, {
    path: ['targetSets'],
    message: 'Must equal the pyramid length',
  })
  .refine(({ progression: rule, pyramid }) => pyramid === null || rule.kind === 'none', {
    path: ['progression'],
    message: 'A pyramid item is never progressed',
  }) satisfies z.ZodType<RoutineItem & { routineId: string; position: number }>

/** How hard a whole session felt on the CR-10 scale: 0 is rest, 10 is maximal. [E 04#23-26] */
const sessionRpe = z
  .number()
  .min(0)
  .max(10)
  .multipleOf(0.5)
  .nullable()
  .describe(
    'Effort for the whole session on the CR-10 scale, 0 (rest) to 10 (maximal) in half ' +
      'steps; null when not rated. Session load is this times the minutes.',
  )
  .default(null)

export const workoutInput = z.strictObject({
  id: rowId,
  routineId: rowId.nullable(),
  startedAt: timestamp,
  endedAt: timestamp.nullable(),
  name: name.nullable(),
  note,
  rpe: sessionRpe,
})

function inTimeOrder({ startedAt, endedAt }: Pick<Workout, 'startedAt' | 'endedAt'>): boolean {
  if (endedAt === null) return true
  const difference = Date.parse(endedAt) - Date.parse(startedAt)
  if (difference !== 0) return difference > 0

  // Offset timestamps can carry more fractional digits than Date.parse preserves.
  const startFraction = /^\.(\d+)/.exec(startedAt.slice(19))?.[1] ?? ''
  const endFraction = /^\.(\d+)/.exec(endedAt.slice(19))?.[1] ?? ''
  const length = Math.max(startFraction.length, endFraction.length)
  return endFraction.padEnd(length, '0') >= startFraction.padEnd(length, '0')
}

export const workoutRow = workoutInput.refine(inTimeOrder, {
  path: ['endedAt'],
  message: 'Must not precede startedAt',
}) satisfies z.ZodType<Omit<Workout, 'sets'>>

export const setRow = z.strictObject({
  id: rowId,
  workoutId: rowId,
  position: nonnegativeInteger,
  exerciseId,
  kind: z
    .enum(['warmup', 'working', 'drop', 'burst'])
    .describe('A drop or burst set needs parentId'),
  load: loadSchema.nullable(),
  reps: nonnegativeInteger.nullable(),
  rir: nonnegativeInteger.nullable(),
  completedAt: timestamp.nullable(),
  parentId: rowId
    .nullable()
    .describe(
      'Required for a drop or burst set: the live set of the same workout and exercise it ' +
        'follows (the right row of a per-side pair names its left row). Refused with ' +
        'invalid_parent when missing or not such a set.',
    )
    .default(null),
  side: z.enum(['left', 'right']).nullable().default(null),
  group,
  stationId,
  loadMeans: z
    .enum(['total', 'each'])
    .nullable()
    .describe(
      'How the load was recorded: total, or each (per hand or per side). Null reads as the ' +
        "exercise's own load meaning; the app always sends it so later catalogue changes never " +
        'reinterpret a logged set.',
    )
    .default(null),
}) satisfies z.ZodType<SetLog & { workoutId: string; position: number }>

/** The goal fields without cross-field rules, for building patch schemas. */
export const goalFields = z.strictObject({
  id: rowId,
  /** A kind from the goal-kind registry (goal-kinds.ts). */
  kind: z.enum(GOAL_KIND_IDS),
  /** The one goal the plan is built around; the store keeps at most one live primary goal. */
  primary: z.boolean().default(false),
  /** Body kinds: the aimed change in % of body weight per week; negative loses. */
  ratePctPerWeek: z.number().min(-1).max(1).nullable().default(null),
  /** Base: the weekly running ceiling in miles, a preference and not a safety limit (D42). */
  ceilingMiles: z.number().positive().max(BASE_KIND.ceilingMiles.max).nullable().default(null),
  /** Events: the local day of the race. */
  eventDate: daySchema.nullable().default(null),
  name: optionalLabel(80),
  note: z.string().max(500).nullable().default(null),
})

/**
 * Step 4b: a goal. Which fields it carries follows its kind's family: a body goal a rate inside
 * its kind's range, the base a ceiling, an event a date. A field of another family stays null,
 * so a number can never be read under the wrong kind.
 */
export const goalRow = goalFields.superRefine((goal, ctx) => {
  const kind = goalKind(goal.kind)
  if (!kind) return
  const need = (field: 'ratePctPerWeek' | 'ceilingMiles' | 'eventDate', wanted: boolean) => {
    if ((goal[field] !== null) === wanted) return
    ctx.addIssue({
      code: 'custom',
      path: [field],
      message: wanted ? `Required for a ${kind.family} goal` : `Not used by a ${kind.family} goal`,
    })
  }
  need('ratePctPerWeek', kind.family === 'body')
  need('ceilingMiles', kind.family === 'base')
  need('eventDate', kind.family === 'event')
  if (
    kind.family === 'body' &&
    goal.ratePctPerWeek !== null &&
    (goal.ratePctPerWeek < kind.rate.min || goal.ratePctPerWeek > kind.rate.max)
  )
    ctx.addIssue({
      code: 'custom',
      path: ['ratePctPerWeek'],
      message: `Must be between ${kind.rate.min} and ${kind.rate.max}`,
    })
})

const plannedRun = z.strictObject({
  kind: z.enum(['long', 'easy', 'quality']),
  km: z.number().positive().max(500),
})
const planWeek = z.strictObject({
  index: nonnegativeInteger.max(200),
  start: daySchema,
  phase: z.enum(['base', 'build', 'peak', 'taper']),
  cutback: z.boolean(),
  km: z.number().min(0).max(2000),
  longKm: z.number().positive().max(500),
  runs: z.array(plannedRun).min(1).max(7),
  quality: z.union([z.literal(0), z.literal(1)]),
  easyShare: z.number().min(0).max(1),
  /** Strength sessions a week; the minimum is never zero, in any phase. [E 03#14-18] */
  strength: z.strictObject({ min: z.int().min(1).max(7), max: z.int().min(1).max(7) }),
  race: z.strictObject({ day: daySchema, km: z.number().positive().max(500) }).optional(),
})

export const planVersionFields = z.strictObject({
  id: rowId,
  /** The base or event goal this plans. Not a foreign key: a deleted goal leaves its history. */
  goalId: rowId,
  createdAt: timestamp,
  /** Why this version was made. Named `cause` because `reason` belongs to the mutation envelope. */
  cause: z.enum(PLAN_REASONS),
  kind: z.enum(GOAL_KIND_IDS),
  eventDate: daySchema.nullable().default(null),
  /** Where the owner was when the plan was made: longest run of 30 days and weekly distance, km. */
  startLongestKm: z.number().positive().max(500),
  startWeeklyKm: z.number().positive().max(2000),
  runsPerWeek: z.int().min(1).max(7),
  conservative: z.boolean(),
  /** The too-close choice: the same steps cut short, arriving short of the peak long run. */
  finishOnly: z.boolean().default(false),
  flags: z.array(z.enum(PLAN_FLAGS)).max(PLAN_FLAGS.length).default([]),
  weeks: z.array(planWeek).min(1).max(160),
})

/**
 * Step 7c: one version of a running plan, stored as it was made. Versions are never edited:
 * a new date or a rebuild writes a new one, and the newest per goal is the plan. The 110%
 * long-run rule is checked here too, so no writer can store a compressed progression.
 */
export const planVersionRow = planVersionFields.superRefine((plan, ctx) => {
  const kind = goalKind(plan.kind)
  if (kind?.family === 'body')
    ctx.addIssue({ code: 'custom', path: ['kind'], message: 'Not a running goal' })
  if ((kind?.family === 'event') !== (plan.eventDate !== null))
    ctx.addIssue({
      code: 'custom',
      path: ['eventDate'],
      message: 'Required for an event, and only for an event',
    })
  plan.weeks.forEach((week, i) => {
    const before = plan.weeks[i - 1]
    if (week.index !== i)
      ctx.addIssue({
        code: 'custom',
        path: ['weeks', i, 'index'],
        message: 'Weeks must be in order',
      })
    if (before && Date.parse(week.start) - Date.parse(before.start) !== 7 * 86_400_000)
      ctx.addIssue({
        code: 'custom',
        path: ['weeks', i, 'start'],
        message: 'Weeks must follow each other',
      })
    if (week.strength.min > week.strength.max)
      ctx.addIssue({
        code: 'custom',
        path: ['weeks', i, 'strength'],
        message: 'Minimum above maximum',
      })
  })
  const broken = longRunRuleBreak(plan.weeks, plan.startLongestKm)
  if (broken)
    ctx.addIssue({
      code: 'custom',
      path: ['weeks', broken.week, 'runs'],
      message: `A ${broken.km} km run is over 110% of the longest run of the prior 30 days`,
    })
})

export const PROPOSAL_STATUSES = ['pending', 'approved', 'declined', 'superseded'] as const

/** One change of a proposal: a normal mutation by name with its arguments. */
export const proposedChange = z.strictObject({
  name: z.string().min(1).max(60),
  args: z.record(z.string(), z.unknown()),
})

/** What a caller supplies to propose a change; the store adds time, status and version. */
export const proposalInput = z.strictObject({
  id: rowId,
  title: name.max(120),
  /** Why the change is proposed. Named `why` because `reason` belongs to the mutation envelope. */
  why: z.string().regex(/\S/).max(1000),
  /** The rule or source behind it, in words the owner can check. */
  citation: z.string().regex(/\S/).max(500),
  changes: z.array(proposedChange).min(1).max(20),
  /** A pending proposal this one replaces. */
  supersedes: rowId.nullable().default(null),
})

/**
 * Step 8b: a proposed change waiting for the owner (D35). Nothing in it is applied until the
 * owner approves; then every change runs through its normal mutation in one transaction.
 * Declining applies nothing, and nothing is ever applied and then reverted.
 */
export const proposalRow = proposalInput.extend({
  createdAt: timestamp,
  status: z.enum(PROPOSAL_STATUSES).default('pending'),
  version: z.int().min(1).max(10_000).default(1),
  decidedAt: timestamp.nullable().default(null),
  /**
   * What each change found when it was proposed (proposal-state.ts), so approving can tell that the
   * data has changed since. Null for a proposal from before this was kept.
   */
  before: z.array(z.record(z.string(), z.unknown()).nullable()).max(20).nullable().default(null),
})

/** Step 3b: a place the owner trains. Stations belong to one, or to none (any gym). */
const heartRate = z.int().min(20).max(250).nullable().default(null)
const MACHINE_SETTINGS = ['speedKph', 'gradePct', 'watts', 'level'] as const

export const cardioSessionFields = z.strictObject({
  id: rowId,
  source: z.enum(CARDIO_SOURCES),
  /** Health: the workout's UUID in Apple Health. With `source` it is the dedupe key. */
  externalId: z.string().min(1).max(64).nullable().default(null),
  sport: z.enum(CARDIO_SPORTS),
  startedAt: timestamp,
  endedAt: timestamp,
  /** Moving time in seconds; never more than start to end. */
  durationS: positiveInteger.max(172_800),
  distanceM: z.number().positive().max(1_000_000).nullable().default(null),
  avgHr: heartRate,
  maxHr: heartRate,
  /** Seconds in zones 0 to 5 (cardio.ts ZONE_FLOORS, shares of max heart rate). */
  zoneS: z.array(nonnegativeInteger.max(172_800)).length(6).nullable().default(null),
  /** Where avgHr, maxHr, zoneS and strain came from; null means no intensity data. */
  intensitySource: z.enum(INTENSITY_SOURCES).nullable().default(null),
  /** The wearable's own 0 to 21 strain score, kept as reported. */
  strain: z.number().min(0).max(21).nullable().default(null),
  /** Gym cardio: the machine and the settings entered on it. */
  machine: z.enum(CARDIO_MACHINES).nullable().default(null),
  speedKph: z.number().positive().max(40).nullable().default(null),
  gradePct: z.number().min(0).max(40).nullable().default(null),
  watts: z.number().min(0).max(2000).nullable().default(null),
  level: z.number().min(0).max(100).nullable().default(null),
  /** Net calories from the ACSM equations; never a machine's or a wearable's figure. */
  kcal: z.number().min(0).max(20_000).nullable().default(null),
  kcalLowConfidence: z.boolean().default(false),
  rpe: sessionRpe,
  note: z.string().max(500).nullable().default(null),
})

/** Milliseconds a session's moving time may exceed start-to-end (clock rounding). */
const DURATION_SLACK_MS = 1000

/**
 * Step 5a: one cardio session. A field means one thing whatever the source: the Health id only
 * on a Health import, machine settings only on a gym session, strain only from the wearable.
 */
export const cardioSessionRow = cardioSessionFields.superRefine((session, ctx) => {
  const issue = (path: string, message: string) =>
    ctx.addIssue({ code: 'custom', path: [path], message })
  const elapsed = Date.parse(session.endedAt) - Date.parse(session.startedAt)
  if (!(elapsed > 0)) issue('endedAt', 'Must be after startedAt')
  else if (session.durationS * 1000 > elapsed + DURATION_SLACK_MS)
    issue('durationS', 'Must not exceed the time from start to end')
  if ((session.externalId !== null) !== (session.source === 'health'))
    issue('externalId', 'Required for a Health session and for nothing else')
  if ((session.machine !== null) !== (session.source === 'gym'))
    issue('machine', 'Required for a gym session and for nothing else')
  if (session.machine === null)
    for (const field of MACHINE_SETTINGS)
      if (session[field] !== null) issue(field, 'Only a machine session has settings')
  if (
    session.intensitySource === null &&
    (session.zoneS !== null || session.avgHr !== null || session.maxHr !== null)
  )
    issue('intensitySource', 'Heart-rate data needs its source')
  if (session.strain !== null && session.intensitySource !== 'whoop')
    issue('strain', 'Strain comes only from the wearable')
})

export const gymRow = z.strictObject({
  id: rowId,
  name: label(80),
  note: z.string().max(500).nullable().default(null),
})

export const stationRow = z.strictObject({
  id: rowId,
  name: label(80),
  maker: optionalLabel(80),
  model: optionalLabel(80),
  equipment: z.enum(EQUIPMENT),
  exerciseIds: z.array(exerciseId).max(100),
  loadConvention: z.enum(['total', 'perHand', 'perSide', 'machineSetting']),
  /** Step 3b: the gym it is in; null (every station from before gyms) reads as any gym. */
  gymId: rowId.nullable().default(null),
  /**
   * Step 3c: the machine catalogue model it was filled in from (`maker:code`), or null. Not an
   * enum: the catalogue is reference data that can drop an entry, and an unknown id reads as none.
   */
  machineModelId: z
    .string()
    .max(120)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*:[a-z0-9]+(-[a-z0-9]+)*$/)
    .nullable()
    .default(null),
})

const routineOrRest = z.union([rowId, z.literal('rest')])
const weekday = rowId.nullable().default(null)
const muscleAim = z.strictObject({
  days: z.int().min(0).max(7).optional(),
  sets: z.int().min(0).max(100).optional(),
})
const dayMark = z.enum(['missed', 'rest', 'unlogged'])

/**
 * One row per user (id = user id), like settings. Routine ids are not foreign keys: a deleted
 * routine is skipped when the plan is read. Owner decision D11: one routine per weekday.
 */
export const planRow = z.strictObject({
  id: rowId,
  mode: z.enum(['week', 'rotation', 'none']).default('none'),
  week: z
    .strictObject({
      mon: weekday,
      tue: weekday,
      wed: weekday,
      thu: weekday,
      fri: weekday,
      sat: weekday,
      sun: weekday,
    })
    .default({ mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null }),
  loop: z
    .strictObject({
      routineIds: z.array(rowId).max(50),
      passStartedAt: timestamp.nullable(),
    })
    .default({ routineIds: [], passStartedAt: null }),
  overrides: z.record(daySchema, routineOrRest).refine(maxKeys(60)).default({}),
  aims: z.partialRecord(z.enum(MUSCLES), muscleAim).default({}),
  dayMarks: z.record(daySchema, dayMark).refine(maxKeys(400)).default({}),
  adjustment: z
    .strictObject({
      acceptedAt: timestamp,
      replacedOverrides: z.record(daySchema, routineOrRest.nullable()).refine(maxKeys(60)),
    })
    .nullable()
    .default(null),
})

const editedWeekday = rowId.nullable().optional()

/**
 * A change to the plan row that names only what it changes, so edits from two devices merge
 * (plan-edit.ts applies it). An edit can clear a full map and fill it again, so each map takes
 * twice the keys the row holds.
 */
export const planEditPatch = z
  .strictObject({
    mode: planRow.shape.mode.unwrap().optional(),
    week: z
      .strictObject({
        mon: editedWeekday,
        tue: editedWeekday,
        wed: editedWeekday,
        thu: editedWeekday,
        fri: editedWeekday,
        sat: editedWeekday,
        sun: editedWeekday,
      })
      .refine(namesAKey, { message: 'Name a weekday to change' })
      .meta({
        description: 'Only the weekdays to change; null is a rest day',
        minProperties: 1,
      })
      .optional(),
    loop: planRow.shape.loop.unwrap().optional(),
    overrides: z
      .record(daySchema, routineOrRest.nullable())
      .refine(maxKeys(120))
      .refine(namesAKey, { message: 'Name a date to change' })
      .meta({
        description: 'Only the dates to change; null puts a date back to as planned',
        minProperties: 1,
      })
      .optional(),
    aims: z
      .partialRecord(z.enum(MUSCLES), muscleAim.nullable())
      .refine(namesAKey, { message: 'Name a muscle to change' })
      .meta({
        description:
          'Only the muscles to change, each aim replaced whole (days and sets); null clears an aim',
        minProperties: 1,
      })
      .optional(),
    dayMarks: z
      .record(daySchema, dayMark.nullable())
      .refine(maxKeys(800))
      .refine(namesAKey, { message: 'Name a day to change' })
      .meta({ description: 'Only the days to change; null clears a mark', minProperties: 1 })
      .optional(),
    adjustment: planRow.shape.adjustment.unwrap().optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, { message: 'Supply fields to update' })
  .meta({ minProperties: 1 })

export const weighInRow = z.strictObject({
  id: rowId,
  day: daySchema,
  load: bodyLoad,
  measuredAt: timestamp,
  source: z.enum(['manual', 'health']),
  healthSampleId: z.string().min(1).max(200).nullable().default(null),
})

export const MEASUREMENT_FIELDS = [
  'waist',
  'chest',
  'hips',
  'neck',
  'shoulders',
  'leftArm',
  'rightArm',
  'leftThigh',
  'rightThigh',
  'leftCalf',
  'rightCalf',
] as const
export type MeasurementField = (typeof MEASUREMENT_FIELDS)[number]
const MAX_LENGTH = { in: 120, cm: 304.8 } as const
const length = z.number().positive().max(MAX_LENGTH.cm).nullable()
const LENGTH_UNITS = ['in', 'cm'] as const
type LengthUnit = (typeof LENGTH_UNITS)[number]

/** A length entered in `from` as a row in `to` stores it: converted, rounded to 0.1. */
export function storedLength(value: number, from: LengthUnit, to: LengthUnit): number {
  const factor = from === to ? 1 : from === 'in' ? 2.54 : 1 / 2.54
  return Math.round(value * factor * 10) / 10
}

/**
 * Whether a length entered in `unit` can be stored whichever unit the day's row is in. A change
 * is checked with this before any row is read, so whether it is taken never depends on what is
 * stored: a caller that may not read the rows learns nothing from the answer.
 */
export function lengthFitsAnyRow(value: number, unit: LengthUnit): boolean {
  return LENGTH_UNITS.every((to) => {
    const stored = storedLength(value, unit, to)
    return stored > 0 && stored <= MAX_LENGTH[to]
  })
}
export const bodyFatPercent = z.number().positive().max(100).nullable()
export const measurementValues = z.strictObject(
  Object.fromEntries(MEASUREMENT_FIELDS.map((field) => [field, length.default(null)])) as Record<
    MeasurementField,
    z.ZodDefault<typeof length>
  >,
)

export const measurementRow = z
  .strictObject({
    id: rowId,
    day: daySchema,
    unit: z.enum(['in', 'cm']),
    values: measurementValues,
    bodyFatPercent: bodyFatPercent.default(null),
  })
  .refine(
    ({ unit, values }) =>
      Object.values(values).every((value) => value === null || value <= MAX_LENGTH[unit]),
    { path: ['values'], message: 'Lengths must be at most 120 in (304.8 cm)' },
  )
  .refine(
    ({ values, bodyFatPercent }) =>
      bodyFatPercent !== null || Object.values(values).some((value) => value !== null),
    { message: 'Supply at least one value' },
  )

const grams = z.number().min(0).max(2_000)
export const nutritionTotals = z.strictObject({
  kcal: z.int().min(0).max(20_000),
  proteinG: grams,
  carbsG: grams,
  fatG: grams,
  fiberG: grams,
})

export const nutritionDayRow = z.strictObject({
  id: rowId,
  day: daySchema,
  totals: nutritionTotals.nullable(),
  dayType: z.enum(DAY_TYPES).nullable(),
  note: z.string().trim().max(500).nullable(),
  supplementIds: z.array(rowId).max(100),
})

export const supplementRow = z.strictObject({ id: rowId, name: label(80) })
