import {
  ARCHIVE_TABLES,
  appBuildsSchema,
  CARDIO_INTENSITY_FIELDS,
  FIELD_SCOPES,
  MAX_REASON_LENGTH,
  SYNCED_TABLES,
  TABLE_ROWS,
  trainingMutations,
  withReadScope,
} from '@mvpgym/core'
import { z } from 'zod'
import { mutationActions, TOKEN_SCOPES } from './auth.ts'
import { MAX_DAYS } from './whoop.ts'
import {
  acceptFriendBody,
  auditPageLimit,
  createTokenBody,
  defaultPage,
  loginBody,
  maxPage,
  mutationBody,
  mutationEnvelope,
  mutationId,
  pushBody,
  setupBody,
  signupBody,
  verifyLoginBody,
  verifyRegistrationBody,
  whoopCompleteBody,
} from './wire.ts'

type Schema = z.core.JSONSchema.JSONSchema
type Response = {
  description: string
  headers: typeof noStore
  content?: ReturnType<typeof json>
}
type Operation = {
  operationId: string
  description?: string
  security: { bearerAuth: string[] }[]
  responses: Record<number, Response>
  requestBody?: { required: true; content: ReturnType<typeof json> }
  parameters?: { name: string; in: 'query' | 'path'; required?: boolean; schema: Schema }[]
}

const errorDescriptions = {
  400: 'Invalid request',
  401: 'Missing, expired or invalid credentials',
  403: 'Permission denied',
  404: 'Resource unavailable',
  409: 'Conflict with an existing mutation or resource',
  413: 'Request body exceeds the size limit, or the writes in it would change over 5,000 rows or check too many',
  415: 'Unsupported request body format or encoding',
  429:
    'Try again later. too_many_requests: too many requests open at once, or the account has kept ' +
    'the server busy. too_many_attempts: too many sign-in tries, friend codes or new agent tokens',
  500: 'Internal error',
  502: 'WHOOP could not be reached or answered unexpectedly (whoop_unavailable)',
  503:
    'WHOOP is not set up on this server (whoop_not_configured), or WHOOP refused its client ' +
    'credentials (whoop_misconfigured)',
  507: 'The account has reached its storage limit (storage_full); nothing was written',
}
type ErrorStatus = keyof typeof errorDescriptions

const ERROR_CODES =
  'A stable code. A mutation can be refused with 400 invalid_input, invalid_json, ' +
  'unknown_mutation or invalid_parent (a drop or burst set without a live parent set of the ' +
  'same workout and exercise); 404 row_not_found; 409 id_taken, in_use, mutation_conflict, ' +
  'duplicate_name (a live supplement already has that name, ignoring case and surrounding ' +
  'spaces) or goal_exists (a live body-composition or base goal already exists; edit it ' +
  'instead); or 413 payload_too_large'
const jsonErrors = [400, 413, 415] as const
const writeErrors = [...jsonErrors, 401, 403, 404, 409, 507] as const
const noStore = { 'Cache-Control': { schema: { type: 'string', const: 'no-store' } } } as const
const string = { type: 'string' } as const
const dateTime = { type: 'string', format: 'date-time' } as const
const unit = { type: 'string', enum: ['kg', 'lb'] } satisfies Schema
const id = embeddedInputSchema(mutationId)
const historyId = {
  ...string,
  minLength: 1,
  description: 'Opaque history identifier, renewed on server startup',
}
const cursor = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const

function object(properties: NonNullable<Schema['properties']>): Schema {
  return {
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  }
}

function inputSchema(schema: z.ZodType): Schema {
  return z.toJSONSchema(schema, { io: 'input' })
}

function embeddedInputSchema(schema: z.ZodType): Schema {
  const { $schema: _dialect, ...nested } = inputSchema(schema)
  return nested
}

function ref(name: string): Schema {
  return { $ref: `#/components/schemas/${name}` }
}

function json(schema: Schema) {
  return { 'application/json': { schema } }
}

function response(description: string, schema?: Schema): Response {
  return { description, headers: noStore, ...(schema && { content: json(schema) }) }
}

