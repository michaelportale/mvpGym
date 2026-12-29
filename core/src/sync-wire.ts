import { z } from 'zod'
import { appBuildsSchema } from './app-builds.ts'
import type { TrainingTable, trainingMutations } from './training-mutations.ts'
import {
  cardioSessionRow,
  exerciseRow,
  goalRow,
  gymRow,
  measurementRow,
  nutritionDayRow,
  planRow,
  planVersionRow,
  proposalRow,
  routineItemRow,
  routineRow,
  setRow,
  settingsRow,
  stationRow,
  supplementRow,
  weighInRow,
  workoutRow,
} from './training-schemas.ts'

export const MAX_PUSH_BATCH = 100
export const MAX_PULL_PAGE = 250

export type TrainingMutationName = (typeof trainingMutations)[number]['name']

const row = z.record(z.string(), z.unknown())
/** Deletes of these carry the archived row, so history can still name what it pointed at. */
export const ARCHIVE_TABLES = ['exercises', 'routines', 'stations', 'supplements'] as const
const archiveTable = z.enum(ARCHIVE_TABLES)
const plainDeleteTable = z.enum([
  'routine_items',
  'workouts',
  'sets',
  'settings',
  'plan',
  'gyms',
  'goals',
  'cardio_sessions',
  'plan_versions',
  'proposals',
  'weigh_ins',
  'measurements',
  'nutrition_days',
])
/** Every table the pull feed carries. */
export const SYNCED_TABLES = [
  'exercises',
  'routines',
  'routine_items',
  'workouts',
  'sets',
  'settings',
  'plan',
  'stations',
  'gyms',
  'goals',
  'cardio_sessions',
  'plan_versions',
  'proposals',
  'weigh_ins',
  'measurements',
  'nutrition_days',
  'supplements',
] as const satisfies readonly TrainingTable[]
// Fails to typecheck when a table is added to TrainingTable but not to the feed.
const _everyTableSyncs: readonly (typeof SYNCED_TABLES)[number][] = [] as TrainingTable[]

export type SyncedTable = (typeof SYNCED_TABLES)[number]

/** The row schema of each table. Pulled rows can predate a field that has a default. */
export const TABLE_ROWS = {
  exercises: exerciseRow,
  routines: routineRow,
  routine_items: routineItemRow,
  workouts: workoutRow,
  sets: setRow,
  settings: settingsRow,
  plan: planRow,
  stations: stationRow,
  gyms: gymRow,
  goals: goalRow,
  cardio_sessions: cardioSessionRow,
  plan_versions: planVersionRow,
  proposals: proposalRow,
  weigh_ins: weighInRow,
  measurements: measurementRow,
  nutrition_days: nutritionDayRow,
  supplements: supplementRow,
} satisfies Record<SyncedTable, z.ZodType>

export function isArchiveTable(table: TrainingTable): boolean {
  return (ARCHIVE_TABLES as readonly string[]).includes(table)
}

export const changeSchema = z.union([
  z.strictObject({
    id: z.string(),
    op: z.literal('put'),
    table: z.enum(SYNCED_TABLES),
    row,
  }),
  z.strictObject({
    id: z.string(),
    op: z.literal('delete'),
    table: archiveTable,
    deletedAt: z.string(),
    archivedRow: row,
  }),
  z.strictObject({
    id: z.string(),
    op: z.literal('delete'),
    table: plainDeleteTable,
    deletedAt: z.string(),
  }),
])
export type Change = z.infer<typeof changeSchema>

// Response envelopes are loose so a server adding a field never reads as unavailable; the Change
// union stays strict because an unknown op or table must never be applied.
export const pullResponseSchema = z.looseObject({
  historyId: z.string().min(1),
  cursor: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  changes: z.array(changeSchema),
  /** Absent from older servers. A shape this build cannot read is no reason to stop syncing. */
  app: appBuildsSchema.optional().catch(undefined),
})
export type PullResponse = z.infer<typeof pullResponseSchema>

export const pushResponseSchema = z.looseObject({
  historyId: z.string().min(1),
  receipts: z.array(
    z.looseObject({
      id: z.string(),
      appliedSeq: z.number().int().nonnegative(),
      // A null id: the mutation found nothing to change (for example a removal of an empty day).
      result: z.looseObject({ id: z.string().nullable() }),
    }),
  ),
})
export type PushResponse = z.infer<typeof pushResponseSchema>
