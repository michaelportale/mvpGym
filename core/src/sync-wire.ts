import { z } from 'zod'
import type { trainingMutations } from './training-mutations.ts'

export const MAX_PUSH_BATCH = 100
export const MAX_PULL_PAGE = 250

export type TrainingMutationName = (typeof trainingMutations)[number]['name']

const row = z.record(z.string(), z.unknown())
const archiveTable = z.enum(['exercises', 'routines'])
const plainDeleteTable = z.enum(['routine_items', 'workouts', 'sets', 'settings'])

export const changeSchema = z.union([
  z.strictObject({
    id: z.string(),
    op: z.literal('put'),
    table: z.enum(['exercises', 'routines', 'routine_items', 'workouts', 'sets', 'settings']),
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

export const pullResponseSchema = z.strictObject({
  cursor: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  changes: z.array(changeSchema),
})
export type PullResponse = z.infer<typeof pullResponseSchema>

export const pushResponseSchema = z.strictObject({
  receipts: z.array(
    z.strictObject({
      id: z.string(),
      appliedSeq: z.number().int().nonnegative(),
      result: z.looseObject({ id: z.string() }),
    }),
  ),
})
export type PushResponse = z.infer<typeof pushResponseSchema>