function operation(
  operationId: string,
  success: Response,
  opts: {
    public?: boolean
    status?: 200 | 201 | 204
    request?: Schema
    errors?: readonly ErrorStatus[]
  } = {},
): Operation {
  // Any request can meet the limit on open requests, so every operation can answer 429.
  const errors: ErrorStatus[] = [...(opts.errors ?? []), 429, 500]
  const responses = Object.fromEntries(
    errors.map((status) => [status, response(errorDescriptions[status], ref('Error'))]),
  )
  responses[opts.status ?? 200] = success

  return {
    operationId,
    security: opts.public ? [] : [{ bearerAuth: [] }],
    responses,
    ...(opts.request && { requestBody: { required: true, content: json(opts.request) } }),
  }
}

/** The scopes an agent token needs for a mutation; an owner session holds them all. */
function mutationDescription(name: string, scope: string): string {
  const fields = Object.entries(FIELD_SCOPES[name] ?? {}).map(
    ([field, fieldScope]) =>
      ` A patch that changes \`${field}\` also needs \`${withReadScope(fieldScope).join('` and `')}\`.`,
  )
  const ownerOnly =
    name === 'logCardioSession' || name === 'updateCardioSession'
      ? ` The heart-rate fields (${CARDIO_INTENSITY_FIELDS.join(', ')}) can be written only from the owner's own session; an agent token reads them as null.`
      : ''
  return `Agent tokens need \`${mutationActions(name, scope).join('` and `')}\`.${fields.join('')}${ownerOnly}`
}

function stringLiteral(name: string): Schema {
  return { type: 'string', const: name }
}

