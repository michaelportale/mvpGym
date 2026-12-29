// The mvpGym MCP server: read tools over an in-memory replica, write tools generated from the
// trainingMutations registry. It talks to the HTTP API with one agent token and holds no database,
// file or session secret.

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import {
  createHttpTransport,
  createMemoryReplicaStorage,
  createSyncEngine,
  daySchema,
  type FetchLike,
  FIELD_SCOPES,
  mutationReason,
  proposalRefusal,
  type RowReader,
  trainingMutations,
  uuidv7,
  uuidv7Schema,
  withReadScope,
} from '@mvpgym/core'
import { z } from 'zod'
import {
  bodyWeight,
  type Clock,
  getGoals,
  getRoutine,
  getTargets,
  getWorkout,
  liftStats,
  listProposals,
  listRoutines,
  listWorkouts,
  muscleBalanceRead,
  nowIso,
  previewNextSession,
  ReadError,
  scheduleNext7,
  weekSummary,
} from './reads.ts'

export const MCP_VERSION = '0.1.0'
const REQUEST_TIMEOUT_MS = 30_000

type Mutation = (typeof trainingMutations)[number]

/** Mutations that also need a delete scope, as `mutationActions` in server/src/auth.ts. */
const EXTRA_SCOPES: Readonly<Record<string, readonly string[]>> = {
  deleteWorkout: ['workouts:delete'],
  deleteSet: ['workouts:delete'],
  deleteCardioSession: ['workouts:delete'],
  deleteGoal: ['body:delete'],
  deletePlanVersion: ['body:delete'],
  removeWeighIn: ['body:delete'],
  removeMeasurement: ['body:delete'],
  // The owner's own session only: no token holds it, so an agent never gets this tool.
  decideProposal: ['proposals:decide'],
}

/** Every scope a token must hold for the server to accept this mutation. */
export function requiredScopes(mutation: Pick<Mutation, 'name' | 'scope'>): string[] {
  return [...withReadScope(mutation.scope), ...(EXTRA_SCOPES[mutation.name] ?? [])]
}

/** A tool failure reported to the agent as JSON; never thrown past the request handler. */
class ToolError extends Error {
  readonly body: Record<string, unknown>

  constructor(body: { error: string } & Record<string, unknown>) {
    super(body.error)
    this.body = body
  }
}

const UNAUTHORIZED = {
  error: 'unauthorized',
  message: 'mvpGym rejected the token: it was revoked or expired, or the account is disabled.',
}
const BUSY = {
  error: 'too_many_requests',
  message: 'The mvpGym server is busy. Wait a minute before trying again.',
}
/** What a refusal the agent cannot fix by changing its arguments means. */
const REFUSAL_WORDS: Readonly<Record<string, string>> = {
  too_many_requests: BUSY.message,
  storage_full:
    'Nothing was written: the account has no storage left on the server. The operator must raise ' +
    'its limit; retrying will not help.',
}
const UNAVAILABLE = { error: 'unavailable', message: 'The mvpGym server could not be reached.' }

const json = (data: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
})
const failure = (body: Record<string, unknown>): CallToolResult => ({
  ...json(body),
  isError: true,
})

interface ReadTool {
  name: string
  description: string
  scopes: readonly string[]
  input: z.ZodType<Record<string, unknown>>
  /** Answers from the freshly synced replica. */
  run(view: RowReader, input: Record<string, unknown>, clock: Clock): unknown
}

const optionalUuid = uuidv7Schema.optional()

