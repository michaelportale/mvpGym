import { z } from 'zod'
import { goalWeightRefusal, lossRefusalFromRows } from './goal-targets.ts'
import { LOSS_REFUSAL_TEXT, LOW_GOAL_WEIGHT_TEXT, MIN_KCAL } from './loss-limits.ts'
import { defineMutation } from './mutation.ts'
import { applyPlanEdit } from './plan-edit.ts'
import { PROPOSAL_GRACE_DAYS, proposalBlocked, proposalFingerprint } from './proposal-state.ts'
import {
  bodyFatPercent,
  cardioSessionFields,
  cardioSessionRow,
  DAY_TYPES,
  daySchema,
  exerciseInput,
  exerciseRow,
  goalFields,
  goalRow,
  gymRow,
  lengthFitsAnyRow,
  MEASUREMENT_FIELDS,
  measurementRow,
  measurementValues,
  NUTRITION_TARGET_FIELDS,
  nutritionDayRow,
  planEditPatch,
  planRow,
  planVersionRow,
  proposalInput,
  proposalRow,
  routineItemFields,
  routineItemRow,
  routineRow,
  rowId,
  setRow,
  settingsRow,
  stationRow,
  storedLength,
  supplementRow,
  weighInRow,
  workoutInput,
  workoutRow,
} from './training-schemas.ts'

export type TrainingEntityTable =
  | 'exercises'
  | 'routines'
  | 'routine_items'
  | 'workouts'
  | 'sets'
  | 'stations'
  | 'gyms'
  | 'goals'
  | 'cardio_sessions'
  | 'plan_versions'
  | 'proposals'
  | 'weigh_ins'
  | 'measurements'
  | 'nutrition_days'
  | 'supplements'
/** One row per user, created with the account and never deleted. */
export type TrainingSingletonTable = 'settings' | 'plan'
export type TrainingTable = TrainingEntityTable | TrainingSingletonTable
export type TrainingRow = Record<string, unknown> & { id: string }
export type TrainingWriteScope =
  | 'exercises:write'
  | 'routines:write'
  | 'workouts:write'
  | 'settings:write'
  | 'body:write'
  | 'nutrition:write'
  | 'proposals:write'

/**
 * Patch fields whose data belongs to another area: writing one also needs that area's write
 * scope, so a `settings:write` token cannot change the goal weight, the profile or the
 * nutrition targets.
 */
export const FIELD_SCOPES: Readonly<
  Partial<Record<string, Readonly<Record<string, TrainingWriteScope>>>>
> = {
  updateSettings: {
    goalWeight: 'body:write',
    noLossTargets: 'body:write',
    nutritionTargets: 'nutrition:write',
    profile: 'body:write',
  },
}

/** The extra write scopes the fields in a mutation's `patch` need, in field order. */
export function fieldScopes(name: string, args: unknown): TrainingWriteScope[] {
  const fields = FIELD_SCOPES[name]
  const patch = (args as { patch?: unknown } | null | undefined)?.patch
  if (!fields || typeof patch !== 'object' || patch === null) return []
  const needed = new Set<TrainingWriteScope>()
  for (const key of Object.keys(patch)) {
    const scope = Object.hasOwn(fields, key) ? fields[key] : undefined
    if (scope !== undefined) needed.add(scope)
  }
  return [...needed]
}

/**
 * Write scopes that only come with their read scope. A caller that wrote body or nutrition rows
 * without reading them could still tell which days hold one (a Health weigh-in kept out by a
 * manual one, a reused row id, the change counter), so a mutation that needs one of these scopes
 * needs its read scope too, and no token is made with the write alone.
 */
export const READ_SCOPE_OF_WRITE: Readonly<
  Partial<Record<string, 'body:read' | 'nutrition:read'>>
> = {
  'body:write': 'body:read',
  'nutrition:write': 'nutrition:read',
}

/** A scope, followed by the read scope it only comes with, if any. */
export function withReadScope(scope: string): string[] {
  const read = Object.hasOwn(READ_SCOPE_OF_WRITE, scope) ? READ_SCOPE_OF_WRITE[scope] : undefined
  return read === undefined ? [scope] : [scope, read]
}