export function openApi(passkeysEnabled: boolean) {
  const schemas: Record<string, Schema> = Object.fromEntries(
    trainingMutations.map((definition) => [`${definition.name}Args`, definition.inputSchema()]),
  )
  const exerciseProperties = schemas.createExerciseArgs?.properties
  if (!exerciseProperties) throw new Error('Exercise argument schema must describe an object')

  const rowNames: Record<(typeof SYNCED_TABLES)[number], string> = {
    exercises: 'ExerciseRow',
    routines: 'RoutineRow',
    routine_items: 'RoutineItemRow',
    workouts: 'WorkoutRow',
    sets: 'SetRow',
    settings: 'SettingsRow',
    plan: 'PlanRow',
    stations: 'StationRow',
    gyms: 'GymRow',
    goals: 'GoalRow',
    cardio_sessions: 'CardioSessionRow',
    plan_versions: 'PlanVersionRow',
    proposals: 'ProposalRow',
    weigh_ins: 'WeighInRow',
    measurements: 'MeasurementRow',
    nutrition_days: 'NutritionDayRow',
    supplements: 'SupplementRow',
  }
  // Input shape: a stored row may predate a field that has a default, and so omit it.
  for (const table of SYNCED_TABLES)
    schemas[rowNames[table]] = embeddedInputSchema(TABLE_ROWS[table])
  schemas.CatalogueExercise = object({
    ...exerciseProperties,
    id: { type: 'string', description: 'Shipped exercise ID' },
    source: stringLiteral('catalogue'),
  })
  schemas.Error = {
    type: 'object',
    properties: {
      error: { ...string, description: ERROR_CODES },
      scope: { ...string, description: 'On 403: the scope or action the credential lacks' },
      table: { ...string, description: 'On 409 revert_conflict: the table of the blocking row' },
      rowId: { ...string, description: 'On 409 revert_conflict: the ID of the blocking row' },
    },
    required: ['error'],
    additionalProperties: false,
  }
  const nullable = (schema: Schema): Schema => ({ anyOf: [schema, { type: 'null' }] })
  const scopes: Schema = { type: 'array', items: { type: 'string', enum: [...TOKEN_SCOPES] } }
  schemas.Token = object({
    id,
    name: string,
    scopes,
    createdAt: dateTime,
    expiresAt: dateTime,
    lastUsedAt: nullable(dateTime),
    revokedAt: nullable(dateTime),
  })
  schemas.CreatedToken = {
    ...object({
      ...(schemas.Token.properties ?? {}),
      token: { ...string, description: 'The secret, shown only in this response' },
    }),
  }
  schemas.DeviceSession = object({
    id: string,
    device: string,
    createdAt: dateTime,
    expiresAt: dateTime,
    lastUsedAt: nullable(dateTime),
    current: { type: 'boolean' },
  })
  schemas.AgentMutation = object({
    id,
    name: { type: 'string', enum: trainingMutations.map((m) => m.name) },
    args: { type: 'object', description: 'The validated arguments the agent sent' },
    tokenId: { ...nullable(id), description: 'Null for a proposal the owner approved' },
    tokenName: nullable(string),
    appliedAt: nullable(dateTime),
    appliedSeq: cursor,
    revertedAt: nullable(dateTime),
    reason: {
      ...nullable({ ...string, minLength: 1, maxLength: MAX_REASON_LENGTH }),
      description: 'Why the agent made the change, as it said; null when it gave none',
    },
    rows: {
      type: 'array',
      items: object({ table: { type: 'string', enum: [...SYNCED_TABLES] }, id: string }),
    },
  })
  schemas.AuditEvent = object({
    seq: { type: 'integer', minimum: 1 },
    at: dateTime,
    kind: string,
    detail: { type: 'object', description: 'Event fields; never secrets, IPs or user agents' },
  })
  const e1rmKg = { type: 'number', minimum: 0 } as const
  const lift = { exerciseId: string, exerciseName: string, achievedAt: dateTime }
  schemas.FriendCard = object({
    computedAt: dateTime,
    mainLifts: { type: 'array', items: object({ ...lift, e1rmKg }) },
    recentPrs: {
      type: 'array',
      items: object({
        ...lift,
        metric: { type: 'string', enum: ['e1rm', 'load', 'assistance', 'reps', 'volume'] },
        value: { type: 'number' },
      }),
    },
    weeklyStreak: { type: 'integer', minimum: 0 },
    sessionsPerWeek: { type: 'number', minimum: 0 },
    totalWorkouts: { type: 'integer', minimum: 0 },
  })
  schemas.Friend = object({
    id: { ...string, description: 'Friendship ID, for ending it' },
    displayName: string,
    since: dateTime,
    card: {
      ...nullable(ref('FriendCard')),
      description: "The friend's precomputed card; never workouts, sets or other rows",
    },
  })
  schemas.Session = object({ token: string, expiresAt: dateTime, userId: id })
  schemas.MutationReceipt = object({
    id,
    appliedSeq: { ...cursor, minimum: 1 },
    result: object({
      id: {
        anyOf: [id, { type: 'null' }],
        description: 'Null when there was nothing to change',
      },
    }),
  })

  const directBody = inputSchema(mutationBody)
  const envelope = embeddedInputSchema(mutationEnvelope)
  const queued = trainingMutations.map(({ name }) => ({
    ...envelope,
    properties: { ...envelope.properties, name: stringLiteral(name), args: ref(`${name}Args`) },
  }))
  const push = inputSchema(pushBody)
  const putChanges = SYNCED_TABLES.map((table) =>
    object({
      table: stringLiteral(table),
      id,
      op: stringLiteral('put'),
      row: ref(rowNames[table]),
    }),
  )
  const tombstone = { id, op: stringLiteral('delete'), deletedAt: dateTime }
  const singletons: readonly string[] = ['settings', 'plan']
  const archives: readonly string[] = ARCHIVE_TABLES
  const deleteChanges = [
    object({
      table: {
        type: 'string',
        enum: SYNCED_TABLES.filter((t) => !archives.includes(t) && !singletons.includes(t)),
      },
      ...tombstone,
    }),
    ...ARCHIVE_TABLES.map((table) =>
      object({ table: stringLiteral(table), ...tombstone, archivedRow: ref(rowNames[table]) }),
    ),
  ]

  const health = operation(
    'health',
    response(
      'Service is ready',
      object({ ok: { const: true }, version: string, db: stringLiteral('ok'), unit }),
    ),
    { public: true },
  )
  health.responses[503] = response(
    'Database unavailable',
    object({ ok: { const: false }, db: stringLiteral('error') }),
  )

  const pull = operation(
    'pullChanges',
    response(
      'Current rows and tombstones, paged by change count and approximately 1 MiB of data',
      object({
        historyId,
        app: {
          ...embeddedInputSchema(appBuildsSchema),
          description:
            'iOS app builds this server asks for (YYYYMMDDHHmm, 0 for none). Below minimum, the app may miss data it cannot read',
        },
        cursor,
        hasMore: { type: 'boolean' },
        changes: {
          type: 'array',
          maxItems: maxPage,
          items: { oneOf: [...putChanges, ...deleteChanges] },
        },
      }),
    ),
    { errors: [400, 401, 403] },
  )
  pull.responses[400] = response('Invalid cursor or limit', {
    oneOf: [
      object({ error: stringLiteral('invalid_cursor_or_limit') }),
      object({ error: stringLiteral('invalid_cursor'), historyId }),
    ],
  })

  const pathId = (description: string) => [
    { name: 'id', in: 'path' as const, required: true, schema: { ...string, description } },
  ]
  const limit = (fallback: number) => [
    {
      name: 'limit',
      in: 'query' as const,
      schema: { type: 'integer', minimum: 1, maximum: auditPageLimit, default: fallback } as Schema,
    },
  ]
  const ownerOnly = [401, 403] as const

  const paths: Record<string, { get?: Operation; post?: Operation; delete?: Operation }> = {
    '/health': { get: health },
    '/openapi.json': {
      get: operation(
        'getOpenApi',
        response('API description', {
          type: 'object',
          properties: { openapi: string, info: { type: 'object' }, paths: { type: 'object' } },
          required: ['openapi', 'info', 'paths'],
        }),
        { public: true },
      ),
    },
    '/v1/catalogue': {
      get: operation(
        'getCatalogue',
        response(
          'Built-in exercises',
          object({ exercises: { type: 'array', items: ref('CatalogueExercise') } }),
        ),
        { errors: [401, 403] },
      ),
    },
    '/v1/auth/login': {
      post: operation('login', response('Session issued', ref('Session')), {
        public: true,
        request: inputSchema(loginBody),
        errors: [...jsonErrors, 401, 429],
      }),
    },
    '/v1/auth/setup': {
      post: {
        ...operation('setUpAccount', response('Password set and session issued', ref('Session')), {
          public: true,
          request: inputSchema(setupBody),
          errors: [...jsonErrors, 401, 429],
        }),
        description:
          'Sets the first password of an account the server operator invited, and signs in. ' +
          '`code` is the one-time setup code the operator was given for that login: 10 ' +
          'characters shown as XXXXX-XXXXX (case, spaces and the dash are ignored), good for 7 ' +
          'days and for one use. `password` needs at least 15 characters and at most 1,024 UTF-8 ' +
          'bytes (fewer characters when they are not ASCII); one outside that is 400 invalid_input ' +
          'and does not spend the code. Every other refusal is the same 401 ' +
          'invalid_credentials as a failed login: a wrong, expired or used code, an unknown ' +
          'login, an account that already has a password, or a disabled account. Attempts ' +
          'share the limit of login (429 too_many_attempts).',
      },
    },
    '/v1/auth/signup': {
      post: {
        ...operation('signUp', response('Account created and session issued', ref('Session')), {
          public: true,
          request: inputSchema(signupBody),
          errors: [...jsonErrors, 403, 409, 429],
        }),
        description:
          'Creates an account and signs in. Closed unless the server operator opened it: 403 ' +
          'signup_closed, also once the server holds as many accounts as the operator allows. ' +
          '`login` is letters, digits, dots, underscores and hyphens, starts with a letter or ' +
          'digit and ignores case; one already in use is 409 login_taken. `password` follows ' +
          'the rule of account setup. Attempts share the limit of login (429 ' +
          'too_many_attempts).',
      },
    },
    '/v1/auth/logout': {
      post: operation('logout', response('Session revoked'), { status: 204, errors: [401, 403] }),
    },
    '/v1/sync/push': {
      post: operation(
        'pushMutations',
        response(
          'Mutation receipts in request order',
          object({
            historyId,
            receipts: { type: 'array', items: ref('MutationReceipt') },
          }),
        ),
        {
          request: {
            ...push,
            properties: {
              mutations: {
                ...embeddedInputSchema(pushBody.shape.mutations),
                items: { oneOf: queued },
              },
            },
          },
          errors: writeErrors,
        },
      ),
    },
    '/v1/sync/pull': {
      get: {
        ...pull,
        parameters: [
          { name: 'cursor', in: 'query', schema: { ...cursor, default: 0 } },
          {
            name: 'limit',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: maxPage, default: defaultPage },
          },
        ],
      },
    },
  }

  paths['/v1/tokens'] = {
    post: operation('createToken', response('Token created', ref('CreatedToken')), {
      status: 201,
      request: inputSchema(createTokenBody),
      errors: [...jsonErrors, ...ownerOnly, 409, 429],
    }),
    get: operation(
      'listTokens',
      response(
        'Your agent tokens, newest first, without secrets',
        object({ tokens: { type: 'array', items: ref('Token') } }),
      ),
      { errors: ownerOnly },
    ),
  }
  paths['/v1/tokens/{id}'] = {
    delete: {
      ...operation('revokeToken', response('Token revoked'), {
        status: 204,
        errors: [...ownerOnly, 404],
      }),
      parameters: pathId('Token ID'),
    },
  }
  paths['/v1/sessions'] = {
    get: operation(
      'listSessions',
      response(
        'Your live sessions',
        object({ sessions: { type: 'array', items: ref('DeviceSession') } }),
      ),
      { errors: ownerOnly },
    ),
  }
  paths['/v1/sessions/{id}'] = {
    delete: {
      ...operation('revokeSession', response('Session signed out'), {
        status: 204,
        errors: [...ownerOnly, 404],
      }),
      parameters: pathId('Session ID from listSessions'),
    },
  }
  paths['/v1/agent-mutations'] = {
    get: {
      ...operation(
        'listAgentMutations',
        response(
          'Mutations made with your agent tokens, newest first. Text over 1,000 characters ends in ' +
            '"...", and lists stop at 100 entries',
          object({ mutations: { type: 'array', items: ref('AgentMutation') } }),
        ),
        { errors: [400, ...ownerOnly] },
      ),
      parameters: limit(50),
    },
  }
  paths['/v1/agent-mutations/{id}/revert'] = {
    post: {
      ...operation(
        'revertAgentMutation',
        response(
          'Prior values restored and appended to the change feed',
          object({ id, revertedAt: dateTime, appliedSeq: cursor }),
        ),
        { errors: [...ownerOnly, 404, 409, 507] },
      ),
      parameters: pathId('Mutation ID'),
    },
  }
  paths['/v1/exercise-images/{id}/{frame}'] = {
    get: {
      ...operation(
        'getExerciseImage',
        {
          description: 'One still (JPEG) of a catalogue exercise: frame 0 starts, frame 1 ends',
          headers: noStore,
          // Response models JSON bodies; this one route answers with bytes.
          content: {
            'image/jpeg': { schema: { type: 'string', contentMediaType: 'image/jpeg' } },
          } as unknown as ReturnType<typeof json>,
        },
        { errors: [401, 403, 404] },
      ),
      parameters: [
        ...pathId('Catalogue exercise ID'),
        {
          name: 'frame',
          in: 'path' as const,
          required: true,
          schema: { type: 'integer', minimum: 0, maximum: 1 },
        },
      ],
    },
  }
  paths['/v1/me'] = {
    get: operation(
      'getMe',
      response('Who the bearer is and what it may do', {
        type: 'object',
        properties: {
          userId: { type: 'string', format: 'uuid' },
          kind: { type: 'string', enum: ['session', 'token'] },
          tokenId: { type: 'string', description: 'Present for agent tokens only' },
          scopes: { type: 'array', items: { type: 'string' } },
        },
        required: ['userId', 'kind', 'scopes'],
        additionalProperties: false,
      }),
      { errors: [401] },
    ),
  }
  paths['/v1/audit'] = {
    get: {
      ...operation(
        'listAuditEvents',
        response(
          'Your own security events, newest first',
          object({ events: { type: 'array', items: ref('AuditEvent') } }),
        ),
        { errors: [400, ...ownerOnly] },
      ),
      parameters: limit(50),
    },
  }

  paths['/v1/friends/codes'] = {
    post: operation(
      'createFriendCode',
      response(
        'A single-use code, valid for 15 minutes; your older unused code stops working',
        object({
          code: { ...string, pattern: '^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$' },
          expiresAt: dateTime,
        }),
      ),
      { status: 201, errors: ownerOnly },
    ),
  }
  paths['/v1/friends/accept'] = {
    post: operation(
      'acceptFriendCode',
      response('You and the code owner are friends', ref('FriendSummary')),
      {
        request: inputSchema(acceptFriendBody),
        // 404 invalid_code: unknown, expired or used; 409 own_code; 429 after wrong guesses.
        errors: [...jsonErrors, ...ownerOnly, 404, 409, 429],
      },
    ),
  }
  schemas.FriendSummary = object({ id: string, displayName: string, since: dateTime })
  paths['/v1/friends/{id}'] = {
    delete: {
      ...operation('endFriendship', response('Friendship ended for both people'), {
        status: 204,
        errors: [...ownerOnly, 404],
      }),
      parameters: pathId('Friendship ID'),
    },
  }
  paths['/v1/friends/cards'] = {
    get: operation(
      'listFriendCards',
      response(
        'Your friends with their precomputed cards, and your own card built now by the same rules',
        object({
          friends: { type: 'array', items: ref('Friend') },
          own: {
            ...ref('FriendCard'),
            description:
              'Your own card, built at request time by the rules that build the card friends ' +
              'see, so it leaves out sets an agent wrote that you have not confirmed. It can be ' +
              'newer than the stored card your friends read, which is rebuilt after writes and ' +
              'when an hour old',
          },
        }),
      ),
      { errors: ownerOnly },
    ),
  }

  const whoopOnly =
    'Your own signed-in session only: no agent token scope reaches WHOOP, whatever it holds.'
  const whoopErrors = [...ownerOnly, 503] as const
  paths['/v1/whoop/status'] = {
    get: {
      ...operation(
        'getWhoopStatus',
        response(
          'Whether this server has WHOOP set up, whether your login may use it ' +
            '(WHOOP_ALLOWED_LOGINS), and whether tokens are stored for you. Stored tokens on a ' +
            'login that is no longer allowed still show as connected, so they can be disconnected',
          object({
            connected: { type: 'boolean' },
            configured: { type: 'boolean' },
            allowed: { type: 'boolean' },
          }),
        ),
        { errors: ownerOnly },
      ),
      description: whoopOnly,
    },
  }
  paths['/v1/whoop/connect'] = {
    post: {
      ...operation(
        'connectWhoop',
        response(
          'The WHOOP authorize URL to open in a browser; its one-use state lasts 10 minutes',
          object({ url: { ...string, format: 'uri' } }),
        ),
        // 403 whoop_not_allowed: the login is not in WHOOP_ALLOWED_LOGINS.
        { errors: [...whoopErrors, 429] },
      ),
      description: whoopOnly,
    },
  }
  const page = (description: string): Response => ({
    description,
    headers: noStore,
    // Response models JSON bodies; the browser lands on this one as a fixed HTML page.
    content: { 'text/html': { schema: string } } as unknown as ReturnType<typeof json>,
  })
  paths['/v1/whoop/callback'] = {
    get: {
      operationId: 'whoopCallback',
      description:
        'WHOOP redirects the browser here. The browser has no session, so nothing is exchanged: ' +
        'for a live state the page opens `mvpgym://whoop/complete?code=…&state=…` (with a link ' +
        'as fallback) and the app finishes with completeWhoop. A denial consumes its state.',
      security: [],
      parameters: [
        { name: 'state', in: 'query', required: true, schema: string },
        { name: 'code', in: 'query', schema: string },
        { name: 'error', in: 'query', schema: string },
      ],
      responses: {
        200: page('Hands the code and state back to the app'),
        400: page('Denied, a malformed code, or an unknown, used or expired state'),
        429: response(errorDescriptions[429], ref('Error')),
        500: page('Internal error'),
        503: page('WHOOP is not set up on this server'),
      },
    },
  }
  paths['/v1/whoop/complete'] = {
    post: {
      ...operation(
        'completeWhoop',
        response(
          'WHOOP connected to your account',
          object({ connected: { type: 'boolean', const: true } }),
        ),
        {
          request: inputSchema(whoopCompleteBody),
          // 400 invalid_state: unknown, used, expired, or started by another account (it is
          // consumed either way); 403 whoop_not_allowed; 502 whoop_exchange_failed.
          errors: [...jsonErrors, ...whoopErrors, 502],
        },
      ),
      description: `${whoopOnly} Finishes a connect with the code and state the callback page handed back; the state must have been issued to this session's account.`,
    },
  }
  paths['/v1/whoop/disconnect'] = {
    post: {
      ...operation(
        'disconnectWhoop',
        response('Revoked at WHOOP when possible, and always forgotten here'),
        { status: 204, errors: whoopErrors },
      ),
      description: whoopOnly,
    },
  }
  const metric = (description: string): Schema => ({
    anyOf: [{ type: 'number' }, { type: 'null' }],
    description: `${description}; null when WHOOP has none, never 0 for missing`,
  })
  const dayParameters = ['from', 'to'].map((name) => ({
    name,
    in: 'query' as const,
    required: true,
    schema: {
      ...string,
      format: 'date',
      description: `YYYY-MM-DD; at most ${MAX_DAYS} days from \`from\` to \`to\``,
    },
  }))
  paths['/v1/whoop/days'] = {
    get: {
      ...operation(
        'listWhoopDays',
        response(
          'One entry per date from `from` to `to`, dated by the local day you woke',
          object({
            days: {
              type: 'array',
              items: object({
                date: { ...string, format: 'date' },
                recoveryScore: metric('Recovery, percent'),
                hrvMs: metric('Heart rate variability (RMSSD), milliseconds'),
                restingHr: metric('Resting heart rate, beats per minute'),
                sleepPerformance: metric('Sleep performance, percent'),
                sleepHours: metric('Hours asleep (light, deep and REM)'),
                strain: metric('Day strain, 0 to 21'),
              }),
            },
          }),
        ),
        // 409 whoop_not_connected; 502 whoop_unavailable.
        { errors: [400, ...whoopErrors, 409, 502] },
      ),
      description: whoopOnly,
      parameters: dayParameters,
    },
  }

  paths['/v1/whoop/workouts'] = {
    get: {
      ...operation(
        'listWhoopWorkouts',
        response(
          'Scored workouts from the day before `from` to the day after `to`, oldest first. ' +
            'Fetched from WHOOP on each call and not stored',
          object({
            workouts: {
              type: 'array',
              items: object({
                sport: { ...string, description: "WHOOP's sport name, as reported" },
                start: { ...string, format: 'date-time' },
                end: { ...string, format: 'date-time' },
                strain: metric('Workout strain, 0 to 21'),
                avgHr: metric('Average heart rate, beats per minute'),
                maxHr: metric('Max heart rate, beats per minute'),
                zoneS: {
                  anyOf: [
                    { type: 'array', items: { type: 'integer' }, minItems: 6, maxItems: 6 },
                    { type: 'null' },
                  ],
                  description: 'Seconds in zones 0 to 5; null unless WHOOP reported all six',
                },
              }),
            },
          }),
        ),
        // 409 whoop_not_connected; 502 whoop_unavailable.
        { errors: [400, ...whoopErrors, 409, 502] },
      ),
      description: whoopOnly,
      parameters: dayParameters,
    },
  }

  for (const { name, scope } of trainingMutations) {
    paths[`/v1/mutations/${name}`] = {
      post: {
        ...operation(name, response('Applied mutation receipt', ref('MutationReceipt')), {
          request: {
            ...directBody,
            properties: { ...directBody.properties, args: ref(`${name}Args`) },
          },
          errors: writeErrors,
        }),
        description: mutationDescription(name, scope),
      },
    }
  }

  if (passkeysEnabled) {
    const options = response(
      'Passkey ceremony options',
      object({
        ceremonyId: string,
        options: { type: 'object', properties: { challenge: string }, required: ['challenge'] },
      }),
    )
    paths['/v1/auth/passkeys/register/options'] = {
      post: operation('passkeyRegistrationOptions', options, { errors: [401, 403, 409, 429] }),
    }
    paths['/v1/auth/passkeys/register/verify'] = {
      post: operation(
        'verifyPasskeyRegistration',
        response('Passkey registered', object({ registered: { type: 'boolean', const: true } })),
        { request: inputSchema(verifyRegistrationBody), errors: [...jsonErrors, 401, 403, 409] },
      ),
    }
    paths['/v1/auth/passkeys/login/options'] = {
      post: operation('passkeyLoginOptions', options, { public: true }),
    }
    paths['/v1/auth/passkeys/login/verify'] = {
      post: operation('verifyPasskeyLogin', response('Session issued', ref('Session')), {
        public: true,
        request: inputSchema(verifyLoginBody),
        errors: [...jsonErrors, 401],
      }),
    }
  }

  return {
    openapi: '3.1.1',
    info: { title: 'mvpGym API', version: '1.0.0' },
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'opaque' } },
      schemas,
    },
  }
}