function readTools(): ReadTool[] {
  const training = ['training:read']
  return [
    {
      name: 'list_routines',
      description: 'List routines with their exercises, in the order the app shows them.',
      scopes: training,
      input: z.strictObject({}),
      run: (view) => listRoutines(view),
    },
    {
      name: 'get_routine',
      description:
        'Get one routine as stored: targets, rep ranges and progression rules. These are not ' +
        'what the next session prescribes; use preview_next_session for that.',
      scopes: training,
      input: z.strictObject({ routineId: uuidv7Schema }),
      run: (view, input) => getRoutine(view, input.routineId as string),
    },
    {
      name: 'preview_next_session',
      description:
        'What the app will actually prescribe next, after progression and history, with the ' +
        'source of each number (routine, history or progression). Without routineId it previews ' +
        'the session the schedule names next. Base advice on this, not on get_routine.',
      scopes: training,
      input: z.strictObject({ routineId: optionalUuid }),
      run: (view, input, clock) =>
        previewNextSession(view, clock, input.routineId as string | undefined),
    },
    {
      name: 'list_workouts',
      description: 'List workouts newest first with duration, volume (kg) and the PRs each set.',
      scopes: training,
      input: z.strictObject({ limit: z.int().min(1).max(200).default(20) }),
      run: (view, input) => listWorkouts(view, input.limit as number),
    },
    {
      name: 'get_workout',
      description:
        'Get workouts set by set, either one by workoutId or every workout started on a local ' +
        'date (YYYY-MM-DD). A date returns all workout ids on that day; it never picks one.',
      scopes: training,
      input: z
        .strictObject({ workoutId: optionalUuid, date: daySchema.optional() })
        .refine((q) => (q.workoutId === undefined) !== (q.date === undefined), {
          message: 'Supply exactly one of workoutId or date',
        }),
      run: (view, input) => getWorkout(view, input as { workoutId?: string; date?: string }),
    },
    {
      name: 'get_lift_stats',
      description:
        'PR table per trained exercise (best e1RM, heaviest load, most reps, best set volume) ' +
        'and the e1RM trend over recent weeks. Loads keep the unit entered, plus kg.',
      scopes: training,
      input: z.strictObject({
        exerciseId: z.string().min(1).max(200).optional(),
        weeks: z.int().min(1).max(104).default(8),
      }),
      run: (view, input, clock) =>
        liftStats(view, clock, input.exerciseId as string | undefined, input.weeks as number),
    },
    {
      name: 'get_muscle_balance',
      description:
        'Done working sets per muscle (warm-ups excluded) over the last N local days, ranked, ' +
        'with each muscle’s share. Secondary muscles count at the register’s share.',
      scopes: training,
      input: z.strictObject({ days: z.int().min(1).max(365).default(28) }),
      run: (view, input, clock) => muscleBalanceRead(view, clock, input.days as number),
    },
    {
      name: 'get_schedule',
      description: 'The next 7 local days with each dated routine, and what to train next.',
      scopes: training,
      input: z.strictObject({}),
      run: (view, _input, clock) => scheduleNext7(view, clock),
    },
    {
      name: 'get_body_weight',
      description:
        'Weigh-ins with the 7-day trend, week and 30-day change, all in kg, over the last ' +
        'rangeDays local days (null for everything).',
      scopes: [...training, 'body:read'],
      input: z.strictObject({
        rangeDays: z.int().min(1).max(3650).nullable().default(90),
      }),
      run: (view, input, clock) => bodyWeight(view, clock, input.rangeDays as number | null),
    },
    {
      name: 'get_goals',
      description:
        'The live goals (body composition, conditioning base, events), the primary one first, ' +
        'each with what its kind declares: rates, taper, peak long session, strength by phase ' +
        'and citations tagged E (verified), O (observational), H (heuristic) or F (product ' +
        'fact). A null value means the evidence gives none; do not fill it in.',
      scopes: [...training, 'body:read'],
      input: z.strictObject({}),
      run: (view) => getGoals(view),
    },
    {
      name: 'list_proposals',
      description:
        'Changes proposed for the owner to approve or decline, newest first: the pending ones, ' +
        'or all with how each was decided. A proposal applies nothing until the owner approves ' +
        'it in the app. One that proposes body or nutrition data is listed only for a token ' +
        'that may read that data. `blocked` says why a pending one cannot be approved: `changed` ' +
        '(the data it was written for), `expired` (14 days) or `refused`. Propose it again with ' +
        'supersedes.',
      scopes: training,
      input: z.strictObject({ status: z.enum(['pending', 'all']).default('pending') }),
      run: (view, input, clock) =>
        listProposals(view, input.status as 'pending' | 'all', clock.now),
    },
    {
      name: 'get_week_summary',
      description:
        'The week so far for a check-in: lifting and running against what was planned, the ' +
        'body goal, how many proposals wait, and the suggestions the built-in rules fire, each ' +
        'with its reason and a citation tagged E (verified), O (observational), H (heuristic) ' +
        'or F (product fact). Distances are kilometres. It holds no heart-rate, HRV or sleep ' +
        'data. Quote a suggestion with its tag; do not add numbers the rules did not give.',
      scopes: [...training, 'body:read'],
      input: z.strictObject({}),
      run: (view, _input, clock) => weekSummary(view, clock),
    },
    {
      name: 'get_targets',
      description:
        "The body goal's daily targets: estimated spending with its low and high band and its " +
        'basis (seed formula or the logs), calories, protein and a carbohydrate range by day ' +
        'type, the observed weekly weight change, and notes that state each caveat. When `refused` is set there is no target ' +
        'on purpose: say why from the notes and never work one out yourself. Quote the ' +
        'band with the estimate. Nothing here is a diagnosis.',
      scopes: [...training, 'body:read', 'nutrition:read'],
      input: z.strictObject({}),
      run: (view, _input, clock) => getTargets(view, clock),
    },
  ]
}