/**
 * Heart-rate data on a cardio session. An agent token never receives it (the pull feed blanks
 * it) and so may not write it either: not change it, not wipe it, not put its own numbers
 * under the wearable's name.
 */
export const CARDIO_INTENSITY_FIELDS = [
  'avgHr',
  'maxHr',
  'zoneS',
  'strain',
  'intensitySource',
] as const

/**
 * The owner-only fields a mutation's arguments would write. A patch writes every field it
 * names, a null included; a new session writes only the ones it gives a value.
 */
export function ownerOnlyFields(name: string, args: unknown): string[] {
  const patching = name === 'updateCardioSession'
  if (!patching && name !== 'logCardioSession') return []
  const source = patching ? (args as { patch?: unknown } | null | undefined)?.patch : args
  if (typeof source !== 'object' || source === null) return []
  const given = source as Record<string, unknown>
  return CARDIO_INTENSITY_FIELDS.filter(
    (field) => Object.hasOwn(given, field) && (patching || (given[field] ?? null) !== null),
  )
}

/**
 * True for a change that turns weight-loss targets back on. Only the owner may, in the app: an
 * agent that could lift the limit would not be held by it. Turning them off is open to all.
 */
export function liftsLossLimit(name: string, args: unknown): boolean {
  if (name !== 'updateSettings') return false
  const patch = (args as { patch?: { noLossTargets?: unknown } | null } | null | undefined)?.patch
  return patch?.noLossTargets === false
}

export interface TrainingTx {
  /** The transaction's clock, an ISO timestamp chosen by the store. */
  readonly now: string
  /**
   * Set while a proposal is tried out for whoever proposes it, who may not read the owner's weight,
   * height or age. Limits that depend on those are then not asked, since a refusal takes less time.
   */
  readonly skipsPersonLimits?: boolean
  read(table: TrainingTable, id: string): TrainingRow
  /** Live rows. */
  list(table: TrainingTable): TrainingRow[]
  create(table: TrainingEntityTable, row: TrainingRow): void
  update(table: TrainingTable, row: TrainingRow): void
  remove(table: TrainingEntityTable, id: string): void
}

/** Thrown by a mutation whose arguments are well-formed but not acceptable now. */
export class InvalidMutationError extends Error {
  readonly code = 'invalid_input'

  constructor(message: string) {
    super(message)
    this.name = 'InvalidMutationError'
  }
}

type DayTable = 'weigh_ins' | 'measurements' | 'nutrition_days'

/** The live row for a local calendar day; the database keeps at most one. */
function findByDay(tx: TrainingTx, table: DayTable, day: string): TrainingRow | undefined {
  return tx.list(table).find((row) => row.day === day)
}

/** One calendar day past the clock's UTC date: the furthest day it can be in any time zone. */
const latestDay = (tx: TrainingTx): string =>
  new Date(Date.parse(tx.now) + 86_400_000).toISOString().slice(0, 10)

/** Covers every time zone without trusting a device clock far into the future. */
function assertNotFuture(tx: TrainingTx, day: string): void {
  if (day > latestDay(tx)) throw new InvalidMutationError('Day is in the future')
}

/**
 * Patch fields are optional and never default: a patch that omits a field leaves it as stored.
 * (Zod keeps a field's default under `.partial()`, which would reset omitted fields.)
 */
function patchOf<Shape extends z.core.$ZodShape>(schema: z.ZodObject<Shape>) {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, field]) => [
      key,
      ((field instanceof z.ZodDefault ? field.unwrap() : field) as z.ZodType).optional(),
    ]),
  )
  return z.strictObject(shape)
}

const idArgs = z.strictObject({ id: rowId })

/**
 * A goal that newly loses weight must be safe for this person (loss-limits.ts). Missing details do
 * not refuse the goal: its targets wait for them. An unsafe goal already stored can still be
 * renamed or changed to a safe one.
 */
function assertSafeGoal(tx: TrainingTx, next: TrainingRow, before?: TrainingRow): void {
  const rate = Number(next.ratePctPerWeek ?? 0)
  const already =
    before !== undefined &&
    Number(before.ratePctPerWeek ?? 0) <= rate &&
    (next.kind !== 'lose' || before.kind === 'lose')
  if (rate >= 0 || already || tx.skipsPersonLimits) return
  const refusal = lossRefusalFromRows(tx, latestDay(tx))
  if (refusal !== null && refusal !== 'missing_details')
    throw new InvalidMutationError(LOSS_REFUSAL_TEXT[refusal])
}

