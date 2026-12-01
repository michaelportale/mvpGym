import { z } from 'zod'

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