const newIdsInput = z.strictObject({ count: z.int().min(1).max(50).default(1) })

/** "Changing goalWeight also needs body:write; ..." for patch fields another area owns. */
function fieldScopeNote(name: string): string {
  const fields = Object.entries(FIELD_SCOPES[name] ?? {})
  return fields.length === 0
    ? ''
    : `${fields.map(([field, scope]) => `Changing ${field} also needs ${withReadScope(scope).join(' + ')}`).join('; ')}. `
}

/** What a mutation's name does not say. */
const MUTATION_NOTES: Readonly<Record<string, string>> = {
  updatePlan:
    'It replaces whole fields: a week or overrides sent here drops every day it leaves out. ' +
    'Prefer editPlan. ',
  editPlan:
    'It changes only the days it names: weekdays in week, dates in overrides and dayMarks, ' +
    'muscles in aims; null clears one. The aim of a named muscle is replaced whole, so ' +
    'send days and sets together. mode, loop and adjustment are replaced whole. ',
}

function describeMutation(mutation: Mutation): string {
  const scopes = requiredScopes(mutation).join(' + ')
  if (mutation.name === 'proposeChange')
    return (
      `The proposeChange mutation (scope ${scopes}): drafts a change for the owner to approve ` +
      'or decline in the app. It applies nothing, and an agent cannot approve. changes is a ' +
      'list of { name, args }: each one of the other mutations with its normal arguments, ' +
      'whatever write scopes this token holds; heart-rate fields are refused. Plan days, set ' +
      'dates, day marks and aims go through editPlan, not updatePlan. Say why in why ' +
      'and name the rule or source in citation, in words the owner can check. To revise a ' +
      'pending proposal send a new one with supersedes set to its id. The optional reason ' +
      'is kept in the agent log. Row ids are client-chosen UUIDv7s (get them from new_ids).'
    )
  return (
    `The ${mutation.name} mutation (scope ${scopes}): the same validated write the app makes. ` +
    fieldScopeNote(mutation.name) +
    (MUTATION_NOTES[mutation.name] ?? '') +
    'It applies at once, attributed to this agent; the owner can review and revert it. ' +
    'Say why in reason; the owner sees it beside the change. ' +
    'Row ids are client-chosen UUIDv7s (get them from new_ids). Set _meta.mutationId to a ' +
    'UUIDv7 to make a retry idempotent; the result echoes the mutationId used.'
  )
}

const DESTRUCTIVE = /^(delete|remove|clear)/

const { $schema: _dialect, ...REASON_SCHEMA } = z.toJSONSchema(mutationReason, { io: 'input' })

/**
 * The mutation's own input schema plus the optional `reason`. The tool takes the reason as a
 * top-level argument for discoverability, but it is sent beside `args`, never inside them, so the
 * mutation's strict parse and its idempotent-retry comparison are unchanged.
 */
export function writeToolSchema(mutation: Pick<Mutation, 'inputSchema'>): Tool['inputSchema'] {
  const schema = mutation.inputSchema()
  return {
    ...schema,
    properties: { ...schema.properties, reason: REASON_SCHEMA },
  } as Tool['inputSchema']
}

export interface GymMcpOptions {
  baseUrl: string
  token: string
  fetch?: typeof fetch
  now?: () => number
  /** The local UTC offset in minutes east of UTC; defaults to this machine's. */
  utcOffsetMinutes?: () => number
  random?: () => Uint8Array
  /** Diagnostics (stderr under stdio). Never receives the token. */
  log?: (line: string) => void
}

export interface GymMcp {
  server: Server
  userId: string
  scopes: readonly string[]
  tools: Tool[]
}