/** Refuses a newly set goal weight that asks for a loss this person gets no target for. */
function assertSafeGoalWeight(tx: TrainingTx, next: TrainingRow, before: TrainingRow): void {
  if (tx.skipsPersonLimits) return
  if (JSON.stringify(next.goalWeight ?? null) === JSON.stringify(before.goalWeight ?? null)) return
  const refusal = goalWeightRefusal(tx, latestDay(tx), next)
  if (refusal !== null)
    throw new InvalidMutationError(
      refusal === 'low_goal_weight' ? LOW_GOAL_WEIGHT_TEXT : LOSS_REFUSAL_TEXT[refusal],
    )
}

function assertSafeSettings(tx: TrainingTx, next: TrainingRow, before: TrainingRow): void {
  assertSafeCalories(tx, next, before)
  assertSafeGoalWeight(tx, next, before)
}

const LOW_KCAL = `A daily calorie target under ${MIN_KCAL} needs medical care, so it is not saved here.`

/** Refuses a newly set calorie target under 800. One stored earlier does not block other edits. */
function assertSafeCalories(_tx: TrainingTx, next: TrainingRow, before: TrainingRow): void {
  const targets = settingsRow.parse(next).nutritionTargets
  const stored = settingsRow.parse(before).nutritionTargets
  for (const type of DAY_TYPES) {
    const { kcal } = targets[type]
    if (kcal !== null && kcal < MIN_KCAL && kcal !== stored[type].kcal)
      throw new InvalidMutationError(LOW_KCAL)
  }
}

function createMutation<
  Name extends string,
  Scope extends TrainingWriteScope,
  Args extends z.ZodObject & z.ZodType<TrainingRow>,
>(
  name: Name,
  scope: Scope,
  table: TrainingEntityTable,
  args: Args,
  check?: (tx: TrainingTx, next: TrainingRow) => void,
) {
  return defineMutation({
    name,
    scope,
    args,
    apply(tx: TrainingTx, row) {
      check?.(tx, row)
      tx.create(table, row)
      return { id: row.id }
    },
  })
}

function updateMutation<
  Name extends string,
  Scope extends TrainingWriteScope,
  PatchShape extends z.core.$ZodShape,
>(
  name: Name,
  scope: Scope,
  table: TrainingTable,
  patch: z.ZodObject<PatchShape>,
  rowSchema: z.ZodType<TrainingRow>,
  /** Refuses a change that is well-formed but not acceptable, by throwing. */
  check?: (tx: TrainingTx, next: TrainingRow, before: TrainingRow) => void,
) {
  const args = z.strictObject({
    id: rowId,
    patch: patch
      .refine((changes) => Object.keys(changes).length > 0, { message: 'Supply fields to update' })
      .meta({ minProperties: 1 }),
  })
  return defineMutation({
    name,
    scope,
    args,
    apply(tx: TrainingTx, { id, patch }) {
      const before = tx.read(table, id)
      const row = rowSchema.parse({ ...before, ...patch, id })
      check?.(tx, row, before)
      tx.update(table, row)
      return { id }
    },
  })
}

function deleteMutation<Name extends string, Scope extends TrainingWriteScope>(
  name: Name,
  scope: Scope,
  table: TrainingEntityTable,
) {
  return defineMutation({
    name,
    scope,
    args: idArgs,
    apply(tx: TrainingTx, { id }) {
      tx.remove(table, id)
      return { id }
    },
  })
}

