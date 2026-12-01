import { z } from 'zod'
import { CATALOGUE } from './catalogue.ts'
import { EQUIPMENT, type Exercise, MUSCLES } from './exercise.ts'
import type { Routine, RoutineItem } from './routine.ts'
import type { SetLog, Workout } from './workout.ts'

export const rowId = z.uuidv7().toLowerCase()
const exerciseId = z.union([z.enum(CATALOGUE.map(({ id }) => id)), rowId])
const nonnegativeInteger = z.int().nonnegative()
const positiveInteger = z.int().positive()
const name = z.string().regex(/\S/)
const note = z.string().nullable()
const timestamp = z.iso.datetime({ offset: true })
const unit = z.enum(['kg', 'lb'])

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

export const settingsRow = z.strictObject({ id: rowId, displayName: displayNameSchema, unit })

export const exerciseInput = z.strictObject({
  id: rowId,
  name,
  equipment: z.enum(EQUIPMENT),
  primary: z.array(z.enum(MUSCLES)),
  secondary: z.array(z.enum(MUSCLES)),
  mechanic: z.enum(['compound', 'isolation']).nullable(),
  loadKind: z.enum(['external', 'bodyweight', 'assisted']),
  perSide: z.boolean(),
  instructions: z.array(z.string()),
  images: z.array(z.string()),
})
export const exerciseRow = exerciseInput.extend({
  source: z.literal('custom'),
}) satisfies z.ZodType<Exercise>

export const routineRow = z.strictObject({ id: rowId, name, note }) satisfies z.ZodType<
  Omit<Routine, 'items'>
>

const repRange = z
  .strictObject({ min: positiveInteger, max: positiveInteger })
  .refine(({ min, max }) => max >= min, { path: ['max'], message: 'Must be at least min' })
const deload = z
  .strictObject({
    afterMisses: positiveInteger,
    factor: z.number().gt(0).lt(1),
  })
  .nullable()
const progression = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({
    kind: z.enum(['linear', 'double']),
    step: z.strictObject({ value: z.number().positive(), unit }),
    deload,
  }),
])

export const routineItemRow = z.strictObject({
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
}) satisfies z.ZodType<RoutineItem & { routineId: string; position: number }>

export const workoutInput = z.strictObject({
  id: rowId,
  routineId: rowId.nullable(),
  startedAt: timestamp,
  endedAt: timestamp.nullable(),
  name: name.nullable(),
  note,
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
  kind: z.enum(['warmup', 'working']),
  load: z.strictObject({ value: z.number().nonnegative(), unit }).nullable(),
  reps: nonnegativeInteger.nullable(),
  rir: nonnegativeInteger.nullable(),
  completedAt: timestamp.nullable(),
}) satisfies z.ZodType<SetLog & { workoutId: string; position: number }>