/** Checks the token with GET /v1/me, then builds a server offering only what the token allows. */
export async function createGymMcp(options: GymMcpOptions): Promise<GymMcp> {
  const base = options.baseUrl.replace(/\/+$/, '')
  const rawFetch = options.fetch ?? fetch
  const now = options.now ?? Date.now
  const offset = options.utcOffsetMinutes ?? (() => -new Date(now()).getTimezoneOffset())
  const random = options.random ?? (() => crypto.getRandomValues(new Uint8Array(10)))
  const log = options.log ?? (() => {})
  const auth = { authorization: `Bearer ${options.token}` }

  /** The last sync request was answered 429. */
  let busy = false
  const timedFetch: FetchLike = async (url, init) => {
    const res = await rawFetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    busy = res.status === 429
    return res
  }

  async function getMe(): Promise<{ userId: string; scopes: string[] }> {
    let res: Response
    try {
      res = await rawFetch(`${base}/v1/me`, {
        headers: auth,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch {
      throw new ToolError(UNAVAILABLE)
    }
    if (res.status === 401) throw new ToolError(UNAUTHORIZED)
    if (res.status === 429) throw new ToolError(BUSY)
    if (res.status !== 200) throw new ToolError({ ...UNAVAILABLE, status: res.status })
    const me = z
      .looseObject({ userId: z.string(), scopes: z.array(z.string()) })
      .safeParse(await res.json())
    if (!me.success) throw new ToolError({ ...UNAVAILABLE, message: 'Unreadable /v1/me response' })
    return me.data
  }

  let me: { userId: string; scopes: string[] }
  try {
    me = await getMe()
  } catch (error) {
    const body = error instanceof ToolError ? error.body : { error: String(error) }
    throw new Error(`mvpGym MCP cannot start: ${body.error} (${String(body.message ?? '')})`)
  }
  const held = new Set(me.scopes)
  const allowed = (scopes: readonly string[]) => scopes.every((scope) => held.has(scope))
  const canRead = held.has('training:read')

  const engine = createSyncEngine({
    storage: createMemoryReplicaStorage(),
    transport: createHttpTransport({
      baseUrl: base,
      token: () => options.token,
      fetch: timedFetch,
    }),
    now,
    random,
  })
  engine.bindUser(me.userId)

  /** Pulls what changed since the last read, so every read sees the server's current rows. */
  async function freshView(): Promise<RowReader> {
    busy = false
    const report = await engine.sync()
    if (report.outcome === 'unauthorized') throw new ToolError(UNAUTHORIZED)
    if (report.outcome !== 'synced') throw new ToolError(busy ? BUSY : UNAVAILABLE)
    return engine.view()
  }

  const reads = readTools().filter((tool) => allowed(tool.scopes))
  const writes = trainingMutations.filter((mutation) => allowed(requiredScopes(mutation)))
  const readByName = new Map(reads.map((tool) => [tool.name, tool]))
  const writeByName = new Map<string, Mutation>(writes.map((m) => [m.name, m]))

  const tools: Tool[] = [
    ...reads.map(
      (tool): Tool => ({
        name: tool.name,
        description: tool.description,
        inputSchema: z.toJSONSchema(tool.input, { io: 'input' }) as Tool['inputSchema'],
        annotations: { readOnlyHint: true, openWorldHint: false },
      }),
    ),
    {
      name: 'new_ids',
      description:
        'Fresh UUIDv7s for the row ids a write tool needs (and for _meta.mutationId). ' +
        'Reads nothing; confirms the token is still accepted.',
      inputSchema: z.toJSONSchema(newIdsInput, { io: 'input' }) as Tool['inputSchema'],
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ...writes.map(
      (mutation): Tool => ({
        name: mutation.name,
        description: describeMutation(mutation),
        inputSchema: writeToolSchema(mutation),
        annotations: {
          readOnlyHint: false,
          destructiveHint: DESTRUCTIVE.test(mutation.name),
          idempotentHint: false,
          openWorldHint: false,
        },
      }),
    ),
  ]

  const clock = (): Clock => ({ now: now(), utcOffsetMinutes: offset() })

  async function runRead(tool: ReadTool, args: unknown): Promise<CallToolResult> {
    const input = tool.input.safeParse(args ?? {})
    if (!input.success)
      return failure({ error: 'invalid_input', issues: z.prettifyError(input.error) })
    return json(tool.run(await freshView(), input.data, clock()))
  }

  async function runNewIds(args: unknown): Promise<CallToolResult> {
    const input = newIdsInput.safeParse(args ?? {})
    if (!input.success)
      return failure({ error: 'invalid_input', issues: z.prettifyError(input.error) })
    await getMe()
    return json({ ids: Array.from({ length: input.data.count }, () => uuidv7(now(), random())) })
  }

  async function runWrite(
    mutation: Mutation,
    args: unknown,
    meta: Record<string, unknown> | undefined,
  ): Promise<CallToolResult> {
    const requested = meta?.mutationId
    const parsedId = uuidv7Schema.safeParse(requested ?? uuidv7(now(), random()))
    if (!parsedId.success)
      return failure({ error: 'invalid_mutation_id', message: '_meta.mutationId must be a UUIDv7' })
    const mutationId = parsedId.data
    const { reason: rawReason, ...mutationArgs } = (args ?? {}) as Record<string, unknown>
    const reason = rawReason === undefined ? undefined : mutationReason.safeParse(rawReason)
    if (reason && !reason.success)
      return failure({
        error: 'invalid_input',
        issues: `reason: ${z.prettifyError(reason.error)}`,
        mutationId,
      })
    let res: Response
    try {
      res = await rawFetch(`${base}/v1/mutations/${mutation.name}`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ id: mutationId, args: mutationArgs, reason: reason?.data }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch {
      // The write may or may not have applied: retrying with this mutationId is safe.
      return failure({ ...UNAVAILABLE, mutationId })
    }
    if (res.status === 401) return failure(UNAUTHORIZED)
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (res.status !== 200) {
      const error = typeof body?.error === 'string' ? body.error : `http_${res.status}`
      const detail: Record<string, unknown> = { ...body, error, status: res.status, mutationId }
      const words = REFUSAL_WORDS[error]
      if (words !== undefined) detail.message = words
      if (error === 'invalid_input' || error === 'invalid_json') {
        const local = mutation.args.safeParse(mutationArgs)
        if (!local.success) detail.issues = z.prettifyError(local.error)
        else if (mutation.name === 'proposeChange') {
          // The server sends only the code, which would not tell the agent what to do instead.
          const { changes } = local.data as unknown as {
            changes: { name: string; args: unknown }[]
          }
          const refusal = changes.map(proposalRefusal).find((words) => words !== null)
          if (refusal !== undefined) detail.message = refusal
        }
      }
      return failure(detail)
    }
    const receipt = z
      .looseObject({ id: z.string(), appliedSeq: z.number(), result: z.unknown() })
      .safeParse(body)
    if (!receipt.success) return failure({ ...UNAVAILABLE, mutationId })
    if (canRead) {
      // Pull the write so the next read sees it; a failed pull is retried by the next read. The
      // write has applied either way, so its receipt is returned even if the pull throws.
      try {
        const report = await engine.sync()
        if (report.outcome !== 'synced') log(`sync after ${mutation.name}: ${report.outcome}`)
      } catch (error) {
        log(`sync after ${mutation.name} failed: ${error instanceof Error ? error.message : error}`)
      }
    }
    return json({
      mutationId,
      appliedSeq: receipt.data.appliedSeq,
      result: receipt.data.result,
    })
  }

  const server = new Server(
    { name: 'mvpgym', version: MCP_VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        'mvpGym strength training data for one account. Before advising on a session, call ' +
        'preview_next_session: stored routines omit progression and history. Writes apply ' +
        "directly and are attributed to this agent. Write timestamps with the lifter's local " +
        `UTC offset, as in ${nowIso(clock())}, not Z: a workout's day is the date written ` +
        'in its startedAt.',
    },
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }))
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args, _meta } = request.params
    try {
      const read = readByName.get(name)
      if (read) return await runRead(read, args)
      if (name === 'new_ids') return await runNewIds(args)
      const mutation = writeByName.get(name)
      if (mutation) return await runWrite(mutation, args, _meta)
      return failure({ error: 'unknown_tool', message: `No tool ${name} for this token` })
    } catch (error) {
      if (error instanceof ToolError) return failure(error.body)
      if (error instanceof ReadError) return failure({ error: error.code, message: error.message })
      log(`tool ${name} failed: ${error instanceof Error ? error.message : String(error)}`)
      return failure({ error: 'internal_error' })
    }
  })

  return { server, userId: me.userId, scopes: me.scopes, tools }
}