const directMutations = [
  defineMutation({
    name: 'createExercise',
    scope: 'exercises:write',
    args: exerciseInput,
    apply(tx: TrainingTx, input) {
      tx.create('exercises', { ...input, source: 'custom' })
      return { id: input.id }
    },
  }),
  updateMutation(
    'updateExercise',
    'exercises:write',
    'exercises',
    patchOf(exerciseInput.omit({ id: true })),
    exerciseRow,
  ),
  deleteMutation('deleteExercise', 'exercises:write', 'exercises'),
  createMutation('createRoutine', 'routines:write', 'routines', routineRow),
  updateMutation(
    'updateRoutine',
    'routines:write',
    'routines',
    patchOf(routineRow.omit({ id: true })),
    routineRow,
  ),
  deleteMutation('deleteRoutine', 'routines:write', 'routines'),
  createMutation('addRoutineItem', 'routines:write', 'routine_items', routineItemRow),
  updateMutation(
    'updateRoutineItem',
    'routines:write',
    'routine_items',
    patchOf(routineItemFields.omit({ id: true, routineId: true })),
    routineItemRow,
  ),
  deleteMutation('deleteRoutineItem', 'routines:write', 'routine_items'),
  createMutation('startWorkout', 'workouts:write', 'workouts', workoutRow),
  updateMutation(
    'updateWorkout',
    'workouts:write',
    'workouts',
    patchOf(workoutInput.omit({ id: true })),
    workoutRow,
  ),
  deleteMutation('deleteWorkout', 'workouts:write', 'workouts'),
  createMutation('logSet', 'workouts:write', 'sets', setRow),
  updateMutation(
    'updateSet',
    'workouts:write',
    'sets',
    patchOf(setRow.omit({ id: true, workoutId: true })),
    setRow,
  ),
  deleteMutation('deleteSet', 'workouts:write', 'sets'),
  updateMutation(
    'updateSettings',
    'settings:write',
    'settings',
    patchOf(settingsRow.omit({ id: true })),
    settingsRow,
    assertSafeSettings,
  ),
  updateMutation(
    'updatePlan',
    'routines:write',
    'plan',
    patchOf(planRow.omit({ id: true })),
    planRow,
  ),
  defineMutation({
    name: 'editPlan',
    scope: 'routines:write',
    args: z.strictObject({ id: rowId, patch: planEditPatch }),
    /** Merges into the plan as it is now, so edits to different days never overwrite each other. */
    apply(tx: TrainingTx, { id, patch }) {
      const plan = planRow.parse(tx.read('plan', id))
      tx.update('plan', planRow.parse({ ...applyPlanEdit(plan, patch), id }))
      return { id }
    },
  }),
  createMutation('createStation', 'routines:write', 'stations', stationRow),
  updateMutation(
    'updateStation',
    'routines:write',
    'stations',
    patchOf(stationRow.omit({ id: true })),
    stationRow,
  ),
  deleteMutation('deleteStation', 'routines:write', 'stations'),
  createMutation('createGym', 'routines:write', 'gyms', gymRow),
  updateMutation('updateGym', 'routines:write', 'gyms', patchOf(gymRow.omit({ id: true })), gymRow),
  deleteMutation('deleteGym', 'routines:write', 'gyms'),
  createMutation('createGoal', 'body:write', 'goals', goalRow, assertSafeGoal),
  updateMutation(
    'updateGoal',
    'body:write',
    'goals',
    patchOf(goalFields.omit({ id: true })),
    goalRow,
    assertSafeGoal,
  ),
  deleteMutation('deleteGoal', 'body:write', 'goals'),
  defineMutation({
    name: 'logCardioSession',
    scope: 'workouts:write',
    args: cardioSessionRow,
    /**
     * A Health import is idempotent: its id is derived from the Health workout (cardio.ts
     * healthCardioId), so the same workout from another device, or one deleted here, is not
     * created again. Any other session with a taken id is refused like every create.
     */
    apply(tx: TrainingTx, input) {
      if (Date.parse(input.startedAt) > Date.parse(tx.now) + 86_400_000)
        throw new InvalidMutationError('Session is in the future')
      try {
        tx.create('cardio_sessions', input)
      } catch (error) {
        const taken = (error as { code?: unknown }).code === 'id_taken'
        if (!taken || input.source !== 'health') throw error
      }
      return { id: input.id }
    },
  }),
  updateMutation(
    'updateCardioSession',
    'workouts:write',
    'cardio_sessions',
    // A session's identity (where it came from) is not editable.
    patchOf(cardioSessionFields.omit({ id: true, source: true, externalId: true })),
    cardioSessionRow,
  ),
  deleteMutation('deleteCardioSession', 'workouts:write', 'cardio_sessions'),
  createMutation('createPlanVersion', 'body:write', 'plan_versions', planVersionRow),
  deleteMutation('deletePlanVersion', 'body:write', 'plan_versions'),
  ...bodyMutations(),
  ...nutritionMutations(),
] as const

