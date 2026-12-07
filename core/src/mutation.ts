import { z } from 'zod'

export const MAX_REASON_LENGTH = 280

/**
 * Why a caller (usually an agent) made a mutation, shown to the owner in agent review. It travels
 * beside `args`, never inside: `args` is strictly parsed and compared on idempotent retry, so a
 * reason there would be refused by every mutation and would turn a reworded retry into a conflict.
 *
 * Plain one-line text only: control and format characters (NUL, newlines, bidi overrides,
 * zero-width) are refused before trimming, so the owner reads exactly what is stored, and at
 * least one visible character must remain.
 */
export const mutationReason = z
  .string()
  .refine((text) => !/[\p{Cc}\p{Cf}]/u.test(text), {
    message: 'A reason cannot contain control or invisible formatting characters',
  })
  .trim()
  .min(1)
  .max(MAX_REASON_LENGTH)
  .refine((text) => /[^\p{Z}\s]/u.test(text), {
    message: 'A reason needs at least one visible character',
  })
  .describe(
    `Optional: why you are making this change, in ${MAX_REASON_LENGTH} characters or fewer. ` +
      'The owner sees it when reviewing agent writes. A retry with the same mutation id keeps ' +
      'the first reason.',
  )

export function defineMutation<
  const Name extends string,
  const Scope extends string,
  Args extends z.ZodObject,
  Tx,
  Context,
  Result,
>({
  name,
  scope,
  args,
  apply,
}: {
  name: Name
  scope: Scope
  args: Args
  apply: (tx: Tx, args: z.output<Args>, ctx: Context) => Result
}) {
  return {
    name,
    scope,
    args,
    apply,
    run(tx: Tx, input: unknown, ctx: Context): Result {
      return apply(tx, args.parse(input), ctx)
    },
    inputSchema() {
      return z.toJSONSchema(args, { io: 'input' })
    },
  } as const
}