type DirectApply = (tx: TrainingTx, args: unknown, ctx: undefined) => unknown

/**
 * A proposed change, checked against the mutation it names. Only the direct mutations can be
 * proposed: a proposal cannot approve or make proposals. Heart-rate data never travels in one.
 */
export function checkedChange(change: { name: string; args: unknown }) {
  const definition = directMutations.find((d) => d.name === change.name)
  if (!definition) throw new InvalidMutationError(`Unknown change: ${change.name}`)
  if (ownerOnlyFields(change.name, change.args).length > 0)
    throw new InvalidMutationError('A proposal cannot carry heart-rate data')
  if (liftsLossLimit(change.name, change.args))
    throw new InvalidMutationError(
      'Only the owner can turn weight-loss targets back on, in the app',
    )
  const parsed = definition.args.safeParse(change.args)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new InvalidMutationError(
      `The ${change.name} change is not valid: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
    )
  }
  return { apply: definition.apply as DirectApply, args: parsed.data as unknown }
}

const EDIT_PLAN_FIELDS = ['week', 'overrides', 'dayMarks', 'aims', 'adjustment']

/**
 * Why a well-formed change may not be proposed, or null. A proposal waits, and `updatePlan`
 * carries whole fields: approved later, it would undo every plan day changed in between.
 */
export function proposalRefusal({ name, args }: { name: string; args: unknown }): string | null {
  if (name !== 'updatePlan') return null
  const patch = (args as { patch?: unknown } | null | undefined)?.patch
  if (typeof patch !== 'object' || patch === null) return null
  const whole = EDIT_PLAN_FIELDS.filter((field) => Object.hasOwn(patch, field))
  if (whole.length === 0) return null
  return `Propose ${whole.join(', ')} with editPlan, naming only what changes: updatePlan replaces whole fields`
}

/**
 * Refuses to propose a calorie target under 800, which nobody may save. Limits that depend on the
 * person are checked on approval only: a proposer who may not read the owner's weight, age or
 * settings would learn them from which proposals are refused. Earlier changes count there too.
 */
function assertSafeProposal({ name, args }: { name: string; args: unknown }): void {
  const { patch, field, value } = args as {
    patch?: { nutritionTargets?: Partial<Record<string, { kcal?: number | null }>> }
    field?: string
    value?: number | null
  }
  const proposed =
    name === 'setNutritionTarget' && field === 'kcal'
      ? [value]
      : name === 'updateSettings'
        ? DAY_TYPES.map((type) => patch?.nutritionTargets?.[type]?.kcal)
        : []
  if (proposed.some((kcal) => typeof kcal === 'number' && kcal < MIN_KCAL))
    throw new InvalidMutationError(LOW_KCAL)
}

/** The transaction's rows, where a missing one reads as undefined instead of failing. */
const rowsOf = (tx: TrainingTx) => ({
  list: (table: TrainingTable) => tx.list(table),
  read(table: TrainingTable, id: string) {
    try {
      return tx.read(table, id)
    } catch (error) {
      if ((error as { code?: unknown }).code === 'row_not_found') return undefined
      throw error
    }
  },
})

/** Step 8b (D35). Proposing stores a pending row and changes nothing else. */
const proposalMutations = [
  defineMutation({
    name: 'proposeChange',
    scope: 'proposals:write',
    args: proposalInput,
    apply(tx: TrainingTx, input) {
      for (const change of input.changes) {
        checkedChange(change)
        // Not in checkedChange: a proposal already waiting can still be approved.
        const refusal = proposalRefusal(change)
        if (refusal !== null) throw new InvalidMutationError(refusal)
        assertSafeProposal(change)
      }
      let version = 1
      if (input.supersedes !== null) {
        const old = proposalRow.parse(tx.read('proposals', input.supersedes))
        if (old.status !== 'pending')
          throw new InvalidMutationError('Only a pending proposal can be replaced')
        tx.update('proposals', { ...old, status: 'superseded', decidedAt: tx.now })
        version = old.version + 1
      }
      tx.create(
        'proposals',
        proposalRow.parse({
          ...input,
          createdAt: tx.now,
          status: 'pending',
          version,
          fingerprint: proposalFingerprint(rowsOf(tx), input.changes, tx.now),
        }),
      )
      return { id: input.id }
    },
  }),
  /**
   * The owner's decision, never an agent's (the server adds an owner-only action). Approving
   * runs every change through its normal mutation inside this same transaction, so a change
   * that no longer applies leaves everything as it was, the proposal still pending.
   */
  defineMutation({
    name: 'decideProposal',
    scope: 'proposals:write',
    args: z.strictObject({ id: rowId, decision: z.enum(['approve', 'decline']) }),
    apply(tx: TrainingTx, { id, decision }) {
      const proposal = proposalRow.parse(tx.read('proposals', id))
      if (proposal.status !== 'pending')
        throw new InvalidMutationError('This proposal was already decided.')
      if (decision === 'approve') {
        const blocked = proposalBlocked(rowsOf(tx), proposal, tx.now, {
          graceDays: PROPOSAL_GRACE_DAYS,
        })
        // A change that is refused for itself throws its own error below.
        if (blocked !== null && blocked.reason !== 'refused')
          throw new InvalidMutationError(blocked.message)
        for (const change of proposal.changes) {
          const checked = checkedChange(change)
          checked.apply(tx, checked.args, undefined)
        }
      }
      tx.update('proposals', {
        ...proposal,
        status: decision === 'approve' ? 'approved' : 'declined',
        decidedAt: tx.now,
      })
      return { id }
    },
  }),
] as const

export const trainingMutations = [...directMutations, ...proposalMutations] as const

function bodyMutations() {
  return [
    defineMutation({
      name: 'setWeighIn',
      scope: 'body:write',
      args: weighInRow,
      /** One live entry per day. A manual entry always wins its day over a Health import. */
      apply(tx: TrainingTx, input) {
        assertNotFuture(tx, input.day)
        const existing = findByDay(tx, 'weigh_ins', input.day)
        if (!existing) {
          tx.create('weigh_ins', input)
          return { id: input.id }
        }
        if (existing.source === 'manual' && input.source === 'health') return { id: existing.id }
        tx.update('weigh_ins', weighInRow.parse({ ...input, id: existing.id }))
        return { id: existing.id }
      },
    }),
    defineMutation({
      name: 'removeWeighIn',
      scope: 'body:write',
      args: z.strictObject({
        day: daySchema,
        /** Remove only a Health entry with this sample id (the importer never removes others). */
        onlyHealthSampleId: z.string().min(1).max(200).optional(),
      }),
      apply(tx: TrainingTx, { day, onlyHealthSampleId }) {
        const existing = findByDay(tx, 'weigh_ins', day)
        if (!existing) return { id: null }
        if (
          onlyHealthSampleId !== undefined &&
          (existing.source !== 'health' || existing.healthSampleId !== onlyHealthSampleId)
        )
          return { id: null }
        tx.remove('weigh_ins', existing.id)
        return { id: existing.id }
      },
    }),
    defineMutation({
      name: 'setMeasurement',
      scope: 'body:write',
      args: z
        .strictObject({
          id: rowId,
          day: daySchema,
          unit: z.enum(['in', 'cm']),
          /** Only the supplied fields change; `null` clears one. */
          values: patchOf(measurementValues),
          bodyFatPercent: bodyFatPercent.optional(),
        })
        .refine(
          ({ unit, values }) =>
            Object.values(values).every(
              (value) => value == null || lengthFitsAnyRow(value as number, unit),
            ),
          {
            path: ['values'],
            message: 'Lengths must round to between 0.1 and 120 in (304.8 cm) in either unit',
          },
        ),
      apply(tx: TrainingTx, input) {
        assertNotFuture(tx, input.day)
        const existing = findByDay(tx, 'measurements', input.day)
        const base = existing ?? { id: input.id, day: input.day, unit: input.unit, values: {} }
        const rowUnit = base.unit as 'in' | 'cm'
        const values: Record<string, unknown> = { ...(base.values as object) }
        for (const field of MEASUREMENT_FIELDS) {
          const value = input.values[field] as number | null | undefined
          if (value === undefined) continue
          values[field] = value === null ? null : storedLength(value, input.unit, rowUnit)
        }
        const row = measurementRow.parse({
          ...base,
          values,
          ...(input.bodyFatPercent === undefined ? {} : { bodyFatPercent: input.bodyFatPercent }),
        })
        if (existing) tx.update('measurements', row)
        else tx.create('measurements', row)
        return { id: row.id }
      },
    }),
    defineMutation({
      name: 'removeMeasurement',
      scope: 'body:write',
      args: z.strictObject({ day: daySchema }),
      apply(tx: TrainingTx, { day }) {
        const existing = findByDay(tx, 'measurements', day)
        if (!existing) return { id: null }
        tx.remove('measurements', existing.id)
        return { id: existing.id }
      },
    }),
  ] as const
}

function nutritionMutations() {
  const emptyDay = (id: string, day: string) => ({
    id,
    day,
    totals: null,
    dayType: null,
    note: null,
    supplementIds: [],
  })
  return [
    defineMutation({
      name: 'setNutritionDay',
      scope: 'nutrition:write',
      args: nutritionDayRow.omit({ supplementIds: true }),
      /** Per-day upsert; the day's supplement ticks are kept. */
      apply(tx: TrainingTx, input) {
        assertNotFuture(tx, input.day)
        const existing = findByDay(tx, 'nutrition_days', input.day)
        const row = nutritionDayRow.parse({
          ...(existing ?? emptyDay(input.id, input.day)),
          totals: input.totals,
          dayType: input.dayType,
          note: input.note === '' ? null : input.note,
        })
        if (existing) tx.update('nutrition_days', row)
        else tx.create('nutrition_days', row)
        return { id: row.id }
      },
    }),
    defineMutation({
      name: 'clearNutritionDay',
      scope: 'nutrition:write',
      args: z.strictObject({ day: daySchema }),
      /** Totals and note go; ticks stay. Never a delete. */
      apply(tx: TrainingTx, { day }) {
        const existing = findByDay(tx, 'nutrition_days', day)
        if (!existing) return { id: null }
        tx.update(
          'nutrition_days',
          nutritionDayRow.parse({ ...existing, totals: null, note: null }),
        )
        return { id: existing.id }
      },
    }),
    defineMutation({
      name: 'setSupplementTick',
      scope: 'nutrition:write',
      args: z.strictObject({
        id: rowId,
        day: daySchema,
        supplementId: rowId,
        taken: z.boolean(),
      }),
      /** Adds or removes one id against the current row, so ticks from two devices merge. */
      apply(tx: TrainingTx, { id, day, supplementId, taken }) {
        assertNotFuture(tx, day)
        if (taken) tx.read('supplements', supplementId)
        const existing = findByDay(tx, 'nutrition_days', day)
        const base = existing ?? emptyDay(id, day)
        const ids = (base.supplementIds as string[]).filter((other) => other !== supplementId)
        if (taken) ids.push(supplementId)
        const row = nutritionDayRow.parse({ ...base, supplementIds: ids })
        if (existing) tx.update('nutrition_days', row)
        else tx.create('nutrition_days', row)
        return { id: row.id }
      },
    }),
    createMutation('createSupplement', 'nutrition:write', 'supplements', supplementRow),
    deleteMutation('deleteSupplement', 'nutrition:write', 'supplements'),
    defineMutation({
      name: 'setNutritionTarget',
      scope: 'nutrition:write',
      args: z.strictObject({
        /** The settings row id (the user id). */
        id: rowId,
        dayType: z.enum(DAY_TYPES),
        field: z.enum(NUTRITION_TARGET_FIELDS),
        value: z.number().min(0).max(20_000).nullable(),
      }),
      /** Writes one value, so edits to different targets never overwrite each other. */
      apply(tx: TrainingTx, { id, dayType, field, value }) {
        const settings = settingsRow.parse(tx.read('settings', id))
        const targets: typeof settings.nutritionTargets = JSON.parse(
          JSON.stringify(settings.nutritionTargets),
        )
        targets[dayType][field] = value
        const next = settingsRow.parse({ ...settings, nutritionTargets: targets })
        assertSafeCalories(tx, next, settings)
        tx.update('settings', next)
        return { id }
      },
    }),
  ] as const
}
